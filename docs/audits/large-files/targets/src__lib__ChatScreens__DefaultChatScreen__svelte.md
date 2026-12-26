## `src/lib/ChatScreens/DefaultChatScreen.svelte`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Structural redesign`
- **Priority**: `P0`
- **Necessity**: **83 / 100** | **Risk**: **63 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                                      | Value                                                                                       | Tag         | Source / Note                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------- |
| Total lines                                 | `3,800`                                                                                     | `[M]`       | `wc -l` and dossier (`2,684` script / `1,093` markup / `23` style)                                              |
| Code / Comment / Blank lines                | `2,655` / `20` / `8`                                                                        | `[M]`       | Dossier script-level counts                                                                                     |
| Bytes / Est. tokens (`bytes/4`)             | `184,443` B / `~46,111` tok                                                                 | `[M]`/`[E]` | Dossier `estTokensChars4`                                                                                       |
| Named / All callables                       | `114` / `222`                                                                               | `[M]`       | Dossier                                                                                                         |
| Max function                                | `sendMain` (`203L`, L1440–1642)                                                             | `[M]`       | `cyc=61`, `cog=87`, `nest=4`, `7` awaits                                                                        |
| Avg / P90 fn lines; `>50` / `>100` / `>200` | `17` / `37`; `11` / `6` / `1`                                                               | `[M]`       | 6 leaf fns > 100L: `sendMain`, `scrollToChatTarget`, `reroll`, `sendChatMain`, `rerollByRemoval`, `screenShot`  |
| Max cyclomatic                              | `61` (`sendMain`, L1440)                                                                    | `[M]`       | Sum `674`, avg `5.91`; next: `reroll` (`55`), `sendChatMain` (`45`), `scrollToChatTarget` (`39`)                |
| Max cognitive                               | `87` (`sendMain`, L1440)                                                                    | `[M]`       | Next: `scrollToChatTarget` (`53`), `reroll` (`49`), `sendChatMain` (`45`)                                       |
| Max nesting                                 | `4` (`sendMain`, L1440)                                                                     | `[M]`       | Dossier                                                                                                         |
| Imports (value / type)                      | `93` (`92` / `1`)                                                                           | `[M]`       | Dossier (`fanOut`: `89` internal + `6` external packages/assets)                                                |
| Exports (value / type)                      | `0` / `0`                                                                                   | `[M]`       | Svelte component props only (`openModuleList`, `openChatList`, `customStyle`, `areaWidth`)                      |
| Fan-in (prod / test)                        | `1` / `4` direct (`9` mounted suites)                                                       | `[M]`       | Prod: `ChatScreen.svelte`; `7` additional `DefaultChatScreen.*.test.ts` mount via `defaultChatScreenHarness.ts` |
| Module mutable / Rune bindings              | `49` / `91`                                                                                 | `[M]`       | `81` entries in dossier `moduleState`                                                                           |
| Async functions / `await` count             | `27` / `66`                                                                                 | `[M]`       | Dossier                                                                                                         |
| Svelte blocks (`#if` / `#each` / `{@html}`) | `61` / `4` / `1`                                                                            | `[M]`       | `{@html panel.html}` at L3616 (sanitized upstream)                                                              |
| Duplicate 8-line windows                    | `15`                                                                                        | `[M]`       | Dossier `internalDuplicates8Line`                                                                               |
| Side-effect indicators                      | `3` timers, `9` DOM/storage, `3` fs, `4` console, `21` try/catch, `1` unsafeHtml, `0` fetch | `[M]`       | Dossier `sideEffectIndicators`                                                                                  |

### 2. Responsibilities & Code Locations

