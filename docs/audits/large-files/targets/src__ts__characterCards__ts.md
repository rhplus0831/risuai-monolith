## `src/ts/characterCards.ts`

> [!IMPORTANT]
> **Cross-Validation Note**: Canonical proposed path reconciliation (main-agent final review): use `src/ts/hash.ts` (not `src/ts/crypto/hash.ts`) as the flat utility matching `src/ts/util.ts` / `src/ts/pngChunk.ts`, shared with `src/ts/parser/parser.svelte.ts` and `src/ts/globalApi.svelte.ts`.

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P1`
- **Necessity**: **67 / 100** | **Risk**: **62 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                               | Value                                                                                           | Tag           |
| ------------------------------------ | ----------------------------------------------------------------------------------------------- | ------------- |
| Total lines (code / comment / blank) | `2,721` (`2,505` / `197` / `19`)                                                                | `[M]`         |
| Bytes / Est. tokens (`bytes / 4`)    | `116,311` / `~29,078`                                                                           | `[M]` / `[E]` |
| Callable / Named functions           | `92` / `64` (`11` >50L, `6` >100L, `3` >200L)                                                   | `[M]`         |
| Max function (name, line, length)    | `exportCharacterCard` (`1833–2195`, `363L`)                                                     | `[M]`         |
| Max cyclomatic (name, line)          | `118` (`importCharacterCardSpec`, `1202–1544`)                                                  | `[M]`         |
| Avg / Sum cyclomatic                 | `10.0` / `640`                                                                                  | `[M]`         |
| Max cognitive (name)                 | `184` (`importCharacterCardSpec`)                                                               | `[M]`         |
| Max nesting depth                    | `5` (`importCharacterCardSpec`, `exportCharacterCard`)                                          | `[M]`         |
| Imports (value / type-only)          | `37` (`36` value / `1` type-only); `3` external (`@risuai/ccardlib`, `svelte/store`, `uuid`)    | `[M]`         |
| Exports (value / type-only)          | `16` (`15` value / `1` type: `hubType` — dossier reports `exportCount: 16, exportTypeCount: 1`) | `[M]`         |
| Fan-in (prod / test)                 | `10` prod / `15` direct test files (`8,793L`, `242` cases)                                      | `[M]`         |
| Module mutable / rune bindings       | `2` writable stores (`showRealmInfoStore`, `hubAdditionalHTML`) / `0` runes                     | `[M]`         |
| Async functions / `await` count      | `35` / `135`                                                                                    | `[M]`         |
| Duplicate 8-line windows (internal)  | `59` repeated windows                                                                           | `[M]`         |

### 2. Responsibilities & Code Locations

| Responsibility                                                                          | Line Range(s)                         | Key Symbols                                                                                                                                                                                                                                          | Approx. Lines | Tag   |
| --------------------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Imports & module contract header                                                        | `1–116`                               | Imports (note dup `v4 as uuidv4, v4` at `:31`), `statics.imports` & `lowLevelAccess` contract                                                                                                                                                        | `116`         | `[M]` |
| Asset handoff claim & lore-settings notice                                              | `124–174`                             | `claimCardAssets`, `importedCharacterNotice`                                                                                                                                                                                                         | `51`          | `[M]` |
| Local file/drop dispatch & PNG/CharX readers                                            | `179–653`                             | `importCharacter`, `importDroppedFile`, `createPngBlobAssetLoader`, `createPngTextAssetLoader`, `countPngAssetChunks`, `importCharacterProcess`, `readCharxCard`, `importCharxCard`, `PngCard`, `readPngCard`, `importPngCard`, `importPngCharacter` | `475`         | `[M]` |
| Low-level access wrapper & import error mappers                                         | `661–702`                             | `confirmCardLowLevelAccess`, `charxImportErrorMessage`, `realmImportErrorMessage`                                                                                                                                                                    | `42`          | `[M]` |
| Realm hub metadata/terms/store & pending PWA shares                                     | `177`, `708–771`, `2372–2598`         | `hubURL`, `fetchRealmInfo`, `canAccessRealmCreator`, `getRealmInfo`, `showRealmInfoStore`, `importPendingShare`, `hubType`, `hubAdditionalHTML`, `getRisuHub`, `downloadRisuHub`, `commitRealmCard`, `getHubResources`                               | `293`         | `[M]` |
| Startup URL/hash/share/launchQueue dispatcher (includes non-card module/preset imports) | `788–997`                             | `characterURLImport`, inner `importFile`, inner `getFileName`                                                                                                                                                                                        | `210`         | `[M]` |
| Off-spec Tavern conversion & lorebook migration                                         | `1000–1066`, `1582–1692`              | `convertOffSpecCards`, `convertCharbook`                                                                                                                                                                                                             | `178`         | `[M]` |
| Export dialog, portrait fallback & full V2/V3/CharX/JSON exporter                       | `1075–1125`, `1806–2195`              | `exportChar`, `readCardExportImage`, `JSON_EXPORT_ASSET_LIMIT`, `CARD_DATA_URI_BASE64_LIMIT`, `exportCharacterCard`                                                                                                                                  | `441`         | `[M]` |
| Embedded asset batching, version text & V2/V3 card spec import                          | `1134–1580`                           | `saveEmbeddedAssets`, `cardVersionText`, `importCharacterCardSpec`, `addImportedCharacter`                                                                                                                                                           | `447`         | `[M]` |
| V2/V3 card serializers & card-format type definitions                                   | `1699–1796`, `2198–2369`, `2600–2721` | `createBaseV2`, `RisuLorebookEntry`, `createBaseV3`, `isCharacterHasAssets`, `CharacterCardV2Risu`, `OldTavernChar`, `CharacterBook`, `charBookEntry`, `RccCardMetaData`                                                                             | `392`         | `[M]` |

`[J]` Two distinct `docs/structure/` owners are interleaved inside one file: `characters-modules` (local card codecs, spec import/export, drops/URLs) and `backup-sync-hub` (Realm hub browsing, terms/blocking, staged download/commit, `hubURL`, `hubAdditionalHTML`, `showRealmInfoStore`). In addition, `characterURLImport` owns non-card `#import_module=`, `#import_preset=`, `#share_module`, and `#share_preset` flows.

