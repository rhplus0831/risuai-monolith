## `server/src/llm/openAI/requests.ts`

> [!IMPORTANT]
> **Cross-Validation Note**: Priority calibration note (main-agent final review): numeric Necessity (61) and Risk (49) sit in the P3 band by strict threshold; promoted to **P2** via documented qualitative override because of severe complexity (`cog=701`, 31-level chained ternary), 3-file static value SCC membership, and verified live divergence between duplicated tool-call loops (`requestHTTPOpenAI` vs `wrapToolStream`). Coordinate `stopsToolLoop` and `autofillRequestUrl` dedup in existing `server/src/llm/shared.ts`.

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Structural redesign`
- **Priority**: `P2` _(score `Necessity 61 / Risk 49`; assigned `P2` rather than `P3` due to severe complexity `cog=701`/`cyc=165`/`nesting=31`, the 3-file static value SCC caused by the barrel re-export at `:66`, and a live validation divergence in the duplicated 48-line tool-call loop requiring unified upfront design)_
- **Necessity**: **61 / 100** | **Risk**: **49 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                         | Value                                | Tag   | Notes                                                                                                                                                                                                                                    |
| ------------------------------ | ------------------------------------ | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Total lines                    | 1,564                                | `[M]` | Dossier baseline (`433a985e0`)                                                                                                                                                                                                           |
| Code / Comment / Blank         | 1,473 / 47 / 44                      | `[M]` | Dossier                                                                                                                                                                                                                                  |
| Bytes                          | 66,900                               | `[M]` | Dossier                                                                                                                                                                                                                                  |
| Estimated tokens (`bytes / 4`) | ~16,725                              | `[E]` | Dossier `estTokensChars4`                                                                                                                                                                                                                |
| Named fns / All callables      | 22 / 40                              | `[M]` | Dossier                                                                                                                                                                                                                                  |
| Max function                   | `requestOpenAI` — 670 L (`:161-830`) | `[M]` | Also `requestHTTPOpenAI` 254 L, `wrapToolStream` 203 L, `getTranStream` 154 L                                                                                                                                                            |
| Max cyclomatic                 | 165 (`requestOpenAI`, `:161`)        | `[M]` | Sum 398, avg 18.09; **note AST blind spot**: `getTranStream` (`:1207`) and `wrapToolStream` (`:1362`) report `cyc=1/cog=0` because logic sits inside `new TransformStream({...})` / `new ReadableStream({ async start(...) })` callbacks |
| Max cognitive                  | **701** (`requestOpenAI`)            | `[M]` | Extreme score dominated by a **31-level chained ternary** at `:484-547` (triangular nesting sum alone = `1+2+...+31 = 496` `[E]`!) plus branching in Mistral/builder                                                                     |
| Max nesting                    | **31** (`requestOpenAI`)             | `[M]` | Direct result of the 31-branch `model:` ternary at `:484-547`                                                                                                                                                                            |
| Imports (value / type)         | 18 (16 / 2)                          | `[M]` | 17 unique internal paths (15 value, 2 type-only) + `node:crypto`                                                                                                                                                                         |
| Exports (value / type)         | 4 / 0                                | `[M]` | `requestOpenAI`, `requestHTTPOpenAI`, `requestOpenAILegacyInstruct`, plus re-export `requestOpenAIResponseAPI` (`:66`)                                                                                                                   |
| Fan-in (prod / test)           | 1 / 0 (direct)                       | `[M]` | Prod: `server/src/llm/request.ts`; **0 direct test imports**, but heavy indirect test coverage via `requestChatDataMain` (see §8)                                                                                                        |
| Module mutable bindings        | 0                                    | `[M]` | Zero module-level mutable state                                                                                                                                                                                                          |
| Async fns / `await` count      | 9 / 25                               | `[M]` | Dossier                                                                                                                                                                                                                                  |
| Duplicate 8-line windows       | 32 (dossier) / 49 (raw trimmed)      | `[M]` | Centered on the copy-pasted tool-call loop in `requestHTTPOpenAI` (`:934-985`) vs `wrapToolStream` (`:1439-1492`), plus `previewBody` (`:772-777` vs `:815-820`)                                                                         |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                                                         | Line Range(s) | Key Symbols                                                                                                                                                           | Approx. Lines | Tag   |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Barrel re-export of Responses API                                                                                                      | `:66`         | `requestOpenAIResponseAPI`                                                                                                                                            | 1             | `[M]` |
| URL, flex-tier, cache-point, streaming-usage & tool-loop helpers                                                                       | `:68-154`     | `isOfficialOpenAIURL`, `shouldUseOpenAIFlexProcessing`, `isOpenRouterURL`, `normalizeToolCalls`, `stopsToolLoop`, `sanitizeChatCachePoints`, `supportsStreamingUsage` | 87            | `[M]` |
| Prompt/message normalization, `<tool_call>` replay decoding, DeepSeek/Ooba rules, bias tokenization, OpenRouter `risu/free` discovery  | `:161-365`    | `requestOpenAI`, inner `processToolCalls` (`:172-243`)                                                                                                                | 205           | `[M]` |
| Mistral Chat Completions adapter (role conversion + buffered request)                                                                  | `:367-479`    | inline branch in `requestOpenAI`                                                                                                                                      | 113           | `[M]` |
| OpenAI/OpenRouter/NanoGPT Chat body builder, 31-branch legacy model alias ternary, URL autofill, headers, caching, streaming handshake | `:481-830`    | inline in `requestOpenAI` (model ternary `:484-547`, `autofillRequestUrl` `:696-708`, `pipeTo` `:810`)                                                                | 350           | `[M]` |
| Buffered Chat/Completions execution & recursive tool-call loop with retry/alert                                                        | `:841-1094`   | `requestHTTPOpenAI`, inner `processTextResponse`                                                                                                                      | 254           | `[M]` |
| Legacy Completions instruct adapter (`gpt-3.5-turbo-instruct` / NanoGPT)                                                               | `:1101-1196`  | `requestOpenAILegacyInstruct`                                                                                                                                         | 96            | `[M]` |
| SSE `TransformStream` parser (deltas, reasoning, `<think>`, `extractJSON`, usage-once)                                                 | `:1207-1360`  | `getTranStream`, inner `applyLines`, `emit`, `reportLatestUsage`                                                                                                      | 154           | `[M]` |
| Streaming tool-call loop wrapper & follow-up retry/prefix assembly                                                                     | `:1362-1564`  | `wrapToolStream`, inner `extractThoughts`                                                                                                                             | 203           | `[M]` |

`[J]` Five distinct responsibilities (plus a cycle-inducing barrel re-export) are packed into one file, with the 670-line `requestOpenAI` mixing normalization, Mistral, OpenAI body building, and streaming dispatch.

### 3. Internal Call Structure & External Dependencies

- **Internal call graph `[M]`**:
  - `requestOpenAI` -> `shouldUseOpenAIFlexProcessing`, `isOpenRouterURL`, `sanitizeChatCachePoints`, `supportsStreamingUsage`, `requestHTTPOpenAI`, `getTranStream`, `wrapToolStream`.
  - `requestHTTPOpenAI` -> `normalizeToolCalls`, `stopsToolLoop`, recursively `requestHTTPOpenAI` (`:998`).
  - `wrapToolStream` -> `normalizeToolCalls`, `stopsToolLoop`, `getTranStream` (`:1542`).
  - `requestOpenAILegacyInstruct` is standalone (calls `getOpenAIRequestKey`, `applyParameters`, `applyAdditionalParameters`, `fetchBuffered`).
- **Fan-out `[M]`**: 17 internal paths (15 value, 2 type-only: `./types.ts`, `../request.ts`) + `node:crypto` (`randomUUID`).
- **Fan-in `[M]`**: Prod = 1 (`server/src/llm/request.ts:33`, importing `requestOpenAI`, `requestOpenAILegacyInstruct`, `requestOpenAIResponseAPI`). Also referenced conceptually in `server/src/llm/toolSchemas.ts:67` ("Mirrors `openAI/requests.ts` `requestOpenAI`'s `body.tools` assignment").
- **Cycles `[M]`**:
  - **3-file static value SCC**: `server/src/llm/openAI/requests.ts` -> value re-export `export { requestOpenAIResponseAPI } from "./responses.ts"` (`:66`) -> `server/src/llm/openAI/responses.ts:10-15` value-imports `enforceOutputTokenCap`, `isOutputTokenCap` from `../request.ts` -> `server/src/llm/request.ts:33` value-imports from `./openAI/requests.ts`!
  - **6-file any-edge SCC**: adds `anthropic.ts`, `google.ts`, `openAI/shared.ts` via `import type` from `../request.ts`.
  - **Key insight `[M]`**: `openAI/requests.ts` itself has **only** `import type` from `../request.ts` (`:20`). The entire 3-file static value SCC disappears immediately once `llm/request.ts` imports `requestOpenAIResponseAPI` directly from `./openAI/responses.ts`.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable bindings `[M]`**: 0.
- **Input / argument mutations & side effects `[M]`**:
  - Mutates `arg.bias` in place (`:317`, `:322`, `:328`).
  - Mutates `formatedChat[i]` objects in place (`:263`, `:266`, `:273`, `:282`, `:284-288`, `:295`, `:354`).
  - Mutates `dat.choices[0].message.tool_calls` (`:913-914`) and `body.messages` across recursive/looped tool rounds (`:920-992`, `:1432-1501`), and `body.stream` (`:747`, `:753`).
  - Mutates `m.content = m.content.trim()` inside `requestOpenAILegacyInstruct` (`:1113`).
  - Side effects via `arg.ctx`: HTTP calls (`requestProviderStream`, `fetchBuffered`), MCP tools (`tools.attempt`, `tools.decode`, `tools.call`, `tools.encode`), `strongBan`, `tokenizeNum`, `reportUsage`, `reportRetry`, `alertError`, `randomUUID`.
- **Try/catch blocks `[M]`**: 10. Zero direct `fetch`/`fs`/timers/DOM/`console`.

### 5. Async Processing, Execution Order & Data Consistency

- **Streaming pipes `[M]`**: Both initial streaming (`:810`) and tool follow-up streaming (`:1539`) call `body!.pipeTo(transtream.writable).catch(() => {})` — the `.catch(() => {})` prevents unhandled rejection crashes while letting readable errors propagate to the consumer.
- **Usage-once invariant `[M]`**: In `getTranStream` (`:1224`, `:1230-1233`, `:1303`, `:1353`), `latestUsage` replaces (never sums) per-chunk cumulative `usage` and emits once at EOF (including after `[DONE]`) or immediately before throwing a provider `error` event, preventing double-counting.
- **Tool-loop recursion & retry `[M]`**:
  - `requestHTTPOpenAI` (`:995-1009`) recurses on itself per tool round with `do..while` retrying up to `db.requestRetrys` via `sleep(toolRetryDelay(attempt), arg.abortSignal)`; stops immediately on `resRec.noRetry` or `stopsToolLoop(error, arg)`.
  - `wrapToolStream` (`:1505-1539`) retries streaming handshake similarly, throws on `failureStatus === 200 || undefined || !keepsToolRounds(arg)` (unless aborted), else alerts and closes keeping accumulated `prefix`.
  - DeepSeek reasoning separation (`:1405-1416`): uses structured `__reasoning` when present so literal `<Thoughts>` quoted in assistant text are preserved.
- **Data consistency `[J]`**: No direct DB writes, but `arg.rememberToolUsage` emits `<tool_call>` markers persisted in chat replies, and `noRetry` flags prevent re-executing side-effecting MCP tools after partial completion.
- **Ordering sensitivity `[M]`**: `applyAdditionalParameters` (`:736`) runs before `normalizeGPT5Sampling` (non-proxy, `:737-739`), `sanitizeChatCachePoints` (`:740`), `limitCacheControls(body, false)` (`:741`), and forced `body.stream = false` (`:746-748`). Changing this order breaks custom parameter overrides and cache-marker caps.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git stats `[M]`** (last commit `641b45f20`, 2026-12-25):
  - `30d`: **18 commits**, +324 / -141 (net +183, churn 465).
  - `90d`: **34 commits**, +1,967 / -403 (net +1,564, churn 2,370).
  - `100c`: 0 commits.
  - `cochangeDistinct90d`: **180 distinct files**.
- **Top co-changed files (90d) `[M]`**: `docs/structure/llm-requests.md` (20), `server/src/llm/anthropic.ts` (17), `server/src/llm/openAI/responses.ts` (17), `server/src/llm/google.ts` (15), `server/src/tests/llmProviderAdapters.test.ts` (13), `server/src/llm/request.ts` (12), `server/src/llm/shared.ts` (8), `server/src/tests/llmStreamParsing.test.ts` (7), `server/src/llm/requests.ts` (7), `server/src/tests/llmOpenAiAdapters.test.ts` (6).
- **Conflict pattern `[J]`**: Frequently edited together with `anthropic.ts`, `responses.ts`, and `google.ts` for cross-provider changes (usage reporting, cache controls, tool replay, retries, `keepsToolRounds`).

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal duplication — verified `[M]`**:
  - **Tool-call execution loop (48–54 L, copy-pasted)**: `requestHTTPOpenAI` (`:926-991`) vs `wrapToolStream` (`:1436-1499`).
    - **Live behavioral divergence verified `[M]`**: `requestHTTPOpenAI:928-933` checks `!toolCall.function || !toolCall.function.name || toolCall.function.arguments === undefined || toolCall.function.arguments === null`, whereas `wrapToolStream:1438` checks only `!toolCall.function?.name`! (So `undefined` arguments in streaming hit `JSON.parse(undefined)` -> `"Tool call failed with error: SyntaxError..."` instead of `"Tool call failed: malformed tool call payload"`.)
  - **Preview return object**: `:772-782` (streaming) vs `:815-825` (buffered) return identical `JSON.stringify({ url: replacerURL, body, headers })`.
  - **Retry backoff check**: `:1003-1009` vs `:1524-1530`.
- **Cross-file duplication — verified `[M]`**:
  - `stopsToolLoop` (`:102-109`) is copy-pasted inline in `server/src/llm/anthropic.ts:131-136`.
  - `db.autofillRequestUrl` URL-suffix normalization (`:696-708`) is duplicated in `server/src/llm/anthropic.ts:205-217` (for `/messages`) and `server/src/llm/openAI/responses.ts:217`.
- **Unreferenced private top-level decls `[M]`**: 0.
- **Anti-pattern (not over-abstraction) `[M]`**: 31-level nested ternary at `:484-547` should be a flat `LEGACY_OPENAI_MODEL_IDS` `Record<string, string>`.

### 8. Test Coverage & Regression Risks

- **Direct tests `[M]`**: 0 files import `server/src/llm/openAI/requests.ts` directly.
- **Indirect integration tests verified via `rg` `[M]`** (exercised through `requestChatDataMain` in `server/src/llm/request.ts` and `createLlmRequests`):
  - `server/src/tests/llmOpenAiAdapters.test.ts` (1,054 L, 23 `it()` calls): permanent vs retryable failure classification, literal markers & empty arguments, multi-block tool text, GPT-5 sampling normalization, DeepSeek V4 thinking & `reasoning_effort`, OpenRouter `cache_control`, streaming usage.
  - `server/src/tests/llmStreamParsing.test.ts` (1,136 L, 29 `it()` calls; OpenAI suite `:355-620`): legacy text choices, `multiGen` cumulative streams, reasoning across tool rounds, streamed `extractJSON` (partial/fenced/array), tool-only DeepSeek think-tag answers, SSE malformed lines & UTF-8 byte splits.
  - `server/src/tests/llmProviderAdapters.test.ts` (1,358 L, 33 `it()` calls): OpenAI buffered/streaming/no-Content-Type, JSON schema & CBS extraction, tool round-trip & remembered `<tool_call>` decoding, Mistral, legacy instruct, `multiGen` refusal with tools, prototype-safe additional params, `keepsToolRounds`.
  - `server/src/tests/llmProviderAdapters.retries.test.ts` (878 L, 22 `it()` calls; OpenAI/Responses suite `:313-453`): retries after tool calls.
  - `server/src/tests/llmProviderAdapters.profiles.test.ts` (950 L, 24 `it()` calls): OpenRouter `risu/free` discovery, headers.
  - `server/src/tests/llmProviderAdapters.providers.test.ts` (1,786 L, 48 `it()` calls): NanoGPT Legacy (`:1733`).
  - Also `llmRequests.jobs.test.ts:1184` and `generationJobs.handoffs.test.ts:1077` reference `openai_basic` interceptor.
- **Gaps & risks `[J]`**:
  - No test specifically pins the `wrapToolStream:1438` vs `requestHTTPOpenAI:928-933` malformed-arguments divergence (`arguments: undefined | null`).
  - `requestOpenAILegacyInstruct` malformed success payload (`choices[0].text` missing throws per JSDoc `:1099`) and error-event-after-usage in `getTranStream` have limited explicit direct coverage.
  - Refactoring the internal functions is well-guarded by the indirect suites, though adding a focused test for `executeToolCalls` (malformed args, missing tool, empty text, `stopsToolLoop`) before unifying is cheap insurance.
- **Coverage note**: Runtime line/branch coverage not measured (no coverage run in scope).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost `[E]`/`[J]`**: ~16,725 est. tokens (`66,900` bytes). Fits in two reads, _but_ `requestOpenAI` spans 670 L with the 63-line nested ternary (`:484-547`) and two distant copies of the tool loop (`:926-991` and `:1436-1499`). Furthermore, AST summaries misreport `getTranStream` and `wrapToolStream` as `cyc=1, cog=0` due to stream callback nesting.
- **Owning guide checked `[M]`**: `docs/structure/llm-requests.md` (`Scope`, `Server request layer`, `Provider responses and tools`, `Invariants`, `Tests`, `Known Hazards`).
  - **Accurate**: `Server request layer` (`:62-64` correctly places Chat/legacy Instruct in `openAI/requests.ts`, Responses in `openAI/responses.ts`, shared `SseLines`), `Provider responses and tools` (`:176-190` matches `normalizeToolCalls`, `stopsToolLoop`, DeepSeek `reasoning_content`, quoted `<Thoughts>`), `Known Hazards` (`:382-386` matches `ProviderResponseError`).
  - **Stale / missing `[M]`**: Guide does not mention the barrel re-export `export { requestOpenAIResponseAPI }` (`openAI/requests.ts:66`) or the resulting 3-file static value SCC; also `openAI/requests.ts` header comment (`:46-47`) claims Responses API is re-exported here (true today, should be updated when removed).

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Structural redesign`. Not for line-count dogma — to eliminate the real structural defects verified in source: (1) `cog=701`/`nesting=31` from the legacy model ternary, (2) the 3-file static value SCC caused solely by line `:66`, (3) the duplicated 48-line tool-call loop with live validation divergence (`:928-933` vs `:1438`), and (4) the 670-line `requestOpenAI` interleaving Mistral, normalization, OpenAI body building, and streaming dispatch.
- **Extractable Units**:
  1. `server/src/llm/openAI/chatStream.ts` — Move `getTranStream` (`:1207-1360`), `wrapToolStream` (`:1362-1564`), and `extractThoughts` (`:1376-1386`).
  2. `server/src/llm/openAI/toolLoop.ts` — Extract unified `executeOpenAIToolCalls(toolCalls, messages, arg)` replacing BOTH `:926-991` and `:1436-1499` (adopting the stricter `:928-933` malformed check so streaming & buffered match), plus `normalizeToolCalls` (`:94-99`) and `stopsToolLoop` (`:102-109` — candidate to share with `anthropic.ts` via `server/src/llm/shared.ts` or `toolLoop.ts`!).
  3. `server/src/llm/openAI/chatPayload.ts` — Move `LEGACY_OPENAI_MODEL_IDS` map (replacing `:484-547`), `isOfficialOpenAIURL`, `shouldUseOpenAIFlexProcessing`, `isOpenRouterURL`, `sanitizeChatCachePoints`, `supportsStreamingUsage`, `processToolCalls` (`:172-243`), and message preparation (`:245-365`) + Mistral adapter (`:367-479`).
  4. `server/src/llm/openAI/legacyInstruct.ts` (optional) — Move `requestOpenAILegacyInstruct` (`:1101-1196`).
  5. **SCC break** — Remove `export { requestOpenAIResponseAPI } from "./responses.ts"` (`:66`); import it directly in `server/src/llm/request.ts:33` from `./openAI/responses.ts`.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `applyAdditionalParameters` -> `normalizeGPT5Sampling` -> `sanitizeChatCachePoints` -> `limitCacheControls(body, false)` -> forced `body.stream = false` together in one body-finalization function (`:736-748`); order is contract-critical.
  - Keep `applyLines` and `latestUsage` / `reportLatestUsage` inside `getTranStream` so usage is guaranteed to emit once per response body.
