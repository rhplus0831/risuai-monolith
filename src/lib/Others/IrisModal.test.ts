import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { alertError, alertToast } from "src/ts/alert";
import * as tokenizer from "src/ts/tokenizer";
import * as iris from "src/ts/iris";
import { RisuAccessClient } from "src/ts/process/mcp/risuaccess";
import { requestChatData, type requestDataResponse } from "src/ts/process/request/request";
import { selectTokenizer } from "../../../shared/tokenizerChoice.ts";
import {
    activePreset,
    activeMainProfile,
    activeModelPreset,
    profileForSlot,
    settings,
} from "src/ts/storage/settingsViews.svelte";
import { addModelProfile, setSubModelSlot } from "src/ts/storage/collectionStore.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { auxRequestRefusal, setPluginOffHere } from "src/ts/plugins/devicePlugins";
import { pluginFixture } from "src/ts/plugins/tests/pluginsMock";
import IrisModal from "./IrisModal.svelte";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("svelte/transition", () => ({ fade: () => ({}), fly: () => ({}) }));
vi.mock("src/ts/process/request/request", async () =>
    (await import("src/ts/process/request/tests/requestMock")).createRequestMock(),
);
vi.mock("src/ts/plugins/plugins.svelte", async () =>
    (await import("src/ts/plugins/tests/pluginsMock")).createPluginLoaderMock(),
);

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
    vi.spyOn(tokenizer, "countTokensInScope").mockImplementation(async (text) => text.length);
    installFlatDatabase({ language: "en", aiModel: "gpt4o-chatgpt", maxContext: 32000, irisDialogue: [greeting] });
    target = document.createElement("div");
    document.body.append(target);
});

