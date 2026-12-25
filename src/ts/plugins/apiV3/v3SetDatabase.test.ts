// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { deferred } from "src/ts/storage/tests/fakeResourceServer";
import { unloadGuestsAfterEach } from "./tests/capturedSandbox";

// The plugin `setDatabase` host setter over the settings records. A forwarded key of
// `allowedDbKeys` (`temperature`, `maxContext`, ...) lands in the preset this client has selected.
// When the object also carries `plugins`, the install prompt is awaited before anything is
// assigned, and every field lands in the presets selected when the call started, whatever the
// user selects while the prompt is open. The fixture grants the plugin both reads and writes
// so only the installation confirmation waits for an answer.

const captured = vi.hoisted(() => ({
    api: null as null | Record<string, any>,
    confirm: vi.fn<() => Promise<boolean>>(async () => {
        throw new Error("Unexpected plugin confirmation");
    }),
}));

vi.mock("./factory", async () => (await import("./tests/capturedSandbox")).createCapturedSandbox(captured));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: captured.confirm,
    }),
);
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("src/ts/parser/parser.svelte", () => ({
    risuChatParser: vi.fn((text: string) => text),
    hasher: vi.fn(async () => "host-setter-script"),
}));
vi.mock("src/ts/process/index.svelte", () => ({
    sendChat: vi.fn(),
}));

