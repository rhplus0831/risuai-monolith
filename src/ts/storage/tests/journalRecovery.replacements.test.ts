import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { language } from "src/lang";
import type { ChatOp } from "../../../../shared/chats.ts";
import type { Chat } from "../../../../shared/database.ts";
import { textHash } from "../../../../shared/textHash.ts";
import { translationSourceHash } from "../../../../shared/translation/hash.ts";
import { expectationOf } from "../chatExpectation";
import type { DraftEntry, DraftJournal } from "../draftJournal";
import { createFakeLockManager } from "./fakeLockManager";
import { settleFlush } from "./flushRetry";
import { bootMutations, m, plain, refK, warmMutationGraph } from "./mutationStoresHarness";
import type { StoreBackedServer } from "./storeBackedServer";

// What the question before Apply names for a chat's draft. `src/lib/Others/RecoveryDrafts.test.ts` has the dialog.

const io = vi.hoisted(() => ({ server: null as StoreBackedServer | null }));
vi.mock("../serverAuth", async () =>
    (await import("./serverAuthMock")).createServerAuthMock({
        authFetch: async (path, init, options) => {
            options?.beforeDispatch?.();
            return io.server!.fetch(path, init);
        },
    }),
);
vi.mock("../../alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock({}));

let h: Awaited<ReturnType<typeof bootMutations>>;
let journal: DraftJournal;
let recovery: typeof import("../journalRecovery");

beforeAll(() => warmMutationGraph(() => import("../journalRecovery")), 60_000);

beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.spyOn(navigator, "locks", "get").mockReturnValue(createFakeLockManager());
    h = await bootMutations((server) => (io.server = server));
    journal = (await import("../draftJournal")).pageDraftJournal();
    expect(await journal.start()).toBe(true);
    recovery = await import("../journalRecovery");
});

afterEach(async () => {
    h?.sync.stopResourceSync();
    await journal?.close();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    io.server?.close();
    io.server = null;
});

