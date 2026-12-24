// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import { get, type Writable } from "svelte/store";
import { afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi, type MockInstance } from "vitest";
import { MAX_CHAT_MEMOS } from "../../../shared/chatMemos.ts";
import type { Chat, ChatMemo } from "../../../shared/database.ts";
import { language } from "src/lang";
import { alertConfirm, alertSelect, alertError, doingAlert, terminalNotice } from "src/ts/alert";
import * as jumps from "src/ts/messageSearch.svelte";
import { hostMode } from "src/ts/network/remoteHost";
import * as chatStore from "src/ts/storage/chatStore.svelte";
import { guardEditorDrafts } from "src/ts/storage/editorDraftGuard.svelte";
import * as selection from "src/ts/storage/selection.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { loadedStore, memoPanelOpen, openPersonaList } from "src/ts/stores.svelte";
import { discardEditorDraft, editorDrafts } from "src/ts/gui/editorDrafts.svelte";
import { press } from "src/ts/tests/pointerPress";
import MemoPanel from "./MemoPanel.svelte";

vi.mock("src/ts/alert", async () => {
    const { writable } = await import("svelte/store");
    return (await import("src/ts/tests/alertMock")).createAlertMock({ terminalNotice: writable(null) });
});

const ref = { chaId: "c", chatId: "k" };
const labels = language.chatMemos;
const original = { text: "Original memo", createdAt: 100, updatedAt: 100 } satisfies ChatMemo;
const other = { text: "Newer memo", createdAt: 200, updatedAt: 200 } satisfies ChatMemo;
const plainText = "  **keep this**\n<b>as typed</b> {{user}}  ";
const chat = (id: string, memos?: Chat["memos"]): Chat => ({
    id,
    name: id,
    note: "",
    localLore: [],
    message: [{ chatId: "message-1", role: "char", data: "Old reply" }],
    memos,
});
let App: typeof import("../../App.svelte").default;
let target: HTMLDivElement;
let instance: ReturnType<typeof mount> | undefined;
let merge: MockInstance<typeof chatStore.mergeChatMeta>;
let openChat: MockInstance<typeof selection.setChatOpen>;
let jump: MockInstance<typeof jumps.requestMessageJump>;

beforeAll(async () => {
    // Import the shell once, outside a test's controlled clock; loadedStore keeps the transcript unmounted.
    ({ default: App } = await import("../../App.svelte"));
});

function install(memos?: Chat["memos"], otherMemos?: Chat["memos"]) {
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: "c",
                type: "character",
                name: "Mira",
                firstMessage: "",
                chats: [chat("k", memos), chat("other", otherMemos)],
            },
        ],
    });
    selection.selectCharacter("c");
    chatStore.selectChat("c", "k");
    selection.selection.chatOpen = false;
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    vi.mocked(alertConfirm).mockReset().mockResolvedValue(false);
    vi.mocked(alertError).mockClear();
    vi.mocked(alertSelect).mockReset().mockResolvedValue("0");
    vi.mocked(doingAlert).mockReturnValue(false);
    (terminalNotice as Writable<string | null>).set(null);
    openPersonaList.set(false);
    loadedStore.set(false);
    install();
    merge = vi.spyOn(chatStore, "mergeChatMeta");
    openChat = vi.spyOn(selection, "setChatOpen");
    jump = vi.spyOn(jumps, "requestMessageJump").mockImplementation(() => 1);
    memoPanelOpen.set(true);
    target = document.createElement("div");
    document.body.append(target);
});

afterEach(async () => {
    if (instance) await unmount(instance);
    instance = undefined;
    memoPanelOpen.set(false);
    openPersonaList.set(false);
    (terminalNotice as Writable<string | null>).set(null);
    target.remove();
    for (const record of editorDrafts.records) discardEditorDraft(record.id);
    vi.restoreAllMocks();
    vi.clearAllTimers();
    vi.useRealTimers();
});

function open(shell = false) {
    instance = mount(shell ? App : MemoPanel, { target });
    flushSync();
}
async function openApp() {
    open(true);
    await vi.dynamicImportSettled();
    flushSync();
}
const dialog = () => target.querySelector<HTMLElement>(`[role="dialog"][aria-label="${labels.title}"]`);
const buttons = (label: string) =>
    [...target.querySelectorAll<HTMLButtonElement>("button")].filter(
        (button) =>
            button.getAttribute("aria-label") === label ||
            button.title === label ||
            button.textContent?.trim() === label,
    );