- **Proposed File & Directory Structure**:
  ```text
  server/src/llm/openAI/
    requests.ts        (orchestrator: requestOpenAI, requestHTTPOpenAI; ~300-400 L)
    responses.ts       (unchanged; imported directly by llm/request.ts)
    chatPayload.ts     (model alias map, message normalization, Mistral adapter, cache/usage helpers)
    chatStream.ts      (getTranStream, wrapToolStream)
    toolLoop.ts        (normalizeToolCalls, executeOpenAIToolCalls, stopsToolLoop reuse)
    legacyInstruct.ts  (optional: requestOpenAILegacyInstruct)
    shared.ts          (existing)
    types.ts           (existing)
  ```
- **Dependencies Before vs After**:
  - Before: `llm/request.ts <-> openAI/requests.ts -> openAI/responses.ts -> llm/request.ts` (3-file static value SCC!).
  - After: `llm/request.ts -> openAI/requests.ts -> { chatPayload.ts, chatStream.ts, toolLoop.ts, openAI/shared.ts }` and `llm/request.ts -> openAI/responses.ts` (still value cycle only if `responses.ts` value-imports `enforceOutputTokenCap`/`isOutputTokenCap` from `llm/request.ts` — **check**: move those two tiny helpers out of `llm/request.ts` into `llm/shared.ts` or `llm/openAI/shared.ts` to make `responses.ts <-> request.ts` acyclic too!).
