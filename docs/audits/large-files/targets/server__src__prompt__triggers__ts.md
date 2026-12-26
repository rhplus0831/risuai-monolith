## `server/src/prompt/triggers.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Structural redesign`
- **Priority**: `P2`
- **Necessity**: **63 / 100** | **Risk**: **58 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                               | Value                                                                                                             | Tag           |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ------------- |
| Total lines (code / comment / blank) | 2,283 (2,098 / 121 / 64)                                                                                          | `[M]`         |
| Bytes / Est. tokens (`bytes / 4`)    | 110,304 B / ~27,576 tokens                                                                                        | `[M]` / `[E]` |
| Named functions / All callables      | 46 / 74                                                                                                           | `[M]`         |
| Functions > 50L / > 100L / > 200L    | 4 / 2 / 2 (`createTriggerRuntime` 1,927L; `run` 1,699L)                                                           | `[M]`         |
| Max cyclomatic complexity            | **401** (`run`, `L582–L2280`; avg 12.54, sum 577)                                                                 | `[M]`         |
| Max cognitive complexity             | **825** (`run`)                                                                                                   | `[M]`         |
| Max nesting depth                    | **8** (`run`)                                                                                                     | `[M]`         |
| Effect switch size                   | **102 `case` branches** (`L859–L2253`: `v2StopPromptSending`, `triggerlua`, + 100 `v2*` cases `L881–L2250`)       | `[M]`         |
| Imports (total / value / type-only)  | 13 (8 / 5), 0 external packages                                                                                   | `[M]`         |
| Exports (value / type-only)          | 8 / 6 (14 total)                                                                                                  | `[M]`         |
| Fan-in (prod / test direct)          | 6 (all value) / 9 direct (5,562L, 156 cases)                                                                      | `[M]`         |
| Module mutable bindings              | 0 (`SHARED_CHARACTER_FIELDS` at `L243` is a `ReadonlySet`)                                                        | `[M]`         |
| Async functions / `await` count      | 6 / 29 (23 awaits inside `run`)                                                                                   | `[M]`         |
| Side-effect indicators               | 1 timer (`setTimeout` in `abortableSleep`), 11 `console.*` calls, 29 `try/catch` blocks, 0 `fetch`, 0 `fs`, 0 DOM | `[M]`         |
| Duplicate 8-line windows             | 2 (`v2PopArrayVar`/`v2ShiftArrayVar` `L1576`/`L1589`; `if (!arg.displayMode)` `L1790`/`L1815`)                    | `[M]`         |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                                                                                                                              | Line Range    | Key Symbols                                                                                                                                                                                                                                                                                                                              | Approx. Lines | Evidence |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------- |
| Public types, limits & `TriggerEffectLimitError`                                                                                                                                                            | `L51–L132`    | `TriggerMode`, `AdditionalSysPrompt`, `TriggerArg`, `TriggerResult`, `ModuleTrigger`, `TriggerHost`, `MAX_TRIGGER_EFFECTS`, `DEFAULT_TRIGGER_VALUE_LIMITS`, `MAX_TRIGGER_DEPTH`, `TriggerEffectLimitError`                                                                                                                               | 82            | `[M]`    |
| Pure parsers, sleep, copy helpers, loop validation & request-trigger predicate                                                                                                                              | `L135–L355`   | `parseKeyValue`, `parseChatML`, `abortableSleep`, `triggerChatCopy`, `SHARED_CHARACTER_FIELDS`, `triggerCopy`, `storableVar`, `yieldTurn`, `EFFECT_YIELD_AFTER_MS`, `triggerSelected`, `effectRunsIn`, `closesLoop`, `hasRequestTriggers`                                                                                                | 221           | `[M]`    |
| Value-limit checks, code-point replacement, lore-slot & regex group expansion                                                                                                                               | `L357–L462`   | `createTriggerRuntime`, `checkText`, `checkItems`, `setCharAt`, `fillLoreSlot`, `checkReplaced`, `expandGroups`                                                                                                                                                                                                                          | 106           | `[M]`    |
| Cooperative yield tracking, fatal rethrow, fenced regex/tokenize wrappers & entry selection                                                                                                                 | `L465–L580`   | `promptAccess`, `resumed`, `rethrowFatal`, `regex`, `tokenize`, `regexValue`, `hasTriggers`, `runTrigger`                                                                                                                                                                                                                                | 116           | `[M]`    |
| `run()` preamble: persistence writers (`writeChatMeta`, `writeCharacter`, `writeLore`), `lowLevelAccess` provenance, local/chat/temp var scopes, `operand`/`leftBlank`/`writeIndex`, main loop & effect cap | `L582–L858`   | `run`, `writeChatMeta`, `writeCharacter`, `writeLore`, `additionalPromptAccess`, `getLocalVar`, `setLocalVar`, `declareLocalVar`, `clearLocalVarsAtIndent`, `getVar`, `setVar`, `operand`, `leftBlank`, `writeIndex`                                                                                                                     | 277           | `[M]`    |
| Control-flow, variable & Lua/command effects                                                                                                                                                                | `L860–L1193`  | `v2StopPromptSending`, `triggerlua`, `v2Header`, `v2SetVar`, `v2DeclareLocalVar`, `v2If`/`v2IfAdvanced`, `v2Else`, `v2EndIndent`, `v2Loop`/`v2LoopNTimes`, `v2BreakLoop`, `v2RunTrigger`, `v2ConsoleLog`, `v2StopTrigger`, `v2CutChat`, `v2ModifyChat`, `v2SystemPrompt`, `v2Impersonate`, `v2Command`                                   | 334           | `[M]`    |
| **Low-level privileged host effects (S2)** & alerts/regex                                                                                                                                                   | `L1194–L1293` | `v2SendAIprompt`, `v2ImgGen`, `v2CheckSimilarity`, `v2RunLLM`, `v2ShowAlert`, `v2ExtractRegex`                                                                                                                                                                                                                                           | 100           | `[M]`    |
| Chat read, legacy lore CRUD, random & string effects                                                                                                                                                        | `L1294–L1471` | `v2GetLastMessage`, `v2GetMessageAtIndex`, `v2GetMessageCount`, `v2ModifyLorebook`, `v2GetLorebook`, `v2GetLorebookCount`, `v2GetLorebookEntry`, `v2SetLorebookActivation`, `v2GetLorebookIndexViaName`, `v2Random`, `v2GetCharAt`, `v2GetCharCount`, `v2ToLowerCase`, `v2ToUpperCase`, `v2SetCharAt`, `v2SplitString`, `v2JoinArrayVar` | 178           | `[M]`    |
| Character/persona/global-note effects (**S2 on `v2SetPersonaDesc`**)                                                                                                                                        | `L1472–L1521` | `v2GetCharacterDesc`, `v2SetCharacterDesc`, `v2GetPersonaDesc`, `v2SetPersonaDesc`, `v2GetReplaceGlobalNote`, `v2SetReplaceGlobalNote`                                                                                                                                                                                                   | 50            | `[M]`    |
| JSON array ops, alert input/select, display/request state editors & GUI/wait                                                                                                                                | `L1522–L1849` | `v2MakeArrayVar`..`v2RemoveIndexFromArrayVar`, `v2ConcatString`, `v2GetLast*`, `v2GetFirstMessage`, `v2GetAlertInput`/`Select`, `v2SetArrayVar`, `v2Get/SetDisplayState`, `v2UpdateGUI`, `v2UpdateChatAt`, `v2Wait`, `v2Get/SetRequestState*`                                                                                            | 328           | `[M]`    |
| Quick search, tokenize (**S2 flag**), new lorebook CRUD, regex test, author note                                                                                                                            | `L1850–L2056` | `v2QuickSearchChat`, `v2Tokenize`, `v2GetAllLorebooks`, `v2GetLorebookByName`, `v2GetLorebookByIndex`, `v2CreateLorebook`, `v2ModifyLorebookByIndex`, `v2DeleteLorebookByIndex`, `v2GetLorebookCountNew`, `v2SetLorebookAlwaysActive`, `v2RegexTest`, `v2GetAuthorNote`, `v2SetAuthorNote`                                               | 207           | `[M]`    |
| Dict JSON ops, `v2Calculate`, `v2ReplaceString`, `v2Comment` & final prompt tokenization                                                                                                                    | `L2057–L2282` | `v2MakeDictVar`..`v2GetDictValues`, `v2Calculate`, `v2ReplaceString`, `v2Comment`, `caculatedTokens`                                                                                                                                                                                                                                     | 226           | `[M]`    |

