## `shared/cbs/registry.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Keep as is`
- **Priority**: `P4`
- **Necessity**: **29 / 100** | **Risk**: **30 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                                       | Value                                                                                                                                                                     | Tag           |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Total lines (code / comment / blank)         | `2,715` (`2,640` / `36` / `39`)                                                                                                                                           | `[M]`         |
| Bytes / Est. tokens (`bytes / 4`)            | `109,825` / `~27,457`                                                                                                                                                     | `[M]` / `[E]` |
| Callable / Named functions                   | `209` / `182` (`2` >50L, `1` >100L, `1` >200L — the `registerCBS` wrapper)                                                                                                | `[M]`         |
| Registered CBS entries (`registerFunction(`) | `174` total (`148` callable + `26` `doc_only`)                                                                                                                            | `[M]`         |
| Max function (wrapper vs inner)              | `registerCBS` (`88–2715`, `2,628L`, wrapper `cyc=1`, `cog=0`); inner helpers <= `20L` (`randomPickImpl`)                                                                  | `[M]`         |
| Max cyclomatic (name, line)                  | `28` (`metadata` callback, `2041–2135`, flat 17-case `switch`)                                                                                                            | `[M]`         |
| Avg / Sum cyclomatic                         | `2.43` / `442`                                                                                                                                                            | `[M]`         |
| Max cognitive (name)                         | `13` (`metadata` callback)                                                                                                                                                | `[M]`         |
| Max nesting depth                            | `3`                                                                                                                                                                       | `[M]`         |
| Imports (value / type-only)                  | `8` (`5` value / `3` type-only); `0` external deps; all relative `.ts` + erasable TS (`T2` compliant)                                                                     | `[M]`         |
| Exports (value / type-only)                  | `2` value (`defaultCBSRegisterArg`, `registerCBS`) / `1` type re-export block                                                                                             | `[M]`         |
| Fan-in (prod / test)                         | `3` prod (`shared/cbs/evaluator.ts`, `shared/cbs/historyProof.ts`, `src/ts/cbs.ts`) / `1` direct test (`server/src/tests/cbs.test.ts`, `460L`, `23` AST / `19` `it/test`) | `[M]`         |
| Module mutable / rune bindings               | `0` / `0`                                                                                                                                                                 | `[M]`         |
| Async functions / `await` count              | `0` / `0`                                                                                                                                                                 | `[M]`         |
| Duplicate 8-line windows (internal)          | `27` repeated windows (mostly registration boilerplate & small math/dice/date helpers)                                                                                    | `[M]`         |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                           | Line Range(s) | Key Symbols                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Approx. Lines | Tag   |
| -------------------------------------------------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Imports, type re-exports & placeholder catalogue host                                                    | `1–77`        | `defaultCBSRegisterArg` (for `PlaygroundDocs.svelte`, `historyProof.ts`, tests)                                                                                                                                                                                                                                                                                                                                                                                                                 | `77`          | `[M]` |
| `registerCBS` context helpers                                                                            | `88–148`      | `contextChar`, `activeCharacter`, `fieldCharacter`, `contextChat`, `totalMessages`, `printed`                                                                                                                                                                                                                                                                                                                                                                                                   | `61`          | `[M]` |
| Character/user/prompt/history/time macros                                                                | `150–762`     | `char`, `user`, `trigger_id`, `previouscharchat`, `previoususerchat`, `personality`, `description`, `scenario`, `exampledialogue`, `persona`, `mainprompt`, `lorebook`, `userhistory`, `charhistory`, `jb`, `globalnote`, `authornote`, `chatindex`, `firstmsgindex`, `blank`, `messagetime`, `messagedate`, `unixtime`, `isotime`, `isodate`, `messageidleduration`, `idleduration`, `br`, `model`, `axmodel`, `role`, `isfirstmsg`, `jbtoggled`, `maxcontext`, `lastmessage`, `lastmessageid` | `613`         | `[M]` |
| Variables, calc, UI tags & comparisons                                                                   | `764–1021`    | `tempvar`, `settempvar`, `return`, `getvar`, `calc`, `addvar`, `setvar`, `setdefaultvar`, `getglobalvar`, `button`, `risu`, `equal`, `notequal`, `greater`, `less`, `greaterequal`, `lessequal`, `and`, `or`, `not`, `file`                                                                                                                                                                                                                                                                     | `258`         | `[M]` |
| String, math, array & dict macros                                                                        | `1023–1437`   | `startswith`..`pow`, `elementText`, `chargeArrayGrowth`, `arrayelement`, `dictelement`, `objectassert`, `element`, `arrayshift`, `arraypop`, `arraypush`, `arraysplice`, `arrayassert`, `makearray`, `makedict`                                                                                                                                                                                                                                                                                 | `415`         | `[M]` |
| Asset/model/viewport/escape macros                                                                       | `1439–1635`   | `emotionlist`, `assetlist`, `prefillsupported`, `screenwidth`, `screenheight`, `cbr`, `decbo`..`displayescapedsemicolon`, `chardisplayasset`                                                                                                                                                                                                                                                                                                                                                    | `197`         | `[M]` |
| History, range, date/time, module, filter/aggregates, unicode, metadata, ciphers, RNG/dice               | `1637–2298`   | `history`, `range`, `date`, `time`, `moduleenabled`, `moduleassetlist`, `filter`, `all`, `any`, `min`, `max`, `sum`, `average`, `fixnum`, `unicodeencode`, `unicodedecode`, `u`, `ue`, `hash`, `randint`, `dice`, `fromhex`, `tohex`, `metadata`, `iserror`, `xor`, `xordecrypt`, `crypt`, `randomPickImpl`, `random`, `pick`, `roll`, `rollp`                                                                                                                                                  | `662`         | `[M]` |
| Special runtime macros (`hiddenkey`, `comment`, `tex`, `ruby`, `codeblock`, `bkspc`, `erase`, `declare`) | `2300–2465`   | `hiddenkey`, `reverse`, `comment`, `tex`, `ruby`, `codeblock`, `bkspc`, `erase`, `declare`                                                                                                                                                                                                                                                                                                                                                                                                      | `166`         | `[M]` |
| `doc_only` entries for Playground reference & parser-handled syntax                                      | `2467–2715`   | `//`, `?`, asset macros (`asset`..`source`), block statements (`#if`, `#if_pure`, `#when`, `:else`, `#pure`, `#puredisplay`, `#escape`, `#each`), `slot`, `position`                                                                                                                                                                                                                                                                                                                            | `249`         | `[M]` |