| Responsibility                                                               | Line Range(s)                                                                | Key Symbols / Elements                                                                                                                                                                                                                                         | Approx. Lines | Tag   |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Screen shell, props, card/quote state & home/playground/closed/loading views | L238–246, L329–370, L2688–2700, L2818–2847, L3746–3776                       | `headCharacter`, `currentCard`, `dismissQuote`, `chatShown`, `chatStyles` (`ChatStyleRegistry`), `MainMenu`, `PlaygroundMenu`, `ClosedChatScreen`, banners, plugin FABs                                                                                        | ~180          | `[M]` |
| Transcript windowing, row preservation & opening reveal                      | L497–534, L598–609, L664–782, L2900–2927, L3623–3744                         | `loadPages`, `windowEnd`, `hasNewerMessages`, `observedTranscript`, `followSendTail`, `pageHistory`, `holdGreeting`, `onTrim`, `<Chats>`, greeting `<Chat>`, `<CreatorQuote>`                                                                                  | ~350          | `[M]` |
| Message jump & turn navigation bar                                           | L219–227, L611–662, L785–1069, L2849–2898                                    | `navAnchor`, `ownedJump`, `stopOwnedJump`, `settleImages`, `scrollToMessageId`, `scrollToChatTarget` (`186L`), `stepMessage`, `jumpToTop`, `jumpToTurn`, `<nav data-chat-nav>`                                                                                 | ~470          | `[M]` |
| Composer state, journal restore, attachment previews & input translation     | L247–285, L371–496, L558–596, L1083–1165, L2401–2499, L3030–3268, L3473–3585 | `composer` (`createComposer`), `sendDrafts`, `attachmentPreview`, `inputTranslation`, `messageHeld`, `bindingIncomplete`, `attachFiles`, `addAttachments`, `composerEmptyFor`, textarea auto-resize & `ResizeObserver`s                                        | ~780          | `[M]` |
| Draft & BTW input-hook workflows                                             | L286–292, L374–395, L1166–1334, L2985–3075, L3759–3761                       | `draftHook`, `showDraft`, `draftCardShown`, `sendMakesDraft`, `draftEdited`, `confirmDraftLoss`, `runDraftHook`, `focusDraftForReview`, `focusMainAfterDraft`, `discardDraft`, `chooseBtwHook`, `runBtwHook`, `btwPicker`, `btwResult`                         | ~300          | `[M]` |
| **Send / Continue / Reroll / Lore-stop orchestration**                       | L1349–2392                                                                   | `sendTail`, `sendMain` (`203L`), `sendDraftMessage`, `sendConsumed`, `holdsUserMessage`, `offerLoreStop`, `followsSwap`, `showSwappedReply`, `reroll` (`152L`), `rerollByRemoval` (`121L`), `unReroll`, `sendChatMain` (`141L`), `abortChat`, Stop/stage runes | **1,044**     | `[M]` |
| Composer side menu, new-message buttons & suggestions                        | L2701–2777, L3269–3471, L3586–3622                                           | 6 `newMessageButtonStyle` branches, `openMenu` dropdown, `<Suggestion>`, `chatPanelStore` (`{@html panel.html}`)                                                                                                                                               | ~320          | `[M]` |
| Screenshot selection & full-chat export pipeline                             | L300–328, L536–557, L2501–2683, L2778–2812                                   | `screenshotSelecting`, `screenshotSelected`, `screenshotController`, `FONT_SIGNING_HOLD_MS`, `capturingSelection`, `startScreenshotSelection`, `selectScreenshotRow`, `blockScreenshotRowSubmit`, `captureScreenshot`, `screenShot` (`114L`)                   | ~275          | `[M]` |
| Stop-button stage ring styles                                                | L3778–3800                                                                   | `.chat-process-stage-1` through `.chat-process-stage-4` (custom CSS target)                                                                                                                                                                                    | ~23           | `[M]` |

`[J]` This is the repo's most severely entangled UI god-component: 6+ orthogonal subsystems spanning `chat-screen`, `chat-pipeline`, `draft-recovery`, `translation`, `network-jobs`, and `ui-theming` share one 3,800-line scope with `89` fan-out imports.

### 3. Internal Call Structure & External Dependencies

- **Internal call clusters** (`[M]`, dossier `internalCallGraphTopLevel`):
  - _Send/reroll core_: `sendMain` → `isScreenBusy`, `chatKeyOf`, `send`, `runDraftHook`, `sendTail`, `sendConsumed`; `sendDraftMessage` → `isScreenBusy`, `chatKeyOf`, `focusMainAfterDraft`, `sendTail`, `sendConsumed`; `sendConsumed` → `holdsUserMessage`, `offerLoreStop`, `sendChatMain`; `reroll` → `isScreenBusy`, `offerLoreStop`, `followsSwap`, `showSwappedReply`, `rerollByRemoval`, `sendChatMain`; `rerollByRemoval` → `isScreenBusy`, `offerLoreStop`, `sendChatMain`; `unReroll` → `isScreenBusy`, `followsSwap`, `showSwappedReply`; `sendChatMain` → `isScreenBusy`, `chatKeyOf`, `composerEmptyFor`, `sendTail`, `holdsUserMessage`.
  - _Navigation/paging_: `pageHistory` → `stopOwnedJump`; `scrollToChatTarget` → `chatKeyOf`, `stopOwnedJump`, `settleImages`; `stepMessage` → `chatKeyOf`, `scrollToChatTarget`.
  - _Hooks_: `runDraftHook` → `chatKeyOf`, `draftEdited`, `confirmDraftLoss`, `focusDraftForReview`; `runBtwHook` → `chatKeyOf`.
