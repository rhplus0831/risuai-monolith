## `server/src/llm/requests.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P3`
- **Necessity**: **55 / 100** | **Risk**: **53 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                            | Value                                                                                                                                                  | Tag           |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| Total lines                       | 2,042 (code: 1,929, comments: 91, blank: 22)                                                                                                           | `[M]`         |
| Bytes / Est. tokens               | 96,547 bytes / ~24,137 tokens (`bytes / 4`)                                                                                                            | `[M]` / `[E]` |
| Named / all callables             | 115 named / 153 all                                                                                                                                    | `[M]`         |
| Max function (wrapper)            | `createLlmRequests` — 1,502 lines (`486-1987`)                                                                                                         | `[M]`         |
| Largest inner functions           | `start` (571L, `1345-1915`), `runInJob` (446L, `863-1308`), `track` (164L, `536-699`), `buildContext` (118L, `737-854`), `deliver` (~87L, `1805-1891`) | `[M]`         |
| Functions >50 / >100 / >200 lines | 10 / 7 / 3 (avg 36.6L, p90 39L)                                                                                                                        | `[M]`         |
| Max cyclomatic complexity         | 32 (`deliver`, line `1805`); avg 3.25, sum 374                                                                                                         | `[M]`         |
| Max cognitive complexity          | 50 (`deliver`, line `1805`)                                                                                                                            | `[M]`         |
| Max nesting depth                 | 4                                                                                                                                                      | `[M]`         |
| Imports (value / type)            | 31 (24 value / 7 type); 30 unique module targets (23 value / 7 type)                                                                                   | `[M]`         |
| Exports (value / type)            | 6 (6 value / 10 type)                                                                                                                                  | `[M]`         |
| Fan-in (prod / test)              | 11 prod (4 value / 7 type) / 12 direct test files (13,729L, 311 cases)                                                                                 | `[M]`         |
| Module mutable bindings           | 0 module-level + 6 factory-closure mutable bindings (`488-493`)                                                                                        | `[M]`         |
| Async / await                     | 23 `async` functions / 17 `await` expressions                                                                                                          | `[M]`         |
| Timers / try-catch / console      | 4 timer sites / 22 `try-catch` / 4 `console` (`error` `370, 545, 1659`; `warn` `579`)                                                                  | `[M]`         |
| Internal 8-line duplicates        | 0 repeated windows                                                                                                                                     | `[M]`         |
| Unreferenced private top-level    | 0                                                                                                                                                      | `[M]`         |

_External package imports_: `node:crypto` `[M]`. Baseline commit `433a985e0d7ed342f3b24d31fbf9d1e139870ec7`.

### 2. Responsibilities & Code Locations