### 3. Internal Call Structure & External Dependencies

- **Internal clusters** `[M]`:
  - Entry dispatchers (`importCharacter`, `importDroppedFile`, `characterURLImport`) converge on `importCharacterProcess`, which fans into `readCharxCard`/`importCharxCard`, `importPngCard`/`readPngCard`/`importPngCharacter`, `importCharacterCardSpec`, `convertOffSpecCards`, and `addImportedCharacter`.
  - Realm path (`getRisuHub`, `getRealmInfo`, `downloadRisuHub` -> `commitRealmCard`) reuses `readCharxCard`/`importCharxCard`, `readPngCard`/`importPngCharacter`, `confirmCardLowLevelAccess`, `getHubResources`, and `importCharacterCardSpec` (`mode: "hub"`).
  - Export path (`exportChar` -> `exportCharacterCard`) calls `readCardExportImage`, `createBaseV2`, `createBaseV3`, and external `exportModuleLegacy`.
  - Shared leaf helpers: `cardVersionText` (used by `importCharacterCardSpec`, `createBaseV2`, `createBaseV3`), `claimCardAssets` (used by `importPngCharacter`, `importCharacterCardSpec`), `convertCharbook` (used by `convertOffSpecCards`, `importCharacterCardSpec`).
- **Fan-out (`34` internal modules, `33` value / `1` type-only)** `[M]`:
  - Shared contracts: `shared/assetBatch.ts`, `shared/assetLifecycle.ts`, `shared/charxImport.ts`, `shared/realmImport.ts`.
  - Heavy client stores/APIs: `globalApi.svelte.ts`, `characters.ts`, `process/modules.ts`, `parser/parser.svelte.ts` (line `:56`, imported **solely for the 3-line `hasher` function** used at `:568`!), `storage/characterStore.svelte.ts`, `storage/database.svelte.ts`, `storage/presets.svelte.ts`, `storage/resourceSync.svelte.ts`, `storage/assetQueue.ts`, `storage/assetClient.ts`, `storage/charxImportClient.ts`, `storage/realmImportClient.ts`, `storage/serverImportClient.ts`, `storage/settingsViews.svelte.ts`, `stores.svelte.ts`, `alert.ts`, `realmBlocking.ts`, `realmTerms.ts`, `lowLevelAccessImport.ts`, `pngChunk.ts`, `process/processzip.ts`, `process/files/inlays.ts`, `media/index.ts`, `util.ts`.
  - Type-only: `src/ts/process/transformers.ts` (`OnnxModelFiles`).
- **Fan-in (`10` prod callers)** `[M]`:
  - `src/App.svelte` (`showRealmInfoStore`, `importDroppedFile`), `src/ts/bootstrap.ts` (`characterURLImport`), `src/ts/characters.ts` (`importCharacter`), `src/ts/process/modules.ts` (`exportCharacterCard`, `importCharacterProcess`), `src/lib/Others/AlertComp.svelte` (`isCharacterHasAssets`), `src/lib/SideBars/CharConfig.svelte` (`exportChar`), `src/lib/SideBars/Scripts/TriggerList.svelte` (`hubURL` — only for `openURL(hubURL + "/redirect/docs/lua")` at `:127`!), `src/lib/UI/Realm/RealmMain.svelte`, `src/lib/UI/Realm/RealmPopUp.svelte`, `src/lib/UI/Realm/RealmHubIcon.svelte`.
