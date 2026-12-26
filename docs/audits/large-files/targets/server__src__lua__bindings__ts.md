## `server/src/lua/bindings.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P2`
- **Necessity**: **61 / 100** | **Risk**: **62 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                               | Value                                                                                                                                                        | Tag           |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| Total lines (code / comment / blank) | `2,450` (`2,284` / `147` / `19`)                                                                                                                             | `[M]`         |
| Bytes / Est. tokens (`bytes / 4`)    | `111,410` / `~27,853`                                                                                                                                        | `[M]` / `[E]` |
| Callable / Named functions           | `234` / `171` (`5` >50L, `3` >100L, `2` >200L incl. factory)                                                                                                 | `[M]`         |
| Max function (factory vs inner)      | Factory: `createLuaBindings` (`480–2450`, `1,971L`, `cyc=11`, `cog=11`); inner max: `runRequest` (`1291–1491`, `201L`, `cyc=15`)                             | `[M]`         |
| Max cyclomatic (name, line)          | `26` (`writeChat`, `612–706`, `95L`)                                                                                                                         | `[M]`         |
| Avg / Sum cyclomatic                 | `3.44` / `589`                                                                                                                                               | `[M]`         |
| Max cognitive (name)                 | `24` (`llmMain`, `1526–1626`, `101L`)                                                                                                                        | `[M]`         |
| Max nesting depth                    | `3`                                                                                                                                                          | `[M]`         |
| Imports (value / type-only)          | `42` (`28` value / `14` type-only — `shared/cbs/evaluator.ts` imported once as type `:3` and once as value `:83`); `2` external (`node:crypto`, `node:util`) | `[M]`         |
| Exports (value / type-only)          | `5` value / `6` type                                                                                                                                         | `[M]`         |
| Fan-in (prod / test)                 | `7` prod (`6` value / `1` type) / `9` direct test files (`9,156L`, `226` cases)                                                                              | `[M]`         |
| Module mutable / rune bindings       | `1` (`withheldNoticeSent = new WeakSet<RunningJob>()`, `:120`) / `0` runes                                                                                   | `[M]`         |
| Async functions / `await` count      | `40` / `46`                                                                                                                                                  | `[M]`         |
| Duplicate 8-line windows (internal)  | `0` repeated windows                                                                                                                                         | `[M]`         |

### 2. Responsibilities & Code Locations

