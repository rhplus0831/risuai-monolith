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
- `pressMemoryFlush` in `memoryRecordPress.ts` submits Apply now. `server/src/prompt/memory/structured/flushJob.ts` runs
  the command in `runMemoryFlush`. The staged caller is `rebuildWork` in `server/src/prompt/memory/memoryTasks.ts`.

## Flows

### Deferring page updates

A live window can defer patching and compaction. The event stores its targets in `pendingPatch` and the receipt sets
`patchDeferred`. Threads, facts, page creation, scene, links, held candidates and the run still commit with the event in
[one write](writer.md#invariants).

A window with targets flushes at any of these [thresholds](writer.md#state).

- Actionable pending events plus this window reach `patchBatchEvents`. At 1 even the first window flushes waiting work.
- Their actionable targets and this window's targets exceed `pendingPatchPages` distinct pages.
- With `patchFlushImportant`, this event reaches `importantEventGrade` or creates a page. Rebuild and fresh skip this
  check.

`actionablePatchPage` requires a live non-scene page with an editable value or room for a legal addition
(`writablePage`). Events held only on trashed or `allLocked` pages do not count. Settlement still checks every eligible
event. A window without targets leaves pending work alone. Historical windows and dry runs patch only their own targets.
Dry runs skip compaction. A repeat keeps its pending field.

### The patch call

`pendingBatch` requires well-shaped targets and active events both in storage and after transcript reconciliation. It
skips events marked for re-record and the window's replacement source. `mergePatchTargets` takes pending targets on live
non-scene pages in storage order, then the current plan. Each page gets one row at first mention with reasons joined
within `factChars`.

`showTargets` spends `promptPatchChars` on takebacks, whole editable values in page order (prose, relevant
relationships, entries), candidate reasons, then locked excerpts. Its comment covers `notShown`, `maxChars` guidance at
`sectionTargetChars` (85% of budget), empty prose slots, and `allLocked` and `overBudget` refusals.

For relationship visibility and entry order, mention ranking uses each page's reason, all direct page and thread
references and the newest event and transcript text (one `promptPatchChars` budget each, analysis limits on event
fields). These hints leave stored records and the event prompt intact.

`patchSlots` puts the event in `previous`, including key lines with speakers and knowledge evidence, holders and
visibility. It omits `grade`, `axes` and `factId`. A batch lists `events` in storage order with this window last. Only
pending events with shown targets enter `earlier`. Entry links get the newest `promptThreads` unresolved threads in
storage order, including holds. `patchRulesFor` selects applicable page, slot, conflict, takeback and size rules in
`PATCH_RULES` order, adding a later-event override for batches. Default previews use every rule.
[Fine-tuning](read.md#prompt-fine-tuning) shares runtime slots.

No rows means no patch call. A custom or batched window prompt above the run record margin fails `inputTooLarge` and
clears `patchInput`. Request or answer failure records `patchFailed` (`cutOff` at a token limit), leaving the window
open and earlier events pending. An eligible retry [reuses analysis](writer.md#a-writer-run) with fresh patch rows.

### Relationship patches

Character `relationships` patches address one target. `showTargets` exposes relevant standings, including unlocked
legacy prose. `seenRelationships` tracks omitted targets too. `resolveGroup` checks the fresh standing. A new target
needs another live non-scene page's `targetPageId`. An existing name-only target uses `targetName`. The first write
converts unlocked legacy relationships through `changeRelationship`. See [manual edits](records.md#the-edit-route).

The prompt uses `relationshipStandingSoftChars`. Windows and flushes pass the resolved hard cap to `applyPatches`. An
oversized standing refuses only that patch. Duplicate, invalid or unseen targets refuse the page group.

### Structured entries

`PAGE_SLOT_SCHEMAS` separates prose from `MemoryPage.entries` on typed non-scene pages.

| Type        | Prose                      | Entry slots                                                      |
| ----------- | -------------------------- | ---------------------------------------------------------------- |
| `character` | `identity`, `currentState` | `condition`, `abilities`, `goals`, `inventory`, `openContinuity` |
| `location`  | `overview`, `currentState` | `features`, `occupants`                                          |
| `faction`   | `overview`, `currentState` | `members`, `goals`                                               |
| `item`      | `overview`, `currentState` | `properties`, `holders`                                          |
| `concept`   | `overview`, `rules`        | `examples`                                                       |

`note` allows any prose heading, including slot names. Typed `currentState` and entries omit `(was: ...)` lines. Each
`upsert` or `delete` names a `heading` and `entryLabel` keyed by `pageEntryKey(slot, label)`. `targetPageId` links to
another live non-scene page. The prompt requests a listed `targetThreadId`. Admission checks all stored threads at
commit. Omitted fields keep existing links. On a `userCorrected` entry, an upsert that changes a link replaces the
correction even if the text is the same, clearing the mark and highlighting the change. A disputed join keeps the
entry's own links.

`showTargets` prioritizes `condition`, then relevant entries, then other unlocked entries. Locked entries and
`entriesNotShown` stay unseen for admission. `seenEntries` checks text and existence again at commit. Writer rows show
an unlocked legacy section of an entry slot as the entries `withSectionLines` makes of its lines, and other legacy
headings as editable sections. A locked one stays visible and blocks its slot. The slot's first write stores those
entries with the section's evidence and marks, if they fit, and moves the section to history. Undo them before reverting
that.

The writer aims for 150 characters and refuses submissions over 400. Disputed joins keep the standing text and newest
challenger within `sectionBodyChars`. Only valid writes reserve keys or consume capacity. Only valid deletes make room
under the 64-entry cap. See [Invariants](#invariants) for isolated refusals. History and receipts carry `entryId`, with
`entryBefore` preserving prior content. `parsePatches` rejects historical `delta` operations ([stored runs](#state)).

### Compaction

`compactionTargets` examines a dry application of patches. Changed, eligible prose over budget gets a call aimed at 85%
of budget, rounded down. Receipts keep the history id and omit legacy body hashes. Rows with `relationshipId` or
`entryId` never trigger compaction. Code supplies the frames with language, date rules, preset and owner instructions.

Rebuild and fresh inline calls also require more than `REBUILD_INLINE_COMPACT_CHARS` (3,400) characters. A final flush
that settles events scans all staged pages after patching, deduplicating targets and warnings. Only an absent or no-op
flush lets `rebuildWork` schedule `compactStagedPages` separately. `applyStandaloneCompactions` checks unchanged body
and trust marks. Its empty stamp preserves existing citations. See [the swap](rebuild.md#the-swap).

`compactionChunks` groups consecutive bodies up to `sectionBodyChars` (4,000). One target uses the single frame. A batch
shares `COMPACT_GENERAL_RULES` and sends page id, type, title, heading, target length and body per section.
`readBatchCompaction` takes each target's first match. The module header covers warnings and fallback to single calls. A
failed call, including an empty response, warns per target. Thrown failures propagate.

`applyCompactions` writes a shorter answer through `changeSection` only if the closing attempt still changes the section
to the same eligible body. Patch and compaction have separate history entries in one write.

### Compaction preview

`memoryCompactPreview` uses the single frame, writer instructions and `compact` profile even below budget. It refuses
scene and trashed pages, blank, locked or disputed sections and unapproved `userCorrected` text. Like a flush, it
returns 409 for a queued or running writer or a stage needing the tab (`jobMemoryBlockingReason`), and fails if the chat
changes during the call.

The preview writes no page. Refusals log nothing. Admitted calls, including failures, append a `compact` run for the
Log. `appendAuxiliaryRun` warns if storage refuses it, as during rebuild. Blank or unreadable answers fail the job.
Results carry the memory revision and `bodyHash` with a shorter body or `notSmaller`.

Pages offers Draft compaction in Manage. Confirmation lasts one browser session (`memoryPagesSession`). `userCorrected`
always asks and also satisfies the session check. Drafting uses `beginLocalSend` and compares texts and lengths. A
changed revision or length disables Apply ([`sectionCompact`](records.md#the-edit-route)). A refused Apply keeps the
comparison.

### Settling a batch

Each closing attempt requires every participating event to remain eligible and unchanged, even those omitted from the
prompt. A mismatch or batch window turned repeat refuses `windowChanged`. `settlePendingTargets` in `writer.ts` settles
shown targets and purged pages. Trashed pages and `showTargets` refusals stay in `pendingPatch`. The receipt lists
refusals. A page refused at application warns and settles its shown target. Other pages can commit.

`patchEvidence` groups patch and compaction evidence by page. The newest contributing event in batch order owns the
history entry. The highest grade feeds highlighting. `changeSection` keeps the newest 32 provenance ids and 32 source
anchors, retaining evidence for identical upserts, disputed joins and compactions. Scene and created pages keep the
window's stamp. Relationship links come from the current event.

### Flushing without a window

`flushPendingPatches` shares batch eligibility, patch, compaction and closing checks. Only events with shown targets
enter the prompt, newest last. No shown targets means no patch call. With nothing to settle either, the initial read or
a closing attempt returns refusals and no events without writing. A successful write includes pages, settled events and
a `flush` run with patch and any compaction usage, a page receipt, event and page counts and up to eight titles.
`done.result` lists every attempted event in `StructuredMemoryFlushResult`.

`runMemoryFlush` takes the live writer lease with trigger `manual`. Patch failure keeps events pending and attempts a
log-only append through `appendAuxiliaryRun` in `usage.ts`, which warns if `store.memory.appendRun` throws. A committed
flush emits `done` without another chat-change check. Staged flushes use trigger `rebuild` and publish the successful
row at [swap](rebuild.md#the-swap). Failure stops rebuild with pending work staged. See
[run fields](records.md#run-fields).

## State

- `MemoryEvent.pendingPatch` stores `targets: { pageId: string; reason?: string }[]` in event JSON. The writer caps each
  event at `pendingPatchTargets` (16). The batch threshold is `pendingPatchPages` (16 distinct pages). Live and staged
  contents derive `pendingPatch: true` from that JSON for the panel's count.
- `MemoryReceipt.patchDeferred` marks a window that left updates waiting.
- `MEMORY_PATCH_OPS` retains `delta` alongside `upsert` and `delete` for older `MemoryRun.patches` and Log downloads.
  `MemoryPatch.delta` has optional `add` and `remove` arrays and `replace` entries with `match` and `line`. Rewind and
  rebuild use records and chat.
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

- In `server/src/prompt/memory/structured/`, `patches.test.ts`, `patches.relationships.test.ts`, `entries.test.ts`,
  `pageSchemas.test.ts` and `compact.test.ts` exercise row selection, admission and compaction using in-memory records.
  `prompts.test.ts` uses the real CBS evaluator for prompt and slot contracts.
- `server/src/tests/memoryTasks*.test.ts` uses the real writer with scripted provider results for batching and commit
  behavior. `memoryJobs*.test.ts` exercises command admission and the result wire, the compaction preview included.
- `StructuredMemoryPanel.pages.test.ts` drives the preview's comparison and Apply.
- Run
  `pnpm --silent test:agent structured/patches structured/entries structured/pageSchemas structured/compact structured/prompts server/src/tests/memoryTasks*.test.ts memoryJobs StructuredMemoryPanel.pages`.
  None of these tests is tagged `slow`.
- `pnpm --silent test:agent --e2e e2e/structuredMemoryUi.spec.ts` checks the pending count and Apply now when every
  target is trashed or locked.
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
  word diff. [Page history](records.md#state) keeps up to 80 entries and prioritizes recent changes and reshape blockers
  per target. Restoring the prior text marks the section `userCorrected`. A section past the 4,000-character editor
  limit, which only already-oversized imported or restored data holds, cannot be restored by editing. A preview that
  does not shorten the body is `notSmaller`, never clamped. Decision: Structured Memory Quality and Latency D8.
- `takenBack` is advice, so the model can write the text again. Only a scene field is held. Decision: Structured Memory
  slice 7b, archive.
- Section budgets count characters and leave `requiredCap` to the read path. Compaction precedes the commit, so record
  now waits for it and a deadline can cost the analysis and patch calls. `compactionFailed` holds no provider text.
  Decision: Structured Memory D13, archive.
