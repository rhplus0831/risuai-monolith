// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";

// The plugin `setDatabase` host setter over the settings records. A forwarded key of
// `allowedDbKeys` (`temperature`, `maxContext`, ...) lands in the preset this client has selected.
// When the object also carries `plugins`, the install prompt is awaited before anything is
// assigned, and every field lands in the presets selected when the call started, whatever the
// user selects while the prompt is open. The plugin holds a current `dbWrite` grant, so the setter
// writes without asking for it.

const captured = vi.hoisted(() => ({
    api: null as null | Record<string, any>,
    confirm: [] as ((v: boolean) => void)[],
}));

vi.mock("./factory", () => ({
    SandboxHost: class {
        constructor(api: Record<string, any>) {
            captured.api = api;
        }
        run() {}
    },
}));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: vi.fn(() => new Promise<boolean>((resolve) => captured.confirm.push(resolve))),
    }),
);
vi.mock("src/ts/process/modules", () => ({
    moduleUpdate: vi.fn(),
    getModules: vi.fn(() => []),
    getModuleLorebooks: vi.fn(() => []),
    getModuleAssets: vi.fn(() => []),
}));
vi.mock("src/ts/parser/parser.svelte", () => ({
    risuChatParser: vi.fn((text: string) => text),
    hasher: vi.fn(async () => "host-setter-script"),
}));
vi.mock("src/ts/process/index.svelte", () => ({
    sendChat: vi.fn(),
}));