| Responsibility                                                                        | Line Range(s)            | Key Symbols                                                                                                                                                                                                                                                                                       | Approx. Lines | Tag   |
| ------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Error class, timeout constant, withheld-plugin tracker, public types & pure helpers   | `105–456`                | `LuaJobFatalError`, `IMAGE_CALLBACK_TIMEOUT_MS`, `withheldNoticeSent`, `LuaBindingDeps`, `LuaWorkingCopy`, `applyGlobalLoreChange`, `createTextReads`, `LuaBindingServices`, `LuaBindings`, `OptionalQuestionResult`, `sha256Hex`, `mediaKey`, `mimeOf`, `chatVarText`, `luaText`, `untilAborted` | `352`         | `[M]` |
| Fatal latch, abort fence, chat read view, `writeChat`, generation lock & `setChatVar` | `480–745`, `2388–2449`   | `latch`, `fence`, `liveChat`, `engineChat`, `acceptReadView`, `refreshAll`, `writeChat`, `touchesGenerating`, `setChatVar`, `withChatReadView`, `withWorking`                                                                                                                                     | `328`         | `[M]` |
| CBS host wiring, embeddings & similarity search                                       | `747–822`, `1632–1670`   | `cbsHost`, `latched`, `evaluator`, `scriptPersonaPrompt`, `scriptEvaluator`, `quoted`, `parse`, `embeddingEnv`, `similarity`, `activateJobLore`                                                                                                                                                   | `115`         | `[M]` |
| Revision-checked character, lore & persona patching                                   | `826–937`                | `writeResourcePatch`, `patchCharacter`, `setCharacterText`, `personaPrompt`, `patchPersonaPrompt`                                                                                                                                                                                                 | `112`         | `[M]` |
| Access predicates, tokenize & message projection helpers                              | `939–996`, `1672–1686`   | `isSafe`, `isSafeOrEdit`, `isLow`, `tokenize`, `messages`, `project`, `roleOf`, `fullChatMessages`, `replaceCopyMessage`, `lastMessageOf`                                                                                                                                                         | `73`          | `[M]` |
| Job channel questions & callbacks                                                     | `999–1122`               | `ask`, `askOptional`, `tryCallback`, `callback`                                                                                                                                                                                                                                                   | `124`         | `[M]` |
| Inlay image/audio/signature read, write, claim & generation                           | `1125–1243`              | `isImageInlay`, `usableImage`, `answeredInlayId`, `writeInlay`, `readInlay`, `drawInlay`, `generateImageInlay`                                                                                                                                                                                    | `119`         | `[M]` |
| Full LLM request runner, replacer hooks, MCP tools & `llmMain`                        | `1246–1626`, `2357–2382` | `refreshingChannel`, `reportRetry`, `request`, `runRequest`, `collectStreamText`, `parseLuaOptions`, `llmMain`, `jobTools` wiring                                                                                                                                                                 | `407`         | `[M]` |
| `sync` Lua host functions (`37` entries)                                              | `1688–2085`              | `getChatVar`..`getUserLastMessage`                                                                                                                                                                                                                                                                | `398`         | `[M]` |
| `async` Lua host functions (`13` entries)                                             | `2087–2252`              | `alertInputMain`..`loadLoreBooksMain`                                                                                                                                                                                                                                                             | `166`         | `[M]` |
| Display-read classification & `fence` wrappers                                        | `2254–2356`              | `classifiedDisplayBindings` (`50/50` exact match!), `guardedSync`, `guardedAsync`, `services` object                                                                                                                                                                                              | `103`         | `[M]` |

`[J]` The code is remarkably clean (0 duplicate 8-line windows, low average cyclomatic `3.44`, crisp doc comments). The structural issue is **closure concentration**: 6 distinct job-service subsystems share a single `1,971L` factory closure even though each touches only a narrow subset of captured state.

### 3. Internal Call Structure & External Dependencies

- **Internal structure** `[M]`:
  - `createLuaBindings` (`480–2450`) owns 10 mutable closure variables and constructs `services`, `host.sync` (`37`), `host.async` (`13`), `evaluator`, `jobTools`, and lifecycle wrappers.
  - Verified exact parity: `37` `sync` + `13` `async` = `50` host bindings; `classifiedDisplayBindings` lists all `50` with **zero missing and zero extra entries**.
  - Top-level helpers (`applyGlobalLoreChange`, `createTextReads`, `sha256Hex`, `mediaKey`, `mimeOf`, `chatVarText`, `luaText`, `untilAborted`) are cleanly hoisted above the factory.
- **Fan-out (`39` internal modules: `26` value / `13` type-only + `2` Node builtins)** `[M]`:
  - `server/src/jobs/`: `cbsHost.ts`, `chatOpsReducer.ts`, `chatResult.ts`, `effectiveCharacter.ts`, `generationJobs.ts`, `jobScope.ts` (val); `channel.ts`, `generationLock.ts` (type).
  - `server/src/llm/`: `messages.ts`, `outer.ts`, `request.ts`, `settings.ts` (val); `requests.ts` (type).
  - `server/src/prompt/`: `embeddings.ts`, `transformCache.ts` (val); `tokens.ts` (type).
  - `server/src/data/`: `kinds.ts`, `resourceStore.ts` (type).
  - `server/src/http/assetLeases.ts`, `server/src/routes/storage.ts`, `server/src/lua/runEnded.ts`, `server/src/mcp/jobTools.ts`, `server/src/mcp/registry.ts` (type), `server/src/scripts/workerPool.ts` (type).
  - `shared/`: `cbs/evaluator.ts`, `cbs/limits.ts`, `hashRand.ts`, `llm/request.ts`, `lore/activation.ts`, `lore/overrides.ts`, `naiImageOptions.ts`, `recordPatch.ts`, `resources.ts`, `valueKinds.ts` (val); `chats.ts`, `database.ts`, `jobs.ts`, `openai.ts`, `triggers.ts` (type).
