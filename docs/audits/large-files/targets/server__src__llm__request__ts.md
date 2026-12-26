## `server/src/llm/request.ts`

> [!IMPORTANT]
> **Cross-Validation Note**: Canonical proposed path reconciliation (main-agent final review): `server/src/llm/shared.ts` already exists (18 KB) and receives `isOutputTokenCap`, `enforceOutputTokenCap`, and `invalidOutputTokenCap`, breaking the 3-file `server/src/llm/` static value SCC alongside removing the barrel re-export at `openAI/requests.ts:66`.

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P3`
- **Necessity**: **55 / 100** | **Risk**: **48 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                            | Value                                                                                                                                                                                                                                | Tag           |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| Total lines                       | 2,194 (code: 2,140, comments: 39, blank: 15)                                                                                                                                                                                         | `[M]`         |
| Bytes / Est. tokens               | 82,158 bytes / ~20,540 tokens (`bytes / 4`)                                                                                                                                                                                          | `[M]` / `[E]` |
| Named / all callables             | 52 named / 77 all (no mega factory wrapper)                                                                                                                                                                                          | `[M]`         |
| Max function (leaf)               | `requestHorde` — 243 lines (`1914-2156`, cyc 20)                                                                                                                                                                                     | `[M]`         |
| Leaf functions >100 lines (6)     | `requestHorde` (243L, `1914-2156`), `requestChatDataMain` (200L, `658-857`), `requestOobaLegacy` (185L, `1174-1358`), `requestOllama` (147L, `1636-1782`), `requestCohere` (129L, `1784-1912`), `requestNovelAI` (121L, `1052-1172`) | `[M]`         |
| Functions >50 / >100 / >200 lines | 14 / 6 / 1 (avg 40.1L, p90 121L)                                                                                                                                                                                                     | `[M]`         |
| Max cyclomatic complexity         | 67 (`requestChatDataMain`, line `658`); avg 7.5, sum 390                                                                                                                                                                             | `[M]`         |
| Max cognitive complexity          | 65 (`reformater`, line `339`)                                                                                                                                                                                                        | `[M]`         |
| Max nesting depth                 | 5 (`reformater`)                                                                                                                                                                                                                     | `[M]`         |
| Imports (value / type)            | 26 (22 value / 4 type); 25 unique module targets (21 value / 4 type)                                                                                                                                                                 | `[M]`         |
| Exports (value / type)            | 12 (12 value / 7 type)                                                                                                                                                                                                               | `[M]`         |
| Fan-in (prod / test)              | 17 prod (7 value / 10 type) / 16 direct test files (14,076L, 322 cases)                                                                                                                                                              | `[M]`         |
| Module mutable bindings           | 0                                                                                                                                                                                                                                    | `[M]`         |
| Async / await                     | 18 `async` functions / 27 `await` expressions                                                                                                                                                                                        | `[M]`         |
| try-catch / console / timers      | 13 `try-catch` / 0 `console` / 0 timers                                                                                                                                                                                              | `[M]`         |
| Internal 8-line duplicates        | 4 repeated windows (sample: `1384` vs `1472`, `let url: URL;`)                                                                                                                                                                       | `[M]`         |
| Unreferenced private top-level    | 0                                                                                                                                                                                                                                    | `[M]`         |

_External package imports_: `ollama` `[M]`. Baseline commit `433a985e0d7ed342f3b24d31fbf9d1e139870ec7`.

### 2. Responsibilities & Code Locations

| Responsibility                                                                                                        | Line range(s)          | Key symbols / functions                                                                                                                                                                                                                      | ~Lines | Tag   |
| --------------------------------------------------------------------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ----- |
| Adapter argument & response contracts                                                                                 | `69-117`               | `StreamResponseChunk`, `RequestDataArgumentExtended`, `JobRequestInfo`, `requestDataResponse`                                                                                                                                                | 49     | `[M]` |
| Output token cap helpers (causes 3-file static value SCC!)                                                            | `156-181`              | `invalidOutputTokenCap`, `isOutputTokenCap`, `enforceOutputTokenCap`                                                                                                                                                                         | 26     | `[M]` |
| Prompt reshaping (`reformater`) & format naming                                                                       | `339-437`              | `reformater`, `formatName`                                                                                                                                                                                                                   | 99     | `[M]` |
| Model / slot / fallback / cache-TTL / compaction policy resolution                                                    | `446-632`              | `requestModelLookup`, `ResolvedRequestModel`, `resolveRequestModel`, `resolveJobRequestModel`, `isServerFallbackEligibleProfile`, `resolveServerFallbackProfileId`, `usesClaudeMessages`, `assumedCacheTtlMs`, `mainDynamicCompactionPolicy` | 187    | `[M]` |
| Main dispatcher: interception, credential lookup, header stripping, format switch                                     | `184-202`, `658-857`   | `parseStopStrings`, `hasOtherCustomAPI`, `requestChatDataMain`                                                                                                                                                                               | 219    | `[M]` |
| Browser/local-only job adapters (`Plugin`, `WebLLM`)                                                                  | `864-1006`             | `requestPlugin`, `requestWebLLM`                                                                                                                                                                                                             | 143    | `[M]` |
| Shared URL helpers & legacy text/completion adapters (`NovelAI`, `OobaLegacy`, `Ooba`, `Echo`, `Kobold`, `NovelList`) | `120-154`, `1008-1634` | `OobaParams`, `parseUrl`, `resolveHordeUrls`, `requestNovelAI`, `requestOobaLegacy` (raw `WebSocket`), `requestOoba`, `requestEcho`, `requestKobold`, `requestNovelList`                                                                     | 662    | `[M]` |
| `Ollama` adapter + NDJSON stream normalizer                                                                           | `204-331`, `1636-1782` | `OLLAMA_PARAMETERS`, `getOllamaThinkMode`, `formatThinkingOutput`, `normalizeFetchHeaders`, `ollamaTransportFetch`, `normalizeOllamaStreamResponse`, `requestOllama`                                                                         | 275    | `[M]` |
| `Cohere` & `Horde` (async poll/cancel) adapters                                                                       | `1784-2156`            | `requestCohere`, `requestHorde`                                                                                                                                                                                                              | 373    | `[M]` |
| Exported Kobold wire schema interfaces                                                                                | `2159-2194`            | `KoboldSamplerSettingsSchema`, `KoboldGenerationInputSchema`                                                                                                                                                                                 | 36     | `[M]` |

_Note on sibling role overlap (`request.ts` vs `requests.ts`)_: Singular `server/src/llm/request.ts` owns **single-request model resolution, prompt reformatting, and provider dispatch/adapters**, whereas plural `server/src/llm/requests.ts` owns **live request admission, SSE streaming, redaction, callbacks, observability, and job runners**. They do **not** duplicate behavior and layer cleanly (`requests.ts` -> `request.ts`), but the near-identical singular/plural filenames in the same directory create high discovery ambiguity `[J]`.

### 3. Internal Call Structure & External Dependencies

- **Internal calls** `[M]`: `requestChatDataMain` -> `hasOtherCustomAPI`, `reformater`, `formatName`, `resolveRequestModel`, `usesClaudeMessages`, plus all 11 inline provider functions and the external adapters (`requestOpenAI`, `requestOpenAIResponseAPI`, `requestOpenAILegacyInstruct`, `requestClaude`, `requestGoogleCloudVertex`). `resolveHordeUrls` / `requestOoba` / `requestKobold` -> `parseUrl`; `requestOobaLegacy` / `requestOllama` / `requestCohere` / `requestHorde` -> `isOutputTokenCap` / `enforceOutputTokenCap`.
- **Key fan-out (25 modules; 21 value / 4 type)** `[M]`:
  - _Value_: `ollama`, `server/src/llm/{anthropic,chatTemplate,credentials,google,messages,nai,shared,stringlize,transport,util}.ts`, `server/src/llm/openAI/requests.ts`, `server/src/prompt/transformers.ts`, `shared/{dynamicCompaction,llm,openai,sections}.ts`, `shared/llm/{interception,models,modelSlots,request,reverseProxy}.ts`.
  - _Type-only_: `server/src/llm/{context,settings}.ts`, `shared/database.ts`, `shared/llm/usage.ts`.
- **Key fan-in (`fanInProd=17`: 7 value / 10 type)** `[M]`:
  - _Value (7)_: `server/src/jobs/jobScope.ts`, `server/src/llm/openAI/responses.ts`, `server/src/llm/requests.ts`, `server/src/lua/bindings.ts`, `server/src/prompt/memory/memoryTaskHost.ts`, `server/src/prompt/runner.ts`, `server/src/translation/runner.ts`.
  - _Type-only (10)_: `server/src/llm/{anthropic,google,outer,toolSchemas}.ts`, `server/src/llm/openAI/{requests,shared}.ts`, `server/src/mcp/internal.ts`, `server/src/prompt/memory/host.ts`, `server/src/prompt/memory/structured/usage.ts`, `server/src/prompt/postProcess.ts`.
- **Verified 3-file static value SCC** `[M]`:
  1. `server/src/llm/request.ts:33` imports `{ requestOpenAI, requestOpenAILegacyInstruct, requestOpenAIResponseAPI }` (value) from `./openAI/requests.ts`.
  2. `server/src/llm/openAI/requests.ts:66` re-exports `{ requestOpenAIResponseAPI }` (value) from `./responses.ts`.
  3. `server/src/llm/openAI/responses.ts:11-12` imports `{ enforceOutputTokenCap, isOutputTokenCap }` (value) from `../request.ts` (used at `responses.ts:1103-1104`).
  - Moving those two pure functions (18 lines total!) to `server/src/llm/shared.ts` completely eliminates the static value cycle!
  - `inAnyEdgeSCC`: 6-file cycle adding `anthropic.ts`, `google.ts`, and `openAI/shared.ts` purely via `import type` of `RequestDataArgumentExtended`, `requestDataResponse`, `StreamResponseChunk` `[M]`.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module mutable state**: 0 — completely stateless per call `[M]`.
- **Side effects**: External HTTP/stream requests via `arg.ctx.transport`, `Ollama` SDK (`ollamaTransportFetch` routes back through `transport.fetchStream`), raw `new WebSocket(streamUrl)` in `requestOobaLegacy` (`1254`, bypassing `transport` logging/history capture!), `arg.ctx.pluginProvider`, `arg.ctx.localGeneration`, and `arg.ctx.tokenizeNum`/`parseCbs` `[M]`.
- **Credential & security boundary (`P2`/`S4`)**:
  - `requestChatDataMain` resolves credentials via `resolveCredential` (`774`), strips conflicting provider headers with `withoutOtherKeys` (`789-799`), filters remote `isFileAddress` media entries (`723-726`), and reports resolved metadata via `ctx.describe?.(...)` (`766-772`) `[M]`.
  - **Redaction boundary caveat**: `request.ts` contains **zero** redaction calls itself — its header comment (`63`) explicitly relies on `server/src/llm/requests.ts` to redact failed results, previews, notices, and thrown errors. Notably, 10 adapters (`873, 961, 1067, 1229, 1417, 1517, 1595, 1720, 1872, 1923`) return raw `headers` (including API keys!) when `arg.previewBody` is true; `requests.ts:1228` and `1817` redact those responses via `redactor.text()`, NOT `redactHeaderText()` (so an arbitrary secret in `additionalParams` headers not in `collectSecrets()` is only guarded if known to `redactor`) `[M]`. Any direct caller of `requestChatDataMain` bypassing `requests.ts` would receive unredacted fail/preview results `[J]`.
  - `requestHorde` (`2080, 2101, 2121`) passes `headers` (with `apikey`) to `arg.ctx.transport.addLog`; verified in `transport.ts:427` and `requests.ts:754, 767` that `log`/`record` redact headers and known secrets before leaving the server `[M]`.
  - `requestOllama` (`1632-1653`) mutates `arg.customURL`, `arg.key`, `arg.modelInfo.internalID` when delegating cloud requests — safe only because `resolveRequestModel` clones `modelInfo` (`520`) and `requestChatDataMain` builds a fresh `targ` (`684`) `[M]`.

### 5. Async Processing, Execution Order & Data Consistency

- **Strict dispatch ordering inside `requestChatDataMain` (`658-857`)**: `resolveRequestModel` -> wrap `ctx.tools.call` allowlist (`672-682`) -> browser-only gate (`698-708`) -> deep-copy mutable prompt arrays & strip `isFileAddress` (`713-721`) -> `applyRequestInterceptions` (`722`) -> `xcustom:::` URL check (`741-763`) -> `ctx.describe` (`766-772`) -> `resolveCredential` (`774`) -> `withoutOtherKeys` (`792-799`) -> `Cohere` early exit before `reformater` (`802-804`) -> `reformater(..., { preserveLeadingSystemMessages: claudeMessages })` (`807`) -> adapter switch (`810-851`) `[M]`.
- **Raw WebSocket state machine (`requestOobaLegacy`, `1250-1330`)**: Guards single terminal transition via `ended` flag; converts unexpected closes/parse errors into `streamController.error(...)`. Minor issue: `abortSignal?.addEventListener("abort", ...)` (`1260`, `1327`) is never removed when the socket opens/completes normally (same in `requestOllama:1744`) — if an `AbortSignal` spans retries, listeners accumulate until abort `[M]`.
- **Ollama streaming error handling (`1759-1774`)**: `new ReadableStream({ async start(controller) { for await (const chunk of response) ... } })` has no `try-catch` calling `controller.error(err)`; a mid-stream rejection from `ollama.chat` leaves the stream open and produces an unhandled promise rejection `[M]` (Web Streams ignores the promise returned by `start()`).
- **Horde polling & cancellation (`1914-2156`)**: `Promise.race([stopped, pollJob()])` (`2152`) exits promptly on abort; `cancelJob` sends `DELETE` with `cleanup: true` (exempt from `generationPosts` budget in `requests.ts:1742`). Uses `deferFirstByte` / `watchFirstByte` so first-byte timing waits until the final decisive response `[M]`.
- **Stateless `TransformStream` caveat**: `normalizeOllamaStreamResponse` (`270-331`) correctly handles JSON string escaping across chunk boundaries with `depth`, `inString`, `escaped`, though it flushes no final decoder tail (`decoder.decode()`).

### 6. Git Change Frequency, Churn & Co-Changed Files

- **30d**: 27 commits, +653 / -253 (net +400, churn 906) `[M]`.
- **90d**: 53 commits, +2,595 / -401 (net +2,194, churn 2,996) `[M]`.
- **100c**: 1 commit (+6 / -2, churn 8) `[M]`.
- **Last commit**: `8fa82f2a4` (2026-12-25T16:07:50+09:00) `[M]`.
- **Distinct co-changed files (90d)**: 356 `[M]`.
- **Top co-changes (90d)** `[M]`: `docs/structure/llm-requests.md` (25), `server/src/tests/llmRequests.test.ts` (15), `server/src/llm/requests.ts` (14), `src/ts/process/request/request.ts` (14 — 1,025L client sibling), `src/lang/en.ts` (13), `src/lang/ko.ts` (13), `server/src/llm/openAI/requests.ts` (12), `server/src/tests/llmProviderAdapters.test.ts` (12), `server/src/llm/anthropic.ts` (11), `server/src/llm/google.ts` (11), `docs/structure/self-host-server.md` (10), `server/src/llm/shared.ts` (9).
- **Conflict insight**: Actively edited alongside `requests.ts` (14 co-changes), client `request.ts` (14), and sibling provider adapters (11–12), confirming that separating legacy adapters from model resolution/dispatch reduces cross-adapter merge conflicts `[J]`.

### 7. Duplication, Dead Code & Over-Abstraction

- **Verified internal duplicates (dossier `4 repeated windows`)**: `requestOoba` (`1384-1393`) and `requestKobold` (`1472-1481`) duplicate the exact 10-line custom URL parsing/refusal block (`let url: URL; if (arg.customURL) { const parsed = parseUrl(arg.customURL); if (!parsed) return withNoFallback({ ... customModelUrlInvalid ... }); url = parsed; ... }`) `[M]`.
- **Unreferenced private top-level declarations**: 0 `[M]`.
- **Cross-file parity**: Mirrors `src/ts/process/request/request.ts` (1,025L), intentionally kept separate for browser-only (`Plugin`/`WebLLM`) vs server-side execution (`request.ts:48-57`) `[M]`.
- **Over-abstraction check**: Zero over-abstraction; functions are flat and straightforward. Main structural wart is keeping 11 provider adapters inline while Anthropic, Google, and OpenAI already live in dedicated files `[J]`.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage**: Runtime line/branch coverage not measured.
- **Direct importing tests (dossier)**: 16 files, 14,076 total lines, 322 cases `[M]`:
  - `promptRunner.replies.test.ts` (2,317L, 55, type-only), `llmRequests.jobs.test.ts` (2,245L, 52, type-only), `llmResponsesApi.test.ts` (1,362L, 41, type-only), `llmProviderAdapters.test.ts` (1,357L, 33; `rg -c`: 27), `llmStreamParsing.test.ts` (1,135L, 30; `rg -c`: 21), `llmOpenAiAdapters.test.ts` (1,053L, 23; `rg -c`: 14), `llmProviderAdapters.retries.test.ts` (877L, 22, type-only), `llmCharsetRetries.test.ts` (745L, 28, type-only), `memoryAlgorithms.test.ts` (638L, 11, type-only), `jobRequestModelPreflight.test.ts` (501L, 7), `llmGoogleTools.test.ts` (440L, 8; `rg -c`: 3), `llmProviderAdaptersHarness.ts` (411L, 2), `providerFetch.test.ts` (311L, 6), `toolSchemas.test.ts` (167L, 4) `[M]`.
- **Indirect tests verified with `rg`**: `llmLegacyFormats.test.ts` (22 cases), `llmProviderAdapters.providers.test.ts` (38), `llmProviderAdapters.profiles.test.ts` (22), `llmRequests.test.ts` (48), `llmRoutes.test.ts` (14), `translate.test.ts`, `oocRoute.test.ts` `[M]`.
- **Untested / fragile edge cases**:
  - `requestOllama` streaming error rejection (`1759-1774`, missing `try-catch`) `[M]`.
  - `requestOobaLegacy` (`1260`, `1327`) and `requestOllama` (`1744`) `abortSignal` listener cleanup on normal completion `[M]`.
  - `previewBody` redaction when `additionalParams` carries a header secret not registered in `collectSecrets()` (`requests.ts` uses `redactor.text()`, not `redactHeaderText()`) `[M]`.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. tokens**: ~20,540 tokens (`bytes / 4`) `[E]` — moderate size, clean flat functions, **but** poor discoverability due to singular `request.ts` vs plural `requests.ts` ambiguity and mixed resolution/dispatch/adapter concerns `[J]`.
- **Owning docs checked** (via `node util/docsRead.mjs`): `docs/structure/llm-requests.md` (35,949 bytes: `Scope`, `Server request layer`, `Request routing`, `Request interception`, `Response checks`, `Streaming and retries`, `Provider caching and tool replay`, `Known Hazards`) and `docs/structure/llm-credentials.md` (`--all`, 8,412 bytes) `[M]`.
- **Accuracy assessment**:
  - Accurate: `resolveRequestModel`, `resolveJobRequestModel`, `requestChatDataMain`, `usesClaudeMessages`, `assumedCacheTtlMs`, `reformater`'s `preserveLeadingSystemMessages` limitation (`llm-requests.md:380`), `Cohere` skipping `reformater` (`request.ts:802-804`), and `sourcePrompt` forwarding to OpenAI/Ollama (`request.ts:813, 816, 836`) all match source `[M]`.
  - Minor gap: `llm-requests.md` does not call out the 3-file static value SCC (`request.ts` <-> `openAI/requests.ts` <-> `openAI/responses.ts`) or `requestOobaLegacy`'s bypass of `transport` capture on WS streaming `[M]`.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction` (`P3`, starting with a tiny SCC-breaking move). No redesign is needed — `requestChatDataMain` is stateless and clean. Moving 2 tiny pure helpers eliminates the 3-file static value SCC immediately, and extracting the inline provider adapters matches the repository's existing `anthropic.ts` / `google.ts` / `nai.ts` / `openAI/` convention `[J]`.
