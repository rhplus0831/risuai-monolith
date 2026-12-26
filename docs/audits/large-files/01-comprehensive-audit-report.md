# Comprehensive Large-File Structural Audit Report

- **Baseline commit**: `433a985e0d7ed342f3b24d31fbf9d1e139870ec7` (`2026-12-26T18:09:56+09:00`, branch `dev`)
- **Scope**: Read-only structural audit and refactoring design across `/home/codex/risuai-metatron`. **No refactoring was performed.**
- **Methodology & Rubric**: [02-measurement-methodology-and-criteria.md](./02-measurement-methodology-and-criteria.md)
- **Raw Data**: [03-all-files-statistics.csv](./03-all-files-statistics.csv) · **Scores & Links**: [05-refactoring-priority-table.md](./05-refactoring-priority-table.md)

> [!IMPORTANT]
> **Key Headline**: Just **3.1% of production files** (32 files `>= 2,000` lines) hold **30.2% of all production code** (119,710 of 396,223 lines), and the **6 files `>= 5,000` lines** alone hold **10.7%** (42,498 lines). Every single one of the **10 highest-churn production files in the last 30 days** is rated **P0 or P1** in this audit. Meanwhile, **7 audited files** (including `shared/database.ts`, `shared/jobs.ts`, `shared/cbs/registry.ts`, `shared/contextReport.ts`) are explicitly recommended **`Keep as is` (P4)** — proving line count alone does not drive refactoring.

---

## 1. Phase 1 — Comprehensive Repository Survey `[M]`

### 1.1 Full Tracked-File Census by Classification

Out of **2,758 tracked files** at baseline `433a985e0`, **2,346** are classified as code/config/data/test files (recorded in [03-all-files-statistics.csv](./03-all-files-statistics.csv)), and **412** are non-code docs/static/payload files accounted for separately.

| Category              | Files | Total Lines `[M]` | Bytes `[M]` | `>= 5,000L` | `2,000–4,999L` | `1,000–1,999L` | Notes                                                                                                                                  |
| --------------------- | ----: | ----------------: | ----------: | ----------: | -------------: | -------------: | -------------------------------------------------------------------------------------------------------------------------------------- |
| `production`          | 1,017 |           396,223 |  17,356,560 |       **6** |         **26** |         **70** | `src/`, `server/`, `shared/` authored runtime code                                                                                     |
| `test`                |   982 |           585,865 |  27,272,269 |           0 |             25 |            178 | Max **2,499L** (governed by `TEST_LINES_BUDGET = 2,500`)                                                                               |
| `tooling`             |    78 |            35,761 |   1,645,029 |           0 |              0 |              6 | `util/`, `vite.config.ts`, `vitest*.ts`, `playwright.config.ts`                                                                        |
| `test_support`        |   170 |            32,778 |   1,417,409 |           0 |              1 |              4 | Largest: `server/src/tests/dynamicDevice/model.ts` (2,206L)                                                                            |
| `test_fixture`        |    31 |            18,839 |     783,485 |           0 |              1 |              6 | Largest: `server/src/tests/fixtures/memory/algorithms.json` (4,168L)                                                                   |
| `localization`        |     8 |            18,572 |   1,206,429 |           2 |              0 |              5 | `src/lang/en.ts` (6,061L), `ko.ts` (5,934L), 5 others 1.2–1.4kL                                                                        |
| `test_e2e`            |    42 |            16,498 |     773,418 |           0 |              0 |              1 | Largest: `e2e/transformAndWindowedSeam.spec.ts` (1,136L)                                                                               |
| `declaration_api`     |     3 |             2,482 |      92,729 |           0 |              1 |              0 | `src/ts/plugins/apiV3/risuai.d.ts` (2,471L, public plugin contract)                                                                    |
| `vendor`              |     6 |               698 |      36,949 |           0 |              0 |              0 | `src/ts/rpack/*` (search-excluded in `.ignore`)                                                                                        |
| `config_or_data_json` |     9 |               259 |       7,424 |           0 |              0 |              0 | Non-fixture JSON in code roots                                                                                                         |
| **Excluded non-code** |   412 |                 — |           — |           — |              — |              — | `docs/` (325), `public/` (25), `server/assets/token/` (16, ~56–61 MB), `src/etc/docs/` (4), `deploy/` (2), repo config (2), other (38) |

