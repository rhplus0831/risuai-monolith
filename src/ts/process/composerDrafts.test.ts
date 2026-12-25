import { ASSET_LEASE_MS } from "../../../shared/assetLifecycle.ts";
import { IDBDatabase, IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    createDraftJournal,
    composerKey,
    JOURNAL_DB_NAME,
    MAX_JOURNAL_TOTAL_BYTES,
    type ComposerEntry,
    type DraftJournal,
} from "../storage/draftJournal";
import { createFakeLockManager } from "../storage/tests/fakeLockManager";
import { installFlatDatabaseWithChats } from "../storage/tests/installFlatDatabase";
import {
    acceptRemoteChat,
    applyRemoteCollection,
    forgetCharacter,
    seedChats,
    settleDeletedChat,
} from "../storage/chatStore.svelte";
import { composerSendText, createSendDrafts } from "./sendDraft";
import { createComposer } from "./composerDrafts.svelte";
import * as chatStore from "../storage/chatStore.svelte";
import * as draftJournals from "../storage/draftJournal";
import * as resourceSync from "../storage/resourceSync.svelte";
import { recoveryDrafts } from "../storage/recoveryDrafts.svelte";

// The chat screen's per-chat composer (`composerDrafts.svelte.ts`): the text, the translation
// draft, and the queued attachments stay with the chat they were typed in across chat switches,
// and a write that lands after an await (a slash command, a pasted image, the file button, a send
// recovery) goes to the chat captured before it, wherever that chat's draft lives now. Before, one
// component state served every chat: typed text carried over to the next chat, and a late write
// landed in whichever chat was selected then.

const a = "c\u0000a";
const b = "c\u0000b";

describe("createComposer", () => {
    it("keeps each chat's text, translation draft, and attachments across switches; a chat not typed in starts empty", () => {
        const composer = createComposer();
        composer.switchTo(a);
        composer.input = "typed in A";
        composer.translate = "A's translation";
        composer.files.push("asset-a");

        composer.switchTo(b);
        expect([composer.input, composer.translate, composer.files]).toEqual(["", "", []]);
        composer.input = "typed in B";

        composer.switchTo(a);
        expect([composer.input, composer.translate, composer.files]).toEqual([
            "typed in A",
            "A's translation",
            ["asset-a"],
        ]);
        // Edits after the return belong to A alone.
        composer.files.splice(0, 1);
        composer.switchTo(b);
        expect([composer.input, composer.files]).toEqual(["typed in B", []]);
        composer.switchTo(a);
        expect(composer.files).toEqual([]);
    });

    it("leaving a chat (to another, or to none) stashes its draft; switching to the shown chat again changes nothing", () => {
        const composer = createComposer();
        composer.switchTo(a);
        composer.input = "kept while away";
        composer.switchTo(null);
        expect(composer.input).toBe("");
        composer.input = "typed with no chat";
        composer.switchTo(a);
        expect(composer.input).toBe("kept while away");
        composer.switchTo(a);
        expect(composer.input).toBe("kept while away");
        // The draft typed with no chat shown is stashed under no chat: gone.
        composer.switchTo(null);
        expect(composer.input).toBe("");
    });

    it("at(key) is the live composer while that chat is shown, and its stashed draft after a switch", () => {
        const composer = createComposer();
        composer.switchTo(a);
        const draft = composer.at(a);
        draft.input = "/command";
        expect(composer.input).toBe("/command");

        // The chat switched while A's send awaited its command: A's late clear and B's composer are apart.
        composer.switchTo(b);
        composer.input = "typed in B";
        expect(draft.input).toBe("/command");
        draft.input = "";
        draft.files.push("pasted-into-a");
        draft.translate = "late translation";
        expect([composer.input, composer.translate, composer.files]).toEqual(["typed in B", "", []]);

        composer.switchTo(a);
        expect([composer.input, composer.translate, composer.files]).toEqual([
            "",
            "late translation",
            ["pasted-into-a"],
        ]);
        // The view follows the draft back into the live composer.
        draft.input += " more";
        expect(composer.input).toBe(" more");
        draft.files = [];
        expect(composer.files).toEqual([]);
    });

    it("a write to a chat never shown yet creates its draft, shown when that chat is", () => {
        const composer = createComposer();
        composer.switchTo(a);
        expect(composer.at(b).input).toBe("");
        composer.at(b).input = "restored into B";
        composer.at(b).files.push("b-asset");
        expect(composer.input).toBe("");
        composer.switchTo(b);
        expect([composer.input, composer.files]).toEqual(["restored into B", ["b-asset"]]);
    });
});

const T0 = 1_700_000_000_000;
const HOUR = 60 * 60 * 1000;
const checks = { landed: async () => false, inlayExists: async () => true };
const snapshot = (composer: ReturnType<typeof createComposer>) => ({
    input: composer.input,
    translate: composer.translate,
    files: [...composer.files],
});

// Only fake time advances: fake-indexeddb's tasks and the journal's deadlines use this clock.
async function drive<T>(promise: Promise<T>): Promise<T> {
    let done = false;
    const result = promise.finally(() => {
        done = true;
    });
    for (let step = 0; !done && step < 2000; step++) await vi.advanceTimersByTimeAsync(1);
    expect(done, "IndexedDB operation settled under the controlled clock").toBe(true);
    return result;
}
/** Lets writes and reads nobody waits for finish: IndexedDB needs turns of the real event loop. */
async function settle() {
    for (let turn = 0; turn < 50; turn++) await vi.advanceTimersByTimeAsync(1);
}

function openJournal(factory: IDBFactory): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const open = factory.open(JOURNAL_DB_NAME);
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
    });
}

/** Uses up the journal's size budget with one small row it cannot evict, so later writes are skipped. */
async function fillJournal(factory: IDBFactory): Promise<void> {
    const db = await openJournal(factory);
    try {
        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction("entries", "readwrite");
            tx.objectStore("entries").put({ format: 99, size: MAX_JOURNAL_TOTAL_BYTES }, "opaque");
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
        });
    } finally {
        db.close();
    }
}

