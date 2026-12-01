# Structured Memory Page Updates: Patches, Compaction, Pending Events

## Scope

- Owns patch prompts and admission, line deltas, section compaction, and flushing deferred page updates with or without
  a recording window.
- See [writer](writer.md) for settings, extraction and the window's closing write, [records](records.md) for stored
  shapes, [lifecycle](lifecycle.md) for clearing or carrying pending fields, and [page tools](pages.md) for manual
  edits.

## Files

- `server/src/prompt/memory/structured/patches.ts` owns `mergePatchTargets`, `showTargets`, `parsePatches`, `readDelta`,
  `currentSectionLines`, `applyLineDelta`, `applyPatches`, `commitPages` and `sectionTargetChars`.
- `server/src/prompt/memory/structured/compact.ts` owns `compactionTargets`, `compactionChunks`, `readCompaction`,
  `readBatchCompaction` and `applyCompactions`.
- `server/src/prompt/memory/structured/prompts.ts` supplies `patchSlots`, `patchRulesFor`, `PATCH_FORMAT`,
  `PATCH_RULES`, `assemblePatchPrompt`, `compactRules`, `compactSlots`, `batchCompactSlots`, `assembleCompactPrompt` and
  `assembleBatchCompactPrompt`.
- `server/src/prompt/memory/structured/writer.ts` owns orchestration: `pendingBatch`, `buildPatchPrompt`,
  `patchEvidence`, `compactChanges` and `flushPendingPatches`. `server/src/prompt/memory/structured/pages.ts` applies a
  `PageStamp` through `changeSection`.
- `server/src/prompt/memory/structured/flushJob.ts` owns `runMemoryFlush`. The staged caller is `rebuildWork` in
  `server/src/prompt/memory/memoryTasks.ts`.

## Flows

### Deferring page updates