> [!TIP]
> **Governance asymmetry discovered**: The repository already enforces `TEST_LINES_BUDGET = 2,500` on Vitest test files via `util/testFileBudgets.json` and `pnpm check:tests` (`docs/structure/test-harness.md`), which successfully kept all 982 test files under 2,500 lines (max: `RecoveryDrafts.test.ts`, 2,499L). **No equivalent growth alarm exists for production files**, allowing `chatStore.svelte.ts` to reach 11,098 lines in 88 days.

### 1.2 Production Distribution by Top-Level Directory `[M]`

| Directory | Prod Files | Total Lines | `>= 2,000L` | `>= 1,000L` | Share `>= 2,000L` |
| --------- | ---------: | ----------: | ----------: | ----------: | ----------------: |
| `src/`    |        615 |     213,665 |          14 |          50 |              2.3% |
| `server/` |        267 |     142,384 |          16 |          42 |          **6.0%** |
| `shared/` |        135 |      40,174 |           2 |          10 |              1.5% |
| **Total** |  **1,017** | **396,223** |      **32** |     **102** |          **3.1%** |

`server/` has **2.6× higher density** of `2,000+` line files than `src/` (6.0% vs 2.3%) — driven largely by large closure factories (`createResourceStore`, `createChatTables`, `assemblePrompt`, `createGenerationJobs`, `createMemoryTasks`, `createLuaBindings`, `registerStructuredMemoryRoutes`).

### 1.3 Change Velocity & Growth Hotspots `[M]`

Repository velocity at baseline `433a985e0`: **2,350 non-merge commits in 30d**, **5,001 filtered non-merge commits in 90d** (5,007 raw; 6 `.git-blame-ignore-revs` commits excluded), and **100 commits spanning just ~28 hours** (`1c5a00e48` on `2026-12-25T13:54:11+09:00` → baseline).

**Top 10 Most-Churned Production Files (Last 30 Days)**:

| 30d Commits | 90d Commits | 100c Commits | Net 30d |  Lines | File                                           | Priority |
| ----------: | ----------: | -----------: | ------: | -----: | ---------------------------------------------- | :------: |
|          76 |         177 |            5 |  +2,393 | 11,098 | `src/ts/storage/chatStore.svelte.ts`           |  **P0**  |
|          70 |         165 |       **14** |  +1,383 |  3,800 | `src/lib/ChatScreens/DefaultChatScreen.svelte` |  **P0**  |
|          69 |         150 |            1 |  +1,662 |  5,737 | `server/src/data/resourceStore.ts`             |  **P0**  |
|          66 |         151 |            8 |  +1,580 |  6,519 | `src/ts/plugins/apiV3/v3.svelte.ts`            |  **P0**  |
|          61 |         122 |            6 |    +647 |  3,280 | `src/lib/ChatScreens/Chat.svelte`              |  **P1**  |
|          61 |         126 |            1 |    +207 |  3,024 | `server/src/prompt/runner.ts`                  |  **P0**  |
|          59 |         112 |            0 |  +2,111 |  5,506 | `server/src/prompt/assemble.ts`                |  **P0**  |
|          59 |         140 |            0 |    +951 |  3,321 | `shared/structuredMemory.ts`                   |  **P1**  |
|          57 |         150 |            3 |  +1,394 |  7,951 | `src/ts/storage/resourceSync.svelte.ts`        |  **P0**  |
|          56 |         128 |            1 |  +1,600 |  5,687 | `server/src/data/chatStore.ts`                 |  **P0**  |

**Notable recent burst files (last 100 commits, ~28 hours)**: `DefaultChatScreen.svelte` (14), `composerDrafts.svelte.ts` (10), `v3.svelte.ts` (8), `journalRecovery.ts` (7), `Chat.svelte` (6), `chatStore.svelte.ts` (5), `parser.svelte.ts` (5), `draftJournal.ts` (5). _(Two smaller high-burst files under 1,000L — `inputTranslation.svelte.ts` 431L/8c and `chatStyleSyntax.ts` 347L/6c — sit outside the large-file threshold.)_

**Localization & Test Churn Context**: `src/lang/en.ts` and `src/lang/ko.ts` are top co-change conflict partners across nearly every UI/client audit target. Top-churned test files mirror the top production files: `StructuredMemoryPanel.test.ts` (94c/90d), `memoryTasks.test.ts` (81c), `assemble.test.ts` (77c), `chatStore.test.ts` (77c), `structuredMemoryRoutes.test.ts` (75c).

