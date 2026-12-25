// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { Withdrawal } from "../data/withdrawals.ts";
import { createChangeFeed } from "../data/changeFeed.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore, ResourceBatchConflictError, type ResourceStore } from "../data/resourceStore.ts";
import { memoryFact, memoryRecords, writeMemory } from "./memoryFixtures.ts";

// What the store reports as taken back from the requests built before a write (`onWithdrawn`, `withdrawals`): each
// change a person makes to a source of a request, and nothing an exchange writes by itself.

const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
const kind = (name: string) => kinds.get(name)!;

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const lore = (id: string) => ({ id, comment: id, key: "", content: id, alwaysActive: true });
const MODULES = [
    { id: "m", name: "M", description: "", lorebook: [lore("cloud")] },
    { id: "n", name: "N", description: "" },
];

/** Character `c` with a saved version `v`, two modules, and the chats `k` and `l`. */
function setup() {
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-withdrawals-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const feed = createChangeFeed();
    const store = createResourceStore({ file: path.join(dir, "live.sqlite"), kinds, feed });
    cleanups.push(() => store.close());
    const put = (name: string, change: (data: any) => unknown, id = "main") => {
        const stored = store.get(kind(name), id);
        return store.put(kind(name), id, change(stored?.data), stored?.revision ?? null);
    };
    const patch = (name: string, change: Record<string, unknown>, id = "main") =>
        store.applyChanges({
            ops: [{ kind: kind(name), id, baseRevision: store.get(kind(name), id)!.revision, patch: change }],
        });
    const chat = (ops: ChatOp[], options?: Parameters<ResourceStore["applyChanges"]>[1]) =>
        store.applyChanges(
            { chats: [{ characterId: "c", chatId: "k", baseRevision: store.chatRevision("c", "k"), ops }] },
            options,
        );
    const create = (id: string) => ({
        characterId: "c",
        chatId: id,
        baseRevision: null,
        ops: [{ op: "create", chat: { name: id, message: [{ chatId: "u", role: "user", data: "Hello." }] } }],
    });
    store.applyChanges({
        ops: [
            {
                kind: kind("characters"),
                id: "c",
                baseRevision: null,
                data: { chaId: "c", globalLore: [lore("cloud")] },
            },
            {
                kind: kind("characterVersions"),
                id: "v",
                baseRevision: null,
                data: { id: "v", characterId: "c", label: "v", createdAt: 1, card: { name: "C" } },
            },
        ],
        chats: [create("k"), create("l")],
    });
    put("modules", () => MODULES);
    const trash = (action: "trash" | "restore" | "delete", what: "chat" | "character") =>
        what === "chat"
            ? store.changeChatTrash(
                  action,
                  { characterId: "c", chatId: "k", revision: store.chatRevision("c", "k")! },
                  store.epoch(),
                  () => false,
              )
            : store.changeCharacterTrash(
                  action,
                  { characterId: "c", revision: store.get(kind("characters"), "c")!.revision },
                  store.epoch(),
                  () => false,
              );
    const log: string[] = [];
    const withdrawn: Withdrawal[] = [];
    feed.subscribe(() => log.push("published"));
    store.onWithdrawn((withdrawal) => {
        withdrawn.push(withdrawal);
        log.push(`withdrawn ${store.withdrawals()}`);
    });
    return { store, put, patch, chat, create, trash, withdrawn, log };
}
type World = ReturnType<typeof setup>;
type Row = [what: string, write: (world: World) => unknown];
const meta = (set: Record<string, unknown>): ChatOp => ({ op: "meta", set });
const PICTURE = { asset: "assets/kite.png", type: "image", name: "kite", ext: "png" };
const QUESTION = { id: "q", segment: "s", anchorMessageId: "u", question: "Why?", time: 1 };
const ask: ChatOp = { op: "meta", merge: { oocLog: { q: QUESTION } } };

const SETTINGS: Row[] = [
    "providers",
    "llmSecrets",
    "credentials",
    "modelProfiles",
    "modelPresets",
    "customModels",
    "presets",
    "personas",
    "hypaV3Presets",
    "globalChatVariables",
    "translatorPresets",
    "inputHooks",
    "memoryTranslateMedia",
].map((name) => [`the ${name} record is written`, ({ put }) => put(name, (data) => data)]);

