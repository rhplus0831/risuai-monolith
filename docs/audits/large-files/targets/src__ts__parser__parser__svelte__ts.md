## `src/ts/parser/parser.svelte.ts`

> [!IMPORTANT]
> **Cross-Validation Note**: Canonical proposed path reconciliation (main-agent final review): `src/ts/hash.ts` is shared with `src/ts/characterCards.ts` and `src/ts/globalApi.svelte.ts` — extract `src/ts/hash.ts` in Wave 0 before splitting either file.

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Structural redesign`
- **Priority**: `P1`
- **Necessity**: **69 / 100** | **Risk**: **56 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                               | Value                                                                                                                                      | Tag           |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| Total lines (code / comment / blank) | `2,371` (`2,325` / `31` / `15`)                                                                                                            | `[M]`         |
| Bytes / Est. tokens (`bytes / 4`)    | `102,601` / `~25,651`                                                                                                                      | `[M]` / `[E]` |
| Callable / Named functions           | `171` / `98` (`6` >50L, `3` >100L, `1` >200L)                                                                                              | `[M]`         |
| Max function (name, line, length)    | `renderHighlightableMarkdown` (`445–671`, `227L`)                                                                                          | `[M]`         |
| Max cyclomatic (name, line)          | `65` (`renderHighlightableMarkdown`, `445–671`)                                                                                            | `[M]`         |
| Avg / Sum cyclomatic                 | `4.54` / `445`                                                                                                                             | `[M]`         |
| Max cognitive (name)                 | `85` (`renderHighlightableMarkdown`)                                                                                                       | `[M]`         |
| Max nesting depth                    | `5` (`applyMarkdownToNode`, `2346–2371`)                                                                                                   | `[M]`         |
| Imports (value / type-only)          | `41` (`39` value / `2` type-only); `26` external deps (mostly `highlight.js` languages)                                                    | `[M]`         |
| Exports (value / type-only)          | `21` (`16` value / `5` type)                                                                                                               | `[M]`         |
| Fan-in (prod / test)                 | `27` prod (`26` value / `1` type) / `37` direct test files (top 25: `24,746L`, `897` cases; `src/ts/parser/` alone: `340` `it/test` cases) | `[M]`         |
| Module mutable / rune bindings       | `28` entries in `dossier.moduleState` (`moduleMutableBindings: 15`, `svelteRunesTotal: 14`, `3` `$effect.root` blocks)                     | `[M]`         |
| Async functions / `await` count      | `11` / `38`                                                                                                                                | `[M]`         |
| Duplicate 8-line windows (internal)  | `9` repeated windows                                                                                                                       | `[M]`         |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                        | Line Range(s) | Key Symbols                                                                                                                                                                                                                                                                                                                                              | Approx. Lines | Tag   |
| ----------------------------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Markdown-it config & **global DOMPurify hooks (import-time side effect)**                             | `107–212`     | `md`, `mdHighlight`, `DOMPurify.addHook` (`uponSanitizeElement`, 2× `uponSanitizeAttribute`), `risuUnescape`                                                                                                                                                                                                                                             | `106`         | `[M]` |
| Lazy KaTeX/Highlight.js, math budget, fence cache, `{{codeblock}}` carrier & 17-lang highlighter      | `214–671`     | `katex`, `loadMath`, `loadHighlight`, `renderMarkdown`, `fenceHighlights`, `cacheFence`, `markedBodies`, `decodeCodeBody`, `findCodePlaceholders`, `renderCarryingCode`, `renderHighlightableMarkdown`                                                                                                                                                   | `458`         | `[M]` |
| Asset maps, `fileSrcCache`, reactive `FuzzyIndexSource`, `parseAdditionalAssets` & `parseInlayAssets` | `674–1203`    | `assetRegex`, `fileSrcCache`, `invalidateFileSrcCache`, `FuzzyIndexSource`, `$effect.root` (`:786, :864`), `parserModuleAssets`, `parserCharacterAssets`, `resetAssetsCache`, `syncAssetsCache`, `parseAdditionalAssets`, `getClosestMatch`, `fuzzyIndexOf`, `buildFuzzyIndex`, `closestAsset`, `trimmer`, `parseInlayAssets`                            | `530`         | `[M]` |
| `ParseMarkdown` orchestration (`Thoughts`/tools, prepare/format) & reactive style-history loader      | `1205–1619`   | `simpleCharacterArgument`, `parseThoughtsAndTools`, `ParseMarkdown`, `prepareMarkdown`, `PreparedMarkdown`, `formatPreparedMarkdown`, `styleHistoryAdmissions`, `onStyleHistoryLoaded`, `styleHistoryAdmission`, `observeStyleHistory`, `loadStyleHistory`, `waitForStyleHistory`, `$effect.root` (`:1581`), `stylesAreHistoryFree`                      | `415`         | `[M]` |
| HTML sanitization, style restoration, CSS scoping & `S3` `@import` policy cache                       | `1622–2031`   | `MarkdownRenderMetadata`, `noteRenderText`, `restoreRenderStyles`, `trimPurifyConfig`, `trimMarkdown`, `restoreStyles`, `trimMarkdownSharingStyles`, `postTranslationParse`, `parseMarkdownSafe`, `encodeStyle`, `filterImageDeclarations`, `decodeStyleRule`, `scopedCssCache`, `closedSheets`, `scopeCss`, `literalStyleSources`, `decodeStyleContent` | `410`         | `[M]` |
| SHA-256 `hasher` leaf                                                                                 | `2033–2035`   | `hasher` (`3L` — imported by `characterCards.ts` and `globalApi.svelte.ts`!)                                                                                                                                                                                                                                                                             | `3`           | `[M]` |
| Client CBS host, version-pin `parseOwner`, scoped evaluator cache & public parsers                    | `2037–2344`   | `cbsEvaluator`, `cbsDatabase`, `parseOwner`, `cbsCharacters`, `withParseOwner`, `CLIENT_CBS_LIMITS`, `clientCbsHost`, `ClientCbsParseArg`, `sharedParseArg`, `withChatCoordinates`, `risuChatParser`, `isDisplayCbsHistoryFree`, `risuChatParserForDisplay`, `scopedEvaluators`, `risuChatParserScoped`, `scopedCbsEvaluator`                            | `308`         | `[M]` |
| Recursive DOM text-node Markdown mutator                                                              | `2346–2371`   | `applyMarkdownToNode`                                                                                                                                                                                                                                                                                                                                    | `26`          | `[M]` |

`[J]` **6+ orthogonal subsystems** are packed into one module — including a 3-line crypto helper (`hasher`), global DOMPurify mutation, reactive asset indexing, CSS/HTML security policy, window-hydration coordination, and the client CBS host.

### 3. Internal Call Structure & External Dependencies

- **Internal clusters** `[M]`:
  - `ParseMarkdown` -> `prepareMarkdown` (`parseAdditionalAssets`, `parseInlayAssets`, `styleHistoryRowKey`) -> `formatPreparedMarkdown` (`parseThoughtsAndTools`, `encodeStyle`, `renderHighlightableMarkdown`, `stylesAreHistoryFree` / `styleHistoryAdmission` / `loadStyleHistory` / `waitForStyleHistory`, `trimMarkdown`).
  - `trimMarkdown` & `trimMarkdownSharingStyles` -> `restoreRenderStyles` -> `restoreStyles` -> `decodeStyleContent` -> `scopeCss` -> `decodeStyleRule` + `risuChatParser`.
  - `risuChatParser` / `risuChatParserScoped` / `isDisplayCbsHistoryFree` -> `withParseOwner` + `withChatCoordinates` + `scopedCbsEvaluator` (`cbsDatabase`, `clientCbsHost`).
  - **Completely independent internal islands**: `hasher` (`:2033–2035`, zero internal callers!) and `parseMarkdownSafe` / `applyMarkdownToNode` (call only `renderMarkdown` + `sanitizeExportHtml`).
- **Fan-out (`35` internal modules: `33` value / `2` type-only + `26` external deps)** `[M]`:
  - Shared: `assetMime.ts`, `cbs/calc.ts`, `cbs/evaluator.ts`, `cbs/historyProof.ts`, `cbs/limits.ts`, `cbs/types.ts` (type), `cssImportPolicy.ts`, `sections.ts`.
  - Parser siblings: `assetSearch.ts`, `chatStyles.ts` (type), `chatStyleSyntax.ts`, `chatVar.svelte.ts`, `cssImportTrust.svelte.ts`, `remoteMedia.ts`, `remoteMediaTrust.svelte.ts`, `renderErrors.ts`, `safeHtml.ts`, `transformClient.ts`.
  - Client hub modules: `globalApi.svelte.ts`, `model/modellist.ts`, `plugins/apiV3/pluginContext.ts`, `process/files/inlays.ts`, `process/infunctions.ts`, `process/modules.ts`, `storage/characterStore.svelte.ts`, `storage/characterVersions.svelte.ts`, `storage/chatBinding.svelte.ts`, `storage/chatStore.svelte.ts`, `storage/database.svelte.ts`, `storage/records.svelte.ts`, `storage/selection.svelte.ts`, `storage/settingsViews.svelte.ts`, `stores.svelte.ts`, `util.ts`, `src/lang/index.ts`.
- **Fan-in (`27` prod importers: `26` value / `1` type)** `[M]`:
  - UI: `Chat.svelte`, `ChatBody.svelte`, `BackgroundDom.svelte`, `Suggestion.svelte`, `AlertComp.svelte`, `MemoPanel.svelte`, `PopupEditor.svelte`, `PlaygroundDocs.svelte`, `PlaygroundParser.svelte`, `PlaygroundSubtitle.svelte`, `PlaygroundSyntax.svelte`, `MultiLangDisplay.svelte`, `RealmMain.svelte`, `HypaV3Modal/utils.ts`.
  - TS hubs: `bootstrap.ts`, `characterCards.ts` (ONLY for `hasher`!), `globalApi.svelte.ts` (also `hasher`!), `characters.ts`, `parser/chatML.ts`, `plugins/apiV3/v3.svelte.ts`, `process/command.ts`, `process/lorebook.svelte.ts`, `process/request/request.ts`, `process/request/transport.ts`, `tokenizer.ts`, `translator/translator.ts` (`applyMarkdownToNode`), `stores.svelte.ts` (type).
- **SCC membership** `[M]`:
  - Embedded in the **53-file client static value SCC**, **106-file `inValueAllSCC`**, and **124-file `inAnyEdgeSCC`**.
  - Cross-file edge amplified by `hasher`: importing `hasher` from `parser.svelte.ts` forces `characterCards.ts` and `globalApi.svelte.ts` to execute DOMPurify hooks and 3 `$effect.root` registrations just to compute SHA-256!

### 4. Shared State, Reactivity, Side Effects & Ownership

- **28 module-level mutable/reactive bindings** (dossier `moduleState`) `[M]`:
  - Lazy loaders/caches: `katex` (`$state.raw`, `:214`), `katexLoad` (`:215`), `highlightLoad` (`:216`), `fenceHighlights` (`:333`), `fenceHighlightBytes` (`:334`), `fileSrcCache` (`:701`).
  - Asset reactivity: `assetsCache` (`:738`), `emoAssetsCache` (`:739`), `fuzzyIndexes` (`WeakMap`, `:772`), `frozenFuzzyIndexes` (`WeakMap`, `:774`), `pendingFuzzyLists` (`:779`), `pendingFuzzyVersion` (`$state`, `:780`), `fuzzySourcesVersion` (`$state`, `:782`), `parserModuleAssets` (`$derived`, `:810`), `parserCharacterAssets` (`$derived.by`, `:811`), `parserAssetInputs` (`$derived.by`, `:820`), `lastAssetInputs` (`:821`).
  - Style history: `styleHistoryAdmissions` (`:1477`), `styleHistoryListeners` (`:1478`), `styleHistoryRevision` (`$state`, `:1479`).
  - CSS/style caches: `scopedCssCache` (`:1940`), `scopedCssCacheBytes` (`:1941`), `closedSheets` (`:1943`), `literalStyleSources` (`:2000`), `literalStyleBytes` (`:2001`).
  - CBS state: `cbsEvaluator` (`:2042`), `parseOwner` (`:2105`), `scopedEvaluators` (`:2270`).
- **3 `$effect.root` blocks** (`:786`, `:864`, `:1581`) `[M]` run immediately at module evaluation time (Vitest TDZ hazard noted in `characters-modules.md:469`!).
- **Security invariant `S1` (HTML sanitization)** `[M]`:
  - Global `DOMPurify.addHook` (`:133–210`) restricts `iframe` to `https://www.youtube.com/embed/`, applies `hideAllImages` & `withoutBackgroundUrls`, prefixes classes with `x-risu-`, forces `target="_blank" rel="noopener noreferrer"` on `http(s)://` links while emptying others, and forces `blob:` `src` only on `IMG`/`SOURCE`/`VIDEO`/`AUDIO`/`STYLE`.
  - `trimMarkdown` (`:1711`), `trimMarkdownSharingStyles` (`:1798`), and `pretranslate` (`:1457`) sanitize with `trimPurifyConfig`; `notrim` (`:1455`) intentionally returns unsanitized intermediate HTML; `parseMarkdownSafe` (`:1853`) uses `sanitizeExportHtml`.
  - **Sensitive `innerHTML` sink**: `applyMarkdownToNode` (`:2353`) sets `span.innerHTML = markdown` **without DOMPurify**! Verified its only prod caller is `src/ts/translator/translator.ts:1040,1046` operating on a parsed `dom` document later serialized and passed to `trimMarkdown` — safe by caller contract, but unguarded if reused directly on live DOM. (The other 3 dossier `unsafeHtml` hits are `root.innerHTML` reads on DOMPurify `RETURN_DOM` outputs at `:1751, :1815, :1827`.)
