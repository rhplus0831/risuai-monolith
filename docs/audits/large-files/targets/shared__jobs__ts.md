## `shared/jobs.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Keep as is`
- **Priority**: `P4`
- **Necessity**: **34 / 100** | **Risk**: **25 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                                                          | Value                                        | Evidence                   |
| --------------------------------------------------------------- | -------------------------------------------- | -------------------------- |
| Total lines                                                     | 1,021 (code: 468 / comment: 464 / blank: 89) | `[M]` dossier JSON         |
| Bytes / Est. tokens (`bytes/4`)                                 | 50,630 B / ~12,658 tokens                    | `[M]` bytes / `[E]` tokens |
| Named / callable functions                                      | 0 / 0                                        | `[M]` dossier JSON         |
| Largest function / max cyclomatic / max cognitive / max nesting | None (0 / 0 / 0 / 0)                         | `[M]` dossier JSON         |
| Imports (total: value / type-only)                              | 8 (0 value / 8 type-only)                    | `[M]` dossier JSON         |
| Exports (value / type)                                          | 21 / 69                                      | `[M]` dossier JSON         |
| Fan-in (prod / prod value / test)                               | 68 / 21 / 93 (75,720L, 1,553 cases)          | `[M]` dossier JSON         |
| Module mutable bindings / runes                                 | 0 / 0                                        | `[M]` dossier JSON         |
| Async functions / `await`                                       | 0 / 0                                        | `[M]` dossier JSON         |
| Repeated 8-line windows                                         | 0                                            | `[M]` dossier JSON         |
| Static value SCC / Type-only SCC                                | None / 29-file `inAnyEdgeSCC`                | `[M]` dossier JSON         |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                   | Line range(s)             | Key symbols                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Approx. lines | Evidence |
| ------------------------------------------------------------------------------------------------ | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------- |
| Header protocol docs, generation admission, commands, hooks & HTTP control bodies                | `shared/jobs.ts:11-286`   | `GenerationKind`, `GENERATION_KINDS`, `GenerationContext`, `MAX_COMPLETION_HOLD_MS`, `GenerationClientEnv`, `MAX_*` caps, `GenerationCommand`, `ScriptHookMode`, `GenerationHooks`, `NO_GENERATION_HOOKS`, `GenerationCreateBody`, `GenerationCreated`, `GenerationCancelBody`, `GenerationCancelled`, `GenerationCurrent`, `GenerationStopBody`, `GenerationHandoffBody`, `GenerationTakeover*`, `GENERATION_ERROR_*`, `GENERATION_STAGES`, `GENERATION_ID_PATTERN` | 276L          | `[M]`    |
| Job stream, chat hydration/patch/window, resync & terminal event shapes                          | `shared/jobs.ts:288-511`  | `GenerationAcceptedEvent`, `GenerationChunkEvent`, `StreamingMessage`, `GenerationResourceEvent`, `GenerationChatPatchEvent`, `GenerationChatWindowEvent`, `ChatResyncRequest`, `ReplyResyncRequest`, `GenerationPong`, `GenerationPreviewResult`, `MemoryRecordResult`, `GenerationTerminalEvent`, `SkippedHook`                                                                                                                                                    | 224L          | `[M]`    |
| Job channel notices, questions & choice constants                                                | `shared/jobs.ts:513-607`  | `GenerationNotice`, `MemoryChatRef`, `MemoryBlockingReason`, `MemoryProgress`, `GenerationQuestion`, `MemoryTrimChoice`/`MEMORY_TRIM_CHOICES`, `MemoryGapChoice`/`MEMORY_GAP_CHOICES`                                                                                                                                                                                                                                                                                | 95L           | `[M]`    |
| Background memory task handoff & service interface                                               | `shared/jobs.ts:609-772`  | `MemoryEntrySource`, `MemoryTokenPolicy`, `MemoryTaskBase`, `MemoryTaskInput`, `StructuredMemoryTaskInput`, `AnyMemoryTaskInput`, `MemoryTaskState`, `MemoryTaskStatus`, `SummaryWriterLease`, `JobMemoryTaskStatus`, `MemoryTaskRecordAnswer`, `MemoryTaskService`                                                                                                                                                                                                  | 164L          | `[M]`    |
| Owner-tab callback payloads, barriers, answers, top-level `GenerationEvent` union & hidden kinds | `shared/jobs.ts:774-1021` | `TAB_MCP_IDENTIFIERS`, `CallbackName`, `ImageOrientation`, `MAX_LUA_INLAY_NAME_LENGTH`, `CallbackPayloads`, `CallbackTargets`, `HydrationReceipt`, `GenerationQuestionEvent`, `GenerationCallbackEvent`, `GenerationChannelEvent`, `Question*`, `Callback*`, `CANCELLED_CALLBACK_DRAIN_MS`, `ChannelDrainedBody`, `ChannelChunk`, `MAX_PROVIDER_TEXT_CHARS`, `ChannelAnswer`, `GenerationEvent`, `GenerationStatus`, `HIDDEN_HYDRATION_KINDS`                        | 248L          | `[M]`    |

