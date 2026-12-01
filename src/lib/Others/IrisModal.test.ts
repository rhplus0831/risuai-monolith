import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { alertError } from "src/ts/alert";
import { requestChatData, type requestDataResponse } from "src/ts/process/request/request";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import IrisModal from "./IrisModal.svelte";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("svelte/transition", () => ({ fade: () => ({}), fly: () => ({}) }));
vi.mock("src/ts/iris", () => ({ getIrisSystemPrompt: async () => "Iris prompt" }));
vi.mock("src/ts/process/mcp/risuaccess", () => ({
    RisuAccessClient: class {
        async getToolList() {
            return [];
        }
    },
}));
vi.mock("src/ts/process/request/request", () => ({ requestChatData: vi.fn<typeof requestChatData>() }));

const greeting = { speaker: "Iris", text: "Hello." };
let target: HTMLDivElement;
let modal: ReturnType<typeof mount> | undefined;

async function openIris() {
    modal = mount(IrisModal, { target });
    flushSync();
    await vi.runAllTimersAsync();
    flushSync();
}

async function closeIris() {
    if (modal) await unmount(modal);
    modal = undefined;
}

const input = () => target.querySelector("input")!;
const sendButton = () =>
    [...target.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Send")!;

function enterPrompt(text: string) {
    input().value = text;
    input().dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.clearAllMocks();
    installFlatDatabase({ language: "en", aiModel: "gpt4o-chatgpt", irisDialogue: [greeting] });
    target = document.createElement("div");
    document.body.append(target);
});

afterEach(async () => {
    await closeIris();
    target.remove();
    vi.useRealTimers();
});

it.each(["while open", "while closed", "after reopening"])("rolls back a turn refused %s", async (when) => {
    let respond!: (result: requestDataResponse) => void;
    vi.mocked(requestChatData).mockReturnValueOnce(new Promise((resolve) => (respond = resolve)));
    await openIris();
    enterPrompt("First question");
    sendButton().click();
    await vi.runAllTimersAsync();
    flushSync();
    expect(input().disabled).toBe(true);
    expect(sendButton().disabled).toBe(true);
    expect(requestChatData).toHaveBeenCalledOnce();
    expect(settings.ui.irisDialogue).toEqual([greeting]);

    if (when !== "while open") await closeIris();
    if (when === "after reopening") {
        await openIris();
        expect(input().disabled).toBe(true);
    }
    respond({ type: "fail", result: "Provider refused" });
    await vi.runAllTimersAsync();
    flushSync();
    expect(alertError).toHaveBeenCalledWith("Failed to get response from LLM: Provider refused");
    if (modal) {
        expect(input().disabled).toBe(false);
        expect(target.textContent).not.toContain("First question");
    }
    await closeIris();
    await openIris();

    expect(input().disabled).toBe(false);
    expect(settings.ui.irisDialogue).toEqual([greeting]);
    expect(target.textContent).not.toContain("First question");
    enterPrompt("Second question");
    expect(sendButton().disabled).toBe(false);
});

it("accepts input when saved dialogue ends with an older unanswered prompt", async () => {
    settings.ui.irisDialogue = [greeting, { speaker: "You", text: "An older prompt" }];
    await openIris();

    expect(input().disabled).toBe(false);
    enterPrompt("New prompt");
    expect(sendButton().disabled).toBe(false);
    expect(requestChatData).not.toHaveBeenCalled();
});

it("saves both sides of a successful turn and shows the reply after reopening mid-request", async () => {
    let respond!: (result: requestDataResponse) => void;
    vi.mocked(requestChatData).mockReturnValueOnce(new Promise((resolve) => (respond = resolve)));
    await openIris();
    enterPrompt("A question");
    sendButton().click();
    await closeIris();
    await openIris();
    expect(input().disabled).toBe(true);

    respond({ type: "success", result: "An answer." });
    await vi.runAllTimersAsync();
    flushSync();

    expect(settings.ui.irisDialogue).toEqual([
        greeting,
        { speaker: "You", text: "A question" },
        { speaker: "Iris", text: "An answer." },
    ]);
    expect(target.textContent).toContain("An answer.");
    expect(input().disabled).toBe(false);
});