_(Note: 13 distinct `return undefined;` sites inside `run()` — `L1270`, `L1525`, `L1702`, `L1719`, `L1751`, `L1759`, `L1791`, `L1804`, `L1816`, `L1829`, `L1844`, `L2059`, `L2139` — silently terminate the entire trigger run returning `undefined` instead of `TriggerResult` `[M]`!)_

### 3. Internal Call Structure & External Dependencies

- **Top-level internal call graph** `[M]`: `createTriggerRuntime` calls all 11 pure top-level helpers (`TriggerEffectLimitError`, `parseKeyValue`, `parseChatML`, `abortableSleep`, `triggerChatCopy`, `triggerCopy`, `storableVar`, `yieldTurn`, `triggerSelected`, `effectRunsIn`, `closesLoop`). Inside `createTriggerRuntime`, `runTrigger` (`L524–L580`) invokes `run` (`L582–L2280`), which calls itself recursively via `v2RunTrigger` (`L1111–L1135`) up to `MAX_TRIGGER_DEPTH = 10`.
- **Fan-out (13 modules: 8 value, 5 type-only)** `[M]`: `server/src/llm/outer.ts`, `server/src/lua/bindings.ts`, `server/src/prompt/thoughts.ts`, `server/src/prompt/transformCache.ts`, `shared/{cbs/limits,greetings,slashCommands,triggers}.ts`, plus type-only `worker.ts`, `workerPool.ts`, `database.ts`, `llm/request.ts`, `openai.ts`. Zero external npm deps.
- **Fan-in (6 prod, all value)** `[M]`: `server/src/jobs/runSetup.ts`, `server/src/prompt/assemble.ts`, `server/src/prompt/memory/memoryTaskHost.ts`, `server/src/prompt/memory/memoryTasks.ts`, `server/src/prompt/runner.ts`, `server/src/prompt/transform.ts`.
- **SCC Membership** `[M]`: **Acyclic for all value edges** (`inValueStaticSCC: []`, `inValueAllSCC: []`). Inside the 44-file any-edge SCC solely via type-only imports.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable state** `[M]`: **0** (`SHARED_CHARACTER_FIELDS` at `L243` is read-only).
- **Instance/closure state** `[M]`: `promptAccess = new WeakMap<AdditionalSysPrompt, Record<keyof AdditionalSysPrompt, boolean>>()` (`L465`), `lastEffectYieldAt` (`L467`).
- **Security Invariant S2 (`lowLevelAccess`) — ALL verified enforcement sites** `[M]`:
  1. `L591` & `L653–L655`: derives `CharacterlowLevelAccess = char.lowLevelAccess ?? false` and assigns it to every cloned character trigger (module triggers keep their own grant from `host.moduleTriggers()`).
  2. `L646–L651` & `L1170`: `additionalPromptAccess` WeakMap tracks slot provenance across nested runs; `additionalPromptAccess[effect.location] &&= trigger.lowLevelAccess ?? false` guarantees mixed or unknown pre-existing prompt slots fall back to local tokenization (`L2259–L2265`).
  3. `L869`: `triggerlua` passes `lowLevelAccess: trigger.lowLevelAccess ?? false` to `host.runLua`.
  4. `L1189`: `v2Command` passes `(value, trigger.lowLevelAccess ?? false, triggerDepth)` to `host.runCommand`.
  5. `L1195` (`v2SendAIprompt`), `L1202` (`v2ImgGen`), `L1218` (`v2CheckSimilarity`), `L1229` (`v2RunLLM`), `L1491` (`v2SetPersonaDesc`): explicit `if (!trigger.lowLevelAccess) break;` gates.
  6. `L1882` (`v2Tokenize`): passes `trigger.lowLevelAccess ?? false` to `tokenize()`.