- **Security invariant `S3` (CSS `@import` policy)** `[M]`:
  - `decodeStyleRule` (`:1882`) calls `classifyCssImport(rule.import, hosts)`, recording prompt-tier hosts via `recordBlockedCssImport` (`:1962`, `:1978`) and dropping non-allowed rules.
  - `onCssImportPolicyChange` (`:1944–1948`) clears `closedSheets` and `scopedCssCache` (not `literalStyleSources`, which stores pre-scoped text).
  - `restoreStyles` (`:1770–1785`) preserves SVG/MathML namespaces with `createElementNS` and escapes `</style` to `<\/style` in HTML `<style>` elements.
  - `decodeStyleContent` (`:2008`) repeats `isCbsPlainText` inline (`text.includes("{{") || text.includes("{#") || /<(?:user|char|bot)>/i.test(text)`), requiring manual lockstep with `shared/cbs/evaluator.ts`.

### 5. Async Processing, Execution Order & Data Consistency

- **11 async functions, 38 `await`s** `[M]`.
- **Signal cancellation fences** `[M]`: `prepareMarkdown`, `formatPreparedMarkdown`, `renderHighlightableMarkdown` (before each fence and after each language import), `parseAdditionalAssets`, and `parseInlayAssets` (bounded `INLAY_BATCH_SIZE = 4` preserving marker order via pre-attached `.catch`) all propagate `AbortError`.
- **Style history admission coordinator** (`:1477–1604`) `[M]`: Coalesces `ensureFullChatLoaded` per `(chaId, chatId, ownerToken)`, keeps up to `64` idle refusal entries, skips busy chats, retries once work/window state changes via `$effect.root`, and fires `onStyleHistoryLoaded` listeners once the chat is no longer partial.
- **Asset/fuzzy index microtask ordering** (`:786–801`, `:1073–1102`) `[M]`: Defers `pendingFuzzyVersion++` via `queueMicrotask` so lookups inside `$derived` never mutate `$state` synchronously.
- **Version-pin owner swap** (`withParseOwner` `:2128–2139`) `[M]`: Saves/restores module-global `parseOwner` in `try/finally` (re-entrant safe synchronously).
- **Cache eviction asymmetry** `[M]`: `scopedCssCache` (`:1961–1963`) refreshes recency on hit (true LRU), whereas `fenceHighlights` (`:335–345`), `literalStyleSources` (`:2005–2024`), and `fileSrcCache` (`:720–726`) evict in insertion order (FIFO). `scopedEvaluators` (`:2340–2342`) evicts oldest-created past `16`.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git metrics** `[M]`:
  - 30d: `35` commits (`+1,134 / -459`, net `+675`, churn `1,593`)
  - 90d: `78` commits (`+2,200 / -1,801`, net `+399`, churn `4,001`)
  - 100c: `5` commits (`+33 / -24`, net `+9`, churn `57`)
  - Last commit: `1efbfb6de` (`2026-12-25T23:51:22+09:00`)
  - Distinct co-changed files (90d): `434`
