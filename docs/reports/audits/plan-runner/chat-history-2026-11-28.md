# Chat History Plan audit, 2026-11-28

- Plan: `docs/plan/chat-history.md`
- Commit audited: `a021a1505` (first draft). The confirmation turn read the uncommitted corrections in the working
  tree; the revised plan is the one committed with this report.
- Mode: `full`, then one confirmation turn over the changed sentences
- Models: GPT-6-Astra (`xhigh`), read-only, run before plan-runner (two turns, about 35 minutes, 7.7 M tokens); this
  report by the drafting session's model (Claude Fable 5.2). The second attempt (a fresh view) was not needed.

**No P1 is `open`.** Four calls are the orchestrator's and the owner can undo them: A1's subtraction, A2 and A10 are
`narrowed`, A5 is a `limitation`. A10 changes something the owner was told: importing a history file now replaces the
history instead of merging into it. A16, filed in the confirmation turn about A4's correction, was corrected after
that turn to the chat export's own rule and was not read again. A15 stays `unverified` until slice 10 measures it.

## Counts

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------- | --------------------------- | -------- |
| P1         | 2           | 0                           | 0        |
| P2         | 9           | 1 (A16)                     | 0        |
| P3         | 3           | 0                           | 0        |
| unverified | 1           | 0                           | 1 (A15)  |

## How it went

1. **Audit of the first draft.** 2 P1, 9 P2, 3 P3, 1 unverified. The auditor read every cited path and identifier
   (all resolve), traced the four mutation sites of D9 and their callers, and ran in-memory SQLite probes: the page
   cutter's encoding, the refusal of a nested `BEGIN`, `VACUUM INTO` blocking the event loop, and the store's row
   check accepting a memory row the file restore's parser refuses. File-backed WAL overlap was read against SQLite's
   documentation, not run. It named D24 as the Decision that costs most for what it protects (A9, A10). The README's
   four re-check entries hold as written.
2. **First attempt.** Three findings were answered by removing a mechanism: the read transaction held across turns
   (A2), the merge of an imported file (A10), and the capture of memory runs (part of A1). A5 became a Limitation, and
   the rest were corrected sentences. The auditor's mechanism notes were folded in as well (D1's version check before
   any PRAGMA, D6's `busy_timeout` on the reader, D8 through `ensureFreeSpace`, D9's hook before the op's first write
   and the list of changes only the pass covers, D14's two decoding levels, D17's write count from the scan's start).
3. **Confirmation turn.** Of A1 to A15: resolved against the code, 14 confirmed and A15 unverified; the Goal's result
   kept, 13 confirmed, A15 unverified, and A4 disputed, with A16 filed about it. It answered three questions asked of
   it: no write to memory pages, events, or threads leaves `memory_state.revision` as it was within one incarnation; a
   pass cannot publish an older read after a hook's capture once both are synchronous, and a check before each chat is
   enough around `replaceAll`; and a validated file's rows install into emptied tables with their own sequence keys.
   Five "Noted" lines went into D5, D24 and slice 9 (the stored key is the one read with the chat; the validator
   covers three memory kinds, every captured metadata field and `contentHash`; the replace consent is checked again
   in the install's transaction).
4. **After the turn.** A16 was corrected by taking `exportChatMemory`'s rule as it is, which needs the capture to
   record whether the chat held memory rows (`memoryRows`, D4). No further turn was sent.

## Findings

Each entry: severity, class, `today` or `introduced`; the plan sentence; the code; the disposition.

### P1

- **A1** (outcome, introduced). D5, first draft: "A chat is examined when its `(epoch, chatSeq, revision)` differs
  from the lineage's", while D4 captures structured memory. A memory write raises `memory_state.revision`
  (`server/src/data/memoryStore.ts` ~983) and leaves `chats.revision` alone, so a memory page edited alone was never
  examined, by the pass or by the hook. Trigger: edit a memory page, wait for a pass, delete the character.
  **`fixed in plan`** (confirmed), with a subtraction: the key gains `memory_state.revision`, and captures hold
  pages, events and threads but no runs, since the paths that bypass the revision (`copyStagedRuns`,
  `pruneRunPrompts`) touch runs only. The plan no longer promises that a capture holds runs; a chat file never did.
- **A2** (method, introduced). D6, first draft: the pass "reads one chat inside a read transaction and yields after
  each page", and D9's hook reads "from the last committed state" on the same connection. A reader inside a
  transaction does not see commits made after it began, and a second `BEGIN` on that connection is refused, so a
  hook firing while a pass was mid-chat would capture another chat's older state or fail. **`narrowed`** (confirmed):
  every chat is read whole in one synchronous turn, by the pass and the hook alike, and the pass yields only between
  chats; D7's `onMaintenance` listener is gone with the held transaction. The plan no longer promises a yield inside
  one chat's read; the turn's length is a Limitation that slice 10 measures.

### P2

- **A3** (method, introduced). D15, first draft: "`importChat`'s inner `addChats` becomes an exported function".
  `addChats` takes chats and positional memory records and closes over the character id; the envelope's folders,
  the memory lookup by the file's chat id and the fresh chat id are in the v2 branch around it
  (`src/ts/characters.ts` ~537, ~607), and `createChat` keeps a valid free id. A capture of a chat deleted forever
  would have come back under its old id. **`fixed in plan`** (confirmed): the whole v2 branch is extracted, with a
  test for the free id.
- **A4** (outcome, introduced). D14, first draft: `read` returns "the envelope `exportChat` writes". The export also
  removes a sealed `hypaV3Data` and, when the chat has memory rows, the `generationInfo.memory` receipts
  (`src/ts/process/structuredMemory.svelte.ts` ~1755), which the import does not do, so a restored chat would show
  receipts of runs it does not have. **`fixed in plan`**: the client applies the export's two rules before importing
  or saving. The first correction removed receipts always; the confirmation turn disputed that (A16), and the rule is
  now the export's.
- **A5** (method, today). D14: the memory lists are "parsed from the captured row texts". The store's row check
  (`checkMemoryRow`, `memoryStore.ts` ~362) is looser than the file restore's parser (`parseRestoredRecords`,
  `server/src/prompt/memory/structured/restore.ts` ~136): a stored row can be one the restore refuses. When: a chat
  whose memory rows came in through a whole-store import with a shape the writer never produces. How often: not
  observed. Loss: the new chat is created without its memory, with the existing notice; the capture and the original
  are untouched. A fix would be a restore path of its own. **`limitation`** (confirmed); slice 5 runs the restore
  parser over an ordinary chat's envelope.
