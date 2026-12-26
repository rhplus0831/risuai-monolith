## `src/ts/characters.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Partial extraction`
- **Priority**: `P2`
- **Necessity**: **55 / 100** | **Risk**: **57 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                                          | Value                                                                                                                                                                       | Tag         |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Total lines                                     | 1,222                                                                                                                                                                       | `[M]`       |
| Code / Comment / Blank lines                    | 1,161 / 40 / 21                                                                                                                                                             | `[M]`       |
| File size (bytes)                               | 51,408                                                                                                                                                                      | `[M]`       |
| Estimated tokens (`bytes / 4`)                  | 12,852                                                                                                                                                                      | `[E]`       |
| Named functions / All callables                 | 30 / 67                                                                                                                                                                     | `[M]`       |
| Function lines (avg / p90 / max)                | 34.9 / 135 / 259                                                                                                                                                            | `[M]`       |
| Functions >50L / >100L / >200L                  | 4 / 3 / 1                                                                                                                                                                   | `[M]`       |
| Largest function                                | `exportChat` (`L327–585`, 259L)                                                                                                                                             | `[M]`       |
| Max cyclomatic (AST)                            | 57 (`exportChat`, `L327`); ~75 incl. inner helpers                                                                                                                          | `[M]`/`[E]` |
| Sum / Avg cyclomatic (AST)                      | 249 / 8.3                                                                                                                                                                   | `[M]`       |
| Max cognitive (AST)                             | 68 (`exportChat`)                                                                                                                                                           | `[M]`       |
| Max nesting depth                               | 5 (`importChat`, `L705–839`)                                                                                                                                                | `[M]`       |
| Imports (total / value / type-only)             | 42 / 41 / 1 _(external: `lodash/escapeRegExp`, `svelte/store`, `uuid`)_                                                                                                     | `[M]`       |
| Exports (value / type-only)                     | 21 / 2 (`ChatFileEnvelope`, `ChatFileEnvelopeImport`)                                                                                                                       | `[M]`       |
| Fan-out (internal total / value)                | **38 / 38** (0 type-only!)                                                                                                                                                  | `[M]`       |
| Fan-in prod (total / value)                     | 24 / 24                                                                                                                                                                     | `[M]`       |
| Fan-in test (dossier / verified colocated)      | 20 (dossier) / 3 direct `characters*.test.ts` + `translationExport.test.ts`                                                                                                 | `[M]`       |
| Module mutable bindings                         | 2 verified (`addingEmotion` writable store `L197`, `duplicatingCharacters` Set `L966`); dossier `moduleState` also included immutable `const Set` `htmlTextBreaks` (`L262`) | `[M]`       |
| Svelte runes                                    | 0                                                                                                                                                                           | `[M]`       |
| Async functions / `await` expressions           | 15 / 41                                                                                                                                                                     | `[M]`       |
| Duplicate 8-line windows                        | 0                                                                                                                                                                           | `[M]`       |
| Static value SCC / All-value SCC / Any-edge SCC | **53 files** / 106 files / 124 files                                                                                                                                        | `[M]`       |

> **Closure-inclusive complexity note**:
>
> - `duplicateCharacter` (`L973–1123`, 151L): dossier AST reports `cyc=16, cog=11, await=1` because the deep chat/message/bookmark/memo/OOC/`supaMemoryData`/`hypaV2Data`/`hypaV3Data` remapping runs inside `.map()` callbacks! Closure-inclusive branch scan is **`~61, await=2`** `[E]` — nearly **4×** higher than the AST score.
> - `exportChat` (`L327–585`, 259L): AST `cyc=57, cog=68, await=15` vs closure-inclusive `~75, await=16` `[E]` (inner `speaker`, `htmlChatParse`).
> - `importChat` (`L705–839`, 135L): AST `cyc=39, cog=56, nesting=5` vs `~43` `[E]`.

### 2. Responsibilities & Code Locations

