## `src/lib/ChatScreens/Chat.svelte`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P1`
- **Necessity**: **72 / 100** | **Risk**: **59 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                                      | Value                                                                            | Tag         | Source / Note                                                                       |
| ------------------------------------------- | -------------------------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------- |
| Total lines                                 | `3,280`                                                                          | `[M]`       | `wc -l` and dossier (`2,134` script / `1,146` markup / `0` style)                   |
| Code / Comment / Blank lines                | `1,896` / `178` / `58`                                                           | `[M]`       | Dossier script-level counts                                                         |
| Bytes / Est. tokens (`bytes/4`)             | `147,410` B / `~36,853` tok                                                      | `[M]`/`[E]` | Dossier `estTokensChars4`                                                           |
| Named / All callables                       | `81` / `143`                                                                     | `[M]`       | Dossier                                                                             |
| Max function                                | `displayPrePass` (`102L`, L1650–1751)                                            | `[M]`       | `cyc=12`, `cog=10`, `nest=2`                                                        |
| Avg / P90 fn lines; `>50` / `>100` / `>200` | `16.1` / `47`; `7` / `1` / `0`                                                   | `[M]`       | Dossier — well-sized functions overall                                              |
| Max cyclomatic                              | `28` (`removeFromMessage`, L1134)                                                | `[M]`       | Sum `482`, avg `5.95`; next: `openBranchSource` (`20`), `toggleBookmark` (`20`)     |
| Max cognitive                               | `36` (`removeFromMessage`, L1134)                                                | `[M]`       | Next: `toggleBookmark` (`24`), `handleFormTriggerWithin` (`21`)                     |
| Max nesting                                 | `4` (`removeFromMessage`, L1134)                                                 | `[M]`       | Dossier                                                                             |
| Imports (value / type)                      | `63` (`60` / `3`)                                                                | `[M]`       | Dossier (`fanOut`: `57` internal [`53` value] + `@lucide/svelte`, `svelte`, `uuid`) |
| Exports (value / type)                      | `4` / `0`                                                                        | `[M]`       | `isEditing`, `currentBody`, `whenRendered`, `updateRow`                             |
| Fan-in (prod / test)                        | `3` / `6`                                                                        | `[M]`       | Prod: `Chats.svelte`, `DefaultChatScreen.svelte`, `BookmarkList.svelte`             |
| Module mutable / Rune bindings              | `71` / `85`                                                                      | `[M]`       | `96` entries in dossier `moduleState` (incl. `<script module>`)                     |
| Async functions / `await` count             | `18` / `34`                                                                      | `[M]`       | Dossier                                                                             |
| Svelte blocks (`#if` / `#each` / `{@html}`) | `122` / `2` / `0`                                                                | `[M]`       | `0` `{@html}` (body rendered in `ChatBody.svelte`; GUI HTML via snippet AST walk)   |
| Duplicate 8-line windows                    | `6`                                                                              | `[M]`       | Dossier `internalDuplicates8Line` (`openAutoPopup*` overlap)                        |
| Side-effect indicators                      | `3` timers, `4` DOM/storage, `5` fs, `9` try/catch, `0` console/fetch/unsafeHtml | `[M]`       | Dossier `sideEffectIndicators`                                                      |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                        | Line Range(s)                                | Key Symbols / Elements                                                                                                                                                                                                                                                                                         | Approx. Lines | Tag   |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Module-level character lookup, server trigger token & branch memory trimming                          | L1–48                                        | `currentCharacter`, `serverTriggerIdOwner`, `trimBranchMemory`                                                                                                                                                                                                                                                 | ~48           | `[M]` |
| Props, imperative row API (`isEditing`, `currentBody`, `whenRendered`, `updateRow`), lock/reload sync | L255–437, L665–812                           | `Props`, `isEditing`, `currentBody`, `whenRendered`, `updateRow`, `onMixedRender`, `messageTarget`, `isCurrentMessageTarget`, `refuseLocked`, `guiReload`/`chatReloadPointer`                                                                                                                                  | ~360          | `[M]` |
| Translation view/status/bilingual derived state & controls                                            | L482–664, L1256–1350                         | `storedPath`, `streaming`, `storedFresh`, `storedWanted`, `renderedBusySince`, `translationStatus`, `storedBilingual`, `toggleTranslation`, `toggleStoredTranslation`, `requestRetranslation`, `retryStoredTranslation`                                                                                        | ~280          | `[M]` |
| Original & translation inline/popup editor state machines + partial edit bridge                       | L438–481, L870–1097, L1195–1255, L1351–1590  | `openAutoPopupMessageEditor`, `openAutoPopupTranslationEditor`, `edit`, `startOriginalEdit`, `cancelOriginalEdit`, `isInteractiveBodyTarget`, `savePartialTranslation`, `handlePartialEditSave`, `getTranslationPartialEditContext`, `getTranslationCacheKey`, `loadTranslationForEdit`, `saveTranslationEdit` | ~570          | `[M]` |
| Display CBS pre-pass, history admission & transform recovery                                          | L56, L1591–1898                              | `streamingPrePass`, `displayMessage`, `displayIndex`, `partialHistory`, `displayParseArg`, `displayAdmission`, `displayPrePass` (`102L`), `publishDisplaySource`, `applyDisplayPrePass`, `updateBilingualDisplay`, `displaya`, `onDestroy`                                                                     | ~310          | `[M]` |
| Row actions: removal, branch open/create, bookmarks, copy, disable, memos                             | L813–860, L1106–1194, L2041–2134, L2561–2915 | `openBranchSource`, `toggleDisabled`, `removeFromMessage`, `rm`, `toggleBookmark`, inline branch creation (L2780–2890), rich `copyMessage` (L2563–2595), memo action                                                                                                                                           | ~590          | `[M]` |
| Interactive card command dispatch (`[risu-trigger]`, `[risu-btn]`, `form[risu-form]`)                 | L1899–2035                                   | `RenderGUIHtml`, `handleButtonTriggerWithin`, `handleFormTriggerWithin`                                                                                                                                                                                                                                        | ~137          | `[M]` |
| Static Lucide icon SVG snippet (`@lucide/svelte` 1.65.0 parity copy)                                  | L57–83, L2142–2232                           | `LucideIconName`, `lucideIconClass`, `{#snippet lucideIcon}`                                                                                                                                                                                                                                                   | ~118          | `[M]` |
| Reusable UI snippets (`memoryReceipt`, `genInfo`, `textBox`, `iconButtons`, `rerolls`, `senderIcon`)  | L2234–2966                                   | `memoryReceipt`, `cancelEditButton`, `genInfo`, `textBox`, `iconButtons`, `majorIconButtonsBody`, `translationButton`, `candidateCounter`, `rerolls`, `minorIconButtonsBody`, `senderIcon`                                                                                                                     | ~395          | `[M]` |
| Custom GUI HTML AST-to-Svelte renderer & 4-theme row markup                                           | L2967–3280                                   | `renderGuiHtmlPart`, `renderChilds`, `mobilechat`, `cardboard`, `customHTML`, classic, `firstMessageDisabled` toggle                                                                                                                                                                                           | ~314          | `[M]` |