- **SCC membership** `[M]`:
  - Embedded in the **53-file client static value SCC** (`inValueStaticSCC`), **106-file `inValueAllSCC`**, and **124-file `inAnyEdgeSCC`**.
  - Direct mutual static value edges observed in source: `characterCards.ts` <-> `src/ts/characters.ts` (`:32` / `characters.ts:73`), `characterCards.ts` <-> `src/ts/process/modules.ts` (`:60–68` / `modules.ts:49`), and `characterCards.ts` -> `src/ts/parser/parser.svelte.ts` (`:56`, solely for `hasher`) while `parser.svelte.ts` re-enters the SCC via `globalApi.svelte.ts` / `modules.ts`.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level state (`2` bindings)** `[M]`:
  - `showRealmInfoStore: Writable<null | hubType> = writable(null)` (`:751`) — mutated by `getRealmInfo` (`:744`) and UI popups.
  - `hubAdditionalHTML = writable("")` (`:2397`) — updated by `getRisuHub` (`:2429`) when object-shaped replies carry non-empty HTML; note comment `:2395` states `RealmMain.svelte` sanitizes it with `trimMarkdown` before `{@html}` (dossier `unsafeHtml: 1` is this comment, not an inline sink).
- **In-place argument mutations** `[M]`:
  - `createBaseV2` (`:1732–1734`) and `createBaseV3` (`:2291–2293`) mutate `char.loreExt` in place (`char.loreExt.risu_fullWordMatching = ...`).
  - `exportCharacterCard` (`:1889`) mutates `char.image = ""` after reading the portrait — and later at `:1961` sets `key = char.image` inside the `ccdefault:` branch, so `key` is always `""` there (harmless because `rData = img` and `assetBytes` is skipped, but misleading).
  - `getRisuHub` (`:2415`) mutates the caller's `arg.search += " __shared"`.
  - `confirmCardLowLevelAccess` (`:661–663`) intentionally clears `lowLevelAccess` on the passed card object so downstream character construction stores `false`.
- **Side effects & security boundaries** `[M]`:
  - `6` `fetch` / `fetchNative` calls (`?charahub=`, `#import=`, `/none.webp`, `/hub/info/`, `/realm/`, `/resource/`).
  - `window.history.replaceState` (`:734`, `:794`, `:809`, `:832`), `caches.open("risuCache")` (`:765`), `window.launchQueue.setConsumer` (`:929`), DOM file picker (`selectFileByDom`), `downloadFile`, `LocalWriter` streaming.
  - `incrementStatic("imports")` (`:324`, `:373`, `:2481`) with format-specific timing rules documented in header (`:99–103`).
  - `S2` card `lowLevelAccess` gate: enforced via `confirmCardLowLevelAccess` in `importCharxCard` (`:520`), `importPngCard` (`:628`), `importCharacterCardSpec` (`:1216`), and `commitRealmCard` (`:2538`, `:2543`), and `confirmLowLevelAccessImport` directly for `#import_module=` (`:853`). **Notable ordering quirk** `[M]`: in legacy JSON `downloadRisuHub` (`:2502`), `await getHubResources(img)` executes _before_ `importCharacterCardSpec` asks `confirmCardLowLevelAccess(data)`.

### 5. Async Processing, Execution Order & Data Consistency

- **35 async functions, 135 `await`s** `[M]`.
- **PNG streaming backpressure & replay** (`:234–261`, `:388–476`) `[M]`: Counts `chara-ext-asset_` chunks on non-stream inputs first, then streams chunks into `saveAssets` via `assetChunks()`. Blob inputs keep byte-range lazy loaders (`createPngBlobAssetLoader`) while streams/byte arrays hold decoded base64 text until upload finishes.
- **Asset claim verification** (`claimCardAssets`, `:124–148`) `[M]`: Rechecks all canonical imported keys via `missingAssets`, replays missing bytes verifying exact hash match (`assetKey`), and enforces `ASSET_LEASE_MS` wall-time bound before returning `true`. Fails closed (`false` + `alertError`).
- **Non-transactional save handoff** (`addImportedCharacter`, `:1547–1580`) `[M]`: Runs `addCharacter` inside `beginMutationScope()`, awaits `waitForResourceFlush(flushResources({ scope }))`, and announces success only after server acknowledgement with no discard/refusal. Prior asset uploads are not rolled back if `addCharacter` throws or flushes fail (documented `:1197–1200`).
- **Realm staged commit lifecycle** (`downloadRisuHub` / `commitRealmCard`, `:2447–2589`) `[M]`:
  - Checks terms (`ensureRealmTerms`) and re-checks `canAccessRealmCreator` after async metadata fetch.
  - Registers `cancelRealmImportOnPagehide(download.token)` _before_ prompts (`:2531`), keeps it armed through prompts and the single `REALM_COMMIT_RETRY_DELAY_MS` retry on `isRetriableRealmCommitRefusal` (`:2558–2561`), and cancels on `!committed` in `finally` (`:2581–2585`).
