# Chat Transcript: Rows, Scrolling, Message Row, Editors

## Scope

- Owns the transcript below `DefaultChatScreen.svelte`: the keyed rows and their mount hold, the reader lock, scroll
  anchors, the message row and its body, and the message editors.
- Paths:
  - `src/lib/ChatScreens/{Chats,Chat,ChatBody,TransitionImage}.svelte`
  - `src/lib/ChatScreens/{messageEditPopup,messageSelection}.ts`
- Not here:
  - The chat screen, composers, message jumps, screenshots, popups, and the sidebar → `ui-theming.md`.
  - Markdown/HTML rendering internals and row stylesheets → `cbs-rendering.md`.
  - Chat writes and the editor draft store → `chat-store.md`.
  - The send path → `chat-pipeline.md`.

## Files

Each component's contract is the JSDoc block at the top of its `<script>`; a `.ts` module's is its header or the
comments on its exports. An entry names the path, its role, and the identifiers to look up there.

### Transcript rows and the mount hold

- `src/lib/ChatScreens/Chats.svelte`: hand-mounted keyed rows, the mount hold for rows added above the view, the reader
  lock, reveal, containment, trimming, and `whenRendered`. Its header owns the structural-effect and hold rules.
- The reader lock (`lockRowsAboveView`): at a scroll's first wheel, touch move or scroll key, rows whose top is above
  the view (the straddling row included) keep their last `ResizeObserver` height. `chat-row-locked` (`src/styles.css`)
  aligns their content to the row's bottom and clips it at the top, so late images, re-renders and far-row estimates
  grow upward, as at rest in this reversed scroller. The rows are released with the held rows after the scroll.
- A locked size is never recorded (`rowHeights`, the containment estimate). An anchor, a capture, an editor on the row,
  or a remount correction unlocks the row first. Measured in headed Chrome with native wheel input (2026-11-22): a late
  600 px image above the view moved the reader 600 px before, 0 px after.

### Transcript scrolling