- **A6** (outcome, introduced). D7 "A run does nothing while the setting is off" against D20 "the cleanup still runs
  on the timer". **`fixed in plan`** (confirmed): off captures nothing, and orphan marks and cleanup still run; the
  first Limitation no longer promises "one interval" when passes are skipped.
- **A7** (outcome, introduced). D12 counted "the pages' text bytes plus the capture rows' bytes" and recounted at
  open from the pages alone. **`fixed in plan`** (confirmed): the counted bytes are the pages' text bytes only,
  everywhere.
- **A8** (outcome, introduced). D23: "a copy stays in the chat history for up to `chatHistoryDays` days". A pin
  outlives that, the size cap ends it earlier, a failed capture leaves none, and a history turned off still holds
  earlier copies. **`fixed in plan`** (confirmed): the sentence says copies may remain and where to remove them, with
  the setting on or off.
- **A9** (method, introduced). D24 and slice 9 left out the app's 100 MiB body cap (`server/src/app.ts` ~879), the
  tracked lifetime of a streamed export with its one finalizer (`server/src/routes/backups.ts` ~378), and that
  `VACUUM INTO` blocks the serving thread. **`fixed in plan`** (confirmed): D24 and slice 9 name each, and slice 9
  lists `server/src/app.ts`.
- **A10** (method, introduced). D24, first draft: a merge that adds pages, lineages and captures by key. It did not
  say how reference rows are rebuilt against new sequence keys, how deep the validation goes, or where the merge
  commits against captures and cleanup. **`narrowed`** (confirmed): an import replaces the history in one transaction
  after a validation that follows `walkCheckpointSnapshot`, and asks first when captures exist. The plan no longer
  promises merging a file into an existing history.
- **A11** (method, introduced). Slice 1 added the guide "with its Scope and Files"; the docs check requires every
  heading (`util/docsBudget.mjs` ~70). **`fixed in plan`** (confirmed).
- **A16** (outcome, introduced; filed about A4's correction). D15, as corrected: receipts removed "of every message
  and candidate". A receipt can be a notice written without a run (`writerNotice`,
  `server/src/prompt/assemble.ts` ~566), which an export keeps when the chat has no memory rows; removing it hides the
  notice and turns Coverage from `skipped` to `pending`. Trigger: a plugin memory model, a chat without records, one
  message, then a chat made from its capture. **`fixed in plan`**, not read again: the capture records whether the
  chat held memory rows, and receipts are removed only then, as `exportChatMemory` does.

### P3

- **A12**. Current State said only the checkpoint load passes `inTransaction.before` (the automatic save does too,
  `checkpointService.ts` ~154) and that every side database sets `synchronous = NORMAL` (the asset ledger does not).
  **`fixed in plan`** (confirmed).
- **A13**. The Order paragraph missed files two slices edit (`server/src/app.ts` in slice 3, the language files in
  slice 7, `shared/chatHistory.ts`, `storageSettingsData.ts`, `SideChatList.svelte`, the route test, the guide,
  `ownership.json`) and left two test files unnamed. **`fixed in plan`** (confirmed): the order is total, with the
  shared files listed.
- **A14**. Cross-references pointed at the wrong Decision (orphans, the status, the list). **`fixed in plan`**
  (confirmed).

### Unverified

- **A15**. "The first pass stores about as many bytes as the chats take in the main database", and the length of a
  capture's synchronous turn. Nothing to measure exists yet. The Limitations now say "not measured", and slice 10
  measures a transcript-heavy and a memory-heavy store, the history file with its WAL. **`open`** as unverified.

## Noted, not recommended

None filed.