- **Fan-in (`7` prod callers)** `[M]`:
  - `server/src/jobs/runSetup.ts` (`createLuaBindings`, `LuaBindings`, `LuaJobFatalError`, `LuaWorkingCopy`), `server/src/jobs/commandRunner.ts` (`LuaJobFatalError`), `server/src/prompt/runner.ts` (`IMAGE_CALLBACK_TIMEOUT_MS`, `LuaJobFatalError`), `server/src/prompt/scripts.ts` (`LuaJobFatalError`), `server/src/prompt/transform.ts` (`LuaJobFatalError`), `server/src/prompt/triggers.ts` (`applyGlobalLoreChange`, `LuaJobFatalError`), `server/src/prompt/commands.ts` (type-only).
- **SCC membership** `[M]`:
  - **Zero runtime value SCC** (`inValueStaticSCC: []`, `inValueAllSCC: []`).
  - Inside 44-file `inAnyEdgeSCC` via `import type` edges only (compatible with Node type stripping).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level state (`1` binding)** `[M]`: `withheldNoticeSent = new WeakSet<RunningJob>()` (`:120`) ensures the tab hears about withheld-plugin refusal once per job across multiple bindings instances.
- **Closure-captured mutable state (`~10` slots inside `createLuaBindings`)** `[M]`: `fatalError`, `lastChat`, `working`, `chatReadView`, `characterListeners`, `personas` revision cache, `jobTools`, `requestTrigger`, `previewLoreVars` (per-job preview isolation), plus `metadata` and `textReads`.
- **Security invariant `S2` (`lowLevelAccess` enforcement)** `[M]`:
  - Access tiers (`:939–941`): `isSafe` (`"safe" | "lowLevel"`), `isSafeOrEdit` (adds `"editDisplay"`), `isLow` (`"lowLevel"` only).
  - **`isLow`-gated async calls**: `similarityMain` (`:2132`), `generateImageMain` (`:2142`), `LLMMain`/`axLLMMain` via `llmMain` (`:1529` — intentionally parses `JSON.parse(promptStr)` _before_ checking `isLow`, matching upstream parity per comment `:1525`), `simpleLLMMain` (`:2192`), `loadLoreBooksMain` (`:2216`).
  - **Tokenization downgrade without `lowLevelAccess`**: `getTokens` (`:2126–2129`) requires `isSafe` and passes `isLow(ctx)` to `tokenize`; `activateJobLore` (`:1656`) passes `isLow(ctx)`. **Subtle default hazard**: `tokenize(text, lowLevelAccess = true)` (`:942`) defaults to `true` — callers must never omit the flag for untrusted script paths.
  - **`isSafe`-gated reads/writes**: `getDescription` (`:1952`), `getBackgroundEmbedding` (`:1986`), mutators (`setChat`, `setChatRole`, `cutChat`, `removeChat`, `addChat`, `insertChat`, `setFullChatMain`, `setName`, `setDescription`, `setCharacterFirstMessage`, `setBackgroundEmbedding`, `upsertLocalLoreBookMain`, `alertError`, `alertNormal`, `reloadDisplay`, `reloadChat`, `alertInputMain`, `alertSelectMain`, `alertConfirmMain`).
  - **`isSafeOrEdit`-gated**: `setChatVar` (`:1691`), `setChatVarChanged` (`:1702`).
  - **Open to `editDisplay` (intentional, display-tracked)**: chat/var/lore/name/greeting/persona/last-message readers, `cbs`, `hash`, `getCharacterImageMain`, `getPersonaImageMain`.
  - **Withheld-plugin guard (`:1297–1312`)**: refuses non-`previewBody` LLM requests when `job.hooks.pluginsWithheld` is true, before tool listing, `requestTrigger`, or hooks run.
