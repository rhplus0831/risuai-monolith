# Chat Transcript: Rows, Scrolling, Message Row, Editors

## Scope

- Owns the transcript below `DefaultChatScreen.svelte`: the keyed rows and their mount hold, the reader lock, scroll
  anchors, the message row and its body, and the message editors.
- See [chat screen](chat-screen.md#scope) for composers, jumps and screenshots, [UI and theming](ui-theming.md#scope)
  for popups and the sidebar, [CBS rendering](cbs-rendering/display.md#display) for parsing and styles,
  [chat store](chat-store.md#chat-writes) for writes and [chat pipeline](chat-pipeline.md#flows) for sends.

## Files

### Transcript rows and the mount hold

- `src/lib/ChatScreens/Chats.svelte`: hand-mounted keyed rows, the mount hold, the reader lock, opening reveal,
  containment, and trimming. Read its header and `updateChatBody`, `lockRowsAboveView`, and `whenRendered`.
- `src/styles.css`: `.default-chat-screen.chat-opening`, `chat-row-held`, `chat-row-pending`, `chat-row-locked`, and
  `.chat-message-container.far` turn transcript opening and row state into layout, touch handling, and visibility.

### Transcript scrolling

- `Chats.svelte`: `latestAnchor`, `followsLatest`, `keepRowHeight`, and `settleRowHeight` own scroll following and
  remount correction. See `setOpeningScrollGuard` and `release` for input during an opening and `openInlineEditor` and
  `closeInlineEditor` for editor scroll restoration. See [fork chat scroll](../reports/surveys/fork-chat-scroll.md) for
  browser observations.

### Message row

- `src/lib/ChatScreens/Chat.svelte`: one message row, its theme branches, controls, and display and streaming props.
  Start at `updateRow` for in-place row changes and `minorIconButtonsBody` for the memo action. On a windowed chat,
  `displayPrePass` can load the whole chat before it evaluates display CBS
  ([CBS display](cbs-rendering/display.md#display)). To keep a row's mount cheap, its action icons are static markup
  (the `lucideIcon` snippet) and it holds a `StreamingPrePass` only while it streams.
- The greeting row (`firstMessage`) shows the toggle that `DefaultChatScreen` wires through
  `onToggleFirstMessageDisabled`. It dims the body while `firstMessageDisabled` holds and disables the toggle while the
  row's rerolls are disabled or `screenBusy` holds. The write is under [chat screen flows](chat-screen.md#flows).
- `src/lib/ChatScreens/ChatBody.svelte`: sanitized body rendering. Read its component contract for abort, retry, pending
  and held bodies, and `whenRendered` for render settlement. An older page can move the local offset of a row with a
  stable message id and absolute index. Its body keeps the render and reads the current offset for later stages. Pending
  renders retain the DOM until settlement unless the displayed body changes.
- A streaming row reuses settled blocks through `StreamingRenderCache`
  ([CBS display](cbs-rendering/display.md#display)). On remount, a finished row that the component contract admits
  reuses its sanitized HTML from `finishedRows`, and only while `Chat.svelte`'s `displayCbsReady` holds
  ([CBS caches](cbs-rendering/display.md#caches)).
- `TranslationStatus.svelte` follows `bodyRoot`, outside it ([translation](translation.md#stored-display-and-edits)).
- `src/lib/ChatScreens/TransitionImage.svelte`: cross-fades the selected character's portrait for `ChatScreen.svelte`
  and `ResizeBox.svelte`, not for rows. See `processSrc` for stale source handling.
- `src/lib/ChatScreens/messageCopy.ts` starts a rich clipboard write on click (`copyMessage`). The item waits for
  raw-stream history, Markdown and images. Images that fail or whose server is not allowed drop out. Cancel stops
  preparation. At ten seconds the HTML falls back to escaped text if ready, otherwise the copy fails. Browsers without
  rich copy use `writeText`.
- `src/lib/ChatScreens/messageSelection.ts`: `trackMessageSelection` and `takeMessageSelection` retain selected body
  text through the message actions popup.

### Message editors

- `Chat.svelte` owns original and translation editing, automatic popups, and `clickToEdit`. Start at
  `startOriginalEdit`, `loadTranslationForEdit`, and `saveTranslationEdit`. See [Editor viewport](#editor-viewport) for
  scroll restoration and [State](#state) for draft retention. Automatic popups settle through `startPopupEditorSession`
  ([dialogs](ui-theming.md#dialogs-popovers-and-portals)); see `openAutoPopupMessageEditor` for when a popup's text is
  saved or kept in the draft.
- `src/lib/ChatScreens/messageEditPopup.ts` owns automatic-popup eligibility and stable inline height.
- `src/ts/storage/messageEditorDrafts.svelte.ts` owns retained drafts. See
  [chat-store draft lifetime](chat-store.md#message-editor-drafts) for eviction and deletion behavior.

## Flows

- Rows: `DefaultChatScreen` → `Chats` → `Chat` → `ChatBody`. The tree above it and the first greeting's row (`idx: -1`)
  are under [chat screen flows](chat-screen.md#flows).
- The [screen](chat-screen.md#transcript-window) supplies `loadPages` and `windowEnd`. By default `Chats` counts
  backward from that end or the last held row. A fold takes precedence and includes the fold row plus up to `loadPages`
  preceding rows.

### Opening and scrolling

- `updateChatBody` treats a nonempty window with all new keys as an opening. It estimates a viewport of up to six newest
  rows (`firstStage`). Once those render or after 3 s, `startDeferredArming` schedules up to `ROW_BATCH_SIZE` older rows
  from `mountBatch` per frame, nearest the view first. A replacement opening or teardown discards unmounted rows
  (`cancelDeferredRows`).
- In parallel, `startReveal` blocks scroll input and `advanceReveal` shows the rendered prefix newest first, waiting for
  in-view images. At 1.2 s the mask lifts even if the newest row is pending. Its anchor stays protected until first
  render. The mount timer is independent.
- After reveal, `scheduleRelease` lays out up to six ready held rows per frame. The scroll gate stays through the last
  batch's layout commit. Reader scrolling pauses the next batch. See the
  [warm switch measurements](../reports/measurements/client/warm-chat-switch-2026-12-12.md).
- Wheel, touch move, pointer down or a diff that changes the set of shown rows arms the remaining relevant rows
  immediately (`armDeferredRowsNow`). Capture, `suspendTrim` and `Chats.whenRendered` also end the reveal and lay out
  held rows. [Screenshots](chat-screen.md#screenshot-export) await every mounted body. A
  [jump](chat-screen.md#message-jumps) awaits only its target body.
- `trimWindow` asks `onTrim` to shrink an oversized window on an append at the bottom. Keep `CHAT_ROW_CAP` rows or the
  visible rows plus one scroll step, whichever is larger. An editor in a row that would be dropped blocks it.
- `Chats` owns anchors and reply-stream following. `DefaultChatScreen` uses `followsLatest` for swiped rerolls. A
  notification's [openRoute](app-shell.md#router) sets `ShowLatestMessageStore` even for an open chat. The screen goes
  through `scrollToBottom` if newer rows are hidden, otherwise through `scrollToLatestMessage`.

### Row actions

- The memo action in `Chat` checks that the row belongs to the open chat, consumes the last usable selection for its
  `data-memo-source`, and passes the chat ref, message ID, and text to `MemoPanel`. `messageSelectionSource` keys the
  selection by character, chat, and message because branches can share message IDs.
- `rm` calls `removeFromMessage`, which pins the chat and captures later IDs, reading the full chat only for a missing
  suffix. A cut of the entire held tail first pages in the preceding rows.
- Shift-click removes the message and every later one without a prompt. Otherwise `settings.ui.askRemoval` asks to
  confirm, and with `instantRemove`, a long press, or a comment's remove button, `alertSelect` offers cancel, this
  message, or this message and every later one. Before `removeMessages`, both paths recheck the row target, the chat
  owner, the message, locks, and `isChatBusy`.
- Disable Message and Cut Messages for AI patch the held row by ID. During a local reply stream, bookmark previews use
  their held rows and leave the window in place. An expanded bookmark outside the window shows plain text until its
  position is known, so CBS and row actions always have a valid message index.
- Branching pins and loads the full source before copying through the target message. A local stream in a window uses a
  detached read so the source keeps its live text. It refuses unsaved changes or an older copy.
- The branch keeps memos and the character version pin (`characterVersionId`), drops `pinned`, `oocLog` and
  `oocSegment`, and appends a disabled branch marker. `trimBranchMemory` keeps SupaMemory and legacy HypaMemory cursors
  through the cut, including greeting and chat-start markers, leaving the source summaries intact. See
  [createInheritingChat](structured-memory/lifecycle.md#copies-and-branches) for receipt removal and record transfer.
- The branch marker opens its active source at the cut. `openBranchSource` loads a window around that message if
  necessary, rechecks the selection after each read, and folds only the opened source with the cut in view.
- While the held window lacks the newest rows (`chatWindow(...).hasNewer`), `Chats` gives no row the reroll controls
  (`rerollRowId`), since the tail is not loaded. A press counts only on the row that has them.
- Adding a bookmark pins the target chat across the name prompt. Before writing, `Chat.svelte` rechecks the chat owner
  and message. It sends only the message ID it adds or removes (`patchChatList`) and merges the name by that ID.

### Editor viewport

- Original and translation editor opens call `Chats.openInlineEditor` through the row's callback. Both record the row's
  top or that the reader is at the bottom. Automatic popups pass `reveal: false` so the underlying textarea stays in
  place. Inline editors reveal their textarea when it fits.
- Closing calls `closeInlineEditor` before the new height settles. A save can remount `Chat`, so the replacement
  instance completes the same hold. Only the last editor opened can restore the saved place. Reader input that moved the
  transcript, an active anchor, or a restore that would clip another editor takes precedence.

## State

- `Chats.svelte` keeps row heights (`rowHeights`), holds, locks, and anchors per mount. The row remount counters
  (`ReloadChatPointer`, `reloadChatKey`) are under [UI state](ui-theming.md#state). The row pre-pass runs on mount and
  on GUI refresh. A chat switch leaves the departing row's reload counters in place until teardown.
- On the rendered translation path, `Chat` retains an explicit toggle or retranslation across body remounts and window
  index changes. A different character, chat, message (index for an unidentified row), or auto-translate flag resets the
  choice. A retranslation ends with other text, preset or languages, a saved edit, or its translation turned off.
  Automatic cache checks stay with the body. See [rendered translation](translation.md#rendered-translation).
- While a generation writes a message, a translator that costs money (`isExpTranslator`) waits for its last text on
  every device that shows the row: `Chat`'s `streaming` then includes the lock of another device's generation and the
  time until the last text has come (`unfinished`, from `Chats`). A free one translates each part that a watching device
  receives.
- The draft store keys original and stored-translation text by chat ref, message ID, and editor kind. Original reply
  drafts also key by selected candidate and generation. See `resolveEditorKind` for the move into the first candidate
  slot. `BookmarkList` passes `bookmarkMessageId` so a preview shares its message's original draft.
- Rendered-translation drafts keep the cache key, partial edits the source target and range identity, both the candidate
  and generation. Open original and partial edits follow a continue, not a reroll (`followContinue`).
  `alternateReplyKey` covers new or lost candidate IDs, `partialDraftKind` range matching.
- `trimInactiveDrafts` caps rendered-translation and partial drafts together at eight inactive drafts per message and
  evicts by last text write. Mounted holders stay outside that budget.
- A successful save consumes the draft. Explicit translation Cancel discards it. Original-message Cancel keeps changed
  text for reopening in the transcript and discards it in a bookmark preview. See `cancelOriginalEdit` and
  `cancelTranslationEdit`.

## Coupling

- [UI chat screen](chat-screen.md#chat-screen): `DefaultChatScreen` supplies the row window and uses the transcript for
  jumps and screenshot capture.
- [CBS rendering](cbs-rendering/transforms.md#display-transform): a locked whole reply keeps its rendered body. This
  generation hold is separate from the layout hold for rows mounting above the view.
- [Chat writes](chat-store.md#chat-writes) and [translation editing](translation.md#flows): row saves use the captured
  chat and message or the captured translation target.
- [Chat navigation](chat-screen.md#chat-navigation): `findVisibleMessageIndex` in `chatNav.ts` reads each row's
  `data-chat-index`, which `Chat.svelte` sets, with `-1` for the greeting.
- `handleButtonTriggerWithin` and `handleFormTriggerWithin` dispatch [command jobs](scripts-triggers.md#command-jobs) to
  the captured chat. Only started or replayed jobs trigger a row reload, preserving input after a refusal.
- For the `lastMemory` line see `memoryBoundary` in `Chat.svelte`. The row's `memoryReceipt` snippet mounts
  [MemoryReceiptLine](structured-memory/read.md#receipts) for eligible Structured Memory replies.

## Invariants

- Keep the structural effect independent of per-chunk text. Only the active row processes a stream chunk, and only the
  mounted window subscribes to row identity. See `updateChatBody` for chat and message identity, including missing and
  repeated message IDs, `createRow` for remounts and in-place `Chat.updateRow` calls, and `rowRoot` for why no two rows
  share a parent effect.
- The reader lock preserves the last measured row height through a scroll. The observer skips the locked size for both
  `rowHeights` and containment estimates. See `lockRowsAboveView` and the containment observer for the reads and
  [the CSS rule](#transcript-rows-and-the-mount-hold) for bottom alignment.
- Keep `Chat.svelte`'s `isInteractiveBodyTarget` distinction. A click on plain form text can open the editor when
  `clickToEdit` is enabled. A `form[risu-form]` reserves its entire body for the form.
- Preserve the [message lock and busy-chat rules](ui-theming.md#invariants) and the
  [busy-screen rule](chat-screen.md#invariants). A refused save keeps the draft open. An original-text save passes its
  draft's `textExpectation`. While the outside-change notice shows, it passes the shown message's instead, so Save
  accepts that text and still refuses a further change. Rendered-translation Save holds its guard through both the cache
  read and write. If Save discovers a cache value different from the draft's base, it updates the overwrite notice and
  requires a fresh Save.

## Recipes

- Change message rendering by tracing `DefaultChatScreen` props through `Chats.updateChatBody` and `createRow` to `Chat`
  and `ChatBody`. Verify streaming, reroll, the first greeting, and custom HTML manually.
- Change editor positioning through the row callbacks in `Chat.svelte` and [Editor viewport](#editor-viewport). Check
  both inline and popup saves at the bottom and with the viewport starting inside a long row.

## Tests

- Focused: `pnpm --silent test:agent src/lib/ChatScreens`. No transcript tests are in the slow tier.
- `pnpm --silent test:agent --e2e e2e/serverTransform.spec.ts` covers rendering and whole replies held through the
  generation tail. `e2e/transformAndWindowedSeam.spec.ts` exercises prepend, resize and suffix deletion after a jump.
- `src/lib/ChatScreens/tests/chatsRowsHarness.ts` supplies a reverse scroller and mock intersections.
  `chatsRowsFixtures.svelte.ts` stubs `Chat` and the stores. The opening and scroll suites drive animation frames with
  fake timers. The scroll suite supplies its own resize observer.
- `Chats.wholeReplyHold.test.ts` drives lock and release with job-event fixtures. `Chat.interactions.svelte.test.ts`
  exercises row commands, streaming bookmarks and removal of a whole held tail.
- `ChatBody.svelte.test.ts` settles mocked `ParseMarkdown` promises by text. Use `Chat.draft.test.ts` and `Chat.test.ts`
  for remount retention and outside writes, and `messageSelection.test.ts` for selection capture and consumption.
  `Chat.controls.test.ts` covers the windowed display pre-pass, `finishedRows` admission, clipboard timing and
  cancellation, and icon markup parity with the `@lucide/svelte` components. `Chats.rows.opening.svelte.test.ts` covers
  per-frame mounting, layout and scroll interruption between batches.
- `util/playwright/measureChats.mjs` measures production row counts, memory, and streaming cost.
- `docs/reports/surveys/fork-chat-scroll/probeChatScroll.mjs` prints positions through openings, writes and streams.
  `probeEditorOpen.mjs` and `probePopupSave.mjs` in that directory assert position through inline and automatic popup
  editing. Happy-dom supplies no real layout.
- In headed Chrome with native wheel input (2026-11-22), a late 600 px image above the viewport shifted it 600 px before
  the reader lock and 0 px with the lock.
- Not tested: the original editor's round trip through the Settings branch in `src/App.svelte`, phone browser text
  selection for a memo, and transcript pixel anchoring and opening reveal in Firefox and Safari. A manual Chrome script
  is the coverage for pixel anchoring across far and near row toggles.

## Known Hazards

### Limitations

- A locked row can stay locked until the next touch when two fingers start on one node that a re-render detaches. A
  visible locked row whose remount settles in the quiet window after the last scroll event grows from its bottom at
  release instead of keeping its top. Decision: owner accepted both as edge cases (2026-11-22).
- Browsers without `align-content` on block boxes clip a locked row at the bottom and shift its content at release.
  Decision: the reader lock replaced the deferred `scrollend` anchor restoration (`0aad24ce5`); a height-sum correction
  overcorrected incremental input in Chrome (2026-11-22).
- A write that replaces every visible row key is taken for an opening and anchors to the newest row. A size change
  during another row's remount can get a partial correction. A scroll write in the remount task can bypass its
  correction. Decision: left by the scroll fixes of 2026-11-18,
  [report](../reports/surveys/fork-chat-scroll.md#10-fixes).
- Containment can clip a far row's fixed-position or overflowing custom content. Leave near rows and the transcript
  ancestor uncontained. Decision: `src/styles.css`, `.chat-message-container.far`.
- `checkIfAtBottom` in `Chats.svelte` reads layout when the transcript needs to decide whether to follow. Decision: chat
  rendering perf series and slice 3f (2026-10-14, 2026-10-16), Audit Findings and Performance Leftovers,
  [archive](../archived-plan/README.md); Found Issues Clearance (owner, 2026-11-09).

### Gotchas

- The pre-pass uses the row's role and [absolute position](chat-store.md#selection). A local offset shift alone leaves
  its output in place. Appends can still rerender older messages that read history or the total count, including
  `{{lastmessageid}}` and seeded picks.
- The reader lock covers eligible near rows above the view at its first pass. Near rows are those the containment
  observer sees within two viewport heights. A row that crosses above it later can still grow during the scroll. A
  scrollbar drag takes no lock. Growth within an in-view row moves content below the growth point, for example when
  `{{raw::...}}` or `checkImg`'s `.root-loaded-image` has no reserved height.
- A transcript scroll-animation jump reproduces with real wheel input. CDP-dispatched wheel events lack the native
  animation.
- `Chat.svelte`'s row icons are copies of `@lucide/svelte` 1.65.0 markup, so a package upgrade does not change them. An
  upgrade that changes Lucide's markup fails the parity test in `Chat.controls.test.ts` until the snippet follows.
