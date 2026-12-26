## `src/ts/translator/translator.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Partial extraction`
- **Priority**: `P2`
- **Necessity**: **61 / 100** | **Risk**: **56 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                                          | Value                                                                                                                                                                                          | Tag         |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Total lines                                     | 1,784                                                                                                                                                                                          | `[M]`       |
| Code / Comment / Blank lines                    | 1,686 / 76 / 22                                                                                                                                                                                | `[M]`       |
| File size (bytes)                               | 78,425                                                                                                                                                                                         | `[M]`       |
| Estimated tokens (`bytes / 4`)                  | 19,607                                                                                                                                                                                         | `[E]`       |
| Named functions / All callables                 | 62 / 100                                                                                                                                                                                       | `[M]`       |
| Function lines (avg / p90 / max)                | 26 / 72 / 257                                                                                                                                                                                  | `[M]`       |
| Functions >50L / >100L / >200L                  | 8 / 6 / 1                                                                                                                                                                                      | `[M]`       |
| Largest function                                | `translateHTML` (`L806–1062`, 257L)                                                                                                                                                            | `[M]`       |
| Max cyclomatic (AST)                            | 43 (`translateHTML`, `L806`); ~72 incl. nested closures                                                                                                                                        | `[M]`/`[E]` |
| Sum / Avg cyclomatic (AST)                      | 338 / 5.45                                                                                                                                                                                     | `[M]`       |
| Max cognitive (AST)                             | 57 (`translateHTML`)                                                                                                                                                                           | `[M]`       |
| Max nesting depth                               | 5 (`applyEdittransRegex`, `L1662–1784`)                                                                                                                                                        | `[M]`       |
| Imports (total / value / type-only)             | 34 / 31 / 3 (incl. 3 external: `localforage`, `svelte/store`, `send.mp3`)                                                                                                                      | `[M]`       |
| Exports (value / type-only)                     | 17 / 1 (`LLMCacheEntry`)                                                                                                                                                                       | `[M]`       |
| Fan-out (internal total / value)                | 31 / 26                                                                                                                                                                                        | `[M]`       |
| Fan-in prod (total / value)                     | 11 / 11                                                                                                                                                                                        | `[M]`       |
| Fan-in test (dossier / verified colocated)      | 25 (dossier) / 9 direct `translator.ts` suites in `src/ts/translator/`                                                                                                                         | `[M]`       |
| Module mutable bindings                         | 12 JS bindings verified (dossier `moduleState`: 11 + `deeplxWaiting` `L141`; plus `LLMCacheStorage` & `acquireTranslationSlot` closure state); dossier `moduleMutableBindings=3` (`let`s only) | `[M]`       |
| Svelte runes                                    | 0                                                                                                                                                                                              | `[M]`       |
| Async functions / `await` expressions           | 27 / 49                                                                                                                                                                                        | `[M]`       |
| Duplicate 8-line windows                        | 0                                                                                                                                                                                              | `[M]`       |
| Static value SCC / All-value SCC / Any-edge SCC | **53 files** / 106 files / 124 files                                                                                                                                                           | `[M]`       |

> **Closure-inclusive complexity note**: AST metrics heavily undercount inner functions/callbacks in this file:
>
> - `translateWithSlot` (`L215–316`, 102L): AST `cyc=6, cog=7, await=0` vs `~23, await=2` `[E]` (inner `produce`, `leave`, `onAbort`).
> - `translateRenderedLLM` (`L1320–1391`, 72L): AST `cyc=3, cog=2, await=0` vs `~16` `[E]` (inner `produce`, `claim`, `leave`, `onAbort`).
> - `translateHTML` (`L806–1062`, 257L): AST `cyc=43, cog=57, await=7` vs `~72, await=11` `[E]` (inner `collectNode`, `translateBatch`, `translateJobs`).
> - `translateLLM` (`L1408–1568`, 161L): AST `cyc=30, cog=36, await=5` vs `~57, await=10` `[E]` (inner `stored`, `changedElsewhere`, `publish`, pipeline callback).
> - `runTranslator` (`L333–439`, 107L): AST `cyc=25, await=4` vs `~33, await=5` `[E]`.
> - `applyEdittransRegex` (`L1662–1784`, 123L): AST `cyc=29, cog=55, nesting=5` vs `~34` `[E]`.

### 2. Responsibilities & Code Locations

