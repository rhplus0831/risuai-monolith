## `src/ts/process/serverCommands.ts`

> [!IMPORTANT]
> **Cross-Validation Note**: Cross-file symbol collision note (main-agent final review): `recoverJobChat` at `src/ts/process/serverCommands.ts:635` shares its name with `src/ts/network/jobChannel.ts:783` (different contracts). Rename internally during extraction (`recoverFollowedJobChat` vs `recoverBarrierJobChat`).

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Partial extraction`
- **Priority**: `P2`
- **Necessity**: **59 / 100** | **Risk**: **60 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                                          | Value                                                                                                                                                                                                                           | Tag         |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Total lines                                     | 1,649                                                                                                                                                                                                                           | `[M]`       |
| Code / Comment / Blank lines                    | 1,322 / 277 / 50                                                                                                                                                                                                                | `[M]`       |
| File size (bytes)                               | 74,788                                                                                                                                                                                                                          | `[M]`       |
| Estimated tokens (`bytes / 4`)                  | 18,697                                                                                                                                                                                                                          | `[E]`       |
| Named functions / All callables                 | 56 / 96                                                                                                                                                                                                                         | `[M]`       |
| Function lines (avg / p90 / max)                | 21.9 / 47 / 230                                                                                                                                                                                                                 | `[M]`       |
| Functions >50L / >100L / >200L                  | 5 / 4 / 1                                                                                                                                                                                                                       | `[M]`       |
| Largest function                                | `runPinnedServerJob` (`L1369–1598`, 230L)                                                                                                                                                                                       | `[M]`       |
| Max cyclomatic (AST)                            | 82 (`runPinnedServerJob`, `L1369`); ~90 incl. closures                                                                                                                                                                          | `[M]`/`[E]` |
| Sum / Avg cyclomatic (AST)                      | 350 / 6.25                                                                                                                                                                                                                      | `[M]`       |
| Max cognitive (AST)                             | 105 (`runPinnedServerJob`)                                                                                                                                                                                                      | `[M]`       |
| Max nesting depth                               | 4 (`followOnce`, `prepareServerJob`)                                                                                                                                                                                            | `[M]`       |
| Imports (total / value / type-only)             | 28 / 25 / 3 _(note: 7 imports sit mid-file at `L93–125`!)_                                                                                                                                                                      | `[M]`       |
| Exports (value / type-only)                     | 15 / 4 (`ServerCommandOutcome`, `ServerJobLabel`, `ServerJobRequest`, `ServerJobResult`)                                                                                                                                        | `[M]`       |
| Fan-out (internal total / value)                | 26 / 24 (external: `svelte/store`)                                                                                                                                                                                              | `[M]`       |
| Fan-in prod (total / value)                     | 14 / 14                                                                                                                                                                                                                         | `[M]`       |
| Fan-in test (dossier / verified via `rg`)       | 28 (dossier top-25 truncated — missed the 3 colocated `serverCommands*.test.ts`!)                                                                                                                                               | `[M]`       |
| Module mutable bindings                         | 9 mutable containers verified (`replayHolds`, `following`, `replayedStatuses`, `followedJobs`, `loadingChats`, `viewers`, `stoppingChats`, `recoveries`, `chatReads`); dossier reported `moduleMutableBindings=0` (`let`s only) | `[M]`       |
| Svelte runes                                    | 0                                                                                                                                                                                                                               | `[M]`       |
| Async functions / `await` expressions           | 16 / 35                                                                                                                                                                                                                         | `[M]`       |
| Duplicate 8-line windows                        | 0                                                                                                                                                                                                                               | `[M]`       |
| Static value SCC / All-value SCC / Any-edge SCC | **2 files** (`chatStatus.svelte.ts` <-> `serverCommands.ts`) / 106 files / 124 files                                                                                                                                            | `[M]`       |

> **Closure-inclusive complexity note**: AST metrics sharply undercount `followLifecycle` (`L370–550`, 181L) because its body executes inside `void (async () => { ... })()` (`AST cyc=10, cog=13, await=0` vs regex closure-inclusive `~58, await=5` `[E]`). Similarly: `recoverJobChat` (`L635–726`: AST `cyc=9` vs `~20` `[E]`), `followOnce` (`L912–1034`: AST `cyc=51, cog=96` vs `~62` `[E]`), `prepareServerJob` (`L1249–1366`: AST `cyc=24, cog=40` vs `~28` `[E]`), `runPinnedServerJob` (`L1369–1598`: AST `cyc=82, cog=105` vs `~90, await=8` `[E]`).

### 2. Responsibilities & Code Locations

| Responsibility                                                                                           | Line Range(s) | Key Symbols                                                                                                                                                                                                                                                                               | Approx. Lines | Tag         |
| -------------------------------------------------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------- |
| Skipped-listener hold helpers & mid-file imports                                                         | `L74–125`     | `listsSkippedListeners`, `replayHolds`, `holdForReplay` _(plus mid-file imports `L93–125`)_                                                                                                                                                                                               | 52            | `[M]`/`[J]` |
| Constants, error helpers, follow lifecycle types, role/handoff registries & `stopChatJob`                | `L134–324`    | `MAX_ATTACHES`, `RETRY_DELAYS_MS`, `STEP_DEADLINE_MS`, `FollowEnd`, `errorText`, `withError`, `FollowLifecycle`, `following`, `handleFollowRole`, `replayedStatuses`, `followedJobs`, `loadingJobChats`, `viewingJobs`, `setFollowRole`, `followedJobsOf`, `stoppingChats`, `stopChatJob` | 191           | `[M]`/`[J]` |
| Job follow lifecycle orchestrator                                                                        | `L360–550`    | `followJobToEnd`, `followLifecycle`                                                                                                                                                                                                                                                       | 191           | `[M]`/`[J]` |
| Post-follow / push chat recovery & visibility/online retry                                               | `L559–768`    | `holdsRevision`, `needsChatRead`, `recoveries`, `chatReads`, `readRecoveringChat`, `recoverJobChat`, `readChatAgain`, `refreshChatAfterPush`                                                                                                                                              | 210           | `[M]`/`[J]` |
| Window vs full attach view negotiation & chat load retries                                               | `L774–847`    | `jobNeedsFullHistory`, `loadJobTarget`, `jobChatView`, `attachChatRevision`, `loadJobChat`                                                                                                                                                                                                | 74            | `[M]`/`[J]` |
| Discovery, reattach socket loop, end reporting & boot resume                                             | `L854–1107`   | `discover`, `pageAway`, `followOnce`, `reportEnd`, `resumeServerJobs`                                                                                                                                                                                                                     | 254           | `[M]`/`[J]` |
| Send/command job types, preflight flush/refresh, admission, error mapping & plugin chat-instance binding | `L1114–1598`  | `ServerCommandOutcome`, `ServerJobLabel`, `ServerJobRequest`, `runServerJob`, `ServerJobResult`, `waitForSendFlush`, `checkServerJobBinding`, `prepareServerJob`, `runPinnedServerJob`                                                                                                    | 485           | `[M]`/`[J]` |
| Button & manual trigger command wrappers                                                                 | `L1603–1649`  | `runServerCommand`, `commandLabel`, `runServerButton`, `runServerManualTrigger`                                                                                                                                                                                                           | 47            | `[M]`/`[J]` |

### 3. Internal Call Structure & External Dependencies

- **Internal clusters** `[M]`:
  - `runServerButton`/`runServerManualTrigger` -> `runServerCommand` -> `runServerJob` -> `runPinnedServerJob` (`L1369`) -> `prepareServerJob` (`L1249`) + `followLifecycle` (`L370`) + `recoverJobChat` (`L635`).
  - `followJobToEnd` / `resumeServerJobs` -> `followLifecycle` -> `discover` (`L854`), `loadJobChat` (`L826`) -> `loadJobTarget` (`L784`), `followOnce` (`L912`) -> `jobChatView`/`attachChatRevision`/`handleFollowRole`/`holdForReplay`, `reportEnd` (`L1051`), `recoverJobChat` (`L635`) -> `readRecoveringChat` (`L598`), and `replaySkippedListeners`.
  - `refreshChatAfterPush` (`L761`) -> `followedJobsOf` + `holdsRevision` + `readChatAgain` (`L736`) -> `readRecoveringChat`.
  - `stopChatJob` (`L290`) operates standalone using `readChatGeneration` and `stopChatGeneration`.
- **Key fan-in prod callers (14 total)** `[M]`:
  - UI: `Chat.svelte`, `DefaultChatScreen.svelte`, `HandoffControls.svelte`, `memoryRecordPress.ts`, `DevTool.svelte`.
  - TS core: `bootstrap.ts` (dynamic), `handoff.ts` (dynamic), `remoteSend.ts` (dynamic, shares `prepareServerJob` & `readRecoveringChat`), `oocSession.svelte.ts`, `v3.svelte.ts`, `chatStatus.svelte.ts` (`followedJobs`, `readChatAgain`), `command.ts`, `multisend.ts`, `serverGeneration.ts`.
- **Key fan-out (26 total, 24 value)** `[M]`:
  - Network/jobs: `network/generationJobs.ts`, `network/handoff.ts`, `network/jobChannel.ts` (`replaySkippedListeners`), `shared/jobs.ts` (type), `shared/remoteCommands.ts` (type), `shared/resources.ts`.
  - Storage/sync: `characterStore.svelte.ts`, `chatBinding.svelte.ts`, `chatStore.svelte.ts`, `resourceClient.ts`, `resourceFlushWait.ts`, `resourceSync.svelte.ts`, `settingsViews.svelte.ts`.
  - Process/plugins: `chatStatus.svelte.ts`, `jobLoreStop.ts`, `jobStages.ts`, `loreOverrides.ts`, `reportError.ts`, `apiV3/runtime.ts`, `devicePlugins.ts`, `jobChatInstances.ts`, `pluginHooks.ts`, `diagnostics/collector.ts`, `alert.ts`, `util.ts`, `lang/index.ts`.
- **SCC membership** `[M]`:
  - **2-file static value SCC**: `src/ts/process/chatStatus.svelte.ts` <-> `src/ts/process/serverCommands.ts` (`chatStatus.svelte.ts:40` imports `followedJobs, readChatAgain`, and `chatStatus.svelte.ts:72` explicitly comments: `// Lazy views avoid reading followedJobs during the serverCommands → chatStatus import cycle.`).
  - Also in 106-file dynamic value SCC and 124-file any-edge SCC.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable bindings (9 containers)** `[M]`:
  - Exported/exposed Svelte stores: `followedJobs` (`writable<ReadonlyMap<string, string>>`, `L253`), `loadingChats` (`writable`, exported read-only as `loadingJobChats`, `L255–257`), `viewers` (`writable`, exported read-only as `viewingJobs`, `L259–261`).
  - Internal lifecycle maps/sets: `replayHolds` (`Map`, `L85`), `following` (`Map<string, FollowLifecycle>`, `L193`), `replayedStatuses` (`Map`, `L243`), `stoppingChats` (`Set`, `L287`), `recoveries` (`Map`, `L586`), `chatReads` (`Map`, `L589`).