- **Circular Dependency Prevention Strategy**: Remove barrel re-export `:66`, keep `import type` for `../request.ts` across all `openAI/*.ts` files, and optionally lift `enforceOutputTokenCap`/`isOutputTokenCap` from `llm/request.ts` into `llm/shared.ts` so `responses.ts` has zero value imports from `llm/request.ts`. Keep relative `.ts` imports and erasable TS (`STRUCTURE.md` T1/T2).
- **Preserving Existing Public APIs**: Update only `server/src/llm/request.ts:33` (and JSDoc `:651-652`) for `requestOpenAIResponseAPI` (`rg` confirmed `request.ts` is the sole prod importer). Keep `requestOpenAI`, `requestHTTPOpenAI`, and `requestOpenAILegacyInstruct` exported from `server/src/llm/openAI/requests.ts` with identical signatures and `bodyIntercepter` names (`mistral`, `openai_streaming`, `openai_basic`, `openai_tool`).
- **Phased Extraction Sequence**:
  1. **PR 1 (Zero behavior change, huge win)**: Replace `:484-547` nested ternary with `LEGACY_OPENAI_MODEL_IDS` `Record<string, string>` (drops `maxCognitive` from ~701 to ~200 `[E]` and `maxNesting` from 31 to ~6 `[E]`); remove `:66` re-export and update `llm/request.ts:33` + comment `:652`.
  2. **PR 2 (Bug-class elimination)**: Extract `executeOpenAIToolCalls` in `toolLoop.ts`, unifying `:926-991` and `:1436-1499` (with regression test for `arguments: undefined | null` in streaming path first — confirm expected error message!). Also optionally share `stopsToolLoop` in `server/src/llm/shared.ts` (for `anthropic.ts` too).
  3. **PR 3 (Cohesive module splits)**: Extract `chatStream.ts` (`getTranStream`, `wrapToolStream`), then `chatPayload.ts` (normalization + Mistral + helpers), and update `docs/structure/llm-requests.md` + `server/src/llm/toolSchemas.ts:67` comment if `body.tools` moves.
