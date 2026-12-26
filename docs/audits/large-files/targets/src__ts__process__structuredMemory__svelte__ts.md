## `src/ts/process/structuredMemory.svelte.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P1`
- **Necessity**: **71 / 100** | **Risk**: **49 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                         |                                   Value | Tag   | Source / Notes                                                                                                                                                        |
| ------------------------------ | --------------------------------------: | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Total lines                    |                                   4,347 | `[M]` | AST dossier `metrics.totalLines`                                                                                                                                      |
| Code / Comment / Blank lines   |                         4,240 / 87 / 20 | `[M]` | AST dossier                                                                                                                                                           |
| Bytes                          |                                 188,587 | `[M]` | AST dossier `metrics.bytes`                                                                                                                                           |
| Estimated tokens (`bytes / 4`) |                                  47,147 | `[E]` | AST dossier `metrics.estTokensChars4`                                                                                                                                 |
| Callables / Named functions    |                               361 / 208 | `[M]` | `avg`: 15.6L, `p90`: 37L, `fnOver50`: 11, `fnOver100`: 2, `fnOver200`: 0                                                                                              |
| Largest named function         | `joinMemoryCoverage` (149L, L3140–3288) | `[M]` | 2nd > 100L: `memoryTextSearch` (102L, L2293–2394)                                                                                                                     |
| Max cyclomatic complexity      |          28 (`parseContents`, L898–938) | `[M]` | `avgCyclomatic`: 4.17, `sumCyclomatic`: 868                                                                                                                           |
| Max cognitive complexity       |  47 (`memoryPageSlotsUsed`, L3738–3788) | `[M]` | `maxNesting`: 6                                                                                                                                                       |
| Imports (value / type)         |                             18 (13 / 5) | `[M]` | 16 repo files (11 value, 5 type) + 4 external (`@aws-crypto/sha256-js`, `diff`, `fflate`, `svelte`)                                                                   |
| Exports (value / type)         |                                 93 / 33 | `[M]` | AST dossier `exportCount` / `exportTypeCount`                                                                                                                         |
| Fan-in (prod / direct test)    |                                 34 / 24 | `[M]` | 25 value + 9 type-only prod importers; 24 test files totaling 23,140L / 536 test cases                                                                                |
| Module mutable bindings        |                       4 (`moduleState`) | `[M]` | `settledMemoryWrites` (L354), `contentsReads` (L1437), `pendingPanelTarget` (L2826), `warnedChapterResults` (L4214) — AST `moduleMutableBindings` counts 2 `let` vars |
| Svelte runes total             |                                      13 | `[M]` | Verified directly via `rg`: 6 in `memoryTextSearch` (L2302–2363) + 7 in `memoryTranscriptGate` (L2894–2916); ~96% of file (4,168L) uses zero runes                    |
| Async functions / `await`      |                                 21 / 30 | `[M]` | AST dossier                                                                                                                                                           |
| Duplicate 8-line windows       |                                       0 | `[M]` | AST dossier `internalDuplicates8Line.totalRepeatedWindows: 0`                                                                                                         |

**Dossier anomaly check**: `sideEffectIndicators.fsCalls: 2` and `storageDom: 4` `[M]` are verified comment/identifier false positives (JSDoc references to `localStorage` at L3538/3540 and `window` variable/word at L4116/4140; only real DOM/browser check is `typeof window !== "undefined"` at L4233). `timers: 1` is real (`setTimeout` deadline at L1458). `consoleCalls: 1` is real (`console.warn(warning)` fallback at L4237).

### 2. Responsibilities & Code Locations

