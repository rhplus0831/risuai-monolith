# Chat Memos Plan

Status: first draft, 2026-11-26. Not audited. Holds the owner's answers of the same day (Owner decisions). Landed:
none.

Sources: the guides named under each slice and the source, read at `64cd37e89`; a six-question read-only fan-out over
the same commit (the registries a new chat field must join, checkpoints, copies with exports and imports, the chat
screen's bookmark and selection code, settings with the Markdown renderers, and every path a chat's fields take to a
prompt or to third-party code). Identifiers are the anchors; re-verify each cited location before editing
(STRUCTURE.md protocol step 5).

## Goal

A person keeps notes beside a chat: things worth remembering as the chat grows long, which the model never sees.

- A button on the chat screen opens the chat's memos: a list of cards, each a free text of the person's own.
- A card can point at one message of the chat. The card shows that message's first line as it is now and jumps to
  it. A button on every message adds a card that points at it, filled with the text the person had selected in that
  message.
- A checkbox in the panel chooses whether card text is shown as Markdown.
- Memos never enter a prompt. They stay when a checkpoint is loaded, go along with a copied or branched chat, and
  leave the app in an exported file only when the person says so.

Not goals: storing an excerpt of the message, tags, colors, search, manual order, a panel docked beside the
transcript, merging with bookmarks. See [Outside this plan](#outside-this-plan).

Words: the UI says **Memos** (Korean 메모). The code says `memos` and `ChatMemo`, never `note`: `Chat.note` is the
author's note, which is written into the prompt. A memo's **source** is a message it points at; a source is **gone**
when the chat holds no message of that id.

## Current State

Evidence labels: **read** (source read at `64cd37e89` and the cited identifier confirmed), **traced** (source reading
by a fan-out worker, its citations spot-checked).

- **`Chat.note` is prompt text** (read). The server's prompt assembly reads `note` as the author's note
  (`server/src/prompt/assemble.ts`; the `authornote` item in `src/ts/process/prompt.ts`), CBS and Lua read it by name,
  and `ChatNoteEditor.svelte` edits it with `setChatMeta`. The Korean catalog shows it as 작가의 노트. Nothing in the
  UI is called a memo (traced for the readers, read for the editor and the strings).
- **Chat fields are read by name on the way to a prompt** (traced). Assembly, the CBS functions, the Lua bindings and
  the RisuAccess MCP tools each pick named fields or message projections; none hands the whole `Chat` to a model.
  The CBS hosts hold a whole chat view internally, and no registered function returns it.
- **Plugins get whole chats** (traced). API 3.0 returns full `Chat` objects from `getDatabase` (unless asked for
  summaries), `getChats`, `getChatFromIndex` and the character getters, and takes them back through `setChatToIndex`,
  the character setters and `setDatabase`, diffing against a read baseline (`src/ts/plugins/apiV3/v3.svelte.ts`).
- **A new chat field must be classified in two tables** (read). `CHECKPOINT_CHAT_FIELDS`
  (`shared/chatCheckpoints.ts`) and `SETTINGS_COPY_CHAT_FIELDS` (`src/ts/storage/chatSettingsCopy.ts`) are
  `Record<keyof ChatMeta, ...>`: the type check fails until the field is listed. Checkpoint save and compose are
  generic over the table: a `keep` field is left out of the checkpoint and comes from the chat as it is at load
  (traced).
- **A map field merges per entry** (read). `CHAT_META_MERGE_KEYS` (`shared/chats.ts`) names the chat fields a `meta`
  op may `merge` into and `mergeUnset` from; the server applies both to the map as stored, also on a stale revision,
  so entries another writer added are kept and one entry is last writer wins. The client call is
  `mergeChatMeta(ref, key, entries, removals)` (`src/ts/storage/chatStore.svelte.ts`); `oocSession.svelte.ts` and
  `mcp.ts` are its callers. `setChatMeta` replaces a field as a whole.
- **The server keeps unknown chat fields and validates named ones** (read). `normalizeChatMeta`
  (`server/src/data/chats.ts`) copies every field but the forbidden ones and checks `toolCalls`, `oocLog`,
  `oocSegment` and `oocToggles`; it runs for a whole-chat write and after a `meta` op is applied. The OOC checks are
  shared functions returning an error string (`oocLogError` in `shared/ooc.ts`), which the client's
  `validateChatInput` also calls. Chat metadata is one JSON column, so a field needs no schema change (traced).
- **Summaries are explicit projections** (traced). `ChatSummary`, the server's `summaryFields` and the client's
  `metaOf` name their fields; bookmarks, memory and tool calls are not among them.
- **Copies** (traced). The side list's full copy and the message menu's branch spread the source chat's fields
  (`SideChatList.svelte`, `Chat.svelte`); the branch removes `pinned`, `oocLog` and `oocSegment`, cuts the messages at
  the chosen one and keeps their ids. `chatSettingsCopy` keeps only the fields its table marks.
- **Exports** (read). `exportChat` (`src/ts/characters.ts`) writes the whole chat object as `data` in its JSON mode
  and again, hidden, in the HTML file's `.idat` element; TXT and HTML Embed write message text only.
  `exportAllChats` writes every chat object of the character. The upstream-compatible export removes the fields in
  `METATRON_CHAT_FIELDS` (`server/src/data/upstream/exportDatabase.ts`) and reports them as excluded. Native
  backups and snapshots copy the chat rows as stored (traced).
- **Imports keep unknown fields** (traced). `importChat`'s `addChats` validates every chat with `validateChatInput`
  before the first write and removes only bindings that do not exist here; `createChat` replaces a message id only
  when it is missing or duplicated, and nothing remaps a field that names message ids. The upstream importer drops a
  malformed `toolCalls` and keeps the chat (`server/src/data/upstream/importCharacters.ts`).
- **Bookmarks are the closest feature** (read). `bookmarks` and `bookmarkNames` live on the chat; the toggle is a
  button in `minorIconButtonsBody` of `Chat.svelte`, shown under `settings.ui.enableBookmark`; `BookmarkList.svelte`
  is mounted by `App.svelte` while `bookmarkListOpen` (`src/ts/screenVisibility.ts`) is true and is opened from the
  `SideChatList.svelte` toolbar. It is not a route. It is an obstruction for `visibleChatKey`
  (`src/ts/process/chatStatus.svelte.ts`). Its jump writes the message's index to `ScrollToMessageStore`, which
  `DefaultChatScreen.svelte` turns into a message id and hands to `runMessageJump` (`messageJump.ts`); a missing id
  answers `gone` (traced).
- **Selected text is read in one place** (traced). `PartialEditController.svelte` listens to `selectionchange`, waits
  150 ms, and accepts a selection whose range lies inside the message's rendered body (`.chattext`); the row carries
  `data-chat-id`. Nothing in the repository verifies text selection on a phone browser (`ui-theming.md`, Tests).
- **`parseMarkdownSafe` renders without chat transforms** (read). It renders Markdown and sanitizes with
  `sanitizeExportHtml` (`src/ts/parser/safeHtml.ts`): no CBS, no regex scripts, no inlays, no anchors, and the
  caller may forbid more tags. It leaves `<img>` in, so a Markdown image would be fetched. `ParseMarkdown`, the chat
  renderer, runs the display transforms and is not usable for this (traced).
- **A `settings.ui` boolean needs three places** (traced). `shared/database.ts`, `SECTION_FIELDS.ui` in
  `shared/sections.ts`, and a spec in `server/src/data/normalize/ui.ts`; the tests that enumerate settings fields
  derive from `SECTION_FIELDS`. A component reads and writes it through `settings.ui` from
  `src/ts/storage/settingsViews.svelte`.

## Decisions

### The field

- **M1. Shape.** `Chat.memos?: { [id: string]: ChatMemo }` in `shared/database.ts`, keyed by a memo id the client
  makes (`v4()`).

  ```ts
  interface ChatMemo {
    text: string;
    /** Ids of messages of this chat the memo points at. The UI writes at most one. */
    messageIds?: string[];
    createdAt: number;
    updatedAt: number;
    /** Present only while pinned. */
    pinned?: true;
  }
  ```

  The comments on `note` and on `memos` each say how the two differ: `note` is the author's note and is prompt text;
  `memos` is the person's own record and no prompt, CBS, Lua or MCP reader names it.

- **M2. Limits and the validator.** A new `shared/chatMemos.ts` holds the limits and `chatMemosError(value)`, which
  answers an error string or null, in the manner of `oocLogError`:
  - `MAX_CHAT_MEMOS` = 200. The server accepts `MAX_CHAT_MEMOS + CHAT_MEMOS_CONCURRENCY_SLACK` (8), as the OOC log
    does, so two devices adding at the limit are not refused; the panel stops offering Add at 200.
  - `MAX_CHAT_MEMO_TEXT` = 10,000, counted as `text.length` on both sides so the client and the server agree.
  - `MAX_CHAT_MEMO_SOURCES` = 8; each source id a non-empty string of at most 128 characters, no id twice.
  - A memo id is a non-empty string of at most 64 characters. `createdAt` and `updatedAt` are finite numbers not
    below zero. `pinned`, when present, is `true`. A key the shape does not name is refused.

  `normalizeChatMeta` calls it for a present `memos` and throws `ResourceValidationError` with its text;
  `validateChatInput` calls it on the client.

- **M3. Writes.** `memos` joins `CHAT_META_MERGE_KEYS`. Every memo write is one `mergeChatMeta` call: adding or
  changing a memo sends its whole entry, removing one sends its id as a removal. Nothing writes `memos` with
  `setChatMeta`. Pinning and unpinning rewrite the entry with or without `pinned`.

- **M4. Never in a prompt.** No code is added that reads `memos` on the server outside `normalizeChatMeta`, the
  checkpoint table and the upstream export. A test sends a chat whose memo holds a marker string through prompt
  assembly and expects the marker nowhere in the assembled prompt.

- **M9. Not in summaries.** `ChatSummary`, `summaryFields` and `metaOf` stay as they are. The panel reads the loaded
  chat; a chat list shows no memo count.

### Checkpoints, copies, files

- **M5. Checkpoints keep memos.** `memos: "keep"` in `CHECKPOINT_CHAT_FIELDS`: loading a checkpoint leaves the memos
  as they are now. A memo whose source was written after the checkpoint then shows the source as gone (M12).

- **M6. Copies.** `memos: "drop"` in `SETTINGS_COPY_CHAT_FIELDS`. The full copy and the branch carry memos as they
  carry every field today, so they need tests and no code. In a branch, a memo whose source lies after the cut shows
  the source as gone.

- **M7. Exports.**
  - `exportChat`, JSON: when the chat holds at least one memo, a third `alertSelect` asks whether to include them,
    with "leave out" first; the written `data` is a copy without `memos` unless the person chose to include. A chat
    with no memo is not asked.
  - `exportChat`, HTML file: the `.idat` payload never holds `memos`. TXT and HTML Embed already write none.
  - `exportAllChats`: asked once when any exported chat holds a memo; the answer applies to every chat in the file.
  - Upstream-compatible export: `memos` joins `METATRON_CHAT_FIELDS`, so it is removed and reported as excluded.
  - Native backups and snapshots include memos: they are the person's own full copy.

- **M8. Imports.** A chat file's `memos` that fails `chatMemosError` is removed and the chat is imported; this is
  done in `addChats` before `validateChatInput`, and in the upstream importer beside its `toolCalls` branch, so both
  sides answer the same file the same way. A valid `memos` is kept. Source ids are not remapped when `createChat`
  replaces a message id.

- **M10. Plugins.** A plugin with database access reads `memos` in the chats it is given and may write it, as with
  bookmarks and the OOC log. No projection is added. `risuai.d.ts` documents the field.

### The panel

- **M11. Opening and layout.** `memoPanelOpen` in `src/ts/screenVisibility.ts`, re-exported from `stores.svelte.ts`,
  mounts `src/lib/Others/MemoPanel.svelte` from `App.svelte`: a modal over the transcript with a scrim, closed by its
  close button, the scrim and Escape under the rules `BookmarkList.svelte` follows. It is opened by a button in the
  `SideChatList.svelte` toolbar beside the bookmark button and by an item in the chat screen's menu
  (`DefaultChatScreen.svelte`, beside Screenshot). It is not a route. It counts as an obstruction in
  `visibleChatKey`.

  The panel shows the selected chat's memos and holds that chat's `ChatRef` from the moment it opens; when the
  selected chat becomes another, or that chat is no longer loaded, it closes. The header holds the title, one line
  saying memos are not included in the prompt, the Markdown checkbox (M13), Add and Close. Cards are listed pinned
  first, then newest `createdAt` first, ties by id. With no memo the panel says so.

- **M12. A card.** A card shows its text, its sources, and Pin, Edit and Delete.
  - Each source is one line: the speaker and the first 80 characters of the message's current `data`, whitespace
    collapsed, as plain text. Pressing it closes the panel and jumps the way a bookmark does. A source that is gone
    shows "Source message is gone" and does not jump. The memo is never removed or changed because a source is gone.
  - Edit turns the card into a textarea (`maxlength` `MAX_CHAT_MEMO_TEXT`) with Save and Cancel, and a remove button
    on each source. Save writes the entry with a new `updatedAt`; a card with empty text and no source is not saved.
    Add opens a new card in this state at the top; its `createdAt` is set at the first save.
  - Delete asks through `alertConfirm`.
  - Closing the panel while a card holds unsaved changes asks whether to discard them.
  - A refused or failed write uses the chat store's existing notices; the panel adds none.

- **M13. Markdown.** `settings.ui.memoMarkdown?: boolean`, with no default; missing reads as off. The checkbox is in
  the panel header and applies to every chat. On: a card's text is rendered with
  `parseMarkdownSafe(text, { forbidTags })` where `forbidTags` adds `img`, `picture`, `audio`, `video`, `source`
  and `track`, so no memo fetches anything. Off: the text is shown as typed, with its line breaks. In both, CBS is
  not evaluated: `{{user}}` shows as `{{user}}`.

- **M14. Adding from a message.** A button in `minorIconButtonsBody` of every message that has an id, with no
  setting. It opens the panel with a new card in the edit state whose source is that message. The card's text is the
  text the person had selected in that message, cut to `MAX_CHAT_MEMO_TEXT`, or empty.

  The selection is tracked by one module with one `selectionchange` listener on the document: it records the
  message id and the text of a non-empty selection whose two ends lie inside the same message body, and the time the
  selection was last seen. The button uses the record when it names the pressed message and was seen within the last
  10 seconds; the record is then cleared. The window exists because a press on a touch screen, or on the popup that
  holds the minor buttons on a narrow screen, collapses the selection before the click arrives. The clock is passed
  in, so tests advance it.

### Limitations

- **Two devices editing the same memo.** The later save replaces the whole card. Different memos never collide.
- **A source can be gone.** After the message is deleted, after a branch that cut it off, after loading an older
  checkpoint, or after an import replaced a duplicated message id. The card says so and stays.
- **A source line follows the message.** After an edit or a reroll the line shows the new text; the memo holds no
  copy of the old one.
- **An unsaved card is lost** when the panel closes because the selected chat changed, and on a reload. The draft
  journal does not cover it.
- **The selection window is a guess.** A selection made and dropped up to 10 seconds before the press still fills
  the card. The text is the person's to edit before saving.
- **Plugins see memos** (M10).

### Owner decisions (2026-11-26)

- Cards rather than one text. A memo points at a whole message by id and stores no excerpt; the person types any
  quote.
- Bookmarks stay a separate feature.
- Checkpoint load keeps memos.
- A settings-only copy drops memos; a branch or duplicate carries them; a JSON export asks, only when memos exist,
  with "leave out" as the default; TXT and HTML carry none.
- Markdown display is a checkbox, one for the whole app, in the panel; CBS is not evaluated.
- One source per card in the UI, stored as a list.
- A source shows one line of the message as it is now, read at display time.
- A selection made before pressing the message's button fills the new card.
- The UI name is 메모; the field name differs from `note` and both carry a comment on the difference.
- Plugins read and write memos like any other chat field (M10).
- The "all chats" export asks once for every chat, and the upstream-compatible export always leaves memos out (M7).
- At most 200 memos a chat and 10,000 characters a memo (M2).
- The panel is a modal over the transcript (M11).
- The per-message button is always shown, with no setting (M14).
- Markdown display starts off (M13).

## Rules For Every Slice

- Read `STRUCTURE.md`, then the guide of each file the slice touches (`pnpm docs:owner <path>`), with
  `pnpm docs:read`.
- A chat with no `memos` behaves as it does today: no existing test changes its expectations except where a slice
  names it.
- Hold the chat's `ChatRef` across awaits and write through `chatStore.svelte.ts` (D1, U4).
- Tests use fake timers and passed-in clocks; none waits in real time (V3). A new test is shown failing with its
  guarded line broken (V6). After adding a test file, run `pnpm check:tests` (V8).
- Each slice runs its focused tests through `pnpm --silent test:agent <paths>`, then `pnpm --silent check:changed`
  and `pnpm --silent format:check`.
- User-visible strings go in `src/lang/en.ts` and `src/lang/ko.ts`, in one `chatMemos` group (U2); colors use theme
  tokens (U1); confirmations use `src/ts/alert.ts` (U3).
- Comments and test titles describe behavior, never this plan or its slices (T5).

## Slices

Order: 1 to 7, one after the other. 2 to 6 build on 1; 3, 4, 5 and 6 all edit the language files; 4 and 5 edit
`MemoPanel.svelte`.

### 1. The field and its rules (_hard_)

- `shared/database.ts` (`ChatMemo`, `Chat.memos`, the two comments), new `shared/chatMemos.ts`, `shared/chats.ts`
  (`CHAT_META_MERGE_KEYS` and its comment), `shared/chatCheckpoints.ts`, `src/ts/storage/chatSettingsCopy.ts`,
  `server/src/data/chats.ts` (`normalizeChatMeta`), `src/ts/storage/chatStore.svelte.ts` (`validateChatInput`, the
  comment of `mergeChatMeta`), `server/src/data/upstream/exportDatabase.ts` (`METATRON_CHAT_FIELDS`),
  `server/src/data/upstream/importCharacters.ts`, `src/ts/plugins/apiV3/risuai.d.ts`: M1 to M6, M9, M10, and the
  server halves of M7 and M8.
- Tests: new `shared/chatMemos.test.ts` (a valid map; each malformed shape; each limit at and over its edge),
  `server/src/tests/chats.test.ts` (`normalizeChatMeta` keeps a valid `memos`, refuses a malformed one, accepts
  the slack and refuses beyond it), `server/src/tests/chatStore.test.ts` (a `meta` merge adds one memo and keeps
  another writer's; `mergeUnset` removes one; both on a stale revision; the allowed-key error text),
  `src/ts/storage/tests/chatStore.test.ts` (`mergeChatMeta` on `memos` queues a merge, not a set;
  `validateChatInput` refuses a malformed `memos`), `server/src/tests/chatCheckpoints.test.ts` (the kept fixture
  holds `memos`; a load keeps the current memos), `src/ts/storage/chatSettingsCopy.test.ts` (dropped),
  `server/src/tests/chatSummaries.test.ts` (absent from a summary), `server/src/tests/upstreamExport.test.ts`
  (removed and reported), `server/src/tests/upstreamImportCharacters.test.ts` (a malformed `memos` is dropped and
  the chat kept; a valid one is kept), `server/src/tests/chatFeedPatches.test.ts`,
  `src/ts/storage/tests/resourceSyncChats.test.ts` and `server/src/tests/chatResult.test.ts` (their merge-key
  cases include `memos`), and the prompt marker test of M4 in `server/src/tests/assemble.test.ts`.

### 2. The memo functions (_small_)

- New `src/ts/chatMemos.ts`: the ordered list of a chat's memos, add, save, remove, pin and unpin through
  `mergeChatMeta`, the count check against `MAX_CHAT_MEMOS`, and the source line of a memo (speaker, 80 characters,
  or gone) from the chat's messages. No component, no store of its own: M3, the data half of M11 and M12.
- Tests: new `src/ts/chatMemos.test.ts` (order with pins and ties; each write is one merge naming one id; unpin
  writes an entry without `pinned`; add at the limit is refused; an empty memo with no source is not written; the
  source line for a present message, for collapsed whitespace, and for a gone one).

### 3. The panel (_hard_)

- New `src/lib/Others/MemoPanel.svelte`, `src/ts/screenVisibility.ts`, `src/ts/stores.svelte.ts`, `src/App.svelte`,
  `src/ts/process/chatStatus.svelte.ts`, `src/ts/tests/storesMock.ts`, `src/lib/SideBars/SideChatList.svelte`,
  `src/lib/ChatScreens/DefaultChatScreen.svelte` (the menu item), `src/lang/en.ts`, `src/lang/ko.ts`: M11 and M12,
  with text shown as typed.
- Tests: new `src/lib/Others/MemoPanel.test.ts` (the empty state; add, edit, cancel, save, delete with its
  confirmation; pin moves a card to the top; Add is disabled at the limit; a source line jumps and closes the panel;
  a gone source does not jump; closing with unsaved changes asks; the panel closes when the selected chat changes;
  Escape yields to an open alert), `src/ts/process/chatStatus.test.ts` (the panel is an obstruction),
  `src/lib/SideBars/SideChatList.test.ts` (the button opens it), and a case for the menu item beside the
  screenshot's in the chat screen's tests.

### 4. Markdown display (_small_)

- `shared/database.ts`, `shared/sections.ts`, `server/src/data/normalize/ui.ts`, `MemoPanel.svelte`,
  `src/lang/en.ts`, `src/lang/ko.ts`: M13.
- Tests: `MemoPanel.test.ts` (off shows the typed text; on renders a heading and a list; an image, a link and a
  `<script>` leave no `img`, `a` or `script` element; `{{user}}` stays literal in both; the checkbox writes
  `settings.ui.memoMarkdown`), and a normalizer case for the new boolean in
  `server/src/tests/normalizeSections.test.ts`.

### 5. Adding from a message (_hard_)

- New `src/lib/ChatScreens/messageSelection.ts` (the tracker of M14), `src/lib/ChatScreens/Chat.svelte` (the
  button), `MemoPanel.svelte` (opening with a prepared card), `src/lang/en.ts`, `src/lang/ko.ts`: M14.
- Tests: new `src/lib/ChatScreens/messageSelection.test.ts` (a selection inside one body is recorded; one spanning
  two messages, or outside a body, is not; a collapsed selection keeps the record; the record expires after the
  window; it is cleared once used; a record for another message is not used),
  `src/lib/ChatScreens/Chat.interactions.svelte.test.ts` (the button opens the panel with a card pointing at the
  message, with the selected text, and with empty text when nothing was selected; a message without an id has no
  button).

### 6. Exports and imports on the client (_small_)

- `src/ts/characters.ts` (`exportChat`, `exportAllChats`, `addChats`), `src/lang/en.ts`, `src/lang/ko.ts`: the
  client halves of M7 and M8, and M6's tests.
- Tests: `src/ts/characters.test.ts` (JSON with no memo asks nothing; with memos it asks, leaves them out by
  default and includes them on request; the HTML file's `.idat` holds none; the all-chats export asks once and
  applies the answer to every chat), `src/ts/charactersImportChat.test.ts` (a valid `memos` survives an import; a
  malformed one is dropped and the chat imported), and one case each where the full copy and the branch are tested
  today (memos carried; a branch keeps a memo whose source was cut).

### 7. Close-out (_small_)

Depends on 1 to 6.

- Run the whole suite once on the integrated tree (V1), with the type check, `pnpm check:tests` and the format check.
- Guides: [persistence](../structure/persistence.md) (the field, its limits, the two tables),
  [chat store](../structure/chat-store.md) (the merge key; checkpoints keep memos),
  [server resources](../structure/server-resources.md) (the validator),
  [UI and theming](../structure/ui-theming.md) (the panel, the message button, the selection tracker, Tests),
  [app shell](../structure/app-shell.md) (the open store), [chat pipeline](../structure/chat-pipeline.md) (the
  obstruction), [backup and sync hub](../structure/backup-sync-hub.md) (the upstream export leaves memos out),
  [characters and modules](../structure/characters-modules.md) (the chat exports' question and the import rule),
  [plugin sandbox](../structure/plugin-sandbox.md) (plugins see memos),
  [settings and i18n](../structure/settings-i18n.md) (the new setting); route the new files in
  `docs/structure/ownership.json`; then `pnpm check:docs`.
- Move the Manual Checks below to [manual checks](../backlog/manual-checks.md), and the items of Outside this plan
  that are still wanted to [deferred work](../backlog/deferred-work.md).

## Outside this plan

- A panel docked beside the transcript, so a person reads the chat while writing.
- Tags, colors, search, manual order, and a view of memos across chats.
- More than one source per card in the UI.
- An excerpt stored with the memo, kept when the message changes.
- Showing bookmarks in the memo panel, or turning bookmarks into memos.
- Keeping memos from plugins.
- A memo count on the chat list or on the opening button.
- Keeping an unsaved card across a reload.

## Manual Checks

- On a phone-width screen the panel, a card in the edit state with the keyboard open, and the header's controls fit
  without horizontal scrolling.
- On a phone browser, selecting text in a message and pressing the message's memo button (inside the popup of
  minor buttons) opens a card filled with that text. Repeat on a desktop browser with the mouse.
- A memo's source line jumps to a message far up a long chat, outside the rendered window.
- A memo added on one device appears on another device that has the same chat open, and a memo added on each at the
  same time leaves both.
- Loading a checkpoint leaves the memos, and a memo whose source came after the checkpoint says the source is gone.
- A JSON export made with "leave out" holds no memo text (search the file for a word from a memo); the same for an
  HTML file export.
- With Markdown on, a memo holding an image link shows no image and the browser's network panel shows no request
  for it.
- A send's prompt preview holds no memo text.
