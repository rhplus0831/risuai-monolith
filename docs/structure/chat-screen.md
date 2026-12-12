# Chat Screen: Composer, Navigation, Screenshots

## Scope

- Owns:
  - the chat screen around the transcript: `ChatScreen` and `DefaultChatScreen` layout and the transcript window,
  - the composers and their Stop, busy and send-key controls,
  - the context meter,
  - message jumps and chat navigation,
  - the greeting row's screen controls,
  - screenshot export.
- Paths:
  - `src/lib/ChatScreens/{ChatScreen,DefaultChatScreen,ClosedChatScreen,ContextMeter,RemoteSendMarker,InputHookPicker,HandoffControls}.svelte`
  - `src/lib/ChatScreens/{messageJump,chatNav,composerPlaceholder,screenshotSelection,screenshotCapture,screenshotExport}.ts`
  - `shared/greetings.ts`
  - Use `pnpm docs:owner <path>` for individual files.
- Not here:
  - [Transcript rows, scrolling, the message row and its editors](chat-transcript.md#scope).
  - The sidebar, dialogs and layers, editor drafts, GUI primitives, the character catalog and theme →
    [UI components and theming](ui-theming.md#scope).
  - The send path → `chat-pipeline.md`.
  - Chat selection and the held window → [chat store](chat-store.md#selection).

## Files

Look for component contracts in their `<script>` headers and module contracts in file headers or export comments.

### Chat screen

- `src/lib/ChatScreens/ChatScreen.svelte`: chat layout, custom background, and popup stacking context
  ([portals](ui-theming.md#dialogs-popovers-and-portals)).
- `src/lib/ChatScreens/DefaultChatScreen.svelte`: home/playground/closed-chat selection, composers and menus, and the
  transcript window (`loadPages`, `windowEnd`, `pageHistory`, `onTrim`). Its header defines the
  `chat-screen-content-width` contract with `src/styles.css`, which also styles the `metatron` cards.
- `pageHistory` grows the mounted window inside the held slice first. Past its edge it pages the next older or newer
  server slice through `loadChatWindow` ([selection](chat-store.md#selection)). Each request batches whole scroll steps
  up to 80 rows or one larger step (at most 2000 rows), subject to the server byte budget. Only one step is revealed at
  a time. A null `windowEnd` means the last held row. `hasNewerMessages` also checks the slice's newer flag when the
  screen remounts.
- Full hydration of a historical slice preserves its mounted end by message id before the row diff. Revealing an
  existing tail must not unmount a row whose Remove subsequent action is awaiting that load; a new append still returns
  the window to the tail.
- `src/lib/ChatScreens/ClosedChatScreen.svelte`: the selected character's closed-chat screen and its last selected chat
  button.
- `src/lib/ChatScreens/messageJump.ts`: `runMessageJump`. See [Message jumps](#message-jumps).
  `src/lib/ChatScreens/chatNav.ts`: the visible-row lookup, step targets and turn number of
  [Chat navigation](#chat-navigation).
- `src/lib/ChatScreens/screenshotSelection.ts`: row keys, ranges, and `screenshotSelectionWindow`. See
  [Screenshot export](#screenshot-export) for its callers.
- `src/lib/ChatScreens/screenshotCapture.ts` (`prepareScreenshotCapture`) prepares fonts and captures rows.
  `src/lib/ChatScreens/screenshotExport.ts` plans canvas pages and composes downloads.
- `src/lib/ChatScreens/composerPlaceholder.ts`: main placeholder. `DefaultChatScreen.svelte` owns the Main, Translation,
  and Draft textareas. `createComposer` in `src/ts/process/composerDrafts.svelte.ts` owns text and files.
  `src/ts/process/inputTranslation.svelte.ts` owns translation and key routing. See `bindingIncomplete` for the
  read-only and setup rules.
- `src/lib/ChatScreens/RemoteSendMarker.svelte` shows the sender's selected host above the composer and opens the Device
  Link controls ([remote send](network-jobs.md#remote-send)).
- `src/lib/ChatScreens/InputHookPicker.svelte`: BTW hook choice from the composer menu. See `showDraft` for the Draft
  textarea's visibility and [Input hooks](chat-pipeline.md#input-hooks) for ownership of the results.
- `src/lib/ChatScreens/HandoffControls.svelte` renders handoff and take-back beside Stop from the screen's followed job
  ids; presence, target selection, and requests belong to [network jobs](network-jobs.md#generation-job-client). See
  [Other UI](ui-theming.md#other-ui) for the app-mounted generation progress window.

### Context meter

- `src/lib/ChatScreens/ContextMeter.svelte`: the composer's context line and popover. See `estimateBasis`,
  `displacement`, `position`, `SPLIT_GROUPS`, `SPLIT_FROM`, and `chipLine`. The meter colors for lore, character, and
  memory are fixed across themes in `src/styles.css`.
- The [quiet-thread chip](structured-memory/threads.md#chip-and-popover) sits beside the meter and can show when the
  meter is off.
- The popover's `loreBudgetWarnOff` toggle also controls the chat's lore budget send stop
  ([chat pipeline](chat-pipeline.md#send)). Its memory switch shares `setChatMemoryEnabled` with the sidebar.

## Flows

- `App` mounts `ChatScreen`, which wraps `DefaultChatScreen`. See [Transcript flows](chat-transcript.md#flows) for the
  row chain.
- First greeting: rendered as a separate `Chat` with `idx: -1`. The chat screen, prompt assembly, the CBS registry,
  triggers (`v2GetFirstMessage`), regex `repeatBack`, the HTML export, branch view and HypaV3 modal
  (`src/ts/characters.ts`, `src/ts/gui/branches.ts`, `src/lib/Others/HypaV3Modal/utils.ts`) resolve it through
  `shared/greetings.ts`. The screen uses `greetingText` for the row and `greetingIndex`, `nextGreetingIndex`, and
  `previousGreetingIndex` for navigation.
- The greeting row's toggle (`onToggleFirstMessageDisabled`) flips the chat's `firstMessageDisabled` through
  `setChatMeta`, refused while the screen or chat is busy. Prompt assembly then leaves the greeting out
  ([server generation](server-generation.md#prompt-job-execution)).
- Dismissing creator notes sets `removedQuotes` only when the chat follows the main card. For a pinned chat,
  `DefaultChatScreen` remembers the pin and displayed character together. Dismissing the main card's fallback notes
  while a snapshot loads or is unavailable leaves the notes visible when the snapshot arrives or the user switches to an
  unpinned chat.

### Composer controls

- The screen's `stoppable` uses its own abort controller and followed job ids for the selected chat. Its `processStage`
  falls back to that chat's foreign job during a remote send. While this Stop is absent, `foreignStoppable` uses either
  a foreign mark or a running feed job in that chat. Its `chat-process-stage-<n>` ring takes the feed stage, so it stays
  uncolored for a mark alone. The loading label follows `loadingJobChats`.
- `reroll` rechecks the chat and reply after waiting for the connecting feed's hello. The removal path holds the
  page-close warning until the restore decision. See [Reroll](chat-pipeline.md#reroll) and
  [Unload](resource-sync.md#unload).
- While only a window of the chat is held, `reroll`, `unReroll`, and `screenShot` first call `ensureFullChatLoaded` and
  recheck the selected chat after it.
- Restoring a journaled send checks its user message id through `loadChatMessageRows` and `heldMessageById`. An
  unavailable read keeps the draft and retry id. Attachment previews share the bounded `getInlayObjectUrl` cache and
  leave missing files removable.
- A send from a detached older window (`chatWindow(...).hasNewer`) goes through `sendTail` after a checked flush. Its
  `peek` reads only the last stored row for an empty Send, so a refusal, a declined _says nothing_ or a Draft hook
  leaves the reader's window. Its `install` puts the bounded live tail in place (`ensureChatTailLoaded`,
  [selection](chat-store.md#selection)) just before a send consumes its input, and the transcript follows it
  (`followSendTail`). `sendMain`, `sendDraftMessage` and `sendChatMain` give the order and the rechecks on that tail.
- When a refresh or job copy replaces a detached window's rows, `observedTranscript` keeps the reader's end on its
  message by id.
- Empty Send rechecks the same submission after the placeholder prompt or a change in the tail. Text, commands and
  attachments added during the wait belong to the next send.
- Send Draft captures the main, Draft and translation fields and the ordered attachment list before loading a pinned
  character version or installing the tail. Each wait rechecks `displayGeneration`. Closing and reopening the same chat
  cancels the pending send. Only fields that still match the captured values clear on submission.
- Empty Continue targets the latest eligible reply (`continueTurn` in `shared/eligibleHistory.ts`). It skips comments
  including branch links and disabled rows, stops at a history reset and stays unavailable after a user turn.
- The HypaV2 menu can open the alert while `memoryEditorWriteFence` is active. It initializes missing `hypaV2Data` only
  if the sidebar's memory write fence allows it.
- `bindingIncomplete` makes the main, Draft, and translation composers read-only while preserving their focus and text.
  Draft Enter opens setup only when `draftSendDisabled` is false.
- The main, Draft and translation key handlers take `resolveSendKeyMode(settings.ui, isMobileDevice())` from
  `shared/database.ts`. `isMobileDevice` also counts a coarse pointer, so a touch screen uses the mobile send key. The
  handlers belong to `src/ts/process/inputTranslation.svelte.ts`
  ([chat pipeline](chat-pipeline.md#composer-and-drafts)).

### Message jumps

- `DefaultChatScreen.svelte` claims requested jumps once the target chat is loaded, shown, and has a transcript. Search,
  bookmarks, memo source links, and Structured Memory citations all use `requestMessageJump`.
- Claimed jumps run through the screen's `scrollToMessageId` owner and suspend trims. It supplies the DOM lookups to
  `runMessageJump`, which resolves targets by id again after every await.
- Its `prepareTarget` loads the server slice around a message missing from the held window, or the chat's start for the
  greeting at `-1`, through `loadChatWindow`. Jumps clear any fold and use `setWindowEnd` to mount at most 200 rows
  instead of the whole history. A rejected or refused window read returns `loadFailed` and asks the user to retry. Only
  a successful lookup can report a missing message. A jump that loses the screen stops silently.

### Chat navigation

- The `data-chat-nav` bar (Top, Prev, Turn, Next, Bottom) floats over the transcript row below the banner stack on a
  shown chat outside screenshot selection, so wrapped banners never overlap its controls.
- Every control runs through `scrollToChatTarget`, the owner a claimed jump also uses. A press stops a running jump, and
  the same chat and owner rechecks follow every await. Top targets the greeting. Bottom loads the newest server slice
  and clears `windowEnd`.
- Prev, Next and Turn address positions in the whole chat (`totalMessages` from `chatWindow`). A target outside the held
  slice loads a slice of at most 200 rows around it through `loadChatWindow`. Turn asks through `alertInput`.
- `navAnchor` records the row the last move reached, so the next step continues from it. A scroll of 2 px or more, a
  changed slice, or a failed move clears it, and steps fall back to the row nearest the viewport's top
  (`findVisibleMessageIndex` reads the rows' `data-chat-index`).

### Screenshot export

- Screenshot opens selection mode in `DefaultChatScreen.svelte`. The scroller captures row clicks and form submits
  before they reach row controls. `src/styles.css` dims the rows and disables content pointer events. The screen
  provides its selection set (`provideScreenshotSelection`), and `Chat.svelte` reads it through
  `readScreenshotSelection` to set `data-screenshot-selected`, so a remounted row keeps its mark.
  `screenshotSelection.ts` defines keys and Range behavior.
- `screenShot` loads the full chat, clears `windowEnd`, and passes `capture` to `Chats.svelte`. See `screenShot`'s
  comment for the render wait and cancellation, and the `capturingSelection` effect for appends. Cleanup restores a
  historical end by message id before restoring the scroll offset. `untilAborted` releases mount and font waits and
  `composeScreenshot` checks the signal between rows and pages. Switching chats or unmounting the screen aborts the
  capture.
- Font preparation may still be reading files after cancellation. A nested `withFileSrcFetch` keeps asset fetches signed
  until it settles or `FONT_SIGNING_HOLD_MS` elapses. See [asset sources](assets.md#asset-sources) for
  `SCREENSHOT_CAPTURE_OPTIONS` and the signing scope.

## State

- The context meter reads the newest valid `generationInfo.context` (`shared/contextReport.ts`), with a fallback to
  legacy counts; a window that cannot prove the newest report shows it as not loaded
  ([chat pipeline](chat-pipeline.md#gotchas)). The occupied share includes the report's separate `toolSchemas` and
  `interceptions` costs. `estimateBasis` does not track edits to Request Rules, so the meter shows their cost once a new
  report arrives.
- A draft on a partial tail needs the digest of history before the last reply. Unless the held rows contain an
  `allBefore` cutoff, `readChatHistoryDigest` requests it at the held revision through
  [chatRows](server-resources.md#read-budget). The meter reuses the answer as the draft changes and hides the estimate
  while local writes are pending, the chat is behind the server, or the digest cannot be verified.
- The context meter reads the current algorithm and switch from the chat's list entry and settings (`memoryNow`).
  `reportedNow` uses the last report's coverage only while the same algorithm is enabled. `memoryTaskStatus` is live and
  separate from that report. See `reportMemory` and `chipLine` for how a Structured Memory retry takes over the failure
  word.

## Coupling

- [Send and reroll](chat-pipeline.md#send), [input hooks](chat-pipeline.md#input-hooks), and
  [job following](network-jobs.md#generation-job-client) drive the composer and its Stop controls. The meter reads the
  [context report](chat-pipeline.md#context-report) and [memory task state](memory.md#state).
- The screen's popovers and dialogs follow [Dialogs, popovers, and portals](ui-theming.md#dialogs-popovers-and-portals).
  The context meter's memory switch and the HypaV2 fence are shared with the [sidebar](ui-theming.md#sidebar).
- Shared UI rules (theme tokens, chat writes through the chat module, locked messages, HTML boundaries) are in
  [UI invariants](ui-theming.md#invariants).
- The held window and its refreshes, which replace a detached window's rows in place, are in
  [chat store](chat-store.md#summaries-and-refresh).

## Invariants

- `DefaultChatScreen` derives `screenBusy` from `$localSends`, generation state and hook runs. That state disables the
  transcript reroll arrows and side menu's Continue and Reroll. Enter in Draft shares the Send Draft button's
  `draftSendDisabled` guard. Handlers still check at dispatch. Ctrl+M and the move-to-trash action show `chatGenerating`
  when their guard blocks them.

## Recipes

- Add a composer button in the composer row of `DefaultChatScreen.svelte`. Follow
  [Composer controls](#composer-controls) and
  [Dialogs, popovers, and portals](ui-theming.md#dialogs-popovers-and-portals).

## Tests

- Focused: `pnpm --silent test:agent src/lib/ChatScreens`, plus
  `src/ts/{messageSearch,chatLoadPages,screenshotCaptureCache}.test.ts` for the logic outside that folder.
- `slow`: none in this guide's paths.
- `e2e` for the chat screen: `e2e/chatBinding.spec.ts` (incomplete-binding mark, composer placeholder and readonly
  state, setup dialog), `e2e/openChat.spec.ts` (closed chat), `e2e/perChatSends.spec.ts` (per-chat Stop and stages),
  `e2e/refusedData.spec.ts` (refused chat badge and banner export), `e2e/multiClientGeneration.spec.ts` (Continue before
  a branch link, including the streamed reply in a second tab).
- `src/lib/ChatScreens/tests/contextMeterHarness.ts` mounts the meter for the three `ContextMeter*.svelte.test.ts`
  suites, installs fake timers, and stubs the chip's rectangle (happy-dom has no layout). Each suite mocks `authFetch`
  for the count route: each count is one request the test answers when it chooses, so fake timers and deferred answers
  drive the debounce and the races.
- `DefaultChatScreen.controls.test.ts` and `DefaultChatScreen.foreignProgress.test.ts` mock the screen's children. The
  controls and `DefaultChatScreen.drafts.test.ts` suites cover sends from a detached window. `tests/ChatsStub.svelte`
  supplies the transcript's follow, reveal, and hold interfaces.
- `screenshotExport.test.ts` fakes canvases (happy-dom has no 2D context), counting sizes, draws, and releases.
- `DefaultChatScreen.screenshot.test.ts` uses `tests/ChatsStub.svelte` to supply newest-first `.risu-chat` rows and
  mocks the export plan and capture.
- `DefaultChatScreen.controls.test.ts` covers a requested jump from a partial window, including read failures and a
  missing target. `messageJump.test.ts` drives the helper.
- `DefaultChatScreen.controls.test.ts` mounts `CreatorQuote` to check dismissal on the main card and on pinned chats
  with loading, failed, missing and loaded snapshots.
- Not tested in the browser: screenshot failure and cancellation scroll restoration, the notice for partial downloads,
  and selection marks, touch taps, and custom-CSS rows. The mounted screen test covers window restoration and the wait
  clearing on cancellation before any downloads.
- Not tested in the browser: the chat navigation bar over a real reverse-flex scroller.
  `DefaultChatScreen.controls.test.ts` covers it in happy-dom.

## Known Hazards

### Limitations

- Screenshot export's renderer peak grows with row count despite bounded pages: html-to-image creates per-row clone,
  SVG, and decoded-image garbage that the browser reclaims lazily. Per-page releases do not bound this peak; reducing
  copied custom properties needs pixel comparisons. Decision: measured miss recorded 2026-11-09
  ([audit](../reports/measurements/client/screenshot-memory-2026-11-09.md)).
- From a detached older window the side menu's Continue stays disabled (`canContinue`), and reroll, unReroll,
  screenshots and slash commands load the whole chat. Decision: Windowed Chat Completion (Limitations).

### Gotchas

- `ContextMeter.svelte`'s `estimate` counts displaced old history; for an ordinary next send with nonempty user and
  reply messages, the next report's kept message count is the previous kept count + 2 minus that displacement, because
  `DefaultChatScreen.svelte` sends a new user message and the previous reply joins history.
