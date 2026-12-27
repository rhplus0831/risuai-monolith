# Chat Screen: Composer, Navigation, Screenshots

## Scope

This guide covers chat layout, the mounted transcript window, composers, Stop and busy states, the context meter,
message jumps, navigation, greeting controls, automatic suggestions and screenshot export.

- For row rendering, scrolling and message editors see [chat transcript](chat-transcript.md#scope).
- For the sidebar, dialogs, editor drafts and themes see [UI components and theming](ui-theming.md#scope).
- Follow a submitted send in [chat pipeline](chat-pipeline.md#send) and the held window in
  [chat store](chat-store.md#selection).

## Files

### Chat screen

- `src/lib/ChatScreens/ChatScreen.svelte` selects the layout from the theme and the
  [effective character](characters-modules.md#character-versions), applies the custom background, adds
  `risu-main-stage`/`risu-stage-chat` for Aurora, and isolates the chat's stacking context under
  [popups](ui-theming.md#dialogs-popovers-and-portals). Within it the bars above the transcript lie over the emotion
  window (`ResizeBox.svelte`) and beside the side menu's arrow (`chat-screen-bars` in `src/styles.css`).
- `src/lib/ChatScreens/DefaultChatScreen.svelte`: home/playground/closed-chat selection, composers and menus, and the
  [transcript window](#transcript-window) (`loadPages`, `windowEnd`, `pageHistory`, `onTrim`). Its header defines the
  `chat-screen-content-width` contract with `src/styles.css`, which also styles the `metatron` cards and Aurora markers
  (`.risu-chat-composer`, `.risu-chat-input-bar`, `.risu-chat-menu-toggle`, `chatPinnedToBottom`/`.risu-chat-pinned`,
  `fitChatMenu`/`--risu-chat-menu-room`).
- For [onboarding](ui-theming.md#dialogs-popovers-and-portals), `DefaultChatScreen.svelte` auto-launches
  `onboardingModalStore.open` once per `chatKey` (`autoLaunchedOnboardingChats`) on open, loaded, empty, non-playground
  chats with settled effective card state, and mounts the pending banner (`.risu-card`), menu item, and
  `OnboardingFloatingButton`.
- Until the selected chat loads, the screen shows loading or `selectedLoad.error` with `retrySelectedChatLoad`.
- `src/lib/ChatScreens/ClosedChatScreen.svelte` reopens the last selected chat.
- `src/lib/ChatScreens/messageJump.ts`: `runMessageJump`. See [Message jumps](#message-jumps).
  `src/lib/ChatScreens/chatNav.ts`: the visible-row lookup, step targets and turn number of
  [Chat navigation](#chat-navigation).
- `src/lib/ChatScreens/screenshotSelection.ts`: row keys, ranges, and `screenshotSelectionWindow`. See
  [Screenshot export](#screenshot-export) for its callers.
- `src/lib/ChatScreens/screenshotCapture.ts` (`prepareScreenshotCapture`) prepares fonts and captures rows.
  `src/lib/ChatScreens/screenshotExport.ts` plans canvas pages and composes downloads. Vite resolves the image library's
  resource cache to `src/ts/process/files/htmlToImageDataUrl.ts` ([asset sources](assets.md#asset-sources)).
- `src/lib/ChatScreens/composerPlaceholder.ts`: main placeholder. `DefaultChatScreen.svelte` owns the Main, Translation,
  and Draft textareas. `createComposer` in `src/ts/process/composerDrafts.svelte.ts` owns text and files.
  `src/ts/process/inputTranslation.svelte.ts` owns translation and key routing. See `bindingIncomplete` for the
  read-only and setup rules.
- `src/lib/ChatScreens/RemoteSendMarker.svelte` shows the sender's selected host (including connecting while
  `feedConnecting` is true) above the composer and opens the Device Link controls
  ([remote send](network-jobs.md#remote-send)).
- `src/lib/ChatScreens/InputHookPicker.svelte`: BTW hook choice from the composer menu. See `showDraft` for when the
  Draft textarea is mounted, `draftCardShown` for when its card is displayed and
  [Input hooks](chat-pipeline.md#input-hooks) for ownership of the results.
- `src/lib/ChatScreens/HandoffControls.svelte` renders handoff and take-back beside Stop from the screen's followed job
  ids; presence, target selection, and requests belong to [network jobs](network-jobs.md#generation-job-client). See
  [Other UI](ui-theming.md#other-ui) for the app-mounted generation progress window.

- `src/lib/ChatScreens/Suggestion.svelte` owns [automatic suggestions](#automatic-suggestions).

### Context meter

- `src/lib/ChatScreens/ContextMeter.svelte`: the composer's context line and popover. See `estimateBasis`,
  `displacement`, `position`, `SPLIT_GROUPS`, `SPLIT_FROM`, and `chipLine`. The meter colors for lore, character,
  memory, and dynamic are fixed across themes in `src/styles.css`.
- The [quiet-thread chip](structured-memory/threads.md#chip-and-popover) sits beside the meter and can show when the
  meter is off.
- The popover's `loreBudgetWarnOff` toggle also controls the chat's lore budget send stop
  ([chat pipeline](chat-pipeline.md#send)). Its memory switch shares `setChatMemoryEnabled` with the sidebar. A live or
  failed task keeps the line visible without a report or memory, and the popover's live task block calls
  `cancelMemoryTask`.
- Opening the popover on a Structured Memory report reads titles with `readStructuredMemoryContents`
  (`omitWriter: true`). The meter and Preview share
  [MemoryManifest](structured-memory/read.md#page-selection-and-slot-reports).
- `dynamicSection` sizes the text sent apart because it can change every send: `lore.cache.tail` plus
  [`memory.dynamic`](structured-memory/read.md#state), from `dynamicSlotFigures` (`shared/contextReport.ts`). Both stay
  in the section rows, while the bar and legend split their clamped shares into a striped `dynamic` segment right before
  history (omitting the legend count when `memory.dynamic` is unknown). A Structured Memory report without
  `memory.dynamic` shows no total or share.
- With the report's `dynamicSection`, the block adds `src/lib/Others/DynamicSectionDetails.svelte`: the action and
  reason, the compaction's effect, the snapshot, the memory and lore split, each limit against the policy the send
  recorded, inactive lore and the estimated cache expiry. `dynamicSectionRows` builds the rows from the report alone, so
  a later settings change rewrites no past request. A limit that was off, a field an older report lacks, and an unknown
  count each have their own wording and never read as 0. The prompt inspector shows the same rows.
- [Dynamic section compaction](#dynamic-section-compaction) is the block's control for a compaction a person asks for.

## Flows

- `App` mounts `ChatScreen`, which wraps `DefaultChatScreen`. See [Transcript flows](chat-transcript.md#flows) for the
  row chain.
- First greeting: rendered as a separate `Chat` with `idx: -1`. The chat screen, prompt assembly, the CBS registry,
  triggers (`v2GetFirstMessage`), regex `repeatBack`, the HTML export, branch view and HypaV3 modal
  (`src/ts/characters.ts`, `src/ts/gui/branches.ts`, `src/lib/Others/HypaV3Modal/utils.ts`) resolve it through
  `shared/greetings.ts`. The screen uses `greetingText` for the row and `greetingIndex`, `nextGreetingIndex`, and
  `previousGreetingIndex` for navigation. On a pinned chat the arrows require the resolved snapshot, even while the
  screen displays the main card as a fallback.
- Moving or deleting an alternate greeting (`setGreetingRowKeys` in `CharConfig.svelte`) renumbers `fmIndex` in the
  chats that follow the main card, loaded or not. Each keeps its greeting, or gets the first message when that greeting
  is deleted. The server takes no edit of a chat in the trash, so a restored one can open with another greeting.
- The `@@is_greeting` lines of the card's own lore follow too (`renumberGreetingLines`). A deleted greeting leaves `-1`,
  which no chat has. Texts that call `{{firstmsgindex}}` stay as written. `noticeGreetingUses` names both in one dialog,
  each name once while the editor is open. Module lore, chat lore and chat overrides keep their numbers.
- The greeting row's toggle (`onToggleFirstMessageDisabled`) flips the chat's `firstMessageDisabled` through
  `setChatMeta`, refused while the screen or chat is busy. Prompt assembly then leaves the greeting out
  ([server generation](server-generation.md#prompt-job-execution)).
- Dismissing creator notes sets `removedQuotes` only when the chat follows the main card. For a pinned chat,
  `DefaultChatScreen` remembers the pin and displayed character together. Dismissing the main card's fallback notes
  while a snapshot loads or is unavailable leaves the notes visible when the snapshot arrives or the user switches to an
  unpinned chat.

### Transcript window

- `loadPages` counts messages to render. The initial size and scroll step come from `shared/chatLoadPages.ts`. A null
  `windowEnd` means the last **held** row. `hasNewerMessages` also checks `chatWindow(ref)?.hasNewer` so the
  latest-message button works after a remount in an older slice.
- `pageHistory` reveals one step inside the held slice first. At its edge, `loadChatWindow` requests older or newer rows
  in whole steps up to 80 rows or one larger step (at most 2000 rows), subject to the server byte budget.
  `navigationGeneration` discards a late read after a jump or screen change.
- `Chats` reports `revealing` and `holding` to the screen. Opening suppresses scroll paging, and held rows block older
  paging. On a nonempty chat, `holdGreeting` keeps the greeting and creator notes out of layout during either wait
  except for jumps and screenshots. See [transcript flows](chat-transcript.md#flows).
- `observedTranscript` preserves the reader's end by message id when a refresh, job copy or full load replaces a
  detached slice. A full load must keep a row mounted while its Remove subsequent action awaits that load. A new append
  on the live tail clears `windowEnd`.

### Composer controls

- The screen's `stoppable` uses its own abort controller and followed job ids for the selected chat. Its `processStage`
  falls back to that chat's foreign job during a remote send. While this Stop is absent, `foreignStoppable` uses either
  a foreign mark or a running feed job in that chat. Its `chat-process-stage-<n>` ring takes the feed stage, so it stays
  uncolored for a mark alone. The loading label follows `loadingJobChats`.
- `reroll` rechecks the chat and reply after waiting for the connecting feed's hello. The removal path holds the
  page-close warning until the restore decision. See [Reroll](chat-pipeline.md#reroll) and
  [Unload](resource-sync.md#unload).
- While only a window of the chat is held, `reroll`, `unReroll`, and `screenShot` first call `ensureFullChatLoaded`.
  They then recheck the load result, the chat's owner and the selected chat. Both rerolls also recheck the busy state.
- Restoring a journaled send checks its user message id through `loadChatMessageRows` and `heldMessageById`. An
  unavailable read keeps the draft and retry id. Attachment previews share the bounded `getInlayObjectUrl` cache and
  leave missing files removable.
- From a detached window (`chatWindow(...).hasNewer`), `sendTail` checks the flush. For empty Send its `peek` reads only
  the last stored row. An early refusal, a declined _says nothing_ or a Draft hook leaves the window in place. Before
  consuming input, `install` loads the [bounded tail](chat-store.md#selection) with `ensureChatTailLoaded` and
  `followSendTail` follows it. See `sendMain`, `sendDraftMessage` and `sendChatMain` for rechecks.
- After the placeholder prompt or a change in whether the tail calls for the placeholder, empty Send rechecks the same
  submission. Text, commands and attachments added during the wait belong to the next send.
- Send Draft captures the main, Draft and translation fields and the ordered attachment list before loading a pinned
  character version or installing the tail. Each wait rechecks `displayGeneration`. Closing and reopening the same chat
  cancels the pending send. Only fields that still match the captured values clear on submission.
- The side menu's `canContinue` requires a live tail with at least two held rows. Empty Continue targets the latest
  eligible reply in that tail (`continueTurn` in `shared/eligibleHistory.ts`). It skips comments including branch links
  and disabled rows, stops at a history reset and stays unavailable after a user turn. With input or files, also those
  still on their way, the menu checks the physical last row and the job continues the new input.
- The Draft card sits in the composer block directly above the main row, so a fixed composer keeps both in view. It is
  displayed only with Draft text, a running Draft hook or the focused Draft textarea (`draftCardShown`). Otherwise a
  chat with a Draft hook shows the main box alone.
- `sendMakesDraft` tells when the main Send runs the Draft hook. The button then reads Create Draft and the card's
  Recreate button, which calls `sendTranslated`, is enabled. A leading `/` keeps the Send icon.
- `hookDrafts` keeps the hook's last result per chat. A Draft with other text (`draftEdited`) asks before a new run or
  Discard. The [stored text](draft-recovery.md#composer-api) remembers an unchanged one (`hookDraft`).
- A finished hook moves focus into the Draft (`focusDraftForReview`). Send Draft and Discard return it to the main box
  (`focusMainAfterDraft`). Focus held outside the composer stays there. A touch device moves focus only from a composer
  textarea.
- `bindingIncomplete` makes the main, Draft, and translation composers read-only while preserving their focus and text.
  Draft Enter opens setup only when `draftSendDisabled` is false. Discard is disabled.
- All three boxes use `handleComposerKeydown` with `resolveSendKeyMode` from `shared/database.ts`. `isMobileDevice`
  selects the mobile shortcut for a mobile platform or a coarse primary pointer, regardless of viewport width. See
  [composer shortcuts and translation](chat-pipeline.md#composer-and-drafts).
- Send from the main or translation box uses `sendTranslated`. Like `sendContinue`, it goes through `submitTranslated`
  and waits for pending reverse translation. A suggestion's immediate send asks first when the main or translation box
  holds text or files are attached or on their way (`confirmSuggestionSend`), then uses `send`. A yes counts for what
  the question named: it asks again once a file has failed or come in as text, or for text it did not name. The Draft
  shortcut and button use `sendDraft`.
- All of these also wait for files on their way into the composer (`attachFiles`, counted per chat from the pick or
  paste). `createInputTranslation` holds one send, and the last press counts. It goes out once the awaited translation
  and files are in, and Continue then rechecks `canContinue`. A line of slash commands (`isCommandLine`) takes no file
  and works on the chat as it is at the press, so it waits only for a translation that fills the main box.
- Any other change that `getSubmission` compares (display, owner, binding, character version, hook, the three texts,
  files), a file added after the press or one that fails ends a waiting send. A toast (`onSendEnded`) says so, except
  after the person's own change to the message (`withdrawSend`), the X below or a failure with its own dialog.
- After 300 ms a status line counts the files and says when a message waits for them (`messageHeld`), which a press that
  only makes a Draft does not claim. Its X (`dropFiles`) stops the uploads and ends the send, so a hanging upload never
  blocks the composer. A waiting send holds the [page-close warning](resource-sync.md#unload).

### Composer restoration

`createComposer` in `src/ts/process/composerDrafts.svelte.ts` reconciles the mounted screen with the
[journal rows](draft-recovery.md#composer-api). The module header covers hand-off timing and remounts.

- If typing starts before `restore` displays a stored draft, `putComposer` with `unseen` moves that draft to recovery
  and shows a notice. Restoring a failed send, a closed screen or the text beside a landed send also preserves another
  tab's newer draft. Otherwise the latest edit wins.
- On return from Settings, the composer adopts the other window's saved text or clears if that window sent or cleared
  it. `fileTyped` first preserves local edits in recovery unless they came from that window (`theirs`), it continued
  editing them, a listed draft already contains them, or a new user message starts with or equals the text
  (`isSentText`).
- When another window takes the row while the box still shows the text, drop it only on an exact match to a message sent
  elsewhere (`sentElsewhere`).
- If a failed send actually landed, `besideSent` keeps only unsent content. An editable row's `state` identifies a
  whole, unchanged restoration so the original stays cleared.

### Automatic suggestions

- On a `localSends` reservation, `Suggestion.svelte` snapshots `suggestionInputs` across remounts when possible. These
  are the last ten rows, the effective character and persona names, binding IDs, prompt and submodel. Without a snapshot
  it clears stored suggestions on load or at the start. At the end, changed or unreadable inputs or a stale chat clear
  the list. An unchanged, nonempty list costs no write or request.
- The [server runner](server-generation.md#prompt-job-execution) clears stored suggestions in the same write that
  appends the input or reply, even if the sending tab closes. A tab observing the job through the
  [generation badge](chat-pipeline.md#state) waits for completion and any pending chat refresh before requesting
  suggestions. A request interrupted by that job or a chat switch queues once for the same owner across remounts.
- `requestSuggestions` pins the chat through the answer. When `heldTail` lacks rows, it tries a
  [detached read](chat-store.md#selection) before a full load. A translation or memory save can advance the revision
  without invalidating the inputs or stored list. Verifying an answer after a revision change re-reads a detached tail
  and never forces a full load.
- A token cutoff prevents storage. The strip names the setting to raise until another device stores a list. The page
  remembers that request (`cutOffRequests`), and a mount or a reservation without a reply does not send it again.
  Changed inputs, a changed prompt preset and the refresh button do.
- Both prompt formats omit paired `<Thoughts>` blocks, comments and hidden keys while retaining the original rows for
  comparison. `suggestionBatch` numbers short, single-line options for one translation. If numbering or line boundaries
  change, the strip translates options separately. The send button uses the original text.

### Message jumps

- `DefaultChatScreen.svelte` claims requested jumps once the target chat is loaded, shown, and has a transcript. Search,
  bookmarks, memo source links, and Structured Memory citations all use `requestMessageJump`.
- Claimed jumps run through the screen's `scrollToMessageId` owner and suspend trims. It supplies the DOM lookups to
  `runMessageJump`, which resolves targets by id again after every await.
- Its `prepareTarget` loads the server slice around a message missing from the held window, or the chat's start for the
  greeting at `-1`, through `loadChatWindow`. Jumps clear any fold and use `setWindowEnd` to mount at most 200 rows
  instead of the whole history. A rejected or refused window read returns `loadFailed` and asks the user to retry. Only
  a successful lookup can report a missing message. A jump that loses the screen stops silently.

### Dynamic section compaction

The meter's dynamic block mounts `DynamicCompactionPanel.svelte` under the report's rows, keyed by the newest report.
`src/ts/process/dynamicCompaction.ts` calls `server/src/routes/dynamicSection.ts` (`DYNAMIC_COMPACTION_PATH`,
`shared/dynamicCompaction.ts`). No route calls a model or writes a chat, record, lorebook or memory. Each changes only
the in-memory [section store](dynamic-prompt.md#dynamic-section-placement).

- The preview (`GET`) shows what the last send committed: now, updates, outdated text, inactive lore, and the candidate
  base of that send's latest valid items (`DynamicSectionPlan.compacted`) with the space freed (now minus candidate,
  never the whole patch). Without a held section, candidate, smaller candidate or assumed lifetime, it says so and
  disables that action.
- `POST` `now` puts the candidate in place (`compactNow`). The next send transmits it, or rebuilds from its own latest
  items when they changed, as one compaction (`reason: "compact"`, `requested: "now"`, `before` the last sent section's
  figures). A failed send keeps it. `expiry` schedules a compaction for the first send after `committedAt + cacheTtlMs`
  (`requested: "expiry"`). That send, any new base of the chat first, or a cancellation (`DELETE`) ends the schedule.
- The preview's `stamp` is the store's stamp with `chatSourcesFingerprint` (`server/src/prompt/dynamicSources.ts`): the
  chat row (ignoring display-only memory receipt patches), its prompt-relevant Structured Memory records (pages
  including trash, events, threads and facts, ignoring `memory_runs` logs) and the lore sources. Any commit, compaction,
  schedule change or write to one of them makes a late or second confirmation 409 `stale`. While a job holds the chat,
  `POST` and `DELETE` get `busy`, since a send that took the schedule carries it out. Refusals show inline; failures use
  `alertError`.
- A send records `loreSourcesFingerprint` (character, modules, enabled modules, personas, lorebook settings) at its
  start with its candidate. When they differ now, the preview marks `sourcesChanged` and `now` is refused.
- The panel notes each state it reads for its report (`noteDynamicCompaction`). The meter then shows the next send's
  estimate beside the measured headline and dynamic total, minus the waiting compaction's freed text tokens, until a
  newer report. A past request's report is never rewritten; the next one carries the manual reason
  (`dynamicSectionRows`). A restart empties the store, so the preview has nothing until the next reply.

### Chat navigation

- The `data-chat-nav` bar (Top, Prev, Turn, Next, Bottom) floats over the transcript row below the banner stack on a
  shown chat outside screenshot selection, so wrapped banners never overlap its controls. `settings.ui.chatNavStyle`
  selects top-right horizontal (`top-right`, default) or right-center vertical (`right-middle`) placement.
- Every control runs through `scrollToChatTarget`, the owner a claimed jump also uses. A press stops a running jump, and
  the same chat and owner rechecks follow every await. Top targets the greeting. Bottom loads the newest server slice
  and clears `windowEnd`.
- Prev, Next and Turn address positions in the whole chat (`totalMessages` from `chatWindow`). A target outside the held
  slice loads a slice of at most 200 rows around it through `loadChatWindow`. Turn asks through `alertInput`.
- The button to the latest message (`settings.ui.newMessageButtonStyle`) shows for an unread append or a detached
  window, but not over the open chat menu. Its places suit a composer with one line. What a fixed composer block holds
  beyond that, except for its line of chips, lifts those at the bottom (`lift`) and by half the one in the middle. They
  stand outside the block, which is only as wide as the chat column.
- `navAnchor` records the row the last move reached. The next step reuses it only for the same chat and owner, slice
  start and size, visible index and less than 2 px of scroll. Otherwise `findVisibleMessageIndex` reads
  `data-chat-index` on the visible row nearest the viewport's top.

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

- The context meter reads the newest valid `generationInfo.context` (`shared/contextReport.ts`) on a live tail. Only a
  complete chat can fall back to legacy counts. A detached window or partial tail without a report shows “not loaded”.
  The occupied share includes the report's separate `toolSchemas` and `interceptions` costs. `estimateBasis` does not
  track edits to Request Rules, so the meter shows their cost once a new report arrives.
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
  The context meter's memory switch is shared with the [sidebar](ui-theming.md#sidebar).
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

- `Suggestion.svelte.test.ts` covers suggestion requests and refusals. `e2e/perChatSends.spec.ts` checks concurrent
  chats.

- Focused: `pnpm --silent test:agent src/lib/ChatScreens`, plus
  `src/ts/{messageSearch,chatLoadPages,screenshotCaptureCache}.test.ts` for the logic outside that folder.
- `slow`: none in this guide's paths.
- Browser tests include `e2e/chatBinding.spec.ts` (incomplete binding, placeholder, read-only composer and setup),
  `e2e/openChat.spec.ts` (closed chat), `e2e/perChatSends.spec.ts` (Stop and stages), `e2e/refusedData.spec.ts` (refusal
  badge and export) and `e2e/multiClientGeneration.spec.ts` (Continue before a branch link across tabs).
- `e2e/welcomeAndChatSettings.spec.ts` covers Enter and the translation box. `e2e/transformAndWindowedSeam.spec.ts`
  covers detached Send and the unloaded report. `e2e/structuredMemoryUi.spec.ts` checks the meter's manifest.
  `e2e/draftCard.spec.ts` covers the Draft card's display, its place in a fixed composer and its focus moves.
- `src/lib/Others/tests/dynamicSectionFixtures.ts` holds reported sections (first snapshot, updates, an entry off and
  back, automatic compaction, older report) for the meter's memory suite, `dynamicSectionRows.test.ts` and the
  inspector's suite.
- `DynamicCompactionPanel.svelte.test.ts` drives the panel against a fake server behind `authFetch`. The server's store,
  plan and routes are covered in `server/src/prompt/dynamicSection.manualCompaction.test.ts`,
  `server/src/tests/dynamicSectionRoutes.test.ts` and `promptRunner.dynamicSection.test.ts`.
  `promptRunner.dynamicSectionScenario.test.ts` previews and confirms through the routes between real sends of a chat
  with memory records and lore.
- `e2e/dynamicSectionCompaction.spec.ts` sets a connection limit in Connections, then follows the meter, the panel's
  preview, schedule, cancellation and Compact now, the next send's provider body and the prompt inspector's rows.
  Refusals and a schedule that fires at expiry are covered by the server tests only.
- `src/lib/ChatScreens/tests/contextMeterHarness.ts` mounts the meter for the three `ContextMeter*.svelte.test.ts`
  suites, installs fake timers and stubs the chip's rectangle (happy-dom has no layout). The lookahead suite defers
  `authFetch` answers for count and history checks. The memory suite controls title reads.
- `DefaultChatScreen.controls.test.ts` and `DefaultChatScreen.foreignProgress.test.ts` mock the screen's children. The
  controls and `DefaultChatScreen.drafts.test.ts` suites cover sends from a detached window. `tests/ChatsStub.svelte`
  supplies the transcript's follow, reveal, hold and new-message interfaces. `ChatScreen.test.ts` covers Aurora stage
  classes; `DefaultChatScreen.onboarding.test.ts` covers auto-launch, dismissal, completed chats, and existing-chat
  banner fallback.
- `installScreenJournal` in `src/lib/ChatScreens/tests/draftBrowser.ts` gives screenshot and foreign-progress cases
  fresh journals. [`mountComposer`](chat-pipeline.md#tests) closes the journal on reload and keeps IndexedDB, Web Locks
  and simulated time.
- `screenshotExport.test.ts` fakes canvases (happy-dom has no 2D context), counting sizes, draws, and releases.
- `DefaultChatScreen.screenshot.test.ts` uses `tests/ChatsStub.svelte` to supply newest-first `.risu-chat` rows and
  mocks the export plan and capture.
- The controls suite mounts `CreatorQuote` for the main card and pinned snapshots and checks jumps from a partial
  window, including read failures and a missing target. `messageJump.test.ts` drives the helper.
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
- In a detached window Continue stays disabled (`canContinue`). Reroll, `unReroll`, screenshots and recognized
  [slash commands](chat-pipeline.md#slash-commands-and-search) except the retired `/multisend` load the whole chat.
  Decision: Windowed Chat Completion (Limitations).

### Gotchas

- `ContextMeter.svelte`'s `estimate` counts displaced old history; for an ordinary next send with nonempty user and
  reply messages, the next report's kept message count is the previous kept count + 2 minus that displacement, because
  `DefaultChatScreen.svelte` sends a new user message and the previous reply joins history.