---

## 2. Phase 2 & Phase 4 — Portfolio Summary (55 Audited Targets)

- **Audited scope**: 6 files `>= 5,000L` + 26 files `2,000–4,999L` + 23 files `1,000–1,999L` (selected by rules C1–C5) = **55 files, 152,276 lines (38.4% of production code), ~1,731k est. tokens `[E]`**.
- **Verdicts**: `Structural redesign` **12** · `Partial extraction` **36** · `Keep as is` **7**.
- **Priorities**: **P0: 9** (52,225L) · **P1: 8** (27,725L) · **P2: 15** (32,231L) · **P3: 16** (30,336L) · **P4: 7** (9,759L).

Full sortable matrix and all 12 rubric sub-scores: [05-refactoring-priority-table.md](./05-refactoring-priority-table.md).

### Five Dominant Architectural Patterns Found

1. **Accidental static value SCCs caused by 1–2 misplaced leaf primitives** `[M]`:
   - All **7 files** in `server/src/data/` (`resourceStore.ts`, `chatStore.ts`, `memoryStore.ts`, `checkpointStore.ts`, `chats.ts`, `dataHealth.ts`, `snapshots.ts`) form a static value SCC solely because leaf validators/constants (`isValidResourceId`, `ResourceValidationError`, `nextRevision`, `snapshotRows`, `STAGED_CHAT_SEQS`, `COUNT_USER_TURNS_SQL`) live inside the two largest stores.
   - All **7 files** in `server/src/prompt/` form a static value SCC solely because `MEMORY_TASK_LIMITS` lives inside `memoryTasks.ts` and 6 job-to-memory helpers live inside `runner.ts`.
   - All **3 files** in `server/src/llm/` (`request.ts`, `openAI/requests.ts`, `openAI/responses.ts`) cycle solely because of `enforceOutputTokenCap`/`isOutputTokenCap` and a barrel re-export at `openAI/requests.ts:66`.
   - On the client, `structuredMemory.svelte.ts` (96% rune-free!) joins the **106-file dynamic-value SCC** solely via a single `void import("../alert")` at `:4235`, and `serverCommands.ts ↔ chatStatus.svelte.ts` cycles over 5 store/key helpers.
2. **God-factory closures hiding complexity from flat AST scans** `[M]`:
   - Huge factory functions (`createResourceStore` 3,981L, `createChatTables` 3,184L, `assemblePrompt` 3,107L, `createGenerationJobs` 2,916L, `createLuaBindings` 1,971L, `draftJournal` 1,965L, `registerStructuredMemoryRoutes` 1,944L, `createMemoryTasks` 1,915L, `makeRisuaiAPIV3` 1,855L, `runSpeaker` 1,857L) bundle dozens of closure-shared bindings and hide real branching inside callbacks (`.then(...)`, `withDatabase(...)`, stream starts).
3. **Massive mutable/reactive state surfaces** `[M]`:
   - Top module/component mutable+reactive binding counts (verified manually to separate immutable `Set`/`Map` constants): `PagesTab.svelte` (146 runes, 85 mutable), `resourceSync.svelte.ts` (98 mutable/reactive), `chatStore.svelte.ts` (102 col-0 matches, 15 `$state`), `DefaultChatScreen.svelte` (91 runes, 49 mutable), `Chat.svelte` (85 runes, 71 mutable), `v3.svelte.ts` (39 mutated module bindings).
4. **Heavy cross-file duplication & same-name confusion** `[M]`:
   - `errorText(error: unknown)` duplicated **12+ times** across `src/` and `server/`.
   - `stopsToolLoop` + `autofillRequestUrl` duplicated across `openAI/requests.ts`, `anthropic.ts`, and `openAI/responses.ts`.
   - `server/src/llm/request.ts` vs `server/src/llm/requests.ts`: clean layering, confusing singular/plural naming.
   - `recoverJobChat` collision: **two unrelated functions** share the exact name at `src/ts/network/jobChannel.ts:783` and `src/ts/process/serverCommands.ts:635`.
   - `hasher` (3 lines) imported from the 2,371L `parser.svelte.ts` by `characterCards.ts` and `globalApi.svelte.ts`, triggering global `DOMPurify.addHook` and 3 `$effect.root` blocks on import.
