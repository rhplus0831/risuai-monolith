# Structured Memory Writer: Windows, Tasks, Runs, Admission

## Scope

- Owns `structuredMemory` settings and overrides, writer windows, tasks and runs, analysis prompts and admission,
  `memoryRecord` (record now), and `memoryChapters` (Timeline synopses). See [page updates](page-updates.md) for patch
  prompts, entries, compaction and flushing.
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
- `server/src/prompt/memory/host.ts`: `MemoryHost.request`. `createJobMemoryHost` in
  `server/src/prompt/memory/jobHost.ts` and `createMemoryTaskHost` in `server/src/prompt/memory/memoryTaskHost.ts`
  resolve its stage override.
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
- `server/src/prompt/memory/structured/facts.ts` manages `MemoryFact` through `applyEventFacts`, `factsFromEvents`,
  `readFacts`, `promptFacts`, `factVectorText`, `flagUnsupportedFacts`, `rewindFact` and `remapFactsOnMerge`.
- `server/src/prompt/memory/structured/writer.ts` manages runs and guards writes through `createStructuredWriter`,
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
  `StructuredMemoryWriter`, test-injected `structuredWriter`, `StructuredMemoryWriterResult`, `StructuredMemoryCommit`.
- `server/src/prompt/memory/limits.ts` defines `MemoryTaskLimits.maxWriterWindows`. Gap planning in `assemble.ts`,
  rebuild planning in `rebuild.ts` and manual recording in `recordJob.ts` read the default of eight windows from
  `MEMORY_TASK_LIMITS`.
- `server/src/prompt/assemble.ts`: send read and writer hand-off; `structuredMemoryStep`, `writerNotice`, runner-filled
  `AssemblyMemoryJob.structuredMemory`.
- `shared/jobs.ts`: task input and status contracts; `StructuredMemoryTaskInput`, `MemoryTaskBase`,
  `AnyMemoryTaskInput`, `MemoryTaskStatus.kind`.

## Flows

### The writer's windows