- **Tests to Reinforce Beforehand**:
  - Add a streaming tool-call test in `llmOpenAiAdapters.test.ts` or `llmStreamParsing.test.ts` covering `arguments: undefined` / `null` (verifying unified malformed-payload handling).
  - Add a case checking `getTranStream` emits `latestUsage` exactly once when an `error` event follows a chunk carrying `usage`.
  - Verify `requestOpenAILegacyInstruct` malformed success payload behavior (currently throws).
- **Phase-by-Phase Verification Methods**: `pnpm check:changed`, `pnpm --silent test:agent server/src/tests/{llmOpenAiAdapters,llmStreamParsing,llmProviderAdapters,llmProviderAdapters.retries,llmProviderAdapters.profiles,llmProviderAdapters.providers,llmResponsesApi,llmRequests.jobs,toolSchemas}.test.ts`, `pnpm --silent test:agent --changed`, and `pnpm check:docs` for guide updates.
- **Anticipated Side Effects & Rollback Procedures**:
  - Subtle risk in PR 2 if any test expects `"SyntaxError"` string instead of `"malformed tool call payload"` on streaming `arguments: undefined`.
  - Risk in PR 3 if `body.messages` mutation semantics change (keep mutating the same `body.messages` array passed across rounds).
  - Clean per-PR revert; zero wire/DB changes.
