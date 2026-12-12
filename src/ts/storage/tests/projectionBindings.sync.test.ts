// @vitest-environment happy-dom

import { flushSync } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../process/modules", async () => (await import("./chatStoreDependencyMocks")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("./chatStoreDependencyMocks")).createParserMock());
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());
vi.mock("../../alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import {
    capture,
    CHA,
    CHAR,
    edited,
    leaks,
    liveChar,
    livePreset,
    loreEntry,
    onlyTracked,
    presetIndex,
    PRESETS,
    setupProjectionBindingsTests,
    typeInto,
} from "./projectionBindingsHarness";
import {
    applyRaw,
    applyRemote,
    CANDIDATES,
    CHARACTERS_KIND,
    deferredRevision,
    derivedProbe,
    DetachedWrapperError,
    dirtyKeys,
    flush,
    liveRecord,
    mountFacade,
    persistedOf,
    PRESETS_KIND,
    queuedKeys,
    recordView,
    reloadRecord,
    resetCounters,
    snapshot,
    stats,
    switchPreset,
    trackedRecord,
} from "./projectionHarness.svelte";
import PrototypeRecordInput from "./PrototypeRecordInput.svelte";
import PrototypeRecordList from "./PrototypeRecordList.svelte";

const { getServer, render } = setupProjectionBindingsTests();