- **Extractable Units (Functions, Types, Responsibilities)**:
  1. **SCC breaker -> `server/src/llm/shared.ts`** (or `outputCap.ts`): `isOutputTokenCap` (`162-164`), `enforceOutputTokenCap` (`167-181`), `invalidOutputTokenCap` (`156-160`). Immediately removes the value edge `openAI/responses.ts -> request.ts`!
  2. **Adapter contracts -> `server/src/llm/types.ts`** (optional, removes the 6-file `inAnyEdgeSCC` too): `RequestDataArgumentExtended` (`72-87`), `JobRequestInfo` (`93-100`), `requestDataResponse` (`106-117`), `StreamResponseChunk` re-export.
  3. **`server/src/llm/modelResolution.ts`**: `requestModelLookup`, `ResolvedRequestModel`, `resolveRequestModel`, `resolveJobRequestModel`, `isServerFallbackEligibleProfile`, `resolveServerFallbackProfileId`, `usesClaudeMessages`, `DEFAULT_ASSUMED_CACHE_MS`, `CLAUDE_HOUR_ASSUMED_CACHE_MS`, `assumedCacheTtlMs`, `mainDynamicCompactionPolicy`, `formatName` (`430-632`).
  4. **`server/src/llm/reformater.ts`**: `reformater` (`339-427`) — isolated pure function with cognitive complexity 65, ready for focused unit tests.
  5. **Inline adapters -> sibling files matching existing convention**:
     - `server/src/llm/ollama.ts` (`OLLAMA_PARAMETERS`, `getOllamaThinkMode`, `formatThinkingOutput`, `normalizeFetchHeaders`, `ollamaTransportFetch`, `normalizeOllamaStreamResponse`, `requestOllama`, `204-331`, `1636-1782`).
     - `server/src/llm/horde.ts` (`resolveHordeUrls`, `requestHorde`, `1016-1050`, `1914-2156`).
     - `server/src/llm/legacyAdapters.ts` (or individual files if large: `requestOobaLegacy`, `requestOoba`, `requestKobold`, `requestNovelList`, `requestNovelAI`, `requestCohere`, `OobaParams`, `Kobold*Schema`, shared `resolveCustomUrl` helper removing the `1384`/`1472` duplicate!).
     - Keep `requestPlugin`, `requestWebLLM`, `requestEcho` (~150L total) beside `requestChatDataMain` or in `server/src/llm/localAdapters.ts`.
  6. **Separate small bugfix PRs (not mixed into moves)**: add `try-catch` -> `controller.error` in `requestOllama` streaming (`1759-1774`), and remove `abortSignal` listeners on completion/close in `requestOobaLegacy` (`1260, 1327`) & `requestOllama` (`1744`).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `resolveCredential` -> `withoutOtherKeys` -> `Cohere` early return -> `reformater` -> adapter switch together in `requestChatDataMain` (`774-851`); splitting security header-stripping away from dispatch risks ordering drift `[J]`.
  - Do **not** rename `request.ts` or `requests.ts` as part of a pure extraction (17 + 11 prod importers, 28 test importers, doc references); consider a clearer name (e.g. `dispatch.ts` vs `registry.ts`) only if an owner-approved cross-repo cleanup occurs `[J]`.