`[J]` Notice how cleanly scoped individual functions are (`maxCyc=28`, only 1 fn > 100L) — bloat comes from stacking **6 cohesive-enough subsystems** plus 4 themes and a static SVG snippet inside one component, not spaghetti control flow.

### 3. Internal Call Structure & External Dependencies

- **Internal call clusters** (`[M]`, dossier `internalCallGraphTopLevel`):
  - _Popup editors_: `openAutoPopupMessageEditor` → `messageTarget`, `isCurrentMessageTarget`, `edit`, `setOriginalDraft`; `openAutoPopupTranslationEditor` → `messageTarget`, `isCurrentMessageTarget`, `setTranslationDraft`, `saveTranslationEdit`.
  - _Translation editing_: `getTranslationPartialEditContext` → `getTranslationCacheKey` → `getCbsCondition`; `loadTranslationForEdit` → `getTranslationCacheKey`; `saveTranslationEdit` → `updateTranslationCache`, `cancelTranslationEdit`; `savePartialTranslation` & `handlePartialEditSave` → `messageTarget`, `refuseLocked`, `updateTranslationCache`.
  - _Display pre-pass_: `displayPrePass` → `displayParseArg`, `displayAdmission`; `applyDisplayPrePass` → `clearDisplayPrePass`.
  - _Row mutations_: `toggleDisabled` → `messageTarget`, `isCurrentMessageTarget`, `refuseLocked`; `removeFromMessage` → `isCurrentMessageTarget`, `refuseLocked`; `edit` → `messageTarget`, `refuseLocked`; `toggleBookmark` → `messageTarget`.
