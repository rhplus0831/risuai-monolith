// @vitest-environment node
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { Message, MessageTranslation } from "../../../shared/database.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { storedTranslation } from "../../../shared/translation/messageTranslation.ts";
import { createChangeFeed, type ChangeFeedEvent } from "../data/changeFeed.ts";
import {
    createResourceStore,
    type ResourceStore,
    type WrittenChanges,
    ResourceValidationError,
} from "../data/resourceStore.ts";
import { createGenerationLock } from "../jobs/generationLock.ts";
import { deleteChatThroughTrash } from "./chatDeletion.ts";
import { installSnapshot } from "./stagedRestore.ts";
import {
    registerChatStoreHooks,
    bumped,
    characters,
    chat,
    conflictsOf,
    createCharacter,
    fileStore,
    group,
    kinds,
    m,
    memoryStore,
    messageIds,
    rejects,
    seed,
    snapshotState,
    stores,
    tempDir,
} from "./chatStoreHarness.ts";

// Message patches, ordering, translations, and persisted reply candidates in the server chat store.

registerChatStoreHooks();

describe("patchMessage", () => {
    const patch = (id: string, fields: { set?: Record<string, unknown>; unset?: string[] }): ChatOp =>
        ({ op: "patchMessage", id, ...fields }) as ChatOp;
    const row = (store: ResourceStore, id: string) => chat(store, "k")!.data.message.find((x) => x.chatId === id)!;
    const tr = (source: string, text = "translated"): MessageTranslation => ({
        text,
        sourceHash: translationSourceHash(source),
        targetLanguage: "ko",
        translatedAt: 1,
    });

    it("two writers on one message: a patch on an older revision keeps the other tab's text and fields, while setMessage still replaces the whole row", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        // Tab 1 edits the text; tab 2, still on the base, toggles Disable.
        const texted = store.applyChanges({ chats: [group("k", base, [{ op: "setText", id: "b", text: "B2" }])] })
            .chats[0].revision!;
        const disabled = store.applyChanges({ chats: [group("k", base, [patch("b", { set: { disabled: true } })])] })
            .chats[0];
        expect(disabled).toEqual({ characterId: "c", id: "k", revision: bumped(texted, 1), stale: true });
        expect(row(store, "b")).toEqual({ ...m("b", "B2"), disabled: true });
        // Tab 1, also behind now, patches another field: both tabs' fields stay.
        store.applyChanges({ chats: [group("k", base, [patch("b", { set: { saying: "s", name: "n" } })])] });
        expect(row(store, "b")).toEqual({ ...m("b", "B2"), disabled: true, saying: "s", name: "n" });
        // An unset removes only the named field; a set of role or data takes the message shape.
        store.applyChanges({
            chats: [group("k", base, [patch("b", { unset: ["disabled", "missing"], set: { role: "char" } })])],
        });
        expect(row(store, "b")).toEqual({ ...m("b", "B2", "char"), saying: "s", name: "n" });
        expect(messageIds(store, "k")).toEqual(["a", "b", "c"]);
        // The whole-row op on the same older base reverts what it has not seen (the documented trade-off).
        store.applyChanges({ chats: [group("k", base, [{ op: "setMessage", message: m("b", "B3") }])] });
        expect(row(store, "b")).toEqual(m("b", "B3"));

        // A patch whose target is gone changes nothing and is reported `missing`; the group's earlier
        // op commits.
        const current = chat(store, "k")!.revision!;
        store.applyChanges({ chats: [group("k", current, [{ op: "remove", ids: ["c"] }])] });
        const after = chat(store, "k")!.revision!;
        const gone = store.applyChanges({
            chats: [
                group("k", base, [
                    { op: "meta", merge: { scriptstate: { $x: "1" } } },
                    patch("c", { set: { disabled: true } }),
                ]),
            ],
        }).chats[0];
        expect(gone).toEqual({
            characterId: "c",
            id: "k",
            revision: bumped(after, 1),
            stale: true,
            targets: ["missing"],
        });
        expect((chat(store, "k")!.data as { scriptstate?: unknown }).scriptstate).toEqual({ $x: "1" });
        expect(messageIds(store, "k")).toEqual(["a", "b"]);
    });

    it("never changes a stored translation, closes an open generation fence, and applies whatever the stored row's key order", () => {
        const store = memoryStore();
        const base = seed(store).chat;
        const translation = tr("B");
        let revision = store.applyChanges({
            chats: [group("k", base, [{ op: "setTranslation", id: "b", translation }])],
        }).chats[0].revision!;
        // A translation in `set` or `unset` is ignored: the stored one stays, whatever the patch carries.
        store.applyChanges({
            chats: [group("k", revision, [patch("b", { set: { translation: tr("B", "other"), disabled: true } })])],
        });
        expect(row(store, "b")).toEqual({ ...m("b", "B"), translation, disabled: true });
        store.applyChanges({
            chats: [group("k", revision, [patch("b", { unset: ["translation", "disabled"], set: { name: "n" } })])],
        });
        expect(row(store, "b")).toEqual({ ...m("b", "B"), translation, name: "n" });
        // A patch of the text leaves the translation to go stale by hash, as setText does.
        store.applyChanges({ chats: [group("k", revision, [patch("b", { set: { data: "B!" } })])] });
        expect(row(store, "b")).toEqual({ ...m("b", "B!"), translation, name: "n" });
        expect(storedTranslation(row(store, "b"))).toBeNull();

        // An open generation on `a`: the patch is a manual write, so the fence closes and the
        // generation's later checkpoint is ignored, while the patched field and the streamed text stay.
        revision = chat(store, "k")!.revision!;
        revision = store.applyChanges({
            chats: [
                group("k", revision, [
                    { op: "begin", id: "a", generationId: "g1" },
                    { op: "setText", id: "a", text: "partial", generation: { id: "g1", seq: 1 } },
                ]),
            ],
        }).chats[0].revision!;
        const patched = store.applyChanges({ chats: [group("k", revision, [patch("a", { set: { disabled: true } })])] })
            .chats[0];
        expect(patched).toEqual({ characterId: "c", id: "k", revision: bumped(revision, 1) });
        const late = store.applyChanges({
            chats: [
                group("k", patched.revision!, [
                    { op: "setText", id: "a", text: "late chunk", generation: { id: "g1", seq: 2, final: true } },
                ]),
            ],
        }).chats[0];
        expect(late.checkpoints).toEqual(["ignored"]);
        expect(row(store, "a")).toEqual({ ...m("a", "partial"), disabled: true });
        // A new generation on the current revision takes the message over again after the patch.
        const next = store.applyChanges({
            chats: [
                group("k", late.revision!, [
                    { op: "begin", id: "a", generationId: "g2" },
                    { op: "setText", id: "a", text: "two", generation: { id: "g2", seq: 1 } },
                ]),
            ],
        }).chats[0];
        expect(next.checkpoints).toEqual(["applied"]);
        expect(row(store, "a")).toEqual({ ...m("a", "two"), disabled: true });
    });

    it("is refused as generating on a message a job owns, unless it carries the owner's token, and applies to the chat's other messages", () => {
        const lock = createGenerationLock();
        const store = createResourceStore({ file: ":memory:", kinds, guard: lock });
        stores.push(store);
        const base = seed(store).chat;
        const token = "token-1";
        lock.addToken(token);
        lock.acquire({ characterId: "c", chatId: "k", messageId: "b" }, { jobId: "J1", generationId: "g1", token });
        const state = snapshotState(store);
        const writes = store.writeCount();
        expect(
            conflictsOf(() =>
                store.applyChanges({ chats: [group("k", base, [patch("b", { set: { disabled: true } })])] }),
            ),
        ).toEqual([
            { kind: "chat", characterId: "c", id: "k", revision: base, reason: "generating", messageIds: ["b"] },
        ]);
        // Generating is answered before a stale-revision conflict and with nothing written. The entry
        // names only the targeted messages a job owns, not the free ones.
        expect(
            conflictsOf(() =>
                store.applyChanges({
                    chats: [group("k", base, [{ op: "remove", ids: ["a", "c"] }, patch("b", { unset: ["name"] })])],
                }),
            ),
        ).toEqual([
            { kind: "chat", characterId: "c", id: "k", revision: base, reason: "generating", messageIds: ["b"] },
        ]);
        expect(snapshotState(store)).toBe(state);
        expect(store.writeCount()).toBe(writes);
        // Another message of the chat is open to a patch.
        const other = store.applyChanges({ chats: [group("k", base, [patch("a", { set: { disabled: true } })])] })
            .chats[0];
        expect(other.revision).toBe(bumped(base, 1));
        expect(row(store, "a")).toEqual({ ...m("a", "A"), disabled: true });
        // The owner's in-process write passes with its token.
        const own = store.applyChanges(
            { chats: [group("k", other.revision!, [patch("b", { set: { saying: "owner" } })])] },
            { epoch: store.epoch(), jobToken: token },
        ).chats[0];
        expect(own.revision).toBe(bumped(base, 2));
        expect(row(store, "b")).toEqual({ ...m("b", "B"), saying: "owner" });
    });

    it("publishes a field-only patch as the stored row from the actual base, and a patch that changes nothing as a count-only patch", () => {
        const feed = createChangeFeed();
        const store = createResourceStore({ file: ":memory:", kinds, feed });
        stores.push(store);
        const events: Extract<ChangeFeedEvent, { type: "change" }>[] = [];
        feed.subscribe((event) => {
            if (event.type === "change") events.push(event);
        });
        const base = seed(store).chat;
        const storedBase = store.applyChanges({ chats: [group("k", base, [{ op: "setText", id: "b", text: "B2" }])] })
            .chats[0].revision!;
        const patched = store.applyChanges({
            chats: [group("k", base, [patch("b", { set: { disabled: true }, unset: ["name"] })])],
        }).chats[0];
        expect(events.at(-1)!.changes.chats).toEqual([
            {
                characterId: "c",
                id: "k",
                revision: patched.revision,
                trashedAt: null,
                // No message has a time and the metadata is untouched: the summary is the stored base's.
                summaryBase: storedBase,
                patch: {
                    baseRevision: storedBase,
                    count: 3,
                    messages: [{ after: "a", message: { ...m("b", "B2"), disabled: true } }],
                },
            },
        ]);
        // The same value again: the revision moves (an applied op), the row is not republished.
        const same = store.applyChanges({ chats: [group("k", base, [patch("b", { set: { disabled: true } })])] })
            .chats[0];
        expect(same.revision).toBe(bumped(patched.revision!, 1));
        expect(events.at(-1)!.changes.chats).toEqual([
            {
                characterId: "c",
                id: "k",
                revision: same.revision,
                trashedAt: null,
                summaryBase: patched.revision,
                patch: { baseRevision: patched.revision, count: 3 },
            },
        ]);
    });
});