| Responsibility                                                                                                                 | Line Range(s)            | Key Symbols                                                                                                                                                                                                                                                                                                                                                                                                                      | Approx. Lines | Tag         |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------- |
| Non-LLM in-memory LRU pair cache (`4M` UTF-16 chars)                                                                           | `L78–125`                | `MemoryCacheEntry`, `memoryCacheEntries`, `memoryCacheByOrigin`, `memoryCacheByTrans`, `readMemoryCache`, `dropMemoryCacheEntry`, `writeMemoryCache`                                                                                                                                                                                                                                                                             | 48            | `[M]`/`[J]` |
| Non-LLM provider config, slot limiter & flight coalescing                                                                      | `L140–316`               | `deeplxLastSent`, `deeplxWaiting`, `acquireTranslationSlot`, `getCurrentTranslatorPreset`, `memoryTranslationContext`, `memoryInFlight`, `translate`, `translateWithSlot`                                                                                                                                                                                                                                                        | 177           | `[M]`/`[J]` |
| Line-protected chunk orchestration & HTTP/aux provider adapters (DeepL, DeepLX, Google exp/gtx)                                | `L333–763`               | `runTranslator`, `translateUnbatchedLines`, `providerPayloadText`, `fetchTranslationProvider`, `auxiliaryTranslationTransport`, `translateMain`, `closeUpAsterisks`, `translateVox`, `jaTrans`, `isExpTranslator`                                                                                                                                                                                                                | 431           | `[M]`/`[J]` |
| DOM traversal, `combineTranslation` flattening, DeepLX `■` batching, worker pool & `editdisplay`/Markdown write-back           | `L806–1066`              | `translateHTML`, `needSuperChunkedTranslate`                                                                                                                                                                                                                                                                                                                                                                                     | 261           | `[M]`/`[J]` |
| LLM context capture, version-pinned card resolution & cache key hashing                                                        | `L1069–1212`             | `LLMTranslationContext`, `translationCharacter`, `translationScriptCharacter`, `translatorNote`, `renderedLLMContext`, `llmTranslationContext`, `chatlessRequestIds`, `llmCacheKeyPrefix`, `llmTranslationCacheKey`                                                                                                                                                                                                              | 144           | `[M]`/`[J]` |
| Browser `LLMTranslateCache` (LocalForage), fallback retention, cut-off fencing & LLM flight coalescing / execution / JSON CRUD | `L131–133`, `L1216–1630` | `LLMCacheStorage`, `renderedFallback`, `retainRenderedAnswer`, `readLLMCacheEntry`, `writeLLMCacheEntry`, `CutOffTranslationError`, `cutOffTranslations`, `cutOffTranslationKey`, `keepsCutOffSource`, `rememberCutOffTranslation`, `llmInFlight`, `llmGenerations`, `translateRenderedLLM`, `translateLLM`, `getLLMCache`, `visitLLMCache`, `searchLLMCache`, `exportLLMCacheAsJSON`, `importLLMCacheFromJSON`, `clearLLMCache` | 418           | `[M]`/`[J]` |
| `edittrans` regex script compiler & runner                                                                                     | `L1632–1784`             | `pEdittransScript`, `applyEdittransToStoredTranslation`, `applyEdittransRegex`                                                                                                                                                                                                                                                                                                                                                   | 153           | `[M]`/`[J]` |

### 3. Internal Call Structure & External Dependencies

- **Internal clusters** `[M]`:
  - `translate` (`L197`) -> `translateWithSlot` (`L215`) -> `readMemoryCache`/`writeMemoryCache` + `runTranslator` (`L333`).
  - `runTranslator` branches between `translateProtectingLines` (LLM) and `translateUnbatchedLines` (non-LLM), calling `translateMain` (`L528`). For LLM, `runTranslator` also reaches directly into `llmTranslationContext`, `llmCacheKeyPrefix`, `readLLMCacheEntry`, `writeLLMCacheEntry`, and `cutOffTranslations` helpers for multi-line framed batch caching.
  - `translateHTML` (`L806`) branches to `translateRenderedLLM` (`L1320`) -> `translateLLM` (`L1408`) for LLM, or collects DOM text nodes -> DeepLX `■` batches / 10-worker pool (`translateWithSlot`) -> `serverProcessScript` + `applyMarkdownToNode`, and both paths finish in `applyEdittransRegex` (`L1662`).
  - `translateVox` (`L744`) -> `jaTrans` (`L748`) -> `runTranslator` directly (bypasses pair cache/slots).
  - `applyEdittransToStoredTranslation` (`L1644`) is a narrow entry into `translationScriptCharacter` + `applyEdittransRegex`.