- **Side effects** `[M]`:
  - DOM/Window listeners: `document` `visibilitychange` and `window` `online` (`L693–694`, `L722–723`, `L885`), `window.innerWidth`/`innerHeight`/`navigator.language` (`L1264–1266`), `navigator.onLine`.
  - Timers: 2 `setTimeout` deadline timers (`STEP_DEADLINE_MS = 10_000`, `L702`, `L744`) plus `sleep(retryDelay(...))`.
  - Alerts & telemetry: `alertConfirm`, `alertError`, `alertJobError`, `alertToast`, `reportError`, `recordClientEvent`, 7 `console.error` calls, 19 `try/catch` blocks.
  - External actions: `createGenerationJob`, `cancelGenerationRequest`, `abortGenerationJob`, `stopChatGeneration`, `followGenerationJob`, `flushResources`, `refreshStaleChat`, `ensureJobChatInstances`, `releaseJobChatInstances`, `replaySkippedListeners`, `watchForRestore`.

### 5. Async Processing, Execution Order & Data Consistency

- **Preflight & duplicate-send prevention** `[M]`:
  - `prepareServerJob` (`L1249–1366`) captures `chatBinding` IDs before the first await, loops up to 2 attempts saving pending writes (`deferStatics: true` for non-command jobs) and calling `refreshStaleChat(ref)` so the job is not created on a stale revision.
  - `runPinnedServerJob` (`L1369–1598`) attaches `cancelPrevious` on `options.signal` during preflight if `request.requestUncertain`, distinguishes `admissionRefused` vs unanswered network errors (`outcome: "unknown"`, `requestUncertain: true`), binds `jobChatInstances` _before_ `onStart` and `followLifecycle`, and still follows an admitted job even if `onStart` throws (`L1562–1569`) so plugin holds release.