describe("message positions", () => {
    it("inserts at the start, after a message, and at the end, keeps several inserted messages in order, and agrees with an array model", () => {
        const store = memoryStore();
        let revision = seed(store).chat;
        const apply = (ops: ChatOp[]) => {
            revision = store.applyChanges({ chats: [group("k", revision, ops)] }).chats[0].revision!;
        };
        apply([
            { op: "append", messages: [m("s1"), m("s2")], anchor: { start: true } },
            { op: "append", messages: [m("a1"), m("a2")], anchor: { after: "a" } },
            { op: "append", messages: [m("e1"), m("e2")], anchor: { end: true } },
        ]);
        expect(messageIds(store, "k")).toEqual(["s1", "s2", "a", "a1", "a2", "b", "c", "e1", "e2"]);
        apply([{ op: "remove", ids: ["a1", "b"] }]);
        // Gaps left by removals do not disturb later inserts around them.
        apply([
            { op: "append", messages: [m("x")], anchor: { after: "a" } },
            { op: "append", messages: [m("y")], anchor: { after: "a2" } },
        ]);
        expect(messageIds(store, "k")).toEqual(["s1", "s2", "a", "x", "a2", "y", "c", "e1", "e2"]);
        // An empty chat takes start and end inserts alike.
        const empty = store.applyChanges({ chats: [group("e", null, [{ op: "create", chat: {} as never }])] }).chats[0]
            .revision!;
        store.applyChanges({
            chats: [
                group("e", empty, [
                    { op: "append", messages: [m("q")], anchor: { end: true } },
                    { op: "append", messages: [m("p")], anchor: { start: true } },
                ]),
            ],
        });
        expect(messageIds(store, "e")).toEqual(["p", "q"]);

        // Deterministic pseudo-random inserts and removes against an array model.
        const model = messageIds(store, "k");
        let seed32 = 34857;
        const rand = (n: number) => {
            seed32 = (Math.imul(seed32, 1664525) + 1013904223) >>> 0;
            return seed32 % n;
        };
        for (let i = 0; i < 300; i++) {
            let op: ChatOp;
            if (model.length > 0 && rand(4) === 0) {
                const index = rand(model.length);
                op = { op: "remove", ids: [model[index]] };
                model.splice(index, 1);
            } else {
                const index = rand(model.length + 1);
                const id = `r${i}`;
                op = {
                    op: "append",
                    messages: [m(id)],
                    anchor:
                        index === 0
                            ? { start: true }
                            : index === model.length
                              ? { end: true }
                              : { after: model[index - 1] },
                };
                model.splice(index, 0, id);
            }
            apply([op]);
            expect(messageIds(store, "k")).toEqual(model);
        }
    });

    it("refuses an append without pre-assigned unique ids, before any write", () => {
        const store = memoryStore();
        const revision = seed(store).chat;
        rejects(
            () =>
                store.applyChanges({
                    chats: [
                        group("k", revision, [
                            { op: "append", messages: [{ role: "user", data: "x" } as never], anchor: { end: true } },
                        ]),
                    ],
                }),
            "chats[0].ops[0]: message.chatId must be a valid id",
        );
        rejects(
            () =>
                store.applyChanges({
                    chats: [
                        group("k", revision, [{ op: "append", messages: [m("n"), m("n")], anchor: { end: true } }]),
                    ],
                }),
            "chats[0].ops[0]: append.messages has duplicate ids",
        );
        expect(chat(store, "k")!.revision).toBe(revision);
    });
});

