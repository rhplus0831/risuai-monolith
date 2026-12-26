## `server/src/llm/anthropic.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Partial extraction`
- **Priority**: `P3` _(Necessity 56 / Risk 46, acyclic at runtime, strong indirect coverage — incremental extraction during future Claude/Bedrock/Batch edits; reusing existing `claudeBlockText` at `:526` and `:871` is an immediate low-risk cleanup)_
- **Necessity**: **56 / 100** | **Risk**: **46 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                         | Value                                | Tag   | Notes                                                                                                                                                                                                            |
| ------------------------------ | ------------------------------------ | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Total lines                    | 1,382                                | `[M]` | Dossier baseline (`433a985e0`)                                                                                                                                                                                   |
| Code / Comment / Blank         | 1,303 / 46 / 33                      | `[M]` | Dossier                                                                                                                                                                                                          |
| Bytes                          | 58,190                               | `[M]` | Dossier                                                                                                                                                                                                          |
| Estimated tokens (`bytes / 4`) | ~14,548                              | `[E]` | Dossier `estTokensChars4`                                                                                                                                                                                        |
| Named fns / All callables      | 29 / 46                              | `[M]` | Dossier                                                                                                                                                                                                          |
| Max function                   | `requestClaude` — 802 L (`:191-992`) | `[M]` | Also `requestClaudeHTTP` 311 L (`:1072-1382`), plus batch stream `start()` (~260 L inside `:734-985`)                                                                                                            |
| Max cyclomatic                 | 101 (`requestClaude`, `:191`)        | `[M]` | Sum 300, avg 10.34; `requestClaudeHTTP`: `cyc=39`, `cog=95`, `nesting=5`                                                                                                                                         |
| Max cognitive                  | 150 (`requestClaude`)                | `[M]` | Dossier                                                                                                                                                                                                          |
| Max nesting                    | 6                                    | `[M]` | Dossier (`requestClaude` 5, `requestClaudeHTTP` 5)                                                                                                                                                               |
| Imports (value / type)         | 19 (16 / 3)                          | `[M]` | 15 unique internal paths (12 value, 3 type-only) + 4 external/Node packages (`@aws-crypto/sha256-js`, `@smithy/protocol-http`, `@smithy/signature-v4`, `node:crypto`)                                            |
| Exports (value / type)         | 1 / 0                                | `[M]` | `requestClaude` only                                                                                                                                                                                             |
| Fan-in (prod / test)           | 1 / 0 (direct)                       | `[M]` | Prod: `server/src/llm/request.ts`; **0 direct test imports**, but strong indirect test coverage via `requestChatDataMain` (see §8)                                                                               |
| Module mutable bindings        | 0                                    | `[M]` | Zero module-level mutable state                                                                                                                                                                                  |
| Async fns / `await` count      | 8 / 35                               | `[M]` | Dossier                                                                                                                                                                                                          |
| Duplicate 8-line windows       | 16 (dossier) / 24 (raw trimmed)      | `[M]` | Driven by **triple-copied** 28-line block-text loop (`:526-552`, `:871-899`, and `claudeBlockText` `:1037-1064`!), triple batch `addLog` (`:931`, `:944`, `:957`), and double `fetchBuffered` (`:1250`, `:1273`) |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                                | Line Range(s) | Key Symbols                                                                                                                       | Approx. Lines | Tag   |
| ------------------------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Claude block/message types & tool/sampling helpers                                                            | `:54-182`     | `Claude3*Block`, `toolResultBlock`, `answerTool`, `normalizeThinkingSampling`, `keepOneSamplingValue`                             | 129           | `[M]` |
| URL autofill, tool-override split, message/image/`<tool_call>` replay builder, thinking/effort/sampling setup | `:191-462`    | `requestClaude`, inner `markerOf`, `appendBlocks`, `appendChat`, `addClaudeChat`                                                  | 272           | `[M]` |
| AWS Bedrock SigV4 signing, global/us endpoint selection & buffered invoke                                     | `:464-575`    | inline branch in `requestClaude`, `getCredentialParts`                                                                            | 112           | `[M]` |
| Direct/Ollama/NanoGPT header assembly, betas, sampling normalization, preview return                          | `:577-627`    | inline in `requestClaude`                                                                                                         | 51            | `[M]` |
| Anthropic Messages Batch API submit, 24h+10m polling, independent cancel, JSONL result parser                 | `:629-989`    | inline `ReadableStream` in `requestClaude` (`stop`, `onAbort`, `cancelPolling`)                                                   | 361           | `[M]` |
| Error/block/usage helpers                                                                                     | `:994-1070`   | `ClaudeCacheContinuation`, `ClaudeFailResponse`, `claudeFailure`, `claudeBufferedFailure`, `claudeBlockText`, `reportClaudeUsage` | 77            | `[M]` |
| HTTP SSE streaming parser, usage-on-EOF/cancel & cache-warmer registration                                    | `:1072-1215`  | `requestClaudeHTTP`, inner `registerCache`, `applyLines`                                                                          | 144           | `[M]` |
| Buffered Messages HTTP & iterative tool-use loop with rolling cache continuation & retry                      | `:1217-1382`  | `requestClaudeHTTP`, inner `hasText`, `render`, `keepRound`                                                                       | 166           | `[M]` |

