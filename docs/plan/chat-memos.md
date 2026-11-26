# Chat Memos Plan

Status: second draft, 2026-11-26. Audited at `68812784e` and reshaped once
([report](../reports/audits/plan-runner/chat-memos-2026-11-26.md)). No P1 is open. Narrowed by the audit and
confirmed by the owner the same day: plugins read memos and cannot change them (A3, M10); Markdown display loads an
image as a message does, and the first draft's "no memo fetches anything" is gone (A2, M13). Narrowed by the audit,
reported to the owner and left as they are: recovery files hold memos and ask nothing (A6, M7); a comment row has no
memo button (A8, M14); the server does not count memos, 200 is the panel's limit (M2). Limitations added: a
selection made in one chat can fill a card in its copy (A7), more than 200 memos, a press before the chat has
loaded, a tab of an earlier build.
The corrections made after the last turn follow the auditor's wording and were not read again (Hide All Images,
the panel's teardown, the playground's chat list). Holds the owner's answers of the same day (Owner decisions).
Landed: 1 (`a5bf2d900`), 2 (`047103cfa`, `0e10f198f`), 3 (`7f43e6c1c`), 4 (`40a8b4aed`), 5 (`032abb12e`), 6 (`ba1b06ddb`), 7 (`95c541d57`).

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
  leave the app in a chat export only when the person says so. Backups and recovery files are whole copies and hold
  them.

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
  the character setters and `setDatabase` (`src/ts/plugins/apiV3/v3.svelte.ts`). A write is diffed against the
  baseline of the plugin's read only where one was kept: the indexed and character getters keep one for 16 chats and
  a setter uses it up; `getDatabase` and `getChats` keep none. Without one the diff runs against the chat as it is
  now (`captureChatBaseline` in `reconcileCharacterChats`), so an entry of a map field that was added after the
  plugin's read, and is absent from the copy it writes back, is removed. This is what happens to `bookmarkNames` and
  `oocLog` today. Every plugin write passes `chatBindingKeys` as the keys it must not change: `applyChatResult`
  skips them in its diff and copies them from the current chat in a whole replacement, and
  `reconcileCharacterChats` deletes them from a chat it creates.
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
- **A refused write holds the whole chat** (traced). A validation error rolls the resource batch back; the client
  then keeps that chat's refused and other queued writes out of automatic sending and shows the refusal banner with
  export, retry and discard (`resourceSync.svelte.ts`, `RefusedDataBanner.svelte`).
- **Ids** (read). A stored message id passes `isValidResourceId` (`shared/resources.ts`): 1 to 512 UTF-16 code
  units. `$state.snapshot`, which the full copy, the branch and the whole-chat writes pass a chat through, drops an
  own key named `__proto__` from a map (traced, probed by the audit).
- **Summaries are explicit projections** (traced). `ChatSummary`, the server's `summaryFields` and the client's
  `metaOf` name their fields; bookmarks, memory and tool calls are not among them.
- **Copies** (traced). The side list's full copy and the message menu's branch spread the source chat's fields
  (`SideChatList.svelte`, `Chat.svelte`); the branch removes `pinned`, `oocLog` and `oocSegment`, cuts the messages at
  the chosen one and keeps their ids. `chatSettingsCopy` keeps only the fields its table marks.
- **Exports** (read). `exportChat` (`src/ts/characters.ts`) writes the whole chat object as `data` in its JSON mode
  and again, hidden, in the HTML file's `.idat` element; TXT and HTML Embed write message text only.
  `exportAllChats` writes every chat object of the character. The upstream-compatible export removes the fields in
  `METATRON_CHAT_FIELDS` (`server/src/data/upstream/exportDatabase.ts`) and reports them as excluded. Native
  backups and snapshots copy the chat rows as stored. A recovery draft's export writes its journal entries
  unchanged, and an entry can hold a whole chat or a `meta` op (`src/ts/storage/recoveryDrafts.svelte.ts`) (traced).