- **Top co-changed files (90d)** `[M]`:
  - `docs/structure/cbs-rendering.md` (`22`), `docs/structure/cbs-rendering/display.md` (`15`), `src/lib/ChatScreens/ChatBody.svelte` (`15`), `src/lib/ChatScreens/Chat.svelte` (`13`), `src/ts/parser/tests/trimMarkdownStyle.test.ts` (`12`), `shared/cbs/registry.ts` (`10`), `src/lang/en.ts` (`10`), `src/lib/ChatScreens/Chat.controls.test.ts` (`9`), `src/ts/translator/translator.ts` (`9`), `shared/cbs/evaluator.ts` (`8`), `src/ts/parser/tests/assetFuzzy.test.ts` (`8`), `src/ts/parser/tests/trimMarkdownSharingStyles.test.ts` (`8`).
- `[J]` **Extreme ongoing velocity** (`35` commits/30d, `+675` net lines/30d, `5` commits in last 100 commits, `434` distinct co-changed files!) makes this the hottest conflict magnet among the four audited files.

### 7. Duplication, Dead Code & Over-Abstraction

- **Verified internal duplicates (`9` repeated 8-line windows in dossier)** `[M]`:
  - `ParseMarkdown` (`:1280–1294`) vs `prepareMarkdown` (`:1315–1329`) option-type signature repeated verbatim.
  - `prepareMarkdown` (`:1359–1371` vs `:1394–1406`) repeats the `parseAdditionalAssets(...)` call block.
  - Outside the 8-line threshold: `renderHighlightableMarkdown` (`:478–636`) repeats the 17-branch dynamic `import("highlight.js/lib/languages/...")` `switch` (explicitly kept inline per comment `:475` so Vite splits only needed language chunks — **do not refactor into dynamic string imports**!).
  - `decodeStyleRule` (`:1891–1914`) allocates a fresh `cssSelectorParser(...)` instance per selector per rule.
  - `decodeStyleContent` (`:2008`) duplicates `isCbsPlainText` inline instead of calling the already-imported `isCbsPlainText` (`:70`) (`display.md:149` documents this lockstep requirement; replacing with `isCbsPlainText(text)` eliminates drift if semantics match).