- **Export abort & cleanup** (`exportCharacterCard`, `:1833–2195`) `[M]`: `exportChar` (`:1088–1099`) intentionally does **not** await `exportCharacterCard`. Inside `exportCharacterCard`, `controller.abort(e)` cancels `loadAssetsInBatches`, `finally` closes the manual iterator via `await reads.return()` (`:2144`), and `localWriter?.abort(e)` runs on error (`:2190`).
- **Card format compatibility (`D5`)** `[M]`: `cardVersionText` preserves numeric `0`; `importCharacterCardSpec` handles V2/V3 `ccdefault:`, `__asset:`, `embeded://`, `data:` URI `< CARD_DATA_URI_BASE64_LIMIT` (`50 MiB`), VITS mapping, `overrideLorebook`, `depth_prompt`, and `structuredMemoryInstructions`. `CharX` export enforces `MAX_CHARX_ENTRY_BYTES` and strips `triggerscript`/`customScripts` from `card.json` into `module.risum`.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git metrics** `[M]`:
  - 30d: `16` commits (`+177 / -116`, net `+61`, churn `293`)
  - 90d: `65` commits (`+1,793 / -922`, net `+871`, churn `2,715`)
  - 100c: `1` commit (`+3 / -8`, net `-5`, churn `11`)
  - Last commit: `9bc22653a` (`2026-12-26T00:04:56+09:00`)
  - Distinct co-changed files (90d): `426`
- **Top co-changed files (90d)** `[M]`:
  - `docs/structure/characters-modules.md` (`33`), `src/lang/en.ts` (`27`), `src/lang/ko.ts` (`24`), `src/ts/process/modules.ts` (`23`), `docs/structure/global-api.md` (`13`), `docs/structure/persistence.md` (`13`), `docs/structure/backup-sync-hub.md` (`12`), `src/ts/characters.ts` (`11`), `src/ts/characterCardsRoundTrip.test.ts` (`10`), `src/ts/characterCardsImport.test.ts` (`10`), `src/ts/process/modulesImport.test.ts` (`10`), `docs/structure/self-host-server.md` (`10`).
- `[J]` Co-change confirms this file is a cross-team conflict hotspot between card-format work, module-import work, i18n copy changes, and Realm/backup work (`backup-sync-hub.md` appears 12 times alongside `characters-modules.md` 33 times).

### 7. Duplication, Dead Code & Over-Abstraction

- **Verified internal duplicates (`59` repeated 8-line windows in dossier)** `[M]`:
  - **`createBaseV2` (`:1701–1795`) vs `createBaseV3` (`:2258–2368`)** — accounts for the bulk of the 59 windows:
    - Lorebook serialization loop (`:1701–1731` vs `:2258–2289`).
    - Core `card.data` & `extensions.risuai` literal (`:1741–1785` vs `:2300–2344`).
    - Extra `char.extentions` copy loop (`:1787–1795` vs `:2360–2368`).
  - **`importCharacterCardSpec` V2 vs V3 `risuext` tail assignment** (`:1294–1300` vs `:1404–1410`): identical `bias`, `viewScreen`, `customScripts`, `utilityBot`, `sdData` defaulting block. Note `:1294` also has a redundant `if (risuext)` nested inside `if (risuext && card.spec === "chara_card_v2")` (`:1246`).
  - **`importCharacterCardSpec` vs `convertOffSpecCards` default character skeleton** (`:1022–1065` vs `:1443–1517`): matching default `chats`, `chatFolders`, `lorebook` conversion invocation (`convertCharbook`).
  - **`exportCharacterCard` CharX `x_meta` JSON write** (`:2093–2112`): identical `JSON.stringify({ type: imageType })` writer repeated for empty-metadata PNG and non-PNG branches.
  - **Duplicate import binding** (`:31`): `import { v4 as uuidv4, v4 } from "uuid";` — both aliases used (`v4()` at `:851, :2163`; `uuidv4()` at `:1030, :1043, :1289, :1401, :1451, :1464`).
  - **Double base64/JSON decode in `readPngCard`** (`:582–584`): decodes and `JSON.parse`s `readedChara` twice for off-spec Tavern cards.
- **Unreachable / dead branches verified in source** `[M]`:
  - `convertCharbook` (`:1626–1630`): `case 0:` checks `if (!book.secondary_keys || book.secondary_keys.length === 0)` inside an `if` that already requires `book.secondary_keys && book.secondary_keys.length > 0`.
  - `exportCharacterCard` (`:1961`): `key = char.image` inside `ccdefault:` branch always reads `""` because `:1889` already cleared `char.image = ""`.
  - `exportCharacterCard` (`:2038`): `case "cpkt":` in asset extension classifier (likely typo for `ckpt`; **preserve** for format parity unless intentionally changed).
  - `unreferencedPrivateTopLevel`: `[]` (verified none).
- **Type mismatch / gap** `[M]`:
  - `CharacterCardV2Risu` (`:2620–2667`) omits `lowLevelAccess`, `source`, `defaultVariables`, `prebuiltAssetCommand`, `prebuiltAssetExclude`, `prebuiltAssetStyle`, `toggles`, `moduleNamespace`, and `hideChatIcon` on `extensions.risuai`, yet `importCharacterCardSpec` reads them (`:1495–1515`) via the union with `CharacterCardV3`.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage not measured (no coverage run in scope).**