`[J]` This is a textbook **single cohesive declarative registry**: every entry is a uniform `registerFunction({ name, callback, alias, description })` call inside one pure function with zero internal branching orchestration. Line count comes from catalogue breadth (`174` entries with doc strings), not architectural entanglement.

### 3. Internal Call Structure & External Dependencies

- **Internal structure** `[M]`: Flat sequential registration inside `registerCBS`. Only 9 tiny inner arrow helpers (`contextChar` `9L`, `activeCharacter` `2L`, `fieldCharacter` `2L`, `contextChat` `9L`, `totalMessages` `1L`, `printed` `1L`, `elementText` `2L`, `chargeArrayGrowth` `14L`, `randomPickImpl` `20L`) are shared across entries. Zero top-level internal call graph.
- **Fan-out (`7` modules, `5` value / `2` type-only, `0` external deps)** `[M]`:
  - Value: `shared/cbs/comments.ts` (`withoutHiddenCalls`), `shared/cbs/limits.ts` (`replaceAllBound`), `shared/greetings.ts` (`greetingText`), `shared/llm.ts` (`LLMFlags`, `LLMFormat`), `shared/lore/overrides.ts` (`mergeOwnerLore`).
  - Type-only: `shared/cbs/types.ts` (`CbsCharacter`, `CBSRegisterArg`, `matcherArg` + re-exports), `shared/database.ts` (`Chat`, `character`, `groupChat`).
  - Strictly satisfies `T2` (relative `.ts` imports, `import type`, erasable TS, zero DOM/rune dependencies, Node type-stripping clean).
- **Fan-in (`3` prod importers)** `[M]`:
  - `shared/cbs/evaluator.ts:14` (runtime evaluation), `shared/cbs/historyProof.ts:2` (catalogue enumeration via `defaultCBSRegisterArg`), `src/ts/cbs.ts:2` (re-export shim for `src/lib/Playground/PlaygroundDocs.svelte`).
- **Cross-file contract coupling** `[M]`:
  - `codeblock` (`:2355–2379`) writes entity-escaped text inside `<pre-hljs-placeholder lang="...">`, tightly coupled to `src/ts/parser/parser.svelte.ts:366–378` (`decodeCodeBody`).
  - `button` (`:894`) emits `risu-trigger`, handled by `src/lib/ChatScreens/Chat.svelte`.
  - `prefillsupported` (`:1462–1478`) reads `LLMFlags.hasPrefill` / `LLMFormat`.
