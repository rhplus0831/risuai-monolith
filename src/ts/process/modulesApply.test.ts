import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { languageKorean } from "src/lang/ko";
import { bootMutations, mutationSync, plain } from "../storage/tests/mutationStoresHarness";

// Applying a module onto a low-level-access character copies the module's triggers onto
// `character.triggerscript`, where they inherit `character.lowLevelAccess`. That privilege jump
// requires user confirmation before any lorebook, regex, or trigger mutates the character, and the
// target character and module must be re-resolved by id after the confirmation dialog awaits.

const { server, alerts } = vi.hoisted(() => ({
    server: { current: null as any },
    alerts: {
        normal: vi.fn(),
        confirm: vi.fn(async () => false),
        moduleSelect: vi.fn(async () => ""),
    },
}));

vi.mock("../storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: (path, init) => server.current.fetch(path, init),
    }),
);
vi.mock("../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertNormal: alerts.normal,
        alertConfirm: alerts.confirm,
        alertModuleSelect: alerts.moduleSelect,
    }),
);
vi.mock("../parser/parser.svelte", () => ({
    hasher: vi.fn(async () => ""),
    risuChatParser: vi.fn((text: string) => text),
    parseMarkdownSafe: vi.fn((text: string) => text),
}));
vi.mock("./index.svelte", () => ({}));
vi.mock("../translator/translator", () => ({ translateHTML: vi.fn() }));
vi.mock("./inlayScreen", () => ({ updateInlayScreen: vi.fn() }));
vi.mock("../tokenizer", () => ({ tokenize: vi.fn(async () => 0) }));

function gate<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}

function holdConfirm() {
    const shown = gate<void>();
    const decision = gate<boolean>();
    alerts.confirm.mockImplementationOnce(() => {
        shown.resolve();
        return decision.promise;
    });
    return { shown: shown.promise, resolve: decision.resolve };
}

const sampleLore = {
    key: "k",
    comment: "Module Lore",
    content: "module lore content",
    mode: "normal",
    insertorder: 100,
    alwaysActive: false,
    secondkey: "",
    selective: false,
};

const sampleRegex = {
    comment: "Module Regex",
    in: "in",
    out: "out",
    type: "editdisplay",
    flag: "",
    ableFlag: true,
};

const sampleTrigger = {
    comment: "Module Trigger",
    type: "start",
    conditions: [],
    effect: [],
};

async function boot() {
    vi.resetModules();
    const booted = await bootMutations((fake) => {
        server.current = fake;
    });
    const modules = await import("./modules");
    booted.characterStore.addCharacter({ chaId: "d", name: "D" });
    await booted.sync.flushResources();
    return { ...booted, modules };
}

beforeAll(async () => {
    await import("../stores.svelte");
    await import("../storage/database.svelte");
    await import("./modules");
}, 60_000);

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.stubGlobal("location", { reload: vi.fn() });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
    mutationSync.stopAll();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    server.current?.close();
});

