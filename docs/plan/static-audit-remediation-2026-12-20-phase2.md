# Static Audit Remediation Plan — Phase 2: Remaining `P3` Defects & `Med` Efficiency Findings (2026-12-20)

Status: planned 2026-12-20 (drafted at `f64e2c492` from [static-audit-2026-12-20.md](../reports/audits/codebase/static-audit-2026-12-20.md) and the owner's 2026-12-20 decisions D1–D4; to run after Phase 1, which landed on 2026-12-20). Landed: S2 (ae4034514), S1 (2b0808a43), S3 (de25cda8c), S4 (d2b0fd16a), S5 (28c44da40), S6 (4303da0e4), S9 (fb48c8609), S8 (2b1146f76), S7 (55899cabf), S10 (7d0ddd28e), S11 (989c6ea01), S12 (4c5efc5ad).

Sources: [static-audit-2026-12-20.md](../reports/audits/codebase/static-audit-2026-12-20.md) (baseline `66967648e`, verified at `f64e2c492`), [wave1-ui-settings-screens.md](../reports/audits/codebase/static-audit-2026-12-20/wave1-ui-settings-screens.md), [wave2-content-plugins-cbs-network.md](../reports/audits/codebase/static-audit-2026-12-20/wave2-content-plugins-cbs-network.md), [wave3-process-storage-shared-http.md](../reports/audits/codebase/static-audit-2026-12-20/wave3-process-storage-shared-http.md), [wave4-server-data-prompt-memory-llm.md](../reports/audits/codebase/static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md), [STRUCTURE.md](../../STRUCTURE.md), [settings-i18n.md](../structure/settings-i18n.md), [ui-theming.md](../structure/ui-theming.md), [chat-transcript.md](../structure/chat-transcript.md), [cbs-rendering/README.md](../structure/cbs-rendering/README.md), [cbs-rendering/display.md](../structure/cbs-rendering/display.md), [characters-modules.md](../structure/characters-modules.md), [lorebook-editor.md](../structure/lorebook-editor.md), [chat-checkpoints.md](../structure/chat-checkpoints.md), [backup-sync-hub.md](../structure/backup-sync-hub.md), [embeddings.md](../structure/embeddings.md), [translation.md](../structure/translation.md), [diagnostics.md](../structure/diagnostics.md), [mcp.md](../structure/mcp.md), [plugin-data-access.md](../structure/plugin-data-access.md), [resource-sync.md](../structure/resource-sync.md), [persistence.md](../structure/persistence.md), [self-host-server.md](../structure/self-host-server.md), [server-resources.md](../structure/server-resources.md), [server-backups.md](../structure/server-backups.md), [chat-history.md](../structure/chat-history.md), [assets.md](../structure/assets.md), [scripts-triggers.md](../structure/scripts-triggers.md), [memory.md](../structure/memory.md), [structured-memory/README.md](../structure/structured-memory/README.md), [structured-memory/pages.md](../structure/structured-memory/pages.md), [structured-memory/read.md](../structure/structured-memory/read.md), and [structured-memory/panel.md](../structure/structured-memory/panel.md).

Companion plan: Phase 1, finished and archived (`git show 582d59093:docs/plan/static-audit-remediation-2026-12-20-phase1.md`; priority 72 findings covering 100% of `P2` + `High` + same-file companions; 100% product-file-disjoint from Phase 2).

## Goal

Close all **83 remaining confirmed findings** from the 2026-12-20 full-codebase 28-shard static audit — **`70 P3` defects** and **`13 Med` efficiency findings** — across **12 conflict-free slices (`S1`–`S12`) in 3 waves**, completing **155 / 155 (100%)** remediation coverage alongside Phase 1:

- **Client Settings, UI, Chat Transcript, Modals & Structured Memory UI Perf (`S1`–`S5`, Wave 1):** fix `botpreset` keyboard handling, `Settings` reactive width, `vi`/`de`/`es`/`cn`/`zh-Hant` placeholder/CBS tokens, `CustomBackgroundToggle`, `MemorySettings`, `ModuleSettings`, `translationSettingsData`, `ImageGenerationSettings`, `PluginSettings`, `SettingsExportButtons`, `StorageCleanup`/`Button` `bg-selected`, `TrafficPanel`, `PromptPresetSettings`, `OptionalInput`, `PopupList` (`W1-D13`, `W1-D17`–`W1-D31`, `W1-D41`); align `Chat.svelte` with `displayedChat`, harden `Chat`/`Suggestion` confirmations, clean up and delegate `PartialEditController` global listeners, fix `DropList` singleton swap and `LoreOverrideList` tree scans (`W1-D14`, `W1-D32`, `W1-D33`, `W1-D37`, `W1-E2`, `W1-E5`); fix HypaV3 submodals, `PlaygroundMCP`/`PlaygroundSubtitle`, `RealmMain`/`RealmPopUp`, `AlertComp`, `ChatCheckpointsDialog`, `PromptDiffModal`, `ChatList` (`W1-D42`–`W1-D47`, `W2-D19`, `W2-D20`, `W2-D22`–`W2-D24`); optimize Structured Memory graph/matrix/threads UI (`W1-E1`, `W1-E6`–`W1-E8`).
- **Client Runtime, Shared CBS/CacheDiff & Server Routes/Data/Prompt/Memory (`S6`–`S11`, Wave 2):** harden character card/module imports, archive manifest chunking, local Transformers pipeline disposal, prompt conversion, and CharX JPEG export (`W2-D25`–`W2-D28`, `W2-D37`, `W2-E2`, `W3-D6`, `W3-D7`, `W3-D13`, `W3-D14`); fix CBS nesting stack/zero-calc/double-escaped `{{codeblock}}`, stored-translation 409 `handEdit`, DeepLX wait refund & error formatting, `browserLog` re-wrap dedup, MCP RisuAccess `$` replacement, OAuth token checks, response body cancel, FS `writable.abort()`, and parallel `detachedChatCache` refresh (`W2-D14`–`W2-D16`, `W2-D18`, `W2-D30`–`W2-D36`, `W2-E4`); fix `resourceSync` `trashTime` 409 retry and `refreshIdleSummaries` indexing plus `characterVersions` 4th-round recheck (`W3-D8`, `W3-D10`, `W3-E2`); align Prompt Snapshot & Cache Diff full-stack (`W3-D18`, `W4-D10`, `W4-D21`); harden server route `Content-Length`/disk-space prechecks, `GET /api/remove` asset locks, chat history `fields.message` validation, `exportScrub` worker limits/depth, upstream `oldJailbreak` migration, and `readAssetReferenceText` prefilter (`W4-D11`, `W4-D19`, `W4-D20`, `W4-D22`–`W4-D24`, `W4-E1`); harden server triggers, skip redundant `VectorCache` rewrites, optimize HypaV3 selectors, and close Structured Memory server invariants & retrieval perf (`W4-D13`–`W4-D16`, `W4-D18`, `W4-D25`, `W4-D26`, `W4-E2`, `W4-E5`, `W4-E6`).

## Owner Decisions (2026-12-20 — Confirmed 4/4)

1. **D1 (`W1-D28`, `bg-bg-selected` → `bg-selected` + test pin):** Replace the typo class `bg-bg-selected` with `bg-selected` (defined in `src/styles.css:9` as `--color-selected`) in `StorageCleanup.svelte:124-126` and `Button.svelte:37`, and update the pinned typo assertion in `src/lib/UI/GUI/guiRendering.test.ts:223`.
2. **D2 (`W4-D24`, `importDatabase.ts` `migrateRoot` `oldJailbreak` target):** Change `server/src/data/upstream/importDatabase.ts:480-482` to compare and migrate `root.jailbreak === oldJailbreak` → `defaultJailbreak` instead of overwriting `root.mainPrompt` (which is already migrated against `oldMainPrompt` at `:477-479`). _(Alternative: keep upstream bug verbatim if bug-for-bug upstream parity is preferred.)_
3. **D3 (`W4-D21`, `GET /api/prompt-snapshots/chat/...` total ordering):** Compute a non-decreasing monotonic `effectiveCreatedAt` across `messageIndex`-sorted live items and sort all items by the fixed 5-tuple `(effectiveCreatedAt, messageIndex === null ? 1 : 0, messageIndex ?? 0, createdAt, requestId)`, guaranteeing mathematical strict weak ordering while keeping live rows in exact `messageIndex` order and interleaving detached/reroll snapshots chronologically.
4. **D4 (`W1-E7`, `MemoryFactMatrix` progressive row pagination):** Paginate the Structured Memory fact matrix view to an initial page of `MATRIX_ROWS_AT_ONCE = 50` rows with a Show More button reusing `language.structuredMemory.showMore(remaining)` (matching `FactsTab` list view's pattern without adding new i18n keys) and resetting visible count on filter/scope change. _(Alternative: keep all ≤ 256 rows rendered at once and only precompute per-row `holderStances` maps.)_

## Execution Notes for Slice Workers

- Follow `STRUCTURE.md` invariants: **`T5`** (describe current behavior and its reason in comments, test titles, and identifiers — keep `W1-D*`/`S1`/plan/audit labels out of code and test titles), **`V6`** (reproduce each defect in a failing test before fixing), **`T4`** (`pnpm format:changed --write && pnpm format:changed`), and **`V8`** (stay under the 2,500-line test file budget in `util/testInventory.mjs`; run `pnpm check:tests` whenever adding/moving/tagging tests).
- Stay strictly inside your slice's declared `Files` and `Tests & V6` files; do not edit plan files or `docs/plan/README.md`.

## Slices and Waves

| Slice   | Wave | Size         | Depends On | Items                                                                      | Summary                                                                                          |
| :------ | :--: | :----------- | :--------- | :------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------- |
| **S1**  |  1   | medium       | —          | `W1-D13`, `W1-D17`, `W1-D20`–`W1-D26`                                      | Settings root/width, i18n placeholder/CBS tokens, Settings pages A–M & translation cache import  |
| **S2**  |  1   | medium       | —          | `W1-D18`, `W1-D19`, `W1-D27`–`W1-D31`, `W1-D41`                            | Settings pages N–Z (`PluginSettings`, `TrafficPanel`, `StorageCleanup`, `PromptPreset`) & GUI    |
| **S3**  |  1   | medium       | —          | `W1-D14`, `W1-D32`, `W1-D33`, `W1-D37`, `W1-E2`, `W1-E5`                   | `Chat`/`Suggestion` guards, `PartialEditController` delegation/hide, `DropList`, `LoreOverride`  |
| **S4**  |  1   | medium       | —          | `W1-D42`–`W1-D47`, `W2-D19`, `W2-D20`, `W2-D22`–`W2-D24`                   | HypaV3 submodals, Playground MCP/Subtitle, Realm, `AlertComp`, `Checkpoints`, `Diff`, `ChatList` |
| **S5**  |  1   | medium       | —          | `W1-E1`, `W1-E6`, `W1-E7`, `W1-E8`                                         | Structured Memory UI perf: relationship graph skip/indexing, fact matrix windowing, threads scan |
| **S6**  |  2   | medium       | —          | `W2-D25`–`W2-D28`, `W2-D37`, `W2-E2`, `W3-D6`, `W3-D7`, `W3-D13`, `W3-D14` | Cards/modules imports, archive manifest chunking, Transformers disposal, prompt/zip conversion   |
| **S7**  |  2   | medium-large | —          | `W2-D14`–`W2-D16`, `W2-D18`, `W2-D30`–`W2-D36`, `W2-E4`                    | CBS stack/calc/codeblock, translation/DeepLX, `browserLog`, MCP clients, `detachedChatCache`     |
| **S8**  |  2   | small-medium | —          | `W3-D8`, `W3-D10`, `W3-E2`                                                 | `resourceSync` `trashTime` 409 create recovery & `refreshIdleSummaries` indexing, `charVersions` |
| **S9**  |  2   | small-medium | —          | `W3-D18`, `W4-D10`, `W4-D21`                                               | Prompt Snapshot & Cache Diff full-stack: trim classification, full ID storage, transitive sort   |
| **S10** |  2   | medium       | —          | `W4-D11`, `W4-D19`, `W4-D20`, `W4-D22`, `W4-D23`, `W4-D24`, `W4-E1`        | Server routes disk/length/locks, history `fields.message`, `exportScrub`, `oldJailbreak`, scan   |
| **S11** |  2   | medium-large | —          | `W4-D13`–`W4-D16`, `W4-D18`, `W4-D25`, `W4-D26`, `W4-E2`, `W4-E5`, `W4-E6` | Server triggers, embeddings cache write skip, HypaV3 selector perf, Structured Memory server     |
| **S12** |  3   | small        | `S1`–`S11` | Guide sync & full verification gate                                        | Update affected `docs/structure/` guides and run full V1/V4/V8/T4 + `pnpm build` gates           |

All 11 implementation slices (`S1`–`S11`) are 100% pairwise file-disjoint across both product and test files, and 100% product-file-disjoint from Phase 1. `S12` runs last across the merged tree.

---

### 1. S1 — Settings Root, i18n Help/Placeholders & Settings Pages A–M (_medium_)

Wave 1 (disjoint). Covers `W1-D13`, `W1-D17`, `W1-D20`, `W1-D21`, `W1-D22`, `W1-D23`, `W1-D24`, `W1-D25`, `W1-D26`.

- **Files:**
  - `src/lib/Setting/botpreset.svelte`
  - `src/lib/Setting/Settings.svelte`
  - `src/lang/vi.ts`
  - `src/lang/de.ts`
  - `src/lang/es.ts`
  - `src/lang/cn.ts`
  - `src/lang/zh-Hant.ts`
  - `src/lib/Setting/Pages/Display/CustomBackgroundToggle.svelte`
  - `src/lib/Setting/Pages/MemorySettings.svelte`
  - `src/lib/Setting/Pages/Module/ModuleSettings.svelte`
  - `src/ts/setting/translationSettingsData.ts`
  - `src/lib/Setting/Pages/ImageGenerationSettings.svelte`
- **Design:**
  - **`W1-D20` (`botpreset.svelte:408-413, 505-590`):** Call `e.preventDefault()` and `e.stopPropagation()` on `Enter` and `Space` keydown handlers for the 4 nested diff/copy/share/delete `role="button"` elements so keyboard activation does not bubble to the row preset button.
  - **`W1-D21` (`Settings.svelte:317-436`):** Bind a reactive `innerWidth` state (via `<svelte:window bind:innerWidth />` or matchMedia/resize listener) and derive `isWide = $derived(innerWidth >= 700)` matching `src/ts/router/router.svelte.ts:99` (`WIDE_SETTINGS_WIDTH = 700`) so resizing across 700 px stays synchronized with history/menu normalization.
  - **`W1-D22` (`src/lang/vi.ts:545, 552`):** Replace `${count}` with `{count}` in `playground.inlayDeleteMultipleConfirm` and `playground.inlayTotalAssets`.
  - **`W1-D23` (`de.ts`, `es.ts`, `vi.ts`, `cn.ts`, `zh-Hant.ts`):** Fix broken CBS/slot copy tokens against `src/lang/en.ts`: `{{solt::content}}` → `{{slot::content}}` (`de`/`es`/`vi`), `{{usuario}}` → `{{user}}` (`es`), `{{audio::<...}}` → `{{audio::<...>}}` (`cn`/`de`/`es`/`vi`/`zh-Hant`), and restore `{{slot}}` / remove corrupted `Zn**'always'**`·`*******` in `help.imggen` (`de`/`vi`).
  - **`W1-D13` (`CustomBackgroundToggle.svelte:12-26`):** Track a local `uploading` state (`check={uploading || settings.ui.customBackground !== ""}`) + generation token instead of writing sentinel `"-"` into `settings.ui.customBackground` prior to upload; wrap `selectSingleFile`/`saveImage` in `try/catch` (`alertError`) and discard late completions if the user toggled OFF or unmounted.
  - **`W1-D17` (`MemorySettings.svelte:163-204`):** Capture `const char = currentCharacter;`, `const maxLoreToken = char?.loreSettings?.tokenBudget ?? settings.providers.loreBookToken;`, and `const maxResponse = activePreset.maxResponse;` synchronously **before** `await estimateTemplateTokens()` so Svelte 5 tracks all three reactively, and guard `if (!Number.isFinite(maxContext) || maxContext <= 0) return 0;` (matching `hypaMaxContextUsable` at `:166`) to prevent `> 1` ratios on negative/non-finite `maxContext`.
  - **`W1-D24` (`ModuleSettings.svelte:186-198`):** Hide the character-conversion button for MCP modules (`{#if !rmodule.mcp}`) and wrap `convertModuleToCharacter(module)` in `try/catch` with `alertError`.
  - **`W1-D25` (`translationSettingsData.ts:315-326`):** Guard `if (data === null || typeof data !== "object" || Array.isArray(data))` before `Object.entries(data)` so JSON `null` files report `"Invalid JSON format"`.
  - **`W1-D26` (`ImageGenerationSettings.svelte:50-60`):** Wrap `await saveAsset(img.data)` inside `uploadImage()` in `try/catch` with `alertError` so failed uploads do not become unhandled rejections.
- **Tests & V6:**
  - `src/lib/Setting/botpreset.test.ts` & `src/lib/Setting/SettingsSections.test.ts`: test nested `Enter`/`Space` isolation and reactive `innerWidth` layout sync.
  - `src/ts/setting/languageSettingsData.svelte.test.ts`: assert `{count}` placeholders in `vi.ts` and intact CBS tokens across `de`/`es`/`vi`/`cn`/`zh-Hant`.
  - `src/lib/Setting/Pages/Display/CustomBackgroundToggle.test.ts` _(new)_: test upload failure leaves `customBackground` clean without `"-"` and toggling off mid-upload ignores late completion.
  - `src/lib/Setting/Pages/MemorySettings.maxMemoryEstimate.test.ts`, `src/lib/Setting/Pages/Module/ModuleSettings.test.ts`, `src/ts/setting/translationSettingsData.test.ts`, `src/lib/Setting/Pages/ImageGenerationSettings.test.ts`: cover reactive ratio updates + negative `maxContext`, hidden MCP convert button, `null` JSON import, and `saveAsset` error handling.
- **Checks:** `pnpm check:changed && pnpm check:tests && pnpm --silent test:agent src/lib/Setting/botpreset.test.ts src/lib/Setting/SettingsSections.test.ts src/ts/setting/languageSettingsData.svelte.test.ts src/lib/Setting/Pages/Display/CustomBackgroundToggle.test.ts src/lib/Setting/Pages/MemorySettings.maxMemoryEstimate.test.ts src/lib/Setting/Pages/Module/ModuleSettings.test.ts src/ts/setting/translationSettingsData.test.ts src/lib/Setting/Pages/ImageGenerationSettings.test.ts`

---

### 2. S2 — Settings Pages N–Z, Storage, Plugins & GUI Controls (_medium_)

Wave 1 (disjoint). Covers `W1-D18`, `W1-D19`, `W1-D27`, `W1-D28`, `W1-D29`, `W1-D30`, `W1-D31`, `W1-D41`.

- **Files:**
  - `src/lib/Setting/Pages/PluginSettings.svelte`
  - `src/lib/Setting/Pages/Advanced/SettingsExportButtons.svelte`
  - `src/lib/Setting/Pages/Storage/StorageCleanup.svelte`
  - `src/lib/UI/GUI/Button.svelte`
  - `src/lib/Setting/Pages/Advanced/TrafficPanel.svelte`
  - `src/lib/Setting/Pages/PromptPresetSettings.svelte`
  - `src/lib/UI/GUI/OptionalInput.svelte`
  - `src/lib/UI/PopupList.svelte`
- **Design:**
  - **`W1-D18` & `W1-D30` (`PluginSettings.svelte:461-535, 660-670`):**
    - Move `currentPluginProvider` cleanup inside `if (unowned)` and clear matching removed providers across **all** profiles in `settings.modelProfiles` (not only `activeMainProfile`, `D1`).
    - Add `e.stopPropagation()` to custom link `<a>` (`:494`), update button (`:510`), and active/inactive toggle button (`:525`) inside row headers so clicking them does not toggle the parameter drawer.
  - **`W1-D27` (`SettingsExportButtons.svelte:42-47`):** Wrap `await navigator.clipboard?.writeText(json)` in `try/catch` so non-HTTPS / denied-clipboard environments still complete with `alertNormal(language.settingsExported)` (`U3`).
  - **`W1-D28` (`StorageCleanup.svelte:124-126`, `Button.svelte:37`, D1):** Replace typo `bg-bg-selected` with `bg-selected` (`U1`) and update the pinned assertion in `src/lib/UI/GUI/guiRendering.test.ts:223`.
  - **`W1-D29` (`TrafficPanel.svelte:68-74, 104-136`):** Add a monotonic `refreshSeq` incremented by both `refresh()` and `clear()` so a slow `readTraffic()` response finishing after `clear()` or a newer `refresh()` is discarded.
  - **`W1-D31` (`PromptPresetSettings.svelte:638-665`):** Catch `img.decode()` failures with `alertError` (while retaining `URL.revokeObjectURL` in `finally`) and guard `const ctx = canvas.getContext("2d"); if (!ctx) { alertError(...); return; }` (`U3`).
  - **`W1-D41` (`OptionalInput.svelte:15-17, 50-55`):** Bind the boolean **True** button to `() => { value = true; }` and **False** button to `() => { value = false; }` instead of toggling `!value` on both.
  - **`W1-D19` (`PopupList.svelte:36-43`):** Replace `onMount(async () => ...)` with a synchronous `onMount(() => { let active = true; const timer = setTimeout(() => { if (active) document.addEventListener("click", close); }, 0); return () => { active = false; clearTimeout(timer); document.removeEventListener("click", close); }; })` (note Svelte ignores the returned cleanup of an `async` `onMount`) so fast mount/unmount never leaks a permanent document click handler.
- **Tests & V6:**
  - `src/lib/Setting/Pages/PluginSettings.uninstall.test.ts`: test duplicate plugin row keeps `currentPluginProvider`, last row clears both main and auxiliary profiles, and header link/update/toggle clicks do not toggle params (`W1-D18`, `W1-D30`).
  - `src/lib/Setting/Pages/Advanced/SettingsExportButtons.test.ts` _(new)_: test missing/rejecting `navigator.clipboard.writeText` still shows `alertNormal(language.settingsExported)` (`W1-D27`).
  - `src/lib/UI/GUI/guiRendering.test.ts` & `src/lib/Setting/Pages/Storage/StorageSettings.test.ts`: update `Button` assertion to `bg-selected`, verify `StorageCleanup` selected pill uses `bg-selected`, and verify `OptionalInput` True/False buttons set explicit values (`W1-D28`, `W1-D41`).
  - `src/lib/Setting/Pages/Advanced/TrafficPanel.test.ts`, `src/lib/Setting/Pages/PromptPresetSettings.cache.test.ts`, `src/lib/UI/PopupList.test.ts` _(new)_: verify `clear()` beats stale `refresh()`, `img.decode()` error / null 2d context alerts cleanly, and early `PopupList` unmount leaks zero document listeners.
- **Checks:** `pnpm check:changed && pnpm check:tests && pnpm --silent test:agent src/lib/Setting/Pages/PluginSettings.uninstall.test.ts src/lib/Setting/Pages/Advanced/SettingsExportButtons.test.ts src/lib/UI/GUI/guiRendering.test.ts src/lib/Setting/Pages/Storage/StorageSettings.test.ts src/lib/Setting/Pages/Advanced/TrafficPanel.test.ts src/lib/Setting/Pages/PromptPresetSettings.cache.test.ts src/lib/UI/PopupList.test.ts`

---

### 3. S3 — Chat Transcript, `PartialEditController` Cleanup/Delegation, `DropList` & `LoreOverrideList` (_medium_)

Wave 1 (disjoint). Covers `W1-D14`, `W1-D32`, `W1-D33`, `W1-D37`, `W1-E2`, `W1-E5`.

- **Files:**
  - `src/lib/ChatScreens/Chat.svelte`
  - `src/lib/ChatScreens/Suggestion.svelte`
  - `src/lib/ChatScreens/PartialEditController.svelte`
  - `src/lib/SideBars/DropList.svelte`
  - `src/lib/SideBars/LoreBook/LoreOverrideList.svelte`
- **Design:**
  - **`W1-D14` (`Chat.svelte:13, 234-236, 1373, 1948, 2998-3079`):** Replace remaining reads of module-level `selectedChat()` (`currentChat`) in `data-chat-id`, `isBookmarked`, `mobilechat` timestamp, `§playground` role badge, and `getCbsCondition()` role fallback with the row's own `displayedChat` (`D1`).
  - **`W1-D33` (`Chat.svelte:1240-1259`, `Suggestion.svelte:254-263, 688-696`):** Capture `chatOwnerToken` before `await alertConfirm` in `Chat.requestRetranslation` (also verifying `!popupEditorsDestroyed`) and in `Suggestion` reroll handler, aborting if owner changed. In `Suggestion.svelte:692`, only clear `suggestMessages = []` **after** `requestSuggestions()` passes its `generatingSelectedChat`/`isChatBehind`/`auxRequestRefusal()` pre-checks.
  - **`W1-D32` & `W1-E2` (`PartialEditController.svelte:182-273, 582-779`):**
    - Call `hideBlockButton()` / `hideDragButton()` inside the `$effect` cleanup whenever `blockEditEnabled` or `dragEditEnabled` turns off so floating buttons never linger on `document.body`.
    - Replace per-instance `document` `mousemove`, capture `scroll`, `selectionchange`, and `mousedown` registrations with a single shared module-level registry/dispatcher (`<script module>`) that attaches each document listener once while active controllers exist and dispatches only to the owning/target controller (or active hovered/selected row), removing O(visible rows) hot-path work.
  - **`W1-D37` (`DropList.svelte:16-46`):** Guard `if (list.length <= 1) return;` in Up/Down swap handlers so single-element lists never introduce `undefined` entries.
  - **`W1-E5` (`LoreOverrideList.svelte:174-216, 300-303, 482-483`):** Precompute a single `$derived` map from folder key → `{ changedCount, activeCount }` bottom-up across the folder tree instead of invoking `membersOf([book.key])` twice on every rendered folder row.
- **Tests & V6:**
  - `src/lib/ChatScreens/Chat.controls.test.ts` (avoid growing 2017-line `Chat.test.ts`) & `src/lib/ChatScreens/Suggestion.svelte.test.ts`: verify `displayedChat` binding for standalone/rebound rows, owner-token cancellation after confirm, and preserved `suggestMessages` on refused reroll (`W1-D14`, `W1-D33`).
  - `src/lib/ChatScreens/PartialEditController.test.ts`: verify toggling `blockEditEnabled`/`dragEditEnabled` off hides active floating buttons and mounting N controllers registers only 1 shared `document` listener per event type (`W1-D32`, `W1-E2`).
  - `src/lib/SideBars/DropList.test.ts` _(new)_ & `src/lib/SideBars/LoreBook/LoreOverrideList.test.ts`: verify length-1 Up/Down is a clean no-op and precomputed folder counts match nested folders accurately (`W1-D37`, `W1-E5`).
- **Checks:** `pnpm check:changed && pnpm check:tests && pnpm --silent test:agent src/lib/ChatScreens/Chat.controls.test.ts src/lib/ChatScreens/Suggestion.svelte.test.ts src/lib/ChatScreens/PartialEditController.test.ts src/lib/SideBars/DropList.test.ts src/lib/SideBars/LoreBook/LoreOverrideList.test.ts`

---

### 4. S4 — Modals, Playground, HypaV3 Subcomponents & Realm UI (_medium_)

Wave 1 (disjoint). Covers `W1-D42`, `W1-D43`, `W1-D44`, `W1-D45`, `W1-D46`, `W1-D47`, `W2-D19`, `W2-D20`, `W2-D22`, `W2-D23`, `W2-D24`.

- **Files:**
  - `src/lib/Others/HypaV3Modal/tag-manager-modal.svelte`
  - `src/lib/Others/HypaV3Modal/modal-header.svelte`
  - `src/lib/Playground/PlaygroundMCP.svelte`
  - `src/lib/Playground/PlaygroundSubtitle.svelte`
  - `src/lib/UI/Realm/RealmMain.svelte`
  - `src/lib/UI/Realm/RealmPopUp.svelte`
  - `src/lib/Others/AlertComp.svelte`
  - `src/lib/Others/ChatCheckpointsDialog.svelte`
  - `src/lib/Others/PromptDiffModal.svelte`
  - `src/lib/Others/ChatList.svelte`
- **Design:**
  - **`W1-D42` (`tag-manager-modal.svelte:51-54, 117-147`):** Use a dedicated local `newTagName` state for the "Add New Tag" input, keeping `tagManagerState.editingTag` exclusively for inline tag editing.
  - **`W1-D43` (`modal-header.svelte:53-73`):** Re-check `if (searchState?.ref)` after `await tick()` in `toggleSearch()`.
  - **`W1-D44` (`PlaygroundMCP.svelte:16-46`):** Wrap `JSON.parse(toolInputs[tool.name] || "{}")` in `try/catch` (showing error output / `alertError`), and guard `refresh()` against overlapping runs and rejected fetches.
  - **`W1-D45` (`PlaygroundSubtitle.svelte:253-255, 421, 536-547`):** Detect actual media MIME type in Whisper mode (mirroring LLM mode `:253-255`) instead of hardcoding `audio/wav`, and skip blocks without `" --> "` (such as `NOTE` comments) in `webVttToSrt()`.
  - **`W1-D46` (`RealmMain.svelte:46-53, 107-110, 218-222, 248-259`):** Ignore empty/cancelled `alertInput`, wrap `new URL(input)` in `try/catch` (`alertError`), add a sequence guard to `getHub()` so stale responses cannot overwrite newer queries, reset `page = 0` on NSFW toggle, and add `e.stopPropagation()` to the menu modal card (`:222`).
  - **`W1-D47` (`RealmPopUp.svelte:28-36, 81-104`):** Add `e.stopPropagation()` to the dialog card container (`:36`) and badge buttons (`:81-104`).
  - **`W2-D19` (`AlertComp.svelte:1180-1187`):** Fix class typo `x-50` → `z-50` on the branch modal close button wrapper.
  - **`W2-D20` (`ChatCheckpointsDialog.svelte:189-195`):** Trigger `loadChangedConfirm` whenever `currentRevision !== revisionBefore` (including when `revisionBefore === null && currentRevision !== null` because a revision arrived during confirmation, `D4`).
  - **`W2-D22` & `W2-D23` (`PromptDiffModal.svelte:24-27, 256, 485-500, 1275-1293`):** Replace `class="hidden"` on toolbar radio `<input>`s with `class="sr-only"` (preserving keyboard Tab navigation + focus ring on parent label), and wrap `import("diff")` / `recomputeDiff` with error handling that clears `diffModulePromise = null` on rejection so retries work.
  - **`W2-D24` (`ChatList.svelte:17-23, 39-82`):** Add `(chat.id)` key to `{#each chats as chat (chat.id)}` and guard `if (!currentCharacter) return;` at `:55` and `:82` (matching `:95`).
- **Tests & V6:**
  - `src/lib/Others/HypaV3Modal/modalControls.test.ts` _(new)_: test separated Add/Edit tag inputs and `toggleSearch()` after `searchState` becomes `null` (`W1-D42`, `W1-D43`).
  - `src/lib/Playground/PlaygroundMCP.test.ts` _(new)_ & `src/lib/Playground/PlaygroundSubtitle.test.ts`: test malformed tool JSON + `refresh()` guard, Whisper video MIME preview, and WebVTT `NOTE` blocks (`W1-D44`, `W1-D45`).
  - `src/lib/UI/Realm/RealmMain.test.ts`: test cancelled/malformed import URL, `getHub()` stale-response guard, NSFW `page = 0`, menu & `RealmPopUp` `stopPropagation` (`W1-D46`, `W1-D47`).
  - `src/lib/Others/AlertComp.test.ts`, `src/lib/Others/ChatCheckpointsDialog.test.ts`, `src/lib/Others/PromptDiffModal.escape.test.ts`, `src/lib/Others/ChatList.test.ts` _(new)_: cover `z-50` close button, `null → R2` checkpoint load confirm, `sr-only` radios + `import("diff")` rejection retry, and keyed `ChatList` + null `currentCharacter` guard.
- **Checks:** `pnpm check:changed && pnpm check:tests && pnpm --silent test:agent src/lib/Others/HypaV3Modal/modalControls.test.ts src/lib/Playground/PlaygroundMCP.test.ts src/lib/Playground/PlaygroundSubtitle.test.ts src/lib/UI/Realm/RealmMain.test.ts src/lib/Others/AlertComp.test.ts src/lib/Others/ChatCheckpointsDialog.test.ts src/lib/Others/PromptDiffModal.escape.test.ts src/lib/Others/ChatList.test.ts`

---

### 5. S5 — Structured Memory UI Performance (_medium_)

Wave 1 (disjoint). Covers `W1-E1`, `W1-E6`, `W1-E7`, `W1-E8`.

- **Files:**
  - `src/lib/Others/StructuredMemory/MemoryRelationshipGraph.svelte`
  - `src/lib/Others/StructuredMemory/relationshipGraph.ts`
  - `src/lib/Others/StructuredMemory/FactsTab.svelte`
  - `src/lib/Others/StructuredMemory/MemoryFactMatrix.svelte`
  - `src/lib/Others/StructuredMemory/ThreadsTab.svelte`
- **Design:**
  - **`W1-E1` (`MemoryRelationshipGraph.svelte:137-159`, `relationshipGraph.ts:280-319`):** Split topology assembly from force-layout simulation (or accept an optional `reusePositions?: ReadonlyMap<string, { x: number; y: number }>` in `buildRelationshipGraph`), checking `keepLayout` **before** running the 180-tick $O(V^2)$ force simulation so unchanged-topology refreshes/filter toggles perform zero wasted `Math.hypot` ticks.
  - **`W1-E6` (`MemoryRelationshipGraph.svelte:84-94, 217-224, 433, 456`):** Precompute a `$derived` `pairByKey: Map<string, GraphPair>` (and `connectedNodesByPair` / `pairsByNode`) so `nodeOpacity(node)` is $O(1)$ per node on hover instead of $2 \times V \times P$ `graph.pairs.find` scans, and cache flattened/sorted `counterparties` via `$derived` keyed on `graph` + selection.
  - **`W1-E7` (`FactsTab.svelte:792-793`, `MemoryFactMatrix.svelte:55-61, 116-146`, D4):** Apply progressive row pagination to the matrix view (`MATRIX_ROWS_AT_ONCE = 50`, resetting on `facts`/`scope` changes and reusing `language.structuredMemory.showMore(remaining)` with zero new i18n keys) and precompute `holderStances` per visible row via `$derived` instead of allocating a fresh `Map` per row on every render.
  - **`W1-E8` (`ThreadsTab.svelte:144-148`):** Replace `eligibleHistory(messages).messages.at(-1)?.chatId` with a direct reverse scan finding the last eligible message ID in $O(1)$ amortized (respecting `allBefore` boundary semantics from `shared/eligibleHistory.ts` without cloning/reversing the whole chat history).
- **Tests & V6:**
  - `src/lib/Others/StructuredMemory/relationshipGraph.test.ts`: verify `keepLayout` refresh skips the 180-tick layout loop (`Math.hypot` / layout ticks === 0) while preserving exact coordinates, and verify hover `nodeOpacity` + `counterparties` match previous behavior (`W1-E1`, `W1-E6`).
  - `src/lib/Others/StructuredMemory/StructuredMemoryPanel.facts.test.ts`: verify fact matrix renders bounded rows initially with working show-more expansion and identical cell stance values (`W1-E7`).
  - `src/lib/Others/StructuredMemory/StructuredMemoryPanel.threads.test.ts`: verify reverse last-eligible-ID lookup matches `eligibleHistory(messages).at(-1)?.chatId` including `allBefore`/disabled-message edge cases (`W1-E8`).
- **Checks:** `pnpm check:changed && pnpm --silent test:agent src/lib/Others/StructuredMemory/relationshipGraph.test.ts src/lib/Others/StructuredMemory/StructuredMemoryPanel.facts.test.ts src/lib/Others/StructuredMemory/StructuredMemoryPanel.threads.test.ts`

---

### 6. S6 — Cards, Modules, Archive Manifest Stream, Transformers Lifecycle, Prompt & Zip (_medium_)

Wave 2 (disjoint). Covers `W2-D25`, `W2-D26`, `W2-D27`, `W2-D28`, `W2-D37`, `W2-E2`, `W3-D6`, `W3-D7`, `W3-D13`, `W3-D14`.

- **Files:**
  - `src/ts/characterCards.ts`
  - `src/ts/process/modules.ts`
  - `src/ts/drive/backuplocal.ts`
  - `src/ts/process/transformers.ts`
  - `src/ts/process/prompt.ts`
  - `src/ts/process/processzip.ts`
- **Design:**
  - **`W2-D25` (`characterCards.ts:181-191, 207-228, 294, 316-318, 367-369`):** Normalize file extension checks with `.toLowerCase()` in `importCharacterProcess` (`.json`, `.charx`, `.jpg`, `.jpeg`, `.png`) and increment `incrementStatic("imports")` only after a supported format is matched/succeeded.
  - **`W2-D26` (`characterCards.ts:1319-1331`):** Guard `const comma = uri.indexOf(","); if (comma === -1) continue; const b64 = uri.slice(comma + 1);` so malformed comma-less `data:` URIs in V3 assets skip cleanly instead of aborting the whole card import.
  - **`W2-D27` (`characterCards.ts:1218, 1317-1318, 1356-1374`):** When `uri === "ccdefault:"` and `im` is `undefined` (portrait-less V3 JSON), skip pushing `undefined` into `emotions`/`extAssets`/`ccAssets` (or fall back to `""` only when valid) so later V3 export never throws `isKnownUri(undefined)`.
  - **`W2-D28` (`characterCards.ts:2472-2486`):** Initialize `data.data.extensions ??= {};` before `data.data.extensions.risuRealmImportId = id` in `downloadRisuHub` legacy JSON branch.
  - **`W2-D37` (`src/ts/process/modules.ts:243-257, 277-288`):** Bounds-check `pos` against `buf.length` before `readByte()`, `readLength()` (`pos + 4 <= buf.length`), and `readData(len)` (`len >= 0 && pos + len <= buf.length`) in `readModule`'s asset loop; on truncated/corrupt input, alert `language.errors.noData` and return `undefined` instead of throwing `RangeError`.
  - **`W2-E2` (`src/ts/drive/backuplocal.ts:119-128, 154-166`):** Collect incoming manifest chunks into `chunks: Uint8Array[]` + `totalBytes` until the archive header length is available, then perform a single exact-size concatenation before `tryReadManifest` ($O(N)$ instead of $O(N^2)$).
  - **`W3-D6` & `W3-D7` (`src/ts/process/transformers.ts:27, 132-199`):**
    - For `runEmbedding`, track active inference count (`inUse`) and a load generation on the cached extractor: defer `.dispose()` on an evicted pipeline until its last in-flight call finishes (`inUse === 0`), and dispose any superseded pipeline produced by an overlapping load.
    - For `runVITS`, track the active `(modelKey, synthesizer)` with the same ref-counted/deferred `dispose()` and clean stale entries from `tfMap` when switching models or superseding overlapping loads.
  - **`W3-D13` (`src/ts/process/prompt.ts:68, 222, 247, 257`):** Guard `const samplers = Array.isArray(data.samplers) ? data.samplers : [];` in `promptConvertion` before `.includes(...)`.
  - **`W3-D14` (`src/ts/process/processzip.ts:35, 103-107`):** Check `if (!blob) throw new Error("Failed to encode JPEG image");` (or handle null cleanly) after `canvas.toBlob` in `CharXWriter.writeJpeg`, and assign `type: "image/jpeg"` for `.jpg`/`.jpeg` entries in `processZip` (`:35`).
- **Tests & V6:**
  - `src/ts/characterCardsImport.test.ts` & `src/ts/characterCardsRealmImport.test.ts`: cover uppercase `.PNG`/`.CHARX`/`.JSON` drop import, comma-less `data:` URI, leading `ccdefault:` without portrait + V3 export round-trip, and `downloadRisuHub` JSON without `extensions` (`W2-D25`–`W2-D28`).
  - `src/ts/process/modulesImport.test.ts`, `src/ts/drive/backuplocal.test.ts`, `src/ts/process/transformers.test.ts`, `src/lib/Playground/ToolConversion.test.ts`, `src/ts/process/zipFile.test.ts`: cover truncated `.risum` bounds check, chunked manifest streaming, `runEmbedding`/`runVITS` concurrent switch + `dispose()` lifecycle, `PARAMETERS` JSON without `samplers`, and null `toBlob` + `.jpg` MIME type.
- **Checks:** `pnpm check:changed && pnpm --silent test:agent src/ts/characterCardsImport.test.ts src/ts/characterCardsRealmImport.test.ts src/ts/process/modulesImport.test.ts src/ts/drive/backuplocal.test.ts src/ts/process/transformers.test.ts src/lib/Playground/ToolConversion.test.ts src/ts/process/zipFile.test.ts`

---

### 7. S7 — CBS Engine, Translation/DeepLX, `browserLog`, MCP Clients & `detachedChatCache` (_medium-large_)

Wave 2 (disjoint). Covers `W2-D14`, `W2-D15`, `W2-D16`, `W2-D18`, `W2-D30`, `W2-D31`, `W2-D32`, `W2-D33`, `W2-D34`, `W2-D35`, `W2-D36`, `W2-E4`.

- **Files:**
  - `shared/cbs/evaluator.ts`
  - `shared/cbs/calc.ts`
  - `shared/cbs/registry.ts`
  - `src/ts/parser/parser.svelte.ts`
  - `src/ts/translator/storedTranslation.svelte.ts`
  - `src/ts/translator/translator.ts`
  - `src/ts/diagnostics/browserLog.ts`
  - `src/ts/process/mcp/risuaccess/host.ts`
  - `server/src/mcp/internal.ts`
  - `src/ts/process/mcp/mcplib.ts`
  - `src/ts/process/mcp/filesystemclient.ts`
  - `src/ts/plugins/apiV3/detachedChatCache.ts`
- **Design:**
  - **`W2-D14` (`shared/cbs/evaluator.ts:784-1053`):** Grow `stackType` dynamically (double `Uint8Array` capacity whenever `nested.length >= stackType.length`) instead of silently dropping writes past fixed index 511.
  - **`W2-D15` (`shared/cbs/calc.ts:61, 89`):** Replace `if (parseFloat(token) || token === "0")` with a helper `isNumericToken(token)` (`!Number.isNaN(parseFloat(token))`) in both `toRPN` and `calculateRPN` so `0.0`, `-0`, `00`, `.0`, and `0e5` evaluate numerically instead of producing `NaN`.
  - **`W2-D16` (`shared/cbs/registry.ts:2348-2358`, `src/ts/parser/parser.svelte.ts:353-375, 559-563`):** The server evaluates this macro too: every send writes the evaluated text back into the stored messages (`server/src/prompt/runner.ts:1527-1553`) and into the prompt (`server/src/prompt/assemble.ts`). So the fix is in the display, and the registry's output stays readable HTML text (no percent-encoding or extra attribute there; the 1-arg `<pre><code>...</code></pre>` branch is untouched):
    - In `shared/cbs/registry.ts`, the 2-arg branch keeps the entity-escaped body and first makes it lossless: `&` becomes `&amp;` only where it starts one of the four entities the branch writes, with any number of `amp;` before it (`/&(?=(?:amp;)*(?:lt|gt|quot|#39);)/g`). Every other body keeps today's bytes, so stored messages and prompts change only for code that holds such an entity as literal text. `lang` becomes `none` when it is empty or holds a character that breaks the tag (`"`, `<`, `>`, a curly quote, `$`, a line break); any other value stays as written (stripping would turn `c#` into `c`).
    - In `renderHighlightableMarkdown`, take each 2-arg body out of `data` before Markdown runs (which would apply smart quotes, `breaks`, emphasis, and a second escape to it), decode it in one pass (`&amp;` before one of those entities to `&`, then the four entities), and give the decoded text, after `risuUnescape`, to `hljs.highlight` / `md.utils.escapeHtml` once. A message whose macro was evaluated and stored earlier then displays correctly too. When highlight.js cannot be loaded, show the escaped plain code. Existing fenced blocks keep their behavior, and a placeholder tag typed as literal text inside a fence or inline code still shows as it does today, without a trace of the temporary form. No raw message text may throw out of this path.
  - **`W2-D18` (`src/ts/translator/storedTranslation.svelte.ts:468-474, 530-533, 609-625`):** Pass the originally captured `handEdit` into the recursive `force: true` retry after `409 staleEditedTranslation` confirmation so a concurrent manual edit `E2` arriving while the dialog was open still triggers the `!isEqual(saved.translation, handEdit)` preservation guard. One exception: the server answers this 409 only for an edit of an older text, which this tab often does not hold yet, so when the captured `handEdit` is undefined and the edit that arrived has a `sourceHash` other than the current text's, it is the edit the user just agreed to replace, and the request goes on. An edit made on the current text stays protected.
  - **`W2-D34` & `W2-D36` (`src/ts/translator/translator.ts:125, 231-236, 385, 413, 546-591`):**
    - Replace the scalar `waitTrans === slot + 3000` refund check with an ordered queue/list of active pending DeepLX slot reservations so aborting a batch of queued requests releases every cancelled slot (shrinking `waitTrans` to the last remaining live waiter, but never below the last started slot + 3000 ms, so the spacing between sent requests holds).
    - Format non-string DeepL/DeepLX error payloads with `typeof data === "string" ? data : JSON.stringify(data)` (never `"[object Object]"`), and validate HTTP 200 payload shapes (`typeof f.data?.translations?.[0]?.text === "string"` for DeepL, `typeof f.data?.data === "string"` for DeepLX) returning `"ERR::..."` instead of throwing `TypeError`.
  - **`W2-D35` (`src/ts/diagnostics/browserLog.ts:132-206`):** Assign each active wrapper session an incrementing `wrapGeneration` (checked inside every wrapper closure) so an old wrapper left behind by an external console wrapper becomes a no-op once capturing is disabled or re-enabled with a newer wrapper.
  - **`W2-D30` (`src/ts/process/mcp/risuaccess/host.ts:165`, `server/src/mcp/internal.ts:373`):** Use function replacers `.replace("{{tool}}", () => tool).replace("{{action}}", () => action)` (matching `filesystemclient.ts:69`) so `$&`/`$'`/`` $` ``/`$$` in names never distort consent prompts.
  - **`W2-D31` & `W2-D32` (`src/ts/process/mcp/mcplib.ts:482-500, 736-742, 900-913`):** Validate `typeof tokenData?.access_token === "string" && tokenData.access_token !== ""` in `runOAuthLogin` before persisting tokens or setting `this.accessToken`; call `response.body?.cancel().catch(() => {})`, without awaiting it as the file does elsewhere, on `Invalid Content-Type` and mismatched `readStatus` error responses.
  - **`W2-D33` (`src/ts/process/mcp/filesystemclient.ts:590-593, 817-821`):** Wrap `writable.write(...)`/`writable.close()` in `try/catch` that calls `await writable.abort().catch(() => {})` before rethrowing so swap files and FS locks are released immediately on write errors.
  - **`W2-E4` (`src/ts/plugins/apiV3/detachedChatCache.ts:231-273`):** Refresh changed Structured Memory projections with bounded concurrency (`CONCURRENCY = 4`, sharing the same `MEMORY_REFRESH_DEADLINE_MS` abort signal, matching `v3.svelte.ts:1842-1846`) instead of strictly sequential 1-by-1 HTTP GETs.
- **Tests & V6:**
  - `src/ts/parser/tests/cbs/limits.test.ts`, `server/src/tests/cbs.test.ts`, & `src/ts/parser/tests/parseMarkdownLifetime.test.ts`: test nesting depth >= 520 preserves `{{#if 0}}...{{/if}}` without leak (`W2-D14`), test `calcString` with `0.0`/`-0`/`00`/`.0`/`0e5` (`W2-D15`), and test 2-arg `{{codeblock::js::a < b && "c"\n**bold**}}` (plus `none`, a `lang` that is empty or breaks the tag such as `{{codeblock::::x}}`, `{{codeblock::"<>"::x}}`, and `{{codeblock::js”::x}}`, `c#`, an empty code body, CBS-escaped braces `{{codeblock::js::{{#escape}}const x = { a: (1) };{{/escape}}}}`, literal `&lt;` / `&amp;lt;` / `&amp;` in the code, lone surrogates, `risuerror`, and an embedded `</pre-hljs-placeholder>`) through `risuChatParser` + `ParseMarkdown` renders the exact literal text escaped once, without smart-quote, PUA, or markdown corruption, both from the macro and from its stored evaluated text; the registry output of ordinary code stays the entity-escaped text it is today (`W2-D16`).
  - `src/ts/translator/storedTranslation.test.ts`, `src/ts/translator/translatorLLM.test.ts` & `src/ts/translator/translateHtmlWorkers.test.ts`: test 409 confirmation preserves concurrent `E2` hand edit and replaces the older edit it asked about when that edit arrives during the dialog (`W2-D18`), batch-aborted DeepLX requests leave zero ghost wait (`W2-D34`), and structured DeepL/DeepLX errors + malformed 200 payloads format cleanly (`W2-D36`).
  - `src/ts/diagnostics/browserLog.test.ts`: test external `console.log` wrapper + disable/re-enable records each line once (`W2-D35`).
  - `src/ts/process/mcp/tests/mcplib.test.ts`, `src/ts/process/mcp/tests/filesystemclient.test.ts`, `src/ts/process/mcp/risuaccess/tests/characters.test.ts`, `server/src/tests/mcpInternal.test.ts`: test `$&`/`$$` consent prompt fidelity (`W2-D30`), invalid OAuth `access_token` rejection + cancelled error response bodies (`W2-D31`, `W2-D32`), and `writable.abort()` on write/copy failure (`W2-D33`).
  - `src/ts/plugins/apiV3/detachedChatCache.test.ts` _(new; avoids growing 2122-line `getDatabaseDetached.test.ts`)_: verify concurrent bounded refresh completes multiple projections within deadline (`W2-E4`).
- **Checks:** `pnpm check:changed && pnpm check:tests && pnpm --silent test:agent src/ts/parser/tests/cbs/limits.test.ts server/src/tests/cbs.test.ts src/ts/parser/tests/parseMarkdownLifetime.test.ts src/ts/translator/storedTranslation.test.ts src/ts/translator/translatorLLM.test.ts src/ts/translator/translateHtmlWorkers.test.ts src/ts/diagnostics/browserLog.test.ts src/ts/process/mcp/tests/mcplib.test.ts src/ts/process/mcp/tests/filesystemclient.test.ts src/ts/process/mcp/risuaccess/tests/characters.test.ts server/src/tests/mcpInternal.test.ts src/ts/plugins/apiV3/detachedChatCache.test.ts`

---

### 8. S8 — Client Sync (`resourceSync`) & Character Versions (`characterVersions`) (_small-medium_)

Wave 2 (disjoint). Covers `W3-D8`, `W3-D10`, `W3-E2`.

- **Files:**
  - `src/ts/storage/resourceSync.svelte.ts`
  - `src/ts/storage/characterVersions.svelte.ts`
- **Design:**
  - **`W3-D8` (`src/ts/storage/resourceSync.svelte.ts:3655-3673, 4927-4938`):** When the conflict read of a retried `characters` create (`baseRevision === null`, 200 lost, then 409) returns the record this client sent, recognize the server-clock `trashTime` (`ownCharacterTrashTime`): if both the sent create and the server record carry valid `isValidCharacterTrashTime(...)` marks and match on every other field (`sameJson` after aligning `trashTime`), it is our own committed create, not a foreign ID collision, so `forgetCharacter` is not called (`D4`). Settle it as the 200 path does: keep the sent text in `persisted` at the server's revision and add the id to `characterTrashReadbacks`, which aligns the mirror and the saved text to the server's mark (the `listRefresh` is already queued there). Saving the server's text instead would make the mirror's older mark look like a local edit, which holds back live updates and can end a merge in a conflict. `adoptInDoubt` stays as it is: an in-doubt create is always resent with the text first sent (`resendInDoubt`), so the direct comparison covers it.
  - **`W3-E2` (`src/ts/storage/resourceSync.svelte.ts:5446-5471`):** Replace `ids.includes(ref.chaId)`, `eligible.some(ref => ref.chaId === id)`, and `named.chatSummaries.find(...)` inside `refreshIdleSummaries` with `Set<string>` and `Map<string, ...>` lookups ($O(N + M)$ instead of $O(W^2)$).
  - **`W3-D10` (`src/ts/storage/characterVersions.svelte.ts:604-625`):** After the retry loop's final `await` (`round === 3`), re-verify `now = untrack(() => headOf(ref.chaId))` and `currentPin = now && now.type !== "group" ? untrack(() => chatVersionPin(ref)) : undefined` before calling `belongsTo(record, head)`:
    - if `!now`, return `{}` (avoiding `DetachedWrapperError` on detached `head`);
    - if `now.type === "group"` or `currentPin === undefined`, return `{ character: now }`;
    - if `!Object.is(now, head) || currentPin !== versionId`, return what the version cache says for `(now, currentPin)` (`resolvedEffectiveCharacterNow(ref)`, which also covers the two cases above), and reject when it is `unresolved`, as a failed read does — never returning stale `{ character: effectiveView(head, record), versionId }` (`U5`), and never `missingVersionId` for a snapshot that is only not loaded: that value means the snapshot is gone, and its callers tell the user it was deleted.
- **Tests & V6:**
  - `src/ts/storage/tests/resourceSyncLive.characters.test.ts`: reproduce `W3-D8` (200 lost → 409 retry on `trashTime` character create) asserting zero `alertReloadNotice`, zero conflict draft, and preserved local chats.
  - `src/ts/storage/tests/resourceSyncRefresh.test.ts`: test `refreshIdleSummaries` with multi-character summary batches produces identical results without quadratic scans (`W3-E2`).
  - `src/ts/storage/tests/characterVersions.test.ts`: test 4th-round character deletion does not throw `DetachedWrapperError`, 4th-round repin/unpin does not return stale `versionId`, and a 4th-round repin to a snapshot that is not loaded rejects instead of reporting it as gone (`W3-D10`).
- **Checks:** `pnpm check:changed && pnpm --silent test:agent src/ts/storage/tests/resourceSyncLive.characters.test.ts src/ts/storage/tests/resourceSyncRefresh.test.ts src/ts/storage/tests/characterVersions.test.ts`

---

### 9. S9 — Prompt Snapshot & Cache Diff Full-Stack (_small-medium_)

Wave 2 (disjoint). Covers `W3-D18`, `W4-D10`, `W4-D21`.

- **Files:**
  - `shared/promptCacheDiff.ts`
  - `server/src/data/promptSnapshots.ts`
  - `server/src/routes/promptSnapshots.ts`
- **Design:**
  - **`W3-D18` (`shared/promptCacheDiff.ts:530-560, 731-775, 827-828, 899-911`):**
    - In `detectLeadingTurnTrim`, require `bTurnStart === fromIndex` (confirming the first divergence actually starts at a conversation turn rather than a preceding `system`/`tools`/`meta` segment) before classifying as `context_trimmed`.
    - Map turn-based shift counts cleanly to raw segment indices (or pair turn segments directly by turn position rather than adding a turn-only `shift` onto raw segment indices that may interleave non-turn segments).
  - **`W4-D10` (`server/src/data/promptSnapshots.ts:85-103, 256-268, 289-313`):** Store full validated `cha_id` and `chat_id` (up to `MAX_RESOURCE_ID_LENGTH = 512` code units, matching `shared/resources.ts:83` and `listByChat`/`deleteByChat`/`pruneChat`) instead of truncating with `boundShort(..., 256)` on insert.
  - **`W4-D21` (`server/src/routes/promptSnapshots.ts:145-164`, D3):** Replace the non-transitive mixed comparator with a total-order sort: sort live items (`messageIndex !== null`) by `(messageIndex, createdAt, requestId)`, assign each live item a monotonic `effectiveTime = Math.max(runningMax, item.createdAt)` (and detached items `effectiveTime = item.createdAt`), then sort all items by `(effectiveTime, isDetached, messageIndex ?? 0, createdAt, requestId)`.
- **Tests & V6:**
  - `shared/tests/promptCacheDiff.test.ts`: test simultaneous `System Instruction` edit + turn trim is not misclassified as `context_trimmed` with misaligned turn pairings, and test interleaved non-turn segments after `bTurnStart` (`W3-D18`).
  - `server/src/tests/promptSnapshots.test.ts`: test 300-char ASCII and 100-char Hangul (300 UTF-8 bytes) `chaId`/`chatId` prune, list, and delete consistently (`W4-D10`), and test mixed live (`messageIndex` out of `createdAt` order) + detached (`messageIndex: null`) items satisfy strict transitivity across all permutations (`W4-D21`).
- **Checks:** `pnpm check:changed && pnpm --silent test:agent shared/tests/promptCacheDiff.test.ts server/src/tests/promptSnapshots.test.ts`

---

### 10. S10 — Server Routes Hardening, History Validation, `exportScrub` Limits, Upstream Migration & Asset Scan Perf (_medium_)

Wave 2 (disjoint). Covers `W4-D11`, `W4-D19`, `W4-D20`, `W4-D22`, `W4-D23`, `W4-D24`, `W4-E1`.

- **Files:**
  - `server/src/routes/backupsUpstream.ts`
  - `server/src/routes/importCharx.ts`
  - `server/src/routes/storage.ts`
  - `server/src/routes/importModule.ts`
  - `server/src/routes/importPng.ts`
  - `server/src/routes/importRealm.ts`
  - `server/src/data/chatHistoryFile/validate.ts`
  - `server/src/data/exportScrub/runner.ts`
  - `server/src/data/exportScrub/worker.ts`
  - `server/src/data/upstream/importDatabase.ts`
  - `server/src/data/resourceStore.ts`
- **Design:**
  - **`W4-D19` (`backupsUpstream.ts:298-332`, `importCharx.ts:135-140, 474-482`):** Validate `const declared = declaredLength === null ? Number.NaN : Number(declaredLength); if (Number.isFinite(declared) && declared >= 0) await ensureFreeSpace(...)` (matching `backups.ts:518-524` and `chatHistory.ts:767-772`) so malformed/negative `Content-Length` never throws unhandled HTTP 500.
  - **`W4-D20` (`server/src/routes/storage.ts:701-711`):** Wrap `GET /api/remove`'s `fs.rm(fullPath)` and `assetVerification.forgetVerification(fullPath)` inside `withAssetLocks([fullPath], async () => { ... })`, matching `/api/write` and `/api/assets/*`.
  - **`W4-D22` (`importModule.ts:86-150, 265-273`, `importPng.ts:162-245`, `importRealm.ts:239-270, 629-638`):** Add `ensureFreeSpace` prechecks (`beforeSpool` with finite non-negative `Content-Length` guard, plus before asset/staging writes) and map `InsufficientStorageError` → HTTP `507` consistently with `importCharx.ts` and `backups.ts`.
  - **`W4-D11` (`server/src/data/chatHistoryFile/validate.ts:470-474, 516-522`):** Reject history capture rows where `Object.hasOwn(fields, "message")` during `validateChatHistoryFile` so captures that `openCapture` would refuse as `"corrupt"` are never installed.
  - **`W4-D23` (`server/src/data/exportScrub/runner.ts:16, 53`, `worker.ts:75-81, 91-120`):** Pass `resourceLimits` to `new Worker(...)` and map `ERR_WORKER_OUT_OF_MEMORY` cleanly in `runner.ts` (matching sibling runners in `restore`/`upstream`/`chatHistoryFile`), and bound nested `JSON.parse` recursion depth to 2 in `worker.ts` (matching `server/src/data/upstream/assetReferences.ts:16-17`).
  - **`W4-D24` (`server/src/data/upstream/importDatabase.ts:477-482`, D2):** Change `if (root.mainPrompt === oldJailbreak) { root.mainPrompt = defaultJailbreak; }` to `if (root.jailbreak === oldJailbreak) { root.jailbreak = defaultJailbreak; }`.
  - **`W4-E1` (`server/src/data/resourceStore.ts:2964-3013`):** When `lower.length > 0` and every entry in `lower` starts with `"/api/asset/"` or `"/sw/img/"` (the live `assetLifecycle` contract), gate the `EXISTS (SELECT 1 FROM (SELECT lower(${column}) AS folded LIMIT 1) WHERE ...)` predicate behind a fast case-sensitive SQLite prefilter `((instr(${column}, '/api/asset/') > 0 OR instr(${column}, '/sw/img/') > 0) AND EXISTS (...))` so non-matching rows skip multi-MB `lower()` allocations and 100× `instr` scans while preserving general `lowerNeedles` behavior for arbitrary callers.
- **Tests & V6:**
  - `server/src/tests/upstreamImportRoute.test.ts` & `server/src/tests/importCharx.test.ts`: test non-numeric and negative `Content-Length` do not trigger HTTP 500 (`W4-D19`).
  - `server/src/tests/assetRoute.test.ts`: test `GET /api/remove` serializes with concurrent asset writes via `withAssetLocks` (`W4-D20`).
  - `server/src/tests/importModule.test.ts`, `server/src/tests/importPngCaps.test.ts`, `server/src/tests/importRealm.test.ts`: test `InsufficientStorageError` returns HTTP `507` before writing (`W4-D22`).
  - `server/src/tests/chatHistoryFile.test.ts`, `server/src/tests/backups.test.ts`, `server/src/tests/upstreamImportSettings.test.ts`, `server/src/tests/assetLifecycle.test.ts` (avoid growing 2248-line `resourceStore.test.ts`): cover rejected `fields.message` capture validation (`W4-D11`), `exportScrub` `resourceLimits` + max JSON nesting depth 2 (`W4-D23`), `root.jailbreak === oldJailbreak` migration without mutating `mainPrompt` (`W4-D24`), and `readAssetReferenceText` case-sensitive prefix + case-insensitive hex matching (`W4-E1`).
- **Checks:** `pnpm check:changed && pnpm --silent test:agent server/src/tests/upstreamImportRoute.test.ts server/src/tests/importCharx.test.ts server/src/tests/assetRoute.test.ts server/src/tests/importModule.test.ts server/src/tests/importPngCaps.test.ts server/src/tests/importRealm.test.ts server/src/tests/chatHistoryFile.test.ts server/src/tests/backups.test.ts server/src/tests/upstreamImportSettings.test.ts server/src/tests/assetLifecycle.test.ts`

---

### 11. S11 — Server Triggers, Embeddings Cache Write Skip, HypaV3 Selectors & Structured Memory Server (_medium-large_)

Wave 2 (disjoint). Covers `W4-D13`, `W4-D14`, `W4-D15`, `W4-D16`, `W4-D18`, `W4-D25`, `W4-D26`, `W4-E2`, `W4-E5`, `W4-E6`.

- **Files:**
  - `server/src/prompt/triggers.ts`
  - `server/src/prompt/embeddings.ts`
  - `server/src/prompt/memory/hypav3.ts`
  - `server/src/prompt/memory/structured/inherit.ts`
  - `server/src/prompt/memory/structured/pages.ts`
  - `server/src/prompt/memory/structured/importPackage.ts`
  - `server/src/prompt/memory/structured/retrieve.ts`
  - `server/src/routes/structuredMemory.ts`
- **Design:**
  - **`W4-D13` (`server/src/prompt/triggers.ts:695, 1191-1205, 2130-2167`):** Pre-check projected output length against `limits.valueChars` (`checkText` / length accumulation check) **before** materializing concatenated output strings in `v2ReplaceString` and `v2ExtractRegex`, and ensure `RangeError` from string allocation cannot be silently swallowed into a fallback write of `source` (throw `TriggerEffectLimitError` consistently with `setCharAt`/`v2JoinArrayVar`/`v2ConcatString`).
  - **`W4-D25` (`server/src/prompt/triggers.ts:1764-1791`):** In `v2QuickSearchChat`, when `depth <= 0` (or `!Number.isFinite(depth)`), slice an empty window (`[]`) instead of `chat.message.slice(0 - depth)` scanning the entire chat history.
  - **`W4-E2` (`server/src/prompt/embeddings.ts:1206-1252, 1333-1356`):** Track which entries were satisfied by `this.env.cache.getMany(...)` SQLite hits and pass only newly computed vectors to `saveVector(...)` / `storeResults(...)` so cache hits never trigger redundant synchronous `BEGIN IMMEDIATE` `INSERT OR REPLACE` transactions.
  - **`W4-E5` (`server/src/prompt/memory/hypav3.ts:1651-1877, 1984-2234`):** In both `selectStandard` and `selectExperimental`, build a `Map<Summary, number>` once from `data.summaries` and track selected summaries in a `Set<Summary>`, replacing $O(N^2)$ `includes`/`findIndex` and $O(N^2 \log N)$ `sort(indexOf)` with $O(N \log N)$ lookups.
  - **`W4-D14` (`server/src/prompt/memory/structured/inherit.ts:242-255`):** In `rewindPageHeadings`, deduplicate restored relationships by `relationshipTargetKey` and enforce `LIMITS.relationshipsPerPage` (64), matching `retainEntry`, `rewindConvertedRelationships`, and manual undo (`pages.ts:1497-1505`).
  - **`W4-D15` (`server/src/prompt/memory/structured/pages.ts:2045-2055`):** In `mergedPages`, check whether a legacy `relationships` section is locked before calling `convertLegacyRelationshipsSection` (refusing locked merges with `MemoryPageToolRefusal`, matching `:2041-2044`), and record `merge` history (`before !== null`) when a legacy `relationships` section is converted/removed during merge.
  - **`W4-D16` (`server/src/prompt/memory/structured/pages.ts:60-65, 1064-1101`):** In `changeEntry`, check target link equality (`sameTarget = (before?.targetPageId ?? undefined) === (edit.target?.targetPageId ?? undefined) && (before?.targetThreadId ?? undefined) === (edit.target?.targetThreadId ?? undefined)`) alongside `sameText` so writer upserts that change `targetPageId`/`targetThreadId` on an unlocked `userCorrected` entry set `replacesCorrection`/`highlighted` and clear `userCorrected` instead of silently carrying `userCorrected: true` onto the writer's overwritten link.
  - **`W4-D18` (`server/src/routes/structuredMemory.ts:1593, 1635`):** Supply actual page `aliases` (instead of hardcoded `aliases: []`) when building `livePages` for `GET /api/memory/structured/:characterId/:chatId/relationship-standings`, matching `POST /edits` (`:2196-2203`).
  - **`W4-D26` (`server/src/prompt/memory/structured/importPackage.ts:25-28, 342-357`):** Detect and refuse duplicate `timeline.md`, `threads.md`, or `facts.md` entries in `parseMemoryPackage` / `parseImportFiles` instead of letting a later entry silently overwrite an earlier valid file.
  - **`W4-E6` (`server/src/prompt/memory/structured/retrieve.ts:805-868, 984-995, 1359-1400`):** Precompute vector text keys and similarity scores once per candidate before `.sort(...)` in `pageKnowledge`, `unawareFacts`, and `relatedEntries`, and slice top `RETRIEVAL_LIMITS.pageCandidates` (24) in `relatedPages` **before** rendering `shownLine` (keeping ranking tie-breakers 100% identical).
- **Tests & V6:**
  - `server/src/tests/triggerRuntime.valueLimits.test.ts` & `server/src/tests/triggerRuntime.dataEffects.test.ts`: test oversized `v2ReplaceString`/`v2ExtractRegex` throw `TriggerEffectLimitError` without allocating V8-overflow strings or falling back to `source` (`W4-D13`), and test `v2QuickSearchChat` with `depth: 0` and `-5` scans 0 messages (`W4-D25`).
  - `server/src/tests/embeddings.test.ts` (currently 2013 lines — keep compact): spy on `vectorCache.set` and verify cache hits from `getMany` perform 0 writes (`W4-E2`).
  - `server/src/tests/hypaV3Parts.planningSelection.test.ts`: verify identical selection order & metric indices for `selectStandard` and `selectExperimental` (`W4-E5`).
  - `server/src/prompt/memory/structured/inherit.test.ts`, `server/src/prompt/memory/structured/pages.test.ts`, `server/src/prompt/memory/structured/importPackage.test.ts`, `server/src/prompt/memory/structured/retrieve.test.ts`, and `server/src/tests/structuredMemoryRoutes.reads.test.ts`: cover `rewindPageHeadings` deduplication & 64 cap (`W4-D14`), locked legacy `relationships` merge refusal + merge history (`W4-D15`), same-text target-link change clearing `userCorrected` (`W4-D16`), alias resolution in `relationship-standings` (`W4-D18`), duplicate package file rejection (`W4-D26`), and identical `relatedPages` top-24 output (`W4-E6`).
- **Checks:** `pnpm check:changed && pnpm --silent test:agent server/src/tests/triggerRuntime.valueLimits.test.ts server/src/tests/triggerRuntime.dataEffects.test.ts server/src/tests/embeddings.test.ts server/src/tests/hypaV3Parts.planningSelection.test.ts server/src/prompt/memory/structured/inherit.test.ts server/src/prompt/memory/structured/pages.test.ts server/src/prompt/memory/structured/importPackage.test.ts server/src/prompt/memory/structured/retrieve.test.ts server/src/tests/structuredMemoryRoutes.reads.test.ts`

---

### 12. S12 — Phase 2 Structure Guide Sync & Full Verification Gate (_small_)

Wave 3 (depends on `S1`–`S11`; runs last over the merged tree).

- **Guide updates (only where contracts/invariants changed; verify every guide stays within `docs/structure/README.md` size limits):**
  - `docs/structure/self-host-server.md` / `docs/structure/server-backups.md`: document `ensureFreeSpace` + `507` parity on `importModule`/`importPng`/`importRealm`, `withAssetLocks` on `GET /api/remove`, and `exportScrub` worker `resourceLimits` + JSON depth limit (`S10`).
  - `docs/structure/chat-history.md`: note `fields.message` rejection during `validateChatHistoryFile` (`S10`).
  - `docs/structure/resource-sync.md` ("Lost answers"): a conflict read also confirms a lost create of a trashed character when only the server-clock `trashTime` differs (`S8`).
  - `docs/structure/cbs-rendering/README.md` / `docs/structure/cbs-rendering/display.md`: note dynamic CBS nesting stack and single-escaped 2-arg `{{codeblock}}` (`S7`), plus shared document delegation in `PartialEditController` (`S3`).
  - `docs/structure/structured-memory/pages.md` / `docs/structure/structured-memory/panel.md`: document locked legacy `relationships` merge refusal, `changeEntry` link-change correction detection, duplicate package file rejection (`S11`), and matrix pagination (`S5`).
  - `docs/structure/diagnostics.md` / `docs/structure/server-resources.md`: note full-length resource IDs in `promptSnapshots` (`S9`) and `readAssetReferenceText` prefix prefilter (`S10`).
- **Verification (V1, V4, V8, T4):**
  - `pnpm format:changed --write && pnpm format:changed`
  - `pnpm check`
  - `pnpm check:docs`
  - `pnpm check:tests`
  - `pnpm test:agent` (full suite — cross-layer edits across `shared/`, `server/`, `src/`)
  - `pnpm build`
  - Archive Phase 2 per `docs/archived-plan/README.md` once all slices `S1`–`S12` land.

---

## Finding Coverage Index — Phase 2 (83 / 155 Confirmed Items)

| Wave    | `P3` Defects | `Med` Efficiency | Total  | Slice Mapping                                                                                                                                                                              |
| :------ | :----------: | :--------------: | :----: | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1  |      27      |        6         |   33   | `W1-D13`(S1), `D14`(S3), `D17`(S1), `D18`–`D19`(S2), `D20`–`D26`(S1), `D27`–`D31`(S2), `D32`–`D33`(S3), `D37`(S3), `D41`(S2), `D42`–`D47`(S4), `E1`(S5), `E2`(S3), `E5`(S3), `E6`–`E8`(S5) |
| Wave 2  |      21      |        2         |   23   | `W2-D14`–`D16`(S7), `D18`(S7), `D19`–`D20`(S4), `D22`–`D24`(S4), `D25`–`D28`(S6), `D30`–`D36`(S7), `D37`(S6), `E2`(S6), `E4`(S7)                                                           |
| Wave 3  |      7       |        1         |   8    | `W3-D6`–`D7`(S6), `D8`(S8), `D10`(S8), `D13`–`D14`(S6), `D18`(S9), `E2`(S8)                                                                                                                |
| Wave 4  |      15      |        4         |   19   | `W4-D10`(S9), `D11`(S10), `D13`–`D16`(S11), `D18`(S11), `D19`–`D20`(S10), `D21`(S9), `D22`–`D24`(S10), `D25`–`D26`(S11), `E1`(S10), `E2`(S11), `E5`–`E6`(S11)                              |
| **Sum** |    **70**    |      **13**      | **83** | Combined with Phase 1 (72 items), covers **155 / 155** confirmed findings (100% MECE, zero product-file overlap between phases).                                                           |
