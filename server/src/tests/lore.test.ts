// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chat, ChatLoreOverride, Message, loreBook } from "../../../shared/database.ts";
import {
    activateLore,
    searchMatch,
    type LoreActivation,
    type LoreActivationInput,
    type LoreHost,
    type LoreMatch,
} from "../../../shared/lore/activation.ts";
import { findOrphanedOverrides, mergeOwnerLore, offOverrideIds } from "../../../shared/lore/overrides.ts";
import type { RegexOpResult } from "../scripts/worker.ts";
import { createScriptWorkerPool } from "../scripts/workerPool.ts";
import { UNHURRIED_SCRIPT_WORKERS } from "./unhurriedLimits.ts";
import { warmScriptWorkers } from "./warmScriptWorkers.ts";

/**
 * The shared lore activation (`shared/lore/activation.ts`) under plain Node, with
 * a host of plain functions: activation order and the result shape, the scan depth, plain and
 * regex keys (the fixed `/pattern/flags` grammar and its inherited traps), secondary keys, the
 * decorators, recursion, the token budget, the keep and don't-activate flags through the host, a
 * frozen input, and the scheduling: a synchronous `testRegex` never yields, an asynchronous one
 * (the server's script worker, a timeout included) answers "no match" on failure. The browser
 * baseline (`fixtures/baseline/lore-regex.json` with the reviewed `deltas/lore-regex-fix.json`)
 * and the `lore` prompt delta (`deltas/lore-regex-fix-prompts.json`) are reproduced from here.
 * A long recursion has its own suite: what it reads, its turns for other work, and its limit.
 */
const FIXTURES = path.join(import.meta.dirname, "fixtures/baseline");
const readJson = (file: string) => JSON.parse(readFileSync(path.join(FIXTURES, file), "utf8"));
const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

const lore = (comment: string, key: string, content: string, extra: Partial<loreBook> = {}): loreBook => ({
    key,
    secondkey: "",
    insertorder: 100,
    comment,
    content,
    mode: "normal",
    alwaysActive: false,
    selective: false,
    ...extra,
});
const regex = (comment: string, key: string, content = comment, extra: Partial<loreBook> = {}) =>
    lore(comment, key, content, { useRegex: true, ...extra });
const user = (data: string, extra: Partial<Message> = {}): Message => ({ role: "user", data, ...extra });
const char = (data: string, extra: Partial<Message> = {}): Message => ({ role: "char", data, ...extra });

function makeChat(message: Message[], extra: Partial<Chat> = {}): Chat {
    return { id: "chat", name: "Chat", note: "", localLore: [], message, fmIndex: -1, ...extra };
}

function makeInput(
    entries: loreBook[],
    messages: Message[],
    over: Partial<LoreActivationInput> & { loreSettings?: Record<string, unknown>; chat?: Chat } = {},
): LoreActivationInput {
    const { loreSettings, chat, ...rest } = over;
    return {
        character: { name: "Bot", globalLore: entries, loreSettings: loreSettings as never },
        chat: chat ?? makeChat(messages),
        moduleLorebooks: [],
        loreBookDepth: 10,
        loreBookToken: 10_000,
        userName: "User",
        ...rest,
    };
}

/** A host of plain functions: tokens are the text's length, a regex is `RegExp.test`. */
function makeHost(over: Partial<LoreHost> = {}): LoreHost & { vars: Map<string, string> } {
    const vars = new Map<string, string>();
    return {
        vars,
        findCharacterName: () => undefined,
        getChatVar: (key) => vars.get(key) ?? "null",
        setChatVar: (key, value) => void vars.set(key, value),
        pickHashRand: (cid, word) => cid + word.length,
        parseCBS: (text) => text,
        tokenize: async (text) => text.length,
        testRegex: (pattern, flags, text) => new RegExp(pattern, flags).test(text),
        ...over,
    };
}

const sources = (result: LoreActivation) => result.actives.map((active) => active.source);

async function run(entries: loreBook[], messages: Message[], host = makeHost(), over = {}) {
    return activateLore(makeInput(entries, messages, over), host);
}

beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("chat lore overrides", () => {
    it.each(["//", "comment:"])(
        "hides multiline {{%s}} comments from plain lore matching and its match log",
        (prefix) => {
            const matchLog: LoreMatch[] = [];
            const comment = `{{${prefix} Hidden\nBlue Bird }}`;
            const scope = { host: makeHost(), userName: "User", charName: "Bot", recursivePrompt: [], matchLog };
            const options = { searchDepth: 1, fullWordMatching: false, dontSearchWhenRecursive: true };
            expect.soft(searchMatch([char(comment)], { ...options, keys: ["Blue Bird"] }, scope)).toBe(false);
            expect(searchMatch([char(`${comment} The gate opened.`)], { ...options, keys: ["gate"] }, scope)).toBe(
                true,
            );
            expect(matchLog).toEqual([
                { source: "message 0 by char", prompt: "\x01{{bot}}: the gate opened.\x01", activated: "gate" },
            ]);
        },
    );

    it.each(["//", "comment:"])("ends empty {{%s}} comments without swallowing later lines", (prefix) => {
        const matchLog: LoreMatch[] = [];
        const scope = { host: makeHost(), userName: "User", charName: "Bot", recursivePrompt: [], matchLog };
        const options = { searchDepth: 1, fullWordMatching: false, dontSearchWhenRecursive: true };
        expect(
            searchMatch([char(`{{${prefix}}}\nBlue Bird\n{{user}}`)], { ...options, keys: ["Blue Bird"] }, scope),
        ).toBe(true);
    });

    it("exposes the same recent-message matching rules used by lore activation", async () => {
        const cases = [
            { text: "The BLUEBIRD arrives", key: "Blue Bird", depth: 1, matched: true },
            { text: "{{// Blue Bird }} Nothing", key: "Blue Bird", depth: 1, matched: false },
            { text: "{{comment:Blue Bird}} Nothing", key: "Blue Bird", depth: 1, matched: false },
            { text: "Nothing", key: "Blue Bird", depth: 1, matched: false },
            { text: "Nothing", key: "Blue Bird", depth: 2, matched: true },
        ];
        for (const { text, key, depth, matched } of cases) {
            const messages = [user("Blue Bird was here"), char(text)];
            const host = makeHost();
            expect(
                await searchMatch(
                    messages,
                    {
                        keys: [key],
                        searchDepth: depth,
                        fullWordMatching: false,
                        dontSearchWhenRecursive: true,
                    },
                    { host, userName: "User", charName: "Bot", recursivePrompt: [], matchLog: [] },
                ),
                text,
            ).toBe(matched);
            const activated = await activateLore(
                makeInput([lore("bird", key, "Bird lore")], messages, {
                    loreBookDepth: depth,
                }),
                host,
            );
            expect(
                activated.actives.map(({ prompt }) => prompt),
                text,
            ).toEqual(matched ? ["Bird lore"] : []);
        }
    });

    it("searches the first message of a short chat at or above its length, but no rows at depth zero", async () => {
        const messages = [user("Blue Bird was here"), char("Nothing here"), user("Still nothing")];
        for (const { depth, matched } of [
            { depth: 5, matched: true },
            { depth: 3, matched: true },
            { depth: 0, matched: false },
        ]) {
            const host = makeHost();
            expect(
                await searchMatch(
                    messages,
                    {
                        keys: ["Blue Bird"],
                        searchDepth: depth,
                        fullWordMatching: false,
                        dontSearchWhenRecursive: true,
                    },
                    { host, userName: "User", charName: "Bot", recursivePrompt: [], matchLog: [] },
                ),
                `depth ${depth}`,
            ).toBe(matched);
            const activated = await activateLore(
                makeInput([lore("bird", "Blue Bird", "Bird lore")], messages, { loreBookDepth: depth }),
                host,
            );
            expect(
                activated.actives.map(({ prompt }) => prompt),
                `depth ${depth}`,
            ).toEqual(matched ? ["Bird lore"] : []);
        }
    });

    it("skips the owner lore index when a chat has no overrides", () => {
        const read = vi.fn(() => "owner");
        const owner = {
            ...lore("owner", "key", "text"),
            get id() {
                return read();
            },
        };
        for (let i = 0; i < 3; i++) expect(findOrphanedOverrides([owner], [])).toEqual([]);
        expect(read).not.toHaveBeenCalled();
    });

    it("replaces or removes only the first owner match, keeps the first override, and reports orphans without mutating inputs", () => {
        const owners = [
            lore("no id", "x", "unlinked"),
            lore("first a", "x", "a", { id: "a" }),
            lore("empty id", "x", "also unlinked", { id: "" }),
            lore("first b", "x", "b", { id: "b" }),
            lore("second a", "x", "keep a", { id: "a" }),
            lore("second b", "x", "keep b", { id: "b" }),
        ];
        const replacement = lore("chat a", "new key", "frozen copy", { id: "a", insertorder: 7 });
        const orphan = { entry: lore("deleted", "x", "do not insert", { id: "gone" }), off: true };
        const missingId = { entry: lore("missing id", "x", "do not insert"), off: true };
        const emptyId = { entry: lore("empty id", "x", "do not insert", { id: "" }), off: true };
        const overrides: ChatLoreOverride[] = [
            orphan,
            { entry: replacement, off: false },
            { entry: owners[3], off: true },
            { entry: lore("ignored a", "x", "ignored", { id: "a" }), off: true },
            missingId,
            { entry: lore("ignored b", "x", "ignored", { id: "b" }), off: false },
            emptyId,
        ];
        const before = structuredClone({ owners, overrides });
        expect(mergeOwnerLore(owners, overrides)).toEqual({
            lore: [owners[0], replacement, owners[2], owners[4], owners[5]],
            orphans: [orphan, missingId, emptyId],
        });
        expect(findOrphanedOverrides(owners, overrides)).toEqual([orphan, missingId, emptyId]);
        expect(offOverrideIds(owners, overrides)).toEqual(new Set(["gone", "b"]));
        expect({ owners, overrides }).toEqual(before);
    });

    it("drops every entry inside an off folder by the owner's current folder keys, whatever the members' own overrides", () => {
        const folder = (comment: string, key: string, extra: Partial<loreBook> = {}) =>
            lore(comment, key, "", { mode: "folder", ...extra });
        const owners = [
            folder("off folder", "folder:a", { id: "fa" }),
            lore("member", "x", "member text", { id: "member", folder: "folder:a" }),
            folder("nested", "folder:b", { id: "fb", folder: "folder:a" }),
            lore("nested member", "x", "nested text", { id: "nested", folder: "folder:b" }),
            folder("twin", "folder:a", { id: "twin" }),
            folder("cycle c", "folder:c", { id: "fc", folder: "folder:d" }),
            folder("cycle d", "folder:d", { id: "fd", folder: "folder:c" }),
            lore("cycle member", "x", "cycle text", { id: "cycled", folder: "folder:d" }),
            folder("keyless", "", { id: "keyless" }),
            folder("unkeyed", undefined as never, { id: "unkeyed" }),
            lore("ungrouped", "x", "ungrouped text", { id: "ungrouped" }),
            lore("empty folder", "x", "empty folder text", { id: "empty", folder: "" }),
            lore("stale member", "x", "stale text", { id: "stale", folder: "folder:stale" }),
            lore("moved out", "x", "moved text", { id: "moved" }),
            lore("no id member", "x", "no id text", { folder: "folder:a" }),
        ];
        const memberCopy = lore("member copy", "x", "applied?", { id: "member" });
        const movedCopy = lore("moved copy", "x", "moved copy text", { id: "moved", folder: "folder:a" });
        const overrides: ChatLoreOverride[] = [
            // The frozen copy's key is never used: the owner's `folder:a` decides membership.
            { entry: { ...owners[0], key: "folder:stale" }, off: true },
            { entry: memberCopy, off: false },
            { entry: owners[3], off: true },
            { entry: owners[5], off: true },
            { entry: owners[8], off: true },
            { entry: owners[9], off: true },
            // A copy filed under the off folder does not move its owner entry into it.
            { entry: movedCopy, off: false },
        ];
        const before = structuredClone({ owners, overrides });
        expect(mergeOwnerLore(owners, overrides)).toEqual({
            lore: [owners[4], owners[10], owners[11], owners[12], movedCopy],
            orphans: [],
        });
        expect(offOverrideIds(owners, overrides)).toEqual(
            new Set(["fa", "member", "fb", "nested", "fc", "fd", "cycled", "keyless", "unkeyed"]),
        );
        expect({ owners, overrides }).toEqual(before);

        // Membership is the owner's now: an entry moved into the folder later is dropped too.
        const later = [...owners, lore("added later", "x", "later text", { id: "later", folder: "folder:a" })];
        expect(mergeOwnerLore(later, overrides).lore).not.toContain(later.at(-1));
        expect(offOverrideIds(later, overrides)).toContain("later");
    });

    it("turns a folder off only through the first owner entry with its id and an off override that matches it", () => {
        const owners = [
            lore("first", "folder:x", "", { id: "dup", mode: "folder" }),
            lore("in first", "x", "first text", { id: "in-x", folder: "folder:x" }),
            lore("second", "folder:y", "", { id: "dup", mode: "folder" }),
            lore("in second", "x", "second text", { id: "in-y", folder: "folder:y" }),
            lore("on folder", "folder:on", "", { id: "on", mode: "folder" }),
            lore("in on", "x", "on text", { id: "in-on", folder: "folder:on" }),
            lore("plain", "folder:plain", "", { id: "plain" }),
            lore("in plain", "x", "plain text", { id: "in-plain", folder: "folder:plain" }),
        ];
        // The orphan's copy names a live key, and the plain entry's copy claims to be a folder.
        const orphan = { entry: lore("deleted", "folder:on", "", { id: "gone", mode: "folder" }), off: true };
        const overrides: ChatLoreOverride[] = [
            { entry: owners[0], off: true },
            { entry: owners[4], off: false },
            orphan,
            { entry: { ...owners[6], mode: "folder" }, off: true },
        ];
        expect(mergeOwnerLore(owners, overrides)).toEqual({
            lore: [owners[2], owners[3], owners[4], owners[5], owners[7]],
            orphans: [orphan],
        });
        expect(offOverrideIds(owners, overrides)).toEqual(new Set(["dup", "in-x", "gone", "plain"]));
    });

    it("activates overridden owner content before local and module lore only in the overriding chat", async () => {
        const owners = [
            lore("owner", "old", "owner text", { id: "a" }),
            lore("off", "new", "@@activate\noff text", { id: "b" }),
        ];
        const chat = makeChat([user("new")], {
            localLore: [lore("local", "new", "local text")],
            loreOverrides: [
                { entry: lore("override", "new", "override text", { id: "a" }), off: false },
                { entry: owners[1], off: true },
                { entry: lore("orphan", "new", "@@activate\norphan text", { id: "gone" }), off: false },
            ],
        });
        const input = makeInput(owners, [], {
            chat,
            moduleLorebooks: [lore("module", "new", "module text")],
        });
        const before = structuredClone(input);
        const result = await activateLore(input, makeHost());
        // Equal insert orders reverse the source order: owner, then chat, then module.
        expect(result.actives.map((a) => [a.source, a.prompt])).toEqual([
            ["module", "module text"],
            ["local", "local text"],
            ["override", "override text"],
        ]);
        expect(sources(await run(owners, [user("old")]))).toEqual(["off", "owner"]);
        expect(input).toEqual(before);
    });

    it("keeps off child links inactive despite duplicate owner ids or activate decorators, using the first override", async () => {
        const owners = [
            lore("off parent", "missing", "parent text", { id: "off" }),
            lore("duplicate", "missing", "duplicate text", { id: "off" }),
            lore("removed parent", "missing", "removed text", { id: "removed" }),
            lore("on parent", "missing", "on text", { id: "on" }),
        ];
        const chat = makeChat([user("unrelated")], {
            localLore: ["off", "removed", "on"].map((id) =>
                lore("child", "", "@@activate\nchild text", { id, mode: "child", alwaysActive: true }),
            ),
            loreOverrides: [
                { entry: owners[0], off: true },
                { entry: owners[0], off: false },
                { entry: owners[2], off: true },
                { entry: owners[3], off: false },
                { entry: owners[3], off: true },
            ],
        });
        const result = await activateLore(makeInput(owners, [], { chat }), makeHost());
        expect(result.actives.map((a) => [a.source, a.prompt])).toEqual([["on parent", "on text"]]);
    });

    it("keeps child links to entries inside an off folder inactive, even with activate decorators", async () => {
        const owners = [
            lore("folder", "folder:f", "", { id: "folder", mode: "folder" }),
            lore("member", "missing", "member text", { id: "member", folder: "folder:f" }),
            lore("keyed member", "hit", "keyed text", { id: "keyed", folder: "folder:f" }),
            lore("outside", "missing", "outside text", { id: "outside" }),
        ];
        const chat = makeChat([user("hit")], {
            localLore: ["member", "outside"].map((id) =>
                lore("child", "", "@@activate\nchild text", { id, mode: "child", alwaysActive: true }),
            ),
            loreOverrides: [{ entry: owners[0], off: true }],
        });
        const result = await activateLore(makeInput(owners, [], { chat }), makeHost());
        expect(result.actives.map((a) => [a.source, a.prompt])).toEqual([["outside", "outside text"]]);
    });

    it("examines no child link whose entry is gone, even with an activate decorator or a second link beside it", async () => {
        const link = (id: string, content = "") =>
            lore("child", "", content, { id, mode: "child", alwaysActive: true });
        const chat = makeChat([user("unrelated")], {
            localLore: [link("kept"), link("deleted"), link("deleted", "@@activate\nchild text")],
        });
        const input = makeInput([lore("owner", "missing", "owner text", { id: "kept" })], [], {
            chat,
            // A link names an entry in front of it, so the module's cannot take the deleted one's place.
            moduleLorebooks: [lore("module", "missing", "module text", { id: "deleted" })],
        });
        const result = await activateLore(input, makeHost());
        expect(result.actives.map((a) => [a.source, a.prompt])).toEqual([["owner", "owner text"]]);
        // A link counts to the list of the entry it stands in for.
        expect(result.scanned.map(({ id, mode, list }) => [id, mode, list])).toEqual([
            ["kept", "normal", "character"],
            ["kept", "child", "character"],
            ["deleted", "normal", "module"],
        ]);
    });

    it("lists the entries it passed over apart from the examined ones, as stored and with their list", async () => {
        const keyed = lore("keyed", "missing", "keyed text", { id: "keyed" });
        const owners = [
            lore("folder", "\uf000folder:f", "", { id: "folder", mode: "folder" }),
            lore("keyless", "", "@@activate\nkeyless text", { id: "keyless" }),
            keyed,
        ];
        const chat = makeChat([user("unrelated")], {
            localLore: [lore("child", "", "", { id: "deleted", mode: "child", alwaysActive: true })],
        });
        const moduleLorebooks = [lore("note", "", "note text", { id: "note" })];
        const result = await activateLore(makeInput(owners, [], { chat, moduleLorebooks }), makeHost());
        expect(result.scanned.map(({ id }) => id)).toEqual(["keyed"]);
        expect(result.skipped).toMatchObject([
            { id: "folder", mode: "folder", list: "character" },
            { id: "keyless", content: "@@activate\nkeyless text", list: "character" },
            { id: "deleted", mode: "child", list: "chat" },
            { id: "note", content: "note text", list: "module" },
        ]);
        expect(await activateLore(makeInput([keyed], []), makeHost())).not.toHaveProperty("skipped");
    });

    it("gives child links the linked entry's content and insert order, with decorators setting priority afterward", async () => {
        const owners = [
            lore("plain parent", "missing", "plain text", { id: "plain", insertorder: 7 }),
            lore("old parent", "missing", "old text", { id: "changed", insertorder: 8 }),
            lore("old decorated", "missing", "old text", { id: "decorated", insertorder: 9 }),
        ];
        const chat = makeChat([user("unrelated")], {
            localLore: owners.map(({ id }) =>
                lore("child", "", "child text", { id, mode: "child", alwaysActive: true, insertorder: 100 }),
            ),
            loreOverrides: [
                { entry: lore("new parent", "missing", "new text", { id: "changed", insertorder: 13 }), off: false },
                {
                    entry: lore("new decorated", "missing", "@@priority 31\ndecorated text", {
                        id: "decorated",
                        insertorder: 17,
                    }),
                    off: false,
                },
            ],
        });
        const result = await activateLore(makeInput(owners, [], { chat }), makeHost());
        expect(result.actives.map((a) => [a.source, a.prompt, a.order, a.priority])).toEqual([
            ["plain parent", "plain text", 7, 7],
            ["new parent", "new text", 13, 13],
            ["new decorated", "decorated text", 17, 31],
        ]);
    });
});