- **Other side effects** `[M]`:
  - Direct live mutations (never in `displayMode`): `writeChatMeta` (`L596–L611`), `writeCharacter` (`L614–L624`), `writeLore` (`L625–L640`, calling `applyGlobalLoreChange`), `services.setChatVar` (`L794`), `services.patchPersonaPrompt` (`L1503`), `host.runCommand` (`L1189`).
  - `v2UpdateChatAt` (`L1768–L1779`) reads `services.liveChat().message[at]` directly rather than working copy `chat.message[at]`.
  - `v2GetDictVar` (`L2069`) indexes `dict[key]` without `Object.hasOwn`, whereas `v2HasDictKey` (`L2130`) uses `Object.hasOwn(dict, key)` — a key like `"toString"` resolves on `Object.prototype` (in contrast, `v2SetDictVar` operates on `JSON.parse` plain objects where `"__proto__"` is created as an own property).
  - `v2Calculate` (`L2177–L2192`) runs `services.calc(expression)` synchronously outside the CBS cooperative work/time budget (documented limitation in `docs/structure/scripts-triggers.md:402`).

### 5. Async Processing, Execution Order & Data Consistency

- **Cooperative yielding & macrotask reset** `[M]`:
  - `runTrigger` yields one event-loop turn (`yieldTurn`, `L532`) before deep-copying character/chat.
  - Main effect loop yields after `EFFECT_YIELD_AFTER_MS = 50` ms (`L286`, `L838–L841`) and `v2EndIndent` yields every 100 loop iterations (`L1079–L1085`).
  - `resumed()` (`L476–L489`) uses a `setImmediate` marker to detect whether a macrotask ran during an alert/wait/regex await, resetting `lastEffectYieldAt` so resumed writes are not immediately split by a redundant yield.