- **External fan-out (`89` internal modules: `87` value, `2` type-only)** (`[M]`):
  - `shared/`: `chatMemory.ts`, `database.ts`, `eligibleHistory.ts`, `greetings.ts`, `inputHooks.ts`, `jobs.ts`, `rerollCandidates.ts`, `structuredMemory.ts`.
  - Sibling UI (`src/lib/ChatScreens/`): `AssetInput`, `Chat`, `Chats`, `ClosedChatScreen`, `ContextMeter`, `CreatorQuote`, `CssImportBanner`, `HandoffControls`, `InputHookPicker`, `MemoryThreadReminder`, `RemoteMediaBanner`, `RemoteSendMarker`, `Suggestion`, plus pure helpers (`chatNav`, `composerPlaceholder`, `messageJump`, `screenshotCapture`, `screenshotExport`, `screenshotSelection`).
  - Stores/process/network (`src/ts/`): `chatStore.svelte`, `characterStore.svelte`, `characterVersions.svelte`, `selection.svelte`, `settingsViews.svelte`, `stores.svelte`, `draftJournal`, `resourceSync.svelte`, `resourceClient`, `process/index.svelte`, `composerDrafts.svelte`, `inputTranslation.svelte`, `sendDraft`, `sendAborts.svelte`, `inputHookRuns.svelte`, `localSends`, `chatStatus.svelte`, `serverCommands`, `jobStages`, `generationProgress.svelte`, `loreOverrides`, `dynamicSlotGuard`, `loreBudgetStop`, `rerollCandidates`, `rerollHistory`, `command`, `files/multisend`, `files/inlays`, `tts`, `oocPanel.svelte`, `messageSearch.svelte`, `chatLoadPages`, `devicePlugins`, `network/eventFeed`, `network/generationJobs`, `network/remoteSend`, `network/remoteHost`, `translator/*`, `parser/chatStyles`, `alert`, `globalApi.svelte`, `util`, `platform`, `lang`.
  - External imports: `../../etc/send.mp3`, `@lucide/svelte`, `html-to-image` (dynamic import at L2625), `svelte`, `svelte/store`, `uuid`.
