## `server/src/data/upstream/exportDatabase.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Partial extraction`
- **Priority**: `P3` _(Necessity 50 / Risk 34, acyclic, pure synchronous pipeline with strong direct & round-trip test coverage; incremental split during future edits to isolate fast-churning `METATRON_ONLY_SETTINGS` and credential/redaction logic)_
- **Necessity**: **50 / 100** | **Risk**: **34 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                         | Value                                        | Tag   | Notes                                                                                                                                                                                |
| ------------------------------ | -------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Total lines                    | 1,440                                        | `[M]` | Dossier baseline (`433a985e0`)                                                                                                                                                       |
| Code / Comment / Blank         | 1,341 / 76 / 23                              | `[M]` | Dossier                                                                                                                                                                              |
| Bytes                          | 61,349                                       | `[M]` | Dossier                                                                                                                                                                              |
| Estimated tokens (`bytes / 4`) | ~15,338                                      | `[E]` | Dossier `estTokensChars4`                                                                                                                                                            |
| Named fns / All callables      | 32 / 90                                      | `[M]` | Dossier                                                                                                                                                                              |
| Max function                   | `buildUpstreamDatabase` — 225 L (`:340-564`) | `[M]` | Also `upstreamCharacters` 128 L (`:1211-1338`), `placeNamedKeys` 116 L (`:704-819`)                                                                                                  |
| Max cyclomatic                 | 58 (`buildUpstreamDatabase`, `:340`)         | `[M]` | Sum 246, avg 7.69; **AST note**: `placeNamedKeys` reports `cyc=4` because its inner arrow `place` (`:725-808`) contains the branching (~20+ branches visually `[J]`)                 |
| Max cognitive                  | 74 (`buildUpstreamDatabase`)                 | `[M]` | `clearRequestCredentials` 29, `clearPluginSettings` 21, `upstreamCharacters` 15                                                                                                      |
| Max nesting                    | 4                                            | `[M]` | Dossier                                                                                                                                                                              |
| Imports (value / type)         | 23 (22 / 1)                                  | `[M]` | 20 unique internal paths (19 value, 1 type-only: `shared/database.ts`) + `node:module`, `node:vm`                                                                                    |
| Exports (value / type)         | 1 / 4                                        | `[M]` | `buildUpstreamDatabase`; `UpstreamExportRows`, `UpstreamExportChats`, `UpstreamExportOptions`, `UpstreamExport`                                                                      |
| Fan-in (prod / test)           | 1 / 3 (direct)                               | `[M]` | Prod: `server/src/data/upstream/exportStage.ts`; direct tests + harness (`2,245 L`, 62 dossier cases) + `upstreamExport.credentials.test.ts` + `upstreamExportRoute.test.ts`         |
| Module mutable bindings        | 0 true mutable (4 flagged containers)        | `[M]` | Dossier flags `UNREPORTED_SETTINGS`, `settingDefaults`, `PROMPT_ONLY_FIELDS`, `ROOT_ONLY_PROFILE_FIELDS` — all read-only `Set`/`ReadonlyMap` initialized once at load, never mutated |
| Async fns / `await` count      | 0 / 0                                        | `[M]` | 100% synchronous!                                                                                                                                                                    |
| Duplicate 8-line windows       | 0                                            | `[M]` | Dossier                                                                                                                                                                              |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                     | Line Range(s) | Key Symbols                                                                                                                                                                                                                             | Approx. Lines | Tag   |
| -------------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Public types & contract JSDoc                                                                      | `:62-131`     | `UpstreamExportRows`, `UpstreamExportChats`, `UpstreamExportOptions`, `UpstreamExport`                                                                                                                                                  | 70            | `[M]` |
| Schema-difference tables & fresh-boot default derivation                                           | `:136-321`    | `METATRON_ONLY_SETTINGS`, `UNREPORTED_SETTINGS`, `settingDefaults`, `PROMPT_ONLY_FIELDS`, `ROOT_ONLY_PROFILE_FIELDS`, `METATRON_CHARACTER_FIELDS`, `METATRON_CHAT_FIELDS`, `DEVICE_PLUGIN_STORAGE_KEYS`, `AUXILIARY_*`, `SLOT_*`        | 186           | `[M]` |
| Pipeline orchestrator                                                                              | `:340-564`    | `buildUpstreamDatabase`                                                                                                                                                                                                                 | 225           | `[M]` |
| Generic report & list helpers                                                                      | `:569-620`    | `asList`, `chosen`, `addEntry`, `isKey`, `positionOf`                                                                                                                                                                                   | 52            | `[M]` |
| Model preset flattening, named-key slot placement & secret/URL redaction (`includeSecrets: false`) | `:625-998`    | `CUSTOM_API_FIELDS`, `usesCustomApi`, `chosenSlotProfiles`, `upstreamPreset`, `placeNamedKeys`, `reportOmittedKeys`, `clearAuxiliaryKeys`, `isOfferedChoice`, `clearPluginSettings`, `shortenMcpDescription`, `clearRequestCredentials` | 374           | `[M]` |
| Translator presets & HypaV3 token-to-ratio conversion                                              | `:1006-1083`  | `upstreamTranslatorPresets`, `upstreamHypaV3Presets`                                                                                                                                                                                    | 78            | `[M]` |
| Upstream boot shape repairs (lore, modules, characterOrder)                                        | `:1092-1146`  | `repairLore`, `repairModule`, `repairCharacterOrder`                                                                                                                                                                                    | 55            | `[M]` |
| Plugin TypeScript lazy compilation & storage stripping                                             | `:1151-1196`  | `require`, `upstreamPlugins`, `upstreamPluginStorage`                                                                                                                                                                                   | 46            | `[M]` |
| Character, chat, message & unsealed Structured Memory projection                                   | `:1211-1440`  | `upstreamCharacters`, `UpstreamChatMemory`, `projectUpstreamMemory`, `upstreamChat`                                                                                                                                                     | 230           | `[M]` |

