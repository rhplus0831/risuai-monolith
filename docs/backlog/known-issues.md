# Known Issues

Confirmed defects and advertised but unwired behavior, kept as one queue across the focused guides. The guides keep
their `Unconfirmed:` claims (reproduction comes first for those), their Limitations, and their Gotchas; a claim that
is confirmed moves here, and so does a [found issues](found-issues.md) entry once it is reproduced. Each entry is one
bullet under its owning guide, with its links pointed back at the guide, and says how it was reproduced; the Contents
list counts each guide's entries. Line numbers and identifiers drift: re-check the code before acting on an entry
(STRUCTURE.md protocol step 5), and delete it in the same commit that fixes it or shows it is gone. A defect the owner
decides to keep moves back to the guide as a Limitation with the decision. A new confirmed defect goes here, not into
the guide.

This file holds open entries only, written in the present tense. Do not add history here: which entries moved in
when, who fixed what and how, and what the owner decided about an entry that has left belong in the commit message of
the commit that moves, fixes, or closes it (`git log -- docs/backlog/known-issues.md`), and in the guide's Limitation
when the owner keeps the behavior. When a fix closes part of an entry, rewrite the entry to what is left.

Sources the entries name (drop a line when no entry names it any more):

- [Send preparation, 2026-11-26](../reports/measurements/server/send-preparation-2026-11-26.md): `util/sendProbe.mjs`
  on one long real chat.
- Reproduction round of 2026-11-27: no report in the repository; the probes, named by repository path, and the agents'
  reports are kept with the review material outside the repository.

## Contents

