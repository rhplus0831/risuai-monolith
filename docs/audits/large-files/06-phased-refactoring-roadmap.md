# Phased Refactoring Roadmap

- **Baseline commit**: `433a985e0d7ed342f3b24d31fbf9d1e139870ec7`
- **Status**: **Design & sequencing proposal only — NO refactoring performed.**
- **Inputs**: [01-comprehensive-audit-report.md](./01-comprehensive-audit-report.md) · [04-dependency-analysis.md](./04-dependency-analysis.md) · [05-refactoring-priority-table.md](./05-refactoring-priority-table.md)

Every extraction MUST stay **behavior-preserving behind existing public facades/re-exports**, keep **one responsibility per PR**, and follow `STRUCTURE.md` invariants (`T1`–`T5`, `V1`–`V9`, `D1`–`D7`, `P1`–`P2`, `S1`–`S4`, `U1`–`U5`). Do **not** mix bugfixes, `U2` i18n sweeps, or symbol renames into extraction PRs.

---

## Wave 0 — Standalone Bugfixes & Surgical Dependency Breakers (Lowest Blast Radius, Highest Leverage)

**Goal**: Land high-value standalone correctness fixes and dissolve 4 of the 5 targeted static/dynamic value SCCs via tiny leaf modules _before_ opening any large file.

1. **Standalone defect PRs (1 bug per PR, test-first per `V6`)**:
   - `journalRecovery.ts:380-407` (`validRecoveryOp` `__proto__` checks) and `:2869-2874` (`retryRead` permanent admission failure).
   - `PagesTab.svelte:2189-2198, 2363-2374` (`purgePage` pre-await capture; `importPackage` post-switch guard).
   - `characters.ts:736` (Tavern `.jsonl` comma-operator bug) and `characterCards.ts:2502` (`confirmCardLowLevelAccess` ordering).
   - `chatHistoryStore.ts:1834-1840` (`checkpointWal` silently swallowing `failed(error)`).
   - `shared/promptCacheDiff.ts:845-870` (live `first_break`/`trimmed` overlap bug).
   - `resourceStore.ts:5111-5122, 4581` (`close()` clearing `withdrawalListeners`; `changeChatTrash` using `now()`).
   - `openAI/requests.ts:928-933` vs `:1438` (tool-call loop `arguments` validation divergence).
   - `v3.svelte.ts:985-1021` (`addProvider` unload cleanup) & `SafeElement` `CSS.escape` (`:559-564`).
   - `CharConfig.svelte:1560` (guarded `JSON.parse`) & missing `{:catch}` blocks (`:1534, 1623`).
   - `llm/request.ts:1759-1774` (`requestOllama` stream `try/catch` + abort listener cleanup).
   - `triggers.ts:2069` (`v2GetDictVar` `Object.hasOwn`), `composerDrafts.svelte.ts:298` (`hookDrafts` cleanup), `PromptCacheInspectorModal.svelte:790-799` (`backdropDismiss`/`dialogLayerZ.panel`/`topEscapeOwner`).
   - Dead-code PRs: remove `memoryStore.ts:610-622` (`keptPromptRunIds`), `globalApi.svelte.ts:759-766` (`getFetchData`), `shared/database.ts:783` (`OutputModal`), `dynamicSection.ts:886,1069` (`requestCompaction`).
2. **Surgical SCC / side-effect breaker PRs** _(can run in parallel across server & client)_:
   - `server/src/data/storePrimitives.ts` + `server/src/data/memory/schema.ts` → **dissolves 7-file `server/src/data/` static SCC**.
   - `server/src/prompt/memory/limits.ts` + `server/src/prompt/memory/jobHost.ts` → **dissolves 7-file `server/src/prompt/` static SCC**.
   - `server/src/llm/shared.ts` (token-cap helpers + drop `openAI/requests.ts:66` barrel re-export) → **dissolves 3-file `server/src/llm/` static SCC**.
   - `server/src/jobs/jobFailure.ts` (`markFailure` + `JOB_MAX_DURATION_MS`) → **cuts `llm/requests.ts → generationJobs.ts` edge**.
   - `server/src/prompt/memory/structured/writerSettings.ts` → **cuts `routes/structuredMemory.ts → writer.ts` edge**.
   - `src/ts/hash.ts` → **stops `characterCards.ts`/`globalApi.svelte.ts` executing `parser.svelte.ts` side effects on import**.
   - `src/ts/storage/chatNoticeLabels.ts` → **decouples `journalRecovery.ts`/`ReloadNotice.svelte` from `chatStore.svelte.ts`**.
   - `src/ts/process/followedJobs.ts` → **dissolves 2-file `serverCommands ↔ chatStatus` static SCC**.
   - Move `void import("../alert")` from `structuredMemory.svelte.ts:4235` to `memoryRecordPress.ts:159` → **exits 106-file dynamic SCC**.