`[J]` Architecturally exemplary purity and section headers (`// ----`), but packs 4 schema-mapping domains (plus fast-churning `METATRON_ONLY_SETTINGS`) and dual `docs/structure/` ownership (`backup-sync-hub` + `structured-memory/projection`) into one 1,440-line module.

### 3. Internal Call Structure & External Dependencies

- **Internal call graph `[M]`**: Strict top-down DAG rooted at `buildUpstreamDatabase` -> `chosen`, `addEntry`, `isKey`, `positionOf`, `usesCustomApi`, `chosenSlotProfiles`, `upstreamPreset`, `placeNamedKeys`, `reportOmittedKeys`, `clearAuxiliaryKeys`, `clearPluginSettings`, `clearRequestCredentials`, `upstreamTranslatorPresets`, `upstreamHypaV3Presets`, `repairLore`, `repairModule`, `repairCharacterOrder`, `upstreamPlugins`, `upstreamPluginStorage`, `upstreamCharacters` -> `upstreamChat` -> `projectUpstreamMemory`.
- **Fan-out `[M]`**: 20 internal paths (19 value, 1 type-only: `shared/database.ts`) + `node:module` (`createRequire`) and `node:vm` (`Script`). Key shared collaborators: `server/src/data/databaseProjection.ts` (shared with `loadJobScope`), `server/src/data/memoryStore.ts` (`projectChatMemory`), `server/src/data/upstream/assetReferences.ts` (`collectUpstreamAssetReferences`), `shared/sections.ts`, `shared/presets.ts`, `shared/llm/credentialSlots.ts`, `shared/logRedaction.ts`, `shared/pluginCodeTranspiler.ts`.
- **Fan-in `[M]`**: Prod = 1 (`server/src/data/upstream/exportStage.ts:9`, called by `exportWorker.ts`).
- **Cycles `[M]`**: Completely acyclic (`inValueStaticSCC: []`, `inValueAllSCC: []`, `inAnyEdgeSCC: []`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level state `[M]`**: Zero runtime mutable state. The 4 `moduleState` entries flagged by the dossier (`UNREPORTED_SETTINGS`, `settingDefaults`, `PROMPT_ONLY_FIELDS`, `ROOT_ONLY_PROFILE_FIELDS` at `:194-240`) are read-only `Set`/`ReadonlyMap` lookup constants computed once at module load.
- **Purity & isolation `[M]`**: Every snapshot row is freshly `JSON.parse()`d (`:350`, `:352`, `:1279`, `:1395`), and `hypaV3Presets` is `structuredClone()`d (`:455`), so output shares no mutable object with input (`upstreamExport.test.ts:1083` even verifies purity explicitly).
- **Minimal side effects `[M]`**:
  - Lazy `require("sucrase")` via `createRequire(import.meta.url)` (`:1151`, `:1158`) so ordinary exports avoid loading Sucrase inside smaller worker heaps (`RISU_UPSTREAM_EXPORT_HEAP_MB`).
  - `new Script(...)` syntax validation (`:1164`) — compiles only, never executes plugin code.
  - `options.now ?? Date.now()` fallback (`:346`).
  - Zero `fetch`, `fs`, timers, DOM, or `console` calls.
- **Security boundary `[M]`/`[J]`**: Enforces `includeSecrets: false` scrubbing across `llmSecrets` (via mirror projection), `clearAuxiliaryKeys`, `clearPluginSettings`, `clearRequestCredentials` (headers, URL query/user/fragment, MCP path + description, LoRA URLs), and `oaiTTSConfig.apiKey`. Explicitly documents (`:335-338`) that free text in messages/lorebooks/retained plugin storage is not scanned (`report.pluginDataKept` warns the user).

### 5. Async Processing, Execution Order & Data Consistency

- **Async `[M]`**: None (`asyncFnCount=0`, `awaitCount=0`).
- **Load-bearing synchronous ordering invariants `[M]`**:
  1. `forwardSelectedPreset` (`:440`) runs **before** `upstreamHypaV3Presets(db.hypaV3Presets, db.maxContext, report)` (`:459`) so token-to-ratio conversion uses the exported root `maxContext`.
  2. `memorySettings` is cloned (`:452-455`) **before** `db.hypaV3PresetId` is converted to a numeric index (`:457`) so `upstreamCharacters` evaluates `chatMemoryEnabled` against the original preset ID.
  3. `projectUpstreamMemory` (`:1396-1398`) runs **before** stripping message fields (`:1402-1425`) so source hashes and the last manifest remain intact.
  4. `clearAuxiliaryKeys` / `clearPluginSettings` / `clearRequestCredentials` (`:528-534`) run **after** presets, plugins, personas, modules, and characters are built.
  5. `METATRON_ONLY_SETTINGS` deletion (`:537-545`) runs **after** forwarding roots and `customApi` fields (and `ROOT_ONLY_PROFILE_FIELDS` keeps fork-only fields out of presets too!).
  6. `db.formatversion = 5` (`:550`) and `db.hypaV3` / `db.supaModelType = "none"` (`:553-554`) run after cleanup and character assembly.
  7. `collectUpstreamAssetReferences(db)` (`:563`) runs last on the finalized export object.
- **Format compatibility (`D5`) `[M]`**: Preserves upstream RisuAI `669b12ce` contracts (`formatversion: 5`, empty `"Chat 1"` fallback for characters without chats, `trashTime` 3-day refresh, `lastInteraction` bump against 10-day cold storage, `useLocallySetGlobalVariables`, `expandLegacyHypa`, unsealed `hypaV3Data` projection for restore & re-import). Known accepted limitations are explicitly documented in `docs/structure/backup-sync-hub.md:341-346` (`authRefreshes: []` written even when absent; missing named credential in `placeNamedKeys` leaves upstream field unreserved).

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git stats `[M]`** (last commit `f1b02b9bf`, 2026-12-25):
  - `30d`: **30 commits**, +337 / -98 (net +239, churn 435).
  - `90d`: **58 commits**, +1,669 / -228 (net +1,441, churn 1,897).
  - `100c`: 0 commits.
  - `cochangeDistinct90d`: **475 distinct files**.
- **Top co-changed files (90d) `[M]`**: `server/src/tests/upstreamExport.test.ts` (39), `shared/database.ts` (27), `src/lang/en.ts` (25), `src/lang/ko.ts` (24), `docs/structure/persistence.md` (16), `src/ts/storage/tests/fixtures/boot/boot-snapshot.json` (16), `docs/structure/backup-sync-hub.md` (13), `shared/sections.ts` (13), `shared/upstreamExportReport.ts` (11), `server/src/data/chatStore.ts` (10), `server/src/data/resourceStore.ts` (9), `server/src/data/normalize/ui.ts` (8).
- **Conflict pattern `[J]`**: Almost every new metatron-only setting added to `shared/database.ts`/`shared/sections.ts` forces a 1-line addition to `METATRON_ONLY_SETTINGS` (`:136-193`) — inflating `commits30d=30` and `cochangeDistinct90d=475` even when export logic itself does not change!

### 7. Duplication, Dead Code & Over-Abstraction

- **Dossier internal 8-line duplicates `[M]`**: 0.
- **Unreferenced private top-level decls `[M]`**: 0.
- **Over-abstraction / dead code `[J]`**: None. Helpers are crisp, purposeful, and named after the exact upstream behavior they protect (`repairLore`, `repairCharacterOrder`, `shortenMcpDescription`).
- **Mild schema coupling `[M]`**: `METATRON_ONLY_SETTINGS` (`:136-193`) and `ROOT_ONLY_PROFILE_FIELDS` (`:221-240`) duplicate 6 fork-only profile field names (`assumedCacheMinutes`, `dynamicCompaction`, `*PricePerMillion`) intentionally — documented at `:217-220` so neither presets nor the root leak them.

### 8. Test Coverage & Regression Risks

- **Direct tests `[M]`**:
  - `server/src/tests/upstreamExport.test.ts` (1,440 L, 52 `it()` calls): presets/root, settings, HypaV3 budgets, characters/chats, assets, purity.
  - `server/src/tests/upstreamExportHarness.ts` (448 L): shared fixture harness (`exportOf`, `KEYS`, `NOW`, `libraryRoundTrip`).
  - `server/src/tests/upstreamExport.roundTrip.test.ts` (359 L, 10 `it()` calls, `type`-only import of `UpstreamExportOptions`): full export -> import round trip.
- **Indirect tests verified via `rg` `[M]`**:
  - `server/src/tests/upstreamExport.credentials.test.ts` (585 L, 17 `it()` calls; calls `exportOf` via `upstreamExportHarness.ts`, so missed by dossier direct imports!): `includeSecrets` true/false, `pluginDataKept`, key redaction, `oaiTTSConfig`, `customModels`.
  - `server/src/tests/upstreamExportRoute.test.ts` (828 L, 23 `it()` calls): route/staging via `stageUpstreamExport`.
  - `server/src/tests/serverPerfH1.test.ts` (`:842`, `:849`): streaming encoder parity & size cap.
  - Manual script: `util/upstream/checkBinCompat.mjs` (`legacy` / `current` upstream decoders).
- **Regression risk `[J]`**: Very well tested (>100 cases total including round trip + credentials + route). Main hazard is accidental reordering inside `buildUpstreamDatabase` or breaking lazy `require("sucrase")` memory behavior in `exportWorker.ts` (`RISU_UPSTREAM_EXPORT_HEAP_MB`).
- **Coverage note**: Runtime line/branch coverage not measured (no coverage run in scope).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost `[E]`/`[J]`**: ~15,338 est. tokens (`61,349` bytes), cleanly divided by `// ----` banners; fits comfortably in two 800-line reads. Small annoyance: agents adding a single metatron-only setting touch `METATRON_ONLY_SETTINGS` inside a 1,440 L converter file, and `projectUpstreamMemory` sits under a second guide owner (`structured-memory/projection.md`).
- **Owning guides checked `[M]`**:
  - `docs/structure/backup-sync-hub.md` (`Scope`, `Files`, `Upstream database export`, `Invariants`, `Tests`, `Known Hazards`): **Highly accurate** — matches `buildUpstreamDatabase`, `METATRON_ONLY_SETTINGS`, `UNREPORTED_SETTINGS`, `upstreamPreset`, `upstreamHypaV3Presets`, `upstreamCharacters`, `upstreamChat`, `upstreamPlugins`, `upstreamPluginStorage`, `clearAuxiliaryKeys`, `clearPluginSettings`, `clearRequestCredentials`, `placeNamedKeys`, and the two documented limitations (`:341-346`).
  - `docs/structure/structured-memory/projection.md` (`The upstream export`, `Invariants`): **Highly accurate** — matches `projectUpstreamMemory` (`:1349-1371`) resolving mode before stripping metadata, intact messages, stored summaries taking priority, unsealed `memory-projected` / `memory-unreadable`.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction` (low priority, opportunistic during future feature changes). Do **not** split this file purely for line count — it is pure, acyclic, readable, and backed by 100+ tests. Two targeted extractions yield real structural payoff: (1) isolating the fast-churning `METATRON_ONLY_SETTINGS`/field tables (`exportFields.ts`) so routine setting additions stop churning the converter file, and (2) isolating credential placement/secret scrubbing (`exportSecrets.ts`, ~330 L) for clearer security auditing.
- **Extractable Units**:
  1. `server/src/data/upstream/exportFields.ts` — Move declarative tables `:136-321` (`METATRON_ONLY_SETTINGS`, `UNREPORTED_SETTINGS`, `settingDefaults`, `PROMPT_ONLY_FIELDS`, `ROOT_ONLY_PROFILE_FIELDS`, `METATRON_CHARACTER_FIELDS`, `METATRON_CHAT_FIELDS`, `DEVICE_PLUGIN_STORAGE_KEYS`, `AUXILIARY_*`, `SLOT_*`, `CUSTOM_API_FIELDS`, `UPSTREAM_TRASH_MS`, `INLAY_REFERENCE`).
  2. `server/src/data/upstream/exportSecrets.ts` — Move `placeNamedKeys`, `reportOmittedKeys`, `clearAuxiliaryKeys`, `isOfferedChoice`, `clearPluginSettings`, `shortenMcpDescription`, `clearRequestCredentials` (`:704-998`).
  3. `server/src/data/upstream/exportReport.ts` (optional tiny shared helper, or keep `addEntry`/`isKey`/`asList` in `exportFields.ts` / `exportHelpers.ts`).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `buildUpstreamDatabase`'s step-by-step orchestration linear in `exportDatabase.ts` so the 7 ordering invariants in §5 remain obvious in one screen.
  - Keep `projectUpstreamMemory` right next to `upstreamChat` (or update `docs/structure/structured-memory/projection.md` + `ownership.json` if moved) — it directly depends on running before message field stripping (`:1396-1400`).
  - Keep `const require = createRequire(import.meta.url)` + lazy `require("sucrase")` inside `upstreamPlugins`'s `typescript` branch so worker memory stays small.
- **Proposed File & Directory Structure**:
  ```text
  server/src/data/upstream/
    exportDatabase.ts    (orchestrator, presets, translator/HypaV3, repairs, plugins, characters/chats; ~850 L)
    exportFields.ts      (METATRON_ONLY_SETTINGS & declarative field/slot tables + settingDefaults; ~200 L)
    exportSecrets.ts     (placeNamedKeys, reportOmittedKeys, clearAuxiliaryKeys, clearPluginSettings, clearRequestCredentials; ~320 L)
    exportStage.ts       (existing)
    exportWorker.ts      (existing)
    ...
  ```
- **Dependencies Before vs After**:
  - Before: `exportStage.ts -> exportDatabase.ts -> { databaseProjection, memoryStore, assetReferences, shared/* }`.
  - After: `exportStage.ts -> exportDatabase.ts -> { exportFields.ts, exportSecrets.ts, databaseProjection, memoryStore, assetReferences, shared/* }`; `exportSecrets.ts -> exportFields.ts`. Strictly acyclic!
- **Circular Dependency Prevention Strategy**: One-way DAG (`exportDatabase.ts` -> `exportSecrets.ts` -> `exportFields.ts`); relative `.ts` imports, `import type`, erasable TS (`STRUCTURE.md` T1/T2). Check `exportHelpers.ts` vs exporting `addEntry`/`isKey` from `exportFields.ts` so `exportSecrets.ts` never imports from `exportDatabase.ts`.
- **Preserving Existing Public APIs**: Keep all 5 exports (`buildUpstreamDatabase`, `UpstreamExportRows`, `UpstreamExportChats`, `UpstreamExportOptions`, `UpstreamExport`) in `server/src/data/upstream/exportDatabase.ts` unchanged; update `docs/structure/backup-sync-hub.md` and `docs/structure/ownership.json` when creating new files.
- **Phased Extraction Sequence**:
  1. **PR 1 (Churn isolation)**: Extract `exportFields.ts` (pure data move, zero logic change).
  2. **PR 2 (Security-audit isolation)**: Extract `exportSecrets.ts` when next touching credential export or redaction.
- **Tests to Reinforce Beforehand**: Existing suites (`upstreamExport.test.ts`, `upstreamExport.credentials.test.ts`, `upstreamExport.roundTrip.test.ts`, `upstreamExportRoute.test.ts`) already cover the full contract including purity and round-trip. No pre-extraction test gap blocking PR 1/PR 2.
- **Phase-by-Phase Verification Methods**: `pnpm check:changed`, `pnpm --silent test:agent server/src/tests/{upstreamExport,upstreamExport.credentials,upstreamExport.roundTrip,upstreamExportRoute}.test.ts`, `pnpm --silent test:agent --changed`, optional `node util/upstream/checkBinCompat.mjs` (verifies upstream decoder compatibility for `D5`), and `pnpm check:docs` after guide edits.
- **Anticipated Side Effects & Rollback Procedures**: Zero runtime/format risk as long as `settingDefaults` initialization and `require("sucrase")` laziness stay intact. Watch `exportFields.ts` import graph so `DEFAULT_RESOURCE_KINDS` does not accidentally trigger extra worker overhead (already imported at module load today). Clean single-PR revert.
- **Tradeoffs / Drawbacks of Separation**: Adds 2 small files to `server/src/data/upstream/` and splits `placeNamedKeys`/`clearRequestCredentials` away from the `buildUpstreamDatabase` call site. Acceptable tradeoff specifically because `METATRON_ONLY_SETTINGS` drives most of the 30 commits/month churn and secret redaction benefits from a standalone audit surface.
- **Expected Agent Efficiency Gains `[E]`**: Routine "add a new metatron-only setting" tasks open only `exportFields.ts` (~200 L / ~2k est. tokens vs reading `exportDatabase.ts` at ~15.3k est. tokens — **~87% reduction** for the most common edit!). Secret-redaction audits read `exportSecrets.ts` (~320 L / ~3.5k est. tokens, ~77% reduction).

### 11. Scoring Breakdown

| Dimension           | Category                            | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                                                                        |
| ------------------- | ----------------------------------- | ------- | ------ | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | Responsibility entanglement         | 25      | 14     | High       | `[J]`/`[M]` Pure cohesive export pipeline, yet spans 4 schema-mapping domains (tables, presets/credentials/redaction, translator/HypaV3/repairs/plugins, characters/chats/memory projection) + dual doc owners. |
| Necessity           | Change frequency and growth rate    | 20      | 12     | High       | `[M]` `commits30d=30` (High 12–15 band), `commits90d=58`, `churn30d=435`, `churn90d=1,897`, driven largely by `METATRON_ONLY_SETTINGS`.                                                                         |
| Necessity           | Function complexity                 | 15      | 7      | High       | `[M]` `buildUpstreamDatabase` 225 L (`cyc=58`, `cog=74`), 3 fns > 100 L (including `placeNamedKeys` inner `place` branching missed by top-level AST `cyc=4`). Elevated 6–9 band.                                |
| Necessity           | Dependencies and coupling           | 15      | 9      | High       | `[M]` `fanOut=20`, `fanInProd=1`, acyclic, `cochangeDistinct90d=475` (top of High 6–9 band due to broad co-change with `shared/database.ts`, `sections.ts`, `en.ts`/`ko.ts`).                                   |
| Necessity           | Agent navigation cost               | 15      | 6      | High       | `[E]`/`[M]` ~15.3k est. tokens, well-sectioned with accurate guides; mild cost from dual guide ownership & touching full converter for 1-line setting additions.                                                |
| Necessity           | File size                           | 10      | 2      | High       | `[M]` 1,440 lines (1,000–1,499 band).                                                                                                                                                                           |
| **Necessity Total** |                                     | **100** | **50** | **High**   | `14 + 12 + 7 + 9 + 6 + 2 = 50`                                                                                                                                                                                  |
| Risk                | Data consistency and loss risk      | 25      | 14     | High       | `[J]`/`[M]` Detached copy only (never mutates SQLite), yet produces user `.bin` exports (`D5`) and `includeSecrets: false` redacted archives where bugs leak keys or corrupt upstream restore.                  |
| Risk                | Shared state and side effects       | 20      | 6      | High       | `[M]` 0 runtime mutable bindings (4 dossier items are read-only load-time `Set`/`Map`); lazy `require("sucrase")`, syntax-only `new Script`, `Date.now()` fallback; zero fs/fetch/timers/DOM.                   |
| Risk                | Lack of tests                       | 20      | 3      | High       | `[M]` Strong direct & indirect coverage: `upstreamExport.test.ts` (52), `credentials` (17, missed by direct import count), `roundTrip` (10), `upstreamExportRoute` (23), `serverPerfH1`, `checkBinCompat.mjs`.  |
| Risk                | Asynchronous and order dependencies | 15      | 2      | High       | `[M]` 100% synchronous (`0 async / 0 awaits`), with 7 subtle intra-function ordering invariants (top of 0–2 band).                                                                                              |
| Risk                | Impact on external APIs             | 10      | 9      | High       | `[M]` Defines upstream RisuAI `.bin` compatibility format (`D5`), `shared/upstreamExportReport.ts` codes, and secret-scrubbing export contract.                                                                 |
| Risk                | Circular dependency risk            | 10      | 0      | High       | `[M]` Completely acyclic (`inAnyEdgeSCC: []`).                                                                                                                                                                  |
| **Risk Total**      |                                     | **100** | **34** | **High**   | `14 + 6 + 3 + 2 + 9 + 0 = 34`                                                                                                                                                                                   |
