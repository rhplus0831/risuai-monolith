// @vitest-environment node
import { execFileSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { devNull } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    changedFiles,
    defaultBase,
    fileVersions,
    loadSpecs,
    mentions,
    pageImportUses,
    reachesBrowser,
    repositoryFiles,
    selectSpecs,
    specSummary,
    staticImports,
    touchedNames,
} from "./agentE2e.mjs";
import { createTempTree } from "./tests/tempTree.ts";

function spec(file: string, text: string, imports: string[] = ["util/playwright/stack.mjs"]) {
    return { file, text, imports: new Set(imports) };
}

const tracked = [
    "src/ts/storage/chatStore.svelte.ts",
    "src/lib/Others/TerminalNotice.svelte",
    "src/lib/ChatScreens/Chat.svelte",
    "src/ts/index.ts",
    "server/src/index.ts",
    "server/src/tests/fixtures/baseline/markdown.json",
    "shared/presets.ts",
];

describe("mentions", () => {
    it("finds a path or a file name only as a whole", () => {
        expect(
            mentions('await import("/src/ts/storage/chatStore.svelte.ts")', "src/ts/storage/chatStore.svelte.ts"),
        ).toBe(true);
        expect(mentions("`TerminalNotice.svelte`.", "TerminalNotice.svelte")).toBe(true);
        expect(mentions("see server/src/index.ts", "src/index.ts")).toBe(false);
        expect(mentions("OldTerminalNotice.svelte", "TerminalNotice.svelte")).toBe(false);
        expect(mentions("TerminalNotice.svelte.ts", "TerminalNotice.svelte")).toBe(false);
        expect(
            mentions('path.join(root, "server/src/tests/fixtures/baseline")', "server/src/tests/fixtures/baseline"),
        ).toBe(true);
        expect(mentions("server/src/tests/fixtures/baseline/README.md", "server/src/tests/fixtures/baseline")).toBe(
            false,
        );
    });
});