async function row(factory: IDBFactory, key: string): Promise<ComposerEntry | undefined> {
    const db = await openJournal(factory);
    try {
        return await new Promise((resolve, reject) => {
            const request = db.transaction("entries").objectStore("entries").get(composerKey(key));
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    } finally {
        db.close();
    }
}

describe("durable composers", () => {
    let factory: IDBFactory;
    let journal: DraftJournal;
    let now: number;
    const mounted: ReturnType<typeof createComposer>[] = [];
    /** Beside an earlier composer this is a reload or another tab: a lost page never runs `destroy()`. */
    function composer(retryIdFor?: NonNullable<Parameters<typeof createComposer>[0]>["retryIdFor"]) {
        const value = createComposer({ journal, retryIdFor });
        mounted.push(value);
        return value;
    }
    /** The composer and its send ids, connected as in `DefaultChatScreen.svelte`. */
    const ref = { chaId: "c", chatId: "a" };
    function screen() {
        const sends = createSendDrafts();
        const value = createComposer({
            journal,
            epoch: () => "epoch",
            adopt: (_, send) => sends.adopt(ref, send),
            clearRetry: sends.clearRetry,
            retryIdFor: (_, draft) => sends.retryIdFor(ref, draft),
        });
        mounted.push(value);
        return { value, sends };
    }
    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        factory = new IDBFactory();
        now = T0;
        let ids = 0;
        journal = createDraftJournal({
            indexedDB: factory,
            locks: createFakeLockManager(),
            storage: () => sessionStorage,
            now: () => now,
            newId: () => `composer-test-${++ids}`,
            report: () => {},
        });
        expect(await drive(journal.start())).toBe(true);
    });
    afterEach(async () => {
        for (const value of mounted.splice(0)) value.destroy();
        // The page keeps closed screens' text and unwritten sends: drop both before the next test.
        for (const id of ["c", "other"]) forgetCharacter(id, { discard: true });
        await drive(journal.removeComposersOf("c"));
        await drive(journal.close());
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it.each([
        ["send", "stale"],
        ["clear", "stale"],
        ["send", "restored"],
        ["clear", "restored"],
        ["send", "edited after restore"],
        ["clear", "edited after restore"],
    ] as const)("lets tab A %s only its observed draft when %s", async (action, state) => {
        const tabA = composer();
        const tabB = composer();
        tabA.switchTo(a);
        tabB.switchTo(a);
        if (state === "stale") {
            tabA.input = "draft X";
            await drive(tabA.flush());
        }
        tabB.input = "draft Y";
        await drive(tabB.flush());
        if (state !== "stale") {
            await drive(tabA.restore(a, checks));
            expect(tabA.input).toBe("draft Y");
        }
        if (state === "edited after restore") {
            tabB.input = "newer draft Y";
            await drive(tabB.flush());
        }
        const newer = await drive(journal.readComposer(a));
        const sentText = tabA.input;
        if (action === "send")
            tabA.beginSend(a, { snapshot: { ...snapshot(tabA), draft: tabA.draft }, userMessageId: "tab-a-send" });
        tabA.input = "";
        await drive(tabA.flush());
        expect((await drive(row(factory, a)))?.value ?? null).toEqual(state === "restored" ? null : newer);
        if (action === "send")
            expect(await drive(journal.readComposerSend(a))).toMatchObject({
                input: sentText,
                userMessageId: "tab-a-send",
            });
    });

    it("holds unload while typing and awaiting durability, then releases on commit or empty input", async () => {
        const release = vi.fn();
        const hold = vi.spyOn(resourceSync, "holdUnloadWarning").mockReturnValue(release);
        const current = composer();
        current.switchTo(a);
        expect(hold).not.toHaveBeenCalled();
        let finish!: () => void;
        const gate = new Promise<void>((resolve) => {
            finish = resolve;
        });
        const put = journal.putComposer.bind(journal);
        const writing = vi.spyOn(journal, "putComposer").mockImplementationOnce(async (...args) => {
            await gate;
            return put(...args);
        });
        current.input = "unsaved";
        current.input += " text";
        expect(hold).toHaveBeenCalledOnce();
        const flushing = current.flush();
        expect(writing).toHaveBeenCalledOnce();
        expect(release).not.toHaveBeenCalled();
        expect(await drive(journal.readComposer(a))).toBeNull();
        finish();
        await drive(flushing);
        expect(await drive(journal.readComposer(a))).toMatchObject({ input: "unsaved text" });
        expect(release).toHaveBeenCalledOnce();
        current.input = "another edit";
        expect(hold).toHaveBeenCalledTimes(2);
        current.input = "";
        expect(release).toHaveBeenCalledTimes(2);
        await drive(current.flush());
        expect(await drive(journal.readComposer(a))).toBeNull();
        current.destroy();
        expect(release).toHaveBeenCalledTimes(2);
    });

    it.each([
        ["failed", "clear"],
        ["skipped", "remove"],
        ["absent", "clear"],
        ["absent", "remove"],
    ] as const)("keeps unload held with a %s journal until %s", async (outcome, finish) => {
        const release = vi.fn();
        const hold = vi.spyOn(resourceSync, "holdUnloadWarning").mockReturnValue(release);
        if (outcome !== "absent") vi.spyOn(journal, "putComposer").mockResolvedValue(outcome);
        const current = outcome === "absent" ? createComposer() : composer();
        if (outcome === "absent") mounted.push(current);
        current.switchTo(a);
        current.input = "only copy";
        await drive(current.flush());
        expect(hold).toHaveBeenCalledOnce();
        expect(release).not.toHaveBeenCalled();
        expect(await drive(journal.readComposer(a))).toBeNull();
        if (finish === "clear") current.input = "";
        else forgetCharacter("c", { discard: true });
        expect(release).toHaveBeenCalledOnce();
        current.destroy();
        expect(release).toHaveBeenCalledOnce();
    });

    it("journals draft-only edits across switches and reloads and defaults old rows to an empty draft", async () => {
        const first = composer();
        first.switchTo(a);
        first.draft = "only draft text";
        first.switchTo(b);
        first.at(a).draft = "edited while away";
        first.switchTo(a);
        expect(first.draft).toBe("edited while away");
        await drive(first.flush());
        expect(await drive(journal.readComposer(a))).toMatchObject({
            input: "",
            draft: "edited while away",
            translate: "",
            files: [],
        });
        const reloaded = composer();
        reloaded.switchTo(a);
        await drive(reloaded.restore(a, checks));
        expect(reloaded.draft).toBe("edited while away");
        expect(reloaded.input).toBe("");
        await drive(journal.putComposer(b, { input: "legacy main", translate: "legacy translation", files: [] }));
        reloaded.switchTo(b);
        await drive(reloaded.restore(b, checks));
        expect(reloaded.draft).toBe("");
        expect(reloaded.input).toBe("legacy main");
    });

    it("hands off and reloads a failed draft send with all four parts, sent text and retry identity", async () => {
        const ref = { chaId: "c", chatId: "a" };
        const saved = { input: "original", draft: "converted", translate: "translation", files: ["first", "second"] };
        const first = composer();
        first.switchTo(a);
        Object.assign(first, saved);
        first.beginSend(a, { snapshot: saved, userMessageId: "draft-message", sent: "draft" });
        Object.assign(first, { input: "", draft: "", translate: "", files: [] });
        await drive(first.flush());
        first.settleSend(a, "draft-message", false);
        expect(await drive(journal.readComposerSend(a))).toEqual({
            ...saved,
            state: "sending",
            userMessageId: "draft-message",
            sent: "draft",
        });
        first.destroy();
        const sends = createSendDrafts();
        const reloaded = composer((_, value) => sends.retryIdFor(ref, value));
        reloaded.switchTo(a);
        const recovery = await drive(reloaded.restore(a, checks));
        expect(recovery).toEqual({
            text: "converted{{inlayed::first}}{{inlayed::second}}",
            userMessageId: "draft-message",
            composer: saved,
        });
        expect({ ...snapshot(reloaded), draft: reloaded.draft }).toEqual(saved);
        expect(await drive(journal.readComposerSend(a))).toBeNull();
        expect(await drive(journal.readComposer(a))).toMatchObject({
            ...saved,
            userMessageId: "draft-message",
            sent: "draft",
        });
        sends.adopt(ref, {
            input: recovery!.text,
            userMessageId: recovery!.userMessageId,
            composer: recovery!.composer,
        });
        reloaded.input = "original edited independently";
        reloaded.translate = "translation edited independently";
        await drive(reloaded.flush());
        expect(await drive(journal.readComposer(a))).toMatchObject({ userMessageId: "draft-message", sent: "draft" });
        reloaded.draft = "edited draft";
        await drive(reloaded.flush());
        const edited = await drive(journal.readComposer(a));
        expect(edited).not.toHaveProperty("userMessageId");
        expect(edited).not.toHaveProperty("sent");
    });

    it("places a failed draft snapshot intact and keeps ordinary failed-send placement beside queued attachments", async () => {
        const ref = { chaId: "c", chatId: "a" };
        const sends = createSendDrafts();
        const first = composer((_, value) => sends.retryIdFor(ref, value));
        first.switchTo(a);
        const saved = { input: "original", draft: "converted", translate: "translation", files: ["attachment"] };
        const send = { input: "converted{{inlayed::attachment}}", userMessageId: "draft-message", composer: saved };
        await drive(
            journal.putComposerSend(a, {
                ...saved,
                state: "sending",
                sent: "draft",
                userMessageId: send.userMessageId,
            }),
        );
        sends.adopt(ref, send);
        first.placeSend(a, send);
        expect({ ...snapshot(first), draft: first.draft }).toEqual(saved);
        expect(await drive(journal.readComposerSend(a))).toBeNull();
        expect(await drive(journal.readComposer(a))).toMatchObject({
            ...saved,
            sent: "draft",
            userMessageId: "draft-message",
        });
        first.switchTo(b);
        first.files = ["queued later"];
        first.placeSend(b, { input: "ordinary{{inlayed::old-file}}", userMessageId: "ordinary-message" });
        expect({ ...snapshot(first), draft: first.draft }).toEqual({
            input: "ordinary{{inlayed::old-file}}",
            draft: "",
            translate: "",
            files: ["queued later"],
        });
    });

    it("brings back a failed send's text and attachment after each reopening while the journal skips every write", async () => {
        await drive(fillJournal(factory));
        const saved = { input: "original", translate: "", files: ["attachment"] };
        const first = composer();
        first.switchTo(a);
        Object.assign(first, saved);
        first.beginSend(a, { snapshot: { ...saved, draft: "" }, userMessageId: "failed-message" });
        Object.assign(first, { input: "", files: [] });
        await drive(first.flush());
        first.settleSend(a, "failed-message", false);
        expect(first.placeSend(a, { input: composerSendText(saved), userMessageId: "failed-message" })).toBe(true);
        await drive(first.flush());
        first.destroy();
        for (let reopening = 1; reopening <= 2; reopening++) {
            const claims = await drive(journal.listComposerValues());
            expect(claims!.map(({ files }) => files)).toEqual([["attachment"]]);
            const reopened = composer();
            reopened.switchTo(a);
            await drive(reopened.restore(a, checks));
            // As the closed screen showed it: placed into the main box with its attachment's marker.
            expect(snapshot(reopened)).toEqual({ input: composerSendText(saved), translate: "", files: [] });
            await drive(reopened.flush());
            reopened.destroy();
        }
        expect(await drive(row(factory, a))).toBeUndefined();
    });

    it("drops a landed draft hand-off and lets later draft-only typing win over a failed hand-off", async () => {
        const handoff = {
            input: "original",
            draft: "sent draft",
            translate: "translation",
            files: ["attachment"],
            state: "sending" as const,
            sent: "draft" as const,
            userMessageId: "draft-message",
        };
        await drive(journal.putComposerSend(a, handoff));
        const first = composer();
        first.switchTo(a);
        expect(await drive(first.restore(a, { ...checks, landed: async () => true }))).toBeUndefined();
        expect(await drive(journal.readComposerSend(a))).toBeNull();
        expect({ ...snapshot(first), draft: first.draft }).toEqual({ input: "", draft: "", translate: "", files: [] });
        await drive(journal.putComposerSend(a, handoff));
        first.draft = "typed during send";
        await drive(first.flush());
        // A live draft-only composer is occupied too.
        await drive(first.restore(a, checks));
        expect(first.draft).toBe("typed during send");
        const reloaded = composer();
        reloaded.switchTo(a);
        expect(await drive(reloaded.restore(a, checks))).toBeUndefined();
        expect(reloaded.draft).toBe("typed during send");
        expect(reloaded.input).toBe("");
        expect(await drive(journal.readComposerSend(a))).toEqual(handoff);
    });

    it("keeps only the new original of a landed legacy draft that shares its hand-off's id", async () => {
        const saved = {
            input: "First original",
            draft: "Same reviewed text",
            translate: "",
            files: [],
            sent: "draft" as const,
            userMessageId: "landed-message",
        };
        expect(await drive(journal.putComposerSend(a, { ...saved, state: "sending" }))).toBe("written");
        expect(await drive(journal.putComposer(a, { ...saved, input: "Newer original" }))).toBe("written");

        const reloaded = composer();
        reloaded.switchTo(a);
        await drive(reloaded.restore(a, { ...checks, landed: async (id) => id === saved.userMessageId }));
        expect(reloaded.draft).toBe("");
        expect(reloaded.input).toBe("Newer original");
        const stored = await drive(journal.readComposer(a));
        expect(stored).toMatchObject({ input: "Newer original", files: [] });
        for (const field of ["userMessageId", "sent", "draft"]) expect(stored).not.toHaveProperty(field);
        expect(await drive(journal.readComposerSend(a))).toBeNull();
    });

    it("keeps two displaced originals with the same reviewed text in separate recovery drafts", async () => {
        const ref = { chaId: "c", chatId: "a" };
        const sends = createSendDrafts();
        const current = composer();
        current.switchTo(a);
        const reviewed = "Same reviewed text";
        const originals = ["First original", "Second original", "Third original"];
        const snapshots = originals.map((input) => ({
            input,
            draft: reviewed,
            translate: "Same translation",
            files: ["first-inlay", "second-inlay"],
        }));
        for (const [index, snapshot] of snapshots.entries()) {
            const input = composerSendText(snapshot, "draft");
            const ids = sends.idsFor(ref, input, true, snapshot);
            current.beginSend(a, { snapshot, ...ids, sent: "draft" });
            const ok = index === snapshots.length - 1;
            sends.settle(
                ref,
                { input, composer: snapshot, ...ids },
                { landed: ok, ok, selected: true, composerEmpty: false },
            );
            current.settleSend(a, ids.userMessageId, ok);
        }

        const rows = await drive(journal.listDrafts());
        expect(rows).toHaveLength(2);
        for (const snapshot of snapshots.slice(0, 2)) {
            expect(rows).toContainEqual(
                expect.objectContaining({ scope: "composer", value: expect.objectContaining(snapshot) }),
            );
        }
        expect(rows[0].id).not.toBe(rows[1].id);
    });

    it("isolates listed attachments and text from the in-memory send and displaced draft", async () => {
        const memory = createDraftJournal({ indexedDB: null, now: () => now, report: () => {} });
        const first = {
            state: "sending" as const,
            userMessageId: "first",
            input: "First",
            translate: "",
            files: ["a"],
        };
        const second = { ...first, userMessageId: "second", input: "Second", files: ["b"] };
        try {
            expect(await memory.putComposerSend(a, first)).toBe("off");
            expect(await memory.putComposerSend(a, second)).toBe("off");
            const values = (await memory.listComposerValues())!;
            expect(values).toEqual([second, first]);
            for (const value of values) {
                value.input = "caller edit";
                value.files.push("caller file");
            }
            expect(await memory.readComposerSend(a)).toEqual(second);
            expect(await memory.listDrafts()).toMatchObject([{ scope: "composer", value: first }]);
            expect(await memory.listComposerValues()).toEqual([second, first]);
        } finally {
            await memory.close();
        }
    });

    it("persists shown and stashed edits after 500 ms of quiet and restores them", async () => {
        const first = composer();
        first.switchTo(a);
        first.input = "shown draft";
        const editAt = Date.now();
        await vi.advanceTimersByTimeAsync(400);
        first.translate = "translation draft";
        first.addFile("keep");
        first.addFile("remove");
        first.removeFileAt(1);
        await vi.advanceTimersByTimeAsync(90);
        expect(await drive(journal.readComposer(a))).toBeNull();
        // A second edit resets the deadline; the initial edit's deadline is insufficient.
        await vi.advanceTimersByTimeAsync(800 - (Date.now() - editAt));
        expect(await drive(journal.readComposer(a))).toBeNull();
        first.switchTo(b);
        first.input = "B draft";
        first.at(a).input = "written while stashed";
        const lastEdit = Date.now();
        await vi.advanceTimersByTimeAsync(490);
        expect(await drive(journal.readComposer(a))).toBeNull();
        await vi.advanceTimersByTimeAsync(500 - (Date.now() - lastEdit));
        expect(await drive(journal.readComposer(a))).toMatchObject({
            input: "written while stashed",
            translate: "translation draft",
            files: ["keep"],
        });
        expect(await drive(journal.readComposer(b))).toMatchObject({ input: "B draft", translate: "", files: [] });

        const reloaded = composer();
        reloaded.switchTo(b);
        await drive(reloaded.restore(b, checks));
        expect(snapshot(reloaded)).toEqual({ input: "B draft", translate: "", files: [] });
        reloaded.switchTo(a);
        await drive(reloaded.restore(a, checks));
        expect(snapshot(reloaded)).toEqual({
            input: "written while stashed",
            translate: "translation draft",
            files: ["keep"],
        });
    });

    it("keeps a box empty that was emptied just before a quick look at another chat", async () => {
        const value = composer();
        value.switchTo(a);
        value.input = "Not wanted any more";
        await drive(value.flush());
        value.input = "";
        value.switchTo(b);
        value.switchTo(a);
        await drive(value.restore(a, checks));
        expect(value.input).toBe("");
        expect(await drive(journal.readComposer(a))).toBeNull();
    });

    it("hands off a send immediately, fences remount recovery, and deletes it on success", async () => {
        const first = composer();
        first.switchTo(a);
        first.input = "send this";
        first.translate = "translation";
        first.addFile("attachment");
        first.beginSend(a, { snapshot: { ...snapshot(first), draft: first.draft }, userMessageId: "sending-id" });
        first.input = "";
        first.translate = "";
        first.files = [];
        await drive(first.flush());
        expect(await drive(journal.readComposer(a))).toBeNull();
        expect(await drive(journal.readComposerSend(a))).toEqual({
            state: "sending",
            input: "send this",
            translate: "translation",
            files: ["attachment"],
            userMessageId: "sending-id",
        });
        first.destroy();
        const remounted = composer();
        remounted.switchTo(a);
        await drive(remounted.restore(a, checks));
        expect(snapshot(remounted)).toEqual({ input: "", translate: "", files: [] });
        first.settleSend(a, "sending-id", true);
        expect(await drive(journal.readComposerSend(a))).toBeNull();
    });

    it.each([
        { landed: true, row: "hand-off" },
        { landed: false, row: "hand-off" },
        // An older page kept the hand-off in the draft row.
        { landed: true, row: "draft" },
        { landed: false, row: "draft" },
    ])(
        "restores an unlanded send with its retry id and drops a landed send (landed: $landed, $row row)",
        async ({ landed, row: kind }) => {
            const saved = {
                input: "unconfirmed",
                translate: "translation",
                files: ["attachment"],
                state: "sending" as const,
                userMessageId: "recovered-id",
            };
            if (kind === "hand-off") await drive(journal.putComposerSend(a, saved));
            else await drive(journal.putComposer(a, saved));
            const drafts = createSendDrafts();
            const reloaded = composer((_, text) => drafts.retryIdFor({ chaId: "c", chatId: "a" }, text));
            reloaded.switchTo(a);
            const recovery = await drive(
                reloaded.restore(a, {
                    ...checks,
                    landed: async (id) => {
                        expect(id).toBe("recovered-id");
                        return landed;
                    },
                }),
            );
            if (landed) {
                expect(recovery).toBeUndefined();
                expect(reloaded.input).toBe("");
                expect(await drive(row(factory, a))).toBeUndefined();
                expect(await drive(journal.readComposerSend(a))).toBeNull();
            } else {
                expect(await drive(journal.readComposerSend(a))).toBeNull();
                expect(snapshot(reloaded)).toEqual({
                    input: "unconfirmed",
                    translate: "translation",
                    files: ["attachment"],
                });
                expect(recovery).toEqual({ text: "unconfirmed{{inlayed::attachment}}", userMessageId: "recovered-id" });
                drafts.adopt(
                    { chaId: "c", chatId: "a" },
                    { input: recovery!.text, userMessageId: recovery!.userMessageId },
                );
                expect(drafts.takeUnplaced({ chaId: "c", chatId: "a" })).toBeUndefined();
                reloaded.translate = "edited translation";
                await drive(reloaded.flush());
                expect(await drive(journal.readComposer(a))).toMatchObject({
                    input: "unconfirmed",
                    translate: "edited translation",
                    files: ["attachment"],
                    userMessageId: "recovered-id",
                });
                expect(drafts.idFor({ chaId: "c", chatId: "a" }, composerSendText(reloaded))).toBe("recovered-id");
            }
        },
    );

    it("keeps a send's hand-off apart from a follow-up typed and cleared during it, and restores it into an empty composer", async () => {
        const first = composer();
        first.switchTo(a);
        first.input = "original";
        first.beginSend(a, { snapshot: { ...snapshot(first), draft: first.draft }, userMessageId: "original-id" });
        first.input = "";
        first.input = "follow-up";
        await drive(first.flush());
        expect(await drive(journal.readComposer(a))).toMatchObject({ input: "follow-up", translate: "", files: [] });
        first.input = "";
        await drive(first.flush());
        expect(await drive(journal.readComposer(a))).toBeNull();
        expect(await drive(journal.readComposerSend(a))).toMatchObject({
            input: "original",
            userMessageId: "original-id",
        });
        first.input = "follow-up";
        await drive(first.flush());
        first.settleSend(a, "original-id", false);

        // The draft typed later comes back first; the hand-off waits for an empty composer.
        const reloaded = composer();
        reloaded.switchTo(a);
        expect(await drive(reloaded.restore(a, checks))).toBeUndefined();
        expect(reloaded.input).toBe("follow-up");
        reloaded.input = "";
        await drive(reloaded.flush());
        expect(await drive(journal.readComposerSend(a))).toMatchObject({ userMessageId: "original-id" });
        reloaded.switchTo(b);
        reloaded.switchTo(a);
        expect(await drive(reloaded.restore(a, checks))).toEqual({ text: "original", userMessageId: "original-id" });
        expect(reloaded.input).toBe("original");
        // The restored draft took over the hand-off, so clearing it cannot bring the text back.
        expect(await drive(journal.readComposerSend(a))).toBeNull();
        expect(await drive(journal.readComposer(a))).toMatchObject({
            input: "original",
            translate: "",
            files: [],
            userMessageId: "original-id",
        });
    });

    it("replaces a failed send's hand-off once its text is placed, also beside a file queued during the send", async () => {
        const ref = { chaId: "c", chatId: "a" };
        const drafts = createSendDrafts();
        const first = composer((_, value) => drafts.retryIdFor(ref, value));
        first.switchTo(a);
        first.input = "original";
        first.addFile("old-file");
        const attempt = { input: composerSendText(first), ...drafts.idsFor(ref, composerSendText(first)) };
        first.beginSend(a, {
            snapshot: { ...snapshot(first), draft: first.draft },
            userMessageId: attempt.userMessageId,
        });
        first.input = "";
        first.files = ["new-file"];
        drafts.settle(ref, attempt, { landed: false, ok: false, selected: true, composerEmpty: true });
        first.settleSend(a, attempt.userMessageId, false);
        first.placeSend(a, attempt);
        expect(await drive(journal.readComposerSend(a))).toBeNull();
        // The queued file makes it another input: the draft keeps both, without the send's ids.
        expect(await drive(journal.readComposer(a))).toMatchObject({
            input: "original{{inlayed::old-file}}",
            translate: "",
            files: ["new-file"],
        });
        first.input = "";
        first.files = [];
        await drive(first.flush());
        first.switchTo(b);
        first.switchTo(a);
        await drive(first.restore(a, checks));
        expect(snapshot(first)).toEqual({ input: "", translate: "", files: [] });
    });

    it("journals a newer composer separately when handing off an older submission", async () => {
        const editor = composer();
        editor.switchTo(a);
        editor.input = "Submitted";
        editor.draft = "Submitted revision";
        editor.translate = "Submitted translation";
        editor.addFile("submitted-file");
        const submitted = { ...snapshot(editor), draft: editor.draft };
        editor.input = "New draft";
        editor.draft = "Edited revision";
        editor.translate = "New translation";
        editor.files = ["new-file"];
        const newer = { ...snapshot(editor), draft: editor.draft };

        editor.beginSend(a, { snapshot: submitted, userMessageId: "submitted-message" });
        await vi.advanceTimersByTimeAsync(500);

        expect(await drive(journal.readComposerSend(a))).toMatchObject({
            ...submitted,
            userMessageId: "submitted-message",
        });
        expect(await drive(journal.readComposer(a))).toMatchObject(newer);
    });

    it("keeps a draft typed again during a send, without that send's id, when the send lands", async () => {
        const ref = { chaId: "c", chatId: "a" };
        const drafts = createSendDrafts();
        const first = composer((_, value) => drafts.retryIdFor(ref, value));
        first.switchTo(a);
        first.input = "continue";
        const attempt = { input: "continue", ...drafts.idsFor(ref, "continue") };
        first.beginSend(a, {
            snapshot: { ...snapshot(first), draft: first.draft },
            userMessageId: attempt.userMessageId,
        });
        first.input = "";
        first.input = "continue";
        await drive(first.flush());
        expect(await drive(journal.readComposer(a))).toMatchObject({ userMessageId: attempt.userMessageId });
        drafts.settle(ref, attempt, { landed: true, ok: true, selected: true, composerEmpty: false });
        first.settleSend(a, attempt.userMessageId, true);
        expect(await drive(journal.readComposerSend(a))).toBeNull();
        expect(await drive(journal.readComposer(a))).toMatchObject({ input: "continue", translate: "", files: [] });
        const reloaded = composer();
        reloaded.switchTo(a);
        await drive(reloaded.restore(a, { ...checks, landed: async () => true }));
        expect(reloaded.input).toBe("continue");
    });

    it.each(["switch away and back", "type and clear"])("ignores a late restore after %s", async (action) => {
        await drive(journal.putComposer(a, { input: "old journal text", translate: "old translation", files: [] }));
        const reloaded = composer();
        reloaded.switchTo(a);
        const reading = reloaded.restore(a, checks);
        if (action === "switch away and back") {
            reloaded.switchTo(b);
            reloaded.switchTo(a);
        } else {
            reloaded.input = "new typing";
            reloaded.input = "";
        }
        await drive(reading);
        expect(snapshot(reloaded)).toEqual({ input: "", translate: "", files: [] });
    });

    describe("typing before the saved message is back", () => {
        const saved = { input: "Saved message", translate: "Saved translation", files: ["saved-file"] };
        /** Shows chat a and waits until `restore` has read the saved row and asks about it, which never answers. */
        async function openPending(current = composer()) {
            const asked = vi.fn(() => new Promise<never>(() => {}));
            current.switchTo(a);
            void current.restore(a, { landed: asked, inlayExists: asked });
            for (let turn = 0; turn < 200 && !asked.mock.calls.length; turn++) await vi.advanceTimersByTimeAsync(1);
            expect(asked).toHaveBeenCalled();
            return current;
        }
        const recovered = () => drive(journal.listDrafts());

        it.each([
            ["its send", { input: "Saved message", translate: "", files: [], userMessageId: "saved-message" }],
            ["its attachment", saved],
        ])("keeps both texts while %s is still being checked", async (_, value) => {
            const refresh = vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
            await drive(journal.putComposer(a, value));
            now = T0 + HOUR;
            const current = await openPending();
            current.input = "Typed meanwhile";
            await vi.advanceTimersByTimeAsync(500);

            expect(await drive(journal.readComposer(a))).toMatchObject({ input: "Typed meanwhile", files: [] });
            expect(await recovered()).toMatchObject([{ scope: "composer", chatKey: a, createdAt: T0, value }]);
            expect(current.input).toBe("Typed meanwhile");
            expect(refresh).toHaveBeenCalledOnce();
            // Later edits replace this composer's own text only.
            current.input = "Typed further";
            await drive(current.flush());
            expect(await recovered()).toHaveLength(1);
            expect(refresh).toHaveBeenCalledOnce();
        });

        it("files text beside a failed send under a new id, so that the landed send cannot take it along", async () => {
            const value = {
                ...saved,
                input: "Edited after the failure",
                draft: "Sent draft",
                sent: "draft" as const,
                userMessageId: "saved-message",
            };
            await drive(journal.putComposer(a, value));
            const current = await openPending();
            current.input = "Typed meanwhile";
            await drive(current.flush());
            const { userMessageId, sent, ...boxes } = value;
            const [entry] = await recovered();
            expect(entry).toMatchObject({ scope: "composer", value: boxes });
            await drive(journal.settleComposerSend(a, userMessageId));
            expect(await recovered()).toEqual([entry]);
        });

        it("files an unchanged failed send under its own id, so that it goes once that send lands", async () => {
            const value = { ...saved, draft: "Sent draft", sent: "draft" as const, userMessageId: "saved-message" };
            await drive(journal.putComposer(a, { ...value, state: "sending" }));
            const current = await openPending();
            current.input = "Typed meanwhile";
            await drive(current.flush());
            expect(await recovered()).toMatchObject([{ value }]);
            await drive(journal.settleComposerSend(a, value.userMessageId));
            expect(await recovered()).toEqual([]);
            expect(await drive(journal.readComposer(a))).toMatchObject({ input: "Typed meanwhile" });
        });

        it("keeps the saved message while both texts do not fit, and files it once they do", async () => {
            // The typed text would fit in its place.
            const long = { ...saved, input: "Saved message ".repeat(100) };
            await drive(journal.putComposer(a, long));
            const size = (await drive(row(factory, a)))!.size;
            const db = await openJournal(factory);
            const fill = (bytes: number) =>
                drive(
                    new Promise<void>((resolve) => {
                        const tx = db.transaction("entries", "readwrite");
                        tx.objectStore("entries").put({ format: 99, size: bytes }, "opaque");
                        tx.oncomplete = () => resolve();
                    }),
                );
            try {
                await fill(MAX_JOURNAL_TOTAL_BYTES - size);
                const current = await openPending();
                current.input = "x";
                await drive(current.flush());
                expect(await drive(journal.readComposer(a))).toEqual(long);
                expect(await recovered()).toEqual([]);
                await fill(0);
                await drive(current.flush());
                expect(await drive(journal.readComposer(a))).toMatchObject({ input: "x" });
                expect(await recovered()).toMatchObject([{ value: long }]);
            } finally {
                db.close();
            }
        });

        it("still files the saved message when the screen closes before the typed text is written", async () => {
            await drive(journal.putComposer(a, saved));
            const closed = await openPending();
            const put = vi.spyOn(journal, "putComposer").mockResolvedValue("failed");
            closed.input = "Typed meanwhile";
            closed.destroy();
            put.mockRestore();
            const next = composer();
            next.switchTo(a);
            expect(next.input).toBe("Typed meanwhile");
            await drive(next.flush());
            expect(await drive(journal.readComposer(a))).toMatchObject({ input: "Typed meanwhile" });
            expect(await recovered()).toMatchObject([{ value: saved }]);
        });

        it.each(["sent", "cleared"])(
            "brings the saved message back at the next visit when the typed text was %s",
            async (end) => {
                await drive(journal.putComposer(a, saved));
                const current = await openPending();
                current.input = "Typed meanwhile";
                if (end === "sent")
                    current.beginSend(a, {
                        snapshot: { ...snapshot(current), draft: "" },
                        userMessageId: "typed-message",
                    });
                current.input = "";
                await drive(current.flush());
                if (end === "sent") current.settleSend(a, "typed-message", true);
                current.switchTo(b);
                current.switchTo(a);
                await drive(current.restore(a, checks));
                expect(snapshot(current)).toEqual(saved);
                expect(await recovered()).toEqual([]);
            },
        );

        it.each(["a closed screen's unsaved text", "a lost page's send", "a send that failed"])(
            "files what another tab typed before the app itself writes %s",
            async (source) => {
                vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                // Open on the chat beforehand: the page memory of this test would otherwise serve both tabs.
                const other = composer();
                other.switchTo(a);
                let answer!: (landed: boolean) => void;
                let restoring: Promise<unknown> | undefined;
                let current = composer();
                current.switchTo(a);
                if (source === "a lost page's send") {
                    const handoff = { ...saved, files: [], state: "sending" as const, userMessageId: "lost-message" };
                    await drive(journal.putComposerSend(a, handoff));
                    const asked = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
                    restoring = current.restore(a, { ...checks, landed: asked });
                    for (let turn = 0; turn < 200 && !asked.mock.calls.length; turn++)
                        await vi.advanceTimersByTimeAsync(1);
                } else if (source === "a send that failed") {
                    current.input = saved.input;
                    current.beginSend(a, { snapshot: { ...saved, files: [], draft: "" }, userMessageId: "failed" });
                    current.input = "";
                } else {
                    current.input = "Saved mess";
                    await drive(current.flush());
                    const put = vi.spyOn(journal, "putComposer").mockResolvedValue("failed");
                    current.input = saved.input;
                    current.destroy();
                    put.mockRestore();
                }
                other.input = "Typed in the other tab";
                await drive(other.flush());
                if (restoring) {
                    answer(false);
                    await drive(restoring);
                } else if (source === "a send that failed") {
                    current.settleSend(a, "failed", false);
                    current.placeSend(a, { input: saved.input, userMessageId: "failed" });
                } else {
                    current = composer();
                    current.switchTo(a);
                }
                expect(current.input).toBe(saved.input);
                await drive(current.flush());
                expect(await drive(journal.readComposer(a))).toMatchObject({ input: saved.input });
                expect(await recovered()).toMatchObject([{ value: { input: "Typed in the other tab" } }]);
            },
        );

        it("does not file an earlier version of a closed screen's own text", async () => {
            const closed = composer();
            closed.switchTo(a);
            closed.input = "First half";
            await drive(closed.flush());
            const put = vi.spyOn(journal, "putComposer").mockResolvedValue("failed");
            closed.input = "First half, second half";
            closed.destroy();
            put.mockRestore();
            const next = composer();
            next.switchTo(a);
            await drive(next.flush());
            expect(await drive(journal.readComposer(a))).toMatchObject({ input: "First half, second half" });
            expect(await recovered()).toEqual([]);
        });

        it("still replaces a draft it has shown, also another tab's later one, without filing it", async () => {
            await drive(journal.putComposer(a, saved));
            const [current, other] = [composer(), composer()];
            for (const tab of [current, other]) {
                tab.switchTo(a);
                await drive(tab.restore(a, checks));
            }
            other.input = "Edited in the other tab";
            await drive(other.flush());
            current.input = "Edited here later";
            await drive(current.flush());
            expect(await drive(journal.readComposer(a))).toMatchObject({ input: "Edited here later" });
            expect(await recovered()).toEqual([]);
        });
    });

    it("drops missing inlays and clears edited drafts without deleting untouched rows", async () => {
        await drive(
            journal.putComposer(a, {
                input: "saved",
                translate: "translation",
                files: ["gone", "present"],
            }),
        );
        const reloaded = composer();
        reloaded.switchTo(a);
        // These are also the empty assignments made by Continue with nothing typed.
        reloaded.input = "";
        reloaded.translate = "";
        reloaded.files = [];
        await drive(reloaded.flush());
        expect(await drive(row(factory, a))).toBeDefined();
        await drive(reloaded.restore(a, { ...checks, inlayExists: async (id) => id === "present" }));
        expect(snapshot(reloaded)).toEqual({ input: "saved", translate: "translation", files: ["present"] });
        await drive(reloaded.flush());
        expect(await drive(journal.readComposer(a))).toMatchObject({
            input: "saved",
            translate: "translation",
            files: ["present"],
        });
        reloaded.input = "";
        reloaded.translate = "";
        reloaded.removeFileAt(0);
        await drive(reloaded.flush());
        expect(await drive(row(factory, a))).toBeUndefined();
    });

    it.each(["local chat", "remote chat", "remote collection", "remote character"])(
        "purges %s drafts and rejects queued or late edits",
        async (kind) => {
            const chat = (id: string) => ({ id, name: id, message: [], note: "", localLore: [] });
            installFlatDatabaseWithChats({
                characters: [{ chaId: "c", type: "character", name: "C", chats: [chat("a"), chat("b")] }],
            });
            const revision = "00000000-0000-0000-0000-000000000000:1:1";
            seedChats(
                ["a", "b"].map((id) => ({ characterId: "c", id, revision, trashedAt: null, data: chat(id) })),
                [{ characterId: "c", revision: "o1", ids: ["a", "b"] }],
            );
            const first = composer();
            first.switchTo(a);
            first.input = "saved A";
            first.at(b).input = "saved B";
            first.at("other\u0000a").input = "unrelated character";
            await drive(first.flush());
            first.input = "queued edit";
            const pendingWrite = first.flush();
            // This tab's permanent deletion: `deleteChatForever`'s answer names the deleted incarnation.
            if (kind === "local chat") settleDeletedChat({ chaId: "c", chatId: "a" }, revision);
            if (kind === "remote chat") acceptRemoteChat({ characterId: "c", id: "a", revision: null, data: null });
            if (kind === "remote collection")
                expect(
                    applyRemoteCollection({
                        characterId: "c",
                        order: { characterId: "c", revision: "o2", ids: ["b"] },
                        chats: [{ characterId: "c", id: "b", revision, trashedAt: null, data: chat("b") }],
                    }),
                ).toBe(true);
            if (kind === "remote character") forgetCharacter("c", { discard: true });
            first.at(a).input = "late async result";
            first.at(a).addFile("late attachment");
            await drive(pendingWrite);
            await vi.advanceTimersByTimeAsync(500);
            await drive(first.flush());
            expect(await drive(row(factory, a))).toBeUndefined();
            if (kind === "remote character") expect(await drive(row(factory, b))).toBeUndefined();
            else expect(await drive(journal.readComposer(b))).toMatchObject({ input: "saved B" });
            expect(await drive(journal.readComposer("other\u0000a"))).toMatchObject({ input: "unrelated character" });
            first.switchTo(b);
            first.switchTo(a);
            expect(snapshot(first)).toEqual({ input: "", translate: "", files: [] });
        },
    );

    describe("unsent text after the chat screen closes", () => {
        const typed = { input: "main", draft: "draft", translate: "translation", files: ["attachment"] };
        const boxes = (value: ReturnType<typeof createComposer>) => ({ ...snapshot(value), draft: value.draft });
        /** The chat screen opens on a chat: `DefaultChatScreen.svelte` makes both calls for it. */
        async function open(value: ReturnType<typeof createComposer>, key: string) {
            value.switchTo(key);
            return drive(value.restore(key, checks));
        }

        it.each(["is off", "skips every write", "dropped the rows for their age"])(
            "comes back in every chat when the journal %s",
            async (reason) => {
                if (reason === "is off") journal = createDraftJournal({ indexedDB: null, report: () => {} });
                if (reason === "skips every write") await drive(fillJournal(factory));
                const closed = composer();
                closed.switchTo(a);
                Object.assign(closed, typed);
                closed.switchTo(b);
                closed.input = "another chat";
                await drive(closed.flush());
                if (reason === "dropped the rows for their age") now = T0 + 48 * HOUR;
                closed.destroy();
                await settle();

                const reopened = composer();
                await open(reopened, b);
                expect(boxes(reopened)).toEqual({ input: "another chat", draft: "", translate: "", files: [] });
                await open(reopened, a);
                expect(boxes(reopened)).toEqual(typed);
                // Closed again at once, before anything of it could be written.
                reopened.destroy();
                const last = composer();
                await open(last, a);
                expect(boxes(last)).toEqual(typed);
                // Read back, then cleared: nothing is left to come back.
                Object.assign(last, { input: "", draft: "", translate: "", files: [] });
                last.destroy();
                await settle();
                const cleared = composer();
                await open(cleared, a);
                expect(boxes(cleared)).toEqual({ input: "", draft: "", translate: "", files: [] });
            },
        );

        /** The number of unload warnings held through this module from here on. */
        function countHolds() {
            let held = 0;
            vi.spyOn(resourceSync, "holdUnloadWarning").mockImplementation(() => {
                held++;
                return () => void held--;
            });
            return () => held;
        }

        it.each([
            ["is off", "cleared after its return"],
            ["fails the write", "stored by the next screen"],
            ["dropped the row for its age", "stored by the next screen"],
            ["fails the write", "gone with its chat"],
        ])("holds the unload warning when the journal %s, until the text is %s", async (reason, end) => {
            if (reason === "is off") journal = createDraftJournal({ indexedDB: null, report: () => {} });
            const put = vi.spyOn(journal, "putComposer");
            if (reason === "fails the write") put.mockResolvedValue("failed");
            const held = countHolds();
            const closed = composer();
            closed.switchTo(a);
            closed.input = "only copy";
            await drive(closed.flush());
            if (reason === "dropped the row for its age") now = T0 + 48 * HOUR;
            closed.destroy();
            await settle();
            expect(held()).toBe(1);

            if (end === "gone with its chat") {
                forgetCharacter("c", { discard: true });
                expect(held()).toBe(0);
            }
            put.mockRestore();
            const next = composer();
            await open(next, a);
            expect(next.input).toBe(end === "gone with its chat" ? "" : "only copy");
            if (end === "stored by the next screen")
                expect(await drive(journal.readComposer(a))).toMatchObject({ input: "only copy" });
            if (end === "cleared after its return") {
                expect(held()).toBe(1);
                next.input = "";
            }
            await drive(next.flush());
            expect(held()).toBe(0);
        });

        describe("beside another window", () => {
            const first = "First sentence.";
            const more = "First sentence. And a second one.";
            /**
             * A closed screen whose text is stored, and another window that shows the same text. That one opens
             * before the screen closes: in this test both share the page's memory.
             */
            async function closeBesideAnother(closed = screen(), type = () => void (closed.value.input = first)) {
                closed.value.switchTo(a);
                type();
                await drive(closed.value.flush());
                const other = screen();
                const recovery = await open(other.value, a);
                if (recovery) other.sends.adopt(ref, { ...recovery, input: recovery.text });
                expect(boxes(other.value)).toEqual(boxes(closed.value));
                closed.value.destroy();
                await settle();
                return other;
            }

            it.each([
                ["went on with it", more],
                ["sent it", ""],
                ["cleared it", ""],
            ])("shows what is stored when the other window %s", async (action, left) => {
                vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                const { value: other } = await closeBesideAnother();
                if (action === "sent it") other.beginSend(a, { snapshot: boxes(other), userMessageId: "sent-there" });
                other.input = left;
                await drive(other.flush());
                if (action === "sent it") other.settleSend(a, "sent-there", true);
                const { value: next } = screen();
                await open(next, a);
                expect(next.input).toBe(left);
                next.input += " Written here.";
                await drive(next.flush());
                expect(await drive(journal.readComposer(a))).toMatchObject({ input: `${left} Written here.` });
                // This page does not hold the chat, so nothing shows that the text was sent.
                const filed = action === "went on with it" ? [] : [{ value: { input: first } }];
                expect(await drive(journal.listDrafts())).toMatchObject(filed);
            });

            const nothing = { input: "", draft: "", translate: "", files: [] };
            /** Holds the chat with these user messages. The answer adds one that another window has sent. */
            function holdChat(...before: string[]) {
                const message: object[] = before.map((data, id) => ({ role: "user", data, chatId: `before-${id}` }));
                const chat = () => ({ id: "a", name: "A", message: [...message], note: "", localLore: [] });
                const revision = () => `00000000-0000-0000-0000-000000000000:${message.length}:${message.length}`;
                const chats = [chat()];
                installFlatDatabaseWithChats({ characters: [{ chaId: "c", type: "character", name: "C", chats }] });
                seedChats(
                    [{ characterId: "c", id: "a", revision: revision() }],
                    [{ characterId: "c", revision: "o1", ids: ["a"] }],
                );
                return (sent: { data: string; role?: string; chatId?: string; translation?: object }) => {
                    message.push({ role: "user", chatId: "sent-there", ...sent });
                    acceptRemoteChat({ characterId: "c", id: "a", revision: revision(), data: chat() as any });
                };
            }
            /** The other window has emptied the box, by a send or without one, and the person comes back here. */
            async function comeBack(other: ReturnType<typeof screen>, landed = checks.landed) {
                Object.assign(other.value, nothing);
                await drive(other.value.flush());
                const refreshed = vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                const { value: next } = screen();
                next.switchTo(a);
                await drive(next.restore(a, { ...checks, landed }));
                expect(boxes(next)).toEqual(nothing);
                const listed = (await drive(journal.listDrafts())).filter(({ target }) => target === a);
                expect(refreshed).toHaveBeenCalledTimes(listed.length);
                return listed;
            }

            const picture = "{{inlayed::picture}}";
            it.each<[string, object, Parameters<ReturnType<typeof holdChat>>[0] | null, boolean]>([
                [
                    "sent its own text over it",
                    { input: first },
                    { data: "Written there", translation: { text: "Typed there" } },
                    true,
                ],
                ["cleared it", { input: first }, null, true],
                ["got a reply that begins like it", { input: first }, { role: "char", data: first }, true],
                ["sent it", { input: first }, { data: first }, false],
                ["sent it with more behind it", { input: first }, { data: more }, false],
                ["sent it with its file", { input: first, files: ["picture"] }, { data: more + picture }, false],
                ["sent it without its file", { input: first, files: ["picture"] }, { data: first }, true],
                ["sent its file alone", { files: ["picture"] }, { data: picture }, false],
                [
                    "sent more of it in another translation",
                    { input: "Its translation", translate: first },
                    { data: "Another translation", translation: { text: more } },
                    false,
                ],
                ["sent its own while it had no translation", { translate: first }, { data: "Written there" }, true],
                ["sent it from the Draft box", { input: "Original", draft: first }, { data: first }, false],
                ["sent only what was beside the Draft box", { input: first, draft: "Draft" }, { data: first }, true],
            ])("tells what became of text typed here when the other window %s", async (_, text, sent, filed) => {
                const arrive = holdChat("Sent long ago", first, "Hello");
                const closed = screen();
                const other = await closeBesideAnother(closed, () => void Object.assign(closed.value, text));
                if (sent) arrive(sent);
                const entry = { createdAt: T0, value: { input: "", translate: "", files: [], ...text } };
                expect(await comeBack(other)).toMatchObject(filed ? [entry] : []);
            });

            it.each(["did not hold the chat before", "cannot load the chat", "lists the same text of another chat"])(
                "files the text typed here when the page %s",
                async (reason) => {
                    if (reason === "cannot load the chat") holdChat();
                    const other = await closeBesideAnother();
                    if (reason === "did not hold the chat before") holdChat(first);
                    if (reason === "cannot load the chat")
                        vi.spyOn(chatStore, "ensureChatWindowLoaded").mockRejectedValue(new Error("offline"));
                    if (reason === "lists the same text of another chat")
                        await drive(journal.fileComposer(b, { input: first, translate: "", files: [] }, T0));
                    expect(await comeBack(other)).toMatchObject([{ value: { input: first } }]);
                },
            );

            it("keeps what is typed while the chat is looked through for the text that was sent", async () => {
                const arrive = holdChat();
                const { value: other } = await closeBesideAnother();
                arrive({ data: first });
                other.input = "";
                await drive(other.flush());
                const { value: next } = screen();
                const load = chatStore.ensureChatWindowLoaded;
                vi.spyOn(chatStore, "ensureChatWindowLoaded").mockImplementation((asked) => {
                    next.input += " Typed at once.";
                    return load(asked);
                });
                await open(next, a);
                expect(next.input).toBe(`${first} Typed at once.`);
                await drive(next.flush());
                expect(await drive(journal.readComposer(a))).toMatchObject({ input: next.input });
                expect(await drive(journal.listDrafts())).toEqual([]);
            });

            it("files nothing that was only shown here when the other window sent its own text", async () => {
                const arrive = holdChat();
                await drive(journal.putComposer(a, { input: first, translate: "", files: [] }));
                const closed = screen();
                await open(closed.value, a);
                const other = await closeBesideAnother(closed, () => {});
                arrive({ data: "Written there" });
                expect(await comeBack(other)).toEqual([]);
            });

            it("files nothing that the other window sent before it wrote its next text", async () => {
                const arrive = holdChat();
                const { value: other } = await closeBesideAnother();
                arrive({ data: first });
                other.input = "The next message";
                await drive(other.flush());
                const { value: next } = screen();
                await open(next, a);
                expect(next.input).toBe("The next message");
                expect(await drive(journal.listDrafts())).toEqual([]);
            });

            const answer = { data: "Changed by a script" };
            const beside = [{ value: { input: "", draft: "Beside it" } }];
            it.each([
                ["had sent it before the visit", "", answer, []],
                ["sent it again", "", answer, []],
                ["sent it again", "Beside it", answer, beside],
                ["cleared it", "", null, [{ value: { input: "answer lost" } }]],
            ])("a failed send put back here: the other window %s, beside it %j", async (action, draft, sent, filed) => {
                const arrive = holdChat("Hello");
                const closed = screen();
                let id = "";
                const other = await closeBesideAnother(closed, () => {
                    const attempt = send(closed, "answer lost");
                    id = attempt.userMessageId;
                    closed.value.settleSend(a, id, false);
                    closed.sends.adopt(ref, attempt);
                    closed.value.placeSend(a, attempt);
                    closed.value.draft = draft;
                    if (action === "had sent it before the visit") arrive({ ...answer, chatId: id });
                });
                if (action === "sent it again") arrive({ ...answer, chatId: id });
                const landed = async (asked: string) => !!chatStore.heldMessageById(ref, asked);
                const listed = await comeBack(other, landed as typeof checks.landed);
                expect(listed).toMatchObject(filed);
                // Under its own id the list drops it once that send turns out to have arrived.
                if (!sent) expect(listed).toMatchObject([{ value: { userMessageId: id } }]);
                else for (const entry of listed) expect(entry).not.toMatchObject({ value: { userMessageId: id } });
            });

            it.each(["before the return", "while its text is filed"])(
                "leaves nothing of a chat that was deleted %s",
                async (moment) => {
                    const refreshed = vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                    holdChat("Hello");
                    const { value: other } = await closeBesideAnother();
                    other.input = "";
                    await drive(other.flush());
                    const remove = () => acceptRemoteChat({ characterId: "c", id: "a", revision: null, data: null });
                    const file = journal.fileComposer;
                    const filing = vi.spyOn(journal, "fileComposer").mockImplementation(async (...text) => {
                        const id = await file(...text);
                        remove();
                        return id;
                    });
                    if (moment === "before the return") remove();
                    await open(screen().value, a);
                    await settle();
                    expect(filing).toHaveBeenCalledTimes(moment === "before the return" ? 0 : 1);
                    expect(await drive(journal.listDrafts())).toEqual([]);
                    expect(refreshed).not.toHaveBeenCalled();
                },
            );

            it.each(["is still there", "was cleared"])(
                "lists text once that the other window's failed send had already moved to the list and that %s",
                async (state) => {
                    vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                    const other = screen();
                    await open(other.value, a);
                    const closed = screen();
                    closed.value.switchTo(a);
                    closed.value.input = first;
                    await drive(closed.value.flush());
                    closed.value.destroy();
                    await settle();
                    const failed = { input: "Sent there", userMessageId: "other-window" };
                    other.sends.adopt(ref, failed);
                    other.value.placeSend(a, failed);
                    await drive(other.value.flush());
                    if (state === "was cleared") other.value.input = "";
                    await drive(other.value.flush());
                    const listed = [{ value: { input: first } }];
                    expect(await drive(journal.listDrafts())).toMatchObject(listed);
                    const { value: next } = screen();
                    await open(next, a);
                    expect(next.input).toBe(state === "was cleared" ? "" : failed.input);
                    expect(await drive(journal.listDrafts())).toMatchObject(listed);
                },
            );

            it.each(["went on with it", "cleared it"])(
                "keeps what is typed before the stored text was read again when the other window %s",
                async (action) => {
                    vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                    const { value: other } = await closeBesideAnother();
                    other.input = action === "cleared it" ? "" : more;
                    await drive(other.flush());
                    const { value: next } = screen();
                    next.switchTo(a);
                    const restoring = next.restore(a, checks);
                    next.input += " Typed at once.";
                    await drive(restoring);
                    await drive(next.flush());
                    expect(next.input).toBe(`${first} Typed at once.`);
                    expect(await drive(journal.readComposer(a))).toMatchObject({ input: `${first} Typed at once.` });
                    const drafts = await drive(journal.listDrafts());
                    expect(drafts).toMatchObject(action === "cleared it" ? [] : [{ value: { input: more } }]);
                },
            );

            it("files the text typed here before the box takes one of the other window's own", async () => {
                const refreshed = vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                const { value: other } = await closeBesideAnother();
                const visit = async (text: string) => {
                    now += HOUR;
                    other.input = text;
                    await drive(other.flush());
                    const { value: next } = screen();
                    await open(next, a);
                    expect(next.input).toBe(text);
                    next.destroy();
                    await settle();
                };
                await visit("Written there");
                expect(refreshed).toHaveBeenCalled();
                const filed = [{ createdAt: T0, value: { input: first } }];
                expect(await drive(journal.listDrafts())).toMatchObject(filed);
                // The box now holds text that was not typed here.
                await visit("Rewritten there");
                expect(await drive(journal.listDrafts())).toMatchObject(filed);
            });

            it("files the text typed here also when it was typed over two days ago", async () => {
                vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                const { value: other } = await closeBesideAnother();
                now += 49 * HOUR;
                other.input = "Written there";
                await drive(other.flush());
                await open(screen().value, a);
                expect(await drive(journal.listDrafts())).toMatchObject([{ createdAt: now, value: { input: first } }]);
            });

            it.each(["was only shown here", "is the same there"])("files nothing when the text %s", async (reason) => {
                const closed = screen();
                if (reason === "was only shown here") {
                    await drive(journal.putComposer(a, { input: first, translate: "", files: [] }));
                    await open(closed.value, a);
                }
                const type = () => void (reason === "is the same there" && (closed.value.input = first));
                const { value: other } = await closeBesideAnother(closed, type);
                other.input = "Written there";
                await drive(other.flush());
                if (reason === "is the same there") other.input = first;
                await drive(other.flush());
                const { value: next } = screen();
                await open(next, a);
                expect(next.input).toBe(other.input);
                expect(await drive(journal.listDrafts())).toEqual([]);
            });

            it.each([
                ["Written there", "the journal has no room for it"],
                ["Written there", "more is typed at that moment"],
                ["", "the journal has no room for it"],
                ["", "more is typed at that moment"],
            ])("keeps the text typed here in the box while the other window has %j and %s", async (theirs, reason) => {
                vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                const { value: other } = await closeBesideAnother();
                other.input = theirs;
                await drive(other.flush());
                const full = reason === "the journal has no room for it";
                if (full) await drive(fillJournal(factory));
                const held = countHolds();
                const { value: next } = screen();
                const file = journal.fileComposer;
                vi.spyOn(journal, "fileComposer").mockImplementation(async (...text) => {
                    const id = await file(...text);
                    if (!full) next.input += " Typed at once.";
                    return id;
                });
                await open(next, a);
                await drive(next.flush());
                expect(next.input).toBe(full ? first : `${first} Typed at once.`);
                // Only this page has the text while it cannot be stored.
                expect(held()).toBe(full ? 1 : 0);
                const drafts = await drive(journal.listDrafts());
                expect(drafts).toMatchObject(full || !theirs ? [] : [{ value: { input: theirs } }]);
                const stored = await drive(journal.readComposer(a));
                expect(stored?.input ?? "").toBe(full ? theirs : next.input);
            });

            it.each([
                ["cleared it", "", undefined],
                ["put a failed send of its own back", "Another text", "other-window"],
            ])("replaces a failed send's ids when the other window %s", async (action, input, id) => {
                const closed = screen();
                const attempt = { input: "", userMessageId: "", requestId: undefined as string | undefined };
                const other = await closeBesideAnother(closed, () => {
                    Object.assign(attempt, send(closed, "answer lost"));
                    closed.value.settleSend(a, attempt.userMessageId, false);
                    closed.sends.adopt(ref, attempt);
                    closed.value.placeSend(a, attempt);
                });
                other.value.input = "";
                await drive(other.value.flush());
                if (id) {
                    other.sends.adopt(ref, { input, userMessageId: id });
                    other.value.placeSend(a, { input, userMessageId: id });
                    await drive(other.value.flush());
                }
                const next = screen();
                await open(next.value, a);
                expect(next.value.input).toBe(input);
                const retry = (text: string) =>
                    next.sends.retryIdFor(ref, { input: text, draft: "", translate: "", files: [] })?.userMessageId;
                expect([retry("answer lost"), retry(input)]).toEqual([undefined, id]);
            });

            it.each(["expired and was purged", "cannot be read"])(
                "keeps text whose stored copy %s while the screen was closed",
                async (reason) => {
                    await closeBesideAnother();
                    if (reason === "cannot be read")
                        vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(() => {
                            throw new DOMException("no read", "UnknownError");
                        });
                    else {
                        now = T0 + 48 * HOUR;
                        await drive(journal.purgeExpired());
                        expect(await drive(row(factory, a))).toBeUndefined();
                    }
                    const { value: next } = screen();
                    await open(next, a);
                    expect(next.input).toBe(first);
                },
            );

            it("keeps text the other window had written over before the screen closed, and files the other", async () => {
                vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
                const held = countHolds();
                const [closed, other] = [composer(), composer()];
                for (const [window, text] of [
                    [closed, "Written here"],
                    [other, "Written there later"],
                ] as const) {
                    window.switchTo(a);
                    window.input = text;
                    await drive(window.flush());
                }
                closed.destroy();
                await settle();
                // Only this page has the text now.
                expect(held()).toBe(1);
                const next = composer();
                await open(next, a);
                await drive(next.flush());
                expect(next.input).toBe("Written here");
                expect(await drive(journal.readComposer(a))).toMatchObject({ input: "Written here" });
                expect(await drive(journal.listDrafts())).toMatchObject([{ value: { input: "Written there later" } }]);
                expect(held()).toBe(0);
            });
        });

        it("lets the page go once a closed screen's text is stored", async () => {
            const held = countHolds();
            const closed = composer();
            closed.switchTo(a);
            closed.input = "stored on the way out";
            closed.destroy();
            expect(held()).toBe(1);
            expect(await drive(journal.readComposer(a))).toMatchObject({ input: "stored on the way out" });
            await settle();
            expect(held()).toBe(0);
        });

        function send({ value, sends }: ReturnType<typeof screen>, input: string) {
            value.switchTo(a);
            value.input = input;
            const attempt = { input, ...sends.idsFor(ref, input) };
            value.beginSend(a, { snapshot: { input, draft: "", translate: "", files: [] }, ...attempt });
            value.input = "";
            return attempt;
        }

        it.each([false, true])(
            "keeps a failed send's ids with its text and drops the text if the send has landed (%s)",
            async (landed) => {
                const closed = screen();
                const { userMessageId, requestId, ...attempt } = send(closed, "answer lost");
                const ids = { userMessageId, requestId };
                const outcome = { landed: false, ok: false, selected: true, composerEmpty: true };
                closed.sends.settle(ref, { ...attempt, ...ids }, { ...outcome, requestUncertain: true });
                closed.value.settleSend(a, userMessageId, false, { requestId, retainedRequestId: requestId });
                closed.value.placeSend(a, { ...attempt, ...ids });
                closed.value.destroy();

                const next = screen();
                next.value.switchTo(a);
                expect(next.value.input).toBe("answer lost");
                // A press before the check has answered must still repeat the same send.
                expect(next.sends.retryIdFor(ref, { ...snapshot(next.value), draft: "" })).toEqual(ids);
                const check = vi.fn(async () => landed);
                await drive(next.value.restore(a, { ...checks, landed: check }));
                expect(check).toHaveBeenCalledExactlyOnceWith(userMessageId);
                expect(next.value.input).toBe(landed ? "" : "answer lost");
                const stored = await drive(journal.readComposer(a));
                if (landed) expect(stored).toBeNull();
                else expect(stored).toMatchObject({ input: "answer lost", ...ids });
                // Typed anew after it landed, the same text is another message.
                next.value.input = "answer lost";
                expect(next.sends.retryIdFor(ref, { ...snapshot(next.value), draft: "" })).toEqual(
                    landed ? undefined : ids,
                );
            },
        );

        it("brings back text typed again during its send, also when that send lands", async () => {
            const closed = screen();
            const { userMessageId } = send(closed, "continue");
            closed.value.input = "continue";
            closed.value.destroy();
            const next = screen();
            next.value.switchTo(a);
            await drive(next.value.restore(a, { ...checks, landed: async () => true }));
            closed.value.settleSend(a, userMessageId, true);
            expect(next.value.input).toBe("continue");
            expect(await drive(journal.readComposerSend(a))).toBeNull();
            const stored = await drive(journal.readComposer(a));
            expect(stored).toMatchObject({ input: "continue" });
            expect(stored).not.toHaveProperty("userMessageId");
        });

        it.each(["fails", "lands"])(
            "holds the unload warning for a running send that only the page has, until it %s",
            async (end) => {
                await drive(fillJournal(factory));
                const held = countHolds();
                const closed = screen();
                const { userMessageId } = send(closed, "no answer yet");
                closed.value.destroy();
                await settle();
                expect(held()).toBe(1);
                closed.value.settleSend(a, userMessageId, end === "lands");
                expect(held()).toBe(end === "lands" ? 0 : 1);
                const next = screen();
                await open(next.value, a);
                expect(next.value.input).toBe(end === "lands" ? "" : "no answer yet");
                // Back in the box it is unsent text like any other: held until stored or cleared.
                expect(held()).toBe(end === "lands" ? 0 : 1);
                next.value.input = "";
                expect(held()).toBe(0);
            },
        );

        it("ends the unload warning of an arrived send that only the page has with the Draft text beside it", async () => {
            journal = createDraftJournal({ indexedDB: null, report: () => {} });
            const held = countHolds();
            const closed = composer();
            closed.switchTo(a);
            Object.assign(closed, { input: "Sent text", draft: "Unsent draft" });
            closed.beginSend(a, { snapshot: boxes(closed), userMessageId: "answer-lost" });
            closed.input = "";
            closed.destroy();
            closed.settleSend(a, "answer-lost", false);
            await settle();
            const next = composer();
            next.switchTo(a);
            await drive(next.restore(a, { ...checks, landed: async () => true }));
            await settle();
            expect(boxes(next)).toEqual({ input: "", draft: "Unsent draft", translate: "", files: [] });
            next.draft = "";
            expect(held()).toBe(0);
        });

        it.each(["is discarded", "is stored beside the next send", "turns out to have arrived"])(
            "ends the unload warning of a failed send that only the page has once the next send moved it and it %s",
            async (end) => {
                vi.setSystemTime(now);
                vi.spyOn(draftJournals, "pageDraftJournal").mockReturnValue(journal);
                const transaction = vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(() => {
                    throw new DOMException("no space", "QuotaExceededError");
                });
                const held = countHolds();
                const current = screen();
                const first = send(current, "First");
                await settle();
                expect(held()).toBe(1);
                current.value.settleSend(a, first.userMessageId, false);
                if (end !== "is discarded") transaction.mockRestore();
                if (end === "turns out to have arrived")
                    vi.spyOn(chatStore, "findChat").mockReturnValue({
                        message: [{ role: "user", data: "First", chatId: first.userMessageId }],
                    } as never);
                const second = send(current, "Second");
                await settle();
                current.value.settleSend(a, second.userMessageId, true);
                await drive(recoveryDrafts.refresh());
                const texts = recoveryDrafts.entries.map((entry) => entry.scope === "composer" && entry.value.input);
                expect(texts).toEqual(end === "turns out to have arrived" ? [] : ["First"]);
                if (end === "is discarded") {
                    expect(held()).toBe(1);
                    transaction.mockRestore();
                    await drive(recoveryDrafts.remove(recoveryDrafts.entries[0].id));
                }
                expect(held()).toBe(0);
            },
        );

        it("keeps a failed send cleared whose return could not be stored before the screen closed", async () => {
            const closed = screen();
            const attempt = send(closed, "Not wanted any more");
            await settle();
            const put = vi.spyOn(journal, "putComposer").mockResolvedValue("failed");
            closed.value.settleSend(a, attempt.userMessageId, false);
            closed.sends.adopt(ref, attempt);
            closed.value.placeSend(a, attempt);
            closed.value.destroy();
            await settle();
            put.mockRestore();
            const next = screen();
            await open(next.value, a);
            expect(next.value.input).toBe("Not wanted any more");
            next.value.input = "";
            await drive(next.value.flush());
            await open(next.value, b);
            await open(next.value, a);
            expect(next.value.input).toBe("");
            expect(await drive(journal.readComposerSend(a))).toBeNull();
        });
    });

    describe("text beside a failed send that had landed after all", () => {
        const sent = { input: "Original", draft: "Reviewed draft", translate: "Translation", files: ["attachment"] };
        const nothing = { input: "", draft: "", translate: "", files: [] };
        const landed = { ...checks, landed: async () => true };
        const boxes = (value: ReturnType<typeof createComposer>) => ({ ...snapshot(value), draft: value.draft });
        /** A Send Draft whose answer was lost: the screen puts its whole composer back. */
        function failSendDraft() {
            const { value, sends } = screen();
            value.switchTo(a);
            Object.assign(value, sent);
            const input = composerSendText(sent, "draft");
            const attempt = { input, ...sends.idsFor(ref, input, true, sent), composer: sent };
            value.beginSend(a, { snapshot: sent, ...attempt, sent: "draft" });
            Object.assign(value, nothing);
            const outcome = { landed: false, ok: false, selected: true, composerEmpty: true };
            sends.settle(ref, attempt, { ...outcome, requestUncertain: true });
            value.settleSend(a, attempt.userMessageId, false);
            value.placeSend(a, attempt);
            expect(boxes(value)).toEqual(sent);
            return { value, sends, attempt };
        }

        it.each(["reload", "closed chat screen"])("keeps a new original after a %s", async (visit) => {
            const { value: failed } = failSendDraft();
            failed.input = "New original";
            await drive(failed.flush());
            const edited = now;
            now += HOUR;
            if (visit === "closed chat screen") failed.destroy();
            const next = screen();
            next.value.switchTo(a);
            expect(await drive(next.value.restore(a, landed))).toBeUndefined();
            // The boxes differ from what was sent, so they stay together; the sent text and its file go.
            const rest = { ...nothing, input: "New original", translate: "Translation" };
            expect(boxes(next.value)).toEqual(rest);
            expect(next.sends.retryIdFor(ref, sent)).toBeUndefined();
            const stored = (await drive(row(factory, a)))!;
            expect(stored).toMatchObject({ createdAt: edited, value: { input: "New original", files: [] } });
            for (const field of ["userMessageId", "requestId", "sent", "draft", "state"])
                expect(stored.value).not.toHaveProperty(field);
        });

        it.each([
            ["both texts of a translated send", "Typed text", nothing],
            [
                "only the translation once the typed text was corrected",
                "Corrected",
                { ...nothing, translate: "Corrected" },
            ],
        ])("takes away %s", async (_, typed, left) => {
            const { value: failed, sends } = screen();
            failed.switchTo(a);
            const both = { ...nothing, input: "Its translation", translate: "Typed text" };
            Object.assign(failed, both);
            const translation = { source: both.translate, destination: both.input, fileTags: "", language: "" };
            const attempt = { input: both.input, ...sends.idsFor(ref, both.input), translation };
            failed.beginSend(a, { snapshot: both, ...attempt });
            Object.assign(failed, nothing);
            const outcome = { landed: false, ok: false, selected: true, composerEmpty: true };
            sends.settle(ref, attempt, { ...outcome, requestUncertain: true });
            failed.settleSend(a, attempt.userMessageId, false);
            failed.placeSend(a, attempt);
            expect(boxes(failed)).toEqual(both);
            failed.translate = typed;
            await drive(failed.flush());
            const next = screen();
            next.value.switchTo(a);
            await drive(next.value.restore(a, landed));
            expect(boxes(next.value)).toEqual(left);
        });

        it.each([
            ["written after an ordinary send failed", false],
            // The Draft box stays when the main box is sent, and is journaled again only after a pause.
            ["left in the box by an ordinary send whose page was lost", true],
        ])("keeps Draft text %s", async (_, pageLost) => {
            const saved = { ...nothing, input: "Sent text", draft: "Unsent draft", userMessageId: "landed-message" };
            if (pageLost) await drive(journal.putComposerSend(a, { ...saved, state: "sending" }));
            else await drive(journal.putComposer(a, saved));
            const next = screen();
            next.value.switchTo(a);
            await drive(next.value.restore(a, landed));
            expect(boxes(next.value)).toEqual({ ...nothing, draft: "Unsent draft" });
            const stored = await drive(journal.readComposer(a));
            expect(stored).toMatchObject({ input: "", draft: "Unsent draft" });
            expect(stored).not.toHaveProperty("userMessageId");
            expect(await drive(journal.readComposerSend(a))).toBeNull();
        });

        it.each([
            ["does not bring back Draft text the user cleared after such a page was lost", "Unsent draft", ""],
            ["brings back Draft text of such a page once the draft shown without it is cleared", "", "Unsent draft"],
        ])("%s", async (_, shownDraft, left) => {
            const handoff = { ...nothing, input: "Sent text", draft: "Unsent draft", userMessageId: "landed-message" };
            await drive(journal.putComposerSend(a, { ...handoff, state: "sending" }));
            await drive(journal.putComposer(a, { ...nothing, input: "Follow-up", draft: shownDraft }));
            const first = screen();
            first.value.switchTo(a);
            await drive(first.value.restore(a, landed));
            expect(boxes(first.value)).toEqual({ ...nothing, input: "Follow-up", draft: shownDraft });
            await settle();
            Object.assign(first.value, nothing);
            await drive(first.value.flush());
            const second = screen();
            second.value.switchTo(a);
            await drive(second.value.restore(a, landed));
            expect(boxes(second.value)).toEqual({ ...nothing, draft: left });
        });

        it.each(["Unsent draft", "Unsent draft, edited"])(
            "keeps the last stored copy of the shown Draft text while the journal is full (%s)",
            async (shown) => {
                const { value: closed } = screen();
                closed.switchTo(a);
                Object.assign(closed, { input: "Sent text", draft: "Unsent draft" });
                closed.beginSend(a, { snapshot: boxes(closed), userMessageId: "answer-lost" });
                closed.input = "";
                await settle();
                // Other work fills the journal before the Draft text has a row of its own.
                await drive(fillJournal(factory));
                closed.destroy();
                closed.settleSend(a, "answer-lost", false);
                await settle();
                const { value: next } = screen();
                next.switchTo(a);
                let answer!: (arrived: boolean) => void;
                const asked = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
                await drive(next.restore(a, { ...checks, landed: asked }));
                await settle();
                expect(asked).toHaveBeenCalledOnce();
                next.draft = shown;
                answer(true);
                await settle();
                await drive(next.flush());
                expect(boxes(next)).toEqual({ ...nothing, draft: shown });
                expect(await drive(journal.readComposerSend(a))).toMatchObject({ draft: "Unsent draft" });
            },
        );

        it("takes a shown send's text at the next visit when only its second check found that it had arrived", async () => {
            const { value: closed } = screen();
            closed.switchTo(a);
            const value = { ...nothing, input: "Sent text", draft: "Unsent draft", userMessageId: "answer-lost" };
            // A replacement that failed halfway left the send in both rows.
            await drive(journal.putComposerSend(a, { ...value, state: "sending" }));
            await drive(journal.putComposer(a, value));
            const next = screen();
            next.value.switchTo(a);
            const answers = [undefined, true];
            await drive(next.value.restore(a, { ...checks, landed: async () => answers.shift() }));
            await settle();
            expect(boxes(next.value)).toEqual({ ...nothing, input: "Sent text", draft: "Unsent draft" });
            const last = screen();
            last.value.switchTo(a);
            await drive(last.value.restore(a, landed));
            expect(boxes(last.value)).toEqual({ ...nothing, draft: "Unsent draft" });
        });

        it.each([false, true])(
            "tells a change made after one more reload from the composer as it was sent (changed: %s)",
            async (changed) => {
                failSendDraft();
                const first = screen();
                first.value.switchTo(a);
                const recovery = (await drive(first.value.restore(a, checks)))!;
                first.sends.adopt(ref, { ...recovery, input: recovery.text });
                expect(boxes(first.value)).toEqual(sent);
                if (changed) first.value.input = "New original";
                await drive(first.value.flush());
                const second = screen();
                second.value.switchTo(a);
                await drive(second.value.restore(a, landed));
                expect(second.value.input).toBe(changed ? "New original" : "");
                expect(second.value.draft).toBe("");
            },
        );

        it("files what another tab typed while the send was being checked", async () => {
            vi.spyOn(recoveryDrafts, "refresh").mockResolvedValue();
            const { value: other } = failSendDraft();
            other.input = "New original";
            await drive(other.flush());
            const { value: current } = screen();
            current.switchTo(a);
            let answer!: (landed: boolean) => void;
            const asked = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
            const restoring = current.restore(a, { ...checks, landed: asked });
            for (let turn = 0; turn < 200 && !asked.mock.calls.length; turn++) await vi.advanceTimersByTimeAsync(1);
            other.input = "Typed in the other tab";
            await drive(other.flush());
            answer(true);
            await drive(restoring);
            expect(current.input).toBe("New original");
            expect(await drive(journal.readComposer(a))).toMatchObject({ input: "New original" });
            const drafts = await drive(journal.listDrafts());
            expect(drafts).toMatchObject([{ value: { input: "Typed in the other tab", draft: sent.draft } }]);
        });

        it("keeps the same composer typed again while its repeated send runs and lands", async () => {
            const { value, sends, attempt } = failSendDraft();
            const repeated = { ...attempt, ...sends.idsFor(ref, attempt.input, true, sent) };
            expect(repeated.userMessageId).toBe(attempt.userMessageId);
            value.beginSend(a, { snapshot: sent, ...repeated, sent: "draft" });
            Object.assign(value, nothing);
            Object.assign(value, sent);
            await drive(value.flush());
            sends.settle(ref, repeated, { landed: true, ok: true, selected: true, composerEmpty: false });
            value.settleSend(a, repeated.userMessageId, true);
            const next = screen();
            next.value.switchTo(a);
            await drive(next.value.restore(a, landed));
            expect(boxes(next.value)).toEqual(sent);
        });

        it.each(["reload", "closed chat screen"])(
            "leaves nothing after a %s when nothing was changed",
            async (visit) => {
                const { value: failed } = failSendDraft();
                await drive(failed.flush());
                if (visit === "closed chat screen") failed.destroy();
                const next = screen();
                next.value.switchTo(a);
                await drive(next.value.restore(a, landed));
                expect(boxes(next.value)).toEqual(nothing);
                expect(await drive(journal.readComposer(a))).toBeNull();
            },
        );
    });

    it("keeps a draft for 48 hours after its last edit and starts a fresh lifetime after expiry", async () => {
        const saved = { input: "first", translate: "", files: [] };
        await drive(journal.putComposer(a, saved));
        expect((await drive(row(factory, a)))?.createdAt).toBe(T0);
        now = T0 + 47 * HOUR;
        const edited = now;
        await drive(journal.putComposer(a, { ...saved, input: "edited" }));
        expect(await drive(row(factory, a))).toMatchObject({ createdAt: edited, updatedAt: edited });
        now = edited + 48 * HOUR - 1;
        expect(await drive(journal.readComposer(a))).toMatchObject({ input: "edited" });
        now++;
        expect(await drive(journal.readComposer(a))).toBeNull();
        await drive(journal.putComposer(a, { ...saved, input: "fresh" }));
        expect(await drive(row(factory, a))).toMatchObject({
            createdAt: now,
            updatedAt: now,
            value: { input: "fresh" },
        });
    });

    it("brings back a message written on over two days once the page is lost", async () => {
        const lost = composer();
        lost.switchTo(a);
        lost.input = "Started on Monday";
        await drive(lost.flush());
        now = T0 + 47 * HOUR;
        lost.input += ", continued on Wednesday";
        await drive(lost.flush());
        now = T0 + 49 * HOUR;
        const reloaded = composer();
        reloaded.switchTo(a);
        await drive(reloaded.restore(a, checks));
        expect(reloaded.input).toBe("Started on Monday, continued on Wednesday");
    });

    it("counts a repeated send's 48 hours from the press that sent it last", async () => {
        const lost = composer();
        lost.switchTo(a);
        const send = {
            snapshot: { input: "Still not delivered", draft: "", translate: "", files: [] },
            userMessageId: "repeated-message",
        };
        lost.beginSend(a, send);
        await drive(journal.readComposerSend(a));
        lost.settleSend(a, send.userMessageId, false);
        now = T0 + 47 * HOUR;
        lost.beginSend(a, send);
        await drive(journal.readComposerSend(a));
        lost.settleSend(a, send.userMessageId, false);
        now = T0 + 49 * HOUR;
        const reloaded = composer();
        reloaded.switchTo(a);
        await drive(reloaded.restore(a, checks));
        expect(reloaded.input).toBe("Still not delivered");
    });

    it("leaves a draft's age alone when only the app rewrites it", async () => {
        const saved = { input: "typed", translate: "", files: ["deleted"], userMessageId: "message" };
        await drive(journal.putComposer(a, saved));
        now = T0 + 47 * HOUR;
        const identity = { requestId: "request", requestEpoch: "epoch" };
        await drive(journal.updateComposerRequest(a, { userMessageId: "message" }, identity));
        expect(await drive(row(factory, a))).toMatchObject({ createdAt: T0, updatedAt: now, value: identity });
        await drive(journal.settleComposerSend(a, "message"));
        const reloaded = composer();
        reloaded.switchTo(a);
        await drive(reloaded.restore(a, { ...checks, inlayExists: async () => false }));
        await drive(reloaded.flush());
        expect(await drive(row(factory, a))).toMatchObject({
            createdAt: T0,
            updatedAt: now,
            value: { input: "typed", files: [] },
        });
        now = T0 + 48 * HOUR;
        expect(await drive(journal.readComposer(a))).toBeNull();
    });
});

describe("composer and send inlay claims", () => {
    let I: typeof import("./files/inlays");
    let client: typeof import("../storage/resourceClient");
    const reads = (id: string) =>
        vi.mocked(client.getResource).mock.calls.filter(([kind, key]) => kind === "inlays" && key === id).length;
    const write = (id: string) => I.setInlayAsset(id, { data: "{}", ext: "json", type: "signature", name: id });
    const halfLease = () => vi.advanceTimersByTimeAsync(ASSET_LEASE_MS / 2);

    beforeEach(async () => {
        I = await import("./files/inlays");
        client = await import("../storage/resourceClient");
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        vi.setSystemTime(T0);
        vi.spyOn(client, "getResourceEpoch").mockReturnValue("claims-epoch");
        vi.spyOn(client, "getResource").mockResolvedValue({
            revision: "inlay-revision",
            data: { name: "signature", ext: "json", type: "signature", text: "{}" },
        });
        vi.spyOn(client, "putResource").mockImplementation(async (_kind, _id, data) => ({
            revision: "inlay-revision",
            data,
        }));
        I.seedInlays([]);
    });
    afterEach(() => {
        I.seedInlays([]);
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it.each(["landed", "ok"] as const)(
        "a pending or uncertain send keeps renewing after %s until a server row confirms its user message",
        async (settlement) => {
            const { createSendDrafts } = await import("./sendDraft");
            const sends = createSendDrafts();
            const ref = { chaId: "c", chatId: "a" };
            const draft = { input: "hello{{inlayed::sent}}", userMessageId: "user-message", requestId: "request" };
            const outcome = { landed: false, ok: false, selected: false, composerEmpty: true };
            let confirmed = false;
            const read = vi.spyOn(client, "readRefs").mockImplementation(async (_refs, options) => {
                if (options?.chatSummaries)
                    return {
                        epoch: "claims-epoch",
                        items: [],
                        chatSummaries: [
                            { characterId: "c", id: "a", revision: "chat-revision", name: "A", fmIndex: -1 },
                        ],
                    };
                expect(options?.chatRows).toEqual([
                    {
                        characterId: "c",
                        id: "a",
                        revision: "chat-revision",
                        messageIds: [draft.userMessageId],
                        meta: [],
                    },
                ]);
                if (!confirmed) throw new Error("confirmation unavailable");
                return {
                    epoch: "claims-epoch",
                    items: [],
                    chatRows: [
                        {
                            characterId: "c",
                            id: "a",
                            revision: "chat-revision",
                            rows: [
                                {
                                    id: draft.userMessageId,
                                    after: null,
                                    message: { role: "user", data: draft.input, chatId: draft.userMessageId },
                                },
                            ],
                        },
                    ],
                };
            });
            try {
                await write("sent");
                sends.hold(ref, draft);
                const initial = reads("sent");
                await vi.advanceTimersByTimeAsync(2 * ASSET_LEASE_MS);
                expect(reads("sent")).toBe(initial + 4);
                expect(sends.settle(ref, draft, { ...outcome, requestUncertain: true })).toBe("keep");
                sends.finish(ref, draft);
                await halfLease();
                expect(reads("sent")).toBe(initial + 5);
                // The metadata is durable already; screen settlement is still not commit proof.
                expect(sends.settle(ref, draft, { ...outcome, [settlement]: true })).toBe("drop");
                await halfLease();
                expect(reads("sent")).toBe(initial + 6);
                expect(read).toHaveBeenCalled();
                confirmed = true;
                await halfLease();
                const committed = reads("sent");
                await vi.advanceTimersByTimeAsync(2 * ASSET_LEASE_MS);
                expect(reads("sent")).toBe(committed);
            } finally {
                sends.destroy();
                read.mockRestore();
            }
        },
    );

    it("a failed ordinary send transfers attachment ownership to restored marker text until that text is cleared", async () => {
        const { createComposer } = await import("./composerDrafts.svelte");
        const { createSendDrafts, composerSendText } = await import("./sendDraft");
        const composer = createComposer();
        const sends = createSendDrafts();
        const key = "c\u0000a";
        const ref = { chaId: "c", chatId: "a" };
        try {
            await write("attachment");
            await write("removed");
            composer.switchTo(key);
            composer.input = "hello";
            composer.files = ["attachment", "removed"];
            await vi.advanceTimersByTimeAsync(2 * ASSET_LEASE_MS);
            const removed = reads("removed");
            composer.removeFileAt(1);
            const snapshot = { input: composer.input, draft: "", translate: "", files: [...composer.files] };
            const draft = { input: composerSendText(snapshot), userMessageId: "failed-message" };
            sends.hold(ref, draft, snapshot);
            composer.beginSend(key, { snapshot, userMessageId: draft.userMessageId });
            composer.input = "";
            composer.files = [];
            const pending = reads("attachment");
            await halfLease();
            expect(reads("attachment")).toBe(pending + 1);
            expect(reads("removed")).toBe(removed);
            expect(sends.settle(ref, draft, { landed: false, ok: false, selected: true, composerEmpty: true })).toBe(
                "restore",
            );
            composer.settleSend(key, draft.userMessageId, false);
            expect(composer.placeSend(key, draft)).toBe(true);
            sends.placed(ref, draft);
            sends.finish(ref, draft);
            expect(composer.files).toEqual([]);
            expect(composer.input).toBe("hello{{inlayed::attachment}}");
            await vi.advanceTimersByTimeAsync(2 * ASSET_LEASE_MS);
            expect(reads("attachment")).toBe(pending + 5);
            composer.input = "";
            await halfLease();
            expect(reads("attachment")).toBe(pending + 5);
        } finally {
            composer.destroy();
            sends.destroy();
        }
    });

    it("a closed screen's text keeps its attachment until the next screen drops it", async () => {
        const { createComposer } = await import("./composerDrafts.svelte");
        const [closed, next] = [createComposer(), createComposer()];
        try {
            await write("attachment");
            closed.switchTo(a);
            closed.files = ["attachment"];
            closed.destroy();
            const before = reads("attachment");
            await vi.advanceTimersByTimeAsync(2 * ASSET_LEASE_MS);
            expect(reads("attachment")).toBe(before + 4);
            next.switchTo(a);
            expect(next.files).toEqual(["attachment"]);
            await halfLease();
            expect(reads("attachment")).toBe(before + 5);
            next.files = [];
            await halfLease();
            expect(reads("attachment")).toBe(before + 5);
        } finally {
            next.destroy();
        }
    });

    it("retained composer text owns all three inlay marker forms until the chat is deleted", async () => {
        const { createComposer } = await import("./composerDrafts.svelte");
        const composer = createComposer();
        try {
            for (const id of ["main", "draft", "translation"]) await write(id);
            const chat = { id: "a", name: "A", message: [], note: "", localLore: [] };
            installFlatDatabaseWithChats({ characters: [{ chaId: "c", type: "character", name: "C", chats: [chat] }] });
            seedChats(
                [{ characterId: "c", id: "a", revision: "chat-revision" }],
                [{ characterId: "c", revision: "order-revision", ids: ["a"] }],
            );
            composer.switchTo("c\u0000a");
            composer.input = "{{inlay::main}}";
            composer.draft = "{{inlayed::draft}}";
            composer.translate = "{{inlayeddata::translation}}";
            const before = ["main", "draft", "translation"].map(reads);
            composer.switchTo("c\u0000b");
            await vi.advanceTimersByTimeAsync(2 * ASSET_LEASE_MS);
            expect(["main", "draft", "translation"].map(reads)).toEqual(before.map((count) => count + 4));
            acceptRemoteChat({ characterId: "c", id: "a", revision: null, data: null });
            await vi.advanceTimersByTimeAsync(ASSET_LEASE_MS);
            expect(["main", "draft", "translation"].map(reads)).toEqual(before.map((count) => count + 4));
        } finally {
            composer.destroy();
        }
    });

    it("renews another tab's editable, hand-off and displaced journal rows until each row is removed", async () => {
        const oldKeyRange = globalThis.IDBKeyRange;
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        const factory = new IDBFactory();
        const locks = createFakeLockManager();
        function tab(id: string) {
            const storage = new Map<string, string>();
            return createDraftJournal({
                indexedDB: factory,
                locks,
                newId: () => id,
                report: () => {},
                storage: () => ({
                    get length() {
                        return storage.size;
                    },
                    key: (index) => [...storage.keys()][index] ?? null,
                    getItem: (key) => storage.get(key) ?? null,
                    setItem: (key, value) => {
                        storage.set(key, value);
                    },
                    removeItem: (key) => {
                        storage.delete(key);
                    },
                    clear: () => storage.clear(),
                }),
            });
        }
        const reader = tab("renewing-tab");
        const writer = tab("other-tab");
        const list = reader.listComposerValues.bind(reader);
        let polling: ReturnType<typeof list> = Promise.resolve([]);
        vi.spyOn(reader, "listComposerValues").mockImplementation(() => (polling = list()));
        const composer = createComposer({ journal: reader });
        async function renew() {
            await halfLease();
            // Let the journal read finish before advancing toward another renewal/deadline.
            await drive(polling);
            await vi.advanceTimersByTimeAsync(1);
        }
        try {
            expect(await drive(reader.start())).toBe(true);
            expect(await drive(writer.start())).toBe(true);
            const ids = ["editable", "handoff", "displaced"];
            for (const id of ids) await write(id);
            const draft = {
                input: "",
                translate: "",
                files: ["displaced"],
                state: "sending" as const,
                userMessageId: "old-send",
            };
            expect(await drive(writer.putComposerSend(a, draft))).toBe("written");
            expect(
                await drive(writer.putComposerSend(a, { ...draft, files: ["handoff"], userMessageId: "new-send" })),
            ).toBe("written");
            expect(await drive(writer.putComposer(a, { input: "{{inlay::editable}}", translate: "", files: [] }))).toBe(
                "written",
            );
            const recoveries = await drive(writer.listDrafts());
            expect(recoveries).toHaveLength(1);
            await drive(polling);
            for (let pass = 0; pass < 4; pass++) await renew();
            const before = ids.map(reads);
            await renew();
            expect(ids.map(reads)).toEqual(before.map((count) => count + 1));

            const editable = await drive(writer.readComposer(a));
            expect(editable).not.toBeNull();
            await drive(writer.removeComposer(a, { expected: { legacy: editable! } }));
            expect(await drive(writer.readComposer(a))).toBeNull();
            const removedEditable = ids.map(reads);
            await renew();
            expect(ids.map(reads)).toEqual([removedEditable[0], removedEditable[1] + 1, removedEditable[2] + 1]);
            await drive(writer.settleComposerSend(a, "new-send"));
            const removedHandoff = ids.map(reads);
            await renew();
            expect(ids.map(reads)).toEqual([removedHandoff[0], removedHandoff[1], removedHandoff[2] + 1]);
            expect(await drive(writer.removeDraft(recoveries[0].id))).toBe(true);
            const removedAll = ids.map(reads);
            await renew();
            expect(ids.map(reads)).toEqual(removedAll);
        } finally {
            composer.destroy();
            await drive(reader.close());
            await drive(writer.close());
            vi.stubGlobal("IDBKeyRange", oldKeyRange);
        }
    });
});
