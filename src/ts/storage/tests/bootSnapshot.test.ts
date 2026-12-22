import { readFileSync } from "node:fs";
import { presetFieldOwner } from "./presetFieldOwner";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
    MODEL_PRESET_FIELDS,
    MODEL_PROFILE_FIELDS,
    PRESET_FIELDS,
    PRESET_ROOT_ALIASES,
} from "../../../../shared/presets.ts";
import { BOOT_RESOURCE_FORMAT, RESOURCE_KIND } from "../../../../shared/resources.ts";
import {
    COLLECTION_FIELDS,
    COLLECTION_SELECTION_FIELDS,
    DROPPED_FIELDS,
    SECTION_FIELDS,
    SELECTION_KEYS,
} from "../../../../shared/sections.ts";
import type { BootCacheContents } from "../bootCache";
import { warmMutationGraph } from "./mutationStoresHarness";
import { StoreBackedServer } from "./storeBackedServer";

// The boot-snapshot comparison rule, kept as a test. `fixtures/boot/boot-snapshot.json` is the
// hand-maintained record of fresh-boot defaults (see the fixture README). Here the client boots the
// way `loadData` does against the real server store (`storeBackedServer.ts`: the server normalizers
// materialize every section and collection, so what `installBootRecords` receives is what a fresh
// server holds), and the same shape (`rootSnapshot()`, the legacy flat settings with the three
// selection indexes, plus the characters) is compared by the rule:
//
// 1. every root field of the fixture outside `DROPPED_FIELDS` and the selection keys equals the
//    booted value, a forwarded field read through the layer (the model ids derived from the
//    selected model preset's slots and the profile fields from its main profile);
// 2. the selected prompt preset equals the fixture's effective root (the root working copy, not
//    the dormant `botPresets[0]` template payload) through `PRESET_ROOT_ALIASES` for the prompt
//    fields, the selected model preset for its toggle, and its main profile for the profile fields
//    (`modelId` against the root `aiModel`), apart from `name` and `image`; the slots have no root
//    of their own and are compared in (3);
// 3. `personas[0]` and `modelPresets[0]` ignoring `id`;
// 4. the translator and HypaV3 preset lists ignoring ids, with the first item selected;
// 5. every other collection deep-equal.
//
// The only value differences are the credential fields the server records leave absent while the
// write-only mirrors hold them blank (`mirrorFields` reads every credential field as `""` and
// creates each nested container with its leaf `""`): four `llmSecrets` fields and three `secrets`
// leaves. A field intentionally absent from the fixture that is still `undefined` is equal.
// Anything else is a regression.

const { server } = vi.hoisted(() => ({ server: { current: null as any } }));