- **Single-lifecycle follow & cross-tab handoff wakeups** `[M]`:
  - `following` guarantees one lifecycle per `jobId`. `waitForFollow` (`L203–205`) races socket waits, retry sleeps, and status reads against `lifecycle.wake` so handoff tickets or replayed ended statuses preempt retries immediately.
  - `followOnce` (`L912–1034`) tracks `MAX_ATTACHES = 5` with backoff `[1, 2, 4, 8]` s; resets budget on `received`, skips budget on `resumed` or `pageAway()`, and confirms non-creator `detach` via `/current` when role is uncertain (`L1014–1026`).
  - `loreStopCaller` and `callerErrorCodes` are copied only when _creating_ a new own-job follow (`L1577–1582`), preventing a caller joining an existing follow from suppressing its error reporting.
- **Serialized recovery reads** `[M]`:
  - `readRecoveringChat` (`L598–619`) chains per-chat recovery reads on `chatReads` and re-marks stale right before each read so newer reads never overlap earlier ones.
  - `recoverJobChat` (`L635–726`) cancels superseded recoveries via `recoveries.get(key)?.()`, records `wokeWhileWaiting` during the initial `STEP_DEADLINE_MS` race, and retries once on `visibilitychange` or `online`.
- **Subtle structural hazard** `[J]`: Mid-file `import` block (`L93–125`) sits after `holdForReplay` (`L88–92`), breaking standard top-of-file import hygiene (works under ES module hoisting, surprises readers and tools). Also `commandLabel` (`L1625–1627`) maps everything other than `"button"` to `"trigger"`, which is safe today only because `command.type: "form"` bypasses `runServerCommand` and calls `runServerJob` directly (`scripts-triggers.md:94–96`).

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git metrics** `[M]`:
  - 30d: **19 commits**, `+174 / -92` (`net30d=+82`, `churn30d=266`).
  - 90d: **79 commits**, `+2,555 / -905` (`net90d=+1,650`, `churn90d=3,460`).
  - 100c: **0 commits**. Last commit: `c3512754a` (`2026-12-12T12:56:23+09:00`).
  - Distinct co-changed files (90d): **483**.