- **Unreferenced private top-level**: `[]` `[M]`.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage not measured (no coverage run in scope).**
- **Direct test suite (`37` files; top 25 in dossier: `24,746L`, `897` cases; `src/ts/parser/` directory alone: `340` `it/test` cases)** `[M]`:
  - Highlights: `permissions.test.ts` (`99`), `hostApiChats.test.ts` (`62`), `Chat.controls.test.ts` (`61`), `trimMarkdownStyle.test.ts` (`55` dossier / `42` `it/test`), `pluginContext.test.ts` (`50`), `Chat.draft.test.ts` (`47`), `Suggestion.svelte.test.ts` (`47`), `command.test.ts` (`39`), `Chat.interactions.svelte.test.ts` (`37`), `ChatBody.styles.svelte.test.ts` (`31`), `conditionals.test.ts` (`30`), `pluginFetchSecurity.test.ts` (`26`), `remoteMedia.test.ts` (`25`), `ChatBody.svelte.test.ts` (`24`), `observer.test.ts` (`24`), `trimMarkdownSharingStyles.test.ts` (`21`), `assetFuzzy.test.ts` (`19`), `parseMarkdownLifetime.test.ts` (`14`), `scopedParser.test.ts` (`11`), `parser.lazyMarkdown.test.ts`, `streamingRender.test.ts`, `inlayAssets.test.ts`, `markdownMath.test.ts`.