import { llmSecretState, setMaskedSecrets } from "src/ts/storage/llmSecrets.svelte";
import { maskSecrets } from "../../../../shared/llmSecrets.ts";
import { changeToModelPreset, changeToPreset, removeModelPreset } from "src/ts/storage/presets.svelte";
import { selection, selectModelPreset, selectPersona, selectPreset } from "src/ts/storage/selection.svelte";
import { activeMainProfile, activePreset, settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { normalizeModelPreset, normalizeModelProfile } from "../../../../shared/presets.ts";
import { assembleChats, seedChats } from "src/ts/storage/chatStore.svelte";
import { MutationTargetGoneError } from "src/ts/storage/mutationValidation";
import * as resourceClient from "src/ts/storage/resourceClient";
import * as records from "src/ts/storage/records.svelte";
import * as characterOrder from "src/ts/storage/characterOrder";
import { executePluginV3 } from "./v3.svelte";
import { characterList } from "src/ts/storage/characterStore.svelte";
import { seedPluginPermissions } from "./permissionStore";

/** Seeds the permission record with a current `dbWrite` grant, plus `extra` grants. */
const seedGrants = (extra: { grants?: Record<string, true>; lastGrantTime?: Record<string, number> } = {}) =>
    seedPluginPermissions({
        id: "main",
        revision: "00000000-0000-4000-8000-000000000000:1:1",
        data: {
            grants: { "host-setter-script_dbWrite": true, ...extra.grants },
            lastGrantTime: {
                "host-setter-test_dbWrite_lastGrantTime": Number.MAX_SAFE_INTEGER,
                ...extra.lastGrantTime,
            },
        },
    });

const preset = (id: string) => settings.presets.find((entry: { id: string }) => entry.id === id) as any;
/** The main profile of the model preset `id`: `m-a` or `m-b`. */
const mainProfile = (id: string) =>
    settings.modelProfiles.find((entry: { id: string }) => entry.id === `m-${id}`) as any;

beforeEach(async () => {
    sessionStorage.clear();
    localStorage.clear();
    selectPreset("");
    selectModelPreset("");
    // The write-only `llmSecrets` state: an empty masked record and no queued credential write.
    llmSecretState.queue.splice(0);
    setMaskedSecrets(maskSecrets({}, "llmSecrets"));
    captured.confirm.length = 0;
    seedGrants();
    // The records installed as the app installs them (there is no whole-database aggregate).
    installFlatDatabase({
        characters: [],
        plugins: [],
        botPresets: [
            { id: "a", name: "A", temperature: 80 },
            { id: "b", name: "B", temperature: 50 },
        ],
        modelPresets: [
            normalizeModelPreset({ name: "A", mainSlot: { profileId: "m-a" } }, { id: "a" }),
            normalizeModelPreset({ name: "B", mainSlot: { profileId: "m-b" } }, { id: "b" }),
        ],
        modelProfiles: [
            normalizeModelProfile({ id: "m-a", name: "A", maxContext: 4000 }),
            normalizeModelProfile({ id: "m-b", name: "B", maxContext: 5000 }),
        ],
    });
    if (!captured.api) {
        await executePluginV3({ name: "host-setter-test", script: "", version: "3.0" } as any);
    }
    expect(captured.api?.setDatabase).toBeTypeOf("function");
});

describe("the plugin setDatabase host setter", () => {
    it.each([true, false])(
        "preserves compatible configured script arguments when replacement includes realArg=%s",
        async (includeValues) => {
            settings.plugins = [
                {
                    name: "configured",
                    version: "3.0",
                    script: "old",
                    arguments: {
                        text: "string",
                        count: "int",
                        choice: ["a", "b"],
                        changed: "string",
                        removedChoice: ["a", "b"],
                    },
                    realArg: { text: "saved", count: 7, choice: "b", changed: "old string", removedChoice: "a" },
                },
            ] as any;
            const incoming = {
                name: "configured",
                version: "3.0",
                script: "replacement",
                arguments: {
                    text: "string",
                    count: "int",
                    choice: ["b", "c"],
                    changed: "int",
                    removedChoice: ["b", "c"],
                },
                ...(includeValues
                    ? { realArg: { text: "default", count: 0, choice: "c", changed: 3, removedChoice: "c" } }
                    : {}),
            };
            const { alertConfirm } = await import("src/ts/alert");
            vi.mocked(alertConfirm).mockResolvedValueOnce(true);
            await captured.api!.setDatabase({ plugins: [incoming] });
            expect(settings.plugins.find((plugin) => plugin.name === "configured")!.realArg).toEqual({
                text: "saved",
                count: 7,
                choice: "b",
                ...(includeValues ? { changed: 3, removedChoice: "c" } : {}),
            });
        },
    );

    it("appends 300 characters with 300 list visits, no record scans and one order repair", async () => {
        const incoming = Array.from({ length: 300 }, (_, i) => ({
            chaId: `bulk-${i}`,
            name: `Character ${i}`,
            type: "character",
        }));
        const list = characterList();
        const raw = records.characterData();
        let indexVisits = 0;
        let recordScanVisits = 0;
        const counted = new Proxy(list, {
            get(target, key, receiver) {
                if (typeof key === "string" && /^(0|[1-9]\d*)$/.test(key)) indexVisits++;
                return Reflect.get(target, key, receiver);
            },
        });
        const tracked = records.trackedCharacters;
        // Observe the real list at the insertion boundary, including the order repair's walk.
        const listSpy = vi.spyOn(records, "trackedCharacters").mockImplementation(<T>() => {
            const current = tracked<T>();
            return current === list ? (counted as T) : current;
        });
        // The records' uniqueness check and chat adoption must not search the growing raw list.
        const scans = (["some", "find", "findIndex"] as const).map((method) => {
            const original = Array.prototype[method];
            return vi.spyOn(Array.prototype, method).mockImplementation(function (predicate, thisArg) {
                const counted = this === raw;
                return original.call(this, (value, index, array) => {
                    if (counted) recordScanVisits++;
                    return predicate.call(thisArg, value, index, array);
                });
            });
        });
        const repair = vi.spyOn(characterOrder, "checkCharOrder");
        try {
            await captured.api!.setDatabase({ characters: incoming });
            expect(indexVisits).toBe(300);
            expect(recordScanVisits).toBe(0);
            expect(repair).toHaveBeenCalledTimes(1);
        } finally {
            listSpy.mockRestore();
            for (const scan of scans) scan.mockRestore();
            repair.mockRestore();
        }
        expect(characterList().map(({ chaId, name }) => ({ chaId, name }))).toEqual(
            incoming.map(({ chaId, name }) => ({ chaId, name })),
        );
        expect(settings.characterOrder).toEqual(incoming.map(({ chaId }) => chaId));
    });

    it("round-trips 1,000 existing characters with a linear number of list lookup visits", async () => {
        const characters = Array.from({ length: 1_000 }, (_, i) => ({
            chaId: `character-${i}`,
            name: `Character ${i}`,
            type: "character",
        }));
        installFlatDatabase({ characters });
        seedGrants({
            grants: { "host-setter-script_db": true },
            lastGrantTime: { "host-setter-test_db_lastGrantTime": Number.MAX_SAFE_INTEGER },
        });
        const snapshot = await captured.api!.getDatabase(["characters"], { chats: "summaries" });
        const incoming = snapshot.characters
            .reverse()
            .map((entry: any) => ({ ...entry, name: `Updated ${entry.chaId}` }));
        const list = characterList();
        const findIndex = Array.prototype.findIndex;
        let lookupVisits = 0;
        const spy = vi.spyOn(Array.prototype, "findIndex").mockImplementation(function (predicate, thisArg) {
            const counted = this === list;
            return findIndex.call(this, (value, index, array) => {
                if (counted) lookupVisits += 1;
                return predicate.call(thisArg, value, index, array);
            });
        });
        try {
            await captured.api!.setDatabase({ characters: incoming });
        } finally {
            spy.mockRestore();
        }

        expect(characterList().map((entry) => [entry.chaId, entry.name])).toEqual(
            characters.map((entry) => [entry.chaId, `Updated ${entry.chaId}`]),
        );
        // Allow several linear passes, while rejecting a list search for every incoming character.
        expect(lookupVisits).toBeLessThanOrEqual(characters.length * 10);
    });

    it("lands a forwarded key in the selected preset of its owner and leaves the others alone", async () => {
        // `temperature` is the prompt preset's, `maxContext` the model preset's main profile's.
        await captured.api!.setDatabase({ temperature: 91, maxContext: 9100 });
        expect(preset("a")).toMatchObject({ temperature: 91 });
        expect(preset("b")).toMatchObject({ temperature: 50 });
        expect(mainProfile("a")).toMatchObject({ maxContext: 9100 });
        expect(mainProfile("b")).toMatchObject({ maxContext: 5000 });
        expect(activePreset.temperature).toBe(91);
        expect(activeMainProfile.maxContext).toBe(9100);

        changeToPreset("b");
        await captured.api!.setDatabase({ temperature: 92, maxContext: 9200 });
        expect(preset("b").temperature).toBe(92);
        expect(preset("a").temperature).toBe(91);
        // The model preset selection did not move with the prompt preset's.
        expect(mainProfile("a").maxContext).toBe(9200);
        expect(mainProfile("b").maxContext).toBe(5000);
        changeToModelPreset("b");
        await captured.api!.setDatabase({ maxContext: 9300 });
        expect(mainProfile("b").maxContext).toBe(9300);
        expect(mainProfile("a").maxContext).toBe(9200);
    });

    it("awaits the plugin install prompt before assigning anything, and every field lands in the presets selected at the call", async () => {
        const pending = captured.api!.setDatabase({
            temperature: 91,
            plugins: [{ name: "installed-via-plugin", script: "", version: "3.0" }],
            maxContext: 9100,
        });
        // The prompt is open: nothing has been assigned, whatever the key order.
        await vi.waitFor(() => expect(captured.confirm).toHaveLength(1));
        expect(preset("a")).toMatchObject({ temperature: 80 });
        expect(mainProfile("a")).toMatchObject({ maxContext: 4000 });

        // The user switches both presets while the prompt is open, then accepts.
        changeToPreset("b");
        changeToModelPreset("b");
        captured.confirm[0](true);
        await pending;

        expect(preset("a")).toMatchObject({ temperature: 91 });
        expect(preset("b")).toMatchObject({ temperature: 50 });
        expect(mainProfile("a")).toMatchObject({ maxContext: 9100 });
        expect(mainProfile("b")).toMatchObject({ maxContext: 5000 });
        expect(settings.plugins.map((plugin: { name: string }) => plugin.name)).toEqual(["installed-via-plugin"]);
    });

    it("refuses the whole call when the selected model preset is deleted during plugin consent", async () => {
        const theme = settings.ui.theme;
        const presets = JSON.parse(JSON.stringify(settings.presets));
        const survivingModels = JSON.parse(JSON.stringify(settings.modelPresets.filter((entry) => entry.id === "b")));
        const profiles = JSON.parse(JSON.stringify(settings.modelProfiles));
        const pending = captured.api!.setDatabase({
            theme: "from-plugin",
            plugins: [{ name: "installed-via-plugin", script: "", version: "3.0" }],
            temperature: 91,
            maxContext: 9100,
        });
        const rejected = expect(pending).rejects.toBeInstanceOf(MutationTargetGoneError);
        await vi.waitFor(() => expect(captured.confirm).toHaveLength(1));

        expect(removeModelPreset("a")).toBe(true);
        expect(selection.modelPresetId).toBe("b");
        captured.confirm[0](true);
        await rejected;

        expect(settings.presets).toEqual(presets);
        expect(settings.modelPresets).toEqual(survivingModels);
        expect(settings.modelProfiles).toEqual(profiles);
        expect(settings.ui.theme).toBe(theme);
        expect(settings.plugins).toEqual([]);
    });

    it("accepts a call without preset fields when the selected model preset is deleted during plugin consent", async () => {
        const plugin = { name: "installed-via-plugin", script: "", version: "3.0" };
        const pending = captured.api!.setDatabase({ theme: "from-plugin", plugins: [plugin] });
        await vi.waitFor(() => expect(captured.confirm).toHaveLength(1));

        expect(removeModelPreset("a")).toBe(true);
        expect(selection.modelPresetId).toBe("b");
        captured.confirm[0](true);
        await expect(pending).resolves.toBeUndefined();

        expect(settings.ui.theme).toBe("from-plugin");
        expect(settings.plugins).toEqual([plugin]);
    });

    it("keeps the installed completion settings at confirmed replacement, ignoring the plugin's supplied values", async () => {
        settings.plugins = [
            {
                name: "replace-me",
                script: "old",
                version: "3.0",
                arguments: {},
                realArg: {},
                customLink: [],
                argMeta: {},
                completionWait: false,
                completionQuietSeconds: 7,
            },
        ];
        let prompted!: () => void;
        const prompt = new Promise<void>((resolve) => {
            prompted = resolve;
        });
        const { alertConfirm } = await import("src/ts/alert");
        vi.mocked(alertConfirm).mockImplementationOnce(
            () =>
                new Promise<boolean>((resolve) => {
                    captured.confirm.push(resolve);
                    prompted();
                }),
        );
        const pending = captured.api!.setDatabase({
            plugins: [
                {
                    name: "replace-me",
                    script: "new",
                    version: "3.0",
                    completionWait: false,
                    completionQuietSeconds: 60,
                },
            ],
        });
        await prompt;
        settings.plugins[0].completionWait = true;
        settings.plugins[0].completionQuietSeconds = 13;
        captured.confirm[0](true);
        await pending;

        expect(settings.plugins).toEqual([
            {
                name: "replace-me",
                script: "new",
                version: "3.0",
                completionWait: true,
                completionQuietSeconds: 13,
            },
        ]);
    });

    it("cannot grant legacy unsafe writes to itself or an install and preserves host flags on updates", async () => {
        const plugin = (name: string) => ({ name, script: "old", version: "3.0" });
        settings.plugins = [
            plugin("host-setter-test"),
            { ...plugin("host-approved"), allowLegacyUnsafeWrites: true },
        ] as any;
        const { alertConfirm } = await import("src/ts/alert");
        vi.mocked(alertConfirm).mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(true);
        await captured.api!.setDatabase({
            plugins: [
                { ...plugin("host-setter-test"), script: "new", allowLegacyUnsafeWrites: true },
                { ...plugin("new-plugin"), allowLegacyUnsafeWrites: true },
                { ...plugin("host-approved"), script: "new", allowLegacyUnsafeWrites: false },
            ],
        });
        expect(settings.plugins.find(({ name }) => name === "host-setter-test")).toMatchObject({ script: "new" });
        expect(settings.plugins.find(({ name }) => name === "new-plugin")).toMatchObject({ script: "old" });
        expect(settings.plugins.find(({ name }) => name === "host-setter-test")).not.toHaveProperty(
            "allowLegacyUnsafeWrites",
        );
        expect(settings.plugins.find(({ name }) => name === "new-plugin")).not.toHaveProperty(
            "allowLegacyUnsafeWrites",
        );
        expect(settings.plugins.find(({ name }) => name === "host-approved")).toMatchObject({
            script: "new",
            allowLegacyUnsafeWrites: true,
        });
    });

    it("setDatabaseLite ignores a plugin list while applying ordinary settings", async () => {
        await captured.api!.setDatabaseLite({
            plugins: [{ name: "ignored-by-lite", script: "", version: "3.0" }],
            theme: "from-lite",
        });

        expect(settings.ui.theme).toBe("from-lite");
        expect(settings.plugins).toEqual([]);
        expect(captured.confirm).toEqual([]);
    });

    it("setDatabaseLite writes to the presets selected at call start after chat loading and a selection change", async () => {
        vi.useFakeTimers();
        const chat = { id: "chat", name: "Chat", message: [], note: "", localLore: [], fmIndex: -1 };
        const character = { chaId: "loading", name: "Loading", type: "character" };
        const revision = "00000000-0000-4000-8000-000000000000:1:1";
        const summaries = [{ characterId: "loading", id: chat.id, revision, name: chat.name, fmIndex: -1 }];
        const orders = [{ characterId: "loading", revision, ids: [chat.id] }];
        let signalRead!: () => void;
        let resumeRead!: () => void;
        const entered = new Promise<void>((resolve) => (signalRead = resolve));
        const release = new Promise<void>((resolve) => (resumeRead = resolve));
        const read = vi.spyOn(resourceClient, "readRefs").mockImplementation(async () => {
            signalRead();
            await release;
            return {
                epoch: "",
                items: [],
                chats: [{ characterId: "loading", id: chat.id, revision, trashedAt: null, data: chat }],
            };
        });
        let pending: Promise<void> | undefined;
        try {
            installFlatDatabase({
                characters: [character],
                botPresets: [
                    { id: "a", name: "A", temperature: 80 },
                    { id: "b", name: "B", temperature: 50 },
                ],
                modelPresets: [
                    normalizeModelPreset({ mainSlot: { profileId: "m-a" } }, { id: "a" }),
                    normalizeModelPreset({ mainSlot: { profileId: "m-b" } }, { id: "b" }),
                ],
                modelProfiles: [
                    normalizeModelProfile({ id: "m-a", maxContext: 4000 }),
                    normalizeModelProfile({ id: "m-b", maxContext: 5000 }),
                ],
            });
            assembleChats([character], summaries, orders);
            seedChats(summaries, orders);
            seedGrants({
                grants: { "host-setter-script_db": true },
                lastGrantTime: { "host-setter-test_db_lastGrantTime": Number.MAX_SAFE_INTEGER },
            });
            const readCharacter = (await captured.api!.getDatabase(["characters"], { chats: "summaries" }))
                .characters[0];
            pending = captured.api!.setDatabaseLite({
                characters: [{ ...readCharacter, name: "Updated", chats: [chat] }],
                temperature: 91,
                maxContext: 9100,
            });
            await entered;
            expect(preset("a").temperature).toBe(80);
            expect(mainProfile("a").maxContext).toBe(4000);
            changeToPreset("b");
            changeToModelPreset("b");
            resumeRead();
            await pending;

            expect(preset("a").temperature).toBe(91);
            expect(preset("b").temperature).toBe(50);
            expect(mainProfile("a").maxContext).toBe(9100);
            expect(mainProfile("b").maxContext).toBe(5000);
            expect(characterList()[0].name).toBe("Updated");
        } finally {
            resumeRead();
            if (pending) await Promise.allSettled([pending]);
            read.mockRestore();
            assembleChats([], [], []);
            vi.useRealTimers();
        }
    });

    it("refuses settings and collections changed while waiting for dbWrite consent while applying unchanged keys", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const savedApi = captured.api;
        try {
            // Execute a fresh ungranted plugin instance so refuseDbWrite prompts and awaits consent.
            seedPluginPermissions({
                id: "main",
                revision: "00000000-0000-4000-8000-000000000000:1:2",
                data: { grants: {}, lastGrantTime: {} },
            });
            await executePluginV3({ name: "host-setter-consent", script: "", version: "3.0" } as any);
            const consentApi = captured.api!;
            installFlatDatabase({
                personas: [
                    { id: "p1", name: "One", icon: "", note: "", personaPrompt: "" },
                    { id: "p2", name: "Two", icon: "", note: "", personaPrompt: "" },
                ],
                modules: [{ id: "m1", name: "Initial" }],
                lineHeight: 100,
            });
            selectPersona("p1");
            let prompted!: () => void;
            const prompt = new Promise<void>((resolve) => (prompted = resolve));
            const { alertConfirm } = await import("src/ts/alert");
            vi.mocked(alertConfirm).mockImplementationOnce(
                () =>
                    new Promise<boolean>((resolve) => {
                        captured.confirm.push(resolve);
                        prompted();
                    }),
            );

            const pending = consentApi.setDatabaseLite(
                {
                    modules: [{ id: "m1", name: "Plugin stale module" }],
                    selectedPersona: 1,
                    lineHeight: 145,
                },
                {},
            );
            await prompt;

            // Concurrent edits land in the mirror before the user clicks Allow.
            const { setModules, setPersonas } = await import("src/ts/storage/collectionStore.svelte");
            setModules([{ id: "m1", name: "Concurrent module" }]);
            setPersonas([
                { id: "p1", name: "One", icon: "", note: "", personaPrompt: "" },
                { id: "p2", name: "Concurrent Two", icon: "", note: "", personaPrompt: "" },
                { id: "p3", name: "Three", icon: "", note: "", personaPrompt: "" },
            ]);

            captured.confirm[0](true);
            const result = await pending;

            expect(result).toEqual({ applied: true, conflicts: ["modules", "selectedPersona"] });
            expect(settings.modules).toEqual([{ id: "m1", name: "Concurrent module" }]);
            expect(selection.personaId).toBe("p1");
            expect(settings.ui.lineHeight).toBe(145);
        } finally {
            captured.api = savedApi;
            warn.mockRestore();
        }
    });

    it("refuses a confirmed plugin replacement in setDatabase when the installed plugin changed during confirmation", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        try {
            const plugin = (script: string) => ({
                name: "replace-guard",
                script,
                version: "3.0",
                arguments: {},
                realArg: {},
                customLink: [],
                argMeta: {},
            });
            settings.plugins = [plugin("old")] as any;
            let prompted!: () => void;
            const prompt = new Promise<void>((resolve) => (prompted = resolve));
            const { alertConfirm } = await import("src/ts/alert");
            vi.mocked(alertConfirm).mockImplementationOnce(
                () =>
                    new Promise<boolean>((resolve) => {
                        captured.confirm.push(resolve);
                        prompted();
                    }),
            );

            const pending = captured.api!.setDatabase({ plugins: [plugin("from-caller")], lineHeight: 130 }, {});
            await prompt;
            // Concurrent replacement lands before the confirmation resolves.
            settings.plugins = [plugin("concurrent-newer")] as any;
            captured.confirm[0](true);
            const result = await pending;

            expect(settings.plugins).toEqual([plugin("concurrent-newer")]);
            expect(settings.ui.lineHeight).toBe(130);
            expect(result).toEqual({ applied: true, conflicts: [] });

            // Also verify applyPluginKey catches a plugin change occurring after confirmInstalls while chats load.
            const chat = { id: "chat", name: "Chat", message: [], note: "", localLore: [], fmIndex: -1 };
            const character = { chaId: "c-load", name: "Loading", type: "character" };
            const revision = "00000000-0000-4000-8000-000000000000:1:1";
            installFlatDatabase({
                characters: [character],
                plugins: [plugin("old")],
            });
            assembleChats(
                [character],
                [{ characterId: "c-load", id: "chat", revision, name: "Chat", fmIndex: -1 }],
                [{ characterId: "c-load", revision, ids: ["chat"] }],
            );
            seedChats(
                [{ characterId: "c-load", id: "chat", revision }],
                [{ characterId: "c-load", revision, ids: ["chat"] }],
            );
            let readStarted!: () => void;
            let finishRead!: () => void;
            const started = new Promise<void>((resolve) => (readStarted = resolve));
            const releaseRead = new Promise<void>((resolve) => (finishRead = resolve));
            const read = vi.spyOn(resourceClient, "readRefs").mockImplementationOnce(async () => {
                readStarted();
                await releaseRead;
                return {
                    epoch: "",
                    items: [],
                    chats: [{ characterId: "c-load", id: "chat", revision, trashedAt: null, data: chat }],
                };
            });
            vi.mocked(alertConfirm).mockResolvedValueOnce(true);
            try {
                const readChar = (await captured.api!.getDatabase(["characters"], { chats: "summaries" }))
                    .characters[0];
                const pendingWithChat = captured.api!.setDatabase(
                    {
                        characters: [{ ...readChar, chats: [chat] }],
                        plugins: [plugin("from-caller")],
                        lineHeight: 140,
                    },
                    {},
                );
                await started;
                settings.plugins = [plugin("changed-during-chat-load")] as any;
                finishRead();
                const chatResult = await pendingWithChat;
                expect(settings.plugins).toEqual([plugin("changed-during-chat-load")]);
                expect(settings.ui.lineHeight).toBe(140);
                expect(chatResult?.applied).toBe(true);
                expect(chatResult?.conflicts).toContain("plugins");
            } finally {
                finishRead?.();
                read.mockRestore();
                assembleChats([], [], []);
            }
        } finally {
            warn.mockRestore();
        }
    });
});
