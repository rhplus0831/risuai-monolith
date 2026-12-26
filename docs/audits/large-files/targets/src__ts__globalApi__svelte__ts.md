## `src/ts/globalApi.svelte.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Partial extraction`
- **Priority**: `P2`
- **Necessity**: **53 / 100** | **Risk**: **59 / 100**
- **Overall Confidence**: `High`

> **Active extraction progress note**: This file is already **actively shrinking** (`net90d=-319`, `+1,280 / -1,599`; `net30d=-14`, `+416 / -430` `[M]`). Recent commits (`27e16eba7`, `f87529a89`, `240eb639e`) retired unused helpers and narrowed native fetch paths, and prior extractions already moved `chatFold.svelte.ts`, `characterOrder.ts`, `resourceSync.svelte.ts`, and `assetClient.ts` behind re-exports. Recommended changes continue that same incremental facade-preserving strategy.

### 1. Quantitative Profile

| Metric                                          | Value                                                                                                             | Tag   |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----- |
| Total lines                                     | 1,570                                                                                                             | `[M]` |
| Code / Comment / Blank lines                    | 1,481 / 67 / 22                                                                                                   | `[M]` |
| File size (bytes)                               | 62,618                                                                                                            | `[M]` |
| Estimated tokens (`bytes / 4`)                  | 15,655                                                                                                            | `[E]` |
| Named functions / All callables                 | 89 / 111                                                                                                          | `[M]` |
| Function lines (avg / p90 / max)                | 12.2 / 29 / 75                                                                                                    | `[M]` |
| Functions >50L / >100L / >200L                  | 4 / 0 / 0                                                                                                         | `[M]` |
| Largest function                                | `openDownload` (`L1145–1219`, 75L)                                                                                | `[M]` |
| Max cyclomatic (AST)                            | 19 (`recoverDirectAssetElement`, `L233`)                                                                          | `[M]` |
| Sum / Avg cyclomatic (AST)                      | 307 / 3.45                                                                                                        | `[M]` |
| Max cognitive (AST)                             | 20 (`loadFileSrc`, `L585`)                                                                                        | `[M]` |
| Max nesting depth                               | 4 (`fetchFileSrcWith`, `L397`)                                                                                    | `[M]` |
| Imports (total / value / type-only)             | 21 / 21 / 0 (external: `uuid`)                                                                                    | `[M]` |
| Exports (value / type-only)                     | 37 / 1 (`GlobalFetchArgs`)                                                                                        | `[M]` |
| Fan-out (internal total / value)                | 20 / 20                                                                                                           | `[M]` |
| Fan-in prod (total / value)                     | **70 / 70**                                                                                                       | `[M]` |
| Fan-in test (dossier / verified via `rg`)       | 91 (dossier) / 4 direct `globalApi*.test.ts` + 308 test/spec files matching `globalApi`                           | `[M]` |
| Module mutable bindings                         | 15 verified (dossier `moduleState`: 14 + `fetchLog` array `L69`); dossier `moduleMutableBindings=7` (`let`s only) | `[M]` |
| Svelte runes                                    | 0 _(despite `.svelte.ts` extension!)_                                                                             | `[M]` |
| Async functions / `await` expressions           | 26 / 41                                                                                                           | `[M]` |
| Duplicate 8-line windows                        | **6** (`L1005` vs `L1030`: `fetchWithPlainFetch` vs `fetchWithUSFetch`, verified!)                                | `[M]` |
| Static value SCC / All-value SCC / Any-edge SCC | **53 files** / 106 files / 124 files                                                                              | `[M]` |

> **Closure-inclusive complexity note**: Functions in this file are small and clean (0 functions >100L; `maxCyclomatic=19`, `maxCognitive=20`). Nested closures in `openDownload` (`L1145–1219`, 75L), `getThumbSrc` (`L303–353`, 51L), and `withFileSrcFetch` (`L440–468`, 29L) are straightforward and bounded; no hidden megafunction exists.

### 2. Responsibilities & Code Locations

