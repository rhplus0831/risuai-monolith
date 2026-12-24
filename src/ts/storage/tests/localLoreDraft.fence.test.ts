// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The lore draft's generation fence (`docs/structure/chat-store.md` "Whole-chat writers"):
// over the real chat module, a change of the selected chat's local lorebook draft is saved through
// `setChatMeta`, but while a send of this tab (a `localSends` entry) or a job this tab follows
// (`followedJobs`) runs in the chat it is refused with the `chatGenerating` notice and undone in the
// copy, and nothing is written when the fence drops.

const mocks = vi.hoisted(() => ({ alertError: vi.fn() }));

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: mocks.alertError,
    }),
);
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("src/ts/parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());

import { language } from "src/lang";
import { chatStatusKey } from "src/ts/process/chatStatus.svelte";
import { noteGenerationFrame, resetGenerationProgress } from "src/ts/process/generationProgress.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { followedJobs } from "src/ts/process/serverCommands";
import { createChatFieldDraft } from "../chatFieldDraft.svelte";
import { findChat, selectChat, setChatMeta, setChatWorkListener, type ChatRef } from "../chatStore.svelte";
import type { loreBook } from "../database.svelte";
import { selectCharacter } from "../selection.svelte";
import { useLocalLoreDraft } from "../localLoreDraft.svelte";
import { installFlatDatabaseWithChats } from "./installFlatDatabase";

const ref: ChatRef = { chaId: "c", chatId: "k" };
const entry = (content: string): loreBook => ({
    key: "k",
    secondkey: "",
    insertorder: 100,
    comment: "entry",
    content,
    mode: "normal",
    alwaysActive: false,
    selective: false,
});
const chatWork = vi.fn();
const stored = () => findChat(ref)?.localLore.map((lore) => lore.content);
const follow = (target: ChatRef | null) =>
    followedJobs.set(target ? new Map([["job-1", chatStatusKey(target)]]) : new Map());
/** The sends begun on the registry, released at the test's end at the latest. */
const releases: (() => void)[] = [];
const send = (target: ChatRef) => {
    const release = beginLocalSend(target)!;
    expect(release).not.toBeNull();
    releases.push(release);
    flushSync();
    return release;
};

beforeEach(() => {
    mocks.alertError.mockClear();
    chatWork.mockClear();
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: "c",
                type: "character",
                name: "C",
                chatPage: 0,
                chats: [{ id: "k", name: "K", note: "", localLore: [entry("first")], message: [] }],
            },
        ],
    } as any);
    selectCharacter("c");
    selectChat("c", "k");
    setChatWorkListener(chatWork);
    follow(null);
    flushSync();
});

afterEach(() => {
    setChatWorkListener(null);
    resetGenerationProgress();
    follow(null);
    for (const release of releases.splice(0)) {
        release();
    }
});