describe("the question before Apply of a chat's changes", () => {
    type Change = [op: ChatOp, before?: unknown];
    const lore = (id: string, comment: string, content: string) => ({
        id,
        key: "",
        secondkey: "",
        insertorder: 100,
        comment,
        content,
        mode: "normal",
        alwaysActive: false,
        selective: false,
    });
    const memory = (text: string) => ({ summaries: [{ text, chatMemos: ["a"], isImportant: false }] });
    /** A translation of `source`. */
    const translation = (words: string, source: string) => ({
        text: words,
        sourceHash: translationSourceHash(source),
        targetLanguage: "ko",
        translatedAt: 1,
    });
    const text = language.chatChangesRefused;
    const chat = () => h.fake.chat("c", "k")!.data;

    /** Another device's changes. */
    function change(...ops: ChatOp[]) {
        const { revision } = h.fake.chat("c", "k")!;
        h.fake.chatBatch([{ characterId: "c", chatId: "k", baseRevision: revision, ops }]);
    }
    /** Another device's changes, which this page received. */
    async function elsewhere(...ops: ChatOp[]) {
        await h.chat.ensureChatLoaded(refK);
        change(...ops);
        expect(h.chat.hydrateChat(h.fake.chat("c", "k")!)).toBe(true);
    }

    /** A draft of unsent changes, each with what it replaced if that is known. */
    async function draftOf(changes: Change[], createSnapshot?: Chat): Promise<DraftEntry> {
        const ops = changes.map(([op, ...before]) => ({
            op,
            ...(before.length > 0 ? { before: { value: before[0] } } : {}),
        }));
        const pending = { ops, baseRevision: h.fake.chat("c", "k")!.revision, groupId: "old-page-group" };
        const id = await journal.putDraft({
            epoch: h.fake.store.epoch(),
            scope: "chat",
            target: "c\0k",
            layers: { pending: { ...pending, ...(createSnapshot ? { createSnapshot } : {}) } },
        });
        return (await journal.listDrafts()).find((entry) => entry.id === id)!;
    }
    const named = async (...draft: Parameters<typeof draftOf>) =>
        (await recovery.recoveryDraftReplacements(await draftOf(...draft))).names;

    const fieldsOf = (at: string) => ({
        note: `Note ${at}`,
        name: `Name ${at}`,
        localLore: [lore("castle", "Castle", at), lore("river", "River", "always the same")],
        loreOverrides: [{ entry: lore("tower", "Tower", at), off: false }],
        promptPresetId: at,
        draftHookId: at,
    });
    const mapsOf = (at: string) => ({
        memos: { memo: { text: `Memo ${at}`, createdAt: 1, updatedAt: 1 } },
        scriptstate: { $health: at },
        bookmarkNames: { a: `Bookmark ${at}` },
        oocToggles: { style: at },
    });
    /** Changes of many kinds that leave the chat as it was at one time, made on it as it was at another. */
    const changes = (at: string, was: string): Change[] => [
        [{ op: "meta", set: fieldsOf(at) }, fieldsOf(was)],
        [{ op: "meta", merge: mapsOf(at) }, mapsOf(was)],
        [{ op: "setText", id: "a", text: `A ${at}` }, `A ${was}`],
        [{ op: "patchMessage", id: "b", set: { data: `B ${at}` } }, { data: `B ${was}` }],
        [{ op: "patchMessage", id: "c", set: { saying: at } }, { saying: was }],
    ];

    it.each([
        { state: "was changed since", at: "there", known: true, names: true },
        { state: "is as the edits found it", at: "before", known: true, names: false },
        { state: "is as the edits left it", at: "mine", known: true, names: false },
        { state: "differs and nothing tells what the edits found", at: "before", known: false, names: true },
        { state: "is as edits left it that do not tell what they found", at: "mine", known: false, names: false },
    ])("names all that would be lost, before anything is written: the chat $state", async (row) => {
        await elsewhere(...changes(row.at, "").map(([op]) => op));
        const entry = await draftOf(
            changes("mine", "before").map(([op, before]): Change => (row.known ? [op, before] : [op])),
        );
        const { units, names } = await recovery.recoveryDraftReplacements(entry);
        const lost = [
            language.authorNote,
            language.openChat.name,
            `${text.localLore}: Castle`,
            `${language.chatLoreOverrides.title}: Tower`,
            language.chatBinding.fields.promptPresetId,
            text.other,
            `${language.chatMemos.title}: Memo ${row.at}`,
            `${language.var}: health`,
            `${language.bookmark}: Bookmark ${row.at}`,
            language.oocToggles.title,
            `${text.messageText}: A ${row.at}`,
            `${text.messageText}: B ${row.at}`,
            `${text.other}: C`,
        ];
        expect([...names].sort()).toEqual(row.names ? lost.sort() : []);

        if (row.names) {
            expect(await recovery.applyRecoveryDraft(entry)).toEqual({ skipped: [], superseded: true });
            expect(h.fake.batchCount()).toBe(0);
            expect(chat().note).toBe(`Note ${row.at}`);
            expect(await journal.listDrafts()).toHaveLength(1);
        }
        expect(await recovery.applyRecoveryDraft(entry, units)).toEqual({ skipped: [] });
        expect(chat()).toMatchObject({ ...fieldsOf("mine"), ...mapsOf("mine") });
        expect(h.fake.texts("c", "k")).toEqual(["A mine", "B mine", "C"]);
        expect(await journal.listDrafts()).toEqual([]);
    });

    it("writes nothing and names it too when another device changed something else after the question", async () => {
        const entry = await draftOf([
            [{ op: "setText", id: "a", text: "A mine" }, "A"],
            [{ op: "meta", set: { note: "Note mine" } }, { note: "" }],
        ]);
        await elsewhere({ op: "setText", id: "a", text: "Written there. ".repeat(10) });
        const asked = await recovery.recoveryDraftReplacements(entry);
        const reply = `${text.messageText}: Written there. Written there. Written th…`;
        expect(asked.names).toEqual([reply]);
        await elsewhere({ op: "meta", set: { note: "Note there" } });
        expect(await recovery.applyRecoveryDraft(entry, asked.units)).toEqual({ skipped: [], superseded: true });
        expect(h.fake.batchCount()).toBe(0);

        const { units, names } = await recovery.recoveryDraftReplacements(entry);
        expect(names).toEqual([language.authorNote, reply]);
        expect(await recovery.applyRecoveryDraft(entry, units)).toEqual({ skipped: [] });
        expect(chat()).toMatchObject({ note: "Note mine", message: [{ data: "A mine" }, {}, {}] });
    });

    it("reads the newest version of the chat first, and fails while it cannot", async () => {
        const entry = await draftOf([[{ op: "setText", id: "a", text: "A mine" }, "A"]]);
        // This page heard of the change and has not read it yet.
        change({ op: "setText", id: "a", text: "A there" });
        h.chat.markChatStale(refK);
        h.fake.failNext = { status: 503, times: 100, match: (path) => path === "/api/resources/read" };
        await expect(settleFlush(recovery.recoveryDraftReplacements(entry))).rejects.toThrow("503");
        await expect(settleFlush(recovery.applyRecoveryDraft(entry))).rejects.toThrow("503");
        expect(h.fake.batchCount()).toBe(0);
        // A copy of the whole chat replaces nothing, so there is nothing to read for it.
        const copy = { ...plain(chat()), note: "Copied" };
        expect(await named([], copy)).toEqual([]);

        h.fake.failNext = null;
        const { names } = await settleFlush(recovery.recoveryDraftReplacements(entry));
        expect(names).toEqual([`${text.messageText}: A there`]);
    });

    it("names nothing once an earlier Apply made the chat anew, although the old one is back", async () => {
        await elsewhere({ op: "setText", id: "a", text: "A there" });
        const entry = await draftOf([[{ op: "setText", id: "a", text: "A mine" }, "A"]]);
        h.chat.createChat("c", { ...plain(chat()), id: entry.id });
        expect((await recovery.recoveryDraftReplacements(entry)).names).toEqual([]);
    });

    it("says that a damaged change cannot be applied", async () => {
        const entry = await draftOf([[{ op: "patchLore", field: "localLore" } as unknown as ChatOp]]);
        const invalid = language.recoveryDrafts.invalid;
        await expect(recovery.recoveryDraftReplacements(entry)).rejects.toThrow(invalid);
        await expect(recovery.applyRecoveryDraft(entry)).rejects.toThrow(invalid);
    });

    it("names the reply shown now when a plugin rewrote one that is gone, and not when that one is only hidden", async () => {
        const rewrite: Change = [
            { op: "patchMessage", id: "c", set: { data: "Rewritten" } },
            { data: "The first reply" },
        ];
        const thirdAfter = (hidden: string): ChatOp => {
            const candidates = [hidden, "third"].map((id) => ({ id, data: `The ${id} reply` }));
            return { op: "patchMessage", id: "c", set: { data: "The third reply", candidates, selected: 1 } };
        };
        await elsewhere(thirdAfter("second"));
        expect(await named([rewrite])).toEqual([`${text.messageText}: The third reply`]);
        await elsewhere(thirdAfter("first"));
        const again: Change = [
            { op: "patchMessage", id: "c", set: { data: "Rewritten again" } },
            { data: "Rewritten" },
        ];
        expect(await named([rewrite, again])).toEqual([]);
    });

    it("names nothing that Apply leaves out", async () => {
        await elsewhere(
            { op: "setText", id: "a", text: "A there" },
            { op: "meta", set: { hypaV3Data: memory("there") }, merge: mapsOf("there") },
        );
        expect(
            await named([
                [{ op: "setText", id: "gone", text: "mine" }, "before"],
                [{ op: "remove", ids: ["a"] }, m("a", "A", "char")],
                [{ op: "meta", set: { hypaV3Data: memory("mine") } }, { hypaV3Data: memory("before") }],
                [{ op: "meta", memoPins: { memo: true } }],
                [{ op: "append", anchor: { end: true }, messages: [m("b", "B mine")] }],
                [{ op: "replace", chat: plain(chat()) }],
            ]),
        ).toEqual([]);
    });

    it("names what is removed, and a summary list that nothing tells to be older", async () => {
        const fields = { ...fieldsOf("there"), hypaV3Data: memory("there") };
        await elsewhere(
            { op: "setText", id: "a", text: "A there" },
            { op: "meta", set: fields, merge: mapsOf("there") },
        );
        const summaries: Change = [{ op: "meta", set: { hypaV3Data: memory("mine") } }];
        const removed = language.recoveryDrafts.replacedRemoved;
        expect(
            (
                await named([
                    // Typed on the older text, and deleted after that.
                    [{ op: "setText", id: "a", text: "A mine" }, "A"],
                    [{ op: "remove", ids: ["a"] }, m("a", "A mine", "char")],
                    // A deletion of several messages does not tell what they held.
                    [{ op: "remove", ids: ["b", "c"] }],
                    [
                        { op: "meta", set: { localLore: fieldsOf("mine").localLore.slice(1) } },
                        { localLore: fieldsOf("before").localLore },
                    ],
                    [
                        {
                            op: "meta",
                            mergeUnset: { memos: ["memo"], scriptstate: ["$health"], oocToggles: ["style"] },
                        },
                        mapsOf("before"),
                    ],
                    summaries,
                ])
            ).sort(),
        ).toEqual(
            [
                removed(`${text.messageText}: A there`),
                removed(`${text.messageText}: B`),
                removed(`${text.messageText}: C`),
                removed(`${text.localLore}: Castle`),
                removed(`${language.chatMemos.title}: Memo there`),
                removed(`${language.var}: health`),
                // Toggles go by the name of them all, which are not removed.
                language.oocToggles.title,
                text.hypaV3Data,
            ].sort(),
        );
        // A list without summaries is nothing to lose.
        await elsewhere({ op: "meta", set: { hypaV3Data: { summaries: [] } } });
        expect(await named([summaries])).toEqual([]);
    });

    it("goes by what a change expected to replace when it was sent", async () => {
        const valuesOf = (at: string) => {
            const { note, localLore } = fieldsOf(at);
            return { note, localLore, memos: mapsOf(at).memos };
        };
        const mine = valuesOf("mine");
        const sent: ChatOp[] = [
            { op: "setText", id: "a", text: "A mine", expectBaseHash: textHash("A before"), expectBaseLength: 8 },
            {
                op: "setTranslation",
                id: "b",
                translation: translation("mine", "B"),
                expectTranslation: translation("before", "B"),
            },
            { op: "meta", set: { note: mine.note } },
            { op: "meta", merge: { memos: mine.memos } },
            { op: "patchLore", field: "localLore", order: ["castle", "river"], set: { castle: mine.localLore[0] } },
        ];
        const draft = sent.map((op): Change => [
            { ...op, ...expectationOf(op, { value: valuesOf("before") }) } as ChatOp,
        ]);
        const chatAt = (at: string): ChatOp[] => [
            { op: "setText", id: "a", text: `A ${at}` },
            { op: "setTranslation", id: "b", translation: translation(at, "B") },
            { op: "meta", set: valuesOf(at) },
        ];
        await elsewhere(...chatAt("before"));
        expect(await named(draft)).toEqual([]);
        await elsewhere(...chatAt("there"));
        expect((await named(draft)).sort()).toEqual(
            [
                `${text.messageText}: A there`,
                `${language.chatTranslation.title}: B`,
                language.authorNote,
                `${language.chatMemos.title}: Memo there`,
                `${text.localLore}: Castle`,
            ].sort(),
        );
    });

    it("names a newer text although the edit replaced it, when the editor still showed an older one", async () => {
        await elsewhere({ op: "setText", id: "a", text: "A there" });
        const edit: ChatOp = { op: "setText", id: "a", text: "A mine" };
        const shown = { expectBaseHash: textHash("A"), expectBaseLength: 1 };
        expect(await named([[{ ...edit, ...shown }, "A there"]])).toEqual([`${text.messageText}: A there`]);
        expect(await named([[edit, "A there"]])).toEqual([]);
    });

    it("names a newer translation of the same text, and none that Apply leaves out", async () => {
        const row = m("a", "A", "char");
        const wholeRow: Change = [{ op: "setMessage", message: { ...row, saying: "mine" } }, row];
        const translated: Change = [
            { op: "setTranslation", id: "a", translation: translation("Mine", "A") },
            translation("Before", "A"),
        ];
        await elsewhere({ op: "setTranslation", id: "a", translation: translation("Theirs", "A") });
        expect(await named([wholeRow])).toEqual([]);
        expect(await named([wholeRow, translated])).toEqual([`${language.chatTranslation.title}: A`]);
        await elsewhere(
            { op: "setText", id: "a", text: "A there" },
            { op: "setTranslation", id: "a", translation: translation("Theirs", "A there") },
        );
        expect(await named([translated])).toEqual([]);
    });

    it("names the order of a lorebook that was put in another order since", async () => {
        const [castle, river, tower] = ["Castle", "River", "Tower"].map((name) =>
            lore(name.toLowerCase(), name, "before"),
        );
        const moved: Change = [
            { op: "meta", set: { localLore: [river, tower, castle] } },
            { localLore: [castle, river, tower] },
        ];
        await elsewhere({ op: "meta", set: { localLore: [{ ...castle, content: "there" }, river, tower] } });
        expect(await named([moved])).toEqual([]);
        await elsewhere({ op: "meta", set: { localLore: [tower, castle, river] } });
        expect(await named([moved])).toEqual([`${text.localLore}: ${language.recoveryDrafts.replacedOrder}`]);
    });

    it("does not name an entry without an id that only leaves the folder the edit deleted", async () => {
        const { id: _none, ...added } = lore("", "Added there", "there");
        const folder = { ...lore("places", "Places", ""), mode: "folder", key: "places" };
        await elsewhere({ op: "meta", set: { localLore: [folder, { ...added, folder: "places" }] } });
        expect(await named([[{ op: "meta", set: { localLore: [] } }, { localLore: [folder] }]])).toEqual([]);
    });

    it("names what the rest of a partly saved Apply replaces, not what is saved already", async () => {
        const edit: ChatOp = { op: "setText", id: "a", text: "A mine" };
        const entry = await draftOf([
            [{ op: "meta", set: { note: "Note mine" } }, { note: "" }],
            [edit, "A"],
        ]);
        const rest = { ops: [edit], skipped: [], skippedOps: [] };
        expect(await journal.saveChatDraftRetry(entry.id, 0, rest)).toBe(true);
        await elsewhere({ op: "meta", set: { note: "Note there" } }, { op: "setText", id: "a", text: "A there" });
        const { units, names } = await recovery.recoveryDraftReplacements(entry);
        expect(names).toEqual([`${text.messageText}: A there`]);
        expect(await recovery.applyRecoveryDraft(entry)).toEqual({ skipped: [], superseded: true });
        expect(await recovery.applyRecoveryDraft(entry, units)).toEqual({ skipped: [] });
        expect(chat()).toMatchObject({ note: "Note there", message: [{ data: "A mine" }, {}, {}] });
    });

    it("does not name the draft's own earlier values", async () => {
        const [castle, river] = fieldsOf("").localLore;
        const overrides = [castle, river].map((entry) => ({ entry, off: false }));
        await elsewhere(
            { op: "setText", id: "a", text: "A typed" },
            { op: "meta", set: { note: "Typed" }, merge: { scriptstate: { $health: "2" } } },
            { op: "meta", set: { localLore: [river, castle], loreOverrides: overrides } },
            { op: "append", anchor: { end: true }, messages: [m("mine", "Sent")] },
        );
        expect(
            await named([
                [{ op: "append", anchor: { end: true }, messages: [m("mine", "Sent")] }],
                [{ op: "setText", id: "mine", text: "Sent, then edited" }],
                [{ op: "setText", id: "a", text: "A typed" }],
                [{ op: "setText", id: "a", text: "A typed to the end" }],
                [{ op: "meta", set: { note: "Typed" } }, { note: "" }],
                [{ op: "meta", set: { note: "Typed to the end" } }, { note: "Typed" }],
                [{ op: "meta", merge: { scriptstate: { $health: "2" } } }],
                [{ op: "meta", merge: { scriptstate: { $health: "1" } } }],
                [{ op: "patchLore", field: "localLore", order: ["river", "castle"] }],
                [{ op: "patchLore", field: "localLore", order: ["castle", "river"] }],
                [{ op: "meta", set: { loreOverrides: overrides } }],
                [{ op: "meta", set: { loreOverrides: overrides.toReversed() } }],
            ]),
        ).toEqual([]);
    });
});