- **Direct test suite (`15` files, `8,793L`, `242` cases)** `[M]`:
  - `src/ts/process/modulesImport.test.ts` (`1,512L`, `40`), `src/ts/exportBatches.test.ts` (`1,090L`, `22`), `src/ts/characterCardsRealmImport.test.ts` (`1,011L`, `29`), `src/ts/characterCardsImport.test.ts` (`845L`, `34`), `src/ts/charactersCapture.test.ts` (`765L`, `23`), `src/ts/characterCardsRoundTrip.test.ts` (`755L`, `19`), `src/ts/characterCardsCharxImport.test.ts` (`663L`, `16`), `src/ts/characterCardsPngImport.test.ts` (`539L`, `13`), `src/ts/characterCards.share.test.ts` (`378L`, `13`), `src/ts/storage/tests/serverImportWait.test.ts` (`349L`, `6`), `src/ts/process/modulesImportPrepare.test.ts` (`311L`, `8`), `src/lib/UI/Realm/RealmMain.test.ts` (`282L`, `10`), `src/ts/characterCardsAssetClaims.test.ts` (`156L`, `3`), `src/ts/alertCardExport.test.ts` (`91L`, `3`), `src/ts/characterCards.test.ts` (`46L`, `3`).
- **Indirect / browser tests** `[M]`:
  - `src/ts/tests/bootMocks.ts` (`:124, :132`) mocks `createBaseV3` and `JSON_EXPORT_ASSET_LIMIT`.
  - Per `docs/structure/characters-modules.md`: `e2e/readersCharacters.spec.ts`, `e2e/recordsCharacters.spec.ts`, `server/src/tests/{importCharx,importModule,importRealm}.test.ts`.
- **Untested / thin risky paths** `[M]`/`[J]`:
  - `charxJpeg` export variant and real ZIP64 / `>4 GiB` CharX imports (explicitly documented as untested in `characters-modules.md:416`).
  - `characterURLImport` edge cases: `?charahub=` HTTP non-200 failure (currently relies on `chara.body` stream failing), `#import_module=`, `#import_preset=` base64 decode edge cases, `launchQueue` multi-file handling, and case-sensitivity divergence vs `importCharacterProcess`.
  - `createBaseV2` vs `createBaseV3` mutation of caller `char.loreExt` when called directly outside snapshot export (not directly tested for `createBaseV2`, which is unexported).
  - `downloadRisuHub` legacy JSON calling `getHubResources(img)` prior to `confirmCardLowLevelAccess`.
  - `exportBatches.test.ts` gotcha (`characters-modules.md:467`): timed-out async bodies are not cancelled in `afterEach`.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. token cost**: `~29,078` tokens (`116,311 / 4`) `[E]`, exceeding a comfortable targeted read window and forcing 4 paged `Read` calls to verify cross-cutting invariants.
- **Owning guides read via `node util/docsRead.mjs`** `[M]`:
  - `docs/structure/characters-modules.md` (`Cards and CharX`, `Card import`, `Realm download`, `Saving imported records`, `Import results`, `Card export`, `Drops and deep links`, `Card formats`, `State`, `Coupling`, `Tests`, `Limitations`, `Gotchas`).
  - `docs/structure/backup-sync-hub.md` (`Files`, `RisuRealm terms`, `Realm access`, `Realm download`, `Invariants`, `Tests`, `Limitations`).