vi.mock("../serverAuth", () => ({
    authFetch: (path: string, init?: RequestInit) => server.current.fetch(path, init),
}));
vi.mock("../../alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
// `installBootRecords` applies the stored language; the locale tables are not under test.
vi.mock("src/lang", () => ({ language: {}, changeLanguage: vi.fn() }));
vi.mock("../../process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());

const fixture: Record<string, any> = JSON.parse(
    readFileSync(path.resolve(__dirname, "fixtures/boot/boot-snapshot.json"), "utf8"),
);

/**
 * The fixture omits these four fields because the server record has no credential default, while
 * the write-only `llmSecrets` client mirror reads every credential field as `""`.
 */
const EMPTY_CREDENTIALS = ["claudeAPIKey", "mistralKey", "cohereAPIKey", "novellistAPI"];
/**
 * The `secrets` credential leaves the fresh server record leaves absent, as the write-only
 * `secrets` mirror holds them: a flat leaf `""`, a nested container with only its leaf `""`.
 */
const EMPTY_AUX_CREDENTIALS: Record<string, unknown> = {
    stabilityKey: "",
    falToken: "",
    googleSearchCredentials: { apiKey: "" },
};

/** The lists stored as records of their own (`ITEM_RECORD_FIELDS`). */
const ITEM_RECORD_LISTS = ["botPresets", "characters", "modules", "plugins", "pluginCustomStorage"];
/** The collections compared without their ids (random in the capture, or never captured). */
const SELECTABLE = ["personas", "modelPresets", "translatorPresets", "hypaV3Presets"];

const withoutId = (value: unknown) => {
    const { id, ...rest } = (value ?? {}) as Record<string, unknown>;
    return rest;
};
/** `value` with every `id` removed, at any depth: a translator preset's steps carry generated ids too. */
function withoutIds(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(withoutIds);
    }
    if (value && typeof value === "object") {
        return Object.fromEntries(
            Object.entries(value)
                .filter(([key]) => key !== "id")
                .map(([key, inner]) => [key, withoutIds(inner)]),
        );
    }
    return value;
}

/** Boots the client the way `loadData` does for the data: read, seed, the real `installBootRecords`. */
async function bootFresh() {
    vi.resetModules();
    server.current = await StoreBackedServer.create();
    const client = await import("../resourceClient");
    const sync = await import("../resourceSync.svelte");
    const bootstrap = await import("../../bootstrap");
    const snapshots = await import("../snapshots.svelte");
    const views = await import("../settingsViews.svelte");
    const characterStore = await import("../characterStore.svelte");
    const selection = await import("../selection.svelte");
    const records = await import("../records.svelte");
    selection.selectPreset("");
    selection.selectModelPreset("");
    const snapshot = await client.readKinds(Object.values(RESOURCE_KIND));
    sync.seedResources(snapshot);
    bootstrap.installBootRecords(snapshot);
    // The compared shape: the legacy flat settings, plus the characters (`rootSnapshot` has none).
    const root = snapshots.rootSnapshot();
    root.characters = JSON.parse(JSON.stringify(characterStore.characterList()));
    return {
        snapshot: root as Record<string, any>,
        selected: JSON.parse(JSON.stringify(views.currentPresetRecord())) as Record<string, unknown>,
        selectedModel: JSON.parse(JSON.stringify(views.currentModelPresetRecord())) as Record<string, unknown>,
        mainProfile: JSON.parse(
            JSON.stringify(
                views.settings.modelProfiles.find(
                    (profile) => profile.id === views.currentModelPresetRecord()?.mainSlot.profileId,
                ),
            ),
        ) as Record<string, unknown>,
        presetCount: views.settings.presets.length as number,
        modelPresetCount: views.settings.modelPresets.length as number,
        records,
        close: () => server.current.close(),
    };
}

beforeAll(() => warmMutationGraph(), 60_000);

it("seeds cached and mixed item baselines and keeps only revisions for external owners", async () => {
    vi.resetModules();
    const { loadBootSnapshot, itemKey } = await import("../bootCache");
    const sync = await import("../resourceSync.svelte");
    const hash = "a".repeat(22);
    const main = { id: "main", revision: "e:1:1" };
    const boot = await loadBootSnapshot({
        appVer: "v",
        report: vi.fn(),
        store: {
            load: async (): Promise<BootCacheContents> => ({
                meta: null,
                records: [
                    { kind: "characters", id: "c", revision: "e:2:1", text: '{ "chaId": "c" }' },
                    { kind: "modules", ...main, hashes: [hash, hash] },
                    { kind: "presets", ...main, hashes: [hash] },
                ],
                items: new Map([
                    [itemKey("modules", hash), '{ "id": "m" }'],
                    [itemKey("presets", hash), '{ "id": "p" }'],
                ]),
            }),
            clear: vi.fn(),
            write: vi.fn(),
        },
        readBoot: async ({ kinds }) => ({
            epoch: "e",
            format: BOOT_RESOURCE_FORMAT,
            chatSummaries: [],
            chatOrders: [],
            kinds: {
                ...Object.fromEntries(kinds.map((kind) => [kind, []])),
                characters: [
                    { id: "c", revision: "e:2:1", cached: true },
                    { id: "d", revision: "e:3:1", data: { chaId: "d" } },
                ],
                modules: [{ ...main, cached: true }],
                presets: [
                    { ...main, revision: "e:1:2", items: [{ hash }, { hash: "b".repeat(22), data: { id: "q" } }] },
                ],
                inlays: [{ ...main, data: {} }],
                pluginPermissions: [{ ...main, data: {} }],
            },
        }),
        readKinds: async () => {
            throw new Error("unexpected fallback");
        },
    });
    sync.seedResources(boot.snapshot, boot.recordTexts);
    // Whitespace distinguishes the captured cache text from a reserialization of its parsed value.
    for (const [kind, id, revision, text] of [
        ["characters", "c", "e:2:1", '{ "chaId": "c" }'],
        ["characters", "d", "e:3:1", '{"chaId":"d"}'],
        ["modules", "main", "e:1:1", '[{ "id": "m" },{ "id": "m" }]'],
        ["presets", "main", "e:1:2", '[{ "id": "p" },{"id":"q"}]'],
    ]) {
        expect(sync.heldRecordRevision(kind, id)).toBe(revision);
        expect(sync.heldRecordSnapshot(kind, id)).toEqual({ revision, text });
    }
    for (const kind of ["inlays", "pluginPermissions"]) {
        expect(sync.heldRecordRevision(kind, "main")).toBe(main.revision);
        expect(sync.heldRecordSnapshot(kind, "main")).toBeNull();
    }
    sync.seedResources({ epoch: "f", kinds: {} });
    expect(sync.heldRecordRevision("inlays", "main")).toBeNull();
});

describe("the boot snapshot of a fresh store against the fresh-boot fixture", () => {
    it("differs only in ids and the id selections", async () => {
        const booted = await bootFresh();
        try {
            const { snapshot, selected, selectedModel, mainProfile } = booted;
            expect(booted.presetCount).toBe(1);
            expect(booted.modelPresetCount).toBe(1);

            const skip = new Set<string>([
                ...DROPPED_FIELDS,
                ...SELECTION_KEYS,
                ...Object.values(COLLECTION_FIELDS),
                ...Object.values(COLLECTION_SELECTION_FIELDS),
                ...ITEM_RECORD_LISTS,
            ]);
            const unexpected: unknown[] = [];

            // (1) Every root field of the fixture, forwarded ones read through the layer.
            const absentNowUndefined: string[] = [];
            const absentNowEmptyCredential: string[] = [];
            for (const key of Object.keys(fixture)) {
                if (skip.has(key)) continue;
                if (!isDeepStrictEqual(fixture[key], snapshot[key])) {
                    unexpected.push({ rule: 1, key, before: fixture[key], after: snapshot[key] });
                }
            }
            for (const key of Object.keys(snapshot)) {
                if (Object.hasOwn(fixture, key) || skip.has(key)) continue;
                if (snapshot[key] === undefined) {
                    absentNowUndefined.push(key);
                } else if (EMPTY_CREDENTIALS.includes(key) && snapshot[key] === "") {
                    absentNowEmptyCredential.push(key);
                } else if (
                    Object.hasOwn(EMPTY_AUX_CREDENTIALS, key) &&
                    isDeepStrictEqual(snapshot[key], EMPTY_AUX_CREDENTIALS[key])
                ) {
                    absentNowEmptyCredential.push(key);
                } else {
                    unexpected.push({ rule: 1, key, before: "(absent)", after: snapshot[key] });
                }
            }
            // The former keep-on-switch fields are forwarded preset fields now: compared in (1) as
            // root fields, and present in the fresh boot with their owner's defaults.
            for (const field of ["seperateModels", "seperateModelsForAxModels"]) {
                expect(Object.hasOwn(fixture, field), field).toBe(true);
                expect(snapshot[field], field).not.toBeUndefined();
            }
            expect(snapshot.seperateParameters).not.toBeUndefined();

            // (2) The selected prompt preset, model preset, and main profile against the fixture's
            // effective root, through the aliases, each field read from its owner. The slots have no
            // root; they are compared with `modelPresets[0]` in (3).
            const rootOf: Record<string, string> = Object.fromEntries(
                Object.entries(PRESET_ROOT_ALIASES).map(([root, preset]) => [preset, root]),
            );
            expect(mainProfile).toBeTruthy();
            for (const field of PRESET_FIELDS) {
                if (field === "name" || field === "image") continue;
                if (
                    field === "mainSlot" ||
                    field === "subSlot" ||
                    field === "subFallbackSlot" ||
                    field === "auxSlots" ||
                    field === "auxFallbackSlots"
                )
                    continue;
                const rootKey = field === "modelId" ? "aiModel" : (rootOf[field] ?? field);
                const owner = presetFieldOwner(field);
                const record = owner === "model" ? selectedModel : owner === "profile" ? mainProfile : selected;
                if (isDeepStrictEqual(fixture[rootKey], record[field])) continue;
                unexpected.push({ rule: 2, field, rootBefore: fixture[rootKey], presetAfter: record[field] });
            }
            // The stored shapes are disjoint: the model preset holds no prompt or profile field or
            // image, the prompt preset no model or profile field.
            for (const field of [...MODEL_PRESET_FIELDS, ...MODEL_PROFILE_FIELDS]) {
                expect(Object.hasOwn(selected, field), field).toBe(false);
            }
            for (const field of MODEL_PROFILE_FIELDS) {
                expect(Object.hasOwn(selectedModel, field), field).toBe(false);
            }
            expect(Object.hasOwn(selectedModel, "image")).toBe(false);
            expect(Object.hasOwn(selectedModel, "temperature")).toBe(false);

            // (3) personas[0] and modelPresets[0] ignoring id.
            expect(snapshot.personas).toHaveLength(fixture.personas.length);
            expect(withoutId(snapshot.personas[0])).toEqual(withoutId(fixture.personas[0]));
            expect(snapshot.modelPresets).toHaveLength(1);
            expect(withoutId(snapshot.modelPresets[0])).toEqual(withoutId(fixture.modelPresets[0]));

            // (4) The translator and HypaV3 presets ignoring ids (a translator step's too); the
            // selection is the first item.
            for (const [list, selectionKey] of Object.entries(COLLECTION_SELECTION_FIELDS)) {
                expect(withoutIds(snapshot[list]), list).toEqual(withoutIds(fixture[list]));
                expect(
                    snapshot[list].map((entry: { id: unknown }) => entry.id),
                    list,
                ).toEqual(snapshot[list].map(() => expect.any(String)));
                expect(fixture[selectionKey], selectionKey).toBe(0);
                expect(snapshot[selectionKey], selectionKey).toBe(snapshot[list][0].id);
            }

            // (5) Every other collection (the one default model profile, whose id is fixed, among them),
            // and the lists stored as records of their own, deep-equal.
            for (const key of Object.values(COLLECTION_FIELDS)) {
                if (SELECTABLE.includes(key)) continue;
                expect(snapshot[key], key).toEqual(fixture[key]);
            }
            for (const key of ITEM_RECORD_LISTS) {
                if (key === "botPresets") continue;
                expect(snapshot[key], key).toEqual(fixture[key]);
            }

            expect(unexpected).toEqual([]);
            // The write-only mirrors' blank leaves for the credentials the server leaves absent.
            expect(absentNowEmptyCredential.sort()).toEqual(
                [...EMPTY_CREDENTIALS, ...Object.keys(EMPTY_AUX_CREDENTIALS)].sort(),
            );
            // Every declared section field is an accessor onto its record: the snapshot lists it,
            // `undefined` when the record lacks it. Each such field is one its record does not hold.
            const sectionOf = new Map<string, string>(
                Object.entries(SECTION_FIELDS).flatMap(([section, fields]) =>
                    (fields as readonly string[]).map((field) => [field, section] as [string, string]),
                ),
            );
            for (const key of absentNowUndefined.filter((key) => sectionOf.has(key))) {
                const record = JSON.parse(JSON.stringify(booted.records.recordData(sectionOf.get(key) as never)));
                expect(Object.hasOwn(record, key), key).toBe(false);
            }
            // These fresh-boot fields intentionally remain `undefined` (and therefore absent in JSON).
            // The profile's `credentialId` is not forwarded to root, and `proxyCredentialId` is dropped.
            expect(absentNowUndefined.filter((key) => !sectionOf.has(key)).sort()).toEqual([
                "assumedCacheMinutes",
                "cacheReadPricePerMillion",
                "cacheWritePricePerMillion",
                "dynamicCompaction",
                "inputPricePerMillion",
                "koboldURL",
                "localStopStrings",
                "outputPricePerMillion",
                "promptPreprocess",
                "promptTemplate",
                "proxyRequestModel",
            ]);
        } finally {
            booted.close();
        }
    });
});