- **Fencing & non-transactional writes** `[M]`: `services.fence(ctx)` runs after every await, and `rethrowFatal` (`L492–L496`) ensures `LuaJobFatalError`, `TriggerEffectLimitError`, and aborts are never swallowed into fallback values. Per `scripts-triggers.md:394`, character/lore/metadata/command writes commit immediately (no transaction/rollback policy).
- **Command boundary sync** `[M]`: `v2Command` (`L1183–L1193`) calls `chat = arg.syncChat?.(chat) ?? chat` both _before_ and _after_ `host.runCommand` so commands observe earlier working-copy edits and subsequent trigger effects observe live command writes.
- **Sequential regex loop** `[M]`: `v2GetLorebookByName` (`L1897–L1921`) awaits `regexValue` sequentially once per lorebook entry (N worker round-trips for N entries), plus one initial empty-string compile check to match client invalid-pattern errors.
- **Nested recursion** `[M]`: `v2RunTrigger` (`L1111–L1135`) caps depth at `MAX_TRIGGER_DEPTH = 10`, rejects unnamed targets via `isRunTriggerTarget`, and shares `additonalSysPrompt`, `tempVars`, and `syncChat`.
- **Subtle error-path CBS re-evaluation** `[M]`: `v2ReplaceString` (`L2245`) calls `operand(effect.sourceType, effect.source)` a second time inside `catch`, re-evaluating CBS on `source` instead of reusing the already-evaluated `source` variable (`L2196`, block-scoped inside `try`).

### 6. Git Change Frequency, Churn & Co-Changed Files

- **30 days** `[M]`: 24 commits, +395 / -190 (net +205, churn 585) — active.
- **90 days** `[M]`: 51 commits, +2,666 / -383 (net +2,283, churn 3,049).
- **Last 100 repo commits** `[M]`: 2 commits (+51 / -16, `589bf2047` on `2026-12-25T19:41:13+09:00`).
- **Distinct co-changed files (90d)** `[M]`: 244.
- **Top co-changed files (90d)** `[M]`: `docs/structure/scripts-triggers.md` (22), `server/src/tests/triggerRuntime.test.ts` (19), `server/src/lua/bindings.ts` (17), `server/src/jobs/runSetup.ts` (15), `docs/structure/self-host-server.md` (11), `server/src/tests/triggerRuntime.hostEffects.test.ts` (8), `server/src/prompt/runner.ts` (8), `server/src/tests/manualTriggers.test.ts` (6), `server/src/tests/chatMetadataCoalescing.test.ts` (6), `server/src/prompt/commands.ts` (6), `server/src/jobs/generationJobs.ts` (6), `server/src/jobs/cbsHost.ts` (5).

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal 8-line duplicates** `[M]`: **2 repeated windows** — verified directly:
  - `v2PopArrayVar` (`L1571–L1583`) & `v2ShiftArrayVar` (`L1584–L1596`) — identical JSON parse/mutate/catch-reset skeleton (`L1576`/`L1589`).
  - `if (!arg.displayMode) { return undefined; }` guard repeated across `v2GetDisplayState`, `v2SetDisplayState`, `v2GetRequestState*` (`L1790`/`L1815`).