- **Proposed File & Directory Structure**:
  ```text
  server/src/llm/
    shared.ts             # gains isOutputTokenCap, enforceOutputTokenCap, invalidOutputTokenCap (breaks SCC!)
    types.ts              # optional: RequestDataArgumentExtended, JobRequestInfo, requestDataResponse
    modelResolution.ts    # extracted: resolveRequestModel, fallback, cache TTL, compaction policy
    reformater.ts         # extracted: reformater (pure)
    ollama.ts             # extracted: Ollama adapter + NDJSON TransformStream
    horde.ts              # extracted: Horde async submit/poll/cancel adapter
    legacyAdapters.ts     # extracted: NovelAI, OobaLegacy, Ooba, Kobold, NovelList, Cohere + resolveCustomUrl
    request.ts            # slim dispatcher (~450L) + re-exports for zero breaking changes
    requests.ts           # live request registry (see paired report)
  ```
- **Dependencies Before vs After**:
  - _Before_: `request.ts` <-> `openAI/requests.ts` -> `openAI/responses.ts` -> `request.ts` (static value SCC!).
  - _After_: `request.ts` -> `{anthropic, google, ollama, horde, legacyAdapters, openAI/requests, modelResolution, reformater, shared}`; `openAI/responses.ts` -> `shared.ts` (value) + `types.ts` (type-only). **0 static value SCCs, 0 type-only SCCs** if `types.ts` is extracted.