- **SCC membership** `[M]`: **None** (`inValueStaticSCC: []`, `inValueAllSCC: []`, `inAnyEdgeSCC: []`). Completely acyclic.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module mutable / rune state**: `0` / `0` `[M]`. Pure module initialization.
- **Dossier side-effect false positives refuted** `[M]`: Dossier reported `storageDom: 1` and `fsCalls: 3`, but direct `rg` for `localStorage|sessionStorage|document.|window.|readFile|writeFile|existsSync|unlink|mkdir|rmSync|fs.|statSync|openSync` returns **zero code calls** (only `:1305` comment `"JSON document."` and English words in docstrings/comments).
- **Runtime globals & injected side effects** `[M]`:
  - Uses `Date`, `Intl` (via host `dateTimeFormat`), `Math.random`, `Buffer` (polyfilled on client), `TextEncoder`/`TextDecoder`, and injected `arg` host readers/writers (`setChatVar` gated by `matcherArg.runVar` and `matcherArg.rmVar`, `noteVolatile`, `spend`).
  - **No `S1`/`S2`/`S3`/`S4` violations**: CBS returns template strings (including raw HTML for `button`, `risu`, `file`, `comment`, `ruby`, `codeblock`) that the renderer sanitizes through `ParseMarkdown` / `trimMarkdown` (`S1`). `lorebook` calls `matcherArg.noteLorebook?.()` (`:315`) for dynamic-prompt tracking.

### 5. Async Processing, Execution Order & Data Consistency

- **0 async functions, 0 `await`s** `[M]`. Completely synchronous.
- **Cooperative budget (`spend`)** `[M]`: Heavy callbacks call `spend(...)` (`replace` `:1054`, `join` `:1078`, `chargeArrayGrowth` `:1259`, `cbr` `:1503`, `range` `:1687`, `filter` `:1795`, `dice` `:2009`, `roll` `:2252`, `rollp` `:2283`, `bkspc` `:2388`, `erase` `:2423`).
- **Consistency / storage parity** `[M]`:
  - `hiddenkey` (`:2300–2306`) and `comment` (`:2319–2331`) return `null` when `matcherArg.storing?.() && args.length > 0` to keep themselves intact for `forStorage` passes (`editinput`, `editoutput`).
  - `previouscharchat` / `previoususerchat` / `previouschatlog` / `lastmessage` / `history` use `withoutHiddenCalls` and `printed` (strips `discarded`) to prevent leaking hidden calls or discarded-reply costs.
  - `element` (`:1299–1318`) checks `Object.hasOwn(parsed, key)` (prototype-pollution safe), whereas `dictelement` (`:1274`) and `objectassert` (`:1284`) preserve legacy direct lookup / falsy check.
  - Determinism: `pick` (`:2218`), `rollp` (`:2264`), and `hash` (`:1973`) use `pickHashRand` and lazy `totalMessages` (`:146`) to keep windowed chats from loading full history.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git metrics** `[M]`:
  - 30d: `16` commits (`+149 / -179`, net `-30`, churn `328`)
  - 90d: `26` commits (`+2,913 / -198`, net `+2,715`, churn `3,111` — file created/extracted into `shared/` within 90d)
  - 100c: `1` commit (`+2 / -2`, net `0`, churn `4`)
  - Last commit: `964b5c751` (`2026-12-25T23:46:17+09:00`)
  - Distinct co-changed files (90d): `226`
- **Top co-changed files (90d)** `[M]`:
  - `shared/cbs/evaluator.ts` (`12`), `shared/cbs/types.ts` (`12`), `server/src/tests/cbs.test.ts` (`10`), `src/ts/parser/parser.svelte.ts` (`10`), `docs/structure/cbs-rendering.md` (`9`), `server/src/jobs/cbsHost.ts` (`7`), `docs/structure/cbs-rendering/runtime.md` (`5`), `server/src/lua/bindings.ts` (`5`), `server/src/tests/fixtures/cbs-parity.json` (`5`).
- `[J]` Recent 30d churn is **negative net (`-30L`)** and recent 100c churn is tiny (`4L`). High 90d `added90d` reflects moving the catalogue into `shared/cbs/registry.ts`, not runaway growth.

### 7. Duplication, Dead Code & Over-Abstraction