- **Browser golden E2E** `[M]`: `e2e/transformGolden.spec.ts`, `e2e/serverTransform.spec.ts`.
- **Edge gaps & hazards** `[J]`:
  - `applyMarkdownToNode` unsanitized DOM insertion invariant relies purely on caller discipline (`translator.ts` inert document).
  - `display.md:271` documents an unconfirmed possible hang when an additional-asset lookup never settles.
  - `bootMocks.ts` (`:222–229`) and `importMocks.ts` (`:9–12`) mock `hasher`, `risuChatParser`, `parseMarkdownSafe`, `applyMarkdownToNode` — moving `hasher` requires coordinated mock updates.
  - Vitest TDZ sensitivity (`characters-modules.md:469`): moving `$effect.root` blocks changes module initialization order!

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. token cost**: `~25,651` tokens (`102,601 / 4`) `[E]`.
- **Owning guides read via `node util/docsRead.mjs`** `[M]`:
  - `docs/structure/cbs-rendering/README.md` (`1,906B`), `docs/structure/cbs-rendering/runtime.md` (`12,659B`), `docs/structure/cbs-rendering/display.md` (`Client host and renderer`, `Display`, `Shared styles`, `Caches`, `Invariants`, `Tests`, `Issues`, `Limitations`, `Gotchas`).