- **Key fan-in prod callers (11 total)** `[M]`:
  - UI: `Chat.svelte`, `ChatBody.svelte`, `DefaultChatScreen.svelte`, `Suggestion.svelte`, `HypaV3Modal.svelte`, `modal-summary-item.svelte`, `PlaygroundTranslation.svelte`.
  - TS core: `src/ts/characters.ts` (`exportChat`), `src/ts/plugins/apiV3/v3.svelte.ts` (`getLLMCache`/`searchLLMCache`), `src/ts/process/tts.ts` (`runTranslator`, `translateVox`), `src/ts/setting/translationSettingsData.ts` (cache search/export/import/clear).
- **Key fan-out (31 total, 26 value)** `[M]`:
  - Shared: `shared/auxTargets.ts`, `shared/scripts/regex.ts`, `shared/scripts/regexRows.ts`, `shared/sections.ts`, `shared/settings.ts` (type), `shared/translation/hash.ts`, `shared/translation/pipeline.ts`.
  - Client core: `globalApi.svelte.ts` (`globalFetch`), `network/auxFetch.ts`, `storage/auxSecrets.ts`, `process/request/request.ts`, `process/localSends.ts`, `parser/parser.svelte.ts`, `parser/transformClient.ts`, `parser/chatStyleSyntax.ts`, `parser/renderErrors.ts`, `process/modules.ts`, `storage/characterVersions.svelte.ts`, `storage/chatBinding.svelte.ts`, `storage/chatStore.svelte.ts`, `storage/settingsViews.svelte.ts`, `alert.ts`, `util.ts`, `lang/index.ts`.
  - External: `localforage`, `svelte/store`, `../../etc/send.mp3`.
- **SCC membership** `[M]`:
  - **In the 53-file client static value SCC** (`inValueStaticSCC: [53]`), bridged in by `characters.ts` -> `translator.ts` and out through `globalApi.svelte.ts`, `parser.svelte.ts`, `request.ts`, `modules.ts`, `chatStore.svelte.ts`, `alert.ts`, `util.ts`, etc.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable bindings (12 JS bindings + 2 stateful objects)** `[M]`:
  - Pair cache: `memoryCacheEntries` (`Set`, `L82`), `memoryCacheByOrigin` (`Map`, `L83`), `memoryCacheByTrans` (`Map`, `L84`), `memoryCacheChars` (`let`, `L85`).
  - DeepLX pacer & slot limiter: `deeplxLastSent` (`let`, `L140`), `deeplxWaiting` (`number[]`, `L141` — missed by dossier), `acquireTranslationSlot` (closure semaphore over `MAX_TRANSLATION_WORKERS = 10`, `L144`).
  - Non-LLM flight coalescing: `memoryInFlight` (`Map`, `L190`).
  - LLM IndexedDB store: `LLMCacheStorage` (`localforage` instance `"LLMTranslateCache"`, `L131`).
  - LLM fallback & cut-off tracking: `renderedFallback` (`Map`, `L1216`, max 128 entries / 4M chars), `cutOffTranslations` (`Set`, `L1280`, max 1,000 entries).
  - LLM flight coalescing & write fencing: `llmInFlight` (`Map`, `L1316`), `llmGenerations` (`Map`, `L1317`), `nextLLMGeneration` (`let`, `L1318`).
- **Side effects** `[M]`:
  - Network/LLM: `globalFetch`, `auxFetchJson` (`deepl-translate`, `deepl-free-translate`, `deeplx-translate`), `requestChatData(..., "translate")`, `serverProcessScript(..., "editdisplay")`.
  - DOM/Media: `DOMParser` (`L669`, `L875`), `XMLSerializer` (`L1051`), `newNode.innerHTML = processedTranslated` (`L1044` — `unsafeHtml: 2` in dossier, sanitized downstream by `ChatBody` / `sanitizeExportHtml` per `translation.md:426`), `new Audio(sendSound).play()` (`L1564`).
  - UI/Alerts & Persistence: `alertError`, `LLMCacheStorage` (`localforage`), polyfilled Node `Buffer.from(body, "hex")` (`L1481–1482`).
  - Timers: 1 (`sleepAbortable` for DeepLX 3s wait at `L615` + timeout inside `fetchTranslationProvider` at `L494`).