| Responsibility                                                                      | Line Range(s)                      | Key Symbols                                                                                                                                                                                              | Approx. Lines | Tag         |
| ----------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------- |
| Character creation, selection, trash/permanent deletion, favorites & add dialog     | `L89–91`, `L897–964`, `L1125–1222` | `createNewCharacter`, `createBlankChar`, `toggleCharacterFavorite`, `restoreChar`, `removeChar`, `importCharacterAndSelect`, `addCharacter`, `changeChar`                                                | 169           | `[M]`/`[J]` |
| Character portrait & emotion image actions                                          | `L93–232`                          | `getCharImage`, `characterRecord`, `selectCharImg`, `dumpCharImage`, `changeCharImage`, `addingEmotion`, `addCharEmotion`, `rmCharEmotion`                                                               | 140           | `[M]`/`[J]` |
| HTML export persona masking & `.idat` import copy builder                           | `L240–324`                         | `maskInlineName`, `htmlTextBreaks`, `maskHtmlPersona`, `BLANK_HTML_NOTE`, `htmlImportCopy`                                                                                                               | 85            | `[M]`/`[J]` |
| Chat file export & import (`JSON` v1/v2, `TXT`, `HTML` file/embed, Tavern `.jsonl`) | `L234–237`, `L327–895`             | `confirmExportChatMemos`, `exportChat`, `normalizeImportedChatMemos`, `addChats`, `ChatFileEnvelope`, `ChatFileEnvelopeImport`, `importChatEnvelope`, `importChat`, `exportAllChats`, `formatTavernChat` | 573           | `[M]`/`[J]` |
| Deep character + active unpinned chat + memory ID remapping duplication             | `L966–1123`                        | `duplicatingCharacters`, `duplicateCharacter`                                                                                                                                                            | 158           | `[M]`/`[J]` |

### 3. Internal Call Structure & External Dependencies