describe("selectSpecs", () => {
    const specs = [
        spec("e2e/a.spec.ts", 'await import("/src/ts/storage/chatStore.svelte.ts");'),
        spec("e2e/b.spec.ts", "// The notice (`TerminalNotice.svelte`) stays up.", [
            "util/playwright/stack.mjs",
            "shared/presets.ts",
        ]),
        spec("e2e/c.spec.ts", 'const dir = path.join(repoRoot, "server/src/tests/fixtures/baseline");'),
    ];

    describe("UI behavior covered by the browser specs", () => {
        const root = path.resolve(import.meta.dirname, "..");
        const browserSpecs = loadSpecs(root);
        const sends = "e2e/perChatSends.spec.ts";
        const ui = "e2e/structuredMemoryUi.spec.ts";
        const log = "e2e/structuredMemoryLog.spec.ts";

        it.each<[string, string[]]>([
            [
                "src/lib/ChatScreens/DefaultChatScreen.svelte",
                [sends, "e2e/chatBinding.spec.ts", "e2e/pluginSandbox.spec.ts", "e2e/welcomeAndChatSettings.spec.ts"],
            ],
            ["src/lib/ChatScreens/Suggestion.svelte", [sends]],
            ["src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte", [ui, log]],
            ["src/lib/Others/StructuredMemory/MemoryTwoPane.svelte", [ui, log]],
            ["src/lib/Others/StructuredMemory/PagesTab.svelte", [ui, log]],
            ["src/lib/Others/StructuredMemory/TimelineTab.svelte", [ui, log, "e2e/transformAndWindowedSeam.spec.ts"]],
            ["src/lib/Others/StructuredMemory/ThreadsTab.svelte", [ui, log]],
            ["src/lib/Others/StructuredMemory/FactsTab.svelte", [ui]],
            ["src/lib/Others/StructuredMemory/MemoryFactPeople.svelte", [ui]],
            ["src/lib/Others/StructuredMemory/focusNewMemoryForm.ts", [ui]],
            ["src/lib/Others/StructuredMemory/PreviewTab.svelte", [ui]],
            ["src/lib/Others/StructuredMemory/MemoryManifest.svelte", [ui]],
            ["src/lib/ChatScreens/ContextMeter.svelte", [ui]],
            ["src/lib/Others/StructuredMemory/LogTab.svelte", [log]],
            ["src/lib/Others/StructuredMemory/MemoryEventFacts.svelte", [log]],
            ["src/lib/Others/StructuredMemory/MemoryLinkButton.svelte", [log]],
            ["src/lib/Others/StructuredMemory/RunTokenBreakdown.svelte", [log]],
            ["src/ts/process/structuredMemory.svelte.ts", [ui, log]],
            ["server/src/routes/structuredMemory.ts", [ui, log]],
            ["server/src/data/memoryStore.ts", [ui, log]],
            ["src/lib/Setting/Pages/ApiKeysSettings.svelte", ["e2e/apiKeys.spec.ts", "e2e/auxiliarySecrets.spec.ts"]],
            ["src/lib/UI/GUI/SecretInput.svelte", ["e2e/apiKeys.spec.ts", "e2e/auxiliarySecrets.spec.ts"]],
            ["src/lib/UI/GUI/CredentialSelect.svelte", ["e2e/apiKeys.spec.ts"]],
            ["src/lib/Setting/CredentialStatusLink.svelte", ["e2e/auxiliarySecrets.spec.ts"]],
            ["src/ts/setting/credentialLinks.ts", ["e2e/auxiliarySecrets.spec.ts"]],
            ["src/lib/Others/ChatBindingDialog.svelte", ["e2e/chatBinding.spec.ts"]],
            ["src/lib/SideBars/ChatBindingPanel.svelte", ["e2e/chatBinding.spec.ts", "e2e/personaBinding.spec.ts"]],
            ["src/ts/storage/chatBinding.svelte.ts", ["e2e/chatBinding.spec.ts"]],
            ["src/lib/SideBars/SideChatList.svelte", ["e2e/chatHistoryAndTrash.spec.ts"]],
            ["src/ts/checkpoints/chatTrash.ts", ["e2e/chatHistoryAndTrash.spec.ts"]],
            ["src/lib/Setting/Pages/Storage/StorageChatHistory.svelte", ["e2e/chatHistoryAndTrash.spec.ts"]],
            ["src/lib/Others/ChatHistoryDialog.svelte", ["e2e/chatHistoryAndTrash.spec.ts"]],
            ["src/ts/checkpoints/chatHistory.svelte.ts", ["e2e/chatHistoryAndTrash.spec.ts"]],
            ["src/lib/SideBars/LoreBook/LoreOverrideRow.svelte", ["e2e/chatLoreOverrides.spec.ts"]],
            ["src/lib/SideBars/LoreBook/LoreOverrideList.svelte", ["e2e/chatLoreOverrides.spec.ts"]],
            ["src/ts/process/loreOverrides.ts", ["e2e/chatLoreOverrides.spec.ts"]],
            [
                "src/lib/ChatScreens/ClosedChatScreen.svelte",
                ["e2e/jobReattachAndScriptState.spec.ts", "e2e/lazyChats.spec.ts", "e2e/openChat.spec.ts"],
            ],
            ["shared/eligibleHistory.ts", ["e2e/multiClientGeneration.spec.ts"]],
            ["src/lib/Others/OocPanel.svelte", ["e2e/oocSession.spec.ts", "e2e/transformAndWindowedSeam.spec.ts"]],
            ["src/ts/ooc/oocSession.svelte.ts", ["e2e/oocSession.spec.ts"]],
            ["src/ts/router/router.svelte.ts", ["e2e/openChat.spec.ts"]],
            ["src/lib/SideBars/ChatNoteEditor.svelte", ["e2e/openChat.spec.ts"]],
            ["src/lib/Setting/listedPersona.svelte", ["e2e/personaBinding.spec.ts"]],
            ["src/lib/Others/AlertComp.svelte", ["e2e/pluginSandbox.spec.ts"]],
            ["src/ts/gui/dialogLayers.ts", ["e2e/popupEditorLayers.spec.ts"]],
            ["src/lib/Others/PopupEditor.svelte", ["e2e/popupEditorLayers.spec.ts"]],
            ["src/ts/gui/backdropDismiss.ts", ["e2e/popupEditorLayers.spec.ts"]],
            ["src/ts/setting/botSettingsParamsData.ts", ["e2e/presetSelection.spec.ts"]],
            ["src/ts/hotkey.ts", ["e2e/presetSelection.spec.ts"]],
            ["src/lib/SideBars/Sidebar.svelte", ["e2e/readersCharacters.spec.ts"]],
            ["src/lib/SideBars/LoreBook/LoreEntryFields.svelte", ["e2e/readersCharacters.spec.ts"]],
            ["src/lib/Others/GridCatalog.svelte", ["e2e/readersCharacters.spec.ts"]],
            ["src/lib/ChatScreens/CreatorQuote.svelte", ["e2e/recordsCharacters.spec.ts"]],
            ["src/lib/SideBars/CharConfig.svelte", ["e2e/recordsCharacters.spec.ts"]],
            ["src/lib/Playground/PlaygroundMenu.svelte", ["e2e/recordsCharacters.spec.ts"]],
            ["src/lib/Setting/Pages/Module/ModuleSettings.svelte", ["e2e/recordsCharacters.spec.ts"]],
            ["src/lib/UI/RefusedDataBanner.svelte", ["e2e/refusedData.spec.ts"]],
            ["src/lib/SideBars/ChatStatusBadge.svelte", ["e2e/refusedData.spec.ts"]],
            ["src/lib/ChatScreens/Chat.svelte", ["e2e/serverTransform.spec.ts", "e2e/welcomeAndChatSettings.spec.ts"]],
            [
                "src/ts/parser/transformClient.ts",
                ["e2e/serverTransform.spec.ts", "e2e/transformAndWindowedSeam.spec.ts"],
            ],
            ["src/lib/Setting/Settings.svelte", ["e2e/settingsPages.spec.ts"]],
            ["src/lib/Setting/SettingsSections.svelte", ["e2e/settingsPages.spec.ts"]],
            ["src/ts/setting/interactionSettingsData.ts", ["e2e/settingsPages.spec.ts"]],
            ["src/lib/Setting/Pages/ImageGenerationSettings.svelte", ["e2e/settingsPages.spec.ts"]],
            ["src/lib/Setting/SettingRenderer.svelte", ["e2e/settingsSpacing.spec.ts"]],
            ["src/lib/Setting/Pages/PromptPresetSettings.svelte", ["e2e/settingsSpacing.spec.ts"]],
            ["src/lib/Setting/Pages/Storage/StorageHealth.svelte", ["e2e/stage5Features.spec.ts"]],
            ["src/lib/Setting/Pages/PluginSettings.svelte", ["e2e/stage5Features.spec.ts"]],
            ["src/lib/SideBars/LoreBook/LoreBookList.svelte", ["e2e/stage5Features.spec.ts"]],
            ["src/lib/Setting/botpreset.svelte", ["e2e/stage5Features.spec.ts"]],
            ["src/lib/UI/RecentChatsList.svelte", ["e2e/stage5Features.spec.ts"]],
            ["src/lib/SideBars/OpenChatHeader.svelte", ["e2e/structuredMemoryUi.spec.ts"]],
            ["src/ts/characters.ts", ["e2e/structuredMemoryUi.spec.ts"]],
            ["src/ts/alert.ts", ["e2e/terminalNotice.spec.ts"]],
            ["src/ts/globalApi.svelte.ts", ["e2e/transformAndWindowedSeam.spec.ts"]],
            ["src/lib/SideBars/DevTool.svelte", ["e2e/transformAndWindowedSeam.spec.ts"]],
            ["src/lib/Others/IrisModal.svelte", ["e2e/welcomeAndChatSettings.spec.ts"]],
        ])("the selection for %s includes %j", (changed, files) => {
            expect(existsSync(path.join(root, changed))).toBe(true);
            const result = selectSpecs({
                specs: browserSpecs,
                changed: [changed],
                // Keep the mapping even when a different module has the same file name.
                tracked: [changed, `other/${path.basename(changed)}`],
                // UI actions can exercise a changed export even when the spec never reads it directly.
                versions: () => ({ before: "", after: "export const helper = 1;" }),
            });
            for (const file of files) expect(result.selected).toContainEqual({ file, because: [changed] });
            expect(result.selected.length).toBeLessThan(browserSpecs.length);
        });
    });

    it("selects the specs that name or import a changed file, and says which file", () => {
        const result = selectSpecs({
            specs,
            changed: [
                "src/lib/Others/TerminalNotice.svelte",
                "shared/presets.ts",
                "src/ts/storage/chatStore.svelte.ts",
            ],
            tracked,
        });
        expect(result.selected).toEqual([
            { file: "e2e/a.spec.ts", because: ["src/ts/storage/chatStore.svelte.ts"] },
            { file: "e2e/b.spec.ts", because: ["src/lib/Others/TerminalNotice.svelte", "shared/presets.ts"] },
        ]);
        expect(result.unnamed).toEqual([]);
    });

    it("selects a spec reading a fixture directory, and a changed spec itself", () => {
        const result = selectSpecs({
            specs,
            changed: ["server/src/tests/fixtures/baseline/markdown.json", "e2e/a.spec.ts"],
            tracked,
        });
        expect(result.selected.map(({ file }) => file)).toEqual(["e2e/a.spec.ts", "e2e/c.spec.ts"]);
    });

    it("discovers a nested spec and selects it when the spec or its relative import changes", () => {
        const file = "e2e/flows/chat.spec.ts";
        const helper = "e2e/chatSetup.ts";
        const root = createTempTree("risu-e2e-specs-", { [file]: 'import "../chatSetup";', [helper]: "export {};" });

        const specs = loadSpecs(root);
        expect(specs.map(({ file }) => file)).toEqual([file]);
        for (const changed of [file, helper]) {
            const result = selectSpecs({ specs, changed: [changed], tracked: [file, helper] });
            expect(result.selected).toEqual([{ file, because: [changed] }]);
        }
    });

    it("selects importers of a deleted preferred helper and follows the newly visible fallback", () => {
        const preferred = "e2e/helpers/state.ts";
        const fallback = "e2e/helpers/state.svelte.ts";
        const leaf = "e2e/helpers/view.ts";
        const root = createTempTree("risu-e2e-imports-", {
            "e2e/both.spec.ts": 'import "./helpers/state.ts"; import "./helpers/state";',
            "e2e/direct.spec.ts": 'import "./helpers/state";',
            "e2e/explicit.spec.ts": 'import "./helpers/state.svelte.ts";',
            "e2e/other/chat.spec.ts": 'import "./state";',
            "e2e/other/state.ts": "export {};",
            [preferred]: "export {};",
            [fallback]: 'import "./view";',
            [leaf]: "export {};",
        });
        const env = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" };
        const git = (...args: string[]) => execFileSync("git", args, { cwd: root, env, encoding: "utf8" }).trim();
        git("init", "--quiet");
        git("add", "--all");
        const base = git("write-tree");
        const selected = () =>
            selectSpecs({
                specs: loadSpecs(root),
                changed: changedFiles(root, base),
                tracked: repositoryFiles(root),
                versions: (file) => fileVersions(root, base, file),
            }).selected;

        writeFileSync(path.join(root, fallback), 'import "./view"; export {};');
        expect(selected()).toEqual([{ file: "e2e/explicit.spec.ts", because: [fallback] }]);
        git("checkout", "--", fallback);
        rmSync(path.join(root, preferred));
        expect(selected()).toEqual([
            { file: "e2e/both.spec.ts", because: [preferred] },
            { file: "e2e/direct.spec.ts", because: [preferred] },
        ]);
        writeFileSync(path.join(root, leaf), "export const value = 1;");
        expect(selected()).toEqual([
            { file: "e2e/both.spec.ts", because: [preferred, leaf] },
            { file: "e2e/direct.spec.ts", because: [preferred, leaf] },
            { file: "e2e/explicit.spec.ts", because: [leaf] },
        ]);
    });

    it("reports a changed file no spec names, and leaves guides and unit tests out", () => {
        const result = selectSpecs({
            specs,
            changed: ["src/lib/ChatScreens/Chat.svelte", "docs/structure/persistence.md", "src/ts/storage/x.test.ts"],
            tracked,
        });
        expect(result).toEqual({
            selected: [],
            unnamed: ["src/lib/ChatScreens/Chat.svelte"],
            ignored: ["docs/structure/persistence.md", "src/ts/storage/x.test.ts"],
            narrowed: [],
        });
    });

    it("does not match a file name another tracked file shares", () => {
        const result = selectSpecs({
            specs: [spec("e2e/d.spec.ts", "// boots through index.ts")],
            changed: ["src/ts/index.ts"],
            tracked,
        });
        expect(result.unnamed).toEqual(["src/ts/index.ts"]);
    });

    it.each(["playwright.config.ts", "server/src/main.ts", "src/main.ts", "src/boot.ts", "src/startApp.ts"])(
        "selects every spec when the shared stack's %s changes",
        (changed) => {
            const result = selectSpecs({ specs, changed: [changed], tracked });
            expect(result).toEqual({
                selected: specs.map(({ file }) => ({ file, because: [changed] })),
                ignored: [],
                unnamed: [],
                narrowed: [],
            });
        },
    );

    it.each(["e2e/multiClient", "e2e/multiClient.ts", "e2e/multiClient.svelte.ts", "e2e/multiClient/index.ts"])(
        "selects only the importer when %s changes or is deleted",
        (helper) => {
            const files: Record<string, string> = {
                "e2e/a.spec.ts": 'import "./setup";',
                "e2e/setup.ts": 'import { x } from "./nested/../multiClient";',
                "e2e/b.spec.ts": 'import "./other/multiClient";',
                "e2e/other/multiClient.ts": "export const x = 2;",
                [helper]: "export const x = 1;",
            };
            const read = (file: string) => files[file] ?? null;
            const select = () =>
                selectSpecs({
                    specs: ["e2e/a.spec.ts", "e2e/b.spec.ts"].map((file) => ({
                        file,
                        text: files[file],
                        imports: staticImports(file, read),
                    })),
                    changed: [helper],
                    tracked: Object.keys(files),
                });
            const expected = {
                selected: [{ file: "e2e/a.spec.ts", because: [helper] }],
                unnamed: [],
                ignored: [],
                narrowed: [],
            };
            expect(select()).toEqual(expected);
            delete files[helper];
            expect(select()).toEqual(expected);
        },
    );

    describe("a script the spec only imports in the page", () => {
        const store = "src/ts/storage/chatStore.svelte.ts";
        const before = "export const selectedChatId = 1;\nexport const draft = 1;\n";
        const handles = [
            spec("e2e/a.spec.ts", `const { selectedChatId } = await import("/${store}");`),
            spec("e2e/b.spec.ts", `const { draft } = await import("/${store}");`),
        ];
        const select = (after: string | null, specs = handles, file = store) =>
            selectSpecs({ specs, changed: [file], tracked, versions: () => ({ before, after }) });

        it("selects only the specs that use a name the change touches, and reports the rest", () => {
            expect(select("export const selectedChatId = 1;\nexport const draft = 2;\n")).toEqual({
                selected: [{ file: "e2e/b.spec.ts", because: [store] }],
                unnamed: [],
                ignored: [],
                narrowed: [{ file: store, touched: ["draft"], skipped: ["e2e/a.spec.ts"] }],
            });
        });

        it("selects no spec for a change that touches no name any of them uses", () => {
            expect(select(`// A comment.\n${before}export const added = 3;\n`)).toEqual({
                selected: [],
                unnamed: [],
                ignored: [],
                narrowed: [{ file: store, touched: ["added"], skipped: ["e2e/a.spec.ts", "e2e/b.spec.ts"] }],
            });
        });

        it("selects every naming spec when the reach of the change cannot be read", () => {
            const both = ["e2e/a.spec.ts", "e2e/b.spec.ts"];
            const files = (result: ReturnType<typeof select>) => result.selected.map(({ file }) => file);
            expect(files(select(null))).toEqual(both);
            expect(files(select(`${before}init();\n`))).toEqual(both);
            const component = "src/lib/Others/TerminalNotice.svelte";
            const mounted = [spec("e2e/c.spec.ts", `const { draft } = await import("/${component}");`)];
            expect(files(select(`${before}export const added = 3;\n`, mounted, component))).toEqual(["e2e/c.spec.ts"]);
        });

        it("selects a spec that also names the script outside a page import", () => {
            const noted = spec("e2e/a.spec.ts", `// Covers ${store}.\nconst { draft } = await import("/${store}");`);
            const result = select(`${before}export const added = 3;\n`, [noted]);
            expect(result.selected).toEqual([{ file: "e2e/a.spec.ts", because: [store] }]);
            expect(result.narrowed).toEqual([]);
        });
    });
});