- **Circular Dependency Prevention Strategy**: Relative `.ts` imports, `import type`, erasable TS (T1/T2). Leaf helpers live in `shared.ts` / `types.ts`; adapters never import `request.ts`.
- **Preserving Existing Public APIs**: Keep all current exports re-exported from `server/src/llm/request.ts` (`isOutputTokenCap`, `enforceOutputTokenCap`, `reformater`, `requestModelLookup`, `resolveRequestModel`, `resolveJobRequestModel`, `isServerFallbackEligibleProfile`, `resolveServerFallbackProfileId`, `usesClaudeMessages`, `assumedCacheTtlMs`, `mainDynamicCompactionPolicy`, `requestChatDataMain`, `Kobold*Schema`, and all exported types). Zero wire/format changes.
- **Phased Extraction Sequence**:
  1. **PR 1**: Move `isOutputTokenCap`, `enforceOutputTokenCap`, `invalidOutputTokenCap` to `server/src/llm/shared.ts` (re-export from `request.ts`; update `openAI/responses.ts` import). Verify 3-file static value SCC disappears!
  2. **PR 2 (bugfix, standalone)**: Fix `requestOllama` streaming error handling (`1759-1774`) and `abortSignal` listener cleanup (`1260, 1327, 1744`) with regression tests.
  3. **PR 3**: Extract `modelResolution.ts` + `reformater.ts` (re-export from `request.ts`).
  4. **PR 4**: Extract `ollama.ts`, `horde.ts`, and `legacyAdapters.ts` (deduplicating `parseUrl` customURL guard from `1384`/`1472`).
  5. **PR 5 (docs)**: Update `docs/structure/llm-requests.md` (and clarify `request.ts` vs `requests.ts` roles in one line).
