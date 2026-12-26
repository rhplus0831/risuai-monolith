## `src/lib/SideBars/CharConfig.svelte`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P3`
- **Necessity**: **52 / 100** | **Risk**: **50 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                                      | Value                                                                          | Tag         | Source / Note                                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------ | ----------- | -------------------------------------------------------------------------------------------------------------- |
| Total lines                                 | `2,207`                                                                        | `[M]`       | `wc -l` and dossier (`744` script / `1,453` markup / `10` style)                                               |
| Code / Comment / Blank lines                | `707` / `29` / `7`                                                             | `[M]`       | Dossier script-level counts                                                                                    |
| Bytes / Est. tokens (`bytes/4`)             | `106,516` B / `~26,629` tok                                                    | `[M]`/`[E]` | Dossier `estTokensChars4`                                                                                      |
| Named / All callables                       | `30` / `72`                                                                    | `[M]`       | Dossier                                                                                                        |
| Max function                                | `activateVersion` (`64L`, L255–318)                                            | `[M]`       | Note: AST reports `cyc=1` because branching lives inside the async callback passed to `runVersionAction`!      |
| Avg / P90 fn lines; `>50` / `>100` / `>200` | `12.2` / `36`; `1` / `0` / `0`                                                 | `[M]`       | Dossier                                                                                                        |
| Max cyclomatic                              | `14` (`setGreetingRowKeys`, L629)                                              | `[M]`       | Sum `87`, avg `2.9` (top-level AST only; inner async callbacks in `activateVersion` add ~10–12 branches `[J]`) |
| Max cognitive                               | `17` (`setGreetingRowKeys`, L629)                                              | `[M]`       | Dossier                                                                                                        |
| Max nesting                                 | `2`                                                                            | `[M]`       | Dossier                                                                                                        |
| Imports (value / type)                      | `55` (`54` / `1`)                                                              | `[M]`       | Dossier (`fanOut`: `50` internal [`49` value] + `@lucide/svelte`, `svelte`, `svelte/reactivity`)               |
| Exports (value / type)                      | `0` / `0`                                                                      | `[M]`       | Dossier (no props either — reads global stores)                                                                |
| Fan-in (prod / test)                        | `1` / `5`                                                                      | `[M]`       | Prod: dynamic import from `Sidebar.svelte`; `5` direct `CharConfig.*.test.ts` suites                           |
| Module mutable / Rune bindings              | `15` / `33`                                                                    | `[M]`       | `33` entries in dossier `moduleState`                                                                          |
| Async functions / `await` count             | `7` / `12`                                                                     | `[M]`       | Plus `{#await}` blocks in markup for icons & TTS voice lists                                                   |
| Svelte blocks (`#if` / `#each` / `{@html}`) | `68` / `16` / `0`                                                              | `[M]`       | Clean `{#if shownTab === ...}` tab isolation                                                                   |
| Duplicate 8-line windows                    | `8`                                                                            | `[M]`       | Dossier `internalDuplicates8Line` (GPT-SoVITS language option list, etc.)                                      |
| Side-effect indicators                      | `1` fetch, `2` DOM, `23` fs, `4` console, `5` try/catch, `0` timers/unsafeHtml | `[M]`       | Dossier `sideEffectIndicators`                                                                                 |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                                      | Line Range(s)                                    | Key Symbols / Elements                                                                                                                                                                                                                                                                  | Approx. Lines | Tag   |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Tab shell, private-card `licensed` gate, pinned-version notice                                                      | L133–138, L163–181, L347–349, L473–476, L746–818 | `currentCharacter`, `currentChat`, `chatContext`, `openChatPin`, `licensed`, `shownTab`, `iconButtonSize`, tab bar (`0,1,3,5,4,2,6`)                                                                                                                                                    | ~115          | `[M]` |
| Tab 0 — Core profile, token counts, notification text, remoteMedia allowlist, chat note & toggles                   | L350–376, L478–492, L819–886                     | `tokens`, `tokenField`, `descriptionTokens`, `firstMessageTokens`, `localNoteTokens`, `remoteMedia` removal, `<Toggles>`                                                                                                                                                                | ~110          | `[M]` |
| Tab 1 — Display: icons (`viewSubMenu=0`), emotions/imggen (`1`), additionalAssets search/paging/upload/rename (`2`) | L378–472, L887–1363                              | `assetQuery`, `shownAssets`, `renamedList`, `matchedAssets`, `guardNameFocus`, `renameAsset`, `renameEmotion`, `shownEmotions`, `savePickedFiles` upload handler                                                                                                                        | ~570          | `[M]` |
| Tab 3 — Lorebook host                                                                                               | L1364–1366                                       | `<LoreBook />`                                                                                                                                                                                                                                                                          | ~3            | `[M]` |
| Tab 4 — Scripts: `backgroundHTML`, regex import/export, triggers                                                    | L1367–1420                                       | `<RegexList>`, `exportRegex`, `importRegex` recheck, `<TriggerList lowLevelAble={currentCharacter.lowLevelAccess}>`                                                                                                                                                                     | ~54           | `[M]` |
| Tab 6 — Share / Export / Merge / Remove / Character version history                                                 | L183–345, L1421–1489, L2189–2196                 | `versionRows`, `versionChatCounts`, `busyVersions`, `mergeSourceId`, `versionOwner`, `runVersionAction`, `orphanedChatsText`, `cloneVersion`, `activateVersion`, `deleteVersion`, `<CharacterVersionMergeDialog>`                                                                       | ~240          | `[M]` |
| **Tab 5 — TTS configuration (9 providers + credential binding + FishSpeech fetch)**                                 | L139–161, L494–587, L1490–1899                   | `setVoicevoxScale`, `resetNonFiniteVoicevoxScale`, `ttsTextLine`, `fishSpeechModels`, `ttsCredentials`, `boundTtsCredential`, `getFishSpeechModels`, 9 `ttsMode` branches (`webspeech`, `elevenlab`, `VOICEVOX`, `novelai`, `openai`, `huggingface`, `vits`, `gptsovits`, `fishspeech`) | **525**       | `[M]` |
| Tab 2 — Advanced settings, Bias table, Alternate Greetings cascade, flags, module apply/convert                     | L589–743, L1900–2187                             | `biasRowKeys`, `biasOfRow`, `setBias`, `greetingRowKeys`, `setGreetingRowKeys`, `noticedGreetingUses`, `noticeGreetingUses`, `setAlternateGreeting`, `moveAlternateGreeting`, `removeAlternateGreeting`, `lowLevelAccess` checkbox, `applyModule`, `convertCharacterToModule`           | ~440          | `[M]` |

