# Chat Memos Plan audit, 2026-11-26

- Plan: `docs/plan/chat-memos.md`
- Commit audited: `68812784e` (first draft). The two confirmation turns read the uncommitted corrections and the
  reshape in the working tree; the second draft is the one committed with this report.
- Mode: `full`, then two confirmation turns over the changed sentences
- Models: GPT-6-Astra (`xhigh`), read-only, run before plan-runner (three turns, about 49 minutes, 17.6 M tokens);
  the second attempt's fresh view and this report by the drafting session's model (Claude Fable 5.2)

**No P1 is `open`.** Five calls are the orchestrator's and the owner can undo them: A2, A3, A6 and A8 are
`narrowed`, A7 is a `limitation`. A3 and A2 change something the owner had accepted or been told: plugins now read
memos without writing them, and a memo shown as Markdown loads an image as a message does. The owner confirmed
both on 2026-11-26, after reading this report's result. Three corrections were
written after the last turn in the auditor's wording and were not read again.

## Counts

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------- | --------------------------- | -------- |
| P1         | 5           | 1 (A12)                     | 0        |
| P2         | 4           | 1 (A11)                     | 0        |
| P3         | 1           | 0                           | 0        |
| unverified | 0           | 0                           | 0        |

## How it went

1. **Audit of the first draft.** 5 P1, 4 P2, 1 P3. The auditor probed three claims in memory (the sanitizer's
   output, `$state.snapshot` on a map with a `__proto__` key, the message-id length the normalizer keeps) and read
   the rest.
2. **First attempt.** The corrections answered every finding: three narrowed (A3, A6, A8), the rest corrected
   sentences. The confirmation turn confirmed nine of ten. It disputed A2's correction, an allow-list sanitizer
   said to leave "no attribute at all", and the jump the corrections had put in M12, and filed A11 and A12 about
   them.
3. **Second attempt.** A fresh sub-agent of the session's model, given the plan, this report's draft and the
   owner's request, answered `RESHAPE OK`. Memo text is rendered by the existing `parseMarkdownSafe`, as a chat
   export renders a message, and the rule that a memo fetches nothing goes: it was the draft's rule, not the
   owner's, and a message of the same imported file already loads its images (M13, closing A2 and A11). The server
   validator stops counting memos, since a refused write holds the whole chat's queue and no other map field is
   counted (M2). The selection record is no longer cleared on a chat change; the case becomes a Limitation (A7). A
   source press opens the chat before it requests the jump, as the two existing callers do (A12). It kept M10 as
   narrowed and the selection tracker as drafted. The drafting session checked its code claims before applying
   them: `PlaygroundDocs.svelte` passing `forbidTags: ["mark"]`, the message row stopping form submissions, the
   `hideAllImages` hook, the sidebar showing the chat list only while the chat is closed, `setChatOpen(true)` in
   both callers, and the pre-merge check in `oocSession.svelte.ts`. It added the panel's mount condition, which the
   fresh view had left unverified.
4. **Last confirmation turn.** No new finding. Confirmed M12, M2, M3, M14, M10 and the test plan of slice 4;
   disputed one sentence each of M13 (Hide All Images replaces only an `<img src>`) and of Current State (the
   playground always shows the chat list), and noted that the panel must clear its store when the mount condition
   destroys it. The three were corrected as the auditor wrote them, with no further turn.

## Findings

Each entry: severity, class, `today` or `introduced`; the plan sentence; the code; the disposition.

### P1

- **A1** (method, introduced). M8, first draft: an invalid `memos` is removed "in `addChats` before
  `validateChatInput`". The version-2 `risuChat` and `risuAllChats` branch of `importChat` validates first
  (`src/ts/characters.ts` ~589) and only then writes folders and calls `addChats` (~600, ~609), so such a file would
  be refused before the cleanup ran. **`fixed in plan`** (confirmed): one function runs before each first
  validation, and the version-2 validation stays ahead of the folder writes.