**Verification**: `pnpm check:changed`, focused Vitest files for touched modules, `pnpm --silent test:agent --changed` (use bare `pnpm test:agent` for cross-layer edits), `pnpm check:tests`, and `pnpm check:docs` where `docs/structure/` changes.

---

## Wave 1 — P0 Core Structural Redesigns (9 Files, 52,225L)

Split sequentially within each tightly coupled lane (see Conflict-Avoidance Matrix in Section 3). Keep every existing facade export identical.

| Track              | Target                                                             | Prerequisite Tests / Guards                                                                                               | Key Extraction Sequence (summaries — see `targets/*.md`)                                                                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Server Data**    | `server/src/data/resourceStore.ts` (5,737L, N=85/R=73)             | `storePrimitives.ts` landed; verify `resourcePatchParts.test.ts` slow budget                                              | `recordPatchEngine.ts` → `storeSnapshot.ts` → `pluginStorageOps.ts` → `resourceTrashOps.ts` → `characterVersionOps.ts` → `messageSearch.ts`                                                                                                                     |
| **Server Data**    | `server/src/data/chatStore.ts` (5,687L, N=87/R=61)                 | Test `chat_receipt_skips`/`ignoreMemoryReceipts`, `MAX_REROLL_ROLLBACK_TOTAL_BYTES`, legacy combined migrations           | `chat/{types,schema,summary,feedDiff,prepare,rerollRecovery,window,search,applyOps,snapshot}.ts` (dedup `MEMORY_*_SQL` into `memory/schema.ts`)                                                                                                                 |
| **Server Prompt**  | `server/src/prompt/assemble.ts` (5,506L, N=89/R=62)                | `memory/limits.ts` landed                                                                                                 | `assemblyTypes.ts` → `entryProvenance.ts` → `contextReport.ts` → `cacheMarkers.ts` → `memory/structuredStep.ts` → `memory/hypav3Step.ts` → `loreAssembly.ts`                                                                                                    |
| **Server Prompt**  | `server/src/prompt/runner.ts` (3,024L, N=84/R=67)                  | `memory/jobHost.ts` landed; preserve streamed vs buffered tail order & `stage4` emotion skip                              | `replyStream.ts` → `runner/{memoryPrompts,replyLifecycle,alternatives,postReply}.ts`                                                                                                                                                                            |
| **Client Storage** | `src/ts/storage/chatStore.svelte.ts` (11,098L, N=95/R=85)          | `chatNoticeLabels.ts` landed; freeze `chatStoreMock.ts` `satisfies typeof import(...)` contract                           | `chatStore/{validation,opCoalesce,projection,journal,state.svelte,locksAndStreaming.svelte,jobHydration,loading,mutations,resultDiff,lifecycle,workQueue,remoteSync}.ts` (pure leaves first!)                                                                   |
| **Client Storage** | `src/ts/storage/resourceSync.svelte.ts` (7,951L, N=91/R=82)        | Add tests for `pluginUninstallWrite` & `reloadUnattended`; keep `records.svelte.ts` proxy/`__proto__` rules               | `resourceSync/{recordParts,recordMergeAdapters,batchPacking,syncState.svelte,journalBridge,secretWrites,directWrites,conflictRecovery,refreshLoop,remoteFeed}.ts`                                                                                               |
| **Client Storage** | `src/ts/storage/journalRecovery.ts` (2,903L, N=75/R=64)            | Wave 0 bugfixes & `chatNoticeLabels.ts` landed                                                                            | `recoveryDecisions.ts` → `recoveryChatMerge.ts` (explicit `befores` param) → `recoveryDetails.ts` → `recoveryApply.ts`                                                                                                                                          |
| **Plugin Sandbox** | `src/ts/plugins/apiV3/v3.svelte.ts` (6,519L, N=91/R=73)            | Update `vite.config.ts:36` `logSites` in the _exact same PR_ moving `api.log`/`api.alert`!                                | `safeDom.ts` → `instanceRecord.ts` → `pluginNetworkPolicy.ts` → `pluginConsent.ts` → `pluginProjectionRefresh.ts` → `pluginChatReads.ts` → `pluginDataWrites.ts` → `chatInstances.ts` → `hostApi{Data.svelte,Ui.svelte,Extensions}.ts`                          |
| **Chat UI**        | `src/lib/ChatScreens/DefaultChatScreen.svelte` (3,800L, N=83/R=63) | Run full `DefaultChatScreen.*.test.ts` (9 suites) + affected E2E specs; keep `observedTranscript`/`followSendTail` atomic | `textareaAutoSize.ts` → `NewMessageButton.svelte` → `ScreenshotSelectionBar.svelte` → `chatScreenScreenshot.svelte.ts` → `ChatNavBar.svelte` → `chatScreenNav.svelte.ts` → `ChatComposerMenu.svelte` → `chatScreenHooks.svelte.ts` → `chatScreenSend.svelte.ts` |