- **Tests to Reinforce Beforehand**:
  - Test `requestOllama` streaming rejecting mid-stream (fails before PR 2, passes after).
  - Verify `llmOpenAiAdapters.test.ts`, `llmResponsesApi.test.ts`, `llmLegacyFormats.test.ts`, `llmStreamParsing.test.ts`, `llmProviderAdapters.test.ts`, and `jobRequestModelPreflight.test.ts` pass on every step.
- **Phase-by-Phase Verification Methods**: `pnpm check:changed`, `pnpm --silent test:agent llmProviderAdapters llmOpenAiAdapters llmResponsesApi llmStreamParsing llmLegacyFormats jobRequestModelPreflight providerFetch toolSchemas llmGoogleTools`, `pnpm --silent test:agent --changed`, `pnpm check:tests`, `rg` for changed exports, and `pnpm check:docs` after PR 5.
- **Anticipated Side Effects & Rollback Procedures**: Negligible risk for PR 1/3/4 (pure stateless moves + re-exports). Check `server/src/llm/openAI/responses.ts` imports carefully in PR 1. Rollback via clean `git revert`.
- **Tradeoffs / Drawbacks of Separation**: Adds 4–6 sibling files in `server/src/llm/` and one extra hop from `requestChatDataMain` to each adapter — though it brings parity with existing `anthropic.ts`, `google.ts`, `nai.ts`, and `openAI/`.
- **Expected Agent Efficiency Gains** `[E]`: Tasks touching one provider (e.g., Ollama or Horde) read ~150–280L (~2–3.5k tokens) instead of ~20.5k tokens (~80–85% reduction); model-resolution tasks read ~190L (~2k tokens).