- **Internal clusters** `[M]`:
  - **Chat I/O cluster (`L234–895`, 661L — 54% of the file!)**: `exportChat` -> `characterRecord`, `confirmExportChatMemos`, `maskHtmlPersona` -> `maskInlineName`, `htmlImportCopy`. `importChat` -> `importChatEnvelope` -> `addChats`, `formatTavernChat`. `exportAllChats` -> `confirmExportChatMemos`.
  - **Media/emotion cluster (`L93–232`)**: `selectCharImg` -> `characterRecord`, `dumpCharImage`; `changeCharImage` -> `characterRecord`, `dumpCharImage`; `addCharEmotion`/`rmCharEmotion` -> `characterRecord`.
  - **Lifecycle cluster (`L89–91`, `L897–964`, `L1125–1222`)**: `addCharacter` -> `createNewCharacter` (`createBlankChar`), `importCharacterAndSelect`, `changeChar`. `toggleCharacterFavorite`, `restoreChar`, `removeChar`.
  - **Duplication cluster (`L966–1123`)**: Completely standalone (`duplicateCharacter` doesn't call any other function in `characters.ts`!).
- **Key fan-in prod callers (24 total)** `[M]`:
  - UI (20 components): `Chats.svelte`, `DefaultChatScreen.svelte`, `MobileCharacters.svelte`, `BookmarkList.svelte`, `CharacterActions.svelte`, `CharacterContextMenu.svelte`, `CharacterVersionMergeDialog.svelte`, `ChatList.svelte`, `GridCatalog.svelte`, `PlaygroundImageGen.svelte`, `PlaygroundMenu.svelte`, `ImageGenerationSettings.svelte`, `PersonaSettings.svelte`, `CharConfig.svelte`, `OpenChatHeader.svelte`, `Sidebar.svelte`, `SideChatList.svelte`, `LazyCharImage.svelte`, `MainMenu.svelte`, `RefusedDataBanner.svelte`.
  - TS core (4 modules): `characterCards.ts`, `checkpoints/chatHistory.svelte.ts`, `interchangeability.ts`, `util.ts`.
- **Key fan-out (38 internal, ALL 38 value imports!)** `[M]`:
  - Shared (9): `characters`, `chatMemos`, `greetings`, `ids`, `legacyHypa`, `presets`, `rerollCandidates`, `structuredMemory`, `valueKinds`.
  - Client core (29): `selection.svelte`, `archivedGroup`, `settingsViews.svelte`, `database.svelte`, `alert`, `lang`, `util`, `media`, `stores.svelte`, `characterStore.svelte`, `characterVersions.svelte`, `globalApi.svelte`, `parser.svelte`, `remoteMediaTrust.svelte`, `safeHtml`, `transformClient`, `translator`, `storedTranslation.svelte`, `chatStore.svelte`, `chatBinding.svelte`, `chatTranslation.svelte`, `chatToggles.svelte`, `chatEdits`, `resourceSync.svelte`, `chatMemoryInherit.svelte`, `structuredMemory.svelte`, `characterCards`, `assetQueue`, `pngChunk`.
  - External (3): `lodash/escapeRegExp`, `svelte/store`, `uuid`.
- **SCC membership** `[M]`:
  - **In the 53-file client static value SCC** (`inValueStaticSCC: [53]`), mutually importing `characterCards.ts` and `util.ts`, and pulling in `globalApi.svelte.ts`, `translator.ts`, `parser.svelte.ts`, `structuredMemory.svelte.ts`, `chatStore.svelte.ts`, `resourceSync.svelte.ts`, etc. Every UI component that only imports `getCharImage` or `toggleCharacterFavorite` transitively loads the entire chat export/import/translation/PNG-parsing graph.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable bindings (2 total)** `[M]`:
  - `addingEmotion` (`writable(false)`, `L197`).
  - `duplicatingCharacters` (`new Set<string>()`, `L966`, in-flight re-entrancy guard).
  - _(False-positive check: dossier `moduleState` also listed `htmlTextBreaks` at `L262`, which is a constant immutable `Set` of HTML block tag names.)_
- **Side effects** `[M]`:
  - DOM/Clipboard: `document.createElement("template")` (`L271`, `template.innerHTML = html`), `DOMParser` (`L818`), `navigator.clipboard.write([new ClipboardItem(...)])` (`L543–548`).
  - File/Image I/O: `selectSingleFile`, `selectMultipleFileHandles`, `savePickedFiles`, `saveImage`, `downloadFile`, `withoutCardText`, `PngChunk.readGenerator`.
  - Store mutations: `character` records (`image`, `ccAssets`, `emotionImages`, `extentions.pngExif`, `chatFolders`), `settings.ui.characterFavorites`, `OpenRealmStore`, `addPreparedCharacter`, `createChat`, `selectCharacter`, `trashCharacter`, `restoreCharacter`, `deleteCharacterForever`.
  - Alerts & translation: `alertAddCharacter`, `alertConfirm`, `alertError`, `alertNormal`, `alertSelect`, `alertWait`, `translateHTML`, `Buffer.from(...)` (polyfilled Node Buffer in browser at `L441`, `L511`, `L560`, `L723`, `L760`, `L818`, `L869`).
  - _(Note: `unsafeHtml: 2` in dossier reflects `template.innerHTML` inside `maskHtmlPersona`, which operates on already-sanitized `parseMarkdownSafe` output and passes through `sanitizeExportHtml(..., mediaGate(chaId))` at `L419`.)_

### 5. Async Processing, Execution Order & Data Consistency

- **Capture-before-await discipline** `[M]`:
  - `exportChat` (`L329–386`) captures `owner = chatOwnerToken(chaId)` before format/translation/anonymization dialogs, pins `ref`, retries up to 2 attempts reading `ensureFullChatLoaded` -> `readStructuredMemoryFile` (memory first so records never outrun transcript) -> checking `chatWindow` completeness, and resolves `resolveEffectiveCharacterOrAlert(ref)` for TXT/HTML modes so a missing version snapshot blocks export.
  - `duplicateCharacter` (`L973–1123`) guards re-entrancy via `duplicatingCharacters`, pins all active chats before `Promise.all` full loads, snapshots each immediately on settle, rechecks `owner`/`trashTime`/archived/active membership before committing one `addPreparedCharacter`, drops `versions` and pinned chats (notifying `duplicateLeftOut`), remaps all message IDs across bookmarks/memos/OOC/`supaMemoryData`/`hypaV2Data`/`hypaV3Data`, deletes sealed `hypaV3Data` & receipts/checkpoints, and releases pins in `finally`.
  - `removeChar` (`L1130–1163`) captures `captureCharacterTrash(chaId)` (epoch, revision, `trashTime`) _before_ two permanent-delete confirmations so concurrent edits/restores invalidate the delete.
  - `addChats` (`L604–639`) runs `normalizeImportedChatMemos` + `validateChatInput` on every chat _before_ writing any chat, wraps writes in `beginMutationScope()`, and runs `restoreChatMemory` in `finally`.
  - `selectCharImg` (`L125–166`) and `addCharEmotion` (`L203–225`) re-resolve `characterRecord(chaId)` after async saves and replace `ccAssets`/`emotionImages` immutably.
- **Concrete bugs spotted during line-by-line verification** `[M]`:
  1. **`src/ts/characters.ts:736` (Tavern `.jsonl` import comma-operator bug)**: `if ((presedLine.name && presedLine.is_user, presedLine.mes))` — the comma operator evaluates and _discards_ `presedLine.name && presedLine.is_user`, checking only `presedLine.mes`!
  2. **`src/ts/characters.ts:209` (`.gif` extension not stripped)**: `addCharEmotion` accepts `["png", "webp", "gif"]` (`L203`) but names entries via `f.name.replace(".png", "").replace(".webp", "")`, leaving `.gif` attached to emotion names!
  3. **`src/ts/characters.ts:191` (unchecked index)**: `changeCharImage` reads `char.ccAssets[changeIndex].uri` without guarding `char.ccAssets` or bounds.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git metrics** `[M]`:
  - 30d: **34 commits**, `+637 / -391` (`net30d=+246`, `churn30d=1,028`).
  - 90d: **69 commits**, `+1,146 / -874` (`net90d=+272`, `churn90d=2,020`).
  - 100c: **1 commit**, `+5 / -2` (`net100c=+3`, `churn100c=7`). Last commit: `5bbc5e359` (`2026-12-25T23:57:26+09:00`).
  - Distinct co-changed files (90d): **507** _(highest in this 5-file batch!)_.
- **Top co-changed files (90d)** `[M]`:
  1. `src/lang/en.ts` (25)
  2. `src/lang/ko.ts` (21)
  3. `docs/structure/characters-modules.md` (21)
  4. `src/ts/charactersImportChat.test.ts` (20)
  5. `src/ts/charactersCapture.test.ts` (15)
  6. `src/ts/storage/chatStore.svelte.ts` (12)
  7. `src/ts/characterCards.ts` (11)
  8. `src/lib/ChatScreens/Chat.svelte` (9)
  9. `docs/structure/persistence.md` (9)
  10. `shared/database.ts` (8)
  11. `src/lib/SideBars/CharConfig.svelte` (8)
  12. `server/src/data/upstream/exportDatabase.ts` (7)
- **Hotspot insight** `[J]`: **34 commits in 30 days** and **507 co-changed files** make this the fastest-moving file in the 30d window — mostly driven by chat export hardening (`a637c6806`, `97ef85678`, `f8dc5d775`, `e6e46cdd4`), portrait/PNG text stripping (`ba05f579b`, `d7b6cdce1`, `7ba2b09a3`), and trash/cleanup (`5bbc5e359`, `842b4eff6`). Separating chat I/O (`573L`) and `duplicateCharacter` (`158L`) cuts collision rate sharply.

### 7. Duplication, Dead Code & Over-Abstraction

- **Dossier anomalies verified** `[M]`:
  - `internalDuplicates8Line`: **0** repeated windows (verified).
  - `unreferencedPrivateTopLevel`: **[]** (verified).
- **Duplicate import** `[M]`: `L20` has `import { v4 as uuidv4, v4 } from "uuid";` — imports the exact same function twice under two names (`uuidv4` and `v4`).
- **Minor repeated pattern** `[M]`: Filename sanitization regex `/[<>:"/\\|?*\.\,]/g` is inline in `exportChat` (`L454`, `L510`, `L559`) and `exportAllChats` (`L878`) instead of reusing `fileNamePart` (documented in `docs/structure/global-api.md:49`).
- **No dead functions**; all 21 value exports map to live UI/TS features.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage**: Not measured (no coverage run in scope).
- **Direct test suites verified** `[M]`:
  - `src/ts/charactersImportChat.test.ts`: 1,643L, 33 cases.
  - `src/ts/characters.test.ts`: 1,004L, 15 cases (`removeChar`, `restoreChar`, `changeCharImage`, `dumpCharImage`, `rmCharEmotion`, `addCharEmotion`, `duplicateCharacter`, `toggleCharacterFavorite`).
  - `src/ts/charactersCapture.test.ts`: 765L, 15 cases (`changeChar`, `exportChat`, `exportAllChats`, `addCharacter`, `addCharEmotion` post-await capture).
  - `src/ts/translator/translationExport.test.ts`: 365L, 1 case (translated chat export).
  - Total direct suites: **3,777L, 64 test cases** `[M]` (dossier reports 20 importing test files / 291 cases incl. UI suites).
- **Indirect / consumer suites verified** `[M]`: `chatLazyLoading.test.ts` (29), `CharConfig.emotions.test.ts` (34), `characterNormalization.test.ts` (20), `Chats.rows.svelte.test.ts` (22), `characterCardsPngImport.test.ts` (13), `selection.test.ts` (15), `PinnedChatsRail.status.test.ts` (12), `GridCatalog.test.ts` (8), `Sidebar.test.ts` (8), `MobileCharacters.test.ts` (7), `CharacterVersionMergeDialog.test.ts` (5), `OpenChatHeader.test.ts` (6), `MainMenu.more.test.ts` (4), plus 10 e2e specs (`readersCharacters`, `recordsCharacters`, `personaBinding`, `chatBinding`, `cardMedia`, etc.).
- **Concrete untested edge cases proven by verified bugs** `[M]`:
  - Tavern `.jsonl` import `presedLine` condition (`L736` comma-operator bug).
  - `addCharEmotion` with a `.gif` file (`L209`).
  - `changeCharImage` with invalid index / missing `ccAssets` (`L191`).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. tokens**: ~12,852 `[E]` (1,222L). Lowest token footprint of the 5 files (fits easily in two reads), with one single owning guide. Cost comes primarily from `exportChat` (259L), `duplicateCharacter` (151L), and `importChat` (135L) sitting beside tiny catalog/image helpers, plus `confirmExportChatMemos` (`L234`) placed right after `rmCharEmotion` and `createBlankChar` (`L897`) separated from `createNewCharacter` (`L89`).
- **Owning guide checked via `node util/docsRead.mjs`** `[M]`:
  - `docs/structure/characters-modules.md` (`Characters`, `Character trash`, `Character duplicate`, `Chat exports`, `State`, `Invariants`, `Tests`, `Gotchas`): Very accurate! Verified `removeChar` `captureCharacterTrash` & favorite removal only on permanent delete (`L1135–1158`), `duplicateCharacter` unpinned active chats & sealed HypaV3 drop (`L973–1123`), `exportChat` retry/anonymization/`mediaGate`/`BLANK_HTML_NOTE` (`L301–585`), and `exportAllChats` `readChatsDetached` (`L849`).
- **Minor guide note** `[J]`: `characters-modules.md:29–34` lists exports accurately; extracting chat export/import and `duplicateCharacter` will align the file layout directly with its existing `Flows` subsections (`Character duplicate`, `Chat exports`).

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction`. At 1,222L this file is not bloated for its size alone, **but** it has the highest 30d commit churn (`34c`) and widest co-change footprint (`507` files) in the batch, 38 value imports (0 type-only), and 54% of its lines (`661L`) are chat file export/import/masking — unrelated to character catalog CRUD, portraits, or emotions! Splitting out chat files and character duplication cuts churn collisions and isolates the 38-dep surface.
- **Extractable Units**:
  1. `src/ts/chatFiles.ts` _(661L -> ~620L, over half of `characters.ts`!)_: Move `confirmExportChatMemos`, `maskInlineName`, `htmlTextBreaks`, `maskHtmlPersona`, `BLANK_HTML_NOTE`, `htmlImportCopy`, `exportChat`, `normalizeImportedChatMemos`, `addChats`, `ChatFileEnvelope`, `ChatFileEnvelopeImport`, `importChatEnvelope`, `importChat`, `exportAllChats`, `formatTavernChat` (`L234–895`). (Eliminates `lodash/escapeRegExp`, `safeHtml`, `remoteMediaTrust`, `translator`, `storedTranslation`, `transformClient`, `chatBinding`, `chatTranslation`, `chatToggles`, `chatEdits`, `chatMemoryInherit`, `structuredMemory`, `legacyHypa`, `chatMemos`, `greetings` imports from `characters.ts`!)
  2. `src/ts/characterDuplicate.ts` _(~165L)_: Move `duplicatingCharacters` and `duplicateCharacter` (`L966–1123`), decomposing the inline message-reference remapping (`bookmarks`, `bookmarkNames`, `memos`, `oocSegment`, `oocLog`, `lastMemory`, `supaMemoryData`, `hypaV2Data`, `hypaV3Data`) into a pure `remapDuplicatedChat(chat, sourceChaId, nextChaId)` helper (drops closure-inclusive complexity from ~61 `[E]` to readable linear steps).
  3. `src/ts/characterMedia.ts` _(optional step 3, ~140L)_: Move `getCharImage`, `selectCharImg`, `dumpCharImage`, `changeCharImage`, `addingEmotion`, `addCharEmotion`, `rmCharEmotion` (`L93–232`) — removes `pngChunk`, `assetQueue`, `media`, `AppendableBuffer` from `characters.ts`.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `createNewCharacter`, `createBlankChar`, `toggleCharacterFavorite`, `restoreChar`, `removeChar`, `importCharacterAndSelect`, `addCharacter`, `changeChar`, and `characterRecord` together in `characters.ts`: cohesive character lifecycle actions backed by `characterStore.svelte.ts` and `selection.svelte.ts`.
  - Keep `addChats` validation-before-write + `beginMutationScope()` + `restoreChatMemory` together in `chatFiles.ts` so partial imports cannot bypass validation.
  - Keep `exportChat`'s pin + 2-attempt `ensureFullChatLoaded` + `readStructuredMemoryFile` loop atomic inside `exportChat`.
- **Proposed File & Directory Structure**:
  ```text
  src/ts/
    characters.ts          (~200L character CRUD/lifecycle/selection + facade re-exports)
    chatFiles.ts           (~620L exportChat, exportAllChats, importChat, importChatEnvelope, maskHtmlPersona, htmlImportCopy)
    characterDuplicate.ts  (~170L duplicateCharacter + pure remapDuplicatedChat)
    characterMedia.ts      (~145L optional: portrait & emotion asset actions)
  ```
- **Dependencies Before vs After**:
  - Before: `characters.ts` imports 38 internal value modules (0 type-only) inside the 53-file static SCC; `GridCatalog.svelte`, `MobileCharacters.svelte`, `LazyCharImage.svelte` pull in `translator.ts`, `safeHtml.ts`, `structuredMemory.svelte.ts`, and `pngChunk.ts` transitively.
  - After: `characters.ts` imports only ~12 modules for lifecycle/selection (plus re-exports for compatibility); `chatFiles.ts` holds translation/HTML/memory-file deps; `characterDuplicate.ts` holds `rerollCandidates`/`structuredMemory`/`chatMemoryInherit`.
- **Circular Dependency Prevention Strategy**:
  - Extract `remapDuplicatedChat` as a pure leaf helper (depends only on `shared/*` and `uuid`).
  - Neither `chatFiles.ts` nor `characterDuplicate.ts` imports `characters.ts` — both use `characterStore.svelte.ts` directly (and `chatFiles.ts` takes `findCharacter` / `updateCharacter` from `characterStore.svelte.ts`).
  - Deduplicate `import { v4 as uuidv4, v4 } from "uuid"` -> `import { v4 as uuidv4 } from "uuid"`.
- **Preserving Existing Public APIs**:
  - Re-export all 21 values + 2 types (`ChatFileEnvelope`, `ChatFileEnvelopeImport`) from `src/ts/characters.ts` so all 24 prod callers and `createCharacterCatalogMock` continue working unchanged.
- **Phased Extraction Sequence**:
  1. _(Bug-fix PR, separate from refactor)_ Verify with owner & add regression tests before fixing `L736` comma-operator condition, `L209` `.gif` stripping, and `L191` bounds guard. Also remove duplicate `v4` import (`L20`) and consider reusing `fileNamePart` (`util.ts`) for export filenames.
  2. Extract `src/ts/characterDuplicate.ts` (completely self-contained, 0 callers inside `characters.ts`) and split pure `remapDuplicatedChat`. Re-export `duplicateCharacter` from `characters.ts`.
  3. Extract `src/ts/chatFiles.ts` (`L234–895`). Re-export all chat file symbols from `characters.ts`.
  4. _(Optional)_ Extract `src/ts/characterMedia.ts` (`L93–232`).
  5. Update `docs/structure/characters-modules.md` (`Files`, `Flows`, `Tests`).
- **Tests to Reinforce Beforehand**:
  - Unit tests in `charactersImportChat.test.ts` for Tavern `.jsonl` malformed lines (missing `name` or `is_user`).
  - Unit test in `characters.test.ts` for `addCharEmotion` with a `.gif` file and `changeCharImage` with out-of-range index.
  - Pure unit tests for `remapDuplicatedChat` covering legacy `hypa:` JSON, malformed `hypa:` JSON (left untouched), sealed `hypaV3Data` drop, and `oocSegment`/`oocLog` anchor remapping.
- **Phase-by-Phase Verification Methods**:
  - Per phase: `pnpm check:changed`, `pnpm --silent test:agent src/ts/characters src/ts/translator/translationExport.test.ts src/ts/storage/tests/characterNormalization.test.ts src/ts/storage/tests/chatLazyLoading.test.ts`, `pnpm --silent test:agent --changed`.
  - Final: `pnpm --silent test:agent --e2e e2e/readersCharacters.spec.ts e2e/recordsCharacters.spec.ts e2e/cardMedia.spec.ts`, `pnpm check:tests`, `pnpm check:docs`, and `rg` export audit (`STRUCTURE.md` V4).
- **Anticipated Side Effects & Rollback Procedures**:
  - **Mocking hazard**: `src/ts/tests/characterCatalogMock.ts` stubs `characters.ts`; keeping re-exports preserves all UI component tests immediately. Watch `charactersCapture.test.ts` and `charactersImportChat.test.ts` if they mock internal siblings (`./characterCards`, `./translator/translator`) — module mocks still intercept imports inside `chatFiles.ts`.
  - Rollback: Revert any extraction commit independently; zero persisted format changes.
- **Tradeoffs / Drawbacks of Separation**:
  - Adds 2–3 sibling files under `src/ts/` (`chatFiles.ts`, `characterDuplicate.ts`, optionally `characterMedia.ts`).
  - Because `characters.ts` already starts at only 1,222L, over-splitting `characterMedia.ts` is optional; the highest ROI comes from `chatFiles.ts` + `characterDuplicate.ts`.
- **Expected Agent Efficiency Gains** `[E]`:
  - Editing chat export/import/masking touches ~620L (~6.5k est. tokens) vs ~12.9k est. tokens (~50% reduction) with zero portrait/trash noise.
  - Editing `duplicateCharacter` touches ~170L (~1.8k est. tokens) vs ~12.9k est. tokens (~86% reduction).
  - Editing character CRUD/trash/selection touches ~200L (~2.2k est. tokens, ~83% reduction).

### 11. Scoring Breakdown

| Dimension     | Category                    | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                    |
| ------------- | --------------------------- | ------- | ------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity     | Responsibility entanglement | 25      | 17     | High       | 5 distinct concerns (`catalog CRUD/trash`, `images/emotions`, `HTML masking`, `chat export/import`, `deep duplicateCharacter`) `[M]`/`[J]`                  |
| Necessity     | Change frequency & growth   | 20      | 13     | High       | `commits30d=34` (High 30–49 band!), `commits90d=69`, `commits100c=1`, `net90d=+272` `[M]`                                                                   |
| Necessity     | Function complexity         | 15      | 8      | High       | `exportChat` 259L (`cyc=57, cog=68`, closure-incl. ~75); `duplicateCharacter` AST `cyc=16` vs closure-incl. ~61 `[E]`; `importChat` `nesting=5` `[M]`       |
| Necessity     | Dependencies & coupling     | 15      | 11     | High       | `fanOut=38` (all value, 0 type-only; 31–55 band), `fanInProd=24`, 53-file static value SCC, `cochangeDistinct90d=507` `[M]`                                 |
| Necessity     | Agent navigation cost       | 15      | 4      | High       | ~12.9k est. tokens `[E]`, fits in 2 reads, single accurate guide; mild scattering (`createBlankChar`, `confirmExportChatMemos`) `[M]`/`[J]`                 |
| Necessity     | File size                   | 10      | 2      | High       | 1,222L (1,000–1,499 band) `[M]`                                                                                                                             |
| **Necessity** | **Total**                   | **100** | **55** | **High**   | **Sum = 17+13+8+11+4+2**                                                                                                                                    |
| Risk          | Data consistency & loss     | 25      | 18     | High       | Permanent delete w/ epoch/`trashTime` fence, validated chat+memory import, deep ID/hypa/OOC remapping, anonymization export `[M]`/`[J]`                     |
| Risk          | Shared state & side effects | 20      | 8      | High       | Only 2 mutable bindings (`addingEmotion`, `duplicatingCharacters`), plus DOM/clipboard/file-picker/download/store mutations `[M]`                           |
| Risk          | Lack of tests               | 20      | 7      | High       | 64 direct cases in 4 suites + 17+ UI/integration suites & 10 e2e specs; 3 unguarded edge bugs spotted (`L736`, `L209`, `L191`) `[M]`                        |
| Risk          | Async & order dependencies  | 15      | 9      | High       | `chatOwnerToken` across dialogs, 2-attempt export load+memory ordering, pinned `Promise.all` snapshots, `captureCharacterTrash` before confirms `[M]`/`[J]` |
| Risk          | Impact on external APIs     | 10      | 6      | High       | `fanInProd=24`, v2 `ChatFileEnvelope`, Tavern `.jsonl` & HTML `.idat` export/import contracts `[M]`                                                         |
| Risk          | Circular dependency risk    | 10      | 9      | High       | Embedded in 53-file client static value SCC (`characterCards.ts` & `util.ts` mutual edges) `[M]`                                                            |
| **Risk**      | **Total**                   | **100** | **57** | **High**   | **Sum = 18+8+7+9+6+9**                                                                                                                                      |