- **Imports keep unknown fields** (traced). `importChat` validates every chat with `validateChatInput` before the
  first write, in two places: the version-2 `risuChat` and `risuAllChats` branch validates before it writes folders
  and calls `addChats`, and `addChats` validates for every format. `addChats` removes only bindings that do not
  exist here. `createChat` replaces a message id only when it is missing or held twice (the first holder keeps it),
  and nothing remaps a field that names message ids. The upstream importer drops a malformed `toolCalls` and keeps
  the chat (`server/src/data/upstream/importCharacters.ts`).
- **Bookmarks are the closest feature** (read). `bookmarks` and `bookmarkNames` live on the chat; the toggle is a
  button in `minorIconButtonsBody` of `Chat.svelte`, shown under `settings.ui.enableBookmark`; `BookmarkList.svelte`
  is mounted by `App.svelte` while `bookmarkListOpen` (`src/ts/screenVisibility.ts`) is true and is opened from the
  `SideChatList.svelte` toolbar. It is not a route. It is an obstruction for `visibleChatKey`
  (`src/ts/process/chatStatus.svelte.ts`). Its jump writes the message's index to `ScrollToMessageStore`, which
  `DefaultChatScreen.svelte` turns into a message id and hands to `runMessageJump` (`messageJump.ts`); a missing id
  answers `gone`. The message search jumps by id with `requestMessageJump(ref, id)`
  (`src/ts/messageSearch.svelte.ts`), which reaches the same `runMessageJump` (traced). `requestMessageJump` records
  the request and opens nothing, and the screen claims it only while the chat is shown. For a character the sidebar
  shows `SideChatList` only while the chat is closed (`Sidebar.svelte`; the playground always shows it), so
  anything opened from its toolbar sits over a closed chat; `BookmarkList.svelte` and
  `StructuredMemoryPanel.svelte` call `setChatOpen(true)` before they jump (read). `App.svelte` mounts the memory
  panel while its store is true and `selectedChat()` is not null, that is, once the selected chat is loaded; the
  selected chat is never evicted (read).
- **Selected text is read in one place** (traced). `PartialEditController.svelte` listens to `selectionchange`, waits
  150 ms, and accepts a selection whose range lies inside the message's rendered body (`.chattext`); the row carries
  `data-chat-id`, the message id alone, and a copied or branched chat keeps its source's message ids. The message
  buttons (`minorIconButtonsBody`) are inside a popup at every screen width, and a comment row renders only Remove.
  Nothing in the repository verifies text selection on a phone browser (`ui-theming.md`, Tests).
- **`parseMarkdownSafe` renders without chat transforms** (read, probed by the audit). It renders Markdown, raw HTML
  included, and sanitizes with `sanitizeExportHtml` (`src/ts/parser/safeHtml.ts`): no CBS, no regex scripts, no
  inlays, no `a` or `style` element, no `style`, `href` or `class` attribute, and the caller may forbid more tags.
  It is what a chat export's message goes through. It keeps what DOMPurify keeps by default, so an image, a media
  element and a form stay, as they do in a message: the chat sanitizer (`trimPurifyConfig`) only adds to the same
  defaults. The tab's DOMPurify hooks apply to it, `settings.ui.hideAllImages` among them. `PlaygroundDocs.svelte`
  calls it with `forbidTags: ["mark"]`: `renderMarkdown` wraps quoted text in `<mark risu-mark>`, the attribute is
  dropped, and a bare `mark` shows the browser's highlight. A message row stops every form submission
  (`handleFormTriggerWithin` in `Chat.svelte`); a form rendered elsewhere would navigate. `ParseMarkdown`, the chat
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
  - `MAX_CHAT_MEMOS` = 200: the panel stops offering Add there and the memo functions refuse an add beyond it. The
    validator does not count entries: memos added on devices that had not seen each other's are all kept, and Add
    stays off until the chat holds fewer than 200. Nothing prunes memos.
  - `MAX_CHAT_MEMO_TEXT` = 10,000, counted as `text.length` on both sides so the client and the server agree.
  - `MAX_CHAT_MEMO_SOURCES` = 8; each source id passes `isValidResourceId`, the rule a stored message id passes; no
    id twice.
  - A memo id is 1 to 64 characters, each a letter, a digit or a hyphen, which every `v4()` id is and `__proto__` is
    not. `createdAt` and `updatedAt` are finite numbers not below zero. `pinned`, when present, is `true`. A key
    the shape does not name is refused.

  `normalizeChatMeta` calls it for a present `memos` and throws `ResourceValidationError` with its text;
  `validateChatInput` calls it on the client.