afterEach(async () => {
    await closeIris();
    await setPluginOffHere("notes", false);
    target.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

it("shows the initial greeting and follows model changes with no saved dialogue", async () => {
    const preset = installFlatDatabase({ language: "en", aiModel: "gpt4o-chatgpt" });
    const supported = profileForSlot(activeModelPreset.subSlot).id;
    const unsupported = addModelProfile({ name: "Unsupported", modelId: "horde:::auto" });
    const notice = "It seems your current model doesn't support me responding";
    await openIris();
    expect(target.textContent).toContain("Hello there. I've been waiting for you.");
    expect(target.textContent).not.toContain(notice);

    setSubModelSlot(preset, unsupported);
    flushSync();
    expect(target.textContent).toContain(notice);
    setSubModelSlot(preset, supported);
    flushSync();
    expect(target.textContent).not.toContain(notice);
});

it.each(["while open", "while closed", "after reopening"])("rolls back a turn refused %s", async (when) => {
    let respond!: (result: requestDataResponse) => void;
    vi.mocked(requestChatData).mockReturnValueOnce(new Promise((resolve) => (respond = resolve)));
    await openIris();
    enterPrompt("  First question  ");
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
    if (!modal) await openIris();
    expect(input().value).toBe("  First question  ");
    expect(input().disabled).toBe(false);
    expect(target.textContent).not.toContain("First question");
    await closeIris();
    await openIris();

    expect(input().disabled).toBe(false);
    expect(settings.ui.irisDialogue).toEqual([greeting]);
    expect(target.textContent).not.toContain("First question");
    enterPrompt("Second question");
    expect(sendButton().disabled).toBe(false);
});

it("strips narration and template markers in Iris replies while keeping literal questions", async () => {
    vi.mocked(requestChatData).mockResolvedValueOnce({ type: "success", result: "(smiles) A name.{{meta}}" });
    await openIris();
    const question = "What does {{char}} mean (in CBS)?";
    enterPrompt(question);
    sendButton().click();
    await vi.runAllTimersAsync();
    flushSync();

    expect(vi.mocked(requestChatData).mock.calls[0][0].formated.at(-1)?.content).toBe(question);
    expect(settings.ui.irisDialogue).toEqual([
        greeting,
        { speaker: "You", text: question },
        { speaker: "Iris", text: "A name." },
    ]);
    expect(target.textContent).toContain("A name.");
    expect(target.textContent).not.toContain("smiles");
});

it("sends RisuAccess instructions in the prompt and the tool list only as request tools", async () => {
    const client = new RisuAccessClient();
    const expected = await client.getToolList();
    const list = vi.spyOn(RisuAccessClient.prototype, "getToolList");
    vi.mocked(requestChatData).mockResolvedValueOnce({ type: "success", result: "Answer." });
    await openIris();
    enterPrompt("How can you help?");
    sendButton().click();
    await vi.runAllTimersAsync();

    const { formated, tools, rememberToolUsage } = vi.mocked(requestChatData).mock.calls[0][0];
    expect(formated[0].content).toContain(client.serverInfo.instructions);
    expect(tools).toEqual(expected);
    // Set, so that what Iris says before a tool call is part of her answer. She has no chat to remember the call in.
    expect(rememberToolUsage).toBe(false);
    expect(list).toHaveBeenCalledOnce();
    expect(formated[0].content).not.toContain(JSON.stringify(tools));
});

it("keeps card names with parenthetical suffixes in the display, saved log and next request", async () => {
    const answer = "Your cards are Iris (winter) and Iris (summer).";
    vi.mocked(requestChatData)
        .mockResolvedValueOnce({ type: "success", result: "(smiles) " + answer })
        .mockResolvedValueOnce({ type: "success", result: "Yes." });
    await openIris();
    enterPrompt("What are the exact names of my Iris cards?");
    sendButton().click();
    await vi.runAllTimersAsync();
    flushSync();
    expect(target.textContent).toContain(answer);
    expect(settings.ui.irisDialogue.at(-1)).toEqual({ speaker: "Iris", text: answer });

    enterPrompt("Which one is the summer version?");
    sendButton().click();
    await vi.runAllTimersAsync();
    expect(vi.mocked(requestChatData).mock.calls[1][0].formated.at(-2)).toEqual({ role: "assistant", content: answer });
});

it("fits a follow-up and the real RisuAccess tool set in a default GPT-4o profile", async () => {
    const { get_encoding } = (await import("node:module")).createRequire(import.meta.url)(
        "@dqbd/tiktoken",
    ) as typeof import("@dqbd/tiktoken");
    const encoding = get_encoding("o200k_base");
    const count = (text: string) => encoding.encode(text).length;
    try {
        const recent = [
            { speaker: "You", text: "I need advice on the Iris card." },
            { speaker: "Iris", text: "Sure, I can help with that." },
        ];
        installFlatDatabase({ language: "en", aiModel: "gpt4o", irisDialogue: [greeting, ...recent] });
        const profile = profileForSlot(activeModelPreset.subSlot);
        expect(profile.maxContext).toBe(4000);
        vi.mocked(tokenizer.countTokensInScope).mockImplementation(async (text) => count(text));
        vi.mocked(requestChatData).mockResolvedValueOnce({ type: "success", result: "Iris." });
        await openIris();
        enterPrompt("Which card did we just discuss?");
        sendButton().click();
        await vi.runAllTimersAsync();
        const { formated, tools } = vi.mocked(requestChatData).mock.calls[0][0];
        expect(alertToast).not.toHaveBeenCalled();
        expect(formated.slice(-3)).toEqual([
            { role: "user", content: recent[0].text },
            { role: "assistant", content: recent[1].text },
            { role: "user", content: "Which card did we just discuss?" },
        ]);
        const listed = await new RisuAccessClient().getToolList();
        expect(tools.map((t) => t.name)).toEqual(listed.map((t) => t.name));
        expect(
            tools.find((t) => t.name === "risu-set-character-info").inputSchema.properties.data.properties.description,
        ).toEqual({ type: "string" });
        const messages = formated.reduce((sum, msg) => sum + count(msg.content) + 5, 0);
        const functions = tools.map(({ name, description, inputSchema }) => ({
            type: "function",
            function: { name, description, parameters: inputSchema },
        }));
        expect(messages + count(JSON.stringify(functions)) + activePreset.maxResponse).toBeLessThanOrEqual(
            profile.maxContext,
        );
    } finally {
        encoding.free();
    }
});

it("keeps the question and explains when even a fresh Iris request is too large", async () => {
    installFlatDatabase({
        language: "en",
        aiModel: "gpt4o",
        maxContext: 512,
        maxResponse: 300,
        irisDialogue: [greeting],
    });
    await openIris();
    enterPrompt("  How do I make a new card?  ");
    sendButton().click();
    await vi.runAllTimersAsync();
    flushSync();
    expect(requestChatData).not.toHaveBeenCalled();
    expect(alertError).toHaveBeenCalledWith(expect.stringMatching(/Iris.*context/i));
    expect(input().value).toBe("  How do I make a new card?  ");
    expect(settings.ui.irisDialogue).toEqual([greeting]);
});

it.each([220, 159])("keeps only complete recent turns in the request with a %i-token context", async (maxContext) => {
    vi.spyOn(iris, "getIrisSystemPrompt").mockReturnValue("Iris prompt");
    vi.spyOn(RisuAccessClient.prototype, "getToolList").mockResolvedValue([
        { name: "help", description: "", inputSchema: {} },
    ]);
    const recent = [
        { speaker: "You", text: "Recent?" },
        { speaker: "Iris", text: "A." },
        { speaker: "Iris", text: "B." },
    ];
    const earlier = { speaker: "You", text: "Older?".repeat(30) };
    const saved = [greeting, ...Array(40).fill(earlier), { speaker: "Iris", text: "Old." }, ...recent];
    installFlatDatabase({
        language: "en",
        aiModel: "claude-sonnet-4-6",
        subModel: "gpt4o-chatgpt",
        irisDialogue: saved,
        maxContext,
        maxResponse: 30,
    });
    activeMainProfile.maxContext = 20000;
    vi.mocked(tokenizer.countTokensInScope).mockImplementation(async (text, scope) => {
        const choice = selectTokenizer(scope);
        return choice.kind === "family" && choice.family === "claude" ? Math.ceil(text.length / 2) : text.length;
    });
    vi.mocked(requestChatData).mockResolvedValueOnce({ type: "success", result: "Answer." });
    await openIris();
    enterPrompt("Latest?");
    sendButton().click();
    await vi.runAllTimersAsync();
    flushSync();

    // At one GPT token per character the recent turn costs 26 including framing (14 for its two
    // Iris lines alone), and the next older user turn costs 185. Fixed prompt/tools/question/reply
    // take 139, leaving 81 tokens (fits recent, drops earlier) or 20 tokens (fits only half-turn,
    // so the whole turn is dropped rather than truncated).
    expect(vi.mocked(requestChatData).mock.calls[0][0].formated).toEqual([
        { role: "system", content: "Iris prompt" },
        ...(maxContext === 220
            ? [
                  { role: "user", content: "Recent?" },
                  { role: "assistant", content: "A." },
                  { role: "assistant", content: "B." },
              ]
            : []),
        { role: "user", content: "Latest?" },
    ]);
    expect(alertToast).toHaveBeenCalledTimes(maxContext === 220 ? 0 : 1);
    expect(settings.ui.irisDialogue).toEqual([
        ...saved,
        { speaker: "You", text: "Latest?" },
        { speaker: "Iris", text: "Answer." },
    ]);
});

it.each([
    ["claude", "claude"],
    ["unsupported", "o200k_base"],
])("uses Iris's proxy tokenizer selection for %s", async (override, family) => {
    installFlatDatabase({
        language: "en",
        aiModel: "gpt4o",
        subModel: "reverse_proxy",
        maxContext: 32000,
        irisDialogue: [greeting],
    });
    activeMainProfile.customTokenizer = "llama";
    profileForSlot(activeModelPreset.subSlot).customTokenizer = override;
    await openIris();
    enterPrompt("Latest?");
    sendButton().click();
    await vi.runAllTimersAsync();

    const scope = vi.mocked(tokenizer.countTokensInScope).mock.calls[0][1];
    expect(scope.aiModel).toBe("reverse_proxy");
    expect(selectTokenizer(scope)).toEqual({ kind: "family", family });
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

it("keeps the Iris input and dialogue when a needed plugin is withheld, alerting without a request", async () => {
    settings.plugins = [pluginFixture("notes", { displayName: "Reading Notes", neededForAuxRequests: true })];
    await setPluginOffHere("notes", true);
    const message = auxRequestRefusal();
    expect(message).toContain("Reading Notes");
    await openIris();
    const dialogue = target.textContent;
    enterPrompt("  Explain this scene  ");
    sendButton().click();
    await vi.runAllTimersAsync();
    flushSync();

    expect(alertError).toHaveBeenCalledExactlyOnceWith(message);
    expect(input().value).toBe("  Explain this scene  ");
    expect(input().disabled).toBe(false);
    expect(target.textContent).toBe(dialogue);
    expect(settings.ui.irisDialogue).toEqual([greeting]);
    expect(requestChatData).not.toHaveBeenCalled();
});