- **Verified internal duplicates (`27` repeated 8-line windows in dossier)** `[M]`:
  - Most hits are normal `registerFunction` boilerplate (`callback: (str, matcherArg, args, vars) => {`, `alias`, `description`). Genuine small logic repetitions:
    - `min` / `max` / `sum` / `average` (`:1845–1919`): repeat `args.length > 1 ? args : parseArray(args[0])` + `Number(f) -> NaN ? 0 : num`.
    - `roll` / `rollp` (`:2233–2298`): repeat dice notation parsing (`split("d")`, `num < 1 || sides < 1 -> "NaN"`).
    - `date` / `time` (`:1700–1748`): repeat timestamp `/ 1000`, `isNaN`, `if (t === 0) noteVolatile?.()`, `dateTimeFormat`.
    - `bkspc` / `erase` (`:2381–2452`): repeat `getNested?.()?.[0]`, `spend(root.length >> 7)`, `trimEnd()`, `setNestedRoot!`.
    - `messagetime` / `messagedate` (`:450–495`): repeat `tokenizeAccurate`, `chatID === -1`, `message.time` guards.
    - `messageidleduration` / `idleduration` (`:547–639`): repeat HH:MM:SS formatting.
- **Minor legacy quirks / metadata issues verified in source** `[M]`:
  - Redundant self-aliases matching `name`: `previouscharchat` (`:200`), `previoususerchat` (`:218`), `globalnote` (`:382`), `isfirstmsg` (`:694`), `arraylength` (`:1118`), `arrayelement`, `dictelement`, `arrayshift`, `arraypop`, `arraypush`, `arraysplice`, `arrayassert`, `makearray`, `makedict`, `fixnum` (preserve for parity unless audited against `PlaygroundDocs`).
  - `ue` (`:1963`): alias is `["unicodeencodefromhex"]` even though it actually decodes hex to a character (`String.fromCharCode(parseInt(args[0], 16))`), matching `u`.
  - Unused `const db = getDatabase()` reads inside `lastmessage` (`:731`), `lastmessageid` (`:749`), `emotionlist` (`:1421`), `chardisplayasset` (`:1616`), `pick` (`:2220`), `rollp` (`:2284`) — harmless if `getDatabase` has no side effects, note `getDatabase()` triggers `scopedDb()` target-existence checks in `scopedCbsEvaluator` (`parser.svelte.ts:2312`), so **do not remove blindly**!
- **Unreferenced private top-level**: `[]` `[M]`. **Over-abstraction**: None — remarkably flat and direct.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage not measured (no coverage run in scope).**
- **Direct test file (`1` file)** `[M]`:
  - `server/src/tests/cbs.test.ts` (`460L`, `23` AST cases / `19` `it/test` blocks).
- **Indirect test suites verified via `rg`** `[M]`:
  - `src/ts/parser/tests/cbs/`: `conditionals.test.ts` (`29`), `loop.test.ts` (`16`), `escapes.test.ts` (`14`), `hostParity.test.ts` (`10`), `strings.test.ts` (`9`), `limits.test.ts` (`6`), `prefill.test.ts` (`3`), `toggles.test.ts` (`2`), `lib.ts` (`1` helper).
  - `server/src/tests/`: `cbsLimits.test.ts` (`36`), `cbsLimitsHost.test.ts` (`12`), `cbsLimitsJobs.test.ts` (`9`), `cbsCallDepth.test.ts` (`9`), `cbsTimeLimitsOptions.test.ts` (`4`), `cbsToggles.test.ts` (`2`), plus `server/src/tests/fixtures/cbs-parity.json`.
  - `src/lib/Playground/PlaygroundDocs.test.ts` (spies on `cbs.registerCBS`).
- **Significant coverage gap verified via name scan** `[M]`:
  - Confirms `docs/structure/cbs-rendering/runtime.md` Tests note ("Many registry functions have no direct tests"): of `148` callable CBS functions, **`61` are not even mentioned by name** in `src/ts/parser/tests/cbs/` or `server/src/tests/cbs*.test.ts`, including `addvar`, `notequal`, `greater`, `less`, `greaterequal`, `lessequal`, `spread`, `arraylength`, `round`, `floor`, `ceil`, `abs`, `remaind`, `tonumber`, `pow`, `arrayelement`, `dictelement`, `arrayshift`, `arraypop`, `arraypush`, `arraysplice`, `makearray`, `makedict`, `emotionlist`, `assetlist`, `xor`, `xordecrypt`, `crypt`, `dice`, `fromhex`, `tohex`, `exampledialogue`, `jb`, `globalnote`, `unixtime`, `isotime`, `isodate`, `axmodel`, `isfirstmsg`, `jbtoggled`, `maxcontext`.