- **M3. Writes.** `memos` joins `CHAT_META_MERGE_KEYS`. Every memo write is one `mergeChatMeta` call: adding or
  changing a memo sends its whole entry, removing one sends its id as a removal. Nothing writes `memos` with
  `setChatMeta`. Pinning and unpinning rewrite the entry with or without `pinned`. The memo functions check an entry
  with the shared validator before the call, and an add against `MAX_CHAT_MEMOS`, and send nothing that fails: a
  write the server refuses holds every queued write of that chat behind the refusal banner. `oocSession.svelte.ts`
  checks an exchange the same way before its merge. The panel's own limits (the textarea's `maxlength`, one source,
  Add stopping at 200) keep what it builds valid, so the check is a guard; when it fails, the card stays in the edit
  state and the reason is shown with `alertError`.

- **M4. Never in a prompt.** No code is added that reads `memos` on the server outside `normalizeChatMeta`, the
  checkpoint table, the upstream export and the upstream importer (M8). A test sends a chat whose memo holds a marker
  string through prompt assembly and expects the marker nowhere in the assembled prompt.

- **M9. Not in summaries.** `ChatSummary`, `summaryFields` and `metaOf` stay as they are. The panel reads the loaded
  chat; a chat list shows no memo count.

### Checkpoints, copies, files

- **M5. Checkpoints keep memos.** `memos: "keep"` in `CHECKPOINT_CHAT_FIELDS`: loading a checkpoint leaves the memos
  as they are now. A memo whose source was written after the checkpoint then shows the source as gone (M12).

- **M6. Copies.** `memos: "drop"` in `SETTINGS_COPY_CHAT_FIELDS`. The full copy and the branch carry memos as they
  carry every field today, so they need tests and no code. In a branch, a memo whose source lies after the cut shows
  the source as gone.

- **M7. Exports.**
  - `exportChat`, JSON: when the chat holds at least one memo, a second `alertSelect`, after the mode's, asks
    whether to include them, with "leave out" first; the written `data` is a copy without `memos` unless the person
    chose to include. A chat with no memo is not asked.
  - `exportChat`, HTML file: the `.idat` payload never holds `memos`. TXT and HTML Embed already write none.
  - `exportAllChats`: asked once when any exported chat holds a memo; the answer applies to every chat in the file.
  - Upstream-compatible export: `memos` joins `METATRON_CHAT_FIELDS`, so it is removed and reported as excluded.
  - Native backups and snapshots include memos: they are the person's own full copy.
  - Recovery files (the exports of `recoveryDrafts.svelte.ts`) hold the unsent writes as they are, memo writes
    included, and ask nothing: they are a copy of the person's own unsaved work, made to be applied again.

- **M8. Imports.** A chat file's `memos` that fails `chatMemosError` is removed and the chat is imported. One
  function does this in `importChat` before each first `validateChatInput`: in the version-2 branch before its
  validation, which runs ahead of the folder writes, and in `addChats` for the other formats. The upstream importer
  does the same beside its `toolCalls` branch, so both sides answer the same file the same way. A valid `memos` is
  kept. Source ids are not remapped when `createChat` replaces a message id.