| Responsibility                                                                   | Line Range(s)          | Key Symbols / Functions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Approx. Lines | Tag   |
| -------------------------------------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------: | ----- |
| Imports, module header docs & result/refusal types                               | L1–421                 | Imports, `StructuredMemoryRefusal`, `StructuredMemoryResult`, `CHAT_MEMORY_WRITE_DEADLINE_MS`, `refusalOf`/`roundRefusalOf`/`editRefusalOf`, `settledMemoryWrites`, `readAnswer`                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |          ~421 | `[M]` |
| Receipt view, writer notice & status-row ranking                                 | L424–834               | `MemoryReceiptView`, `memoryReceiptView`, `newestAssistantMessageId`, `newestMemoryReceipt`, `MemoryWriterNotice`, `memoryWriterNotice`, `MEMORY_STATUS_ROWS`, `rankMemoryStatusRows`                                                                                                                                                                                                                                                                                                                                                                                                                                                                |          ~411 | `[M]` |
| Route JSON parsers / shape validators                                            | L836–1429              | `chatPath`, `isAdoption`, `isRebuild`, `isHealthFacts`, `parseContents` (cyc 28), `parseRound`, `parseCoverageRound`, `parseStoryRound`, `parseRelationshipsRound`, `parseRelationshipStandingsRound`, `parseFindRound` (70L), `parseThreadsRound`, `parseFactsRound`, `parse*Answer`, `parseRunsRound`, `parseRevisions`, `parseHealth`, `parseProjection`                                                                                                                                                                                                                                                                                          |          ~594 | `[M]` |
| HTTP route client & in-flight `contentsReads` dedup                              | L1430–2290, L2396–2577 | `contentsReads`, `startContentsRead`, `readStructuredMemoryContents`, `readStructuredMemoryRecord`, `readStructuredMemorySceneBudget`, chapters/trash/events/edit/revert/pageTool/held/import/inherit/restore/adopt/decline/reset/cost/clear/abandon/revisions/health/projection calls, `readRounds`, `readAtOneRevision`, `readPackage`, `readThreads`, `readStructuredMemoryFacts`, `readStructuredMemoryCoverage*`, `readStructuredMemoryStoryByIds`, `readStructuredMemoryRelationships*`, `findStructuredMemory`, `readStructuredMemoryFile`, `exportChatMemory`, `chatFileMemory`, `readStructuredMemoryRuns`, `readStructuredMemoryRunDetail` |        ~1,043 | `[M]` |
| Reactive text search factory (uses Svelte runes)                                 | L2293–2394             | `memoryTextSearch` (102L; 4 `$state` + 2 `$effect`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |          ~102 | `[M]` |
| Markdown ZIP package builder & Log exporter                                      | L2583–2815             | `metadataValue`, `renderMemoryPage`, `renderMemoryTimeline`, `renderMemoryThreads`, `renderMemoryFacts`, `zipPackage`, `buildStructuredMemoryPackage`, `buildStructuredMemoryLog`                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |          ~233 | `[M]` |
| Panel jump target handoff                                                        | L2818–2843             | `MemoryPanelTarget`, `pendingPanelTarget`, `requestMemoryPanelTarget`, `takeMemoryPanelTarget`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |           ~26 | `[M]` |
| Panel tab props & reactive transcript gate (uses Svelte runes)                   | L2851–2956             | `MemoryPanelTabProps`, `memoryTranscriptGate` (77L; 3 `$derived` + 2 `$state` + 2 `$effect`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |          ~106 | `[M]` |
| Coverage, hashing, reconciliation, timeline & chapter joining                    | L2959–3445             | `memoryMessageHash`, `memoryGreetingHash`, `memoryPanelGreeting`, `memoryGreetingChanged`, `memoryMessageHasher`, `reconcileMemoryCoverage`, `joinMemoryCoverage` (149L), `groupMemoryCoverage`, `memoryMessageIndexes`, `memoryTimelineRows`, `memoryChapterLayout`, `memoryChapterOutOfDate`                                                                                                                                                                                                                                                                                                                                                       |          ~487 | `[M]` |
| Page facts people, tree, order, prefs, history, diff & context-report slot usage | L3447–3849             | `memoryFactPeople`, `memoryPageTree`, `MEMORY_PAGE_ORDERS`, `memoryPageOrder`, `memoryPagesSession`, `memoryPagesFoldedPreference`, `memoryPagesOrderPreference`, `memoryPageHistoryView` (76L), `memoryTextDiff` (lazy `diff`), `memoryMessageExcerpt`, `memoryStatusWord`, `standingMemoryReport`, `memoryItemsUsed`, `memoryPageSlotsUsed` (cog 47), `usedMemoryCoverageGroups`, `memoryItemTitles`, `memoryBlockEntries`                                                                                                                                                                                                                         |          ~403 | `[M]` |
| Run/Log/flush/compact/review/chapters/test-result view adapters                  | L3852–4347             | `storedRunUsage`, `storedRunSubject`, `runEventView`, `memoryEventView`, `memoryRunView` (69L), `memoryRunSummaryView`, `warnedChapterResults`, `memoryChaptersResultView` (dynamic `import("../alert")`!), `memoryFlushResultView`, `memoryCompactPreviewView`, `memoryThreadReviewView`, `memoryTestResultView`                                                                                                                                                                                                                                                                                                                                    |          ~496 | `[M]` |

`[J]` This file's own header JSDoc (L155–208) enumerates **7 orthogonal client subsystems** crossing 10 `docs/structure/structured-memory/` guides (`records`, `read`, `panel`, `pages`, `writer`, `projection`, `threads`, `lifecycle`, `rebuild`, `page-updates`). Only **179 lines (~4.1%)** actually use Svelte runes (`memoryTextSearch` and `memoryTranscriptGate`), yet the `.svelte.ts` extension forces every pure consumer and test to import a Svelte-compiled module.

### 3. Internal Call Structure & External Dependencies

- **Internal coupling** `[M]`/`[J]`: Most clusters are already cleanly decoupled from one another! Only `readAnswer` / `settledMemoryWrites` / `refusalOf` / `storedText` / `storedCount` / `present` form small shared primitives; the 7 subsystems sit end-to-end inside one file primarily for convenience/history.
- **Fan-out (16 repo files: 11 value, 5 type)** `[M]`:
  - `shared/`: `structuredMemory.ts` (huge named import block L17–142), `contextReport.ts`, `greetings.ts`, `resources.ts`, `valueKinds.ts`, plus type-only `database.ts`, `llm.ts`, `readonly.ts`.
  - `src/`: `lang/index.ts`, `network/preference.ts`, `storage/readDeadline.ts`, `storage/resourceClient.ts`, `storage/serverAuth.ts`, dynamic value `src/ts/alert.ts` (L4235), type-only `messageJump.ts` and `storage/chatStore.svelte.ts` (`typeof import(...)` at L2890).
  - External: `@aws-crypto/sha256-js`, `diff` (dynamic `await import("diff")` at L3657), `fflate`, `svelte` (`untrack`).
- **Fan-in (34 prod: 25 value, 9 type-only; 24 test files)** `[M]`:
  - ChatScreens: `ContextMeter`, `DefaultChatScreen`, `MemoryReceiptLine`, `MemoryThreadReminder`.
  - StructuredMemory tabs/helpers (21 files): `PagesTab`, `FactsTab`, `TimelineTab`, `ThreadsTab`, `HeldTab`, `CoverageTab`, `PreviewTab`, `LogTab`, `RelationshipsTab`, `SettingsTab`, `UnsupportedTab`, `StructuredMemoryPanel`, `GreetingCitation`, `MemoryManifest`, `memoryRecordPress`, plus 6 type-only subcomponents.
  - Other: `HypaV3Modal`, `StructuredMemoryPrompts`, `characters.ts`, `detachedChatCache.ts`, `v3.svelte.ts`, `chatMemoryInherit.svelte.ts`, `chatStatus.svelte.ts`, `chatStore.svelte.ts` (dynamic).
- **SCC / Cycle membership** `[M]`:
  - `inValueStaticSCC: []` (clean — zero static value cycles!).
  - **`inValueAllSCC`: 106-file SCC!** Pulled in solely by **one dynamic import** at L4235 (`void import("../alert")`) inside `memoryChaptersResultView`! Removing that UI side effect from the pure result parser cleanly severs `structuredMemory.svelte.ts` from the entire 106-file client value SCC.
  - `inAnyEdgeSCC`: 124-file SCC (includes type-only edges such as `typeof import("../storage/chatStore.svelte")` at L2890).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable bindings (4 total)** `[M]`:
  1. `let settledMemoryWrites = 0` (L354) — bumped in `readAnswer`'s `finally` for every non-GET request (including refused/failed writes) so older in-flight `contentsReads` cannot be reused.
  2. `const contentsReads = new Map<string, ContentsRead>()` (L1437) — shared in-flight contents deduplication keyed by URL, `epoch`, and `settledMemoryWrites`.
  3. `let pendingPanelTarget: MemoryPanelTarget | null = null` (L2826) — one-shot handoff queue consumed by `takeMemoryPanelTarget`.
  4. `const warnedChapterResults = new WeakSet<object>()` (L4214) — deduplicates the `alertError` side effect inside `memoryChaptersResultView`.
- **Exported mutable state / preferences**:
  - `memoryPagesSession = { compactDraftAcknowledged: false }` (L3536) — tab-session flag mutated by `PagesTab.svelte:1699`.
  - `memoryPagesFoldedPreference` & `memoryPagesOrderPreference` (L3539–3541) — `preference()` stores backed by `localStorage`.
- **Runes (13 total, tightly bounded)** `[M]`:
  - `memoryTextSearch` (L2293–2394): 4 `$state`/`$state.raw` + 2 `$effect`.
  - `memoryTranscriptGate` (L2880–2956): 3 `$derived`/`$derived.by` + 2 `$state` + 2 `$effect` (receives `chatStore` functions via DI specifically _"so this module's pure adapters can also be used without browser state"_, L2878–2879!).
- **Side effects & I/O**: `authFetch` + `ensureAuth` + `readWithDeadline` (L368–408), `setTimeout` deadline (L1458), `fflate` `zipSync`/`unzipSync` (main-thread CPU during export/import), `@aws-crypto/sha256-js`, lazy `diff` import (L3657), dynamic `import("../alert")` side effect inside `memoryChaptersResultView` (L4235) + `console.warn` fallback (L4237).

### 5. Async Processing, Execution Order & Data Consistency

- **HTTP transport & epoch fencing (`readAnswer`, L357–421)** `[M]`: Always sends `cache: "no-store"` and `[RESOURCE_EPOCH_HEADER]: getResourceEpoch()`, checks `callerSignal?.throwIfAborted()` before and after `authFetch` and `readBody`, manually bridges `callerSignal` + `deadlineSignal` with a fallback `AbortController` because some supported Safari versions lack `AbortSignal.any` (L394–405), and cleans up listeners + increments `settledMemoryWrites` in `finally`.
- **In-flight contents deduplication (`startContentsRead` / `readStructuredMemoryContents`, L1443–1501)** `[M]`:
  - Shares compatible in-flight reads at matching `epoch` and `settledMemoryWrites`.
  - A title reader passing `{ omitWriter: true }` can join a full read, while a panel needing writer rules always gets a full read.
  - Ref-counted consumer set: last departing consumer aborts the shared transport and clears the `CHAT_MEMORY_WRITE_DEADLINE_MS` timer.
- **Multi-round cursor reads (`readRounds` / `readAtOneRevision`, L1959–2017)** `[M]`: Pins `revision` (and `logGeneration` on position 0), validates forward progress, caps rounds via `maxRounds`, returns `refused: "changed"` on revision drift, and retries whole reads up to `WHOLE_READ_ATTEMPTS` times.
- **Reactive staleness guards**:
  - `memoryTextSearch` (L2325–2346) verifies `controller.signal.aborted`, `chaId`, `chatId`, `refresh`, `searched === q`, and `draft === q` before storing results.
  - `memoryTranscriptGate` (L2904–2941) pins the chat via `pinChat(heldRef)`, tracks `chatInstallVersion` and `chatOwnerToken`, increments `attempt`, and verifies `current()` before reporting load failures.
- **Subtle architectural smell (`memoryChaptersResultView`, L4217–4242)** `[M]`: A function named `*View` whose peers (`memoryFlushResultView`, `memoryCompactPreviewView`, `memoryThreadReviewView`, `memoryTestResultView`) are 100% pure parsers performs an asynchronous `alertError` toast side effect guarded by `typeof window !== "undefined"` and a module-level `WeakSet` (`warnedChapterResults`). Calling it twice from a pure test on a real browser-like happy-dom environment triggers a hidden dynamic import of `../alert`!

### 6. Git Change Frequency, Churn & Co-Changed Files

- **30-day** `[M]`: 54 commits | +1,800 / -443 lines (net +1,357, churn 2,243).
- **90-day** `[M]`: 109 commits | +5,219 / -872 lines (net +4,347, churn 6,091). _(Extreme churn — 54 commits/30d exceeds the rubric's 50-commit threshold.)_
- **100-commit repo tail** `[M]`: 0 commits | Last commit `f8dc5d775` (2026-12-25T02:01:23+09:00).
- **Co-change breadth** `[M]`: 328 distinct files in 90d. Top co-changes:
  - `shared/structuredMemory.ts` (66), `src/ts/process/structuredMemory.test.ts` (61)
  - `src/lang/en.ts` (56), `server/src/routes/structuredMemory.ts` (53)
  - `docs/structure/structured-memory/records.md` (52), `StructuredMemoryPanel.test.ts` (45)
  - `server/src/tests/structuredMemoryRoutes.test.ts` (42), `src/lang/ko.ts` (41), `docs/structure/structured-memory/read.md` (37), `PagesTab.svelte` (33), `server/src/data/memoryStore.ts` (32), `StructuredMemoryPanel.svelte` (28).
- **Conflict hotspot assessment** `[J]`: Every HTTP route addition, Log card tweak, coverage adjustment, receipt change, and panel helper lands in this one 4,347L file, driving 54 commits/30d and frequent rebases across unrelated tabs.

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal duplicates (`internalDuplicates8Line`)** `[M]`: 0 repeated 8-line windows.
- **Unreferenced private top-level declarations** `[M]`: 0 (`unreferencedPrivateTopLevel: []`).
- **Over-abstraction / leakage** `[J]`:
  - The module comment itself (L2878–2879) notes callers inject `chatStore` into `memoryTranscriptGate` so pure adapters can run without browser state — yet keeping those pure adapters inside a `.svelte.ts` file alongside `alert` dynamic import and `preference()` stores contradicts that intent.
  - `memoryChaptersResultView` mixes parsing and side-effectful alerting (`alertError`), forcing callers like `structuredMemory.exportFidelity.test.ts` to run against a module that dynamically imports `../alert`.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage**: Not measured (no coverage run in scope).
- **Direct importing tests** `[M]`: **24 test files**, **23,140 lines**, **536 test cases** (`dossier.dependencies.fanInTests`), including:
  - Unit / client suites: `structuredMemory.test.ts` (1,827L / 53 cases), `structuredMemory.reads.test.ts` (784L / 25), `structuredMemory.relationships.test.ts` (337L / 6), `structuredMemory.selectedReads.test.ts` (260L / 9), `structuredMemoryTextSearch.test.ts` (104L / 3), `structuredMemory.exportFidelity.test.ts` (40L / 1), `chatMemoryInherit.test.ts` (422L / 11), `hostApiMemory.test.ts` (667L / 18).
  - Panel/screen suites: `DefaultChatScreen.controls.test.ts` (2,481L / 69), `SideChatList.test.ts` (1,702L / 49), 9 `StructuredMemoryPanel*.test.ts` suites, `TimelineTab.test.ts`, `MemoryThreadReminder.svelte.test.ts`, `MemoryReceiptLine.svelte.test.ts`.
  - Cross-layer real-app integration: `server/src/tests/structuredMemoryRoutes.selectedReads.test.ts` (per `records.md:337`).
- **Notable gaps** `[M]`/`[J]`:
  - `structuredMemory.exportFidelity.test.ts:26-34` asserts `memoryChaptersResultView` preserves fields, while the dynamic `alertError` branch under `window` is exercised only indirectly via `memoryRecordPress.ts:159`.
  - Remember `V4`/`records.md:340`: `structuredMemory.test.ts` imports `parseMemoryPackage` by computed path and `tests/structuredMemoryPackage.ts` is imported by `server/src/prompt/memory/structured/importPackage.test.ts` — keep `buildStructuredMemoryPackage` export contract stable.
  - Because tests run fast and heavily cover this module, extraction risk is unusually low.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Estimated token cost**: ~47,147 tokens `[E]` (`bytes / 4`). Exceeds targeted read windows by ~5.4× `[M]` (4,347L).
- **Why agents over-read it**: Exports 93 values and 33 types across 7 unrelated concerns spanning 10 guides; reading `memoryPageSlotsUsed` or `memoryRunView` forces scrolling past 1,500L of HTTP client code and 594L of JSON response parsers.
- **Owning docs checked** (`node util/docsRead.mjs`):
  - `docs/structure/structured-memory/records.md` (`Scope`, `Files`, `State`, `Invariants`, `Tests`, `Known Hazards`).
  - `docs/structure/structured-memory/panel.md` (`Files`, `The memory panel`, `State`).
  - `docs/structure/structured-memory/pages.md` (`Files`).
- **Concrete documentation accuracy checks**:
  - `records.md:23-24`: lists route client, `buildStructuredMemoryPackage`, `buildStructuredMemoryLog`, `memoryGreetingHash`; delegates read/panel/writer adapters to `read.md:51`, `panel.md:47`, `writer.md:292`, `projection.md:32`, `lifecycle.md:38`, `rebuild.md:32`, `threads.md:18`. Accurate, though the sheer scatter across 10 guides reflects the file's real entanglement!
  - `panel.md:333`: accurately documents `memoryPagesFoldedPreference` (`risu-memory-pages-folded`) and `memoryPagesOrderPreference` (`risu-memory-pages-order`).
  - `records.md:340`: accurately notes `src/ts/process/structuredMemory.test.ts` scripts `authFetch` in Node and uses `tests/structuredMemoryPackage.ts`.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction` — Split the 7 clean subsystems into cohesive plain `.ts` modules under `src/ts/process/structuredMemory/` (matching repo sibling folders `src/ts/process/memory/`, `src/ts/process/request/`, `src/ts/process/templates/`), keep only the 2 small rune factories (`memoryTextSearch`, `memoryTranscriptGate`) in `structuredMemory.svelte.ts`, keep `structuredMemory.svelte.ts` as a thin backward-compatible re-export facade for all 34 prod + 24 test importers, and move the `alertError` toast out of `memoryChaptersResultView` to its UI caller (`memoryRecordPress.ts:159`) to break the 106-file `inValueAllSCC`.
- **Extractable Units (Target Path, Symbols/Lines, Cohesive Purpose)**:
  1. `src/ts/process/structuredMemory/transport.ts` — `StructuredMemoryRefusal`, `StructuredMemoryResult`, `Unanswered`, `AnswerBody`, `CHAT_MEMORY_WRITE_DEADLINE_MS`, `refusalOf*`, `settledMemoryWrites`, `readAnswer`, `chatPath`, `errorText`, `readBody` (L210–421, L836–838).
  2. `src/ts/process/structuredMemory/parsers.ts` — `parseContents` through `parseProjection`, `parseFileSummary`, `isAdoption`, `isRebuild`, `isHealthFacts`, `storedRunSummary` (L843–1428, L2396–2407).
  3. `src/ts/process/structuredMemory/client.ts` — `contentsReads`, `startContentsRead`, `readStructuredMemoryContents`, all route functions, `readRounds`, `readAtOneRevision`, `readPackage`, `readStructuredMemoryFile`, `exportChatMemory`, `chatFileMemory`, `readStructuredMemoryRuns*` (L1430–2290, L2423–2577).
  4. `src/ts/process/structuredMemory/package.ts` — `metadataValue`, `renderMemory*`, `zipPackage`, `buildStructuredMemoryPackage`, `buildStructuredMemoryLog` (L2583–2815).
  5. `src/ts/process/structuredMemory/coverage.ts` — `memoryMessageHash`, `memoryGreetingHash`, `memoryPanelGreeting`, `memoryGreetingChanged`, `memoryMessageHasher`, `reconcileMemoryCoverage`, `joinMemoryCoverage`, `groupMemoryCoverage`, `memoryMessageIndexes`, `memoryTimelineRows`, `memoryChapterLayout`, `memoryChapterOutOfDate` (L2959–3445).
  6. `src/ts/process/structuredMemory/viewAdapters.ts` — `memoryReceiptView`, `newestAssistantMessageId`, `newestMemoryReceipt`, `memoryWriterNotice`, `MEMORY_STATUS_ROWS`, `rankMemoryStatusRows` (L424–834).
  7. `src/ts/process/structuredMemory/pageViews.ts` — `memoryFactPeople`, `memoryPageTree`, `MEMORY_PAGE_ORDERS`, `memoryPageOrder`, `memoryPagesSession`, `memoryPagesFoldedPreference`, `memoryPagesOrderPreference`, `parseMemoryPageOrder`, `parseMemoryPagesFolded`, `memoryPageHistoryView`, `memoryTextDiff`, `memoryMessageExcerpt`, `memoryStatusWord`, `standingMemoryReport`, `memoryItemsUsed`, `memoryPageSlotsUsed`, `usedMemoryCoverageGroups`, `memoryItemTitles`, `memoryBlockEntries`, `pendingPanelTarget`/`requestMemoryPanelTarget`/`takeMemoryPanelTarget` (L2818–2843, L3447–3849).
  8. `src/ts/process/structuredMemory/runViews.ts` — `storedRunUsage`, `storedRunSubject`, `runEventView`, `memoryEventView`, `memoryRunView`, `memoryRunSummaryView`, `memoryChaptersResultView` (pure — returns `warning` without importing `alert`), `memoryFlushResultView`, `memoryCompactPreviewView`, `memoryThreadReviewView`, `memoryTestResultView` (L3852–4347).
- **Parts That Must NOT Be Separated (& Why)**:
  - `settledMemoryWrites` and `readAnswer` must stay in the same transport layer (or shared singleton state) so **every** non-GET request increments the write counter in `finally` — separating them risks silent stale `contentsReads` reuse.
  - `contentsReads` deduplication and `readStructuredMemoryContents` must stay together so epoch/write-generation checks and ref-counted aborts remain atomic.
  - `memoryTextSearch` and `memoryTranscriptGate` MUST remain in a `.svelte.ts` file (they use `$state`, `$derived`, `$effect`).
  - `memoryChaptersResultView`'s toast deduplication moves to `memoryRecordPress.ts` (keeping `warnedChapterResults` in the UI caller where `alertError` already belongs).
- **Proposed File & Directory Structure**:
  ```text
  src/ts/process/
    structuredMemory.svelte.ts          # Thin facade re-exporting all 93 value + 33 type exports + memoryTextSearch + memoryTranscriptGate + MemoryPanelTabProps
    structuredMemory/
      transport.ts                      # readAnswer, epoch header, Safari AbortController bridge, settledMemoryWrites
      parsers.ts                        # Response shape validators (parseContents, parseFindRound, ...)
      client.ts                         # Route client + contentsReads dedup + readRounds + exportChatMemory
      package.ts                        # ZIP Markdown package builder & Log exporter
      coverage.ts                       # Hashing, reconciliation, joinMemoryCoverage, timeline & chapter layout
      viewAdapters.ts                   # Receipt view, writer notice, status rows
      pageViews.ts                      # Page tree/order/prefs, history view, lazy diff, context-report slot usage, panel target
      runViews.ts                       # Pure run/log/flush/compact/review/chapters/test result parsers
  ```
- **Dependencies Before vs After**:
  - _Before_: 1 monolith (`structuredMemory.svelte.ts`, 4,347L) inside 106-file `inValueAllSCC` (via L4235 `import("../alert")`).
  - _After_: Acyclic DAG inside `src/ts/process/structuredMemory/`: `transport` <- `parsers` <- `client` <- `package`; `viewAdapters` <- `coverage`; `pageViews`; `runViews` (pure, zero `alert` import!). `structuredMemory.svelte.ts` re-exports all layers + hosts the 2 rune factories. Zero files in `src/ts/process/structuredMemory/` enter the 106-file value SCC.
- **Circular Dependency Prevention Strategy**: Strict leaf-to-client layering (`transport` -> `parsers` -> `client` -> `package`, pure view modules never import `client` or `alert`), `import type` for `ChatRef`/`Message`/`MemoryPanelTarget`, and moving `alertError` out of `runViews.ts` into `memoryRecordPress.ts:159` (the sole production caller of `memoryChaptersResultView`!).
- **Preserving Existing Public APIs**: Keep `src/ts/process/structuredMemory.svelte.ts` exporting every existing value and type symbol unchanged (zero edits required across the 34 prod + 24 test importers). Existing `localStorage` keys (`risu-memory-pages-folded`, `risu-memory-pages-order`) and `memoryPagesSession` singleton reference remain identical.
- **Phased Extraction Sequence**:
  1. Move `alertError` / `warnedChapterResults` out of `memoryChaptersResultView` into `memoryRecordPress.ts` (verify `memoryChaptersResultView` stays pure and drops the 106-file `inValueAllSCC`!). Check if any other caller expects the side effect (verified via `rg`: only `memoryRecordPress.ts:159` in prod + `structuredMemory.exportFidelity.test.ts` in tests!).
  2. Extract `package.ts` (isolated, 233L, covered by `structuredMemoryPackage.ts` round-trip fixture).
  3. Extract `runViews.ts` (pure, 496L).
  4. Extract `viewAdapters.ts` (411L) and `coverage.ts` (487L — `coverage.ts` imports `memoryReceiptView` from `viewAdapters.ts`).
  5. Extract `pageViews.ts` (403L).
  6. Extract `transport.ts` -> `parsers.ts` -> `client.ts` (keeping `settledMemoryWrites` shared in `transport.ts`).
  7. Update `docs/structure/structured-memory/` `Files` sections (`records.md`, `read.md`, `panel.md`, `pages.md`, `writer.md`).
- **Tests to Reinforce Beforehand**:
  - Add a unit test in `src/lib/Others/StructuredMemory/` (or `memoryRecordPress` test) verifying `memoryRecordPress.ts` triggers `alertError` exactly once per `memoryChapters` result object when `usageLogFailures > 0` (before removing the side effect from `memoryChaptersResultView`).
  - Add a focused test checking `readAnswer` aborts cleanly via the manual Safari `AbortController` bridge when caller aborts mid-deadline.
- **Phase-by-Phase Verification Methods**:
  - `pnpm check:changed`, `pnpm --silent test:agent structuredMemory chatMemoryInherit hostApiMemory TimelineTab MemoryReceiptLine MemoryThreadReminder`, `pnpm check:tests`.
  - After step 1 and step 6: verify `structuredMemory.svelte.ts` and all `src/ts/process/structuredMemory/*.ts` files compile in Node-environment Vitest tests (`structuredMemory.test.ts`, `structuredMemoryRoutes.selectedReads.test.ts`).
  - After final doc edits: `pnpm check:docs` and `pnpm format:changed`.
- **Anticipated Side Effects & Rollback Procedures**:
  - Moving `memoryChaptersResultView`'s `alertError` call shifts responsibility to callers; if any future caller calls it expecting a toast, it won't fire (mitigated because `memoryRecordPress.ts:159` is the sole prod caller and JSDoc documents purity).
  - Beware `vi.mock("src/ts/process/structuredMemory.svelte", ...)` in tests — verify with `rg` whether any test spies on internal interactions that break when re-exported from a barrel (standard ES module re-exports preserve `vi.mock` interception at the barrel boundary).
  - Rollback: revert the individual PR; zero wire/DB changes.
- **Tradeoffs / Drawbacks of Separation**:
  - Adds 8 files + 1 barrel facade (`structuredMemory.svelte.ts`), introducing one re-export hop when jumping to definitions in an IDE.
  - Note: `structuredMemory.svelte.ts` facade itself still imports all 8 modules unless consumers are incrementally updated — so bundle tree-shaking is unchanged until consumers import specific submodules directly (acceptable as a follow-up).
- **Expected Agent Efficiency Gains** `[E]`:
  - Per-task reads shrink from ~47k tokens to ~3k–11k tokens (**~75–85% reduction** when touching parsers, coverage, run views, or package export), eliminates Svelte-compiler context noise for pure `.ts` modules, and cuts parallel-branch merge conflicts across 328 cochanged files.

### 11. Scoring Breakdown

| Dimension     | Category                       |     Max |  Score | Confidence | Evidence-Based Rationale                                                                                                                                                                                 |
| ------------- | ------------------------------ | ------: | -----: | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Necessity** | Responsibility entanglement    |      25 |     21 | High       | `[M]`/`[J]` Band 20–25: 7 distinct subsystems across 10 `structured-memory` guides (HTTP/dedup, parsers, ZIP package, 2 rune factories, coverage/timeline, page/slot views, run/log views).              |
| **Necessity** | Change frequency & growth rate |      20 |     16 | High       | `[M]` Band 16–20: 54 commits/30d (>=50), 109 commits/90d, +1,357 net/30d, +4,347 net/90d.                                                                                                                |
| **Necessity** | Function complexity            |      15 |      5 | High       | `[M]` Band 3–5: `maxCyclomatic` 28 (`parseContents` L898), `maxCognitive` 47 (`memoryPageSlotsUsed` L3738), `maxNesting` 6, 2 leaf fns > 100L (`joinMemoryCoverage` 149L, `memoryTextSearch` 102L).      |
| **Necessity** | Dependencies & coupling        |      15 |     11 | High       | `[M]` Band 10–12: `fanInProd` 34, `fanInTest` 24, `cochangeDistinct90d` 328, embedded in 106-file `inValueAllSCC` via dynamic `import("../alert")` at L4235.                                             |
| **Necessity** | Agent navigation cost          |      15 |     11 | High       | `[E]`/`[M]` Band 10–12: ~47,147 est. tokens (40k–60k), 4,347L, 96% pure code disguised behind `.svelte.ts` and spread across 10 guides.                                                                  |
| **Necessity** | File size                      |      10 |      7 | High       | `[M]` Exact band `4,000–4,999`: 4,347L.                                                                                                                                                                  |
|               | **Necessity Total**            | **100** | **71** | **High**   | **Band 65–79 -> P1**                                                                                                                                                                                     |
| **Risk**      | Data consistency & loss risk   |      25 |     14 | High       | `[M]`/`[J]` Band 10–14: client transport validation, ZIP export/import serialization, `exportChatMemory`, and `settledMemoryWrites` cache invalidation; server owns authoritative SQLite persistence.    |
| **Risk**      | Shared state & side effects    |      20 |     10 | High       | `[M]` Band 8–11: 4 module mutable bindings + 2 preference stores + `memoryPagesSession`, 13 runes isolated in 2 small factories, HTTP I/O, `setTimeout`, dynamic `import("../alert")`.                   |
| **Risk**      | Lack of tests                  |      20 |      4 | High       | `[M]` Band 4–7: 24 direct test files (23,140L / 536 cases) incl. Node unit + real-app `selectedReads` integration; minor gaps on `alertError` branch and Safari abort fallback.                          |
| **Risk**      | Async & order dependencies     |      15 |     11 | High       | `[M]` Band 10–12: 21 async / 30 `await`, ref-counted `contentsReads` dedup + write-gen fencing, `readRounds` revision/logGeneration pinning, `readAtOneRevision`, `memoryTranscriptGate` pin/ownerToken. |
| **Risk**      | Impact on external APIs        |      10 |      6 | High       | `[M]` Band 5–6: 34 prod importers (11–40), 93 value + 33 type exports, `MEMORY_PACKAGE_VERSION` ZIP format contract.                                                                                     |
| **Risk**      | Circular dependency risk       |      10 |      4 | High       | `[M]` Band 4–5: zero static value cycles, but inside 106-file dynamic-import `inValueAllSCC` solely via L4235 `import("../alert")`.                                                                      |
|               | **Risk Total**                 | **100** | **49** | **High**   | **Manageable risk; strong test safety net**                                                                                                                                                              |