### 5. Async Processing, Execution Order & Data Consistency

- **Coalesced flights with last-subscriber abort** `[M]`: Both `translateWithSlot` (`L215–316`) and `translateRenderedLLM` (`L1320–1391`) share one `AbortController` per key; individual callers detach on abort, and only when the last subscriber leaves is the producer aborted and evicted.
- **Permit release ordering** `[M]`: In `translateWithSlot` (`L267–273`), failure subscribers (`onFailure`) run synchronously _before_ releasing the worker permit, letting `translateHTML`'s `translateJobs` pool abort sibling queued jobs immediately.
- **DeepLX FIFO spacing** `[M]`: `translateMain` (`L605–619`) reserves `slot = max(now, max(deeplxLastSent, lastWaiting) + 3000)` before awaiting, preventing concurrent callers from colliding on the same 3 s slot.
- **LLM publication fencing & cross-tab overwrite guard** `[M]`: `translateLLM` (`L1443–1466`) claims a monotonic generation (`llmGenerations`) on cache miss or regeneration. Before publishing, `changedElsewhere()` re-reads `LLMCacheStorage` and refuses to overwrite another tab's edit (alerting `translationEditPreserved` on regenerate). `writeLLMCacheEntry` (`L1254–1267`) and `clearLLMCache` (`L1626–1630`) zero `producer.newest` so in-flight renders cannot overwrite explicit edits, imports, or clears.
- **Detached context across awaits** `[M]`: `runTranslator` (`L354–360`) and `translateHTML` (`L827–845`) deep-clone the preset and capture `chatlessRequestIds` / `transform` / version-pinned character snapshot before awaiting so chat switches cannot alter cache keys or target IDs.
- **Cut-off retry fencing** `[M]`: Uncached token-limit truncations land in `cutOffTranslations` keyed by `[cacheKey, FORWARDED_PRESET_KEYS, models]` (`L1284–1296`), keeping source on automatic redraws until manual press or setting change.
- **Inconsistency edge** `[J]`: `runTranslator` explicitly documents (`L328–329`) and `translateLLM` confirms (`L1433–1436`) that an abort during the final cache write (`publish`) has no subsequent signal check and can still resolve, and rendered LLM translation has no `translateHTML` deadline (`translation.md:437`).

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git metrics** `[M]`:
  - 30d: **33 commits**, `+679 / -335` (`net30d=+344`, `churn30d=1,014`).
  - 90d: **71 commits**, `+2,032 / -1,007` (`net90d=+1,025`, `churn90d=3,039`).
  - 100c: **2 commits**, `+45 / -13` (`net100c=+32`, `churn100c=58`). Last commit: `4a1de09e6` (`2026-12-26T02:17:36+09:00`).
  - Distinct co-changed files (90d): **378**.
- **Top co-changed files (90d)** `[M]`:
  1. `src/ts/translator/translatorLLM.test.ts` (28)
  2. `docs/structure/translation.md` (19)
  3. `src/lang/en.ts` (16)
  4. `src/ts/translator/translatorMedia.test.ts` (15)
  5. `docs/structure/media-aux.md` (15)
  6. `src/lang/ko.ts` (14)
  7. `src/lib/ChatScreens/Chat.svelte` (13)
  8. `src/ts/translator/translateHtmlLifetime.test.ts` (11)
  9. `src/lib/ChatScreens/ChatBody.svelte` (10)
  10. `src/ts/translator/translateHtmlWorkers.test.ts` (10)
  11. `server/src/translation/runner.ts` (9)
  12. `src/ts/parser/parser.svelte.ts` (9)
- **Hotspot insight** `[J]`: Very active bug-fix velocity (`33c/30d`, `2c/100c`) concentrated around LLM truncation, edit preservation, Google emphasis spacing, style blocks, and reasoning stripping — all sharing one file with `edittrans` regexes and DOM traversal.

### 7. Duplication, Dead Code & Over-Abstraction

- **Dossier anomalies verified** `[M]`:
  - `internalDuplicates8Line`: **0** repeated windows (verified).
  - `unreferencedPrivateTopLevel`: **[]** (verified).
- **Cross-file duplication** `[M]`:
  - `applyEdittransRegex` (`L1662–1784`) duplicates regex flag parsing (beyond `parseFlagActions`), `move_top`/`move_bottom`, and `$<name>` substitution from `shared/scripts/regex.ts:240` — confirmed by identical `parseInt(v.substring(2, v.length - 1))` bug/compat quirk and comment at `L1763` (`//kept identical to processScriptFull, where parseInt on a group name never resolves`).