5. **Strong test foundation with targeted blind spots** `[M]`:
   - Most core stores and pipelines have strong direct + indirect Vitest suites (hundreds to thousands of cases). Actual risk concentrates in **specific uncovered edges**: `pluginUninstallWrite` & `reloadUnattended` (`resourceSync.svelte.ts`), `chat_receipt_skips`/`ignoreMemoryReceipts` (`server/src/data/chatStore.ts`), nested-block drag-and-drop (`TriggerV2List.svelte`), 6 image provider branches (`stableDiff.ts`), `callbackCharacter` pinned-card path (`jobChannel.ts`), 61 unnamed callable CBS functions (`shared/cbs/registry.ts`), and `compactChanges`/`compactStagedPages` abort/fallback paths (`writer.ts`). _(Note: runtime line/branch coverage was not measured.)_

---

## 3. High-Value Side Findings (Bugs, Security/Edge Gaps & Doc Drift)

The following concrete issues were uncovered during read-only source verification. **Fix these in standalone targeted bugfix/docs PRs, not mixed inside structural extraction PRs** (per `STRUCTURE.md` V6 and safe rollback practice).

### 3.1 Confirmed Defects & Security/Consistency Hazards `[M]`

| Severity | File & Location                                                        | Finding                                                                                                                                                                                                             |
| -------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **High** | `src/ts/storage/journalRecovery.ts:380-407`                            | `validRecoveryOp` blocks `__proto__` in `set`/`unset` but omits explicit checks on `meta.merge`/`mergeUnset` and `patchLore.set`.                                                                                   |
| **High** | `src/ts/storage/journalRecovery.ts:2869-2874`                          | `retryRead` swallows permanent `assertSaveAdmission()` failures after restore halt and keeps waking every 60s while `journal.enabled`.                                                                              |
| **High** | `src/lib/Others/StructuredMemory/PagesTab.svelte:2189-2198, 2363-2374` | `purgePage` fails to capture `baseRevision`/`pageData` before `await alertConfirm` (unlike `mergePage`/`splitPage`); `importPackage` skips `!mounted \|\| controlsOff` check after chat switch.                     |
| **High** | `src/ts/characters.ts:736`                                             | Live comma-operator bug in Tavern `.jsonl` import: `if ((presedLine.name && presedLine.is_user, presedLine.mes))`.                                                                                                  |
| **High** | `src/ts/characterCards.ts:2502`                                        | Legacy JSON `downloadRisuHub` calls `getHubResources(img)` before `confirmCardLowLevelAccess`.                                                                                                                      |
| **Med**  | `shared/promptCacheDiff.ts:845-870`                                    | Confirmed open bug (`docs/backlog/found-issues.md:451`): strict-prefix targets emit `baselineSegments[prefixCount]` as both `first_break` and `trimmed`.                                                            |
| **Med**  | `server/src/data/chatHistoryStore.ts:1834-1840`                        | `checkpointWal()` calls pure `failed(error)` inside `catch` without returning or logging it (silent error swallow).                                                                                                 |
| **Med**  | `server/src/data/resourceStore.ts:5111-5122, 4581`                     | `close()` omits `withdrawalListeners.clear()` (plus `unprojectedChats`/`replayPayloads`); `changeChatTrash` uses `Date.now()` instead of injected `now()` clock.                                                    |
| **Med**  | `server/src/llm/openAI/requests.ts:928-933` vs `1438`                  | Live divergence in duplicated tool-call loop: `requestHTTPOpenAI` rejects missing `arguments`, `wrapToolStream` checks only `!toolCall.function?.name`.                                                             |
| **Med**  | `src/ts/plugins/apiV3/v3.svelte.ts:985-1021, 4550-4588, 559-564`       | `unloadV3Plugin` never clears providers/`customV3ProviderMetaStore` (stale until reload); `SafeElement.getElementById`/`getElementsByClassName` lack `CSS.escape`; `saveSecretHeader` (`:5831`) is a `//TODO` stub. |
| **Med**  | `server/src/llm/request.ts:1759-1774, 1260, 1327, 1744`                | `requestOllama` streaming `ReadableStream.start` lacks `try/catch` calling `controller.error`; `abortSignal` listeners not removed on normal completion.                                                            |
| **Med**  | `server/src/prompt/triggers.ts:2069`                                   | `v2GetDictVar` lacks `Object.hasOwn` check (unlike `v2HasDictKey` at `:2130`).                                                                                                                                      |
| **Med**  | `src/lib/SideBars/CharConfig.svelte:1560, 1534, 1623`                  | Unguarded `JSON.parse(currentCharacter.voicevoxConfig.speaker)`; missing `{:catch}` blocks on ElevenLabs/NovelAI `{#await}`.                                                                                        |
| **Med**  | `src/ts/process/stableDiff.ts:603, 955, 971`                           | Inlay error paths in `dalle`/`openai-compat` bypass `imageErrorText(da.data)`.                                                                                                                                      |
| **Med**  | `src/ts/process/composerDrafts.svelte.ts:298`                          | `hookDrafts` omitted from `onChatRemoved` deletion loop.                                                                                                                                                            |
| **Med**  | `server/src/lua/bindings.ts:942`                                       | `tokenize(text, lowLevelAccess = true)` defaults to privileged `true` (callers currently safe, hazardous default).                                                                                                  |
| **Med**  | `src/lib/Others/PromptCacheInspectorModal.svelte:790-799`              | Contradicts `ui-theming.md:72-75`: omits `backdropDismiss`, uses hardcoded `z-50`, handles `Escape` without `topEscapeOwner()`.                                                                                     |
| **Low**  | `server/src/routes/structuredMemory.ts:2655`                           | `POST /held` checks `revision` before `chatAdoptionHold`, inconsistent with `/page-tools` and `/edits`.                                                                                                             |
| **Low**  | `src/lib/ChatScreens/DefaultChatScreen.svelte:3624-3634`               | Invalid nested `<button><Button>`; `CharConfig.svelte:904,1558` CSS typos (`p2`, `text=neutral-200`).                                                                                                               |
| **Low**  | `src/ts/characters.ts:191, 203-209`                                    | Unchecked `char.ccAssets[changeIndex].uri`; `addCharEmotion` strips `.png`/`.webp` but not `.gif`.                                                                                                                  |
| **Low**  | `server/src/prompt/memory/structured/retrieve.ts:1774` vs `1861`       | `FLOW_TARGET` inconsistency between `prepareRetrieval` and `retrieveLanes`.                                                                                                                                         |
| **Low**  | `server/src/prompt/memory/structured/edits.ts:597-604` vs `1269-1276`  | Orphan-ID divergence: `entryKeep`/`keepSection`/`relationshipKeep` keep unknown IDs, `factKeep` drops them.                                                                                                         |
| **Low**  | `src/ts/network/jobChannel.ts:379, 1793-1795`                          | Global `progressJobId` can conflict across concurrent legacy `progress` jobs.                                                                                                                                       |