| Responsibility                                                                                                   | Line Range(s)                                              | Key Symbols                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Approx. Lines | Tag         |
| ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------- |
| Facade re-exports (`chatFold`, `saving`, `checkCharOrder`)                                                       | `L48`, `L733`, `L1122`                                     | `chatFoldedState`, `chatFoldedStateMessageIndex`, `foldChatToMessage`, `saving`, `checkCharOrder`                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 3             | `[M]`/`[J]` |
| Tab fetch-log ring buffer & credential redaction _(scattered)_                                                   | `L52–92`, `L759–766`, `L859–889`, `L959–984`, `L1125–1127` | `fetchLog`, `FETCH_LOG_MAX_ENTRIES`, `FETCH_LOG_MAX_CHARS`, `writeFetchLog`, `getFetchData` _(dead!)_, `addFetchLog`, `appendFetchLog`, `addFetchLogInGlobalFetch`, `getFetchLogs`                                                                                                                                                                                                                                                                                                                                                                             | 109           | `[M]`/`[J]` |
| Simple blob download                                                                                             | `L95–120`                                                  | `DOWNLOAD_CLEANUP_DELAY_MS`, `downloadFile`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 26            | `[M]`/`[J]` |
| Asset source resolution, direct SW mode, pinned blob LRU, thumbnails, `withFileSrcFetch` & asset client wrappers | `L122–751`                                                 | `FileSource`, `fileSources`, `pinnedBlobs`, `oversizePinnedBlobs`, `thumbnailSources`, `invalidateWorkerFileSources`, `getFileSrc`, `getFallbackFileSrc`, `recoverDirectAssetElement`, `holdFileSrc`, `getThumbSrc`, `getDirectAssetSrc`, `fetchFileSrcWith`, `fetchFileSrc`, `withFileSrcFetch`, `getFileSource`, `dropFileSource`, `trimPinnedBlobs`, `retainPinnedBlob`, `scheduleFileSourceRelease`, `MissingFileError`, `loadFileSrc`, `readImage`, `saveAsset`, `assetKey`, `saveAssetBatch`, `loadAsset`, `loadAssets`, `setUsingSw`, `setDirectAssets` | 620           | `[M]`/`[J]` |
| Outbound HTTP fetch routing (`globalFetch`, proxy, userscript, plain, `fetchNative`)                             | `L768–1116`, `L1403–1440`                                  | `knownHostes`, `buildTimeoutSignal`, `GlobalFetchArgs`, `GlobalFetchResult`, `globalFetch`, `defaultContentType`, `fetchWithPlainFetch`, `fetchWithUSFetch`, `fetchWithProxy`, `fetchNative`                                                                                                                                                                                                                                                                                                                                                                   | 334           | `[M]`/`[J]` |
| Streamed worker downloads & byte writers                                                                         | `L1145–1394`, `L1447–1479`                                 | `openDownload`, `blobDownload`, `LocalWriter`, `VirtualWriter`, `AppendableBuffer`, `BlankWriter`                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 283           | `[M]`/`[J]` |
| URL opener, language codes, version string & AI disclosure flag                                                  | `L1134–1138`, `L1481–1520`                                 | `openURL`, `twoLetterLanguageCodes`, `getLanguageCodes`, `getVersionString`, `aiLawApplies`                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 45            | `[M]`/`[J]` |
| Chat navigation & copy naming                                                                                    | `L1523–1570`                                               | `changeChatTo`, `openPinnedChat`, `createChatCopyName`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 48            | `[M]`/`[J]` |

### 3. Internal Call Structure & External Dependencies

- **Internal clusters** `[M]`:
  - **Assets cluster (`L122–751`)**: Self-contained internally except calling `sleep`, `hasher`, `markTransient`, `clearHtmlToImageResourceCache`, `readAsset`/`writeAsset`, `missingAssets`, `getNodeServerProxyAuth`, `uuidv4`, and `Buffer`.
  - **Fetch + log cluster (`L52–92`, `L759–1127`, `L1403–1440`)**: `globalFetch` -> `buildTimeoutSignal` + `{fetchWithProxy, fetchWithPlainFetch, fetchWithUSFetch}` -> `addFetchLogInGlobalFetch` -> `writeFetchLog`. `fetchNative` -> `addFetchLog` -> `writeFetchLog`.
  - **Downloads/writers cluster (`L95–120`, `L1145–1394`, `L1447–1479`)**: `LocalWriter` -> `openDownload` -> `blobDownload` -> `downloadFile`; `VirtualWriter` -> `AppendableBuffer`; `BlankWriter` is standalone.
  - **Navigation/misc (`L1134–1138`, `L1481–1570`)**: Zero internal calls to the other three clusters! Only depends on `characterStore.svelte`, `chatStore.svelte`, `selection.svelte`, `settingsViews.svelte`, `stores.svelte`, `database.svelte`, and `platform.ts`.