| Responsibility                                                               | Line range(s)       | Key symbols / functions                                                                                                                                                                                                                                                                                                                                         | ~Lines | Tag   |
| ---------------------------------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ----- |
| Constants, public types & error classes                                      | `79-259`, `417-467` | `MAX_REQUESTS_PER_CLIENT`, `MAX_QUEUED_EVENT_BYTES`, `IDLE_COMMENT_MS`, `DISPOSE_WAIT_MS`, `ParentCallback`, `RequestBegin`, `RequestEndStatus`, `RequestModel`, `RequestObserver`, `LlmRequestsOptions`, `StartResult`, `AnswerResult`, `JobRequestError`, `CallbackFailedError`, `FatalRequestError`, `endStatus`, `retryableProviderError`, `JobRequestSpec` | 232    | `[M]` |
| `strongBan` LRU tokenizer cache                                              | `262-316`           | `createStrongBan`                                                                                                                                                                                                                                                                                                                                               | 55     | `[M]` |
| Channel `bodyIntercepter` bridge & credential redaction helpers (`P2`/`S4`)  | `325-410`           | `channelIntercept`, `redactLogEntry`, `redactResponse`                                                                                                                                                                                                                                                                                                          | 86     | `[M]` |
| Factory state & request-history observer / cost / usage tracker              | `486-709`           | `createLlmRequests`, `requests`, `draining`, `strongBan`, `openRouterModels`, `accepting`, `paused`, `track`, `countOf`                                                                                                                                                                                                                                         | 224    | `[M]` |
| Shared `RequestContext` & `createTransport` wiring                           | `711-854`           | `ContextParts`, `buildContext` (wires `redactHeaderText`, `redactor.trimPartial`, `vertexAccessToken`, `registerClaudeObserver`)                                                                                                                                                                                                                                | 144    | `[M]` |
| In-process job request runner + `pluginProvider` pull-stream bridge          | `863-1308`          | `runInJob`, `pluginProvider` callback (`991-1143`), `failed`/`failedAndFinalized`, job stream relay                                                                                                                                                                                                                                                             | 446    | `[M]` |
| Tab SSE admission, binding check, callback registry, budgets & delta emitter | `1316-1915`         | `chatRequestBinding`, `start`, `emit`, `project`, `emitRedacted`, `finalize`, `charge`, `callback`, `run`, `deliver` (`1805-1891`)                                                                                                                                                                                                                              | 600    | `[M]` |
| Callback answering, lifecycle & returned API                                 | `1917-1990`         | `answer`, `abortAll`, `pause`, `resume`, `beginShutdown`, `dispose`, `liveCount`, `LlmRequests`                                                                                                                                                                                                                                                                 | 74     | `[M]` |
| Tool-call marker codec & dynamic model helper                                | `1992-2042`         | `errorText`, `PROVIDER_CALLBACK_TIMEOUT_MS`, `decodeToolCall`, `storableToolCall`, `dynamicModelFor`                                                                                                                                                                                                                                                            | 51     | `[M]` |

_Note on sibling role overlap (`requests.ts` vs `request.ts`)_: Plural `server/src/llm/requests.ts` is the **runtime registry, admission, SSE transport, redaction, callback, and observability layer** wrapping singular `server/src/llm/request.ts` (resolution, reformatting, provider adapters). Roles do **not** overlap functionally, but singular/plural naming is an obvious navigation hazard `[J]`.

### 3. Internal Call Structure & External Dependencies

- **Internal calls** `[M]`: `createLlmRequests` uses all 12 top-level helpers (`JobRequestError`, `CallbackFailedError`, `FatalRequestError`, `endStatus`, `retryableProviderError`, `createStrongBan`, `channelIntercept`, `redactLogEntry`, `redactResponse`, `errorText`, `decodeToolCall`, `storableToolCall`). Both `runInJob` (`863`) and `start` (`1345`) share `track`, `buildContext`, `createRedactor`, `collectSecrets`, `loadAuxiliarySecrets`, and `requestChatDataMain`.
- **Key fan-out (30 modules; 23 value / 7 type)** `[M]`:
  - _Value_: `node:crypto`, `server/src/jobs/{channel,chatBinding,generationJobs}.ts` (`markFailure`!), `server/src/llm/{messages,openrouter,outer,providerCode,redact,request,settings,shared,toolSchemas,transport}.ts`, `server/src/lua/runEnded.ts`, `server/src/prompt/tokens.ts`, `shared/{chatValidation,jobs}.ts`, `shared/llm/{models,pricing,request,usage,validate}.ts`, `shared/tokenizerChoice.ts`.
  - _Type-only_: `server/src/data/{kinds,resourceStore}.ts`, `server/src/llm/{claudeObserver,context,vertexToken}.ts`, `shared/{chatBinding,llm}.ts`.
  - Note: `requests.ts` imports `markFailure` as a value from `server/src/jobs/generationJobs.ts`, creating a runtime dependency on the 4,023L job registry file solely for one error-tagging helper `[M]`.
