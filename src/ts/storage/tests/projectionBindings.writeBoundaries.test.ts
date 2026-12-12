// @vitest-environment happy-dom

import { flushSync } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());
vi.mock("../../alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import { safeStructuredClone } from "../../polyfill";
import { isSecretSet, llmSecretState, secretStatus } from "../llmSecrets.svelte";
import { writeEntries } from "../mutationValidation";
import {
    capture,
    CHA,
    CHAR,
    CREDENTIALS,
    edited,
    leaks,
    liveChar,
    livePreset,
    loreEntry,
    onlyTracked,
    PLAINTEXT,
    PRESETS,
    recordJson,
    setupProjectionBindingsTests,
    typeInto,
} from "./projectionBindingsHarness";
import {
    applyRaw,
    CANDIDATES,
    CHARACTERS_KIND,
    CredentialRefusedError,
    DetachedWrapperError,
    DuplicateIdError,
    findLiveWrappers,
    isTrackedWrapper,
    keyOf,
    liveRecord,
    mountFacade,
    PRESETS_KIND,
    queuedKeys,
    queueRecordWrite,
    recordView,
    reloadRecord,
    resetCounters,
    setDisplacedReinsertion,
    snapshot,
    stateContainer,
    stats,
    switchPreset,
    trackedRecord,
} from "./projectionHarness.svelte";
import PrototypeRecordInput from "./PrototypeRecordInput.svelte";

const LLM = keyOf("llmSecrets", "main");

const { getServer, render } = setupProjectionBindingsTests();

/** Lets the current task end (the same-task re-insertion window closes). */
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe.each(CANDIDATES)("wrapper mode %s", (candidate) => {
    let db: any;
    const view = <T = any>(kind: string, id = "main") => recordView<T>(candidate, kind, id);

    beforeEach(() => {
        db = mountFacade(candidate, [CHA]);
        resetCounters();
    });

    describe("an own `__proto__` key in a user-keyed map", () => {
        const withProto = () =>
            JSON.parse(
                JSON.stringify(liveRecord(PRESETS_KIND)).replace(
                    '"overrides":{',
                    '"overrides":{"__proto__":{"temperature":11},',
                ),
            );

        it("arriving through applyRaw, it reads as a value and stays in the flush serialization", async () => {
            applyRaw(PRESETS_KIND, "main", withProto());
            const overrides = view(PRESETS_KIND)[0].seperateParameters.overrides;
            expect(overrides["__proto__"]).toEqual({ temperature: 11 });
            expect(overrides["__proto__"].temperature).toBe(11);
            expect(Object.getPrototypeOf(overrides)).toBe(Object.prototype);
            expect(Object.keys(overrides)).toEqual(["__proto__", "model-x"]);
            expect(JSON.stringify(view(PRESETS_KIND))).toContain('"__proto__":{"temperature":11}');
            // `$state.snapshot` drops it (it assigns `copy[key]`), which is why the flush serializes the live proxy.
            expect(Object.hasOwn(snapshot(view(PRESETS_KIND))[0].seperateParameters.overrides, "__proto__")).toBe(
                false,
            );

            // A mark plus a raw edit (independent of the wrapper mode): the transport keeps the key.
            livePreset("a").temperature = 81;
            queueRecordWrite(PRESETS_KIND, "main");
            const result = await capture(PRESETS);
            expect(result.captured).toBe(true);
            expect(stats.bodies[0]).toContain('"__proto__":{"temperature":11}');
            expect(
                Object.hasOwn(
                    getServer().record(PRESETS_KIND, "main")!.data[0].seperateParameters.overrides,
                    "__proto__",
                ),
            ).toBe(true);
        });

        it("a write of an own `__proto__` entry the way the real writers do it (`writeEntries`) creates an own key and is captured", async () => {
            const separate = view(PRESETS_KIND)[0].seperateParameters;
            const next = writeEntries(separate.overrides, [["__proto__", { temperature: 22 }]]);
            expect(next).not.toBeNull();
            separate.overrides = next;
            const stored = livePreset("a").seperateParameters.overrides;
            expect(Object.hasOwn(stored, "__proto__")).toBe(true);
            expect(stored["__proto__"]).toEqual({ temperature: 22 });
            expect(Object.getPrototypeOf(stored)).toBe(Object.prototype);
            expect(stored["model-x"]).toEqual({ temperature: 70 });
            expect(leaks(snapshot(livePreset("a")))).toEqual([]);
            const result = await capture(PRESETS);
            expect(result.captured).toBe(onlyTracked(candidate));
            if (result.captured) {
                expect(stats.bodies[0]).toContain('"__proto__":{"temperature":22}');
            }
        });

        it("a naive assignment `overrides['__proto__'] = v`", async () => {
            const overrides = view(PRESETS_KIND)[0].seperateParameters.overrides;
            overrides["__proto__"] = { temperature: 33 };
            const stored = livePreset("a").seperateParameters.overrides;
            expect(Object.getPrototypeOf(stored)).toBe(Object.prototype);
            if (candidate !== "accessor") {
                // Tracked mode rebuilds the map the `writeEntries` way and installs it in its parent.
                expect(Object.hasOwn(stored, "__proto__")).toBe(true);
                expect(stored["__proto__"]).toEqual({ temperature: 33 });
                const result = await capture(PRESETS);
                expect(result.captured).toBe(true);
                expect(stats.bodies[0]).toContain('"__proto__":{"temperature":33}');
            } else {
                // Accessor mode hands the write to the Svelte proxy, which drops it silently.
                expect(Object.hasOwn(stored, "__proto__")).toBe(false);
                expect(queuedKeys()).toEqual([]);
            }
        });
    });

    describe("the llmSecrets siblings and the credential boundary", () => {
        const llm = () => view("llmSecrets");
        const queued = () => llmSecretState.queue.map((op) => op.request);
        const recordText = () => JSON.stringify(liveRecord("llmSecrets"));
        const expectNoPlaintextInRecord = () => {
            for (const secret of CREDENTIALS) {
                expect(recordText()).not.toContain(secret);
            }
        };
        const flat = (field: string) => ({ kind: "flat", field });
        const nested = (field: string) => ({ kind: "nested", field });
        const mapEntry = (id: string) => ({ kind: "map", field: "OaiCompAPIKeys", id });
        const presetEntry = (id: string) => ({ kind: "entry", field: "modelPresets", id });

        it("the facade reads blank credentials (the mirror form); the masked status is read-only in llmSecretState", () => {
            expect(db.openAIKey).toBe("");
            expect(snapshot(db.google)).toEqual({ projectId: "proj-1", accessToken: "" });
            expect(db.hordeConfig.apiKey).toBe("");
            expect(snapshot(db.OaiCompAPIKeys)).toEqual({});
            expect(db.proxyKey).toBe("");
            expect(isSecretSet(flat("openAIKey") as any)).toBe(true);
            expect(secretStatus(nested("google") as any)).toEqual({
                set: true,
                hint: PLAINTEXT.google.slice(-4),
                pending: false,
            });
            expect(recordText()).not.toContain('"set"');
            expectNoPlaintextInRecord();
        });

        it("a sibling write is captured and its op carries the siblings only", async () => {
            db.google.projectId = "proj-2";
            expect(liveRecord<any>("llmSecrets").google.projectId).toBe("proj-2");
            const nestedWrite = await capture(LLM);
            expect(nestedWrite.captured).toBe(onlyTracked(candidate));

            resetCounters();
            db.vertexClientEmail = "spike@example.invalid";
            const top = await capture(LLM);
            expect(top.captured).toBe(true);
            const data = top.report.ops[0].data;
            expect(data.vertexClientEmail).toBe("spike@example.invalid");
            expect(data.google).toEqual({ projectId: "proj-2" });
            expect(data.hordeConfig).toEqual({ model: "horde-model", softPrompt: "" });
            expect(data).not.toHaveProperty("openAIKey");
            expect(data).not.toHaveProperty("OaiCompAPIKeys");
            // The server kept every credential.
            const stored = getServer().record("llmSecrets", "main")!.data;
            expect(stored.openAIKey).toBe(PLAINTEXT.openAIKey);
            expect(stored.google.accessToken).toBe(PLAINTEXT.google);
        });

        it("flat credential fields: a string is set, blank or nullish clears, anything else is refused before any change", () => {
            db.openAIKey = "sk-new-plaintext-0000000002";
            db.claudeAPIKey = "";
            db.openrouterKey = null;
            expect(() => {
                db.mistralKey = 42;
            }).toThrow(CredentialRefusedError);
            expect(queued()).toEqual([
                { kind: "put", path: flat("openAIKey"), value: "sk-new-plaintext-0000000002" },
                { kind: "put", path: flat("claudeAPIKey"), value: "" },
                { kind: "put", path: flat("openrouterKey"), value: "" },
            ]);
            expect(liveRecord<any>("llmSecrets").openAIKey).toBe("");
            expect(db.openAIKey).toBe("");
            expect(secretStatus(flat("openAIKey") as any).pending).toBe(true);
            expect(queuedKeys()).toEqual([]);
            expectNoPlaintextInRecord();
        });

        it("nested credential leaves (`google.accessToken`, `hordeConfig.apiKey`, `novelai.token`)", async () => {
            db.google.accessToken = "ya29-new-plaintext-0000002";
            db.hordeConfig.apiKey = "horde-new-plaintext-000002";
            db.novelai.token = "";
            if (candidate !== "accessor") {
                expect(queued()).toEqual([
                    { kind: "put", path: nested("google"), value: "ya29-new-plaintext-0000002" },
                    { kind: "put", path: nested("hordeConfig"), value: "horde-new-plaintext-000002" },
                    { kind: "put", path: nested("novelai"), value: "" },
                ]);
                expect(liveRecord<any>("llmSecrets").google.accessToken).toBe("");
                expectNoPlaintextInRecord();
                expect(queuedKeys()).toEqual([]);
            } else {
                // Accessor mode fails: the nested write lands the plaintext in the record, nothing is
                // routed or queued, and the credential is silently not saved.
                expect(queued()).toEqual([]);
                expect(liveRecord<any>("llmSecrets").google.accessToken).toBe("ya29-new-plaintext-0000002");
                expect(queuedKeys()).toEqual([]);
                // A later sibling write sends the record: its op still omits the leaf (`llmSecretsText`).
                db.vertexClientEmail = "after@example.invalid";
                const result = await capture(LLM);
                expect(result.captured).toBe(true);
                expect(result.report.ops[0].data.google).toEqual({ projectId: "proj-1" });
            }
        });

        it("whole-container assignment: siblings to the record, a non-empty leaf routed, a blank leaf unchanged, another leaf refused", async () => {
            db.google = { projectId: "proj-9", accessToken: "ya29-whole-plaintext-000009" };
            expect(snapshot(liveRecord<any>("llmSecrets").google)).toEqual({ projectId: "proj-9", accessToken: "" });
            expect(queued()).toEqual([{ kind: "put", path: nested("google"), value: "ya29-whole-plaintext-000009" }]);
            const whole = await capture(LLM);
            expect(whole.captured).toBe(true);
            expect(whole.report.ops[0].data.google).toEqual({ projectId: "proj-9" });

            resetCounters();
            llmSecretState.queue.splice(0);
            // The spread of the blank read never clears the key.
            db.google = { ...db.google, projectId: "proj-10" };
            expect(queued()).toEqual([]);
            expect(snapshot(liveRecord<any>("llmSecrets").google)).toEqual({ projectId: "proj-10", accessToken: "" });
            const spread = await capture(LLM);
            expect(spread.captured).toBe(true);

            resetCounters();
            const before = recordText();
            expect(() => {
                db.google = { projectId: "proj-11", accessToken: { set: true, hint: "abcd" } };
            }).toThrow(CredentialRefusedError);
            expect(() => {
                db.google = "not an object";
            }).toThrow(CredentialRefusedError);
            expect(recordText()).toBe(before);
            expect(queuedKeys()).toEqual([]);
            expect(queued()).toEqual([]);
            expectNoPlaintextInRecord();
        });

        it("OaiCompAPIKeys: a whole map is routed entry by entry (validated first); a single entry", () => {
            expect(() => {
                db.OaiCompAPIKeys = { ok: "oai-whole-plaintext-000001", bad: 5 };
            }).toThrow(CredentialRefusedError);
            expect(queued()).toEqual([]);
            db.OaiCompAPIKeys = { "model-1": "oai-whole-plaintext-000001", "model-2": "" };
            expect(queued()).toEqual([
                { kind: "put", path: mapEntry("model-1"), value: "oai-whole-plaintext-000001" },
                { kind: "put", path: mapEntry("model-2"), value: "" },
            ]);
            expect(snapshot(liveRecord<any>("llmSecrets").OaiCompAPIKeys)).toEqual({});
            llmSecretState.queue.splice(0);
            db.OaiCompAPIKeys["model-3"] = "oai-entry-plaintext-000003";
            if (candidate !== "accessor") {
                expect(queued()).toEqual([
                    { kind: "put", path: mapEntry("model-3"), value: "oai-entry-plaintext-000003" },
                ]);
                expectNoPlaintextInRecord();
            } else {
                // Accessor mode fails: the entry lands in the record's map as plaintext, not routed.
                expect(queued()).toEqual([]);
                expect(liveRecord<any>("llmSecrets").OaiCompAPIKeys["model-3"]).toBe("oai-entry-plaintext-000003");
            }
            expect(queuedKeys()).toEqual([]);
        });

        it("the entry maps and delete of a credential path are refused before any change (use clearSecret)", () => {
            const before = recordText();
            if (candidate !== "accessor") {
                const refused: [string, () => void][] = [
                    ["presets map", () => (llm().presets = { a: { proxyKey: "pk-a-plaintext-0000000001" } })],
                    ["delete flat", () => delete llm().openAIKey],
                    ["delete leaf", () => delete llm().google.accessToken],
                    ["delete container", () => delete llm().google],
                    ["delete map", () => delete llm().OaiCompAPIKeys],
                    ["delete map entry", () => delete llm().OaiCompAPIKeys["model-1"]],
                ];
                for (const [name, act] of refused) {
                    expect(act, name).toThrow(CredentialRefusedError);
                }
                expect(recordText()).toBe(before);
            } else {
                // Accessor mode: the entry map has no accessor, so the assignment makes a plain
                // property on the view (silently lost); `delete` removes the view's accessor (the
                // record keeps the field); a nested `delete` removes the leaf from the record.
                llm().presets = { a: { proxyKey: "pk-a-plaintext-0000000001" } };
                expect(recordText()).toBe(before);
                expect(delete llm().openAIKey).toBe(true);
                expect(llm().openAIKey).toBeUndefined();
                expect(liveRecord<any>("llmSecrets").openAIKey).toBe("");
                delete llm().google.accessToken;
                expect(liveRecord<any>("llmSecrets").google).not.toHaveProperty("accessToken");
            }
            expect(queued()).toEqual([]);
            expect(queuedKeys()).toEqual([]);
        });

        it("the prototype's legacy root `proxyKey` reads blank and writes the selected preset's llmSecrets entry", () => {
            expect(db.proxyKey).toBe("");
            db.proxyKey = "pk-a-plaintext-0000000001";
            switchPreset("b");
            db.proxyKey = "";
            db.proxyKey = null;
            expect(queued()).toEqual([
                { kind: "put", path: presetEntry("a"), value: "pk-a-plaintext-0000000001" },
                { kind: "put", path: presetEntry("b"), value: "" },
                { kind: "put", path: presetEntry("b"), value: "" },
            ]);
            expect(db.proxyKey).toBe("");
            expect(isSecretSet(presetEntry("a") as any)).toBe(true);
            expect(queuedKeys()).toEqual([]);
            expect(JSON.stringify(liveRecord(PRESETS_KIND))).not.toContain("pk-a-plaintext");
            expectNoPlaintextInRecord();
        });
    });

    describe("clone and assignment boundaries", () => {
        it("the production safeStructuredClone (its rfdc fallback) on a wrapper: detached values, nothing written or queued", () => {
            applyRaw(
                PRESETS_KIND,
                "main",
                JSON.parse(
                    JSON.stringify(liveRecord(PRESETS_KIND)).replace(
                        '"overrides":{',
                        '"overrides":{"__proto__":{"temperature":11},',
                    ),
                ),
            );
            resetCounters();
            const before = JSON.stringify(liveRecord(PRESETS_KIND));
            const presets = view(PRESETS_KIND);
            expect(() => structuredClone(presets)).toThrow();
            const clone = safeStructuredClone(presets) as any[];
            expect(Array.isArray(clone)).toBe(true);
            expect(leaks(clone)).toEqual([]);
            expect(clone[0].temperature).toBe(80);
            clone[0].temperature = 1;
            clone[0].promptSettings.postEndInnerFormat = "clone";
            expect(livePreset("a").temperature).toBe(80);
            expect(JSON.stringify(liveRecord(PRESETS_KIND))).toBe(before);
            expect(queuedKeys()).toEqual([]);
            // rfdc assigns `copy[key]`: the own `__proto__` entry becomes the clone's prototype.
            const overrides = clone[0].seperateParameters.overrides;
            expect(Object.hasOwn(overrides, "__proto__")).toBe(false);
            expect(Object.getPrototypeOf(overrides)).toEqual({ temperature: 11 });
            expect(overrides.temperature).toBe(11);
        });

        it("Object.assign into a wrapper", async () => {
            Object.assign(view(CHARACTERS_KIND, CHA), { desc: "assigned", name: "Assigned" });
            expect(liveChar().desc).toBe("assigned");
            const top = await capture(CHAR);
            expect(top.captured).toBe(true);

            resetCounters();
            Object.assign(view(PRESETS_KIND)[0].reverseProxyOobaArgs, { mode: "chat", name1_instruct: "assigned" });
            expect(livePreset("a").reverseProxyOobaArgs).toEqual({ mode: "chat", name1_instruct: "assigned" });
            const nestedAssign = await capture(PRESETS);
            expect(nestedAssign.captured).toBe(onlyTracked(candidate));
        });

        it("reverse, fill, and an overlapping copyWithin directly on a wrapper array", async () => {
            const operations: [string, (list: any[]) => unknown][] = [
                ["reverse", (list) => list.reverse()],
                ["fill", (list) => list.fill(loreEntry(970), 1, 3)],
                ["copyWithin", (list) => list.copyWithin(0, 2, 6)],
            ];
            for (const [name, operate] of operations) {
                resetCounters();
                const expected = recordJson(CHARACTERS_KIND, CHA).globalLore;
                operate(expected);
                operate(view(CHARACTERS_KIND, CHA).globalLore);
                expect(recordJson(CHARACTERS_KIND, CHA).globalLore, name).toEqual(expected);
                const result = await capture(CHAR);
                expect(result.captured, name).toBe(onlyTracked(candidate));
                if (result.captured) {
                    expect(getServer().record(CHARACTERS_KIND, CHA)!.data.globalLore, name).toEqual(expected);
                }
            }
        });
    });

    if (candidate !== "accessor") {
        describe("assigning a retained wrapper", () => {
            it("directly, after a local replacement, without an intervening read: the current object, never the old one", async () => {
                const presets = trackedRecord(PRESETS_KIND);
                const retained = presets[0];
                const old = liveRecord<any[]>(PRESETS_KIND)[0];
                presets[0] = { ...presets[0], temperature: 1 };
                presets[0] = retained;
                expect(livePreset("a").temperature).toBe(1);
                expect(Object.is(liveRecord<any[]>(PRESETS_KIND)[0], old)).toBe(false);
                const result = await capture(PRESETS);
                expect(result.captured).toBe(true);
                expect(getServer().record(PRESETS_KIND, "main")!.data[0].temperature).toBe(1);
            });

            it("inside a spread-created object", async () => {
                const presets = trackedRecord(PRESETS_KIND);
                const retained = presets[0];
                presets[0] = { ...presets[0], temperature: 1 };
                presets[1] = { ...presets[1], linked: retained };
                expect(livePreset("b").linked.temperature).toBe(1);
                expect(Object.is(livePreset("b").linked, livePreset("a"))).toBe(true);
                const result = await capture(PRESETS);
                expect(result.captured).toBe(true);
            });

            it("inside an array", async () => {
                const presets = trackedRecord(PRESETS_KIND);
                const retained = presets[0];
                presets[0] = { ...presets[0], temperature: 1 };
                db.botPresets = [retained, presets[1]];
                expect(liveRecord<any[]>(PRESETS_KIND).map((preset) => [preset.id, preset.temperature])).toEqual([
                    ["a", 1],
                    ["b", 50],
                ]);
                const result = await capture(PRESETS);
                expect(result.captured).toBe(true);
            });

            it("a removed wrapper fails loudly once its task has ended; nothing changes", async () => {
                const presets = trackedRecord(PRESETS_KIND);
                const removed = presets[1];
                db.botPresets = [presets[0]];
                const lore = trackedRecord(CHARACTERS_KIND, CHA).globalLore;
                const entry = lore[3];
                lore.splice(3, 1);
                await nextTask();
                resetCounters();
                const presetsBefore = JSON.stringify(liveRecord(PRESETS_KIND));
                const characterBefore = JSON.stringify(liveChar());
                expect(() => presets.push(removed)).toThrow(DetachedWrapperError);
                expect(() => {
                    presets[1] = removed;
                }).toThrow(DetachedWrapperError);
                expect(() => {
                    db.botPresets = [presets[0], removed];
                }).toThrow(DetachedWrapperError);
                expect(() => {
                    lore[0] = entry;
                }).toThrow(DetachedWrapperError);
                expect(JSON.stringify(liveRecord(PRESETS_KIND))).toBe(presetsBefore);
                expect(JSON.stringify(liveChar())).toBe(characterBefore);
                expect(queuedKeys()).toEqual([]);
            });

            it("in the same task a displaced element can be put back, as the latest object of its id", () => {
                const presets = trackedRecord(PRESETS_KIND);
                const retained = presets[0];
                presets[0] = { ...presets[0], temperature: 1 };
                presets.splice(0, 1);
                presets.push(retained);
                expect(liveRecord<any[]>(PRESETS_KIND).map((preset) => [preset.id, preset.temperature])).toEqual([
                    ["b", 50],
                    ["a", 1],
                ]);
            });

            it("with the same-task re-insertion off, the CustomModelsSettings swap throws halfway (the strict rule alone)", () => {
                setDisplacedReinsertion(false);
                const models = db.botPresets;
                const temp = models[1];
                models[1] = models[0];
                expect(() => {
                    models[0] = temp;
                }).toThrow(DetachedWrapperError);
                expect(liveRecord<any[]>(PRESETS_KIND).map((preset) => preset.id)).toEqual(["a", "a"]);
            });
        });

        describe("the allowlisted by-id identity rule", () => {
            /** Entries 5 and 9 share `id: "dup"` (a re-imported lorebook), applied and saved as the server holds it. */
            async function seedDuplicateIds() {
                getServer().set(
                    CHARACTERS_KIND,
                    CHA,
                    edited(CHARACTERS_KIND, CHA, (data: any) => {
                        data.globalLore[5].id = "dup";
                        data.globalLore[9].id = "dup";
                    }),
                );
                await reloadRecord(CHARACTERS_KIND, CHA);
                resetCounters();
            }

            it("duplicate ids in globalLore: list[5] and list[9] are different wrappers, each writing its own element", async () => {
                await seedDuplicateIds();
                const lore = trackedRecord(CHARACTERS_KIND, CHA).globalLore;
                const five = lore[5];
                const nine = lore[9];
                expect(Object.is(five, nine)).toBe(false);
                five.content = "via five";
                expect(liveChar().globalLore[5].content).toBe("via five");
                expect(liveChar().globalLore[9].content).toBe("content 9");
                expect(nine.content).toBe("content 9");
                const result = await capture(CHAR);
                expect(result.captured).toBe(true);
                expect(result.report.ops[0].data.globalLore[5].content).toBe("via five");
                expect(result.report.ops[0].data.globalLore[9].content).toBe("content 9");
            });

            it("duplicate ids, two bound rows: an edit in row 5 lands in element 5 only, and the flush sends exactly that", async () => {
                await seedDuplicateIds();
                const row5 = render(PrototypeRecordInput, {
                    get record() {
                        return db.characters[0].globalLore[5];
                    },
                    field: "content",
                    id: "row-5",
                }).input("#row-5");
                const row9 = render(PrototypeRecordInput, {
                    get record() {
                        return db.characters[0].globalLore[9];
                    },
                    field: "content",
                    id: "row-9",
                }).input("#row-9");
                expect([row5.value, row9.value]).toEqual(["content 5", "content 9"]);
                typeInto(row5, "typed in row 5");
                flushSync();
                expect(liveChar().globalLore[5].content).toBe("typed in row 5");
                expect(liveChar().globalLore[9].content).toBe("content 9");
                expect([row5.value, row9.value]).toEqual(["typed in row 5", "content 9"]);
                const result = await capture(CHAR);
                expect(result.captured).toBe(true);
                const sent = result.report.ops[0].data.globalLore;
                expect([sent[5].content, sent[9].content]).toEqual(["typed in row 5", "content 9"]);
                const stored = getServer().record(CHARACTERS_KIND, CHA)!.data.globalLore;
                expect([stored[5].content, stored[9].content]).toEqual(["typed in row 5", "content 9"]);
            });

            it("an id-less element that gains an id through its wrapper keeps its identity (`LoreBookData.svelte:57-58`)", async () => {
                const lore = trackedRecord(CHARACTERS_KIND, CHA).globalLore;
                const entry = lore[3];
                entry.id = "new-id";
                expect(lore[3]).toBe(entry);
                expect(lore.includes(entry)).toBe(true);
                expect(lore.indexOf(entry)).toBe(3);
                entry.content = "after the id";
                expect(liveChar().globalLore[3].content).toBe("after the id");
                expect(liveChar().globalLore[3].id).toBe("new-id");
                const result = await capture(CHAR);
                expect(result.captured).toBe(true);
            });

            it("an allowlisted by-id field with a duplicate id refuses a write through that id before any change", async () => {
                const presets = trackedRecord(PRESETS_KIND);
                const a = presets[0];
                // A local copy breaks the uniqueness `normalizePresets` would restore.
                presets.push({ ...presets[0], name: "Copy of A" });
                resetCounters();
                const before = JSON.stringify(liveRecord(PRESETS_KIND));
                const refused: [string, () => void][] = [
                    ["field", () => (a.temperature = 5)],
                    ["nested", () => (a.promptSettings.postEndInnerFormat = "x")],
                    ["delete", () => delete a.maxResponse],
                    [
                        "define",
                        () =>
                            Object.defineProperty(a, "maxResponse", {
                                value: 1,
                                writable: true,
                                enumerable: true,
                                configurable: true,
                            }),
                    ],
                    ["facade", () => (db.temperature = 7)],
                ];
                for (const [name, act] of refused) {
                    expect(act, name).toThrow(DuplicateIdError);
                }
                expect(JSON.stringify(liveRecord(PRESETS_KIND))).toBe(before);
                expect(queuedKeys()).toEqual([]);
                // A unique id in the same field stays writable.
                presets[1].temperature = 51;
                expect(livePreset("b").temperature).toBe(51);
                expect(queuedKeys()).toEqual([PRESETS]);
            });
        });

        describe("no wrapper is ever stored in a live record", () => {
            it("a plain container holding nested wrappers (fields and array elements); later edits queue only the intended record", async () => {
                const character = trackedRecord(CHARACTERS_KIND, CHA);
                const presets = trackedRecord(PRESETS_KIND);
                character.extra = {
                    list: [character.globalLore[1], { deep: character.globalLore[2] }],
                    preset: presets[0],
                };
                expect(findLiveWrappers()).toEqual([]);
                const extra = liveChar().extra;
                // The same record: the `$state` object itself; another record: a detached copy.
                expect(Object.is(extra.list[0], liveChar().globalLore[1])).toBe(true);
                expect(Object.is(extra.list[1].deep, liveChar().globalLore[2])).toBe(true);
                expect(Object.is(extra.preset, livePreset("a"))).toBe(false);
                expect(snapshot(extra.preset)).toEqual(recordJson(PRESETS_KIND)[0]);
                const stored = await capture(CHAR);
                expect(stored.captured).toBe(true);

                resetCounters();
                character.extra.preset.temperature = 5;
                expect(livePreset("a").temperature).toBe(80);
                const edit = await capture(CHAR);
                expect(edit.captured).toBe(true);
            });

            it("a $state editing copy holding wrappers is stored as a detached copy with none in it", async () => {
                const character = trackedRecord(CHARACTERS_KIND, CHA);
                const presets = trackedRecord(PRESETS_KIND);
                const draft = stateContainer({ items: [] as any[], preset: null as any });
                draft.items.push(character.globalLore[4]);
                draft.items.push({ nested: character.globalLore[5] });
                draft.preset = presets[1];
                // The editing copy itself holds the wrappers (Svelte stores them as is).
                expect(isTrackedWrapper(draft.items[0])).toBe(true);
                character.draft = draft;
                expect(findLiveWrappers()).toEqual([]);
                expect(Object.is(liveChar().draft, draft)).toBe(false);
                expect(snapshot(liveChar().draft.items[0])).toEqual(recordJson(CHARACTERS_KIND, CHA).globalLore[4]);
                expect(snapshot(liveChar().draft.preset).id).toBe("b");
                const stored = await capture(CHAR);
                expect(stored.captured).toBe(true);

                resetCounters();
                // The draft no longer shares state with the record ...
                draft.preset = null;
                expect(liveChar().draft.preset.id).toBe("b");
                expect(queuedKeys()).toEqual([]);
                // ... and an edit through the record queues only the character.
                character.draft.preset.temperature = 3;
                expect(livePreset("b").temperature).toBe(50);
                const edit = await capture(CHAR);
                expect(edit.captured).toBe(true);
            });
        });
    }
});