_(Wait to start `resourceSync.svelte.ts` internal split until `chatStore.svelte.ts`'s pure leaves settle, or coordinate behind a narrow chat-sync interface so the 48×/90d co-change pair never collides.)_

---

## Wave 2 — P1 Prioritized Refactorings (8 Files, 27,725L)

1. **`server/src/jobs/generationJobs.ts`** (4,023L): `chatBaseline.ts` → `jobIdentity.ts` → `jobDelivery.ts` (keep synchronous admission & `CommittedWriteError` non-rollback intact).
2. **`src/ts/process/structuredMemory.svelte.ts`** (4,347L): `structuredMemory/{transport,parsers,client,package,coverage,viewAdapters,pageViews,runViews}.ts` (keep `memoryTextSearch`, `memoryTranscriptGate`, and `memoryPagesSession` identity behind facade).
3. **`src/lib/Others/StructuredMemory/PagesTab.svelte`** (4,587L): after Wave 0 `purgePage`/`importPackage` fix → `PagesTreeSidebar`, `PagesRecordsFold`, `PagesFactsSection`, `PagesRelationshipsSection`, `PagesHistorySection`, `PagesToolsBar`, `PagesCompactControls`, `pageLoreExport.ts`.
4. **`src/lib/ChatScreens/Chat.svelte`** (3,280L): add `chatRowTriggers.test.ts` → `chatRowPopupEditor.ts`, `chatRowTriggers.ts`, `chatRowActions.ts`, `chatDisplayPrePass.svelte.ts`, `ChatRowGuiHtml.svelte` _(keep `lucideIcon` inlined!)_.
5. **`src/ts/parser/parser.svelte.ts`** (2,371L): after `src/ts/hash.ts` → `domPurifyHooks.ts`, `markdownHighlight.ts`, `cbsHost.svelte.ts`, `styleScoping.ts`, `styleHistory.svelte.ts`, `assetMacros.svelte.ts` _(verify Vitest TDZ ordering!)_.
6. **`src/ts/characterCards.ts`** (2,721L): after `src/ts/hash.ts` → `src/ts/cards/{cardFormats,cardSpecImport,cardExport,cardUrlImport,realmHub}.ts`.
7. **`server/src/routes/structuredMemory.ts`** (3,075L): after `writerSettings.ts` → `structuredMemory/{shared,find,readRoutes,editRoutes,lifecycleRoutes}.ts` (preserve sync admission checks across all 34 routes).
8. **`shared/structuredMemory.ts`** (3,321L): **quiet merge window** (207 total importers!) → strict one-way DAG under `shared/structuredMemory/{constants,storyDates,records,routes,projection,reconcile,settings}.ts` (pure zero-logic re-export barrel, relative `.ts` + erasable TS).

---

## Wave 3 — P2 Test-First / Design-First Targets (15 Files, 32,231L)

Do **not** start extraction until each file's prerequisite test or design item completes:

- **Test-first gates**: `TriggerV2List.svelte` (nested-block drag-and-drop & schema tests), `writer.ts` (`compactChanges`/`compactStagedPages` fallback+abort), `jobChannel.ts` (`callbackCharacter` pinned-card test + rename `recoverJobChat` → `recoverBarrierJobChat`), `server/src/lua/bindings.ts` (preserve 50/50 `S2` guard centralization + fix default `lowLevelAccess`), `server/src/prompt/triggers.ts` (characterize all 13 early-abort returns + `S2` sites).
- **Upfront-design gates**: `server/src/app.ts` (`onMaintenance`/`dispose()` ordering design), `draftJournal.ts` (seam between mutation journal & composer domains keeping IDB txn barriers), `composerDrafts.svelte.ts` (wait for 10c/100c bug-fix burst to settle), `memoryStore.ts` (document `readRecordRevision` + `memory/schema.ts` alignment), `openAI/requests.ts` (replace 31-level ternary table + unify `toolLoop.ts` post-Wave-0 fix).
- **Coordinated client core SCC targets**: `translator.ts` (keep `shared/scripts/regex.ts` quirk parity), `serverCommands.ts` (rename `recoverJobChat` → `recoverFollowedJobChat` after `followedJobs.ts`), `characters.ts` (after Wave 0 bugfixes), `globalApi.svelte.ts` (continue active shrinkage via `downloads.ts`/`fetchTransport.ts`/`assetSources.ts`), `memoryTasks.ts` (after `memory/limits.ts`).

---

## Wave 4 — P3 Opportunistic Extractions (16 Files) & P4 Keep As Is (7 Files)

- **P3 (16 files — improve only when already editing that domain)**: `stableDiff.ts` _(add missing provider-branch tests first!)_, `pages.ts`, `anthropic.ts`, `placement.ts`, `llm/requests.ts`, `llm/request.ts`, `records.svelte.ts`, `CharConfig.svelte`, `chatHistoryStore.ts`, `hypav3.ts`, `PromptCacheInspectorModal.svelte`, `retrieve.ts`, `exportDatabase.ts`, `edits.ts`, `shared/promptCacheDiff.ts`, `shared/cbs/evaluator.ts`.
- **P4 (7 files — explicitly DO NOT split)**: `shared/database.ts`, `shared/jobs.ts`, `shared/contextReport.ts`, `shared/cbs/registry.ts` _(do add tests for 61 unnamed callable CBS functions)_, `src/ts/parser/partialEdit.ts`, `server/src/prompt/dynamicSection.ts`, `server/src/prompt/memory/structured/dynamicItems.ts`.

---

## 3. Parallel-Development Conflict-Avoidance Matrix

Do **NOT** run these pairs concurrently in parallel PRs:

| Lane A                                            | Lane B                                                           | Why                                                        |
| ------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------- |
| `src/ts/storage/chatStore.svelte.ts`              | `src/ts/storage/resourceSync.svelte.ts`                          | 48× co-changed/90d; ~60 imported symbols                   |
| `src/ts/storage/draftJournal.ts`                  | `src/ts/storage/journalRecovery.ts` / `composerDrafts.svelte.ts` | 16× / 15× co-changed; shared IDB & recovery contracts      |
| `server/src/data/resourceStore.ts`                | `server/src/data/chatStore.ts` / `memoryStore.ts`                | 60× / 32× co-changed; shared SQL table ownership & epoch   |
| `server/src/prompt/assemble.ts`                   | `server/src/prompt/runner.ts`                                    | 41× co-changed; 8 consumed exports                         |
| `src/lib/ChatScreens/DefaultChatScreen.svelte`    | `src/lib/ChatScreens/Chat.svelte`                                | 23× co-changed; greeting row + shared contexts             |
| `src/lib/Others/StructuredMemory/PagesTab.svelte` | `structuredMemory.svelte.ts` / `shared/structuredMemory.ts`      | 33× / 66× / 24× co-changed; shared `memoryPagesSession`    |
| `src/ts/characterCards.ts`                        | `src/ts/characters.ts` / `parser.svelte.ts`                      | Mutual client SCC + shared `src/ts/hash.ts`                |
| `server/src/llm/openAI/requests.ts`               | `server/src/llm/anthropic.ts` / `llm/request.ts`                 | 17× / 12× co-changed; shared `llm/shared.ts`               |
| _Any structural extraction PR_                    | _`src/lang/{en,ko}.ts` `U2` migrations_                          | Top-2 co-changed files across nearly all UI/client targets |

Safe parallel tracks (disjoint ownership): e.g., **Server Data** ∥ **Server Prompt** ∥ **Server LLM** ∥ **Plugin Sandbox** ∥ **Chat UI** ∥ **Structured Memory** (after Wave 0 leaf PRs land).

---

## 4. Verification, Rollback & Tradeoff Governance

### Phase-by-Phase Verification (`STRUCTURE.md` V1–V9)

1. **Type checks**: `pnpm check:changed` (use `pnpm check` when touching `vite.config.ts`, `tsconfig*`, or `shared/` contracts).
2. **Unit & contract tests**: focused Vitest runs + `pnpm --silent test:agent --changed` (bare `pnpm test:agent` for cross-layer edits affecting `shared/` or client↔server wire contracts).
3. **Slow / E2E / Build**: run affected `slow` tests (`resourcePatchParts.test.ts` for `resourceStore.ts`), affected Playwright specs (e.g., `DefaultChatScreen`, `StructuredMemory`), and `pnpm build` when touching `vite.config.ts` (`logSites`!) or Vite chunking (`markdownHighlight.ts`).
4. **Test/Doc hygiene**: `pnpm check:tests` after adding/moving tests; update `docs/structure/ownership.json` and affected guides + run targeted Prettier and `pnpm check:docs`; `rg` moved exports/filenames across `src`, `server`, `shared`, `public`, `util`, `e2e`, `docs` (`V4`).
5. **Re-measure SCC count** after Wave 0 to prove static value SCCs drop from **10 → 5** (eliminating `server/src/data/` 7-file, `server/src/prompt/` 7-file, `server/src/llm/` 3-file, and `serverCommands ↔ chatStatus` 2-file SCCs, plus shrinking `structuredMemory.svelte.ts` out of the 106-file dynamic SCC).

### Rollback Procedures

- Keep every extraction PR pure (move + re-export facade, zero behavior change) so `git revert <sha>` cleanly restores the prior single-file layout without unwinding feature work or schema migrations.
- For `shared/` and high-fan-in facades (`chatStore.svelte.ts`, `resourceStore.ts`, `v3.svelte.ts`), **keep the top-level file as a re-export barrel** until consumers migrate lazily, eliminating mass-import rollback risk.
- Never alter persisted SQL DDL text (`HISTORY_RETENTION_INDEXES_SQL`), persisted spellings (`seperateModels`, `seperateParameters`, `moduleIntergration`, `PresensePenalty`), or `risuai.d.ts` signatures inside an extraction PR.

### Balanced Tradeoffs & Expected Agent Efficiency Gains `[E]`

- **Costs / drawbacks of separation**: Roughly **+95–120 new modules** across Waves 0–3 `[E]`, more file hops when tracing end-to-end flows, extra `import type` plumbing under `verbatimModuleSyntax` / Node type-stripping, and small short-term maintenance cost updating `docs/structure/ownership.json` and mock factories (`chatStoreMock.ts`, `bootMocks.ts`).
- **Expected agent operational gains `[E]`**: Current P0 files average **~67k est. tokens each** (`chatStore.svelte.ts`: ~122k; `resourceSync.svelte.ts`: ~90k; `v3.svelte.ts`: ~72k) — exceeding typical single-window read budgets (`read_file` caps at 46 KB). Decomposing P0+P1 into cohesive 200–700L modules should reduce typical single-task agent reads by **~55–75%** `[E]` (e.g., ~5–15k est. tokens per targeted module + facade index instead of 40–122k), cut merge conflicts across parallel agents, and prevent silent coupling bugs during scoped edits.
- **Recommended ongoing guardrail**: Mirror `util/testFileBudgets.json` (`TEST_LINES_BUDGET = 2,500`) with a lightweight **advisory** production-file ceiling (e.g., warn in CI/check scripts when a non-registry production file crosses `1,500L` or grows `> +400L` in 30d), rather than blocking urgent bugfixes.