- [app-shell](#app-shell) (1)
- [backup-sync-hub](#backup-sync-hub) (1)
- [chat-store](#chat-store) (1)
- [chat-transcript](#chat-transcript) (1)
- [plugin-data-access](#plugin-data-access) (1)
- [server-generation](#server-generation) (3)
- [server-resources](#server-resources) (1)
- [structured-memory](#structured-memory) (3)
- [test-harness](#test-harness) (2)
- [ui-theming](#ui-theming) (2)

## app-shell

Guide: [App Shell](../structure/app-shell.md#known-hazards).

- The window error handler throws on an `error` event without an error: `updateErrorHandling` reads
  `event.error.target`, so an event whose `error` is null (Chrome sends one for "ResizeObserver loop completed with
  undelivered notifications", and a cross-origin script error has none) makes the listener throw a `TypeError` of its
  own before it decides whether to alert. No current code path is known to set off a ResizeObserver loop. Reproduced on
  2026-11-27 at `561f3adbc` by the reproduction round's probe `src/ts/WindowErrorHandling.probe.test.ts` (a happy-dom
  `ErrorEvent` with `error: null` after `loadData`; an event carrying an `Error` alerts as designed).
  [Handler](../../src/ts/bootstrap.ts#L445)

## backup-sync-hub

Guide: [Backups, Realm Hub](../structure/backup-sync-hub.md#known-hazards).

- An upstream backup commit whose 200 body cannot be read is reported as failed: `commitUpstreamImport` swallows the
  `res.json()` error, the empty answer becomes a malformed-answer error, and that path unregisters the
  restore-selection hook, although the server answers 200 only after it has replaced the database. The user is told
  "The answer is not a committed RisuAI backup import", and after the reload the tab keeps its old prompt preset, model
  preset and persona where they still resolve (otherwise the first restored ones) instead of the backup's selection. A
  gateway status keeps the hook and shows the "may have been restored; reload" notice. Reproduced on 2026-11-27 at
  `561f3adbc` by the reproduction round's probe `src/ts/drive/upstreamCommitUnreadable.probe.test.ts` (a truncated
  JSON body on a 200; controls: a 524 and a readable 200). [Answer read](../../src/ts/drive/upstreamBackupClient.ts#L137)
  · [Unregister](../../src/ts/drive/upstreamBackupClient.ts#L288)

## chat-store

Guide: [Chat Store: Chat Module, Write Protocol, Checkpoints](../structure/chat-store.md#known-hazards).

- Taking a save cycle's chat creates costs time quadratic in the queued creates of one character, on the main thread:
  `takeChatWork` sorts them with a comparator that calls `memberIndex` (an `indexOf` over the member list through
  Svelte proxies), and each create scans the list again for its server insertion index. One call took 0.22 s for 300
  creates, 2.1 s for 1,000 and 18.7 s for 3,000 under Vitest with empty chat bodies. The chat list's JSON import of
  many chats and a plugin handing back a character with many new chats reach it; edits to saved chats and a single New
  Chat do not sort, and restores install chats without a tab save cycle. Reproduced on 2026-11-27 at `561f3adbc` by
  the reproduction round's probe `src/ts/storage/tests/chatCreateOrdering.probe.test.ts` (tagged slow).
  [Sort](../../src/ts/storage/chatStore.svelte.ts#L6003) · [Placement](../../src/ts/storage/chatStore.svelte.ts#L6049)

## chat-transcript

Guide: [Chat Transcript: Rows, Scrolling, Message Row, Editors](../structure/chat-transcript.md#known-hazards).

- Saving a long message through the automatic popup editor (the default) moves the view when the view's top is inside
  that row: the popup path records no `editorPlace`, the row collapses to its editor layout while the popup is open,
  scroll anchoring moves to an earlier row, and the save leaves the reader there. In the run a 1,313 px row went to
  439 px while editing and the marked passage ended 874 px lower in the view; the inline editor and the popup with the
  view's top near the row's start return to the place, and a close without changes keeps it. Reproduced on 2026-11-27
  at `561f3adbc` in headless Chrome by the reproduction round's script
  `docs/reports/surveys/fork-chat-scroll/probePopupSave.mjs`. [Popup guard](../../src/lib/ChatScreens/Chat.svelte#L847)
  · [Record](../../src/lib/ChatScreens/Chats.svelte#L803) · [Restore](../../src/lib/ChatScreens/Chats.svelte#L838)

## plugin-data-access

Guide: [Plugins: Database, Character and Chat Reads and Writes](../structure/plugin-data-access.md#known-hazards).

- The guide's Gotchas say "a chat left out is deleted, never the last one" of a character a plugin hands back. The
  code keeps an omitted chat in its slot, as `risuai.d.ts` tells plugin authors, moves only the supplied chats among
  their own slots, and treats an empty list as no change. Reproduced on 2026-11-27 at `561f3adbc` by the reproduction
  round's probe `src/ts/plugins/apiV3/pluginOmittedChats.probe.test.ts` (`getChar` then `setChar` with a partial, a
  reordered and an empty list). [Reconciliation](../../src/ts/storage/chatStore.svelte.ts#L5032) ·
  [Plugin contract](../../src/ts/plugins/apiV3/risuai.d.ts#L1403)

## server-generation

Guide: [Server generation: jobs, channels, transforms, LLM and token routes](../structure/server-generation.md#known-hazards).

- Every send runs the history's scripts again for every history message: `assemblePrompt` awaits one
  `scripts.process(..., "editprocess")` per entry, a script worker round trip each, and keeps no result between sends.
  On a long chat this is most of what a send prepares once its token counts are cached: 772 worker calls, 2.6 of 2.9 s.
  Measured on 2026-11-26 at `9a03c3133` with `util/sendProbe.mjs --tokenizer-caching on` (a preview of a
  384-message, 7.0 MB chat, warm median of four runs).
  [History loop](../../server/src/prompt/assemble.ts#L1816) ·
  [Measurement](../reports/measurements/server/send-preparation-2026-11-26.md#real-chat)

- A streaming Continue of a message without `generationInfo` stores no context report: `writeReplyGenerationInfo`
  writes only when the stored reply already has `generationInfo`, so a Continue of an imported reply, or of the
  composer text Continue appends as a message, saves the text and no report (the buffered path stores it). The context
  meter, the "used in the last send" badges and the memory thread reminder chip then read an older report, or none.
  Reproduced on 2026-11-27 at `561f3adbc` by the reproduction round's probe
  `server/src/tests/continueContext.probe.test.ts` (both streaming cases end `done` with `generationInfo` undefined;
  controls: a reply with generation info, and a buffered Continue). [Guard](../../server/src/prompt/runner.ts#L2312) ·
  [Buffered write](../../server/src/prompt/runner.ts#L2407)
- The `GenerationCommand` doc comment ends "The memory commands are the only ones a group chat runs.", but group chats
  are archived (STRUCTURE.md D6) and job admission refuses the memory commands for them with `groupArchived`. Confirmed
  by reading on 2026-11-27 at `561f3adbc` against the refusal cases of `server/src/tests/generations.test.ts`.
  [Comment](../../shared/jobs.ts#L124) · [Refusal cases](../../server/src/tests/generations.test.ts#L633)

## server-resources

Guide: [Server resources](../structure/server-resources.md#known-hazards).

- A chat whose stored metadata holds a malformed `memos` refuses unrelated metadata and whole-chat writes (rename,
  bookmark, folder) with `chat.memos must be a plain object`, because `normalizeChatMeta` checks the whole map after
  each op; Retry resends the same snapshot and Discard reloads the same stored value. A write that repairs the field
  gets through: an unset, a valid map, or adding a memo in the memo panel (the merge treats a non-map as empty). No
  current path stores such a value (chat import drops invalid memos, restores and the upstream import check or reset
  it, plugins keep the stored value), so it takes old or hand-edited data. Reproduced on 2026-11-27 at `561f3adbc` by
  the reproduction round's probe `server/src/tests/malformedMemos.probe.test.ts` (stored `memos: []`; controls: no
  memos, an unset, a valid map, a memo add). [Validator](../../server/src/data/chats.ts#L70) ·
  [Meta op](../../server/src/data/chatStore.ts#L2591)

## structured-memory

Guides: [Structured Memory Read Path](../structure/structured-memory/read.md#known-hazards) and
[Structured Memory Threads and Reminders](../structure/structured-memory/threads.md#known-hazards).

- A stored event whose `sources` hold a null element makes every send and preview of its chat fail at assembly:
  `coveredMessages` reads `source.messageId` for an anchored active event, and `prepareRetrieval` destructures each
  element before its `retracted` check, so retracting the event does not help (removing it after retraction does). The
  native snapshot restore admits such an element (`checkMemoryRow` does not check the elements); the chat-file restore
  and the memory package refuse it, and neither the writer nor the memory panel can create one. Reproduced on
  2026-11-27 at `561f3adbc` by the reproduction round's probe
  `server/src/prompt/memory/structured/nullSources.probe.test.ts` (a preview job ends with an assembly error;
  well-formed sources and a non-array `sources` pass). [Coverage](../../shared/structuredMemory.ts#L1910) ·
  [Retrieval](../../server/src/prompt/memory/structured/retrieve.ts#L1020) ·
  [Row check](../../server/src/data/memoryStore.ts#L361)
- The reminder popover keeps "Ask for suggestions" on during a local send and while a row edit waits for its answer
  (`suggestionsOff` covers only loading, a failed read and no rows), while the row buttons are off. During a send the
  press opens the Threads tab's "Needs a look" view read-only with a busy toast and starts nothing. Reproduced on
  2026-11-27 at `561f3adbc` by the reproduction round's probe
  `src/lib/ChatScreens/MemoryThreadReminderBusy.probe.test.ts`.
  [suggestionsOff](../../src/lib/ChatScreens/MemoryThreadReminder.svelte#L98)
- Opening the playground transcript does not refresh the quiet-thread list: the effect in `watchChatVisibility` reads
  only while `selection.chatOpen` is true, and the router opens the playground with it false, so the chip counts a
  thread answered on another device until its popover is opened. Reproduced on 2026-11-27 at `561f3adbc` by the
  reproduction round's probe `src/ts/process/PlaygroundQuietThreads.probe.test.ts` (no thread read on playground open;
  an ordinary chat open reads and clears the chip). [Effect](../../src/ts/process/chatStatus.svelte.ts#L633) ·
  [Router](../../src/ts/router/router.svelte.ts#L290)

## test-harness

Guide: [Test Harness](../structure/test-harness.md#known-hazards).

- `createResourceClientMock` does not reach the sync module in three test files: its async factory loads the real
  client, which comes back into the save graph through `serverAuth` before the mock is in place. In
  `src/ts/plugins/apiV3/hostApiChats.test.ts` every save fails with `indexedDB is not defined`, so the eleven cases
  whose getter waits on a flush (cold `getChats` pages, full `getDatabase` reads) pass only through the `loaded()`
  fallback of `withDetachedDatabaseChats`; `StorageSettings.test.ts` and `UserSettings.test.ts` bind the real client
  too, with no failing save in their assertions. Mocking `serverAuth` puts the mock in place; the other users of the
  factory mock `serverAuth` or the whole adapter. Reproduced on 2026-11-27 at `561f3adbc` by the reproduction round's
  probe `src/ts/plugins/apiV3/pluginGetterFlush.probe.test.ts`.
  [Factory](../../src/ts/storage/tests/resourceClientMock.ts#L41) ·
  [Fallback](../../src/ts/plugins/apiV3/v3.svelte.ts#L1904)
- The browser spec case "a locked message that is not the last row renders raw while locked and transformed once when
  the lock ends" fails at its raw-text assertion: since `69fe979e7` a locked message with no stream chunk keeps its
  last body or a spinner until the lock ends, and the spec's `seq: 0` lock plus forced remount now shows the speaker
  and the spinner. The spec is stale, not the product. Any change to `shared/sections.ts` selects this spec, so such a
  change reports a red e2e run. Reproduced on 2026-11-27 at `561f3adbc` (two runs of the case; the reproduction
  round's probe `src/lib/ChatScreens/Chat.lockedRow.probe.test.ts` shows the hold below the browser).
  [Spec](../../e2e/serverTransform.spec.ts#L402) · [Hold](../../src/lib/ChatScreens/Chat.svelte#L409)

## ui-theming

Guide: [UI Components and Theming](../structure/ui-theming.md#known-hazards).

- Escape from the page body with the OOC panel and the bookmark list open closes the OOC panel and leaves the bookmark
  list open, against the Escape order: both are `document` capture listeners, the OOC panel's runs first and yields
  only to message search and dialogs, and its `stopPropagation` makes Svelte skip the bookmark list's callback. Escape
  from a focused bookmark control closes only the bookmark list. Reproduced on 2026-11-27 at `561f3adbc` by the
  reproduction round's probe `src/lib/Others/BookmarkOocEscape.probe.test.ts` (App mounted; controls: the OOC panel
  alone, the memo panel first, a focused bookmark button). [OOC handler](../../src/lib/Others/OocPanel.svelte#L151) ·
  [Bookmark handler](../../src/lib/Others/BookmarkList.svelte#L71)
- The side chat list's test "choosing Copy keeps the chat's memos and requests memory inheritance from its source"
  fails under load when its whole file runs: it asserts on every `authFetch` call, and the background save of an
  earlier Copy test, whose inheritance task nothing awaits before teardown, can land inside it as a resource batch
  request (the shared mocked `Response` then logs "Body has already been used"). It failed 3 of 20 whole-file overload
  runs and none of 20 runs of the case alone; no second inheritance request from one Copy was seen. Reproduced on
  2026-11-27 at `561f3adbc` with `pnpm --silent test:overload --runs 20 --cpu 5 src/lib/SideBars/SideChatList.test.ts`.
  [Assertion](../../src/lib/SideBars/SideChatList.test.ts#L756) ·
  [Unawaited inheritance](../../src/ts/process/chatMemoryInherit.svelte.ts#L106)
