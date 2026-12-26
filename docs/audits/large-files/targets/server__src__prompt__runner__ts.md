## `server/src/prompt/runner.ts`

> [!IMPORTANT]
> **Cross-Validation Note**: Canonical proposed path reconciliation (main-agent final review): `server/src/prompt/memory/jobHost.ts` pairs with `server/src/prompt/memory/limits.ts` (from `memoryTasks.ts`) to dissolve the entire 7-file `server/src/prompt/` static value SCC into a strict DAG.

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Structural redesign`
- **Priority**: `P0`
- **Necessity**: **84 / 100** | **Risk**: **67 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                               | Value                                                                                                                                                                                                                                                                         | Tag           |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Total lines (code / comment / blank) | 3,024 (2,897 / 105 / 22)                                                                                                                                                                                                                                                      | `[M]`         |
| Bytes / Est. tokens (`bytes / 4`)    | 140,111 B / ~35,028 tokens                                                                                                                                                                                                                                                    | `[M]` / `[E]` |
| Named functions / All callables      | 129 / 182                                                                                                                                                                                                                                                                     | `[M]`         |
| Functions > 50L / > 100L / > 200L    | 7 / 3 / 2                                                                                                                                                                                                                                                                     | `[M]`         |
| Largest function                     | `runSpeaker` (`L1039–L2895`, 1,857L)                                                                                                                                                                                                                                          | `[M]`         |
| Max cyclomatic complexity            | 220 (`runSpeaker`, `L1039`; avg 5.4, sum 697)                                                                                                                                                                                                                                 | `[M]`         |
| Max cognitive complexity             | 335 (`runSpeaker`)                                                                                                                                                                                                                                                            | `[M]`         |
| Max nesting depth                    | 4                                                                                                                                                                                                                                                                             | `[M]`         |
| Other large functions                | `runSend` (`L400–L735`, 336L, CC=70, Cog=103), `readReply` (`L2910–L3024`, 115L, CC=21, Cog=38), `finalize` (`L1358–L1452`, 95L, CC=39, Cog=46)                                                                                                                               | `[M]`         |
| Imports (total / value / type-only)  | 55 (45 / 10) + external `node:crypto`                                                                                                                                                                                                                                         | `[M]`         |
| Exports (value / type-only)          | 11 / 1 (`CHECKPOINT_INTERVAL_MS`, `isLastCharPunctuation`, `trimUntilPunctuation`, `runPromptJob`, `PromptSendResult`, `runPromptSend`, `jobMemoryTaskBase`, `jobMemoryBlockingReason`, `createJobMemoryHost`, `jobChatTokenCounter`, `acquireJobWriter`, `openJobMemoryRun`) | `[M]`         |
| Fan-in (prod / test direct)          | 9 (all value) / 5 direct (5,092L, 135 cases)                                                                                                                                                                                                                                  | `[M]`         |
| Module mutable bindings              | 3 reported syntactically; **1 genuinely mutated** (`candidateNotices` WeakMap at `L153`); `replyPunctuation` (`L174`) and `INPUT_KINDS` (`L261`) are read-only `Set`s                                                                                                         | `[M]`         |
| Async functions / `await` count      | 19 / 36                                                                                                                                                                                                                                                                       | `[M]`         |
| Side-effect indicators               | 1 timer (`setInterval` in `readReply`), 6 `console.*` calls, 23 `try/catch` blocks, 0 `fetch`, 0 `fs`, 0 DOM/storage                                                                                                                                                          | `[M]`         |
| Duplicate 8-line windows             | 8 (sample pairs: `L547`/`L1557`, `L2040`/`L2111` — minor field/option repetition)                                                                                                                                                                                             | `[M]`         |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                                                                                                                    | Line Range    | Key Symbols                                                                                                                                                                                                      | Approx. Lines | Evidence |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------- |
| Per-job candidate/checkpoint notices (deduped via WeakMap)                                                                                                                                        | `L153–L169`   | `candidateNotices`, `candidateNotice`                                                                                                                                                                            | 17            | `[M]`    |
| Reply punctuation trimming & char lookup                                                                                                                                                          | `L172–L255`   | `CHECKPOINT_INTERVAL_MS`, `replyPunctuation`, `isReplyPunctuation`, `isLastCharPunctuation`, `trimUntilPunctuation`, `findCharacter`                                                                             | 84            | `[M]`    |
| Job kind guard, `SendError`, stage reporting                                                                                                                                                      | `L261–L280`   | `INPUT_KINDS`, `SendError`, `reportStage`                                                                                                                                                                        | 20            | `[M]`    |
| Job entrypoints, `presetChain`, early dynamic-slot check, `writeOwn`, reroll-bundle removal, input stage, OOC detached chat snapshot, multi-round speaker loop                                    | `L340–L735`   | `runPromptJob`, `PromptSendResult`, `runPromptSend`, `Generation`, `runSend`, `requireSendOwner`, `writeOwn`                                                                                                     | 396           | `[M]`    |
| Post-write detached hand-offs (translations, background memory & vector warming)                                                                                                                  | `L745–L806`   | `handOffTranslations`, `handOffMemory`                                                                                                                                                                           | 62            | `[M]`    |
| Exported job-to-memory adapter helpers (used by `structured/*` and routes; causes 7-file SCC)                                                                                                     | `L809–L1018`  | `jobMemoryTaskBase`, `jobMemoryBlockingReason`, `createJobMemoryHost`, `chatMessageOverhead`, `jobChatTokenCounter`, `acquireJobWriter`, `openJobMemoryRun`                                                      | 210           | `[M]`    |
| `runSpeaker`: candidate/cost helpers, completion notifications/push holds, `throwError` inlay fallback, `confirmMemoryTrim`, `confirmMemoryGap`, atomic `finalize` w/ reroll rollback             | `L1020–L1452` | `SpeakerResult`, `runSpeaker`, `figures`, `notifyCompletion`, `throwError`, `confirmMemoryTrim`, `confirmMemoryGap`, `finalize`                                                                                  | 433           | `[M]`    |
| `runSpeaker`: reroll-in-place `begin` journal & continue lock acquisition, `createScriptProcessor`, `runCurrentChatFunction`                                                                      | `L1454–L1597` | `initialTarget`, `originalReply`, `previousCandidate`, `runCurrentChatFunction`                                                                                                                                  | 144           | `[M]`    |
| `runSpeaker`: memory host/job/placement/loreScope wiring, MCP tool-schema counting, `assemblePrompt` host adapter & outcome handling                                                              | `L1599–L1964` | `trackLocalModel`, `embeddingEnv`, `memory`, `placementScope`, `loreScope`, `memoryJob`, `toolSchemaTokens`, `assembled`                                                                                         | 366           | `[M]`    |
| `runSpeaker`: quiet/stream/buffered reply dispatch, `openDeferredRow`, `responseRejection` retry loop, placement state commits                                                                    | `L1966–L2300` | `requestReply`, `prefixOf`, `openDeferredRow`, `req`, `stream`, `replyCommits`                                                                                                                                   | 335           | `[M]`    |
| `runSpeaker`: tail callbacks, streamed tail vs buffered tail, isolated alternative-sample replay                                                                                                  | `L2301–L2678` | `storedReply`, `writeReplyText`, `showError`, `tailCallback`, `generateInlayImage`, `runOutputTrigger`, `runChatOutputListeners`, `sayTTS`, `checkpointAnswerInfo`, `captureAlternatives`, `alternativeBaseline` | 378           | `[M]`    |
| `runSpeaker`: auto-continue token check, `igp` follow-up LLM call, completion notification, `req.special.emotion`, `emotion`/`imggen` viewScreen modes, `finalizeWithTimings`, `finally` recovery | `L2679–L2895` | `needsAutoContinue`, `roundLeft`, `willResend`, `finalizeWithTimings`, `reply`                                                                                                                                   | 217           | `[M]`    |
| Streaming reply reader with punctuation trimming, quiet mode, raw metering, abort listener, and 3 s checkpoint timer                                                                              | `L2910–L3024` | `readReply`                                                                                                                                                                                                      | 115           | `[M]`    |

_(Note: `runSpeaker` intertwines ~25 closure-scoped locals across 6 distinct lifecycle phases `[J]`.)_

### 3. Internal Call Structure & External Dependencies

- **Top-level internal call graph** `[M]`:
  - `runPromptJob` -> `runPromptSend` -> `runSend` -> `{SendError, reportStage, handOffTranslations, handOffMemory, chatMessageOverhead, runSpeaker}`
  - `runSpeaker` -> `{candidateNotice, isLastCharPunctuation, trimUntilPunctuation, findCharacter, SendError, reportStage, jobMemoryTaskBase, jobMemoryBlockingReason, createJobMemoryHost, jobChatTokenCounter, acquireJobWriter, openJobMemoryRun, readReply}`
  - `jobChatTokenCounter` -> `chatMessageOverhead`; `readReply` -> `trimUntilPunctuation`.
- **Fan-out (54 modules: 44 value, 10 type-only)** `[M]`: spans `server/src/jobs/*` (7), `server/src/llm/*` (5), `server/src/lua/bindings.ts`, `server/src/prompt/*` (15 incl. `assemble.ts`, `triggers.ts`, `scripts.ts`, `postProcess.ts`, `memory/structured/{recordJob,retrieve,step}.ts`), `server/src/diagnostics/log.ts`, and 23 `shared/*` modules, plus type-only imports from `chatStore.ts`, `mcp/jobTools.ts`, `embeddings.ts`, `lorePlacement.ts`, `memory/host.ts`, `placementState.ts`.
- **Fan-in (9 prod, all value)** `[M]`:
  - Only `server/src/jobs/commandRunner.ts` actually executes prompt jobs (`runPromptJob`/`runPromptSend`).
  - The other **8 prod callers** (`chapters.ts`, `compactPreview.ts`, `flushJob.ts`, `rebuild.ts`, `recordJob.ts`, `testRun.ts`, `threadReview.ts`, `routes/structuredMemory.ts`) import **only** the 6 exported memory adapter helpers (`L809–L1018`)! Verified via import AST scan `[M]`:
    - `chapters.ts:22`, `compactPreview.ts:9`, `testRun.ts:19`, `threadReview.ts:15`: `jobMemoryBlockingReason`, `jobMemoryTaskBase`
    - `rebuild.ts:41`: `jobMemoryBlockingReason`, `jobMemoryTaskBase`
    - `flushJob.ts:6`: `acquireJobWriter`, `jobMemoryBlockingReason`, `jobMemoryTaskBase`
    - `recordJob.ts:36`: all 6 helpers
    - `routes/structuredMemory.ts:104`: `jobChatTokenCounter`, `jobMemoryBlockingReason`
- **SCC Membership** `[M]`:
  - **7-file static value SCC**: `assemble.ts`, `memoryTasks.ts`, `chapters.ts`, `rebuild.ts`, `recordJob.ts`, `testRun.ts`, `runner.ts`.
  - **Exact cycle edges verified** `[M]`: `runner.ts:128` -> `assemble.ts:138` (`MEMORY_TASK_LIMITS`) -> `memoryTasks.ts:73–74` -> `{chapters.ts, rebuild.ts}` -> `runner.ts` (`jobMemoryTaskBase`/`jobMemoryBlockingReason`); and `runner.ts:143` (`recordGapInJob`) -> `recordJob.ts:36` -> `runner.ts` (all 6 helpers) and `recordJob.ts:45` -> `memoryTasks.ts`.
  - Also inside the 44-file any-edge (type + value) SCC.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level state** `[M]`:
  - `candidateNotices = new WeakMap<RunningJob["signal"], Set<CandidateNoticeCode>>()` (`L153`): genuinely mutated to dedupe `rerollCandidateDropped` and `scriptstateCheckpointSkipped` toast notices per job signal; GC'd when the job finishes.
  - `replyPunctuation` (`L174`) and `INPUT_KINDS` (`L261`): constant lookup `Set`s, never mutated.
- **Closure-mutable state in `runSend` & `runSpeaker`** `[M]`:
  - `runSend`: `scope`, `replaced` (`GenerationFigures[]` carried from reroll-bundle removal to next appended reply), `firstRound`, `last`, `memoryTask`, `memoryVectorWarm`, `replyIds`, `replyBaselines` (`Map<string, ScriptstateSnapshot | undefined>` surviving checkpoint pruning), `stopped`, `round`.
  - `runSpeaker`: 25+ mutable closure bindings (`generation`, `continuingStream`, `generationInfo`, `finalGenerationInfo`, `held`, `requests`, `memoryTask`, `memoryVectorWarm`, `originalReply`, `previousCandidate`, `newCandidateId`, `before`, `failed`, `noReply`, `partialImages`, `samples`, `coverSeq`, `completion`, `memoryProgressOpen`, `toolSet`, `toolListFailure`, `assetModules`, `moduleAssets`, `replyRequestStartedAt`, `streamTarget`, `deferredRow`, `rejections`, `stream`, `result`, `resultHoldsEarlierText`, `emoChanged`, `resend`, `replyId`, `alternativeBaseline`, `alternativeTexts`, `alternativePrefix`, `streamedAlternatives`, `needsAutoContinue`, `resultTokens`).
- **Side effects & ownership** `[M]`/`[J]`:
  - All chat mutations route through `writeOwn` (`L471–L495`, job-owned writes with `covers`/`rerollAttempt` and synchronous `suggestMessages: []` clearing + `addDiscarded` transfer) or `services.writeChat` (for non-locked messages, `lastMemory`, `memoryTrimAck`, memory fields).
  - External I/O: LLM requests (`services.request`), MCP tool listing (`bindings.listTools`), embeddings/local captions (`deps.transformers`, `embeddingEnv`), script workers (`scripts.process`, `runOnCopy`), push notifications and `deps.completionHolds`, tab callbacks (`chatOutput`, `imggen`), `deps.translations.handOff`, `deps.memoryTasks.handOff`/`warmVectors`, placement state commits (`lorePlacement`, `dynamicSection`, `memoryPlacement`).
  - Timer: `setInterval(..., Math.min(250, CHECKPOINT_INTERVAL_MS))` in `readReply` (`L2947–L2965`), cleared in `finally` (`L3018`).
  - Security/ownership: `requireSendOwner` (`L410–L419`) re-checks missing character (404) and archived group (409 `groupArchived`) at setup and after input stage; `admitProviderModels` runs before and after `presetChain` pick; `job.write` checks admitted epoch & live job token atomically.

### 5. Async Processing, Execution Order & Data Consistency

- **Ordering invariants** `[M]`:
  1. **Reroll-in-place rollback journal**: `begin` (`L1514–L1516`) writes cleared row + `rerollAttempt: { action: "begin" }` and sets `scope.rerollHistoryMessageId = reroll` (`L1517`) so assembly hides the carrier; `delete scope.rerollHistoryMessageId` (`L1957`) runs immediately after assembly before request triggers/tail. `finalize` (`L1358–L1452`) restores `originalReply` on `failed || noReply || job.signal.aborted || message.data.length === 0` with `rerollAttempt: { action: "rollback" }` and records `discarded` cost. `finally` (`L2884–L2894`) guarantees unfinished locked attempts close.
  2. **Streamed vs buffered tail order differs intentionally** (`L2453–L2504` vs `L2505–L2617`, matching `docs/structure/server-generation.md:154`):
     - Streamed: `writeReplyText` -> `checkpointAnswerInfo` -> `editoutput` -> `writeReplyText` -> `runCurrentChatFunction` -> `runOutputTrigger` -> `runInlayScreen` -> images -> `chatOutput` -> `sayTTS`.
     - Buffered: raw `setMessage`/`append` -> `editoutput` -> `trimUntilPunctuation` (if not continue) -> `runInlayScreen` -> `writeReplyText` -> images -> `sayTTS` -> `runCurrentChatFunction` -> `runOutputTrigger` -> `chatOutput`.
  3. **Quiet (Half Streaming) reply**: `deferredRow = true` (`L2101`) keeps no bubble or checkpoint during stream (`seq = 0`), retries `responseRejection` up to `requestRetrys` times (`L2216–L2231`), emitting `outputReset` before retry, and calls `openDeferredRow` only when a read ends cleanly (or fails/aborts with non-empty text).
  4. **Checkpoint timer vs stream read**: `readReply` (`L2947–L2965`) checkpoints every 3 s independently of stalled chunks; a checkpoint error (`L2960`) cancels the reader and reports `failure.stage = "persist"`.
  5. **Lease late-grant release**: `acquireJobWriter` (`L951–L981`) attaches `.then(late => late.release(), () => {})` to release a writer lease granted after abort, and rechecks `setup.check()` after await.
  6. **Placement commits**: only committed when `replyCommits` is true (`L2242`), stamped with `replyRequestStartedAt` (request start, not read end) so assumed cache TTL matches provider behavior.
  7. **Post-write hand-offs**: `handOffTranslations` (`L745–L764`) and `handOffMemory` (`L775–L806`) run strictly after `flushChatMetadata(job)` and final reply writes, inside swallowing `try/catch` blocks so detached service errors never fail a completed send; `handOffMemory` checks `epoch` and `chatSourceGeneration`.
  8. **Emotion vs imggen finalization parity**: `viewScreen === "emotion"` (`L2818–L2851`) calls `finalize()` (skipping `stage4` timing write, matching client parity), whereas `viewScreen === "imggen"` (`L2852–L2874`) falls through to `finalizeWithTimings()`.
  9. **Note on minor redundancy**: `L2521` (`rawText`) and `L2575` (`rawOutput`) compute `(arg.continueSend ? (lastMessage?.data ?? "") + mess : mess).trim()` twice in the buffered tail `[M]`.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **30 days** `[M]`: **61 commits**, +905 / -698 (net +207, churn **1,603**) — extreme churn.
- **90 days** `[M]`: **126 commits**, +4,585 / -1,558 (net +3,027, churn **6,143**) — extreme churn & growth.
- **Last 100 repo commits** `[M]`: 1 commit (+4 / -4, `6bea8af2a` on `2026-12-25T19:41:08+09:00`).
- **Distinct co-changed files (90d)** `[M]`: **682**.
- **Top co-changed files (90d)** `[M]`: `server/src/prompt/assemble.ts` (41), `server/src/tests/promptRunner.test.ts` (34), `docs/structure/server-generation.md` (32), `src/lang/en.ts` (30), `server/src/jobs/runSetup.ts` (29), `docs/structure/chat-pipeline.md` (28), `src/lang/ko.ts` (28), `shared/jobs.ts` (26), `server/src/jobs/generationJobs.ts` (25), `server/src/lua/bindings.ts` (24), `server/src/tests/memoryJobs.test.ts` (23), `server/src/tests/assemble.test.ts` (22).
- **Parallel-dev conflict hotspot** `[J]`: Because `runner.ts` touches assembly, job lifecycle, reroll journals, streaming, structured memory, and triggers in one 3,024L file with 61 commits/30d, nearly every server generation, memory, or prompt-pipeline slice collides on `runner.ts`.

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal 8-line duplicates** `[M]`: Only **8 repeated windows** (minor repeated option/field fragments: `L547`/`L1557`, `L2040`/`L2111` constructing `append` message objects for `openDeferredRow` vs streamed row creation).
- **Unreferenced private top-level decls** `[M]`: **0** (`unreferencedPrivateTopLevel: []`).
- **Structural duplication / near-duplication** `[M]`:
  - `openDeferredRow` (`L2030–L2051`) and the non-quiet stream row append (`L2086–L2110`) build nearly identical `append` + `begin` ops.
  - Buffered tail (`L2575`) recomputes `rawOutput` identically to `rawText` (`L2521`).
  - Cross-file: `jobMemoryBlockingReason` (`L843–L859`) duplicates the `LLMFormat.Plugin`, `structuredMemoryStagesUsePlugin`, and `hasRequestTriggers` checks also written inline in `server/src/prompt/memory/memoryTasks.ts:865–877` (`startChecks`).
  - Cross-file: `memoryJob.readSource` (`L1668–L1686`) parallels `memoryTasks.ts:937–959` (`readCurrent`) — both must stay aligned on `firstMessageDisabled` and pinned versions (`docs/structure/memory.md:315–318`), though `runner.ts` uses `resolveEffectiveCharacter` and `memoryTasks.ts` uses `overlayPinnedVersion`.
- **Dead / over-abstracted code** `[J]`: None significant; the problem is under-decomposition (a 1,857L closure), not over-abstraction.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage**: **Not measured** (no coverage run in scope).
- **Direct importing tests** (`dossier.dependencies.fanInTests`) `[M]`: 5 files, **5,092L, 135 cases**:
  - `server/src/tests/promptRunner.replies.test.ts` (2,317L, 55 cases)
  - `server/src/tests/memoryTaskHost.test.ts` (1,221L, 28 cases)
  - `server/src/tests/rerollRecovery.test.ts` (733L, 27 cases)
  - `server/src/tests/jobMetadataScope.test.ts` (514L, 16 cases)
  - `server/src/tests/jobScopeCharacters.test.ts` (307L, 9 cases)
- **Indirect integration tests verified via `rg`** `[M]`: 8 additional `promptRunner*.test.ts` suites (executed through `commandRunner.ts` / `testSupport.ts`), adding **7,092L, 145 cases**:
  - `promptRunner.test.ts` (1,915L, 38), `promptRunner.stages.test.ts` (1,879L, 33), `promptRunner.memoryPlacement.test.ts` (1,063L, 11), `promptRunner.dynamicSection.test.ts` (915L, 25), `promptRunner.cacheWarmer.test.ts` (514L, 22), `promptRunner.dynamicSectionScenario.test.ts` (505L, 7), `promptRunner.checkpoints.test.ts` (170L, 6), `promptRunner.inlays.test.ts` (131L, 3).
  - Combined direct + named prompt-runner suites: **280 cases across 12,184L** `[M]`.
- **Untested / thin risky paths to verify before splitting** `[J]`:
  - `finalize` rollback when `flushChatMetadata` throws on a reroll (`L1361–L1368`) combined with `outcomes.at(-1) === "ignored"` (`L1444`).
  - `readReply` `checkpointError` racing with `read.done === true` (`L2992–L2994`) and empty-chunk `__` metadata-only final snapshots (`L2972–L2975`).
  - `viewScreen === "emotion"` skipping `stageTiming.stage4` vs `viewScreen === "imggen"` recording it (`L2818–L2876`).
  - Quiet-stream `responseRejection` retry when `req.model` disappears on retry (`L2067`).
  - `captureAlternatives` skipping extra samples when a plugin `editoutput` hook is registered, and detached `editoutput` running CBS commands on older rows.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. token cost**: **~35,028 tokens** `[E]` (140 KB; exceeds targeted single-read windows of 800L / 46 KB — reading `runner.ts` fully takes 4 `read_file` calls).
- **Why agents over-read it** `[J]`: `runSpeaker` (`L1039–L2895`) lacks modular boundaries; tracing a single concern (e.g., `igp`, `confirmMemoryGap`, `rerollAttempt`, `openDeferredRow`, or `jobChatTokenCounter`) requires scanning closure-mutated locals across hundreds of lines and reconciling invariants across multiple guides (`server-generation.md`, `memory.md`, `structured-memory/writer.md`, `chat-pipeline.md`, `ooc-session.md`, `network-jobs.md`).
- **Owning guide check** (`docs/structure/server-generation.md` via `node util/docsRead.mjs`) `[M]`:
  - `Runtime modules` (`L27`): says `server/src/prompt/runner.ts` runs `runPromptJob`, `runPromptSend` and `createJobMemoryHost` — **incomplete**: omits the other 5 exported memory-host helpers (`jobMemoryTaskBase`, `jobMemoryBlockingReason`, `jobChatTokenCounter`, `acquireJobWriter`, `openJobMemoryRun`), `CHECKPOINT_INTERVAL_MS`, `isLastCharPunctuation`, `trimUntilPunctuation`, and `readReply`.
  - `Prompt job execution` (`L122–L153`), `Streamed and buffered replies` (`L154–L176`), `Reroll in place` (`L177–L198`), `Completion holds` (`L248–L262`): **highly accurate** against current source lines (`writeOwn`, `suggestMessages`, `firstMessageDisabled`, `openDeferredRow`, `checkpointAnswerInfo`, `captureAlternatives`, `rerollAttempt`, `stampCompletionRevision`).
  - **Missing from guide**: Does **not** document the 7-file static value SCC linking `runner.ts`, `assemble.ts`, `memoryTasks.ts`, and `structured/{chapters,rebuild,recordJob,testRun}.ts`.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Structural redesign`** — not to shrink line counts, but to (1) **dissolve the 7-file static value SCC** by moving the 6 job-to-memory adapter helpers out of `runner.ts` (and coordinating with `memoryTasks.ts` moving `MEMORY_TASK_LIMITS` to a leaf), and (2) break `runSpeaker` (`L1039–L2895`, CC=220, Cog=335) into cohesive, single-owner stage modules so parallel changes to streaming, reroll journaling, memory integration, and reply post-processing stop colliding in one 1,857L closure.
- **Extractable Units**:
  1. `server/src/prompt/memory/jobHost.ts` — move `jobMemoryTaskBase`, `jobMemoryBlockingReason`, `createJobMemoryHost`, `chatMessageOverhead`, `jobChatTokenCounter`, `acquireJobWriter`, `openJobMemoryRun` (`L809–L1018`, 210L). Re-export all 6 public functions from `runner.ts` during transition. **Breaks 6 of the 8 prod callers' edges into `runner.ts` and (with `memory/limits.ts`) eliminates the entire 7-file SCC.**
  2. `server/src/prompt/replyStream.ts` — move `CHECKPOINT_INTERVAL_MS`, `replyPunctuation`, `isReplyPunctuation`, `isLastCharPunctuation`, `trimUntilPunctuation` (`L172–L245`) and `readReply` (`L2910–L3024`, 115L). Pure/self-contained streaming + punctuation unit.
  3. `server/src/prompt/runner/alternatives.ts` — extract `captureAlternatives` + isolated detached-scope sample replay (`L2431–L2451`, `L2620–L2678`).
  4. `server/src/prompt/runner/postReply.ts` — extract auto-continue token decision, `igp` follow-up call, `notifyCompletion`, `req.special.emotion`, and `emotion`/`imggen` viewScreen handlers (`L1162–L1191`, `L2680–L2874`) taking explicit immutable inputs + narrow callbacks (`storedReply`, `writeReplyText`, `finalize`, `finalizeWithTimings`).
  5. `server/src/prompt/runner/memoryPrompts.ts` — extract `confirmMemoryTrim` (`L1258–L1315`), `confirmMemoryGap` (`L1324–L1351`), `buildAssemblyMemoryJob` (`L1601–L1724`).
  6. `server/src/prompt/runner/replyLifecycle.ts` — extract `ReplyAttempt` controller encapsulating `generation`, `coverSeq`, `held`, `requests`, `originalReply`, `previousCandidate`, `openDeferredRow`, `checkpointAnswerInfo`, `writeReplyText`, `throwError`, and `finalize` (`L1068–L1452`, `L1469–L1562`, `L2008–L2051`, `L2307–L2338`, `L2411–L2429`).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `finalize`'s flush -> refresh -> rollback/checkpoint/candidate-trim -> `writeOwn` (`rerollAttempt: "rollback"`) -> `stampCompletionRevision` sequence inside **one synchronous function** (`replyLifecycle.ts`) — splitting it risks partial rollback or unstamped completion notifications.
  - Do **NOT** unify the streamed tail (`L2453–L2504`) and buffered tail (`L2505–L2617`) order blindly — their distinct ordering of `sayTTS`, `runCurrentChatFunction`, `runOutputTrigger`, and `runInlayScreen` is documented client-parity behavior (`server-generation.md:154`).
  - Keep `delete scope.rerollHistoryMessageId` (`L1957`) strictly between `assemblePrompt` completion and request triggers/tail.
  - Keep `handOffTranslations` and `handOffMemory` after `flushChatMetadata(job)` and before `runPromptJob` emits `done`.
- **Proposed File & Directory Structure** (matching `server/src/prompt/` conventions, relative `.ts` extensions, erasable TS):
  ```text
  server/src/prompt/
    runner.ts                 # runPromptJob, runPromptSend, runSend, runSpeaker orchestrator + compat re-exports
    replyStream.ts            # CHECKPOINT_INTERVAL_MS, punctuation helpers, readReply
    memory/
      jobHost.ts              # 6 exported job-to-memory adapters + chatMessageOverhead (breaks 7-file SCC)
      limits.ts               # (from memoryTasks.ts PR) MemoryTaskLimits, MEMORY_TASK_LIMITS
    runner/
      memoryPrompts.ts        # confirmMemoryTrim, confirmMemoryGap, AssemblyMemoryJob builder
      replyLifecycle.ts       # ReplyAttempt: reroll/continue begin, writeReplyText, throwError, finalize
      alternatives.ts         # captureAlternatives + detached sample replay
      postReply.ts            # auto-continue check, igp, notifyCompletion, emotion/imggen modes
  ```
- **Dependencies Before vs After**:
  - _Before_: `assemble.ts` -> `memoryTasks.ts` -> `{chapters.ts, rebuild.ts}` -> `runner.ts` <- `recordJob.ts` <- `runner.ts` (**7-file static value SCC**); `runner.ts` has 54 fan-out edges and 1,857L `runSpeaker`.
  - _After_: `memory/jobHost.ts` and `memory/limits.ts` sit strictly below `assemble.ts`, `memoryTasks.ts`, and `structured/*`. `runner.ts` sits cleanly at the top of a **DAG** importing `assemble.ts`, `recordJob.ts`, `replyStream.ts`, `memory/jobHost.ts`, and `runner/*`.
- **Circular Dependency Prevention Strategy**:
  - `memory/jobHost.ts` imports `../triggers.ts` (acyclic), `import type { AssemblyMemoryRun } from "../assemble.ts"`, `../../jobs/*`, `../../llm/*`, and `import type { MemoryHost } from "./host.ts"` — **zero** value edge back to `runner.ts`, `assemble.ts`, `memoryTasks.ts`, or `structured/*`.
  - `runner/*` modules receive `JobScope`/`RunSetup`/`ReplyAttempt` via typed arguments and callbacks; never import `runner.ts` (use `import type` only if needed).
  - Strictly obey Node type-stripping: relative `.ts` specifiers, `import type` for types, no enums/parameter properties/namespaces.
- **Preserving Existing Public APIs**:
  - Keep all 12 exports of `runner.ts` unchanged (re-exporting moved symbols from `memory/jobHost.ts` and `replyStream.ts` until callers migrate, and keeping `PromptSendResult` and `runPromptJob`/`runPromptSend` signatures identical).
- **Phased Extraction Sequence** (small, PR-sized slices):
  1. **PR 1 (Zero behavior change, SCC breaker part A)**: Extract `server/src/prompt/memory/jobHost.ts`; re-export from `runner.ts`; update the 8 `structured/*` & `routes/structuredMemory.ts` imports. (Pair with `memoryTasks.ts` PR extracting `memory/limits.ts` to eliminate the 7-file SCC.)
  2. **PR 2 (Pure leaf)**: Extract `server/src/prompt/replyStream.ts` (`readReply`, punctuation helpers, `CHECKPOINT_INTERVAL_MS`); re-export constants/helpers from `runner.ts`.
  3. **PR 3 (Clean tail sub-stages)**: Extract `runner/alternatives.ts` and `runner/postReply.ts` (keeping `emotion` skipping `stage4` timing verbatim).
  4. **PR 4 (Memory adapter)**: Extract `runner/memoryPrompts.ts`; optionally fold `rawOutput`/`rawText` double computation cleanup.
  5. **PR 5 (Highest-risk core, last)**: Extract `runner/replyLifecycle.ts` encapsulating `finalize` and `rerollAttempt` journal state, leaving `runSpeaker` as a readable ~350–450L linear orchestrator.
- **Tests to Reinforce Beforehand**:
  - Add targeted unit tests for `finalize` rollback when `flushChatMetadata` throws on a reroll and for `outcomes.at(-1) === "ignored"`.
  - Add `readReply` unit test covering `checkpointError` racing with `read.done === true` and `__`-only final chunks.
  - Assert `viewScreen === "emotion"` omits `stageTiming.stage4` while `imggen` records it.
  - Assert `req.model` clearing on quiet-stream rejection retry (`L2064–L2067`).
- **Phase-by-Phase Verification Methods**:
  - Per PR: `pnpm check:changed`, focused vitest (`promptRunner.replies.test.ts`, `promptRunner.test.ts`, `promptRunner.stages.test.ts`, `rerollRecovery.test.ts`, `memoryTaskHost.test.ts`, `jobMetadataScope.test.ts`, `jobScopeCharacters.test.ts`, `promptRunner.checkpoints.test.ts`, `promptRunner.inlays.test.ts`, `promptRunner.memoryPlacement.test.ts`, `promptRunner.dynamicSection.test.ts`, `promptRunner.cacheWarmer.test.ts`), `pnpm test:agent --changed`, `pnpm check:tests`.
  - After PR 1 (+ `memory/limits.ts`): verify SCC removal via dependency/cycle check (`server/src/prompt/runner.ts` and `memoryTasks.ts` no longer in any static value SCC) and `pnpm check:docs` after updating `docs/structure/server-generation.md`.
- **Anticipated Side Effects & Rollback Procedures**:
  - Risk of accidentally reordering `finalize`, `flushChatMetadata`, `delete scope.rerollHistoryMessageId`, or streamed vs buffered tail callbacks. Each PR is independently revertible via `git revert`; re-exports in `runner.ts` keep external callers decoupled from internal moves.
- **Tradeoffs / Drawbacks of Separation**:
  - Adds 5–6 new files under `server/src/prompt/`, increases cross-module type plumbing (`ReplyAttempt` / `PostReplyContext`), and requires jumping across files when tracing a full send end-to-end. Avoid splitting `runSpeaker`'s request dispatch loop further unless it grows again.
- **Expected Agent Efficiency Gains** `[E]`:
  - Editing memory host adapters drops from reading ~35k tokens (`runner.ts`) to ~2.5k tokens (`jobHost.ts`) (**~93% reduction**).
  - Editing `readReply` / punctuation drops to ~1.5k tokens (`replyStream.ts`).
  - Remaining `runner.ts` drops to ~1,000–1,200L (~12k–15k est. tokens), fitting cleanly inside 2 targeted reads `[E]`.

### 11. Scoring Breakdown

| Dimension           | Category                     | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                                                    |
| ------------------- | ---------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | Responsibility entanglement  | 25      | **21** | High       | `[M]`/`[J]` 6+ orthogonal concerns: punctuation/notices, send admission/OOC/input, hand-offs, 6 exported memory adapters, 1,857L `runSpeaker` spanning 6 phases, `readReply` stream engine. |
| Necessity           | Change frequency & growth    | 20      | **19** | High       | `[M]` Extreme churn: 126 commits/90d (+3,027 net), 61 commits/30d (churn 1,603); -1 from 20 because `commits100c=1`.                                                                        |
| Necessity           | Function complexity          | 15      | **15** | High       | `[M]` Severe: `runSpeaker` 1,857L, `maxCyclomatic=220` (>140), `maxCognitive=335` (>250); plus `runSend` (336L, CC=70, Cog=103) and `readReply` (115L, CC=21, Cog=38).                      |
| Necessity           | Dependencies & coupling      | 15      | **12** | High       | `[M]` `fanOut=54` (31–55 band), 7-file static value SCC, `cochangeDistinct90d=682`, 8 of 9 prod callers import only memory helpers.                                                         |
| Necessity           | Agent navigation cost        | 15      | **11** | High       | `[E]`/`[J]` ~35,028 est. tokens, 1,857L closure with 35+ locals, invariants split across 6 guides; `server-generation.md:27` omits 5 exported helpers.                                      |
| Necessity           | File size                    | 10      | **6**  | High       | `[M]` 3,024L (3,000–3,999 band = 6).                                                                                                                                                        |
| **Necessity Total** |                              | **100** | **84** | **High**   | **P0** (`Necessity >= 80`).                                                                                                                                                                 |
| Risk                | Data consistency & loss risk | 25      | **21** | High       | `[M]`/`[J]` Primary generation write path: `rerollAttempt` begin/rollback journal, `scriptstateCheckpoint`, `writeOwn` atomic commits, `discarded` cost transfer, candidate eviction.       |
| Risk                | Shared state & side effects  | 20      | **14** | High       | `[M]` 1 mutable WeakMap (`candidateNotices`), 35+ mutable closure locals, 3 s `setInterval`, LLM/MCP/worker/push/callback I/O, 6 `console.*` calls.                                         |
| Risk                | Lack of tests                | 20      | **5**  | High       | `[M]` Strong direct (135 cases, 5,092L) + indirect `promptRunner*.test.ts` (145 cases, 7,092L) = 280 cases; minor edge gaps. Runtime coverage not measured.                                 |
| Risk                | Async & order dependencies   | 15      | **12** | High       | `[M]` 19 async / 36 awaits, concurrent checkpoint timer, abort-grace flush, late-grant lease release, `coverSeq` fencing, distinct streamed/buffered tail order.                            |
| Risk                | Impact on external APIs      | 10      | **8**  | High       | `[M]` Wire events, `GenerationPreviewResult`, `CompletionNotification`, persisted `Message` fields (`candidates`, `scriptstateCheckpoint`, `discarded`), 9 prod callers.                    |
| Risk                | Circular dependency risk     | 10      | **7**  | High       | `[M]` Embedded in 7-file static value SCC; naive split without extracting `memory/jobHost.ts` preserves the cycle.                                                                          |
| **Risk Total**      |                              | **100** | **67** | **High**   | Manageable with test reinforcement + phased PRs.                                                                                                                                            |