describe("a write that takes something back", () => {
    const expectWithdrawals = (write: Row[1], ...expected: Withdrawal[]) => {
        const world = setup();
        const before = world.store.withdrawals();
        write(world);
        expect(world.withdrawn).toEqual(expected);
        expect(world.store.withdrawals()).toBe(before + expected.length);
    };

    it.each([
        ...SETTINGS,
        [
            "a module's lore is changed",
            ({ patch }) => patch("modules", { changes: [{ id: "m", set: { lorebook: [] } }] }),
        ],
        [
            "a module's lore is changed by a whole write",
            ({ put }) => put("modules", () => [{ ...MODULES[0], lorebook: [] }, MODULES[1]]),
        ],
        ["the jailbreak text is switched", ({ patch }) => patch("ui", { set: { jailbreakToggle: true } })],
        [
            "the jailbreak text is switched by a whole write",
            ({ put }) => put("ui", (data) => ({ ...data, jailbreakToggle: true })),
        ],
        [
            "a picture is deleted",
            ({ store, put }) => {
                put("inlays", () => PICTURE, "kite");
                store.delete(kind("inlays"), "kite", store.get(kind("inlays"), "kite")!.revision);
            },
        ],
    ] as Row[])("concerns every request when %s", (_, write) => {
        expectWithdrawals(write, {});
    });

    it.each([
        ["edited", ({ patch }) => patch("characters", { set: { globalLore: [] } }, "c"), { versionId: null }],
        ["replaced", ({ put }) => put("characters", (data) => ({ ...data, globalLore: [] }), "c"), { versionId: null }],
        ["moved to the trash", ({ trash }) => trash("trash", "character"), {}],
    ] as [string, Row[1], Withdrawal][])("concerns the character's requests when it is %s", (_, write, version) => {
        expectWithdrawals(write, { characterId: "c", ...version });
    });

    it("concerns the character's requests again when it is deleted from the trash", () => {
        expectWithdrawals(
            ({ trash }) => {
                trash("trash", "character");
                trash("delete", "character");
            },
            { characterId: "c" },
            { characterId: "c" },
        );
    });

    it("concerns the requests of the chats on a saved version when its card is changed", () => {
        expectWithdrawals(({ put }) => put("characterVersions", (data) => ({ ...data, card: {} }), "v"), {
            versionId: "v",
        });
    });

    it.each([
        ...[
            { note: "" },
            { localLore: [] },
            { loreOverrides: [] },
            { oocToggles: {} },
            { fmIndex: 0 },
            { firstMessageDisabled: true },
            { hypaV3Data: { summaries: [] } },
            { memoryEnabled: false },
            { memoryMode: "structuredMemory" },
            { memoryPresetId: "p" },
            { bindedPersona: "p" },
            { promptPresetId: "p" },
            { modelPresetId: "p" },
        ].map((set): Row => [`its ${Object.keys(set)[0]} is set`, ({ chat }) => chat([meta(set)])]),
        ["its note is unset", ({ chat }) => chat([{ op: "meta", unset: ["note"] }])],
        ["a toggle is set", ({ chat }) => chat([{ op: "meta", merge: { GLGlobalVariables: { toggle_a: "0" } } }])],
        [
            "an entry of its own lore is removed",
            ({ chat }) => {
                chat([meta({ localLore: [lore("rain")] })], { automatic: true });
                chat([{ op: "patchLore", field: "localLore", order: [], remove: ["rain"] } as ChatOp]);
            },
        ],
        [
            "an out-of-character question is deleted",
            ({ chat }) => {
                chat([ask]);
                chat([{ op: "meta", mergeUnset: { oocLog: ["q"] } }]);
            },
        ],
        ["its out-of-character log is unset", ({ chat }) => chat([{ op: "meta", unset: ["oocLog"] }])],
        [
            "it is replaced as a whole",
            ({ chat }) => chat([{ op: "replace", chat: { name: "K", message: [] } } as never]),
        ],
        ["it is moved to the trash", ({ trash }) => trash("trash", "chat")],
        ["a person changes its memory", ({ store }) => writeMemory(store, "c", "k", { facts: [memoryFact("fact")] })],
        [
            "a rebuilt memory replaces its memory",
            ({ store }) => {
                const epoch = store.epoch();
                store.memory.rebuild.begin("c", "k", { epoch, mode: "rebuild", plan: [["u"]] }, {});
                const baseRevision = store.memory.readContents("c", "k")!.revision;
                store.memory.rebuild.swap("c", "k", { epoch, baseRevision }, { facts: [memoryFact("fact")] });
            },
        ],
    ] as Row[])("concerns the chat's requests when %s", (_, write) => {
        expectWithdrawals(write, { characterId: "c", chatId: "k" });
    });

    it("is reported after its commit and its publication, and with the count already moved", () => {
        const { store, put, log } = setup();
        const before = store.withdrawals();
        store.transaction(() => {
            put("personas", (data) => data);
            put("presets", (data) => data);
            expect([store.withdrawals(), log]).toEqual([before, []]);
        });
        expect(log).toEqual(["published", `withdrawn ${before + 2}`, `withdrawn ${before + 2}`]);
    });

    it("is not reported when it did not commit", () => {
        const { store, chat, withdrawn } = setup();
        const before = store.withdrawals();
        expect(() =>
            store.applyChanges({
                ops: [{ kind: kind("personas"), id: "main", baseRevision: "stale", data: [] }],
                chats: [
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: store.chatRevision("c", "k"),
                        ops: [meta({ note: "" })],
                    },
                ],
            }),
        ).toThrow(ResourceBatchConflictError);
        expect([store.withdrawals(), withdrawn]).toEqual([before, []]);
        chat([meta({ note: "" })]);
        expect(withdrawn).toHaveLength(1);
    });
});