describe("activation and the result", () => {
    it("lists each parsed entry once across rescans and links sorted actives to the stored fields", async () => {
        const dormant = regex("unused", "/absent/", "@@role user\nDormant", {
            id: "unused",
            selective: true,
            secondkey: "/other/",
        });
        const echo = lore("echo", "chime", "@@depth 2\nEcho", { insertorder: 1 });
        const parent = lore("parent", "absent", "@@role assistant\nChime", { id: "link" });
        const child = lore("child", "unused", "Child's own content", { id: "link", mode: "child" });
        const result = await run([lore("skipped", "", "No key"), dormant, echo, parent, child], [user("quiet")]);

        // Only the child's linked text supplies the key for the next scan.
        expect(result.scanned).toEqual([
            { ...dormant, text: "Dormant", list: "character" },
            { ...echo, text: "Echo", list: "character" },
            { ...parent, text: "Chime", list: "character" },
            { ...child, text: "Chime", list: "character" },
        ]);
        expect(result.actives).toMatchObject([
            { prompt: "Echo", entry: 1, constant: false, cacheable: true },
            { prompt: "Chime", entry: 3, constant: true, cacheable: false },
        ]);
    });

    it("distinguishes constant lore from cacheable lore even after a kept match", async () => {
        const host = makeHost();
        const entries = [
            lore("chance", "", "@@probability 100\nChance", { alwaysActive: true }),
            lore("periodic", "", "@@activate_only_every 2\nPeriodic", { alwaysActive: true }),
            lore("minimum", "", "@@activate_only_after 1\nMinimum", { alwaysActive: true }),
            lore("once", "", "@@dont_activate_after_match\nOnce", { alwaysActive: true, id: "once" }),
            lore("some", "key", "@@exclude_keys absent\nSome"),
            lore("all", "key", "@@exclude_keys_all absent, other\nAll"),
            lore("always", "", "@@exclude_keys key\nAlways", { alwaysActive: true }),
            lore("forced", "missing", "@@activate\n@@exclude_keys_all key\nForced"),
            lore("kept", "key", "@@keep_activate_after_match\nKept", { id: "kept" }),
        ].map((item, insertorder) => ({ ...item, insertorder }));
        const { actives } = await run(entries, [user("key")], host);
        expect(actives.map(({ prompt, constant, cacheable }) => [prompt, constant, cacheable])).toEqual([
            ["Chance", true, false],
            ["Periodic", true, false],
            ["Minimum", true, false],
            ["Once", true, false],
            ["Some", false, false],
            ["All", false, false],
            ["Always", true, true],
            ["Forced", true, true],
            ["Kept", false, true],
        ]);
        const held = await run([entries[8]], [user("quiet")], host);
        expect(held.actives).toMatchObject([{ prompt: "Kept", constant: false, cacheable: true }]);
    });

    it("activates the entries whose key the scanned messages contain, case-insensitively, ignoring spaces", async () => {
        const result = await run(
            [
                lore("dragon", "Dragon", "A dragon."),
                lore("castle", "cas tle", "A castle."),
                lore("ocean", "ocean", "No."),
            ],
            [user("Tell me about the DRAGON and the castle.")],
        );
        expect(sources(result)).toEqual(["castle", "dragon"]);
        // A plain-key match logs the lower-cased prompt (the regex branch keeps the case).
        expect(result.matchLog).toEqual([
            {
                prompt: "\x01{{user}}:tell me about the dragon and the castle.\x01",
                source: "message 0 by user",
                activated: "Dragon",
            },
            {
                prompt: "\x01{{user}}:tell me about the dragon and the castle.\x01",
                source: "message 0 by user",
                activated: "cas tle",
            },
        ]);
        expect(result.actives[1]).toEqual({
            entry: 0,
            constant: false,
            cacheable: true,
            depth: 0,
            pos: "",
            prompt: "A dragon.",
            role: "system",
            order: 100,
            tokens: "A dragon.".length,
            priority: 100,
            source: "dragon",
            inject: null,
        });
    });

    it("orders the actives by insertorder ascending, then by lore order reversed within one insertorder", async () => {
        const result = await run(
            [
                lore("a", "x", "a", { insertorder: 100 }),
                lore("b", "x", "b", { insertorder: 300 }),
                lore("c", "x", "c", { insertorder: 100 }),
                lore("d", "x", "d", { insertorder: 50 }),
            ],
            [user("x")],
        );
        expect(sources(result)).toEqual(["d", "c", "a", "b"]);
    });

    it("merges the character's lore, the chat's local lore, and the module lore, in that order, preserving all inputs", async () => {
        const entries = [lore("global", "x", "g")];
        const chat = makeChat([user("x")], { localLore: [lore("local", "x", "l")] });
        const input = makeInput(entries, [], { chat, moduleLorebooks: [lore("module", "x", "m")] });
        const before = structuredClone(input);
        const result = await activateLore(input, makeHost());
        expect(sources(result)).toEqual(["module", "local", "global"]);
        expect(input).toEqual(before);
    });

    it("names an entry without a comment by its index in the merged lore, and skips entries without a key", async () => {
        const result = await run(
            [lore("", "x", "first"), lore("", "", "no key"), lore("", "", "always", { alwaysActive: true })],
            [user("x")],
        );
        expect(sources(result)).toEqual(["lorebook 2", "lorebook 0"]);
    });

    it("names the user by the input's user name and a character message by its name, the speaker, or the character", async () => {
        const host = makeHost({ findCharacterName: (id) => (id === "m1" ? "Member" : undefined) });
        const result = await activateLore(
            makeInput(
                [lore("e", "x", "e", { insertorder: 1 })],
                [
                    user("x"),
                    char("x", { name: "Named" }),
                    char("x", { saying: "m1" }),
                    char("x", { saying: "unknown" }),
                    char("x"),
                ],
                { userName: "Mina", loreSettings: { recursiveScanning: false } },
            ),
            host,
        );
        expect(result.matchLog.map((row) => row.prompt)).toEqual(["\x01{{mina}}:x\x01"]);
        // The first match ends the search; the other rows are what the other messages would log.
        const all = await activateLore(
            makeInput(
                [regex("a", "/x/"), regex("b", "/y/"), regex("c", "/z/"), regex("d", "/w/")],
                [user("x"), char("y", { name: "Named" }), char("z", { saying: "m1" }), char("w")],
                { userName: "Mina", loreSettings: { recursiveScanning: false } },
            ),
            host,
        );
        expect(all.matchLog.map((row) => [row.source, row.prompt])).toEqual([
            ["message 0 by user", "\x01{{Mina}}:x\x01"],
            ["message 1 by char", "\x01{{Named}}:y\x01"],
            ["message 2 by char", "\x01{{Member}}:z\x01"],
            ["message 3 by char", "\x01{{Bot}}:w\x01"],
        ]);
    });

    it("drops {{// }} and {{comment: }} from the scanned text for plain keys", async () => {
        const result = await run([lore("hidden", "secret", "h")], [user("{{// secret}} and {{comment: secret}} only")]);
        expect(sources(result)).toEqual([]);
    });

    it.each(["comment::", "comment:", "//", " comment ::", "CoM_ment-:"])(
        "skips nested calls through the end of a {{%s}} comment",
        async (prefix) => {
            const data = `Morning. {{${prefix}Do not tell {{user}} about\nHidden Vale yet.}} At the gate.`;
            const result = await run(
                [lore("hidden", "Hidden Vale", "valley"), lore("visible", "gate", "gate")],
                [char(data)],
            );
            expect(sources(result)).toEqual(["visible"]);
            expect(result.matchLog.map(({ prompt }) => prompt)).toEqual(["\x01{{bot}}:morning.  at the gate.\x01"]);
            expect(sources(await run([regex("raw", "/Hidden Vale/")], [char(data)]))).toEqual(["raw"]);
        },
    );

    it("keeps an unfinished comment searchable while skipping complete nested comments", async () => {
        const reply = char("{{comment::Hidden Vale awaits {{user}} {{comment::at the gate}}");
        const entries = [lore("vale", "Hidden Vale", "valley"), lore("hidden", "gate", "gate")];
        expect(sources(await run(entries, [reply]))).toEqual(["vale"]);
    });
});

describe("the scan depth", () => {
    const entries = [lore("old", "old", "o"), lore("new", "new", "n")];
    const messages = [user("old"), char("middle"), user("new")];

    it("filters disabled messages before scan depth so the last eligible keyword still activates", async () => {
        const result = await run(
            [lore("match", "match", "Lore")],
            [user("match"), char("other", { disabled: true })],
            makeHost(),
            { loreBookDepth: 1 },
        );
        expect(sources(result)).toEqual(["match"]);
    });

    it.each([
        [user("match", { disabled: true }), char("other")],
        [user("match"), char("cutoff", { disabled: "allBefore" }), user("other")],
    ])("does not scan keywords in disabled history: %j", async (...history) => {
        expect(sources(await run([lore("match", "match", "Lore")], history))).toEqual([]);
    });

    it("counts disabled history for periodic and minimum-message gates while scanning only eligible text", async () => {
        const entries = [
            lore("periodic", "match", "@@activate_only_every 3\nPeriodic"),
            lore("minimum", "match", "@@activate_only_after 3\nMinimum"),
        ];
        // The greeting and both stored messages count, although only one message is scanned.
        expect(sources(await run(entries, [user("match"), char("other", { disabled: true })]))).toEqual([
            "minimum",
            "periodic",
        ]);
        expect(sources(await run(entries, [user("match")]))).toEqual([]);
    });

    it("scans the last loreBookDepth messages", async () => {
        expect(sources(await run(entries, messages, makeHost(), { loreBookDepth: 1 }))).toEqual(["new"]);
        expect(sources(await run(entries, messages, makeHost(), { loreBookDepth: 3 }))).toEqual(["new", "old"]);
    });

    it("the character's loreSettings.scanDepth overrides the setting, and @@scan_depth the entry's", async () => {
        expect(
            sources(await run(entries, messages, makeHost(), { loreBookDepth: 10, loreSettings: { scanDepth: 1 } })),
        ).toEqual(["new"]);
        const deep = [lore("old", "old", "@@scan_depth 3\no"), lore("new", "new", "n")];
        expect(sources(await run(deep, messages, makeHost(), { loreBookDepth: 1 }))).toEqual(["new", "old"]);
    });
});