`[J]` Notice the visual tab order in markup is scrambled (`shownTab`: `0, 1, 3, 4, 6, 5, 2`), and Tab 1 + Tab 5 + Tab 2 + Versions make up ~80% of the file despite being almost completely disjoint sub-panels.

### 3. Internal Call Structure & External Dependencies

- **Internal call clusters** (`[M]`, dossier `internalCallGraphTopLevel`):
  - Only `activateVersion` → `versionOwner`, `runVersionAction`, `orphanedChatsText` and `deleteVersion` → `versionOwner`, `runVersionAction` appear at top level. Within `<script>`, `renameAsset`/`setAssetQuery`/`clearRenameHold`, `biasOfRow`/`setBias`, and `moveAlternateGreeting`/`removeAlternateGreeting` → `setGreetingRowKeys` → `noticeGreetingUses` form clean, disjoint per-tab clusters with **zero cross-tab coupling**!
- **External fan-out (`50` internal modules: `49` value, `1` type-only; `55` import statements)** (`[M]`):
  - `shared/`: `characters.ts`, `characterVersions.ts` (type), `chatMemory.ts`, `greetings.ts`, `llm/credentialSlots.ts`, `structuredMemory.ts`.
  - Sibling UI (`src/lib/`): `CharacterVersionMergeDialog`, `Help`, `LoreBookSetting`, `RegexList`, `TriggerList`, `Toggles`, plus 10 `UI/GUI/*` controls.
  - `src/ts/`: `characterStore.svelte`, `characterVersions.svelte`, `chatStore.svelte`, `collectionStore.svelte`, `database.svelte`, `records.svelte`, `settingsViews.svelte`, `stores.svelte`, `chatEdits`, `auxSecrets`, `assetQueue`, `assetList`, `characterCards`, `characters`, `globalApi.svelte`, `interchangeability`, `network/auxFetch`, `process/inlayScreen`, `process/modules`, `process/regexFiles`, `process/transformers`, `process/tts`, `setting/translationSettingsData`, `tokenCountField`, `tokenizer`, `alert`, `util`, `lang`.
  - External packages: `@lucide/svelte`, `svelte`, `svelte/reactivity` (`SvelteSet`).