describe("message translations", () => {
    const tr = (text: string, source: string, extra: Partial<MessageTranslation> = {}): MessageTranslation => ({
        text,
        sourceHash: translationSourceHash(source),
        targetLanguage: "ko",
        translatedAt: 1,
        ...extra,
    });
    const setTr = (id: string, translation: MessageTranslation | null): ChatOp => ({
        op: "setTranslation",
        id,
        translation,
    });
    const message = (store: ResourceStore, chatId: string, id: string) =>
        chat(store, chatId)!.data.message.find((x) => x.chatId === id)! as unknown as Record<string, unknown>;

    it("applies a translation of the stored text, ignores a stale one unchanged, clears with null, moves the revision only for a change, reports the outcomes in op order, and applies on an older revision", () => {
        const store = memoryStore();
        const tokens = seed(store);
        const T = tr("ㄱ", "A");
        let r = store.applyChanges({ chats: [group("k", tokens.chat, [setTr("a", T)])] }).chats[0];
        expect(r).toEqual({ characterId: "c", id: "k", revision: bumped(tokens.chat, 1), translations: ["applied"] });
        expect(message(store, "k", "a")).toEqual({ role: "user", data: "A", chatId: "a", translation: T });
        expect(storedTranslation(message(store, "k", "a") as never)).toBe("ㄱ");
        let revision = r.revision!;

        // A translation of a text the message does not hold: ignored, nothing written.
        const state = store.readKinds([characters], { chats: true });
        const writes = store.writeCount();
        r = store.applyChanges({ chats: [group("k", revision, [setTr("a", tr("x", "not A"))])] }).chats[0];
        expect(r).toEqual({ characterId: "c", id: "k", revision, translations: ["ignored"] });
        // Each successful group publishes one chat reference, including ignored or identical translations.
        expect(store.readKinds([characters], { chats: true })).toEqual({ ...state, cursor: state.cursor + 1 });
        expect(store.writeCount()).toBe(writes);
        // The identical translation again (a replay): applied, nothing moves.
        r = store.applyChanges({ chats: [group("k", revision, [setTr("a", T)])] }).chats[0];
        expect(r).toEqual({ characterId: "c", id: "k", revision, translations: ["applied"] });
        expect(store.readKinds([characters], { chats: true })).toEqual({ ...state, cursor: state.cursor + 2 });
        expect(store.writeCount()).toBe(writes);
        // A different translation of the same text (an edit by hand) replaces it.
        const T2 = tr("ㄱ (edited)", "A", { presetId: "p", edited: true });
        r = store.applyChanges({ chats: [group("k", revision, [setTr("a", T2)])] }).chats[0];
        expect(r).toEqual({ characterId: "c", id: "k", revision: bumped(revision, 1), translations: ["applied"] });
        expect(message(store, "k", "a").translation).toEqual(T2);
        revision = r.revision!;

        // null clears whatever the text is; clearing an absent one is applied without a move.
        r = store.applyChanges({ chats: [group("k", revision, [setTr("a", null)])] }).chats[0];
        expect(r).toEqual({ characterId: "c", id: "k", revision: bumped(revision, 1), translations: ["applied"] });
        expect(message(store, "k", "a")).toEqual({ role: "user", data: "A", chatId: "a" });
        revision = r.revision!;
        r = store.applyChanges({ chats: [group("k", revision, [setTr("a", null)])] }).chats[0];
        expect(r).toEqual({ characterId: "c", id: "k", revision, translations: ["applied"] });

        // One outcome per setTranslation, in op order; the hash is checked against the text as the
        // group's earlier ops left it; the group named an older revision, so the result says so.
        r = store.applyChanges({
            chats: [
                group("k", tokens.chat, [
                    { op: "setText", id: "b", text: "B2" },
                    setTr("b", tr("ㄴ", "B")),
                    setTr("b", tr("ㄴ2", "B2")),
                    setTr("c", null),
                ]),
            ],
        }).chats[0];
        expect(r).toEqual({
            characterId: "c",
            id: "k",
            revision: bumped(revision, 2),
            translations: ["ignored", "applied", "applied"],
            stale: true,
        });
        expect(message(store, "k", "b")).toEqual({
            role: "user",
            data: "B2",
            chatId: "b",
            translation: tr("ㄴ2", "B2"),
        });
        revision = r.revision!;

        // A missing message: its translation is `ignored` and its target `missing`; the group's meta
        // op commits.
        const gone = store.applyChanges({
            chats: [group("k", revision, [{ op: "meta", set: { note: "n" } }, setTr("zz", null)])],
        }).chats[0];
        expect(gone).toEqual({
            characterId: "c",
            id: "k",
            revision: bumped(revision, 1),
            translations: ["ignored"],
            targets: ["missing"],
        });
        expect(chat(store, "k")!.data).toMatchObject({ note: "n" });
    });

    it("setMessage never changes a stored translation or its absence, setText leaves it to go stale by hash, a generation's checkpoints keep it, setTranslation leaves the fence open, and replace writes what it carries", () => {
        const store = memoryStore();
        const tokens = seed(store);
        const T = tr("ㄱ", "A");
        let revision = store.applyChanges({ chats: [group("k", tokens.chat, [setTr("a", T)])] }).chats[0].revision!;

        // A whole-message write without the key, with an older translation, and with a newer one: T stays.
        const carried = [
            { ...m("a", "A"), name: "no key" },
            { ...m("a", "A"), name: "older", translation: tr("old", "A", { translatedAt: 0 }) },
            { ...m("a", "A"), name: "newer", translation: tr("new", "A", { translatedAt: 99 }) },
        ];
        for (const sent of carried) {
            revision = store.applyChanges({
                chats: [group("k", revision, [{ op: "setMessage", message: sent as never }])],
            }).chats[0].revision!;
            expect(message(store, "k", "a"), sent.name).toEqual({ ...m("a", "A"), name: sent.name, translation: T });
        }
        // A stored absence is kept too: a setMessage cannot introduce a translation.
        revision = store.applyChanges({
            chats: [
                group("k", revision, [
                    { op: "setMessage", message: { ...m("b", "B"), translation: tr("ㄴ", "B") } as never },
                ]),
            ],
        }).chats[0].revision!;
        expect(message(store, "k", "b")).toEqual(m("b", "B"));

        // A text edit keeps the field; the translation is stale by hash until the text is back.
        revision = store.applyChanges({ chats: [group("k", revision, [{ op: "setText", id: "a", text: "A2" }])] })
            .chats[0].revision!;
        expect(message(store, "k", "a").translation).toEqual(T);
        expect(storedTranslation(message(store, "k", "a") as never)).toBeNull();
        revision = store.applyChanges({ chats: [group("k", revision, [{ op: "setText", id: "a", text: "A" }])] })
            .chats[0].revision!;
        expect(storedTranslation(message(store, "k", "a") as never)).toBe("ㄱ");

        // A generation's checkpoint writes (the runner's whole-message writes) keep it as well, and a
        // setTranslation in between is not a manual write: the fence stays open for the next checkpoint.
        let r = store.applyChanges({
            chats: [
                group("k", revision, [
                    { op: "begin", id: "a", generationId: "g1" },
                    { op: "setMessage", message: m("a", "gen 1", "char") as never, generation: { id: "g1", seq: 1 } },
                ]),
            ],
        }).chats[0];
        expect(r.checkpoints).toEqual(["applied"]);
        expect(message(store, "k", "a")).toEqual({ ...m("a", "gen 1", "char"), translation: T });
        revision = r.revision!;
        const G = tr("생성 1", "gen 1");
        r = store.applyChanges({ chats: [group("k", revision, [setTr("a", G)])] }).chats[0];
        expect(r.translations).toEqual(["applied"]);
        revision = r.revision!;
        r = store.applyChanges({
            chats: [
                group("k", revision, [
                    { op: "setText", id: "a", text: "gen 2", generation: { id: "g1", seq: 2 } },
                    {
                        op: "setMessage",
                        message: m("a", "gen 3", "char") as never,
                        generation: { id: "g1", seq: 3, final: true },
                    },
                ]),
            ],
        }).chats[0];
        expect(r.checkpoints).toEqual(["applied", "applied"]);
        expect(message(store, "k", "a")).toEqual({ ...m("a", "gen 3", "char"), translation: G });
        revision = r.revision!;

        // A whole-chat write is the other writer of the field: it stores what it carries, or nothing.
        const R = tr("ㄱ (replaced)", "A");
        revision = store.applyChanges({
            chats: [
                group("k", revision, [
                    {
                        op: "replace",
                        chat: {
                            id: "k",
                            name: "K",
                            message: [{ ...m("a", "A"), translation: R }, m("b", "B")],
                        } as never,
                    },
                ]),
            ],
        }).chats[0].revision!;
        expect(message(store, "k", "a")).toEqual({ ...m("a", "A"), translation: R });
        store.applyChanges({
            chats: [
                group("k", revision, [
                    { op: "replace", chat: { id: "k", name: "K", message: [m("a", "A")] } as never },
                ]),
            ],
        });
        expect(message(store, "k", "a")).toEqual(m("a", "A"));
    });

    it("refuses a malformed setTranslation before any write, and drops (never refuses) a message translation that is not a MessageTranslation on create, append, and replace", () => {
        const store = memoryStore();
        const tokens = seed(store);
        const T = tr("ㄱ", "A");
        const before = snapshotState(store);
        const writes = store.writeCount();
        const shape = "setTranslation must be { id, translation: MessageTranslation | null }";
        const malformed: unknown[] = [
            undefined,
            "legacy",
            { text: "x" },
            { ...T, sourceHash: "" },
            { ...T, translatedAt: Number.POSITIVE_INFINITY },
            { ...T, targetLanguage: 1 },
        ];
        for (const translation of malformed) {
            rejects(
                () =>
                    store.applyChanges({
                        chats: [
                            group("k", tokens.chat, [
                                { op: "setText", id: "a", text: "changed" },
                                { op: "setTranslation", id: "a", translation } as never,
                            ]),
                        ],
                    }),
                `chats[0].ops[1]: ${shape}`,
            );
        }
        rejects(
            () =>
                store.applyChanges({
                    chats: [group("k", tokens.chat, [{ op: "setTranslation", id: "", translation: T } as never])],
                }),
            `chats[0].ops[0]: ${shape}`,
        );
        expect(snapshotState(store)).toBe(before);
        expect(store.writeCount()).toBe(writes);

        // An imported chat keeps its messages: the unsupported translations are dropped, a valid one
        // (fresh or stale) is kept as sent.
        const stale = tr("ㄴ", "B before the edit");
        const created = store.applyChanges({
            ops: [createCharacter("d")],
            chats: [
                group(
                    "n",
                    null,
                    [
                        {
                            op: "create",
                            chat: {
                                name: "N",
                                message: [
                                    { ...m("a", "A"), translation: "legacy string" },
                                    { ...m("b", "B"), translation: stale },
                                    { ...m("c", "C"), translation: null },
                                    { ...m("d", "D"), translation: { text: "no hash" } },
                                ],
                            } as never,
                        },
                    ],
                    "d",
                ),
            ],
        }).chats[0];
        const stored = (id: string) =>
            store
                .readRefs([], { chats: [{ characterId: "d", id: "n" }] })
                .chats[0].data!.message.find((x) => x.chatId === id);
        expect(stored("a")).toEqual(m("a", "A"));
        expect(stored("b")).toEqual({ ...m("b", "B"), translation: stale });
        expect(stored("c")).toEqual(m("c", "C"));
        expect(stored("d")).toEqual(m("d", "D"));
        let revision = created.revision!;
        revision = store.applyChanges({
            chats: [
                group(
                    "n",
                    revision,
                    [
                        {
                            op: "append",
                            messages: [
                                { ...m("e", "E"), translation: 5 },
                                { ...m("f", "F"), translation: tr("ㅍ", "F") },
                            ] as never,
                            anchor: { end: true },
                        },
                    ],
                    "d",
                ),
            ],
        }).chats[0].revision!;
        expect(stored("e")).toEqual(m("e", "E"));
        expect(stored("f")).toEqual({ ...m("f", "F"), translation: tr("ㅍ", "F") });
        store.applyChanges({
            chats: [
                group(
                    "n",
                    revision,
                    [
                        {
                            op: "replace",
                            chat: {
                                id: "n",
                                name: "N",
                                message: [{ ...m("a", "A"), translation: ["not", "one"] }],
                            } as never,
                        },
                    ],
                    "d",
                ),
            ],
        });
        expect(stored("a")).toEqual(m("a", "A"));
    });
});