describe("regex keys", () => {
    // A probe table over the text `abc a/b aa`: the grammar after the fix (the last `/` ends
    // the pattern; empty flags are allowed; the key is never rewritten) and the inherited traps
    // (keys split on every comma; a malformed key ends its query; a non-`/` key ends the search).
    const text = "abc a/b aa";
    const cases: [key: string, activated: string | null, why: string][] = [
        ["/", null, "no closing slash"],
        ["/abc", null, "no closing slash"],
        ["//", "//", "an empty pattern matches anything"],
        ["/abc/", "/abc/", "empty flags"],
        ["/a/b/", "/a/b/", "a slash inside the pattern"],
        ["/abc/z", null, "invalid flags"],
        ["/miss/,/abc/", "/abc/", "a later valid key matches, and is the one logged"],
        ["/abc/z,/abc/", null, "an invalid first key ends the query (inherited)"],
        ["/,/abc/", null, "a malformed first key ends the query (inherited)"],
        ["/a{1,2}/", null, "the comma splits the quantifier into two keys (inherited)"],
        ["/a\\/b/", "/a\\/b/", "an escaped slash in the pattern"],
        ["/ABC/i", "/ABC/i", "the i flag"],
        ["/ABC/", null, "no flag: case-sensitive"],
        ["/abc/ii", null, "duplicate flags are invalid"],
        ["/abc/gi", "/abc/gi", "several flags"],
        ["abc", null, "a non-slash key in a regex entry ends the search (inherited)"],
        [" /abc/ ", "/abc/", "keys are trimmed"],
    ];
    it.each(cases)("%s logs %s (%s)", async (key, activated) => {
        const result = await run([regex("rx", key)], [user(text)]);
        expect(sources(result)).toEqual(activated ? ["rx"] : []);
        if (activated) {
            // The regex branch logs the prompt as written (no lower-casing) and the matching key.
            expect(result.matchLog).toEqual([
                { prompt: `\x01{{User}}:${text}\x01`, source: "message 0 by user", activated },
            ]);
        } else {
            expect(result.matchLog).toEqual([]);
        }
    });

    it("tests every scanned message with the unrewritten key (a match in the second message)", async () => {
        const result = await run([regex("rx", "/dragon/i")], [user("Hello there."), char("Take the /dragon path.")]);
        expect(sources(result)).toEqual(["rx"]);
        expect(result.matchLog).toEqual([
            { prompt: "\x01{{Bot}}:Take the /dragon path.\x01", source: "message 1 by char", activated: "/dragon/i" },
        ]);
    });

    it("does not rewrite the lore it was given", async () => {
        const entries = [regex("rx", "/dragon/i")];
        const input = makeInput(entries, [user("a"), user("a dragon")]);
        await activateLore(input, makeHost());
        expect(entries[0].key).toBe("/dragon/i");
        expect(input.character.globalLore?.[0].key).toBe("/dragon/i");
    });

    it("an invalid pattern matches nothing and does not throw", async () => {
        const result = await run([regex("bad", "/(dragon/"), lore("plain", "dragon", "p")], [user("a dragon")]);
        expect(sources(result)).toEqual(["plain"]);
    });

    it("regex secondary keys: a selective entry needs both lists to match", async () => {
        const entries = [regex("both", "/river/", "b", { selective: true, secondkey: "/boat/i" })];
        expect(sources(await run(entries, [user("the river and a BOAT")]))).toEqual(["both"]);
        expect(sources(await run(entries, [user("the river alone")]))).toEqual([]);
        expect(sources(await run(entries, [user("a boat alone")]))).toEqual([]);
    });

    it("the regex branch answers at the first match regardless of the all-keys mode (inherited)", async () => {
        // `@@exclude_keys_all` asks for every key; a regex entry is excluded by one matching key.
        const result = await run([regex("rx", "/abc/", "@@exclude_keys_all /zzz/,/abc/\nr")], [user("abc")]);
        expect(sources(result)).toEqual([]);
    });

    it("@@additional_keys with regex keys run through the same grammar", async () => {
        const entries = [regex("rx", "/abc/", "@@additional_keys /def/i\nr")];
        expect(sources(await run(entries, [user("abc DEF")]))).toEqual(["rx"]);
        expect(sources(await run(entries, [user("abc")]))).toEqual([]);
    });
});

describe("plain keys", () => {
    it("secondary keys: a selective entry needs one key of each list", async () => {
        const entries = [lore("both", "river", "b", { selective: true, secondkey: "boat, ship" })];
        expect(sources(await run(entries, [user("the river and a ship")]))).toEqual(["both"]);
        expect(sources(await run(entries, [user("the river alone")]))).toEqual([]);
        // Without `selective` the secondary keys are ignored.
        const notSelective = [lore("one", "river", "o", { secondkey: "boat" })];
        expect(sources(await run(notSelective, [user("the river alone")]))).toEqual(["one"]);
    });

    it("full-word matching (the character's setting or @@match_full_word) matches whole words only", async () => {
        const entries = [lore("cast", "cast", "c")];
        expect(sources(await run(entries, [user("the castle")]))).toEqual(["cast"]);
        expect(
            sources(await run(entries, [user("the castle")], makeHost(), { loreSettings: { fullWordMatching: true } })),
        ).toEqual([]);
        expect(
            sources(await run(entries, [user("the cast")], makeHost(), { loreSettings: { fullWordMatching: true } })),
        ).toEqual(["cast"]);
        const decorated = [
            lore("cast", "cast", "@@match_full_word\nc"),
            lore("partial", "cast", "@@match_partial_word\np"),
        ];
        expect(
            sources(
                await run(decorated, [user("the castle")], makeHost(), { loreSettings: { fullWordMatching: true } }),
            ),
        ).toEqual(["partial"]);
    });

    it("@@exclude_keys deactivates on any excluded key, @@exclude_keys_all only when every one is present", async () => {
        // Decorator arguments are comma-separated (`@risuai/ccardlib`).
        const some = [lore("some", "x", "@@exclude_keys a, b\ns")];
        const all = [lore("all", "x", "@@exclude_keys_all a, b\na")];
        expect(sources(await run([...some, ...all], [user("x a")]))).toEqual(["all"]);
        expect(sources(await run([...some, ...all], [user("x a b")]))).toEqual([]);
        expect(sources(await run([...some, ...all], [user("x")]))).toEqual(["all", "some"]);
    });
});

describe("the decorators", () => {
    it("position, depth, role, and end set the active's placement", async () => {
        const result = await run(
            [
                lore("pos", "x", "@@position pt_custom\np", { insertorder: 1 }),
                lore("depth", "x", "@@depth 2\n@@role user\nd", { insertorder: 2 }),
                lore("reverse", "x", "@@reverse_depth 1\nr", { insertorder: 3 }),
                lore("end", "x", "@@end\n@@role assistant\ne", { insertorder: 4 }),
                lore("badpos", "x", "@@position nowhere\n@@role nobody\nb", { insertorder: 5 }),
            ],
            [user("x")],
        );
        expect(result.actives.map((a) => [a.source, a.pos, a.depth, a.role, a.prompt])).toEqual([
            ["pos", "pt_custom", 0, "system", "p"],
            ["depth", "depth", 2, "user", "d"],
            ["reverse", "reverse_depth", 1, "system", "r"],
            ["end", "depth", 0, "assistant", "e"],
            // A decorator with an unknown value is ignored; the parser strips its line anyway.
            ["badpos", "", 0, "system", "b"],
        ]);
    });

    it.each([
        { name: "and the entry activates", content: "@@position\nbody", pos: "" },
        { name: "and its fallback applies", content: "@@position\n@@@position after_desc\nbody", pos: "after_desc" },
    ])("a @@position without an argument is ignored $name", async ({ content, pos }) => {
        const result = await run([lore("bare", "x", content)], [user("x")]);
        expect(result.actives).toMatchObject([{ source: "bare", prompt: "body", pos }]);
    });

    it("activate_only_after, activate_only_every, and is_greeting gate on the chat length and the greeting", async () => {
        const entries = [
            lore("after3", "x", "@@activate_only_after 3\na"),
            lore("every2", "x", "@@activate_only_every 2\ne"),
            lore("greet0", "x", "@@is_greeting 0\ng"),
            lore("greet2", "x", "@@is_greeting 2\ng2"),
            lore("deleted greeting", "x", "@@is_greeting -1\nd"),
        ];
        // One message: the chat length counts the first message too (2). `is_greeting n` compares
        // `n` with `fmIndex + 1` (the first message is -1, so 0; an alternate greeting k is k + 1).
        // The editor writes -1 for a deleted greeting, which no chat has.
        expect(sources(await run(entries, [user("x")]))).toEqual(["greet0", "every2"]);
        expect(sources(await run(entries, [user("x"), user("x")]))).toEqual(["greet0", "after3"]);
        const chat = makeChat([user("x")], { fmIndex: 1 });
        expect(sources(await activateLore(makeInput(entries, [], { chat }), makeHost()))).toEqual(["greet2", "every2"]);
    });

    it("activate and dont_activate force the state without a search; alwaysActive skips the search too", async () => {
        const result = await run(
            [
                lore("forced", "missing", "@@activate\nf"),
                lore("blocked", "x", "@@dont_activate\nb"),
                lore("always", "missing", "a", { alwaysActive: true }),
            ],
            [user("x")],
        );
        expect(sources(result)).toEqual(["always", "forced"]);
    });

    it("@@probability uses Math.random", async () => {
        const entries = [lore("maybe", "x", "@@probability 40\nm")];
        vi.spyOn(Math, "random").mockReturnValue(0.39);
        expect(sources(await run(entries, [user("x")]))).toEqual(["maybe"]);
        vi.spyOn(Math, "random").mockReturnValue(0.41);
        expect(sources(await run(entries, [user("x")]))).toEqual([]);
    });

    it("strips every decorator line from the prompt, the unknown and malformed ones included, and applies the known ones", async () => {
        const result = await run(
            [lore("e", "x", "@@unknown_thing 1\n@@depth notanumber\n@@role user\nbody")],
            [user("x")],
        );
        expect(result.actives[0]).toMatchObject({ prompt: "body", role: "user", depth: 0, pos: "" });
    });

    it("writes after-match flags only for the entries carrying each decorator", async () => {
        const host = makeHost();
        // Processing follows this array; insertorder keeps the same order in the prompt.
        const result = await run(
            [
                lore("keep", "x", "@@keep_activate_after_match\nk", { id: "keep-id", insertorder: 1 }),
                lore("plain", "x", "p", { id: "plain-id", insertorder: 2 }),
                lore("dont", "x", "@@dont_activate_after_match\nd", { id: "dont-id", insertorder: 3 }),
            ],
            [user("x")],
            host,
        );
        expect(sources(result)).toEqual(["keep", "plain", "dont"]);
        expect([...host.vars.entries()]).toEqual([
            ["__internal_ka_keep-id", "true"],
            ["__internal_da_dont-id", "true"],
        ]);
    });

    it("the keep and don't-activate-after-match flags read and write the host's chat variables", async () => {
        const host = makeHost();
        const keep = lore("keep", "x", "@@keep_activate_after_match\nk", { id: "keep-id" });
        const dont = lore("dont", "x", "@@dont_activate_after_match\nd");
        // First run: both match and both flags are written (the one without an id by pickHashRand).
        expect(sources(await run([keep, dont], [user("x")], host))).toEqual(["dont", "keep"]);
        const dontHash = host.pickHashRand(5555, dont.content).toString();
        // Each entry writes only its own flag: `dont` gets no `__internal_ka_` from the keep entry.
        expect([...host.vars.entries()]).toEqual([
            ["__internal_ka_keep-id", "true"],
            ["__internal_da_" + dontHash, "true"],
        ]);
        // Second run without the key: the kept entry still activates, the other never again.
        expect(sources(await run([keep, dont], [user("nothing")], host))).toEqual(["keep"]);
        expect(sources(await run([keep, dont], [user("x")], host))).toEqual(["keep"]);
    });

    it("ignore_on_max_context and priority order the budget, not the prompt", async () => {
        const result = await run(
            [
                lore("low", "x", "@@ignore_on_max_context\n" + "l".repeat(5)),
                lore("high", "x", "@@priority 9\n" + "h".repeat(5)),
                lore("mid", "x", "m".repeat(5)),
            ],
            [user("x")],
            makeHost(),
            { loreBookToken: 10 },
        );
        // The budget takes `mid` (100) then `high` (9) and drops `low` (-1000); the result is then
        // ordered by insertorder (equal) and reversed.
        expect(result.actives.map((a) => [a.source, a.priority, a.tokens])).toEqual([
            ["high", 9, 5],
            ["mid", 100, 5],
        ]);
    });
});

