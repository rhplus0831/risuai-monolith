## `shared/database.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Keep as is`
- **Priority**: `P4`
- **Necessity**: **38 / 100** | **Risk**: **33 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                             | Value                                                   | Evidence                                                                                                       |
| ---------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Total lines                        | 1,772 (code: 1,349 / comment: 358 / blank: 65)          | `[M]` dossier JSON                                                                                             |
| Bytes / Est. tokens (`bytes/4`)    | 64,665 B / ~16,167 tokens                               | `[M]` bytes / `[E]` tokens                                                                                     |
| Named / callable functions         | 8 / 8 (0 > 50L, 0 > 100L, 0 > 200L)                     | `[M]` dossier JSON                                                                                             |
| Largest function                   | `resolveSendKeyMode` (6L, `shared/database.ts:169-174`) | `[M]` source & dossier                                                                                         |
| Max cyclomatic / avg / sum         | 4 (`resolveSendKeyMode`, line 169) / 2.25 / 18          | `[M]` dossier JSON                                                                                             |
| Max cognitive / max nesting        | 3 (`resolveSendKeyMode`) / 1                            | `[M]` dossier JSON                                                                                             |
| Imports (total: value / type-only) | 22 (0 value / 22 type-only)                             | `[M]` dossier JSON                                                                                             |
| Exports (value / type)             | 21 / 40                                                 | `[M]` dossier JSON                                                                                             |
| Fan-in (prod / prod value / test)  | 178 / 18 / 191 (169,788L, 4,091 cases)                  | `[M]` dossier JSON (`rg -l` saw 374 total files across `shared/`, `server/src/`, `src/`, close to 178+191=369) |
| Module mutable bindings / runes    | 0 / 0                                                   | `[M]` dossier JSON                                                                                             |
| Async functions / `await`          | 0 / 0                                                   | `[M]` dossier JSON                                                                                             |
| Repeated 8-line windows            | 0                                                       | `[M]` dossier JSON                                                                                             |
| Static value SCC / Type-only SCC   | None / 29-file `inAnyEdgeSCC`                           | `[M]` dossier JSON                                                                                             |

### 2. Responsibilities & Code Locations

| Responsibility                                                               | Line range(s)                  | Key symbols                                                                                                                                                                                                                                                                                                                                          | Approx. lines | Evidence |
| ---------------------------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------- |
| UI/retention range constants & pure integer clamping helpers                 | `shared/database.ts:48-94`     | `StreamingDisplayOptimizationMode`, `STRUCTURED_MEMORY_MODAL_WIDTH`, `CONTEXT_METER_FIXED_WARN`, `COMPLETION_WAIT_MAX_SECONDS`, `CHAT_TRASH_DAYS`, `normalizeChatTrashDays`, `wholeInRange`, `CHAT_HISTORY_MINUTES`/`normalizeChatHistoryMinutes`, `CHAT_HISTORY_DAYS`/`normalizeChatHistoryDays`, `CHAT_HISTORY_MAX_MB`/`normalizeChatHistoryMaxMb` | 47L           | `[M]`    |
| Credential, custom model, persona & UI enum defaults/resolvers               | `shared/database.ts:97-192`    | `BlockedRealmCreator`, `CREDENTIAL_TYPES`, `CredentialType`, `Credential`, `DynamicOutput`, `CustomModel`, `RisuPersona`, `SEND_KEY_MODES`/`resolveSendKeyMode`, `PROGRESS_INDICATOR_POSITIONS`/`resolveProgressIndicatorPosition`, `CHAT_NAV_STYLES`/`resolveChatNavStyle`                                                                          | 96L           | `[M]`    |
| Legacy flat `Database` compatibility view & preset parameter types           | `shared/database.ts:199-796`   | `Database` (563L, lines 199–761), `SeparateParameters`, `OutputModal` (unused, line 783), `customscript`, `triggerscript` re-export                                                                                                                                                                                                                  | 598L          | `[M]`    |
| Lorebook, character, lore settings & archived group schemas                  | `shared/database.ts:805-1121`  | `loreBook`, `ChatLoreOverride`, `character` (186L, lines 839–1024), `loreSettings`, `groupChat` (83L, lines 1039–1121)                                                                                                                                                                                                                               | 317L          | `[M]`    |
| Prompt preset, model preset/profile & price field list                       | `shared/database.ts:1128-1315` | `botPreset` (110L, lines 1128–1237), `AuxModelMode`, `ModelSlot`, `AuxFallbackSlot`, `ModelPreset`, `ModelProfile` (47L), `MODEL_PROFILE_PRICE_FIELDS`                                                                                                                                                                                               | 188L          | `[M]`    |
| Image-gen & sidebar folder record shapes                                     | `shared/database.ts:1317-1446` | `hordeConfig`, `folder`, `sdConfig`, `NAIImgConfig` (+ V4/Vibe private sub-interfaces), `ComfyConfig`                                                                                                                                                                                                                                                | 130L          | `[M]`    |
| Chat, memo, folder, message, candidate, translation & generation info shapes | `shared/database.ts:1449-1724` | `FormatingOrderItem`, `ChatMemo`, `Chat` (125L, lines 1477–1601), `ChatFolder`, `ScriptstateSnapshot`, `MessageCandidate`, `Message`, `MessageTranslation`, `MessageGenerationInfo`, `MessagePresetInfo`, `PromptDiffPrefs`                                                                                                                          | 276L          | `[M]`    |
| Legacy external-backend settings shapes                                      | `shared/database.ts:1727-1772` | `AINsettings`, `OobaSettings`                                                                                                                                                                                                                                                                                                                        | 46L           | `[M]`    |