describe("persisted reply candidates", () => {
    const candidates = [
        { id: "first", data: "First", scriptstateAfter: { $x: "1" } },
        { id: "second", data: "Second", scriptstateAfter: { $x: "2" } },
    ];
    const checkpoint = { before: { $x: "0" }, after: { $x: "2" } };
    const reply = () => ({ ...m("r", "Second", "char"), candidates, selected: 1, scriptstateCheckpoint: checkpoint });
    const init = (store: ResourceStore) =>
        store.applyChanges({
            ops: [createCharacter("c")],
            chats: [
                group("k", null, [
                    { op: "create", chat: { name: "K", note: "", localLore: [], message: [m("u", "q"), reply()] } },
                ]),
            ],
        });
    const row = (store: ResourceStore) => chat(store, "k")!.data.message.find((entry) => entry.chatId === "r")!;
    const write = (store: ResourceStore, ops: ChatOp[]) =>
        store.applyChanges({ chats: [group("k", store.chatRevision("c", "k"), ops)] });

    const select = (candidateId: string, candidatesRevision: number, messageId = "r"): ChatOp => ({
        op: "selectCandidate",
        messageId,
        candidateId,
        expect: { candidatesRevision },
    });

    function storeWithLegacyMemos(guard?: ReturnType<typeof createGenerationLock>) {
        const file = path.join(tempDir(), "live.sqlite");
        const store = createResourceStore({ file, kinds, guard });
        stores.push(store);
        init(store);
        write(store, [{ op: "meta", set: { scriptstate: checkpoint.after } }]);
        const db = new DatabaseSync(file);
        try {
            db.exec(
                "UPDATE chatMetadata SET meta = json_set(meta, '$.memos', json('[]')) WHERE chatSeq = (SELECT seq FROM chats WHERE id = 'k')",
            );
        } finally {
            db.close();
        }
        return store;
    }

    /** Observe real SQLite reads, including how far a lazy iterator is consumed. */
    function watchCandidateReads() {
        const carrier = { calls: 0, ids: [] as string[] };
        const cleanup = { calls: 0, ids: [] as string[], plans: [] as string[][], indexRows: [] as number[] };
        const prepare = DatabaseSync.prototype.prepare;
        const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql) {
            const statement = prepare.call(this, sql);
            const isCarrier = /FROM messages\b/.test(sql) && /AS role\b/.test(sql) && /AS isComment\b/.test(sql);
            const isCleanup = /^SELECT id, data FROM messages\b/.test(sql) && sql.includes("scriptstateCheckpoint");
            if (!isCarrier && !isCleanup) return statement;
            const reads = isCarrier ? carrier : cleanup;
            const start = (args: unknown[]) => {
                reads.calls++;
                if (isCleanup) {
                    const explain = prepare.call(this, `EXPLAIN QUERY PLAN ${sql}`);
                    const plan = Reflect.apply(explain.all, explain, args) as ReturnType<typeof explain.all>;
                    cleanup.plans.push(plan.map((row) => String(row.detail)));
                    const index = prepare
                        .call(
                            this,
                            "SELECT sql FROM sqlite_schema WHERE type = 'index' AND name = 'messages_checkpoints'",
                        )
                        .get();
                    const predicate = String(index?.sql).split(/\bWHERE\b/i)[1];
                    // Count the actual partial index entries, independently of the cleanup filter.
                    // An empty index plus its query plan proves that SQLite reads no message row.
                    const count = predicate
                        ? prepare
                              .call(
                                  this,
                                  `SELECT COUNT(*) AS n FROM messages INDEXED BY messages_checkpoints
                            WHERE chatSeq = ? AND (${predicate})`,
                              )
                              .get(Number(args[0]))!.n
                        : -1;
                    cleanup.indexRows.push(Number(count));
                }
            };
            const record = (row: ReturnType<typeof statement.get>) => {
                if (row) reads.ids.push(String(isCarrier ? row.chatId : row.id));
            };
            const { all, get, iterate } = statement;
            statement.all = function (...args) {
                start(args);
                const rows = Reflect.apply(all, this, args) as ReturnType<typeof all>;
                rows.forEach(record);
                return rows;
            };
            statement.get = function (...args) {
                start(args);
                const row = Reflect.apply(get, this, args) as ReturnType<typeof get>;
                record(row);
                return row;
            };
            statement.iterate = function* (...args) {
                start(args);
                for (const row of Reflect.apply(iterate, this, args) as ReturnType<typeof iterate>) {
                    record(row);
                    yield row;
                }
                return undefined;
            };
            return statement;
        });
        return { carrier, cleanup, restore: () => spy.mockRestore() };
    }

    const expectIndexedCleanup = ({ plans }: ReturnType<typeof watchCandidateReads>["cleanup"]) => {
        expect(plans.length).toBeGreaterThan(0);
        for (const plan of plans) {
            // One indexed search, with no correlated json_tree/json_each candidate traversal. When
            // it returns no rows below, the empty checkpoint index needs no message-row reads.
            expect(plan).toEqual([expect.stringMatching(/SEARCH messages USING INDEX messages_checkpoints\b/)]);
        }
    };

    it.each([0, 500])(
        "reads two carrier rows and no cleanup rows or candidate arrays in a 1,000-message chat with %i candidate lists",
        (candidateLists) => {
            const observed = watchCandidateReads();
            try {
                const store = memoryStore();
                const texts = [
                    { id: "first", data: "First" },
                    { id: "second", data: "Second" },
                ];
                const messages = Array.from({ length: 1_000 }, (_, index) => ({
                    ...m(`m${index}`, index % 2 ? "Second" : "Question", index % 2 ? "char" : "user"),
                    ...(candidateLists && index % 2 ? { candidates: texts, selected: 1 } : {}),
                }));
                store.applyChanges({
                    ops: [createCharacter("c")],
                    chats: [
                        group("k", null, [
                            { op: "create", chat: { name: "K", note: "", localLore: [], message: messages } },
                        ]),
                    ],
                });
                const selected = write(store, [select("first", candidateLists ? 1 : 0, "m999")]);
                expect(selected.chats[0].selections).toEqual([candidateLists ? "applied" : "refused"]);
                expect(observed.carrier.calls).toBe(1);
                expect(observed.carrier.ids).toHaveLength(2);
                expect(observed.carrier.ids).toEqual(["m999", "m998"]);

                write(store, [{ op: "append", anchor: { end: true }, messages: [m("next", "Next question")] }]);
                expect(observed.cleanup.calls).toBe(1);
                expectIndexedCleanup(observed.cleanup);
                expect(observed.cleanup.ids).toEqual([]);
                expect(observed.cleanup.indexRows).toEqual([0]);
                const saved = chat(store, "k")!.data.message;
                expect(saved).toHaveLength(1_001);
                expect(saved[999].data).toBe(candidateLists ? "First" : "Second");
                const history = saved.filter((message) => message.candidates);
                expect(history).toHaveLength(candidateLists);
                for (const message of history) expect(message.candidates).toEqual(texts);
            } finally {
                observed.restore();
            }
        },
    );

    it("selects only a trailing char carrier after skipping comments and checking its predecessor", () => {
        const scenarios: { prefix: Message[]; tail: Message[]; role: Message["role"]; outcome: string }[] = [
            { prefix: [], tail: [], role: "char", outcome: "applied" },
            { prefix: [m("u")], tail: [], role: "char", outcome: "applied" },
            { prefix: [m("older", "Older reply", "char")], tail: [], role: "char", outcome: "refused" },
            { prefix: [m("u")], tail: [m("later", "Later reply", "char")], role: "char", outcome: "refused" },
            { prefix: [], tail: [], role: "user", outcome: "refused" },
        ];
        for (const { prefix, tail, role, outcome } of scenarios) {
            const store = memoryStore();
            store.applyChanges({
                ops: [createCharacter("c")],
                chats: [
                    group("k", null, [
                        {
                            op: "create",
                            chat: {
                                name: "K",
                                note: "",
                                localLore: [],
                                message: [
                                    ...prefix,
                                    { ...m("between", "Comment", "char"), isComment: true },
                                    { ...reply(), role },
                                    ...tail,
                                    { ...m("trailing", "Comment", "user"), isComment: true },
                                ],
                            },
                        },
                    ]),
                ],
            });
            const before = chat(store, "k")!;
            expect(write(store, [select("first", 1)]).chats[0].selections).toEqual([outcome]);
            if (outcome === "refused") expect(chat(store, "k")).toEqual(before);
            else expect(row(store)).toMatchObject({ data: "First", selected: 0 });
        }
    });

    it.each(["whole-chat import", "snapshot restore", "opening a file without the index"])(
        "cleans both checkpoint locations after %s, keeps candidate texts, and leaves no cleanup rows",
        async (source) => {
            const dir = tempDir();
            const observed = watchCandidateReads();
            try {
                let store = fileStore(dir);
                const texts = [
                    { id: "first", data: "First" },
                    { id: "second", data: "Second" },
                ];
                // Whole-chat create is the resource store's import boundary. Separate rows ensure that
                // both the message checkpoint and a candidate-only snapshot reach the partial index.
                store.applyChanges({
                    ops: [createCharacter("c")],
                    chats: [
                        group("k", null, [
                            {
                                op: "create",
                                chat: {
                                    name: "K",
                                    note: "",
                                    localLore: [],
                                    message: [
                                        { ...reply(), candidates: texts },
                                        { ...m("snapshots", "Second", "char"), candidates, selected: 1 },
                                    ],
                                },
                            },
                        ]),
                    ],
                });
                if (source === "snapshot restore") {
                    const snapshot = path.join(dir, "snapshot.sqlite");
                    await store.backupTo(snapshot);
                    const db = new DatabaseSync(snapshot);
                    try {
                        // Snapshots can predate the index and contain non-canonical JSON spacing.
                        db.exec("DROP INDEX IF EXISTS messages_checkpoints");
                        for (const row of db.prepare("SELECT id, data FROM messages").all()) {
                            db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(
                                JSON.stringify(JSON.parse(String(row.data)), null, 2),
                                row.id,
                            );
                        }
                    } finally {
                        db.close();
                    }
                    store.applyChanges({ chats: [group("j", null, [{ op: "create", chat: {} as never }])] });
                    deleteChatThroughTrash(store, "c", "k");
                    await installSnapshot(store, snapshot, kinds);
                }
                if (source === "opening a file without the index") {
                    store.close();
                    const db = new DatabaseSync(path.join(dir, "live.sqlite"));
                    try {
                        db.exec("DROP INDEX IF EXISTS messages_checkpoints");
                        expect(
                            db.prepare("SELECT name FROM sqlite_schema WHERE name = 'messages_checkpoints'").get(),
                        ).toBeUndefined();
                    } finally {
                        db.close();
                    }
                    store = fileStore(dir);
                }
                observed.cleanup.calls = 0;
                observed.cleanup.ids.length = 0;
                observed.cleanup.plans.length = 0;
                observed.cleanup.indexRows.length = 0;
                expect(row(store).scriptstateCheckpoint).toEqual(checkpoint);
                expect(chat(store, "k")!.data.message[1].candidates).toEqual(candidates);
                write(store, [{ op: "append", anchor: { end: true }, messages: [m("next")] }]);
                const saved = chat(store, "k")!.data.message;
                expect(saved).toHaveLength(3);
                expect(saved[0]).not.toHaveProperty("scriptstateCheckpoint");
                expect(saved[0].candidates).toEqual(texts);
                expect(saved[1].candidates).toEqual(texts);
                expect(observed.cleanup.ids.sort()).toEqual(["r", "snapshots"]);

                observed.cleanup.ids.length = 0;
                write(store, [{ op: "append", anchor: { end: true }, messages: [m("next-again")] }]);
                expect(observed.cleanup.calls).toBe(2);
                expectIndexedCleanup(observed.cleanup);
                expect(observed.cleanup.ids).toEqual([]);
                expect(observed.cleanup.indexRows).toEqual([2, 0]);
            } finally {
                observed.restore();
            }
        },
    );

    it("switches stored fields and unchanged variables by candidate id, preserving edits and the turn baseline", () => {
        const store = memoryStore();
        init(store);
        const translation = (data: string, text: string): MessageTranslation => ({
            text,
            sourceHash: translationSourceHash(data),
            targetLanguage: "ko",
            translatedAt: 1,
        });
        const before = { $x: "0", $foreign: "0" };
        const leaving = { $x: "2", $foreign: "2", $removed: "2" };
        const target = { $x: "1", $foreign: "1", $added: "1" };
        write(store, [
            {
                op: "patchMessage",
                id: "r",
                set: {
                    data: "Edited second",
                    generationInfo: { model: "edited" },
                    promptInfo: { promptName: "edited" },
                    candidates: [
                        {
                            id: "first",
                            data: "First",
                            generationInfo: { model: "first" },
                            promptInfo: { promptName: "first" },
                            translation: translation("First", "첫째"),
                            scriptstateAfter: target,
                        },
                        { id: "second", data: "Second", scriptstateAfter: leaving },
                        { id: "text", data: "Text only", translation: translation("old text", "stale") },
                    ],
                    selected: 1,
                    scriptstateCheckpoint: { before, after: leaving },
                },
            },
            { op: "setTranslation", id: "r", translation: translation("Edited second", "편집") },
            { op: "meta", set: { scriptstate: leaving } },
            {
                op: "append",
                anchor: { end: true },
                messages: [{ ...m("comment", "annotation", "char"), isComment: true }],
            },
        ]);
        const readByTab = chat(store, "k")!;
        const revision = row(store).candidatesRevision!;
        write(store, [{ op: "meta", merge: { scriptstate: { $foreign: "9" } } }]);
        const switched = store.applyChanges({ chats: [group("k", readByTab.revision, [select("first", revision)])] });
        expect(switched.chats[0].selections).toEqual(["applied"]);
        expect(row(store)).toMatchObject({
            data: "First",
            generationInfo: { model: "first" },
            promptInfo: { promptName: "first" },
            translation: translation("First", "첫째"),
            selected: 0,
            candidatesRevision: revision + 1,
            scriptstateCheckpoint: { before, after: target },
        });
        expect(row(store).candidates![1]).toEqual({
            id: "second",
            data: "Edited second",
            generationInfo: { model: "edited" },
            promptInfo: { promptName: "edited" },
            translation: translation("Edited second", "편집"),
            scriptstateAfter: leaving,
        });
        expect(chat(store, "k")!.data.scriptstate).toEqual({ $x: "1", $foreign: "9", $added: "1" });
        write(store, [select("text", revision + 1)]);
        expect(row(store).scriptstateCheckpoint).toEqual({ before });
        expect(row(store).data).toBe("Text only");
        expect(row(store).translation).toEqual(translation("old text", "stale"));
        for (const field of ["generationInfo", "promptInfo"] as const) expect(row(store)[field]).toBeUndefined();
        expect(chat(store, "k")!.data.scriptstate).toEqual({ $x: "1", $foreign: "9", $added: "1" });
        write(store, [select("second", revision + 2)]);
        expect(row(store)).toMatchObject({
            data: "Edited second",
            selected: 1,
            candidatesRevision: revision + 3,
            generationInfo: { model: "edited" },
            promptInfo: { promptName: "edited" },
            translation: translation("Edited second", "편집"),
            scriptstateCheckpoint: { before, after: leaving },
        });
        expect(chat(store, "k")!.data.scriptstate).toEqual({ $x: "1", $foreign: "9", $added: "1" });
    });

    it("switches candidate variables while preserving malformed stored memos", () => {
        const store = storeWithLegacyMemos();
        const result = write(store, [select("first", row(store).candidatesRevision!)]);

        expect(result.chats[0].selections).toEqual(["applied"]);
        expect(row(store)).toMatchObject({ data: "First", selected: 0 });
        const { scriptstate, memos } = chat(store, "k")!.data;
        expect({ scriptstate, memos }).toEqual({ scriptstate: candidates[0].scriptstateAfter, memos: [] });
    });

    it.each(["two become three", "full ring rotates"])(
        "refuses stale candidate revisions when %s and remembers every selection outcome on resend",
        (scenario) => {
            const store = memoryStore();
            init(store);
            const count = scenario === "full ring rotates" ? 16 : 2;
            const list = Array.from({ length: count }, (_, i) => ({ id: `C${i}`, data: `Reply ${i}` }));
            write(store, [
                {
                    op: "patchMessage",
                    id: "r",
                    set: { candidates: list, selected: count - 1, data: list.at(-1)!.data },
                },
            ]);
            const stale = chat(store, "k")!;
            const staleRevision = row(store).candidatesRevision!;
            const newer = [...(count === 16 ? list.slice(1) : list), { id: `C${count}`, data: "New reply" }];
            write(store, [
                {
                    op: "patchMessage",
                    id: "r",
                    set: { candidates: newer, selected: newer.length - 1, data: "New reply" },
                },
            ]);
            const stored = row(store);
            const ops: ChatOp[] = [
                select(`C${count - 2}`, staleRevision),
                select(count === 16 ? "C0" : "unknown", stored.candidatesRevision!),
                { op: "meta", set: { note: "independent edit" } },
            ];
            const request = { ...group("k", stale.revision, ops), groupId: `stale-${count}` };
            const answer = store.applyChanges({ chats: [request] });
            expect(answer.chats[0].selections).toEqual(["refused", "refused"]);
            expect(row(store)).toEqual(stored);
            expect(chat(store, "k")!.data.note).toBe("independent edit");
            write(store, [{ op: "meta", set: { note: "later edit" } }]);
            const resend = store.applyChanges({ chats: [{ ...request, retry: true }] });
            expect(resend.chats[0].selections).toEqual(["refused", "refused"]);
            expect(row(store)).toEqual(stored);
            expect(chat(store, "k")!.data.note).toBe("later edit");
        },
    );

    it("takes a switch from the reroll it names whatever the counter says, and refuses it once another is shown", () => {
        const store = memoryStore();
        init(store);
        const from = (candidateId: unknown, to: string) =>
            write(store, [
                {
                    op: "selectCandidate",
                    messageId: "r",
                    candidateId: to,
                    expect: { candidatesRevision: 7, candidateId },
                } as ChatOp,
            ]).chats[0].selections;
        const before = chat(store, "k");
        expect(from("first", "second")).toEqual(["refused"]);
        for (const id of [3, null]) expect(() => from(id, "first")).toThrow(ResourceValidationError);
        expect(chat(store, "k")).toEqual(before);
        expect(from("second", "first")).toEqual(["applied"]);
        expect(row(store)).toMatchObject({ data: "First", selected: 0 });
    });

    it("returns a refusal without advancing the chat revision when the selected reply has been removed", () => {
        const store = memoryStore();
        init(store);
        const candidatesRevision = row(store).candidatesRevision!;
        write(store, [{ op: "remove", ids: ["r"] }]);
        const before = chat(store, "k")!;
        expect(before.data.message.map((message) => message.chatId)).toEqual(["u"]);

        const result = write(store, [select("first", candidatesRevision)]).chats[0];
        expect(result).toMatchObject({ revision: before.revision, selections: ["refused"] });
        expect(result.targets).toBeUndefined();
        expect(chat(store, "k")).toEqual(before);
    });

    it.each(["older reply", "two-reply tail", "user tail"])(
        "refuses a candidate switch on a %s without changing the chat",
        (tail) => {
            const store = memoryStore();
            init(store);
            const messages: Message[] =
                tail === "older reply"
                    ? [m("u2", "next"), m("r2", "new reply", "char")]
                    : [m("tail", "tail", tail === "user tail" ? "user" : "char")];
            write(store, [{ op: "append", anchor: { end: true }, messages }]);
            const before = chat(store, "k")!;
            const answer = write(store, [select("first", row(store).candidatesRevision!)]);
            expect(answer.chats[0].selections).toEqual(["refused"]);
            expect(chat(store, "k")).toEqual(before);
            if (tail === "two-reply tail") {
                write(store, [{ op: "patchMessage", id: "tail", set: { candidates, selected: 1 } }]);
                const current = chat(store, "k")!;
                const newest = current.data.message.at(-1)!;
                const result = write(store, [select("first", newest.candidatesRevision!, "tail")]);
                expect(result.chats[0].selections).toEqual(["refused"]);
                expect(chat(store, "k")).toEqual(current);
            }
        },
    );

    it("refuses a locked candidate carrier with the generating conflict", () => {
        const lock = createGenerationLock();
        const store = createResourceStore({ file: ":memory:", kinds, guard: lock });
        stores.push(store);
        init(store);
        lock.addToken("owner");
        lock.acquire(
            { characterId: "c", chatId: "k", messageId: "r" },
            { jobId: "J", generationId: "G", token: "owner" },
        );
        const before = chat(store, "k")!;
        expect(conflictsOf(() => write(store, [select("first", row(store).candidatesRevision!)]))).toEqual([
            {
                kind: "chat",
                characterId: "c",
                id: "k",
                revision: before.revision,
                reason: "generating",
                messageIds: ["r"],
            },
        ]);
        expect(chat(store, "k")).toEqual(before);
    });

    it("refuses an oversized refreshed candidate list without trimming or applying any part of the switch", () => {
        const store = memoryStore();
        init(store);
        write(store, [{ op: "patchMessage", id: "r", set: { data: "x".repeat(192 * 1024) } }]);
        const before = chat(store, "k")!;
        const result = write(store, [select("first", row(store).candidatesRevision!)]);
        expect(result.chats[0].selections).toEqual(["refused"]);
        expect(chat(store, "k")).toEqual(before);
    });

    it.each([0, 50])("checks the return checkpoint before switching with %i KiB of older replies", (older) => {
        const store = memoryStore();
        init(store);
        const after = { $x: "v".repeat(50 * 1024) };
        const list = [
            ...(older ? [{ id: "older", data: "c".repeat(older * 1024) }] : []),
            { id: "first", data: "First", scriptstateAfter: {} },
            { id: "second", data: "Second", scriptstateAfter: after },
        ];
        write(store, [
            { op: "meta", set: { scriptstate: after } },
            {
                op: "patchMessage",
                id: "r",
                set: { candidates: list, selected: list.length - 1, scriptstateCheckpoint: { before: null, after } },
            },
            { op: "setText", id: "r", text: "e".repeat(96 * 1024) },
        ]);
        // The pair fits with First active. Returning to Second needs its 50 KiB snapshot twice.
        const before = chat(store, "k")!;
        const switchTo = (id: string) => write(store, [select(id, row(store).candidatesRevision!)]).chats[0].selections;
        expect(switchTo("first")).toEqual(["refused"]);
        expect(chat(store, "k")).toEqual(before);

        const shorter = "e".repeat(90 * 1024);
        write(store, [{ op: "setText", id: "r", text: shorter }]);
        expect(switchTo("first")).toEqual(["applied"]);
        expect(switchTo("second")).toEqual(["applied"]);
        expect(row(store).data).toBe(shorter);
        expect(chat(store, "k")!.data.scriptstate).toEqual(after);
    });

    it("refuses malformed and oversized candidate writes atomically and owns revisions across old whole-row writes and list removal", () => {
        const store = memoryStore();
        init(store);
        const original = snapshotState(store);
        const invalid = [
            { candidates: [candidates[0]], selected: 0 },
            { candidates: [candidates[0], candidates[0]], selected: 0 },
            { candidates: [{ id: "", data: "A" }, candidates[1]] },
            { candidates: [{ id: "a".repeat(33), data: "A" }, candidates[1]] },
            { candidates: [{ id: "a", data: 3 }, candidates[1]] },
            { candidates: [{ id: "a", data: "A", generationInfo: { model: 3 } }, candidates[1]] },
            { candidates: [{ id: "a", data: "A", promptInfo: { promptName: 3 } }, candidates[1]] },
            { candidates: [{ id: "a", data: "A", translation: {} }, candidates[1]] },
            { candidates: [{ id: "a", data: "A", scriptstateAfter: [] }, candidates[1]] },
            { candidates: Array.from({ length: 17 }, (_, i) => ({ id: String(i), data: "A" })) },
            { candidates: [{ id: "a", data: "A".repeat(256 * 1024) }, candidates[1]] },
            {
                candidates: [
                    { id: "a", data: "A".repeat(100 * 1024) },
                    { id: "b", data: "B".repeat(100 * 1024) },
                ],
            },
            { selected: 2 },
            { selected: 0.5 },
            { candidatesRevision: -1 },
            { scriptstateCheckpoint: { after: null } },
            { scriptstateCheckpoint: { before: [] } },
            { scriptstateCheckpoint: { before: null, after: { $x: "X".repeat(64 * 1024) } } },
        ];
        for (const fields of invalid) {
            for (const op of [
                { op: "patchMessage", id: "r", set: fields },
                { op: "setMessage", message: { ...reply(), ...fields } },
            ] as ChatOp[]) {
                expect(
                    () => write(store, [{ op: "meta", set: { note: "must roll back" } }, op]),
                    JSON.stringify(fields).slice(0, 150),
                ).toThrow(ResourceValidationError);
                expect(snapshotState(store)).toBe(original);
            }
        }
        expect(row(store).candidatesRevision).toBe(1);
        const old = structuredClone(row(store));
        write(store, [{ op: "patchMessage", id: "r", set: { selected: 0, candidatesRevision: 99 } }]);
        expect(row(store).candidatesRevision).toBe(2);
        write(store, [{ op: "setMessage", message: old }]);
        expect(row(store)).toMatchObject({ selected: 1, candidatesRevision: 3 });
        write(store, [{ op: "patchMessage", id: "r", unset: ["candidates", "selected", "candidatesRevision"] }]);
        expect(row(store).candidatesRevision).toBe(4);
        expect(row(store).candidates).toBeUndefined();
        write(store, [{ op: "setMessage", message: old }]);
        expect(row(store).candidatesRevision).toBe(5);
        write(store, [{ op: "setMessage", message: old }]);
        expect(row(store).candidatesRevision).toBe(5);
    });

    it("drops corrupt optional candidate fields on stored chat, collection, and own-write reads while keeping the reply", () => {
        const dir = tempDir();
        const store = fileStore(dir);
        init(store);
        const db = new DatabaseSync(path.join(dir, "live.sqlite"));
        try {
            db.prepare("UPDATE messages SET data = ? WHERE id = 'r'").run(
                JSON.stringify({
                    ...reply(),
                    candidates: [{ id: "only", data: "keep the carrier" }],
                    selected: 9,
                    candidatesRevision: -1,
                    scriptstateCheckpoint: { before: [] },
                }),
            );
        } finally {
            db.close();
        }
        const expected = m("r", "Second", "char");
        expect(row(store)).toEqual(expected);
        expect(store.readRefs([], { chatCollections: ["c"] }).chatCollections[0].chats[0].data.message[1]).toEqual(
            expected,
        );
        expect(store.readKinds([characters], { chats: true }).chats![0].data.message[1]).toEqual(expected);
        let written: WrittenChanges | undefined;
        store.applyChanges(
            { chats: [group("k", store.chatRevision("c", "k"), [{ op: "setText", id: "r", text: "Edited" }])] },
            {
                changes: true,
                committed(_applied, changes) {
                    written = changes;
                    return [];
                },
            },
        );
        expect(written?.chats).toHaveLength(1);
        expect(written!.chats[0]!.rows.map((entry) => JSON.parse(entry.data))).toEqual([
            { ...expected, data: "Edited" },
        ]);
        expect(row(store)).toMatchObject({ ...expected, data: "Edited" });
    });

    it("retains the same snapshots for separate and coalesced end appends, stripping comments", () => {
        const saved = [false, true].map((coalesced) => {
            const store = memoryStore();
            init(store);
            const newest = { ...reply(), chatId: "newest" };
            const comment = { ...reply(), chatId: "comment", isComment: true };
            write(
                store,
                coalesced
                    ? [{ op: "append", anchor: { end: true }, messages: [newest, comment] }]
                    : [
                          { op: "append", anchor: { end: true }, messages: [newest] },
                          { op: "append", anchor: { end: true }, messages: [comment] },
                      ],
            );
            return chat(store, "k")!.data.message.map(({ candidatesRevision: _revision, ...message }) => message);
        });
        const cleaned = {
            ...m("r", "Second", "char"),
            candidates: [
                { id: "first", data: "First" },
                { id: "second", data: "Second" },
            ],
            selected: 1,
        };
        const expected = [
            m("u", "q"),
            cleaned,
            { ...reply(), chatId: "newest" },
            { ...cleaned, chatId: "comment", isComment: true },
        ];
        expect(saved).toEqual([expected, expected]);
    });

    it("keeps the newest reply's snapshots after a start insertion and restores the selected candidate's variables", () => {
        const store = memoryStore();
        init(store);
        write(store, [{ op: "meta", set: { scriptstate: { $x: "2" } } }]);

        write(store, [{ op: "append", anchor: { start: true }, messages: [m("earlier", "Earlier question")] }]);

        expect(messageIds(store, "k")).toEqual(["earlier", "u", "r"]);
        expect(row(store).scriptstateCheckpoint).toEqual(checkpoint);
        expect(row(store).candidates).toEqual(candidates);
        expect(chat(store, "k")!.data.scriptstate).toEqual({ $x: "2" });

        const answer = write(store, [select("first", row(store).candidatesRevision!)]);
        expect(answer.chats[0].selections).toEqual(["applied"]);
        expect(row(store)).toMatchObject({
            data: "First",
            selected: 0,
            scriptstateCheckpoint: { before: { $x: "0" }, after: { $x: "1" } },
        });
        expect(chat(store, "k")!.data.scriptstate).toEqual({ $x: "1" });
    });

    it.each(["setMessage", "patchMessage"] as const)(
        "acknowledges refused snapshot replay through %s in a later group and permits the lock owner",
        (op) => {
            const lock = createGenerationLock();
            const store = createResourceStore({ file: ":memory:", kinds, guard: lock });
            stores.push(store);
            init(store);
            const old = structuredClone(row(store));
            write(store, [{ op: "append", anchor: { end: true }, messages: [m("next", "Next question")] }]);
            const cleaned = row(store);
            expect(cleaned).not.toHaveProperty("scriptstateCheckpoint");
            expect(cleaned.candidates).toEqual([
                { id: "first", data: "First" },
                { id: "second", data: "Second" },
            ]);
            const replay: ChatOp =
                op === "setMessage"
                    ? { op, message: old }
                    : {
                          op,
                          id: "r",
                          set: { scriptstateCheckpoint: old.scriptstateCheckpoint, candidates: old.candidates },
                      };

            const answer = write(store, [replay]).chats[0];
            expect(answer.candidateRows).toEqual([
                { id: "r", candidatesRevision: cleaned.candidatesRevision, cleared: true },
            ]);
            expect(row(store)).toEqual(cleaned);

            const token = "snapshot-owner";
            lock.addToken(token);
            lock.acquire({ characterId: "c", chatId: "k", messageId: "r" }, { token, jobId: "J", generationId: "g" });
            store.applyChanges({ chats: [group("k", store.chatRevision("c", "k"), [replay])] }, { jobToken: token });
            expect(row(store).scriptstateCheckpoint).toEqual(checkpoint);
            expect(row(store).candidates).toEqual(candidates);
        },
    );

    it("acknowledges cleaned candidate rows, omits unchanged rows, and replays the original corrections", () => {
        const store = memoryStore();
        init(store);
        const append = {
            ...group("k", store.chatRevision("c", "k"), [
                { op: "append", anchor: { end: true }, messages: [m("next", "Next question")] },
            ]),
            groupId: "clean-candidate-snapshots",
        };
        const answer = store.applyChanges({ chats: [append] }).chats[0];
        expect(answer.candidateRows).toEqual([{ id: "r", candidatesRevision: 2, cleared: true }]);
        expect(row(store)).not.toHaveProperty("scriptstateCheckpoint");
        expect(row(store).candidates).toEqual([
            { id: "first", data: "First" },
            { id: "second", data: "Second" },
        ]);
        expect(row(store).candidatesRevision).toBe(2);

        const plainAppend = write(store, [
            { op: "append", anchor: { end: true }, messages: [m("plain", "Another question")] },
        ]).chats[0];
        expect(plainAppend).not.toHaveProperty("candidateRows");
        const edited = candidates.map(({ scriptstateAfter: _after, ...entry }) => ({
            ...entry,
            data: `${entry.data}!`,
        }));
        write(store, [{ op: "setMessage", message: { ...reply(), candidates: edited } }]);
        expect(row(store).candidatesRevision).toBe(3);
        const replay = store.applyChanges({ chats: [append] }).chats[0];
        expect(replay.revision).toBe(answer.revision);
        expect(replay.candidateRows).toEqual([{ id: "r", candidatesRevision: 2, cleared: true }]);
        expect(row(store).candidates).toEqual(edited);
        expect(row(store).candidatesRevision).toBe(3);
    });

    it("refuses a later whole-row write in the same group that would restore cleaned snapshots", () => {
        const store = memoryStore();
        init(store);
        const answer = write(store, [
            { op: "append", anchor: { end: true }, messages: [m("next", "Next question")] },
            { op: "setMessage", message: reply() },
        ]).chats[0];

        expect(answer.candidateRows).toEqual([{ id: "r", candidatesRevision: 2, cleared: true }]);
        expect(row(store)).not.toHaveProperty("scriptstateCheckpoint");
        expect(row(store).candidates).toEqual(candidates.map(({ scriptstateAfter: _after, ...entry }) => entry));
        expect(row(store).candidatesRevision).toBe(2);
    });

    it("clears older checkpoints on append, retains candidate texts, and admits the open carrier's later final write", () => {
        const lock = createGenerationLock();
        const store = createResourceStore({ file: ":memory:", kinds, guard: lock });
        stores.push(store);
        init(store);
        write(store, [{ op: "append", anchor: { end: true }, messages: [{ ...m("comment"), isComment: true }] }]);
        expect(row(store).scriptstateCheckpoint).toEqual(checkpoint);
        write(store, [{ op: "append", anchor: { end: true }, messages: [m("next", "next question")] }]);
        expect(row(store).scriptstateCheckpoint).toBeUndefined();
        expect(row(store).candidates).toEqual(candidates.map(({ scriptstateAfter: _after, ...entry }) => entry));
        expect(row(store).candidatesRevision).toBe(2);
        const token = "reroll-token";
        lock.addToken(token);
        lock.acquire({ characterId: "c", chatId: "k", messageId: "r" }, { token, jobId: "J", generationId: "g" });
        const own = (ops: ChatOp[]) =>
            store.applyChanges({ chats: [group("k", store.chatRevision("c", "k"), ops)] }, { jobToken: token });
        // Only the row's lock owner may put snapshots back on a cleaned row.
        own([{ op: "setMessage", message: reply() }]);
        own([{ op: "begin", id: "r", generationId: "g" }]);
        own([{ op: "append", anchor: { end: true }, messages: [m("trigger", "from Lua", "char")] }]);
        expect(row(store).scriptstateCheckpoint).toEqual(checkpoint);
        expect(
            own([{ op: "setText", id: "r", text: "Finished", generation: { id: "g", seq: 1, final: true } }]).chats[0]
                .checkpoints,
        ).toEqual(["applied"]);
        expect(row(store).data).toBe("Finished");
    });

    it("clears checkpoint and candidate snapshots on append after a generation job ends without a final write", () => {
        const lock = createGenerationLock();
        const store = createResourceStore({ file: ":memory:", kinds, guard: lock });
        stores.push(store);
        init(store);
        const token = "ended-job-token";
        lock.addToken(token);
        lock.acquire({ characterId: "c", chatId: "k", messageId: "r" }, { token, jobId: "J", generationId: "g" });
        store.applyChanges(
            { chats: [group("k", store.chatRevision("c", "k"), [{ op: "begin", id: "r", generationId: "g" }])] },
            { jobToken: token },
        );
        expect(row(store).scriptstateCheckpoint).toEqual(checkpoint);
        expect(row(store).candidates).toEqual(candidates);
        expect(lock.holder("c", "k", "r")).toBe(token);

        lock.endJob(token);
        expect(lock.holder("c", "k", "r")).toBeNull();
        write(store, [{ op: "append", anchor: { end: true }, messages: [m("next", "next question")] }]);

        expect(row(store)).not.toHaveProperty("scriptstateCheckpoint");
        expect(row(store).candidates).toEqual([
            { id: "first", data: "First" },
            { id: "second", data: "Second" },
        ]);
    });

    it("preserves checkpoint and candidate snapshots when the live owner's begin follows the append in the same group", () => {
        const lock = createGenerationLock();
        const store = createResourceStore({ file: ":memory:", kinds, guard: lock });
        stores.push(store);
        init(store);
        const token = "live-job-token";
        lock.addToken(token);
        lock.acquire({ characterId: "c", chatId: "k", messageId: "r" }, { token, jobId: "J", generationId: "g" });
        expect(lock.holder("c", "k", "r")).toBe(token);

        store.applyChanges(
            {
                chats: [
                    group("k", store.chatRevision("c", "k"), [
                        { op: "append", anchor: { end: true }, messages: [m("next", "next question")] },
                        { op: "begin", id: "r", generationId: "g" },
                    ]),
                ],
            },
            { jobToken: token },
        );

        expect(row(store).scriptstateCheckpoint).toEqual(checkpoint);
        expect(row(store).candidates).toEqual(candidates);
        expect(lock.holder("c", "k", "r")).toBe(token);
    });

    it.each([
        { data: "Edited", generationId: "g", restore: true },
        { data: "Different", generationId: "g", restore: false },
        { data: "Edited", generationId: "other", restore: false },
    ])(
        "restores only the journaled translation for matching rollback text and generation ($data, $generationId)",
        ({ data, generationId, restore }) => {
            const lock = createGenerationLock();
            const store = createResourceStore({ file: ":memory:", kinds, guard: lock });
            stores.push(store);
            init(store);
            const saved = {
                text: "둘째",
                sourceHash: translationSourceHash("Second"),
                targetLanguage: "ko",
                translatedAt: 1,
                edited: true,
            };
            write(store, [
                { op: "setTranslation", id: "r", translation: saved },
                { op: "setText", id: "r", text: "Edited" },
            ]);
            const token = "owner";
            const control = { characterId: "c", chatId: "k", messageId: "r", generationId: "g" };
            lock.addToken(token);
            lock.acquire(control, { token, jobId: "job", generationId: "g" });
            const changes = (ops: ChatOp[]) => ({ chats: [group("k", store.chatRevision("c", "k"), ops)] });
            store.applyChanges(
                changes([
                    { op: "setTranslation", id: "r", translation: null },
                    { op: "begin", id: "r", generationId: "g" },
                ]),
                { jobToken: token, rerollAttempt: { ...control, action: "begin" } },
            );
            const message = { ...reply(), data, translation: { ...saved, text: "not the journal" } };
            store.applyChanges(changes([{ op: "setMessage", message, generation: { id: "g", seq: 1, final: true } }]), {
                jobToken: token,
                rerollAttempt: { ...control, generationId, action: "rollback" },
            });
            expect(row(store).translation).toEqual(restore ? saved : undefined);
        },
    );

    it("rolls back only attempt-owned variables, preserves intervening writes even when overwritten or removed, and discards rolled-back ledger entries", () => {
        const lock = createGenerationLock();
        const store = createResourceStore({ file: ":memory:", kinds, guard: lock });
        stores.push(store);
        init(store);
        write(store, [{ op: "meta", set: { scriptstate: { $x: "1", $removed: "1", $own: "1", $later: "1" } } }]);
        const token = "attempt-token";
        lock.addToken(token);
        lock.acquire({ characterId: "c", chatId: "k", messageId: "r" }, { token, jobId: "J", generationId: "g" });
        const control = { characterId: "c", chatId: "k", messageId: "r", generationId: "g" };
        const own = (ops: ChatOp[]) =>
            store.applyChanges({ chats: [group("k", store.chatRevision("c", "k"), ops)] }, { jobToken: token });
        store.applyChanges(
            {
                chats: [
                    group("k", store.chatRevision("c", "k"), [
                        { op: "meta", merge: { scriptstate: { $x: "0", $removed: "0", $own: "0", $later: "0" } } },
                        { op: "begin", id: "r", generationId: "g" },
                    ]),
                ],
            },
            { jobToken: token, rerollAttempt: { ...control, action: "begin" } },
        );
        write(store, [{ op: "meta", merge: { scriptstate: { $x: "9", $removed: "9" } } }]);
        own([
            {
                op: "meta",
                merge: { scriptstate: { $x: "2", $own: "2", $introduced: "attempt", $later: "2" } },
                mergeUnset: { scriptstate: ["$removed"] },
            },
        ]);
        write(store, [{ op: "meta", merge: { scriptstate: { $later: "outside" } } }]);
        expect(() =>
            store.applyChanges(
                {
                    chats: [
                        group("k", store.chatRevision("c", "k"), [
                            { op: "meta", merge: { scriptstate: { $x: "not committed" } } },
                        ]),
                    ],
                },
                {
                    inTransaction: {
                        after() {
                            throw new Error("rollback transaction");
                        },
                    },
                },
            ),
        ).toThrow("rollback transaction");
        const result = store.applyChanges(
            {
                chats: [
                    group("k", store.chatRevision("c", "k"), [
                        { op: "setMessage", message: reply(), generation: { id: "g", seq: 1, final: true } },
                    ]),
                ],
            },
            { jobToken: token, rerollAttempt: { ...control, action: "rollback" } },
        );
        expect(result.chats[0].checkpoints).toEqual(["applied"]);
        expect(chat(store, "k")!.data.scriptstate).toEqual({ $x: "9", $removed: "9", $own: "1", $later: "outside" });
        expect(row(store).data).toBe("Second");
    });

    it("rolls back reroll variables while preserving malformed stored memos", () => {
        const lock = createGenerationLock();
        const store = storeWithLegacyMemos(lock);
        const token = "attempt-token";
        const control = { characterId: "c", chatId: "k", messageId: "r", generationId: "g" };
        lock.addToken(token);
        lock.acquire(control, { token, jobId: "J", generationId: control.generationId });
        const attempt = (action: "begin" | "rollback", ops: ChatOp[]) =>
            store.applyChanges(
                { chats: [group("k", store.chatRevision("c", "k"), ops)] },
                { jobToken: token, rerollAttempt: { ...control, action } },
            );
        attempt("begin", [
            { op: "meta", merge: { scriptstate: checkpoint.before } },
            { op: "begin", id: "r", generationId: "g" },
        ]);
        expect(chat(store, "k")!.data.scriptstate).toEqual(checkpoint.before);

        const result = attempt("rollback", [
            { op: "setMessage", message: reply(), generation: { id: "g", seq: 1, final: true } },
        ]);
        expect(result.chats[0].checkpoints).toEqual(["applied"]);
        const { scriptstate, memos } = chat(store, "k")!.data;
        expect({ scriptstate, memos }).toEqual({ scriptstate: checkpoint.after, memos: [] });
    });
});