describe("the token budget", () => {
    it("counts the CBS-expanded content and keeps the raw prompt", async () => {
        const host = makeHost({ parseCBS: (text) => text.replaceAll("{{x}}", "expanded value") });
        const result = await run([lore("e", "k", "{{x}}")], [user("k")], host);
        expect(result.actives[0]).toMatchObject({ prompt: "{{x}}", tokens: "expanded value".length });
    });

    it("drops the entries the budget cannot hold, by priority descending, then restores the order", async () => {
        const result = await run(
            [
                lore("a", "x", "aaaa", { insertorder: 1 }),
                lore("b", "x", "bbbbbbbb", { insertorder: 2 }),
                lore("c", "x", "cccc", { insertorder: 3 }),
            ],
            [user("x")],
            makeHost(),
            { loreBookToken: 9 },
        );
        // Equal priorities: the budget takes them in lore order (a: 4, b: 8 > 9, c: 4).
        expect(sources(result)).toEqual(["a", "c"]);
        const budgeted = await run([lore("a", "x", "aaaa"), lore("b", "x", "bbbbbbbb")], [user("x")], makeHost(), {
            loreSettings: { tokenBudget: 8 },
        });
        expect(sources(budgeted)).toEqual(["a"]);
    });

    it("reports the budget pass: the rejected entry that recursed, and the accepted injector it counted", async () => {
        const result = await run(
            [
                // 14 tokens: over the budget, dropped after its recursion activated `child`.
                lore("parent", "x", "hill hill hill"),
                lore("child", "hill", "vvvv"),
                // 2 tokens, kept and counted, then folded into `child` and removed from the actives.
                lore("injector", "x", "@@inject_lore child\nii"),
            ],
            [user("x")],
            makeHost(),
            { loreBookToken: 12 },
        );
        expect(result.actives.map((active) => [active.source, active.prompt])).toEqual([["child", "vvvv ii"]]);
        expect(result.budget).toEqual({
            used: 6,
            limit: 12,
            rejectedCount: 1,
            rejectedTokens: 14,
            rejected: [{ name: "parent", tokens: 14 }],
        });
        // Nothing rejected, and the character's own budget is the limit.
        const within = await run([lore("a", "x", "aaaa")], [user("x")], makeHost(), {
            loreBookToken: 10_000,
            loreSettings: { tokenBudget: 8 },
        });
        expect(within.budget).toEqual({ used: 4, limit: 8, rejectedCount: 0, rejectedTokens: 0, rejected: [] });
    });

    it("leaves every after-match flag unwritten when a required entry exceeds the budget", async () => {
        const input = makeInput(
            [
                lore("keep", "x", "@@keep_activate_after_match\naaaa", { id: "keep", insertorder: 2 }),
                lore("dont", "x", "@@dont_activate_after_match\nbbbbb", { id: "dont", insertorder: 1 }),
            ],
            [user("x")],
            { loreBookToken: 4 },
        );
        const host = makeHost();
        const writes = vi.spyOn(host, "setChatVar");
        const stopped = await activateLore({ ...input, stopOverBudget: true }, host);
        expect(stopped).toMatchObject({ stopped: true, actives: [] });
        expect(writes).not.toHaveBeenCalled();
        expect(stopped.budget).toEqual({
            used: 4,
            limit: 4,
            rejectedCount: 1,
            rejectedTokens: 5,
            rejected: [{ name: "dont", tokens: 5 }],
        });

        const ordinary = await activateLore(input, host);
        expect(ordinary).not.toHaveProperty("stopped");
        expect(sources(ordinary)).toEqual(["keep"]);
        expect(ordinary.budget).toEqual(stopped.budget);
        expect(writes.mock.calls).toEqual([
            ["__internal_ka_keep", "true"],
            ["__internal_da_dont", "true"],
        ]);
    });

    it("preserves activation and after-match flags when all entries fit with the option", async () => {
        const input = makeInput(
            [
                lore("keep", "x", "@@keep_activate_after_match\na", { id: "keep", insertorder: 2 }),
                lore("dont", "x", "@@dont_activate_after_match\nb", { id: "dont", insertorder: 1 }),
            ],
            [user("x")],
            { loreBookToken: 2 },
        );
        const host = makeHost();
        const writes = vi.spyOn(host, "setChatVar");
        const result = await activateLore({ ...input, stopOverBudget: true }, host);
        expect(result).toEqual(await activateLore(input, makeHost()));
        expect(result).not.toHaveProperty("stopped");
        expect(sources(result)).toEqual(["dont", "keep"]);
        expect(writes.mock.calls).toEqual([
            ["__internal_ka_keep", "true"],
            ["__internal_da_dont", "true"],
        ]);
    });

    it.each([
        { label: "only decorated rejections", plain: false },
        { label: "a plain rejection at priority -1000", plain: true },
    ])("uses the ignore decorator to decide whether to stop with $label", async ({ plain }) => {
        const host = makeHost();
        const writes = vi.spyOn(host, "setChatVar");
        const result = await run(
            [
                lore("droppable", "x", "@@ignore_on_max_context\n@@priority 200\n@@keep_activate_after_match\naa", {
                    id: "drop",
                    insertorder: 2,
                }),
                lore(
                    "other",
                    "x",
                    `${plain ? "" : "@@ignore_on_max_context\n"}@@priority -1000\n@@dont_activate_after_match\nbb`,
                    {
                        id: "other",
                        insertorder: 1,
                    },
                ),
            ],
            [user("x")],
            host,
            { loreBookToken: 1, stopOverBudget: true },
        );
        expect(result.budget).toEqual({
            used: 0,
            limit: 1,
            rejectedCount: 2,
            rejectedTokens: 4,
            rejected: [
                { name: "droppable", tokens: 2 },
                { name: "other", tokens: 2 },
            ],
        });
        expect(result.actives).toEqual([]);
        if (plain) {
            expect(result.stopped).toBe(true);
            expect(writes).not.toHaveBeenCalled();
        } else {
            expect(result).not.toHaveProperty("stopped");
            expect(writes.mock.calls).toEqual([
                ["__internal_ka_drop", "true"],
                ["__internal_da_other", "true"],
            ]);
        }
    });

    it("names the rejected entries in the order the pass tried them, by comment, then key, then index", async () => {
        const result = await run(
            [
                lore(" late ", "x", "l".repeat(9), { insertorder: 10 }),
                lore("kept", "x", "aaaa", { insertorder: 300 }),
                lore("  ", "x", "b".repeat(8), { insertorder: 200 }),
                lore("", "", "c".repeat(7), { alwaysActive: true, insertorder: 100 }),
            ],
            [user("x")],
            makeHost(),
            { loreBookToken: 6 },
        );
        expect(sources(result)).toEqual(["kept"]);
        expect(result.budget.rejected).toEqual([
            { name: "x", tokens: 8 },
            { name: "lorebook 3", tokens: 7 },
            { name: "late", tokens: 9 },
        ]);
    });

    it("names a rejected child by its linked entry, key included, since the child inherits no key", async () => {
        const result = await run(
            [
                // Not matched itself (no "Castle" in the chat), so its child activates with its content.
                lore("  ", "Castle", "tower text", { id: "p" }),
                lore("", "", "", { id: "p", mode: "child", alwaysActive: true }),
            ],
            [user("x")],
            makeHost(),
            { loreBookToken: 4 },
        );
        expect(result.budget.rejected).toEqual([{ name: "Castle", tokens: "tower text".length }]);
    });
});