- **M10. Plugins.** A plugin with database access reads `memos` in the chats it is given; no projection is added.
  A plugin's write of a chat's fields never changes them: `memos` joins the keys the plugin write paths already pass
  as not to be changed (`chatBindingKeys` in `v3.svelte.ts`, which `withoutNewPluginChatBindings` also strips from
  the chats of a character a plugin adds or replaces, and the `preserveBinding` parameter of `applyChatResult` and
  `reconcileCharacterChats`, whose type widens from the binding fields; the shared binding model in
  `shared/chatBinding.ts` is not touched). So an existing chat keeps its stored memos whatever copy the plugin
  writes back, and a chat a plugin creates starts with none. A plugin that removes a chat or a character removes
  its memos with it, as it removes the messages. `risuai.d.ts` documents the field as read-only.

### The panel

- **M11. Opening and layout.** `memoPanelOpen` in `src/ts/screenVisibility.ts`, re-exported from `stores.svelte.ts`,
  mounts `src/lib/Others/MemoPanel.svelte` from `App.svelte` while it is true and `selectedChat()` is not null, as
  the memory panel is mounted: a modal over the transcript with a scrim, closed by its
  close button, the scrim and Escape under the rules `BookmarkList.svelte` follows. It is opened by a button in the
  `SideChatList.svelte` toolbar beside the bookmark button and by an item in the chat screen's menu
  (`DefaultChatScreen.svelte`, beside Screenshot). It is not a route. It counts as an obstruction in
  `visibleChatKey`.

  The panel shows the selected chat's memos and holds that chat's `ChatRef` from the moment it mounts; when the
  selected chat becomes another it closes (it sets `memoPanelOpen` to false). It reads this from `currentChatRef()`,
  comparing `chaId` and `chatId`, not from `visibleChatKey`, which is null while the panel itself is open. It also
  sets the store to false when it is destroyed: a switch to a chat that is still loading unmounts it through the
  mount condition, and it must not come back over the other chat. The header holds the title, one line
  saying memos are not included in the prompt, the Markdown checkbox (M13), Add and Close. Cards are listed pinned
  first, then newest `createdAt` first, ties by id. With no memo the panel says so.

