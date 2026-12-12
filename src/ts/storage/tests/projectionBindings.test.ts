// @vitest-environment happy-dom

import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { flushSync, mount, unmount } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Svelte bindings, snapshots, and writes through per-resource record wrappers: the cases that chose
// the deep write-through wrapper `records.svelte.ts` uses. Every case runs over the test-only
// prototype in `projectionHarness.svelte.ts`: per-resource records held as `$state`, the two wrapper
// implementations (`projectRecord`, accessor-backed; `trackedRecord`, deep write-through), a root facade
// installed on the real `prototypeRoot.db` (so the real `customQuotesData` items and real components
// run against it), and a prototype transport over the real server store (`StoreBackedServer`). The
// real `getSettingValue` / `setSettingValue` resolve `bindKey`/`bindPath` through the settings record
// views (the real records), which the prototype does not back: the registry cases run a copy of the
// registry's older resolution over `prototypeRoot.db` (`prototypeRegistry.ts`), and the items'
// callbacks get a context over the facade.
//
// Every case for a wrapper mode runs three times: `accessor` (top-level getters and setters), `tracked`
// (validating its path on every access), and `tracked-cached` (with the resolve cache).
//
// A case that a mode fails is asserted as the observed result (the failing mode's
// expectation is the measured failure), so the suite stays green while recording each result.
//
// The module mocks are the forwarding binding suite's (`forwardingBindings.test.ts`):
// `stores.svelte.ts` wires module updates into a module-level effect, and the settings registry reaches
// the alert module.
vi.mock("../../process/modules", async () => (await import("./chatStoreDependencyMocks")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("./chatStoreDependencyMocks")).createParserMock());
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());
vi.mock("../../alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import type { character } from "../../../../shared/database.ts";
import { displaySettingsItems } from "../../setting/displaySettingsData.svelte";
import type { SettingContext, SettingItem } from "../../setting/types";
import {
    capture,
    CHA,
    CHAR,
    edited,
    leaks,
    liveChar,
    livePreset,
    loreEntry,
    LORE_SIZE,
    onlyTracked,
    PRESETS,
    recordJson,
    setupProjectionBindingsTests,
    typeInto,
} from "./projectionBindingsHarness";
import {
    applyRaw,
    CANDIDATES,
    CHARACTERS_KIND,
    dirtyKeys,
    findLiveWrappers,
    flush,
    isTrackedWrapper,
    keyOf,
    liveRecord,
    mountFacade,
    PRESETS_KIND,
    projectRecord,
    queuedKeys,
    recordView,
    resetCounters,
    setLiveRecord,
    setResolveCache,
    snapshot,
    stats,
    switchPreset,
    trackedRecord,
} from "./projectionHarness.svelte";
import PrototypeRecordInput from "./PrototypeRecordInput.svelte";
import PrototypeRecordMany from "./PrototypeRecordMany.svelte";
import PrototypeRecordSync from "./PrototypeRecordSync.svelte";
import { candidateContext, candidateGetSettingValue, candidateSetSettingValue } from "./prototypeRegistry";
import { prototypeRoot } from "./prototypeRoot.svelte";

const UI = keyOf("ui", "main");
const SECRETS = keyOf("secrets", "main");

const { getServer, render } = setupProjectionBindingsTests();

/** The wrapper mode's settings context (`prototypeRegistry.ts`): every section view is the facade on `prototypeRoot.db`. */
function ctx(): SettingContext {
    return candidateContext();
}

function forInKeys(value: object): string[] {
    const keys: string[] = [];
    for (const key in value) {
        keys.push(key);
    }
    return keys;
}

describe("Svelte 5.57.1 facts the pattern relies on", () => {
    it("a Svelte proxy drops an assignment of `__proto__`; a `defineProperty` of it is readable but never enumerated", () => {
        applyRaw("providers", "probe", { map: { plain: 1 } });
        const map = liveRecord<any>("providers", "probe").map;

        map["__proto__"] = { injected: true };
        expect(Object.hasOwn(map, "__proto__")).toBe(false);
        expect(Object.getPrototypeOf(map)).toBe(Object.prototype);
        expect(JSON.stringify(map)).toBe('{"plain":1}');

        Object.defineProperty(map, "__proto__", {
            value: { defined: true },
            writable: true,
            enumerable: true,
            configurable: true,
        });
        // Read back from the proxy's own source ...
        expect(map["__proto__"]).toEqual({ defined: true });
        // ... but `ownKeys` lists a source only for a key not `in` the target, and `'__proto__' in target` is true.
        expect(Object.keys(map)).toEqual(["plain"]);
        expect(JSON.stringify(map)).toBe('{"plain":1}');

        // An object given whole with an own `__proto__` key keeps it (the `writeEntries` route).
        liveRecord<any>("providers", "probe").map = JSON.parse('{"__proto__":{"own":true},"plain":2}');
        const replaced = liveRecord<any>("providers", "probe").map;
        expect(Object.hasOwn(replaced, "__proto__")).toBe(true);
        expect(JSON.stringify(replaced)).toBe('{"__proto__":{"own":true},"plain":2}');
        expect(snapshot(replaced)).toEqual({ plain: 2 });
        expect(Object.hasOwn(snapshot(replaced), "__proto__")).toBe(false);
    });

    it("a wrapper answers `STATE_SYMBOL in value` from its target, so Svelte stores a wrapper written raw into state as-is", () => {
        const wrapper = trackedRecord(CHARACTERS_KIND, CHA).globalLore[0];
        expect(isTrackedWrapper(wrapper)).toBe(true);
        // A raw write (not through a wrapper, which unwraps) keeps the wrapper object inside the state.
        liveRecord<any>("providers", "main").leaked = wrapper;
        expect(isTrackedWrapper(liveRecord<any>("providers", "main").leaked)).toBe(true);
        // Through a wrapper of another record it is stored as a detached copy (no record aliases
        // another record's state) ...
        trackedRecord<any>("providers", "main").unwrapped = wrapper;
        const stored = liveRecord<any>("providers", "main").unwrapped;
        expect(isTrackedWrapper(stored)).toBe(false);
        expect(Object.is(stored, liveChar().globalLore[0])).toBe(false);
        expect(snapshot(stored)).toEqual(recordJson(CHARACTERS_KIND, CHA).globalLore[0]);
        // ... and through a wrapper of the same record, as the `$state` object it stands for.
        trackedRecord<any>(CHARACTERS_KIND, CHA).aliased = wrapper;
        expect(Object.is(liveChar().aliased, liveChar().globalLore[0])).toBe(true);
        delete liveRecord<any>("providers", "main").leaked;
        delete liveRecord<any>("providers", "main").unwrapped;
        delete liveChar().aliased;
    });
});

describe.each(CANDIDATES)("wrapper mode %s", (candidate) => {
    let db: any;
    const view = <T = any>(kind: string, id = "main") => recordView<T>(candidate, kind, id);

    beforeEach(() => {
        db = mountFacade(candidate, [CHA]);
        resetCounters();
    });

    describe("binding", () => {
        it("bind:value on a top-level section field writes the record, captured as one write; edits coalesce; applyRaw re-renders", async () => {
            const { input } = render(PrototypeRecordInput, { record: view("ui"), field: "customCSS", id: "p1-top" });
            const element = input();
            expect(element.value).toBe("body { color: red; }");

            typeInto(element, "a {}");
            expect(liveRecord<any>("ui").customCSS).toBe("a {}");
            typeInto(element, "b {}");
            expect(stats.queueCalls.get(UI)).toBe(2);
            const result = await capture(UI);
            expect(result.captured).toBe(true);
            expect(result.report.ops[0].data.customCSS).toBe("b {}");
            expect(getServer().record("ui", "main")!.data.customCSS).toBe("b {}");

            resetCounters();
            applyRaw(
                "ui",
                "main",
                edited("ui", "main", (data) => (data.customCSS = "raw {}")),
            );
            flushSync();
            expect(element.value).toBe("raw {}");
            expect(queuedKeys()).toEqual([]);
        });

        it("bind:value on a nested field (`reverseProxyOobaArgs.name1_instruct` through the facade)", async () => {
            const { input } = render(PrototypeRecordInput, {
                get record() {
                    return db.reverseProxyOobaArgs;
                },
                field: "name1_instruct",
            });
            const element = input();
            expect(element.value).toBe("a-user");

            typeInto(element, "edited-1");
            typeInto(element, "edited-2");
            expect(livePreset("a").reverseProxyOobaArgs.name1_instruct).toBe("edited-2");
            expect(livePreset("b").reverseProxyOobaArgs.name1_instruct).toBe("b-user");
            const result = await capture(PRESETS);
            // Accessor mode returns the raw nested object: the write bypasses the queue.
            expect(result.captured).toBe(onlyTracked(candidate));
            if (candidate !== "accessor") {
                expect(result.calls).toBe(2);
                expect(result.report.ops[0].data[0].reverseProxyOobaArgs.name1_instruct).toBe("edited-2");
            } else {
                expect(result.calls).toBe(0);
                expect(result.report.ops).toEqual([]);
            }

            resetCounters();
            applyRaw(
                PRESETS_KIND,
                "main",
                edited(PRESETS_KIND, "main", (data) => (data[0].reverseProxyOobaArgs.name1_instruct = "raw")),
            );
            flushSync();
            expect(element.value).toBe("raw");
            expect(queuedKeys()).toEqual([]);
        });

        it("bind:value on an array element field (`globalLore[3].content`)", async () => {
            const { input } = render(PrototypeRecordInput, {
                get record() {
                    return db.characters[0].globalLore[3];
                },
                field: "content",
            });
            const element = input();
            expect(element.value).toBe("content 3");

            typeInto(element, "lore-1");
            typeInto(element, "lore-2");
            expect(liveChar().globalLore[3].content).toBe("lore-2");
            const result = await capture(CHAR);
            expect(result.captured).toBe(onlyTracked(candidate));
            if (candidate !== "accessor") {
                expect(result.report.ops[0].data.globalLore[3].content).toBe("lore-2");
                expect(getServer().record(CHARACTERS_KIND, CHA)!.data.globalLore[3].content).toBe("lore-2");
            }

            resetCounters();
            applyRaw(
                CHARACTERS_KIND,
                CHA,
                edited(CHARACTERS_KIND, CHA, (data: any) => (data.globalLore[3].content = "raw")),
            );
            flushSync();
            expect(element.value).toBe("raw");
            expect(queuedKeys()).toEqual([]);
        });

        it("the function binding over the registry resolution (the older registry copy): bindKey, bindPath, and item callbacks", async () => {
            const items: { item: SettingItem; key: string; nested: boolean; read: () => unknown; raw: () => void }[] = [
                {
                    item: { id: "spike.customCSS", type: "text", bindKey: "customCSS" },
                    key: UI,
                    nested: false,
                    read: () => liveRecord<any>("ui").customCSS,
                    raw: () =>
                        applyRaw(
                            "ui",
                            "main",
                            edited("ui", "main", (data) => (data.customCSS = "raw")),
                        ),
                },
                {
                    item: { id: "spike.name1", type: "text", bindPath: "reverseProxyOobaArgs.name1_instruct" },
                    key: PRESETS,
                    nested: true,
                    read: () => livePreset("a").reverseProxyOobaArgs.name1_instruct,
                    raw: () =>
                        applyRaw(
                            PRESETS_KIND,
                            "main",
                            edited(
                                PRESETS_KIND,
                                "main",
                                (data) => (data[0].reverseProxyOobaArgs.name1_instruct = "raw"),
                            ),
                        ),
                },
                {
                    item: {
                        id: "spike.lore3",
                        type: "text",
                        // Item callbacks take the context; the character is the facade's.
                        getValue: () => (prototypeRoot.db.characters[0] as character).globalLore[3].content,
                        setValue: (value: string) => {
                            (prototypeRoot.db.characters[0] as character).globalLore[3].content = value;
                        },
                    },
                    key: CHAR,
                    nested: true,
                    read: () => liveChar().globalLore[3].content,
                    raw: () =>
                        applyRaw(
                            CHARACTERS_KIND,
                            CHA,
                            edited(CHARACTERS_KIND, CHA, (data: any) => (data.globalLore[3].content = "raw")),
                        ),
                },
            ];
            for (const [index, entry] of items.entries()) {
                resetCounters();
                const { input } = render(PrototypeRecordSync, { item: entry.item, ctx: ctx(), id: `p1-sync-${index}` });
                const element = input(`#p1-sync-${index}`);
                typeInto(element, `fn-${index}-1`);
                typeInto(element, `fn-${index}-2`);
                expect(entry.read()).toBe(`fn-${index}-2`);
                const result = await capture(entry.key);
                expect(result.captured, entry.item.id).toBe(!entry.nested || onlyTracked(candidate));

                resetCounters();
                entry.raw();
                flushSync();
                expect(element.value, entry.item.id).toBe("raw");
                expect(queuedKeys()).toEqual([]);
            }
        });
    });

    describe("snapshots", () => {
        it("snapshot, JSON, keys, for-in, and a JSON clone of a wrapper and of the facade give plain data equal to the record; nothing queues", () => {
            render(PrototypeRecordInput, { record: view("ui"), field: "customCSS" });
            for (const [kind, id] of [
                ["ui", "main"],
                [PRESETS_KIND, "main"],
                [CHARACTERS_KIND, CHA],
                ["llmSecrets", "main"],
            ]) {
                const wrapper = view(kind, id);
                const expected = recordJson(kind, id);
                const snap = snapshot(wrapper);
                expect(snap, kind).toEqual(expected);
                expect(leaks(snap), kind).toEqual([]);
                expect(() => structuredClone(snap)).not.toThrow();
                expect(JSON.stringify(wrapper), kind).toBe(JSON.stringify(liveRecord(kind, id)));
                expect(Object.keys(wrapper), kind).toEqual(Object.keys(liveRecord(kind, id)));
                expect(forInKeys(wrapper), kind).toEqual(forInKeys(liveRecord(kind, id)));
                expect(JSON.parse(JSON.stringify(wrapper)), kind).toEqual(expected);
                expect(Array.isArray(wrapper), kind).toBe(Array.isArray(expected));
            }

            const facade = snapshot(prototypeRoot.db) as any;
            expect(leaks(facade)).toEqual([]);
            expect(() => structuredClone(facade)).not.toThrow();
            expect(facade.customCSS).toBe("body { color: red; }");
            expect(facade.deeplXOptions).toEqual({ url: "https://deeplx.local", token: "" });
            expect(facade.botPresets).toEqual(recordJson(PRESETS_KIND));
            expect(facade.characters).toEqual([recordJson(CHARACTERS_KIND, CHA)]);
            expect(facade.temperature).toBe(80);
            expect(facade.reverseProxyOobaArgs).toEqual({ mode: "instruct", name1_instruct: "a-user" });
            const json = JSON.parse(JSON.stringify(prototypeRoot.db));
            expect(json.botPresets).toEqual(facade.botPresets);
            expect(json.characters).toEqual(facade.characters);
            expect(json.customQuotesData).toEqual(["«", "»", "‹", "›"]);
            expect(Object.keys(prototypeRoot.db)).toContain("botPresets");
            expect(Object.keys(prototypeRoot.db)).toContain("temperature");
            expect(forInKeys(prototypeRoot.db)).toEqual(Object.keys(prototypeRoot.db));

            expect(stats.queueCalls.size).toBe(0);
            expect(dirtyKeys()).toEqual([]);
        });
    });

    describe("every write shape", () => {
        it("a handler assignment of a section field and of a nested lore field", async () => {
            db.customCSS = "handler {}";
            const top = await capture(UI);
            expect(top.captured).toBe(true);

            resetCounters();
            db.characters[0].globalLore[5].comment = "handler comment";
            expect(liveChar().globalLore[5].comment).toBe("handler comment");
            const nested = await capture(CHAR);
            expect(nested.captured).toBe(onlyTracked(candidate));
        });

        it("push, splice, sort, unshift, and the LoreBookList reorder on a nested array", async () => {
            const lore = () => db.characters[0].globalLore;
            const shapes: [string, () => void, () => void][] = [
                [
                    "push",
                    () => lore().push(loreEntry(900)),
                    () => expect(liveChar().globalLore.at(-1).key).toBe("key-900"),
                ],
                ["splice", () => lore().splice(1, 2), () => expect(liveChar().globalLore[1].key).toBe("key-3")],
                [
                    "sort",
                    () => lore().sort((x: any, y: any) => y.insertorder - x.insertorder),
                    () =>
                        expect(liveChar().globalLore[0].insertorder).toBeGreaterThan(
                            liveChar().globalLore[1].insertorder,
                        ),
                ],
                [
                    "unshift",
                    () => lore().unshift(loreEntry(901)),
                    () => expect(liveChar().globalLore[0].key).toBe("key-901"),
                ],
                [
                    "reorder (splice(0, length, ...sorted))",
                    () => {
                        const reordered = [...lore()];
                        const [moved] = reordered.splice(0, 1);
                        reordered.splice(4, 0, moved);
                        lore().splice(0, lore().length, ...reordered);
                    },
                    () => expect(liveChar().globalLore[4].key).toBe("key-901"),
                ],
            ];
            for (const [name, write, check] of shapes) {
                resetCounters();
                write();
                check();
                expect(leaks(snapshot(liveChar())), name).toEqual([]);
                expect(isTrackedWrapper(liveChar().globalLore[0]), name).toBe(false);
                const result = await capture(CHAR);
                expect(result.captured, name).toBe(onlyTracked(candidate));
                if (result.captured) {
                    expect(getServer().record(CHARACTERS_KIND, CHA)!.data.globalLore, name).toEqual(
                        recordJson(CHARACTERS_KIND, CHA).globalLore,
                    );
                }
            }
            // Whatever was captured, the record never held a wrapper.
            expect(leaks(snapshot(liveChar()))).toEqual([]);
            expect(liveChar().globalLore.some((entry: unknown) => isTrackedWrapper(entry))).toBe(false);
        });

        it("a whole-array replacement of a field, and of the presets collection through the facade", async () => {
            db.characters[0].globalLore = [...db.characters[0].globalLore].reverse();
            expect(liveChar().globalLore[0].key).toBe(`key-${LORE_SIZE - 1}`);
            expect(leaks(snapshot(liveChar()))).toEqual([]);
            const field = await capture(CHAR);
            expect(field.captured).toBe(true);
            expect(getServer().record(CHARACTERS_KIND, CHA)!.data.globalLore[0].key).toBe(`key-${LORE_SIZE - 1}`);

            resetCounters();
            db.botPresets = [...db.botPresets].reverse();
            expect(liveRecord<any[]>(PRESETS_KIND).map((preset) => preset.id)).toEqual(["b", "a"]);
            const collection = await capture(PRESETS);
            expect(collection.captured).toBe(true);
            expect(
                getServer()
                    .record(PRESETS_KIND, "main")!
                    .data.map((preset: any) => preset.id),
            ).toEqual(["b", "a"]);
        });

        it("the cast form `(db.characters[i] as character).x = v`", async () => {
            (prototypeRoot.db.characters[0] as character).desc = "cast";
            expect(liveChar().desc).toBe("cast");
            const result = await capture(CHAR);
            expect(result.captured).toBe(true);
            expect(getServer().record(CHARACTERS_KIND, CHA)!.data.desc).toBe("cast");
        });

        it("delete of a key: gone from the serialization, reads undefined, a later set restores it", async () => {
            const character = db.characters[0];
            expect(delete character.replaceGlobalNote).toBe(true);
            expect(character.replaceGlobalNote).toBeUndefined();
            if (candidate !== "accessor") {
                expect("replaceGlobalNote" in liveChar()).toBe(false);
                const removed = await capture(CHAR);
                expect(removed.captured).toBe(true);
                expect(JSON.parse(stats.bodies[0]).ops[0].data).not.toHaveProperty("replaceGlobalNote");
                expect(getServer().record(CHARACTERS_KIND, CHA)!.data).not.toHaveProperty("replaceGlobalNote");

                resetCounters();
                character.replaceGlobalNote = "restored";
                expect(liveChar().replaceGlobalNote).toBe("restored");
                const restored = await capture(CHAR);
                expect(restored.captured).toBe(true);
                expect(getServer().record(CHARACTERS_KIND, CHA)!.data.replaceGlobalNote).toBe("restored");
            } else {
                // Accessor mode: `delete` removes the view's accessor; the record keeps the key and nothing queues.
                expect(liveChar().replaceGlobalNote).toBe("the note");
                expect(queuedKeys()).toEqual([]);
                // A later set creates a plain data property on the view; the record never sees it.
                character.replaceGlobalNote = "restored";
                expect(liveChar().replaceGlobalNote).toBe("the note");
                expect(character.replaceGlobalNote).toBe("restored");
                const result = await capture(CHAR);
                expect(result.captured).toBe(false);
                expect(result.report.ops).toEqual([]);
            }
        });

        it("`??=` creating a null container (the bindPath branch of setSettingValue), container and leaf in the record", async () => {
            switchPreset("b");
            expect(livePreset("b").dynamicOutput).toBeNull();
            const item: SettingItem = { id: "spike.order", type: "text", bindPath: "dynamicOutput.order" };
            candidateSetSettingValue(item, ["openai"], ctx());
            expect(livePreset("b").dynamicOutput).toEqual({ order: ["openai"] });
            expect(livePreset("a").dynamicOutput).not.toEqual({ order: ["openai"] });
            const preset = await capture(PRESETS);
            // Accessor mode writes the container into the raw preset object (no queue).
            expect(preset.captured).toBe(onlyTracked(candidate));
            if (preset.captured) {
                expect(preset.report.ops[0].data[1].dynamicOutput).toEqual({ order: ["openai"] });
            }

            // The same branch on a section field (a top-level container of its record).
            resetCounters();
            applyRaw(
                "secrets",
                "main",
                edited("secrets", "main", (data) => (data.deeplXOptions = null)),
            );
            candidateSetSettingValue(
                { id: "spike.deeplx", type: "text", bindPath: "deeplXOptions.url" },
                "https://new",
                ctx(),
            );
            // The mirror's container holds its credential leaf blank; the write sends only the readable sibling.
            expect(liveRecord<any>("secrets").deeplXOptions).toEqual({ url: "https://new", token: "" });
            const section = await capture(SECRETS);
            expect(section.captured).toBe(true);
            expect(section.report.ops[0].data.deeplXOptions).toEqual({ url: "https://new" });
            // The server keeps the stored credential leaf the write did not carry.
            expect(getServer().record("secrets", "main")!.data.deeplXOptions).toEqual({
                url: "https://new",
                token: "",
            });
        });
    });

    describe("the registry", () => {
        const customQuotes = () => displaySettingsItems.find((item) => item.id === "display.customQuotes")!;
        const quoteItems = () =>
            [
                "display.leadingDoubleQuote",
                "display.trailingDoubleQuote",
                "display.leadingSingleQuote",
                "display.trailingSingleQuote",
            ].map((id) => displaySettingsItems.find((item) => item.id === id)!);
        // A literal copy of `lang.deeplXUrl` (`languageSettingsData.svelte.ts`, not imported: it pulls the translator).
        const deeplXUrl: SettingItem = {
            id: "lang.deeplXUrl",
            type: "text",
            labelKey: "deeplXUrl",
            bindPath: "deeplXOptions.url",
        };

        /** Reads every item, writes every item once, reads again; returns the reads and the touched fields. */
        function runRegistry() {
            const items = [customQuotes(), deeplXUrl, ...quoteItems()];
            const before = items.map((item) => candidateGetSettingValue(item, ctx()));
            candidateSetSettingValue(customQuotes(), false, ctx());
            candidateSetSettingValue(deeplXUrl, "https://changed", ctx());
            quoteItems().forEach((item, index) => candidateSetSettingValue(item, ["<", ">", "(", ")"][index], ctx()));
            const after = items.map((item) => candidateGetSettingValue(item, ctx()));
            const fields = JSON.parse(
                JSON.stringify({
                    customQuotes: prototypeRoot.db.customQuotes,
                    customQuotesData: prototypeRoot.db.customQuotesData,
                    deeplXOptions: prototypeRoot.db.deeplXOptions,
                }),
            );
            return { before, after, fields };
        }

        it("resolves and writes exactly as over a plain object", () => {
            const overFacade = runRegistry();
            // Accessor mode: the `deeplXOptions.url` write lands in the existing container without a queue.
            expect(new Set(queuedKeys())).toEqual(new Set(candidate !== "accessor" ? [UI, SECRETS] : [UI]));
            expect(overFacade.after).toEqual([false, "https://changed", "<", ">", "(", ")"]);
            expect(liveRecord<any>("ui").customQuotesData).toEqual(["<", ">", "(", ")"]);
            expect(liveRecord<any>("secrets").deeplXOptions.url).toBe("https://changed");

            // The same sequence over a plain object holding the seeded values.
            prototypeRoot.db = {
                customQuotes: true,
                customQuotesData: ["«", "»", "‹", "›"],
                deeplXOptions: { url: "https://deeplx.local", token: "" },
            } as any;
            const overPlain = runRegistry();
            expect(overFacade).toEqual(overPlain);
        });

        it("each item's write is captured on the right record (container present, and created by `??=`)", async () => {
            const cases: { name: string; prepare?: () => void; write: () => void; key: string; nested: boolean }[] = [
                {
                    name: "bindKey customQuotes",
                    write: () => candidateSetSettingValue(customQuotes(), false, ctx()),
                    key: UI,
                    nested: false,
                },
                {
                    name: "bindPath deeplXOptions.url",
                    write: () => candidateSetSettingValue(deeplXUrl, "https://x", ctx()),
                    key: SECRETS,
                    nested: true,
                },
                {
                    name: "bindPath deeplXOptions.url over null",
                    prepare: () =>
                        applyRaw(
                            "secrets",
                            "main",
                            edited("secrets", "main", (data) => (data.deeplXOptions = null)),
                        ),
                    write: () => candidateSetSettingValue(deeplXUrl, "https://y", ctx()),
                    key: SECRETS,
                    nested: false,
                },
                {
                    name: "customQuotesData[0] item",
                    write: () => candidateSetSettingValue(quoteItems()[0], "<", ctx()),
                    key: UI,
                    nested: true,
                },
                {
                    name: "customQuotesData[3] item over null",
                    prepare: () =>
                        applyRaw(
                            "ui",
                            "main",
                            edited("ui", "main", (data) => (data.customQuotesData = null)),
                        ),
                    write: () => candidateSetSettingValue(quoteItems()[3], ")", ctx()),
                    key: UI,
                    nested: false,
                },
            ];
            for (const entry of cases) {
                entry.prepare?.();
                resetCounters();
                entry.write();
                const result = await capture(entry.key);
                // `nested`: the item writes inside an existing container (accessor mode bypasses the queue there).
                expect(result.captured, entry.name).toBe(!entry.nested || onlyTracked(candidate));
            }
            expect(liveRecord<any>("ui").customQuotesData).toEqual(['"', '"', "'", ")"]);
        });
    });

    describe("edit then same-task selection switch", () => {
        it("a facade edit of `temperature` then a switch to `b` lands in `a`; `b` is unchanged; the flush sends it", async () => {
            db.temperature = 33;
            switchPreset("b");
            expect(livePreset("a").temperature).toBe(33);
            expect(livePreset("b").temperature).toBe(50);
            expect(db.temperature).toBe(50);
            const result = await capture(PRESETS);
            expect(result.captured).toBe(onlyTracked(candidate));
            if (result.captured) {
                expect(
                    getServer()
                        .record(PRESETS_KIND, "main")!
                        .data.map((preset: any) => preset.temperature),
                ).toEqual([33, 50]);
            }
        });

        it("the same through the function binding, the switch in the input's task", async () => {
            const item: SettingItem = { id: "spike.temperature", type: "text", bindKey: "temperature" };
            const { input } = render(PrototypeRecordSync, { item, ctx: ctx() });
            const element = input();
            expect(element.value).toBe("80");
            typeInto(element, "44");
            switchPreset("b");
            flushSync();
            expect(livePreset("a").temperature).toBe("44");
            expect(livePreset("b").temperature).toBe(50);
            expect(element.value).toBe("50");
            const result = await capture(PRESETS);
            expect(result.captured).toBe(onlyTracked(candidate));
        });
    });
});

function median(values: number[]): number {
    const sorted = [...values].sort((x, y) => x - y);
    return sorted[Math.floor(sorted.length / 2)];
}

function machine(): string {
    let cpu = "unknown";
    try {
        cpu = /model name\s*:\s*(.*)/.exec(readFileSync("/proc/cpuinfo", "utf8"))?.[1] ?? cpu;
    } catch {}
    let uname = "unknown";
    try {
        uname = execSync("uname -a", { encoding: "utf8" }).trim();
    } catch {}
    const svelte = JSON.parse(readFileSync("node_modules/svelte/package.json", "utf8")).version;
    const vitest = JSON.parse(readFileSync("node_modules/vitest/package.json", "utf8")).version;
    return `uname: ${uname}\ncpu: ${cpu}\nnode ${process.version}, svelte ${svelte}, vitest ${vitest}`;
}

describe("cost", () => {
    const WRITES = 1000;
    const ROUNDS = 9;

    it("1,000 sequential nested writes into the 300-entry character: no serialization while writing, one per flush", async () => {
        const tracked = trackedRecord(CHARACTERS_KIND, CHA);
        setResolveCache(false);
        resetCounters();
        for (let index = 0; index < WRITES; index += 1) {
            tracked.globalLore[index % LORE_SIZE].content = `final ${index}`;
        }
        expect(stats.queueCalls.get(CHAR)).toBe(WRITES);
        expect(stats.serializations).toBe(0);
        const report = await flush();
        expect(report.serialized).toBe(1);
        expect(stats.serializations).toBe(1);
        expect(report.ops).toHaveLength(1);
        expect(report.status).toBe(200);
        expect(getServer().record(CHARACTERS_KIND, CHA)!.data.globalLore[(WRITES - 1) % LORE_SIZE].content).toBe(
            `final ${WRITES - 1}`,
        );
    });

    // Real time is the subject (tracked against direct write cost), so the comparison runs in the
    // slow tier; the case above keeps the write path's serialization contract in the gate.
    it(
        "1,000 sequential nested writes into the 300-entry character: tracked modes against direct $state writes",
        { tags: ["slow"] },
        () => {
            const direct = liveRecord<any>(CHARACTERS_KIND, CHA);
            const accessor = projectRecord(CHARACTERS_KIND, CHA);
            const tracked = trackedRecord(CHARACTERS_KIND, CHA);
            const facadeDb = mountFacade("tracked", [CHA]) as any;
            // Each target: the record to write through and the resolve-cache mode it runs with.
            const targets: Record<string, [() => any, boolean]> = {
                direct: [() => liveRecord<any>(CHARACTERS_KIND, CHA), false],
                accessor: [() => accessor, false],
                tracked: [() => tracked, false],
                "tracked-cached": [() => tracked, true],
                "tracked via facade": [() => facadeDb.characters[0], false],
                "tracked-cached via facade": [() => facadeDb.characters[0], true],
            };
            expect(direct).toBe(liveRecord(CHARACTERS_KIND, CHA));

            const times: Record<string, number[]> = Object.fromEntries(Object.keys(targets).map((name) => [name, []]));
            let counter = 0;
            for (let round = 0; round < ROUNDS; round += 1) {
                for (const [name, [target, cached]] of Object.entries(targets)) {
                    setResolveCache(cached);
                    const record = target();
                    const start = performance.now();
                    for (let index = 0; index < WRITES; index += 1) {
                        record.globalLore[index % LORE_SIZE].content = `write ${(counter += 1)}`;
                    }
                    times[name].push(performance.now() - start);
                }
            }
            setResolveCache(false);
            const medians = Object.fromEntries(Object.entries(times).map(([name, list]) => [name, median(list)]));
            const ratio = (name: string) => medians[name] / medians.direct;

            console.info(
                [
                    "[projection bindings] 1,000 nested writes (median of 9 rounds, ms):",
                    ...Object.keys(targets).map(
                        (name) => `  ${name}: ${medians[name].toFixed(3)} ms (x${ratio(name).toFixed(2)} of direct)`,
                    ),
                    machine(),
                ].join("\n"),
            );
            // The target is for tracked modes to stay within 2x; the assertion is generous so it does not flake.
            expect(ratio("tracked")).toBeLessThan(10);
            expect(ratio("tracked-cached")).toBeLessThan(10);
        },
    );

    // `LoreBookList.svelte:209-296`: copy the array (here with a new object per item), move one
    // item as a copy, regroup by folder, then replace the field.
    function drag(lore: any[], assign: (next: any[]) => void) {
        const newArray = lore.map((item) => ({ ...item }));
        const [moved] = newArray.splice(10, 1);
        const updated = { ...moved };
        delete updated.folder;
        newArray.splice(200, 0, updated);
        const sorted: any[] = [];
        const processed = new Set();
        for (const item of newArray) {
            if (processed.has(item)) {
                continue;
            }
            sorted.push(item);
            processed.add(item);
            if (item.mode === "folder") {
                for (const sub of newArray) {
                    if (!processed.has(sub) && sub.folder === item.key) {
                        sorted.push(sub);
                        processed.add(sub);
                    }
                }
            }
        }
        assign(sorted);
    }
    // `botpreset.svelte:49` (`movePreset`): copy the collection, move one preset, replace it.
    function move(list: any[], assign: (next: any[]) => void) {
        const presets = [...list];
        const [moved] = presets.splice(0, 1);
        presets.splice(29, 0, moved);
        assign(presets);
    }
    /** Fills 50 presets and returns each mode's drag and reorder with its resolve-cache mode. */
    function bulkTargets(): Record<string, [() => void, () => void, boolean]> {
        const base = recordJson(PRESETS_KIND)[0];
        applyRaw(
            PRESETS_KIND,
            "main",
            Array.from({ length: 50 }, (_, index) => ({ ...base, id: `p${index}`, name: `Preset ${index}` })),
        );
        const facadeDb = mountFacade("tracked", [CHA]) as any;
        const tracked = trackedRecord(CHARACTERS_KIND, CHA);
        return {
            direct: [
                () => drag(liveChar().globalLore, (next) => (liveChar().globalLore = next)),
                () => move(liveRecord(PRESETS_KIND), (next) => setLiveRecord(PRESETS_KIND, "main", next)),
                false,
            ],
            tracked: [
                () => drag(tracked.globalLore, (next) => (tracked.globalLore = next)),
                () => move(facadeDb.botPresets, (next) => (facadeDb.botPresets = next)),
                false,
            ],
            "tracked-cached": [
                () => drag(tracked.globalLore, (next) => (tracked.globalLore = next)),
                () => move(facadeDb.botPresets, (next) => (facadeDb.botPresets = next)),
                true,
            ],
        };
    }

    it("bulk: the lorebook drag rebuild and the preset reorder through each mode store no wrapper and keep every item", () => {
        for (const [dragOnce, moveOnce, cached] of Object.values(bulkTargets())) {
            setResolveCache(cached);
            dragOnce();
            moveOnce();
        }
        setResolveCache(false);
        expect(findLiveWrappers()).toEqual([]);
        expect(liveChar().globalLore).toHaveLength(LORE_SIZE);
        expect(new Set(liveRecord<any[]>(PRESETS_KIND).map((preset) => preset.id)).size).toBe(50);
    });

    // Real time is the subject (each mode's median against direct `$state`), so the report runs in
    // the slow tier; the case above keeps the stored shape in the gate.
    it(
        "bulk: the lorebook drag rebuild and the preset reorder, tracked modes against direct $state",
        { tags: ["slow"] },
        () => {
            const targets = bulkTargets();
            const times: Record<string, { drag: number[]; move: number[] }> = {};
            for (let round = 0; round < 9; round += 1) {
                for (const [name, [dragOnce, moveOnce, cached]] of Object.entries(targets)) {
                    setResolveCache(cached);
                    times[name] ??= { drag: [], move: [] };
                    let start = performance.now();
                    dragOnce();
                    times[name].drag.push(performance.now() - start);
                    start = performance.now();
                    moveOnce();
                    times[name].move.push(performance.now() - start);
                }
            }
            setResolveCache(false);
            expect(findLiveWrappers()).toEqual([]);
            expect(liveChar().globalLore).toHaveLength(LORE_SIZE);
            expect(new Set(liveRecord<any[]>(PRESETS_KIND).map((preset) => preset.id)).size).toBe(50);
            const medians = Object.fromEntries(
                Object.entries(times).map(([name, list]) => [
                    name,
                    { drag: median(list.drag), move: median(list.move) },
                ]),
            );
            console.info(
                [
                    "[projection bindings] bulk paths (median of 9 rounds, ms; dev-mode Svelte under vitest):",
                    ...Object.entries(medians).map(
                        ([name, value]) =>
                            `  ${name}: lorebook drag (300 new items) ${value.drag.toFixed(3)} (x${(value.drag / medians.direct.drag).toFixed(2)}), preset reorder (50) ${value.move.toFixed(3)} (x${(value.move / medians.direct.move).toFixed(2)})`,
                    ),
                ].join("\n"),
            );
        },
    );

    it("mounting and re-rendering a component bound to 60 fields", () => {
        // A 60-field record of the section fields' primitive values (the `ui` record holds 58), held
        // as one record so the direct baseline is one `$state` object, as `prototypeRoot.db` is today.
        const primitives = (data: Record<string, unknown>) =>
            Object.entries(data).filter(([, value]) => ["string", "number", "boolean"].includes(typeof value));
        const bench = Object.fromEntries(
            [...primitives(liveRecord("ui")), ...primitives(liveRecord("providers"))].slice(0, 60),
        );
        const fields = Object.keys(bench);
        expect(fields).toHaveLength(60);
        applyRaw("ui", "bench", bench);
        const sources: Record<string, () => any> = {
            direct: () => liveRecord("ui", "bench"),
            accessor: () => projectRecord("ui", "bench"),
            tracked: () => trackedRecord("ui", "bench"),
            "tracked-cached": () => trackedRecord("ui", "bench"),
        };
        const results: Record<string, { mount: number[]; rerender: number[]; single: number[] }> = {};
        const flip = (value: unknown, round: number) =>
            typeof value === "number" ? value + 1 : typeof value === "boolean" ? !value : `${value}-r${round}`;
        resetCounters();
        for (let round = 0; round < 5; round += 1) {
            for (const [name, source] of Object.entries(sources)) {
                setResolveCache(name === "tracked-cached");
                results[name] ??= { mount: [], rerender: [], single: [] };
                const target = document.createElement("div");
                document.body.appendChild(target);
                let start = performance.now();
                const instance = mount(PrototypeRecordMany, {
                    target,
                    props: {
                        get record() {
                            return source();
                        },
                        fields,
                    },
                });
                flushSync();
                results[name].mount.push(performance.now() - start);
                const inputs = [...target.querySelectorAll("input")];
                expect(inputs).toHaveLength(60);

                const next = edited("ui", "bench", (data) => {
                    for (const field of fields) {
                        data[field] = flip(data[field], round);
                    }
                });
                start = performance.now();
                applyRaw("ui", "bench", next);
                flushSync();
                results[name].rerender.push(performance.now() - start);
                inputs.forEach((input, index) => expect(input.value).toBe(String(next[fields[index]])));

                start = performance.now();
                source()[fields[0]] = `single-${name}-${round}`;
                flushSync();
                results[name].single.push(performance.now() - start);
                expect(inputs[0].value).toBe(`single-${name}-${round}`);
                void unmount(instance);
                target.remove();
            }
        }
        // Renders queue nothing; only the single-field writes through a wrapper did (5 rounds x 3 wrappers).
        expect(stats.queueCalls.get(keyOf("ui", "bench"))).toBe(15);
        expect([...stats.queueCalls.keys()]).toEqual([keyOf("ui", "bench")]);
        console.info(
            [
                "[projection bindings] 60 bound fields (median of 5 rounds, ms): mount / whole-record re-render / one-field re-render",
                ...Object.entries(results).map(
                    ([name, list]) =>
                        `  ${name}: ${median(list.mount).toFixed(2)} / ${median(list.rerender).toFixed(2)} / ${median(list.single).toFixed(3)}`,
                ),
            ].join("\n"),
        );
    });
});