describe("recursion", () => {
    const entries = [
        lore("first", "x", "the hill"),
        lore("second", "hill", "the valley"),
        lore("third", "valley", "end"),
    ];

    it("scans activated entries' content for further keys by default, logging the lorebook source", async () => {
        const result = await run(entries, [user("x")]);
        expect(sources(result)).toEqual(["third", "second", "first"]);
        expect(result.matchLog.map((row) => [row.source, row.activated])).toEqual([
            ["message 0 by user", "x"],
            ["lorebook first", "hill"],
            ["lorebook second", "valley"],
        ]);
    });

    it("matches recursive entries in order and tests only new rows on each regex pass", async () => {
        const text = "Open Gate {{//hidden}}";
        const tested: string[] = [];
        const host = makeHost({
            testRegex: async (pattern, flags, data) => {
                tested.push(data);
                return new RegExp(pattern, flags).test(data);
            },
        });
        const result = await run(
            [
                regex("last", "/river/i", "End"),
                lore("middle", "hill", "@@additional_keys gate\n@@match_full_word\nRiver"),
                lore("first", "opengate", "@@scan_depth 1\nHill"),
                lore("miss", "hidden", "Lost"),
            ],
            [user("OLD"), char(text)],
            host,
        );
        expect(sources(result)).toEqual(["last", "middle", "first"]);
        expect(result.matchLog.map(({ source, activated }) => [source, activated])).toEqual([
            ["message 1 by char", "gate"],
            ["message 0 by char", "opengate"],
            ["message 1 by char", "gate"],
            ["lorebook first", "hill"],
            ["lorebook middle", "/river/i"],
        ]);
        expect(tested).toEqual(["OLD", text, "Hill", "River"]);
    });

    it("keeps one query's snapshot during a regex await and refreshes edited rows for later queries", async () => {
        const messages = [user("first"), char("before")];
        const tested: string[] = [];
        const host = makeHost({
            testRegex: async (pattern, flags, data) => {
                tested.push(data);
                messages[1].data = "AFTER";
                return new RegExp(pattern, flags).test(data);
            },
        });
        const result = await run([regex("later", "/after/i"), lore("seed", "after", "seed")], messages, host);
        expect(sources(result)).toEqual(["later", "seed"]);
        expect(result.matchLog.map(({ prompt }) => prompt)).toEqual(["\x01{{bot}}:after\x01", "\x01{{Bot}}:AFTER\x01"]);
        expect(tested).toEqual(["first", "before", "AFTER"]);
    });

    it("the character's recursiveScanning turns it off; @@recursive and @@unrecursive override per entry", async () => {
        expect(
            sources(await run(entries, [user("x")], makeHost(), { loreSettings: { recursiveScanning: false } })),
        ).toEqual(["first"]);
        const forced = [lore("first", "x", "@@recursive\nthe hill"), ...entries.slice(1)];
        expect(
            sources(await run(forced, [user("x")], makeHost(), { loreSettings: { recursiveScanning: false } })),
        ).toEqual(["second", "first"]);
        const stopped = [lore("first", "x", "@@unrecursive\nthe hill"), ...entries.slice(1)];
        expect(sources(await run(stopped, [user("x")]))).toEqual(["first"]);
    });

    it("@@no_recursive_search keeps an entry from matching the recursive prompts", async () => {
        const guarded = [entries[0], lore("second", "hill", "@@no_recursive_search\nthe valley"), entries[2]];
        expect(sources(await run(guarded, [user("x")]))).toEqual(["first"]);
    });

    it("a child entry activates with its parent's content when the parent did not activate itself", async () => {
        const result = await run(
            [
                lore("parent", "missing", "parent text", { id: "p" }),
                // An entry needs a key (or alwaysActive) to be considered at all, a child included.
                lore("child", "missing", "", { id: "p", mode: "child" }),
            ],
            [user("x")],
        );
        expect(result.actives.map((a) => [a.source, a.prompt])).toEqual([["parent", "parent text"]]);
    });
});

describe("a long recursion", () => {
    /** Entries that each activate the one before them: every round of the recursion finds one more. */
    const chain = (count: number) => Array.from({ length: count }, (_, i) => lore(`e${i}`, `key${i}.`, `key${i - 1}.`));

    it("tests each row once for a waiting entry, however many rounds follow", async () => {
        const includes = String.prototype.includes;
        let tests = 0;
        vi.spyOn(String.prototype, "includes").mockImplementation(function (this: string, needle, position) {
            if (String(needle).startsWith("key")) tests++;
            return includes.call(this, needle, position);
        });
        const result = await run(chain(100), [user("key99.")]);
        expect(sources(result)).toEqual(Array.from({ length: 100 }, (_, i) => `e${i}`));
        // The entry found in round n has read the message and n - 1 rows. Reading them all again in every round
        // takes 171,700 tests.
        expect(tests).toBe((100 * 101) / 2);
    });

    it("reads a message again when it was edited after an earlier round had read it", async () => {
        const messages = [user("before")];
        const testRegex = async () => {
            messages[0].data = "after";
            return true;
        };
        const entries = [lore("waiting", "after", "w"), regex("editing", "/x/")];
        const result = await run(entries, messages, makeHost({ testRegex }));
        expect(sources(result)).toEqual(["waiting", "editing"]);
    });

    it("finds, logs and flags the same as a scan that starts over for every search", async () => {
        const words = ["ash", "birch", "cedar", "elm", "fir", "oak"];
        for (let seed = 1; seed <= 300; seed++) {
            let state = seed;
            const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
            const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)];
            const some = (count: number, separator: string) =>
                Array.from({ length: 1 + Math.floor(random() * count) }, () => pick(words)).join(separator);
            const entries = Array.from({ length: 14 }, (_, i) => {
                const useRegex = random() < 0.25;
                const keys = () => (useRegex ? pick(["/ash|elm/", "/birch/i", "bad", "/(/", "/oak$/"]) : some(2, ","));
                const decorator = pick([
                    ...["", "", "", "@@scan_depth 1", "@@match_full_word", "@@no_recursive_search", "@@unrecursive"],
                    ...["@@keep_activate_after_match", "@@dont_activate_after_match", "@@probability 50"],
                    ...["additional_keys", "exclude_keys", "exclude_keys_all"].map((name) => `@@${name} ${keys()}`),
                ]);
                return lore(`e${i}`, keys(), `${decorator}\n${some(3, " ")}`, {
                    id: pick(["a", "b", "c", `e${i}`]),
                    mode: random() < 0.1 ? "child" : "normal",
                    selective: random() < 0.4,
                    secondkey: keys(),
                    useRegex,
                });
            });
            const messages = [user(some(2, " ")), char("", { saying: "group" }), char(some(2, " "))];
            const activate = async (findCharacterName: () => string) => {
                state = seed;
                vi.spyOn(Math, "random").mockImplementation(random);
                const host = makeHost({ findCharacterName });
                return { result: await run(entries, messages, host), vars: [...host.vars] };
            };
            // Every search starts over once a message has changed. Here that is the blank one, which matches no key:
            // its speaker has another name each time it is read.
            let name = 0;
            const startingOver = await activate(() => `Name ${name++}`);
            expect(await activate(() => "Name"), `seed ${seed}`).toEqual(startingOver);
        }
    });

    it.each([
        [
            "between entries that need no search",
            Array.from({ length: 40 }, () => lore("later", "x", "@@activate_only_after 99")),
            [user("x")],
        ],
        ["inside one search", [lore("one", "absent", "x")], Array.from({ length: 40 }, () => user("text"))],
        ["during a recursion", chain(40), [user("key39.")]],
    ])("lets other work run after each 50 ms %s, with the same result", async (_name, entries, messages) => {
        let now = 0;
        vi.spyOn(performance, "now").mockImplementation(() => (now += 10));
        const yieldTurn = vi.fn(async () => {});
        const result = await run(entries, messages, makeHost({ yieldTurn }), { loreBookDepth: 40 });
        expect(yieldTurn.mock.calls.length).toBeGreaterThanOrEqual(5);
        expect(result).toEqual(await run(entries, messages, makeHost(), { loreBookDepth: 40 }));
    });

    it.each([
        ["on a long key list", [lore("list", Array.from({ length: 1000 }, (_, i) => `key${i}.`).join(","), "x")]],
        ["on the many key lines of one entry", [lore("lines", "key", "@@additional_keys key\n".repeat(1000) + "x")]],
        [
            "on entries that change the text of another",
            [
                lore("target", "key", "key"),
                ...Array.from({ length: 1000 }, () =>
                    lore("change", "key", "@@inject_lore target\n@@inject_replace key\nkey"),
                ),
            ],
        ],
        [
            "on links to a deleted entry",
            Array.from({ length: 200 }, () => lore("link", "key", "x", { mode: "child", id: "deleted" })),
        ],
    ])("never works much longer than 50 ms at a stretch %s, with the same result", async (_name, entries) => {
        // The clock counts the work: a key looked for, a text replaced and an entry looked at take 1 ms each.
        let now = 0;
        let turnAt = 0;
        let longest = 0;
        const yieldTurn = async () => {
            longest = Math.max(longest, now - turnAt);
            turnAt = now;
        };
        vi.spyOn(performance, "now").mockImplementation(() => now);
        const { includes } = String.prototype;
        vi.spyOn(String.prototype, "includes").mockImplementation(function (this: string, needle, position) {
            if (String(needle).startsWith("key")) now++;
            return includes.call(this, needle, position);
        });
        const { findIndex } = Array.prototype;
        vi.spyOn(Array.prototype, "findIndex").mockImplementation(function (this: unknown[], test) {
            return findIndex.call(this, (...entry) => {
                now++;
                return test(...entry);
            });
        });
        const result = await run(entries, [user("the key")], makeHost({ yieldTurn }));
        await yieldTurn();
        expect(longest).toBeLessThanOrEqual(100);
        expect(result).toEqual(await run(entries, [user("the key")]));
    });

    it("ends without writing a flag when the other work ended the job", async () => {
        let now = 0;
        vi.spyOn(performance, "now").mockImplementation(() => (now += 10));
        const stopped = new Error("stopped");
        const host = makeHost({ yieldTurn: () => Promise.reject(stopped) });
        const entries = [lore("kept", "key39.", "@@keep_activate_after_match\nk", { id: "k" }), ...chain(40)];
        await expect(run(entries, [user("key39.")], host)).rejects.toBe(stopped);
        expect([...host.vars]).toEqual([]);
    });

    it("ends without writing a flag when the job is stopped while entries change the text of another", async () => {
        let now = 0;
        vi.spyOn(performance, "now").mockImplementation(() => now);
        const stopped = new Error("stopped");
        const host = makeHost({
            // The counts end after the last search, so the first turn is due when the texts are changed.
            tokenize: async (text) => {
                await undefined;
                now = 60;
                return text.length;
            },
            yieldTurn: () => Promise.reject(stopped),
        });
        const entries = [
            lore("kept", "x", "@@keep_activate_after_match\nk", { id: "k" }),
            lore("change", "x", "@@inject_lore kept\nmore"),
        ];
        await expect(run(entries, [user("x")], host)).rejects.toBe(stopped);
        expect([...host.vars]).toEqual([]);
    });

    it("stops with a warning at a number of steps that no real lorebook takes", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        // Every round logs all the matches of the excluded keys again, so the log alone reaches the limit.
        const noisy = `@@exclude_keys_all ${"key,".repeat(1000)}absent\n`;
        const entries = [...chain(80), lore("noisy", "absent", noisy)];
        const result = await run(entries, [user("key79.")]);
        expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("[Lore]"));
        // The entries found until then stay, from the end of the chain.
        const found = sources(result);
        expect(found.length).toBeLessThan(80);
        expect(found).toEqual(Array.from({ length: found.length }, (_, i) => `e${80 - found.length + i}`));
    });

    // Two million real matches: one entry with 300,000 excluded keys once filled the memory of the whole process.
    it(
        "keeps the matches of a single search within the limit, without another result",
        { tags: ["slow"], timeout: 60_000 },
        async () => {
            const entry = lore("noisy", "hit", `@@exclude_keys_all ${"hit,".repeat(2100)}absent\nx`);
            const messages = Array.from({ length: 1000 }, () => user("hit"));
            const result = await run([entry], messages, makeHost(), { loreBookDepth: 1000 });
            expect(sources(result)).toEqual(["noisy"]);
            expect(result.matchLog.length).toBeLessThan(2_000_100);
        },
    );
});