### 11. Scoring Breakdown

| Category                        | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                                                              |
| ------------------------------- | ------- | ------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Necessity**                   |         |        |            |                                                                                                                                                                                                       |
| 1. Responsibility entanglement  | 25      | 17     | High       | `[M]`/`[J]` 5 distinct sub-concerns (token-cap helpers, `reformater`, model/fallback/cache-TTL resolution, `requestChatDataMain` dispatch/credentials, 11 inline provider adapters + Kobold schemas). |
| 2. Change frequency & growth    | 20      | 10     | High       | `[M]` `commits30d=27`, `commits90d=53`, `commits100c=1`, `net30d=400`, `net90d=2194` -> Active band (`8–11`).                                                                                         |
| 3. Function complexity          | 15      | 9      | High       | `[M]` `requestChatDataMain` cyc 67, `reformater` cog 65 / nest 5, 6 leaf fns >100L (`requestHorde` 243L max) -> top of Elevated band (`6–9`).                                                         |
| 4. Dependencies & coupling      | 15      | 9      | High       | `[M]` `fanOut=25` (21 val), `fanInProd=17`, `cochangeDistinct90d=356`, in **3-file static value SCC** -> top of High band (`6–9`).                                                                    |
| 5. Agent navigation cost        | 15      | 6      | High       | `[E]`/`[J]` ~20,540 est. tokens (15k–25k band), flat structure offset by singular/plural naming ambiguity with `requests.ts` and mixed adapters.                                                      |
| 6. File size                    | 10      | 4      | High       | `[M]` 2,194 lines -> `2,000–2,499` band (4).                                                                                                                                                          |
| **Necessity Total**             | **100** | **55** | **High**   | `17 + 10 + 9 + 9 + 6 + 4 = 55` -> **P3** (tiny SCC fix is easily decoupled).                                                                                                                          |
| **Risk**                        |         |        |            |                                                                                                                                                                                                       |
| 1. Data consistency & loss risk | 25      | 12     | High       | `[M]`/`[J]` Stateless transforms (no DB writes), but mistakes in token caps, `isFileAddress`, credential/header stripping, or `previewBody` affect correctness/billing/security.                      |
| 2. Shared state & side effects  | 20      | 12     | High       | `[M]` 0 module mutable bindings, offset by external HTTP/SDK/raw `WebSocket` I/O and credential-routing security boundary (`P2`/`S4`).                                                                |
| 3. Lack of tests                | 20      | 5      | High       | `[M]` 16 direct test files (14,076L, 322 cases) + strong indirect provider suites; minor gaps in `requestOllama` stream errors & abort listener cleanup; runtime coverage unmeasured.                 |
| 4. Async & order dependencies   | 15      | 8      | High       | `[M]` `asyncFnCount=18`, `awaitCount=27`, Horde submit/poll/race/cancel, OobaLegacy WS `ended` guard, strict dispatch ordering -> `6–9` band.                                                         |
| 5. Impact on external APIs      | 10      | 6      | High       | `[M]` `fanInProd=17`, 12 exports, owns wire formats for 11 providers & shared adapter contract.                                                                                                       |
| 6. Circular dependency risk     | 10      | 5      | High       | `[M]` Verified 3-file static value SCC (`openAI/requests.ts` -> `openAI/responses.ts` -> `request.ts` via `isOutputTokenCap`/`enforceOutputTokenCap`) -> `4–5` band.                                  |
| **Risk Total**                  | **100** | **48** | **High**   | `12 + 12 + 5 + 8 + 6 + 5 = 48`.                                                                                                                                                                       |