- **Regression risk** `[J]`: Changing any helper or callback subtly breaks upstream card compatibility (`cbs-parity.json`). The main risk is **missing unit tests**, not file length.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. token cost**: `~27,457` tokens (`109,825 / 4`) `[E]`.
- **Why agents rarely need to over-read it** `[J]`: Entries are flat, independent, and uniquely named; `rg -n 'name: "<fn>"' shared/cbs/registry.ts` jumps straight to any 10–30 line registration.
- **Owning guide read via `node util/docsRead.mjs cbs-rendering/runtime --all`** `[M]`:
  - `docs/structure/cbs-rendering/runtime.md` (`12,659` bytes) accurately describes `shared/cbs/registry.ts`, `src/ts/cbs.ts` re-exports, `defaultCBSRegisterArg`, `doc_only`, `PlaygroundDocs.svelte`, `historyProof.ts`, `cbs-parity.json`, date/time quirks, `lastmessage`, and the sparse direct test coverage.
  - Note: `runtime.md:45` mentions `src/ts/parser/tests/cbs/` and `PlaygroundDocs.svelte` — matches verified `rg` callers 100%.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Keep as is`**. Do **not** split `shared/cbs/registry.ts` just to reduce its `2,715`-line count:
  - It is a cohesive, pure, acyclic, zero-state declarative catalogue strictly compliant with `T2` (relative `.ts`, `import type`, erasable TS).
  - Splitting `registerCBS` into 5–8 sub-files (`math.ts`, `arrays.ts`, `strings.ts`, `chat.ts`, `docs.ts`, etc.) would add extra file hops, require passing `arg`/helpers across modules, increase import count in `shared/`, and hurt `rg`-based discoverability without reducing any cyclomatic, state, async, or SCC risk (`0` SCC, `0` async, `0` state, avg `cyc=2.43`).
  - Only **opportunistic, in-file micro-cleanups** (optional, when next editing those specific entries) and **test reinforcement** are warranted.
- **Extractable Units**: None recommended at module level. Optional _in-file_ local helpers inside `registerCBS` (only if touching them during a feature/bugfix PR):
  - `numericArgs(args)` / `parseDiceNotation(raw)` / `formatTimestamp(args, fallback)` / `formatDurationMs(ms)` — saves ~60 lines of real duplication without creating extra files.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `registerCBS` as the single source of truth enumerated synchronously by `evaluator.ts`, `historyProof.ts`, and `PlaygroundDocs.svelte`.
  - Do not drop seemingly unused `const db = getDatabase()` calls without verifying `scopedCbsEvaluator`'s target-existence guard (`parser.svelte.ts:2312`).
  - Keep `codeblock` escaping rules in lockstep with `src/ts/parser/parser.svelte.ts:366–378` (`decodeCodeBody`).
- **Proposed File & Directory Structure**: Unchanged (`shared/cbs/registry.ts`).
- **Dependencies Before vs After**: Unchanged (`7` fan-out, `3` fan-in, `0` SCC).
- **Circular Dependency Prevention Strategy**: Already acyclic; preserve `T2` relative `.ts` + `import type` rules.
- **Preserving Existing Public APIs**: Unchanged (`defaultCBSRegisterArg`, `registerCBS`, type re-exports).
- **Phased Extraction Sequence**: No extraction phases. Optional single PR: add focused table-driven CBS tests in `src/ts/parser/tests/cbs/` (and/or `server/src/tests/cbs.test.ts`) covering the `61` unmentioned callable functions.
- **Tests to Reinforce Beforehand**:
  - Table-driven parity tests for the `61` untested callable functions: arithmetic/rounding (`addvar`, `round`, `floor`, `ceil`, `abs`, `remaind`, `tonumber`, `pow`, `fixnum`), comparisons (`notequal`, `greater`, `less`, `greaterequal`, `lessequal`), arrays/dicts (`spread`, `arraylength`, `arrayelement`, `dictelement`, `arrayshift`, `arraypop`, `arraypush`, `arraysplice`, `makearray`, `makedict`), ciphers (`xor`/`xordecrypt`, `crypt`), dice/hex (`dice`, `fromhex`, `tohex`), and chat/model/meta reads (`exampledialogue`, `jb`, `globalnote`, `axmodel`, `isfirstmsg`, `jbtoggled`, `maxcontext`).
- **Phase-by-Phase Verification Methods**: `pnpm check:changed`, `pnpm --silent test:agent server/src/tests/cbs*.test.ts src/ts/parser/tests/cbs`, `pnpm check:tests`.
- **Anticipated Side Effects & Rollback Procedures**: Zero structural risk; keeping the file intact avoids churn across `evaluator.ts`, `historyProof.ts`, `src/ts/cbs.ts`, and `docs/structure/cbs-rendering/runtime.md`.
- **Tradeoffs / Drawbacks of Separation** _(why rejected)_: Splitting would create 6–8 small modules with duplicated `CBSRegisterArg` plumbing, break single-file scanning for `PlaygroundDocs` catalogue order, and increase cross-file navigation cost for zero architectural benefit.
- **Expected Agent Efficiency Gains** `[E]`: `0` structural savings needed; targeted `rg -n 'name: "..."'` + 40-line `Read` already costs only `~300–500` tokens per function edit.

### 11. Scoring Breakdown

| Dimension           | Category                    | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                                                  |
| ------------------- | --------------------------- | ------- | ------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | Responsibility entanglement | 25      | **3**  | High       | `[M]`/`[J]` Single cohesive declarative catalogue of 174 `registerFunction` entries sharing one contract -> (0–4).                                                                        |
| Necessity           | Change frequency & growth   | 20      | **8**  | High       | `[M]` `commits30d: 16` (15–29 enters Active band 8–11), though `commits90d: 26`, `commits100c: 1`, and `net30d: -30` keep it at the bottom edge of Active.                                |
| Necessity           | Function complexity         | 15      | **4**  | High       | `[M]` `registerCBS` is a wrapper (`cyc=1`), NOT a leaf; max inner `cyc=28` (`metadata` flat switch), `cog=13`, avg `cyc=2.43`, 0 inner fns >100L (+1 for >2,000L wrapper) -> (3–5).       |
| Necessity           | Dependencies & coupling     | 15      | **3**  | High       | `[M]` `fanOutCount: 7` (5 value), `fanInProdCount: 3`, 0 external deps, 0 SCC, strict `.ts` erasable TS -> (3–5).                                                                         |
| Necessity           | Agent navigation cost       | 15      | **6**  | High       | `[E]`/`[J]` `~27,457` est. tokens (25k–40k) if read whole, but flat entries + accurate `runtime.md` make targeted `rg` + slice trivial -> (4–6).                                          |
| Necessity           | File size                   | 10      | **5**  | High       | `[M]` `2,715` lines (2,500–2,999 = 5).                                                                                                                                                    |
| **Necessity Total** |                             | **100** | **29** | **High**   | **P4 (`< 38` and `Keep as is`).**                                                                                                                                                         |
| Risk                | Data consistency & loss     | 25      | **6**  | High       | `[M]` Pure template callbacks; writes only via injected `setChatVar` when `runVar` is true, plus `forStorage` comment/hiddenkey handling -> (5–9).                                        |
| Risk                | Shared state & side effects | 20      | **2**  | High       | `[M]` 0 module mutable state, 0 runes, 0 I/O/DOM/fs (dossier regex hits refuted in source); only `Date`/`Math.random`/`Buffer` -> (0–3).                                                  |
| Risk                | Lack of tests               | 20      | **12** | High       | `[M]` 1 direct test + 14 indirect CBS suites + `cbs-parity.json`, yet **61 of 148 callable functions** are unmentioned by name in CBS tests (matches `runtime.md` Tests note) -> (12–15). |
| Risk                | Async & order dependencies  | 15      | **1**  | High       | `[M]` 0 async, 0 await, purely synchronous -> (0–2).                                                                                                                                      |
| Risk                | Impact on external APIs     | 10      | **9**  | High       | `[M]` Public CBS card template language shared across client & server + `codeblock` serialization coupled to `parser.svelte.ts` -> (9–10).                                                |
| Risk                | Circular dependency risk    | 10      | **0**  | High       | `[M]` Completely acyclic (`inAnyEdgeSCC: []`) -> (0–1).                                                                                                                                   |
| **Risk Total**      |                             | **100** | **30** | **High**   | **Only real risk is sparse test coverage on 61 legacy CBS functions, not structure.**                                                                                                     |