- **Accuracy verification** `[M]`:
  - `display.md` is extraordinarily thorough and matches source across DOMPurify hooks, `decodeCodeBody` <-> `registry.ts`, `scopeCss`/`confineCss`/`allowedCssImportHosts`, `closedSheets`, `literalStyleSources` repeating `isCbsPlainText` (`:2008`), `resetAssetsCache` signature, `applyMarkdownToNode` `ownerDocument`, and `MAX_MATH_BLOCKS` (`64` / `2048` / `8192` / `16`).
  - **Tiny accuracy mismatch**: `display.md:140` groups `scopeCss`, `literalStyleSources`, and `fenceHighlights` as `256 entries / 4 MiB` caches without distinguishing that `scopedCssCache` is true LRU while `literalStyleSources` and `fenceHighlights` are FIFO insertion-order eviction. Also `display.md` does not call out `hasher` living in `parser.svelte.ts`.
  - **Navigation penalty** `[J]`: Agents working on CSS `@import` policy, lazy KaTeX/hljs, fuzzy asset matching, or CBS host scoping all land in the same `2,371L` file with `3` reactive roots and `28` state bindings.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Structural redesign`** (executed incrementally behind the `parser.svelte.ts` facade!). Unlike `shared/cbs/registry.ts`, this file genuinely mixes 6+ orthogonal subsystems, holds `28` reactive/mutable bindings + `3` `$effect.root`s + global DOMPurify mutation, sits inside the 53-file client SCC (dragged in even by `characterCards.ts` for `hasher`!), and sustains `35` commits/30d (`+675` net lines/30d).
- **Extractable Units**:
  1. **`src/ts/crypto/hash.ts` (or `src/ts/util.ts`)**: `hasher` (`:2033–2035`, `3L`) — **highest ROI micro-move**, breaks `characterCards.ts -> parser.svelte.ts` and `globalApi.svelte.ts -> parser.svelte.ts`! (Re-export from `parser.svelte.ts` temporarily if desired.)
  2. **`src/ts/parser/markdownHighlight.ts`** (`~460L`): `md`, `mdHighlight`, `katex`/`loadMath`/`loadHighlight`, `renderMarkdown`, `fenceHighlights`/`cacheFence`, `markedBodies`, `decodeCodeBody`, `findCodePlaceholders`, `renderCarryingCode`, `renderHighlightableMarkdown` (keeping the explicit 17-case `switch` intact for Vite chunking!).
  3. **`src/ts/parser/assetMacros.svelte.ts`** (`~530L`): `assetRegex`, `getAssetSrc`, `getEmoSrc`, `fileSrcCache`, `invalidateFileSrcCache`, `FuzzyIndexSource` + its `$effect.root`, `parserModuleAssets`/`parserCharacterAssets`/`parserAssetInputs` + `syncAssetsCache` `$effect.root`, `resetAssetsCache`, `parseAdditionalAssets`, `getClosestMatch`/`fuzzyIndexOf`/`buildFuzzyIndex`/`closestAsset`/`trimmer`, `parseInlayAssets`, `mediaSourceType`, `simpleCharacterArgument`.
  4. **`src/ts/parser/styleScoping.ts`** (`~340L`): `trimPurifyConfig`, `encodeStyle`, `filterImageDeclarations`, `decodeStyleRule`, `scopedCssCache`, `closedSheets`, `onCssImportPolicyChange` listener, `scopeCss`, `literalStyleSources`, `decodeStyleContent` (calling `isCbsPlainText` directly instead of duplicating it!), `restoreStyles`, `restoreRenderStyles`, `noteRenderText`, `MarkdownRenderMetadata`.
  5. **`src/ts/parser/styleHistory.svelte.ts`** (`~160L`): `styleHistoryAdmissions`, `styleHistoryListeners`, `styleHistoryRevision`, `onStyleHistoryLoaded`, `styleHistoryAdmission`, `observeStyleHistory`, `loadStyleHistory`, `waitForStyleHistory`, its `$effect.root`, and `stylesAreHistoryFree` (taking `isDisplayCbsHistoryFree` as injected dependency or importing from `cbsHost.svelte.ts`).
  6. **`src/ts/parser/cbsHost.svelte.ts`** (`~310L`): `CLIENT_CBS_LIMITS`, `cbsEvaluator`, `cbsDatabase`, `parseOwner`, `cbsCharacters`, `withParseOwner`, `clientCbsHost`, `ClientCbsParseArg`, `sharedParseArg`, `withChatCoordinates`, `risuChatParser`, `isDisplayCbsHistoryFree`, `risuChatParserForDisplay`, `scopedEvaluators`, `risuChatParserScoped`, `scopedCbsEvaluator`.
  7. **`src/ts/parser/domPurifyHooks.ts`** (`~90L`): The three `DOMPurify.addHook(...)` calls wrapped in a single idempotent `ensureDomPurifyHooks()` imported as side-effect by `parser.svelte.ts` / `bootstrap.ts` so `S1` hook registration is explicit and order-controlled.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep the 17-case `switch` inside `renderHighlightableMarkdown` static (no template-string dynamic imports; Vite needs static paths for per-language chunking, `:475`).
  - Keep `restoreStyles` + `decodeStyleContent` + `scopeCss` + `onCssImportPolicyChange` + `closedSheets` tightly together so `S1`/`S3` cache invalidation and SVG/MathML namespace escaping stay unified.
  - Keep `FuzzyIndexSource` inside `$effect.root` (never inside component/row scope — `:768–771`).
  - Keep `parseAdditionalAssets` -> `serverProcessScript` -> second `parseAdditionalAssets` -> `parseInlayAssets` -> `styleHistory` admission order intact inside `prepareMarkdown`/`formatPreparedMarkdown`.
- **Proposed File & Directory Structure**:
  ```
  src/ts/hash.ts                       (hasher — zero dependencies!)
  src/ts/parser/parser.svelte.ts       (thin orchestration facade: ParseMarkdown, trimMarkdown*, postTranslationParse, parseMarkdownSafe, applyMarkdownToNode + re-exports)
  src/ts/parser/domPurifyHooks.ts      (S1 global DOMPurify hooks, explicit single registration)
  src/ts/parser/markdownHighlight.ts   (KaTeX, Highlight.js, codeblock carrier, fence cache, markedBodies)
  src/ts/parser/assetMacros.svelte.ts  (fileSrcCache, FuzzyIndexSource, resetAssetsCache, parseAdditionalAssets, parseInlayAssets)
  src/ts/parser/styleHistory.svelte.ts (windowed chat style history admission coordinator)
  src/ts/parser/styleScoping.ts        (S3 scopeCss, decodeStyleRule, decodeStyleContent, restoreStyles, closedSheets)
  src/ts/parser/cbsHost.svelte.ts      (clientCbsHost, withParseOwner, risuChatParser*, scopedEvaluators)
  ```
- **Dependencies Before vs After**:
  - Before: `characterCards.ts` and `globalApi.svelte.ts` pull all `2,371L` (plus 3 `$effect.root`s & DOMPurify hooks) just for `hasher`.
  - After: `hash.ts` has 0 deps; `domPurifyHooks.ts` -> `settings`, `chatStyleSyntax` only; `markdownHighlight.ts` -> `katex`/`hljs`/`markdown-it`/`cbs/evaluator` (`risuUnescape`); `styleScoping.ts` -> `cssImportPolicy`, `cssImportTrust`, `remoteMedia`, `chatStyleSyntax`, `cbs/evaluator` (`isCbsPlainText`) with `risuChatParser` injected or imported from `cbsHost.svelte.ts`; `parser.svelte.ts` drops to `~280L` `[E]` pure orchestration + public facade.
- **Circular Dependency Prevention Strategy**:
  - `hash.ts` eliminates the `characterCards.ts -> parser.svelte.ts` and `globalApi.svelte.ts -> parser.svelte.ts` static edges immediately.
  - `markdownHighlight.ts`, `domPurifyHooks.ts`, and `styleScoping.ts` are pure leaves relative to `parser.svelte.ts`.
  - Run `styleHistory.svelte.ts` after `cbsHost.svelte.ts` so `styleHistory.svelte.ts -> cbsHost.svelte.ts` is strictly one-way (no cycle!).
  - **TDZ guard (`characters-modules.md:469`)**: Keep `assetMacros.svelte.ts`'s `$effect.root` importing `characterStore` / `selection.svelte` in the exact safe order verified under Vitest!
- **Preserving Existing Public APIs**:
  - `src/ts/parser/parser.svelte.ts` re-exports all `21` existing exports (`risuUnescape`, `assetRegex`, `invalidateFileSrcCache`, `resetAssetsCache`, `simpleCharacterArgument`, `ParseMarkdown`, `PreparedMarkdown`, `onStyleHistoryLoaded`, `MarkdownRenderMetadata`, `trimMarkdown`, `trimMarkdownSharingStyles`, `postTranslationParse`, `parseMarkdownSafe`, `hasher`, `CbsConditions`, `ClientCbsParseArg`, `risuChatParser`, `isDisplayCbsHistoryFree`, `risuChatParserForDisplay`, `risuChatParserScoped`, `applyMarkdownToNode`). Zero breaking changes to the `27` prod importers or `37` direct test files.
- **Phased Extraction Sequence**:
  1. **Cross-file leaf PR**: Move `hasher` to `src/ts/hash.ts` (re-export from `parser.svelte.ts`; update `characterCards.ts:56`, `globalApi.svelte.ts:10`, and coordinate `bootMocks.ts`/`importMocks.ts`).
  2. Extract `src/ts/parser/domPurifyHooks.ts` (verify hook registration runs before any `DOMPurify.sanitize` call!).
  3. Extract `src/ts/parser/markdownHighlight.ts` (and share `PrepareOptions` type to clean `:1280`/`:1315` dup).
  4. Extract `src/ts/parser/cbsHost.svelte.ts`.
  5. Extract `src/ts/parser/styleScoping.ts` (replacing inline CBS regex at `:2008` with `isCbsPlainText(text)` after confirming parity).
  6. Extract `src/ts/parser/styleHistory.svelte.ts`.
  7. Extract `src/ts/parser/assetMacros.svelte.ts` (last, because it owns 2 `$effect.root`s and Vitest TDZ sensitivity!).
- **Tests to Reinforce Beforehand**:
  - Verify `applyMarkdownToNode` stays documented/tested as inert-document-only (or assert no unescaped live-DOM use).
  - Verify `decodeStyleContent` parity when replacing the inline regex with `isCbsPlainText` (covered by `trimMarkdownStyle.test.ts` + add one edge case if `isCbsPlainText` differs).
  - Verify `styleScoping.ts` still emits `onCssImportPolicyChange` cache clearing when imported standalone.
- **Phase-by-Phase Verification Methods**:
  - Per phase: `pnpm check:changed`, `pnpm --silent test:agent src/ts/parser src/lib/ChatScreens/ChatBody.{,styles.,assets.}svelte.test.ts src/lib/ChatScreens/Chat.controls.test.ts`, and `pnpm --silent test:agent --changed`.
  - After Phase 1 (`hasher`): check `bootMocks.ts` / `importMocks.ts` consumers; after Phase 7 (`assetMacros.svelte.ts`): run `pnpm build` (verify Vite language chunk splitting unchanged!) + `e2e/transformGolden.spec.ts` and `e2e/serverTransform.spec.ts`.
  - Update `docs/structure/cbs-rendering/display.md` and `runtime.md`, then run `pnpm check:docs` and `pnpm format:changed`.
- **Anticipated Side Effects & Rollback Procedures**:
  - Main risk is **Vitest/ESM initialization TDZ** when splitting `$effect.root` blocks out of `parser.svelte.ts` (test explicitly with fresh Vitest runs on `characterStore`/`characters`/`parser`!).
  - Keep `domPurifyHooks.ts` imported at top of `parser.svelte.ts` so tests importing `trimMarkdown` without `bootstrap.ts` still get all three hooks registered (`S1`).
  - Single-PR rollback via `git revert` per phase.
- **Tradeoffs / Drawbacks of Separation**:
  - 6 new files under `src/ts/parser/` (`parser/` already has ~10 focused siblings, so fits cleanly).
  - Slightly more import edges between sibling modules; `assetMacros.svelte.ts` still participates in the client SCC via `globalApi.svelte.ts` / `modules.ts` / `characterStore.svelte.ts`.
- **Expected Agent Efficiency Gains** `[E]`:
  - Editing CSS scoping / `@import` policy drops from `~25,651` tokens to `~3,800` tokens (`~85%` reduction).
  - Editing KaTeX / Highlight.js / `codeblock` drops to `~5,200` tokens (`~80%` reduction).
  - Editing client CBS host / `withParseOwner` drops to `~3,500` tokens (`~86%` reduction).
  - Editing fuzzy asset matching drops to `~5,800` tokens (`~77%` reduction).

### 11. Scoring Breakdown

| Dimension           | Category                    | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                                                                                              |
| ------------------- | --------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | Responsibility entanglement | 25      | **21** | High       | `[M]`/`[J]` 6+ orthogonal subsystems (DOMPurify hooks, KaTeX/hljs, reactive asset/fuzzy engine, `ParseMarkdown` + style-history coordinator, CSS/HTML `S1`/`S3` policy, `hasher`, client CBS host, `applyMarkdownToNode`) -> (20–25). |
| Necessity           | Change frequency & growth   | 20      | **15** | High       | `[M]` `commits30d: 35` (30–49), `commits90d: 78` (70–119), `commits100c: 5` (3–5), `net30d: +675` -> High (12–15, top).                                                                                                               |
| Necessity           | Function complexity         | 15      | **8**  | High       | `[M]` `renderHighlightableMarkdown` `cyc=65/cog=85` (227L), `3` fns >100L, `maxNesting=5` -> Elevated (6–9).                                                                                                                          |
| Necessity           | Dependencies & coupling     | 15      | **12** | High       | `[M]` `fanOutCount: 35` (33 value), `fanInProdCount: 27`, `26` external deps, 53-file client static value SCC, `cochangeDistinct90d: 434` -> Very high (10–12, top).                                                                  |
| Necessity           | Agent navigation cost       | 15      | **9**  | High       | `[E]`/`[J]` `~25,651` est. tokens (25k–40k), 28 state bindings, 3 `$effect.root`s, spans `display.md` + `runtime.md` -> High (7–9).                                                                                                   |
| Necessity           | File size                   | 10      | **4**  | High       | `[M]` `2,371` lines (2,000–2,499 = 4).                                                                                                                                                                                                |
| **Necessity Total** |                             | **100** | **69** | **High**   | **P1 (65–79, strong direct test suite; sequence `assetMacros` carefully for TDZ).**                                                                                                                                                   |
| Risk                | Data consistency & loss     | 25      | **9**  | High       | `[M]` Display/render pipeline with ephemeral caches and admissions (no durable store ownership; CBS `setvar` delegates to `chatVar.svelte.ts`) -> (5–9).                                                                              |
| Risk                | Shared state & side effects | 20      | **15** | High       | `[M]` 28 mutable/reactive bindings, 3 `$effect.root`s, global `DOMPurify.addHook` on import, `S1` sanitization + `S3` CSS `@import` policy -> (12–15, top).                                                                           |
| Risk                | Lack of tests               | 20      | **5**  | High       | `[M]` 37 direct test files (top 25: `24,746L`, `897` cases) + E2E golden fixtures; minor edge gaps (`applyMarkdownToNode` caller contract, unconfirmed asset hang) -> (4–7).                                                          |
| Risk                | Async & order dependencies  | 15      | **10** | High       | `[M]` 11 async / 38 awaits, abort fences across 5 stages, ordered `INLAY_BATCH_SIZE=4`, `styleHistoryAdmissions` reactive coordinator, microtask fuzzy flush, `withParseOwner` -> (10–12).                                            |
| Risk                | Impact on external APIs     | 10      | **8**  | High       | `[M]` 27 prod importers, 21 exports, global DOMPurify hooks relied upon across tab, `resetAssetsCache` contract, `S1`/`S3` invariants -> (7–8).                                                                                       |
| Risk                | Circular dependency risk    | 10      | **9**  | High       | `[M]` 53-file client static value SCC, `hasher` dragged into `characterCards.ts` & `globalApi.svelte.ts`, documented Vitest TDZ risk -> (9–10).                                                                                       |
| **Risk Total**      |                             | **100** | **56** | **High**   | **Strong test net, but TDZ & global DOMPurify hook ordering require disciplined phased extraction.**                                                                                                                                  |