- **Accuracy verification** `[M]`:
  - `characters-modules.md:19–22` accurately maps `importCharacterProcess`, `readPngCard`/`importPngCard`, `readCharxCard`/`importCharxCard`, `importCharacterCardSpec`, `convertOffSpecCards`, `exportChar`, `exportCharacterCard`, `createBaseV2`, `createBaseV3`, and `JSON_EXPORT_ASSET_LIMIT`.
  - `backup-sync-hub.md:20–23` accurately enumerates all 9 Realm symbols living inside `src/ts/characterCards.ts`.
  - `characters-modules.md:280–320` matches implementation (`cardVersionText`, `lowLevelAccess`, `vits` `.bin` rename, `MAX_CHARX_ENTRY_BYTES`, `CARD_DATA_URI_BASE64_LIMIT`, `withoutCardText`, `isPictureTextKey`).
  - **Minor precision drift**: `characters-modules.md:212` mentions `characterURLImport` without noting it also handles `#import_module=` and `#import_preset=`, and `characters-modules.md:416` accurately flags `charxJpeg` as untested. `TriggerList.svelte:14` importing `hubURL` solely for docs redirection is not called out in `backup-sync-hub.md`.
  - **Navigation penalty** `[J]`: An agent editing Realm blocking/staging must skip ~2,400 lines of PNG/CharX/V2/V3 code; an agent editing V2/V3 lorebook serialization must edit two separated blocks (`:1701–1796` and `:2258–2369`) ~550 lines apart.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction`. Keep `src/ts/characterCards.ts` as the stable public facade re-exporting all 16 existing exports so zero callers or `bootMocks.ts` break, while separating genuinely independent owners (`backup-sync-hub` Realm hub, pure V2/V3/charbook format codecs, heavy exporter, and URL/share dispatcher) and breaking the unnecessary `parser.svelte.ts` `hasher` dependency.
- **Extractable Units**:
  1. **`src/ts/cards/cardFormats.ts`** (pure, zero store/alert/network imports, breaks duplication): Move `CharacterCardV2Risu`, `OldTavernChar`, `CharacterBook`, `charBookEntry`, `RccCardMetaData`, `RisuLorebookEntry`, `cardVersionText`, `convertCharbook`, `convertOffSpecCards`, `createBaseV2`, `createBaseV3`, and new shared internal helpers `serializeLorebookEntries(char)` / `buildBaseCardData(char)` / `copyExtraExtensions(char, card)` (eliminates the ~50 duplicated windows between `createBaseV2` and `createBaseV3`), plus `isCharacterHasAssets` (optional or keep in facade).
  2. **`src/ts/cards/realmHub.ts`** (`backup-sync-hub` owner): Move `hubURL`, `hubType`, `showRealmInfoStore`, `hubAdditionalHTML`, `fetchRealmInfo`, `canAccessRealmCreator`, `getRealmInfo`, `getRisuHub`, `getHubResources`, `realmImportErrorMessage`, `downloadRisuHub`, and `commitRealmCard` (receiving `readCharxCard`, `importCharxCard`, `readPngCard`, `importPngCharacter`, `importCharacterCardSpec` via import from card import modules — one-way DAG!).
  3. **`src/ts/cards/cardExport.ts`**: Move `JSON_EXPORT_ASSET_LIMIT`, `CARD_DATA_URI_BASE64_LIMIT`, `exportChar`, `readCardExportImage`, `exportCharacterCard`, decomposing `exportCharacterCard` into `exportV2`, `exportV3`, `classifyCharxAsset`, and `writeCharxAssetMeta` (removing duplicated `x_meta` JSON write).
  4. **`src/ts/cards/cardUrlImport.ts`**: Move `importPendingShare` and `characterURLImport` (with case-handling kept verbatim).
  5. **Cohesive import decomposition inside `src/ts/cards/cardSpecImport.ts` (or kept in facade)**: Move `claimCardAssets`, `saveEmbeddedAssets`, `importedCharacterNotice`, `addImportedCharacter`, `importCharacterCardSpec` (splitting `importV2Extensions` and `importV3Assets` + shared `applyRisuExtensions`), plus `readCharxCard`/`importCharxCard`/`readPngCard`/`importPngCharacter`/`confirmCardLowLevelAccess`/`charxImportErrorMessage`.
  6. **Cross-file leaf extraction**: Move `hasher` (`src/ts/parser/parser.svelte.ts:2033–2035`) to `src/ts/util.ts` or `src/ts/crypto/hash.ts` (coordinated with `parser.svelte.ts` audit and `globalApi.svelte.ts:10`).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `confirmCardLowLevelAccess` strictly paired with the exact card object mutation before `saveAsset` / `readModule` / `commitRealmImport` (in-place `lowLevelAccess = false` clearing must never clone between prompt and save; `characters-modules.md:315`).
  - Keep `cancelRealmImportOnPagehide` registration, prompts, 5s retry, and `finally` cancel together inside `commitRealmCard`.
  - Keep `claimCardAssets` immediately adjacent to `addImportedCharacter` / `returnValue` handoff.
  - Keep `ccdefault:` resolution order inside V3 asset pass 2 (depends on `im` updated by an earlier `icon`/`main` entry).
- **Proposed File & Directory Structure**:
  ```
  src/ts/characterCards.ts          (thin facade re-exporting all 16 public exports + local file/drop dispatch)
  src/ts/cards/cardFormats.ts       (pure V2/V3/Tavern/charbook types, serializers, shared helpers)
  src/ts/cards/cardSpecImport.ts    (claimCardAssets, saveEmbeddedAssets, importCharacterCardSpec, PNG/CharX card builders)
  src/ts/cards/cardExport.ts        (exportChar, exportCharacterCard, JSON_EXPORT_ASSET_LIMIT, CharX meta/path helpers)
  src/ts/cards/cardUrlImport.ts     (characterURLImport, importPendingShare)
  src/ts/cards/realmHub.ts          (hubURL, hubType, stores, getRisuHub, getRealmInfo, downloadRisuHub, commitRealmCard, getHubResources)
  ```
- **Dependencies Before vs After**:
  - Before: `characterCards.ts` <-> `characters.ts`, `characterCards.ts` <-> `modules.ts`, `characterCards.ts` -> `parser.svelte.ts` (for `hasher`).
  - After:
    - `cardFormats.ts` -> types + `util.ts` + `database.svelte.ts` (`defaultSdDataFunc`) only (no cycle!).
    - `cardSpecImport.ts` -> `cardFormats.ts`, `assetQueue`, `assetClient`, `lowLevelAccessImport`, `modules` (still in SCC only via `readModule` / `addCharacter`? Keep `importCharxCard` clean!).
    - `cardExport.ts` -> `cardFormats.ts`, `assetQueue`, `pngChunk`, `processzip`, `inlays`, `media`, `modules` (`exportModuleLegacy`).
    - `realmHub.ts` -> `cardSpecImport.ts`, `realmImportClient`, `realmBlocking`, `realmTerms`, `characters` (`changeChar`).
    - `cardUrlImport.ts` -> `characterCards.ts` (or `importCharacterProcess`), `presets.svelte.ts`, `modules.ts`.
    - Zero dependency on `parser.svelte.ts` once `hasher` is extracted.
- **Circular Dependency Prevention Strategy**:
  - `cardFormats.ts` stays a pure leaf importing only types and `defaultSdDataFunc`/`checkNullish`.
  - `realmHub.ts` and `cardExport.ts` depend downward on `cardFormats.ts` and `cardSpecImport.ts`, never imported back by them.
  - Extract `hasher` into a zero-dependency leaf (`src/ts/hash.ts` or `src/ts/util.ts`) to cut `characterCards.ts -> parser.svelte.ts`.
  - Note: `characterCards.ts` <-> `characters.ts` and `characterCards.ts` <-> `modules.ts` remain part of the existing client SCC unless `readModule`/`exportModuleLegacy` or `changeChar` are inverted via callbacks (optional follow-up, not required for Phase 1–5).
- **Preserving Existing Public APIs**:
  - `src/ts/characterCards.ts` re-exports every existing export verbatim (`hubURL`, `hubType`, `showRealmInfoStore`, `hubAdditionalHTML`, `getRealmInfo`, `getRisuHub`, `downloadRisuHub`, `getHubResources`, `importCharacter`, `importDroppedFile`, `importCharacterProcess`, `characterURLImport`, `exportChar`, `exportCharacterCard`, `JSON_EXPORT_ASSET_LIMIT`, `createBaseV3`, `isCharacterHasAssets`).
  - Zero persisted format or discriminator changes (`D5`). Update `docs/structure/ownership.json` and both guides (`characters-modules.md`, `backup-sync-hub.md`) when files move.
- **Phased Extraction Sequence**:
  1. Cleanup micro-PR (behavior-neutral): deduplicate `import { v4 } from "uuid"`, extract `serializeLorebookEntries` / `buildBaseCardData` / `copyExtraExtensions` inside `characterCards.ts` (verify no mutation change on `char.loreExt`), extract `writeCharxMetaJson`.
  2. Extract `hasher` out of `parser.svelte.ts` (coordinate with `parser.svelte.ts` PR — single cross-file edit updating `characterCards.ts`, `globalApi.svelte.ts`, and `bootMocks.ts`/`importMocks.ts`).
  3. Extract `src/ts/cards/cardFormats.ts` + re-export `createBaseV3` from facade.
  4. Extract `src/ts/cards/cardExport.ts` + re-export `exportChar`, `exportCharacterCard`, `JSON_EXPORT_ASSET_LIMIT`.
  5. Extract `src/ts/cards/cardSpecImport.ts` (decomposing `importCharacterCardSpec` into V2/V3 sub-helpers) and `src/ts/cards/cardUrlImport.ts`.
  6. Extract `src/ts/cards/realmHub.ts` + update `ownership.json` (`backup-sync-hub`), `characters-modules.md`, and `backup-sync-hub.md`. (Optionally update `TriggerList.svelte` to stop importing from `characterCards.ts`.)
- **Tests to Reinforce Beforehand**:
  - Add a focused test for `charxJpeg` export path (currently listed untested).
  - Add unit test covering `createBaseV2` vs `createBaseV3` lorebook parity (regex keys, `selective`, `secondary_keys`, `risu_fullWordMatching`, `structuredMemoryInstructions`, omission of `customNotificationMessage`).
  - Add tests for `characterURLImport` `#import_module=`, `#import_preset=`, and `?charahub=` error paths (and case-sensitivity).
  - Confirm `readPngCard` single-decode refactor preserves Tavern fallback + RCC `wrongPassword` / tampered hash behavior.