- **Key fan-in prod callers (70 total — widest hub in this batch!)** `[M]`:
  - 37 Svelte components (e.g., `Chat.svelte`, `ChatBody.svelte`, `Chats.svelte`, `DefaultChatScreen.svelte`, `Sidebar.svelte`, `SideChatList.svelte`, `AlertComp.svelte`, `LazyCharImage.svelte`, `LazyFileSrc.svelte`, `TabRequestLogs.svelte`, `PlaygroundTranslation.svelte`, `PlaygroundSubtitle.svelte`).
  - 33 TS modules (incl. `bootstrap.ts`, `characterCards.ts`, `characters.ts`, `jobChannel.ts` [dynamic for `openURL`/`readImage`], `translator.ts` [`globalFetch`], `parser.svelte.ts`, `v3.svelte.ts`, `plugins.svelte.ts`, `auxFetch.ts`, `assetQueue.ts`, `database.svelte.ts`, `modules.ts`, `processzip.ts`, `streamToFile.ts`, `tts.ts`, `stableDiff.ts`, `hypamemory.ts`).
- **Key fan-out (20 total, all value)** `[M]`:
  - `shared/assetMime.ts`, `shared/assetThumbnails.ts`, `shared/logRedaction.ts`, `chatFold.svelte.ts`, `network/localNetwork.ts`, `parser/parser.svelte.ts`, `parser/renderErrors.ts`, `platform.ts`, `process/files/htmlToImageDataUrl.ts`, `storage/assetClient.ts`, `storage/characterOrder.ts`, `storage/characterStore.svelte.ts`, `storage/chatStore.svelte.ts`, `storage/database.svelte.ts`, `storage/resourceSync.svelte.ts`, `storage/selection.svelte.ts`, `storage/serverAuth.ts`, `storage/settingsViews.svelte.ts`, `stores.svelte.ts`, `util.ts`, plus `uuid`.
- **SCC membership** `[M]`:
  - **Core hub inside the 53-file client static value SCC** (`inValueStaticSCC: [53]`), plus 106-file dynamic value SCC and 124-file any-edge SCC. Because `globalApi.svelte.ts` combines asset, fetch, writer, and navigation imports in one file, any caller needing just `globalFetch` (like `translator.ts`) or just `AppendableBuffer` (like `PlaygroundSubtitle.svelte`) pulls in `characterStore`, `chatStore`, `selection`, `parser`, `resourceSync`, and `htmlToImageDataUrl`.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable bindings (15 total)** `[M]`:
  - Fetch log: `fetchLog` (`fetchLog[]`, `L69`, live array mutated in place — readers hold identity, capped at 20 entries / 16M chars).
  - Asset source/blob/thumbnail caches: `fileSources` (`Map`, `L137`), `pinnedBlobs` (`Map`, `L138`), `oversizePinnedBlobs` (`Map`, `L139`), `pinnedBlobBytes` (`let`, `L143`), `pinnedBlobTrimTimer` (`let`, `L144`), `pendingThumbnailSources` (`Map`, `L145`), `thumbnailSources` (`Map`, `L146`), `deferredThumbnailRevokes` (`Map`, `L147`), `thumbnailGeneration` (`let`, `L149`), `swCache` (`let`, `L163`), `recoveredDirectElements` (`WeakSet`, `L226`), `usingSw` (`let`, `L735`), `directAssets` (`let`, `L736`).
  - Global fetch patching: `fileSrcFetchScope` (`let`, `L431`).
  - _(Note: `knownHostes` at `L768` is an immutable constant array; 0 Svelte runes exist despite the `.svelte.ts` filename.)_