- **A2** (outcome, introduced). M13, first draft: `parseMarkdownSafe` with `forbidTags` of `img`, `picture`, `audio`,
  `video`, `source`, `track`, "so no memo fetches anything". `sanitizeExportHtml` (`src/ts/parser/safeHtml.ts` ~6)
  is a deny list; with that configuration and the tab's DOMPurify hooks the auditor's probe kept
  `<input type="image" src>`, SVG `<image xlink:href>` and `<feImage>`. The first correction, an allow-list
  sanitizer with "no attribute at all", was disputed: `ALLOWED_ATTR: []` still admits `data-*` and `aria-*`, the
  hook at `src/ts/parser/parser.svelte.ts` ~166 adds `target` and `rel`, and the no-fetch claim could not be shown
  without a browser. **`narrowed`** (confirmed): the plan no longer promises that a memo fetches nothing. A card
  shown as Markdown is what a chat export shows of a message: no link, style or script, and an image or media
  element is loaded as one in a message is. The last turn probed the configuration element by element against the
  message sanitizer (`trimPurifyConfig`) and found nothing a memo can do that a message row cannot; it was a probe
  of the returned markup under happy-dom, not a browser run. The owner had been told memos would block images,
  and confirmed this shape on 2026-11-26.
- **A3** (outcome, today for `bookmarkNames` and `oocLog`). Current State and M10, first draft: plugin writes are
  "diffing against a read baseline", and plugins "may write" memos. `getDatabase` and `getChats` keep no baseline
  (`src/ts/plugins/apiV3/v3.svelte.ts` ~3266, ~3328); without one `reconcileCharacterChats` diffs against the chat as
  it is now (`src/ts/storage/chatStore.svelte.ts` ~5031) and a map entry absent from the plugin's older copy is sent
  as a removal (~4979). The indexed getters keep a baseline for 16 chats and a setter uses it up. Trigger: a plugin
  reads the database, the person saves a memo, the plugin writes its copy back. **`narrowed`** (confirmed twice): a
  plugin's write of a chat's fields never changes `memos`, through the keys the plugin write paths already pass as
  not to be changed (`chatBindingKeys`, `preserveBinding`: the metadata diff ~4954, the whole replacement ~4906, a
  created chat ~5049, and `withoutNewPluginChatBindings` ~2264 for a character a plugin adds or replaces). The plan
  no longer promises what the owner had accepted, that plugins write memos; they read them. A plugin that removes a
  chat or a character still removes its memos. Confirmed by the owner on 2026-11-26.