- **Pass-through / minor indirection** `[M]`:
  - `translateVox` (`L744–746`) -> `jaTrans` (`L748–750`) -> `runTranslator` is a trivial two-hop wrapper (`jaTrans` adds nothing).
  - `translate` (`L197–205`) is a thin forwarding wrapper over `translateWithSlot` (`L215`).
  - `getCurrentTranslatorPreset` (`L150–152`) simply forwards `currentTranslatorPreset()`.
- **Environment quirk** `[M]`: Uses polyfilled Node `Buffer.from(body, "hex")` (`L1481–1482`) inside browser code instead of a browser hex helper.
- **No dead legacy code found**; `needSuperChunkedTranslate` (`L1064–1066`) and `isExpTranslator` (`L757–763`) are actively called.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage**: Not measured (no coverage run in scope).
- **Direct test suites verified in `src/ts/translator/`** `[M]`:
  - `translatorLLM.test.ts` (1,905L, 52 cases; 248 symbol refs).
  - `translatorMedia.test.ts` (732L, 14 cases; 21 symbol refs).
  - `translateHtmlWorkers.test.ts` (683L, 16 cases).
  - `translateHtmlLifetime.test.ts` (436L, 17 cases).
  - `edittransRegex.test.ts` (189L, 21 cases).
  - `translatorAuxCredentials.test.ts` (162L, 1 case).
  - `translatorMemoryCache.test.ts` (137L, 3 cases).
  - `translatorMemoryOverhead.test.ts` (118L, 2 cases).
  - `translationExport.test.ts` (365L, 1 case).
  - Total direct `translator.ts` suites: **4,727L, 127 test cases** `[M]` (dossier also counts 25 total importing test files / 657 cases incl. UI suites).
- **Indirect / consumer suites verified** `[M]`: `Chat.test.ts`, `Chat.controls.test.ts`, `Chat.draft.test.ts`, `Chat.interactions.svelte.test.ts`, `ChatBody.svelte.test.ts`, `ChatBody.styles.svelte.test.ts`, `Suggestion.svelte.test.ts`, `HypaV3Modal.fence.test.ts`, `PlaygroundTranslation.test.ts`, `ttsPlayback.test.ts`, `translationSettingsData.test.ts`, `charactersCapture.test.ts`, `pluginContext.test.ts`.
- **Untested / lightly tested risky paths** `[J]`:
  - `translateVox` -> `jaTrans` only exercised indirectly via `ttsPlayback.test.ts` (note mock check).
  - `importLLMCacheFromJSON` partial write failure counting (`L1611–1623`) and `new Audio(sendSound).play()` trigger (`L1564`) under `isNewest() && !signal?.aborted`.
  - DeepL/DeepLX experimental Google HTML DOM fallback (`.result-container` scraping, `L669–672`) when Google returns malformed HTML or empty text.
  - Note: `translation.md:413–415` warns that `translatorLLM`, `translatorMedia`, `translatorMemoryCache`, and `translatorMemoryOverhead` mock `src/ts/util` (including `getNodetextToSentence`), so only `translateHtmlLifetime.test.ts` exercises the real flattening helper.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. tokens**: ~19,607 `[E]` (1,784L). Six functions exceed 100L, and LLM state (`LLMCacheStorage` at `L131`, `llmTranslationContext` at `L1143`, `renderedFallback` at `L1216`, `cutOffTranslations` at `L1280`, `llmInFlight` at `L1316`) is split around `translateHTML` (`L806–1062`), forcing agents to read across the whole file when tracing a single LLM bug.
- **Owning guide checked via `node util/docsRead.mjs`** `[M]`:
  - `docs/structure/translation.md` (`Translator`, `LLM translation`, `Translator pipeline and slots`, `Rendered translation`, `State`, `Coupling`, `Invariants`, `Tests`, `Limitations`): Very accurate! Verified `renderedFallback` bounds (`128` / `4M` UTF-16 units, `translation.md:320` vs `L1217`/`L1221`), `MAX_TRANSLATION_WORKERS = 10` (`translation.md:330` vs `L143`), `cutOffTranslations` behavior (`translation.md:302`), `auxSecretSet` keyed DeepL/DeepLX routing (`translation.md:21–27` vs `L589`/`L638`), `combineTranslation` flattening, and `applyEdittransRegex` ordering (`translation.md:379` vs `L1680–1727`).