describe("pageImportUses", () => {
    const file = "src/ts/stores.svelte.ts";
    const uses = (text: string) => {
        const names = pageImportUses(text, file);
        return names && [...names].sort();
    };

    it("reads the destructured names, a namespace's members, and a member of the awaited import", () => {
        expect(
            uses(`
                test("a", async ({ page }) => {
                    await page.evaluate(async () => {
                        const {
                            settingsOpen,
                            SettingsMenuIndex: index,
                        } = await import("/${file}");
                        const { settings } = await import("/src/ts/storage/settingsViews.svelte.ts");
                        settingsOpen.set(settings.open);
                        index.set(1);
                    });
                    await page.evaluate(async () => {
                        const stores = await import("/${file}");
                        stores.sideBarStore.set(false);
                        return other.stores;
                    });
                    await page.evaluate(async () => (await import("/${file}")).alertStore.set(null));
                });
            `),
        ).toEqual(["SettingsMenuIndex", "alertStore", "settingsOpen", "sideBarStore"]);
    });

    it("is null when the spec depends on the whole file", () => {
        expect(uses(`// Reads ${file}.\nconst { a } = await import("/${file}");`)).toBeNull();
        expect(uses(`await import("/${file}");`)).toBeNull();
        expect(uses(`const stores = await import("/${file}");\nseed(stores);`)).toBeNull();
        expect(uses(`const { a, ...rest } = await import("/${file}");`)).toBeNull();
        expect(uses(`import("/${file}").then((stores) => stores.a);`)).toBeNull();
        expect(uses('const { a } = await import("/src/ts/other.ts");')).toBeNull();
    });
});