const button = (label: string, index = 0) => {
    const found = buttons(label)[index];
    expect(found, `button: ${label}`).toBeDefined();
    return found;
};
function click(element: HTMLElement) {
    element.click();
    flushSync();
}
const editor = () => target.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${labels.text}"]`)!;
async function type(text: string) {
    editor().value = text;
    editor().dispatchEvent(new Event("input", { bubbles: true }));
    // Let the binding finish its post-input tick before the next user action removes the editor.
    await tick();
    flushSync();
}
async function settle() {
    await vi.advanceTimersByTimeAsync(0);
    await tick();
    flushSync();
}
function escape() {
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    (editor() ?? dialog())!.dispatchEvent(event);
    flushSync();
    return event;
}

it.each(["revert", "save", "discard", "unmount"] as const)(
    "holds unload only for changed memo text and releases exactly once on %s",
    async (finish) => {
        const release = vi.fn();
        const hold = vi.fn(() => release);
        onTestFinished(guardEditorDrafts(hold));
        install({ original });
        open();
        click(button(labels.edit));
        expect(editor().value).toBe(original.text);
        expect(hold).not.toHaveBeenCalled();
        await type("Unsaved memo");
        await type("Unsaved memo edited again");
        expect(hold).toHaveBeenCalledOnce();
        expect(release).not.toHaveBeenCalled();
        if (finish === "revert") await type(original.text);
        else if (finish === "save") click(button(labels.save));
        else if (finish === "discard") click(button(labels.cancel));
        else {
            await unmount(instance!);
            instance = undefined;
            flushSync();
            // The text stays in the list of unsaved drafts, so closing the page would still lose it.
            expect(release).not.toHaveBeenCalled();
            discardEditorDraft(editorDrafts.records[0].id);
            flushSync();
        }
        expect(release).toHaveBeenCalledOnce();
        expect(chatStore.findChat(ref)?.memos?.original.text).toBe(
            finish === "save" ? "Unsaved memo edited again" : original.text,
        );
        if (instance) await unmount(instance);
        instance = undefined;
        expect(hold).toHaveBeenCalledOnce();
        expect(release).toHaveBeenCalledOnce();
    },
);

it("shows the empty state and explains that memos are not in the prompt", () => {
    open();
    expect(dialog()?.getAttribute("aria-modal")).toBe("true");
    expect(dialog()?.textContent).toContain(labels.empty);
    expect(dialog()?.textContent).toContain(labels.notInPrompt);
    expect(button(labels.add).disabled).toBe(false);
});

it("disables the previous memo cards while a newer window reloads their map", () => {
    install({ original });
    vi.spyOn(chatStore, "chatWindow").mockReturnValue({
        startIndex: 1,
        totalMessages: 2,
        hasOlder: true,
        hasNewer: false,
        omittedMeta: ["memos"],
        memoCount: 1,
        oocCount: 0,
    });
    const hydrate = vi.spyOn(chatStore, "ensureChatMetaLoaded").mockResolvedValue(undefined);
    open();
    expect(hydrate).toHaveBeenCalledWith(ref, ["memos"]);
    for (const label of [labels.add, labels.pin, labels.edit, labels.delete]) {
        expect(button(label).disabled, label).toBe(true);
    }
    expect(merge).not.toHaveBeenCalled();
});