- **Top co-changed files (90d)** `[M]`:
  1. `src/ts/process/serverCommands.test.ts` (43)
  2. `docs/structure/chat-pipeline.md` (35)
  3. `src/lang/en.ts` (35)
  4. `src/lang/ko.ts` (30)
  5. `src/ts/network/generationJobs.ts` (25)
  6. `src/ts/network/generationJobs.test.ts` (20)
  7. `shared/jobs.ts` (20)
  8. `server/src/jobs/generationJobs.ts` (18)
  9. `server/src/routes/generations.ts` (17)
  10. `src/lib/ChatScreens/DefaultChatScreen.svelte` (15)
  11. `docs/structure/self-host-server.md` (14)
  12. `server/src/jobs/commandRunner.ts` (14)
- **Hotspot insight** `[J]`: High co-change frequency with both server job execution (`generationJobs.ts`, `commandRunner.ts`, `routes/generations.ts`) and UI send surfaces (`DefaultChatScreen.svelte`) makes this a recurring conflict point whenever send admission errors, handoff rules, or recovery paths evolve.

### 7. Duplication, Dead Code & Over-Abstraction

- **Dossier anomalies verified** `[M]`:
  - `internalDuplicates8Line`: **0** repeated windows (verified).
  - `unreferencedPrivateTopLevel`: **[]** (verified).
