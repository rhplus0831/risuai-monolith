# Structured Memory Writer: Windows, Tasks, Runs, Admission

## Scope

- Owns the `structuredMemory` writer: its settings and their overrides, the windows it records, its task kind in the
  memory task service, a writer run, the analysis prompt and answer admission, record now with the `memoryRecord` job,
  and Timeline synopses with the `memoryChapters` job. See [page updates](page-updates.md) for patch prompts, deltas,
  compaction and flushing.
- Enter through `structuredMemoryStep` for a send, `runMemoryRecord` for a press, `createMemoryTasks` for a background
  writer, or `runMemoryChapters` for chapters. The [memory guide](../memory.md#selection-in-assembleprompt) owns chat
  enablement and algorithm selection. The [area index](README.md) routes record storage, read selection, repairs and
  rebuild.

## Files

- `shared/structuredMemory.ts`: writer settings and pure rules; `StructuredMemorySettings`,
  `normalizeStructuredMemorySettings`, `STRUCTURED_MEMORY_CADENCES`, `STRUCTURED_MEMORY_HIGHLIGHT_MODES`,
  `STRUCTURED_MEMORY_HIGHLIGHT_KINDS`, `structuredMemoryLanguageOverride`, `structuredMemoryHighlightOverride`,
  `structuredMemoryInstructionsOverride`, `structuredMemoryWriterLanguage`, `writerPaused`, `memoryWriterReads`.
- `shared/memory.ts`: preset settings shape; `HypaV3Settings.structured`.
- `shared/hypaV3Presets.ts`: preset defaults; `createHypaV3Preset`.
- `src/lib/Setting/Pages/MemorySettings.svelte` edits presets through `setStructured` and lists `connectionStages`.
- `server/src/jobs/jobScope.ts`: task settings digest and model resolution; `memorySettingsFingerprint`,
  `structuredMemoryFingerprint`, `resolveScopeMemoryModel`, `structuredMemoryStagesUsePlugin`.
- `server/src/prompt/memory/host.ts`: `MemoryHost.request`. `createJobMemoryHost` in `server/src/prompt/runner.ts` and
  `createMemoryTaskHost` in `server/src/prompt/memory/memoryTaskHost.ts` resolve its stage override.
- `server/src/prompt/memory/structured/window.ts`: confirmed writer windows; `confirmedWindows`, `WriterWindow`,
  `WriterCeiling`, `writerCeiling`, `writerCadence`, `RecordedSources`, `recordedMessages`, `readRecordedMessages`,
  `writerGreeting`, `greetingRerecordCeiling`, `historicalWindow`, `readRerecordEvents`, `confirmedThrough`,
  `windowStillConfirmed`, `windowOf`.
- `server/src/prompt/memory/structured/prompts.ts`: prompt frames and safe slot filling; `analysisSlots`,
  `assembleAnalysisPrompt`, `chapterSlots`, `assembleChapterPrompt`, `parseCustomFrame`, `defaultPrompts`,
  `sceneTakenBackLines`; see [page updates](page-updates.md#files) for the patch and compaction frames.
- `server/src/prompt/memory/structured/quoteTags.ts`: tags on the text the `messages` slot shows; `quoteTags`,
  `shownText`, `QUOTE_TAG_MARK`.
- `server/src/prompt/memory/structured/analysis.ts`: answer parsing and evidence admission; `parseAnalysis`,
  `admitAnalysis`.
- `server/src/prompt/memory/structured/pages.ts`: writer page planning and changes; `castSlice`, `planPages`,
  `aliasSeeds`, `windowSpeaker`, `newScenePage`, `changeSection`, `rewriteScene`, `sectionVectorText`,
  `changedSectionTexts`.
- `server/src/prompt/memory/structured/writer.ts`: run lifecycle and guarded writes; `createStructuredWriter`,
  `openRun`, `replayedInput`, `commitWindow`, `writerRequestDb`, `writerHostDeps`, `writerSettings`, `writerLanguage`,
  `adoptionHold`, `chatAdoptionHold`, re-exported `writerPaused`.
- `server/src/prompt/memory/structured/usage.ts`: per-slot token counts, model display names, and run label snapshots.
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
tasks and rebuilds recheck the stored algorithm with `requireStructured`, as the
[memory guide](../memory.md#background-memory-task) describes.

An input job with a service, a ceiling, and a source-generation-bound chat snapshot builds a hand-off even when no
window is due. After the send's final writes, `handOffMemory` checks freshness and hands off only when due or a manual
start is waiting. Tab-bound requests reach the detached service's start checks, which skip `pluginModel` or
`requestTrigger`. The assembler's `structuredMemoryStep` comment owns the separate [gap question](#the-gap-run).

A [held chat](lifecycle.md#the-adoption-choice) gets neither a gap question nor hand-off, keeping the manual start until
after the choice. Send notices and `writerNotice` receipts are described in [read](read.md#receipts).

`createMemoryTasks` owns start checks, status and continuation. `structuredWork` plans one extra window to detect work
beyond `maxWriterWindows`, runs up to the cap, and stops at the first window that fails to record. The service comment
defines progress and terminal reasons. When every window records, unmarked events that `unmarkedRepairGaps`
(`reconcile.ts`) reads stale after a rewrite, reroll or removal end the task `done` with reason `repairGap`. One reason
is published: `warmingFailed` wins over `repairGap`, which wins over `windowsLeft` and the chapter step's
`usageLogFailed`. Those two carry `count`, which the status line renders through `language.memoryTasks.countedReasons`
in place of the server's English `error`.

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

Analysis uses the connection captured by `loadJobScope`. Patch, compaction, chapter and
[thread review](threads.md#review) pass their preset's `stageProfiles` id to `MemoryHost.request`. Both hosts use that
id, then the chat's captured id when it is empty, then the model preset's memory slot when both are empty. HypaV3 passes
no stage override. The [named-profile refusal](../llm-requests.md#flows) stops retries and fallback. A patch fails the
run `patchFailed`, a compaction warns `compactionFailed`, a chapter step counts a failure and a review ends with the
request error. The test run uses the same writer and stage routing. See [run fields](records.md#run-fields) for the
Log's model names.

The default analysis and patch prompts lead with a cacheable system block: analysis puts the preset's `instructions`
(CBS, possibly slots) in a second system message, and patch splits its selected rules after the `(was: ...)` rule
(`PATCH_STABLE_END`). The leading block keeps the rules before it, which vary only with the kinds of pages, locks and
hidden sections in the call; the section-marker rules (disputed, userCorrected, maxChars, delta, takenBack), the owner's
instructions and the language line follow in a second system message. The parts join back to the former single message
unchanged, and the `rules` slot of a custom frame keeps the full text. The analysis call and both patch paths (the run's
own patch and `flushPendingPatches`) mark that block `cachePoint` on the request copy only (`writerRequestMessages`),
when the stage's resolved model is a listed built-in Anthropic model and `host.tokenize` puts the block at or above that
model's minimum cacheable length. Stored and replayed input, usage counts, custom frames and compaction carry no marker.

Detached callers apply `writerHostDeps`; `recordInJob` and `recordGapInJob` apply `writerRequestDb` to the job request.
See that function for the writer's temperature and JSON schema policy. Detached starts check the base model and
applicable stage models before the work. `startChecks` checks patch and compaction for Structured Memory, including
rebuilds. The same pair covers test runs via `jobMemoryBlockingReason`; the chapter step checks chapter separately and
the chapter and review commands each check the base model and their own stage.

The `writer.ts` header's Snapshot, Replay and Dry run bullets own the `pending` row with its exact input, analysis
reuse, resending and the opening margin. The in-memory run keeps the input and analysis so a later failure can retry
again.

Analysis admission uses fresh records and supplies the event for [page updates](page-updates.md#deferring-page-updates).
`createStructuredWriter` owns closing retries, including stable page IDs and re-admission without another model call. A
recorded commit warms the same event and section texts retrieval embeds for [enabled lanes](read.md#the-read-path).
Rebuild and backfill windows warm only the event, not section texts. Warming that overlaps a retrieval or the detached
warmer on the same texts joins their in-flight provider call ([embedding flights](../memory.md#embedding-flights)).

A settling write passes `pruneRunPrompts` from `commitWindow` to the store. `keptPromptRunIds` in
`server/src/data/memoryStore.ts` retains `input` and `patchInput` on pending writer runs and the newest failed or
skipped writer run. Auxiliary results do not affect replay selection, pending cleanup, pause/failure state, or the test
window. Opening a new run does not prune. The same policy applies to [rebuild staging and swap](rebuild.md#the-swap),
while the [test run](read.md#the-test-run) captures the unpruned change set without writing it.

### Run accounting

`openRun` sets `startedAt` and `trigger` on the pending writer row. Ordinary starts record `auto` or `manual`, repairs
use `rerecord`, and in-job gaps use `gap`. Staged windows use their rebuild mode.

Analysis, patch, and compaction record calls, tokens, elapsed time, outcome, and model by stage. The resolved model
supplies the id until the host reports one. Run tokens sum the stages, including compaction batches and single-section
fallbacks. Reused analysis and deferred patch stages carry zero calls and tokens. Resending saved analysis input reuses
its slot breakdown when present.

`usage.ts` uses the chat's tokenizer for logical request input and response output. Local counts include each inserted
slot occurrence. `system` holds the remaining input, including instructions. The Google remote tokenizer apportions the
existing input count by UTF-8 bytes, marks it estimated, and makes no slot-specific calls. The Log excludes transport
retries and detached prompt tests. Settled writer rows can snapshot up to 32 referenced page and thread titles in
`labels`.

Windowless [flushes](page-updates.md#flushing-without-a-window), chapters, and [thread review](threads.md#review) use
the same usage fields. Auxiliary runs stay outside the writer's retry and pause logic.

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

`RULES` asks for the last date explicitly stated in the window. `readStoryTime` checks its format and calendar value;
the date has no quote check. `RELATIVE_DAY_WORDING` and [compaction rules](page-updates.md#compaction) preserve dates. A
replay uses its saved instructions. `admitAnalysis` preserves the standing time text when folding a repeat and replaces
the date when the new one is valid.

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

### Quote evidence

`quoteTags` supplies the [analysis messages slot](read.md#prompt-fine-tuning). It marks quoted speech with `[qN]` and
other lines or sentences with `[sN]`. The scanner owns the quote delimiters and punctuation boundaries. Trimmed segments
need at least 4 speech or 6 other characters, up to `keyLineChars`, present in `memorySourceText` and free of `[Image]`.
Speech values omit the quotation marks. The two counters start at the expanded greeting and continue through the
window's readable messages. The three context messages are untagged.

`parseAnalysis` resolves known `@qN` and `@sN` references to source text. A quote can use `@kN`, which indexes the
answer's raw key-line array, including entries later dropped or past the cap. An unknown reference stays as written and
needs a verbatim match. `admitAnalysis` checks a copy as written, then checks again with tag marks stripped. It stores
the text that verifies, or lists `quoteNotFound` on the receipt. Blank text fails either check.

`openRun` builds the tag map once after greeting expansion for prompt construction and parsing replay answers.
`replayedInput` compares window anchors, fingerprint, prompt mode, scene takebacks and the current tagged greeting entry
through the next shown message's label, when present. An older untagged input can still replay; a now-tagged greeting
whose entry differs forces a fresh prompt.

### The chapter call

`memoryChapters` uses record admission and the detached writer host. A Plugin memory or chapter model, a `request`
trigger, or a queued or running memory task refuses the command. A Plugin chapter model skips a task's chapter step.
`assembleChapterPrompt` supplies the code-owned frame; `readChapter` admits its title and synopsis. The call reads the
captured scope's language and preset instructions.

- `chapterUnits` reads the current preset's group size and shares its [eligible units](records.md#state) with the cost
  route. It uses [the store's claims](records.md#chapter-writes), including event IDs in malformed stored chapters.
- `makeChapters` leaves stale chapters for a remake or removal and tries each unit once per batch (`limit` 1 to 20). It
  replans when the chat or chapter revision or the group size changes, and reports `made`, `failed` and `left`.
  `remakeChapter` works from a named chapter's surviving placed members and reports `replaced`, `removed` or `kept`.
  Both return results through the command's `done.result`.
- The command takes no writer lease. The job guard and fresh check of ordered event IDs and marks run synchronously with
  the [chapter write](records.md#chapter-writes). A thrown host failure, or any guard refusal other than the chat
  conflict (409), ends the command and keeps earlier writes. A 409 after at least one chapter ends the batch with its
  progress as the result. Commands use trigger `manual`. The detached follow-up uses `auto`.
- Each attempt tries to append a settled `chapter` run with stage usage, event count, title when available, and a remake
  mark when applicable. A failed append keeps the chapter outcome and is counted: the command's result carries
  `usageLogFailures` and `warning`, which `memoryChaptersResultView` in `src/ts/process/structuredMemory.svelte.ts`
  alerts once, and a detached task ends `done` with reason `usageLogFailed`.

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
- In Memory settings, the four stage connection selects list model profiles, with the chat's memory connection as the
  empty choice. A deleted id stays selected and labelled as deleted. The normalizer accepts a string within `idChars`
  for each `stageProfiles` field and defaults invalid ids to `""` independently.
- The advanced writer settings expose `patchBatchEvents` (integer 1–10, default 3) and `patchFlushImportant` (boolean,
  default true). See [deferring page updates](page-updates.md#deferring-page-updates) for their effects.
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
- [Page updates](page-updates.md) share the writer's prompt helpers and closing write. Follow that guide when editing
  the patch or compaction stage.

## Invariants

- Read settings through `normalizeStructuredMemorySettings` so each invalid field falls back independently.
- The writer and the fingerprint read overrides only through `structuredMemoryLanguageOverride`,
  `structuredMemoryHighlightOverride`, and `structuredMemoryInstructionsOverride`, which treat a bad stored value as
  unset. Normalization leaves the persisted overrides in place so a server-only deletion cannot invalidate the tab's
  merge base.
- `memorySettingsFingerprint` adds Structured Memory's settings and overrides only when the chat resolves to that
  algorithm. Changing a different preset or a stored mode that resolves to the same algorithm keeps a queued task
  current. `structuredMemoryFingerprint` excludes both batching controls and the stage id map. It adds the resolved
  model projections for named patch and compaction profiles only, preserving the digest with both unset. Chapter and
  review connections are post-record settings. The source comment owns the other exclusions.
- A recorded window settles in one closing memory write. It commits its event first, then events a flush
  [settled](page-updates.md#settling-a-batch), along with threads, pages, the recorded run and held-candidate changes.
  That order lets `retireRerecorded` find the replacement. The opening pending-row write and the later message receipt
  copy are separate.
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
- `onChatInvalidated` (`server/src/data/resourceStore.ts` lists its writes) feeds `MemoryTasks.invalidate`, which ends
  older writer work `cancelled` (`sourceChanged`) as the [memory guide](../memory.md#background-memory-task) describes.
- `terminalRevision` and `lastCommittedRevision` stay chat revisions on both task kinds, because the tab's fence
  compares chat revisions. A memory revision never goes into a status.
- A HypaV3 input and status carry no `kind` key, so its frames stay byte-identical. `MemoryTaskInput` is HypaV3's shape.

## Recipes

- A new writer setting: update `StructuredMemorySettings`, `normalizeStructuredMemorySettings`, and the fresh-boot
  fixture `src/ts/storage/tests/fixtures/boot/boot-snapshot.json`. Check `structuredMemoryFingerprint` if the setting
  changes request input, admission, or planning. See [the read guide's settings recipe](read.md#recipes) for a control.
- A writer prompt change: edit the appropriate frame or slot in `prompts.ts`; check `parseCustomFrame` and
  [Prompt fine-tuning](read.md#prompt-fine-tuning) when changing a slot. Keep answer admission aligned with
  `parseAnalysis` or `readChapter`. See the [page updates recipe](page-updates.md#recipes) for patch and compaction
  prompts.

## Tests

- The server settings and storage checks are in `normalizeCollections.test.ts`, `memoryTaskHost.test.ts` (real job
  scope), `upstreamExport.test.ts`, `memoryStore.test.ts`, and `restoreStage.test.ts`.
- The tests beside `window.ts` use a fake tokenizer. `prompts.test.ts` parses with the real CBS evaluator;
  `chapters.test.ts` uses a scripted host and a real store. Analysis, quotes and pages have focused tests beside their
  implementations. See [page updates tests](page-updates.md#tests) for patches and compaction.
- `server/src/tests/memoryTasks*.test.ts` covers the writer lifecycle. It uses an injected `structuredWriter` to control
  window outcomes and the real writer with a scripted provider to check stored results. `memoryJobs*.test.ts` uses
  `createFakeMemoryTasks` for the hand-off and a real stack for command jobs. `assemble*.test.ts` covers send selection
  and the gap.
- `structuredMemoryRoutes*.test.ts` checks chapter command admission and `/chapters/cost`. Client task frames and
  wording are covered by `src/ts/process/memoryTasks.test.ts` and `ContextMeter.memory.svelte.test.ts`.
- Focused server command:
  `pnpm --silent test:agent server/src/prompt/memory/structured/ normalizeCollections memoryTaskHost upstreamExport memoryStore restoreStage server/src/tests/memoryTasks*.test.ts memoryJobs assemble structuredMemoryRoutes`.
- Focused tab command: `pnpm --silent test:agent src/ts/process/memoryTasks.test.ts ContextMeter.memory.svelte.test.ts`.
  The writer has no dedicated `slow` or `e2e` cases.

## Known Hazards

### Limitations

- A retried window replays its snapshot only with unchanged message grouping: cadence regrouping a failed manual partial
  window rebuilds its prompt. A retry that sends the saved input resends the original context. Decision: Structured
  Memory D3, archive.
- An automatic chapter's failure appears in the Log. The task status reports the recording's outcome, or
  `usageLogFailed` when a chapter run could not be logged, and the next recording can try the chapter again. Only the
  detached writer task makes automatic chapters, after its last window has recorded.
- An interrupted run never counts toward the pause, so a model that only ever overruns the task deadline does not pause
  recording. Decision: Structured Memory D3, archive.
- `due` is captured before the reply, so an edit alone cannot make that send hand off a writer. A hand-off already due
  or satisfying a waiting manual start plans from fresh stored messages and can take the new repair mark. Decision:
  Structured Memory slice 5b, archive.
- A reused analysis is trusted as stored, scene field cuts included: run rows are not checked for its shape. A failed
  run whose `analysis` was changed outside the writer records what it says, or ends its retry with the task's error and
  no write past the opening row when a field the writer reads is missing. That row stays `pending`; the next admitted
  start closes it `interrupted` and asks the model again. Decision: Structured Memory Writer Cost D1 (owner, 2026-11-30)
  and D2.
- The refusal text omits the deleted stage connection's id. The settings picker shows it. Decision: Structured Memory
  Writer Cost D19 (owner, 2026-11-30).
- A deleted compaction or chapter connection leaves the window recorded. Compaction warns and the chapter step counts a
  failure. Decision: Structured Memory Writer Cost D19 (owner, 2026-11-30).
- An abort or unexpected non-`MemoryHostFailure` throw before the closing write can leave a job's run `pending` with no
  failed receipt; the next start closes it `interrupted`. A `MemoryHostFailure` attempts a failed-row write. Without a
  service the job publishes no task status. Decision: Structured Memory slice 2d, archive.
- A tab loaded before a structured memory setting existed drops that field on its next edit of any structured memory
  setting, because `setStructured` stores what the tab's normalizer keeps; the field reads as its default from then on.
  This holds for every setting here, stage connections and batching included; a reload avoids it, and no record is
  touched. Decision: Structured Memory Recent Timeline D13 (owner, 2026-11-11). Decision: Structured Memory Writer Cost
  D25.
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
  failed run and its retry rebuilds the prompt, subject to the greeting-only exception below. Decision: Structured
  Memory Greeting Source D6 (owner, 2026-11-14).
- A greeting-only window can replay when its saved tagged greeting entry starts with the new one. If it resends the
  saved input, a reference can read as `quoteNotFound` or resolve to a shortened sentence. Decision: Structured Memory
  Writer Cost D10 (owner, 2026-11-30).
- A verbatim quote field containing only text like `@k1` is read as a key-line reference. Decision: Structured Memory
  Writer Cost D8.
- A copy containing a literal source mark such as `[q1] ` and another inserted mark can fail both quote checks. Removing
  the inserted mark also removes the literal one. Decision: Structured Memory Writer Cost D9.
- Writer cache markers reach only the built-in Anthropic models in `WRITER_CACHE_FLOORS`. Custom, OpenRouter and Bedrock
  routes, Anthropic models missing from that map and unresolved stages get none. The floor check uses the main model's
  tokenizer, so it is an estimate; provider usage shows whether caching happened. Decision: Runtime Seam Remediation
  plan D5 and audit A10, 2026-12-03.
- A patch block below the floor (a call with only non-character pages, about 500 tokens) stays unmarked, and the patch
  block changes when the rows' locked, `notShown` or `reason` rules change. Decision: Runtime Seam Remediation plan D5.

### Gotchas

- Stored prompts cost bytes until [the prune](#a-writer-run). `inputTokens` counts each logical call before the host's
  retries, and `maxResponse` can leave an answer with truncated JSON that fails admission.
- The default stored `laneTargets` total the default `memoryBudgetTokens`. `requiredCap` limits the required lane
  separately.
- A character's language override and its writer instructions do not travel in a card: the card exporters use explicit
  field lists.
- `readRecordedMessages` reads every stored event body individually. `historicalWindow` scans event bodies per window
  until it finds later evidence. `buildPrompt` reads each unresolved thread body before applying the prompt cap.