- **Minor guide note** `[J]`: `translation.md:15` accurately summarizes responsibilities, though splitting `translator.ts` into dedicated cache, provider, and `edittrans` modules would make the guide's own `Files` subsections map 1:1 to files.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction`. With `commits30d=33`, `commits90d=71`, 6 functions >100L, 12+ mutable bindings, and membership in the 53-file static value SCC, `translator.ts` is changing rapidly across three loosely coupled tracks: (a) LLM cache/pipeline/cut-off logic, (b) non-LLM HTTP providers & pair cache, and (c) `edittrans` regex post-processing + DOM `translateHTML`. Extracting the leaf/pure pieces first yields clean separation with zero behavioral drift and begins shrinking SCC fan-out.
- **Extractable Units**:
  1. `src/ts/translator/edittransRegex.ts`: Move `pEdittransScript`, `applyEdittransRegex`, and optionally `translationScriptCharacter`-dependent `applyEdittransToStoredTranslation` (`L1632–1784`, ~153L). Purely regex/CBS script application; zero cache/network/localforage coupling!
  2. `src/ts/translator/memoryCache.ts`: Move `MemoryCacheEntry`, `MEMORY_CACHE_CHARS`, `MEMORY_CACHE_ENTRY_OVERHEAD`, `memoryCacheEntries`, `memoryCacheByOrigin`, `memoryCacheByTrans`, `memoryCacheChars`, `readMemoryCache`, `dropMemoryCacheEntry`, `writeMemoryCache` (`L78–125`, ~48L). Pure zero-dependency LRU cache!
  3. `src/ts/translator/providers.ts`: Move `DEEPLX_SPACING_MS`, `deeplxLastSent`, `deeplxWaiting`, `TRANSLATION_PROVIDER_DEADLINE_MS`, `providerPayloadText`, `fetchTranslationProvider`, `auxiliaryTranslationTransport`, `SPACED_LETTER`, `PADDED_PAIR`, `closeUpAsterisks`, and non-LLM provider dispatch from `translateMain` (`L140–141`, `L468–741`, ~215L).
  4. `src/ts/translator/llmCache.ts`: Move `LLMCacheStorage`, `LLMTranslationContext`, `renderedFallback`, `MAX_RENDERED_FALLBACK_ENTRIES`, `retainRenderedAnswer`, `LLMCacheEntry`, `readLLMCacheEntry`, `writeLLMCacheEntry`, `CutOffTranslationError`, `LLMTranslationFailure`, `cutOffTranslations`, `MAX_CUT_OFF_TRANSLATIONS`, `cutOffTranslationKey`, `keepsCutOffSource`, `rememberCutOffTranslation`, `llmInFlight`, `llmGenerations`, `nextLLMGeneration`, `llmCacheKeyPrefix`, `getLLMCache`, `visitLLMCache`, `searchLLMCache`, `exportLLMCacheAsJSON`, `importLLMCacheFromJSON`, `clearLLMCache` (`L131–133`, `L1069–1087`, `L1189–1318`, `L1571–1630`, ~240L).
  5. _(Follow-up)_ `src/ts/translator/llmTranslator.ts`: Move `translationCharacter`, `translationScriptCharacter`, `translatorNote`, `renderedLLMContext`, `llmTranslationContext`, `chatlessRequestIds`, `llmTranslationCacheKey`, `translateRenderedLLM`, `translateLLM`.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `llmGenerations` and `renderedFallback` together with `readLLMCacheEntry`, `writeLLMCacheEntry`, `clearLLMCache`, and `translateLLM`'s `publish` (all in `llmCache.ts` / shared state owner): `writeLLMCacheEntry` and `clearLLMCache` must synchronously zero `producer.newest` before `LLMCacheStorage.setItem`/`clear`.
  - Keep `translateWithSlot`'s `memoryInFlight` and `acquireTranslationSlot` paired with `readMemoryCache`/`writeMemoryCache` writes after slot acquisition to avoid double-fetching identical texts.
  - Keep `translateHTML`'s DOM collection pass synchronous before dispatch (`collectNode` must not await unflushed batches).
