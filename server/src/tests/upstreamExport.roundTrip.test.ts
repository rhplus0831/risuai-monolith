// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Credential, ModelPreset, ModelProfile, RisuPersona, botPreset } from "../../../shared/database.ts";
import { RESOURCE_KIND } from "../../../shared/resources.ts";
import { COLLECTION_KIND, SECTION_KIND } from "../../../shared/sections.ts";
import type { ValidatedSnapshot } from "../data/resourceStore.ts";
import type { UpstreamExportOptions } from "../data/upstream/exportDatabase.ts";
import { convertUpstreamDatabase } from "../data/upstream/importDatabase.ts";
import { decodeUpstreamSave, encodeUpstreamDatabase } from "../data/upstream/risuSave.ts";
import {
    characterNamed,
    chatsOf,
    converted,
    createUpstreamExportHarness,
    excluded,
    exportOf,
    KEYS,
    libraryRoundTrip,
    LIMIT,
    NOW,
    record,
    type Root,
    seedLibrary,
} from "./upstreamExportHarness.ts";

const { snapshotOf, candidateSnapshot, stage } = createUpstreamExportHarness();

const byKey = (a: { key: string }, b: { key: string }) => a.key.localeCompare(b.key);

/** Export → encode → decode → convert. */
function roundTrip(snapshot: ValidatedSnapshot, options: Partial<UpstreamExportOptions> = {}) {
    const exported = exportOf(snapshot, options);
    const decoded = decodeUpstreamSave(encodeUpstreamDatabase(exported.db), LIMIT).database;
    return { exported, decoded: decoded as Root, imported: convertUpstreamDatabase(decoded) };
}

/**
 * A snapshot's characters by id, each with its chats in chat order and their messages in order: the
 * ids, names, and the message fields an export carries (translations are left out), the group
 * speaker (`saying`) included.
 */
function libraryOf(snapshot: ValidatedSnapshot) {
    const messages = new Map<number, { position: number; data: string }[]>();
    for (const message of snapshot.messages) {
        messages.set(message.chatSeq, [...(messages.get(message.chatSeq) ?? []), message]);
    }
    const chats = new Map(snapshot.chats.map((chat) => [chat.id + "\0" + chat.characterId, chat]));
    const orders = new Map(snapshot.chatOrders.map((order) => [order.characterId, JSON.parse(order.ids) as string[]]));
    return Object.fromEntries(
        snapshot.rows
            .filter((row) => row.kind === RESOURCE_KIND.characters)
            .map((row) => [
                row.id,
                {
                    name: (JSON.parse(row.text) as Root).name,
                    chats: (orders.get(row.id) ?? []).map((id) => {
                        const chat = chats.get(id + "\0" + row.id)!;
                        return {
                            id,
                            name: (JSON.parse(chat.meta) as Root).name,
                            messages: (messages.get(chat.seq) ?? [])
                                .sort((a, b) => a.position - b.position)
                                .map((message) => {
                                    const { chatId, role, data, time, saying } = JSON.parse(message.data) as Root;
                                    return { chatId, role, data, time, saying };
                                }),
                        };
                    }),
                },
            ]),
    );
}