- **Side effects & security boundaries** `[M]`:
  - **Global monkey-patch**: `withFileSrcFetch` (`L440–468`) temporarily replaces `globalThis.fetch` (ref-counted across nested runs, checking identity before restoring).
  - **Security enforcement**: `fetchWithProxy` (`L1057–1061`) strips any caller-supplied `risu-plugin-fetch` header before forwarding upstream headers and attaches `risu-auth` JWT + `risu-plugin-fetch: 1` when `arg.pluginFetch` is set; `writeFetchLog` (`L72–92`) redacts URL credentials, headers, and bodies via `shared/logRedaction.ts`; `fetchFileSrcWith` (`L413`) forces `mode: "same-origin"` when signing `assets/` URLs; `loadFileSrc` (`L592`) refuses playlist files (`isPlaylistText`).
  - **Browser APIs**: `caches.open("risuCache")`, `navigator.serviceWorker?.controller`, `URL.createObjectURL`/`revokeObjectURL`, hidden `<iframe>` downloads + `MessageChannel`, `document.createElement("a").click()`, `window.open(..., "noopener,noreferrer")`, `window.userScriptFetch`, 8 `fetch` call sites, 7 timer sites, 19 `try/catch` blocks, 5 `console.*` calls.

### 5. Async Processing, Execution Order & Data Consistency

- **Worker/fallback asset lifetime** `[M]`:
  - `getFileSource` (`L470–493`) deduplicates concurrent loads, clears pending `revokeTimer`, promotes LRU entries, and drops empty results so later reads retry.
  - `retainPinnedBlob` (`L513–540`) bounds `pinnedBlobs` at 256 items / 64 MiB and `oversizePinnedBlobs` at 2 items, deferring trims by `FILE_SOURCE_RELEASE_GRACE_MS = 100` ms so newly delivered URLs reach elements.
  - `getThumbSrc` (`L303–353`) fences responses with `thumbnailGeneration` so controller loss during an in-flight fetch returns `""` without populating stale blobs; evicted thumbnail blobs revoke after grace period.
  - `recoverDirectAssetElement` (`L233–268`) tracks retried elements in `recoveredDirectElements` (`WeakSet`) and re-checks `element.getAttribute("src") !== failedSrc` after awaiting.
- **Streamed download no-duplicate guarantee** `[M]`:
  - `openDownload` (`L1145–1219`) transfers a `TransformStream` readable to the service worker, waits for the one-use `/sw/download/<hex>` path and `"started"` acknowledgement within 15 s, errors the transform on abort so stalled writes unblock, and refuses `blobDownload` fallback once `requested` is true to avoid duplicate downloads.
- **Timeout & interceptor ordering** `[M]`:
  - `globalFetch` (`L915–944`) runs `bodyIntercepterStore` hooks _before_ starting `buildTimeoutSignal`, and cleans up the timer + listener in `finally`.
- **Subtle inconsistency/edge** `[J]`: `loadFileSrc` (`L631`) creates fallback `blob:` URLs with hardcoded `{ type: "image/png" }` regardless of asset extension (relies on browser sniffing; safe for images, brittle if reused for non-images).

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git metrics** `[M]`:
  - 30d: **19 commits**, `+416 / -430` (`net30d=-14`, `churn30d=846`).
  - 90d: **70 commits**, `+1,280 / -1,599` (**`net90d=-319`**, `churn90d=2,879`).
  - 100c: **1 commit**, `+5 / -3` (`net100c=+2`, `churn100c=8`). Last commit: `39342caf4` (`2026-12-25T14:22:46+09:00`).
  - Distinct co-changed files (90d): **428**.
- **Top co-changed files (90d)** `[M]`:
  1. `docs/structure/global-api.md` (29)
  2. `docs/structure/persistence.md` (14)
  3. `src/lang/en.ts` (13)
  4. `src/lang/ko.ts` (12)
  5. `src/ts/globalApiRetention.test.ts` (11)
  6. `docs/structure/app-shell.md` (10)
  7. `src/ts/globalApiNativeFetch.test.ts` (10)
  8. `docs/structure/ui-theming.md` (10)
  9. `docs/structure/characters-modules.md` (9)
  10. `src/ts/tests/globalApiMock.ts` (8)
  11. `src/ts/util.ts` (8)
  12. `docs/structure/build-test-platforms.md` (8)
- **Hotspot insight** `[J]`: High commit count (`70c/90d`) combined with negative net growth (`-319`) shows ongoing architectural hygiene and extraction paying off — the remaining risk is the 70-importer facade coupling unrelated concerns together.

### 7. Duplication, Dead Code & Over-Abstraction