- **`S4` logging compliance** `[M]`: All `9` `console.warn` calls (`:654, :670, :687, :893, :1750, :1774, :1867, :1893, :1899`) log static refusal strings with zero chat text, prompts, or credentials.

### 5. Async Processing, Execution Order & Data Consistency

- **40 async functions, 46 `await`s** `[M]`.
- **Fatal-error latch & `pcall` immunity** (`latch` `:502–516`, `fence` `:521–536`) `[M]`: Once latched, `fatalError` rethrows on every guarded sync/async binding entry, post-await (`:2324–2328`), CBS call (`:763`), write, and callback — so Lua `pcall` cannot swallow job-ending conflicts or aborts. `LuaRunEndedError` stops only the ended handler without latching the job.
- **Stable ordinal read view** (`withChatReadView` `:2388–2449`, `acceptReadView` `:548–566`) `[M]`: Subscribes to `observeChatMetadata`, merges queued primitive `note`/`scriptstate` into baseline, advances revision only on exact stored match, and maps reroll-carrier anchors cleanly.
- **Write serialization & pin fencing** (`writeChat` `:612–706`, `writeResourcePatch` `:826–843`, `patchCharacter` `:852–881`) `[M]`:
  - `writeChat` flushes pending metadata, checks `deps.lock` (`touchesGenerating`), rebuilds ops inside `job.write` retry, and skips generating-message conflicts with a warning while latching any other conflict.
  - `patchCharacter` checks `pinnedVersionId(store.chatMeta(...))` **inside the synchronous write and retry** so concurrent cross-tab pinning blocks card/lore writes (`D7`/Character Versions D6).
  - `textReads` prevents overwriting a card field, persona prompt, or author's note edited by a user since the run read it.
- **Inlay lease & timestamp invariants** (`usableImage` `:1140`, `answeredInlayId` `:1148`, `writeInlay` `:1160`) `[M]`: Claims inlay IDs before reading metadata, re-fences after file I/O, and preserves absent legacy `created` timestamps on replacement.
- **Request replacer error stages** (`runRequest` `:1291–1491`) `[M]`: Tags `request` vs `script` vs `persist` failure stages; skips disconnected `replacerafterRequest` while failing closed on `replacerbeforeRequest`.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git metrics** `[M]`:
  - 30d: `35` commits (`+712 / -294`, net `+418`, churn `1,006`)
  - 90d: `82` commits (`+2,977 / -527`, net `+2,450`, churn `3,504`)
  - 100c: `1` commit (`+28 / -10`, net `+18`, churn `38`)
  - Last commit: `6bea8af2a` (`2026-12-25T19:41:08+09:00`)
  - Distinct co-changed files (90d): `416`
- **Top co-changed files (90d)** `[M]`:
  - `docs/structure/scripts-triggers.md` (`31`), `server/src/prompt/runner.ts` (`24`), `docs/structure/self-host-server.md` (`21`), `shared/jobs.ts` (`20`), `server/src/tests/luaBindings.test.ts` (`18`), `server/src/prompt/triggers.ts` (`17`), `server/src/jobs/runSetup.ts` (`17`), `docs/structure/server-generation.md` (`15`), `docs/structure/chat-pipeline.md` (`15`), `server/src/jobs/jobScope.ts` (`14`), `server/src/llm/requests.ts` (`13`), `server/src/jobs/generationJobs.ts` (`13`).
