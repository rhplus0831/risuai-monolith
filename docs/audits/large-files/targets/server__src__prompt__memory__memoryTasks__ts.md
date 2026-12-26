## `server/src/prompt/memory/memoryTasks.ts`

> [!IMPORTANT]
> **Cross-Validation Note**: Canonical proposed path reconciliation (main-agent final review): `server/src/prompt/memory/limits.ts` is coordinated with `server/src/prompt/assemble.ts` (`assemble.ts:138` imports `MEMORY_TASK_LIMITS`), and `server/src/prompt/memory/jobHost.ts` (from `server/src/prompt/runner.ts`) lets `startChecks` reuse `jobMemoryBlockingReason`.

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P2`
- **Necessity**: **56 / 100** | **Risk**: **63 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                               | Value                                                                                                         | Tag           |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ------------- |
| Total lines (code / comment / blank) | 2,318 (2,238 / 61 / 19)                                                                                       | `[M]`         |
| Bytes / Est. tokens (`bytes / 4`)    | 103,615 B / ~25,904 tokens                                                                                    | `[M]` / `[E]` |
| Named functions / All callables      | 93 / 117                                                                                                      | `[M]`         |
| Functions > 50L / > 100L / > 200L    | 8 / 4 / 1 (wrapper `createMemoryTasks`, `L404–L2318`, 1,915L)                                                 | `[M]`         |
| Max inner leaf complexity            | `rebuildWork` (`L1488–L1667`, 180L, CC=39, Cog=64)                                                            | `[M]`         |
| Other inner functions > 100L         | `structuredWork` (`L1263–L1369`, 107L, CC=28, Cog=37), `hypaV3Work` (`L1052–L1152`, 101L, CC=20, Cog=21)      | `[M]`         |
| Avg cyclomatic / sum / max nesting   | 5.02 / 467 / 4                                                                                                | `[M]`         |
| Imports (total / value / type-only)  | 34 (28 / 6) + external `node:crypto`                                                                          | `[M]`         |
| Exports (value / type-only)          | 2 / 8 (`MEMORY_TASK_LIMITS`, `createMemoryTasks` + 8 types)                                                   | `[M]`         |
| Fan-in (prod / test direct)          | 11 (6 value incl. 2 test fixtures, 5 type-only) / 6 direct (7,726L, 128 cases)                                | `[M]`         |
| Module mutable bindings              | 0 (16 mutable bindings live inside `createMemoryTasks` closure)                                               | `[M]`         |
| Async functions / `await` count      | 8 / 15                                                                                                        | `[M]`         |
| Side-effect indicators               | 5 timer sites (deadlines/chapter/drain), 9 `console.*` calls, 10 `try/catch` blocks, 0 `fetch`, 0 `fs`, 0 DOM | `[M]`         |
| Duplicate 8-line windows             | 7 (`live(task);` x4, `stagedStore,` x2, `);` x2 in `rebuildWork` `L1601–L1664`)                               | `[M]`         |

_(Per rubric, complexity is scored on inner functions rather than the 1,915L `createMemoryTasks` factory wrapper.)_

### 2. Responsibilities & Code Locations

| Responsibility                                                                                                                                                                                                                                                            | Line Range                  | Key Symbols                                                                                                                                                                                                                                                                             | Approx. Lines | Evidence |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------- |
| Service caps constant & public/internal types                                                                                                                                                                                                                             | `L118–L289`                 | `MemoryTaskLimits`, `MEMORY_TASK_LIMITS`, `MemoryTaskEvent`, `MemoryTaskStartResult`, `MemoryVectorWarmer`, `MemoryTasks`, `StructuredMemoryCommit`, `StructuredMemoryWriterResult`, `StructuredMemoryWriter`, `MemoryTaskEnd`, `Task`, `ChatEntry`, `keyOf`, `messageOf`, `statusKind` | 172           | `[M]`    |
| Closure state & LRU retention byte budget                                                                                                                                                                                                                                 | `L404–L506`                 | `createMemoryTasks`, `registryEpoch`, `entries`, `queue`, `leases`, `alive`, `warmPending`, `warmAlive`, `retainedBytes`, `hold`, `drop`, `isIdle`, `makeRoom`                                                                                                                          | 103           | `[M]`    |
| Registry, status projection, re-entrant notification dispatcher, terminal lifecycle & rebuild-stop persistence                                                                                                                                                            | `L511–L767`                 | `entryOf`, `lastStatus`, `prune`, `runningStatus`, `queuedStatus`, `effectiveStatus`, `dispatchNotifications`, `publish`, `terminalStatus`, `publishRunning`, `noteRebuildStop`, `endRunning`, `endPending`, `releaseAlive`                                                             | 257           | `[M]`    |
| Fresh-scope start checks, deadline/algorithm fences, tracked host calls & error mapping                                                                                                                                                                                   | `L776–L930`, `L1032–L1049`  | `loadTaskScope`, `inputCurrent`, `memoryScope`, `startChecks`, `live`, `requireStructured`, `trackCall`, `trackedHostDeps`, `endFromError`                                                                                                                                              | 173           | `[M]`    |
| HypaV3 detached lookahead runner & `meta` checkpoint writer                                                                                                                                                                                                               | `L937–L1029`, `L1052–L1152` | `readCurrent`, `checkpointOf`, `hypaV3Work`                                                                                                                                                                                                                                             | 194           | `[M]`    |
| Structured Memory recording runner, receipt writer & optional chapter step                                                                                                                                                                                                | `L1161–L1369`               | `commitOf`, `makeTaskChapter`, `structuredWork`                                                                                                                                                                                                                                         | 209           | `[M]`    |
| Staged Rebuild runner (window loop, pending patch flush, compaction, atomic swap)                                                                                                                                                                                         | `L1372–L1667`               | `rebuildOpen`, `commitOfRebuild`, `commitRebuildFlush`, `swapRebuild`, `rebuildWork`                                                                                                                                                                                                    | 296           | `[M]`    |
| Task dispatch & cache-only record vector warmer                                                                                                                                                                                                                           | `L1669–L1833`               | `work`, `startTask`, `cancelWarm`, `warmWork`, `startWarm`                                                                                                                                                                                                                              | 165           | `[M]`    |
| Microtask scheduler, maintenance/shutdown & queue ingress                                                                                                                                                                                                                 | `L1835–L1951`               | `pump`, `schedulePump`, `endAll`, `enqueue`, `queuePress`                                                                                                                                                                                                                               | 117           | `[M]`    |
| Public `MemoryTaskService` facade (`openJobStatus`, `warmVectors`, `handOff`, `record`, `rebuild`, `status`, `acquireSummaryWriter`, `pendingManual`, `start`, `cancel`, `invalidate`, `snapshot`, `onStatus`, `pause`, `resume`, `beginShutdown`, `drain`, `resetEpoch`) | `L1956–L2318`               | `service`                                                                                                                                                                                                                                                                               | 363           | `[M]`    |

_(Note: Multiple `docs/structure/` sub-owners are interleaved inside one 1,915L closure: `memory.md`, `structured-memory/writer.md`, and `structured-memory/rebuild.md` `[M]`/`[J]`.)_

### 3. Internal Call Structure & External Dependencies

- **Closure coupling** `[M]`: All 48 inner functions share direct access to the 16 mutable closure bindings in `createMemoryTasks`, though `hypaV3Work`, `structuredWork`, `rebuildWork`, and `warmWork` actually need only narrow fences/status/store handles!
- **Fan-out (33 modules: 27 value, 6 type-only)** `[M]`: `server/src/data/{kinds,memoryStore,resourceStore,snapshots}.ts`, `server/src/jobs/{chatBinding,effectiveCharacter,generationJobs,jobScope,runSetup}.ts`, `server/src/llm/settings.ts`, `server/src/prompt/{embeddings,triggers}.ts`, `server/src/prompt/memory/{host,hypav3,memoryTaskHost,storedAlgorithm}.ts`, `server/src/prompt/memory/structured/{chapters,compact,rebuild,reconcile,retrieve,step,window,writer}.ts`, plus 9 `shared/*` modules.
- **Fan-in (11 prod: 6 value [2 fixtures], 5 type-only)** `[M]`:
  - Real runtime instantiation: `server/src/app.ts`.
  - Pure constant importer (`MEMORY_TASK_LIMITS` only!): `server/src/prompt/assemble.ts:138`, `server/src/prompt/memory/structured/rebuild.ts:42`, `server/src/prompt/memory/structured/recordJob.ts:45`!
  - Type-only prod importers: `checkpointService.ts`, `runSetup.ts`, `testRun.ts`, `writer.ts`, `routes/memoryTasks.ts`.
  - Test fixture value importers counted in dossier `fanInProd`: `cacheReplay.ts`, `harness.ts`.
- **SCC Membership** `[M]`:
  - **7-file static value SCC**: `assemble.ts`, `memoryTasks.ts`, `chapters.ts`, `rebuild.ts`, `recordJob.ts`, `testRun.ts`, `runner.ts`.
  - **Exact cause on `memoryTasks.ts`'s side verified** `[M]`: `assemble.ts:138`, `rebuild.ts:42`, and `recordJob.ts:45` import **only** `MEMORY_TASK_LIMITS` (a pure readonly config object!) from `memoryTasks.ts`, while `memoryTasks.ts:73–74` imports `chapters.ts` and `rebuild.ts`. (On `runner.ts`'s side, `chapters.ts`, `rebuild.ts`, `recordJob.ts`, and `testRun.ts` import the 6 memory-host helpers from `runner.ts`.)
  - Also inside the 44-file any-edge SCC.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable state** `[M]`: **0** (all mutable state is encapsulated per service instance inside `createMemoryTasks`).
- **Closure-mutable state (16 bindings)** `[M]`: `registryEpoch`, `entries` (`Map<string, ChatEntry>`), `queue` (`Set<string>`), `leases` (`Map<string, Set<object>>`), `alive` (`Set<Task>`), `warmPending` (`Map<string, WarmInput>`), `warmAlive` (`Set<WarmTask>`), `listeners`, `notifications`, `dispatching`, `drainWaiters`, `retainedBytes`, `lruClock`, `paused`, `closed`, `pumpScheduled`.
- **Subtle byte-accounting inconsistency** `[M]`: `retainedBytes` is updated via `hold`/`drop` (`L455–L465`) for writer inputs, **and directly** mutated in 5 warmer sites (`L481`, `L1744`, `L1826`, `L2009`, `L2282`). Currently balanced, but easy to drift when changing retention rules.
- **Persistent writes & side effects** `[M]`:
  - HypaV3 checkpoints: synchronous `store.applyChanges` (`L987–L1020`) with `automatic: true`, `epoch`, `baseRevision: input.admittedRevision`, verifying the guard-surviving `meta.hypaV3Data` via `JSON.stringify` equality (`L1011`) before counting `task.done++`.
  - Structured Memory: `commitOf` (`L1161–L1200`) -> `retireRerecorded` -> `commitWindow` (memory store + separate receipt write updating `lastCommittedRevision`).
  - Rebuild: `stagedStore` writes + `swapRebuild` (`L1428–L1480`) atomic live swap + `noteRebuildStop` (`L660–L684`).
  - Timers: `taskDeadlineMs` (`L1726`), `chapterStepMs` (`L1227`), `warmTask` deadline (`L1814`), `drain` timeout (`L2264`), all using `.unref?.()` where appropriate.
  - Detached channel rule (`docs/structure/memory.md:167–204`): never runs plugin models or request triggers (`startChecks` `L865–L877` skips `pluginModel`/`requestTrigger`/`localSummarization`), and every commit rechecks explicit `memoryEnabled === false` and stored algorithm.

### 5. Async Processing, Execution Order & Data Consistency

- **Queue & preemption rules** `[M]`:
  - One running task and one pending slot per chat; newer hand-offs replace pending input while preserving `taskId`, `manual`, and `through` (`enqueue`, `L1894–L1930`).
  - `schedulePump` (`L1867–L1876`) defers `pump()` to `queueMicrotask` so a handing-off job emits its terminal before the detached task starts.
  - Writer work preempts cache-only warmers when `alive.size + warmAlive.size >= limits.maxRunning` (`pump`, `L1848–L1854`), requeuing aborted warmers if absent from `warmPending`.
  - `acquireSummaryWriter` (`L2063–L2091`) synchronously terminates any running task (`reason: "writerLease"`) and holds the chat lease until `release()`.
- **Abandoned-call accounting** `[M]`: `trackCall` (`L912–L920`) increments `task.pendingCalls` for tokenizer & worker-regex calls so `releaseAlive` (`L753–L767`) keeps the task counted against `maxRunning` and `drain()` until underlying promises settle.
- **Re-entrant notification dispatcher** `[M]`: `dispatchNotifications` (`L583–L608`) drains `notifications` FIFO while guarding re-entrancy via `dispatching`. **Documented gotcha** (`docs/structure/memory.md:394`): in `endRunning` (`L691–L726`), lines `L719–L723` can publish a duplicate `queued` event for a pending task if an abort callback already published it.
- **Epoch reset** `[M]`: `resetEpoch` (`L2274–L2310`) swaps `entries = new Map()` and updates `registryEpoch` _before_ calling `endRunning`, so old tasks abort silently without publishing into the new epoch while still remaining in `alive` until settled; `leases` survive across epochs for their owning jobs.
- **Optional chapter isolation** `[M]`: `makeTaskChapter` (`L1203–L1255`) creates a child `AbortController` combined via `AbortSignal.any` with `task.controller.signal` and its own `chapterStepMs` deadline + separate `guard()`, so chapter failures never roll back recorded windows.
- **Rebuild continuation chaining** `[M]`: `rebuildWork` (`L1507` `chainAt`, `L1529–L1534`, `L1596–L1599`, `L1636–L1639`) chains via `service.rebuild(input)` after `maxWriterWindows` or half of `taskDeadlineMs` (`chainAt`), keeping each run well inside deadline.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **30 days** `[M]`: 27 commits, +325 / -145 (net +180, churn 470) — active.
- **90 days** `[M]`: 56 commits, +2,872 / -554 (net +2,318, churn 3,426).
- **Last 100 repo commits** `[M]`: 0 commits (last commit `104e4ecee` on `2026-12-25T03:41:42+09:00`).
- **Distinct co-changed files (90d)** `[M]`: 330.
- **Top co-changed files (90d)** `[M]`: `server/src/tests/memoryTasks.test.ts` (29), `docs/structure/structured-memory/writer.md` (25), `server/src/prompt/memory/structured/writer.ts` (24), `shared/structuredMemory.ts` (20), `src/lang/en.ts` (18), `server/src/prompt/assemble.ts` (17), `server/src/tests/memoryJobs.test.ts` (17), `server/src/prompt/memory/structured/recordJob.ts` (16), `server/src/prompt/memory/structured/rebuild.ts` (14), `docs/structure/memory.md` (13), `server/src/routes/structuredMemory.ts` (13), `server/src/prompt/runner.ts` (12).

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal 8-line duplicates** `[M]`: **7 repeated windows** — verified directly:
  - `rebuildWork` (`L1601–L1626` vs `L1641–L1664`): `flushPendingPatches` and `compactStagedPages` share identical options object, `live(task)`, `skipped` -> `endRunning`, and `failed` -> `endRunning` handling (`L1602`/`L1642`, `L1614`/`L1654`).
  - `live(task);` outcome-check blocks repeat across `structuredWork` (`L1327`) and `rebuildWork` (`L1561`, `L1615`, `L1655`).
- **Cross-file duplication** `[M]`:
  - `startChecks` (`L865–L877`) duplicates `jobMemoryBlockingReason` (`runner.ts:843–L859`) for `LLMFormat.Plugin`, `structuredMemoryStagesUsePlugin`, and `hasRequestTriggers`.
  - `readCurrent` (`L937–L959`) parallels `runner.ts:1668–L1686` (`memoryJob.readSource`) — documented invariant (`memory.md:315–318`), using `overlayPinnedVersion` here vs `resolveEffectiveCharacter` in `runner.ts`.
  - `retainedBytes` math duplicated between `hold`/`drop` and direct warmer updates (`L2008–L2009`, `L481`, `L1744`, `L1826`, `L2282`).
- **Unreferenced private top-level decls** `[M]`: **0**.
- **Dead / over-abstracted code** `[J]`: None; the factory is well-factored internally, just overly broad in one closure.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage**: **Not measured** (no coverage run in scope).
- **Direct importing tests** (`dossier.dependencies.fanInTests`) `[M]`: 6 files, **7,726L, 128 cases**:
  - `memoryTasks.recording.test.ts` (2,148L, 44), `memoryTasks.replay.test.ts` (1,792L, 34), `memoryTasks.rebuild.test.ts` (1,556L, 35), `memoryTasks.wiring.test.ts` (950L, 13), `memoryTasksHarness.ts` (830L, 1), `testSupport.ts` (450L, 1).
- **Indirect harness/route tests verified via `rg`** `[M]`:
  - `memoryTasks.test.ts` (1,416L, 49), `memoryTasks.pages.test.ts` (1,698L, 30), `memoryTasks.batch.test.ts` (1,944L, 43), `memoryTasks.characterPins.test.ts` (85L, 2), `memoryJobs.tasks.test.ts` (1,670L, 29) -> **+153 cases (6,813L)** via `memoryTasksHarness.ts`!
  - Plus `structuredMemoryRoutes.{lifecycle,rebuild}.test.ts`, `memoryJobs.test.ts`, etc.
- **Untested / thin risky paths** `[J]`:
  - `retainedBytes` accounting under simultaneous warmer preemption + `makeRoom` eviction + `resetEpoch`.
  - `endRunning` duplicate `queued` event edge (known gotcha in `memory.md:394`).
  - `checkpointOf` when `JSON.stringify(JSON.parse(meta).hypaV3Data)` differs solely due to key ordering (unlikely with consistent serialization, worth noting).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. token cost**: **~25,904 tokens** `[E]` (104 KB; 3–4 `read_file` calls).
- **Why agents over-read it** `[J]`: Because 1,915L sit inside one `createMemoryTasks` closure mixing HypaV3 checkpoints, Structured Memory recording + chapters, Rebuild staging/swap, vector warming, and the queue/lease state machine, modifying one task kind still requires checking closure-wide invariants (`live`, `endRunning`, `retainedBytes`, `lastCommittedRevision`).
- **Owning guide check** (`docs/structure/memory.md` and `docs/structure/structured-memory/writer.md` via `node util/docsRead.mjs`) `[M]`:
  - `memory.md:167–204` (`Background memory task`) and `memory.md:394` (`Gotchas`): **very accurate** (`startChecks`, `requireStructured`, `handOffMemory`, `warmVectors`, duplicate `queued` gotcha).
  - `structured-memory/writer.md:85–128` (`The writer task`): **very accurate** (matches `structuredWork` priority order `warmingFailed` -> `repairGap` -> `windowsLeft` -> `usageLogFailed`, `makeTaskChapter` isolation, `commitOf` -> `retireRerecorded` -> `commitWindow` sequence).
  - **Missing from guides**: Neither guide notes that `MEMORY_TASK_LIMITS` living in `memoryTasks.ts` is the direct edge pulling `assemble.ts`, `rebuild.ts`, and `recordJob.ts` into the 7-file static value SCC!

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Partial extraction`** (`P2` due to `Risk 63 >= 55` and 7-file SCC participation). **Do NOT break apart the core registry/lease/pump/notification state machine** — its synchronous atomicity is the crown jewel of `memoryTasks.ts`. Instead: (1) pull out `MEMORY_TASK_LIMITS` as a leaf module to break half of the 7-file SCC immediately, and (2) extract the 3 detached workflow runners + vector warmer out of the closure behind explicit narrow interfaces.
- **Extractable Units**:
  1. `server/src/prompt/memory/limits.ts` — move `MemoryTaskLimits` and `MEMORY_TASK_LIMITS` (`L118–L157`, 40L). Re-export from `memoryTasks.ts`; update `assemble.ts:138`, `rebuild.ts:42`, `recordJob.ts:45`. **Instantly cuts all 3 static value edges into `memoryTasks.ts` from the SCC!**
  2. `server/src/prompt/memory/tasks/hypaV3Task.ts` — move `readCurrent`, `checkpointOf`, `hypaV3Work` (`L937–L1152`, 194L). Receives `{ store, gate, charactersKind, versionKind, live, endRunning, publishRunning, closed, inputCurrent, storedAlgorithm }`.
  3. `server/src/prompt/memory/tasks/structuredTask.ts` — move `commitOf`, `makeTaskChapter`, `structuredWork` (`L1161–L1369`, 209L) + reuse `jobMemoryBlockingReason` from `memory/jobHost.ts` (once `runner.ts` PR 1 lands) where applicable.
  4. `server/src/prompt/memory/tasks/rebuildTask.ts` — move `rebuildOpen`, `commitOfRebuild`, `commitRebuildFlush`, `swapRebuild`, `rebuildWork` (`L1372–L1667`, 296L), plus a small local helper `handleStagedOutcome` deduplicating `L1601–L1664`.
  5. `server/src/prompt/memory/tasks/warmTask.ts` — optional move of `warmWork` (`L1756–L1803`).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `entries`, `queue`, `leases`, `alive`, `retainedBytes`, `hold`/`drop`/`makeRoom`, `dispatchNotifications`, `endRunning`, `endPending`, `releaseAlive`, `pump`, `schedulePump`, `acquireSummaryWriter`, `cancel`, `invalidate`, and `resetEpoch` **together in `memoryTasks.ts`**. Splitting them across modules would risk breaking synchronous terminal-fence-revision-publish atomicity and `alive` drain barriers.
  - Keep `checkpointOf` (`L962–L1029`) and `commitOf` (`L1161–L1200`) strictly synchronous with zero `await`s.
  - Keep `readCurrent`'s `firstMessageDisabled` omission contract synchronized with `runner.ts:1668–1686`.
- **Proposed File & Directory Structure** (matching `server/src/prompt/memory/` conventions):
  ```text
  server/src/prompt/memory/
    limits.ts                 # MemoryTaskLimits, MEMORY_TASK_LIMITS (breaks 7-file SCC w/ jobHost.ts)
    memoryTasks.ts            # Cohesive registry/retention/lease/pump/status machine + compat re-exports
    tasks/
      hypaV3Task.ts           # readCurrent, checkpointOf, hypaV3Work
      structuredTask.ts       # commitOf, makeTaskChapter, structuredWork
      rebuildTask.ts          # rebuildOpen, commitOfRebuild, commitRebuildFlush, swapRebuild, rebuildWork
      warmTask.ts             # (optional) warmWork
  ```
- **Dependencies Before vs After**:
  - _Before_: `assemble.ts`, `rebuild.ts`, `recordJob.ts` -> `memoryTasks.ts` -> `{chapters.ts, rebuild.ts}` -> `runner.ts` (**7-file static value SCC**).
  - _After_: `assemble.ts`, `rebuild.ts`, `recordJob.ts` -> `memory/limits.ts` (zero edge to `memoryTasks.ts`). Paired with `runner.ts` extracting `memory/jobHost.ts`, the **entire 7-file SCC becomes a strict DAG**.
- **Circular Dependency Prevention Strategy**:
  - `memory/limits.ts` has zero imports (pure leaf).
  - `memory/tasks/*.ts` receive narrow context objects and `import type` from `../memoryTasks.ts` (never value imports back into `memoryTasks.ts`).
  - Relative `.ts` extensions, `import type`, erasable TS for Node type stripping.
- **Preserving Existing Public APIs**:
  - Keep `MEMORY_TASK_LIMITS`, `MemoryTaskLimits`, `createMemoryTasks`, and all 8 exported types exported from `memoryTasks.ts` (re-exporting limits from `./limits.ts`). Zero change to `MemoryTaskService` or `memoryTask` frames.
- **Phased Extraction Sequence**:
  1. **PR 1 (Coordinate with `runner.ts` PR 1, SCC breaker part B)**: Extract `memory/limits.ts`; re-export from `memoryTasks.ts`; repoint `assemble.ts`, `rebuild.ts`, `recordJob.ts`.
  2. **PR 2**: Extract `tasks/hypaV3Task.ts` (cleanest, zero `stagedStore` coupling).
  3. **PR 3**: Extract `tasks/structuredTask.ts`.
  4. **PR 4**: Extract `tasks/rebuildTask.ts`, factoring shared `flushPendingPatches`/`compactStagedPages` outcome handling.
  5. **PR 5 (Optional)**: Consolidate `warmVectors`/`startWarm`/`cancelWarm` `retainedBytes` accounting behind `holdWarm`/`dropWarm` helpers inside `memoryTasks.ts`.
- **Tests to Reinforce Beforehand**:
  - Add a focused test checking `retainedBytes()` returns to exactly `0` across interleaved writer hand-offs, warmer preemption (`maxRunning: 1`), `makeRoom` eviction, and `resetEpoch()`.
  - Add explicit test verifying `endRunning` terminal + pending `queued` transition stays consistent with `memory.md:394`.
- **Phase-by-Phase Verification Methods**:
  - `pnpm check:changed`, focused vitest (`memoryTasks.test.ts`, `memoryTasks.recording.test.ts`, `memoryTasks.replay.test.ts`, `memoryTasks.rebuild.test.ts`, `memoryTasks.wiring.test.ts`, `memoryTasks.pages.test.ts`, `memoryTasks.batch.test.ts`, `memoryTasks.characterPins.test.ts`, `memoryJobs.tasks.test.ts`, `structuredMemoryRoutes.lifecycle.test.ts`, `structuredMemoryRoutes.rebuild.test.ts`), `pnpm test:agent --changed`, `pnpm check:tests`.
  - After PR 1 (+ `runner.ts` PR 1): confirm zero static value SCC among the 7 files, and update `docs/structure/memory.md` / `structured-memory/writer.md` (`pnpm check:docs`).
- **Anticipated Side Effects & Rollback Procedures**:
  - Passing closure getters (e.g., `isClosed: () => closed`) incorrectly as snapshot booleans would break shutdown/epoch fences! Enforce function getters on task context interfaces and cover with existing abort/shutdown tests. Revert single PR via `git revert`.
- **Tradeoffs / Drawbacks of Separation**:
  - Adds 4 files and explicit task-context interfaces (`~40–60L` of type plumbing) where closure capture was previously free; minor indirection when jumping from `work()` into each runner.
- **Expected Agent Efficiency Gains** `[E]`:
  - Core `memoryTasks.ts` drops from 2,318L (~25.9k tokens) to ~1,300–1,400L (~14.5k tokens), while rebuild/HypaV3/recording edits read only ~3k–4.5k tokens each (**~75–85% token reduction for task-specific edits** `[E]`).

### 11. Scoring Breakdown

| Dimension           | Category                     | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                                                                                      |
| ------------------- | ---------------------------- | ------- | ------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | Responsibility entanglement  | 25      | **17** | High       | `[M]`/`[J]` 4–5 distinct subsystems in one 1,915L closure across 3 doc sections (`memory.md`, `writer.md`, `rebuild.md`): retention, registry/dispatcher, HypaV3, Structured recording+chapters, Rebuild+swap, vector warmer. |
| Necessity           | Change frequency & growth    | 20      | **10** | High       | `[M]` Active: `commits90d=56` (35–69), `commits30d=27` (15–29), `net30d=+180`, `commits100c=0`.                                                                                                                               |
| Necessity           | Function complexity          | 15      | **6**  | High       | `[M]` Scored on inner fns (not 1,915L wrapper): `rebuildWork` 180L CC=39 Cog=64, `structuredWork` 107L CC=28 Cog=37, `hypaV3Work` 101L CC=20 Cog=21 (low end of 6–9 Elevated band).                                           |
| Necessity           | Dependencies & coupling      | 15      | **10** | High       | `[M]` `fanOut=33` (31–55 band), 7-file static value SCC, `cochangeDistinct90d=330`.                                                                                                                                           |
| Necessity           | Agent navigation cost        | 15      | **9**  | High       | `[E]`/`[J]` ~25,904 est. tokens (25k–40k band), 1,915L factory closure, invariants split across 3 guides.                                                                                                                     |
| Necessity           | File size                    | 10      | **4**  | High       | `[M]` 2,318L (2,000–2,499 band = 4).                                                                                                                                                                                          |
| **Necessity Total** |                              | **100** | **56** | **High**   | **P2** (`50 <= 56 <= 64`, `Risk 63 >= 55`, 7-file SCC).                                                                                                                                                                       |
| Risk                | Data consistency & loss risk | 25      | **20** | High       | `[M]`/`[J]` Core detached persistence orchestrator: `hypaV3Data` checkpoints, `commitWindow` + `retireRerecorded`, receipt copies, `swapRebuild`, `noteRebuildStop`, writer leases.                                           |
| Risk                | Shared state & side effects  | 20      | **14** | High       | `[M]` 16 mutable closure bindings, 5 timer sites, `queueMicrotask`, synchronous `store.applyChanges`, 9 `console.*` calls, direct `retainedBytes` mutation in warmer.                                                         |
| Risk                | Lack of tests                | 20      | **4**  | High       | `[M]` Strong direct (128 cases, 7,726L) + indirect harness suites (153 cases, 6,813L) = 281+ cases; minor edge gaps. Runtime coverage not measured.                                                                           |
| Risk                | Async & order dependencies   | 15      | **12** | High       | `[M]` Re-entrant notification queue, lease & warmer preemption, `pendingCalls` tracking before `releaseAlive`/`drain`, `AbortSignal.any` child deadline, `resetEpoch`, `queueMicrotask` pump.                                 |
| Risk                | Impact on external APIs      | 10      | **6**  | High       | `[M]` `MemoryTaskService`, `memoryTask` live-update frame contract, `MEMORY_TASK_LIMITS` imported by 3 modules (`assemble`, `rebuild`, `recordJob`).                                                                          |
| Risk                | Circular dependency risk     | 10      | **7**  | High       | `[M]` Member of 7-file static value SCC (`MEMORY_TASK_LIMITS` creates direct cycle edges into `memoryTasks.ts`).                                                                                                              |
| **Risk Total**      |                              | **100** | **63** | **High**   | Extraction requires strict preservation of closure state atomicity.                                                                                                                                                           |