- **Minor repeated patterns & dead vestiges** `[M]`:
  - `localVarScopes` (`L671`, `L675–L732`) is always a 1-element array `[{}]` — never pushed or popped (vestige of upstream client code).
  - `v2SplitString` (`L1427–L1432`) has identical `"value"` and `else` branches (`parse(effect.delimiter)`).
  - Inline `effect.XType === "value" ? Number(parse(effect.X)) : Number(getVar(parse(effect.X)))` repeats in 11 cases (`L1298`, `L1341`, `L1378`, `L1389`, `L1542`, `L1627`, `L1789`, `L1814`, `L1850`, `L1922`, `L1940`) instead of `Number(operand(...))`.
  - Typo in exported contract field `additonalSysPrompt` (`L59`, `L71` — **must preserve**!) and local `caculatedTokens` (`L2257`).
  - `v2SetLorebookActivation` (`L1353–L1370`) warns on invalid index while `v2SetLorebookAlwaysActive` (`L2012–L2028`) skips silently — **intentional documented difference** (`scripts-triggers.md:315`).
- **Unreferenced private top-level decls** `[M]`: **0**.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage**: **Not measured** (no coverage run in scope).
- **Direct importing tests** (`dossier.dependencies.fanInTests`) `[M]`: 9 files, **5,562L, 156 cases**:
  - `server/src/prompt/memory/structured/prompts.test.ts` (1,429L, 43), `triggerRuntime.test.ts` (1,016L, 41), `chatMetadataCoalescing.test.ts` (862L, 26), `memoryAlgorithms.test.ts` (638L, 11), `cbsLimitsHost.test.ts` (619L, 12), `triggerRuntime.valueLimits.test.ts` (329L, 10), `triggerRuntimeHarness.ts` (308L), `transformBudget.test.ts` (244L, 5), `thoughts.test.ts` (117L, 8).
- **Indirect tests verified via `rg` / co-changes** `[M]`: `triggerRuntime.hostEffects.test.ts` (850L, 27 cases) and `manualTriggers.test.ts` (1,058L, 24 cases) -> **+51 cases (1,908L)**.
- **Untested / thin risky paths** `[J]`:
  - Regression test pinning **every single `lowLevelAccess`-gated effect** (`v2SendAIprompt`, `v2ImgGen`, `v2CheckSimilarity`, `v2RunLLM`, `v2SetPersonaDesc`, `v2Command`, `v2Tokenize`, `triggerlua`, `v2SystemPrompt` mixed provenance) must be explicitly verified before decomposing the switch.
  - All 13 `return undefined;` early-abort sites (especially inside nested `v2RunTrigger`, where `if (r)` skips assignment!).
  - `v2ReplaceString` error path re-evaluating `operand(effect.sourceType, effect.source)`.
  - `v2GetDictVar` prototype-key behavior vs `v2HasDictKey`.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. token cost**: **~27,576 tokens** `[E]` (110 KB; 3–4 `read_file` calls).