- **Dossier anomalies verified** `[M]`:
  - `internalDuplicates8Line`: **6 repeated windows** (`L1005` vs `L1030`) — verified! `fetchWithPlainFetch` (`L1001–1017`) and `fetchWithUSFetch` (`L1026–1042`) are line-for-line identical except `fetch(new URL(url), ...)` vs `userScriptFetch(url, ...)`.
  - `unreferencedPrivateTopLevel`: **[]** (verified).
- **Sub-8-line internal duplication** `[M]`:
  - Hex asset URL decoding regex `/^\/api\/asset\/...` + `TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.from(hex, "hex"))` + `key.startsWith("assets/")` is duplicated between `recoverDirectAssetElement` (`L249–256`) and `directAssetFetchUrl` (`L376–388`).
  - `addFetchLog` (`L859–881`) and `addFetchLogInGlobalFetch` (`L959–984`) duplicate `writeFetchLog` payload construction.
- **Dead exported helper confirmed** `[M]`:
  - `getFetchData(id: string)` (`L759–766`): **0 product callers** across `src/`, `server/`, `shared/`, `public/`, `util/`, `e2e/` — only referenced by `globalApiRetention.test.ts:43,548-549`, `globalApiMock.ts:52`, and already documented in `docs/reports/audits/codebase/static-audit-2026-12-10/dead-code.md:417`.
- **Single-caller / minor typo notes** `[M]`:
  - `BlankWriter` (`L1447–1479`) has only 1 prod caller (`src/ts/characterCards.ts:36,1899`) and can sit with writers.
  - `knownHostes` (`L768`) minor typo.
  - File carries `.svelte.ts` extension despite containing **0 Svelte runes**.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage**: Not measured (no coverage run in scope).
- **Direct test suites verified** `[M]`:
  - `src/ts/globalApiRetention.test.ts`: 1,106L, 31 cases (`AppendableBuffer`, `LocalWriter` cancellation/fallback, `getFetchData`, blob retention).
  - `src/ts/globalApiThumbnails.test.ts`: 388L, 15 cases (direct vs fallback thumbnails, eviction grace).
  - `src/ts/globalApiNativeFetch.test.ts`: 363L, 9 cases (`fetchNative`, `globalFetch`).
  - `src/ts/globalApiDisclosure.test.ts`: 26L, 1 case (`aiLawApplies`).
  - Total direct `globalApi*.test.ts`: **1,883L, 56 test cases** `[M]`.
- **Indirect / consumer suites verified** `[M]`: 91 importing test files in dossier (57k+ lines / 1,781 cases incl. `pluginFetchSecurity.test.ts`, `assetClient.test.ts`, `AlertComp.test.ts`, `ChatBody.assetReads.svelte.test.ts`, `bootstrap.serviceWorker.test.ts`, `screenshotCaptureCache.test.ts`, `SideChatList.test.ts`, `MessageSearch.test.ts`, `PlaygroundSubtitle.test.ts`), plus e2e (`backupRoundTrip.spec.ts`, `storedFileSrc.spec.ts`, `terminalNotice.spec.ts`, `welcomeAndChatSettings.spec.ts`, `personaBinding.spec.ts`, `pluginSandbox.spec.ts`).
- **Explicit untested risky path** `[M]`:
  - `docs/structure/network-jobs.md:356`: "the full `globalFetch` route-precedence matrix across explicit routing, user preference and userscript availability."
  - `openDownload` (`L1145–1219`) real browser worker-upgrade handoff edge (`network-jobs.md:358`).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. tokens**: ~15,655 `[E]` (1,570L). Functions are short and well-commented, so single-function reads are cheap — the cost comes from **3 separate owning guides** routing into one file and unrelated domains interspersed (`fetchLog` split across 5 spots, `openURL` sitting between `getFetchLogs` and `openDownload`, `fetchNative` between `AppendableBuffer` and `BlankWriter`).