- **Key fan-in (`fanInProd=11`: 4 value / 7 type)** `[M]`:
  - _Value (4)_: `server/src/app.ts`, `server/src/prompt/runner.ts` (`JobRequestError`), `server/src/tests/fixtures/memory/structured/{cacheReplay,harness}.ts`.
  - _Type-only (7)_: `server/src/jobs/runSetup.ts`, `server/src/llm/historyObserver.ts`, `server/src/lua/bindings.ts`, `server/src/prompt/memory/memoryTaskHost.ts`, `server/src/routes/{llm,ooc}.ts`, `server/src/translation/runner.ts`.
- **SCC membership** `[M]`:
  - `inValueStaticSCC`: **empty** (`[]`).
  - `inValueAllSCC`: **empty** (`[]`).
  - `inAnyEdgeSCC`: 44-file cycle including `generationJobs.ts`, `runSetup.ts`, `lua/bindings.ts`, `prompt/runner.ts`, `translation/runner.ts`, etc. (type-only edges break it at runtime).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable state**: 0 `[M]`.
- **Factory closure state (6 bindings)** `[M]`: `requests` (`Map<string, LiveRequest>`, `488`), `draining` (`Set<Promise<void>>`, `489`), `strongBan` (LRU cache up to `STRONG_BAN_CACHE_SIZE = 500` + last tokenizer punctuation set, `490`), `openRouterModels` (`491`), `accepting` (`492`), `paused` (`493`).
- **Side effects**: `AbortController` fan-out, 4 timer sites (`idleTimer`, `pending.timer`, `dispose` wait timer), SSE byte streams with backpressure (`MAX_QUEUED_EVENT_BYTES = 64 MiB`), `options.observer` callbacks, `options.claudeObserver.register/reset/dispose`, `options.vertexTokens.get/clear`, and 4 `console.error`/`warn` calls (all redacted or static) `[M]`.
- **Credential redaction & `P2`/`S4` enforcement**: Strong, multi-layered boundary!
  - Collects both `collectSecrets(db)` and `loadAuxiliarySecrets(store, kinds)` in both `runInJob` (`914-917`) and `start` (`1641-1644`), and dynamically calls `p.redactor().add(token)` on Vertex token acquisition (`833-837`) `[M]`.
  - Refuses (does **not** silently rewrite) protocol payloads carrying secrets via `redactor.carries(...)` in 5 sites: `channelIntercept` (`346`), `runInJob` `tools.encode` (`965`), `runInJob` `pluginProvider` (`1007`), `start` `callback` (`1597`), `start` `tools.encode` (`1721`), plus omits `modelId` in `buildContext` `describe` (`789-793`) `[M]`.
  - Redacts `log` headers (`redactHeaderText`), `log`/`exchange` bodies/URLs (`redactLogEntry`), cut stream responses (`redactor.trimPartial`, `770, 779`), notices, errors, observer prompts, and `fail`/`previewBody` results (`1228, 1817`) `[M]`.
  - **Minor gaps worth noting**:
    1. `previewBody` results (`1228, 1817`) pass through `redactor.text()` (value-based), NOT `redactHeaderText()`, so an unrecognized arbitrary header value placed in `additionalParams` is not pattern-masked like `log`/`record` headers are `[M]`.
    2. `RequestTargetGoneError` (`1628-1635`) calls `emit(...)` instead of `emitRedacted(...)` — currently harmless because `loadRequestDb` failed before secrets were collected (`redactor` is empty) `[M]`.

### 5. Async Processing, Execution Order & Data Consistency

- **Idempotent finalization & capture-flush ordering**:
  - `track().finish()` (`662-696`) flushes all pending stream `captures` _before_ reading `providerCode()` and reporting `o.finish(...)` so streamed error codes and trailing captures land in order `[M]`.
  - Both `runInJob` (`897-913`) and `start` (`1500-1540`) guard `finalize()` with `finalized` boolean, clear timers/listeners/parent watches, reject pending callbacks, remove from `requests`, and abort upstream controllers `[M]`.