describe("@@inject_lore", () => {
    it("appends, prepends, or replaces into the active named by its comment and leaves the prompt list", async () => {
        const result = await run(
            [
                lore("target", "x", "base text"),
                lore("append", "x", "@@inject_lore target\nappended"),
                lore("prepend", "x", "@@inject_lore target\n@@inject_prepend\nprepended"),
                lore("replace", "x", "@@inject_lore target\n@@inject_replace text\nreplaced"),
                lore("unmatched", "x", "@@inject_lore target\n@@inject_replace absent\nunused"),
                lore("missing", "x", "@@inject_lore nowhere\nlost"),
            ],
            [user("x")],
        );
        expect(result.actives.map((a) => [a.source, a.prompt])).toEqual([
            ["target", "prepended base replaced appended"],
        ]);
        expect(
            result.actives[0].injected?.map(({ entry, operation, param }) => [
                result.scanned[entry].comment,
                operation,
                param,
            ]),
        ).toEqual([
            ["append", "append", ""],
            ["prepend", "prepend", ""],
            ["replace", "replace", "text"],
        ]);
    });

    it("@@inject_replace inserts dollar sequences literally at the first match in a lore entry", async () => {
        const text = "$$ $& $` $'";
        const result = await run(
            [
                lore("target", "x", "before slot after slot"),
                lore("replace", "x", "@@inject_lore target\n@@inject_replace slot\n" + text),
            ],
            [user("x")],
        );
        expect(result.actives.map(({ prompt }) => prompt)).toEqual([`before ${text} after slot`]);
    });

    it("@@inject_at carries the location for the prompt builder without consuming the active", async () => {
        const result = await run([lore("main", "x", "@@inject_at main\n@@inject_prepend\ninto main")], [user("x")]);
        expect(result.actives[0]).toMatchObject({
            prompt: "into main",
            inject: { operation: "prepend", location: "main", param: "", lore: false },
        });
    });
});

describe("the input", () => {
    it("snapshots matching fields across a worker await without copying nested cache data", async () => {
        const cacheReads = vi.fn(() => ["unused"]);
        const cached = (entry: loreBook) => ({
            ...entry,
            loreCache: {
                key: entry.key,
                get data() {
                    return cacheReads();
                },
            },
        });
        const parent = cached(lore("parent", "miss", "original", { id: "id" }));
        const child = Object.freeze(cached(lore("child", "", "", { id: "id", mode: "child", alwaysActive: true })));
        const input = makeInput([cached(regex("worker", "/miss/")), parent], [], {
            chat: makeChat([user("hit")], { localLore: [child] }),
            moduleLorebooks: [cached(lore("module", "hit", "module content"))],
        });
        const result = activateLore(input, makeHost({ testRegex: async () => false }));
        parent.content = "edited";
        input.moduleLorebooks[0].key = "edited";
        expect((await result).actives.map(({ source, prompt }) => [source, prompt])).toEqual([
            ["module", "module content"],
            ["parent", "original"],
        ]);
        expect(cacheReads).not.toHaveBeenCalled();
    });

    it("skips editor folders on every scan without shifting subsequent lore indexes", async () => {
        const findCharacterName = vi.fn(() => "Bot");
        const entries = [lore("folder", "\uf000folder:123", "", { mode: "folder" }), lore("", "hit", "content")];
        const result = await run(entries, [char("hit", { saying: "id" })], makeHost({ findCharacterName }));
        expect(sources(result)).toEqual(["lorebook 1"]);
        expect(findCharacterName).toHaveBeenCalledTimes(1);
    });

    it("is read only: a deeply frozen input activates, and the state writes go to the host", async () => {
        const freeze = <T>(value: T): T => {
            if (value && typeof value === "object") {
                Object.freeze(value);
                for (const inner of Object.values(value as object)) {
                    freeze(inner);
                }
            }
            return value;
        };
        const host = makeHost();
        const input = freeze(
            makeInput(
                [
                    lore("keep", "x", "@@keep_activate_after_match\nk", { id: "k" }),
                    lore("child", "", "", { id: "k", mode: "child" }),
                ],
                [user("x")],
            ),
        );
        const result = await activateLore(input, host);
        expect(sources(result)).toEqual(["keep"]);
        expect([...host.vars.entries()]).toEqual([["__internal_ka_k", "true"]]);
    });
});

describe("scheduling", () => {
    function deferredCount() {
        let resolve!: (count: number) => void;
        let reject!: (reason: unknown) => void;
        const promise = new Promise<number>((resolveCount, rejectCount) => {
            resolve = resolveCount;
            reject = rejectCount;
        });
        return { promise, resolve, reject };
    }

    it("starts every active's count in CBS order before awaiting and preserves the sequential token budget", async () => {
        const pending = Array.from({ length: 3 }, deferredCount);
        const counted: string[] = [];
        let parsed = 0;
        const host = makeHost({
            parseCBS: (text) => text.replace("{{x}}", String(++parsed)),
            tokenize: (text) => {
                counted.push(text);
                return pending[counted.length - 1].promise;
            },
        });
        const result = run(
            [
                lore("a", "x", "@@priority 30\n@@keep_activate_after_match\nA {{x}}", { id: "a", insertorder: 1 }),
                lore("b", "x", "@@priority 20\n@@dont_activate_after_match\nB {{x}}", { id: "b", insertorder: 2 }),
                lore("c", "x", "@@priority 10\nC {{x}}", { insertorder: 3 }),
            ],
            [user("x")],
            host,
            { loreBookToken: 7, loreSettings: { recursiveScanning: false } },
        );
        expect(counted).toEqual(["A 1", "B 2", "C 3"]);
        expect([...host.vars]).toEqual([]);

        // Complete out of order: neither a finished entry nor a higher-priority one may write
        // its flag while another count is outstanding.
        pending[2].resolve(3);
        pending[0].resolve(4);
        await Promise.all([pending[2].promise, pending[0].promise]);
        expect([...host.vars]).toEqual([]);
        pending[1].resolve(8);

        // Sequential budgeting takes a (4), skips b (8 cannot fit), then takes c (3).
        expect((await result).actives.map(({ source, prompt, tokens }) => ({ source, prompt, tokens }))).toEqual([
            { source: "a", prompt: "A {{x}}", tokens: 4 },
            { source: "c", prompt: "C {{x}}", tokens: 3 },
        ]);
        expect([...host.vars]).toEqual([
            ["__internal_ka_a", "true"],
            ["__internal_da_b", "true"],
        ]);
    });

    it("rejects an activation whose count fails without writing keep or don't-activate flags", async () => {
        const pending = Array.from({ length: 3 }, deferredCount);
        let count = 0;
        const writes: [string, string][] = [];
        const host = makeHost({
            tokenize: () => pending[count++].promise,
            setChatVar: (key, value) => void writes.push([key, value]),
        });
        const reason = new Error("tokenizer refused an entry");
        const result = run(
            [
                lore("keep", "x", "@@keep_activate_after_match\nkept", { id: "keep" }),
                lore("dont", "x", "@@dont_activate_after_match\nblocked", { id: "dont" }),
                lore("fails", "x", "refused"),
            ],
            [user("x")],
            host,
        );
        const rejected = expect(result).rejects.toBe(reason);
        pending[0].resolve(4);
        pending[1].resolve(5);
        await Promise.all([pending[0].promise, pending[1].promise]);
        pending[2].reject(reason);
        await rejected;

        expect(writes).toEqual([]);
        expect([...host.vars]).toEqual([]);
    });

    it("a synchronous host never yields before the first active's token count: a queued change is not seen", async () => {
        const messages = [user("nothing")];
        const input = makeInput(
            [lore("missing", "missing", "m"), regex("rx", "/nope/"), lore("dragon", "dragon", "d")],
            messages,
        );
        queueMicrotask(() => {
            messages[0].data = "dragon";
        });
        expect(sources(await activateLore(input, makeHost()))).toEqual([]);
        // The write landed after the search: a second activation sees it.
        expect(sources(await activateLore(input, makeHost()))).toEqual(["dragon"]);
    });

    it("yields only after the loop: every active's CBS and chat variables are read before the first await", async () => {
        const host = makeHost();
        host.vars.set("x", "one");
        const parsed: string[] = [];
        host.parseCBS = (text) => {
            const expanded = text.replaceAll("{{x}}", host.vars.get("x") ?? "null");
            parsed.push(expanded);
            return expanded;
        };
        queueMicrotask(() => host.vars.set("x", "two"));
        const result = await run(
            [lore("alpha", "alpha", "A {{x}}"), lore("beta", "beta", "B {{x}}")],
            [user("alpha beta")],
            host,
        );
        // Both expansions read "one" synchronously: the counts are started in the loop and awaited
        // after it, so the queued change lands only after every active was parsed.
        expect(parsed).toEqual(["A one", "B one"]);
        expect(result.actives.map((a) => [a.source, a.prompt, a.tokens])).toEqual([
            ["beta", "B {{x}}", "B one".length],
            ["alpha", "A {{x}}", "A one".length],
        ]);
    });

    it("an asynchronous regex test is awaited (the server's worker), so a queued change is seen after it", async () => {
        const messages = [user("nothing")];
        const input = makeInput([regex("rx", "/nope/"), lore("dragon", "dragon", "d")], messages);
        queueMicrotask(() => {
            messages[0].data = "dragon";
        });
        const host = makeHost({ testRegex: async (pattern, flags, text) => new RegExp(pattern, flags).test(text) });
        expect(sources(await activateLore(input, host))).toEqual(["dragon"]);
    });

    it("an asynchronous host answers matches and treats a rejection as no match, continuing with the next entry", async () => {
        const calls: string[] = [];
        const host = makeHost({
            testRegex: async (pattern, flags, text) => {
                calls.push(pattern);
                if (pattern === "boom") {
                    throw new Error("Regex timed out");
                }
                return new RegExp(pattern, flags).test(text);
            },
        });
        const result = await run(
            [
                regex("fails", "/boom/"),
                regex("rx", "/dragon/i"),
                lore("plain", "dragon", "p"),
                regex("second", "/miss/,/DRAGON/i"),
            ],
            [user("a dragon")],
            host,
            { loreSettings: { recursiveScanning: false } },
        );
        expect(sources(result)).toEqual(["second", "plain", "rx"]);
        expect(calls).toEqual(["boom", "dragon", "miss", "DRAGON"]);
        expect(result.matchLog.map((row) => row.activated)).toEqual(["/dragon/i", "dragon", "/DRAGON/i"]);
    });

    it("replays regex matches but never retries a failed row or falls through to later keys during recursion", async () => {
        const calls: string[] = [];
        const host = makeHost({
            testRegex: async (pattern, flags, data) => {
                calls.push(pattern);
                if (pattern === "bad") throw new Error("Regex timed out");
                return new RegExp(pattern, flags).test(data);
            },
        });
        const entries = [
            regex("skipped", "/open/", "skipped", { selective: true, secondkey: "/bad/,/open/" }),
            lore("seed", "open", "hill"),
        ];
        for (let activation = 0; activation < 2; activation++) {
            calls.length = 0;
            const result = await run(entries, [user("open")], host);
            expect(sources(result)).toEqual(["seed"]);
            expect(result.matchLog.map(({ activated }) => activated)).toEqual(["/open/", "open", "/open/"]);
            expect(calls).toEqual(["open", "bad"]);
        }
    });

    it("a rejection in a later message's test is no match too, after a miss in the first", async () => {
        let count = 0;
        const host = makeHost({
            testRegex: async () => {
                count++;
                if (count === 2) {
                    throw new Error("worker gone");
                }
                return false;
            },
        });
        const result = await run([regex("rx", "/x/"), lore("plain", "b", "p")], [user("a"), user("b")], host, {
            loreSettings: { recursiveScanning: false },
        });
        expect(sources(result)).toEqual(["plain"]);
        expect(count).toBe(2);
    });
});