- **Proposed File & Directory Structure**:
  ```text
  src/ts/translator/
    translator.ts         (~420L facade: translate, translateWithSlot, runTranslator, translateHTML, translateVox, isExpTranslator + re-exports)
    memoryCache.ts        (~55L zero-dep LRU pair cache)
    edittransRegex.ts     (~160L edittrans script engine)
    providers.ts          (~240L DeepL, DeepLX pacer, Google exp/gtx, closeUpAsterisks)
    llmCache.ts           (~250L LLMCacheStorage, renderedFallback, cutOffTranslations, llmGenerations, JSON CRUD)
    llmTranslator.ts      (~280L context capture, translateRenderedLLM, translateLLM)
  ```
- **Dependencies Before vs After**:
  - Before: `translator.ts` mixes all 31 internal dependencies and exposes 17 value exports directly inside the 53-file static SCC.
  - After: `memoryCache.ts` and `providers.ts` stay strictly below `translator.ts`; `edittransRegex.ts` depends only on `shared/scripts/regex*`, `parser.svelte`, `modules`, `settingsViews`. `translator.ts` re-exports all 17 values + `LLMCacheEntry` for `Chat`, `characters.ts`, `v3.svelte.ts`, `tts.ts`, and `translationSettingsData.ts`.
- **Circular Dependency Prevention Strategy**:
  - `memoryCache.ts` imports nothing (leaf).
  - `llmCache.ts` exports `claimLLMGeneration(key)` / `invalidateLLMGeneration(key)` / `putRenderedFallback(key, value)` instead of importing `llmTranslator.ts`.
  - `providers.ts` accepts `translateLLM`? No — keep `provider.translatorType === "llm"` routing in `runTranslator`/`translateMain` inside `translator.ts`, so `providers.ts` only handles `deepl`, `deeplX`, and `google` and never imports `llmTranslator.ts`!
- **Preserving Existing Public APIs**:
  - Re-export `LLMCacheStorage`, `getCurrentTranslatorPreset`, `translate`, `runTranslator`, `translateVox`, `isExpTranslator`, `translateHTML`, `llmTranslationCacheKey`, `LLMCacheEntry`, `readLLMCacheEntry`, `writeLLMCacheEntry`, `getLLMCache`, `searchLLMCache`, `exportLLMCacheAsJSON`, `importLLMCacheFromJSON`, `clearLLMCache`, `applyEdittransToStoredTranslation`, `applyEdittransRegex` from `src/ts/translator/translator.ts`.
  - Keep `jaTrans` removed/inlined into `translateVox` only if clean (no public contract change).
- **Phased Extraction Sequence**:
  1. Extract `memoryCache.ts` (zero imports, zero API change).
  2. Extract `edittransRegex.ts` (no network/cache state; note: `edittransRegex.test.ts` imports from `translator.ts`, which continues re-exporting).
  3. Extract `providers.ts` (non-LLM HTTP adapters + DeepLX 3 s pacer + `closeUpAsterisks`).
  4. Extract `llmCache.ts` (LocalForage store, `renderedFallback`, `cutOffTranslations`, `llmGenerations`, CRUD).
  5. Optionally extract `llmTranslator.ts` (context capture + `translateRenderedLLM` + `translateLLM`).
  6. Update `docs/structure/translation.md` (`Files`, `State`, `Tests`).
- **Tests to Reinforce Beforehand**:
  - Direct test for `importLLMCacheFromJSON` partial failure count (`count` + `failed`) and `clearLLMCache` fencing an in-flight render.
  - Direct test for `translateMain` experimental Google `.result-container` empty/malformed fallback to regular Google endpoint with fresh deadline.
  - Verify `translatorLLM.test.ts` mock setup keeps passing when `translator.ts` re-exports from `llmCache.ts` (mocking `src/ts/translator/translator` vs `llmCache.ts` — watch `vi.mock` module boundaries!).
- **Phase-by-Phase Verification Methods**:
  - Per phase: `pnpm check:changed`, `pnpm --silent test:agent src/ts/translator shared/tests/translat*.test.ts`, `pnpm --silent test:agent --changed`.
  - Final: `pnpm --silent test:agent src/lib/ChatScreens/Chat{,Body.svelte,Body.styles.svelte}.test.ts src/ts/setting/translationSettingsData.test.ts src/ts/process/ttsPlayback.test.ts`, `pnpm check:tests`, `pnpm check:docs`, and `rg` export audit (`STRUCTURE.md` V4).