describe.each(CANDIDATES)("wrapper mode %s", (candidate) => {
    let db: any;
    const view = <T = any>(kind: string, id = "main") => recordView<T>(candidate, kind, id);

    beforeEach(() => {
        db = mountFacade(candidate, [CHA]);
        resetCounters();
    });

    describe("live replacement", () => {
        for (const path of ["reload (applyRaw)", "applyRemote"] as const) {
            it(`replacing the character through ${path} while bound re-renders, queues and sends nothing; a later write through the cached wrapper targets the new record`, async () => {
                const cached = view(CHARACTERS_KIND, CHA);
                const { input } = render(PrototypeRecordInput, {
                    get record() {
                        return cached.globalLore[3];
                    },
                    field: "content",
                });
                const element = input();
                getServer().set(
                    CHARACTERS_KIND,
                    CHA,
                    edited(CHARACTERS_KIND, CHA, (data: any) => {
                        data.globalLore[3].content = "remote";
                        data.desc = "remote desc";
                    }),
                );
                const remote = getServer().record(CHARACTERS_KIND, CHA)!;
                if (path === "applyRemote") {
                    expect(applyRemote(CHARACTERS_KIND, CHA, remote.revision, remote.data)).toBe(true);
                } else {
                    await reloadRecord(CHARACTERS_KIND, CHA);
                }
                flushSync();
                expect(element.value).toBe("remote");
                expect(stats.queueCalls.size).toBe(0);
                const idle = await flush();
                expect(idle.status).toBeNull();
                expect(stats.bodies).toEqual([]);
                expect(persistedOf(CHARACTERS_KIND, CHA)!.revision).toBe(remote.revision);

                // A later write through the same cached wrapper: the new record, based on the new revision.
                cached.desc = "after";
                expect(liveChar().desc).toBe("after");
                const top = await capture(CHAR);
                expect(top.captured).toBe(true);
                expect(top.report.ops[0].baseRevision).toBe(remote.revision);

                resetCounters();
                cached.globalLore[3].content = "after nested";
                expect(liveChar().globalLore[3].content).toBe("after nested");
                flushSync();
                expect(element.value).toBe("after nested");
                const nested = await capture(CHAR);
                expect(nested.captured).toBe(onlyTracked(candidate));
            });
        }
    });

    describe("indexed replacement and retained references", () => {
        it("`presets[0] = { ...a, temperature: 1 }` is captured; a retained wrapper of `a` still reads and writes `a`", async () => {
            const retained = view(PRESETS_KIND)[0];
            const presets = view(PRESETS_KIND);
            presets[0] = { ...presets[0], temperature: 1 };
            expect(livePreset("a").temperature).toBe(1);
            expect(leaks(snapshot(liveRecord(PRESETS_KIND)))).toEqual([]);
            const replaced = await capture(PRESETS);
            expect(replaced.captured).toBe(true);
            expect(getServer().record(PRESETS_KIND, "main")!.data[0].temperature).toBe(1);

            resetCounters();
            if (candidate !== "accessor") {
                expect(retained.temperature).toBe(1);
                retained.maxResponse = 1234;
                expect(livePreset("a").maxResponse).toBe(1234);
                expect(livePreset("b").maxResponse).toBe(8000);
                const write = await capture(PRESETS);
                expect(write.captured).toBe(true);
            } else {
                // Accessor mode: the retained preset is the old, now detached, `$state` object.
                expect(retained.temperature).toBe(80);
                retained.maxResponse = 1234;
                expect(livePreset("a").maxResponse).toBe(4000);
                expect(queuedKeys()).toEqual([]);
            }
        });

        it("a retained preset wrapper across an applyRaw that reorders the presets record still targets `a`", async () => {
            const retained = view(PRESETS_KIND)[0];
            const retainedNested = view(PRESETS_KIND)[0].promptSettings;
            applyRaw(
                PRESETS_KIND,
                "main",
                edited(PRESETS_KIND, "main", (data) => data.reverse()),
            );
            expect(presetIndex("a")).toBe(1);
            if (candidate !== "accessor") {
                expect(retained.id).toBe("a");
                retained.temperature = 2;
                retainedNested.postEndInnerFormat = "after raw";
                expect(livePreset("a").temperature).toBe(2);
                expect(livePreset("a").promptSettings.postEndInnerFormat).toBe("after raw");
                expect(livePreset("b").temperature).toBe(50);
                const result = await capture(PRESETS);
                expect(result.captured).toBe(true);
            } else {
                retained.temperature = 2;
                retainedNested.postEndInnerFormat = "after raw";
                // Both writes went into the detached old objects: silently lost.
                expect(livePreset("a").temperature).toBe(80);
                expect(livePreset("a").promptSettings.postEndInnerFormat).toBe("a-format");
                expect(livePreset("b").temperature).toBe(50);
                expect(queuedKeys()).toEqual([]);
            }
        });

        it("a retained character wrapper across an applyRaw of that character", async () => {
            const retained = view(CHARACTERS_KIND, CHA);
            applyRaw(
                CHARACTERS_KIND,
                CHA,
                edited(CHARACTERS_KIND, CHA, (data: any) => (data.desc = "raw desc")),
            );
            expect(retained.desc).toBe("raw desc");
            retained.desc = "written";
            expect(liveChar().desc).toBe("written");
            const result = await capture(CHAR);
            expect(result.captured).toBe(true);
        });

        it("a retained nested wrapper (`globalLore[3]`) after a whole-record applyRaw", async () => {
            const retained = view(CHARACTERS_KIND, CHA).globalLore[3];
            applyRaw(
                CHARACTERS_KIND,
                CHA,
                edited(CHARACTERS_KIND, CHA, (data: any) => (data.globalLore[3].comment = "raw")),
            );
            retained.content = "after raw";
            if (candidate !== "accessor") {
                // Same logical record, same path.
                expect(retained.comment).toBe("raw");
                expect(liveChar().globalLore[3].content).toBe("after raw");
                const result = await capture(CHAR);
                expect(result.captured).toBe(true);
            } else {
                // Detached: the write is silently lost.
                expect(liveChar().globalLore[3].content).toBe("content 3");
                expect(queuedKeys()).toEqual([]);
            }
        });

        if (candidate !== "accessor") {
            it("a retained element wrapper follows its element through a local unshift and fails loudly once it is spliced out", async () => {
                const lore = trackedRecord(CHARACTERS_KIND, CHA).globalLore;
                const retained = lore[3];
                lore.unshift(loreEntry(950));
                expect(retained.key).toBe("key-3");
                retained.content = "followed";
                expect(liveChar().globalLore[4].content).toBe("followed");
                lore.splice(4, 1);
                expect(() => {
                    retained.content = "lost?";
                }).toThrow(DetachedWrapperError);
                expect(JSON.stringify(liveChar())).not.toContain("lost?");
                const result = await capture(CHAR);
                expect(result.captured).toBe(true);
            });

            it("a retained wrapper of a preset that is removed fails loudly instead of writing another preset", () => {
                const retained = trackedRecord(PRESETS_KIND)[1];
                applyRaw(
                    PRESETS_KIND,
                    "main",
                    edited(PRESETS_KIND, "main", (data) => data.splice(1, 1)),
                );
                expect(() => {
                    retained.temperature = 99;
                }).toThrow(DetachedWrapperError);
                expect(livePreset("a").temperature).toBe(80);
            });
        }
    });

    describe("a retained preset wrapper never redirects", () => {
        it("a wrapper of `a` taken while selected, a switch to `b`, then a write: lands in `a`", async () => {
            const retained = view(PRESETS_KIND)[presetIndex("a")];
            switchPreset("b");
            retained.temperature = 5;
            expect(livePreset("a").temperature).toBe(5);
            expect(livePreset("b").temperature).toBe(50);
            const result = await capture(PRESETS);
            expect(result.captured).toBe(onlyTracked(candidate));
        });
    });

    describe("hydration queues nothing", () => {
        it("an applyRemote replacement while wrappers are cached and bound makes no queue call and sends nothing", async () => {
            const cachedRoot = view(CHARACTERS_KIND, CHA);
            const cachedLore = cachedRoot.globalLore[7];
            const { input } = render(PrototypeRecordInput, {
                get record() {
                    return view(CHARACTERS_KIND, CHA).globalLore[7];
                },
                field: "content",
            });
            const element = input();
            getServer().set(
                CHARACTERS_KIND,
                CHA,
                edited(CHARACTERS_KIND, CHA, (data: any) => (data.globalLore[7].content = "hydrated")),
            );
            const remote = getServer().record(CHARACTERS_KIND, CHA)!;
            expect(applyRemote(CHARACTERS_KIND, CHA, remote.revision, remote.data)).toBe(true);
            flushSync();
            expect(element.value).toBe("hydrated");
            expect(cachedRoot.globalLore[7].content).toBe("hydrated");
            // The tracked modes' cached nested wrapper reaches the new record; accessor mode's retained
            // nested object is the old, detached one.
            expect(cachedLore.content).toBe(candidate === "accessor" ? "content 7" : "hydrated");
            expect(stats.queueCalls.size).toBe(0);
            const report = await flush();
            expect(report.status).toBeNull();
            expect(stats.bodies).toEqual([]);
        });
    });

    describe("edit, remote notice, flush", () => {
        it("an unflushed edit keeps a newer remote record out; the flush sends the old base and the 409 reloads", async () => {
            const before = persistedOf(CHARACTERS_KIND, CHA)!.revision;
            view(CHARACTERS_KIND, CHA).desc = "local edit";
            getServer().set(
                CHARACTERS_KIND,
                CHA,
                edited(CHARACTERS_KIND, CHA, (data: any) => (data.desc = "other tab")),
            );
            const remote = getServer().record(CHARACTERS_KIND, CHA)!;
            // The other tab changed the field this tab's unsent edit touched.
            expect(remote.data.desc).toBe("other tab");

            expect(applyRemote(CHARACTERS_KIND, CHA, remote.revision, remote.data)).toBe(false);
            expect(liveChar().desc).toBe("local edit");
            expect(persistedOf(CHARACTERS_KIND, CHA)!.revision).toBe(before);
            expect(deferredRevision(CHARACTERS_KIND, CHA)).toBe(remote.revision);

            const report = await flush();
            expect(report.ops).toHaveLength(1);
            expect(report.ops[0].baseRevision).toBe(before);
            expect(report.ops[0].baseRevision).not.toBe(remote.revision);
            expect(report.status).toBe(409);
            expect(report.conflicts).toEqual([CHAR]);
            expect(stats.discarded).toEqual([CHAR]);
            expect(liveChar().desc).toBe("other tab");
            expect(persistedOf(CHARACTERS_KIND, CHA)!.revision).toBe(remote.revision);
            expect(dirtyKeys()).toEqual([]);
            expect(deferredRevision(CHARACTERS_KIND, CHA)).toBeUndefined();
        });

        it("the benign case: a dirty mark with the serialization equal to the saved text lets the remote record apply", async () => {
            const character = view(CHARACTERS_KIND, CHA);
            character.desc = character.desc;
            expect(dirtyKeys()).toEqual([CHAR]);
            getServer().set(
                CHARACTERS_KIND,
                CHA,
                edited(CHARACTERS_KIND, CHA, (data: any) => (data.desc = "other tab")),
            );
            const remote = getServer().record(CHARACTERS_KIND, CHA)!;
            expect(applyRemote(CHARACTERS_KIND, CHA, remote.revision, remote.data)).toBe(true);
            expect(liveChar().desc).toBe("other tab");
            expect(persistedOf(CHARACTERS_KIND, CHA)!.revision).toBe(remote.revision);
            const report = await flush();
            expect(report.serialized).toBe(1);
            expect(report.ops).toEqual([]);
            expect(stats.bodies).toEqual([]);
            expect(dirtyKeys()).toEqual([]);
        });
    });

    describe("an edit during its own acknowledgement", () => {
        it("stays dirty after the ack; the next flush sends it on the acknowledged revision and the server takes both edits", async () => {
            const character = view(CHARACTERS_KIND, CHA);
            character.desc = "first";
            getServer().holdNextBatch = true;
            const pending = flush();
            await vi.waitFor(() => expect(getServer().releaseBatch).not.toBeNull());
            character.name = "second";
            getServer().releaseBatch!();
            const first = await pending;
            expect(first.status).toBe(200);
            const acked = getServer().record(CHARACTERS_KIND, CHA)!.revision;
            expect(persistedOf(CHARACTERS_KIND, CHA)!.revision).toBe(acked);
            expect(dirtyKeys()).toEqual([CHAR]);

            const second = await flush();
            expect(second.status).toBe(200);
            expect(second.ops).toHaveLength(1);
            expect(second.ops[0].baseRevision).toBe(acked);
            expect(second.conflicts).toEqual([]);
            const stored = getServer().record(CHARACTERS_KIND, CHA)!.data;
            expect(stored.desc).toBe("first");
            expect(stored.name).toBe("second");
            expect(dirtyKeys()).toEqual([]);
        });
    });

    describe("the in-flight hydration fence", () => {
        it("a newer remote record is not applied while its record's batch is in flight, even with the text back at the saved text", async () => {
            const character = view(CHARACTERS_KIND, CHA);
            const saved = persistedOf(CHARACTERS_KIND, CHA)!;
            character.desc = "in flight";
            getServer().holdNextBatch = true;
            const pending = flush();
            await vi.waitFor(() => expect(getServer().releaseBatch).not.toBeNull());
            // Back to the saved text while the batch is held: only the in-flight guard can refuse.
            character.desc = "the description";
            expect(JSON.stringify(liveChar())).toBe(saved.text);
            getServer().set(
                CHARACTERS_KIND,
                CHA,
                edited(CHARACTERS_KIND, CHA, (data: any) => (data.name = "other tab")),
            );
            const remote = getServer().record(CHARACTERS_KIND, CHA)!;
            expect(applyRemote(CHARACTERS_KIND, CHA, remote.revision, remote.data)).toBe(false);
            expect(liveChar().name).toBe("Spike");
            expect(persistedOf(CHARACTERS_KIND, CHA)!.revision).toBe(saved.revision);
            expect(deferredRevision(CHARACTERS_KIND, CHA)).toBe(remote.revision);

            getServer().releaseBatch!();
            const report = await pending;
            // The held batch named the saved revision, which the other tab's write made stale.
            expect(report.ops[0].baseRevision).toBe(saved.revision);
            expect(report.status).toBe(409);
            expect(report.conflicts).toEqual([CHAR]);
            expect(liveChar().name).toBe("other tab");
            expect(liveChar().desc).toBe("the description");
            expect(persistedOf(CHARACTERS_KIND, CHA)!.revision).toBe(remote.revision);
            // After the batch settled the deferred record was checked again and dropped: the
            // conflict reload already holds its revision, so it is not newer.
            expect(deferredRevision(CHARACTERS_KIND, CHA)).toBeUndefined();
            expect(dirtyKeys()).toEqual([]);
        });
    });

    describe("keyed rows with child bindings across a swap and a hydration", () => {
        it("the CustomModelsSettings swap, a hydration, then an edit of the same DOM row lands in its id", async () => {
            const { target } = render(PrototypeRecordList, {
                get list() {
                    return db.botPresets;
                },
            });
            const rows = () => [...target.querySelectorAll<HTMLElement>("[data-row]")];
            expect(rows().map((row) => row.dataset.row)).toEqual(["a", "b"]);
            const rowA = rows()[0];

            // `CustomModelsSettings.svelte` (arrow up on index 1), through the facade.
            const index = 1;
            const models = db.botPresets;
            const temp = models[index];
            models[index] = models[index - 1];
            models[index - 1] = temp;
            db.botPresets = models;
            flushSync();
            expect(liveRecord<any[]>(PRESETS_KIND).map((preset) => preset.id)).toEqual(["b", "a"]);
            expect(rows().map((row) => row.dataset.row)).toEqual(["b", "a"]);
            expect(rows()[1]).toBe(rowA);
            const swapped = await capture(PRESETS);
            expect(swapped.captured).toBe(true);

            // Another tab reorders back and renames `a`; the hydration applies (no local change).
            getServer().set(
                PRESETS_KIND,
                "main",
                edited(PRESETS_KIND, "main", (data: any[]) => {
                    data.reverse();
                    data[0].name = "A remote";
                }),
            );
            const remote = getServer().record(PRESETS_KIND, "main")!;
            expect(applyRemote(PRESETS_KIND, "main", remote.revision, remote.data)).toBe(true);
            flushSync();
            expect(rows().map((row) => row.dataset.row)).toEqual(["a", "b"]);
            expect(rows()[0]).toBe(rowA);
            const nameInput = rowA.querySelector<HTMLInputElement>("input[data-name]")!;
            expect(nameInput.value).toBe("A remote");

            resetCounters();
            typeInto(nameInput, "edited a");
            const check = rowA.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
            check.checked = true;
            check.dispatchEvent(new Event("change", { bubbles: true }));
            flushSync();
            expect(livePreset("a").name).toBe("edited a");
            expect(livePreset("a").seperateParametersEnabled).toBe(true);
            expect(livePreset("b").name).toBe("Preset B");
            expect(livePreset("b").seperateParametersEnabled).toBe(false);
            const edit = await capture(PRESETS);
            expect(edit.captured).toBe(onlyTracked(candidate));
        });

        it("a $derived selector across a replacement, and the identity contract of retained and fresh wrappers", () => {
            const retained = db.botPresets.find((preset: any) => preset.id === "a");
            const probe = derivedProbe(() => db.botPresets.find((preset: any) => preset.id === "a"));
            const runs = probe.runs();
            applyRaw(
                PRESETS_KIND,
                "main",
                edited(PRESETS_KIND, "main", (data: any[]) => {
                    data.reverse();
                    data[1].name = "A raw";
                }),
            );
            flushSync();
            expect(probe.runs()).toBeGreaterThan(runs);
            expect(probe.current().name).toBe("A raw");
            const fresh = db.botPresets.find((preset: any) => preset.id === "a");
            if (candidate !== "accessor") {
                // One canonical wrapper per logical item: a preset by its id.
                expect(fresh).toBe(retained);
                expect(probe.current()).toBe(retained);
                expect(db.botPresets.includes(retained)).toBe(true);
                expect(db.botPresets.indexOf(retained)).toBe(1);

                // An id-less element (a lore entry): by its object within the record's local
                // life, and by its path across a raw replacement (`LoreBookData.svelte:299`).
                const lore = trackedRecord(CHARACTERS_KIND, CHA).globalLore;
                const entry = lore[3];
                expect(lore.includes(entry)).toBe(true);
                lore.unshift(loreEntry(990));
                expect(lore[4]).toBe(entry);
                expect(lore.indexOf(entry)).toBe(4);
                applyRaw(
                    CHARACTERS_KIND,
                    CHA,
                    edited(CHARACTERS_KIND, CHA, (data: any) => (data.globalLore[4].comment = "raw")),
                );
                expect(lore[4]).toBe(entry);
                expect(entry.comment).toBe("raw");
                expect(lore.includes(entry)).toBe(true);
            } else {
                // Accessor mode returns the raw `$state` objects: a replacement makes new ones.
                expect(fresh).not.toBe(retained);
                expect(db.botPresets.includes(retained)).toBe(false);
            }
            probe.dispose();
        });
    });
});