- **M12. A card.** A card shows its text, its sources, and Pin, Edit and Delete.
  - Each source is one line: the speaker and the first 80 characters of the message's current `data`, whitespace
    collapsed, as plain text. Pressing it opens the chat with `setChatOpen(true)` (the panel opened from the chat
    list's toolbar sits over a closed chat), requests the jump with `requestMessageJump(ref, id)`, the jump by id
    the message search uses, and closes the panel, in that order, as `StructuredMemoryPanel.svelte` does. A source
    that is gone shows "Source message is gone" and does not jump. The memo is never removed or changed because a
    source is gone.
  - Edit turns the card into a textarea (`maxlength` `MAX_CHAT_MEMO_TEXT`) with Save and Cancel, and a remove button
    on each source. Save writes the entry with a new `updatedAt`; a card with empty text and no source is not saved.
    Add opens a new card in this state at the top; its `createdAt` is set at the first save.
  - Delete asks through `alertConfirm`.
  - Closing the panel while a card holds unsaved changes asks whether to discard them.
  - A refused or failed write uses the chat store's existing notices; the panel adds none.

- **M13. Markdown.** `settings.ui.memoMarkdown?: boolean`, with no default; missing reads as off. The checkbox is in
  the panel header and applies to every chat. On: a card's text is rendered by the existing
  `parseMarkdownSafe(text, { forbidTags: ["mark", "form"] })`. No renderer and no sanitizer is added. `mark` is
  forbidden as `PlaygroundDocs.svelte` forbids it; `form` because a form outside a message row navigates when
  submitted. A card shows what a chat export shows of a message: no link (its text stays), no style, no script; an
  image or a media element the text names is loaded as one in a message is, and `settings.ui.hideAllImages`
  replaces an `img` as it does there. Off: the text is shown as typed, with its line breaks. In both, CBS is not
  evaluated: `{{user}}` shows as `{{user}}`.

- **M14. Adding from a message.** A button in `minorIconButtonsBody`, with no setting: every message row that shows
  the message buttons and has an id gets it. A comment row, which shows only Remove, has none. It opens the panel
  with a new card in the edit state whose source is that message. The card's text is the text the person had
  selected in that message, cut to `MAX_CHAT_MEMO_TEXT`, or empty.

  The selection is tracked by one module with one `selectionchange` listener on the document: it records the
  message id and the text of a non-empty selection whose two ends lie inside the same message body, and the time the
  selection was last seen. The button uses the record when it names the pressed message and was seen within the last
  10 seconds; the record is then cleared. The window exists because the minor buttons are inside a popup at every
  screen width, and a press on the popup, or any press on a touch screen, collapses the selection before the click
  arrives. The clock is passed in, so tests advance it.

### Limitations

- **Two devices editing the same memo.** The later save replaces the whole card. Different memos never collide.
- **A source can be gone.** After the message is deleted, after a branch that cut it off, or after loading an older
  checkpoint. The card says so and stays.
- **An imported file that holds one message id twice.** The first message keeps the id and the later one gets a new
  one, so a source naming that id points at the first.
- **More than 200 memos.** Reached only by devices that each added memos without seeing the others', or by an
  imported file. All are kept and shown; Add stays off until the chat holds fewer than 200.
- **Markdown display loads what the text names.** An image or a media element in a memo is fetched as one in a
  message is. Unchecking the box stops it. Hide All Images replaces an ordinary image (`<img src>`) only, in a memo
  as in a message: an image input, an SVG image, audio, video and a `srcset` still load.
- **A press before the selected chat has loaded.** The panel appears when the load finishes. If the load fails it
  does not appear; opening the chat shows the load error and its retry.
- **A link in a memo shows as its text** while Markdown display is on; the address is in the text when editing.
- **A comment row has no memo button** (M14).
- **A source line follows the message.** After an edit or a reroll the line shows the new text; the memo holds no
  copy of the old one.
- **An unsaved card is lost** when the panel closes because the selected chat changed, and on a reload. The draft
  journal does not cover it.
- **The selection window is a guess.** A selection made and dropped up to 10 seconds before the press still fills
  the card. A copy or a branch keeps its source's message ids, so inside the window a selection made in one chat
  also fills a card on the same message of its copy. The text is the person's to edit before saving.
- **Plugins see memos and cannot change them** (M10).
- **A tab of an earlier build** kept open across the update does not know the field and can write a chat back whole
  without the memos another tab added. A reload ends it.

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
- Plugins read memos and cannot change them (M10). The first answer was reading and writing; the owner chose reading
  only after the audit showed a plugin's stale copy removing memos (A3).
- A memo shown as Markdown loads an image as a message does (M13). The owner chose this over a dedicated renderer
  that blocks images (A2).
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
- A slice that adds a file routes it in `docs/structure/ownership.json` and runs `pnpm --silent check:docs`:
  the docs check fails on a path no rule owns.

## Slices

Order: 1 to 7, one after the other. 2 to 6 build on 1; 3, 4, 5 and 6 all edit the language files; 4 and 5 edit
`MemoPanel.svelte`; 1 and 4 edit `shared/database.ts`; 3 and 6 edit `SideChatList.test.ts`.

### 1. The field and its rules (_hard_)

- `shared/database.ts` (`ChatMemo`, `Chat.memos`, the two comments), new `shared/chatMemos.ts`, `shared/chats.ts`
  (`CHAT_META_MERGE_KEYS` and its comment), `shared/chatCheckpoints.ts`, `src/ts/storage/chatSettingsCopy.ts`,
  `server/src/data/chats.ts` (`normalizeChatMeta`), `src/ts/storage/chatStore.svelte.ts` (`validateChatInput`, the
  comment of `mergeChatMeta`), `server/src/data/upstream/exportDatabase.ts` (`METATRON_CHAT_FIELDS`),
  `server/src/data/upstream/importCharacters.ts`, `src/ts/plugins/apiV3/v3.svelte.ts` (the keys plugin writes
  preserve), `src/ts/storage/chatStore.svelte.ts` again (the type of `preserveBinding` in `applyChatResult` and
  `reconcileCharacterChats`), `src/ts/plugins/apiV3/risuai.d.ts`: M1 to M6, M9, M10, and the server halves of M7
  and M8.
- Tests: new `shared/chatMemos.test.ts` (a valid map; each malformed shape; each limit at and over its edge; a
  512-character source id passes; an id of `__proto__` or with an underscore fails),
  `src/ts/plugins/apiV3/hostApiChats.test.ts` (a copy read with `getDatabase` and written back after a memo was
  saved leaves that memo; `setChatToIndex` with changed or missing `memos` changes none; a chat a plugin creates
  holds no memos; a plugin read shows them), `server/src/tests/chats.test.ts` (`normalizeChatMeta` keeps a valid
  `memos`, refuses a malformed one, accepts a map of more than 200 entries), `server/src/tests/chatStore.test.ts` (a
  `meta` merge adds one memo and keeps
  another writer's; `mergeUnset` removes one; both on a stale revision; the allowed-key error text),
  `src/ts/storage/tests/chatStore.test.ts` (`mergeChatMeta` on `memos` queues a merge, not a set;
  `validateChatInput` refuses a malformed `memos`), `server/src/tests/chatCheckpoints.test.ts` (the kept fixture
  holds `memos`; a load keeps the current memos), `src/ts/storage/chatSettingsCopy.test.ts` (dropped),
  `server/src/tests/chatSummaries.test.ts` (absent from a summary), `server/src/tests/upstreamExport.test.ts`
  (removed and reported), `server/src/tests/upstreamImportCharacters.test.ts` (a malformed `memos` is dropped and
  the chat kept; a valid one is kept), `server/src/tests/chatFeedPatches.test.ts`,
  `src/ts/storage/tests/resourceSyncFeedPatches.test.ts`, `src/ts/storage/tests/resourceSyncChats.test.ts` and
  `server/src/tests/chatResult.test.ts` (their merge-key cases include `memos`), and the prompt marker test of M4
  in `server/src/tests/assemble.test.ts`.
- Until slice 6 lands, a chat file whose `memos` is malformed is refused by `validateChatInput` instead of imported
  without them. The exporter writes a chat's fields as held, so such a file is, for example, hand-made or from a
  chat a plugin wrote before this slice.

### 2. The memo functions (_small_)

- New `src/ts/chatMemos.ts`: the ordered list of a chat's memos, add, save, remove, pin and unpin through
  `mergeChatMeta`, the count check against `MAX_CHAT_MEMOS`, the validator check before a write, and the source line
  of a memo (speaker, 80 characters, or gone) from the chat's messages. No component, no store of its own: M3, the
  data half of M11 and M12.
- Tests: new `src/ts/chatMemos.test.ts` (order with pins and ties; each write is one merge naming one id; unpin
  writes an entry without `pinned`; add at the limit is refused; an entry the validator refuses is not sent; an
  empty memo with no source is not written; the source line for a present message, for collapsed whitespace, and
  for a gone one).

### 3. The panel (_hard_)

- New `src/lib/Others/MemoPanel.svelte`, `src/ts/screenVisibility.ts`, `src/ts/stores.svelte.ts`, `src/App.svelte`,
  `src/ts/process/chatStatus.svelte.ts`, `src/ts/tests/storesMock.ts`, `src/lib/SideBars/SideChatList.svelte`,
  `src/lib/ChatScreens/DefaultChatScreen.svelte` (the menu item), `src/lang/en.ts`, `src/lang/ko.ts`: M11 and M12,
  with text shown as typed.
- Tests: new `src/lib/Others/MemoPanel.test.ts` (the empty state; add, edit, cancel, save, delete with its
  confirmation; pin moves a card to the top; Add is disabled at the limit; a source line opens the chat, requests a
  jump to its message id and closes the panel; a gone source does not jump; closing with unsaved changes asks; the
  panel closes when the selected chat changes, stays closed after a switch to a chat that is still loading, and is
  not mounted before the selected chat is loaded; Escape yields
  to an open alert), `src/ts/process/chatStatus.test.ts` (the panel is an obstruction),
  `src/lib/SideBars/SideChatList.test.ts` (the button opens it), and
  `src/lib/ChatScreens/DefaultChatScreen.screenshot.test.ts` (the menu item, beside the screenshot's case).

### 4. Markdown display (_small_)

- `shared/database.ts`, `shared/sections.ts`, `server/src/data/normalize/ui.ts`, `MemoPanel.svelte`,
  `src/lang/en.ts`, `src/lang/ko.ts`: M13.
- Tests: `MemoPanel.test.ts` with the real `parseMarkdownSafe` (`vi.importActual`, as `charactersCapture.test.ts`
  takes it, with that file's settings setup: the real module registers the DOMPurify hooks and reads `settings`):
  off shows the typed text; on, a heading, emphasis, a table and a list that starts at 3 render, the
  list with its `start`; a `<script>`, a `<style>` and a `<form>` element are absent and a link leaves its text;
  `{{user}}` stays literal in both; the checkbox writes `settings.ui.memoMarkdown`. A normalizer case for the new
  boolean in `server/src/tests/normalizeSections.test.ts`.

### 5. Adding from a message (_hard_)

- New `src/lib/ChatScreens/messageSelection.ts` (the tracker of M14), `src/lib/ChatScreens/Chat.svelte` (the
  button), `MemoPanel.svelte` (opening with a prepared card), `src/lang/en.ts`, `src/lang/ko.ts`: M14.
- Tests: new `src/lib/ChatScreens/messageSelection.test.ts` (a selection inside one body is recorded; one spanning
  two messages, or outside a body, is not; a collapsed selection keeps the record; the record expires after the
  window; it is cleared once used; a record for another message is not used),
  `src/lib/ChatScreens/Chat.interactions.svelte.test.ts` (the button opens the panel with a card pointing at the
  message, with the selected text, and with empty text when nothing was selected; a message without an id and a
  comment row have no button).

### 6. Exports and imports on the client (_small_)

- `src/ts/characters.ts` (`exportChat`, `exportAllChats`, `importChat` with its version-2 branch and `addChats`),
  `src/lang/en.ts`, `src/lang/ko.ts`: the client halves of M7 and M8, and M6's tests.
- Tests: `src/ts/charactersCapture.test.ts`, where `exportChat` is tested (JSON with no memo asks nothing; with
  memos it asks, leaves them out by default and includes them on request; the HTML file's `.idat` holds none; the
  all-chats export asks once and applies the answer to every chat), `src/ts/charactersImportChat.test.ts` (a valid
  `memos` survives an import; a malformed one is dropped and the chat imported, for a version-2 `risuChat` file, a
  version-2 `risuAllChats` file and an HTML file; a file with another invalid field still writes no folder),
  `src/lib/SideBars/SideChatList.test.ts` (the full copy carries memos) and `src/lib/ChatScreens/Chat.test.ts` (a
  branch carries them, one whose source was cut included).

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
  `docs/structure/ownership.json` (slices 1 to 6 route their own new files); then `pnpm check:docs`.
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
- A memo's source line jumps to a message far up a long chat, outside the rendered window, also from the panel
  opened from the chat list's toolbar while the chat is closed.
- A memo added on one device appears on another device that has the same chat open, and a memo added on each at the
  same time leaves both.
- Loading a checkpoint leaves the memos, and a memo whose source came after the checkpoint says the source is gone.
- A JSON export made with "leave out" holds no memo text (search the file for a word from a memo); the same for an
  HTML file export.
- With Markdown on, a memo with a heading, a numbered list starting at 3 and a table shows them, and a link shows
  as its text. With Hide All Images on, an image in a memo is the placeholder.
- A send's prompt preview holds no memo text.