import { llmSecretState, setMaskedSecrets } from "src/ts/storage/llmSecrets.svelte";
import { maskSecrets } from "../../../../shared/llmSecrets.ts";
import { changeToPreset, removeModelPreset } from "src/ts/storage/presets.svelte";
import {
    selectCharacter,
    selection,
    selectModelPreset,
    selectPersona,
    selectPreset,
} from "src/ts/storage/selection.svelte";
import { activeMainProfile, activePreset, settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { normalizeModelPreset, normalizeModelProfile } from "../../../../shared/presets.ts";
import { assembleChats, seedChats } from "src/ts/storage/chatStore.svelte";
import {
    addModule,
    addPersona,
    removeModule,
    removePersona,
    setCharacterOrder,
    setModuleEnabled,
    updateModule,
    updateSettings,
} from "src/ts/storage/collectionStore.svelte";
import { MutationTargetGoneError } from "src/ts/storage/mutationValidation";
import * as resourceClient from "src/ts/storage/resourceClient";
import { loadV3Plugins, executePluginV3 } from "./v3.svelte";
import { addCharacter, characterList } from "src/ts/storage/characterStore.svelte";
import { seedPluginPermissions } from "./permissionStore";

unloadGuestsAfterEach(loadV3Plugins);

function holdConfirmation() {
    const shown = deferred();
    const answer = deferred<boolean>();
    captured.confirm.mockImplementationOnce(() => {
        shown.resolve();
        return answer.promise;
    });
    return {
        async waitFor(write: Promise<unknown>) {
            onTestFinished(async () => {
                answer.resolve(false);
                await Promise.allSettled([write]);
            });
            await Promise.race([shown.promise, write]);
            expect(captured.confirm).toHaveBeenCalledTimes(1);
        },
        accept: () => answer.resolve(true),
    };
}

const seedGrants = () =>
    seedPluginPermissions({
        id: "main",
        revision: "00000000-0000-4000-8000-000000000000:1:1",
        data: {
            grants: { "host-setter-script_dbWrite": true, "host-setter-script_db": true },
            lastGrantTime: {
                "host-setter-test_dbWrite_lastGrantTime": Number.MAX_SAFE_INTEGER,
                "host-setter-test_db_lastGrantTime": Number.MAX_SAFE_INTEGER,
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
    captured.confirm.mockReset();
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
    captured.api = null;
    await executePluginV3({ name: "host-setter-test", script: "", version: "3.0" } as any);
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
            captured.confirm.mockResolvedValueOnce(true);
            await captured.api!.setDatabase({ plugins: [incoming] });
            expect(settings.plugins.find((plugin) => plugin.name === "configured")!.realArg).toEqual({
                text: "saved",
                count: 7,
                choice: "b",
                ...(includeValues ? { changed: 3, removedChoice: "c" } : {}),
            });
        },
    );

    // The installed records keep these getters. They count identity reads through the raw and
    // tracked lists equally, including ordinary loops, without replacing any array methods.
    function installCountedCharacters(count: number, type: "group" | "character") {
        let reads = 0;
        const characters = Array.from({ length: count }, (_, i) => ({
            get chaId() {
                reads++;
                return `${type}-${i}`;
            },
            name: `Character ${i}`,
            type,
        }));
        installFlatDatabase({ characters });
        return {
            characters,
            async write(incoming: unknown[]) {
                const before = reads;
                await captured.api!.setDatabase({ characters: incoming });
                const visits = reads - before;
                expect(visits).toBeGreaterThan(0);
                // Raw and wrapped reads together currently cost at most 50 per row. Leave room
                // for additional linear passes while catching a full search per incoming row.
                expect(visits).toBeLessThanOrEqual(128 * count);
            },
        };
    }

    it("appends 300 characters in order without rescanning the existing records for every addition", async () => {
        // Archived groups stay in the list but are omitted from plugin reads and automatic order repair.
        const { characters, write } = installCountedCharacters(300, "group");
        const incoming = Array.from({ length: 300 }, (_, i) => ({
            chaId: `bulk-${i}`,
            name: `New character ${i}`,
            type: "character",
        }));
        await write(incoming);
        expect(characterList().map(({ chaId, name }) => ({ chaId, name }))).toEqual(
            [...characters, ...incoming].map(({ chaId, name }) => ({ chaId, name })),
        );
        expect(settings.characterOrder).toEqual(incoming.map(({ chaId }) => chaId));
    });

    it("round-trips 1,000 existing characters with a linear number of list lookup visits", async () => {
        const { characters, write } = installCountedCharacters(1_000, "character");
        const snapshot = await captured.api!.getDatabase(["characters"], { chats: "summaries" });
        const incoming = snapshot.characters
            .reverse()
            .map((entry: any) => ({ ...entry, name: `Updated ${entry.chaId}` }));
        await write(incoming);
        expect(characterList().map((entry) => [entry.chaId, entry.name])).toEqual(
            characters.map((entry) => [entry.chaId, `Updated ${entry.chaId}`]),
        );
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
        selectModelPreset("b");
        await captured.api!.setDatabase({ maxContext: 9300 });
        expect(mainProfile("b").maxContext).toBe(9300);
        expect(mainProfile("a").maxContext).toBe(9200);
    });

    it("awaits the plugin install prompt before assigning anything, and every field lands in the presets selected at the call", async () => {
        const prompt = holdConfirmation();
        const pending = captured.api!.setDatabase({
            temperature: 91,
            plugins: [{ name: "installed-via-plugin", script: "", version: "3.0" }],
            maxContext: 9100,
        });
        // The prompt is open: nothing has been assigned, whatever the key order.
        await prompt.waitFor(pending);
        expect(preset("a")).toMatchObject({ temperature: 80 });
        expect(mainProfile("a")).toMatchObject({ maxContext: 4000 });

        // The user switches both presets while the prompt is open, then accepts.
        changeToPreset("b");
        selectModelPreset("b");
        prompt.accept();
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
        const prompt = holdConfirmation();
        const pending = captured.api!.setDatabase({
            theme: "from-plugin",
            plugins: [{ name: "installed-via-plugin", script: "", version: "3.0" }],
            temperature: 91,
            maxContext: 9100,
        });
        await prompt.waitFor(pending);

        expect(removeModelPreset("a")).toBe(true);
        expect(selection.modelPresetId).toBe("b");
        prompt.accept();
        await expect(pending).rejects.toBeInstanceOf(MutationTargetGoneError);

        expect(settings.presets).toEqual(presets);
        expect(settings.modelPresets).toEqual(survivingModels);
        expect(settings.modelProfiles).toEqual(profiles);
        expect(settings.ui.theme).toBe(theme);
        expect(settings.plugins).toEqual([]);
    });

    it("accepts a call without preset fields when the selected model preset is deleted during plugin consent", async () => {
        const plugin = { name: "installed-via-plugin", script: "", version: "3.0" };
        const prompt = holdConfirmation();
        const pending = captured.api!.setDatabase({ theme: "from-plugin", plugins: [plugin] });
        await prompt.waitFor(pending);

        expect(removeModelPreset("a")).toBe(true);
        expect(selection.modelPresetId).toBe("b");
        prompt.accept();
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
        const prompt = holdConfirmation();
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
        await prompt.waitFor(pending);
        settings.plugins[0].completionWait = true;
        settings.plugins[0].completionQuietSeconds = 13;
        prompt.accept();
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
        captured.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(true);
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
        expect(captured.confirm).not.toHaveBeenCalled();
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
            selectModelPreset("b");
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
            const prompt = holdConfirmation();
            const pending = consentApi.setDatabaseLite(
                {
                    modules: [{ id: "m1", name: "Plugin stale module" }],
                    selectedPersona: 1,
                    lineHeight: 145,
                },
                {},
            );
            await prompt.waitFor(pending);

            // Concurrent edits land in the mirror before the user clicks Allow.
            const { setModules, setPersonas } = await import("src/ts/storage/collectionStore.svelte");
            setModules([{ id: "m1", name: "Concurrent module" }]);
            setPersonas([
                { id: "p1", name: "One", icon: "", note: "", personaPrompt: "" },
                { id: "p2", name: "Concurrent Two", icon: "", note: "", personaPrompt: "" },
                { id: "p3", name: "Three", icon: "", note: "", personaPrompt: "" },
            ]);

            prompt.accept();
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
            const prompt = holdConfirmation();
            const pending = captured.api!.setDatabase({ plugins: [plugin("from-caller")], lineHeight: 130 }, {});
            await prompt.waitFor(pending);
            // Concurrent replacement lands before the confirmation resolves.
            settings.plugins = [plugin("concurrent-newer")] as any;
            prompt.accept();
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
            captured.confirm.mockResolvedValueOnce(true);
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

describe("a plugin's save of data it read earlier", () => {
    const persona = (id: string, personaPrompt = "") => ({ id, name: id, icon: "", note: "", personaPrompt });
    const folder = (id: string) => ({ id, name: id, color: "", data: [] });
    const idsOf = (list: { id?: string }[]) => list.map(({ id }) => id);
    const editPersona = (id: string, personaPrompt: string) => {
        settings.personas.find((entry) => entry.id === id)!.personaPrompt = personaPrompt;
    };

    beforeEach(() => {
        settings.personas = [persona("p1"), persona("p2")] as any;
        settings.modules = [
            { id: "m1", name: "M1", description: "" },
            { id: "m2", name: "M2", description: "" },
        ];
        settings.enabledModules = ["m1"];
        setCharacterOrder([folder("f1")]);
        updateSettings({ customCSS: "old css", lineHeight: 1.25 });
        selectPersona("p1");
    });

    it.each(["setDatabase", "setDatabaseLite"])(
        "%s keeps newer values of the keys the plugin hands back as it read them",
        async (setter) => {
            const db = await captured.api!.getDatabase();
            addPersona(persona("p3"));
            editPersona("p2", "newer text");
            removeModule("m2");
            setModuleEnabled("m1", false);
            setCharacterOrder([folder("f2"), folder("f1")]);
            updateSettings({ customCSS: "newer css" });
            selectPersona("p2");

            db.lineHeight = 1.5;
            expect(await captured.api![setter](db, {})).toEqual({ applied: true, conflicts: [] });

            expect(settings.personas).toEqual([persona("p1"), persona("p2", "newer text"), persona("p3")]);
            expect(idsOf(settings.modules)).toEqual(["m1"]);
            expect(settings.enabledModules).toEqual([]);
            expect(idsOf(settings.characterOrder as any)).toEqual(["f2", "f1"]);
            expect(settings.ui.customCSS).toBe("newer css");
            expect(selection.personaId).toBe("p2");
            expect(settings.ui.lineHeight).toBe(1.5);
        },
    );

    it("merges a list the plugin and somebody else changed by entry, so only entries the plugin touched are replaced", async () => {
        settings.personas = [persona("p1"), persona("p2"), persona("p3")] as any;
        const db = await captured.api!.getDatabase(["personas", "modules"]);
        editPersona("p3", "newer text");
        addPersona(persona("p4"));
        addModule({ id: "m3", name: "M3", description: "" });

        db.personas = [persona("own"), { ...db.personas[0], personaPrompt: "plugin text" }, db.personas[2]];
        db.modules = [];
        expect(await captured.api!.setDatabaseLite(db, {})).toEqual({ applied: true, conflicts: [] });

        expect(settings.personas).toEqual([
            persona("p1", "plugin text"),
            persona("p3", "newer text"),
            persona("p4"),
            persona("own"),
        ]);
        expect(idsOf(settings.modules)).toEqual(["m3"]);
    });

    it("keeps both entries of two overlapping saves that each add one", async () => {
        const [first, second] = [
            await captured.api!.getDatabase(["personas"]),
            await captured.api!.getDatabase(["personas"]),
        ];
        first.personas.push(persona("first"));
        second.personas.push(persona("second"));
        await captured.api!.setDatabaseLite(first);
        expect(await captured.api!.setDatabaseLite(second, {})).toEqual({ applied: true, conflicts: [] });
        expect(idsOf(settings.personas).toSorted()).toEqual(["first", "p1", "p2", "second"]);
    });

    it("keeps the newer value and reports the key when the plugin changed the same thing", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const db = await captured.api!.getDatabase([
            "personas",
            "modules",
            "customCSS",
            "characterOrder",
            "lineHeight",
        ]);
        editPersona("p2", "newer text");
        updateModule("m1", { description: "newer" });
        updateSettings({ customCSS: "newer css" });
        setCharacterOrder([folder("f1"), folder("f2")]);

        db.personas[1].personaPrompt = "plugin text";
        db.modules.shift();
        db.customCSS = "plugin css";
        db.characterOrder = [folder("f3")];
        db.lineHeight = 1.5;
        expect(await captured.api!.setDatabaseLite(db, {})).toEqual({
            applied: true,
            conflicts: ["modules", "personas", "customCSS", "characterOrder"],
        });

        expect(settings.personas).toEqual([persona("p1"), persona("p2", "newer text")]);
        expect(settings.modules[0]).toEqual({ id: "m1", name: "M1", description: "newer" });
        expect(settings.ui.customCSS).toBe("newer css");
        expect(idsOf(settings.characterOrder as any)).toEqual(["f1", "f2"]);
        expect(settings.ui.lineHeight).toBe(1.5);
        expect(warn.mock.calls.map(([text]) => String(text))).toEqual(
            ["modules", "personas", "customCSS", "characterOrder"].map((key) =>
                expect.stringContaining(`Refused the database key ${key}`),
            ),
        );
    });

    it("writes a preset setting to the preset it was read from, and leaves the one selected since alone", async () => {
        const untouched = await captured.api!.getDatabase(["temperature", "maxContext", "lineHeight"]);
        const changed = await captured.api!.getDatabase(["temperature", "maxContext"]);
        selectPreset("b");
        selectModelPreset("b");

        untouched.lineHeight = 1.5;
        await captured.api!.setDatabaseLite(untouched);
        expect(settings.ui.lineHeight).toBe(1.5);
        expect(preset("b").temperature).toBe(50);
        expect(mainProfile("b").maxContext).toBe(5000);

        changed.temperature = 91;
        changed.maxContext = 9100;
        expect(await captured.api!.setDatabaseLite(changed, {})).toEqual({ applied: true, conflicts: [] });
        expect([preset("a").temperature, preset("b").temperature]).toEqual([91, 50]);
        expect([mainProfile("a").maxContext, mainProfile("b").maxContext]).toEqual([9100, 5000]);
    });

    it("lets a plugin put back what it read after changes of its own, but not over a newer one", async () => {
        const before = await captured.api!.getDatabase(["temperature", "customCSS", "enabledModules"]);
        await captured.api!.setDatabaseLite({ temperature: 0, customCSS: "preview", enabledModules: ["m1", "m2"] });
        await captured.api!.setDatabaseLite(before);
        expect(preset("a").temperature).toBe(80);
        expect(settings.ui.customCSS).toBe("old css");
        expect(settings.enabledModules).toEqual(["m1"]);

        await captured.api!.setDatabaseLite({ temperature: 0, customCSS: "preview" });
        updateSettings({ customCSS: "newer css" });
        expect(await captured.api!.setDatabaseLite(before, {})).toEqual({ applied: true, conflicts: [] });
        expect(preset("a").temperature).toBe(80);
        expect(settings.ui.customCSS).toBe("newer css");
    });

    it("saves the same object again and again, with entries that have no id yet", async () => {
        const db = await captured.api!.getDatabase(["personas"]);
        db.personas.push({ name: "New", personaPrompt: "one" });
        await captured.api!.setDatabaseLite(db);
        db.personas[2].personaPrompt = "two";
        expect(await captured.api!.setDatabaseLite(db, {})).toEqual({ applied: true, conflicts: [] });
        expect(settings.personas.map(({ personaPrompt }) => personaPrompt)).toEqual(["", "", "two"]);

        addPersona(persona("p3"));
        expect(await captured.api!.setDatabaseLite(db, {})).toEqual({ applied: true, conflicts: [] });
        expect(settings.personas.map(({ name }) => name)).toEqual(["p1", "p2", "New", "p3"]);
    });

    it("remembers the read of an object the plugin goes on saving, however often it read others since", async () => {
        const db = await captured.api!.getDatabase(["customCSS", "lineHeight"]);
        const saveAfterReads = async (lineHeight: number) => {
            for (let read = 0; read < 300; read++) await captured.api!.getDatabase(["theme"]);
            db.lineHeight = lineHeight;
            await captured.api!.setDatabaseLite(db);
        };
        await saveAfterReads(1.5);
        updateSettings({ customCSS: "newer css" });
        await saveAfterReads(1.6);
        expect(settings.ui).toMatchObject({ customCSS: "newer css", lineHeight: 1.6 });
    });

    it("does not bring back an entry that was deleted after a merged save", async () => {
        const db = await captured.api!.getDatabase(["personas"]);
        addPersona(persona("p3"));
        db.personas.push(persona("own"));
        await captured.api!.setDatabaseLite(db);
        expect(idsOf(settings.personas)).toEqual(["p1", "p2", "p3", "own"]);
        removePersona("p3");
        removePersona("own");
        await captured.api!.setDatabaseLite(db);
        expect(idsOf(settings.personas)).toEqual(["p1", "p2"]);
    });

    it("needs the preset a setting was read from only when the plugin changed the setting", async () => {
        const db = await captured.api!.getDatabase(["maxContext", "lineHeight"]);
        selectModelPreset("b");
        removeModelPreset("a");
        db.lineHeight = 1.5;
        expect(await captured.api!.setDatabaseLite(db, {})).toEqual({ applied: true, conflicts: [] });
        expect(settings.ui.lineHeight).toBe(1.5);

        Object.assign(db, { lineHeight: 2, maxContext: 9100 });
        await expect(captured.api!.setDatabaseLite(db)).rejects.toThrow(MutationTargetGoneError);
        expect(settings.ui.lineHeight).toBe(1.5);
        expect(mainProfile("b").maxContext).toBe(5000);
    });

    it("selects no other persona when the plugin hands its index back after the list changed", async () => {
        const db = await captured.api!.getDatabase(["selectedPersona", "customCSS"]);
        settings.personas = [persona("p0"), ...settings.personas] as any;
        db.customCSS = "plugin css";
        expect(await captured.api!.setDatabaseLite(db, {})).toEqual({ applied: true, conflicts: [] });
        expect(settings.ui.customCSS).toBe("plugin css");
        expect(selection.personaId).toBe("p1");
    });

    it.each([
        ["with", ["selectedPersona", "personas", "customCSS"]],
        ["without", ["selectedPersona", "customCSS"]],
    ])(
        "keeps the persona of other chats when the open one has its own and the index was read %s the list",
        async (_, keys) => {
            const chat = { id: "chat", name: "Chat", message: [], note: "", localLore: [], bindedPersona: "p2" };
            addCharacter({ chaId: "c", name: "C", type: "character", chats: [chat] });
            selectCharacter("c");
            onTestFinished(() => {
                selectCharacter(null);
                assembleChats([], [], []);
            });
            const db = await captured.api!.getDatabase(keys);
            expect(db.selectedPersona).toBe(1);
            db.customCSS = "plugin css";
            expect(await captured.api!.setDatabaseLite(db, {})).toEqual({ applied: true, conflicts: [] });
            expect(settings.ui.customCSS).toBe("plugin css");
            expect(selection.personaId).toBe("p1");
        },
    );

    it("puts back the persona that was selected at the read after the plugin selected others", async () => {
        const before = await captured.api!.getDatabase(["selectedPersona"]);
        const db = await captured.api!.getDatabase(["selectedPersona"]);
        db.selectedPersona = 1;
        for (let save = 0; save < 2; save++) {
            await captured.api!.setDatabaseLite(db);
            expect(selection.personaId).toBe("p2");
        }
        settings.personas = [persona("p0"), ...settings.personas] as any;
        await captured.api!.setDatabaseLite(before);
        expect(selection.personaId).toBe("p1");
    });

    it("selects the persona the plugin's index named in its own list", async () => {
        const db = await captured.api!.getDatabase(["personas", "selectedPersona"]);
        addPersona(persona("p3"));
        db.selectedPersona = db.personas.push(persona("own")) - 1;
        expect(await captured.api!.setDatabaseLite(db, {})).toEqual({ applied: true, conflicts: [] });
        expect(idsOf(settings.personas)).toEqual(["p1", "p2", "p3", "own"]);
        expect(selection.personaId).toBe("own");
    });

    describe("while the save waits", () => {
        /** A character whose one chat is on the server only, so a save with that chat waits for its load. */
        async function holdChatLoad() {
            const chat = { id: "chat", name: "Chat", message: [], note: "", localLore: [], fmIndex: -1 };
            const character = { chaId: "loading", name: "Loading", type: "character" };
            const revision = "00000000-0000-4000-8000-000000000000:1:1";
            const summaries = [{ characterId: "loading", id: chat.id, revision, name: chat.name, fmIndex: -1 }];
            const orders = [{ characterId: "loading", revision, ids: [chat.id] }];
            const [started, answer] = [deferred(), deferred()];
            addCharacter(character);
            assembleChats([character], summaries, orders);
            seedChats(summaries, orders);
            const read = vi.spyOn(resourceClient, "readRefs").mockImplementation(async () => {
                started.resolve();
                await answer.promise;
                return {
                    epoch: "",
                    items: [],
                    chats: [{ characterId: "loading", id: chat.id, revision, trashedAt: null, data: chat }],
                };
            });
            onTestFinished(() => {
                answer.resolve();
                read.mockRestore();
                assembleChats([], [], []);
            });
            const [held] = (await captured.api!.getDatabase(["characters"], { chats: "summaries" })).characters;
            return { characters: [{ ...held, chats: [chat] }], started: started.promise, finish: answer.resolve };
        }
        const plugin = { name: "asked", script: "s", version: "3.0", arguments: {}, realArg: {}, customLink: [] };

        async function saveDuring(wait: string, values: Record<string, unknown>, edit: () => void) {
            vi.spyOn(console, "warn").mockImplementation(() => {});
            let pending: Promise<{ applied: boolean; conflicts: string[] }>;
            if (wait === "the install question") {
                const prompt = holdConfirmation();
                pending = captured.api!.setDatabase(Object.assign(values, { plugins: [plugin] }), {});
                await prompt.waitFor(pending);
                edit();
                prompt.accept();
            } else {
                const load = await holdChatLoad();
                pending = captured.api!.setDatabase(Object.assign(values, { characters: load.characters }), {});
                await load.started;
                edit();
                load.finish();
            }
            const { applied, conflicts } = await pending;
            // The chat only makes the save wait: its summaries read does not authorize a chat write.
            return { applied, conflicts: conflicts.filter((conflict) => !conflict.startsWith("character loading")) };
        }

        it.each(["the install question", "the chat load"])(
            "keeps a list and a setting changed during %s and reports them",
            async (wait) => {
                const values = { personas: [persona("p1", "plugin text")], customCSS: "plugin css", lineHeight: 1.5 };
                const result = await saveDuring(wait, values, () => {
                    addPersona(persona("p3"));
                    updateSettings({ customCSS: "newer css" });
                });
                expect(result).toEqual({ applied: true, conflicts: ["personas", "customCSS"] });
                expect(idsOf(settings.personas)).toEqual(["p1", "p2", "p3"]);
                expect(settings.ui.customCSS).toBe("newer css");
                expect(settings.ui.lineHeight).toBe(1.5);
            },
        );

        it.each(["the install question", "the chat load"])(
            "merges a list the plugin read before with one changed during %s",
            async (wait) => {
                const db = await captured.api!.getDatabase(["personas", "customCSS"]);
                db.personas[0].personaPrompt = "plugin text";
                const result = await saveDuring(wait, db, () => {
                    addPersona(persona("p3"));
                    updateSettings({ customCSS: "newer css" });
                });
                expect(result).toEqual({ applied: true, conflicts: [] });
                expect(settings.personas).toEqual([persona("p1", "plugin text"), persona("p2"), persona("p3")]);
                expect(settings.ui.customCSS).toBe("newer css");
            },
        );
    });
});