- **Tradeoffs / Drawbacks of Separation**: Splits one 1,564 L file into 4–5 files (~250–400 L each), adding 2–3 extra file hops when tracing a single OpenAI Chat request end-to-end. Worthwhile here because `cog=701`, the 3-file value SCC, and the divergent duplicated tool loop are concrete defects — stop at 4 files rather than fragmenting single helpers.
- **Expected Agent Efficiency Gains `[E]`**: Drops `requests.ts` from ~16.7k est. tokens to ~3.5k–4.5k est. tokens (~73–79% reduction when reading the orchestrator alone); streaming-only edits read ~3.5k tokens (`chatStream.ts`) and tool-loop edits read ~1.5k tokens (`toolLoop.ts`) instead of 16.7k tokens.

### 11. Scoring Breakdown

| Dimension           | Category                            | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                                                                               |
| ------------------- | ----------------------------------- | ------- | ------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | Responsibility entanglement         | 25      | 17     | High       | `[J]`/`[M]` 5 distinct sub-concerns (normalization/replay, Mistral adapter, OpenAI body builder, buffered + legacy instruct, SSE parser + streaming tool loop) plus barrel re-export.                                  |
| Necessity           | Change frequency and growth rate    | 20      | 10     | High       | `[M]` `commits30d=18` (Active 8–11 band), `commits90d=34`, `churn30d=465`, `churn90d=2,370`.                                                                                                                           |
| Necessity           | Function complexity                 | 15      | 15     | High       | `[M]` `requestOpenAI` 670 L, `maxCyclomatic=165` (>140), `maxCognitive=701` (>250!), `maxNesting=31`; `requestHTTPOpenAI` 254 L (`cyc=54/cog=130`); `wrapToolStream`/`getTranStream` have hidden callback complexity.  |
| Necessity           | Dependencies and coupling           | 15      | 9      | High       | `[M]` `fanOut=17`, `fanInProd=1`, 3-file static value SCC (`openAI/requests.ts`, `openAI/responses.ts`, `llm/request.ts`), `cochangeDistinct90d=180`.                                                                  |
| Necessity           | Agent navigation cost               | 15      | 7      | High       | `[E]`/`[M]` ~16.7k est. tokens, 670 L `requestOpenAI`, 63 L ternary, distant duplicated tool loops, AST blind spots in stream callbacks.                                                                               |
| Necessity           | File size                           | 10      | 3      | High       | `[M]` 1,564 lines (1,500–1,999 band).                                                                                                                                                                                  |
| **Necessity Total** |                                     | **100** | **61** | **High**   | `17 + 10 + 15 + 9 + 7 + 3 = 61`                                                                                                                                                                                        |
| Risk                | Data consistency and loss risk      | 25      | 8      | High       | `[J]`/`[M]` No direct DB writes; manages external MCP tool side effects, `noRetry` deduplication, `<tool_call>` replay encoding, and usage-once accounting.                                                            |
| Risk                | Shared state and side effects       | 20      | 11     | High       | `[M]` 0 module mutable bindings, mutates `arg.bias`, `formatedChat[i]`, `dat.choices[0].message.tool_calls`, `body.messages`; transport/tool I/O, `randomUUID`, 10 `try/catch`.                                        |
| Risk                | Lack of tests                       | 20      | 6      | High       | `[M]` 0 direct test imports, but rich indirect coverage across 6+ suites (`llmOpenAiAdapters`, `llmStreamParsing`, `llmProviderAdapters*`); minor gap on `wrapToolStream:1438` divergence & legacy malformed response. |
| Risk                | Asynchronous and order dependencies | 15      | 11     | High       | `[M]` 9 async / 25 awaits, `pipeTo` streams, recursive async tool loop, retry backoff + abort, `latestUsage` emission timing, `applyAdditionalParameters` ordering.                                                    |
| Risk                | Impact on external APIs             | 10      | 8      | High       | `[M]` `fanInProd=1`, but defines OpenAI/OpenRouter/NanoGPT/Mistral wire contracts, `StreamResponseChunk` metadata (`__reasoning`/`__tool_calls`/`__usage`), and `bodyIntercepter` names.                               |
| Risk                | Circular dependency risk            | 10      | 5      | High       | `[M]` 3-file static value SCC (band 4–5), though trivially breakable by deleting barrel re-export `:66`.                                                                                                               |
| **Risk Total**      |                                     | **100** | **49** | **High**   | `8 + 11 + 6 + 11 + 8 + 5 = 49`                                                                                                                                                                                         |