describe("touchedNames", () => {
    const touched = (before: string, after: string) => {
        const names = touchedNames(before, after);
        return names && [...names].sort();
    };
    const base = [
        'import { writable } from "svelte/store";',
        'export { PROMPT_MENU, MODEL_MENU } from "./settingsMenu";',
        "const limit = 3;",
        "function clamp(value: number) {\n    return Math.min(value, limit);\n}",
        "/** The open page. */\nexport const page = writable(clamp(0));",
        "export const sideBar = writable(false);",
    ];
    const edit = (from: string, to: string) => base.join("\n").replace(from, to);

    it("touches a changed declaration and the declarations that refer to it", () => {
        expect(touched(base.join("\n"), edit("writable(false)", "writable(true)"))).toEqual(["sideBar"]);
        expect(touched(base.join("\n"), edit("limit = 3", "limit = 4"))).toEqual(["clamp", "limit", "page"]);
        expect(touched(base.join("\n"), `${base.join("\n")}\nexport const added = page;`)).toEqual(["added"]);
        expect(touched(base.join("\n"), base.slice(0, -1).join("\n"))).toEqual(["sideBar"]);
    });

    it("touches one binding of an import or export list, not the list", () => {
        expect(touched(base.join("\n"), edit("MODEL_MENU }", "MODEL_MENU, HOOKS_MENU }"))).toEqual(["HOOKS_MENU"]);
        expect(touched(base.join("\n"), edit("{ writable }", "{ writable, readable }"))).toEqual(["readable"]);
        expect(touched(base.join("\n"), edit('"svelte/store"', '"./store"'))).toEqual(["page", "sideBar", "writable"]);
    });

    it("touches nothing for a change to comments or types", () => {
        expect(touched(base.join("\n"), edit("The open page.", "The page on screen."))).toEqual([]);
        expect(
            touched(
                `${base.join("\n")}\nexport type Page = number;`,
                `${base.join("\n")}\nexport type Page = string;\nexport interface Menu {}\nimport type { A } from "./a";`,
            ),
        ).toEqual([]);
    });

    it("is null when the change runs for every importer or cannot be parsed", () => {
        expect(touched(base.join("\n"), `${base.join("\n")}\npage.set(1);`)).toBeNull();
        expect(touched(base.join("\n"), `import "./polyfill";\n${base.join("\n")}`)).toBeNull();
        expect(touched(base.join("\n"), `${base.join("\n")}\nexport * from "./more";`)).toBeNull();
        expect(touched(base.join("\n"), edit("limit = 3;", "limit = ;"))).toBeNull();
    });
});