describe("a write that takes nothing back", () => {
    it.each([
        ["a job writes the chat's note", ({ chat }) => chat([meta({ note: "" })], { automatic: true })],
        [
            "a job writes the card",
            ({ store }) =>
                store.applyChanges(
                    {
                        ops: [
                            {
                                kind: kind("characters"),
                                id: "c",
                                baseRevision: store.get(kind("characters"), "c")!.revision,
                                patch: { set: { globalLore: [] } },
                            },
                        ],
                    },
                    { automatic: true },
                ),
        ],
        [
            "the memory writer records an event",
            ({ store }) =>
                store.memory.write(
                    "c",
                    "k",
                    {
                        epoch: store.epoch(),
                        baseRevision: store.memory.readContents("c", "k")!.revision,
                        automatic: true,
                    },
                    { events: memoryRecords(["event"]).events },
                ),
        ],
        [
            "a reply is stored and translated",
            ({ chat }) =>
                chat([
                    { op: "append", messages: [{ chatId: "r", role: "char", data: "Reply." }], anchor: { end: true } },
                    { op: "patchMessage", id: "r", set: { time: 1 } },
                ] as never),
        ],
        ["a script's variable is set", ({ chat }) => chat([{ op: "meta", merge: { scriptstate: { $a: "1" } } }])],
        [
            "an out-of-character answer drops the oldest exchange of a full log",
            ({ chat }) => {
                chat([ask]);
                const answered = { oocLog: { q: { ...QUESTION, answer: "Because." } } };
                chat([{ op: "meta", ifOocUnanswered: "q", merge: answered, mergeUnset: { oocLog: ["oldest"] } }]);
            },
        ],
        ["a picture is stored", ({ put }) => put("inlays", () => PICTURE, "kite")],
        ["a chat is created", ({ store, create }) => store.applyChanges({ chats: [create("new")] })],
        ["another display setting changes", ({ put }) => put("ui", (data) => ({ ...data, zoomsize: 90 }))],
        ["another display setting is patched", ({ patch }) => patch("ui", { set: { zoomsize: 90 } })],
        ["the counters are written", ({ put }) => put("statics", (data) => data)],
        ["the chat comes back from the trash", ({ trash }) => trash("restore", "chat")],
    ] as Row[])("reports nothing when %s", (_, write) => {
        const world = setup();
        const before = world.store.withdrawals();
        write(world);
        expect([world.store.withdrawals(), world.withdrawn]).toEqual([before, []]);
    });
});