- **Phase-by-Phase Verification Methods**:
  - Per phase: `pnpm check:changed`, `pnpm --silent test:agent src/ts/characterCards src/ts/exportBatches src/ts/charactersCapture src/ts/process/modulesImport src/lib/UI/Realm/RealmMain.test.ts src/ts/storage/tests/serverImportWait.test.ts src/ts/alertCardExport.test.ts`, and `pnpm --silent test:agent --changed`.
  - After Phase 2 (`hasher` move): bare `pnpm test:agent` or full affected mock tests (`bootMocks.ts` / `importMocks.ts` callers), plus `pnpm check:tests`.
  - After Phase 6 (doc/ownership moves): `pnpm check:docs` and `pnpm format:changed`; run `e2e/readersCharacters.spec.ts` and `e2e/recordsCharacters.spec.ts` if card import/export plumbing changes.
- **Anticipated Side Effects & Rollback Procedures**:
  - Moving `createBaseV2`/`V3` or `exportCharacterCard` does not change wire formats, but moving `showRealmInfoStore` / `hubAdditionalHTML` requires re-exporting the **exact same writable store instances** from `characterCards.ts` (never duplicating `writable(...)`).
  - Each phase is a single reversible git revert; facade keeps external import paths stable throughout.
  - Watch `characters-modules.md:469` Vitest TDZ ordering (`selection.svelte` before `stores.svelte`) whenever altering module import order.