- **External fan-out (`57` internal modules: `53` value, `4` type-only; `63` import statements)** (`[M]`):
  - `shared/`: `cbs/evaluator.ts`, `chatMemory.ts`, `chats.ts` (type), `database.ts` (type), `legacyHypa.ts`, `llm/pricing.ts`, `llm/usage.ts`, `resources.ts`, `structuredMemory.ts`, `textHash.ts`, `translation/messageTranslation.ts`.
  - Sibling UI (`src/lib/ChatScreens/`): `ChatBody.svelte`, `MemoryReceiptLine.svelte`, `PartialEditController.svelte`, `TranslationStatus.svelte`, `messageCopy.ts`, `messageEditPopup.ts`, `messageSelection.ts`, `screenshotSelection.ts`, `settledRender.svelte.ts`.
  - `src/ts/`: `chatStore.svelte`, `characterStore.svelte`, `characterVersions.svelte`, `chatEdits`, `chatMemory.svelte`, `messageEditorDrafts.svelte`, `settingsViews.svelte`, `stores.svelte`, `globalApi.svelte`, `parser/parser.svelte`, `parser/safeHtml`, `parser/streamingRender`, `parser/transformClient`, `parser/displayTransformRecovery.svelte`, `parser/remoteMedia`, `parser/remoteMediaTrust.svelte`, `popupEditorSession.svelte`, `process/chatMemoryInherit.svelte`, `process/chatStatus.svelte`, `process/serverCommands`, `process/tts`, `translator/*`, `gui/colorscheme`, `gui/longtouch`, `gui/memoPanelSource.svelte`, `model/modellist`, `alert`, `util`, `lang`.
  - External packages: `@lucide/svelte` (`LoaderCircleIcon` only when spinning!), `svelte`, `uuid`.