After admission, a live window with targets can defer patch and compaction calls. Its event keeps the resolved targets
in `pendingPatch` and its receipt sets `patchDeferred`. Threads, page creation, scene, links, held-candidate changes and
the recorded run still commit with the event in [one closing write](writer.md#invariants).

The window flushes when the count of eligible pending events plus itself reaches `patchBatchEvents`, when
`patchFlushImportant` is on and this event reaches `importantEventGrade` or creates a page, or when their targets name
more than `pendingPatchPages` distinct pages. The count of distinct ids precedes filtering for live pages. With a
threshold of 1, every eligible window flushes, including when the setting is restored to 1 with work waiting.

A window without targets leaves pending events alone. Historical windows and dry runs patch only their own targets. Dry
runs skip compaction. A repeat keeps its event's pending field. See [writer settings](writer.md#state) for the controls.

### The patch call

`pendingBatch` starts with stored active events with well-shaped pending fields and keeps those still active after
reconciling against the stored transcript messages. It excludes events marked for re-record and the event the window
re-records. `mergePatchTargets` walks pending events in storage order, then the current plan. It takes pending targets
only from live non-scene pages and keeps one row per page in first-seen order, joining reasons within `factChars`.

`showTargets` shares the prompt budget across rows. Its comment owns charging order, whole editable bodies, `notShown`,
locked excerpts, empty character slots, and `allLocked` and `overBudget` refusals. It offers `maxChars` on a shown
non-scene body at or above 85% of its budget, rounded down, without a correction or dispute. The prompt asks the model
to drop passed detail and repetition on upsert.

`patchSlots` puts the event in `previous`, preserving every key line and its speaker. A batch uses an `events` list in
storage order, with the window's event last. `patchRulesFor` keeps the applicable rules in `PATCH_RULES` order, plus a
later-event override for a batch. The source owns the predicates for locked or omitted sections, candidate reasons, page
types, editable or empty character slots, disputes, corrections, takebacks, size guidance and deltas. Default prompt
previews use the full rules. [Fine-tuning](read.md#prompt-fine-tuning) uses the same runtime slot values.

A window's custom or batched patch prompt must fit the run record margin before the call. Oversize fails `inputTooLarge`
and clears `patchInput`. No rows means no patch call. A failed request or unreadable patch answer records `patchFailed`,
leaving the window open and earlier events pending. An eligible retry [reuses analysis](writer.md#a-writer-run) and
builds fresh patch rows.

### Line deltas

`PATCH_FORMAT` shows the line op. The rules prefer it when a shown, undisputed character list section has at least three
nonblank current lines and no `maxChars`. They ask for an upsert for identity, current state, disputed sections,
sections with size guidance, empty slots and non-character pages. `MEMORY_DELTA_SLOTS` covers `condition`,
`relationships`, `knowledge`, `goals`, `inventory` and `openContinuity`.

`readDelta` reads a delta whole or drops it as `malformed`. See [record limits](records.md#patch-and-flush-fields) for
the list and text bounds. The reader strips `(was: ...)` lines from additions and replacements. The matcher excludes
whole stored `(was: ...)` records, including continuation lines, by tracking balanced parentheses.

After the seen check, `applyLineDelta` selects distinct original lines for removals and replacements. It compares
whitespace-collapsed text up to the first 300 characters, then tries a unique `- <key>:` prefix if no whole line
matches. It removes and replaces the selected lines, then adds lines that are absent. A bad match or an ineligible
section gives `deltaMismatch`. A result with no text gives `deltaEmpty`. Use `delete` to remove a section. Both have
`structuredMemory.warningKinds` strings. A successful delta follows the upsert path, including conflict, length and
history rules. The run keeps the parsed delta and the page keeps the resulting body.

### Compaction

A dry application of returned patches finds targets through `compactionTargets`. A changed, eligible section over its
budget gets a call aimed at 85% of that budget, rounded down. The module header owns eligibility and the single-answer
rules. Compaction frames are code-owned and carry language, date rules and preset and owner instructions.

`compactionChunks` groups targets in order up to `sectionBodyChars` (4,000) of bodies. One section takes the single
frame. A larger chunk takes one batch frame with page id, type, title, heading, target length and body per section. The
batch includes the relevant heading rules once per group. `readBatchCompaction` takes the first item naming each target
and accepts a nonblank shorter body. An omitted target in a readable list warns `compactionFailed` with no single call.
An unusable or unshortened body warns `compactionNotSmaller`. Unreadable batch JSON or a missing list triggers single
calls for that chunk. A failed call, including an empty response, warns for each target. A thrown failure propagates.

`applyCompactions` applies a shorter answer through `changeSection` only if the closing attempt still changes the
section to the same body and compaction is still allowed. A patch and its compaction have separate history entries in
the same write.

### Settling a batch

Each closing attempt checks that the participating events still qualify and equal the records used for the patch prompt.
A mismatch, or a batch window that has become a repeat, refuses `windowChanged`. The closing write clears the
participants' pending fields, including events whose pages were absent or whose targets `showTargets` refused. The
receipt lists the shown-target refusals. Page refusals during patch application warn and other pages can commit.

For patch and compaction changes, `patchEvidence` supplies evidence from the events that named each page. The newest of
those events in batch order owns the history entry, and their highest grade feeds highlighting. `changeSection` keeps
the newest 32 provenance ids and source anchors each, retaining older evidence for identical upserts, disputed joins and
compactions as its comment describes. The scene and created pages keep the window's stamp. Relationship links still come
from the current event.

### Flushing without a window

`flushPendingPatches` uses the same eligible events, patch prompt, compaction and fresh-event checks. It commits a
settled flush run with the changed pages and cleared events. The run keeps stage usage, a page receipt, and up to eight
event titles. With only missing or refused targets it settles the events and logs the flush without a model call. With
no eligible event it returns an empty result. A failed patch request or unreadable answer leaves pages, pending events
and their revision intact. A standalone command attempts to append the failure as a separate run.

The caller supplies admission and the write fence. See [the command](../server-generation.md#prompt-job-execution) for
the live lease and [the swap](rebuild.md#the-swap) for its staged caller. The
[`StructuredMemoryFlushResult` fields](records.md#patch-and-flush-fields) are returned to the caller.

## State

- `MemoryEvent.pendingPatch` is the durable queue, holding resolved page ids and reasons. The contents mark and panel
  count describe waiting events. See [records](records.md#patch-and-flush-fields) for the fields.
- `MEMORY_SECTION_BUDGETS` sets section budgets in code. `memorySectionOverBudget` also supplies the health count's
  threshold. The stored page body and its history are authoritative.

## Coupling

- The [writer](writer.md#a-writer-run) provides the captured settings, stage connections and retry behavior.
  `analysis.ts` and `patches.ts` share `answerJson`, `readList` and `readConfidence`.
- The [panel](read.md#the-memory-panel) exposes the count and command. The [lifecycle guide](lifecycle.md) owns repairs,
  page reference remapping, copies and rewind behavior.

## Invariants

- Keep row selection, prompt rules and admission aligned. `RULES` and `PATCH_RULES` govern the hand-off for `identity`,
  `currentState` and `condition`. The last two are present-only slots in `PRESENT_ONLY_SLOTS`.
- Keep patch admission tied to the sections the call actually saw. A refusal cancels its page group except for
  `sectionTooLong`, which refuses only that patch. The module header owns conflict and evidence rules.
- Keep the successful flush run, pending-event settlement and page changes in the same memory write. Revision retries
  reuse the model answers.

## Recipes

- For a patch rule or op, start at `patchRulesFor` and `PATCH_FORMAT`, then check `showTargets`, `parsePatches` and
  `applyPatches` against the changed prompt. See [fine-tuning](read.md#prompt-fine-tuning) when changing slots.
- For compaction prompt changes, keep the two frames and their readers aligned. Compare against the
  [section budgets](records.md#patch-and-flush-fields) and the health count.

## Tests

- `patches.test.ts` and `compact.test.ts` exercise row selection, admission and compaction using in-memory records.
  `prompts.test.ts` uses the real CBS evaluator for prompt and slot contracts.
- `server/src/tests/memoryTasks*.test.ts` uses the real writer with scripted provider results for batching and commit
  behavior. `memoryJobs*.test.ts` exercises command admission and the result wire.
- Focused command:
  `pnpm --silent test:agent patches.test.ts compact.test.ts prompts.test.ts server/src/tests/memoryTasks*.test.ts memoryJobs`.
  Not tested there: provider behavior with real batched answers.

## Known Hazards

### Limitations

- `maxChars` guides the model. A body within `sectionBodyChars` can exceed the guidance and still pass admission.
  Decision: Structured Memory Writer Cost D11.
- Compaction starts over the full section budget and aims at 85%. A shorter answer can still end above budget. Decision:
  Structured Memory Writer Cost D12 (owner, 2026-11-30).
- A section a failed or discarded compaction left long waits for its next change. So does one a readable batch answer
  leaves out or does not shorten. Decision: Structured Memory D13, archive, and Structured Memory Writer Cost D13.
- An unreadable batch answer costs one extra call before the single calls for that chunk. Decision: Structured Memory
  Writer Cost D13 (owner, 2026-11-30).
- A delta that fails to apply cancels the event's other patches for that page. Other pages can still commit. Decision:
  Structured Memory Writer Cost D16.
- An unmatched closing parenthesis inside a stored `(was: ...)` record can end the scan early and leave continuation
  lines in the delta's input. Decision: Structured Memory Writer Cost D16.
- While an event is pending its pages lack its changes, though a send still reads the event itself. Without an eligible
  later window or an “Apply now” press, a chat never recorded again keeps them waiting. Decision: Structured Memory
  Writer Cost D27.
- A failed patch call ends the run and the window stays open, because one page refresh must not close a window. Only its
  analysis is reused. Decision: Structured Memory D3, archive, and Structured Memory Writer Cost D1 (owner, 2026-11-30).
- A locked or changed page can refuse its patch group, delaying that page's other changes to a later window. Decision:
  Structured Memory D3, archive.
- A section whose text is retained by an identical upsert, disputed join, or compaction keeps only the newest
  `sectionEvidence`. An older dropped event can still support it while it reads `unsupported`. Decision: Structured
  Memory slice 4a, archive.
- A section with standing `userCorrected` gets no compaction. A disputed join keeps its standing and newest values. Past
  the hard length limit only that patch is refused and the person trims it. Decision: Structured Memory D13, archive.
- `takenBack` is advice, so the model can write the text again. Only a scene field is held. Decision: Structured Memory
  slice 7b, archive.
- Section budgets count characters and leave `requiredCap` to the read path. Compaction precedes the commit, so record
  now waits for it and a deadline can cost the analysis and patch calls. `compactionFailed` holds no provider text.
  Decision: Structured Memory D13, archive.