- **Mid-file import block** `[M]`: Lines `L93–125` sit after `listsSkippedListeners`, `replayHolds`, and `holdForReplay` (`L74–92`).
- **Cross-file duplication / naming collisions** `[M]`:
  - `errorText` (`L158–160`) duplicates `jobChannel.ts:981` and 10 other files across `src/`/`server/`.
  - `recoverJobChat` (`L635`) collides by exact name with `jobChannel.ts:783` (different semantics: follow/push recovery vs callback barrier recovery).
- **Latent assumption** `[M]`: `commandLabel` (`L1625–1627`) only handles `"button"` vs fallback `"trigger"`, omitting `"form"` (safe only while `form` avoids `runServerCommand`).
- **No dead code found**; all exported types/functions have callers.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage**: Not measured (no coverage run in scope).
- **Direct colocated test suites verified via `rg`** `[M]` (missed by dossier's truncated top-25 `fanInTests` list!):
  - `src/ts/process/serverCommands.test.ts`: 839L, 26 cases.
  - `src/ts/process/serverCommands.send.test.ts`: 1,598L, 48 cases.
  - `src/ts/process/serverCommands.recovery.test.ts`: 1,279L, 27 cases.
  - Total direct `serverCommands*.test.ts`: **3,716L, 101 test cases** `[M]`.
- **Indirect / integration suites verified** `[M]`:
  - `DefaultChatScreen.controls.test.ts` (69), `DefaultChatScreen.drafts.test.ts` (61), `HypaV3Modal.fence.test.ts` (70), `Chat.test.ts` (55), `chatStatus.test.ts` (51), `pluginContext.test.ts` (50), `StructuredMemoryPanel*.test.ts`, `oocSession.test.ts` (47), `generationJobs.test.ts` (29), `remoteHost.test.ts` (34), `handoff.test.ts` (14), `remoteSend.test.ts`, `serverGeneration.archiveGuard.test.ts`, plus `e2e/jobReattachAndScriptState.spec.ts`, `e2e/rerollCandidates.spec.ts`, `e2e/structuredMemoryLog.spec.ts`, `e2e/multiClientGeneration.spec.ts`.
- **Untested / risky gaps** `[M]`:
  - `docs/structure/chat-pipeline.md:382`: "Stop on a resumed job beside another chat's send lacks a combined check."
  - `runPinnedServerJob` (`L1369–1598`, `cyc=82, cog=105`) combines 10+ error/conflict/uncertainty branches where subtle edits to `requestUncertain` + `admissionRefused` can misclassify replay/busy states.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. tokens**: ~18,697 `[E]` (1,649L). Moderate token size, but elevated navigation cost because it spans **4 `docs/structure/` guides** (`chat-pipeline`, `network-jobs`, `scripts-triggers`, `job-hydration`), puts imports mid-file at `L93`, and places `recoverJobChat` (`L635`) and `loadJobChat` (`L826`) right between `followLifecycle` (`L370`) and `followOnce` (`L912`).
- **Owning guides checked via `node util/docsRead.mjs`** `[M]`:
  - `docs/structure/chat-pipeline.md` (`Send client and registries`, `Job client and reply`, `Reply and recovery`, `State`, `Invariants`, `Tests`): Accurate on `prepareServerJob`, `jobNeedsFullHistory`, `attachChatRevision`, `reports` sink, `reportShownElsewhere`, and `loreStop`.
  - `docs/structure/job-hydration.md` (`Attach and delivery`, `Resync`): Accurate on `loadJobTarget`, `jobChatView`, `attachChatRevision`, and `prepareServerJob` two-attempt refresh.
  - `docs/structure/scripts-triggers.md` (`Command jobs`): Accurate on `runServerButton`, `runServerManualTrigger`, `form` calling `runServerJob` directly, `followedJobsOf`, and `onStart` throwing still following the job (`L1562–1569`).
  - `docs/structure/network-jobs.md` (`Job recovery`): Accurate on `resumeServerJobs` and `followJobToEnd`.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction`. `serverCommands.ts` is the heart of job submission and following, with strong test coverage (101 direct cases). However, its 2-file static value SCC with `chatStatus.svelte.ts` forces lazy `fromStore` initialization hacks (`chatStatus.svelte.ts:72`), `runPinnedServerJob` hits `cyc=82, cog=105`, and job-recovery/view-negotiation logic is interleaved with job creation/preflight. Three surgical extractions cleanly break the static SCC and drop `runPinnedServerJob` complexity.
- **Extractable Units**:
  1. `src/ts/process/followedJobs.ts` _(breaks the 2-file static SCC!)_: Move `followedJobs`, `loadingChats`/`loadingJobChats`, `viewers`/`viewingJobs`, `followedJobsOf`, `setFollowRole`, `removeFollowedJob` (plus `chatStatusKey` moved from `chatStatus.svelte.ts` or into a shared leaf so neither `serverCommands.ts` nor `chatStatus.svelte.ts` imports the other for the registry!). Wait: `chatStatus.svelte.ts` also imports `readChatAgain` — either keep `chatRecovery.ts` below `chatStatus.svelte.ts` so `chatStatus.svelte.ts` imports `followedJobs` + `readChatAgain` from leaf modules and **zero** edge goes from `chatStatus.svelte.ts` back to `serverCommands.ts`!
  2. `src/ts/process/jobRecovery.ts`: Move `STEP_DEADLINE_MS`, `holdsRevision`, `needsChatRead`, `recoveries`, `chatReads`, `readRecoveringChat` (renamed or kept as exported `readRecoveringChat`), `recoverJobChat` (optionally rename internally to `recoverFollowedJobChat`), `readChatAgain`, `refreshChatAfterPush` (`L559–768`, ~210L). Cleanly serves `remoteSend.ts`, `chatStatus.svelte.ts`, and `serverCommands.ts`!
  3. `src/ts/process/jobChatView.ts`: Move `jobNeedsFullHistory`, `loadJobTarget`, `jobChatView`, `attachChatRevision`, `loadJobChat` (`L774–847`, ~74L) — pure view-negotiation and loading helpers (directly matches `docs/structure/job-hydration.md`).
  4. Internal helper split inside `runPinnedServerJob` (`L1369–1598`): Extract `classifyCreateFailure(...)` (`L1462–1542`, ~80L) handling `409` chat/group/memory refusals, `admissionRefused`, `ChatBindingRefusedError`, `ChatLoreOverrideOrphanedError`, `CharacterVersionGoneError`, and `GenerationBusyError`. Drops `runPinnedServerJob` from `cyc=82, cog=105` down to `cyc~35, cog~45` `[E]`!
  5. Move the mid-file imports (`L93–125`) to the top of `serverCommands.ts` as a trivial cleanup.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `followLifecycle`, `discover`, `followOnce`, `reportEnd`, `handleFollowRole`, `holdForReplay`, `following`, and `replayedStatuses` together in `serverCommands.ts` (or one dedicated `jobFollow.ts` if later desired, keeping all mutable lifecycle maps together): ticket wakeups, `attemptOwner`, `everOwner`, `pluginHold`, and `replayHolds` form a tightly coupled handoff state machine.
  - Keep `prepareServerJob` binding capture and two-attempt flush/refresh loop intact in one function so preflight invariants remain auditable in one glance.
- **Proposed File & Directory Structure**:
  ```text
  src/ts/process/
    followedJobs.ts      (~65L writable/readonly stores + followedJobsOf + role helper)
    jobRecovery.ts       (~220L serialized chat recovery, visibility/online retry, readChatAgain, refreshChatAfterPush)
    jobChatView.ts       (~85L jobNeedsFullHistory, loadJobTarget, jobChatView, attachChatRevision, loadJobChat)
    serverCommands.ts    (~1,250L follow lifecycle, stopChatJob, resumeServerJobs, prepareServerJob, runServerJob + classifyCreateFailure, button/trigger wrappers + re-exports)
  ```
- **Dependencies Before vs After**:
  - Before: `chatStatus.svelte.ts` <-> `serverCommands.ts` (2-file static value SCC); `remoteSend.ts` imports `serverCommands.ts` for `readRecoveringChat`.
  - After: `chatStatus.svelte.ts` -> `{ followedJobs, jobRecovery }`; `serverCommands.ts` -> `{ chatStatus.svelte.ts, followedJobs, jobRecovery, jobChatView }`. **The 2-file static value SCC disappears completely**!
- **Circular Dependency Prevention Strategy**:
  - `followedJobs.ts` takes `chatKeyOf` directly from a pure helper (`chatStatusKey` moved into `followedJobs.ts` or passed from `shared`/leaf) and imports nothing from `chatStatus.svelte.ts` or `serverCommands.ts`.
  - `jobRecovery.ts` imports `followedJobsOf`/`followedJobs` from `followedJobs.ts` and `chatStore`/`resourceSync`/`collector` — zero import from `serverCommands.ts` or `chatStatus.svelte.ts`.
  - `chatStatus.svelte.ts` switches its import from `serverCommands` to `followedJobs` + `jobRecovery`, eliminating the static cycle (and allowing removal of lazy `fromStore` workarounds in `chatStatus.svelte.ts:72`).
- **Preserving Existing Public APIs**:
  - `serverCommands.ts` re-exports `followedJobs`, `loadingJobChats`, `viewingJobs`, `followedJobsOf`, `readRecoveringChat`, `readChatAgain`, and `refreshChatAfterPush`. All 14 prod callers and `serverCommandsMock.ts` continue to work unmodified.
- **Phased Extraction Sequence**:
  1. Hoist mid-file imports (`L93–125`) to top of file (pure hygiene).
  2. Extract `classifyCreateFailure` as a private helper inside `serverCommands.ts` to drop `runPinnedServerJob` complexity (`cyc=82 -> ~35` `[E]`).
  3. Extract `jobChatView.ts` (pure view/load helpers, zero cycle risk).
  4. Extract `followedJobs.ts` (incl. `chatStatusKey`) and `jobRecovery.ts`; re-export from `serverCommands.ts`.
  5. Switch `chatStatus.svelte.ts:40` to import from `followedJobs.ts` + `jobRecovery.ts`, verifying the 2-file static SCC is gone! (Optionally clean up `commandLabel` to explicitly switch on `"button" | "manual" | "form"` if desired, without altering behavior.)
  6. Update `docs/structure/{chat-pipeline,network-jobs,job-hydration}.md`.
- **Tests to Reinforce Beforehand**:
  - Combined test for Stop on a resumed job alongside another chat's active send (`chat-pipeline.md:382`).
  - Targeted matrix test for `classifyCreateFailure` covering every `requestUncertain=true` + `admissionRefused` combination so refactoring the `catch` block cannot flip `"unknown"` <-> `"refused"`.
- **Phase-by-Phase Verification Methods**:
  - Per phase: `pnpm check:changed`, `pnpm --silent test:agent src/ts/process/serverCommands src/ts/process/chatStatus.test.ts src/ts/network/handoff.test.ts src/ts/network/remoteSend.test.ts`, `pnpm --silent test:agent --changed`.
  - Final: `pnpm --silent test:agent --e2e e2e/jobReattachAndScriptState.spec.ts e2e/multiClientGeneration.spec.ts e2e/transformAndWindowedSeam.spec.ts`, `pnpm check:tests`, `pnpm check:docs`, and `rg` export audit (`STRUCTURE.md` V4).
- **Anticipated Side Effects & Rollback Procedures**:
  - **Mocking hazard**: `src/ts/process/tests/serverCommandsMock.ts` and `chatStatus.test.ts` mock `serverCommands`; when `chatStatus.svelte.ts` switches to `followedJobs.ts`/`jobRecovery.ts`, update `chatStatus.test.ts` mocks cleanly (or keep `serverCommands` re-exporting until step 5).
  - Rollback: Revert step 5 independently if any test harness ordering issue surfaces; steps 1–4 are purely additive behind `serverCommands.ts`.
- **Tradeoffs / Drawbacks of Separation**:
  - Adds 3 small files under `src/ts/process/`.
  - Splits `serverCommands.ts` from `jobRecovery.ts`, requiring one extra hop when tracing `followLifecycle` -> `recoverJobChat`.
  - Updating `chatStatus.svelte.ts` imports touches `chatStatus.test.ts` mock wiring once.
- **Expected Agent Efficiency Gains** `[E]`:
  - Breaks the `chatStatus` <-> `serverCommands` cycle so agents reading status badges no longer pull in 1,649L of job lifecycle logic.
  - Editing recovery/push refresh touches ~220L (~2.5k est. tokens) vs ~18.7k est. tokens (~87% savings); editing window view negotiation touches ~85L (~1k est. tokens, ~95% savings).

### 11. Scoring Breakdown

| Dimension     | Category                    | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                |
| ------------- | --------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity     | Responsibility entanglement | 25      | 16     | High       | 4 distinct concerns spanning 4 guides (`followedJobs` registry, `followLifecycle`, `chat recovery`, `job preflight/admission/commands`) `[M]`/`[J]`     |
| Necessity     | Change frequency & growth   | 20      | 13     | High       | `commits90d=79`, `commits30d=19`, `commits100c=0`, `net90d=+1,650` (High band 12–15) `[M]`                                                              |
| Necessity     | Function complexity         | 15      | 10     | High       | `runPinnedServerJob` 230L, AST `maxCyclomatic=82`, `maxCognitive=105`; `followLifecycle` closure-inclusive ~58, `followOnce` `cog=96` `[M]`/`[E]`       |
| Necessity     | Dependencies & coupling     | 15      | 9      | High       | `fanOut=26`, `fanInProd=14`, 2-file static value SCC (`chatStatus` <-> `serverCommands`), `cochangeDistinct90d=483` `[M]`                               |
| Necessity     | Agent navigation cost       | 15      | 8      | High       | ~18.7k est. tokens `[E]`, mid-file imports at `L93`, spans 4 guides, `followLifecycle` jumps past recovery to `followOnce` `[M]`/`[J]`                  |
| Necessity     | File size                   | 10      | 3      | High       | 1,649L (1,500–1,999 band) `[M]`                                                                                                                         |
| **Necessity** | **Total**                   | **100** | **59** | **High**   | **Sum = 16+13+10+9+8+3**                                                                                                                                |
| Risk          | Data consistency & loss     | 25      | 17     | High       | Governs send/command idempotency (`requestId`/`requestUncertain`), preflight flush, pin-across-follow, plugin-hold release `[M]`/`[J]`                  |
| Risk          | Shared state & side effects | 20      | 12     | High       | 9 mutable containers (3 Svelte stores + 6 Maps/Sets), deadline timers, `visibilitychange`/`online` listeners, alerts, telemetry `[M]`                   |
| Risk          | Lack of tests               | 20      | 6      | High       | 101 direct cases in 3 colocated `serverCommands*.test.ts` + heavy integration/e2e suites; minor resumed-job Stop gap `[M]`                              |
| Risk          | Async & order dependencies  | 15      | 14     | High       | Handoff ticket wakeups racing socket close & status reads, serialized `chatReads`, `wokeWhileWaiting`, dual-attempt flush, `cancelPrevious` `[M]`/`[J]` |
| Risk          | Impact on external APIs     | 10      | 6      | High       | `fanInProd=14`, owns `followedJobs` store contract & `ServerJobRequest`/`ServerJobResult`/`ServerCommandOutcome` `[M]`                                  |
| Risk          | Circular dependency risk    | 10      | 5      | High       | 2-file static value SCC (`chatStatus.svelte.ts` <-> `serverCommands.ts`) with explicit lazy `fromStore` workaround `[M]`                                |
| **Risk**      | **Total**                   | **100** | **60** | **High**   | **Sum = 17+12+6+14+6+5**                                                                                                                                |