- **`pluginProvider` single-slot latest-overwrite stream (`991-1143`)**: Keeps `highWaterMark: 0` and overwrites `latest` when cumulative chunks arrive faster than the consumer pulls (no unbounded backlog). Handles `MAX_PROVIDER_TEXT_CHARS` check, `refused/unregistered`, `failed/hook`, and `aborted` without dropping final cumulative text `[M]`.
- **Multi-party abort / Lua withdrawal fencing**: `endWith` (`930-940`) checks `spec.signal.reason instanceof LuaRunEndedError` so a completed Lua handler cancelling its own pending request does _not_ kill the parent job serving the next handler `[M]`.
- **Standalone tool/generation budget fencing**: `start` (`1549-1567`) enforces `MAX_STANDALONE_TOOL_CALLS = 64` and `MAX_STANDALONE_GENERATION_POSTS = 65` across retries and tool loops; `cleanup: true` requests (Horde `DELETE`) bypass budget checks (`1742`) `[M]`.
- **`claudeObserver` withdrawal guard (`840-852`)**: Skips registration if aborted or `options.store.withdrawals() !== p.loaded.withdrawals` `[M]`.
- **Callback deadline race check**: `answer()` (`1917-1941`) re-checks `now() >= pending.deadline` even if the timer hasn't fired yet, aborting with `FatalRequestError` and returning `"ignored"` `[M]`.
- **Maintenance / shutdown drain**: `pause()`/`beginShutdown()` abort all live requests and clear caches (`openRouterModels`, `vertexTokens`, `claudeObserver`); `dispose()` waits up to `DISPOSE_WAIT_MS` (5,000 ms) for `draining` `[M]`.
- **Delta patch emitter (`deliver`, `1805-1891`)**: Computes `set`/`append`/`remove` patches against `previous` snapshot, suppresses no-op re-enqueues, and emits legacy `chunkText` for raw string streams (`OobaLegacy`) `[M]`.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **30d**: 31 commits, +516 / -211 (net +305, churn 727) `[M]` (highest 30d commit count of the 4 audited files!).
- **90d**: 54 commits, +2,535 / -493 (net +2,042, churn 3,028) `[M]`.
- **100c**: 0 commits `[M]`.
- **Last commit**: `d7b3e94f4` (2026-12-25T12:46:54+09:00) `[M]`.
- **Distinct co-changed files (90d)**: 355 `[M]`.
- **Top co-changes (90d)** `[M]`: `docs/structure/llm-requests.md` (25), `server/src/tests/llmRequests.test.ts` (23), `server/src/llm/request.ts` (14), `server/src/lua/bindings.ts` (13), `server/src/prompt/runner.ts` (11), `docs/structure/self-host-server.md` (11), `server/src/app.ts` (10), `server/src/llm/context.ts` (10), `server/src/llm/settings.ts` (9), `server/src/tests/llmRequests.jobs.test.ts` (8), `src/lang/en.ts` (8), `shared/jobs.ts` (8).
- **Conflict signal**: Recent commits (`d7b3e94f4`, `3a926a46c`, `94fb9e701`, `104e4ecee`, `e4ad417bf`, `e796cc98d`, `915a0f156`, `5c1cf4ff2`) repeatedly touch `track()` (pricing/usage), `storableToolCall()`, `registerClaudeObserver`, and `runInJob`/`start` fallback handling — extracting `requestTracker.ts` and `toolRecords.ts` isolates the highest-churn seams `[J]`.

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal 8-line duplicates**: 0 `[M]`.
- **Unreferenced private top-level declarations**: 0 `[M]`.
- **Cross-file duplication**:
  - `PROVIDER_CALLBACK_TIMEOUT_MS = 30 * 60_000` (`2000`) duplicates `JOB_MAX_DURATION_MS = 30 * 60_000` from `server/src/jobs/generationJobs.ts:122` (its comment literally references `JOB_MAX_DURATION_MS`) `[M]`.
  - `errorText(error)` (`1992-1997`) duplicates helpers in `chatHistoryStore.ts:517`, `chatHistoryLoss.ts:42`, `chatHistoryPass.ts:93`, `mcp/jobTools.ts:83`, and `prompt/embeddings.ts:239` `[M]`.