describe("localLoreDraft's write fence", () => {
    it("saves a change of the draft when nothing runs in the chat", () => {
        const draft = useLocalLoreDraft();
        flushSync();
        expect(draft.value.map((lore) => lore.content)).toEqual(["first"]);
        draft.value[0].content = "first, edited";
        flushSync();
        expect(stored()).toEqual(["first, edited"]);
        expect(chatWork).toHaveBeenCalled();
        expect(mocks.alertError).not.toHaveBeenCalled();
    });

    it("gives an entry an id in the open editing copy when it is first edited, and leaves the untouched ones as stored", () => {
        const untouched = entry("untouched");
        const link = { ...entry(""), mode: "child" as const, id: "owner-entry" };
        setChatMeta(ref, { localLore: [entry("first"), untouched, link] });
        const draft = useLocalLoreDraft();
        flushSync();
        const row = draft.value[0];
        row.content = "first, e";
        flushSync();
        const id = findChat(ref)!.localLore[0].id;
        expect(id).toEqual(expect.any(String));
        // The same row object: its editor keeps the focus and the text while the person types on.
        expect(draft.value[0]).toBe(row);
        row.content = "first, edited";
        draft.value[2].alwaysActive = true;
        draft.value.push(entry("added"));
        flushSync();
        const saved = findChat(ref)!.localLore;
        expect(saved.slice(0, 3)).toEqual([
            { ...entry("first, edited"), id },
            untouched,
            { ...link, alwaysActive: true },
        ]);
        expect(saved[3]).toEqual({ ...entry("added"), id: expect.any(String) });
        expect(draft.value).toEqual(saved);
    });

    it("retains own __proto__ data when editing a different field of a local lore entry", () => {
        const extentions = JSON.parse('{"__proto__":{"x":1},"risu_case_sensitive":false}');
        setChatMeta(ref, { localLore: [{ ...entry("Imported lore"), extentions }] });
        const draft = useLocalLoreDraft();
        flushSync();
        expect(JSON.stringify(draft.value[0].extentions)).toBe(JSON.stringify(extentions));
        expect(Object.hasOwn(draft.value[0].extentions!, "__proto__")).toBe(true);

        draft.value[0].content = "Edited lore";
        flushSync();
        const edited = findChat(ref)!.localLore[0];
        expect(edited.content).toBe("Edited lore");
        expect(Object.hasOwn(edited.extentions!, "__proto__")).toBe(true);
        expect(Object.getPrototypeOf(edited.extentions)).toBe(Object.prototype);
        expect(JSON.stringify(edited.extentions)).toBe(JSON.stringify(extentions));
    });

    it("shares local lore synchronization across mounts and reloads the store on remount", async () => {
        const field = createChatFieldDraft<loreBook>(
            (chat) => chat.localLore,
            (ref, localLore) => setChatMeta(ref, { localLore }),
        );
        const target = document.createElement("div");
        const editor = () => ({ draft: field.useDraft() });
        const editors = new Set([mount(editor, { target }), mount(editor, { target })]);
        const close = async (component: ReturnType<typeof editor>) => {
            await unmount(component);
            editors.delete(component);
            flushSync();
        };

        try {
            const [first, second] = editors;
            flushSync();
            const draft = first.draft;
            expect(second.draft).toBe(draft);
            expect(draft.value[0].content).toBe("first");
            // A handler can reuse the active editor's draft outside component initialization.
            expect(field.useDraft()).toBe(draft);

            await close(first);
            setChatMeta(ref, { localLore: [entry("External edit with one editor left")] });
            flushSync();
            expect(draft.value[0].content).toBe("External edit with one editor left");
            await close(second);

            const closedValue = draft.value;
            setChatMeta(ref, { localLore: [entry("External edit while closed")] });
            flushSync();
            expect(draft.value).toBe(closedValue);
            chatWork.mockClear();
            draft.value.push(entry("Unobserved edit"));
            flushSync();
            expect(chatWork).not.toHaveBeenCalled();

            const reopened = mount(editor, { target });
            editors.add(reopened);
            flushSync();
            expect(reopened.draft.value).toEqual([entry("External edit while closed")]);
            expect(chatWork).not.toHaveBeenCalled();
            reopened.draft.value[0].content = "Saved after remount";
            flushSync();
            expect(stored()).toEqual(["Saved after remount"]);
        } finally {
            for (const component of editors) await close(component);
        }
    });

    it("refuses a change with the notice while a job this tab follows runs, undoes it, and replays nothing when the job ends", () => {
        const draft = useLocalLoreDraft();
        flushSync();
        follow(ref);
        flushSync();
        chatWork.mockClear();

        draft.value[0].content = "during the job";
        flushSync();
        expect(mocks.alertError).toHaveBeenCalledWith(language.chatGenerating);
        expect(draft.value.map((lore) => lore.content)).toEqual(["first"]);
        expect(stored()).toEqual(["first"]);
        expect(chatWork).not.toHaveBeenCalled();

        draft.value.push(entry("added during the job") as any);
        flushSync();
        expect(draft.value).toHaveLength(1);
        expect(mocks.alertError).toHaveBeenCalledTimes(2);

        follow(null);
        flushSync();
        expect(stored()).toEqual(["first"]);
        expect(chatWork).not.toHaveBeenCalled();

        draft.value[0].content = "after the job";
        flushSync();
        expect(stored()).toEqual(["after the job"]);
    });

    it("is fenced by this tab's own send of the chat only", () => {
        const draft = useLocalLoreDraft();
        flushSync();
        send({ chaId: "c", chatId: "other" });
        draft.value[0].content = "other chat sending";
        flushSync();
        expect(stored()).toEqual(["other chat sending"]);

        const release = send(ref);
        draft.value[0].content = "this chat sending";
        flushSync();
        expect(mocks.alertError).toHaveBeenCalledWith(language.chatGenerating);
        expect(draft.value[0].content).toBe("other chat sending");
        expect(stored()).toEqual(["other chat sending"]);

        // The send's end opens the fence again, with nothing replayed.
        release();
        flushSync();
        expect(stored()).toEqual(["other chat sending"]);
        draft.value[0].content = "after the send";
        flushSync();
        expect(stored()).toEqual(["after the send"]);
        expect(mocks.alertError).toHaveBeenCalledTimes(1);
    });

    it("skips unchanged lore on preview progress, refuses edits during the preview and saves after it ends", () => {
        const draft = useLocalLoreDraft();
        flushSync();
        // A full copy reads this untouched field regardless of how the draft is serialized.
        const { comment } = draft.value[0];
        let reads = 0;
        draft.value[0] = {
            ...draft.value[0],
            content: "before the preview",
            get comment() {
                reads++;
                return comment;
            },
        };
        flushSync();
        expect(reads).toBeGreaterThan(0);
        expect(stored()).toEqual(["before the preview"]);
        chatWork.mockClear();
        reads = 0;

        const job = { jobId: "preview", characterId: ref.chaId, chatId: ref.chatId };
        for (const at of [1, 2, 3]) {
            noteGenerationFrame({ ...job, state: "running", kind: "preview", clientId: "other-tab", startedAt: 1, at });
            flushSync();
        }
        expect(reads).toBe(0);

        draft.value[0].content = "during the preview";
        flushSync();
        expect(mocks.alertError).toHaveBeenCalledWith(language.chatGenerating);
        expect(draft.value[0].content).toBe("before the preview");
        expect(stored()).toEqual(["before the preview"]);
        expect(chatWork).not.toHaveBeenCalled();

        noteGenerationFrame({ ...job, state: "ended" });
        flushSync();
        expect(chatWork).not.toHaveBeenCalled();
        draft.value[0].content = "after the preview";
        flushSync();
        expect(stored()).toEqual(["after the preview"]);
        expect(chatWork).toHaveBeenCalled();
    });
});
