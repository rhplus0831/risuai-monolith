# Structured Memory Page Updates: Patches, Compaction, Pending Events

## Scope

- Owns patch prompts and admission, structured entries, section compaction, and flushing deferred page updates with or
  without a recording window.
- See [writer](writer.md) for settings, extraction and the window's closing write, [records](records.md) for stored
  shapes, [lifecycle](lifecycle.md) for clearing or carrying pending fields, [the edit route](records.md#the-edit-route)
  for a person's section edits, and [page tools](pages.md) for whole-page tools.

## Files

- `server/src/prompt/memory/structured/patches.ts` owns `mergePatchTargets`, `showTargets`, `parsePatches`,
  `currentSectionLines`, `applyPatches`, `commitPages` and `sectionTargetChars`.
- `server/src/prompt/memory/structured/compact.ts` owns `compactionTargets`, `stagedCompactionTargets`,
  `compactionChunks`, `readCompaction`, `readBatchCompaction`, `applyCompactions` and `applyStandaloneCompactions`.
- `server/src/prompt/memory/structured/prompts.ts` supplies `patchSlots`, `patchRulesFor`, `PATCH_FORMAT`,
  `PATCH_RULES`, `assemblePatchPrompt`, `compactRules`, `compactSlots`, `batchCompactSlots`, `assembleCompactPrompt` and
  `assembleBatchCompactPrompt`.
- `server/src/prompt/memory/structured/writer.ts` owns orchestration: `pendingBatch`, `buildPatchPrompt`,
  `patchEvidence`, `compactChanges`, `compactStagedPages` and `flushPendingPatches`.
  `server/src/prompt/memory/structured/pages.ts` applies a `PageStamp` through `changeSection`, `changeEntry`, and
  `changeRelationship`.
- `server/src/prompt/memory/structured/compactPreview.ts` owns `runMemoryCompactPreview`, a person's preview, which the
  [command runner](../server-generation.md#runtime-modules) dispatches. `pressMemoryCompactPreview` in
  `src/lib/Others/StructuredMemory/memoryRecordPress.ts` submits it; `previewCompact` and `applyCompact` in
  `src/lib/Others/StructuredMemory/PagesTab.svelte` hold and apply the result.
- `server/src/prompt/memory/structured/flushJob.ts` owns `runMemoryFlush`. The staged caller is `rebuildWork` in
  `server/src/prompt/memory/memoryTasks.ts`.

## Flows

### Deferring page updates

After admission, a live window with targets can defer patch and compaction calls. Its event keeps the resolved targets
in `pendingPatch` and its receipt sets `patchDeferred`. Threads, page creation, scene, links, held-candidate changes and
the recorded run still commit with the event in [one closing write](writer.md#invariants).

The window flushes when the count of actionable pending events plus itself reaches `patchBatchEvents`, when
`patchFlushImportant` is on and this event reaches `importantEventGrade` or creates a page, or when their actionable
targets and its own name more than `pendingPatchPages` distinct pages. A target is actionable when `actionablePatchPage`
(`patches.ts`) accepts its page: live, not a scene, and with an editable section or room for a legal addition
(`writablePage`). Events held only on trashed or `allLocked` pages neither count nor force a flush; settlement still
considers every eligible event, so gone targets settle. With a threshold of 1, every eligible window flushes, including
when the setting is restored to 1 with work waiting.

Rebuild and fresh windows ignore `patchFlushImportant`, retaining the event-count and distinct-page limits.

A window without targets leaves pending events alone. Historical windows and dry runs patch only their own targets. Dry
runs skip compaction. A repeat keeps its event's pending field. See [writer settings](writer.md#state) for the controls.

### The patch call

`pendingBatch` starts with stored active events with well-shaped pending fields and keeps those still active after
reconciling against the stored transcript messages. It excludes events marked for re-record and the event the window
re-records. `mergePatchTargets` walks pending events in storage order, then the current plan. It takes pending targets
only from live non-scene pages and keeps one row per page in first-seen order, joining reasons within `factChars`.

`showTargets` shares the prompt budget across rows. Its comment owns charging order, whole editable bodies, `notShown`,
`maxChars` guidance at `sectionTargetChars` (85% of the budget), locked excerpts, empty standard prose slots, and
`allLocked` and `overBudget` refusals.

For relationship visibility and entry order, `showTargets` prepares mention text once. Event text and transcript text
each get up to `promptPatchChars`, newest first, with event fields capped as in analysis. Each page also uses its own
candidate reason. Direct page and thread references cover the full batch. These limits leave the stored records and the
prompt's event text intact.

`patchSlots` puts the event in `previous`, preserving every key line and its speaker. Knowledge items keep the evidence,
holder and visibility fields. The writer leaves out `grade`, `axes` and `factId` because patch rules use neither grades
nor the facts list. A batch uses an `events` list in storage order, with the window's event last. Its `earlier` includes
only pending events with at least one shown target; events held entirely on trashed, locked or over-budget pages, or
naming only deleted pages, spend no prompt tokens. For entry links it lists the newest `promptThreads` unresolved
threads in storage order, including threads on hold. `patchRulesFor` keeps the applicable rules in `PATCH_RULES` order,
plus a later-event override for a batch. The source owns the predicates for locked or omitted sections, candidate
reasons, per-type page rules (`location`, `faction`, `item`, `concept`, `note`), editable or empty standard prose slots,
disputes, corrections, takebacks, and size guidance. Default prompt previews use the full rules.
[Fine-tuning](read.md#prompt-fine-tuning) uses the same runtime slot values.

A window's custom or batched patch prompt must fit the run record margin before the call. Oversize fails `inputTooLarge`
and clears `patchInput`. No rows means no patch call. A failed request or unreadable patch answer records `patchFailed`,
leaving the window open and earlier events pending. An eligible retry [reuses analysis](writer.md#a-writer-run) and
builds fresh patch rows.

### Structured entries

`PAGE_SLOT_SCHEMAS` splits typed non-scene pages into standard prose slots (`character`: `identity`, `currentState`;
`location`: `overview`, `currentState`; `faction`: `overview`, `currentState`; `item`: `overview`, `currentState`;
`concept`: `overview`, `rules`) and structured `MemoryPage.entries` slots (`character`: `condition`, `abilities`,
`goals`, `inventory`, `openContinuity`; `location`: `features`, `occupants`; `faction`: `members`, `goals`; `item`:
`properties`, `holders`; `concept`: `examples`). `note` keeps free prose headings, even when a heading shares an entry
slot name, and `currentState` omits `(was: ...)` lines on typed pages. Entries are keyed by `pageEntryKey(slot, label)`.
The writer names one item with `heading` and `entryLabel`, using only `upsert` or `delete`. Optional `targetPageId`
links to another live non-scene page; `targetThreadId` names a listed thread. Omitted link fields retain existing links.

`showTargets` prioritizes `condition` entries on characters, then relevant entries, then the remaining unlocked entries
within `promptPatchChars`. Locked entries and `entriesNotShown` stay unseen for admission. Locked legacy sections
sharing an entry slot remain visible and block entry creation, edits, or writer updates in their slot even after
`entries` exists. Creating an entry keeps any removed unlocked legacy section in history, including its evidence and
marks, and unlocked legacy conversion frees section capacity under `sectionsPerPage`. Editable legacy non-slot sections
and `knowledge` are omitted from typed pages' writer rows. `seenEntries` checks the shown text again at commit,
including additions and deletions during the request.

Reverting a legacy removal requires undoing entries in the same slot first, so a page never restores two sources for one
slot.

Entry text aims for 150 characters and writer admission refuses a submitted value over 400. Disputed joins retain the
standing value and the newest challenger within `sectionBodyChars`; entries never append `(was: ...)` lines. Valid
deletes make room under the 64-entry page limit. Only validated writes reserve duplicate keys or consume capacity, and
refused deletes free no section room. Length, invalid entry target, duplicate entry, and entry capacity refusals affect
only that patch. History and receipts carry `entryId`, with `entryBefore` preserving prior content. Relationships retain
their per-target upsert/delete format and standing limits.

`parsePatches` rejects historical `delta` operations. Their shared discriminator and optional payload remain available
for stored `MemoryRun.patches` and old receipts. No current prompt or admission path uses line patches.

### Compaction

A dry application of returned patches finds targets through `compactionTargets`. Each attempt tracks changed prose
headings in memory. Receipts keep the history id for reverts and omit the optional legacy body hashes. A changed,
eligible section over its budget gets a call aimed at 85% of that budget, rounded down. Per-target `relationships`
receipt rows (`relationshipId`) and entry receipt rows (`entryId`) are never automatically compacted. The module header
owns eligibility and the single-answer rules. Compaction frames are code-owned and carry language, date rules and preset
and owner instructions.

During rebuild and fresh, inline compaction additionally requires more than `REBUILD_INLINE_COMPACT_CHARS` (3,400)
characters. The final flush scans the post-patch staged pages, deduplicating targets and warnings. A separate
`compactStagedPages` pass handles remaining eligible sections before the swap. `applyStandaloneCompactions` checks
untouched sections against the requested body and trust marks; its empty evidence stamp preserves existing citations.
See [the swap](rebuild.md#the-swap) for chaining and logging.

`compactionChunks` groups targets in order up to `sectionBodyChars` (4,000) of bodies. One section takes the single
frame. A larger chunk takes one batch frame with page id, type, title, heading, target length and body per section. The
batch includes `COMPACT_GENERAL_RULES` once; all eligible sections share uniform factual compaction rules.
`readBatchCompaction` takes the first item naming each target. The module header owns the batch warnings and when a
chunk falls back to single calls. A failed call, including an empty response, warns for each target. A thrown failure
propagates.

`applyCompactions` applies a shorter answer through `changeSection` only if the closing attempt still changes the
section to the same body and compaction is still allowed. A patch and its compaction have separate history entries in
the same write.

A person's `memoryCompactPreview` command runs one eligible section through the single frame with the writer's
instructions and the `compact` stage profile. It refuses scene and trashed pages, blank, locked and disputed sections,
and `userCorrected` ones unless the command allows them; it does not need the section to be over budget. Like a flush,
it refuses 409 while the chat's writer task is queued or running, or when the stage needs the tab
(`jobMemoryBlockingReason`), and fails if the chat changes during the call. It writes no page. A refused preview appends
no run. Once the section passes those checks, it appends an auxiliary `compact` run, a failed call included, which the
Log shows; `appendAuxiliaryRun` drops with a warning a run the store refuses, as during a rebuild. It answers the body
with the memory revision and `bodyHash` it read, or `notSmaller`. An unreadable or blank answer fails the job. Apply is
[`sectionCompact`](records.md#the-edit-route).

In the Pages tab, an eligible section's Draft compaction button appears only in Manage view. It asks for confirmation
once per browser session for normal sections, keeping the acknowledgement in `memoryPagesSession`, and every time for
`userCorrected` sections. Confirming a `userCorrected` draft also satisfies the session check. Drafting reserves the
chat like a send (`beginLocalSend`) and shows the current and compacted text with their lengths. Apply is disabled once
the held page's revision or the section's length no longer matches the draft, and a refused Apply keeps the comparison.

### Settling a batch

Each closing attempt checks that all events considered for settlement still qualify and equal their initial records,
including pending events omitted from the prompt. A mismatch, or a batch window that has become a repeat, refuses
`windowChanged`. The closing write settles each participant's targets that the call showed or whose page is gone for
good (`settlePendingTargets` in `writer.ts`). A target `showTargets` refused, or one naming a trashed page, stays in
`pendingPatch` for a later flush; a purge settles it. The receipt lists the shown-target refusals. A page refused during
patch application warns, its shown target still settles, and other pages can commit.

For patch and compaction changes, `patchEvidence` supplies evidence from the events that named each page. The newest of
those events in batch order owns the history entry, and their highest grade feeds highlighting. `changeSection` keeps
the newest 32 provenance ids and source anchors each, retaining older evidence for identical upserts, disputed joins and
compactions as its comment describes. The scene and created pages keep the window's stamp. Relationship links still come
from the current event.

### Flushing without a window

`flushPendingPatches` shares batch eligibility, patch and compaction, and fresh-event checks. Its prompt contains only
events with shown targets, with the newest of those as the final event. It commits a `flush` run with the changed pages
and settled events. The row includes patch usage, compaction usage if called, a page receipt, event and page counts, and
up to eight event titles. Its `done.result`, a `StructuredMemoryFlushResult`, lists every attempted event. A batch whose
targets are all refused, trashed or gone makes no call and commits a run that settles only the gone targets. When
nothing is shown and nothing settles, checked on the first read and on each closing attempt, it writes nothing: the
result lists no event and keeps the refusals. With no eligible event the command returns an empty result without a run.

`runMemoryFlush` uses the live writer lease and records trigger `manual`. A failed patch request or unreadable answer
keeps the events pending and attempts a log-only append through `appendAuxiliaryRun` in `usage.ts`, which only warns if
`store.memory.appendRun` throws. After the commit it emits `done` with no further chat-change check, so a chat change
after the commit cannot report a committed flush as failed. A staged flush uses trigger `rebuild` and publishes its
successful row at the [swap](rebuild.md#the-swap). Failure stops the rebuild with its pending work in staging. See
[run fields](records.md#run-fields) for the stored row.

## State

- `MemoryEvent.pendingPatch` is the durable queue: optional JSON with `targets: { pageId: string; reason?: string }[]`,
  holding resolved page ids and reasons. The writer keeps up to `pendingPatchTargets` (16). The batch threshold is
  `pendingPatchPages` (16 distinct pages). Live and staged contents read `pendingPatch: true` from the JSON without a
  new column. The contents mark and panel count describe waiting events.
- `MemoryReceipt.patchDeferred` marks a window that left updates waiting.
- `MEMORY_PATCH_OPS` lists `upsert`, `delete`, and `delta`. `MemoryPatch.delta` has optional `add` and `remove` arrays
  and `replace` entries with `match` and `line`. Rewind and rebuild use records and chat. `MemoryRun.patches` keeps
  parsed ops for inspection. Earlier builds carry them in stored runs and include them in Log downloads.
- `STRUCTURED_MEMORY_LIMITS` bounds entry counts and text (`entriesPerPage`, `entryTextSoftChars`,
  `entryTextHardChars`), whole section bodies (`sectionBodyChars`), and a call's patches (`patchesPerCall`).
- Compaction's `memorySectionOverBudget` and the SQL health count use `MEMORY_CHARACTER_IDENTITY_BUDGET` (600, matching
  `promptIdentitySummaryChars`) for character `identity` and `MEMORY_SECTION_BUDGETS` by page type for other sections.
  Scene fields use `memorySceneFieldLimit` for rewrites and its ceiling for health. The stored page body and its history
  are authoritative.

## Coupling

- The [writer](writer.md#a-writer-run) provides the captured settings, stage connections and retry behavior.
  `analysis.ts` and `patches.ts` share `answerJson`, `readList` and `readConfidence`.
- The [panel](panel.md#the-memory-panel) exposes the count and command. The [lifecycle guide](lifecycle.md) owns
  repairs, page reference remapping, copies and rewind behavior.

## Invariants

- Keep row selection, prompt rules and admission aligned. `RULES` and `PATCH_RULES` govern the hand-off for the
  `PAGE_SLOT_SCHEMAS` prose and entry slots across typed pages (`note` keeps free headings). Entries hold current values
  independently.
- Keep patch admission tied to the sections the call actually saw. A refusal cancels its page group except for
  `sectionTooLong`, `relationshipTooLong`, `entryTooLong`, `invalidEntryTarget`, `duplicateEntry`, and `tooManyEntries`,
  which refuse only that patch. The module header owns conflict and evidence rules.
- Keep the successful flush run, pending-event settlement and page changes in the same memory write. Revision retries
  reuse the model answers.

## Recipes

- For a patch rule or op, start at `patchRulesFor` and `PATCH_FORMAT`, then check `showTargets`, `parsePatches` and
  `applyPatches` against the changed prompt. See [fine-tuning](read.md#prompt-fine-tuning) when changing slots.
- For compaction prompt changes, keep the two frames and their readers aligned. Compare against the
  [section budgets](#state) and the health count.

## Tests

- `patches.test.ts` and `compact.test.ts` exercise row selection, admission and compaction using in-memory records.
  `prompts.test.ts` uses the real CBS evaluator for prompt and slot contracts.
- `server/src/tests/memoryTasks*.test.ts` uses the real writer with scripted provider results for batching and commit
  behavior. `memoryJobs*.test.ts` exercises command admission and the result wire, the compaction preview included.
- `StructuredMemoryPanel.pages.test.ts` drives the preview's comparison and Apply.
- Focused command:
  `pnpm --silent test:agent patches.test.ts compact.test.ts prompts.test.ts server/src/tests/memoryTasks*.test.ts memoryJobs StructuredMemoryPanel.pages`.
  None of these tests is tagged `slow` or runs under `e2e`.
- Not tested: provider behavior with real batched answers.

## Known Hazards

### Limitations

- `maxChars` guides the model. A body within `sectionBodyChars` can exceed the guidance and still pass admission.
  Decision: Structured Memory Writer Cost D11.
- Compaction starts over the full section budget and aims at 85%. A shorter answer can still end above budget. Decision:
  Structured Memory Writer Cost D12 (owner, 2026-11-30).
- Outside rebuild completion, a section a failed or discarded compaction left long waits for its next change. So does
  one a readable batch answer leaves out or does not shorten. Decision: Structured Memory D13, archive, and Structured
  Memory Writer Cost D13.
- An unreadable batch answer costs one extra call before the single calls for that chunk. Decision: Structured Memory
  Writer Cost D13 (owner, 2026-11-30).
- While an event is pending its pages lack its changes, though a send still reads the event itself. Without an eligible
  later window or an “Apply now” press, a chat never recorded again keeps them waiting. Decision: Structured Memory
  Writer Cost D27.
- A failed patch call ends the run and the window stays open, because one page refresh must not close a window. Only its
  analysis is reused. Decision: Structured Memory D3, archive, and Structured Memory Writer Cost D1 (owner, 2026-11-30).
- A locked or changed section refuses its page's patch group at application. The shown target still settles, so the page
  gets those facts only when a later event names it. Decision: Structured Memory D3, archive.
- A section whose text is retained by an identical upsert, disputed join, or compaction keeps only the newest
  `sectionEvidence`. An older dropped event can still support it while it reads `unsupported`. Decision: Structured
  Memory slice 4a, archive.
- A section with standing `userCorrected` gets no automatic compaction. A disputed join keeps its standing and newest
  values. Past the hard length limit only that patch is refused and the person trims it. Decision: Structured Memory
  D13, archive.
- To undo a manual compaction, edit the section. Its `edit` entry stores the full prior text, which the panel uses for a
  word diff. [Page history](records.md#state) keeps up to 80 entries and prioritizes the newest two per heading.
  Restoring the prior text marks the section `userCorrected`. A section past the 4,000-character editor limit, which
  only already-oversized imported or restored data holds, cannot be restored by editing. A preview that does not shorten
  the body is `notSmaller`, never clamped. Decision: Structured Memory Quality and Latency D8.
- `takenBack` is advice, so the model can write the text again. Only a scene field is held. Decision: Structured Memory
  slice 7b, archive.
- Section budgets count characters and leave `requiredCap` to the read path. Compaction precedes the commit, so record
  now waits for it and a deadline can cost the analysis and patch calls. `compactionFailed` holds no provider text.
  Decision: Structured Memory D13, archive.