- **Anticipated Side Effects & Rollback Procedures**:
  - **Mocking hazard**: 25 test files import or `vi.mock("../translator/translator")`. Splitting module internals works cleanly for callers importing from `translator.ts`, _unless_ a test inspects or spies on internal `LLMCacheStorage` via `vi.mock("localforage")` (that still works because `localforage` is mocked at package level). Watch `translatorMemoryCache.test.ts` and `translatorMemoryOverhead.test.ts` for module-reset assumptions (`vi.resetModules()`).
  - Rollback: Revert the individual extraction commit; no persisted format (`LLMTranslateCache` key schema) changes.
- **Tradeoffs / Drawbacks of Separation**:
  - 5 new small files in `src/ts/translator/`; `runTranslator` still coordinates both `providers.ts` and `llmTranslator.ts` because LLM framed-batch caching spans `runTranslator` and `llmCache.ts`.
  - Potential import-order sensitivity inside the 53-file static value SCC — mitigated because `memoryCache.ts` and `providers.ts` are strict leaves with minimal imports.
- **Expected Agent Efficiency Gains** `[E]`:
  - Regex/`edittrans` changes touch ~160L (~1.8k est. tokens) vs ~19.6k est. tokens (~91% savings).
  - DeepL/DeepLX/Google changes touch ~240L (~2.7k est. tokens) vs ~19.6k est. tokens (~86% savings).
  - LLM cache/cut-off/generation-fence changes touch ~250L–530L (~2.8–6k est. tokens) vs ~19.6k est. tokens (~70–85% savings).

### 11. Scoring Breakdown

| Dimension     | Category                    | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                  |
| ------------- | --------------------------- | ------- | ------ | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity     | Responsibility entanglement | 25      | 17     | High       | 5 distinct concerns interleaved (`LRU pair cache`, `providers + DeepLX pacer`, `translateHTML DOM`, `LLM cache/execution`, `edittrans regex`) `[M]`/`[J]` |
| Necessity     | Change frequency & growth   | 20      | 14     | High       | `commits90d=71`, `commits30d=33`, `commits100c=2`, `net90d=+1,025` (High band 12–15) `[M]`                                                                |
| Necessity     | Function complexity         | 15      | 9      | High       | AST `maxCyclomatic=43`, `maxCognitive=57`, 6 leaf fns >100L; closure-inclusive `translateHTML` ~72 `[M]`/`[E]`                                            |
| Necessity     | Dependencies & coupling     | 15      | 11     | High       | `fanOut=31` (31–55 band), `fanInProd=11`, 53-file static value SCC, `cochangeDistinct90d=378` `[M]`                                                       |
| Necessity     | Agent navigation cost       | 15      | 7      | High       | ~19.6k est. tokens `[E]`, 6 fns >100L, LLM cache split around `translateHTML`; guide is accurate `[M]`/`[J]`                                              |
| Necessity     | File size                   | 10      | 3      | High       | 1,784L (1,500–1,999 band) `[M]`                                                                                                                           |
| **Necessity** | **Total**                   | **100** | **61** | **High**   | **Sum = 17+14+9+11+7+3**                                                                                                                                  |
| Risk          | Data consistency & loss     | 25      | 12     | High       | Owns browser `LLMTranslateCache` (user edits, imports, cross-tab overwrite preservation); no direct `Message` mutation `[M]`/`[J]`                        |
| Risk          | Shared state & side effects | 20      | 12     | High       | 12 mutable JS bindings + `localforage` + semaphore closure, DOMParser/XMLSerializer, Audio, HTTP/LLM/alerts `[M]`                                         |
| Risk          | Lack of tests               | 20      | 6      | High       | 127 direct cases in 9 `translator*.test.ts` + broad UI suites; minor gaps on partial import failure & Google HTML fallback `[M]`                          |
| Risk          | Async & order dependencies  | 15      | 11     | High       | Flight coalescing w/ last-abort, 10-slot pool, DeepLX 3 s FIFO pacer, `llmGenerations` write fence, cross-tab read-before-write `[M]`/`[J]`               |
| Risk          | Impact on external APIs     | 10      | 6      | High       | `fanInProd=11`, Plugin API v3 cache exports, `LLMCacheStorage` & `llm:<hash>:<source>` JSON export format `[M]`                                           |
| Risk          | Circular dependency risk    | 10      | 9      | High       | Embedded in 53-file client static value SCC (`characters.ts` <-> `translator.ts` <-> `globalApi`/`parser`/`request`) `[M]`                                |
| **Risk**      | **Total**                   | **100** | **56** | **High**   | **Sum = 12+12+6+11+6+9**                                                                                                                                  |