- `[J]` High active churn (`35` commits in 30d, `82` in 90d) confirms this file is a frequent multi-feature hotspot touching prompts, MCP, jobs, generation hooks, and Lua host semantics simultaneously.

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal 8-line duplicates**: **`0`** `[M]`. Very DRY.
- **Unreferenced private top-level**: **`[]`** `[M]`.
- **Minor latent hazards / cleanup notes** `[M]`:
  - `tokenize(text, lowLevelAccess = true)` (`:942`) defaults to privileged counting — safer to require the boolean parameter explicitly (or default `false`) so future callers fail closed for `S2`.
  - `loadLoreBooksMain` (`:2223`) defines its own `counter` bypassing `tokenize(...)`; safe today because `isLow(ctx)` is checked at `:2216`, but passing `tokenize(text, true)` or `isLow(ctx)` avoids drift.
  - `classifiedDisplayBindings` (`:2254–2311`) is kept manually in sync with `sync` + `async` (currently exact `50/50`); safe-by-default because unlisted names call `markDisplayFallback` (`:2318`, `:2326`), though typing it as `Record<..., true>` or asserting completeness in a test makes drift a compile/test error.
  - `runRequest` (`:1291–1491`, `201L`) nests `replacer`, `tools`, `runInJob`, `inlays`, `toolCalls`, `beforeRequest`, `afterRequest` inline.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage not measured (no coverage run in scope).**
- **Direct test suite (`9` files, `9,156L`, `226` cases)** `[M]`:
  - `server/src/tests/luaBindings.test.ts` (`2,336L`, `42`), `server/src/tests/mcpInternal.test.ts` (`1,490L`, `42`), `server/src/tests/mcp.jobTools.test.ts` (`1,469L`, `25`), `server/src/tests/luaBindingsFences.test.ts` (`1,172L`, `34`), `server/src/tests/triggerRuntime.test.ts` (`1,016L`, `41`), `server/src/tests/cbsLimitsHost.test.ts` (`619L`, `12`), `server/src/tests/commandExecutor.test.ts` (`517L`, `22`), `server/src/tests/triggerRuntimeHarness.ts` (`308L`, helper), `server/src/tests/logEvent.test.ts` (`229L`, `8`).
- **Indirect test suites verified via `rg`** `[M]`:
  - `server/src/tests/cbsTimeLimitsOptions.test.ts`, `server/src/tests/fixtures/memory/structured/loreReplay.ts`, plus `promptRunner*.test.ts` and `triggerRuntime*` (per `scripts-triggers.md:355–380`).
- **Regression risks** `[J]`:
  - Any extraction that accidentally drops a `fence(ctx)` before/after an `await`, passes a stale `working`/`chatReadView` ref instead of getter, or weakens `isLow`/`isSafe` / `withheldNoticeSent` / `pinnedVersionId` checks creates severe correctness or `S2` security regressions.
  - Tests are strong and comprehensive on fences, access tiers, withheld-plugin notices, `writeInlay` `created` stamps, and `fullChatMessages` metadata reuse.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. token cost**: `~27,853` tokens (`111,410 / 4`) `[E]`.
- **Owning guide read via `node util/docsRead.mjs scripts-triggers`** `[M]`:
  - `docs/structure/scripts-triggers.md` (`Files`, `Script stages`, `Lua callbacks to the tab`, `State`, `Trigger selection and access`, `Chat read views and writes`, `Character and lore writes`, `Tests`, `Limitations`, `Gotchas`).