- **Tradeoffs / Drawbacks of Separation**:
  - Adds 5 files under `src/ts/cards/` and extra jump hops from the facade.
  - Tests mocking `src/ts/characterCards` via `vi.mock` will still intercept facade consumers, **unless** sibling modules import each other directly (must audit `vi.mock` usage in the 15 direct test files — e.g. `exportBatches.test.ts` and `characterCardsRoundTrip.test.ts` — before shifting internal imports).
  - `characters.ts` / `modules.ts` SCC remains until a separate callback-inversion refactor.
- **Expected Agent Efficiency Gains** `[E]`:
  - Editing Realm code drops from `~29,078` tokens to `~3,000–3,500` tokens (`~88%` reduction).
  - Editing V2/V3 format builders drops from `~29,078` tokens to `~4,500–5,500` tokens (`~82%` reduction).
  - Editing card export drops from `~29,078` tokens to `~5,000–6,000` tokens (`~80%` reduction).
  - Significantly reduces parallel-agent merge conflicts between card format work and Realm hub work.

### 11. Scoring Breakdown

| Dimension           | Category                    | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                                                                           |
| ------------------- | --------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Necessity           | Responsibility entanglement | 25      | **19** | High       | `[M]`/`[J]` Interleaves 5 independent concerns across 2 `docs/structure/` owners (`characters-modules`, `backup-sync-hub`) plus non-card `#import_module=`/`#import_preset=` URL flows.                            |
| Necessity           | Change frequency & growth   | 20      | **10** | High       | `[M]` `commits90d: 65` (35–69), `commits30d: 16` (15–29), `commits100c: 1`, `net90d: +871` -> Active band (8–11).                                                                                                  |
| Necessity           | Function complexity         | 15      | **12** | High       | `[M]` `importCharacterCardSpec` `cyc=118/cog=184` (343L), `exportCharacterCard` `cyc=93/cog=127` (363L), 6 fns >100L, 3 >200L -> High band (10–12).                                                                |
| Necessity           | Dependencies & coupling     | 15      | **12** | High       | `[M]` `fanOutCount: 34` (33 value), `fanInProdCount: 10`, embedded in 53-file client static value SCC, `cochangeDistinct90d: 426` -> Very high (10–12).                                                            |
| Necessity           | Agent navigation cost       | 15      | **9**  | High       | `[E]`/`[J]` `~29,078` est. tokens (25k–40k), 2,721L, 2 guides, V2/V3 serializers split 550L apart -> High (7–9).                                                                                                   |
| Necessity           | File size                   | 10      | **5**  | High       | `[M]` `2,721` lines (2,500–2,999 = 5).                                                                                                                                                                             |
| **Necessity Total** |                             | **100** | **67** | **High**   | **P1 (65–79, strong direct test suite).**                                                                                                                                                                          |
| Risk                | Data consistency & loss     | 25      | **17** | High       | `[M]`/`[J]` Core persisted character creation, `claimCardAssets` replay verification, V2/V3/CharX/JSON export fidelity (`D5`), non-transactional save handoff -> (15–19).                                          |
| Risk                | Shared state & side effects | 20      | **11** | High       | `[M]` Only 2 module stores, but 6 fetches, `caches`, `launchQueue`, `history.replaceState`, asset writes, `lowLevelAccess` prompts, and in-place mutations (`char.loreExt`, `char.image`, `arg.search`) -> (8–11). |
| Risk                | Lack of tests               | 20      | **6**  | High       | `[M]` 15 direct test files (`8,793L`, `242` cases) + E2E; minor gaps (`charxJpeg`, `>4 GiB`, some URL branches) -> (4–7).                                                                                          |
| Risk                | Async & order dependencies  | 15      | **11** | High       | `[M]` 35 async / 135 awaits, back-pressured PNG generator, prompt-before-save ordering, `ASSET_LEASE_MS`, Realm pagehide cancel + 5s retry, `reads.return()` cleanup -> (10–12).                                   |
| Risk                | Impact on external APIs     | 10      | **8**  | High       | `[M]` 10 prod importers, 16 exports, public V2/V3/CharX/JSON card formats (`D5`), Realm hub paths, PWA share/URL contract, `bootMocks.ts` -> (7–8).                                                                |
| Risk                | Circular dependency risk    | 10      | **9**  | High       | `[M]` Embedded in 53-file client static value SCC; direct mutual value cycles with `characters.ts` and `modules.ts`, plus `hasher` -> `parser.svelte.ts` -> (9–10).                                                |
| **Risk Total**      |                             | **100** | **62** | **High**   | **Well-tested core format hub; extraction requires careful preservation of store identity & prompt ordering.**                                                                                                     |