- **Over-abstraction check**: None; `buildContext` (`737-854`) properly unifies `start` and `runInJob`, though the nested closures inside `start` (571L) and `runInJob` (446L) hide substantial branching from shallow AST complexity counts `[J]`.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage**: Runtime line/branch coverage not measured.
- **Direct importing tests (dossier)**: 12 files, 13,729 total lines, 311 cases `[M]`:
  - `llmRequests.jobs.test.ts` (2,245L, dossier: 52; `rg -c` `it|test`: 45) `[M]`
  - `llmRequests.test.ts` (1,985L, dossier: 58; `rg -c`: 48) `[M]`
  - `requestCapture.test.ts` (1,637L, dossier: 39; `rg -c`: 35, type-only) `[M]`
  - `mcpInternal.test.ts` (1,490L, 42, type-only), `llmLegacyFormats.test.ts` (1,401L, dossier: 33; `rg -c`: 22), `memoryTaskHost.test.ts` (1,221L, 28), `luaBindingsFences.test.ts` (1,172L, 34, type-only), `memoryTasksHarness.ts` (830L, 1), `chapters.test.ts` (626L, 17, type-only), `jobRequestModelPreflight.test.ts` (501L, 7), `llmRequestsHarness.ts` (363L), `translateHarness.ts` (258L) `[M]`.
- **Indirect suites verified with `rg`**: `llmRoutes.test.ts` (14), `oocRoute.test.ts`, `requestHistoryRoutes.test.ts`, `llmRequests.claude.test.ts` (4), `llmSecrets.test.ts` (14) `[M]`.
- **Regression risks / gaps**:
  - Any extraction of `redactor` / `project` / `channelIntercept` / `buildContext` risks breaking `P2`/`S4` late-binding of Vertex tokens (`p.redactor().add(token)`) or `carries()` refusal semantics `[J]`.
  - `previewBody` arbitrary-header masking (`redactor.text()` only, not `redactHeaderText()`), `pluginProvider` pull-stream backpressure/cancellation races, and `PROVIDER_CALLBACK_TIMEOUT_MS` drift vs `JOB_MAX_DURATION_MS` `[M]`.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. tokens**: ~24,137 tokens (`bytes / 4`) `[E]` — right under the 25k band, **but** elevated navigation cost due to the 1,502L `createLlmRequests` closure, 571L `start`, 446L `runInJob`, singular/plural ambiguity with `request.ts`, and spanning 3 owning guides (`llm-requests`, `llm-credentials`, `diagnostics`) `[J]`.