describe("buildUpstreamDatabase: round trip through the import converter", () => {
    it("round trips selected reply text through the bin codec while reporting and losing reroll candidates", async () => {
        const { exported, imported } = libraryRoundTrip(await candidateSnapshot());
        const stored = await stage(imported);
        const messages = stored.messages.map((message) => JSON.parse(message.data) as Root);
        expect(messages.map(({ data }) => data)).toEqual(["Selected reply", "Checkpoint only", "Group selected"]);
        for (const message of messages) {
            for (const field of ["candidates", "selected", "candidatesRevision", "scriptstateCheckpoint"]) {
                expect(message).not.toHaveProperty(field);
            }
        }
        expect(excluded(exported.report, "message-candidates")).toMatchObject({ code: "message-candidates", count: 2 });
        expect(imported.report.converted.find(({ code }) => code === "message-swipes")).toBeUndefined();
    });

    it("brings the settings, translator and HypaV3 selections back", async () => {
        const { imported } = roundTrip(await snapshotOf());
        const translator = record<{ items: Root[]; selectedId: string }>(imported, COLLECTION_KIND.translatorPresets);
        expect(translator.items.map((item) => item.name)).toEqual(["T1", "T2"]);
        expect((translator.items[1].steps as Root[]).map((step) => [step.prompt, step.maxResponse])).toEqual([
            ["P2", 700],
        ]);
        expect(translator.items.find((item) => item.id === translator.selectedId)?.name).toBe("T2");
        const hypa = record<{ items: Root[]; selectedId: string }>(imported, COLLECTION_KIND.hypaV3Presets);
        expect(hypa.items.find((item) => item.id === hypa.selectedId)?.name).toBe("H2");
        const providers = record<Root>(imported, SECTION_KIND.providers);
        expect(providers.requestHistoryContent).toBe(false);
        expect(record<Root[]>(imported, COLLECTION_KIND.loreBook)[0].data).toEqual([
            { key: "k", content: "entry" },
            { key: "bad", content: "" },
        ]);
        expect(excluded(imported.report as never, "unknown-setting")).toBeUndefined();
    });

    it("round-trips a disabled Hide API Keys preference through an upstream backup", async () => {
        const original = await snapshotOf((writer) => writer.put(SECTION_KIND.ui, "main", { hideApiKey: false }));
        const { decoded, imported } = roundTrip(original);
        expect(decoded.hideApiKey, "upstream backup").toBe(false);
        expect(record<Root>(imported, SECTION_KIND.ui).hideApiKey, "imported UI section").toBe(false);
    });

    it("brings the prompt presets, the chosen model preset, and the selection back (semantic equivalence)", async () => {
        const { imported } = roundTrip(await snapshotOf(), { promptPresetId: "ppB", includeSecrets: true });
        const presets = record<botPreset[]>(imported, RESOURCE_KIND.presets);
        expect(presets.map((preset) => preset.name)).toEqual(["Prompt A", "Prompt B"]);
        expect(presets[0].mainPrompt).toBe("A main");
        expect(presets[0].temperature).toBe(70);
        // The override flattens into upstream's maxContext and seeds the size with the override off.
        expect(presets[0].maxContextOverrideSize).toBe(8000);
        expect(presets[1].maxContextOverrideSize).toBe(4000);
        expect(presets[1].maxContextOverride).not.toBe(true);
        expect(imported.selection.promptPresetId).toBe(presets[1].id);

        const modelPresets = record<ModelPreset[]>(imported, COLLECTION_KIND.modelPresets);
        const profiles = record<ModelProfile[]>(imported, COLLECTION_KIND.modelProfiles);
        const credentials = record<Credential[]>(imported, COLLECTION_KIND.credentials);
        const secrets = record<Root & { credentials: Record<string, { key: string }> }>(
            imported,
            SECTION_KIND.llmSecrets,
        );
        const profileOf = (slot: unknown) =>
            profiles.find((profile) => profile.id === (slot as { profileId: string }).profileId)!;
        const selected = modelPresets.find((preset) => preset.id === imported.selection.modelPresetId)!;
        expect(selected.name).toBe("Prompt B");
        expect(profileOf(selected.mainSlot).modelId).toBe("gpt4o");
        expect(profileOf(selected.mainSlot).maxContext).toBe(4000);
        expect(profileOf(selected.mainSlot).credentialId).toBeUndefined();
        const sub = profileOf(selected.subSlot);
        expect(sub.modelId).toBe("reverse_proxy");
        expect(credentials.find((credential) => credential.id === sub.credentialId)?.type).toBe("custom");
        expect(secrets.credentials[sub.credentialId!].key).toBe(KEYS.proxy);
        const translate = profileOf(selected.auxSlots.translate);
        expect(translate.modelId).toBe("xcustom:::m1");
        expect(secrets.credentials[translate.credentialId!].key).toBe(KEYS.custom);
        expect(selected.seperateModelsForAxModels).toBe(true);
        // Every exported preset shares the one proxy key, so the converter makes one credential of it.
        expect(Object.values(secrets.credentials).filter((entry) => entry.key === KEYS.proxy)).toHaveLength(1);
        expect(secrets.openAIKey).toBe(KEYS.rootOpenAI);
        expect(secrets.claudeAPIKey).toBe(KEYS.rootClaude);
        expect((secrets.google as Root).accessToken).toBe(KEYS.rootGoogle);
        expect((secrets.OaiCompAPIKeys as Root).deepseek).toBe(KEYS.deepseek);
        expect(Object.values(secrets.credentials).map((entry) => entry.key)).not.toContain(KEYS.openaiB);
    });

    it("brings the personas and the selected persona back", async () => {
        const { imported } = roundTrip(await snapshotOf(), { personaId: "u2" });
        const personas = record<RisuPersona[]>(imported, COLLECTION_KIND.personas);
        expect(personas.map((persona) => [persona.name, persona.personaPrompt, persona.icon])).toEqual([
            ["Uma", "I am Uma", "assets/uma.png"],
            ["Vic", "I am Vic", "assets/vic.png"],
        ]);
        expect(personas.find((persona) => persona.id === imported.selection.personaId)?.name).toBe("Vic");
    });

    it("brings no key back from an export made without includeSecrets", async () => {
        const { imported } = roundTrip(await snapshotOf());
        const secrets = record<Root & { credentials: Record<string, { key: string }> }>(
            imported,
            SECTION_KIND.llmSecrets,
        );
        expect(secrets.openAIKey).toBe("");
        expect(secrets.claudeAPIKey).toBe("");
        expect(secrets.OaiCompAPIKeys).toEqual({});
        expect(Object.values(secrets.credentials).every((entry) => entry.key === "")).toBe(true);
        expect(JSON.stringify(imported.resources)).not.toContain("NAMED");
    });

    it("brings every character and group back with its chats in order and its messages (chatId kept)", async () => {
        const original = await snapshotOf((w) => {
            seedLibrary(w);
            // Two group chats in a non-creation order, with message ids and speakers.
            w.chat("g1", "gk1", {
                name: "G1",
                message: [
                    { role: "char", data: "from Alice", saying: "c1", chatId: "gm1", time: 4000 },
                    { role: "user", data: "hi all", chatId: "gm2", time: 4100 },
                    { role: "char", data: "from Bob", saying: "c2", chatId: "gm3", time: 4200 },
                ],
            });
            w.chat(
                "g1",
                "gk2",
                { name: "G2", message: [{ role: "char", data: "Bob", saying: "c2", chatId: "gm4" }] },
                0,
            );
        });
        const { imported } = libraryRoundTrip(original);
        const staged = await stage(imported);
        const expected = libraryOf(original);
        const library = libraryOf(staged);
        expect(expected.g1.chats.map((chat) => chat.id)).toEqual(["gk2", "gk1"]);
        expect(expected.g1.chats[1].messages.map((message) => [message.chatId, message.saying])).toEqual([
            ["gm1", "c1"],
            ["gm2", undefined],
            ["gm3", "c2"],
        ]);
        // Zed had no chat: it comes back with the empty first chat the export gave it.
        expect(expected.c3.chats).toEqual([]);
        expected.c3.chats = [{ id: library.c3.chats[0]?.id, name: "Chat 1", messages: [] }];
        expect(library).toEqual(expected);
        expect(staged.rows.filter((row) => row.kind === RESOURCE_KIND.characters).map((row) => row.id)).toEqual([
            "c1",
            "c2",
            "c3",
            "g1",
        ]);
        expect(imported.report.counts).toMatchObject({ characters: 3, groups: 1, chats: 6, messages: 8 });
        expect(excluded(imported.report as never, "invalid-chat")).toBeUndefined();
        expect(excluded(imported.report as never, "invalid-character")).toBeUndefined();
    });

    it("brings a chat's toggles back from GLGlobalVariables with useLocallySetGlobalVariables", async () => {
        const original = await snapshotOf((w) => {
            seedLibrary(w);
            w.chat("c3", "kt", {
                name: "Toggles",
                GLGlobalVariables: { toggle_on: "1", toggle_unset: "", other: "" },
                message: [],
            });
        });
        const { exported, decoded, imported } = libraryRoundTrip(original);
        expect(chatsOf(exported.db, "Zed")[0]).toMatchObject({
            GLGlobalVariables: { toggle_on: "1", toggle_unset: "", other: "" },
            useLocallySetGlobalVariables: true,
        });
        expect(chatsOf(decoded, "Alice")[1].useLocallySetGlobalVariables).toBe(true);
        // A chat without toggle values gets no flag.
        expect(chatsOf(decoded, "Alice")[0].useLocallySetGlobalVariables).toBeUndefined();
        const staged = await stage(imported);
        const metas = new Map(staged.chats.map((chat) => [chat.id, JSON.parse(chat.meta) as Root]));
        // Upstream reads a non-"" chat value first whatever the flag, so the flag is dropped and the
        // "" toggles (upstream's "not set") are removed; other variables are kept as they are.
        expect(metas.get("kt")!.GLGlobalVariables).toEqual({ toggle_on: "1", other: "" });
        expect(metas.get("k1")!.GLGlobalVariables).toEqual({ toggle_x: "1" });
        for (const meta of metas.values()) {
            expect(meta).not.toHaveProperty("useLocallySetGlobalVariables");
        }
    });

    it("brings the modules (repaired lorebooks, assets, icons) and the plugins back", async () => {
        const plugins = [
            {
                name: "runner",
                displayName: "Runner",
                script: "console.log('runner')",
                arguments: { level: "int", mode: ["a", "b"] },
                realArg: { level: 2, mode: "b" },
                version: "3.0",
                customLink: [{ link: "https://plugin.example", hoverText: "Home" }],
                argMeta: { level: { label: "Level" } },
                versionOfPlugin: "1.2.0",
                updateURL: "https://plugin.example/runner.js",
                enabled: true,
                allowedIPC: ["other"],
            },
            { name: "plug", displayName: "Plug" },
        ];
        const original = await snapshotOf((w) => {
            seedLibrary(w);
            w.put(RESOURCE_KIND.plugins, "main", plugins);
        });
        const { exported, decoded, imported } = libraryRoundTrip(original);
        const modules = record<Root[]>(imported, RESOURCE_KIND.modules);
        expect(modules).toEqual([
            expect.objectContaining({
                id: "mod1",
                name: "Mod",
                lorebook: [expect.objectContaining({ key: "m", content: "module entry" })],
                assets: [["pic", "assets/module.png", "png"]],
                icon: "assets/module-icon.png",
            }),
        ]);
        const personas = record<RisuPersona[]>(imported, COLLECTION_KIND.personas);
        expect(personas.find((persona) => persona.name === "Vic")?.embeddedModule).toMatchObject({
            id: "em",
            lorebook: [expect.objectContaining({ key: "e", content: "embedded" })],
            assets: [["pic", "assets/embedded.png", "png"]],
            icon: "assets/embedded-icon.png",
        });
        const stored = JSON.parse(original.rows.find((row) => row.kind === RESOURCE_KIND.plugins)!.text) as Root[];
        expect(stored[0]).toEqual(plugins[0]);
        expect(record<Root[]>(imported, RESOURCE_KIND.plugins)).toEqual(stored);
        // Only the record without a version is kept but not run.
        expect(excluded(imported.report as never, "plugin-unsupported-version")).toMatchObject({
            count: 1,
            examples: ["plug"],
        });
        expect(record<Root>(imported, RESOURCE_KIND.pluginStorage)).toMatchObject({ keep: "yes" });
        expect(imported.report.missingAssets).toEqual([]);
        const staged = await stage(imported);
        const stagedModules = staged.rows.find((row) => row.kind === RESOURCE_KIND.modules)!;
        expect(JSON.parse(stagedModules.text)).toEqual(modules);
        expect(JSON.parse(staged.rows.find((row) => row.kind === RESOURCE_KIND.plugins)!.text)).toEqual(stored);
        // Both directions walk the same fields (one walker, `assetReferences.ts`): imported with no
        // asset, every key the export carries is reported missing by the same owner and role, except the
        // selected persona's icon, which the export meets first as the root `userIcon`.
        const missing = convertUpstreamDatabase(decoded, { cold: new Map(), assetKeys: new Set(), now: NOW }).report
            .missingAssets;
        expect(missing.map(({ key, owner, role }) => ({ key, owner, role })).sort(byKey)).toEqual(
            exported.assetKeys
                .map((asset) => (asset.role === "userIcon" ? { key: asset.key, owner: "Uma", role: "persona" } : asset))
                .sort(byKey),
        );
        expect(missing).toContainEqual({
            key: "assets/ref.wav",
            owner: "Alice",
            role: "sovitsReference",
            expected: true,
        });
        expect(missing).toContainEqual({
            key: "assets/module-icon.png",
            owner: "Mod",
            role: "moduleIcon",
            expected: false,
        });
        expect(exported.assetKeys.map((asset) => asset.key).sort()).toEqual(
            exportOf(staged)
                .assetKeys.map((asset) => asset.key)
                .sort(),
        );
    });

    it("keeps the trashed character with its refreshed trash time and the group's members", async () => {
        const { imported } = libraryRoundTrip(await snapshotOf());
        const staged = await stage(imported);
        const characters = new Map(
            staged.rows
                .filter((row) => row.kind === RESOURCE_KIND.characters)
                .map((row) => [row.id, JSON.parse(row.text) as Root]),
        );
        expect(characters.get("c2")).toMatchObject({ name: "Bob", trashTime: NOW });
        expect(characters.get("c3")?.trashTime).toBe(0);
        expect(characters.get("g1")).toMatchObject({
            type: "group",
            characters: ["c1", "c2"],
            characterTalks: [1, 1],
            characterActive: [true, true],
        });
        expect(excluded(imported.report as never, "group-member-missing")).toBeUndefined();
        // A second export of the staged store leaves the refreshed trash time alone.
        const again = exportOf(staged, { now: NOW + 1 });
        expect(characterNamed(again.db, "Bob").trashTime).toBe(NOW);
        expect(converted(again.report, "trash-time-refreshed")).toBeUndefined();
    });

    it("round trips character.onboarding and chat.onboardingDone through the bin codec", async () => {
        const onboarding = {
            enabled: true,
            mode: "html",
            title: "Setup",
            description: "Pick options",
            html: '<button risu-change-var-name="route" risu-change-var-value="a">A</button>',
            fullCustomHTML: true,
            floatingButton: true,
            floatingButtonHTML: "<span>Open</span>",
            questions: [
                {
                    id: "q-1",
                    title: "Role",
                    description: "",
                    type: "single",
                    varName: "role",
                    required: true,
                    placeholder: "",
                    options: [{ label: "Mage", value: "mage" }],
                },
            ],
        };
        const snapshot = await snapshotOf((w) => {
            w.put(RESOURCE_KIND.characters, "c-onb", { chaId: "c-onb", name: "Onboarder", onboarding });
            w.chat("c-onb", "k-onb", { name: "Intro", onboardingDone: true });
        });
        const { exported, imported } = roundTrip(snapshot);
        expect((exported.db.characters as Root[]).find((c) => c.chaId === "c-onb")?.onboarding).toEqual(onboarding);
        const staged = await stage(imported);
        const storedChar = staged.rows
            .filter((row) => row.kind === RESOURCE_KIND.characters)
            .map((row) => JSON.parse(row.text) as Root)
            .find((c) => c.name === "Onboarder");
        expect(storedChar?.onboarding).toEqual(onboarding);
        const storedChat = staged.chats
            .map((chat) => JSON.parse(chat.meta) as Root)
            .find((meta) => meta.name === "Intro");
        expect(storedChat?.onboardingDone).toBe(true);
    });
});