- **Owning guides checked via `node util/docsRead.mjs`** `[M]`:
  - `docs/structure/global-api.md` (17,772 bytes, read `--all`): Accurate on writers, `openDownload` 15 s deadline & no-duplicate rule, `openPinnedChat` select-chat-before-character ordering (`L1545–1547`), `changeChatTo`, `getLanguageCodes`, `getVersionString`, `aiLawApplies`, and re-exports (`saving`, `checkCharOrder`, `chatFold`).
  - `docs/structure/assets.md` (`Asset sources`, `Display and fallback`, `File reads and writes`, `Thumbnail cache`, `Invariants`, `Tests`): Accurate on `getFileSrc`, `holdFileSrc`, `getThumbSrc`, `getDirectAssetSrc`, `invalidateWorkerFileSources`, `recoverDirectAssetElement`, and `withFileSrcFetch` clearing `clearHtmlToImageResourceCache` (`L464`).
  - `docs/structure/network-jobs.md` (`Plugin fetch boundary`, `State`, `Invariants`, `Tests`): Accurate on `globalFetch`, `fetchNative`, `risu-plugin-fetch` stripping (`L1059`), and `writeFetchLog` in-place trimming (`L89`).

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction` — **do NOT rename/delete `globalApi.svelte.ts`**, because 70 prod modules and 91 test files (including `globalApiMock.ts` and `jobChannel.ts` dynamic imports) depend on it. Instead, continue the repository's already-successful extraction pattern (like `chatFold.svelte.ts` and `characterOrder.ts`) by moving the 3 cohesive subsystems out into sibling modules and keeping `globalApi.svelte.ts` as a thin pure-TS facade re-exporting them.
- **Extractable Units**:
  1. `src/ts/storage/assetSources.ts`: Move the entire 620L asset URL / SW / pinned blob LRU / thumbnail / `withFileSrcFetch` / asset-wrapper cluster (`L122–751`). Unify the duplicated `/api/asset/<hex>` decode between `recoverDirectAssetElement` (`L249–256`) and `directAssetFetchUrl` (`L376–388`) into one private helper `decodeAssetKeyFromUrl(input, allowSwImg)`.
  2. `src/ts/network/fetchTransport.ts`: Move `fetchLog`, `FETCH_LOG_MAX_*`, `writeFetchLog`, `addFetchLog`, `appendFetchLog`, `addFetchLogInGlobalFetch`, `getFetchLogs`, `knownHostes` (rename to `LOCAL_HOSTNAMES` internally), `buildTimeoutSignal`, `GlobalFetchArgs`, `GlobalFetchResult`, `globalFetch`, `defaultContentType`, `fetchWithBufferedTransport` (deduplicating `fetchWithPlainFetch` and `fetchWithUSFetch`!), `fetchWithProxy`, `fetchNative` (`L52–92`, `L759–1116`, `L1125–1127`, `L1403–1440`, ~420L). Retire `getFetchData` in a separate dead-code commit (after updating `globalApiRetention.test.ts` and `globalApiMock.ts`).
  3. `src/ts/drive/downloads.ts` _(next to existing `src/ts/drive/streamToFile.ts`!)_: Move `DOWNLOAD_CLEANUP_DELAY_MS`, `downloadFile`, `openDownload`, `blobDownload`, `LocalWriter`, `VirtualWriter`, `AppendableBuffer`, `BlankWriter` (`L95–120`, `L1145–1394`, `L1447–1479`, ~310L).
  4. _(Optional tiny cleanup)_ `src/ts/chatNavigation.ts` or keep `openURL`, `getLanguageCodes`, `getVersionString`, `aiLawApplies`, `changeChatTo`, `openPinnedChat`, `createChatCopyName` (~93L) directly in the `globalApi.svelte.ts` facade alongside re-exports.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `fileSources`, `pinnedBlobs`, `oversizePinnedBlobs`, `pinnedBlobBytes`, `thumbnailSources`, `deferredThumbnailRevokes`, `thumbnailGeneration`, `usingSw`, and `directAssets` together in `assetSources.ts` so `invalidateWorkerFileSources()` clears all worker/thumbnail caches atomically without cross-module state drift.
  - Keep `fetchLog` and `writeFetchLog`/`addFetchLog`/`appendFetchLog`/`getFetchLogs` together in `fetchTransport.ts` so the in-place array identity contract is preserved.
  - Keep `globalApi.svelte.ts` re-exporting **every** existing export so none of the 70 prod callers, 91 tests, or `jobChannel.ts`'s dynamic imports (`L518`, `L1181`) break!
- **Proposed File & Directory Structure**:
  ```text
  src/ts/
    globalApi.svelte.ts          (~120L thin re-export facade + misc/navigation helpers)
    storage/assetSources.ts      (~610L direct/fallback URLs, pinned blob LRU, thumbnails, withFileSrcFetch, asset wrappers)
    network/fetchTransport.ts    (~400L globalFetch, fetchNative, fetchLog ring buffer, redacted logging)
    drive/downloads.ts           (~310L downloadFile, openDownload, LocalWriter, VirtualWriter, AppendableBuffer, BlankWriter)
  ```
- **Dependencies Before vs After**:
  - Before: `globalApi.svelte.ts` pulls in assets, network, downloads, and chat/character navigation simultaneously; `translator.ts` and `characters.ts` sit in the 53-file static value SCC directly through it.
  - After: `downloads.ts` is a **pure leaf** (zero app-store imports); `fetchTransport.ts` depends only on `shared/logRedaction`, `localNetwork`, `serverAuth`, `settingsViews`, `stores` (no `parser`, no `chatStore`, no `characterStore`!); `assetSources.ts` drops network/download deps. Callers that migrate incrementally (`translator.ts` -> `fetchTransport.ts`, `PlaygroundSubtitle.svelte` -> `downloads.ts`) **shrink the 53-file static SCC**!
- **Circular Dependency Prevention Strategy**:
  - None of `downloads.ts`, `fetchTransport.ts`, or `assetSources.ts` imports `globalApi.svelte.ts` (strict downward DAG).
  - Keep `shared/assetMime.ts`, `shared/assetThumbnails.ts`, and `shared/logRedaction.ts` using `.ts` relative paths per `STRUCTURE.md` T2.
  - Note: `globalApi.svelte.ts` retains the `.svelte.ts` extension only for path stability; new extracted modules use plain `.ts` since none use runes.
- **Preserving Existing Public APIs**:
  - Re-export every single symbol from `src/ts/globalApi.svelte.ts`. Zero breaking changes for `globalApiMock.ts`, plugins, e2e `import("/src/ts/globalApi.svelte.ts")`, or `jobChannel.ts` dynamic imports.
  - **Dead-code separation**: Delete `getFetchData` only as its own dedicated PR after checking `rg -n "getFetchData"` (`STRUCTURE.md` V4) and updating `globalApiRetention.test.ts` + `globalApiMock.ts`.
- **Phased Extraction Sequence**:
  1. Deduplicate `fetchWithPlainFetch`/`fetchWithUSFetch` into a shared helper (inside current file) and add missing `globalFetch` route-precedence tests.
  2. Extract `src/ts/drive/downloads.ts` (pure leaf, zero cycle risk) and re-export from `globalApi.svelte.ts`.
  3. Extract `src/ts/network/fetchTransport.ts` (re-exporting from `globalApi.svelte.ts`).
  4. Extract `src/ts/storage/assetSources.ts` (unifying `/api/asset/<hex>` decode; re-exporting from `globalApi.svelte.ts`).
  5. _(Separate commit)_ Retire dead `getFetchData` if owner agrees.
  6. Gradually migrate heavy SCC edges (e.g., `translator.ts` -> `fetchTransport.ts`, `characterCards.ts` -> `downloads.ts`).
  7. Update `docs/structure/{global-api,assets,network-jobs}.md`.
- **Tests to Reinforce Beforehand**:
  - Add a focused route-precedence matrix test in `globalApiNativeFetch.test.ts` covering `networkRoute: "local_network"`, `localhost`/`127.0.0.1`, `settings.providers.usePlainFetch`, `plainFetchForce`, `plainFetchDeforce`, and `window.userScriptFetch`.
  - Keep `globalApiRetention.test.ts` and `globalApiThumbnails.test.ts` running unchanged against facade re-exports.
- **Phase-by-Phase Verification Methods**:
  - Per phase: `pnpm check:changed`, `pnpm --silent test:agent src/ts/globalApi src/ts/plugins/apiV3/pluginFetchSecurity.test.ts src/ts/storage/tests/assetClient.test.ts src/ts/bootstrap.serviceWorker.test.ts src/lib/ChatScreens/ChatBody.assetReads.svelte.test.ts`, `pnpm --silent test:agent --changed`.
  - Final: `pnpm --silent test:agent --e2e e2e/storedFileSrc.spec.ts e2e/backupRoundTrip.spec.ts`, `pnpm check:tests`, `pnpm check:docs`, `rg` export audit (`STRUCTURE.md` V4).
- **Anticipated Side Effects & Rollback Procedures**:
  - **Mocking hazard**: `src/ts/tests/globalApiMock.ts` stubs `globalApi.svelte.ts` directly — keeping re-exports preserves all 91 test files! Only when a caller switches to importing `fetchTransport.ts`/`downloads.ts` directly must tests mocking `globalApi.svelte.ts` be updated.
  - Rollback: Each extraction step is isolated behind re-exports; reverting one commit restores the exact previous layout.
- **Tradeoffs / Drawbacks of Separation**:
  - Adds 3 files (`downloads.ts`, `fetchTransport.ts`, `assetSources.ts`) while keeping the `globalApi.svelte.ts` facade around temporarily for 70 callers.
  - Until callers migrate off the facade, transitive imports still pass through `globalApi.svelte.ts` (though direct editing isolation and guide alignment improve immediately).
- **Expected Agent Efficiency Gains** `[E]`:
  - Editing downloads/writers touches ~310L (~3.5k est. tokens) vs ~15.7k est. tokens (~78% savings).
  - Editing `globalFetch`/`fetchNative`/redacted logs touches ~400L (~4.5k est. tokens) vs ~15.7k est. tokens (~71% savings).
  - Editing asset URLs/thumbnails touches ~610L (~6.8k est. tokens) vs ~15.7k est. tokens (~57% savings) without scrolling past HTTP proxy or writer code.

### 11. Scoring Breakdown

| Dimension     | Category                    | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                  |
| ------------- | --------------------------- | ------- | ------ | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity     | Responsibility entanglement | 25      | 20     | High       | 6+ orthogonal concerns (`fetchLog`, `assets/SW/blobs`, `globalFetch/fetchNative`, `downloads/writers`, `misc`, `chat nav`) across 3 guides `[M]`/`[J]`    |
| Necessity     | Change frequency & growth   | 20      | 11     | High       | `commits90d=70` (High 12–15 base), `commits30d=19`, `commits100c=1`, **-2 for active shrinking `net90d=-319`** (`net30d=-14`) `[M]`                       |
| Necessity     | Function complexity         | 15      | 2      | High       | Clean small functions: `maxCyclomatic=19`, `maxCognitive=20`, 0 fns >100L (max 75L `openDownload`) `[M]`                                                  |
| Necessity     | Dependencies & coupling     | 15      | 12     | High       | `fanInProd=70` (61–110 band), `fanOut=20`, 53-file static value SCC, `cochangeDistinct90d=428` `[M]`                                                      |
| Necessity     | Agent navigation cost       | 15      | 5      | High       | ~15.7k est. tokens `[E]`, clear docstrings, but 3 guides + scattered `fetchLog`/`openURL`/`fetchNative` `[M]`/`[J]`                                       |
| Necessity     | File size                   | 10      | 3      | High       | 1,570L (1,500–1,999 band) `[M]`                                                                                                                           |
| **Necessity** | **Total**                   | **100** | **53** | **High**   | **Sum = 20+11+2+12+5+3**                                                                                                                                  |
| Risk          | Data consistency & loss     | 25      | 12     | High       | No direct DB writes, but owns download no-duplicate safety, blob lifecycle, credential redaction & `risu-plugin-fetch` stripping `[M]`/`[J]`              |
| Risk          | Shared state & side effects | 20      | 14     | High       | 15 mutable bindings, `globalThis.fetch` monkey-patch, SW/CacheStorage, Blob URLs, iframe downloads, 7 timer sites, security boundary `[M]`                |
| Risk          | Lack of tests               | 20      | 6      | High       | 56 direct cases in 4 suites + 91 importing test files; gap on full `globalFetch` route-precedence matrix `[M]`                                            |
| Risk          | Async & order dependencies  | 15      | 10     | High       | Blob grace-period revoke timers, thumbnail generation fencing, ref-counted `withFileSrcFetch`, `openDownload` MessageChannel/iframe handshake `[M]`/`[J]` |
| Risk          | Impact on external APIs     | 10      | 8      | High       | `fanInProd=70` (41–100 band), 37 value exports + 1 type export; backs plugin `risuFetch`/`nativeFetch`/`readImage` & 91 tests `[M]`                       |
| Risk          | Circular dependency risk    | 10      | 9      | High       | Core hub of 53-file client static value SCC; facade re-exports mandatory during incremental extraction `[M]`                                              |
| **Risk**      | **Total**                   | **100** | **59** | **High**   | **Sum = 12+14+6+10+8+9**                                                                                                                                  |