- **Accuracy verification** `[M]`:
  - All cited invariants match source line-for-line: `50` host functions (`:459`), `IMAGE_CALLBACK_TIMEOUT_MS`, `LuaJobFatalError`, `chatVarText`, `writeInlay` `created` preservation, `fullChatMessages` matching order (`id` -> `chatId` -> position), `patchCharacter` pin check inside retry, `applyGlobalLoreChange`, `generateImageMain` `parseLuaImageOptions`, `alertInputMain` `defaultValue`, `withheldNoticeSent`.
  - **Tiny doc precision check**: `scripts-triggers.md:229` covers `lowLevelAccess` for Lua `request` in `runtime.ts` and `v2Command` / `getTokens` / `v2SetPersonaDesc`, which complements `bindings.ts` accurately. `classifiedDisplayBindings` isn't listed in `scripts-triggers.md` `Files` or `State` (owned conceptually by display transforms).
  - **Navigation penalty** `[J]`: Because `createLuaBindings` spans `1,971L`, tracing one flow (e.g. `generateImageMain` -> `generateImageInlay` -> `answeredInlayId` -> `usableImage` -> `isImageInlay` -> `tryCallback` -> `fence`) jumps across ~1,100 lines inside one monolithic function scope.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction` (`P2` — high Risk `62`, active churn `35` commits/30d, `S2` security boundary, so design carefully upfront before extracting). Keep `createLuaBindings` in `server/src/lua/bindings.ts` as the **single composition root** that owns `fatalError`/`latch`/`fence`, `working`/`chatReadView`, the `sync`/`async` tables, `classifiedDisplayBindings`, and `guardedSync`/`guardedAsync`. Extract cohesive helper factories that take narrow explicit capability bags.
- **Extractable Units** (all pure Node type-stripping ESM with relative `.ts` + `import type`):
  1. **`server/src/lua/bindingTypes.ts`** (optional only if needed to prevent type cycles): `LuaBindingDeps`, `LuaWorkingCopy`, `CharacterPatchListener`, `LuaBindingServices`, `LuaBindings`, `OptionalQuestionResult`, `LuaJobFatalError`, `IMAGE_CALLBACK_TIMEOUT_MS`. _(Re-export all from `bindings.ts`!)_
  2. **`server/src/lua/inlays.ts`** (`~140L`): `sha256Hex`, `mediaKey`, `mimeOf`, and `createLuaInlays({ store, inlaysKind, savePath, job, fence, latch, callback })` returning `{ isImageInlay, usableImage, answeredInlayId, writeInlay, readInlay, drawInlay, generateImageInlay }`.
  3. **`server/src/lua/channel.ts`** (`~140L`): `untilAborted` and `createLuaChannel({ job, fence, latch, refreshAll })` returning `{ ask, askOptional, tryCallback, callback, refreshingChannel }`.
  4. **`server/src/lua/requests.ts`** (`~370L`): `withheldNoticeSent`, `collectStreamText`, `parseLuaOptions`, and `createLuaRequests({ job, scope, fence, latch, ref, evaluator, readInlay, inlays, callback, tryCallback, refreshAll, writeChat, llm, getJobTools, getRequestTrigger, skipped })` returning `{ request, llmMain }`.
  5. **`server/src/lua/patches.ts`** (`~145L`): `applyGlobalLoreChange`, `createTextReads`, and `createLuaPatches({ store, kinds, scope, job, deps, fence, latch, refreshAll, runCharacter, characterPatched, textReads })` returning `{ patchCharacter, setCharacterText, personaPrompt, patchPersonaPrompt }`. _(Re-export `applyGlobalLoreChange`, `createTextReads` from `bindings.ts`!)_
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep ALL `isLow` / `isSafe` / `isSafeOrEdit` checks, `sync` (`37`) / `async` (`13`) registration tables, `classifiedDisplayBindings` (`50`), and `guardedSync` / `guardedAsync` together in `bindings.ts` so `S2` security review and display-read classification stay auditable in one place.
  - Keep `writeChat`, `acceptReadView`, `touchesGenerating`, `withChatReadView`, `withWorking`, `fatalError`, `latch`, `fence`, and `observeChatMetadata` together in `bindings.ts` — their revision/anchor/latch coupling is the core correctness invariant.
- **Proposed File & Directory Structure**:
  ```
  server/src/lua/bindings.ts   (composition root, latch/fence/readView/writeChat, sync/async tables, S2 guards, re-exports)
  server/src/lua/channel.ts    (untilAborted, ask, askOptional, tryCallback, callback, refreshingChannel)
  server/src/lua/inlays.ts     (sha256Hex, mediaKey, mimeOf, inlay read/write/claim/draw/generate)
  server/src/lua/patches.ts    (applyGlobalLoreChange, createTextReads, character/lore/persona patchers)
  server/src/lua/requests.ts   (withheldNoticeSent, runRequest, collectStreamText, parseLuaOptions, llmMain)
  ```
  _(Existing siblings: `server/src/lua/runtime.ts`, `runEnded.ts`, `egress.ts` — matches directory convention directly.)_
- **Dependencies Before vs After**:
  - Before: `bindings.ts` imports `39` modules directly inside one `2,450L` file.
  - After: `bindings.ts` drops to `~1,150L` `[E]` and sheds `node:crypto`, `assetLeases.ts`, `outer.ts`, `llm/messages.ts`, `llm/request.ts`, `naiImageOptions.ts` into the dedicated sub-modules. Every extracted module depends only on `shared/`, `server/src/jobs/*`, `server/src/llm/*`, and `import type` — zero back-edges to `bindings.ts` (avoiding creating any runtime value cycle under Node type stripping!).
- **Circular Dependency Prevention Strategy**:
  - Pass `fence`, `latch`, `refreshAll`, `writeChat`, `callback`, `tryCallback` as injected functions in each helper factory's capability object.
  - Enforce `import type` strictly (`T2` / Node type stripping). Keep `LuaJobFatalError` in `server/src/lua/runEnded.ts` or a tiny `errors.ts` (or pass a `makeFatal` / constructor) so `channel.ts`/`inlays.ts`/`requests.ts` do not import `bindings.ts` at runtime!
- **Preserving Existing Public APIs**:
  - Re-export `LuaJobFatalError`, `IMAGE_CALLBACK_TIMEOUT_MS`, `applyGlobalLoreChange`, `createTextReads`, `createLuaBindings`, and all `6` exported types verbatim from `server/src/lua/bindings.ts`. Zero changes needed in the `7` prod callers or `9` test files.
- **Phased Extraction Sequence**:
  1. Small safety PR (no moves): make `tokenize(text, lowLevelAccess: boolean)` require the explicit grant (removes default `true` hazard) and add a compile-time/test exhaustiveness check between `sync`/`async` keys and `classifiedDisplayBindings`.
  2. Extract `server/src/lua/inlays.ts` (cleanest I/O island).
  3. Extract `server/src/lua/channel.ts`.
  4. Extract `server/src/lua/patches.ts` (re-exporting `applyGlobalLoreChange`, `createTextReads`).
  5. Extract `server/src/lua/requests.ts` (largest isolated slice; `withheldNoticeSent` moves with it — keep singleton module instance!).
- **Tests to Reinforce Beforehand**:
  - Add one small test in `luaBindings.test.ts` (or verify existing) asserting `classifiedDisplayBindings` covers every `sync`/`async` key (no unintended display fallback).
  - Verify `withheldNoticeSent` still dedupes across **two** `createLuaBindings` instances built for the same `RunningJob` after moving to `requests.ts`.
  - Verify `loadLoreBooksMain` and `getTokens` still downgrade tokenization when `lowLevelAccess` is false.
- **Phase-by-Phase Verification Methods**:
  - Per phase: `pnpm check:changed`, `pnpm --silent test:agent server/src/tests/{luaBindings,luaBindingsFences,triggerRuntime*,cbsLimitsHost,commandExecutor,mcpInternal,mcp.jobTools,logEvent}.test.ts`, and `pnpm --silent test:agent --changed`.
  - After Phase 5: run `server/src/tests/promptRunner*.test.ts` (affected slow/integration suites) via `pnpm --silent test:agent --all` as noted in `scripts-triggers.md:377`.
- **Anticipated Side Effects & Rollback Procedures**:
  - `withheldNoticeSent` must remain a module-level `WeakSet` (never recreated per `createLuaRequests` call).
  - `jobTools` and `requestTrigger` are wired after `services` creation; pass getters `() => jobTools` / `() => requestTrigger` so closure late-binding stays identical.
  - Purely internal file moves behind `bindings.ts`; single-PR rollback via `git revert`.
- **Tradeoffs / Drawbacks of Separation**:
  - Introduces 4 capability-object interfaces (`~20–30L` boilerplate each) and extra file hops when tracing `llmMain -> request -> callback`.
  - `bindings.ts` remains ~1,100–1,200L (still cohesive — `sync`+`async`+`classifiedDisplayBindings`+`writeChat`/`withChatReadView` intentionally stay together).
- **Expected Agent Efficiency Gains** `[E]`:
  - Editing LLM request/replacer/withheld logic drops from `~27,853` tokens to `~5,000` tokens (`~82%` reduction).
  - Editing inlay storage/generation drops to `~2,000` tokens (`~93%` reduction).
  - Editing character/lore/persona patching drops to `~2,500` tokens (`~91%` reduction).
  - Reduces parallel-dev conflict surface between MCP/LLM work, inlay work, and chat read-view/fence work.

### 11. Scoring Breakdown

| Dimension           | Category                    | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                                                                            |
| ------------------- | --------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | Responsibility entanglement | 25      | **17** | High       | `[M]`/`[J]` 5–6 distinct subsystems inside one `1,971L` factory (read-view/`writeChat`, patching, channel callbacks, inlays, LLM/MCP `runRequest`+`llmMain`, 50 host bindings + display classification) -> (15–19). |
| Necessity           | Change frequency & growth   | 20      | **14** | High       | `[M]` `commits30d: 35` (30–49), `commits90d: 82` (70–119), `net30d: +418`, `churn30d: 1,006` -> High (12–15).                                                                                                       |
| Necessity           | Function complexity         | 15      | **7**  | High       | `[M]` Factory `1,971L` is NOT scored as leaf; inner max `cyc=26` (`writeChat`), `cog=24` (`llmMain`), `2` inner fns >=100L (`runRequest` `201L`, `llmMain` `101L`), closure ~2kL -> Elevated (6–9).                 |
| Necessity           | Dependencies & coupling     | 15      | **10** | High       | `[M]` `fanOutCount: 39` (31–55), `cochangeDistinct90d: 416`, 0 value SCC -> Very high (10–12).                                                                                                                      |
| Necessity           | Agent navigation cost       | 15      | **9**  | High       | `[E]`/`[J]` `~27,853` est. tokens (25k–40k), single `1,971L` factory closure spanning interdependent flows -> High (7–9).                                                                                           |
| Necessity           | File size                   | 10      | **4**  | High       | `[M]` `2,450` lines (2,000–2,499 = 4).                                                                                                                                                                              |
| **Necessity Total** |                             | **100** | **61** | **High**   | **P2 (50–64 with Risk `62 >= 55`, high churn & `S2` boundary).**                                                                                                                                                    |
| Risk                | Data consistency & loss     | 25      | **19** | High       | `[M]`/`[J]` Mediates all job writes to chats, characters, lore, personas, inlays, reroll carrier, and version-pin fencing (delegates durable commit to `ResourceStore`) -> (15–19).                                 |
| Risk                | Shared state & side effects | 20      | **15** | High       | `[M]` 1 module `WeakSet` + ~10 mutable closure slots + `S2` `lowLevelAccess` enforcement across 50 host functions + `pluginsWithheld` + inlay storage/LLM/MCP I/O -> (12–15).                                       |
| Risk                | Lack of tests               | 20      | **5**  | High       | `[M]` 9 direct test files (`9,156L`, `226` cases) + `promptRunner*.test.ts`; only minor gaps (`tokenize` default hazard, static completeness of `classifiedDisplayBindings`) -> (4–7).                              |
| Risk                | Async & order dependencies  | 15      | **12** | High       | `[M]` 40 async / 46 awaits, fatal latch vs `pcall`, `withChatReadView` metadata observer, `withWorking` restore, `untilAborted`, `patchCharacter` retry pin check -> (10–12).                                       |
| Risk                | Impact on external APIs     | 10      | **8**  | High       | `[M]` All 50 user-facing Lua host APIs, `LuaBindingServices` for triggers/commands, `LuaJobFatalError` across 5 server modules, `S2` surface -> (7–8).                                                              |
| Risk                | Circular dependency risk    | 10      | **3**  | High       | `[M]` Zero value SCC (`inValueStaticSCC: []`); in 44-file `inAnyEdgeSCC` via `import type` only; Node type stripping requires strict `import type` hygiene -> (2–3).                                                |
| **Risk Total**      |                             | **100** | **62** | **High**   | **High security/correctness stakes make upfront design + narrow capability bags essential.**                                                                                                                        |