- **A4** (outcome, today's snapshot behavior against the new shape). M2 and M6, first draft: "A memo id is a
  non-empty string of at most 64 characters", and copies "need tests and no code". `$state.snapshot`, which the full
  copy (`SideChatList.svelte` ~173), the branch (`Chat.svelte` ~2224) and whole-chat writes
  (`chatStore.svelte.ts` ~1067, ~1740) pass a chat through, dropped a map's own `__proto__` key in the auditor's
  probe. Trigger: an imported file with a memo under that key. **`fixed in plan`** (confirmed): an id is 1 to 64
  letters, digits or hyphens; the auditor probed `constructor`, `toString`, `hasOwnProperty`, `toJSON`, `prototype`
  and numeric keys through snapshots, JSON, spreads and `Object.fromEntries` and none was lost.
- **A5** (outcome, introduced). M2, first draft: a source id is "a non-empty string of at most 128 characters". A
  stored message id may be 512 UTF-16 code units (`shared/resources.ts` ~79; `server/src/data/chats.ts` ~211), so a
  memo added from an imported message with a longer id would be refused, and a refused write holds the chat's
  queue. **`fixed in plan`** (confirmed): a source id passes `isValidResourceId`. The limitation on a duplicated
  message id was rewritten: the first holder keeps the id (`chats.ts` ~205).
- **A12** (outcome, introduced by the first corrections). M12: "Pressing it closes the panel and jumps with
  `requestMessageJump(ref, id)`". The function records a request and opens nothing
  (`src/ts/messageSearch.svelte.ts` ~171); the screen claims a request only while the chat is shown
  (`DefaultChatScreen.svelte` ~461), and the chat list's toolbar is shown while the chat is closed. **`fixed in
plan`** (confirmed): `setChatOpen(true)`, then the request, then the close, as `StructuredMemoryPanel.svelte`
  (~499) does.

### P2

- **A6** (method, today). Goal and M7, first draft: memos "leave the app in an exported file only when the person
  says so". A recovery draft's export serializes journal entries unchanged, and an entry can hold a whole chat or a
  `meta` op (`src/ts/storage/recoveryDrafts.svelte.ts` ~146; `draftJournal.ts` ~130). **`narrowed`** (confirmed):
  the Goal promises this of a chat export, and M7 names recovery files beside backups as whole copies that hold
  memos. The plan no longer promises that every exported file asks.
- **A7** (outcome, introduced). M14, first draft: the selection record "names the pressed message". A copy or a
  branch keeps its source's message ids (`Chat.svelte` ~379, ~2243) and the row carries only the message id (~2509),
  so a selection made in one chat would fill a card in its copy. The first correction cleared the record on a chat
  change (confirmed). The reshape removed that and wrote a **`limitation`** (confirmed): the case needs a copy or a
  branch, a switch and a press within ten seconds, and what it puts in the card is editable text of a message with
  the same id; no stored memo or message changes. Class changed to `edge` by the orchestrator for that reason.
- **A8** (method, introduced). M14, first draft: a button on "every message that has an id". A comment row takes a
  branch that renders only Remove (`Chat.svelte` ~1694), and a branch's comment is a stored message with an id
  (~2225). **`narrowed`** (confirmed): a row that shows the message buttons gets the button; a comment row has none,
  and a Limitation says so.
- **A9** (method, introduced). M4, first draft, allowed no server read of `memos` outside three places, while M8
  adds one in the upstream importer (`server/src/data/upstream/importCharacters.ts` ~478). **`fixed in plan`**
  (confirmed).
- **A11** (outcome, introduced by the first corrections). The allow-list sanitizer's "no attribute at all" dropped
  the `start` Markdown-It gives a list that begins at 3
  (`node_modules/markdown-it/dist/markdown-it.cjs.js` ~2508). **`moot`**: the sanitizer is gone, and the last turn
  probed that `parseMarkdownSafe` keeps `start`.

### P3

- **A10**. Test anchors and overlaps: `exportChat` is tested in `src/ts/charactersCapture.test.ts` (~215), not
  `characters.test.ts`; the copy and branch tests are `SideChatList.test.ts` (~246) and `Chat.test.ts` (~536); the
  menu test is `DefaultChatScreen.screenshot.test.ts` (~214); slices 1 and 4 both edit `shared/database.ts` and 3
  and 6 both edit `SideChatList.test.ts`; the JSON export's new question is its second, not its third.
  **`fixed in plan`** (confirmed).

## Changes that answer no finding

- **The count limit.** The first draft had the server accept 200 memos plus a slack of 8; the corrections made it 400.
  The auditor's notes showed what a refusal costs: the batch rolls back and the chat's whole queue is held behind the
  refusal banner (`resourceSync.svelte.ts` ~3711; `chatStore.svelte.ts` ~6646), until the person's next edit of the
  chat releases it (~1942, ~5450). The reshape removed the server's count: 200 is the panel's limit, and memos added
  on devices that had not seen each other are all kept (confirmed). Without a count `memos` is bounded as
  `bookmarkNames` and `scriptstate` are, by the request limits only (100 MiB a batch, `server/src/app.ts` ~174).
- **The pre-send check.** The memo functions validate an entry before `mergeChatMeta`, as `oocSession.svelte.ts`
  (~211) does; a failure keeps the card in the edit state and shows `alertError` (confirmed).
- **The panel's lifecycle.** It reads `currentChatRef()`, since `visibleChatKey` is null under its own obstruction
  (confirmed); `App.svelte` mounts it while the store is true and `selectedChat()` is not null, as the memory panel
  (~376) (confirmed). From the last turn's notes, not read again: the panel sets the store to false when it is
  destroyed, so a switch to a chat still loading does not bring it back over the other chat; a press before the
  selected chat has loaded shows the panel when the load finishes, and nothing when the load fails (a Limitation).
- **Hide All Images.** The hook rewrites an `<img src>` only (`parser.svelte.ts` ~114); an image input, an SVG
  image, audio, video and `srcset` still load, in a memo as in a message. The Limitation says so in the auditor's
  wording; not read again.

## Noted, not recommended

- A tab of an earlier build kept open across the update can write a chat back whole without the memos another tab
  added. In the plan's Limitations.
- A `memos` made invalid by a hand-edited database makes a checkpoint load fail with 400 and leaves the chat as it
  was. No repair is planned.
- Native controls the export sanitizer keeps (`details`, `dialog`, a button's `command` and `popovertarget`) behave
  in a memo as in a message; neither policy prefixes ids.

## Re-check list

All four entries hold at `68812784e` and none bears on a metadata map field: `patchMessage` closes a fence
(`server/src/data/chatStore.ts` ~2706, ~1910); a feed change is sized in three forms with the manifest fallback
(~1989, ~2106; the cap in `shared/resources.ts` ~572); `STORE_TABLES_SQL` runs for version zero only
(`server/src/data/resourceStore.ts` ~4039), and memos need no table; `sendText` counts a frame handed to an open
socket (`server/src/jobs/generationJobs.ts` ~1065, ~1080).