- **Fan-in** (`[M]`): `1` prod caller (`src/lib/SideBars/Sidebar.svelte`, dynamic import) + `5` direct test suites.
- **SCC / Circular dependency status**: Acyclic (`inValueStaticSCC: []`, `inValueAllSCC: []`, `inAnyEdgeSCC: []`) (`[M]`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Head-record ownership (`U5`/`D1`)** (`[M]`): Intentionally edits the **head** character (`selectedCharacter()`, L133–136) even when the open chat is pinned to a snapshot; `openChatPin` (L169–181) renders a status banner above the tabs.
- **Side-effecting `$effect.pre` initializers** (`[M]`): Lines L494–563 lazily mutate `currentCharacter.naittsConfig`, `gptSoVitsConfig`, `fishSpeechConfig`, and `oaiTTSConfig` to default objects during pre-render whenever `ttsMode` switches to those providers.
- **Token counting lifecycle** (`[M]`): `descriptionTokens`, `firstMessageTokens`, and `localNoteTokens` (L357–376, L478–492) update only while `shownTab === 0` (matching `ui-theming.md#editor-token-counts`) and dispose on `onDestroy`.
- **Cross-record cascade** (`[M]`): `setGreetingRowKeys` (L629–664) synchronously mutates `fmIndex` on active chats following the head (`chatFollowsHead`) via `setChatMeta` (catching per-chat generation refusals) AND rewrites greeting numbers in `currentCharacter.globalLore[*].content` via `renumberGreetingLines`.
- **Rename-focus preservation** (`[M]`): `renamedList` / `previousMatches` / `renamedEmotionList` + `guardNameFocus` action (L392–460) distinguish local tuple renames from external list replacements so typing focus stays on the renamed row.
- **Network / secrets / security (`S2`, `P2`)** (`[M]`):
  - `S2`: Exposes the `lowLevelAccess` checkbox (L2131) and passes `lowLevelAble={currentCharacter.lowLevelAccess}` to `TriggerList` (L1416).
  - `P2`: OpenAI-compatible TTS binds write-only `credentialId` from `CHARACTER_TTS_CREDENTIAL_TYPES` (L548–554, L1670–1696) without ever reading secret values. `getFishSpeechModels` (L565–587) uses `auxFetchJson("fishspeech-models", ...)` when `auxSecretSet("fishSpeechKey")` is true, else `globalFetch`.
- **Non-reactive viewport check & subtle bugs** (`[M]`):
  - `iconButtonSize = window.innerWidth > 360 ? 24 : 20` (L349) is read once at mount (never reacts to resize).
  - **Unguarded `JSON.parse(currentCharacter.voicevoxConfig.speaker)`** at L1560 in markup — malformed stored JSON crashes the TTS tab!
  - **CSS class typos**: `class="p2 flex-1 ..."` at L904 (should be `p-2`) and `class="text=neutral-200"` at L1558 (should be `text-textcolor` per `U1`).
  - **Hardcoded English copy (`U2` drift)**: `"Character Name"` (L821), `"No Assets"` (L1260), `"Unnamed VitsModel"` (L1720), ElevenLabs/VOICEVOX/GPT-SoVITS setup text (L1532, L1613–1615, L1752), and `"Reference Audio Path (e.g. C:/Users/user/...)"`.

### 5. Async Processing, Execution Order & Data Consistency

- **Version actions (`cloneVersion`, `activateVersion`, `deleteVersion`, L217–345)** (`[M]`): Guarded by `busyVersions` (`SvelteSet` keyed by `${chaId}\u0000${versionId}`). `activateVersion` re-validates `versionOwner(chaId, versionId)` after every dialog (`alertSelect`, `alertInput`, and inside the `chatLoreOverrideOrphaned` `pruneToken` retry loop!).
- **Upload & import owner rechecks** (`[M]`):
  - Additional-asset upload (L1185–1237): rechecks `target()` by `chaId` after `selectMultipleFileHandles` and after `savePickedFiles`, appends immutably to latest list (note `characters-modules.md` documents no `onProgress` upload bar).
  - Regex import (L1401–1409): rechecks `findCharacter(chaId)` (`type === "character" && !trashTime`) after `importRegex([])` and appends via `updateCharacter`.
  - VITS model (L1726–1732) & GPT-SoVITS audio (L1763–1778): recheck `characterList().find(entry => entry?.chaId === chaId)` after awaits.
  - `removeAlternateGreeting` (L729–743): rechecks `chaId`, `index`, and exact greeting string equality after `alertConfirm`.
- **Template `{#await}` fetches** (`[M]`): `getElevenTTSVoices()`, `getVOICEVOXVoices()`, `getNovelAIVoices()`, `getFishSpeechModels()` run directly in markup `{#await}` blocks on tab render (note `getFishSpeechModels` at L1870 has `{:catch}`, `VOICEVOX` has empty `{:catch}`, while `elevenlab` L1534 and `novelai` L1623 have no `{:catch}` block!).

### 6. Git Change Frequency, Churn & Co-Changed Files

- `30d`: `27` commits, `+1,103 / -821` (net `+282`, churn `1,924`) `[M]`.
- `90d`: `59` commits, `+2,009 / -1,589` (net `+420`, churn `3,598`) `[M]`.
- `100c`: `0` commits `[M]`. Last commit: `a1eb1fa15` (`2026-12-25T11:33:30+09:00`).
- Distinct co-changed files in `90d`: `429` `[M]`.
- Top co-changes (`90d`, `[M]`): `src/lang/en.ts` (`18`), `docs/structure/characters-modules.md` (`16`), `CharConfig.emotions.test.ts` (`15`), `src/lang/ko.ts` (`14`), `docs/structure/ui-theming.md` (`12`), `src/ts/characters.ts` (`8`), `Chat.svelte` (`7`), `AssetInput.svelte` (`7`), `CharConfig.versions.test.ts` (`6`), `src/ts/process/tts.ts` (`6`), `DefaultChatScreen.svelte` (`6`), `docs/structure/memory.md` (`6`).
- `[J]` Co-changes reflect recent character-version, emotion/asset-paging, and TTS/VOICEVOX work — independent tabs edited in the same file.

### 7. Duplication, Dead Code & Over-Abstraction

- **Verified internal duplicates (`8` repeated 8-line windows)** (`[M]`):
  1. _GPT-SoVITS language option list (2×)_: `text_lang` (L1788–1800) and `prompt_lang` (L1817–1829) — matches dossier `[1789, 1818]`.
  2. _Asset/emotion rename helper pattern_: `renameAsset` (L433–445) and `renameEmotion` (L449–460) share identical tuple-copy + list-stamp logic.
  3. _Repeated `bind:value` + `onChange` VOICEVOX scale bindings (4×)_: L1570–1611 (`SPEED_SCALE`, `PITCH_SCALE`, `VOLUME_SCALE`, `INTONATION_SCALE`).
  4. _Tab-button active class pattern (7×)_: L766–816.
- **Duplicate import (minor cleanup)** (`[M]`): `../UI/GUI/CheckInput.svelte` is imported **twice** — as `Check` (L55) and as `CheckInput` (L94)!
- **Verified dead code**: `unreferencedPrivateTopLevel: []` in dossier (`[M]`). Note `tokens.charaNote` (L354) is initialized to `0` and never written or read anywhere in the file! (`tokenField` only accepts `"desc" | "firstMsg" | "localNote"`.)

### 8. Test Coverage & Regression Risks

- **Direct tests (`5` suites, `2,434L` dossier / `2,439L` split, `61` cases)** (`[M]`):
  - `CharConfig.emotions.test.ts`: `1,364L`, `34` cases (emotion/asset paging, rename focus, uploads).
  - `CharConfig.versions.test.ts`: `350L`, `11` cases (version notice, clone/activate/delete/merge).
  - `CharConfig.voicevox.test.ts`: `242L`, `6` cases.
  - `CharConfig.popupEditor.test.ts`: `244L`, `5` cases.
  - `CharConfig.scripts.test.ts`: `234L`, `5` cases (`importRegex` recheck).
- **Indirect / browser tests (verified via `rg`)** (`[M]`): `Sidebar.test.ts`, `LoreBudgetStopDialog.test.ts`, `e2e/stage5Features.spec.ts`, `e2e/chatLoreOverrides.spec.ts`, `e2e/auxiliarySecrets.spec.ts`, `e2e/recordsCharacters.spec.ts`, `e2e/readersCharacters.spec.ts`.
- **Runtime line/branch coverage**: Not measured (no coverage run in scope).
- **Notable untested areas** (`[M]`/`[J]`): Most TTS providers (`elevenlab`, `novelai`, `openai` credential dropdown, `huggingface`, `vits`, `gptsovits`, `fishspeech`), malformed `voicevoxConfig.speaker` JSON, `bias` table editing/keying, `remoteMedia` allowlist removal, icon remove mode (`viewSubMenu === 0`), and `convertCharacterToModule`.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost**: `~26,629` est. tokens `[E]` (`2,207L`). Clean `{#if shownTab === ...}` blocks make markup easy to scan, though out-of-order tab blocks (`0, 1, 3, 4, 6, 5, 2`) and 50 imports add mild overhead when tracing e.g. TTS or Versions across script (top) and markup (bottom).
- **Guide accuracy (`docs/structure/characters-modules.md` + `ui-theming.md#editor-token-counts`)** (`[M]`/`[J]`):
  - Accurate: Private-card `licensed` guards, `customNotificationMessage` placement, `importRegex([])` recheck, `convertCharacterToModule`, `ASSET_LIST_PAGE` paging, `no onProgress` upload caveat, and `ui-theming.md`'s claim that `CharConfig` updates token counts only while `shownTab === 0` all match the source.
  - Gaps: `characters-modules.md` (`Tests`) explicitly names only `CharConfig.scripts.test.ts` alongside the `src/lib/SideBars/CharConfig` prefix (omitting the 1,364L emotions suite, versions, popupEditor, and voicevox); TTS configuration (`525L`) is not cross-referenced to `docs/structure/media-aux.md` from `CharConfig`'s `Files` bullet.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction` (**P3** — opportunistic during future tab edits). The file has modest complexity (`maxCyc=14`), clean tab isolation, and no P0/P1 urgency, so a sweeping rewrite isn't warranted. Extracting its 3–4 heaviest self-contained tabs cleanly eliminates the `50`-import fan-out and keeps each tab's state/effects next to its markup.
- **Extractable Units**:
  1. `src/lib/SideBars/CharConfigTtsTab.svelte` — Move Tab 5 (`L139–161`, `L494–587`, `L1490–1899`, `~525L`), deduplicate the GPT-SoVITS language `<OptionInput>` list into a constant array, safely guard `JSON.parse(voicevoxConfig.speaker)`, and fix `text=neutral-200` (L1558).
  2. `src/lib/SideBars/CharConfigDisplayTab.svelte` — Move Tab 1 (`L378–472`, `L887–1363`, `~570L`) with `assetQuery`/`matchedAssets`/`guardNameFocus`/`renameAsset`/`renameEmotion` and `savePickedFiles` upload; fix `p2` typo (L904).
  3. `src/lib/SideBars/CharConfigVersions.svelte` — Move share/export/merge/remove/history (`L183–345`, `L1421–1489`, `~240L`) plus `CharacterVersionMergeDialog` mount (`mergeSourceId`).
  4. `src/lib/SideBars/CharConfigGreetings.svelte` (optional) — Move alternate greetings table + `setGreetingRowKeys` + `noticeGreetingUses` (`L608–743`, `L2062–2128`, `~200L`).
  5. Quick cleanups (separate PR): remove duplicate `Check`/`CheckInput` import (L55/L94) and unused `tokens.charaNote` field (L354).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `licensed === "private"` / `shownTab` gating and `openChatPin` notice in `CharConfig.svelte` so private cards never mount tabs `1–6` and head-edit notices stay visible on every tab.
  - Keep `headCharacter` (`selectedCharacter()`) resolution consistent (`U5`) across extracted tabs so edits never accidentally target a read-only pinned snapshot!
  - Keep Tab 0's `tokenField` updates gated by `shownTab === 0` (`ui-theming.md#editor-token-counts`).
- **Proposed File & Directory Structure** (matching `src/lib/SideBars/` sibling panel style like `ChatBindingPanel.svelte`, `ChatMemoryPanel.svelte`, `ChatNoteEditor.svelte`):
  ```text
  src/lib/SideBars/
  ├── CharConfig.svelte                 (~500–650L tab shell, Tab 0, Tab 3, Tab 4, Tab 2 non-greeting fields)
  ├── CharConfigDisplayTab.svelte       (~500L)
  ├── CharConfigTtsTab.svelte           (~430L)
  ├── CharConfigVersions.svelte         (~230L)
  ├── CharConfigGreetings.svelte        (~200L optional)
  └── (existing 5 CharConfig.*.test.ts suites stay green via CharConfig.svelte mount)
  ```
- **Dependencies Before vs After**:
  - Before: `Sidebar.svelte` → `CharConfig.svelte` (`50` internal imports).
  - After: `Sidebar.svelte` → `CharConfig.svelte` (`~22` imports) → `{CharConfigDisplayTab, CharConfigTtsTab, CharConfigVersions}` (each holding only its own `tts`, `auxSecrets`, `assetQueue`, `characterVersions` imports).
- **Circular Dependency Prevention Strategy**: Pass `currentCharacter` (head character) and `chaId` down as props; tabs never import `CharConfig.svelte`. Keep `shared/` imports as relative `.ts` with `import type` where type-only.
- **Preserving Existing Public APIs**: `CharConfig.svelte` has `0` exports and no props — `Sidebar.svelte` requires zero changes. Preserve all `data-char-config-*` attributes used by tests and e2e specs.
- **Phased Extraction Sequence** (opportunistic, 1 tab per PR when that area is next edited):
  1. Remove duplicate `CheckInput` import + unused `tokens.charaNote` + fix `p2`/`text=neutral-200` typos (separate tiny cleanup PR).
  2. Extract `CharConfigTtsTab.svelte` (+ `{:catch}` for ElevenLabs/NovelAI & safe `JSON.parse` for VOICEVOX speaker).
  3. Extract `CharConfigVersions.svelte`.
  4. Extract `CharConfigDisplayTab.svelte`.
  5. Optional: extract `CharConfigGreetings.svelte` when next touching `alternateGreetings`.
- **Tests to Reinforce Beforehand**:
  - Add a test case for malformed `voicevoxConfig.speaker` JSON before refactoring Tab 5.
  - Add minimal smoke tests for OpenAI credential selector binding and `bias` row editing if modifying those tabs.
- **Phase-by-Phase Verification Methods**: Per V1: `pnpm check:changed`, `pnpm --silent test:agent src/lib/SideBars/CharConfig`, `pnpm --silent test:agent --changed`, affected e2e specs (`e2e/recordsCharacters.spec.ts`, `e2e/readersCharacters.spec.ts`, `e2e/auxiliarySecrets.spec.ts`), `pnpm check:tests`, and `pnpm check:docs` after updating `docs/structure/characters-modules.md`.
- **Anticipated Side Effects & Rollback Procedures**: Beware reactive state resetting on tab switch (`assetQuery`, `shownAssets`, `shownEmotions`, `fishSpeechModels` — note `assetQuery`/`shownAssets`/`shownEmotions` already reset per character, and moving them inside `CharConfigDisplayTab.svelte` mounted under `{#if shownTab === 1}` will additionally reset paging when switching tabs unless lifted). Revert cleanly per PR with `git revert`.
- **Tradeoffs / Drawbacks of Separation**: Extra prop plumbing for `currentCharacter` and potential UX change if tab-local state (like `shownAssets` scroll/paging or `fishSpeechModels` cache) unmounts on tab switches unless kept in module/parent state.
- **Expected Agent Efficiency Gains** (`[E]`): Reduces `CharConfig.svelte` from `~26.6k` est. tokens to `~7–9k` est. tokens (`~65–72%` smaller) and slices each tab edit down to `3–8k` tokens with half as many imports per file.

### 11. Scoring Breakdown

| Dimension | Category                     | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                                                          |
| --------- | ---------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity | Responsibility entanglement  | 25      | **18** | High       | `[J]` 7 tabs across profile/tokens, assets/emotions, lorebook, scripts, 9 TTS providers (`525L`), versions/share (`240L`), and advanced/greetings (`440L`). Band 15–19.                           |
| Necessity | Change frequency & growth    | 20      | **10** | High       | `[M]` `30d=27`, `90d=59`, `100c=0`, `net30d=+282`, `net90d=+420`. Active band 8–11.                                                                                                               |
| Necessity | Function complexity          | 15      | **2**  | High       | `[M]` `maxCyc=14`, `maxCog=17` (`setGreetingRowKeys`), `fnOver100=0`, `maxNest=2` (caveat: `activateVersion` callback branching hidden from top-level AST). Band 0–2.                             |
| Necessity | Dependencies & coupling      | 15      | **11** | High       | `[M]` `fanOut=50` (31–55 Very high band 10–12), `fanInProd=1`, `cochange=429`, acyclic.                                                                                                           |
| Necessity | Agent navigation cost        | 15      | **7**  | High       | `[E]` `~26,629` est. tokens (25k–40k High band 7–9), scrambled tab order (`0,1,3,4,6,5,2`), 50 imports; clean `{#if shownTab}` boundaries keep it at bottom of band.                              |
| Necessity | File size                    | 10      | **4**  | High       | `[M]` `2,207` lines (`2,000–2,499: 4`).                                                                                                                                                           |
| **Total** | **Necessity**                | **100** | **52** | **High**   | `18+10+2+11+7+4 = 52`.                                                                                                                                                                            |
| Risk      | Data consistency & loss risk | 25      | **17** | High       | `[J]` Edits head character (even on pinned chats), cascades `fmIndex` across chats + `globalLore` renumbering, triggers version clone/activate/delete & `lowLevelAccess`. Band 15–19.             |
| Risk      | Shared state & side effects  | 20      | **12** | High       | `[M]` `15` mutable / `33` rune bindings, `23` fs/upload indicators, `auxFetchJson`, side-effecting `$effect.pre` TTS initializers, `lowLevelAccess` `S2` toggle. Band 12–15.                      |
| Risk      | Lack of tests                | 20      | **11** | High       | `[M]` `5` direct suites (`2,434L`, `61` cases) + e2e cover emotions, versions, voicevox, popup, scripts; most TTS providers, `bias`, `remoteMedia`, and icon remove lack direct tests. Band 8–11. |
| Risk      | Async & order dependencies   | 15      | **6**  | High       | `[M]` `7` async fns, `12` awaits (+ template `{#await}` blocks), `activateVersion` `pruneToken` retry loop, owner rechecks after uploads/imports. Band 6–9.                                       |
| Risk      | Impact on external APIs      | 10      | **3**  | High       | `[M]` `fanInProd=1` (`Sidebar.svelte`), `0` exports; edits persisted card/version records. Band 3–4.                                                                                              |
| Risk      | Circular dependency risk     | 10      | **1**  | High       | `[M]` Acyclic (`inAnyEdgeSCC=[]`).                                                                                                                                                                |
| **Total** | **Risk**                     | **100** | **50** | **High**   | `17+12+11+6+3+1 = 50`. Priority **P3** (`Necessity 38–64`, `Risk < 55`, `Lack-of-tests < 12`).                                                                                                    |