- **Fan-in**: `1` prod caller (`src/lib/ChatScreens/ChatScreen.svelte`) (`[M]`).
- **SCC / Circular dependency status**: Acyclic (`inValueStaticSCC: []`, `inValueAllSCC: []`, `inAnyEdgeSCC: []`) (`[M]`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **State & reactivity footprint** (`[M]`): `49` module mutable bindings, `91` runes (`81` dossier `moduleState` entries). **6 separate `onDestroy` calls** scattered across L280, L325, L334, L463, L485, and L645.
- **High-impact reactive effects** (`[M]`):
  - Opening loading debounce (`180ms` timer, L416–422).
  - `inputTranslation` cancel on `onChatRemoved` / `!chatShown` / `!translatesInput` / `chatKey` switch (L485–496, L558).
  - Unload warning hold when `inputTranslation.sendHeld` (L482–484) and during `rerollByRemoval` (L2075–2119).
  - Screenshot selection window growth (`$effect.pre` L536–546) and context set sync (`selectedRows`, L547–554).
  - Composer switch, `sendDrafts.takeUnplaced`, and journal restore (`landed` pin + `loadChatMessageRows`, L555–596).
  - `ShowLatestMessageStore` auto-scroll (L602–609) and `pendingMessageJump` claimer (L611–635).
  - `observedTranscript` (`$effect.pre` L664–712) preserving `windowEnd` by message ID across refreshes and full hydration — tightly coupled to `followSendTail` (L721–727)!
  - Three paired `scheduleTextareaResize` + `observeTextareaWidth` (`ResizeObserver`) effects (L2471–2499).
- **Side effects** (`[M]`): `Audio(sendSound)` (L2378), `document.activeElement` focus moves (L1246, L1257), `getComputedStyle(document.documentElement)` + `canvas` + `downloadFile` (`screenShot` L2639–2648), `withFileSrcFetch` nested `60_000ms` signing hold (L2637), direct mutation of `headCharacter.removedQuotes` (L358), `settings.memoryTranslateMedia.useAutoTranslateInput` (L3390), `settings.ui.useAutoSuggestions` (L3436).
- **Security invariants (`S1`, `S3`, `U1`–`U5`)** (`[M]`):
  - `S1`: `{@html panel.html}` at L3616 is **sanitized upstream** in `src/ts/plugins/apiV3/v3.svelte.ts:5363-5370` via `DOMPurify.sanitize(..., { RETURN_DOM: true, FORBID_TAGS: styles ? [] : ["style"] })` gated by `globalStyle` permission; no unescaped `{@html}` originates here.
  - `S3`: `cssImportPolicyVersion` is owned transitively in `ChatBody.svelte`, not here.
  - `U5`: Properly distinguishes `headCharacter` (for `removedQuotes` write at L358) from `currentCharacter` (`effectiveCharacterState()`) for display, and re-resolves `resolvedEffectiveCharacterNow(ref)` in greeting `onReroll`/`unReroll` (L3705–3724).
  - `U1`/`U2`/A11y drift: Raw `bg-blue-500`/`hover:bg-blue-600`/`text-white` in all 6 `newMessageButtonStyle` buttons (L2707–2776) and plugin FABs (L3766); invalid nested `<button>` wrapping `<Button>` at L3624–3634; clickable `<div>`s without keyboard/button semantics at L3075, L3256, L3285+.

### 5. Async Processing, Execution Order & Data Consistency

- **Generation & cancellation fences** (`[M]`): Uses `displayGeneration` (bumped on `chatKey`/`chatShown` and `onDestroy`), `navigationGeneration` (bumped on `pageHistory` and `scrollToChatTarget`), `ownedJump` (`stop()` + `isCurrent()`), `screenshotController` (`AbortController` + `untilAborted`), `rerollAwaitsHello` mutex, `paging` flag, and `sendAborts` (`createSendAborts`).
- **Send tail & input consumption atomicity** (`[M]`): `sendTail` (L1349–1408) pins the chat, flushes resources (aborting on `discarded`/`refused` drafts), optionally peeks 1 row (`readDetachedChatRows`), and only calls `ensureChatTailLoaded` + `followSendTail` right before synchronous input consumption (`draft.files = []`, `inputTranslation.consume`, `rerollHistory.clear`) followed immediately by `sendConsumed` with **zero intervening awaits**.
- **Reroll safety & lore-budget retries** (`[M]`): `reroll` (L1836–1987) re-checks chat/owner/busy/candidates after `ensureFullChatLoaded`, `loadOverrideOwner`, `awaitServerRerollsInPlace`, and `refuseDynamicSlotMismatch` (comparing `JSON.stringify` tail signatures!). `rerollByRemoval` (L2001–2121) holds unload warning until `rerollHistory.restore` returns, refreshes stale chats after failed settled runs, and re-enters itself on `warnOffAndSend` without touching selected-chat state.
- **Screenshot cancellation & font hold** (`[M]`): `screenShot` (L2570–2683) preserves `previousEndId` + `previousScroll` + `previousWindow` in `finally` only if `chatKey === capturedChat`; nested `withFileSrcFetch` races `preparing` against `sleep(FONT_SIGNING_HOLD_MS)` (`60s`) so detached font fetches remain signed without pinning forever.
- **Subtle ordering invariant** (`[M]`/`[J]`): `followSendTail` (L721–727) must overwrite `observedTranscript` synchronously so the `$effect.pre` at L664–712 doesn't snap `windowEnd` back to a historical row during post-install render! Extracting window/send logic carelessly could easily break this invariant.

### 6. Git Change Frequency, Churn & Co-Changed Files

- `30d`: `70` commits, `+2,397 / -1,014` (net `+1,383`, churn `3,411`) `[M]`.
- `90d`: `165` commits, `+5,205 / -2,696` (net `+2,509`, churn `7,901`) `[M]`.
- `100c`: **`14` commits**, `+133 / -52` (net `+81`, churn `185`) `[M]` — **hottest UI file in the repository**. Last commit: `fb62a2e80` (`2026-12-25T23:16:54+09:00`).
- Distinct co-changed files in `90d`: **`714`** `[M]`.
- Top co-changes (`90d`, `[M]`): `src/lang/en.ts` (`65`), `src/lang/ko.ts` (`56`), `docs/structure/chat-pipeline.md` (`48`), `DefaultChatScreen.drafts.test.ts` (`46`), `docs/structure/ui-theming.md` (`41`), `docs/structure/chat-screen.md` (`23`), `DefaultChatScreen.controls.test.ts` (`23`), **`Chat.svelte` (`23`)**, `inputTranslation.svelte.ts` (`16`), `Chats.svelte` (`16`), `chatStore.svelte.ts` (`15`), `serverCommands.ts` (`15`).
- `[J]` With `14%` of the repo's last 100 commits touching this single file and `714` co-changed neighbors, almost every composer, hook, memory, translation, binding, or screenshot PR collides here!

### 7. Duplication, Dead Code & Over-Abstraction

- **Verified internal duplicates (`15` repeated 8-line windows)** (`[M]`):
  1. _New-message button branches (6×, 3 exact 8-line repeats)_: L2707–2776 — 6 nearly identical `<button class="...bg-blue-500...">` blocks differing only in position classes & icon size (dossier `[2710, 2722, 2734]`).
  2. _Full-chat load + post-await recheck (2×)_: `reroll` (L1848–1871) and `unReroll` (L2136–2158) — matches dossier `[1843, 2131]` and `[1851, 2139]`.
  3. _Preflight `overrideOwnerUnloaded` + `findDynamicSlotMismatch` guards (4× each)_: `overrideOwnerUnloaded` at L1504, L1666, L1874, L2003; `findDynamicSlotMismatch` at L1538, L1690, L1935, L2018 (tail-signature comparison duplicated verbatim at L1938–1957 and L2021–2039!).
  4. _`pluginRefused` closures (2×)_: `sendMain` (L1574–1582) and `sendDraftMessage` (L1697–1705).
  5. _`input` vs `translate` vs `draft` textarea resize helpers_: 3 one-line wrappers (L2433–2449) + 6 separate `$effect` calls (L2471–2495).
  6. _Hook run guard / abort / eligible boilerplate_: `runDraftHook` (L1192–1215) and `runBtwHook` (L1294–1317).
- **Bug / defect note** (`[M]`): L3624–3634 nests `<Button>` inside an outer `<button>` (invalid HTML interactive nesting; outer element should be a `<div>`!).
- **Dead / unreferenced**: `unreferencedPrivateTopLevel: []` in dossier (`[M]`). Note `isScrollingToMessage` overlay (L2813–2817) and `showOpeningLoading` pill (L3738–3744) are active.

### 8. Test Coverage & Regression Risks

- **Dossier direct imports (`4` files, `1,747L`, `32` cases)** (`[M]`): `DefaultChatScreen.screenshot.test.ts` (`645L`, `20`), `tests/defaultChatScreenHarness.ts` (`476L`, `0`), `src/ts/process/rerollCandidates.test.ts` (`380L`, `9`), `DefaultChatScreen.foreignProgress.test.ts` (`246L`, `3`).
- **CRITICAL correction via `rg` — indirect mounted suites via `defaultChatScreenHarness.ts` (`7` more suites!)** (`[M]`):
  - `DefaultChatScreen.attachments.test.ts`: `579L`, `~18` cases
  - `DefaultChatScreen.btw.test.ts`: `290L`, `~6` cases
  - `DefaultChatScreen.controls.test.ts`: `2,482L`, `~69` cases
  - `DefaultChatScreen.drafts.test.ts`: `2,338L`, `~61` cases
  - `DefaultChatScreen.generation.test.ts`: `888L`, `~23` cases
  - `DefaultChatScreen.servers.test.ts`: `149L`, `~4` cases
  - `DefaultChatScreen.unsentText.test.ts`: `456L`, `~11` cases
  - **Combined `DefaultChatScreen.*.test.ts` (`9` files)**: **`8,075` lines, `~215` test cases** (plus `rerollCandidates.test.ts` `380L`/`9` cases) `[M]`.
- **Browser E2E specs (`docs/structure/chat-screen.md` + `rg`)** (`[M]`): `e2e/chatBinding.spec.ts`, `e2e/openChat.spec.ts`, `e2e/perChatSends.spec.ts`, `e2e/refusedData.spec.ts`, `e2e/multiClientGeneration.spec.ts`, `e2e/welcomeAndChatSettings.spec.ts`, `e2e/transformAndWindowedSeam.spec.ts`, `e2e/structuredMemoryUi.spec.ts`, `e2e/draftCard.spec.ts`, `e2e/dynamicSectionCompaction.spec.ts`, `e2e/oocSession.spec.ts`, `e2e/rerollCandidates.spec.ts`, `e2e/chatLoreOverrides.spec.ts`.
- **Runtime line/branch coverage**: Not measured (no coverage run in scope).
- **Remaining gaps** (`[M]` from `chat-screen.md`): Browser screenshot failure/cancellation scroll restoration, partial download notice, selection marks/touch taps/custom-CSS rows, and chat nav bar over a real reverse-flex scroller. Plus: because the 9 suites mount the whole component through mocked children, extracting controllers unlocks much faster targeted unit testing.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost**: `~46,111` est. tokens `[E]` (`3,800L`), exceeding comfortable single-pass reads and spreading **6 separate `onDestroy` hooks**, `81` state/rune bindings, and `89` imports across 2,684 script lines. Agents editing one area (e.g., screenshot export or turn jumps) must wade through unrelated send/reroll and composer invariants.
- **Guide accuracy (`docs/structure/chat-screen.md`)** (`[M]`/`[J]`):
  - Checked sections: `Scope`, `Files`, `Flows` (`Transcript window`, `Composer controls`, `Screenshot export`), `State`, `Coupling`, `Invariants`, `Tests`, `Known Hazards`.
  - Accurate: Contracts for `loadPages`, `windowEnd`, `observedTranscript`, `pageHistory`, `sendTail`, `draftCardShown`, `sendMakesDraft`, `canContinue`, `screenShot`, `FONT_SIGNING_HOLD_MS`, and `screenBusy` match the source precisely.
  - Gaps: `Tests` names only 4 of the 9 `DefaultChatScreen.*.test.ts` suites explicitly (omitting `attachments`, `btw`, `generation`, `servers`, `unsentText`); `chatPanelStore`'s `{@html panel.html}` boundary at L3616 is undocumented in `chat-screen.md`; and `Files` offers no high-level map of the 6 unrelated subsystems living inside this file (making agents load `chat-pipeline.md`, `draft-recovery.md`, `translation.md`, and `network-jobs.md` together).

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Structural redesign` (incremental facade-preserving decomposition). As the #1 hottest UI file (`14c/100c`, `165c/90d`, `714` co-changed files) with `89` fan-out imports and 6 orthogonal concerns, surgical patches no longer contain parallel-dev conflict blast radius. Split cohesive controllers (`*.svelte.ts` / `.ts`) and child Svelte components while keeping `DefaultChatScreen.svelte` as the thin layout shell with identical DOM/CSS contracts for `ChatScreen.svelte` and `src/styles.css`.
- **Extractable Units**:
  1. `src/lib/ChatScreens/chatScreenScreenshot.svelte.ts` + `ScreenshotSelectionBar.svelte` — Move L300–328, L536–557, L2501–2683, L2778–2812 (`FONT_SIGNING_HOLD_MS`, selection mode, abort controller, `capturingSelection`, `screenShot`).
  2. `src/lib/ChatScreens/chatScreenNav.svelte.ts` + `ChatNavBar.svelte` — Move `navAnchor`, `ownedJump`, `stopOwnedJump`, `settleImages`, `scrollToMessageId`, `scrollToChatTarget`, `stepMessage`, `jumpToTop`, `jumpToTurn` (L219–227, L611–662, L785–1069) and `<nav data-chat-nav>` (L2849–2898) + 6-way `NewMessageButton.svelte` (L2701–2777).
  3. `src/lib/ChatScreens/chatScreenSend.svelte.ts` (or `chatSendController.svelte.ts`) — Pure/controller factory for `sendTail`, `sendMain`, `sendDraftMessage`, `sendConsumed`, `holdsUserMessage`, `offerLoreStop`, `reroll`, `rerollByRemoval`, `unReroll`, `sendChatMain`, `abortChat`, plus shared `ensureLorePreflight` / `ensureDynamicSlotPreflight` / `ensureFullChatForReroll` helpers eliminating the 4×/2× duplication (L1349–2392).
  4. `src/lib/ChatScreens/chatScreenHooks.svelte.ts` — Draft & BTW hook state/actions (`draftEdited`, `confirmDraftLoss`, `runDraftHook`, `discardDraft`, `chooseBtwHook`, `runPickedBtwHook`, `runBtwHook`, `dismissBtwResult`, `btwPicker`, `btwResults`; L286–292, L1166–1334).
  5. `src/lib/ChatScreens/ChatComposerMenu.svelte` — Dropdown menu (`openMenu`, L3269–3471), receiving action callbacks + derived booleans (`canContinue`, `screenBusy`, `memoryMenuKind`, `bindingIncomplete`).
  6. `src/lib/ChatScreens/textareaAutoSize.ts` — Reusable `resizeTextarea`, `scheduleTextareaResize`, `observeTextareaWidth` (L2424–2499) — possibly a Svelte attachment `{@attach autoSizeTextarea}` matching `keepClear` conventions!
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `observedTranscript` + `windowEnd` + `loadPages` + `followSendTail` under one reactive owner (or one `transcriptWindow.svelte.ts` module tested as a unit) — splitting `followSendTail` from `observedTranscript` risks snapping `windowEnd` back onto a historical row during tail install!
  - Keep the exact DOM grid structure, CSS classes (`default-chat-screen`, `chat-screen-content-width`, `chat-screen-bars`, `button-icon-send`, `chat-process-stage-<n>`), `keepClear` attachments, and `Chat` greeting `<Chat idx={-1}>` placement inside `DefaultChatScreen.svelte` to preserve `src/styles.css`, hotkeys, and custom CSS compatibility.
  - Keep `sendConsumed` synchronous-consumption boundary unbroken (zero awaits between consuming composer input and calling `sendChatMain`).
- **Proposed File & Directory Structure** (matching `src/lib/ChatScreens/` conventions):
  ```text
  src/lib/ChatScreens/
  ├── DefaultChatScreen.svelte            (~650–850L thin shell, composer markup, transcript wiring)
  ├── ChatNavBar.svelte                   (~80L)
  ├── NewMessageButton.svelte             (~70L, data-driven map replacing 6× branches)
  ├── ScreenshotSelectionBar.svelte       (~55L)
  ├── ChatComposerMenu.svelte             (~200L)
  ├── chatScreenScreenshot.svelte.ts      (~240L)
  ├── chatScreenNav.svelte.ts             (~300L)
  ├── chatScreenHooks.svelte.ts           (~200L)
  ├── chatScreenSend.svelte.ts            (~700L; later split reroll vs send if still >500L)
  ├── textareaAutoSize.ts                 (~55L)
  └── (existing 9 DefaultChatScreen.*.test.ts + harness stay valid unchanged)
  ```
- **Dependencies Before vs After**:
  - Before: `ChatScreen.svelte` → `DefaultChatScreen.svelte` (`89` internal imports).
  - After: `ChatScreen.svelte` → `DefaultChatScreen.svelte` (`~30` imports) → focused leaf controllers/components; `chatScreenSend.svelte.ts` absorbs `loreOverrides`, `dynamicSlotGuard`, `loreBudgetStop`, `rerollCandidates`, `rerollHistory`, `serverCommands`, `process/index.svelte`; `chatScreenScreenshot.svelte.ts` absorbs `html-to-image`, `screenshot*`, `withFileSrcFetch`, `downloadFile`.
- **Circular Dependency Prevention Strategy**: Controllers use `create*(deps)` factory injection (matching existing repo pattern: `createComposer`, `createSendDrafts`, `createInputTranslation`, `createInputHookRuns`, `createSendAborts`, `createRerollHistory`!). Zero imports from `.svelte` back into controllers; use `import type` for `ChatRef`, `SendDraft`, `InputHook`, `Message`.
- **Preserving Existing Public APIs**: Zero prop changes to `DefaultChatScreen.svelte` (`ChatScreen.svelte` untouched). All `data-*` selectors, CSS class names, `aria-label`s, and `defaultChatScreenHarness.ts` mounting remain identical. Fix the nested `<button><Button>` at L3624–3634 in a separate trivial PR (don't bundle markup fixes with extractions).
- **Phased Extraction Sequence** (small, low-conflict PRs given `14c/100c` churn!):
  1. `textareaAutoSize.ts` + `NewMessageButton.svelte` (zero-risk warmup, proves harness stays green).
  2. `chatScreenScreenshot.svelte.ts` + `ScreenshotSelectionBar.svelte` (cleanest isolated island; verify `DefaultChatScreen.screenshot.test.ts`).
  3. `chatScreenNav.svelte.ts` + `ChatNavBar.svelte` (isolated navigation/jump state; verify `DefaultChatScreen.controls.test.ts` + `messageJump.test.ts`).
  4. `ChatComposerMenu.svelte` + `chatScreenHooks.svelte.ts` (verify `btw` + `drafts` suites).
  5. `chatScreenSend.svelte.ts` — **last and smallest sub-steps**: (5a) deduplicate preflight helpers (`ensureFullChatForReroll`, `checkDynamicSlotPreflight`), (5b) move `reroll`/`rerollByRemoval`/`unReroll`, (5c) move `sendTail`/`sendMain`/`sendDraftMessage`/`sendConsumed`/`sendChatMain` while passing `followSendTail` as an injected callback.
- **Tests to Reinforce Beforehand**:
  - Add a mounted test checking `followSendTail` + `observedTranscript` interaction across a detached-window send followed by immediate reactive flush (if not already explicitly covered).
  - Add focused unit tests for `chatScreenSend`'s deduplicated dynamic-slot tail-signature guard and `chatScreenScreenshot`'s cancel-during-font-prep signing hold.
- **Phase-by-Phase Verification Methods**: Per V1: `pnpm check:changed`, `pnpm --silent test:agent src/lib/ChatScreens src/ts/process/rerollCandidates.test.ts`, `pnpm --silent test:agent --changed`, affected Playwright specs (`e2e/chatBinding.spec.ts`, `e2e/perChatSends.spec.ts`, `e2e/draftCard.spec.ts`, `e2e/rerollCandidates.spec.ts`, `e2e/transformAndWindowedSeam.spec.ts`, `e2e/multiClientGeneration.spec.ts`), `pnpm check:tests`, and `pnpm check:docs` after updating `docs/structure/chat-screen.md`.
- **Anticipated Side Effects & Rollback Procedures**: Factory closures passing getters (`() => chatKey`, `() => chatShown`, `() => currentChatRef()`) must preserve Svelte 5 rune reactivity without reading stale captured values or firing accidental `$effect` tracking across `untrack` boundaries. Every phase is an isolated PR revertible with `git revert`.
- **Tradeoffs / Drawbacks of Separation**: Extra factory `deps` interfaces (matching existing `createComposer`/`createInputTranslation` boilerplate), more files in `src/lib/ChatScreens/` (already 80+ files — consider a `src/lib/ChatScreens/screen/` subfolder if desired, though flat sibling files match repo convention unless owner agrees). Slightly longer cross-file jumps when tracing a send end-to-end vs fewer merge conflicts and tighter context reads.
- **Expected Agent Efficiency Gains** (`[E]`): Cuts `DefaultChatScreen.svelte` from `~46k` est. tokens to `~10–14k` est. tokens (`~70–78%` reduction) and slashes `fanOut` from `89` to `~30`. Screenshot, nav, menu, and hook edits drop to `2–8k` tokens each and stop colliding with send/reroll edits.

### 11. Scoring Breakdown

| Dimension | Category                     | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                                                                    |
| --------- | ---------------------------- | ------- | ------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity | Responsibility entanglement  | 25      | **21** | High       | `[J]` 6+ orthogonal concerns across 5+ guide owners (shell, windowing, jumps/nav, composer/translation, draft/BTW hooks, send/reroll state machine, screenshot export). Band 20–25.                         |
| Necessity | Change frequency & growth    | 20      | **20** | High       | `[M]` `30d=70`, `90d=165`, `100c=14`, `net30d=+1,383`, `net90d=+2,509` — extreme churn, hottest UI file in repo.                                                                                            |
| Necessity | Function complexity          | 15      | **10** | High       | `[M]` 6 leaf fns > 100L (`sendMain` 203L/cyc=61/cog=87, `scrollToChatTarget` 186L, `reroll` 152L, `sendChatMain` 141L, `rerollByRemoval` 121L, `screenShot` 114L). Band 10–12 (`6+ leaf fns > 100L`).       |
| Necessity | Dependencies & coupling      | 15      | **14** | High       | `[M]` `fanOut=89` (87 value), `cochangeDistinct90d=714`, `fanInProd=1`, acyclic. Hub/bottleneck band 13–15.                                                                                                 |
| Necessity | Agent navigation cost        | 15      | **12** | High       | `[E]` `~46,111` est. tokens (40k–60k Very high band 10–12), 6 scattered `onDestroy` calls, invariants spread across 5+ guides.                                                                              |
| Necessity | File size                    | 10      | **6**  | High       | `[M]` `3,800` lines (`3,000–3,999: 6`).                                                                                                                                                                     |
| **Total** | **Necessity**                | **100** | **83** | **High**   | `21+20+10+14+12+6 = 83`.                                                                                                                                                                                    |
| Risk      | Data consistency & loss risk | 25      | **19** | High       | `[J]` Coordinates draft journal, `sendDrafts` idempotency, `rerollHistory.restore`, `sendTail` peek/install, `loreBudgetWarnOff`, unload holds; not the durable DB engine itself. Top of 15–19.             |
| Risk      | Shared state & side effects  | 20      | **19** | High       | `[M]` `49` mutable / `91` rune bindings (`81` `moduleState`), 21 try/catch, `ResizeObserver`, `Audio`, `html-to-image`/canvas, `withFileSrcFetch`. Band 16–20.                                              |
| Risk      | Lack of tests                | 20      | **7**  | High       | `[M]` **9** `DefaultChatScreen.*.test.ts` suites (`8,075L`, `~215` cases) + `rerollCandidates.test.ts` + 13 e2e specs; documented browser gaps for screenshot cancel/scroll and reverse-flex nav. Band 4–7. |
| Risk      | Async & order dependencies   | 15      | **14** | High       | `[M]` `27` async fns, `66` awaits, `displayGeneration`/`navigationGeneration`/`ownedJump`/`rerollAwaitsHello`/60s font hold/`observedTranscript` ordering. Band 13–15.                                      |
| Risk      | Impact on external APIs      | 10      | **3**  | High       | `[M]` `fanInProd=1` (`ChatScreen.svelte`), `0` exports; CSS/hotkey selectors form an implicit contract. Band 3–4.                                                                                           |
| Risk      | Circular dependency risk     | 10      | **1**  | High       | `[M]` Acyclic (`inAnyEdgeSCC=[]`).                                                                                                                                                                          |
| **Total** | **Risk**                     | **100** | **63** | **High**   | `19+19+7+14+3+1 = 63`. Priority **P0** (`Necessity >= 80`, extreme churn).                                                                                                                                  |