describe("staticImports", () => {
    it("follows relative imports through harness files and stops at app and shared code", () => {
        const files: Record<string, string> = {
            "e2e/a.spec.ts":
                'import { openApp } from "../util/playwright/stack.mjs";\nimport x from "../shared/presets.ts";',
            "util/playwright/stack.mjs": 'import { y } from "./modelProfiles.mjs";',
            "util/playwright/modelProfiles.mjs": 'import { z } from "../../shared/sections.ts";',
            "shared/presets.ts": 'import { w } from "./other.ts";',
        };
        const read = (file: string) => files[file] ?? null;
        expect([...staticImports("e2e/a.spec.ts", read)].sort()).toEqual([
            "shared/presets.ts",
            "shared/sections.ts",
            "util/playwright/modelProfiles.mjs",
            "util/playwright/stack.mjs",
        ]);
    });

    it("keeps missing preferred paths and follows only the first readable harness import", () => {
        const files: Record<string, string> = {
            "e2e/a.spec.ts": `
                import { x } from "./multiClient";
                import "./exact";
                import "./state";
                import "./folder";
            `,
            "e2e/multiClient.ts": 'import { y } from "../shared/presets";',
            "e2e/multiClient.svelte.ts": "",
            "e2e/multiClient/index.ts": "",
            "e2e/exact": "",
            "e2e/exact.ts": "",
            "e2e/exact.svelte.ts": "",
            "e2e/exact/index.ts": "",
            "e2e/state.svelte.ts": "",
            "e2e/state/index.ts": "",
            "e2e/folder/index.ts": "",
            "shared/presets.ts": "",
        };
        const read = (file: string) => files[file] ?? null;
        expect([...staticImports("e2e/a.spec.ts", read)].sort()).toEqual([
            "e2e/exact",
            "e2e/folder",
            "e2e/folder.svelte.ts",
            "e2e/folder.ts",
            "e2e/folder/index.ts",
            "e2e/multiClient",
            "e2e/multiClient.ts",
            "e2e/state",
            "e2e/state.svelte.ts",
            "e2e/state.ts",
            "shared/presets",
            "shared/presets.ts",
        ]);
    });
});