describe("with the script worker pool as the regex host", () => {
    // Booted once; a regex gets ten minutes unless a test names its own deadline.
    const pool = createScriptWorkerPool({
        rootDir: REPO_ROOT,
        size: 1,
        maxSize: 1,
        bootMs: UNHURRIED_SCRIPT_WORKERS.bootMs,
        regexDeadlineMs: UNHURRIED_SCRIPT_WORKERS.regexDeadlineMs,
    });
    beforeAll(() => warmScriptWorkers(pool), 60_000);
    afterAll(() => pool.dispose());

    /** `deadlineFor`: a pattern's own deadline (none: the pool's). */
    const host = (deadlineFor: (pattern: string) => number | undefined = () => undefined) =>
        makeHost({
            testRegex: async (pattern, flags, text) => {
                const answer = await pool.regex(
                    { op: "test", pattern, flags, input: text },
                    { deadlineMs: deadlineFor(pattern) },
                );
                if ("error" in answer) {
                    throw new Error(answer.error);
                }
                return answer.value as boolean;
            },
        });

    it("matches through the worker, including flags and an escaped slash", async () => {
        const result = await run([regex("rx", "/DRAGON/i"), regex("slash", "/a\\/b/")], [user("a/b dragon")], host());
        expect(sources(result)).toEqual(["slash", "rx"]);
    });

    // A real deadline, and a replacement worker's boot: the gate covers a rejected test as no match
    // with a fake host ("an asynchronous host answers matches and treats a rejection as no match").
    it(
        "a worker timeout during activation is no match for that entry; the others still activate and the pool recovers",
        { tags: ["slow"], timeout: 60_000 },
        async () => {
            const redos = "a".repeat(40) + "b";
            const answers: RegexOpResult[] = [];
            const recording = makeHost({
                testRegex: async (pattern, flags, text) => {
                    const answer = await pool.regex(
                        { op: "test", pattern, flags, input: text },
                        { deadlineMs: pattern === "(a+)+$" ? 200 : undefined },
                    );
                    answers.push(answer);
                    if ("error" in answer) {
                        throw new Error(answer.error);
                    }
                    return answer.value as boolean;
                },
            });
            const terminated = pool.stats().terminated;
            const result = await run(
                [regex("runaway", "/(a+)+$/"), lore("plain", "b", "p"), regex("sane", "/b$/")],
                [user(redos)],
                recording,
            );
            expect(sources(result)).toEqual(["sane", "plain"]);
            // Subsequent scans reuse the failure. The next pattern runs on the replacement worker.
            const timeouts = answers.filter((answer) => "error" in answer);
            expect(answers[0]).toEqual({ error: "Regex timed out", timedOut: true });
            expect(
                timeouts.every((answer) => "error" in answer && answer.error === "Regex timed out" && answer.timedOut),
            ).toEqual(true);
            expect(answers.filter((answer) => "value" in answer)).toEqual([{ value: true }]);
            expect(pool.stats().terminated).toBe(terminated + timeouts.length);
            expect(await pool.regex({ op: "test", pattern: "b$", flags: "", input: "ab" })).toEqual({ value: true });
        },
    );

    it("an invalid pattern is the worker's error, so no match, without ending the activation", async () => {
        const result = await run([regex("bad", "/(dragon/"), lore("plain", "dragon", "p")], [user("a dragon")], host());
        expect(sources(result)).toEqual(["plain"]);
    });
});

describe("the browser baseline", () => {
    type Captured = {
        actives: { source: string; prompt: string; pos: string; depth: number; role: string }[];
        matchLog: { prompt: string; source: string; activated: string }[];
    };
    const scenario = readJson("scenario.json");
    const captured = readJson("lore-regex.json") as Record<string, Captured>;
    const delta = readJson("deltas/lore-regex-fix.json") as { scenarios: Record<string, Captured> };
    const promptsDelta = readJson("deltas/lore-regex-fix-prompts.json") as {
        fixtures: {
            lore: {
                insertAt: number;
                inserted: { role: string; content: string }[];
                formated: { role: string; content: string }[];
            };
        };
    };
    const prompts = readJson("prompts.json") as Record<string, { formated: { role: string; content: string }[] }>;
    const regexCharacter = scenario.characters.find((c: { chaId: string }) => c.chaId === scenario.loreRegex.chaId);

    it("reproduces every lore-regex scenario from a Node host: the delta where it has an entry, the capture elsewhere", async () => {
        expect(Object.keys(delta.scenarios)).toEqual([
            "i-flag-plain-text",
            "empty-flags-plain-text",
            "i-flag-two-messages-match-second",
        ]);
        for (const s of scenario.loreRegex.scenarios as { name: string; chatId: string; lore: loreBook[] }[]) {
            const chat = regexCharacter.chats.find((c: { id: string }) => c.id === s.chatId);
            const result = await activateLore(
                {
                    character: {
                        name: regexCharacter.name,
                        globalLore: s.lore,
                        loreSettings: regexCharacter.loreSettings,
                    },
                    chat,
                    moduleLorebooks: [],
                    loreBookDepth: scenario.baseSettings.loreBookDepth ?? 5,
                    loreBookToken: scenario.baseSettings.loreBookToken ?? 800,
                    userName: "User",
                },
                makeHost(),
            );
            const expected = delta.scenarios[s.name] ?? captured[s.name];
            expect({
                name: s.name,
                actives: result.actives.map((a) => ({
                    source: a.source,
                    prompt: a.prompt,
                    pos: a.pos,
                    depth: a.depth,
                    role: a.role,
                })),
                matchLog: result.matchLog,
            }).toEqual({ name: s.name, actives: expected.actives, matchLog: expected.matchLog });
        }
    });

    it("the lore fixture's two regex entries activate on its chat, which is the prompts delta", async () => {
        const loremaster = scenario.characters.find((c: { name: string }) => c.name === "Loremaster");
        const chat = loremaster.chats[0];
        const result = await activateLore(
            {
                character: {
                    name: loremaster.name,
                    globalLore: loremaster.globalLore,
                    loreSettings: loremaster.loreSettings,
                },
                chat,
                moduleLorebooks: [],
                loreBookDepth: scenario.baseSettings.loreBookDepth ?? 5,
                loreBookToken: scenario.baseSettings.loreBookToken ?? 800,
                userName: "User",
            },
            makeHost(),
        );
        const { insertAt, inserted, formated } = promptsDelta.fixtures.lore;
        expect(inserted).toEqual([
            { role: "system", content: "Regex entry with empty flags." },
            { role: "system", content: "Regex entry with the i flag." },
        ]);
        expect(result.matchLog.filter((row) => row.activated.startsWith("/"))).toEqual([
            { prompt: `\x01{{User}}:${chat.message[0].data}\x01`, source: "message 0 by user", activated: "/dragon/i" },
            { prompt: `\x01{{User}}:${chat.message[0].data}\x01`, source: "message 0 by user", activated: "/dragon/" },
        ]);
        // The two actives are adjacent, in the delta's order, with no placement decorator.
        const regexActives = result.actives.filter((a) => a.prompt.startsWith("Regex entry"));
        expect(regexActives.map((a) => [a.prompt, a.pos, a.depth, a.role, a.inject])).toEqual(
            inserted.map((m) => [m.content, "", 0, "system", null]),
        );
        expect(result.actives.indexOf(regexActives[1]) - result.actives.indexOf(regexActives[0])).toBe(1);
        // The delta is the capture with exactly those two messages inserted at `insertAt`.
        const before = prompts.lore.formated;
        expect(formated).toEqual([...before.slice(0, insertAt), ...inserted, ...before.slice(insertAt)]);
        expect(before.some((m) => m.content.startsWith("Regex entry"))).toBe(false);
    });
});