- **Fan-in** (`[M]`): `3` prod importers (`Chats.svelte`, `DefaultChatScreen.svelte`, `BookmarkList.svelte`) + `6` direct test files.
- **SCC / Circular dependency status**: Acyclic (`inValueStaticSCC: []`, `inValueAllSCC: []`, `inAnyEdgeSCC: []`) (`[M]`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level state (`<script module>`)** (`[M]`): `currentCharacter` (`$derived.by`, L9–12) and `serverTriggerIdOwner: object | null = null` (L17) — deliberate cross-row token so an older trigger's `100ms` timer never clears a newer `CurrentTriggerIdStore` value!
- **Instance state & reactivity** (`[M]`): `71` mutable bindings, `85` runes (`96` `moduleState` entries). Key reactive bridges:
  - `updateRow` (L665–699) lets `Chats.svelte` mutate streaming rows in place without remounting.
  - `seenSave` (`chatSaveVersion`, L703–714), `onStyleHistoryLoaded` (L749–759), `wasLocked` (L763–772), and `seenRetryRound` (`displayTransformRetryRound`, L775–788) bump `chatBodyRevision` in place.
  - `onDestroy` (L1880–1898) cleans up settled renders, aborts `translationKeyController`, releases display-transform recovery registration, retains popup drafts, runs `queueMicrotask(editTranslationTarget.session.release)` (allowing manually expanded textarea to hand back its value during teardown!), and closes owned popup sessions.
- **Security invariants (`S1`, `S2`, `S3`)** (`[M]`):
  - **`S1`**: `Chat.svelte` contains `0` `{@html}` tags. Message body sanitization happens inside `ChatBody.svelte` / `parser.svelte.ts`. Custom GUI HTML (`customHTML` theme) runs through `RenderGUIHtml` (L1902–1907) calling `guiHtmlStyles` + `risuChatParser(..., { guiStyles })` + `drawnGuiHtml(finished, guiStyles)` (`src/ts/parser/safeHtml.ts`) and renders via the tag-allowlisted Svelte snippet `renderGuiHtmlPart` (L2967–3099), **and** safe boot (`$SafeModeStore`) falls back to the classic row at L3202! Note: `<svelte:element this={"style"}>{dom.innerHTML}</svelte:element>` (L3091) inserts textContent (no HTML parsing), and `renderGuiHtmlPart` checks `href.startsWith("https")` (L2974 — slightly looser than `https://` though `drawnGuiHtml` sanitizes upstream).
  - **`S2`**: Trigger/button/form actions (L1914–2033) dispatch solely to server jobs (`runServerManualTrigger`, `runServerButton`, `runServerJob`), where server Lua enforces `lowLevelAccess`.
  - **`S3`**: `cssImportPolicyVersion` is **not** read in `Chat.svelte` — it is properly tracked inside child `ChatBody.svelte:22,344,407,507,1045,1094` (`[M]`, verified via `rg`).
- **Deliberate performance boundary (`chat-transcript.md`)** (`[M]`/`[J]`): `lucideIcon` (L2142–2232) duplicates `@lucide/svelte` 1.65.0 SVG paths verbatim and `streamingPrePass` allocates only while streaming — specifically to keep row mounts cheap! Any refactoring MUST preserve flat mount cost (avoid wrapping every row in extra Svelte component instances).
- **Non-reactive layout read** (`[M]`): `window.innerWidth >= 640` at L2538 is evaluated non-reactively on render (resizing across 640px won't swap inline vs popup buttons until remount/rerender).

### 5. Async Processing, Execution Order & Data Consistency

- **Pinning & fencing across awaits** (`[M]`):
  - `toggleDisabled` (L1106–1126): `pinChat`, `sleep(1)`, re-checks owner/`isActiveChat`/`isCurrentMessageTarget`/`refuseLocked`.
  - `removeFromMessage` (L1134–1186): `pinChat`, loads full chat only when choosing suffix on a detached window with `hasNewer`, captures `suffixIds` before confirm, rechecks `canRemove()`, and pages preceding rows before removing the entire held tail so the transcript keeps an anchor!
  - `openBranchSource` (L813–860) & inline branch handler (L2784–2890): detached complete read if streaming in a window (`readChatRefsDetached` refusing unacked work or older revision!), else `ensureFullChatLoaded`; preserves `characterVersionId` & memos, deletes `pinned`/`oocLog`/`oocSegment`, trims memory cursors via `trimBranchMemory`.
  - `toggleBookmark` (L2041–2134): `pinChat` across confirm/input dialogs, writes narrow `patchChatList` + `mergeChatMeta`.
  - `saveTranslationEdit` (L1555–1590): `draft.saving` guard across both cache read and write; detects concurrent cache edits and updates `observedCacheText` so the user must re-confirm Save.
  - `edit` (L1195–1219): passes `textExpectation` (or shown message hash when acknowledging `messageChangedElsewhere`).
- **Display pre-pass race & admission fences** (`[M]`): `displayPrePass` (L1650–1751) maintains `prePassRuns[source]` counters and a single `historyAdmission` flight deduplicated by `[chaId, chatId, owner]` + `stamp`, refusing per-chunk retry storms on failed full loads. `whenRendered` (L292–308) loops until `displayPrePassWaits` settle and `parsedBody` matches.
- **Command-job reload contract** (`[M]`): `handleButtonTriggerWithin` (L1914–1971) and `handleFormTriggerWithin` (L1979–2033) increment `ReloadChatPointer` **only** on `outcome === "started" || "replayed"`, preserving form input after refusals.

### 6. Git Change Frequency, Churn & Co-Changed Files

- `30d`: `61` commits, `+1,462 / -815` (net `+647`, churn `2,277`) `[M]`.
- `90d`: `122` commits, `+3,172 / -1,417` (net `+1,755`, churn `4,589`) `[M]`.
- `100c`: **`6` commits**, `+72 / -16` (net `+56`, churn `88`) `[M]`. Last commit: `4a1de09e6` (`2026-12-26T02:17:36+09:00`).
- Distinct co-changed files in `90d`: **`700`** `[M]`.
- Top co-changes (`90d`, `[M]`): `src/lang/en.ts` (`37`), `Chat.test.ts` (`32`), `src/lang/ko.ts` (`29`), `docs/structure/ui-theming.md` (`25`), `ChatBody.svelte` (`25`), `Chat.controls.test.ts` (`24`), **`DefaultChatScreen.svelte` (`23`)**, `Chats.svelte` (`20`), `chatStore.svelte.ts` (`18`), `Chat.interactions.svelte.test.ts` (`17`), `Chat.draft.test.ts` (`16`), `docs/structure/chat-transcript.md` (`15`).
- `[J]` Second hottest UI file after `DefaultChatScreen.svelte`; heavily coupled to `ChatBody`, `Chats`, `chatStore`, and `en.ts`/`ko.ts`.

### 7. Duplication, Dead Code & Over-Abstraction

- **Verified internal duplicates (`6` repeated 8-line windows)** (`[M]`):
  1. _Auto-popup session orchestration (2×, ~85% overlap)_: `openAutoPopupMessageEditor` (L870–929, `60L`) and `openAutoPopupTranslationEditor` (L936–1000, `65L`) — matches dossier `[890, 961]` and `[901, 972]`.
  2. _Command-job `ReloadChatPointer` bump (4×)_: L1942–1945, L1965–1968, L2028–2031, L2741–2744 (plus L3226–3229 playground toggle).
  3. _`renderGuiHtmlPart` repetitive tag branches_: 27 tag branches (L2967–3099) repeating `class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}` — could use `<svelte:element this={tag}>` for the plain wrapper tags (preserving explicit handling for `IMG`, `A`, `HR`, `BR`, `STYLE`, `RISU*`)!
- **Verified dead import** (`[M]`): `import { v4 as uuidv4, v4 } from "uuid";` at L136 — `uuidv4` is **unused** (`v4` is used at L2840, L2865, L2870).
- **Verified unreferenced functions**: `unreferencedPrivateTopLevel: []` in dossier (`[M]`).
- **Slightly non-optimal inline logic**: Inline 110-line branch creation handler inside `{#snippet minorIconButtonsBody}` (L2784–2890) belongs in a helper function alongside `trimBranchMemory` / `openBranchSource`.

### 8. Test Coverage & Regression Risks

- **Direct tests (`6` files — strongest coverage of the 4 audited files)** (`[M]`):
  - `Chat.test.ts`: `2,125L` (dossier; `2,126` split), `55` cases.
  - `Chat.controls.test.ts`: `1,897L`, `61` cases (windowed display pre-pass, `finishedRows`, clipboard timing, Lucide SVG parity!).
  - `Chat.interactions.svelte.test.ts`: `1,681L`, `37` cases (buttons, manual triggers, forms, streaming bookmarks, held-tail removal).
  - `Chat.draft.test.ts`: `1,484L`, `47` cases (remount retention, outside writes).
  - `Chat.colors.test.ts`: `1,008L`, `33` cases (message surface / theme contrast).
  - `Chat.settledRender.svelte.test.ts`: `735L`, `14` cases.
  - **Total direct**: `8,930L` (`8,936` split), **`247` test cases**.
- **Indirect / browser tests (verified via `rg` & `chat-transcript.md`)** (`[M]`): `Chats.wholeReplyHold.test.ts`, `DefaultChatScreen.*.test.ts` (greeting row), `e2e/serverTransform.spec.ts`, `e2e/transformAndWindowedSeam.spec.ts`, `e2e/perChatSends.spec.ts`, `e2e/multiClientGeneration.spec.ts`, `util/playwright/measureChats.mjs`.
- **Runtime line/branch coverage**: Not measured (no coverage run in scope).
- **Documented untested gaps** (`[M]`): `chat-transcript.md` notes App.svelte Settings original-editor round trip, phone browser text selection for memos, Firefox/Safari pixel anchoring/opening reveal; `scripts-triggers.md` notes `serverTriggerIdOwner` token is not directly tested.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost**: `~36,853` est. tokens `[E]` (`3,280L`), high enough that single-pass reads crowd out `ChatBody.svelte` and `Chats.svelte` when debugging row rendering or editor popups. The 12 `{#snippet}` blocks and script declarations (`L1–2135`) sit far from their call sites.
- **Guide accuracy (`docs/structure/chat-transcript.md`)** (`[M]`/`[J]`):
  - Full guide read (`20,504B`).
  - Accurate: `updateRow`, `minorIconButtonsBody`, `displayPrePass`, `lucideIcon` 1.65.0 copy gotcha + parity test, `StreamingPrePass`, `startOriginalEdit`, `loadTranslationForEdit`, `saveTranslationEdit`, `openAutoPopupMessageEditor`, `isInteractiveBodyTarget`, `handleButtonTriggerWithin`, `handleFormTriggerWithin`, `memoryBoundary`, `trimBranchMemory`, `openBranchSource`, and all draft/eviction invariants match the source.
  - Minor gap: `renderGuiHtmlPart` (L2967–3099) is mentioned in `Chat.svelte`'s header comment (L236) but not named in `chat-transcript.md` (`Files` / `Coupling`), nor is `openAutoPopupTranslationEditor`'s duplication with `openAutoPopupMessageEditor` noted.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction`. Because individual functions are already clean and **247 direct tests** guard behavior, a full redesign isn't needed — and splitting the markup into many child Svelte components would **hurt** the deliberate per-row mount performance optimization (`chat-transcript.md`). Instead, extract **non-component `.ts`/`.svelte.ts` helpers** for the heavy imperative subsystems (zero extra Svelte component overhead per row!) plus the static icon helper, leaving `Chat.svelte` as a fast, readable row shell.
- **Extractable Units**:
  1. `src/lib/ChatScreens/chatRowActions.ts` — Pure/async action helpers taking explicit row context: `trimBranchMemory` (L20–47), `branchFromMessage` (extracted from inline L2784–2890!), `openBranchSource` (L813–860), `toggleMessageDisabled` (L1106–1126), `removeMessageOrSuffix` (L1134–1186), `toggleMessageBookmark` (L2041–2134), and `bumpRowReload(messageId, idx)`.
  2. `src/lib/ChatScreens/chatRowTriggers.ts` — `handleButtonTriggerWithin` (L1914–1971), `handleFormTriggerWithin` (L1979–2033), and the module-level `serverTriggerIdOwner` token (L17) — keeps `S2`/command-job dispatch self-contained and makes `serverTriggerIdOwner` directly unit-testable!
  3. `src/lib/ChatScreens/chatRowPopupEditor.ts` — Shared `runAutoPopupEditorSession(...)` unifying `openAutoPopupMessageEditor` (L870–929) and `openAutoPopupTranslationEditor` (L936–1000) to remove the 85% overlap.
  4. `src/lib/ChatScreens/chatDisplayPrePass.svelte.ts` — `createDisplayPrePass(...)` encapsulating `streamingPrePass`, `prePassRuns`, `displayPrePassWaits`, `historyAdmission`, `displayParseArg`, `displayAdmission`, `displayPrePass`, `applyDisplayPrePass`, and `publishDisplaySource` (L56, L1608–1825).
  5. `src/lib/ChatScreens/ChatRowGuiHtml.svelte` or compact `renderGuiHtmlPart` using `<svelte:element this={tag}>` for plain HTML tags (only mounted when `theme === "customHTML"` and `!$SafeModeStore`, so **zero mount cost** for standard themes!).
  6. Remove unused `uuidv4` alias at L136.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `lucideIcon` inline as a Svelte snippet (or a pure `.svelte` snippet file only if verified zero mount overhead with `util/playwright/measureChats.mjs`!) — do **not** revert to `@lucide/svelte` components per row (`chat-transcript.md` explicitly records the mount cost regression).
  - Keep `updateRow`, `isEditing`, `currentBody`, `whenRendered` directly on `Chat.svelte` to preserve `Chats.svelte`'s imperative row contract and zero-remount streaming updates.
  - Keep `RenderGUIHtml` gated by `$SafeModeStore` (`S1`), `isInteractiveBodyTarget` (`clickToEdit` vs `form[risu-form]`), and `ChatBody`'s `cssImportPolicyVersion` (`S3`).
  - Keep `queueMicrotask(editTranslationTarget.session.release)` in `onDestroy` teardown order intact.
- **Proposed File & Directory Structure**:
  ```text
  src/lib/ChatScreens/
  ├── Chat.svelte                       (~1,700–1,900L row shell, themes, reactive state, snippets)
  ├── ChatRowGuiHtml.svelte             (~110L, lazy-rendered only for customHTML theme)
  ├── chatRowActions.ts                 (~360L, branch/trim/remove/disable/bookmark)
  ├── chatRowTriggers.ts                (~140L, risu-trigger/btn/form + serverTriggerIdOwner)
  ├── chatRowPopupEditor.ts             (~90L, unified auto-popup session runner)
  ├── chatDisplayPrePass.svelte.ts      (~230L, CBS pre-pass & history admission)
  ├── chatRowTriggers.test.ts           (new focused test for serverTriggerIdOwner overlap)
  └── (existing 6 Chat*.test.ts suites unchanged)
  ```
- **Dependencies Before vs After**:
  - Before: `Chats`/`DefaultChatScreen`/`BookmarkList` → `Chat.svelte` (`57` internal fan-out imports).
  - After: Same 3 callers → `Chat.svelte` (`~28–32` imports) → leaf helpers (`chatRowActions.ts`, `chatRowTriggers.ts`, `chatRowPopupEditor.ts`, `chatDisplayPrePass.svelte.ts`) → existing `src/ts/*` & `shared/*`.
- **Circular Dependency Prevention Strategy**: Pure `.ts`/`.svelte.ts` helpers receive `getState` / callbacks / `ChatRef` values and never import `Chat.svelte`. `ChatRowGuiHtml.svelte` takes snippets (`textBox`, `senderIcon`, `iconButtons`, `genInfo`) as props so it has no cycle back to `Chat.svelte`.
- **Preserving Existing Public APIs**: Exact props (`Props` L309–362), 4 exported methods (`isEditing`, `currentBody`, `whenRendered`, `updateRow`), all `data-*` attributes, and all CSS classes (`risu-chat`, `chattext`, `button-icon-*`) remain unchanged.
- **Phased Extraction Sequence**:
  1. Remove unused `uuidv4` alias (L136) and extract `chatRowPopupEditor.ts` (cleanest duplicate elimination; verified by `Chat.draft.test.ts`).
  2. Extract `chatRowTriggers.ts` + add `serverTriggerIdOwner` overlapping-timer test.
  3. Extract `chatRowActions.ts` (move inline branch handler out of markup snippet L2784–2890; verified by `Chat.interactions.svelte.test.ts` + `Chat.test.ts`).
  4. Extract `chatDisplayPrePass.svelte.ts` (verified by `Chat.controls.test.ts` + `Chat.settledRender.svelte.test.ts`).
  5. Optionally simplify `renderGuiHtmlPart` into `ChatRowGuiHtml.svelte` (only mounted for `customHTML`), keeping `<svelte:element this={"style"}>` textContent semantics and `href` validation intact.
- **Tests to Reinforce Beforehand**:
  - Add a unit test for `serverTriggerIdOwner` (overlapping manual triggers with 100ms clear timer — currently listed untested in `scripts-triggers.md`).
  - Verify `Chat.controls.test.ts` Lucide SVG parity test still passes untouched.
  - Keep `util/playwright/measureChats.mjs` ready as a mount-cost sanity check if touching snippet structure.
- **Phase-by-Phase Verification Methods**: Per V1: `pnpm check:changed`, `pnpm --silent test:agent src/lib/ChatScreens`, `pnpm --silent test:agent --changed`, affected browser specs (`e2e/serverTransform.spec.ts`, `e2e/transformAndWindowedSeam.spec.ts`, `e2e/perChatSends.spec.ts`), `pnpm check:tests`, and `pnpm check:docs` after updating `docs/structure/chat-transcript.md` and `docs/structure/scripts-triggers.md`.
- **Anticipated Side Effects & Rollback Procedures**: Extra `.ts` helper calls add negligible runtime cost compared to Svelte component instantiation; however, passing reactive getters into `createDisplayPrePass` must preserve Svelte 5 fine-grained dependency tracking (`$effect.pre` in `Chat.svelte` must still track `displayMessage`, `guiReload`, `partialHistory`). Any regression reverts cleanly per PR.
- **Tradeoffs / Drawbacks of Separation**: Splits row lifecycle reading across `Chat.svelte` + 4 sibling `.ts`/`.svelte.ts` files; `Chat.svelte` remains ~1.8kL because the markup/theme/snippet layer stays intentionally flat for mount performance (further shrinkage via child Svelte components is rejected on perf grounds).
- **Expected Agent Efficiency Gains** (`[E]`): Cuts `Chat.svelte` from `~36.9k` est. tokens to `~18–22k` est. tokens (`~40–50%` smaller), allowing row debugging alongside `ChatBody.svelte` in one window; trigger/action/pre-pass edits drop to `2–6k` tokens each.

### 11. Scoring Breakdown

| Dimension | Category                     | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                                                                                  |
| --------- | ---------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity | Responsibility entanglement  | 25      | **20** | High       | `[J]` 6 distinct concerns (4-theme/GUI-HTML row UI + static SVG icons, display pre-pass, 2 editor/popup state machines, translation status/bilingual, row mutations/branching, server trigger/form dispatch). Band 20–25. |
| Necessity | Change frequency & growth    | 20      | **19** | High       | `[M]` `30d=61`, `90d=122`, `100c=6`, `net30d=+647`, `net90d=+1,755`, `cochange=700`. Extreme band 16–20.                                                                                                                  |
| Necessity | Function complexity          | 15      | **5**  | High       | `[M]` `maxCyc=28`, `maxCog=36` (`removeFromMessage`), `fnOver100=1` (`displayPrePass` 102L, cyc=12). Moderate band 3–5.                                                                                                   |
| Necessity | Dependencies & coupling      | 15      | **13** | High       | `[M]` `fanOut=57` (`>55` hub band!), `fanInProd=3`, `cochange=700`, acyclic. Low end of 13–15.                                                                                                                            |
| Necessity | Agent navigation cost        | 15      | **9**  | High       | `[E]` `~36,853` est. tokens (25k–40k High band 7–9), 3,280L, 12 snippets separated from script logic.                                                                                                                     |
| Necessity | File size                    | 10      | **6**  | High       | `[M]` `3,280` lines (`3,000–3,999: 6`).                                                                                                                                                                                   |
| **Total** | **Necessity**                | **100** | **72** | **High**   | `20+19+5+13+9+6 = 72`.                                                                                                                                                                                                    |
| Risk      | Data consistency & loss risk | 25      | **18** | High       | `[J]` Writes persisted messages, branches (`trimBranchMemory`), bookmarks, stored translations, LLM cache, drafts; well-fenced with expectations/pins. Band 15–19.                                                        |
| Risk      | Shared state & side effects  | 20      | **19** | High       | `[M]` `71` mutable / `85` rune bindings (`96` `moduleState`), module-level `serverTriggerIdOwner`, `ReloadChatPointer`, `drawnGuiHtml`/`SafeModeStore` `S1` boundary. Band 16–20.                                         |
| Risk      | Lack of tests                | 20      | **5**  | High       | `[M]` `6` direct suites (`8,930L`, `247` cases) + e2e specs; minor documented browser & `serverTriggerIdOwner` gaps. Band 4–7.                                                                                            |
| Risk      | Async & order dependencies   | 15      | **11** | High       | `[M]` `18` async, `34` awaits, `prePassRuns`/deduped admission flight, popup session invalidation, `queueMicrotask` teardown, `pinChat` across confirms, 100ms trigger timer. Band 10–12.                                 |
| Risk      | Impact on external APIs      | 10      | **5**  | High       | `[M]` `fanInProd=3`, `4` imperative exported methods (`updateRow`, `whenRendered`, `isEditing`, `currentBody`), DOM/CSS selectors used by plugins/e2e/nav. Band 5–6.                                                      |
| Risk      | Circular dependency risk     | 10      | **1**  | High       | `[M]` Acyclic (`inAnyEdgeSCC=[]`).                                                                                                                                                                                        |
| **Total** | **Risk**                     | **100** | **59** | **High**   | `18+19+5+11+5+1 = 59`. Priority **P1** (`Necessity 65–79`, strong tests).                                                                                                                                                 |