### 3.2 Dead Exports / Code & Build Traps `[M]`

- **Silent build trap**: `vite.config.ts:36` hardcodes `"src/ts/plugins/apiV3/v3.svelte.ts"` in `logSites` (`src/ts/diagnostics/productionConsole.test.ts:36`) — moving `api.log` or chat-instance `api.alert` without updating `logSites` silently strips plugin logs in production builds.
- **Confirmed dead symbols**: `keptPromptRunIds` (`server/src/data/memoryStore.ts:610-622`, 0 callers, still cited in `writer.md:165`), `getFetchData` (`src/ts/globalApi.svelte.ts:759-766`, 0 prod callers), `type OutputModal` (`shared/database.ts:783`, 0 refs), `DynamicSectionStore.requestCompaction` (`server/src/prompt/dynamicSection.ts:886,1069`, 0 prod callers), `uuidv4` alias (`Chat.svelte:136`), duplicate `uuid` imports (`characterCards.ts:31`, `characters.ts:20`), duplicate `CheckInput` import (`CharConfig.svelte:55,94`), dead `else if (card.type2 === "main")` (`assemble.ts:1978-1982`).
- **Do-NOT-remove "unused" code trap**: `getDatabase()` calls inside `shared/cbs/registry.ts` (`:731, 749, 1421, 1616, 2220, 2284`) trigger `scopedDb()` target-existence checks in `parser.svelte.ts:2312` — do **not** delete them!

### 3.3 Architectural Documentation Drift (`docs/structure/`) `[M]`