Cohesion assessment `[J]`: Textbook wire-contract file — 45% of its length is inline protocol documentation (`464` comment lines vs `468` code lines), with 0 functions. All four protocol bands (admission/control, stream/hydration, job channel notices/questions/callbacks, memory task handoff) share `epoch`, `jobId`, `chatRevision`, `MemoryChatRef`, and `GenerationTerminalEvent`.

### 3. Internal Call Structure & External Dependencies

- **Internal calls** `[M]`: None (0 functions).
- **Fan-out (8 imports, all `import type`)** `[M]`: Relative `.ts` type-only imports (`STRUCTURE.md` T2): `shared/rerollCandidates.ts`, `shared/contextReport.ts`, `shared/database.ts`, `shared/llm.ts`, `shared/naiImageOptions.ts`, `shared/openai.ts`, `shared/resources.ts`, `shared/structuredMemory.ts`. Zero runtime dependencies, zero external deps.
- **Fan-in (68 prod, 21 prod value)** `[M]`: Shared by server (`server/src/jobs/*`, `server/src/routes/{generations,ooc,remoteCommands}.ts`, `server/src/prompt/*`, `server/src/data/{resourceStore,generationReceipts}.ts`, `server/src/mcp/*`, `server/src/diagnostics/log.ts`, `server/src/lua/bindings.ts`, `server/src/translation/runner.ts`), `shared/` (`diagnostics.ts`, `events.ts`, `naiImageOptions.ts`, `requestHistory.ts`, `resources.ts`, `transform.ts`), and client (`src/ts/network/{generationJobs,jobChannel,channelCallSource}.ts`, `src/ts/process/*`, `src/ts/storage/{chatStore,resourceSync}.svelte.ts`, `src/lib/ChatScreens/DefaultChatScreen.svelte`, etc.).
- **SCC membership** `[M]`: Zero value SCCs (`inValueStaticSCC: []`, `inValueAllSCC: []`). Participates in the 29-file type-only `inAnyEdgeSCC` (imports types from `shared/database.ts:3` and `shared/contextReport.ts:2`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- Zero module-level mutable bindings, zero Svelte runes, zero I/O, zero DOM/timer/fs/fetch calls (`[M]` dossier & full source read).
- **Security-relevant constant** `[M]`: `HIDDEN_HYDRATION_KINDS` (`shared/jobs.ts:1021`: `["llmSecrets", "secrets", "authRefreshes"]`) is imported and enforced by `server/src/jobs/generationJobs.ts:2228`, `server/src/data/resourceStore.ts:5453,5519`, and `src/ts/storage/resourceSync.svelte.ts:6822` to keep credentials off job hydration and feed payloads.
- Minor immutability nit `[M]`: `NO_GENERATION_HOOKS` (`shared/jobs.ts:176-183`) is not `Object.freeze`d or deeply `readonly` (only typed as `GenerationHooks`), so a buggy consumer mutating `.scripts.push(...)` or `.providers.push(...)` would pollute the shared default. Same for the `readonly string[]` typing of `TAB_MCP_IDENTIFIERS` (`:778`) and `HIDDEN_HYDRATION_KINDS` (`:1021`) — readonly at compile time, not frozen at runtime.

### 5. Async Processing, Execution Order & Data Consistency

- Completely synchronous at module level (`asyncFnCount: 0`, `awaitCount: 0`) `[M]`.
- Documents critical runtime async/ordering invariants implemented by `server/src/jobs/{generationJobs,channel}.ts` and `src/ts/network/{generationJobs,jobChannel}.ts`:
  - `rows=streamed` checkpoint agreement (`:358-371`).
  - `meta=fields` vs `meta` mutual exclusion (`:372-373`).
  - `chatView=tail` window contract (`:387-410`).
  - Cancelled-callback lane drain (`CANCELLED_CALLBACK_DRAIN_MS = 60_000`, `:956`).
  - `chunks: "append"` sequenced provider streaming (`:811-816`, `:970-972`).
  - `skipped` vs `missed` `chatOutput` replay safety (`:462-473`).

### 6. Git Change Frequency, Churn & Co-Changed Files

- `[M]` Dossier git stats (baseline `433a985e0`):
  - **30d**: 21 commits (`+107 / -65`, net `+42`, churn `172`)
  - **90d**: 81 commits (`+1,255 / -234`, net `+1,021`, churn `1,489`)
  - **100c**: 0 commits
  - **Last commit**: `2026-12-16T21:58:36+09:00` (`149e7aee1`)
  - **Distinct co-changed files (90d)**: `454`
- **Top co-changes (90d)** `[M]`: `server/src/jobs/generationJobs.ts` (35), `server/src/routes/generations.ts` (29), `docs/structure/self-host-server.md` (27), `server/src/prompt/runner.ts` (26), `src/ts/network/jobChannel.ts` (24), `src/lang/en.ts` (24), `server/src/tests/generations.test.ts` (23), `docs/structure/chat-pipeline.md` (22), `src/ts/network/generationJobs.ts` (22), `docs/structure/server-generation.md` (21), `server/src/jobs/commandRunner.ts` (20), `server/src/lua/bindings.ts` (20).
- Interpretation `[J]`: Active churn reflects evolving the shared client-server job contract (Structured Memory commands, chat windows, handoff, completion holds), NOT code bloat. Notice recent 30d net growth is only `+42` lines — it has largely stabilized.

### 7. Duplication, Dead Code & Over-Abstraction

- **Repeated 8-line windows**: 0 `[M]`.
- **Unreferenced private top-level declarations**: 0 `[M]` (`GenerationCreateBase` at `:185` is used by `GenerationCreateBody` at `:198-199`).
- **Legacy compatibility member retained by contract**: `GenerationKind` keeps `"group"` (`:26`, `:32`) with comment noting the create route refuses it `[M]`.
- **Over-abstraction**: None; zero wrapper functions or trivial pass-throughs.

### 8. Test Coverage & Regression Risks

- Runtime line/branch coverage not measured (no coverage run in scope).
- **Direct test file**: None (no `shared/jobs.test.ts`; confirmed via `rg --files shared/ | rg "job"`), which is appropriate for a 0-function contract file `[M]`.
- **Indirect runtime coverage** `[M]`: 93 importing test files (75,720L, 1,553 cases), including:
  - `server/src/tests/changeFeed.patches.test.ts:4,38` and `server/src/tests/generationJobs.events.test.ts:7,981` asserting `HIDDEN_HYDRATION_KINDS`.
  - `server/src/tests/generations.test.ts` (1,839L, 40 cases), `server/src/tests/generationJobs.test.ts` (1,286L, 26 cases), `server/src/tests/generationJobs.handoffs.test.ts` (1,445L, 36 cases).
  - `server/src/tests/promptRunner{,.replies,.stages}.test.ts`, `server/src/tests/memoryJobs.{tasks,structured}.test.ts`, `server/src/tests/mcp.jobTools.test.ts`, `server/src/tests/mcpInternal.test.ts`, `src/ts/network/{jobChannelBarrier,generationJobs.transport}.test.ts`, `src/ts/process/serverCommands.{send,recovery}.test.ts`.
- **Minor gap** `[J]`: No test asserts `Object.isFrozen(NO_GENERATION_HOOKS)` or `HIDDEN_HYDRATION_KINDS` runtime immutability because they are not frozen; runtime guards rely on TS types and server/client discipline.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- Est. token size: ~12,658 tokens (`[E]`, `50,630 / 4`) — below 15k tokens, readable in one call, with clear section-comment dividers (`// ----`) separating wire events (`:1-511`), job channel (`:513-607`), memory tasks (`:609-772`), and callbacks/transport (`:774-1021`).
- **Owning guides check** `[M]`:
  - `docs/structure/server-generation.md#files` accurately links `shared/jobs.ts` as the wire contract for `generationJobs.ts`, `channel.ts`, `generations.ts`, and `/api/generations/:id/ws`.
  - `docs/structure/network-jobs.md#files` accurately covers `generationJobs.ts` and `jobChannel.ts` consumers.
  - `docs/structure/job-hydration.md#files` (`:10-18`) lists `GenerationChatPatchEvent`, `ChatResyncRequest`, `ReplyResyncRequest`, and `HydrationReceipt`, and line `32-33` describes `chatWindow` events (`chatView=tail`), though it does not name the exact type `GenerationChatWindowEvent` in `## Files` — tiny doc omission, not misleading.
  - Note: `docs/structure/structured-memory/{read,rebuild,threads,writer}.md` also link into `shared/jobs.ts` accurately for `GenerationPreviewResult`, `GenerationCommand`, and `StructuredMemoryTaskInput`.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Keep as is`**. Splitting a 468-code-line, 0-function, 12.6k-token wire protocol contract imported by 68 prod files and 93 test files adds cross-file hops for zero complexity reduction (`[J]`). Keeping the entire server↔tab job protocol in one well-commented file makes parity checks (`server/src/jobs/*` vs `src/ts/network/*` vs `shared/jobs.ts`) atomic in code review and agent reads.
- **Extractable Units**: None recommended. (Optional tiny hardening only if desired: wrap `NO_GENERATION_HOOKS`, `HIDDEN_HYDRATION_KINDS`, `TAB_MCP_IDENTIFIERS`, and other `readonly` constant arrays in `Object.freeze(...)` — single-line edits, no extraction.)
- **Parts That Must NOT Be Separated (& Why)**:
  - `GenerationEvent`, `GenerationChatPatchEvent`, `GenerationChatWindowEvent`, `HydrationReceipt`, `GenerationCallbackEvent`, and `GenerationTerminalEvent` form one WebSocket state machine contract; separating them breaks the ability to verify frame compatibility in one read.
  - `HIDDEN_HYDRATION_KINDS` belongs directly alongside `GenerationResourceEvent` and `HydrationReceipt` so secret-exclusion rules stay visible next to the hydration wire types.
- **Proposed File & Directory Structure**: Unchanged (`shared/jobs.ts`).
- **Dependencies Before vs After**: Unchanged (8 type-only relative `.ts` imports, 0 value imports).
- **Circular Dependency Prevention Strategy**: Keep all imports inside `shared/jobs.ts` strictly `import type` (`STRUCTURE.md` T2).
- **Preserving Existing Public APIs**: All 21 value exports and 69 type exports remain at `shared/jobs.ts`.
- **Phased Extraction Sequence**: None.
- **Tests to Reinforce Beforehand**: None required for `Keep as is`. (If freezing `NO_GENERATION_HOOKS` or `HIDDEN_HYDRATION_KINDS`, no new suite needed beyond existing `generationJobs.events.test.ts` + `changeFeed.patches.test.ts`.)
- **Phase-by-Phase Verification Methods**: N/A (`Keep as is`). For doc tweak naming `GenerationChatWindowEvent` in `job-hydration.md`: `pnpm check:docs` + Prettier.
- **Anticipated Side Effects & Rollback Procedures**: None.
- **Tradeoffs / Drawbacks of Separation**: Splitting into e.g. `shared/jobs/{commands,events,memory,callbacks}.ts` would touch 68 prod + 93 test files (or maintain a barrel) and force agents investigating socket hydration/callback bugs to open 3–4 files instead of 1, increasing total navigation latency while saving minimal context per targeted search.
- **Expected Agent Efficiency Gains**: `0` tokens (already < 15k tokens `[E]`).

### 11. Scoring Breakdown

| Dimension           | Category                        | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                                         |
| ------------------- | ------------------------------- | ------- | ------ | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | 1. Responsibility entanglement  | 25      | 5      | High       | `[J]` 4 closely coupled wire sub-sections sharing one job/epoch/revision/channel contract (5–9 band, low end).                                                                   |
| Necessity           | 2. Change frequency & growth    | 20      | 13     | High       | `[M]` `commits90d=81` (12–15 High), `commits30d=21`, `net90d=+1,021`, `net30d=+42` (stabilizing).                                                                                |
| Necessity           | 3. Function complexity          | 15      | 0      | High       | `[M]` 0 functions, 0 branching.                                                                                                                                                  |
| Necessity           | 4. Dependencies & coupling      | 15      | 11     | High       | `[M]` `fanInProd=68` (61–110 Very high), `fanInProdValue=21`, `cochangeDistinct90d=454`, 0 value SCC.                                                                            |
| Necessity           | 5. Agent navigation cost        | 15      | 3      | High       | `[E]`/`[J]` ~12,658 est. tokens (< 15k Low band), 464 comment lines, clear dividers, accurate owning guides.                                                                     |
| Necessity           | 6. File size                    | 10      | 2      | High       | `[M]` 1,021 lines (1,000–1,499 band).                                                                                                                                            |
| **Necessity Total** |                                 | **100** | **34** | **High**   | `5 + 13 + 0 + 11 + 3 + 2 = 34`.                                                                                                                                                  |
| Risk                | 1. Data consistency & loss risk | 25      | 11     | High       | `[J]` Wire-only types (no DB writes directly), but `GenerationChatPatchEvent`, `HydrationReceipt`, and `HIDDEN_HYDRATION_KINDS` guard sync consistency and credential exclusion. |
| Risk                | 2. Shared state & side effects  | 20      | 0      | High       | `[M]` 0 mutable bindings, 0 runes, 0 I/O or DOM calls.                                                                                                                           |
| Risk                | 3. Lack of tests                | 20      | 4      | High       | `[M]` 0 executable functions; 93 importing tests (1,553 cases) cover wire consumers and `HIDDEN_HYDRATION_KINDS`.                                                                |
| Risk                | 4. Async & order dependencies   | 15      | 0      | High       | `[M]` 0 async/await (documents async protocol invariants only).                                                                                                                  |
| Risk                | 5. External API impact          | 10      | 8      | High       | `[M]` `fanInProd=68`, HTTP/WebSocket generation routes, headless/remote host protocol (41–100 band).                                                                             |
| Risk                | 6. Circular dependency risk     | 10      | 2      | High       | `[M]` Zero value SCC; 29-file type-only `inAnyEdgeSCC` (`import type` only).                                                                                                     |
| **Risk Total**      |                                 | **100** | **25** | **High**   | `11 + 0 + 4 + 0 + 8 + 2 = 25`.                                                                                                                                                   |