describe("window planning coordinates across forward and tail scans", () => {
    it("matches startIndex, bounds, and message rows across tail, tailFromMessageId, fromMessageId, messageId, and beforeIndex", () => {
        const store = memoryStore();
        store.applyChanges({ ops: [createCharacter("c")] });
        const messages = Array.from({ length: 12 }, (_, index) => m(`m-${index}`, `msg-${index}`));
        store.applyChanges({
            chats: [
                group("k", null, [
                    { op: "create", chat: { name: "Windowed", note: "", localLore: [], message: messages } },
                ]),
            ],
        });
        const readWindow = (request: Record<string, unknown>) => {
            const window = store.readRefs([], { chatWindows: [{ characterId: "c", id: "k", ...request }] })
                .chatWindows![0];
            if (window.revision === null) throw new Error("expected present chat window");
            return window;
        };
        const idsOf = (window: ReturnType<typeof readWindow>) => window.data!.message.map((entry) => entry.chatId);

        const tail = readWindow({ limit: 4 });
        expect({
            startIndex: tail.startIndex,
            hasOlder: tail.hasOlder,
            hasNewer: tail.hasNewer,
            ids: idsOf(tail),
        }).toEqual({
            startIndex: 8,
            hasOlder: true,
            hasNewer: false,
            ids: ["m-8", "m-9", "m-10", "m-11"],
        });

        const nearTailSlice = readWindow({ startIndex: 7, beforeIndex: 10, limit: 5 });
        expect({
            startIndex: nearTailSlice.startIndex,
            hasOlder: nearTailSlice.hasOlder,
            hasNewer: nearTailSlice.hasNewer,
            ids: idsOf(nearTailSlice),
        }).toEqual({
            startIndex: 7,
            hasOlder: true,
            hasNewer: true,
            ids: ["m-7", "m-8", "m-9"],
        });

        const clampedBefore = readWindow({ startIndex: 9, beforeIndex: 99, limit: 10 });
        expect({
            startIndex: clampedBefore.startIndex,
            hasOlder: clampedBefore.hasOlder,
            hasNewer: clampedBefore.hasNewer,
            ids: idsOf(clampedBefore),
        }).toEqual({
            startIndex: 9,
            hasOlder: true,
            hasNewer: false,
            ids: ["m-9", "m-10", "m-11"],
        });

        const emptyBefore = readWindow({ startIndex: 8, beforeIndex: 5, limit: 4 });
        expect({
            startIndex: emptyBefore.startIndex,
            hasOlder: emptyBefore.hasOlder,
            hasNewer: emptyBefore.hasNewer,
            ids: idsOf(emptyBefore),
        }).toEqual({
            startIndex: 8,
            hasOlder: true,
            hasNewer: true,
            ids: [],
        });

        const tailFound = readWindow({ tailFromMessageId: "m-8" });
        expect({
            startIndex: tailFound.startIndex,
            hasOlder: tailFound.hasOlder,
            hasNewer: tailFound.hasNewer,
            ids: idsOf(tailFound),
        }).toEqual({
            startIndex: 8,
            hasOlder: true,
            hasNewer: false,
            ids: ["m-8", "m-9", "m-10", "m-11"],
        });

        const tailCapped = readWindow({ tailFromMessageId: "m-2", limit: 3 });
        expect({
            startIndex: tailCapped.startIndex,
            hasOlder: tailCapped.hasOlder,
            hasNewer: tailCapped.hasNewer,
            ids: idsOf(tailCapped),
        }).toEqual({
            startIndex: 9,
            hasOlder: true,
            hasNewer: false,
            ids: ["m-9", "m-10", "m-11"],
        });

        const tailMissing = readWindow({ tailFromMessageId: "missing", limit: 3 });
        expect({
            startIndex: tailMissing.startIndex,
            hasOlder: tailMissing.hasOlder,
            hasNewer: tailMissing.hasNewer,
            ids: idsOf(tailMissing),
        }).toEqual({
            startIndex: 9,
            hasOlder: true,
            hasNewer: false,
            ids: ["m-9", "m-10", "m-11"],
        });

        const fromAnchor = readWindow({ fromMessageId: "m-7", limit: 3 });
        expect({
            startIndex: fromAnchor.startIndex,
            hasOlder: fromAnchor.hasOlder,
            hasNewer: fromAnchor.hasNewer,
            ids: idsOf(fromAnchor),
        }).toEqual({
            startIndex: 7,
            hasOlder: true,
            hasNewer: true,
            ids: ["m-7", "m-8", "m-9"],
        });

        const centeredNearTail = readWindow({ messageId: "m-9", limit: 4 });
        expect({
            startIndex: centeredNearTail.startIndex,
            hasOlder: centeredNearTail.hasOlder,
            hasNewer: centeredNearTail.hasNewer,
            ids: idsOf(centeredNearTail),
        }).toEqual({
            startIndex: 7,
            hasOlder: true,
            hasNewer: true,
            ids: ["m-7", "m-8", "m-9", "m-10"],
        });
    });
});