- `server-resources.md:340-348` omits `unprojectedChats` and `hasPendingPluginDeletions`.
- `persistence.md:104,109` lists 4 private functions as exports; `L182` recommends `$state.snapshot` without the own-`__proto__` drop caveat across `records.svelte.ts`, `resourceSync.svelte.ts`, and `chatStore.svelte.ts`.
- `resource-sync.md:235` names `changeCharacterTrash` instead of adapter `submitCharacterTrash`, and omits `reloadUnattended`, `STATIC_COUNTS`, `MAX_BATCH_OPERATIONS`.
- `self-host-server.md` omits `promptSnapshots`, `dynamicSection`, and `RISU_PROMPT_SNAPSHOTS_*`.
- `server-generation.md:27` omits 5 of 6 exported job-to-memory helpers; `L201` names inline `ownerAbsentDeadline` as if top-level.
- `structured-memory/`: `readRecordRevision` / `memory_record_versions` (`memoryStore.ts:1756-1797`) has 0 matches across `docs/`; `panel.md:21-22` understates `PagesTab.svelte`; `writer.md:165` still cites dead `keptPromptRunIds`.
- `job-hydration.md#files` omits `GenerationChatWindowEvent`; `draft-recovery.md:13` lists private `checkComposerValue`; `display.md:140` doesn't distinguish LRU vs FIFO caches.

---

## 4. Main-Agent Final Cross-Validation Review

After compiling all 55 subagent reports, the main agent executed automated and manual verification ([`phase6_cross_validate.mjs` / `phase6_scores_exact.json`]):

1. **Completeness & Arithmetic Integrity**: **55 / 55** reports present, all 11 sections verified, **0 / 55** arithmetic mismatches across all 12 rubric categories, **0 / 55** deterministic file-size score mismatches.
2. **CSV Lexical Line-Count Fix**: Replaced `ts.createScanner` (which tripped on `/*` in template literals like `app.ts:977`) with a lexical line classifier; **0 / 1,320** non-Svelte mismatches (`code + comment + blank === totalLines`). Added closure-inclusive AST complexity columns (`inclMax*`) for all 55 targets.
3. **Priority Calibration Consistency**: Two files (`server/src/app.ts` N=63/R=53, `server/src/llm/openAI/requests.ts` N=61/R=49) were transparently promoted `P3 → P2` via documented qualitative overrides (hub coupling / live divergence + static value SCC). All other 53 targets conform strictly to numeric P0–P4 rules.
4. **Proposed-Path Conflict Reconciliation (5 collisions resolved)**:
   - `server/src/data/storePrimitives.ts` unified across `resourceStore.ts` + `chatStore.ts` (+ `COUNT_USER_TURNS_SQL`, `STAGED_CHAT_SEQS`).
   - `server/src/data/memorySchema.ts` vs `server/src/data/memory/schema.ts` → reconciled to **`server/src/data/memory/schema.ts`**.
   - `server/src/prompt/memory/limits.ts` unified across `assemble.ts` + `memoryTasks.ts`.
   - `src/ts/crypto/hash.ts` vs `src/ts/hash.ts` → reconciled to **`src/ts/hash.ts`**.
   - `src/ts/storage/chatStore/refusalNotice.ts` vs `src/ts/storage/chatNoticeLabels.ts` → reconciled to **`src/ts/storage/chatNoticeLabels.ts`** (keeps external callers outside `chatStore/`).
5. **Over-Modularization Guardrail Check**: Reviewed every proposed tree against repository conventions (`server/src/data/{normalize,restore}/`, `shared/` flat barrels, Svelte 5 runes, Node type-stripping `.ts` imports). Explicitly rejected splitting the 7 `Keep as is` files (`shared/database.ts`, `shared/jobs.ts`, `shared/contextReport.ts`, `shared/cbs/registry.ts`, `src/ts/parser/partialEdit.ts`, `server/src/prompt/dynamicSection.ts`, `server/src/prompt/memory/structured/dynamicItems.ts`).
6. **Missing-Dependency & Build-Config Checks**: Caught `vite.config.ts:36` `logSites`, `chatStoreMock.ts` `satisfies typeof import(...)`, `HISTORY_RETENTION_INDEXES_SQL` byte-identity check, `require("sucrase")` worker-heap laziness, `shared/` `T2` erasable TS rule, `structuredMemory.svelte.ts` `alert` import, and `server/src/llm/shared.ts` (already existing, 18 KB).
7. **Verification of Read-Only Scope**: No production, test, config, or guide files outside `docs/audits/large-files/` were modified or refactored.