describe("reachesBrowser", () => {
    it("leaves out guides, notes, and unit tests", () => {
        expect(reachesBrowser("src/ts/a.ts")).toBe(true);
        expect(reachesBrowser("e2e/openChat.spec.ts")).toBe(true);
        expect(reachesBrowser("docs/structure/x.md")).toBe(false);
        expect(reachesBrowser("STRUCTURE.md")).toBe(false);
        expect(reachesBrowser("server/src/tests/a.test.ts")).toBe(false);
        expect(reachesBrowser("server/src/tests/fixtures/a.json")).toBe(true);
    });
});

describe("specSummary", () => {
    it("is the first sentence of the first comment", () => {
        expect(specSummary('import x from "y";\n\n// The closed chat: a screen.\n// More text.\nconst a = 1;')).toBe(
            "The closed chat: a screen.",
        );
        expect(specSummary("// Lazy loading in the browser,\n// against the stack. More.")).toBe(
            "Lazy loading in the browser, against the stack.",
        );
    });
});

describe("defaultBase", () => {
    it("prefers stage then dev merge bases and returns HEAD at the base tip or without base refs", () => {
        const root = createTempTree("risu-e2e-base-", { "a.txt": "0\n" });
        const env = {
            ...process.env,
            GIT_CONFIG_GLOBAL: devNull,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_AUTHOR_NAME: "test",
            GIT_AUTHOR_EMAIL: "test@example.invalid",
            GIT_COMMITTER_NAME: "test",
            GIT_COMMITTER_EMAIL: "test@example.invalid",
        };
        const git = (...args: string[]) => execFileSync("git", args, { cwd: root, env, encoding: "utf8" }).trim();
        git("init", "--quiet", "--initial-branch=main");
        const commit = (text: string) => {
            writeFileSync(path.join(root, "a.txt"), text);
            git("add", "--all");
            git("commit", "--quiet", "-m", text);
            return git("rev-parse", "HEAD");
        };

        const c0 = commit("c0");
        expect(defaultBase(root)).toBe("HEAD");

        git("branch", "dev", c0);
        expect(defaultBase(root)).toBe("HEAD");

        const c1 = commit("c1");
        expect(defaultBase(root)).toBe(c0);

        git("branch", "stage", c1);
        expect(defaultBase(root)).toBe("HEAD");

        commit("c2");
        expect(defaultBase(root)).toBe(c1);
    });
});
