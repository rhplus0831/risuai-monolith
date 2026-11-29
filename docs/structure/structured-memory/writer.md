# Structured Memory Writer: Windows, Tasks, Runs, Admission, Pages

## Scope

- Owns the `structuredMemory` writer: its settings and their overrides, the windows it records, its task kind in the
  memory task service, a writer run, the analysis and patch prompts, admission of the model's answer, the pages it
  maintains, record now with the `memoryRecord` job, and Timeline synopses with the `memoryChapters` job.
- Enter through `structuredMemoryStep` for a send, `runMemoryRecord` for a press, `createMemoryTasks` for a background
  writer, or `runMemoryChapters` for chapters. The [memory guide](../memory.md#selection-in-assembleprompt) owns chat
  enablement and algorithm selection. The [area index](README.md) routes record storage, read selection, repairs and
  rebuild.

## Files

- `shared/structuredMemory.ts`: writer settings and pure rules; `StructuredMemorySettings`,
  `normalizeStructuredMemorySettings`, `STRUCTURED_MEMORY_CADENCES`, `STRUCTURED_MEMORY_HIGHLIGHT_MODES`,
  `STRUCTURED_MEMORY_HIGHLIGHT_KINDS`, `structuredMemoryLanguageOverride`, `structuredMemoryHighlightOverride`,
  `structuredMemoryInstructionsOverride`, `structuredMemoryWriterLanguage`, `MEMORY_SECTION_BUDGETS`,
  `memorySectionOverBudget`, `writerPaused`, `memoryWriterReads`.
- `shared/memory.ts`: preset settings shape; `HypaV3Settings.structured`.
- `shared/hypaV3Presets.ts`: preset defaults; `createHypaV3Preset`.
- `server/src/jobs/jobScope.ts`: task settings digest; `memorySettingsFingerprint`.
- `server/src/prompt/memory/structured/window.ts`: confirmed writer windows; `confirmedWindows`, `WriterWindow`,
  `WriterCeiling`, `writerCeiling`, `writerCadence`, `RecordedSources`, `recordedMessages`, `readRecordedMessages`,
  `writerGreeting`, `greetingRerecordCeiling`, `historicalWindow`, `readRerecordEvents`, `confirmedThrough`,
  `windowStillConfirmed`, `windowOf`.
- `server/src/prompt/memory/structured/prompts.ts`: prompt frames and safe slot filling; `analysisSlots`,
  `assembleAnalysisPrompt`, `patchSlots`, `assemblePatchPrompt`, `compactSlots`, `assembleCompactPrompt`,
  `chapterSlots`, `assembleChapterPrompt`, `parseCustomFrame`, `defaultPrompts`, `sceneTakenBackLines`.
- `server/src/prompt/memory/structured/quoteTags.ts`: tags on the text the `messages` slot shows; `quoteTags`,
  `shownText`, `QUOTE_TAG_MARK`.
- `server/src/prompt/memory/structured/analysis.ts`: answer parsing and evidence admission; `parseAnalysis`,
  `admitAnalysis`.
- `server/src/prompt/memory/structured/pages.ts`: writer page planning and changes; `castSlice`, `planPages`,
  `aliasSeeds`, `windowSpeaker`, `newScenePage`, `changeSection`, `rewriteScene`, `sectionVectorText`,
  `changedSectionTexts`.
- `server/src/prompt/memory/structured/patches.ts`: patch admission and page commit gathering; `showTargets`,
  `parsePatches`, `applyPatches`, `commitPages`.
- `server/src/prompt/memory/structured/compact.ts`: section compaction admission; `compactionTargets`, `readCompaction`,
  `applyCompactions`.
- `server/src/prompt/memory/structured/writer.ts`: run lifecycle and guarded writes; `createStructuredWriter`,
  `commitWindow`, `writerRequestDb`, `writerHostDeps`, `writerSettings`, `writerLanguage`, `adoptionHold`,
  `chatAdoptionHold`, re-exported `writerPaused`.
- `server/src/prompt/memory/structured/testRun.ts` supplies `detachedHostDeps` for test runs, chapter commands, and
  [thread review](threads.md#review).
- `server/src/prompt/memory/structured/chapters.ts` owns `chapterUnits`, `readChapter`, `makeChapters`, `remakeChapter`
  and the command runner `runMemoryChapters`.
- `server/src/prompt/memory/structured/recordJob.ts`: manual recording jobs and send-approved gaps; `runMemoryRecord`,
  `admitRecord`, `recordGapInJob`, `RECORD_REFUSALS`.
- `src/lib/Others/StructuredMemory/memoryRecordPress.ts`: tab command presses and result handling; `pressMemoryRecord`,
  `pressMemoryChapters`. `src/ts/process/serverCommands.ts` supplies their `runServerJob` transport.
- `server/src/prompt/memory/memoryTasks.ts`: writer task kind in the shared service; `createMemoryTasks`,
  `StructuredMemoryWriter`, test-injected `structuredWriter`, `StructuredMemoryWriterResult`, `StructuredMemoryCommit`,
  `MemoryTaskLimits.maxWriterWindows`.
- `server/src/prompt/assemble.ts`: send read and writer hand-off; `structuredMemoryStep`, `writerNotice`, runner-filled
  `AssemblyMemoryJob.structuredMemory`.
- `shared/jobs.ts`: task input and status contracts; `StructuredMemoryTaskInput`, `MemoryTaskBase`,
  `AnyMemoryTaskInput`, `MemoryTaskStatus.kind`.

## Flows

### The writer's windows

`confirmedWindows` plans from stored messages and events. A restart loses the task queue; the next send finds the same
open windows. See the `window.ts` header for confirmation, turns, cadence, screening and manual partial windows.

A press plans eligible repair marks before ordinary work. See `automaticRerecords` for the narrower detached selection
and [reconciliation and repairs](lifecycle.md#reconciliation-and-repairs) for how a mark survives a checkpoint. Adopted
event sources count as recorded, keeping [adoption](lifecycle.md#adopting-hypav3-summaries) from recording them again.

`omitUserMessages` changes what is shown and tokenized. Every message in the window still receives an anchor, so
coverage, reconciliation and re-records use the same evidence. The prompt, cast slice, quote check and token cadence
share `memoryWriterReads`. Ordinary windows include a reply. Rebuild and test runs can encounter a window containing
only unread messages. [Rebuild planning](rebuild.md#the-plan) describes when they can still record a greeting.

`window.ts` owns greeting placement, token counting and repair eligibility (`writerGreeting`, `greetingRerecordCeiling`,
`rerecordWindows`). The model reads a window's greeting even under `omitUserMessages`. The run and event cite it
separately, and `commitWindow` rechecks it against the stored owner. A window with no assistant message leaves its
receipt on the run alone.

### The writer task

`structuredMemoryStep` follows [memory selection](../memory.md#selection-in-assembleprompt) and
[reads](read.md#the-read-path) before returning the hand-off. `confirmedWindows` at `limit: 1` supplies `due`. Detached
tasks and rebuilds reread the stored algorithm at window and commit boundaries through `requireStructured` and finish
skipped `notStructuredMemory` on a mismatch.

An input job with a service, a ceiling, and a source-generation-bound chat snapshot builds a hand-off even when no
window is due. After the send's final writes, `handOffMemory` checks freshness and hands off only when due or a manual
start is waiting. Tab-bound requests reach the detached service's start checks, which skip `pluginModel` (the chat's
memory model or the patch or compaction connection) or `requestTrigger`. The assembler's `structuredMemoryStep` comment
owns the separate [gap question](#the-gap-run).

A [held chat](lifecycle.md#the-adoption-choice) gets neither a gap question nor hand-off, keeping the manual start until
after the choice. Send notices and `writerNotice` receipts are described in [read](read.md#receipts).

`createMemoryTasks` owns start checks, status and continuation. `structuredWork` plans one extra window to detect work
beyond `maxWriterWindows`, runs up to the cap, and stops at the first window that fails to record. The service comment
defines progress and terminal reasons.

With `chapterAuto` in its captured preset, a detached task that recorded at least one window and has none left can run
one [chapter step](#the-chapter-call) before publishing `done`. `makeTaskChapter` uses a separate host with cancellation
from the task or its own deadline. `chapterStepMs` and `chapterStepMarginMs` in `MEMORY_TASK_LIMITS` govern the time
required to start it. `untilAborted` bounds the wait even if the provider ignores abort, and `pendingCalls` keeps the
abandoned work charged until it settles. The chapter guard checks the step signal, gate, epoch and source generation
before requests and writes. Chapter failure leaves the recording's outcome intact; task cancellation still takes effect.

The synchronous `commit(baseRevision, changes)` crosses the service, repair logic and writer in this order:

1. `memoryTasks` checks the live task, gate, service, epoch and source generation, then rereads the algorithm. A stale
   input is refused `staleInput`; an algorithm mismatch ends the task before the repair or memory write.
2. For a closing write carrying the replacement event, `retireRerecorded` refuses `windowChanged` if the old event is
   gone, unmarked or retracted, else retracts it in the same change set, handing its marks and
   [thread provenance](lifecycle.md#retraction-and-edits) to the replacement.
3. `commitWindow` checks the stored chat and `windowStillConfirmed` under the window's own ceiling, `messagesLocked`,
   then the chat's [rebuild run](rebuild.md#during-a-run), then adoption hold. These refuse `windowChanged`: locks can
   precede a continue's changed hash, and metadata or an algorithm switch can introduce a hold after admission.
4. The store checks the memory revision (`revisionConflict`). After a successful memory write, `commitWindow` copies any
   receipt to the window's assistant messages. A receipt conflict leaves the memory write and the run's receipt in
   place. The chat revision of a landed receipt moves the task fence, even for a failed run that leaves `done`
   unchanged.

`recordJob` wraps its commit with the same repair swap. A failed re-record leaves the old event and its mark until a
replacement commits. Reconciliation holds no fence; a running writer meets `revisionConflict` or `windowChanged`.

### A writer run

`createStructuredWriter` reads and writes through the `memory` it receives: live records or a
[rebuild's staged set](rebuild.md#a-run). `writer.ts` owns replay eligibility, the run row, pause and failure behavior,
custom prompts, dry runs and warming. A historical write [leaves current state alone](rebuild.md#backfill).

`openRun` seeds the run's model from `resolveScopeMemoryModel`; each answer can supply the reported model. An analysis
request uses the connection captured by `loadJobScope`. A patch, compaction, chapter or thread-review request uses the
preset's `stageProfiles` id for it, and that connection when the id is empty. While the preset names a patch or
compaction connection, `run.stageModels` keeps the model each stage reported, which the Log's row lists. A deleted named
connection refuses without fallback: a patch fails the run, a compaction warns, a chapter step counts a failure and a
review ends with the error. Detached callers apply `writerHostDeps`; `recordInJob` and `recordGapInJob` apply
`writerRequestDb` to the job request. See that function for the writer's temperature and JSON schema policy.

Each window saves a `pending` run with its exact analysis input before the model call. A retry that replays a `failed`
run holding its parsed `analysis` takes that analysis as stored and makes no analysis call; every other replay sends the
saved input again, and a dry run does neither. The opening row leaves the reused analysis out, so the opening size check
keeps its margin. Analysis admission supplies the event for patches. Event, threads, pages and the recorded run close in
one memory write. `createStructuredWriter` owns closing retries, including stable page IDs and admission against fresh
records without another model call. A recorded commit warms the same event and section texts retrieval embeds for
[enabled lanes](read.md#the-read-path).

A live window with targets can defer its patch and compaction calls under `patchBatchEvents`: its event keeps
`pendingPatch` targets, its receipt gains `patchDeferred`, and its other changes commit. The count including eligible
pending events, `patchFlushImportant` for an important event or created page, or more than `pendingPatchPages` distinct
targets triggers a flush. A window without targets leaves pending events alone; a repeat keeps its pending field.
Historical windows and dry runs make only their own patch call.

A settling write passes `pruneRunPrompts` from `commitWindow` to the store. `keptPromptRunIds` in
`server/src/data/memoryStore.ts` retains `input` and `patchInput` on pending runs and the newest failed or skipped run.
Opening a new run does not prune. The same policy applies to [rebuild staging and swap](rebuild.md#the-swap), while the
[test run](read.md#the-test-run) captures the unpruned change set without writing it.

### Record now

A press uses [the cost preview](rebuild.md#the-cost-preview) before `runServerJob` flushes settings and submits
`memoryRecord`. `runMemoryRecord` and the `recordJob.ts` header own target confirmation, admission and lease selection.
The [generation admission](../server-generation.md#generation-admission) gate refuses new jobs for archived groups and
trashed chats.

With a detached service and no tab-bound request, the job queues a fresh manual input and ends before the task starts. A
later hand-off preserves a queued press's manual flag and target. Otherwise the job records on the writer lease. When
the service is present, `openJobStatus` publishes that writer through the same tab fence. The job flushes metadata
before publishing the successful task terminal and releases the lease after it, so a queued successor cannot publish
first. `pressMemoryRecord` reads `done.result.memoryRecord`; `alertJobError` handles `memoryRecordSkipped`.

### The gap run

The approved gap is the recording that holds up a send. The runner only supplies its writer input when the memory task
service exists. `confirmMemoryGap` can reuse the choice for later rounds or speakers; `JobRunState.memoryGapRecorded`
allows only the first record. `recordGapInJob` uses the send's exclusive ceiling and the job's stop control. See its
header for repair marks, window failure and the request settings restored for the reply. Assembly selects again from the
resulting records without asking again, using its original chat snapshot. An edit during the gap run can leave that
send's prompt stale.

### Pages and calls

The module comments own each call's rules: `assembleAnalysisPrompt` and `parseCustomFrame` for prompt construction and
[fine-tuning](read.md#prompt-fine-tuning); `parseAnalysis`/`admitAnalysis` for answer admission; `castSlice`/`planPages`
for cast and page identities. Across them, planning and admission precede target selection, and `commitPages` gathers
page, scene and link changes by id for one store write.

The `prompts.ts` header owns which frames carry `keyLineGuidance` and `withOwnerInstructions`. The default-prompts
endpoint returns frames with slots; a custom frame includes those rules through `{{slot::rules}}`. Slot values are
filled after ChatML and CBS parsing.

The `messages` slot tags quotable segments (`quoteTags`), and an answer names one (`@q3`, `@s12`), a key line (`@k2`) or
copies text. `parseAnalysis` resolves the names, so a stored analysis holds source text; `admitAnalysis` accepts a copy
that holds marks and stores it without them. The tags are a pure function of what a replay compares, so `openRun`
computes them once and a replayed input's answer is read with them.

`RULES` asks for the last date explicitly stated in the window. `readStoryTime` checks its format and calendar value;
the date has no quote check. `RELATIVE_DAY_WORDING` and `compactRules` own how calls preserve dates. A replay uses its
saved instructions. `admitAnalysis` preserves the standing time text when folding a repeat and replaces the date when
the new one is valid.

See `changeSection` and `addLinks` for evidence retention and relationship links, and
[thread visibility](threads.md#prompt-visibility-and-quiet-turns) for `promptThreads` and threads on hold. `planPages`
can create a page whose supplied alias suggests a same-kind duplicate; the run's `aliasCollision` names both pages for
the merge tool. On a repeat, `commitPages` still maintains the scene even though `planPages` refuses candidates. The
analysis format and parser take the preset's `pageCandidates` limit. Below `createConfidence`, an unmatched create is
recorded as `lowConfidence` and added to [Held Candidates](records.md#held-candidates) on commit. Matching mentions
update that entry. At the preset's `heldAutoPromote` threshold an active entry can become a patch target in the same
run. Repeated events skip mention updates. Every commit prunes entries already represented by live pages.

### The scene page

`commitPages` creates a missing scene even when analysis supplies none. `rewriteScene` applies analysis fields without a
patch call. The store's `memory_pages_scene` index and snapshot walk enforce one scene page, and the read path uses its
attendance as `stage`.

`sceneSlot` shows whole fields under a line of their `memorySceneFieldLimit`: 600 characters, or the current field's
length up to 4,000 if it is longer. `parseAnalysis` clips oversized answers with `sceneClipped`; `rewriteScene` rechecks
against the commit's current page. The editor and health check use the 4,000-character limit.

### The patch call

`pendingBatch` selects pending events still active after reconciliation against `readChatSource`, excluding re-record
marks, `window.rerecords` and malformed pending fields. `mergePatchTargets` joins their live-page targets and this
window's plan, oldest first, with one row per page and joined reasons. `showTargets` supplies writable pages for
`assemblePatchPrompt`; no rows skips the call. `patchSlots` supplies one event or an oldest-first `events` list, and
`patchRulesFor` adds the later-event override rule for a batch. Each closing attempt rechecks the included events and
refuses `windowChanged` without writing if one changed or no longer takes part, or the window became a repeat. A flush
clears all included pending fields in its closing write, including targets gone or refused. Patch and compaction
evidence uses only the events that named each page: newest 32 ids and sources, newest event for history, highest grade
for highlighting (`PageStamp`, `changeSection`). The scene and page creation keep the window's stamp.

`patchRulesFor` keeps the lines of `PATCH_RULES` its rows need. `RULES` and `PATCH_RULES` govern the analysis-to-patch
hand-off for `identity`, `currentState`, and `condition`; `applyPatches` enforces present-only sections via
`PRESENT_ONLY_SLOTS`. A `delta` patch names lines of a character's `MEMORY_DELTA_SLOTS` section; `applyLineDelta` turns
it into the whole new body, which then follows the upsert path, so `run.patches` holds the lines and the page holds the
body. A refusal of one page is a warning; other pages and the event can commit.

### Compaction

With returned patches, a dry `commitPages` supplies changed sections to `compactionTargets`. `compactionChunks` groups
them in order by body length: a chunk of one gets the single-section default-frame call, a larger one a single call from
the batch frame. Only a batch answer that cannot be read at all is followed by a single call per section.
`applyCompactions` checks that the final attempt changed the section to the body the call saw before applying the
shorter answer via `changeSection`. Patch and compaction each get a history entry in the same write. The `compact.ts`
header owns eligibility and answer warnings. Returned failures warn; a thrown host failure can fail the run.

### The chapter call

`memoryChapters` uses record admission and the detached writer host. A Plugin memory or chapter model, a `request`
trigger, or a queued or running memory task refuses the command. A Plugin chapter model skips a task's chapter step.
`assembleChapterPrompt` supplies the code-owned frame; `readChapter` admits its title and synopsis. The call reads the
captured scope's language and preset instructions.

- `chapterUnits` reads the current preset's group size and shares its [eligible units](records.md#state) with the cost
  route. It uses [the store's claims](records.md#chapter-writes), including event IDs in malformed stored chapters.
- `makeChapters` cleans up readable orphans before a batch (`limit` 1 to 20) and reports `made`, `failed` and `left`.
  `remakeChapter` works from a named chapter's surviving placed members and reports `replaced`, `removed` or `kept`.
  Both return results through the command's `done.result`.
- The command takes no writer lease. The job guard and fresh check of ordered event IDs and marks run synchronously with
  the [chapter write](records.md#chapter-writes). A refused guard or thrown host failure ends the command and keeps
  earlier writes. The chapter module's header owns the guard and explains why no writer run or token totals are saved.

## State

- The records a writer run leaves, and the tables holding them: [structured memory](records.md#memory-tables).
- Writer settings belong to the chat's memory preset's `settings.structured`, which copies, exports, and imports with
  the preset. `loadJobScope` applies `chatHypaV3Preset` to the scope's `db`. The cost preview and chapter eligibility
  read the stored preset through `readWriterSettings` without a job scope.
- Writer requests apply the chat's preset `writerTemperature` in the request database's hundredths-of-a-unit scale.
- A chat's `structuredMemoryLanguage` wins over its owner's, and the owner's over the preset's `language`, where `""`
  follows `db.language`. A chat's `structuredMemoryHighlight` wins over the preset's `highlightMode`.
- `structuredMemoryInstructions` belongs to the chat owner. `structuredMemoryInstructionsOverride` supplies the bounded
  value to the analysis, patch, and compaction calls. The Settings tab displays the whole stored value.
- `eventsPerGroup` sets both the Timeline's display grouping and the chapter unit target. The detached writer reads
  `chapterAuto` from its start scope. See [threads](threads.md#state) for the preset's `threadReminderTurns` display
  setting.
- `omitUserMessages` and `keyLineGuidance` affect future recordings. Existing events keep their sources and key lines
  until rewritten. Turning off `omitUserMessages` does not reopen recorded windows. HypaV3 uses its own
  `doNotSummarizeUserMessage` setting.
- See `normalizeStructuredMemorySettings` for defaults, `confirmedWindows` for the `cadenceTokens` and `cadenceRatio`
  thresholds, and `MemorySettings.svelte` for the mode-specific inputs. See [read settings](read.md#state) for lane
  targets and shares stored beside the writer settings.

## Coupling

- The writer is a task kind of the [memory task service](../memory.md#background-memory-task): queue, retention, leases,
  and ends are shared, and the service's doc comment holds both kinds' rules. A cadence change moves
  `memorySettingsFingerprint`, so a queued writer input ends `skipped` (`staleInput`).
- The tab's fence (`src/ts/process/memoryTasks.svelte.ts`) applies to both kinds; `parseEntry` keeps a status's `kind`.
- The overrides are `keep` in `CHECKPOINT_CHAT_FIELDS`: a settings choice stays with the current chat when a checkpoint
  loads. Upstream has none of this: `METATRON_CHAT_FIELDS` and `METATRON_CHARACTER_FIELDS` strip the overrides, and
  `upstreamHypaV3Presets` leaves `structured` out.
- `memoryRecord` is a [generation](../server-generation.md) `command` job; `recordJob.ts` shares the runner's job
  helpers (`createJobMemoryHost`, `jobMemoryTaskBase`).
- The same preset's local HypaV3 summarizer setting can refuse a Structured Memory start (`summarizesLocally` in
  `admitRecord` and `startChecks`). The writer's requests use the `memory` kind and share the
  [response checks](../llm-requests.md#response-checks), including `minResponseLengthMemory` and retries.
- [Lane settings](read.md#coupling) couple `readBudget` to the budget display in `MemorySettings.svelte` through
  `resolveHypaV3Budget` and `resolveLaneTargets`.
- `analysis.ts` and `patches.ts` share `answerJson`, `readList`, and `readConfidence`.

## Invariants

- Read settings through `normalizeStructuredMemorySettings` so each invalid field falls back independently.
- The writer and the fingerprint read overrides only through `structuredMemoryLanguageOverride`,
  `structuredMemoryHighlightOverride`, and `structuredMemoryInstructionsOverride`, which treat a bad stored value as
  unset. Normalization leaves the persisted overrides in place so a server-only deletion cannot invalidate the tab's
  merge base.
- `memorySettingsFingerprint` adds Structured Memory's settings and overrides only when the chat resolves to that
  algorithm. Changing a different preset or a stored mode that resolves to the same algorithm keeps a queued task
  current. See `structuredMemoryFingerprint` in `server/src/jobs/jobScope.ts` for display and post-record exclusions.
- Keep the writer's `recordedMessages` separate from prompt coverage. All readable event statuses prevent duplicate
  automatic recording, even a retracted event or an outdated greeting citation. Use `storedMemorySources` to read stored
  citations; native rows can contain malformed members alongside usable anchors.
- `confirmedBefore` is captured in the job's step. An automatic task never derives its ceiling from the chat as it
  stands later: an output trigger's `v2Impersonate` can append a user message after the reply, and that must not confirm
  the reply. A manual task does derive it, because the person's start is the confirmation; the writer's `input` keeps
  the captured value either way, and `commit` checks under the ceiling the windows used.
- `commitWindow` checks the window against the stored chat because `chatSourceGeneration` does not track edits, message
  removal, disabled flags or continues. `windowStillConfirmed` checks hashes under the captured ceiling and allows a
  moved source index.
- On chat trash, deletion, whole-chat replacement or owner deletion, `onChatInvalidated` sends the new source generation
  to `MemoryTasks.invalidate`. Older detached work ends `cancelled` with `sourceChanged`, and older retained input and
  waiting manual starts are discarded. Restoring from trash requires a fresh input.
- `terminalRevision` and `lastCommittedRevision` stay chat revisions on both task kinds, because the tab's fence
  compares chat revisions. A memory revision never goes into a status.
- A HypaV3 input and status carry no `kind` key, so its frames stay byte-identical. `MemoryTaskInput` is HypaV3's shape.

## Recipes

- A new writer setting: update `StructuredMemorySettings`, `normalizeStructuredMemorySettings`, and the fresh-boot
  fixture `src/ts/storage/tests/fixtures/boot/boot-snapshot.json`. Check `structuredMemoryFingerprint` if the setting
  changes request input, admission, or planning. See [the read guide's settings recipe](read.md#recipes) for a control.
- A writer prompt change: edit the appropriate frame or slot in `prompts.ts`; check `parseCustomFrame` and
  [Prompt fine-tuning](read.md#prompt-fine-tuning) when changing a slot. Keep answer admission aligned with
  `parseAnalysis`, `parsePatches`, `readCompaction`, or `readChapter`.

## Tests

- The server settings and storage checks are in `normalizeCollections.test.ts`, `memoryTaskHost.test.ts` (real job
  scope), `upstreamExport.test.ts`, `memoryStore.test.ts`, and `restoreStage.test.ts`.
- The tests beside `window.ts` use a fake tokenizer. `prompts.test.ts` parses with the real CBS evaluator;
  `chapters.test.ts` uses a scripted host and a real store. Analysis, pages, patches, and compaction have focused tests
  beside their implementations.
- `server/src/tests/memoryTasks.test.ts` covers the writer lifecycle. It uses an injected `structuredWriter` to control
  window outcomes and the real writer with a scripted provider to check stored results. `memoryJobs.test.ts` uses
  `createFakeMemoryTasks` for the hand-off and a real stack for command jobs. `assemble.test.ts` covers send selection
  and the gap.
- `structuredMemoryRoutes.test.ts` checks chapter command admission and `/chapters/cost`. Client task frames and wording
  are covered by `src/ts/process/memoryTasks.test.ts` and `ContextMeter.svelte.test.ts`.
- Focused server command:
  `pnpm --silent test:agent server/src/prompt/memory/structured/ normalizeCollections memoryTaskHost upstreamExport memoryStore restoreStage server/src/tests/memoryTasks.test.ts memoryJobs assemble structuredMemoryRoutes`.
- Focused tab command: `pnpm --silent test:agent src/ts/process/memoryTasks.test.ts ContextMeter.svelte.test.ts`. The
  writer has no dedicated `slow` or `e2e` cases.

## Known Hazards

### Limitations

- A retried window replays its snapshot only with unchanged message grouping: cadence regrouping a failed manual partial
  window rebuilds its prompt. Replay resends the original context. Decision: Structured Memory D3, archive.
- An automatic chapter's failure is silent: the task's status never names it, and the next recording tries again. Only
  the detached writer task makes one; a record-now press that runs in its job, a send that records inside its job, a
  rebuild, and a task that ends early or `windowsLeft` make none. Decision: Timeline Chapter Synopses C12.
- An interrupted run never counts toward the pause, so a model that only ever overruns the task deadline does not pause
  recording. Decision: Structured Memory D3, archive.
- `due` is captured before the reply, so an edit alone cannot make that send hand off a writer. A hand-off already due
  or satisfying a waiting manual start plans from fresh stored messages and can take the new repair mark. Decision:
  Structured Memory slice 5b, archive.
- A reused analysis lists no parser warnings, because a run does not store them, and its scene fields were cut against
  the scene of the first try. Decision: Structured Memory Writer Cost D2 (owner, 2026-11-30).
- A reused analysis is trusted as stored: run rows are not checked for its shape. A failed run whose `analysis` was
  changed outside the writer records what it says, or ends its retry with the task's error and no write past the opening
  row when a field the writer reads is missing. That row stays `pending`; the next admitted start closes it
  `interrupted` and asks the model again. Decision: Structured Memory Writer Cost D1 (owner, 2026-11-30).
- A failed patch call ends the run and the window stays open, because one page refresh must not close a window; only its
  analysis is reused. An interrupted retry asks for the analysis again. Decision: Structured Memory D3, archive, and
  Structured Memory Writer Cost D1 (owner, 2026-11-30).
- A page locked or changed in a way a patch cannot apply is refused whole, so one bad patch delays that page's other
  changes to a later window, a `delta` that does not match its section included. Decision: Structured Memory D3,
  archive, and Structured Memory Writer Cost D16 (owner, 2026-11-30).
- A section whose text is retained by an identical upsert, disputed join, or compaction keeps only the newest
  `sectionEvidence`; an older dropped event can still support it while the section reads `unsupported`. Decision:
  Structured Memory slice 4a, archive.
- A section whose `userCorrected` stands is never compacted. A disputed join keeps its standing and newest values; past
  `sectionTooLong` only that patch is refused. The person trims it. A section a failed or discarded compaction left long
  waits for its next change. Decision: Structured Memory D13, archive.
- `takenBack` is advice: code compares a patch with it nowhere, so a model can write the text again. Only a scene field
  is held. Decision: Structured Memory slice 7b, archive.
- Budgets are per section in characters, so they do not keep the required lane under `requiredCap`. Compaction runs
  before the commit, so a deadline during one costs the run its analysis and patch calls, and a person pressing record
  now waits for it. `compactionFailed` holds no provider text. Decision: Structured Memory D13, archive.
- An abort or unexpected non-`MemoryHostFailure` throw before the closing write can leave a job's run `pending` with no
  failed receipt; the next start closes it `interrupted`. A `MemoryHostFailure` attempts a failed-row write. Without a
  service the job publishes no task status. Decision: Structured Memory slice 2d, archive.
- A tab loaded before a structured memory setting existed drops that field on its next edit of any structured memory
  setting, because `setStructured` stores what the tab's normalizer keeps; the field reads as its default from then on.
  This holds for every setting here, needs an edit in the stale tab, a reload avoids it, and no record is touched.
  Decision: Structured Memory Recent Timeline D13 (owner, 2026-11-11).
- Under `omitUserMessages` a user message's source keeps an ordinary anchor, so editing that message still marks its
  event for a re-record and the event reads stale on a send before it. The re-record is a full window, with a patch call
  when there are targets, for a result that read none of the edited text, and on an adopted event it replaces the
  summary with a writer event. Avoiding it needs a source that says its text was not read, a new hash version. Decision:
  Structured Memory Reply-Only Recording D14 (2026-11-13).
- `omitUserMessages` filters only what the code supplies. CBS in the preset's own instructions or custom frame is parsed
  over the whole chat in every writer call, so a transcript function (`userhistory`, `history`, `lastmessage`,
  `previouschatlog`) or text that calls one (`persona`, `call::`, and the like) still brings user messages in, past any
  quote check. So do the owner's `request` trigger and a plugin's `beforeRequest` hook on a job's writer request.
  Decision: Structured Memory Reply-Only Recording D18 (owner, 2026-11-13).
- A repair never carries an edit into later state; a rebuild from that point does. A later event with every cited
  message deleted no longer counts. Decision: Implementation Audit Fixes Q3.
- The writer reads the greeting with its CBS expanded but without the `editprocess` scripts, so a script that rewrites
  the greeting's display text, or a CBS value that changes per send, can make what the writer read differ from what a
  send showed; the citation stays settled because it hashes the stored text. A greeting whose CBS changes between a
  failed run and its retry rebuilds the prompt instead of replaying it, except in a greeting-only window when the saved
  greeting only continues the new one. Decision: Structured Memory Greeting Source D6 (owner, 2026-11-14).

### Gotchas

- Stored prompts cost bytes until [the prune](#a-writer-run). `inputTokens` counts each logical call before the host's
  retries, and `maxResponse` can leave an answer with truncated JSON that fails admission.
- `MEMORY_SECTION_BUDGETS` are starting values with no setting.
- The default stored `laneTargets` total the default `memoryBudgetTokens`. `requiredCap` limits the required lane
  separately.
- A character's language override and its writer instructions do not travel in a card: the card exporters use explicit
  field lists.
- `readMemoryRecords` and `readRecordedMessages` read every stored event body individually. `historicalWindow` scans
  event bodies per window until it finds later evidence. `buildPrompt` reads each unresolved thread body before applying
  the prompt cap.