`[J]` Five distinct transport/protocol workflows live in one file, with 802 lines concentrated in `requestClaude` and a 311-line `requestClaudeHTTP` handling both SSE and buffered tool loops.

### 3. Internal Call Structure & External Dependencies

- **Internal call graph `[M]`**:
  - `requestClaude` -> `normalizeThinkingSampling`, `keepOneSamplingValue`, `claudeFailure`, `claudeBufferedFailure`, `requestClaudeHTTP` (also `markerOf`/`appendBlocks`/`appendChat`/`addClaudeChat` closures).
  - `requestClaudeHTTP` -> `answerTool`, `claudeFailure`, `claudeBufferedFailure`, `claudeBlockText`, `reportClaudeUsage` (plus `registerCache`/`hasText`/`render`/`keepRound`).
  - `answerTool` -> `toolResultBlock`.
- **Fan-out `[M]`**: 15 internal paths (12 value, 3 type-only: `../request.ts`, `../../../shared/llm/request.ts`, `../../../shared/openai.ts`) + 4 external/Node packages (AWS SigV4 stack + `node:crypto`).
- **Fan-in `[M]`**: Prod = 1 (`server/src/llm/request.ts:31`, importing `requestClaude`). Conceptual mirrors: `server/src/llm/toolSchemas.ts:89` and `server/src/tests/fixtures/memory/structured/cacheDiagnostics.ts:611`.
- **Cycles `[M]`**: **Acyclic at runtime** (`inValueStaticSCC: []`, `inValueAllSCC: []`). Appears only in the 6-file any-edge SCC via `import type` from `./request.ts` (`:19`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable bindings `[M]`**: 0.
- **Mutations & side effects `[M]`**:
  - Mutates `arg.additionalOutput` (`:149-150`, `:1242`, `:1374`) across tool rounds.
  - Mutates `body.messages` and `continuation.previous.cache_control` in place across buffered tool-use rounds (`:1330-1368`).
  - Mutates `systemPrompt` / `claudeChat` blocks to preserve rolling `cache_control` markers on blank suffixes (`:251-264`, `:360-361`).
  - Side effects: AWS `SignatureV4.sign` (`:507`), `arg.ctx.intercept` before Bedrock signing (`:491`), `arg.ctx.transport.{fetchBuffered, fetchStream, addLog}`, `arg.ctx.tools.{attempt, decode, call, encode}`, `arg.ctx.registerClaudeObserver` (`:1089`), `arg.ctx.reportUsage` / `reportRetry` / `alertError`, `arg.ctx.redactText`, `abortSignal.addEventListener("abort", ...)` (`:763`), `console.error` (`:973`), `randomUUID` (`:634`), 11 `try/catch` blocks.

### 5. Async Processing, Execution Order & Data Consistency

- **Batch polling state machine `[M]`** (`:731-983`): Tracks `stopped`/`finished` flags across 3 s `sleep()` intervals up to `24h + 10m` (`BATCH_TIMEOUT` `:737`). On Stop/cancel, removes abort listener, closes controller, and fires an independent `cleanup: true` cancel POST (`:747-755`) so the caller's abort cannot cancel the cancellation! `deferFirstByte` (`:651`, `:785`) ensures request timing reports the result's first byte rather than the submit acknowledgement (unless submit/poll refuses).
- **SSE stream lifecycle `[M]`** (`:1118-1210`): `applyLines` emits one cumulative snapshot per read; `flush()` closes any open `<Thoughts>` tag and calls `reportClaudeUsage` + `registerCache` only if `completed && !failed`; `cancel()` reports partial paid usage (`:1204-1206`). `res.body!.pipeTo(stream.writable).catch(() => {})` (`:1209`).
- **Buffered tool-use loop `[M]`** (`:1246-1381`): Tool-offering requests are forced buffered (`hasTools` -> `httpArg` at `:196-197`, `:629`). Iterative `while (true)` loop retries post-tool follow-ups up to `db.requestRetrys` with `toolRetryDelay` backoff (`:1265-1291`). Exhaustion with collected text alerts and returns `{ type: "success", result: collected, noRetry: true }` (`:1299-1300`) so outer retry loops never re-run executed tools. Note empty `end_turn` after `wroteText` succeeds without failing (`:1283-1285`).
- **Cache-control & signing ordering `[M]`**:
  - Bedrock: `applyAdditionalParameters` -> `normalizeThinkingSampling` -> `keepOneSamplingValue` -> `limitCacheControls` -> `intercept` -> `SignatureV4.sign` (`:483-507`). Signing MUST run after interception!
  - Direct Messages: `applyAdditionalParameters` -> `limitCacheControls` -> (non-proxy) `normalizeThinkingSampling` + `keepOneSamplingValue` (`:600-607`).
  - Rolling continuation marker moves to newest `tool_result` each round (`:1359-1365`).
- **Notable stream-error quirk `[M]`**: SSE `type === "error"` events append redacted `"Error:..."` into answer text (`:1169-1174`) rather than throwing (documented intentional limitation in `docs/structure/llm-requests.md:382-386`).

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git stats `[M]`** (last commit `bc0617d0c`, 2026-12-25):
  - `30d`: **20 commits**, +934 / -814 (net +120, **churn 1,748** — heavy rewrite ratio!).
  - `90d`: **34 commits**, +2,341 / -959 (net +1,382, churn 3,300).
  - `100c`: 0 commits.
  - `cochangeDistinct90d`: **170 distinct files**.
- **Top co-changed files (90d) `[M]`**: `docs/structure/llm-requests.md` (21), `server/src/llm/openAI/requests.ts` (17), `server/src/llm/google.ts` (13), `server/src/tests/llmProviderAdapters.test.ts` (13), `server/src/llm/request.ts` (11), `server/src/llm/openAI/responses.ts` (10), `server/src/llm/shared.ts` (7), `server/src/tests/llmStreamParsing.test.ts` (6).
- **Conflict pattern `[J]`**: Tightly co-changed with `openAI/requests.ts`, `google.ts`, and `request.ts` during cross-provider contract updates (cache markers, usage accounting, tool replay, retries).

### 7. Duplication, Dead Code & Over-Abstraction

- **Verified internal duplication `[M]`**:
  - **Triple-copied 28-line block-text loop**: `claudeBlockText` ALREADY exists at `:1037-1064`, yet identical loops remain inline in Bedrock (`:526-552`) and Batch JSONL (`:871-899`)! Replacing both inline loops with `claudeBlockText(contents)` immediately deletes ~55 lines with zero behavior change. (Notice `resText` differs only by trailing `thinking` close — identical to `claudeBlockText`.)
  - **Triple `addLog` block in Batch results**: `errored` (`:931-939`), `canceled` (`:944-952`), and `expired` (`:957-965`) repeat identical 9-line `arg.ctx.transport.addLog(...)` calls (and `succeeded` at `:906-914` differs only by `success: true`). A local `logResult(batchData, success)` cleans ~30 lines.
  - **Double `fetchBuffered` options**: `:1250-1257` vs `:1273-1280` (identical call, differing only in retry wrapper).
  - **Near-duplicate delta loop in SSE stream**: `:1146-1168` handles `text_delta`/`thinking_delta`/`redacted_thinking` streaming state (intentionally stateful across events, unlike `claudeBlockText`, so NOT a copy-paste bug).
- **Verified cross-file duplication `[M]`**:
  - `answerTool` stop predicate (`:131-136`) duplicates `stopsToolLoop` in `server/src/llm/openAI/requests.ts:102-109`.
  - `db.autofillRequestUrl` suffix normalization (`:205-217`) duplicates `openAI/requests.ts:696-708` and `openAI/responses.ts:217`.
- **Unreferenced private top-level decls `[M]`**: 0.
- **Note**: Header comment on Bedrock line `:468` has a minor stale `const stream = false; // todo?`.

### 8. Test Coverage & Regression Risks

- **Direct tests `[M]`**: 0 files import `server/src/llm/anthropic.ts` directly.
- **Indirect integration tests verified via `rg` `[M]`** (via `requestChatDataMain` in `server/src/llm/request.ts`):
  - `server/src/tests/llmProviderAdapters.providers.test.ts` (1,786 L, 48 `it()` calls; Anthropic/Bedrock/NanoGPT cases at `:126`, `:160-1289`, `:1708`): caching, prefill, system blocks, warmer registration, `assumedCacheMinutes`, explicit `anthropic-beta` with 1h caching, merged-turn cache boundaries, rolling continuation marker, image ordering, Claude 4–4.6 `temperature` vs `top_p`, tool-round text & `simplifiedToolUse`, Extract JSON on tool round, Bedrock SigV4 frozen clock, NanoGPT Messages.
  - `server/src/tests/llmProviderAdapters.retries.test.ts` (878 L, 22 `it()` calls; `:727`): Anthropic buffered tool follow-up status matrix & abort.
  - `server/src/tests/llmStreamParsing.test.ts` (1,136 L, 29 `it()` calls; `:906-1050+`): `<Thoughts>` close-once, upstream body failure, cancel propagation, redacted overload error, batch cancel with independent signal & polling halt.
  - `server/src/tests/llmRequests.claude.test.ts` (281 L, 9 `it()` calls): tool callbacks, Bedrock preparation (`anthropic_bedrock` interceptor), remembered tool blocks.
  - `server/src/tests/llmProviderAdapters.test.ts` (`:1232`): Anthropic batch token-limit end reason.
- **Gaps & risks `[J]`**:
  - Batch `errored` / `expired` / malformed JSONL lines and 24h timeout branches appear lightly exercised compared to `succeeded`/cancel.
  - Bedrock error / thinking / `redacted_thinking` branches rely on the inline copy at `:526-552` — deduplicating onto `claudeBlockText` should verify Bedrock thinking output explicitly.
- **Coverage note**: Runtime line/branch coverage not measured (no coverage run in scope).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost `[E]`/`[J]`**: ~14,548 est. tokens (`58,190` bytes) fits inside 2 read calls, _but_ `requestClaude` is 802 L long, interleaving message assembly, Bedrock SigV4, and a 361-line batch polling loop — editing Bedrock or batch logic requires scrolling past unrelated code.
- **Owning guide checked `[M]`**: `docs/structure/llm-requests.md` (`Scope`, `Server request layer`, `Provider responses and tools`, `Invariants`, `Tests`, `Known Hazards`).
  - **Accurate**: `Server request layer` (`:62`), `Provider responses and tools` (`:178-181`, `:187-196` — Extract JSON on buffered/batch only, tool replay), `Provider caching and tool replay` (`:310-325` — `limitCacheControls`, rolling continuation marker, Bedrock omitting generated tool descriptors and intercepting before signing), `Known Hazards` (`:382-391` — overload error as redacted answer text, tools forcing buffered/no-batch).
  - **Stale / missing `[M]`**: Nothing materially inaccurate found; no mention of the redundant inline loops at `:526`/`:871` (code-quality issue, not doc drift).

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction`. Keep `server/src/llm/anthropic.ts` as the single facade exporting `requestClaude`, and incrementally extract only the genuinely independent protocol branches (Bedrock SigV4, Batch API state machine, SSE parser) plus eliminate the triple-copied `claudeBlockText` loop. Do **not** unify Anthropic with OpenAI into a generic provider base class — their caching, SigV4, batch, and thinking rules diverge materially.
- **Extractable Units**:
  1. **Immediate in-file cleanup**: Replace Bedrock `:526-552` and Batch `:871-899` with `claudeBlockText(contents)`, and extract local `logBatchResult` for `:906-965`.
  2. `server/src/llm/anthropic/types.ts` (optional leaf): `Claude3*Block`, `Claude3Chat`, `Claude3ExtendedChat`, `ClaudeCacheContinuation`, `ClaudeFailResponse`, `claudeFailure`, `claudeBufferedFailure`, `claudeBlockText`, `reportClaudeUsage`.
  3. `server/src/llm/anthropic/bedrock.ts`: Move Bedrock SigV4 branch (`:464-575`, isolating `@aws-crypto/sha256-js` and `@smithy/*` imports out of the core Messages file!).
  4. `server/src/llm/anthropic/batch.ts`: Move Batch submit/poll/cancel/JSONL state machine (`:629-989`).
  5. `server/src/llm/anthropic/stream.ts`: Move SSE `TransformStream` parser (`:1089-1215`).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `hasTools` -> `httpArg` (`:196-197`) and `toolFields`/`toolOverrides` pre-replay resolution (`:219-236`) right inside `requestClaude` so tool-bearing requests can never accidentally take streaming or batch paths.
  - Keep `intercept` -> `SignatureV4.sign` tightly adjacent inside `bedrock.ts` so nothing can mutate the payload after signing.
  - Keep `registerCache` tied to clean-EOF (`completed && !failed`) and buffered non-empty success.
- **Proposed File & Directory Structure**:
  ```text
  server/src/llm/
    anthropic.ts            (facade exporting requestClaude + message/thinking/sampling builder + buffered tool loop; ~550-650 L)
    anthropic/
      types.ts              (shared internal types, claudeFailure, claudeBufferedFailure, claudeBlockText, reportClaudeUsage)
      bedrock.ts            (SigV4 signing + Bedrock invoke)
      batch.ts              (Messages Batch API submit/poll/cancel/JSONL)
      stream.ts             (SSE TransformStream parser)
  ```
- **Dependencies Before vs After**:
  - Before: `llm/request.ts -> llm/anthropic.ts` (carrying AWS SDK + Batch polling + SSE + tool loop).
  - After: `llm/request.ts -> llm/anthropic.ts -> { anthropic/types.ts, anthropic/bedrock.ts, anthropic/batch.ts, anthropic/stream.ts }` (strictly acyclic tree; `anthropic.ts` path unchanged so callers/tests/guides stay stable).
- **Circular Dependency Prevention Strategy**: One-way DAG (`anthropic.ts` -> `{bedrock, batch, stream}` -> `types.ts`); `import type` for `../request.ts` (zero value SCC preserved!). Relative `.ts` imports and erasable TS (`STRUCTURE.md` T1/T2).
- **Preserving Existing Public APIs**: `server/src/llm/anthropic.ts` keeps `export async function requestClaude` with identical signature, all `bodyIntercepter` names (`anthropic_bedrock`, `anthropic_batching`, `anthropic_batching_status`, `anthropic_batching_results`, `anthropic_streaming`, `anthropic_http`), and identical error/usage semantics.
- **Phased Extraction Sequence**:
  1. **PR 1 (Trivial dedup)**: Reuse `claudeBlockText` at `:526-552` and `:871-899`; add `logBatchResult` helper for `:906-965`. Optionally reuse shared `stopsToolLoop` if `openAI/requests.ts` PR 2 lifts it to `server/src/llm/shared.ts`.
  2. **PR 2**: Extract `anthropic/types.ts` + `anthropic/bedrock.ts` (isolates AWS SigV4 dependencies).
  3. **PR 3**: Extract `anthropic/batch.ts` (361 L self-contained state machine) and `anthropic/stream.ts` (~130 L SSE parser). Update `docs/structure/llm-requests.md` file list.
- **Tests to Reinforce Beforehand**:
  - Add targeted batch tests covering `errored`, `canceled`, `expired`, malformed JSONL line skipping, and Bedrock `thinking`/`redacted_thinking` block conversion (before replacing `:526` and `:871` with `claudeBlockText`).
- **Phase-by-Phase Verification Methods**: `pnpm check:changed`, `pnpm --silent test:agent server/src/tests/{llmProviderAdapters.providers,llmProviderAdapters.retries,llmStreamParsing,llmRequests.claude,llmProviderAdapters}.test.ts`, `pnpm --silent test:agent --changed`, and `pnpm check:docs` after guide updates.
- **Anticipated Side Effects & Rollback Procedures**: Low risk — all extractions are pure code moves keeping `requestClaude` facade intact; watch `deferFirstByte` handling in `batch.ts` and `cleanup: true` cancel POST signal independence. Single-PR revert cleanly restores.
- **Tradeoffs / Drawbacks of Separation**: Adds 3–4 small files under `server/src/llm/anthropic/` (matching the existing `server/src/llm/openAI/` directory convention!). Slightly more files to check during cross-provider refactors (e.g., usage/cache updates), offset by clearer boundaries and isolating AWS SigV4 + 24h batch polling from everyday Messages edits.
- **Expected Agent Efficiency Gains `[E]`**: Shrinks `anthropic.ts` from ~14.5k est. tokens (`1,382 L`) to ~6k–7k est. tokens (`~580–650 L`, ~52–59% reduction); Bedrock edits read ~1.2k tokens (`bedrock.ts`), batch edits read ~3.5k tokens (`batch.ts`), SSE edits read ~1.5k tokens (`stream.ts`).

### 11. Scoring Breakdown

| Dimension           | Category                            | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                                                                                  |
| ------------------- | ----------------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | Responsibility entanglement         | 25      | 17     | High       | `[J]`/`[M]` 5 distinct workflows (message/replay/thinking builder, Bedrock SigV4, 361 L Batch polling, SSE parser, buffered tool loop).                                                                                   |
| Necessity           | Change frequency and growth rate    | 20      | 11     | High       | `[M]` `commits30d=20` (Active 8–11 band), `churn30d=1,748` (high churn vs net +120), `commits90d=34`, `churn90d=3,300`.                                                                                                   |
| Necessity           | Function complexity                 | 15      | 12     | High       | `[M]` `requestClaude` 802 L (`cyc=101`, `cog=150`, `nesting=5`), `requestClaudeHTTP` 311 L (`cyc=39`, `cog=95`), 3 fns > 200 L (High 10–12 band).                                                                         |
| Necessity           | Dependencies and coupling           | 15      | 8      | High       | `[M]` `fanOut=15`, `fanInProd=1`, no value SCC (only type-only any-edge SCC), `cochangeDistinct90d=170`.                                                                                                                  |
| Necessity           | Agent navigation cost               | 15      | 6      | High       | `[E]`/`[M]` ~14.5k est. tokens (<15k), clear helpers, penalized to top of Moderate (4–6) by 802 L `requestClaude` interleaving Bedrock and Batch.                                                                         |
| Necessity           | File size                           | 10      | 2      | High       | `[M]` 1,382 lines (1,000–1,499 band).                                                                                                                                                                                     |
| **Necessity Total** |                                     | **100** | **56** | **High**   | `17 + 11 + 12 + 8 + 6 + 2 = 56`                                                                                                                                                                                           |
| Risk                | Data consistency and loss risk      | 25      | 8      | High       | `[J]`/`[M]` No direct DB writes; external tool side effects guarded by `noRetry: true`, usage reported on cancel/fail, batch cancel cleanup.                                                                              |
| Risk                | Shared state and side effects       | 20      | 11     | High       | `[M]` 0 module mutable bindings; AWS SigV4, credentials, `arg.additionalOutput`/`body.messages` mutation, `registerClaudeObserver`, abort listeners, `console.error`, 11 `try/catch`.                                     |
| Risk                | Lack of tests                       | 20      | 6      | High       | `[M]` 0 direct imports, strong indirect coverage across 5 suites (`llmProviderAdapters.providers` 48 `it()`, `retries` 22, `llmStreamParsing` 29, `llmRequests.claude` 9); minor gaps on batch error/expired/JSONL edges. |
| Risk                | Asynchronous and order dependencies | 15      | 11     | High       | `[M]` 8 async / 35 awaits, 24h+10m polling state machine + `cleanup: true` cancel + `deferFirstByte`, SSE `flush`/`cancel` usage, rolling cache marker, Bedrock intercept-before-sign.                                    |
| Risk                | Impact on external APIs             | 10      | 8      | High       | `[M]` `fanInProd=1`, owns Anthropic Messages, Bedrock SigV4, Batch API, Ollama Cloud Anthropic, NanoGPT Messages wire contracts & 6 `bodyIntercepter` names.                                                              |
| Risk                | Circular dependency risk            | 10      | 2      | High       | `[M]` Runtime acyclic (`inValueStaticSCC: []`); type-only 6-file any-edge SCC via `import type` from `./request.ts`.                                                                                                      |
| **Risk Total**      |                                     | **100** | **46** | **High**   | `8 + 11 + 6 + 11 + 8 + 2 = 46`                                                                                                                                                                                            |