it("adds, cancels and edits plain text with only one editor at a time", async () => {
    install({ original, other });
    open();
    click(button(labels.add));
    expect(editor().value).toBe("");
    // The new editor precedes every existing card in reading order.
    expect(editor().compareDocumentPosition(button(labels.edit)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button(labels.add).disabled).toBe(true);
    for (const action of [labels.edit, labels.delete]) {
        expect(buttons(action)).toHaveLength(2);
        expect(buttons(action).every((item) => item.disabled)).toBe(true);
    }
    await type("Discard this new memo");
    click(button(labels.cancel));
    expect(editor()).toBeNull();
    expect(merge).not.toHaveBeenCalled();
    expect(chatStore.findChat(ref)?.memos).toEqual({ original, other });

    click(button(labels.add));
    await type(plainText);
    click(button(labels.save));
    expect(editor()).toBeNull();
    const added = Object.entries(chatStore.findChat(ref)!.memos!).find(([id]) => id !== "original" && id !== "other")!;
    expect(added).toBeDefined();
    const [id] = added;
    expect(merge).toHaveBeenLastCalledWith(ref, "memos", {
        [id]: { text: plainText, createdAt: 1000, updatedAt: 1000 },
    });
    expect([...dialog()!.querySelectorAll("div")].some((node) => node.textContent === plainText)).toBe(true);
    expect(dialog()?.querySelector("b, strong")).toBeNull();

    click(button(labels.edit));
    expect(editor().value).toBe(plainText);
    await type("Canceled edit");
    click(button(labels.cancel));
    expect(chatStore.findChat(ref)?.memos?.[id].text).toBe(plainText);
    click(button(labels.edit));
    await type("Saved edit\nsecond line");
    vi.setSystemTime(2000);
    click(button(labels.save));
    expect(editor()).toBeNull();
    expect(chatStore.findChat(ref)?.memos).toEqual({
        original,
        other,
        [id]: { text: "Saved edit\nsecond line", createdAt: 1000, updatedAt: 2000 },
    });
    expect(merge).toHaveBeenCalledTimes(2);
});

it("renders memo formatting when the Markdown checkbox is enabled and keeps the editor raw", () => {
    const text = [
        "# Trip notes",
        "",
        "*Remember* {{user}}",
        "",
        "| Item |",
        "| --- |",
        "| Map |",
        "",
        "3. Pack a bag",
    ].join("\n");
    install({ original: { ...original, text } });
    open();
    const panel = dialog()!;
    const checkbox = [...panel.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((input) =>
        [...(input.labels ?? [])].some((label) => label.textContent?.trim() === labels.markdown),
    );

    expect(settings.ui.memoMarkdown).toBeUndefined();
    expect(checkbox?.checked).toBe(false);
    expect(panel.textContent).toContain(text);
    expect(panel.querySelector("h1")).toBeNull();

    click(checkbox!);
    expect(settings.ui.memoMarkdown).toBe(true);
    expect(checkbox?.checked).toBe(true);
    expect(panel.querySelector("h1")?.textContent).toBe("Trip notes");
    expect(panel.querySelector("em")?.textContent).toBe("Remember");
    expect(panel.textContent).toContain("Remember {{user}}");
    expect([...panel.querySelectorAll("table th, table td")].map((cell) => cell.textContent)).toEqual(["Item", "Map"]);
    const list = panel.querySelector("ol");
    expect(list?.getAttribute("start")).toBe("3");
    expect(list?.querySelector("li")?.textContent).toBe("Pack a bag");

    click(button(labels.edit));
    expect(editor().value).toBe(text);
});

it("keeps rendered Markdown when pinning a card and updates a changed card", () => {
    install({ original, other });
    settings.ui.memoMarkdown = true;
    open();
    const paragraph = (text: string) => [...dialog()!.querySelectorAll("p")].find((node) => node.textContent === text);
    const originalBody = paragraph(original.text)!;
    const otherBody = paragraph(other.text)!;
    expect(originalBody).toBeDefined();
    expect(otherBody).toBeDefined();

    click(button(labels.pin, 1));
    expect(button(labels.unpin)).toBeDefined();
    expect(originalBody.isConnected).toBe(true);
    expect(otherBody.isConnected).toBe(true);
    expect(dialog()?.textContent).toContain(original.text);
    expect(dialog()?.textContent).toContain(other.text);

    chatStore.mergeChatMeta(ref, "memos", { other: { ...other, text: "**Changed**" } });
    flushSync();
    expect(dialog()?.querySelector("strong")?.textContent).toBe("Changed");
    expect(originalBody.isConnected).toBe(true);
});

it("strips script, style, form and link markup from Markdown memo cards", () => {
    // Happy DOM can skip later siblings after DOMPurify removes an element.
    install({
        script: { ...original, text: "Script sample\n\n<script>void 0</script>" },
        style: { ...original, text: "Style sample\n\n<style>p { color: red }</style>" },
        form: { ...original, text: '<form><button type="button">Form action</button></form>' },
        link: { ...original, text: "[Memo reference](https://example.test/memo)" },
    });
    settings.ui.memoMarkdown = true;
    open();

    const panel = dialog()!;
    expect([...panel.querySelectorAll("p")].map((paragraph) => paragraph.textContent)).toContain("Memo reference");
    expect(panel.querySelector("script, style, form, a, [href]")).toBeNull();
});

it("keeps a refused save in the editor and shows its error", async () => {
    install({ original });
    open();
    click(button(labels.edit));
    await type("");
    click(button(labels.save));
    expect(alertError).toHaveBeenCalledWith(labels.errorEmpty);
    expect(editor()?.value).toBe("");
    expect(merge).not.toHaveBeenCalled();
    expect(chatStore.findChat(ref)?.memos).toEqual({ original });
    await type("Corrected memo");
    click(button(labels.save));
    expect(editor()).toBeNull();
    expect(chatStore.findChat(ref)?.memos?.original.text).toBe("Corrected memo");
});

function requestDelete() {
    let answer!: (yes: boolean) => void;
    vi.mocked(alertConfirm).mockReturnValueOnce(
        new Promise<boolean>((resolve) => {
            answer = resolve;
        }),
    );
    click(button(labels.delete));
    expect(merge).not.toHaveBeenCalled();
    expect(alertConfirm).toHaveBeenCalledWith(labels.confirmDelete);
    return answer;
}

it("deletes a card only after confirmation and preserves the other cards", async () => {
    install({ original, other });
    open();
    click(button(labels.delete));
    expect(alertConfirm).toHaveBeenCalledWith(labels.confirmDelete);
    await settle();
    expect(merge).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain(other.text);
    const answer = requestDelete();
    answer(true);
    await settle();
    expect(merge).toHaveBeenCalledExactlyOnceWith(ref, "memos", {}, ["other"]);
    expect(chatStore.findChat(ref)?.memos).toEqual({ original });
    expect(dialog()?.textContent).not.toContain(other.text);
    expect(dialog()?.textContent).toContain(original.text);
});

it("moves a pinned card before newer cards and restores creation order when unpinned", () => {
    install({ original, other });
    open();
    click(button(labels.pin, 1));
    expect(chatStore.findChat(ref)?.memos?.original.pinned).toBe(true);
    click(button(labels.edit));
    expect(editor().value).toBe(original.text);
    click(button(labels.cancel));
    click(button(labels.unpin));
    expect(chatStore.findChat(ref)?.memos?.original.pinned).not.toBe(true);
    click(button(labels.edit));
    expect(editor().value).toBe(other.text);
});

it("disables Add when the selected chat holds 200 memos", () => {
    install(Object.fromEntries(Array.from({ length: MAX_CHAT_MEMOS }, (_, index) => [`memo-${index}`, original])));
    open();
    expect(button(labels.add).disabled).toBe(true);
    click(button(labels.add));
    expect(editor()).toBeNull();
    expect(merge).not.toHaveBeenCalled();
});

it("shows current source text, leaves gone sources inert, and opens the chat before jumping and closing", () => {
    install({ original: { ...original, messageIds: ["message-1", "gone"] } });
    open();
    chatStore.setMessageText(ref, "message-1", "Updated\n  reply <b>plain</b>");
    flushSync();
    expect(button(labels.jumpToSource).textContent?.trim()).toBe("Mira: Updated reply <b>plain</b>");
    expect(button(labels.jumpToSource).querySelector("b")).toBeNull();
    const gone = [...dialog()!.querySelectorAll<HTMLElement>("span")].find(
        (node) => node.textContent === labels.sourceGone,
    )!;
    expect(gone).toBeDefined();
    click(gone);
    expect(jump).not.toHaveBeenCalled();
    expect(openChat).not.toHaveBeenCalled();
    expect(get(memoPanelOpen)).toBe(true);
    expect(buttons(labels.jumpToSource)).toHaveLength(1);
    const atJump: { chatOpen: boolean; panelOpen: boolean; openCalls: boolean[] }[] = [];
    jump.mockImplementation(() => {
        atJump.push({
            chatOpen: selection.selection.chatOpen,
            panelOpen: get(memoPanelOpen),
            openCalls: openChat.mock.calls.map(([open]) => open),
        });
        return 1;
    });
    click(button(labels.jumpToSource));
    expect(atJump).toEqual([{ chatOpen: true, panelOpen: true, openCalls: [true] }]);
    expect(jump).toHaveBeenCalledExactlyOnceWith(ref, "message-1");
    expect(get(memoPanelOpen)).toBe(false);
    expect(chatStore.findChat(ref)?.memos?.original.messageIds).toEqual(["message-1", "gone"]);
});

it.each(["keep", "discard"] as const)(
    "stays on a dirty source memo, then %s lets the source jump proceed",
    async (choice) => {
        install({ original: { ...original, messageIds: ["message-1"] } });
        open();
        click(button(labels.edit));
        await type("Unsaved source memo");
        click(button(labels.jumpToSource));
        await settle();
        const text = language.unsavedEditorDrafts;
        expect(alertSelect).toHaveBeenCalledWith([text.stay, text.keepAndLeave, text.discard], text.leaveQuestion);
        expect(get(memoPanelOpen)).toBe(true);
        expect(editor().value).toBe("Unsaved source memo");
        expect(openChat).not.toHaveBeenCalled();
        expect(jump).not.toHaveBeenCalled();
        vi.mocked(alertSelect).mockResolvedValueOnce(choice === "keep" ? "1" : "2");
        click(button(labels.jumpToSource));
        await settle();
        expect(openChat).toHaveBeenCalledExactlyOnceWith(true);
        expect(jump).toHaveBeenCalledExactlyOnceWith(ref, "message-1");
        expect(get(memoPanelOpen)).toBe(false);
        expect(merge).not.toHaveBeenCalled();
        expect(editorDrafts.records).toHaveLength(choice === "keep" ? 1 : 0);
        if (choice === "keep")
            expect(editorDrafts.records[0]).toMatchObject({
                value: { text: "Unsaved source memo" },
                state: "preserved",
            });
    },
);

it.each(["Close button", "scrim", "Escape"])(
    "Stay blocks %s, then Keep preserves the memo before closing",
    async (action) => {
        await openApp();
        click(button(labels.add));
        await type("Keep this draft");
        const close = () => {
            if (action === "Close button") click(button(labels.close));
            else if (action === "scrim") press(dialog()!.parentElement!);
            else escape();
        };
        close();
        await settle();
        expect(alertSelect).toHaveBeenCalledOnce();
        expect(get(memoPanelOpen)).toBe(true);
        expect(editor().value).toBe("Keep this draft");
        vi.mocked(alertSelect).mockResolvedValueOnce("1");
        close();
        await settle();
        expect(get(memoPanelOpen)).toBe(false);
        expect(dialog()).toBeNull();
        expect(merge).not.toHaveBeenCalled();
        expect(editorDrafts.records).toMatchObject([{ value: { text: "Keep this draft" }, state: "preserved" }]);
        expect(editorDrafts.records).toHaveLength(1);
    },
);

it("Discard closes a dirty memo without leaving a recovery copy", async () => {
    await openApp();
    click(button(labels.add));
    await type("Discard this draft");
    vi.mocked(alertSelect).mockResolvedValueOnce("2");
    click(button(labels.close));
    await settle();
    expect(get(memoPanelOpen)).toBe(false);
    expect(editorDrafts.records).toEqual([]);
    expect(merge).not.toHaveBeenCalled();
});

it("preserves a dirty memo before a forced selection change closes its panel", async () => {
    install({ original });
    await openApp();
    click(button(labels.edit));
    await type("Typed for the first chat");
    chatStore.selectChat("c", "other");
    flushSync();
    expect(get(memoPanelOpen)).toBe(false);
    expect(dialog()).toBeNull();
    expect(editorDrafts.records).toMatchObject([{ value: { text: "Typed for the first chat" }, state: "preserved" }]);
    expect(merge).not.toHaveBeenCalled();
    expect(alertSelect).not.toHaveBeenCalled();
    expect(chatStore.findChat(ref)?.memos).toEqual({ original });
});

it("leaves a dirty memo open without prompting on Escape in host mode", async () => {
    const previous = get(hostMode);
    hostMode.set(true);
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    try {
        open();
        click(button(labels.add));
        await type("Keep this draft");

        expect(escape().defaultPrevented).toBe(false);
        await settle();
        expect(alertConfirm).not.toHaveBeenCalled();
        expect(get(memoPanelOpen)).toBe(true);
        expect(editor()?.value).toBe("Keep this draft");
    } finally {
        hostMode.set(previous);
    }
});

it("yields Escape to alerts, terminal notices and binding layers, then closes before document handlers", () => {
    open();
    vi.mocked(doingAlert).mockReturnValue(true);
    escape();
    expect(get(memoPanelOpen)).toBe(true);
    vi.mocked(doingAlert).mockReturnValue(false);
    (terminalNotice as Writable<string | null>).set("Terminal notice");
    escape();
    expect(get(memoPanelOpen)).toBe(true);
    (terminalNotice as Writable<string | null>).set(null);
    openPersonaList.set(true);
    escape();
    expect(get(memoPanelOpen)).toBe(true);
    openPersonaList.set(false);
    const documentEscape = vi.fn();
    document.addEventListener("keydown", documentEscape);
    try {
        expect(escape().defaultPrevented).toBe(true);
        expect(get(memoPanelOpen)).toBe(false);
        expect(documentEscape).not.toHaveBeenCalled();
        expect(alertConfirm).not.toHaveBeenCalled();
    } finally {
        document.removeEventListener("keydown", documentEscape);
    }
});

it("closes on a chat switch and ignores a late deletion confirmation for the previous panel", async () => {
    // Both chats have the same memo ID, so neither may receive the pending deletion.
    install({ original }, { original: other });
    await openApp();
    expect(dialog()?.textContent).toContain(original.text);
    const answer = requestDelete();
    chatStore.selectChat("c", "other");
    flushSync();
    expect(get(memoPanelOpen)).toBe(false);
    expect(dialog()).toBeNull();

    answer(true);
    await settle();
    expect(chatStore.findChat(ref)?.memos).toEqual({ original });
    expect(chatStore.findChat({ chaId: "c", chatId: "other" })?.memos).toEqual({ original: other });
    expect(merge).not.toHaveBeenCalled();
});

it("App waits for the selected chat to load and keeps the panel closed after switching to a loading chat", async () => {
    const assemble = (loaded: string[]) =>
        chatStore.assembleChats(
            [{ chaId: "c" }],
            ["k", "other"].map((id) => ({
                characterId: "c",
                id,
                revision: "r1",
                trashedAt: null,
                ...(loaded.includes(id)
                    ? { data: chat(id, { original: { ...original, text: `Memo for ${id}` } }) }
                    : { name: id, fmIndex: -1 }),
            })),
            [{ characterId: "c", revision: "o1", ids: ["k", "other"] }],
        );
    assemble([]);
    expect(chatStore.selectedChat()).toBeNull();
    await openApp();
    expect(dialog()).toBeNull();
    expect(get(memoPanelOpen)).toBe(true);
    assemble(["k", "other"]);
    flushSync();
    await vi.dynamicImportSettled();
    flushSync();
    expect(dialog()?.textContent).toContain("Memo for k");
    chatStore.selectChat("c", "other");
    // Present the next chat's loading state in the same turn as selection, without starting transport I/O.
    assemble(["k"]);
    flushSync();
    expect(chatStore.selectedChat()).toBeNull();
    expect(dialog()).toBeNull();
    expect(get(memoPanelOpen)).toBe(false);
    assemble(["k", "other"]);
    flushSync();
    expect(chatStore.selectedChat()?.id).toBe("other");
    expect(dialog()).toBeNull();
    expect(get(memoPanelOpen)).toBe(false);
});

it("moves focus into the dialog on open and restores the opener on close without stealing moved focus", async () => {
    const opener = document.createElement("button");
    opener.textContent = "Open Memos";
    const other = document.createElement("button");
    other.textContent = "Other";
    document.body.append(opener, other);
    try {
        opener.focus();
        await openApp();
        expect(document.activeElement).toBe(dialog());

        escape();
        expect(dialog()).toBeNull();
        expect(document.activeElement).toBe(opener);

        // If focus already moved elsewhere before teardown, closing leaves that focus alone.
        opener.focus();
        memoPanelOpen.set(true);
        flushSync();
        expect(document.activeElement).toBe(dialog());
        other.focus();
        memoPanelOpen.set(false);
        flushSync();
        expect(dialog()).toBeNull();
        expect(document.activeElement).toBe(other);
    } finally {
        opener.remove();
        other.remove();
    }
});