- **Owning docs checked** (via `node util/docsRead.mjs`): `docs/structure/llm-requests.md` (35,949 bytes) and `docs/structure/llm-credentials.md` (8,412 bytes, `--all`) `[M]`.
- **Accuracy assessment**:
  - `llm-requests.md` accurately matches `IDLE_COMMENT_MS`, `MAX_STANDALONE_TOOL_CALLS`, `MAX_STANDALONE_GENERATION_POSTS`, `strongBan`, `runInJob`, `registerClaudeObserver`, `trimPartial` (`770, 779`), and `providerCodeOf` `[M]`.
  - `llm-credentials.md` accurately documents `loadAuxiliarySecrets` (`914-917, 1641-1644`), `redactor.carries` refusals (`346, 965, 1007, 1597, 1721`), and unredacted model answers `[M]`.
  - `server-generation.md` Known Hazards references `endWith` in `requests.ts` — verified at `930-940` and `1653-1663` `[M]`.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction` (`P3`, near the `P2` boundary at Risk=53). The single-registry admission/lifecycle design is sound and should stay; extracting the self-contained pure/cohesive pieces (`strongBan`, `toolRecords`, `requestTracker`, `channelIntercept`+redaction, `pluginProviderBridge`, and optionally `tabStream`/`jobRunner`) sharply reduces churn collisions while keeping `requests`, `draining`, `accepting`, `paused`, and `P2`/`S4` redaction invariants intact `[J]`.
- **Extractable Units (Functions, Types, Responsibilities)**:
  1. `server/src/llm/strongBan.ts` — `STRONG_BAN_CACHE_SIZE`, `createStrongBan` (`94`, `262-316`). Pure LRU helper, zero coupling!
  2. `server/src/llm/toolRecords.ts` — `decodeToolCall`, `storableToolCall` (`2006-2036`). Pure codec, zero coupling!
  3. `server/src/llm/requestTracker.ts` — `RequestBegin`, `RequestEndStatus`, `RequestModel`, `RequestObserver`, `createRequestTracker` (`track`, `107-164`, `536-699`). Isolates the hottest recent churn seam (pricing/cost/usage/firstByte/providerCode/summary-only)!
  4. `server/src/llm/requestRedaction.ts` — `channelIntercept`, `redactLogEntry`, `redactResponse` (`325-410`), keeping `redactor: () => Redactor` late-binding explicit and audited in one focused `P2`/`S4` file.
  5. `server/src/llm/pluginProviderBridge.ts` — `pluginProvider` pull-stream promise/backpressure adapter (`991-1143`, ~150L) + `PROVIDER_CALLBACK_TIMEOUT_MS` (imported from `jobFailure.ts` / `generationJobs.ts` `JOB_MAX_DURATION_MS` to eliminate constant drift!).
  6. Optional later slice: `server/src/llm/tabDelta.ts` for `deliver()` (`1805-1891`) SSE chunk-patch state machine (`set`/`append`/`remove` diffing), making the highest-complexity function (cyc 32, cog 50) directly unit-testable.
- **Parts That Must NOT Be Separated (& Why)**:
  - `requests`, `draining`, `accepting`, `paused`, `pause()`, `resume()`, `beginShutdown()`, `dispose()`, and `countOf()`: one authoritative lifecycle/admission table `[J]`.
  - `finalize()` capture-flush ordering (`662-696`, `897-913`, `1500-1540`) and `buildContext()` late-bound `p.redactor()` (`756-779`, `833-837`): Vertex tokens acquired mid-request MUST remain visible to subsequent log/exchange/error redactors `[M]`.
  - `chatRequestBinding` (`1316-1343`) inside `start` admission turn (before first `await`) `[M]`.
- **Proposed File & Directory Structure**:
  ```text
  server/src/llm/
    strongBan.ts             # extracted: createStrongBan LRU cache
    toolRecords.ts           # extracted: decodeToolCall, storableToolCall
    requestTracker.ts        # extracted: RequestObserver/Tracker, usage/cost/providerCode aggregation
    requestRedaction.ts      # extracted: channelIntercept, redactLogEntry, redactResponse (P2/S4 gate)
    pluginProviderBridge.ts  # extracted: plugin provider pull-stream adapter
    tabDelta.ts              # optional: SSE chunk set/append/remove patch emitter
    requests.ts              # slim registry (~1,100L): admission, buildContext, runInJob, start, answer, lifecycle
  ```
- **Dependencies Before vs After**:
  - _Before_: `requests.ts` imports 30 modules incl. value edge to `generationJobs.ts` (`markFailure`) and duplicates `JOB_MAX_DURATION_MS`.
  - _After_: Pure leaf modules (`strongBan.ts`, `toolRecords.ts`, `requestTracker.ts`, `requestRedaction.ts`, `pluginProviderBridge.ts`) imported by `requests.ts`. Once `jobFailure.ts` is extracted from `generationJobs.ts` (see paired `generationJobs.ts` report), `requests.ts` imports `markFailure` and `JOB_MAX_DURATION_MS` from `jobFailure.ts` instead of `generationJobs.ts` (pruning a value edge from the 44-file `inAnyEdgeSCC`!).
- **Circular Dependency Prevention Strategy**: Relative `.ts` imports, `import type`, erasable TS (T1/T2); extracted helpers never import `requests.ts`.
- **Preserving Existing Public APIs**: Re-export every existing public symbol (`MAX_REQUESTS_PER_CLIENT`, `MAX_QUEUED_EVENT_BYTES`, `IDLE_COMMENT_MS`, `DISPOSE_WAIT_MS`, `ParentCallback`, `RequestBegin`, `RequestEndStatus`, `RequestModel`, `RequestObserver`, `LlmRequestsOptions`, `StartResult`, `AnswerResult`, `JobRequestError`, `JobRequestSpec`, `createLlmRequests`, `LlmRequests`) from `server/src/llm/requests.ts`. Zero SSE/HTTP/callback wire changes.
- **Phased Extraction Sequence**:
  1. **PR 1**: Extract `strongBan.ts` (`262-316`) and `toolRecords.ts` (`2006-2036`).
  2. **PR 2**: Extract `requestTracker.ts` (`107-164`, `536-699`) and re-export observer types.
  3. **PR 3**: Extract `requestRedaction.ts` (`325-410`), keeping every `redactor.carries()` and `p.redactor()` call intact (explicitly verified by `llmSecrets` / `requestCapture` / `llmRequests` redaction tests).
  4. **PR 4**: Extract `pluginProviderBridge.ts` (`991-1143`) and optionally `tabDelta.ts` (`1805-1891`).
  5. **PR 5 (cross-file coordination)**: After `generationJobs.ts` PR 1 extracts `jobFailure.ts` (with `JOB_MAX_DURATION_MS`), switch `markFailure` and `PROVIDER_CALLBACK_TIMEOUT_MS` to import from `jobFailure.ts`.
  6. **PR 6 (docs)**: Update `docs/structure/llm-requests.md` and `docs/structure/llm-credentials.md` (`requestRedaction.ts`).
- **Tests to Reinforce Beforehand**:
  - Add a dedicated redaction check verifying `previewBody` masks arbitrary headers if desired (or document the value-only limit explicitly).
  - Add direct unit tests for `tabDelta` patch calculation (`set`, `append`, `remove`, no-op suppression, raw string passthrough) and `pluginProviderBridge` slow-reader overwrite + cancel + `MAX_PROVIDER_TEXT_CHARS`.
- **Phase-by-Phase Verification Methods**: `pnpm check:changed`, `pnpm --silent test:agent llmRequests llmLegacyFormats requestCapture memoryTaskHost jobRequestModelPreflight llmRoutes oocRoute llmSecrets`, `pnpm --silent test:agent --changed`, `pnpm check:tests`, `rg` for changed exports, and `pnpm check:docs` after PR 6.
- **Anticipated Side Effects & Rollback Procedures**: Moderate care required in PR 3 (`P2`/`S4` redaction) and PR 4 (stream backpressure/cancellation); mitigate by keeping exact callback signatures and zero behavior change. Each PR reverts cleanly with `git revert`.
- **Tradeoffs / Drawbacks of Separation**: Adds 4–5 small modules and forces explicit dependency structs into `createRequestTracker` and `pluginProviderBridge` (slightly more type plumbing in exchange for isolating pricing/redaction/streaming churn).
- **Expected Agent Efficiency Gains** `[E]`: Pricing/usage/observer changes read `requestTracker.ts` (~2.5k tokens) instead of ~24k tokens (~90% reduction); redaction audits read `requestRedaction.ts` (~1.2k tokens); registry lifecycle tasks read ~13k tokens (~45% reduction).

### 11. Scoring Breakdown

| Category                        | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                                                                                                               |
| ------------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Necessity**                   |         |        |            |                                                                                                                                                                                                                                                        |
| 1. Responsibility entanglement  | 25      | 18     | High       | `[M]`/`[J]` 6+ orthogonal concerns (admission/lifecycle, `strongBan` LRU, `track` cost/usage/observer, `buildContext` wiring, `P2`/`S4` redaction/`channelIntercept`, `runInJob`+`pluginProvider`, `start` SSE+`deliver`, tool codec) across 3 guides. |
| 2. Change frequency & growth    | 20      | 12     | High       | `[M]` `commits30d=31`, `commits90d=54`, `net30d=305`, `net90d=2042`, `commits100c=0` -> High band (`commits30d 30–49`).                                                                                                                                |
| 3. Function complexity          | 15      | 6      | High       | `[M]` `deliver` cyc 32 / cog 50 / nest 4, plus 4 inner fns >100L (`start` 571L, `runInJob` 446L, `track` 164L, `buildContext` 118L) hiding nested callback branching -> lower Elevated band.                                                           |
| 4. Dependencies & coupling      | 15      | 8      | High       | `[M]` `fanOut=30` (23 val), `fanInProd=11`, `cochangeDistinct90d=355`, no value SCC -> High band (`6–9`).                                                                                                                                              |
| 5. Agent navigation cost        | 15      | 7      | High       | `[E]`/`[J]` ~24,137 est. tokens, >1,500L factory (`createLlmRequests` 1,502L), singular/plural ambiguity with `request.ts`, spans 3 guides (`llm-requests`, `llm-credentials`, `diagnostics`).                                                         |
| 6. File size                    | 10      | 4      | High       | `[M]` 2,042 lines -> `2,000–2,499` band (4).                                                                                                                                                                                                           |
| **Necessity Total**             | **100** | **55** | **High**   | `18 + 12 + 6 + 8 + 7 + 4 = 55` -> **P3** (Risk=53 is just under P2's 55 threshold).                                                                                                                                                                    |
| **Risk**                        |         |        |            |                                                                                                                                                                                                                                                        |
| 1. Data consistency & loss risk | 25      | 13     | High       | `[M]`/`[J]` No direct primary DB writes, but writes request-history/usage/cost rows via observer and gates persisted `toolCalls` records and security redaction.                                                                                       |
| 2. Shared state & side effects  | 20      | 14     | High       | `[M]` 6 closure bindings + 4 timer sites + AbortController fan-out + critical `P2`/`S4` credential redaction & 5 `carries()` refusal gates -> `12–15` band.                                                                                            |
| 3. Lack of tests                | 20      | 5      | High       | `[M]` 12 direct test files (13,729L, 311 cases) + strong indirect route/secret suites; minor gaps (`previewBody` header masking, `tabDelta` direct tests); runtime coverage unmeasured.                                                                |
| 4. Async & order dependencies   | 15      | 11     | High       | `[M]` `asyncFnCount=23`, `awaitCount=17`, multi-party aborts, `pluginProvider` pull-stream backpressure, capture-flush-before-finish, `withdrawals` fence, `answer()` deadline race -> `10–12` band.                                                   |
| 5. Impact on external APIs      | 10      | 7      | High       | `[M]` `fanInProd=11`, owns `POST /api/llm/request` SSE event contract (`LlmRequestEvent`) and `JobRequestSpec` across Lua/memory/translation/prompt runner.                                                                                            |
| 6. Circular dependency risk     | 10      | 3      | High       | `[M]` Acyclic in value graphs; inside 44-file `inAnyEdgeSCC` (type-only). Imports `markFailure` as value from `generationJobs.ts` cleanly one-way.                                                                                                     |
| **Risk Total**                  | **100** | **53** | **High**   | `13 + 14 + 5 + 11 + 7 + 3 = 53`.                                                                                                                                                                                                                       |