- **Why agents over-read it** `[J]`: **Extreme cognitive complexity (`Cog=825`, `CC=401`, `nesting=8`)** inside one 1,699L function with 102 cases! To safely add or modify even one effect, an agent must verify `lowLevelAccess`, `leftBlank`, `rethrowFatal`, `checkText`/`checkItems`, `displayMode`, `services.fence(ctx)`, `resumed()`, and `return undefined` semantics scattered across 1,700L.
- **Owning guide check** (`docs/structure/scripts-triggers.md` via `node util/docsRead.mjs`) `[M]`:
  - `Files` (`L17`), `Trigger writes and slash commands` (`L138–L165`), `Trigger selection and access` (`L220–L248`), `Character and lore writes` (`L300–L326`), `Known Hazards` (`L384–L408`): **outstanding accuracy**. `DEFAULT_CBS_MAX_WORK` = `10_000_000` verified in `shared/cbs/limits.ts:20`; `v2SetLorebookActivation` vs `v2SetLorebookAlwaysActive` asymmetry matches `L1353` vs `L2012`; `lowLevelAccess` rules match every site verified in Section 4.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Structural redesign`** (`P2` — `Necessity 63`, `Risk 58 >= 55`, extreme `CC=401` / `Cog=825` / `nesting=8`, and security invariant S2!). Decompose the 1,699L `run()` switch into small, declarative, categorized effect-handler modules with **centralized `lowLevelAccess` enforcement** and an **explicit step-result discriminant** so neither S2 nor `return undefined` semantics can drift.
- **Extractable Units**:
  1. `server/src/prompt/triggers/helpers.ts` — pure top-level helpers (`parseKeyValue`, `parseChatML`, `abortableSleep`, `triggerChatCopy`, `triggerCopy`, `storableVar`, `yieldTurn`, `triggerSelected`, `effectRunsIn`, `closesLoop`, `hasRequestTriggers`, `TriggerEffectLimitError`, constants `L118–L355`).
  2. `server/src/prompt/triggers/textLimits.ts` — `checkText`, `checkItems`, `setCharAt`, `fillLoreSlot`, `checkReplaced`, `expandGroups` (`L358–L462`).
  3. `server/src/prompt/triggers/effects/types.ts` — `TriggerStepEnv` (services, chat/char/var getters & setters, `operand`, `numOperand`, `leftBlank`, `writeIndex`, `writeChatMeta`, `writeCharacter`, `writeLore`, `regexValue`, `tokenize`, `resumed`, `rethrowFatal`, `host`, `arg`, `trigger`, `triggerDepth`) and explicit step outcome `TriggerStepOutcome`: `"continue" | "stopTrigger" | "abortRun" | { jumpTo: number }`.
  4. Categorized handler maps (dispatched via `Record<triggerEffect["type"], ...>` or grouped switches, **preserving exact `lowLevelAccess` metadata**):
     - `effects/control.ts` — `v2If`/`v2IfAdvanced` (extracting condition evaluator!), `v2Else`, `v2EndIndent`, `v2Loop*`, `v2BreakLoop`, `v2RunTrigger`, `v2StopTrigger`, `v2StopPromptSending`, `triggerlua`, `v2Header`, `v2Comment`.
     - `effects/host.ts` — `v2Command`, **`v2SendAIprompt`, `v2ImgGen`, `v2CheckSimilarity`, `v2RunLLM`**, `v2ShowAlert`, `v2GetAlertInput`, `v2GetAlertSelect`, `v2UpdateGUI`, `v2UpdateChatAt`, `v2Wait`, `v2Tokenize`, `v2ConsoleLog` (**with declarative `requiresLowLevel: true` wrapper for S2!**).
     - `effects/chatAndPrompt.ts` — `v2CutChat`, `v2ModifyChat`, `v2SystemPrompt` (preserving `additionalPromptAccess` provenance!), `v2Impersonate`, `v2GetLast*`, `v2GetMessage*`, `v2GetFirstMessage`, `v2QuickSearchChat`, `v2Get/SetDisplayState`, `v2Get/SetRequestState*`, `v2Get/SetAuthorNote`.
     - `effects/characterAndLore.ts` — character desc/note, persona desc (**`requiresLowLevel: true` on `v2SetPersonaDesc`!**), and legacy + new lorebook effects (preserving `warn` vs silent-skip asymmetry!).
     - `effects/varsAndData.ts` — `v2SetVar` (arithmetic helper), `v2DeclareLocalVar`, `v2Random`, `v2Calculate`, string ops (`v2GetCharAt`..`v2ConcatString`, `v2ExtractRegex`, `v2RegexTest`, `v2ReplaceString`), array ops (`v2MakeArrayVar`..`v2SetArrayVar`), dict ops (`v2MakeDictVar`..`v2GetDictValues`).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `additionalPromptAccess` provenance `WeakMap` (`promptAccess`) inside the runtime factory (`triggers.ts`) so nested `v2RunTrigger` calls share slot provenance strictly.
  - Preserve **all 13 `return undefined;` sites** via `{ kind: "abortRun" }` returning `undefined` from `run()` (distinct from `v2StopTrigger`'s `index = trigger.effect.length` which still returns `TriggerResult`!).
  - Preserve `v2SetLorebookActivation` warning vs `v2SetLorebookAlwaysActive` silent skip, `v2ReplaceString` named-group offset quirk, `v2Calculate` synchronous behavior, `v2UpdateChatAt` reading `services.liveChat()`, and `additonalSysPrompt` spelling.
  - Do **NOT** import `runner.ts` or `jobHost.ts` into `triggers/` (keep `triggers.ts` strictly acyclic below `runner.ts` and `memory/jobHost.ts`).
- **Proposed File & Directory Structure** (matching `server/src/prompt/` conventions):
  ```text
  server/src/prompt/
    triggers.ts                 # Public types, compat re-exports, createTriggerRuntime loop + S2 dispatch guard
    triggers/
      helpers.ts                # Pure parsers, copy helpers, selection/loop predicates
      textLimits.ts             # Value limits, setCharAt, fillLoreSlot, checkReplaced, expandGroups
      effects/
        types.ts                # TriggerStepEnv, TriggerStepOutcome, privileged-effect helper
        control.ts              # Condition evaluator, branching/looping, v2RunTrigger, triggerlua
        host.ts                 # S2-gated host effects, alerts, wait, tokenize, command
        chatAndPrompt.ts        # Chat/display/request state/system prompt/author note
        characterAndLore.ts     # Character, persona (S2), legacy & new lorebook CRUD
        varsAndData.ts          # Vars, calc, string/regex, JSON array & dict ops
  ```
- **Dependencies Before vs After**:
  - _Before_: Acyclic single file, `run()` CC=401 / Cog=825 / nesting=8.
  - _After_: Still acyclic! `helpers.ts` & `textLimits.ts` <- `effects/types.ts` <- `effects/{control,host,chatAndPrompt,characterAndLore,varsAndData}.ts` <- `triggers.ts`. Every handler function drops below CC ~20–25 `[E]`.
- **Circular Dependency Prevention Strategy**:
  - `effects/control.ts`'s `v2RunTrigger` calls `env.runNested(...)` (callback injected by `createTriggerRuntime`), avoiding any import back to `triggers.ts`.
  - Relative `.ts` extensions, `import type`, erasable TS (no enums/namespaces).
- **Preserving Existing Public APIs**:
  - `triggers.ts` keeps all 8 value exports and 6 type exports identically (including `additonalSysPrompt` typo and `TriggerEffectLimitError`).
- **Phased Extraction Sequence**:
  1. **PR 1 (Safety net)**: Add comprehensive S2 `lowLevelAccess` matrix test + `return undefined` early-abort test for all 13 sites (zero production changes).
  2. **PR 2 (Zero-risk pure leaves)**: Extract `triggers/helpers.ts` and `triggers/textLimits.ts`; re-export public helpers from `triggers.ts`.
  3. **PR 3 (Types + data-only effects)**: Define `effects/types.ts` with `assertLowLevel` / declarative `requiresLowLevel` wrapper; extract `effects/varsAndData.ts` (including `numOperand` helper & deduplicated pop/shift helper, while keeping exact `v2ReplaceString` & dict behavior).
  4. **PR 4**: Extract `effects/characterAndLore.ts` and `effects/chatAndPrompt.ts`.
  5. **PR 5**: Extract `effects/host.ts` and `effects/control.ts` (flattening `v2If`/`v2IfAdvanced` condition switch into a pure helper); verify `run()` shrinks from 1,699L (`CC=401`) to ~180–250L (`CC < 25` `[E]`).
- **Tests to Reinforce Beforehand**:
  - Full S2 matrix verifying denied & granted execution for all 9 `lowLevelAccess` sites (incl. mixed-provenance `v2SystemPrompt` across nested `v2RunTrigger`, `v2Command`, `v2Tokenize`, `triggerlua`, `v2SetPersonaDesc`, `v2SendAIprompt`, `v2ImgGen`, `v2CheckSimilarity`, `v2RunLLM`).
  - Explicit test covering all 13 `return undefined` sites (distinguishing `abortRun` from `v2StopTrigger`).
  - Test `v2ReplaceString` catch behavior and `v2GetDictVar` on non-own keys (e.g. `"toString"`) to document/pin current semantics.
- **Phase-by-Phase Verification Methods**:
  - `pnpm check:changed`, focused vitest (`triggerRuntime.test.ts`, `triggerRuntime.hostEffects.test.ts`, `triggerRuntime.valueLimits.test.ts`, `manualTriggers.test.ts`, `chatMetadataCoalescing.test.ts`, `cbsLimitsHost.test.ts`, `transformBudget.test.ts`, `memoryAlgorithms.test.ts`, `prompts.test.ts`, `thoughts.test.ts`), `pnpm test:agent --changed`, `pnpm check:tests`, `pnpm check:docs`.
- **Anticipated Side Effects & Rollback Procedures**:
  - Primary risk: dropping a `services.fence(ctx)`, `rethrowFatal`, `leftBlank`, or `lowLevelAccess` check while porting a case, or turning `abortRun` (`return undefined`) into `stopTrigger` (`break`). Mitigated by PR 1's test matrix + declarative `requiresLowLevel` wrapper + small per-category PRs revertible via `git revert`.
- **Tradeoffs / Drawbacks of Separation**:
  - Introduces ~8 files and a `TriggerStepEnv` object passed into effect handlers (minor per-effect call overhead, negligible vs CBS parsing and worker awaits). Worthwhile given `CC=401` / `Cog=825` is otherwise unmaintainable.
- **Expected Agent Efficiency Gains** `[E]`:
  - Editing one effect family (e.g., lorebook CRUD or dict/array ops) drops from reading ~27.6k tokens (`triggers.ts`) to ~3k–5k tokens (**~80–89% reduction** `[E]`).
  - Centralizing `requiresLowLevel` lets security reviewers audit S2 in one table instead of scanning 1,700L.

### 11. Scoring Breakdown

| Dimension           | Category                     | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                                                                                        |
| ------------------- | ---------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | Responsibility entanglement  | 25      | **17** | High       | `[M]`/`[J]` Single trigger domain, but interleaves pure parsers, text limits, cooperative scheduler, var scopes, persistence writers, S2 `lowLevelAccess` boundary, and 102-case interpreter switch spanning 8 effect families. |
| Necessity           | Change frequency & growth    | 20      | **11** | High       | `[M]` Active: `commits90d=51` (35–69), `commits30d=24` (15–29), `commits100c=2`.                                                                                                                                                |
| Necessity           | Function complexity          | 15      | **15** | High       | `[M]` Extreme/Severe: `run()` is 1,699L, `maxCyclomatic=401` (~3× severe threshold 140), `maxCognitive=825` (>3× threshold 250), `maxNesting=8`.                                                                                |
| Necessity           | Dependencies & coupling      | 15      | **6**  | High       | `[M]` `fanOut=13`, `fanInProd=6`, acyclic, `cochangeDistinct90d=244` (>= 40 threshold -> High band).                                                                                                                            |
| Necessity           | Agent navigation cost        | 15      | **10** | High       | `[E]`/`[J]` ~27,576 est. tokens; 1,699L interleaved `run()` switch with 13 `return undefined` exits and scattered S2 gates prevents safe localized edits.                                                                       |
| Necessity           | File size                    | 10      | **4**  | High       | `[M]` 2,283L (2,000–2,499 band = 4).                                                                                                                                                                                            |
| **Necessity Total** |                              | **100** | **63** | **High**   | **P2** (`50 <= 63 <= 64`, `Risk 58 >= 55`, S2 + `CC=401`).                                                                                                                                                                      |
| Risk                | Data consistency & loss risk | 25      | **18** | High       | `[M]`/`[J]` Mutates live chat vars, author's note, character fields, revision-checked `globalLore`, shared persona prompt, and working chat copy (non-transactional across awaits).                                             |
| Risk                | Shared state & side effects  | 20      | **15** | High       | `[M]` Security boundary S2 (`lowLevelAccess` gates + `promptAccess` provenance WeakMap), timers, worker regex, LLM/img/similarity/ask/notice I/O, 11 `console.*` calls.                                                         |
| Risk                | Lack of tests                | 20      | **5**  | High       | `[M]` Strong direct (156 cases, 5,562L) + indirect (51 cases, 1,908L) = 207 cases; gaps in S2 matrix completeness & all 13 `return undefined` sites. Runtime coverage not measured.                                             |
| Risk                | Async & order dependencies   | 15      | **11** | High       | `[M]` 29 awaits, 50 ms cooperative yield + `resumed()` macrotask probe, `v2Command` `syncChat` barrier, `MAX_TRIGGER_DEPTH=10`, per-entry regex await loop, `abortableSleep`.                                                   |
| Risk                | Impact on external APIs      | 10      | **8**  | High       | `[M]` Persisted trigger v2 format, `displayAllowList`/`requestAllowList`, `additonalSysPrompt` spelling, `lowLevelAccess` security contract, 6 prod callers.                                                                    |
| Risk                | Circular dependency risk     | 10      | **1**  | High       | `[M]` Acyclic (`inValueStaticSCC: []`, `inValueAllSCC: []`).                                                                                                                                                                    |
| **Risk Total**      |                              | **100** | **58** | **High**   | Requires S2 + early-exit test matrix before splitting.                                                                                                                                                                          |