`confirmedWindows` plans from stored messages and events, so the next send finds open windows after a restart. See
`window.ts` for turns, cadence, screening and manual partial windows. Record now and Resume consider all marks and plan
eligible repairs first, even in a detached task. Automatic tasks use the narrower `automaticRerecords`. See
[repair marks](lifecycle.md#reconciliation-and-repairs).

`readWriterSources` collects citations and repair marks in storage order with one `store.memory.forEachEvent` pass. It
retains bodies only for marked unretracted events, even with unreadable citations. Readable citations count after
retraction and [adoption](lifecycle.md#adopting-hypav3-summaries).

`omitUserMessages` filters prompt, cast, quote evidence and token cadence through `memoryWriterReads`. All messages keep
anchors for coverage, reconciliation and repairs. Ordinary windows include a reply. [Rebuilds](rebuild.md#the-plan) and
tests can see windows containing only omitted messages.

`writerGreeting`, `greetingRerecordCeiling` and `rerecordWindows` govern greeting placement and repairs.
`firstMessageDisabled` makes `memoryChatGreeting` return null for both writer and
[send](../server-generation.md#prompt-job-execution). Otherwise an eligible greeting stays readable even with user
messages omitted. The event and run cite it separately. Without an assistant message only the run gets a receipt.

The `messages` slot labels users with the persona name and replies with the character named by `saying` in the
[job scope](../server-generation.md#runtime-modules), defaulting to the chat owner.

### The writer task

After [selection](read.md#the-read-path), `structuredMemoryStep` uses `confirmedWindows` at `limit: 1` to set `due`.
Input jobs with a service, ceiling and source generation prepare a hand-off even with nothing due. After final writes,
`handOffMemory` checks freshness and hands off for due work or a waiting manual start. An
[adoption hold](lifecycle.md#the-adoption-choice) prevents both hand-off and the [gap question](#the-gap-run),
preserving the manual start. See [receipts](read.md#receipts) for `writerNotice`.

`createMemoryTasks` documents start checks, progress, `maxWriterWindows` and continuation. Detached starts skip
tab-bound requests as `pluginModel` or `requestTrigger`. `structuredWork` stops at the first failed or skipped window.
Otherwise `done` gives at most one reason, in priority order.

1. `warmingFailed` reports an embedding failure.
2. `repairGap` counts unmarked stale events after rewrite, reroll or removal (`unmarkedRepairGaps` in `reconcile.ts`).
3. `windowsLeft` signals the cap.
4. `usageLogFailed` counts failed chapter log writes. Both counted reasons use `count` with
   `language.memoryTasks.countedReasons` in place of the server's English `error`.

With `chapterAuto`, at least one recording, no remaining windows and time for `chapterStepMs` plus `chapterStepMarginMs`
(`MEMORY_TASK_LIMITS`), `makeTaskChapter` can try one [chapter](#the-chapter-call). Its separate host guards requests
and chapter writes by signal, gate, epoch, source generation, algorithm and explicit `memoryEnabled: false`.
`untilAborted` bounds the wait, while `pendingCalls` counts abandoned work until settlement. Chapter failure preserves
recording success. Task cancellation still applies.

Each synchronous `commit(baseRevision, changes)` passes these checks.

1. `commitOf` in `memoryTasks.ts` checks task, gate, service, epoch and source generation (`staleInput`).
   `requireStructured` rechecks the algorithm and explicit `memoryEnabled: false` (`memoryOff`) at commit and before
   each live window. Staged writes also recheck both.
2. On replacement, `retireRerecorded` refuses `windowChanged` if the original is gone, unmarked or retracted. Otherwise
   it retracts the original and transfers marks and [thread provenance](lifecycle.md#retraction-and-edits) atomically.
   `recordJob` uses the same swap. Failure leaves the old event and mark.
3. `commitWindow` returns `windowChanged` for missing chat, failed `windowStillConfirmed` under the original ceiling,
   `messagesLocked` (a continue may lock before editing), [rebuild](rebuild.md#during-a-run) or adoption hold. It checks
   the greeting against the stored chat's [effective character](../server-generation.md#effective-character). A pinned
   card survives a changed head greeting, but a missing snapshot fails confirmation.
4. The store checks memory revision (`revisionConflict`). Only after memory commits does `commitWindow` copy receipts to
   replies. A chat conflict preserves the run receipt. A successful copy moves the task's chat revision fence even on a
   failed run with unchanged `done`.

Reconciliation holds no fence and can cause either conflict. For unsealed summaries, `commitAdoptionHold` checks
`store.memory.allowsAdoption` without listing records. A decline, live page, event, thread or fact prevents a hold.
Staged writes and flushes also check live eligibility.

### A writer run

`createStructuredWriter` reads and writes live or [staged](rebuild.md#a-run) `memory`. See the `writer.ts` header for
pause, failures, custom prompts, dry runs and historical writes, and [backfill](rebuild.md#backfill) for the swap.

Analysis uses `loadJobScope`'s captured memory connection. Patch, compaction, chapter and
[thread review](threads.md#review) pass preset `stageProfiles` to `MemoryHost.request`. Both hosts prefer the stage
profile, then the chat's memory profile, then the model preset's memory slot. HypaV3 supplies no stage ID. A
[named-profile refusal](../llm-requests.md#flows) prevents retry and fallback (`noFallback`). On an eligible request
failure, empty answer, or JSON/schema parse failure (excluding `compactionNotSmaller`), each stage immediately tries the
preset's eligible memory fallback once (`resolveScopeMemoryFallbackModel`, `requestMemoryStageWithFallback`), rebuilding
`writerRequestMessages` and accumulating usage. Patch fails the run (`patchFailed`, or `cutOff` at a token limit),
compaction warns (`compactionFailed`), chapters count failure and review returns the error. The
[test run](read.md#the-test-run) shares routing but captures changes without writing or pruning.

Detached callers use `writerHostDeps`. `recordInJob` and `recordGapInJob` apply `writerRequestDb` for temperature and
JSON schema policy. `startChecks` checks the base, patch and compaction connections for detached recording and rebuild.
`jobMemoryBlockingReason` checks those for test runs. Chapter and review commands check base and their own stage.
Automatic chapter generation checks chapter separately.

`assembleWriterPrompt` splits default system text at different points.

- Analysis keeps owner rules and the language slot in the first message. Preset `instructions` (CBS and slots) follow in
  a second message when present.
- Patch splits after `PATCH_STABLE_END` inside the rules slot. The prefix varies with page kinds, editable slots, locks
  and hidden rows. Marker rules (`disputed`, `userCorrected`, `maxChars`, `takenBack`), owner instructions, language and
  preset instructions follow.

`writerRequestMessages` marks `cachePoint` only on the first system message of request copies for default analysis,
in-run patch and `flushPendingPatches` meeting the [model and token requirements](#limitations). Custom frames, replayed
analysis input and compaction carry no marker.

`openRun` saves the `pending` snapshot before a call or reuse. See `writer.ts` for the opening margin. A failed run with
parsed analysis can reuse it via `analysisFingerprint` if language and owner instructions still matched at failure.
Patch or compaction connection changes and HypaV3-only preset changes preserve that digest. Older runs without it and
runs without parsed analysis require the full `settingsFingerprint`, as do queued tasks. Neither digest appears in the
Log. See `commitWindow` in `writer.ts` and `keptPromptRunIds` in `server/src/data/memoryStore.ts`. Only pending writer
runs and the newest failed or skipped writer run keep `input` and `patchInput` after settlement, including
[rebuild staging and swap](rebuild.md#the-swap).

Admission supplies the [page update](page-updates.md#deferring-page-updates) event. A retry builds the patch against
fresh records with the current connection. Without a patch call the first synchronous close reuses the initial records,
pages and admission. After any patch call or revision conflict, the writer reads and admits again.

After recording, `warmRecords` embeds the event and changed texts for [enabled lanes](read.md#the-read-path). Only auto
pages contribute visible prose, entries and relationships. Changed facts also supply `factVectorText`, omitting titles
of `never` subjects. Staged windows warm only the event. The [final flush or compaction](rebuild.md#the-swap) can warm
changed sections. Concurrent requests for identical texts share one [provider call](../embeddings.md#embedding-flights).

### Run accounting

`openRun` stamps `startedAt` and `trigger`. Starts use `auto` or `manual`, repairs `rerecord`, gaps `gap` and staged
windows their rebuild mode. Analysis, patch and compaction stages track calls, tokens, duration, outcome and model.
Host-reported IDs supersede resolved ones. Totals include compaction batches and single-section fallbacks. Reuse and
deferral cost zero. Resends reuse saved slot breakdowns. See [run fields](records.md#run-fields) for model names.

`usage.ts` counts logical input and output with the chat's tokenizer, excluding transport retries. Local counts cover
each slot occurrence, with remaining text in `system`. Google's remote tokenizer apportions input by UTF-8 bytes
(`estimated`). Settled rows can save 32 page and thread titles in `labels`.

Detached prompt tests stay outside the Log. Windowless [flushes](page-updates.md#flushing-without-a-window), chapters,
and [thread review](threads.md#review) share usage fields. `isWriterRun` excludes auxiliary runs from retry, pause,
pending cleanup and test windows (`openRun` and `testRun.ts`).

### Record now

After [cost preview](rebuild.md#the-cost-preview), `runServerJob` flushes settings and submits `memoryRecord`.
[Generation admission](../server-generation.md#generation-admission) excludes archived groups and trashed chats. See
`runMemoryRecord` in `recordJob.ts` for target confirmation and admission.

- With confirmed work, `deps.memoryTasks` and no `jobMemoryBlockingReason`, the job queues fresh manual input and
  returns `memoryRecord: "queued"`. Detached tasks run no plugin hooks. Hand-off preserves manual intent and target.
- For confirmed work with no service, `pluginModel` or `requestTrigger`, `recordInJob` takes the writer lease and uses
  the job's [plugin hooks](../plugin-sandbox.md#where-plugin-hooks-apply), including `beforeRequest`. When available,
  `openJobStatus` publishes task status through the tab fence. Success follows metadata flush and precedes lease
  release.

Without a ceiling the job returns `completed` without running. `pressMemoryRecord` reads `done.result.memoryRecord`.
`alertJobError` handles `memoryRecordSkipped`.

### The gap run

Only input jobs with the task service can pause to record a gap. `confirmMemoryGap` can reuse approval across rounds.
`JobRunState.memoryGapRecorded` permits one `recordGapInJob` under the send's exclusive ceiling and stop control. Marks
wait for a press or hand-off. See `recordJob.ts` for partial failure and restoration of request settings. Assembly
reselects with fresh records and the original chat snapshot, so concurrent edits can leave this prompt stale.

### Pages and calls

`assembleAnalysisPrompt` and [custom frames](read.md#prompt-fine-tuning) (`parseCustomFrame`) fill slots after ChatML
and CBS. `keyLineGuidance` and `withOwnerInstructions` apply through `{{slot::rules}}`. The default-prompts endpoint
returns frames with slots.

`castSlice` and retrieval share `pageNamedInTexts`, which ignores single-line and multiline CBS comments. The cast marks
the current section or entry with `lastState: true` and a longer excerpt. Only omitted state needs a separate
`lastState` string. Character `identity` gets `promptIdentitySummaryChars` (600). After 12 nonempty entries,
`moreEntries` gives labels by slot. `RULES` asks for changed character capabilities in `abilities`, shared laws in
`concept` and awareness in `knowledge`. Unchanged entries alone need no nomination.

`RULES` asks for the last explicit window date. `readStoryTime` checks format and calendar value without requiring a
quote. `RELATIVE_DAY_WORDING` and [compaction rules](page-updates.md#compaction) discourage relative dates. Replay keeps
saved instructions. On repeat `admitAnalysis` preserves time text and accepts a valid new date.

After `parseAnalysis`, `planPages` and `admitAnalysis` resolve identities and evidence before patch target selection.
`pageCandidates` bounds format and parsing. `aliasSeeds` adds lore keys at creation for matching lore comments. A
supplied alias can suggest a same-kind duplicate (`aliasCollision` names both pages). An unmatched create below
`createConfidence` becomes `lowConfidence` and joins [Held Candidates](records.md#held-candidates) at commit. Same-type
titles and aliases count toward `heldAutoPromote`, allowing an active entry to be patched immediately. Commits prune
candidates represented by live pages.

`commitPages` groups changes by ID. See `changeSection` for evidence, `addLinks` for links (characters with structured
`relationships` skip `page.links`), and [thread visibility](threads.md#prompt-visibility-and-quiet-turns) for
`promptThreads`. Repeats maintain the scene but skip candidates, mentions and fact writes.

`readFacts` reads the stored facts or [those of old events](records.md#state), which the first recording to name a fact
stores as well. `promptFacts` supplies the optional `facts` slot. `applyEventFacts` matches an ID or normalized text and
records `factId` in event knowledge. `admitAnalysis` excludes the scene as a holder or subject. A live historical window
can create facts and add holders or evidence to unlocked facts, make them common or clear `unsupported`. Existing text,
subject, quote, axes, grade and timestamp stay current. [Backfill](rebuild.md#backfill) merges staged facts at swap.

### The scene page

`commitPages` creates a missing scene even without an analysis scene. `memory_pages_scene` and snapshot validation
enforce uniqueness. `rewriteScene` writes directly. A place change without a link clears `placePageId`. Link-only
changes share the place history and respect locks and reverts. Retrieval includes the linked location alongside
`participants`.

`sceneSlot` shows each field in full beneath a line giving its `memorySceneFieldLimit`. `parseAnalysis` clips oversized
answers (`sceneClipped`). `rewriteScene` checks again at commit. Editors and health checks use the 4,000 cap.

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

`memoryChapters` uses record admission and the detached host. Plugin memory or chapter models, `request` triggers and
queued or running memory tasks block it. A Plugin chapter model skips automatic generation. `assembleChapterPrompt` uses
captured language and preset instructions. `readChapter` admits title and synopsis.

- `chapterUnits` shares [eligible units](records.md#state) with the cost route, using current preset group size and
  [store claims](store.md#chapter-writes) including IDs from malformed chapters.
- `makeChapters` attempts each unit once per batch (`limit` 1–20) and replans on chat revision, chapter revision or
  group-size changes. `done.result` reports `made`, `failed` and `left`. Stale chapters wait for `remakeChapter` or
  removal. Remakes use placed survivors and return `replaced`, `removed` or `kept`.
- The command takes no writer lease. Its guard and fresh ordered event ID and mark checks run synchronously with
  [chapter writes](store.md#chapter-writes). The automatic follow-up's guard also refuses a trashed chat. Host throws
  and guard refusals end the command, preserving earlier writes. A 409 after a successful write returns progress.
- Each attempt appends a settled `chapter` run (`manual` command or `auto` follow-up) with usage, event count, available
  title and any remake mark. An attempt whose chat was trashed or deleted meanwhile is cancelled and logs no run,
  warning or usage-log failure. Append failure preserves the outcome. Commands return `usageLogFailures` and `warning`
  for one alert from `memoryChaptersResultView` in `src/ts/process/structuredMemory.svelte.ts`.

## State

- The writer uses the chat's memory preset (`settings.structured`) across copy, import and export. `loadJobScope`
  applies `chatHypaV3Preset` to scoped `db`. Cost preview and chapter eligibility use `readWriterSettings` on the stored
  preset. See [memory tables](store.md#memory-tables) for output.
- `structuredMemoryLanguage` resolves chat, owner, preset `language` then `db.language`. Chat
  `structuredMemoryHighlight` overrides preset `highlightMode`. Rebuild and backfill disable highlights.
- `structuredMemoryInstructionsOverride` trims owner `structuredMemoryInstructions` to `ownerInstructionsChars` UTF-16
  units without splitting a surrogate pair. Analysis, patch and compaction use it. Settings shows the whole value.
- `eventsPerGroup` sizes Timeline groups and chapter units. Detached tasks read `chapterAuto` at start. See
  [threads](threads.md#state) for `threadReminderTurns`.
- `omitUserMessages` and `keyLineGuidance` affect future recordings. Existing sources and key lines persist. Turning
  omission off leaves windows closed. HypaV3 uses `doNotSummarizeUserMessage`.
- `writerRequestDb` converts `writerTemperature` to hundredths. The four `stageProfiles` pickers default to the chat's
  memory connection and label deleted IDs. Invalid IDs and IDs longer than `idChars` independently default to `""`.
- [Page batching](page-updates.md#deferring-page-updates) uses `patchBatchEvents` (1–10, default 3) and
  `patchFlushImportant` (default true). [Rebuild grouping](rebuild.md#the-plan) defaults on, with 30 recent turns
  (0–200), groups of 5 (2–20) and a 6,000 estimated token limit (500–64,000). Grouping values are floored and clamped.
- See `normalizeStructuredMemorySettings` for defaults, `confirmedWindows` for `cadenceTokens` and `cadenceRatio`,
  `MemorySettings.svelte` for mode-specific controls and [read settings](read.md#state) for lane targets and shares.

## Coupling

- Both task kinds share the [memory service](../memory.md#background-memory-task) queue, retention, leases and terminal
  rules. The tab's `src/ts/process/memoryTasks.svelte.ts` preserves `kind` in `parseEntry`.
- Chat overrides survive checkpoint load (`CHECKPOINT_CHAT_FIELDS` uses `keep`). Upstream export drops overrides through
  `METATRON_CHAT_FIELDS` and `METATRON_CHARACTER_FIELDS` and omits `structured` in `upstreamHypaV3Presets`.
- `memoryRecord` is a [generation command](../server-generation.md). `recordJob.ts` uses `createJobMemoryHost` and
  `jobMemoryTaskBase`. `admitRecord` and `startChecks` use `summarizesLocally` to refuse the preset's local HypaV3
  summarizer even for Structured Memory. Writer requests share `memory`
  [response checks](../llm-requests.md#response-checks), including `minResponseLengthMemory` and retries.
- [Lane settings](read.md#coupling) connect `readBudget` to `MemorySettings.svelte` through `resolveHypaV3Budget` and
  `resolveLaneTargets`. [Page updates](page-updates.md) share prompt helpers and the closing write.

## Invariants

- Normalize settings independently with `normalizeStructuredMemorySettings`. Read overrides through
  `structuredMemoryLanguageOverride`, `structuredMemoryHighlightOverride` and `structuredMemoryInstructionsOverride`.
  Leave invalid stored values in place to preserve the tab's merge base.
- The task `memorySettingsFingerprint` includes Structured Memory only for that algorithm. Cadence changes invalidate
  queued input (`skipped`, `staleInput`). An unrelated preset edit keeps it current. See `structuredMemoryFingerprint`
  for exclusions, including highlight settings.
- One closing memory write commits the window event first (`retireRerecorded` relies on this), any
  [settled events](page-updates.md#settling-a-batch), threads, facts, pages, run and held candidates. Opening the
  pending row and copying message receipts are separate writes.
- Keep `recordedMessages` distinct from prompt coverage. Even retracted events and outdated greeting citations prevent
  duplicate recording. Use `storedMemorySources` because native rows can mix damaged members and usable anchors.
- Automatic tasks preserve the job's `confirmedBefore` so a user message added by `v2Impersonate` after the reply cannot
  confirm it. A press can confirm a target or derive a fresh ceiling without mutating `input`. Check commits under the
  ceiling used for planning.
- `chatSourceGeneration` misses edits, removals, disabled flags and continues. `commitWindow` reads stored evidence for
  sources and ceiling via `readMessageEvidence`. It rejects `allBefore` from the earliest needed row (chat start for
  greetings) through the end. Pending events read only cited messages. Relative indexes count intervening rows, even
  disabled ones, so `reconcileMemoryEvents` detects insertions across storage gaps left by deletion.
- `onChatInvalidated` in `server/src/data/resourceStore.ts` feeds `MemoryTasks.invalidate`, ending old work `cancelled`
  (`sourceChanged`). Keep `terminalRevision` and `lastCommittedRevision` as chat revisions for the tab fence. HypaV3's
  `MemoryTaskInput` and status omit `kind` to preserve wire compatibility.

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
  `chapters.test.ts` uses a scripted host and a real store. Analysis, quotes, pages, `facts.test.ts`, and
  `fallback.test.ts` have focused tests beside their implementations. See [page updates tests](page-updates.md#tests)
  for patches and compaction.
- `server/src/tests/memoryTasks*.test.ts` covers the writer lifecycle. It uses an injected `structuredWriter` to control
  window outcomes and the real writer with a scripted provider to check stored results. `memoryJobs*.test.ts` uses
  `createFakeMemoryTasks` for the hand-off and a real stack for command jobs. `assemble*.test.ts` covers send selection
  and the gap.
- `structuredMemoryRoutes*.test.ts` checks chapter command admission and `/chapters/cost`. Client task frames and
  wording are covered by `src/ts/process/memoryTasks.test.ts` and `ContextMeter.memory.svelte.test.ts`.
- Focused server command:
  `pnpm --silent test:agent server/src/prompt/memory/structured/ normalizeCollections memoryTaskHost upstreamExport memoryStore restoreStage server/src/tests/memoryTasks*.test.ts memoryJobs assemble structuredMemoryRoutes`.
- Focused tab command: `pnpm --silent test:agent src/ts/process/memoryTasks.test.ts ContextMeter.memory.svelte.test.ts`.
  There are no dedicated `slow` cases.
- `pnpm --silent test:agent --e2e e2e/structuredMemoryLog.spec.ts` uses a scripted provider to check manual recording,
  deferred patches, chapter attempts and the Log.

## Known Hazards

### Limitations

- A retry replays the original context only with unchanged grouping. Regrouping a failed manual partial window rebuilds
  its prompt. Decision: Structured Memory D3, archive.
- Only a detached task finishing its windows can make one automatic chapter request. In-job recording makes none.
  Decision: Timeline Chapter Synopses C12, archive.
- Interrupted runs never count toward pause, even for a model that always overruns the deadline. Decision: Structured
  Memory D3, archive.
- `due` precedes the reply. An edit alone cannot trigger that send's hand-off. A task already due or serving a pending
  manual start can see the repair mark when replanning. Decision: Structured Memory slice 5b, archive.
- Reuse trusts stored `analysis`, including scene cuts. A damaged row can record bad data or throw after opening
  `pending`. The next admitted start closes it `interrupted` and requests new analysis. Decision: Structured Memory
  Writer Cost D1 (owner, 2026-11-30) and D2.
- A refusal omits the deleted stage connection ID. Settings shows it. Decision: Structured Memory Writer Cost D19
  (owner, 2026-11-30).
- Losing a compaction or chapter connection preserves recording. Compaction warns and chapters count a failure.
  Decision: Structured Memory Writer Cost D19 (owner, 2026-11-30).
- Before the closing write, an abort or unexpected throw can leave a job run `pending` without a failed receipt. The
  next start closes it `interrupted`. On `MemoryHostFailure` the writer tries to save a failure row. Without a service
  the job publishes no task status. Decision: Structured Memory slice 2d, archive.
- Reload an older tab before editing writer settings. `setStructured` stores its normalizer's result, dropping unknown
  fields such as newer stage connections and batching settings. Those fall back to defaults. Existing memory records
  stay intact. Decision: Structured Memory Recent Timeline D13 (owner, 2026-11-11) and Structured Memory Writer Cost
  D25.
- `omitUserMessages` retains ordinary anchors. Editing omitted text still makes its event stale and schedules a full
  re-record, including any patch call. This replaces even an adopted summary. Distinguishing unread sources requires a
  new hash version. Decision: Structured Memory Reply-Only Recording D14 (2026-11-13).
- Omission filters supplied messages only. CBS in preset instructions and custom frames sees the whole chat.
  `userhistory`, `history`, `lastmessage` and `previouschatlog`, including calls via `persona` or `call::`, can
  reintroduce user text. Job `request` triggers and plugin `beforeRequest` hooks can too. Decision: Structured Memory
  Reply-Only Recording D18 (owner, 2026-11-13).
- Only a rebuild from the edit carries a repair into later state. An event with no surviving cited messages no longer
  supplies later evidence. Decision: Implementation Audit Fixes Q3.
- The writer expands greeting CBS without `editprocess`. Scripted or variable output can differ from the send while the
  stored-text hash stays settled. A changed expansion normally forces a fresh prompt. Decision: Structured Memory
  Greeting Source D6 (owner, 2026-11-14).
- A greeting-only window can replay when the new tagged entry is a prefix of the saved one. A resent reference may
  resolve to a shorter sentence or fail with `quoteNotFound`. Decision: Structured Memory Writer Cost D10 (owner,
  2026-11-30).
- A verbatim quote like `@k1` reads as a key-line reference. Decision: Structured Memory Writer Cost D8.
- A quote with both a literal `[q1] ` and inserted tags can fail both checks because stripping removes both kinds.
  Decision: Structured Memory Writer Cost D9.
- Only built-in Anthropic models in `WRITER_CACHE_FLOORS` qualify for markers. Custom, OpenRouter, Bedrock and
  unresolved stages get none. `host.tokenize` estimates the floor with the main tokenizer. Check actual provider usage.
  Decision: Runtime Seam Remediation plan D5 and audit A10, 2026-12-03.
- A short patch prefix can miss the floor. Changing `locked`, `notShown` or `reason` rules changes the prefix. Decision:
  Runtime Seam Remediation plan D5.

### Gotchas

- An automatic chapter's failure appears in the Log. The task status reports the recording's outcome, or
  `usageLogFailed` when a chapter run could not be logged, and the next recording can try the chapter again.
- Stored prompts cost bytes until [the prune](#a-writer-run). `inputTokens` counts each logical call before the host's
  retries, and `maxResponse` can leave an answer with truncated JSON that fails admission. The run then ends `cutOff`
  and names that setting (`cutOffError`). An answer that parses is used, whatever its end reason.
- The default stored `laneTargets` total the default `memoryBudgetTokens`. `requiredCap` limits the required lane
  separately.
- A character's language override does not travel in a card: the card exporters use explicit field lists. Its writer
  instructions do ([card formats](../characters-modules.md#card-formats)).
- `historicalWindow` scans event bodies per window until it finds later evidence. `buildPrompt` reads every open thread
  and live fact body before applying prompt caps.
