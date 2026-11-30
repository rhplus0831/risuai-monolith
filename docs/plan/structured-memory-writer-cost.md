# Structured Memory Writer Cost Plan

Status: second draft, 2026-11-30, converted from an external Korean draft (a `PLAN.md` at the repository root, since
removed). Audited at `7a985a97f` and revised twice
([report](../reports/audits/plan-runner/structured-memory-writer-cost-2026-11-30.md)). No P1 is open. The audit
narrowed four items and added three Limitations, and the owner accepted them the same day with the other calls that
make the plan promise less than the draft ([Owner decisions](#owner-decisions-2026-11-30)). A19 stays unverified until
the manual checks. The draft's eight items are all here but D5. Where the code at `c4510b482` disproves the draft's
mechanism the decision below differs, and each such difference is listed under [Changes from the
draft](#changes-from-the-draft). Landed: 1 (65c701713), 2 (6eef1007e), 3 (d31d9f894), 4 (303f5a185), 5 (cbf38091c), 6
(0f12df246), 7 (fcf9d3d9d), 8 (321e2b164), 9 (309e3989c), 10 (b4f64baaf), 11 (d1909d6b6), 12 (793d6e246), 13
(73de2d32d).

Sources: the [Structured Memory guides](../structure/structured-memory/README.md) (writer, read, records, rebuild,
lifecycle) and the source, read at `c4510b482`; an eight-question read-only fan-out over the same commit (the retry
replay, the prompt frames and rules, quote verification, compaction, the patch pipeline and what a run persists, the
memory host and model resolution, the writer's commit, the lifecycle of an event). Identifiers are the anchors;
re-verify each cited location before editing (STRUCTURE.md protocol step 5).

## Goal

The Structured Memory writer makes fewer model calls and sends and receives fewer tokens for the same records.

- A window whose patch call failed is retried without a second analysis call.
- The patch prompt carries only the rules its pages need, and the code-owned part of the analysis prompt's system
  message is the same bytes for a chat from one call to the next while its settings stand (D4).
- The analysis model names a quote by a short tag instead of copying it.
- A section near its budget is tightened by the patch call that changes it, and several over-budget sections of one
  run share one compaction call.
- A list-like character section is changed by lines instead of being written out whole.
- A preset can name another connection for the patch, compaction, chapter and thread-review calls.
- A preset can let page updates wait, so one patch call covers several events.

The last two are off by default and a chat that sets neither records as it does after the first five. No table gains
a column, no stored discriminator changes its spelling, and a custom prompt that worked before still works.

Not goals: a cheaper analysis call beyond the tags, a cost preview that counts patch or compaction calls, per-stage
token accounting, and any change to what a send reads from the records. See [Outside this plan](#outside-this-plan).

Words: a run makes an **analysis call**, then a **patch call** when a page can be written, then **compaction
calls**. An event is **pending** while its page updates wait (D26). A **flush** is the patch call that makes them.

## Current State

Evidence labels: **read** (source read at `c4510b482` and the cited identifier confirmed), **traced** (source reading
by a fan-out worker, its citations spot-checked).

- **A run is one closing write** (read). `createStructuredWriter` (`writer.ts`) asks the analysis call, parses it
  (`parseAnalysis`), admits it (`admitRecording`), shows the plan's targets (`showTargets`), asks the patch call when
  there are rows, asks one compaction call per target, and then writes the event, its threads, the changed pages, the
  recorded run and the held candidates in one `commitFresh`. A failed patch call or an unreadable patch answer ends
  the run `failed` with a run row only: no event, thread or page is written.
- **A retry replays the analysis input and asks again** (read). `replayedInput` takes the newest run that did not
  record and accepts its `input` when the settings fingerprint, the prompt mode (`customPrompt` against
  `fineTuning`) and the window (`sameWindow`) match, the scene's taken-back lines are in it, and the greeting entry
  is. `openRun` stores that input on the new pending run and the writer calls `ask(opened.formated)` whatever the
  earlier run's failure was. `run.analysis` is set in memory once the answer parses, so a run that failed in or after
  the patch stage holds it, and the pending row and a run that failed in analysis do not. The writer guide records
  this as a limitation with a reason ("one page refresh must not close a window", Structured Memory D3). The writer
  language is part of the fingerprint. A dry run never replays.
- **The prompts** (traced, the rule text read). The default analysis frame puts `FORMAT(pageCandidatesLimit)`,
  `RULES(scene)`, the language line and the preset's `instructions` in the system message, and `cast`, `scene`,
  `threads`, `previous` and `messages` in the user message. `RULES(scene)` depends on the scene only in the line
  "Scene field limits in characters", which changes when a stored scene field is longer than 600 characters. The
  patch frame's system message holds `PATCH_FORMAT`, the whole `PATCH_RULES` and the same two additions; `patchSlots`
  never looks at its rows to choose rules. Its `previous` slot is the admitted event's `title`, `summary`,
  `participants`, `storyTime`, `keyLines`, `stateChanges`, `knowledge` and `relationshipShifts`; nothing makes a key
  line a copy of another field.
- **Fine-tuning** (traced). A custom frame replaces the analysis or the patch frame whole and must hold the slots
  `messages` and `scene`, or `cast` and `previous`. The rules and the format reach it only where it quotes
  `{{slot::rules}}` and `{{slot::format}}`. The compaction, chapter and thread-review frames are code-owned.
  `defaultPrompts()` answers `RULES(null)` and the whole `PATCH_RULES` for the settings page.
- **A patch row** (read). `PatchRow` is `id`, `type`, `title`, `reason?`, `sections`, `notShown` (always present,
  often empty) and `takenBack?`. A section is editable (`body`, `userCorrected?`, `disputed?`), locked (`locked`,
  `excerpt?`) or an empty character slot (`empty`). `showTargets` shows editable bodies whole or lists them under
  `notShown` once `promptPatchChars` (12,000) is spent, and refuses a target none of whose bodies fit (`overBudget`).
- **A quote is an exact substring** (traced). `admitAnalysis` accepts a key line's `text` and a `quote` of a state
  change or a knowledge item when one of the window's texts contains it: `memorySourceText` of each message
  `memoryWriterReads` keeps, and of the expanded greeting. A miss goes to the receipt's `unverified` with
  `quoteNotFound`. The prompt shows `shownText`, which also turns inlay tokens into `[Image]`. All three fields are
  cut to `keyLineChars` (300) by the parser, and an event holds at most 5 key lines. The `messages` slot has no
  length bound. `run.input` is the whole assembled prompt, kept while a retry can use it.
- **Compaction** (read). After a patch answer with patches, a dry `commitPages` gives the changed sections, and
  `compactionTargets` keeps those that really changed, are over `memorySectionBudget` (`memorySectionOverBudget`) and
  that `mayCompact` allows. Each gets one call with the single-section frame, whose rules say "Aim for at most
  `<budget>` characters"; `readCompaction` accepts any non-blank body shorter than the one sent. `applyCompactions`
  applies it only when the closing attempt still changed that section to the body the call saw. The health count of
  over-budget sections is a separate SQL count over the same budgets (`memoryStore.readHealth`), and the badge
  `pageOverBudget` shows it. The 32-patch cap is the only bound on the number of compaction calls. Nothing of a
  compaction is persisted but the page history, the receipt's warnings and the run's token totals.
- **A patch** (traced). `MEMORY_PATCH_OPS` is `upsert` and `delete`. `readPatch` drops an element with another op as
  `malformed`. `resolveGroup` refuses a page's whole group when one of its patches cannot apply (`pageRefused` for
  the others), except `sectionTooLong`, which refuses that patch alone. A section body is a plain string: the rules
  ask for `- <name>: <value>` lines in `condition` and `relationships` and for "one short line each" in `knowledge`,
  `goals`, `inventory` and `openContinuity`, and no code checks either. Warning kinds are plain strings translated by
  `language.structuredMemory.warningKinds`.
- **A run's patches are stored as parsed and read by nothing** (traced). `run.patches` is the patch answer as parsed.
  `restore.ts` validates pages, events and threads and has no run check (there is no `isMemoryRun`); snapshots and
  checkpoints check a run row's JSON, id and result only; chat files and packages carry no runs. Revert and rebuild
  read page history and the chat, never `run.patches`. The Log download and the prompt test view print them.
- **The memory connection** (traced, `startChecks` and the fingerprint read). `MemoryHost.request` takes the
  messages alone. Its two implementations (`createJobMemoryHost` in `runner.ts`, `createMemoryTaskHost` in
  `memoryTaskHost.ts`) pass the chat's `memoryProfileId`, or nothing, and then the model preset's memory slot
  answers. A named profile that no longer exists refuses with no retry and no slot fallback. `startChecks`
  (`memoryTasks.ts`) and `jobMemoryBlockingReason` (`runner.ts`) test that one resolved model for the Plugin format.
  `memorySettingsFingerprint` hashes the resolved model with its profile, and `structuredMemoryFingerprint` adds the
  normalized settings but six display and post-record fields. A queued task whose fingerprint moved is skipped
  `staleInput`, and a replay under another fingerprint builds a new prompt. `MemoryRun.model` is the model of the
  run's last answer.
- **Where presets are edited** (traced). `src/lib/Setting/Pages/MemorySettings.svelte` edits a preset's `structured`
  values. `src/lib/Others/StructuredMemory/SettingsTab.svelte` edits the chat's and the owner's overrides and links
  there. `ChatMemoryPanel.svelte` holds the one connection picker, which keeps a deleted profile visible. The
  preset export on that page carries settings and no profiles; `upstreamHypaV3Presets` drops `structured` whole.
- **A created page is written with or without a patch** (read). `commitPages` adds every page of `plan.created`,
  makes the scene page when the chat has none, applies patches and compactions, adds the event's relationship links
  and rewrites the scene. Only the patches and the compactions come from the patch stage.
- **One stamp per commit** (traced). `PageStamp` carries one `eventId` and one window's sources; `changeSection`
  writes them into a section's `provenance` and `sources` (newest 32 each, `newestEvidence`) and into the history
  entry. A confirmed deletion of the newest messages rewinds history entries by that event id (`reconcile.ts`).
- **An event's unknown fields travel** (traced). The store writes an event's whole JSON. `applyEventRepair`,
  `retireRerecorded`, the repeat fold in `admitAnalysis`, inheritance, the rebuild swap, a page merge (which remaps
  the known page references only), chat files, packages and checkpoints all spread or copy the event; restore
  validation (`isEvent`) checks named fields and leaves others in place.
- **No task calls the patch model without a window** (traced). The writer task, record now and the gap run all record
  windows. `memoryChapters`, `memoryRecord` and `memoryTest` are command jobs (`GenerationCommand` in
  `shared/jobs.ts`, `parseCommand`, `server/src/jobs/commandRunner.ts`). A rebuild's windows run the same writer over
  the staged records (`stagedWriter`, `rebuildWork` in `memoryTasks.ts`), and `swapRebuild` moves the staged set live
  in one transaction.
- **The cost preview counts windows** (traced). `rebuildCost` counts one call per planned window and estimates
  tokens from the windows' raw message bytes; its type says patch and compaction may add calls.
- **Health facts** (traced). `StructuredMemoryHealthFacts` has six fields, computed by `readHealth` without reading a
  message and parsed field by field in `structuredMemory.svelte.ts`.

## Decisions

### A failed patch call

- **D1. The retry reuses the analysis.** When `replayedInput` accepts the newest unrecorded run, that run is `failed`
  and it holds `analysis`, `openRun` hands the analysis on (`OpenedRun.analysis`) as stored and the writer makes no
  analysis call. The stored analysis is not read through `parseAnalysis`: that parser reads an answer, and a stored
  `storyTime.date` is the parsed object, which it would drop. The run continues where a parsed answer would: fresh
  contents and pages, `admitRecording`, `showTargets`, the patch call. The new run keeps the replayed `input` and
  the `analysis`, so a further failure retries the same way, and it counts no analysis tokens. A run that failed
  before its analysis parsed holds none and replays as today, and so does a run that is not `failed` (a pending row
  that a start closes `interrupted`), whatever it holds. A dry run never reuses.
- **D2. What a reused analysis lacks.** The parser's warnings are not stored, so the reused run lists none of them;
  the scene fields keep the cut the first parse made. Both are written under Limitations.

### Prompt rules

- **D3. The patch rules follow the rows.** A new `patchRulesFor(rows)` in `prompts.ts` returns the lines of
  `PATCH_RULES` in their order, each kept when its condition holds, and `patchSlots` uses it:
  - always: only what the event establishes, an upsert replaces the whole text, never leave a page with no text, the
    `(was: ...)` line, the meaning of `conflict` and `confidence`, the relative-day rule;
  - a row has a locked section: the locked clause; a row's `notShown` is not empty: the `notShown` clause;
  - a row has a `reason`: the reason line;
  - a row is a character: the headings line, and each slot's lines when that slot is listed on a character row as an
    editable or an empty section (the four `identity` lines for `identity`; one line each for `currentState`,
    `condition`, `knowledge`, `relationships`, `goals`, `inventory`, `openContinuity`);
  - a row is of another type: the free-headings line;
  - a section is `disputed`, a section is `userCorrected`, a row has `takenBack`: the line of each.

  With every condition true the result equals `PATCH_RULES`, which stays one constant and stays what
  `defaultPrompts()` answers. A custom patch frame that quotes `{{slot::rules}}` receives the same chosen lines.

- **D4. The scene limits leave the system message.** The line "Scene field limits in characters" moves from `RULES`
  into the text of the `scene` slot, which the default frame puts in the user message and a custom frame must hold.
  `RULES` takes no scene. The code-owned part of the default analysis system message then depends on the preset's
  `pageCandidates` and `keyLineGuidance`, the owner's instructions and the writer language only. The whole message is
  the same from one call to the next when the preset's `instructions` also expand to the same text; CBS in them that
  reads the chat changes it, as today.
- **D5. Withdrawn.** The patch `previous` slot keeps every key line. A key line carries its speaker, which a quote
  of the same words does not, and the patch rules tell a recollection or another character's value from an
  established fact.

### Quote tags

- **D6. The tags.** A new `server/src/prompt/memory/structured/quoteTags.ts` tags the text the `messages` slot shows
  for the greeting and for each message the writer reads, in prompt order: `[qN]` before quoted speech (`"…"`, `“…”`,
  `「…」`, `『…』`), and `[sN]` before each other line or sentence (line breaks first, then `.`, `!`, `?`, `。`, `！`,
  `？` followed by a space or the end). `q` and `s` count separately across the whole window. A segment is tagged only
  when its trimmed text has at least 4 (`q`) or 6 (`s`) characters, at most `keyLineChars`, no `[Image]` mark, and
  the message's `memorySourceText` contains it; its value is that text, for a `q` the speech between the marks. The
  three context messages are not tagged. The result is a pure function of the window, the expanded greeting and
  `omitUserMessages`: the tagged texts and a map from tag to value.
- **D7. The prompt.** `analysisSlots` fills `messages` from the tagged texts. `FORMAT` and `RULES` say that a key
  line's `text` and a `quote` are a tag reference (`"@q3"`, `"@s12"`) or a verbatim copy, that a `quote` can also be
  `"@k2"` for the second key line of the same answer, and that a reference is preferred. A custom analysis frame gets
  the tagged `messages`, and the new rules where it quotes the rules slot.
- **D8. References are resolved by the parser.** `parseAnalysis` takes the tag map as an option and resolves as it
  reads: a key line's `@qN` or `@sN` becomes the tag's value; a `quote`'s `@qN` or `@sN` likewise, and its `@kN`
  becomes the resolved text of the N-th element of the answer's `keyLines` array as written, counted before the
  parser drops or caps an element, so an element past the cap can still give a quote its text. A reference that
  names nothing stays as written, and `admitAnalysis` lists it as `quoteNotFound` unless a message holds that very
  text. So `run.analysis`, the event and the test run's result hold source text, and `admitAnalysis` keeps its
  signature.
- **D9. A verbatim quote that copied a tag mark.** `admitAnalysis` checks a quote as written and, when no text
  contains it, once more with the marks `[qN] ` and `[sN] ` removed; the text that matched is the one stored, and a
  quote the removal leaves blank fails. This needs the mark's pattern only. Without it a quote copied across two
  tagged sentences would fail.
- **D10. A replay.** `run.input` holds the tagged prompt, so `replayedInput`'s greeting check compares the greeting
  entry as `analysisSlots` builds it now, tagged, followed by the next entry's label as today. No check is added:
  the tags are a pure function (D6) of what a replay already compares, each message's role and text through its
  source hash (`sameWindow`), the expanded greeting through that entry, and `omitUserMessages` through the settings
  fingerprint. So the tag map built now is the one the model saw. An input stored before this change holds no tag
  and its answer no reference: it replays as today, or is rebuilt when its window's greeting gets a tag.

### Section size

- **D11. A limit on a section near its budget.** `showTargets` gives an editable section that is not
  `userCorrected` or `disputed`, on a page that is not the scene, `maxChars: memorySectionBudget(type, heading)` when
  its body is at least `floor(budget * 0.85)` long. `patchRulesFor` adds one line while some shown section has it: an
  upsert of such a section keeps what is true now, drops repetition and passed detail, and stays within `maxChars`.
  The parser does not enforce it; compaction still handles a section that ends over its budget.
- **D12. Compaction aims lower.** `compactionTargets` and `memorySectionOverBudget` are unchanged. `compactRules`
  asks for at most `floor(budget * 0.85)` characters, so a compacted section has room before it is over again.
- **D13. One call for several sections.** `compactionChunks` groups a run's targets in order while the bodies of a
  chunk sum to at most `sectionBodyChars` (4,000), the most one single-section call can already carry, so a chunk's
  answer is never longer than an answer a run can already need. A chunk of one makes today's call. A chunk of two or
  more gets one call from a new code-owned frame (`assembleBatchCompactPrompt`), which carries what the single frame
  carries (the preset's `instructions`, the owner's instructions, the language line, the date and relative-day
  rules) and lists each section with its page id, type, title, heading, target length and body, the `knowledge` and
  `relationships` rules once each when the chunk has such a heading, and the answer shape
  `{ "compactions": [{ "pageId", "heading", "body" }] }`. `readBatchCompaction` gives every target of the chunk one
  outcome: the first item that names it, accepted when non-blank and shorter than the body sent, else
  `compactionNotSmaller`; a target no item names is `compactionFailed`; an item that names no target is ignored. An
  answer that cannot be read at all (no JSON, or no `compactions` list) falls back to today's call for each target
  of the chunk. A returned call failure is `compactionFailed` for each target, as a failed single call is today.
  `applyCompactions` is unchanged, and nothing persisted changes shape.

### Line changes

- **D14. The op.** `MEMORY_PATCH_OPS` gains `"delta"` after `delete`, and `MemoryPatch` gains
  `delta?: { add?: string[]; replace?: { match: string; line: string }[]; remove?: string[] }`. A new
  `MEMORY_DELTA_SLOTS` lists `condition`, `relationships`, `knowledge`, `goals`, `inventory` and `openContinuity`.
  `run.patches` keeps the answer as parsed, the delta included; no reader of a stored run looks at an op, and an
  earlier build keeps such a run and prints it in the Log download.
- **D15. Reading it.** `readPatch` accepts `delta` with at most `STRUCTURED_MEMORY_LIMITS.deltaLinesPerPatch` (16)
  entries in each list and each line cut to `deltaLineChars` (300), removes `(was: ...)` lines from the lines it
  adds, and drops a delta with no entry as `malformed`.
- **D16. Applying it.** `resolveGroup` turns a delta into the section's whole new body, from the body as it stands
  after the seen check, and then treats it as an upsert of that body (the `was` line, `conflict`, `sectionTooLong`,
  `changeSection`). `applyLineDelta` works on the body's lines without its `(was: ...)` lines: a `match` selects the
  line equal to it after collapsing whitespace, or else, when it begins `- <key>:`, the one line that begins with the
  same `- <key>:`; it removes, then replaces, then adds, skipping an added line the body already has. A `match` that
  selects no line or several, a heading outside `MEMORY_DELTA_SLOTS`, a page that is not a character, a section with
  no body and a disputed section are refused `deltaMismatch`; a result with no line is refused `deltaEmpty` (a
  section is removed by `delete` only). Both refusals cancel their page's group as `emptyBody` does today.
- **D17. The prompt.** `PATCH_FORMAT` shows the delta shape beside the upsert. `PATCH_RULES` gains one line, which
  `patchRulesFor` keeps while a character row shows an editable section of a delta slot with three or more lines that
  is not disputed and has no `maxChars`: prefer a delta there; `identity`, `currentState`, a disputed section, a
  section with `maxChars` and an empty section take an upsert. `deltaMismatch` and `deltaEmpty` get strings under
  `structuredMemory.warningKinds`.

### Stage connections

- **D18. The setting.** `StructuredMemorySettings.stageProfiles: { patch, compact, chapter, review }`, each a model
  profile id or `""` for the chat's memory connection. `normalizeStructuredMemorySettings` keeps a string of at most
  the resource id length and turns anything else into `""`, field by field.
- **D19. The host.** `MemoryHost.request(formated, options?: { profileId?: string })`. Both implementations send
  `options?.profileId || scope.memoryProfileId`, and send no profile when both are empty, so the model preset's
  memory slot answers as today. A stage id that names no profile takes the existing refusal: no retry, no fallback
  to the chat's connection or the slot. What a person then sees is what each stage does with a failed request
  today: the patch stage fails the run `patchFailed`; a compaction is a `compactionFailed` warning on a run that
  still records; a chapter step counts a failure it does not show; the review command ends with the request's error.
  The refusal's text names no connection; the settings page shows the id as deleted (D24). HypaV3's callers pass
  nothing.
- **D20. The calls.** In the writer the analysis call passes nothing, the patch call passes `stageProfiles.patch` and
  each compaction call `stageProfiles.compact`; `chapters.ts` passes `chapter` and `threadReview.ts` passes `review`.
  The test run follows because it runs the writer.
- **D21. Plugin models.** `resolveScopeMemoryModel` takes an optional profile id. `startChecks`, for a Structured
  Memory input only (it also serves HypaV3), and `jobMemoryBlockingReason` also resolve the stages the work will
  call (patch and compact for a recording and a test run, chapter for a chapter step or command, review for the
  review command) and answer `pluginModel` when a resolved model has the Plugin format. The request-trigger check
  is unchanged.
- **D22. The fingerprint.** `structuredMemoryFingerprint` leaves `stageProfiles` out of `settings` and adds a
  `stageModels` property only while the patch or the compact id is set. It holds, for each of the two that is set,
  the projection `memorySettingsFingerprint` makes of the base model. A preset that sets neither keeps the digest
  its queued tasks hold. `chapter` and `review` are not hashed: they apply after recording, like `chapterAuto`.
- **D23. The run.** `MemoryRun.stageModels?: { analysis?: string; patch?: string; compact?: string }` holds the
  model each stage's answer reported, written only while the preset names a patch or a compact profile. `run.model`
  and the receipt's `model` stay what they are today (the model of the last answer). `memoryRunView`
  (`structuredMemory.svelte.ts`) carries the field and the Log shows it.
- **D24. The settings page.** `MemorySettings.svelte` gains a group of four selects on the pattern of
  `ChatMemoryPanel.svelte`'s picker: the first option follows the chat's memory connection, the others are
  `settings.modelProfiles`, and an id that names no profile stays selected and is labelled as deleted. Strings go
  under `structuredMemory.settings`.

### Pending page updates

- **D25. The settings.** `patchBatchEvents`: an integer from 1 to 10, default 1. `patchFlushImportant`: a boolean,
  default `true`. Both are left out of the fingerprint: they change no analysis input.
- **D26. The field.** `MemoryEvent.pendingPatch?: { targets: { pageId: string; reason?: string }[] }`, at most
  `STRUCTURED_MEMORY_LIMITS.pendingPatchTargets` (16) targets: the pages the event's plan resolved, with the
  candidate's reason. It lives in the event's JSON; no column is added. `MemoryReceipt.patchDeferred?: true` marks
  the receipt of a window that deferred. A contents row of an event gains `pendingPatch?: true`, read from the JSON
  body, on the live and the staged store.
- **D27. Deferring.** After `admitRecording`, a window that is not historical, not a dry run, and has targets counts
  the pending events that take part (D28), plus itself. It makes the patch call (D28) when one of these holds, and
  otherwise defers:
  - the count reaches `patchBatchEvents`;
  - `patchFlushImportant` is on and the event's grade is at least `importantEventGrade` or the plan created a page;
  - the pending events and this one name more than `pendingPatchPages` (16) distinct pages.

  A deferring window makes no patch call and no compaction call and commits as today with no patches: the event with
  `pendingPatch`, the threads, the created pages, the scene, the links, the held candidates, the recorded run and a
  receipt with `patchDeferred`. A window with no targets defers nothing and does not count. With `patchBatchEvents`
  at 1 and no pending event a run is today's run. A historical window and a dry run make their own patch call as
  today and leave pending events alone. A repeat keeps the `pendingPatch` of the event it folds into.

- **D28. The flush in a window.** A pending event takes part when the reconciled read of the chat gives it active
  and not stale, it carries no `rerecord` mark, and it is not an event this window re-records (`window.rerecords`).
  Any other pending event keeps its field and waits. The rows are `showTargets` over the merged targets: this
  window's plan targets and, for each event that takes part, oldest first, its targets whose page is live now; one
  row a page, in order of first naming, the reasons joined oldest first within `factChars`. `patchSlots` fills
  `previous` with the event as today, or with `{ "events": [...] }` oldest first when there are several, and
  `patchRulesFor` then adds a line that a later event overrides an earlier one. The call, its 32-patch cap,
  `applyPatches` and compaction are today's. A flush settles every event that takes part: its `pendingPatch` is
  removed whatever became of its targets. A target whose page is gone or in the trash is dropped, and one
  `showTargets` refuses (`allLocked`, `overBudget`) is listed under the receipt's `refused` as today. The closing
  write holds this window's event first (`retireRerecorded` takes the first changed event as the replacement), then
  the earlier events with `pendingPatch` removed, the threads, the pages and the run. Each closing attempt reads the
  earlier events again and refuses the commit `windowChanged` unless each still takes part and its stored record
  equals the one the call was built from. A failed patch call fails the window as today: nothing of it is written,
  the earlier events stay pending, and the retry reuses the analysis (D1).
- **D29. Evidence.** A flush stamps its patch and compaction changes per page: a changed section's `provenance` and
  `sources` take the batch events that named the page (newest 32, as `newestEvidence` keeps them), the history entry
  takes the newest of those events, and the highlight rule takes the highest of their grades. The scene, a created
  page and the links keep this window's stamp, as today.
- **D30. Lifecycle.** `applyEventRepair` removes the field when it retracts an event, and `retireRerecorded` removes
  it from the event it retires. A page merge remaps `targets[].pageId` with the event's other page references and
  drops a repeat; a split leaves a target on the original page. A target whose page is in the trash or gone is
  dropped by the flush that takes its event (D28). Inheritance, chat files, packages and checkpoints carry the
  field; `isEvent` (`restore.ts`) gains a check that accepts its absence and fails a malformed one. An earlier build
  keeps the key and never flushes it.
- **D31. A flush with no window.** A new `flushPendingPatches` in `writer.ts` makes D28's call for the events that
  take part, with compaction, and writes the pages and the cleared events in one write. It writes no run. What it
  did (the events settled, the pages changed, the targets refused, the warnings, the tokens) is what it answers,
  and the page history holds the changes. So no reader of runs (the retry replay, the count of failed runs, the test
  run's choice of a window, the Log) meets a run without a window. Its write passes the checks a window's write
  passes other than the window's own: the algorithm, the chat's rebuild run, the adoption hold, the memory revision.
  With no row to show it makes no call and writes the cleared events alone. A failed call writes nothing and answers
  the failure.
- **D32. A rebuild.** A rebuild's staged windows follow D27 and D28 over the staged records. Before `swapRebuild`,
  `rebuildWork` runs D31 once over the staged records when a staged event takes part; a failure there fails the step
  as a failed window does, and a resume runs it again. A live event the rebuild does not replace (one whose messages
  it did not read) keeps its field: a later window or the command flushes it, and a target the swap removed is
  dropped then. A backfill's windows are historical and never defer.
- **D33. The command.** `memoryFlush` joins `GenerationCommand` (`parseCommand`, `commandRunner.ts`). It is admitted
  as the chapter command is (the algorithm, the adoption hold, local summarization, a busy memory task, a rebuild, a
  trashed chat, a Plugin model) and runs D31 on the writer lease as `memoryRecord` does (`acquireJobWriter`).
  `done.result` carries D31's answer.
- **D34. What a person sees.** `StructuredMemoryHealthFacts.pendingPatches?: number` counts active events with the
  field on the live records (`readHealth`; the client parser and its default gain the field, and an absent count is
  0). It is not a health state and lights no badge. The panel shows the count with an "Apply now" button that sends
  the command and shows its result, off while the panel is read-only or a job runs. `memoryReceiptView` carries
  `patchDeferred`, and `MemoryReceiptLine.svelte` says that a deferred window's page updates are waiting. The two
  settings sit with the writer settings in `MemorySettings.svelte`.

### Limitations

- A reused analysis lists no parser warnings, and its scene fields were cut against the scene of the first try.
- A reused analysis is trusted as stored. A run row is checked for its JSON, id and result only, so a failed run whose
  `analysis` was changed outside the writer (a hand-edited snapshot, checkpoint or database) records what it says, or
  ends its retry with the task's error and no write when a field the writer reads is missing. That row stays `pending`;
  the next start that is admitted closes it `interrupted` and, since it is not `failed`, asks the model again.
- In a greeting-only window a saved greeting that only continues the new one still replays (the writer guide's
  standing limitation). A reference of that answer can then name a tag the map built now lacks, listed
  `quoteNotFound`, or a sentence the new greeting cuts short.
- `maxChars` is advice to the patch model; code does not cut or refuse a longer body below `sectionBodyChars`.
- A section a batch answer leaves out or does not shorten waits for its next change, as a failed single compaction
  does today. An answer that cannot be read at all costs one call more than today's calls for that chunk.
- A delta that does not apply costs its page that event's changes, as any patch that cannot apply does today.
- Tokens of every stage are counted with the chat's one tokenizer, and a receipt names one model.
- While an event is pending, its pages lack its changes, until a later window flushes or a person presses "Apply
  now"; a chat that is never recorded again keeps them waiting. A send still reads the event itself.
- A flush with no window leaves no run in the Log: its result is shown once, when the command ends, and its changes
  are in the page history.
- A deleted stage connection is named nowhere in the refusal a person reads, and a deleted compaction or chapter
  connection does not stop recording (D19).
- A deferred window's receipt is not rewritten when a later flush lands its changes.
- A confirmed deletion that rewinds a batch's history entry restores the section to before the batch, so what the
  batch's surviving events wrote there is gone until a rebuild.
- A target whose page was trashed, removed by a rebuild, or not copied with its chat is dropped at the flush with
  no change. A pending event that is stale or marked for re-record waits until it is kept or recorded again.
- A tab loaded before one of these settings existed drops it on its next edit of a structured setting (the writer
  guide's standing limitation).

### Changes from the draft

Each replaces a mechanism of the draft that the code does not support, or fills a case the draft left open. The
ones that make the plan promise less than the draft, or add a Limitation, were put to the owner and accepted
([Owner decisions](#owner-decisions-2026-11-30)); the others correct how a result is built.

- D1 reverses a limitation the writer guide records with a reason (Structured Memory D3). The reuse commits nothing
  early, so the reason given there does not forbid it.
- D5 is withdrawn: the draft's premise that key lines repeat the other fields does not hold, and a key line carries
  a speaker that a quote does not.
- D8 resolves references in `parseAnalysis`, not `admitAnalysis`, so a stored analysis never holds a reference. D9
  is new, and D10 makes the replay's greeting check read the tagged entry.
- D12 does not raise the compaction trigger to 115% of the budget: the health badge counts sections over the budget,
  and a section between the two would light it and never be compacted. The gap comes from the lower target.
- D13 bounds a batch by `sectionBodyChars`, not `promptPatchChars`: the request's answer length is the model
  preset's and no larger for a batch, so a chunk asks for no more than one section already can. An unreadable batch
  falls back to single calls.
- D14: there is no `isMemoryRun` to extend, and nothing validates a stored run's patches.
- D21 is new, and D22 hashes a stage model only while it is set. D24 puts the selects on the Memory settings page,
  not in the panel's Settings tab, which edits chat and owner overrides.
- D26 stores the resolved targets, not the raw candidates and the speaker: the pages are planned and created by the
  deferring commit, so a flush plans nothing again.
- D27 adds the page-count trigger. The draft's "manual run" trigger is the command of D33 alone, and its "last window
  of a rebuild" is the flush before the swap (D32).
- D28: a failed patch call in a flush fails the window as today, and D1 makes the retry cheap; the draft kept the
  event. An event whose messages changed, or that is being re-recorded, takes no part in a flush.
- D31 writes no run for a flush without a window, so it is not in the Log.
- D29 attributes a change to the events that named the page, not to every event of the batch.
- The cost preview is not changed: it never counted patch calls.

### Owner decisions (2026-11-30)

Asked after the audit, with what each costs and protects, and accepted as the plan has them:

- A retry after a failed patch call reuses the stored analysis, which reverses the limitation recorded under
  Structured Memory D3 (D1).
- The key-line saving is dropped whole: the patch prompt keeps every key line (D5, audit A7).
- A flush with no window, the panel's "Apply now", leaves no run in the Log (D31, A10).
- A compaction batch holds at most 4,000 characters of bodies and falls back to single calls when its answer cannot
  be read; whether a batch answer comes back whole is settled by the manual check with a real model (D13, A19).
- A stored analysis is trusted as stored, with no shape validator (D1's Limitation, A1).
- A greeting-only window whose saved greeting continued the new one still replays, and a quote of it can end
  unverified (D10's Limitation, A2).
- A deleted stage connection is not named in the refusal a person reads (D19's Limitation, A8).
- Compaction still starts over 100% of a section's budget and aims at 85%; the draft's start at 115% is not taken
  (D12).

## Rules For Every Slice

- Read `STRUCTURE.md`, then the guide of each file the slice touches (`pnpm docs:owner <path>`), with
  `pnpm docs:read`.
- With `stageProfiles` empty and `patchBatchEvents` at 1, a run's records are what the slices before it leave: the
  existing writer, prompt, patch, compaction and assemble tests pass with no change to their expectations, except the
  kinds of case a slice names. A slice finds those cases by what they script or assert (a request order, a call
  count, a token total, a literal prompt text), not by one title, and lists each in its commit message.
- A custom analysis or patch frame that parsed before still parses, and an answer it produced before is still
  admitted.
- Tests use fake timers and held promises; none waits in real time (V3). A new test is shown failing with its guarded
  line broken (V6). After adding a test file, run `pnpm check:tests` (V8).
- Each slice runs the writer's focused command
  (`pnpm --silent test:agent server/src/prompt/memory/structured/ normalizeCollections memoryTaskHost upstreamExport memoryStore restoreStage server/src/tests/memoryTasks.test.ts memoryJobs assemble structuredMemoryRoutes`)
  plus the files its section names, `pnpm --silent check:changed`, and `pnpm --silent format:check`.
- `shared/` stays erasable TypeScript with relative `.ts` imports and `import type` (T2). User-visible strings go in
  `src/lang/en.ts` and `src/lang/ko.ts` (U2); colors use theme tokens (U1).
- Comments, identifiers and test titles describe behavior, never this plan or its slices (T5).

## Slices

Order: 1 to 13, one after the other. Every slice from 1 to 11 but 8 edits `writer.ts`, `prompts.ts`, `patches.ts`
or `shared/structuredMemory.ts`, and most add cases to `server/src/tests/memoryTasks.test.ts`; 8 and 12 edit the
settings page and the language files.

### 1. Reuse the analysis after a failed patch call (_hard_)

- `server/src/prompt/memory/structured/writer.ts` (`replayedInput`, `openRun`, `OpenedRun`,
  `createStructuredWriter`): D1, D2.
- Tests: `server/src/tests/memoryTasks.test.ts`. Changed expectations: every case that scripts a second analysis answer
  for a retry after a patch-stage failure now expects none, with its token totals (the parameterized patch-failure
  cases, the prompt-pruning case, the replay after a newer recording, the retry of a staged window). New cases: a retry
  after an unreadable patch answer and after a patch-stage `inputTooLarge` reuses; a retry after an analysis failure
  asks again; a changed window, a changed fingerprint, a changed prompt mode and a newly taken-back scene line each ask
  again; the reused run keeps `input` and `analysis`, so a second failure reuses once more; a
  dry run asks; the reused run's event equals the one a fresh answer of the same text gives, its story date
  included; a failed run row written with `analysis: {}` ends its retry with an error and writes no record, and the
  start after it asks again and records.

### 2. Patch rules by row and the scene limits line (_hard_)

Depends on 1.

- `server/src/prompt/memory/structured/prompts.ts` (`PATCH_RULES`, a new `patchRulesFor`, `patchSlots`, `RULES`,
  `analysisSlots`, `defaultPrompts`): D3, D4.
- Tests: `prompts.test.ts` (rows that meet every condition give `PATCH_RULES` byte for byte; each condition alone
  adds its lines and no other; an empty `notShown` adds nothing; a slot listed only under `notShown` or as locked
  adds no slot lines; a location row alone gives no character line; the analysis system message is the same for a
  scene with a 600-character and a 2,000-character field, and the limits line is in the user message; a custom frame
  with `{{slot::scene}}` and no rules slot holds the limits line; `defaultPrompts()` still answers the whole patch
  rules). The existing cases
  that read rule excerpts from a patch prompt give their rows what the excerpt needs.

### 3. Quote tags (_hard_)

Depends on 2.

- A new `server/src/prompt/memory/structured/quoteTags.ts`, `prompts.ts` (`analysisSlots`, `greetingEntry`, `FORMAT`,
  `RULES`), `analysis.ts` (`parseAnalysis`, the quote check of `admitAnalysis`), `writer.ts` (`buildPrompt`,
  `replayedInput`, `openRun`, the `parseAnalysis` calls): D6 to D10.
- Tests: a new `quoteTags.test.ts` (straight, curly and corner quotes; a status block's lines; a sentence over 300
  characters, a segment with an `[Image]` mark and one under the minimum are not tagged; every value is a substring of
  its message's `memorySourceText`; a source that already holds `[q1]` keeps its text and the map is unchanged by it;
  the same input gives the same map; a user message is not tagged under `omitUserMessages`), `analysis.test.ts` (`@q`,
  `@s` and `@k` resolve; `@k2` names the second element as written when the first is malformed; an unknown reference is
  `quoteNotFound` with the reference as its text; a verbatim quote passes; a verbatim quote holding a mark passes and is
  stored without it; a source text that itself holds the mark's pattern still matches as written), `prompts.test.ts`
  (the `messages` slot is tagged, the context is not, a custom frame receives the tagged slot),
  `server/src/tests/memoryTasks.test.ts` (a recorded event and `run.analysis` hold source text for a tagged answer; a
  stored input from before the tags replays for a window with no greeting and its verbatim answer is admitted, and
  is rebuilt for a window whose greeting gets a tag; a tagged input replays and its references resolve to the same
  texts; a failed patch call on a
  window with a greeting, on a greeting-only window and under `omitUserMessages` each retries with no analysis call).
  Changed expectations: the cases in `prompts.test.ts` and `memoryTasks.test.ts` that assert a literal greeting or
  message text in the analysis prompt expect the tagged text.

### 4. A limit on sections near their budget (_small_)

Depends on 3.

- `server/src/prompt/memory/structured/patches.ts` (`PatchRowSection`, `showTargets`), `prompts.ts`
  (`patchRulesFor`, `PATCH_RULES`, `compactRules`): D11, D12.
- Tests: `patches.test.ts` (a body at 85% of its budget lists `maxChars` and one below does not; a `userCorrected`
  and a `disputed` section list none; the `knowledge` and `relationships` budgets are the ones used),
  `prompts.test.ts` (the line appears only with a `maxChars` section; the compaction rules name 85% of the budget),
  `compact.test.ts` (the targets are unchanged).

### 5. One compaction call for several sections (_hard_)

Depends on 4.

- `server/src/prompt/memory/structured/compact.ts` (`compactionChunks`, `readBatchCompaction`), `prompts.ts`
  (`assembleBatchCompactPrompt` and its slots), `writer.ts` (the compaction loop): D13.
- Tests: `compact.test.ts` (chunks keep the order and the bound; each of accepted, not smaller, blank, missing,
  repeated and unknown items gives its outcome; an unreadable answer fails every target of the chunk),
  `prompts.test.ts` (the batch frame holds each section once, the preset's and the owner's instructions, the language
  line and the date rules, and the `knowledge` rules only with a `knowledge` target),
  `server/src/tests/memoryTasks.test.ts` (two over-budget sections whose bodies fit one chunk make one compaction
  call; sections that do not fit make one call per chunk; one target still makes the single-section call; an answer
  with no `compactions` list is followed by one single call per target; a returned failure warns for each target and
  the run records; a section changed between the call and the commit is `compactionStale`). Changed expectations:
  every existing case that scripts one compaction answer per section (the two-target case and the four-section case
  among them) scripts one per chunk.

### 6. Line changes to list sections (_hard_)

Depends on 5.

- `shared/structuredMemory.ts` (`MEMORY_PATCH_OPS`, `MemoryPatch`, `MEMORY_DELTA_SLOTS`, the two limits),
  `server/src/prompt/memory/structured/patches.ts` (`readPatch`, `resolveGroup`, a new `applyLineDelta`),
  `prompts.ts` (`PATCH_FORMAT`, `PATCH_RULES`, `patchRulesFor`), `src/lang/en.ts`, `src/lang/ko.ts`
  (`structuredMemory.warningKinds`): D14 to D17.
- Tests: `patches.test.ts` (each of add, replace and remove, and all three in one; a match by whole line and by a
  unique `- <key>:`; no match and two matches are `deltaMismatch` and refuse the page's other patches as
  `pageRefused`; an added line the body has is skipped; a result with no line is `deltaEmpty`; a delta on
  `identity`, on a location page, on an empty slot and on a disputed section is refused; the `(was: ...)` line is
  kept out of the lines and written again from `was`; a result over `sectionBodyChars` is `sectionTooLong`; a
  `userCorrected` section loses its mark as an upsert of the same body would; the history entry reverts to the body
  before the delta; a section changed since it was shown is `unseenSection`), `prompts.test.ts` (the format names
  the op; the delta line appears only with a three-line delta slot section), `shared/structuredMemory.test.ts` (the
  op list's order), `server/src/tests/memoryTasks.test.ts` (a run whose answer holds a delta stores it in
  `run.patches` and the page holds the resulting body).

### 7. Stage connections on the server (_hard_)

Depends on 6.

- `shared/structuredMemory.ts` (`StructuredMemorySettings`, `normalizeStructuredMemorySettings`, `MemoryRun`),
  `server/src/prompt/memory/host.ts`, `memoryTaskHost.ts`, `server/src/prompt/runner.ts` (`createJobMemoryHost`,
  `jobMemoryBlockingReason`), `server/src/jobs/jobScope.ts` (`resolveScopeMemoryModel`,
  `structuredMemoryFingerprint`), `server/src/prompt/memory/memoryTasks.ts` (`startChecks`),
  `server/src/prompt/memory/structured/writer.ts` (`call`), `chapters.ts`, `threadReview.ts`: D18 to D23.
- Tests: `server/src/tests/normalizeCollections.test.ts` (the default; a non-string and an over-long id fall back
  alone), `server/src/tests/memoryTaskHost.test.ts` (a stage id reaches the request and an empty one sends the chat's
  connection; a deleted stage profile refuses with no fallback; the fingerprint is unchanged with no stage set, moves
  when the patch or the compact profile changes or its model is edited, and does not move for `chapter` or `review`),
  `server/src/tests/memoryTasks.test.ts` (the patch and the compaction call go to their profiles and the analysis call
  to the chat's; `run.stageModels` holds what each of the three answered and is absent with no stage set; a Plugin patch
  model skips the task `pluginModel` and a HypaV3 task ignores the stages; a deleted patch profile fails the run
  `patchFailed` and a deleted compact profile records with `compactionFailed`), `chapters.test.ts`,
  `threadReview.test.ts` (each passes its profile), `server/src/tests/upstreamExport.test.ts` (unchanged: `structured`
  is still left out), and `src/ts/storage/tests/fixtures/boot/boot-snapshot.json` (the new default). The typed host
  fakes in `memoryAlgorithms.test.ts`, `hypaV3Parts.test.ts`, `hypaV3Limits.test.ts` and `assemble.test.ts` compile as
  they are.

### 8. Stage connections on the settings page (_small_)

Depends on 7.

- `src/lib/Setting/Pages/MemorySettings.svelte`, `src/ts/process/structuredMemory.svelte.ts` (`memoryRunView`),
  `src/lib/Others/StructuredMemory/LogTab.svelte`, `src/lang/en.ts`, `src/lang/ko.ts`
  (`structuredMemory.settings`, the Log's strings): D24, and the Log of D23.
- Tests: `MemorySettings.structuredMemory.test.ts` (the four controls are in the editable list and write the
  selected preset; the first option stores `""`; an id with no profile stays selected with the deleted label),
  `MemorySettings.hypaV3Export.test.ts` (the ids round-trip), `StructuredMemoryPanel.test.ts` (the Log shows a run's
  stage models, and nothing more for a run without them).

### 9. The pending field and its lifecycle (_hard_)

Depends on 8.

- `shared/structuredMemory.ts` (`MemoryEvent`, `MemoryReceipt`, `StructuredMemorySettings` and its normalizer,
  `StructuredMemoryHealthFacts`, the contents row, the two limits), `server/src/jobs/jobScope.ts`
  (`structuredMemoryFingerprint`), `server/src/data/memoryStore.ts` (the contents read, `readHealth`),
  `server/src/prompt/memory/structured/restore.ts` (`isEvent`), `edits.ts` (`applyEventRepair`), `reconcile.ts`
  (`retireRerecorded`), `pages.ts` (the merge's remap), `src/ts/process/structuredMemory.svelte.ts` (the health
  parser and its default): D25, D26, D30, and the count of D34. No writer sets the field yet.
- Tests: `server/src/tests/normalizeCollections.test.ts` (the defaults; 0, 11 and a fraction fall back; a non-boolean
  falls back), `server/src/tests/memoryTaskHost.test.ts` (both settings leave a queued recording current),
  `server/src/tests/memoryStore.test.ts` (the contents row's mark on the live and the staged store; the health count
  over the live records; a retracted pending event is not counted), `restore.test.ts` (a valid field passes, a malformed
  one fails the event, an event without one passes), `edits.test.ts` and `reconcile.test.ts` (a retraction and a
  retirement remove it; an edit of the event's text keeps it), `pages.test.ts` (a merge remaps a target and drops a
  repeat), `inherit.test.ts`, `importPackage.test.ts`, `server/src/tests/restoreStage.test.ts` and
  `src/ts/process/structuredMemory.test.ts` (one case each: the field is carried), and the boot snapshot fixture.

### 10. Deferring and flushing in the writer (_hard_)

Depends on 9.

- `server/src/prompt/memory/structured/writer.ts` (the branch after `admitRecording`, the closing write),
  `patches.ts` (the merged targets, `commitPages` and `applyPatches` with a stamp per page), `pages.ts`
  (`PageStamp`, `changeSection`), `prompts.ts` (`patchSlots`, `patchRulesFor`): D27, D28, D29.
- Tests: `server/src/tests/memoryTasks.test.ts` (with `patchBatchEvents` at 3 the first two windows make no patch call
  and commit the event, the threads, the scene and a created page with `patchDeferred`, and the third makes one call and
  clears all three in one write; a window with no targets does not count; an important event and a created page flush at
  once with `patchFlushImportant` on and defer with it off; more than 16 distinct pages flush; a failed flush writes
  nothing, leaves the earlier events pending, and its retry makes no analysis call; an earlier event retracted, or whose
  text was edited, between the call and the commit refuses `windowChanged`; a pending event whose source message was
  edited, and one marked for re-record, take no part and stay pending; re-recording a pending event writes its id once,
  retires the old event without the field and treats the new one as any window; a flush whose only target is all locked
  makes no call, lists the refusal and clears the event; a historical window and a dry run make their own call and leave
  pending events; a setting put back to 1 flushes what is pending at the next window; with 1 and nothing pending the
  stored result equals today's), `patches.test.ts` (a page two events named shows once with both reasons; a changed
  section's provenance holds the events that named its page and not the others; the 32 cap holds; the history entry
  names the newest; the scene and a created page keep the window's stamp), `prompts.test.ts` (`previous` is the event
  alone, or the `events` list oldest first with the override line).

### 11. A flush with no window, the rebuild, and the command (_hard_)

Depends on 10.

- `server/src/prompt/memory/structured/writer.ts` (`flushPendingPatches`), `server/src/prompt/memory/memoryTasks.ts`
  (`rebuildWork`), `rebuild.ts` (the step before the swap), `shared/jobs.ts` (`GenerationCommand`),
  `server/src/routes/generations.ts` (`parseCommand`), `server/src/jobs/commandRunner.ts`: D31, D32, D33.
- Tests: `server/src/tests/memoryTasks.test.ts` (the flush writes pages and cleared events in one write and no run;
  the count of failed runs and the test run's window are what they were before it; with no live target, and with
  only refused targets, it makes no call and clears; an event that is stale or marked for re-record is left pending;
  a failed call writes nothing; a rebuild with `patchBatchEvents` at 3 and seven windows makes its patch calls in
  batches, flushes the last event once before the swap, and no event it recorded is pending; a live pending event
  whose reply is disabled survives the rebuild still pending, and its next flush drops a target the swap removed; a
  failed final flush leaves the staged set and a resume completes it; a backfill defers nothing), `rebuild.test.ts`
  (the swap's change set carries no `pendingPatch` on a staged event),
  `server/src/tests/generations.test.ts` (the command's shape), `server/src/tests/memoryJobs.test.ts` (the result
  arrives in `done.result`; refused during a rebuild and while a memory task is queued; a Plugin model refuses).

### 12. The panel, the receipt line and the settings (_hard_)

Depends on 11.

- `src/ts/process/serverCommands.ts` (`ServerJobLabel`, `commandLabel`),
  `src/lib/Others/StructuredMemory/memoryRecordPress.ts` (a new `pressMemoryFlush`), `StructuredMemoryPanel.svelte`,
  `src/ts/process/structuredMemory.svelte.ts` (`memoryReceiptView`), `src/lib/ChatScreens/MemoryReceiptLine.svelte`,
  `src/lib/Setting/Pages/MemorySettings.svelte`, `src/lang/en.ts`, `src/lang/ko.ts`: D34.
- Tests: `StructuredMemoryPanel.test.ts` (no line with a count of 0; the count; the button sends the command and
  refreshes; it is off while read-only and while a job runs; a refusal shows its text; the result's counts are shown),
  `MemoryReceiptLine.svelte.test.ts` (a deferred receipt's line; another receipt is unchanged),
  `MemorySettings.structuredMemory.test.ts` (both controls are in the editable list and write the selected preset),
  `MemorySettings.hypaV3Export.test.ts` (round trip), `src/ts/process/memoryTasks.test.ts` and
  `ContextMeter.svelte.test.ts` (the standing report and the badge ignore `pendingPatches`).

### 13. Close-out (_small_)

Depends on 1 to 12.

- Run the whole suite once on the integrated tree (V1), with the type check, `pnpm check:tests` and the format
  check.
- Guides: [writer](../structure/structured-memory/writer.md) (the run, the patch call, compaction, the settings, the
  invariant that a run is one closing write as D27 and D28 restate it, the limitation D1 removes and the Limitations
  above), [records](../structure/structured-memory/records.md) (the op, `pendingPatch`, the receipt and health
  fields, the limits), [read](../structure/structured-memory/read.md) (the receipt line, fine-tuning and the tagged
  slot), [rebuild](../structure/structured-memory/rebuild.md) (the flush before the swap),
  [lifecycle](../structure/structured-memory/lifecycle.md) (what clears and carries the field),
  [server generation](../structure/server-generation.md) (the new command); then `pnpm check:docs`. A guide that the
  byte budget of `util/docsBudget.mjs` no longer fits is split by the folder's rules.
- Move the Manual Checks below to [manual checks](../backlog/manual-checks.md), and the items of Outside this plan
  that are still wanted to [deferred work](../backlog/deferred-work.md).

## Outside this plan

- A cost preview that counts patch and compaction calls, or prices a stage's model.
- Token counts per stage model, and a receipt that names each stage's model.
- Enforcing `maxChars` in the patch parser.
- A connection of its own for the analysis call.
- Record now flushing pending events by itself, and rewriting a deferred window's receipt when its flush lands.
- A Log entry for a flush with no window, and a refusal text that names the deleted connection.
- An answer length of its own for a stage or a batch.
- Putting a rewound batch's surviving events back to pending.
- A custom frame for compaction.

## Manual Checks

- With a real memory model, a chat recorded before and after slices 2 to 6 gives pages of the same quality: no
  character slot rule is missed, tagged answers keep their key lines, and deltas apply. The Log shows fewer output
  tokens for the same windows.
- With a provider that reports cached input tokens and a preset whose instructions hold no CBS that reads the chat,
  two analysis calls of one chat in a row report a cached prefix.
- With the model preset's usual answer length, a batch compaction of two sections comes back whole.
- A preset with a custom analysis prompt written before the tags still records, and its key lines are verified.
- A patch profile on a cheaper model: the Log's run shows the analysis and the patch model; deleting that profile
  makes the next recording fail at the patch stage, and the settings page shows the id as deleted.
- With `patchBatchEvents` at 3: the receipt line of the first two replies says page updates are waiting, the panel
  counts them, the third reply's receipt lists the pages, and "Apply now" clears a remaining count with no new reply.
- On a phone-width screen the four selects and the two new settings fit without horizontal scrolling.
- A rebuild of a long chat with `patchBatchEvents` at 5 ends with none of the events it recorded pending.