- A jump caused by rows mounting above the view is the hold in
  [Transcript rows and the mount hold](#transcript-rows-and-the-mount-hold), not this section.
- `Chats.svelte` owns scroll anchors and reply-stream following. `DefaultChatScreen` follows a swiped reroll, while
  `openRoute` asks the screen to reveal the newest message even when its chat was already open
  ([app shell](app-shell.md)).
- Scroll input releases the anchor (`release`), except while an opening still hides its newest row; a sideways wheel is
  not input. An anchor whose row left the DOM falls to `latestAnchor()`.
- A row whose `Chat` is mounted again keeps its height until the new instance has rendered, then its top is put back
  (`keepRowHeight`, `settleRowHeight`). The height comes from a per-row `ResizeObserver` and the offset from scroll
  events: a layout read at the remount sees a row already collapsed and sets off the browser's scroll anchoring. The
  browser's anchoring stays on (no `overflow-anchor` rule) and holds a reader through other growth. Measurements and the
  cases left: [fork chat scroll](../reports/surveys/fork-chat-scroll.md).
- Opening a message or translation editor, the automatic popup included, remembers the row's top, or that the reader was
  at the bottom; an inline editor also reveals its text area when it fits. Closing restores that place through the
  row-height hold unless the reader scrolled meanwhile. The editor opened last owns the place, and a restore that would
  clip another open text area is skipped.

### Message row

- `src/lib/ChatScreens/Chat.svelte`: one message row, its theme branches, controls, and display/streaming props. Its
  memo button opens a draft linked to the message.
- `messageSelection.ts` keeps a selection inside one `data-memo-source` span for 10 s as popup or touch can collapse it.
- `src/lib/ChatScreens/ChatBody.svelte`: sanitized body rendering and parse lifecycle; its component contract owns
  abort, retry, and pending-body behavior. Permanent HTTP asset refusals skip its retries.
- `src/lib/ChatScreens/TransitionImage.svelte`: an image that drops an older `src` resolving late.

### Message editors

- `src/lib/ChatScreens/Chat.svelte` owns original and translation editing, auto-popup eligibility, and `clickToEdit`.
  `src/ts/storage/messageEditorDrafts.svelte.ts` retains original-message and stored-translation drafts across screen or
  row unmounts. It keys text by chat ref, message id, and editor kind, and drops it on owner replacement or deletion.
- An original reply's draft is also keyed by its selected candidate and generation, so it reopens only on that
  candidate. When a standalone reply gains its first candidate id, its draft follows it into that slot.
- The same store keeps the drafts of the rendered-translation editor (by captured cache key and reply) and of the
  partial-edit popover (by its source range: both neighbor hashes match, or the text is unique then and now). A reply is
  its candidate id and generation id; an id that appears or disappears on one generation keeps its drafts. At most 8
  such drafts per message stay without an open editor, least recently written dropped first.
- A bookmark preview passes the message id and shares the message's draft. Save and the user's cancel end a draft; the
  rendered-translation Save cannot overlap itself, and its overwrite notice needs a fresh click.
- `src/lib/ChatScreens/messageEditPopup.ts`: the pure eligibility and stable-height rules.

## Flows

- Rows: `DefaultChatScreen` → `Chats` → `Chat` → `ChatBody`. The tree above it and the first greeting's row (`idx: -1`)
  are under [UI flows](ui-theming.md#flows).

## State

- Row heights (`rowHeights`), holds, locks, and anchors live in the mounted `Chats.svelte` and are rebuilt on mount.
- Editor text outlives a row or screen unmount only through `messageEditorDrafts.svelte.ts`
  ([Message editors](#message-editors)).
- The row remount counter (`ReloadChatPointer`, `reloadChatKey`) is under [UI state](ui-theming.md#state).

## Coupling

- [UI](ui-theming.md#chat-screen): `DefaultChatScreen` supplies the row window, jumps, and screenshot capture.
- [CBS rendering](cbs-rendering.md): what `ChatBody` parses and the row stylesheets.
- [Chat store](chat-store.md): chat writes and the editor draft store.

## Invariants

- Message identity: `Chats` keys a row by the chat and `chatId` (a message without one by its index); see
  `updateChatBody` and the per-row effect for remount conditions. Never read every row's text in the structural effect;
  per-chunk transcript JavaScript work must not grow with mounted row count.
- `Chat.updateRow` changes only supplied position/streaming fields, `isComment`, `messageGenerationInfo`,
  `candidateCount`, `candidateIndex`, `candidateCarrier`, `rerollIcon`, or display-only `name` and `img` props;
  name/image updates never reset the `ChatBody` key.
- `Chat.svelte` `isInteractiveBodyTarget` excludes an entire `form[risu-form]` from click-to-edit, but plain form text
  still opens message editing when `clickToEdit` is enabled; preserve that distinction when changing the selector.
- The message lock and busy-chat rules for a row's controls and editors are under
  [UI invariants](ui-theming.md#invariants).

## Recipes

- Change message rendering: `DefaultChatScreen` props → `Chats.updateChatBody` (row key, mount key, and `Chat.updateRow`
  fields) → `Chat`/`ChatBody`. Verify streaming, reroll, the first greeting, and custom HTML manually.

## Tests

- Focused: `pnpm --silent test:agent src/lib/ChatScreens`.
- `slow`: none in this guide's paths.
- `e2e`: `e2e/serverTransform.spec.ts` (row render lifecycle: final render once, existing rows untouched, an open
  details stays open).
- `Chats.rows.svelte.test.ts` stands in for `IntersectionObserver` with its own `Observer` class and fakes
  `requestAnimationFrame`; its anchor cases stand in for `ResizeObserver` and report the rows' sizes (`sizes`), and end
  an opening's reveal (`endReveal`) before the reader's input.
- `ChatBody.svelte.test.ts` mocks `ParseMarkdown` as deferred parses (`hoisted.parses`) the test settles by text.
- `Chat.draft.test.ts` and `Chat.test.ts` cover an open editor's text across a row remount and an outside change of the
  stored value. Not tested: the round trip through `App.svelte`'s Settings branch, which destroys the chat screen.
- Browser scripts: `util/playwright/measureChats.mjs` checks production row counts, memory, and streaming cost;
  `docs/reports/surveys/fork-chat-scroll/probeChatScroll.mjs` prints the reader's position through openings, chat writes
  and streams (no assertions; happy-dom has no layout, so this is the check for a scroll change); `probeEditorOpen.mjs`
  beside it asserts the inline editor's open, cancel, save and two-editor cases.
- `docs/reports/surveys/fork-chat-scroll/probePopupSave.mjs` asserts the reader's place through the automatic popup
  editor's save and its close without changes.
- Not tested: selecting message text for a memo on a phone browser.

## Known Hazards

### Limitations

- The reader lock covers rows above the view at a scroll's first input only: a row that passes above the view later in
  the same scroll (toward newer messages) can still grow mid-animation and move the reader. A scrollbar drag takes no
  lock. Growth inside a row already in view moves what is below its growth point, as at rest: an image without a
  reserved size (`{{raw::...}}` with `height:auto`, `checkImg`'s `.root-loaded-image`) still pushes the text under it.
- A locked row can stay locked until the next touch when two fingers start on one node that a re-render detaches. A
  visible locked row whose remount settles in the quiet window after the last scroll event grows from its bottom at
  release instead of keeping its top. Decision: owner accepted both as edge cases (2026-11-22).
- Browsers without `align-content` on block boxes clip a locked row at the bottom and shift its content at release.
  Decision: the reader lock replaced the deferred `scrollend` anchor restoration (`0aad24ce5`); a height-sum correction
  overcorrected incremental input in Chrome (2026-11-22).
- A reader's place can still move in these cases: a chat write that returns every message without its id is taken for an
  opening (the reader goes to the newest message's start); a row that changes size in the same window as another row's
  remount gets a partial correction; a scroll written by other code in the task of a remount skips its correction.
  Decision: left by the scroll fixes of 2026-11-18, [report](../reports/surveys/fork-chat-scroll.md#10-fixes).
- A far row's fixed-position or overflowing custom content is contained while it is far. Near rows are deliberately
  uncontained; do not apply `content-visibility` to every row or to the transcript ancestor. Decision: `src/styles.css`,
  `.chat-message-container.far`.
- Pixel anchoring across far and near row toggles was checked only by a manual Chrome script, with no kept test, and the
  chat list was never driven in Firefox or Safari (far-row containment, anchoring, the newest-first reveal). A client
  JSON chat import remounts the list once, and the `checkIfAtBottom` layout read (`Chats.svelte`) remains. Decision:
  chat rendering perf series and slice 3f (2026-10-14, 2026-10-16), Audit Findings and Performance Leftovers,
  [archive](../archived-plan/README.md); Found Issues Clearance (owner, 2026-11-09).
- Older rows do not rerender merely because the chat length changes. Length-dependent CBS updates when that row next
  renders (edit, reload, remount, etc.). Decision: `docs/reports/surveys/risunest-ideas.md`.

### Gotchas

- A transcript scroll-animation jump reproduces with real wheel input; CDP-dispatched wheel events do not animate.