describe("applyModule low-level trigger confirmation", () => {
    it("aborts with zero mutation on decline, uses fallback copy for blank names, and applies on confirm", async () => {
        const { characterStore, collectionStore, modules, character, sync, record } = await boot();
        character("c").lowLevelAccess = true;
        const moduleId = collectionStore.addModule({
            name: "Untrusted Mod",
            description: "",
            id: "mod-untrusted",
            lowLevelAccess: false,
            lorebook: [sampleLore],
            regex: [sampleRegex],
            trigger: [sampleTrigger],
        });
        const blankNameId = collectionStore.addModule({
            name: "   ",
            description: "",
            id: "mod-blank",
            lowLevelAccess: false,
            trigger: [sampleTrigger],
        });
        characterStore.selectCharacter("c");

        alerts.moduleSelect.mockResolvedValueOnce(moduleId);
        alerts.confirm.mockResolvedValueOnce(false);
        await modules.applyModule();

        expect(alerts.confirm).toHaveBeenCalledTimes(1);
        expect(alerts.confirm).toHaveBeenCalledWith(language.applyModuleLowLevelWarning("Untrusted Mod"));
        expect(plain(character("c").globalLore ?? [])).toEqual([]);
        expect(plain(character("c").customscript ?? [])).toEqual([]);
        expect(plain(character("c").triggerscript ?? [])).toEqual([]);
        expect(alerts.normal).not.toHaveBeenCalled();

        await sync.flushResources();
        const unchanged = record("characters", "c");
        expect(unchanged.globalLore ?? []).toEqual([]);
        expect(unchanged.customscript ?? []).toEqual([]);
        expect(unchanged.triggerscript ?? []).toEqual([]);

        alerts.moduleSelect.mockResolvedValueOnce(blankNameId);
        alerts.confirm.mockResolvedValueOnce(false);
        await modules.applyModule();
        expect(alerts.confirm).toHaveBeenLastCalledWith(language.applyModuleLowLevelWarning(language.module));
        const koMessage = languageKorean.applyModuleLowLevelWarning("TestMod");
        expect(koMessage).toContain("TestMod");
        expect(koMessage.length).toBeGreaterThan(0);

        alerts.moduleSelect.mockResolvedValueOnce(moduleId);
        alerts.confirm.mockResolvedValueOnce(true);
        await modules.applyModule();

        expect(plain(character("c").globalLore)).toEqual([sampleLore]);
        expect(plain(character("c").customscript)).toEqual([sampleRegex]);
        expect(plain(character("c").triggerscript)).toEqual([sampleTrigger]);
        expect(alerts.normal).toHaveBeenCalledTimes(1);
        expect(alerts.normal).toHaveBeenCalledWith(language.successApplyModule);

        await sync.flushResources();
        const saved = record("characters", "c");
        expect(saved.globalLore).toEqual([sampleLore]);
        expect(saved.customscript).toEqual([sampleRegex]);
        expect(saved.triggerscript).toEqual([sampleTrigger]);
    });

    it("re-resolves the original character when selection changes while the confirmation dialog is open", async () => {
        const { characterStore, collectionStore, modules, character } = await boot();
        character("c").lowLevelAccess = true;
        const moduleId = collectionStore.addModule({
            name: "Switch Check",
            description: "",
            id: "mod-switch",
            lorebook: [sampleLore],
            trigger: [sampleTrigger],
        });
        characterStore.selectCharacter("c");
        alerts.moduleSelect.mockResolvedValueOnce(moduleId);
        const confirmDialog = holdConfirm();

        const running = modules.applyModule();
        await confirmDialog.shown;
        characterStore.selectCharacter("d");
        confirmDialog.resolve(true);
        await running;

        expect(plain(character("c").globalLore)).toEqual([sampleLore]);
        expect(plain(character("c").triggerscript)).toEqual([sampleTrigger]);
        expect(plain(character("d").globalLore ?? [])).toEqual([]);
        expect(plain(character("d").triggerscript ?? [])).toEqual([]);
        expect(alerts.normal).toHaveBeenCalledWith(language.successApplyModule);
    });

    it.each(["character", "module"] as const)(
        "aborts cleanly when the target %s is removed while the confirmation dialog is open",
        async (removed) => {
            const { characterStore, collectionStore, modules, character } = await boot();
            character("c").lowLevelAccess = true;
            const moduleId = collectionStore.addModule({
                name: "Mid Confirm",
                description: "",
                id: `mod-${removed}-gone`,
                lorebook: [sampleLore],
                regex: [sampleRegex],
                trigger: [sampleTrigger],
            });
            characterStore.selectCharacter("c");
            alerts.moduleSelect.mockResolvedValueOnce(moduleId);
            const confirmDialog = holdConfirm();

            const running = modules.applyModule();
            await confirmDialog.shown;
            if (removed === "character") characterStore.removeCharacter("c");
            else collectionStore.removeModule(moduleId);
            confirmDialog.resolve(true);
            await expect(running).resolves.toBeUndefined();

            if (removed === "character") {
                expect(plain(character("d").triggerscript ?? [])).toEqual([]);
            } else {
                expect(plain(character("c").globalLore ?? [])).toEqual([]);
                expect(plain(character("c").customscript ?? [])).toEqual([]);
                expect(plain(character("c").triggerscript ?? [])).toEqual([]);
            }
            expect(alerts.normal).not.toHaveBeenCalled();
        },
    );

    it("does not prompt when the character lacks lowLevelAccess, the module already has it, or the module has no triggers", async () => {
        const { characterStore, collectionStore, modules, character } = await boot();

        // 1. Unprivileged character + unprivileged module with triggers.
        const triggerModId = collectionStore.addModule({
            name: "Trigger Mod",
            description: "",
            id: "mod-trig",
            lowLevelAccess: false,
            trigger: [sampleTrigger],
        });
        character("c").lowLevelAccess = false;
        characterStore.selectCharacter("c");
        alerts.moduleSelect.mockResolvedValueOnce(triggerModId);
        await modules.applyModule();
        expect(plain(character("c").triggerscript)).toEqual([sampleTrigger]);

        // 2. Privileged character + privileged module with triggers.
        const privModId = collectionStore.addModule({
            name: "Privileged Mod",
            description: "",
            id: "mod-priv",
            lowLevelAccess: true,
            trigger: [{ ...sampleTrigger, comment: "Privileged Trigger" }],
        });
        character("d").lowLevelAccess = true;
        characterStore.selectCharacter("d");
        alerts.moduleSelect.mockResolvedValueOnce(privModId);
        await modules.applyModule();
        expect(plain(character("d").triggerscript).map((t: any) => t.comment)).toEqual(["Privileged Trigger"]);

        // 3. Privileged character + unprivileged module with empty triggers (lore + regex only).
        const noTrigModId = collectionStore.addModule({
            name: "Lore And Regex Only",
            description: "",
            id: "mod-notrig",
            lowLevelAccess: false,
            lorebook: [sampleLore],
            regex: [sampleRegex],
            trigger: [],
        });
        alerts.moduleSelect.mockResolvedValueOnce(noTrigModId);
        await modules.applyModule();
        expect(plain(character("d").globalLore)).toEqual([sampleLore]);
        expect(plain(character("d").customscript)).toEqual([sampleRegex]);

        expect(alerts.confirm).not.toHaveBeenCalled();
        expect(alerts.normal).toHaveBeenCalledTimes(3);
    });
});

it("gives a module's lore folder and entries their own key and ids when the character already has them", async () => {
    const { characterStore, collectionStore, modules, character, sync, record } = await boot();
    const lorebook = [
        { ...sampleLore, mode: "folder" as const, key: "\uf000folder:module", id: "folder" },
        { ...sampleLore, folder: "\uf000folder:module", id: "member" },
    ];
    const moduleId = collectionStore.addModule({ name: "Twice", description: "", id: "mod-twice", lorebook });
    characterStore.selectCharacter("c");
    for (let i = 0; i < 2; i++) {
        alerts.moduleSelect.mockResolvedValueOnce(moduleId);
        await modules.applyModule();
    }

    const applied = plain(character("c").globalLore);
    const [folder, member] = applied.slice(2);
    expect(folder.key).toMatch(/^\uf000folder:.+/);
    expect(folder.key).not.toBe(lorebook[0].key);
    expect(new Set(applied.map((row: any) => row.id)).size).toBe(4);
    expect(applied).toEqual([
        ...lorebook,
        { ...lorebook[0], key: folder.key, id: folder.id },
        { ...lorebook[1], folder: folder.key, id: member.id },
    ]);
    await sync.flushResources();
    expect(record("characters", "c").globalLore).toEqual(applied);
});
