# Structured Memory Writer: Windows, Tasks, Runs, Admission

## Scope

- Owns `structuredMemory` settings and overrides, writer windows, tasks and runs, analysis prompts and admission,
  `memoryRecord` (record now), and `memoryChapters` (Timeline synopses). See [page updates](page-updates.md) for patch
  prompts, deltas, compaction and flushing.
- Enter through `structuredMemoryStep` on send, `runMemoryRecord` on press, `createMemoryTasks` in the background, or
  `runMemoryChapters` for chapters. See [memory](../memory.md#selection-in-assembleprompt) for enablement and algorithm
  selection, and the [area index](README.md) for storage, selection, repairs and rebuild.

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
  `WriterCeiling`, `writerCeiling`, `writerCadence`, `RecordedSources`, `recordedMessages`, `readWriterSources`,
  `writerGreeting`, `greetingRerecordCeiling`, `historicalWindow`, `confirmedThrough`, `windowStillConfirmed`,
  `windowOf`.
- `server/src/prompt/memory/structured/prompts.ts`: prompt frames and safe slot filling; `analysisSlots`,
  `assembleAnalysisPrompt`, `chapterSlots`, `assembleChapterPrompt`, `parseCustomFrame`, `defaultPrompts`,
  `sceneTakenBackLines`; see [page updates](page-updates.md#files) for the patch and compaction frames.
- `server/src/prompt/memory/structured/quoteTags.ts`: tags on the text the `messages` slot shows; `quoteTags`,
  `shownText`, `QUOTE_TAG_MARK`.
- `server/src/prompt/memory/structured/analysis.ts`: answer parsing and evidence admission; `parseAnalysis`,
  `admitAnalysis`.
- `server/src/prompt/memory/structured/pages.ts`: writer page planning and changes; `castSlice`, `planPages`,
  `aliasSeeds`, `newScenePage`, `changeSection`, `rewriteScene`, `sectionVectorText`, `changedSectionTexts`.
- `server/src/prompt/memory/structured/facts.ts`: extracted `MemoryFact` lifecycle; `applyEventFacts`, `promptFacts`,
  `factVectorText`, `flagUnsupportedFacts`, `remapFactsOnMerge`.
- `server/src/prompt/memory/structured/writer.ts`: run lifecycle and guarded writes; `createStructuredWriter`,
  `openRun`, `replayedInput`, `commitWindow`, `writerRequestDb`, `writerHostDeps`, `writerSettings`, `writerLanguage`,
  `allowsAdoption`, `adoptionHold`, `chatAdoptionHold`, `commitAdoptionHold`, re-exported `writerPaused`.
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

`confirmedWindows` plans from stored messages and events. The next send rediscovers open windows after a restart loses
the queue. See `window.ts` for confirmation, turns, cadence, screening and manual partial windows.

`readWriterSources` collects recorded citations and repair marks together. `store.memory.forEachEvent` visits each live
event once in storage order. Only marked, unretracted events keep their full bodies for planning. A mark survives
unreadable citation fields, and readable citations still count after retraction.

A press plans eligible repairs first. See `automaticRerecords` for narrower detached selection and
[reconciliation and repairs](lifecycle.md#reconciliation-and-repairs) for marks across checkpoints.
[Adopted](lifecycle.md#adopting-hypav3-summaries) sources count as recorded, preventing duplicate recording.

`omitUserMessages` changes shown and tokenized text. All window messages still get anchors for coverage, reconciliation
and re-records. Prompt, cast, quote checks and token cadence share `memoryWriterReads`. Ordinary windows include a
reply. Rebuild and tests can see windows of unread messages only and can sometimes record the greeting
([rebuild planning](rebuild.md#the-plan)).

`window.ts` owns greeting placement, token counts and repair eligibility (`writerGreeting`, `greetingRerecordCeiling`,
`rerecordWindows`). The model reads the greeting even with `omitUserMessages`. Run and event cite it separately, and
`commitWindow` rechecks the stored owner's greeting. With no assistant message only the run gets a receipt. A chat with
`firstMessageDisabled` has no writer greeting: `memoryChatGreeting` returns null, so no window reads or cites it. The
send skips it too ([prompt job execution](../server-generation.md#prompt-job-execution)).

The `messages` slot labels a user message with the persona name and an assistant message with the name of the character
its stored `saying` names in the [job scope](../server-generation.md#runtime-modules), else the chat owner's.

### The writer task

`structuredMemoryStep` [reads](read.md#the-read-path) after
[algorithm selection](../memory.md#selection-in-assembleprompt). `confirmedWindows` at `limit: 1` supplies `due`.
Detached tasks and rebuilds recheck the algorithm with `requireStructured`
([task service](../memory.md#background-memory-task)).

A job with a service, ceiling and source-generation-bound snapshot builds a hand-off even when nothing is due. After
final writes `handOffMemory` checks freshness and hands off for due work or a waiting manual start. Detached start
checks skip tab-bound requests as `pluginModel` or `requestTrigger`. See `structuredMemoryStep` for the
[gap question](#the-gap-run).

A [held chat](lifecycle.md#the-adoption-choice) gets neither a gap question nor hand-off, keeping the manual start until
after the choice. Send notices and `writerNotice` receipts are described in [read](read.md#receipts).

`createMemoryTasks` documents start checks, progress, the `maxWriterWindows` cap, terminal reasons and continuation. If
every window records, `unmarkedRepairGaps` in `reconcile.ts` yields `done` with `repairGap` for unmarked events made
stale by rewrite, reroll or removal. The task publishes one reason. `warmingFailed` outranks `repairGap`, which outranks
`windowsLeft` and the chapter step's `usageLogFailed`. `repairGap` and `usageLogFailed` send `count` for
`language.memoryTasks.countedReasons` in place of the server's English `error`.

With captured `chapterAuto`, a detached task that recorded at least one window and has none left can run one
[chapter step](#the-chapter-call) before `done`. `makeTaskChapter` uses a separate host and stops on task cancellation
or its own deadline. `MEMORY_TASK_LIMITS` sets `chapterStepMs` and `chapterStepMarginMs` for admission. `untilAborted`
bounds even an abort-ignoring provider wait. `pendingCalls` charges abandoned work until settlement. The guard checks
step signal, gate, epoch and source generation before requests and writes. Chapter failure leaves the recording outcome
intact. Task cancellation still applies.

Synchronous `commit(baseRevision, changes)` runs in this order.

1. `memoryTasks` checks the live task, gate, service, epoch and source generation, then rereads the algorithm. It
   refuses stale input as `staleInput` and stops an algorithm mismatch before repair or write.
2. With a closing replacement write, `retireRerecorded` refuses `windowChanged` if the old event is gone, unmarked or
   retracted. Otherwise it retracts it atomically and transfers marks and
   [thread provenance](lifecycle.md#retraction-and-edits) to its replacement.
3. `commitWindow` checks stored chat, `windowStillConfirmed` under the original ceiling, `messagesLocked`,
   [rebuild run](rebuild.md#during-a-run), then adoption hold. Each can refuse `windowChanged`. Locks can precede a
   continue's changed hash. Metadata or algorithm changes can introduce a hold after admission. The greeting is the
   chat's [effective character](../server-generation.md#effective-character)'s, so a window recorded on a chat pinned to
   an older card still commits after the head's greeting changed; a pin whose snapshot is gone refuses the window.
4. The store checks memory revision (`revisionConflict`). After memory commits, `commitWindow` copies receipts to window
   replies. A receipt conflict preserves the memory and run receipt. A landed receipt's chat revision moves the task
   fence, even if a failed run leaves `done` unchanged.

When stored metadata contains unsealed summaries, `commitAdoptionHold` checks live eligibility through
`store.memory.allowsAdoption` without listing records. A decline, live page, event, thread or fact prevents a hold.
Staged commits and page flushes use the same check.

`recordJob` wraps its commit with the same repair swap. A failed re-record leaves the old event and its mark until a
replacement commits. Reconciliation holds no fence; a running writer meets `revisionConflict` or `windowChanged`.

### A writer run

`createStructuredWriter` uses its `memory` for live or [staged](rebuild.md#a-run) reads and writes. See `writer.ts` for
replay, run rows, pause, failure, custom prompts, dry runs and warming, and [backfill](rebuild.md#backfill) for how
historical writes leave current state intact.

Analysis uses `loadJobScope`'s captured connection. Patch, compaction, chapter and [thread review](threads.md#review)
pass preset `stageProfiles` to `MemoryHost.request`. Both hosts take the first nonempty id from the stage and chat, then
use the model preset's memory slot. HypaV3 passes no stage override. A [named-profile refusal](../llm-requests.md#flows)
prevents retry and fallback. Patch fails the run as `patchFailed`, compaction warns `compactionFailed`, chapters count
failure and review returns the request error. The test run shares this writer and routing. See
[run fields](records.md#run-fields) for Log model names.

Default analysis and patch start with a cacheable system block. Analysis puts preset `instructions` (CBS and optional
slots) in a second system message. Patch splits selected rules after `(was: ...)` (`PATCH_STABLE_END`). Its leading
rules vary only by page kinds, locks and hidden sections. Section-marker rules (disputed, userCorrected, maxChars,
delta, takenBack), owner instructions and the language line go in the second message. See `assembleWriterPrompt` for the
split. `writerRequestMessages` marks `cachePoint` on request copies for analysis, in-run patch and `flushPendingPatches`
when the resolved model is a listed built-in Anthropic model and `host.tokenize` meets its cache floor. Custom frames
and compaction carry no marker.

Detached callers use `writerHostDeps`. `recordInJob` and `recordGapInJob` apply `writerRequestDb` for temperature and
JSON schema policy. Detached starts check base and applicable stages up front. `startChecks` checks patch and
compaction, including rebuilds, and tests check the same pair through `jobMemoryBlockingReason`. The chapter step checks
chapter separately. Chapter and review commands each check base and their own stage.

See Snapshot, Replay and Dry run in `writer.ts` for the `pending` row's exact input, reuse, resend and opening margin. A
failed run with parsed analysis stores `analysisFingerprint` for replay if its language and owner instructions still
match those at opening. Changing only the patch or compaction connection or a HypaV3-only preset field keeps that
analysis reusable. The retry builds the patch against fresh records and uses the current connection. Older runs and runs
without parsed analysis require the full `settingsFingerprint` to match. Queued tasks still check the full digest.
Neither digest appears in the Log.

Admission uses fresh records to supply the [page updates](page-updates.md#deferring-page-updates) event. A window
without a patch call reuses those records, pages and admission for its first synchronous closing attempt. After a patch
call, even one returning no patches, or a revision conflict, the writer reads and admits again. A recorded commit warms
retrieval's event and page texts for [enabled lanes](read.md#the-read-path). Only auto pages contribute changed prose,
entries and relationships. They use retrieval's visibility checks. Rebuild and backfill warm only the event. Concurrent
calls from the writer, retrieval or detached warmer for the same texts join one
[provider call](../embeddings.md#embedding-flights).

See `commitWindow` and `keptPromptRunIds` in `server/src/data/memoryStore.ts` for which runs keep `input` and
`patchInput`. [Rebuild staging and swap](rebuild.md#the-swap) share the policy. A [test run](read.md#the-test-run)
captures changes without pruning or writing.

### Run accounting

`openRun` sets `startedAt` and `trigger` on the pending row. Starts use `auto` or `manual`, repairs `rerecord`, gaps
`gap`, and staged windows their rebuild mode.

Analysis, patch and compaction log calls, tokens, duration, outcome and model by stage. The resolved model supplies the
id until the host reports one. Run tokens sum stages, including compaction batches and single-section fallbacks. Reused
analysis and deferred patch cost zero calls and tokens. Saved analysis resends reuse any saved slot breakdown.

`usage.ts` counts logical input and output with the chat's tokenizer. Local counts include each slot occurrence.
`system` counts remaining input, including instructions. Google's remote tokenizer splits the call's input total by
UTF-8 bytes without slot calls and marks the breakdown `estimated`. Log excludes transport retries and detached prompt
tests. Settled writer rows can save up to 32 referenced page and thread titles in `labels`.

Windowless [flushes](page-updates.md#flushing-without-a-window), chapters, and [thread review](threads.md#review) use
the same usage fields. Auxiliary runs stay outside the writer's retry, pause, pending cleanup and test-window logic
(`isWriterRun` in `openRun` and `testRun.ts`).

### Record now

A press uses [the cost preview](rebuild.md#the-cost-preview), then `runServerJob` flushes settings and submits
`memoryRecord`. See `runMemoryRecord` and `recordJob.ts` for target confirmation, admission and leases.
[Generation admission](../server-generation.md#generation-admission) refuses archived groups and trashed chats.

With `deps.memoryTasks` and no `jobMemoryBlockingReason`, the job queues fresh manual input and ends with
`memoryRecord: "queued"`. The detached task runs no plugin hooks. Later hand-off preserves the queued manual flag and
target.

If the service is absent or the reason is `pluginModel` or `requestTrigger`, `recordInJob` takes the writer lease and
uses the job's request service. The job's [plugin hooks](../plugin-sandbox.md#where-plugin-hooks-apply) apply, including
`beforeRequest` replacers. If the service exists, `openJobStatus` publishes writer status through the same tab fence.
The job flushes metadata, publishes success, then releases the lease so a successor cannot publish first.

`pressMemoryRecord` reads `done.result.memoryRecord`. `alertJobError` handles `memoryRecordSkipped`.

### The gap run

An approved gap delays the send to record. The runner supplies writer input only with the task service.
`confirmMemoryGap` can reuse approval across rounds. `JobRunState.memoryGapRecorded` allows one record. `recordGapInJob`
uses the send's exclusive ceiling and job stop control. Its header covers repairs, window failure and restoring reply
request settings. Assembly reselects without asking again, using the updated records and original chat snapshot. An edit
during the run can leave the prompt stale.

### Pages and calls

See `assembleAnalysisPrompt`/`parseCustomFrame` for prompts and [fine-tuning](read.md#prompt-fine-tuning),
`parseAnalysis`/`admitAnalysis` for admission, and `castSlice`/`planPages` for cast and page identity. Planning and
admission precede target selection. `commitPages` groups page, scene and link changes by id. Writer cast and retrieval
share `pageNamedInTexts`, which strips single-line and multiline CBS comments before matching titles or aliases.
`aliasSeeds` supplies lore keys only when creating a page whose title matches a lore comment. Held candidates match
stored titles and aliases of the same type. The analysis cast marks the section or entry supplying the latest state with
`lastState: true` and keeps the longer of its two excerpt limits. Only a state outside the displayed rows gets a
separate `lastState` string. Character `identity` uses `promptIdentitySummaryChars` (600, matching its budget), and
omitted non-empty entries past 12 list labels by slot in `moreEntries`.

`prompts.ts` lists frames with `keyLineGuidance` and `withOwnerInstructions`. The default-prompts endpoint returns
frames with slots. Custom frames get these rules through `{{slot::rules}}`. Slot filling follows ChatML and CBS.

`RULES` asks for the window's last explicit date. `readStoryTime` checks format and calendar value without a quote
check. `RELATIVE_DAY_WORDING` and [compaction rules](page-updates.md#compaction) preserve dates. Replay uses saved
instructions. On repeat, `admitAnalysis` keeps standing time text and replaces the date if the new date is valid.

See `castSlice`, `changeSection`, and `addLinks` for cast relationship summaries, evidence, and page links (skipping
redundant `page.links` writes on characters with structured `relationships`), `promptFacts` / `applyEventFacts` for the
optional `facts` analysis slot and `MemoryFact` upsert/dedup/warming (`factVectorText`), and
[thread visibility](threads.md#prompt-visibility-and-quiet-turns) for `promptThreads` and holds. `planPages` can create
a page with a supplied alias suggesting a same-kind duplicate. `aliasCollision` names both pages for merge. On repeat,
`commitPages` maintains the scene and `planPages` refuses candidates. Analysis format and parser use preset
`pageCandidates`. An unmatched create below `createConfidence` is `lowConfidence` and joins
[Held Candidates](records.md#held-candidates) on commit. Matching mentions update it except on repeats. At the preset's
`heldAutoPromote` threshold an active entry can be patched in the same run. Commits prune entries live pages already
represent.

For a live historical window, `applyEventFacts` can add evidence and holders to an unlocked fact, make it common or
clear `unsupported`. Its text, subject, quote, axes, grade and timestamp stay current. New facts are still admitted.
[Backfill](rebuild.md#backfill) merges staged facts at the swap.

### The scene page

`commitPages` creates a missing scene even without an analysis scene. `rewriteScene` applies fields without patching and
updates or clears `placePageId` when a scene move omits it. `memory_pages_scene` and the snapshot walk enforce one scene
page. Retrieval includes `scene.placePageId` in stage visibility alongside `participants`.

`sceneSlot` shows whole fields below each field's `memorySceneFieldLimit` line. `parseAnalysis` clips oversized answers
with `sceneClipped`. `rewriteScene` rechecks the current page at commit. Editor and health checks use the 4,000 cap.

### Quote evidence

`quoteTags` marks speech `[qN]` and other lines or sentences `[sN]` in the
[analysis messages slot](read.md#prompt-fine-tuning). See `quoteTags` for delimiters, minimum and maximum lengths and
which segments get a tag. Counters span the expanded greeting and readable window messages. The three context messages
stay untagged.

`parseAnalysis` resolves known `@qN` and `@sN` to source text. `@kN` indexes raw answer key lines, including later drops
and entries past the cap. Unknown references need a verbatim match as written. `admitAnalysis` checks text as written,
then strips tag marks and tries again. It stores the matching text or reports `quoteNotFound` in the receipt. Blank text
fails both checks.

`openRun` builds one map after greeting expansion for prompt building and replay parsing. `replayedInput` compares
anchors, fingerprint, prompt mode, scene takebacks and the current tagged greeting through the next shown message label
if present. Older untagged input can replay. A changed tagged greeting entry forces a fresh prompt.

### The chapter call

`memoryChapters` uses record admission and the detached writer host. Plugin memory or chapter models, `request`
triggers, and queued or running memory tasks block the command. A Plugin chapter model skips the task's chapter step.
`assembleChapterPrompt` supplies the code-owned frame using captured language and preset instructions. `readChapter`
admits title and synopsis.

- `chapterUnits` reads the current preset's group size and shares its [eligible units](records.md#state) with the cost
  route. It uses [the store's claims](store.md#chapter-writes), including event IDs in malformed stored chapters.
- `makeChapters` leaves stale chapters for remake or removal. It tries each unit once per batch (`limit` 1 to 20),
  replans on chat revision, chapter revision or group-size changes, and reports `made`, `failed` and `left`.
  `remakeChapter` uses a named chapter's surviving placed members and reports `replaced`, `removed` or `kept`. Both
  return `done.result`.
- The command uses no writer lease. The job guard and fresh checks of ordered event IDs and marks run synchronously with
  the [chapter write](store.md#chapter-writes). Host throws and guard refusals except chat conflict (409) end the
  command and preserve earlier writes. A 409 after at least one chapter returns batch progress. Commands use `manual`
  and detached follow-up uses `auto`.
- Each attempt tries to append a settled `chapter` run with stage usage, event count, available title and applicable
  remake mark. Append failure preserves the chapter outcome. Commands return `usageLogFailures` and `warning` for a
  single alert by `memoryChaptersResultView` in `src/ts/process/structuredMemory.svelte.ts`. Detached tasks end `done`
  with `usageLogFailed`.

## State

- The records a writer run leaves, and the tables holding them: [structured memory](store.md#memory-tables).
- Writer settings live in the chat's memory preset's `settings.structured`, which preset copy, export and import carry.
  `loadJobScope` applies `chatHypaV3Preset` to scoped `db`. Cost preview and chapter eligibility use
  `readWriterSettings` on the stored preset without a job scope.
- Requests use preset `writerTemperature` in the request database's hundredths-of-a-unit scale.
- `structuredMemoryLanguage` takes chat, owner, then preset `language` (`""` follows `db.language`). Chat
  `structuredMemoryHighlight` overrides preset `highlightMode`.
- The owner stores `structuredMemoryInstructions`. For analysis, patch and compaction,
  `structuredMemoryInstructionsOverride` trims the text and limits it to `ownerInstructionsChars` UTF-16 units without
  splitting a surrogate pair. Settings shows the whole stored value.
- `eventsPerGroup` sets both the Timeline's display grouping and the chapter unit target. The detached writer reads
  `chapterAuto` from its start scope. See [threads](threads.md#state) for the preset's `threadReminderTurns` display
  setting.
- `omitUserMessages` and `keyLineGuidance` affect future recordings. Sources and key lines persist until rewritten.
  Recorded windows stay closed when `omitUserMessages` turns off. HypaV3 uses `doNotSummarizeUserMessage`.
- Four stage selects list model profiles, with the chat's memory connection as the empty choice. Deleted ids stay
  selected and labelled deleted. Each `stageProfiles` value accepts a string within `idChars` and independently defaults
  invalid ids to `""`.
- The advanced writer settings expose `patchBatchEvents` (integer 1–10, default 3) and `patchFlushImportant` (boolean,
  default true). See [deferring page updates](page-updates.md#deferring-page-updates) for their effects.
- Older-turn rebuild grouping defaults on. Its recent-turn count defaults to 30 (0–200), group turn limit to 5 (2–20),
  and estimated token limit to 6,000 (500–64,000); numeric values are floored and clamped. See
  [the rebuild plan](rebuild.md#the-plan). All rebuild modes skip intermediate section vector warming.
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
  helpers (`createJobMemoryHost`, `jobMemoryTaskBase`). See
  [where plugin hooks apply](../plugin-sandbox.md#where-plugin-hooks-apply).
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
  current. The `structuredMemoryFingerprint` comment lists what the writer adds and excludes.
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
  removal, disabled flags or continues. `readMessageEvidence` reads the sources and ceiling for `windowStillConfirmed`
  and checks for `allBefore` through the chat's end from the earliest required message, or from the start for a
  greeting. Pending events read only their cited messages. Their relative transcript indexes count intervening rows,
  including disabled messages, so `reconcileMemoryEvents` still detects insertions after a deletion leaves gaps in
  storage.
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
  `chapters.test.ts` uses a scripted host and a real store. Analysis, quotes, pages, and `facts.test.ts` have focused
  tests beside their implementations. See [page updates tests](page-updates.md#tests) for patches and compaction.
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
- Only the detached writer task makes automatic chapters, after its last window has recorded, with at most one request.
  A recording that runs inside a job makes none. Decision: Timeline Chapter Synopses C12, archive.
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

- An automatic chapter's failure appears in the Log. The task status reports the recording's outcome, or
  `usageLogFailed` when a chapter run could not be logged, and the next recording can try the chapter again.

- Stored prompts cost bytes until [the prune](#a-writer-run). `inputTokens` counts each logical call before the host's
  retries, and `maxResponse` can leave an answer with truncated JSON that fails admission.
- The default stored `laneTargets` total the default `memoryBudgetTokens`. `requiredCap` limits the required lane
  separately.
- A character's language override does not travel in a card: the card exporters use explicit field lists. Its writer
  instructions do ([card formats](../characters-modules.md#card-formats)).
- `historicalWindow` scans event bodies per window until it finds later evidence. `buildPrompt` reads each unresolved
  thread body before applying the prompt cap.