Cohesion assessment `[J]`: Single cohesive canonical schema hub defining the shared TypeScript record shapes referenced across browser, server, plugin snapshots, and backups. The 8 tiny pure helpers are co-located directly beside the constants/unions they clamp or resolve, avoiding extra indirection for `normalizeUi`, `chatTrashPurge`, `chatHistoryPass`, and UI consumers.

### 3. Internal Call Structure & External Dependencies

- **Internal calls** `[M]`: `normalizeChatHistoryMinutes` (`:76-78`), `normalizeChatHistoryDays` (`:83-85`), and `normalizeChatHistoryMaxMb` (`:90-94`) delegate to private `wholeInRange` (`:68-71`). `normalizeChatTrashDays` (`:62-65`) does _not_ call `wholeInRange` — it repeats the same body verbatim. All other helpers are standalone leaf functions (`resolveSendKeyMode`, `resolveProgressIndicatorPosition`, `resolveChatNavStyle`).
- **Fan-out (22 imports, all `import type`)** `[M]`: Strictly relative `.ts` type-only imports (`STRUCTURE.md` T2), zero runtime value dependencies, zero external packages. Includes `shared/contextReport.ts:3`, `shared/structuredMemory.ts:33`, `shared/characterVersions.ts:1`, `shared/chatBinding.ts:2`, `shared/llm*.ts`, `shared/memory.ts`, `shared/modules.ts`, `shared/ooc.ts`, `shared/plugins.ts`, `shared/prompt.ts`, `shared/settings.ts`, `shared/triggers.ts`, etc.
- **Fan-in (178 prod, 18 prod value)** `[M]`: Core type hub across `server/src/` (stores, normalizers, jobs, prompt assembly, LLM, MCP, Lua, routes), `shared/`, and `src/` (Svelte components, `database.svelte.ts` `export type *`, stores, settings pages, plugins). Notable value importers verified via `rg`: `server/src/data/normalize/ui.ts`, `server/src/data/normalize/collections.ts`, `server/src/data/chatTrashPurge.ts`, `server/src/data/chatHistoryPass.ts`, `shared/llm/credentialSlots.ts`, `src/lib/ChatScreens/DefaultChatScreen.svelte`, `src/lib/Others/HypaV3Progress.svelte`, `src/lib/Others/GenerationProgressWindow.svelte`, `src/lib/SideBars/SideChatList.svelte`, `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte`, `src/lib/Setting/Pages/ApiKeysSettings.svelte`, `src/lib/Setting/Pages/Model/ModelProfileEditor.svelte`, `src/ts/network/remoteHost.ts`, `src/ts/setting/{display,storage,interaction}SettingsData*`. (Note: dossier reports `fanInProdValueCount: 18`; a direct `rg` line check without `import type` also hits `export type *` and multi-line imports, so the dossier AST figure is authoritative for runtime value edges.)
- **SCC membership** `[M]`: Zero value SCCs (`inValueStaticSCC: []`, `inValueAllSCC: []`). Participates in the 29-file type-only `inAnyEdgeSCC` (e.g., mutual `import type` with `shared/contextReport.ts:1` <-> `shared/database.ts:3`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- Zero module-level mutable bindings, zero Svelte runes, zero DOM/window/storage/fs/fetch/timer/console/HTML side effects (`[M]` dossier & full source read).
- Runtime value exports are immutable `as const` arrays/range objects (`STRUCTURED_MEMORY_MODAL_WIDTH`, `CONTEXT_METER_FIXED_WARN`, `COMPLETION_WAIT_MAX_SECONDS`, `CHAT_TRASH_DAYS`, `CHAT_HISTORY_*`, `CREDENTIAL_TYPES`, `SEND_KEY_MODES`, `PROGRESS_INDICATOR_POSITIONS`, `CHAT_NAV_STYLES`, `DEFAULT_*`, `MODEL_PROFILE_PRICE_FIELDS`) and 7 pure functions (`[M]`).
- Ownership of persisted data mutations does **not** live here: `shared/sections.ts` maps `Database` fields, `server/src/data/normalize/` normalizes persisted records, `src/ts/storage/chatStore.svelte.ts` owns chat mutations, and `character.trashTime` / `character.versions` are server-owned (`docs/structure/persistence.md#database`).

### 5. Async Processing, Execution Order & Data Consistency

- Completely synchronous (`asyncFnCount: 0`, `awaitCount: 0`) `[M]`.
- Data consistency constraints enforced _through_ these types `[M]`:
  - Persisted misspellings preserved (`STRUCTURE.md` D3): `seperateModels` (`:629`, `:1227`), `seperateParameters` (`:554`, `:1199`), `moduleIntergration` (`:524`, `:1190`), `PresensePenalty` (`:214`, `:1146`), `bindedPersona` (`:1542`), `stabllityStyle` (`:510`), `extentions` (`:814`, `:977`), `formating` (`:1765`).
  - `readonly chats: readonly DeepReadonly<Chat>[]` and `readonly chatPage: number` on `character` (`:847-850`) and `groupChat` (`:1044-1047`) prevent direct mutation outside `chatStore.svelte.ts`.
  - `Chat.characterVersionId` (`:1600`), `Chat.togglePresetId` (`:1579`), `Chat.pinned` (`:1494`), and `Chat.loreBudgetWarnOff` (`:1525`) document unset-vs-false/null invariants.
  - `normalizeChatHistoryMaxMb` (`:90-94`) special-cases exact `0` as "no cap" while clamping fractional values like `0.5` up to `64`.

### 6. Git Change Frequency, Churn & Co-Changed Files

- `[M]` Dossier git stats (baseline `433a985e0`):
  - **30d**: 28 commits (`+225 / -58`, net `+167`, churn `283`)
  - **90d**: 94 commits (`+1,936 / -163`, net `+1,773`, churn `2,099`)
  - **100c**: 0 commits
  - **Last commit**: `2026-12-25T12:31:55+09:00` (`58dc4ec63`)
  - **Distinct co-changed files (90d)**: `676`
- **Top co-changes (90d)** `[M]`: `src/lang/en.ts` (52), `src/lang/ko.ts` (47), `shared/sections.ts` (38), `docs/structure/persistence.md` (34), `src/ts/storage/tests/fixtures/boot/boot-snapshot.json` (33), `server/src/data/upstream/exportDatabase.ts` (27), `server/src/tests/upstreamExport.test.ts` (22), `server/src/data/normalize/ui.ts` (22), `docs/structure/settings-i18n.md` (19), `server/src/tests/normalizeSections.test.ts` (19), `server/src/prompt/runner.ts` (17), `docs/structure/chat-pipeline.md` (17).
- Interpretation `[J]`: High commit frequency reflects _every_ persisted setting/field addition across the entire app (matching `persistence.md` Recipe), NOT runaway complexity or logic bugs. Splitting this file into domain schema files would reduce merge conflicts on `shared/database.ts` slightly only when unrelated fields are added simultaneously, while still co-changing `shared/sections.ts`, `en.ts`/`ko.ts`, `boot-snapshot.json`, and `normalize/`.

### 7. Duplication, Dead Code & Over-Abstraction

- **Dead private type (missed by dossier)** `[M]`: `type OutputModal = "image" | "audio" | "video";` at `shared/database.ts:783` is unreferenced anywhere in `shared/`, `server/`, or `src/` (confirmed via `rg -n "OutputModal"`). The dossier's `unreferencedPrivateTopLevel` reported `[]` (likely skipping `type` aliases).
- **Tiny internal duplication** `[M]`: `normalizeChatTrashDays` (`:62-65`) duplicates `wholeInRange` (`:68-71`) word for word instead of calling `return wholeInRange(value, CHAT_TRASH_DAYS);`.
- **Legacy compatibility fields retained by contract** `[M]`: Explicitly documented as unused/frozen/legacy for saved records, backups, or upstream imports (`autoTranslate?` `:242`, `htmlTranslation?` `:377`, `hideApiKey` `:516`, `seperateParametersEnabled`/`seperateParameters` `:552-562` & `:1197-1207`, `auxModelUnderModelSettings` `:582`, `hypaV3Settings` `:588`, `realmDirectOpen` `:594`, `lastInteraction?` `:1006` & `:1089`). These are intentional persistence compatibility fields, not removable dead code.
- **Typecheck hack** `[M]`: `groupChat` lines `1094-1121` carry `//lazy hack for typechecking` with multiple optional `any` properties (`voicevoxConfig?: any`, `naittsConfig?: any`, `oaiTTSConfig?: any`, `hfTTS?: any`, `gptSoVitsConfig?: any`, `fishSpeechConfig?: any`, `additionalData?: any`) so archived groups satisfy union reads with `character`.
- **Repeated 8-line windows**: 0 `[M]`.

### 8. Test Coverage & Regression Risks

- Runtime line/branch coverage not measured (no coverage run in scope).
- **Direct importing tests** `[M]`: 191 test files (169,788L, 4,091 cases), mostly `import type`. Direct runtime helper import verified in `src/ts/process/inputTranslation.test.ts:2` (`resolveSendKeyMode`, tested across `:465-526`).
- **Indirect runtime coverage verified via `rg`** `[M]`:
  - `server/src/tests/normalizeSections.test.ts:110-116,162-187,662-705` exercises `progressIndicatorPosition`, `chatNavStyle`, `chatTrashDays`, `chatHistoryMinutes`, `chatHistoryDays`, and `chatHistoryMaxMb` through `normalizeUi`.
  - `src/lib/Others/GenerationProgressWindow.test.ts:192-277`, `src/lib/Others/HypaV3Progress.test.ts:326-414`, and `src/lib/ChatScreens/DefaultChatScreen.controls.test.ts:541-548` verify `progressIndicatorPosition` and `chatNavStyle` rendering.
  - `server/src/tests/chatHistoryPass.test.ts:207-560`, `server/src/tests/chatHistoryLoss.test.ts:167`, `server/src/tests/upstreamExport.test.ts:247-385`, `server/src/tests/upstreamImportRoute.test.ts:405`, and `server/src/tests/backups.snapshots.test.ts:266` exercise retention/history/export contracts.
  - `shared/llm/tests/credentialSlots.test.ts:3` imports `CREDENTIAL_TYPES` directly; `src/ts/setting/settingsPageSections.test.ts:4,370-381` checks `COMPLETION_WAIT_MAX_SECONDS`, `CONTEXT_METER_FIXED_WARN`, and UI bindings.
- **Minor gaps** `[J]`: No direct unit tests for `normalizeChatTrashDays`, `normalizeChatHistoryMinutes`, `normalizeChatHistoryDays`, or `normalizeChatHistoryMaxMb` boundary cases (e.g., `NaN`, `Infinity`, `0.5`, `-1`), though `normalizeUi` covers them indirectly.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- Est. token size: ~16,167 tokens (`[E]`, `64,665 / 4`), fits in a single targeted window or 2–3 chunk reads. Clean JSDoc comments make field-level `rg -n` lookups cheap (`[J]`).
- **Owning guide check (`docs/structure/persistence.md`)** `[M]`:
  - `persistence.md#database` (`:252-265`) accurately describes `Database` as the flat compatibility shape, `globalChatVariables` as a read-only legacy fallback, `character`/`groupChat` retaining `chats`/`chatPage` for server projections/cards/plugins, and server ownership of `character.trashTime` and `character.versions`.
  - `persistence.md#shared-shapes` (`:15-42`) delegates ownership cleanly to `shared/sections.ts`, `shared/resources.ts`, `shared/chats.ts`, etc.
  - Note: `persistence.md#invariants` (`:301-345`) aligns cleanly with `shared/database.ts` comments (e.g. `resolveSendKeyMode` cited as a derived read-view default). No stale claims found in the sections checked.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Keep as is`**. Splitting a pure schema hub with 0 async/await, 0 mutable state, max cyclomatic complexity 4, and 178 prod importers (including Plugin API v3 snapshot consumers and `export type *` from `src/ts/storage/database.svelte.ts`) would trade one well-indexed canonical file (~16.2k est. tokens) for fragmented schema imports and high merge churn across 178+ files with zero runtime/correctness gain (`[J]`).
- **Extractable Units (Optional opportunistic cleanups ONLY — not a split project)**:
  - None required for module extraction. Optional tiny in-file cleanups when next editing `shared/database.ts`:
    1. Delete unused private `type OutputModal` (`shared/database.ts:783`).
    2. Replace the body of `normalizeChatTrashDays` (`:62-65`) with `return wholeInRange(value, CHAT_TRASH_DAYS);`.
- **Parts That Must NOT Be Separated (& Why)**:
  - Persisted record shapes (`Database`, `character`, `groupChat`, `botPreset`, `ModelPreset`, `ModelProfile`, `Chat`, `Message`, `MessageGenerationInfo`) and their `resolve*`/`normalize*` constants must stay co-located behind `shared/database.ts` so `shared/sections.ts`, `src/ts/storage/database.svelte.ts`, and 178 importers keep one single source of truth with zero barrel indirection.
  - `groupChat` optional `any` fields (`:1094-1121`) should only be tightened carefully alongside `character | groupChat` call sites, not blindly removed.
- **Proposed File & Directory Structure**: Unchanged (`shared/database.ts`).
- **Dependencies Before vs After**: Unchanged (22 type-only relative `.ts` imports, 0 value imports).
- **Circular Dependency Prevention Strategy**: Maintain strictly `import type` for all imports inside `shared/database.ts` (`STRUCTURE.md` T2). Never add a runtime value import from another `shared/` module that imports types from `shared/database.ts`.
- **Preserving Existing Public APIs**: All 21 value exports and 40 type exports stay at `shared/database.ts`; zero caller changes.
- **Phased Extraction Sequence**: None required (optional 1-PR micro-cleanup for `OutputModal` + `wholeInRange` delegation during next unrelated edit).
- **Tests to Reinforce Beforehand**: If touching `normalizeChatTrashDays` or `wholeInRange`, add a tiny `describe` covering `0`, `0.5`, `-1`, `NaN`, `Infinity`, and max bounds.
- **Phase-by-Phase Verification Methods**: For the optional micro-cleanup: `pnpm check:changed`, `pnpm --silent test:agent server/src/tests/normalizeSections.test.ts src/ts/process/inputTranslation.test.ts`, and `rg -n "OutputModal" src/ server/ shared/ docs/`.
- **Anticipated Side Effects & Rollback Procedures**: None for `Keep as is`; trivial single-commit revert for the 2-line optional cleanup.
- **Tradeoffs / Drawbacks of Separation**: Splitting into e.g. `shared/database/{chat,character,preset,image}.ts` would introduce 178+ import edits or a re-export facade that still forces agents/readers to chase files across 4+ hops, while `shared/sections.ts` and `boot-snapshot.json` remain the true cross-cutting change bottlenecks.
- **Expected Agent Efficiency Gains**: `0` tokens from splitting (keeping a single file avoids multi-file hops when inspecting related types like `Chat` + `Message` + `MessageGenerationInfo` together; targeted `rg -n "interface Chat" shared/database.ts` + line-range reads already cost ~500–1,500 est. tokens `[E]`).

### 11. Scoring Breakdown

| Dimension           | Category                        | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                                                 |
| ------------------- | ------------------------------- | ------- | ------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | 1. Responsibility entanglement  | 25      | 4      | High       | `[J]` Single cohesive record-schema hub + 8 tiny helpers beside their owning fields; includes image-gen & legacy `Database` shapes, staying in 0–4 band.                                 |
| Necessity           | 2. Change frequency & growth    | 20      | 14     | High       | `[M]` `commits90d=94` (12–15 High), `commits30d=28`, `commits100c=0`, `net90d=+1,773`, `net30d=+167`.                                                                                    |
| Necessity           | 3. Function complexity          | 15      | 0      | High       | `[M]` 8 tiny helpers; max 6L, max cyclomatic 4, max cognitive 3, max nesting 1 (`resolveSendKeyMode`).                                                                                   |
| Necessity           | 4. Dependencies & coupling      | 15      | 13     | High       | `[M]` `fanInProd=178` (>110 hub), `cochangeDistinct90d=676`, `fanOut=22` (all type-only; 0 value SCC).                                                                                   |
| Necessity           | 5. Agent navigation cost        | 15      | 4      | High       | `[E]`/`[J]` ~16,167 est. tokens (15k–25k Moderate band); clear comments & accurate `persistence.md` guide.                                                                               |
| Necessity           | 6. File size                    | 10      | 3      | High       | `[M]` 1,772 lines (1,500–1,999 band).                                                                                                                                                    |
| **Necessity Total** |                                 | **100** | **38** | **High**   | `4 + 14 + 0 + 13 + 4 + 3 = 38`.                                                                                                                                                          |
| Risk                | 1. Data consistency & loss risk | 25      | 16     | High       | `[J]` Defines core persisted record schemas & legacy spellings (D3); erased at runtime, so risk is contract/drift rather than direct mutation corruption.                                |
| Risk                | 2. Shared state & side effects  | 20      | 0      | High       | `[M]` 0 mutable bindings, 0 runes, 0 I/O or DOM calls.                                                                                                                                   |
| Risk                | 3. Lack of tests                | 20      | 5      | High       | `[M]` 191 importing tests + indirect coverage of all 8 helpers via `normalizeSections.test.ts` / UI tests / `inputTranslation.test.ts`; minor direct edge-case gap for `normalizeChat*`. |
| Risk                | 4. Async & order dependencies   | 15      | 0      | High       | `[M]` 0 async functions, 0 `await`.                                                                                                                                                      |
| Risk                | 5. External API impact          | 10      | 10     | High       | `[M]` `fanInProd=178 > 100`, Plugin API v3 snapshots, persisted records, upstream backup/card interchange.                                                                               |
| Risk                | 6. Circular dependency risk     | 10      | 2      | High       | `[M]` Zero value SCC; participates in 29-file type-only `inAnyEdgeSCC` (`import type` only, zero TDZ/init-order risk).                                                                   |
| **Risk Total**      |                                 | **100** | **33** | **High**   | `16 + 0 + 5 + 0 + 10 + 2 = 33`.                                                                                                                                                          |
