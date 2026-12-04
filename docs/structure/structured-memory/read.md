# Structured Memory Read Path: Lanes, Card, Manifest, Receipts, Panel

## Scope

- Owns Structured Memory prompt selection, lanes and budgets, context reports and previews, receipts, panel tabs and
  health, and prompt fine-tuning with its test run.
- Follow [the area map](README.md) for records, projection, writer, lifecycle, rebuild, page tools and Threads.
  [Memory](../memory.md) owns algorithm and preset selection, the task service and embeddings.

## Files

- `server/src/prompt/memory/structured/lanes.ts`: budget sharing; `readBudget`, `spendLanes`, `LaneItem`, `rawWindow`.
- `server/src/prompt/memory/structured/retrieve.ts`: candidate retrieval; `retrieveLanes`, `RETRIEVAL_LIMITS`,
  `prepareRetrieval`, `eventVectorTexts`.
- `server/src/prompt/memory/structured/card.ts`: card rendering and reservation, every lane's lines counted at once;
  `buildMemoryCard`, `RequiredOverLimit`, `pageLine`, `itemTag`.
- `server/src/prompt/memory/structured/step.ts`: a send's read selection; `readMemoryRecords`, `MemoryRecords`,
  `readEntries`, `selectMemory`, `writerState`, `sendManifest`.
- `server/src/prompt/assemble.ts`: job-side selection, placement and report; `structuredMemoryStep`, `takeItemTags`.
- `server/src/prompt/memory/structured/testRun.ts`: detached writer command; `runMemoryTest`.
- `shared/contextReport.ts`: report contract; `ContextReport.memory`, `reportedMemoryExclusions`,
  `CONTEXT_MEMORY_EXCLUDED`.
- `src/ts/process/index.svelte.ts`: preview entrypoint; `previewChatReport`. `shared/jobs.ts`: preview result contract;
  `GenerationPreviewResult`.
- `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte`: panel coordinator; `TABS`, `refresh`, `readOnly`.
- `src/App.svelte` mounts the panel. `src/lib/ChatScreens/DefaultChatScreen.svelte` and
  `src/lib/SideBars/CharConfig.svelte` open it.
- `src/lib/ChatScreens/ContextMeter.svelte` displays the standing report and task status.
  `src/ts/process/chatStatus.svelte.ts` owns health observations; `watchChatVisibility`, `memoryHealthStates`.
- `src/lib/Others/StructuredMemory/GreetingCitation.svelte` handles greeting-source navigation and revision-bound
  repairs across Coverage, Timeline and Pages.
- `src/lib/Others/StructuredMemory/CoverageTab.svelte`: message coverage view; `reconciled`, `coverage`, `countedChats`.
- `src/lib/Others/StructuredMemory/PreviewTab.svelte`: preview view; `run`.
- `src/lib/Others/StructuredMemory/PagesTab.svelte`: page reader and editor, search and flagged sections; `readRecord`,
  `sendChange`, `openAskedEntry`, `sectionReverts`.
- `src/lib/Others/StructuredMemory/UnsupportedTab.svelte`: the Evidence missing tab, `PagesTab` under
  `only="unsupported"`.
- `src/lib/Others/StructuredMemory/TimelineTab.svelte`: event Read and Manage views, Read's text search, the check
  notice, and repairs; `reconciled`, `readStory`, `reveal`, `sendRepair`, `rerecord`.
- `src/lib/Others/StructuredMemory/LogTab.svelte` owns run summaries, filters, `readRound`, and `exportLog`.
  `RunTokenBreakdown.svelte` renders ratios and expanded stage and slot usage.
- `src/lib/Others/StructuredMemory/MemoryEventFacts.svelte`: an event's state changes, knowledge, relationship shifts,
  and thread changes, shared by Log and Timeline; `Props`.
- `src/lib/Others/StructuredMemory/SettingsTab.svelte`: chat override editor and the owner's writer instructions;
  `setLanguage`, `setHighlightMode`, `setOwnerInstructions`.
- `src/lib/Others/StructuredMemory/MemoryLinkButton.svelte`: record and message link; `Props`.
- `src/lib/Others/StructuredMemory/MemoryManifest.svelte`: shared report view; `Props`, `writerReasonText`.
- `src/lib/Others/StructuredMemory/memoryText.ts` supplies localized codes, `memoryModelLabel`, `memoryEntityResolver`,
  and token formatting.
- `src/lib/Others/StructuredMemory/memoryRecordPress.ts`: command presses; `pressMemoryRecord`, `pressMemoryTest`,
  `pressMemoryFlush`.
- `src/lib/Others/HypaV3Modal/taskStatusLine.ts`: shared task line; `memoryTaskStatusLine`.
- `src/ts/process/structuredMemory.svelte.ts` supplies the route client and adapters including `memoryReceiptView`,
  `joinMemoryCoverage`, `memoryRunView`, `memoryRunSummaryView`, and `requestMemoryPanelTarget`.
- `src/lib/ChatScreens/MemoryReceiptLine.svelte`: per-message receipt view; `stored`, `view`, `openChange`, `revert`.
- `src/lib/Setting/Pages/StructuredMemoryPrompts.svelte`: preset prompt editor; `tick`, `loadDefaults`, `test`.

## Flows

### The read path

`structuredMemoryStep` in `server/src/prompt/assemble.ts` reads before the [writer hand-off](writer.md#the-writer-task).
With `memoryJob.structuredMemory`, previews and service-free sends read as sends do. Without it history stays raw and
there is no memory report. `loadJobScope` applies the chat's preset through `chatHypaV3Preset` in
`shared/chatMemory.ts`; its comment owns fallback.

1. `selectMemory` reconciles readable events against stored messages before retrieval
   ([reconciliation](lifecycle.md#reconciliation-and-repairs)). The `step.ts` header owns what `coveredMessages` and
   `recordedMessages` each decide. The greeting is outside the turn count. An active unsuppressed citation can cover a
   changed greeting. Only a matching citation can supply its text as evidence (`rawWindow` in
   `shared/structuredMemory.ts` and `evidenceItems` in `retrieve.ts`).
2. `selectMemory` checks the card's required pages before retrieval can embed. Going over `requiredCap` or over the
   total budget with the required frame alone raises `memoryRequiredOverCap` with the pages and token counts, including
   in previews and after a gap run. `preflightMemoryCard` disables similarity if no enabled optional frame has room.
3. The card enters history as `memo: "supaMemory"`. With `volatileBeforeLastUser`, its volatile part bypasses history so
   it survives chat ranges. Assembly places it after formatting, before the latest user by provenance, else after the
   last memory entry, else at the end.
4. `selectMemory` calls `trimHistoryToContext` to preserve the window and older continue target. Its comment owns the
   second evidence pass, fallback and empty-card gap. An unfit protected tail fails the send. Only the selection's
   `gapTokens` can trigger the writer's question. The final token recheck can add gap tokens to the report after that
   decision, and drops entries without reselection.

After scripts and `editRequest`, assembly takes item tags before the final recheck. `verifiedItems` checks which holders
survive, and `memoryBlock` indexes them for Preview. Lost or untraced memory makes coverage unknown. Otherwise the
recheck's accounted gap takes precedence, and other raw history loss downgrades covered to unknown. `writerState` uses
the selected records, including in-hand repair marks. The stage's `due` describes the hand-off. `handOffMemory` in
`server/src/prompt/runner.ts` decides after the final writes and before `done`, checking input freshness and whether
work is due or a manual start is waiting. See [Threads](threads.md#prompt-visibility-and-quiet-turns) for `on-hold`
exclusions and the quiet list in the report.

`readBudget` derives targets from the applied maximum. See `resolveLaneTargets` in `shared/structuredMemory.ts` for the
`auto` shares, which need not add to 100%, and `manual` targets. `flowItems` and `spendLanes` own the contiguous recent
timeline, title-only flow at zero flow target, and full-event deduplication across flow and events. Writer and detached
warming use `structuredMemoryEmbeddingLanes` independently of the applied maximum.

`prepareRetrieval` anchors the story date to the newest **placed, dated** event, even in the raw window. Flow and event
lines use `storyDateDistance` in `shared/structuredMemory.ts`. `volatileBeforeLastUser` is on unless a preset turns it
off (`normalizeStructuredMemorySettings`). With it, every lane and the anchor go to the volatile part, and the stable
part keeps only the rule header, so a changing card leaves the prompt prefix stable. The `card.ts` header owns the
layout.

The meter and Preview share `MemoryManifest`. A character item lists its stored slots shown and each left out with a
code, never text (`characterSlots` in `retrieve.ts`); the memory report's `eventsStatus` is `rankEvents`' own decision,
untouched by later passes. Pages shows a verified page's slots from the newest valid report only
(`memoryPageSlotsUsed`). Only the meter passes its report through `standingMemoryReport` with the open chat's
[health facts](#the-health-badge) and newest reply's receipt. The helper's comment owns the replacement of a stored
failure when the last-read facts clear it. A live task's mark replaces the chip's pending, recorded or failed word. The
chip label drops `failed` during that task and can show it again while the task's end triggers a health reread.

### Receipts

`generationInfo.memory` has two writers:

- `commitWindow` in `server/src/prompt/memory/structured/writer.ts`, for a task or a record now (`runMemoryRecord` in
  `server/src/prompt/memory/structured/recordJob.ts`), copies the run's `recorded` or `failed` receipt to every
  assistant in the window after the memory write, keeping other generation info. A receipt conflict leaves memory
  committed; `MemoryRun.receipt` stays authoritative.
- The send's `structuredMemoryStep` in `server/src/prompt/assemble.ts`, whose `writerNotice` builds it, puts
  `notAutomatic` (`awaitingAdoption`, `pluginModel`, `requestTrigger`, `localSummarization`) or `skipped`
  (`writerPaused`) on its own reply. It cannot wait for a task: no window may be due. A later recording replaces the
  `memory` field.

The receipt line follows receipt-only feed patches in Structured Memory chats with memory on. `Chat.svelte` also renders
it in the `mobilechat` and `cardboard` footers. A local send or known job disables revert. On expansion,
`MemoryReceiptLine` shows the input and output counts and uses `memoryModelLabel` for the model. It reads contents for
an existing-page refusal and uses the saved receipt title when available. Changes open Pages through
`requestMemoryPanelTarget`.

### The Log

`LogTab` requests newest-first summary rows, restarting at cursor 0 on a revision conflict. Expanding a row reads and
caches its full record at the list revision until refresh. The first-page totals stay available across pagination.
Without one, `memoryRunSummaryView` totals the loaded runs. Summary ratios use input and output tokens and available
totals by kind and stage. The recording, flush, chapter/review, and issue filters apply to loaded rows. Issues include
failures, warnings, and failed stages. Cards mount in windows of `ROWS_PER_WINDOW`; moving the window or the filter
drops expanded details. JSON export reads the whole Log and includes any prompts still stored for
[writer retries](writer.md#a-writer-run).

Cards show kind, trigger, local start time, resolved model, and stage chips, with legacy stage models as a fallback. A
deferred receipt and the current event's pending mark distinguish past deferral from waiting work. `RunTokenBreakdown`
shows input/output ratios when tokens exist. Expanded cards show stage models, calls, counts, duration, status, and
shares of the displayed input buckets, with estimates marked.

Contents is a best-effort lookup. `memoryEntityResolver` prefers live titles, then trash titles, saved receipt titles,
and run labels. Missing UUIDs get a localized deleted-record label with an id tooltip. Live fact, candidate, and warning
references can open Pages or focus a thread by id, including an ended one. Applied changes open a page or a history diff
when a section has a history id. Unparsed answers stay plain text. `memoryModelLabel` prefers the current model name,
then the saved name, and gives missing custom models a localized label.

### The memory panel

`hypaV3ModalOpen` mounts this panel when the selected chat uses Structured Memory. It starts on Pages unless
`takeMemoryPanelTarget` names a tab. Components load as their tabs are selected, and tab state is keyed by chat
identity. `beginContentsRead` sequences panel, Pages, Threads, and Held replies. Concurrent contents reads of one chat
at the same resource epoch and settled write count share a request (`readStructuredMemoryContents`), and the last reader
to leave aborts it ([the read routes](records.md#the-read-routes)). Each tab except Preview aborts its reads on teardown
or a chat change; Preview ignores a stale answer. Preview runs on demand. `chatEntry(ref)` supplies preset settings.

The selected chat can be held as a bounded window ([chat store](../chat-store.md)), so the panel and the HypaV3 modal
share `memoryTranscriptGate`: while mounted it pins the chat and calls `ensureFullChatLoaded` until `chatWindow` reports
the whole transcript and metadata. Completeness is read from residency each time, because paging can re-window a pinned
chat; a failed or still-partial load waits for Try again. The selected tab mounts while the load runs and receives
`transcriptComplete`; only the Log tab waits to mount until it holds. Until it holds, nothing derived from messages
shows or acts: coverage reconciliation and the Coverage view, message positions and "message gone" labels, last-send
badges and the Log tab, Threads' quiet list, "now" anchor, add and state changes, Timeline turn ages, re-record, keep
and the orphan sweep, and the writer line's record press.

Contents from `server/src/routes/structuredMemory.ts` supplies `adoption`, `rebuild`, `recordedLanguage`, `health`,
`unsupportedPages`, and `heldCandidates`; the tab's HypaV3 mirror decides none. A
[held chat](lifecycle.md#the-adoption-choice) offers adoption of HypaV3 summaries or decline above the writer line; an
adopted chat can offer reset below. Every choice is rechecked by its route. [Rebuild controls](rebuild.md#a-run)
coordinate contents reads with read-only state: a run holds the fence beyond its task's end, which must reread contents
to release it. Read-only falling also catches record-now work inside a generation job.

“Apply now” appears beside a positive `health.pendingPatches` count. An absent count means zero. If health is
unavailable, the panel counts active marked rows. Contents' `pendingPatchStatus`, omitted then, splits active pending
events into actionable and held by their stored targets ([deferring](page-updates.md#deferring-page-updates)), reading
no messages. With held events the line adds both counts, or explains the hold when none is actionable; the button still
follows the raw count, since a flush settles gone targets. Pressing submits `memoryFlush`, toasts its result and
refreshes. The button is disabled while read-only, pressing, or a task or job runs. The count adds no badge or meter
state.

`HeldTab.svelte` shows active and dismissed entries from [Held Candidates](records.md#held-candidates). It refreshes the
active count through `onContents` and opens the Pages tab after promotion or Timeline when following an event.

Coverage and Timeline reconcile route facts against the gated whole transcript without writing memory.
`joinMemoryCoverage` sets row priority. Coverage, Timeline Manage, and Pages share `GreetingCitation` for jumps and
repairs. Pages finds citations through provenance, and Timeline Read offers the jump. `memoryItemsUsed` derives
last-send badges from the same newest valid report as the meter.

### Pages, Timeline, and Threads

The [coverage route](records.md#the-read-routes) supplies event facts in storage order at one memory revision.
`memoryTimelineRows` owns message order and aging. Pages hosts [page tools](pages.md). `open(target)` sets the chosen
tab's `focus`; `jump(target)` opens the chat with `setChatOpen`, calls `requestMessageJump` with a message id or
`{ greeting: true }`, then closes the panel.

Pages handles Read, Manage, and history targets. Manage requests `sceneBudget=1` for the saved scene and shows its
required-lane charge. The server uses the bound model, with the tab's matching descriptor for Plugin, and returns the
record even if counting fails. Two other reads cross the server boundary:

- Pages and Timeline Read share `memoryTextSearch` for `findStructuredMemory`; it checks the chat, refresh and trimmed
  draft before installing an answer. A page hit opens Pages and an event hit opens or reveals it in Timeline. See the
  [read routes](records.md#the-read-routes) for the bounds.
- `/find?page=...` joins a page to its knowledge, relationship changes, threads and events. Read loads it on selection;
  Manage loads it when the event disclosure opens. The server orders by current message positions before it caps the
  list. `PagesTab.svelte` owns display of recent and important events and rejection of stale answers.

Timeline starts with a bounded newest-first coverage window. Showing more loads older windows at the same revision, and
a jump can continue until its event appears. Read requests stories by loaded event id and keeps the titles if that
request fails. The story reader keeps valid dates without time text. Manage rereads an already open event and checks the
editor's base. Timeline and Log share `MemoryEventFacts` and `storyTimeText`. Facts localize section headings and
resolve page and thread references from maps or resolvers. An open callback makes a live reference navigable.

Manage can [delete retracted events](records.md#the-remove-route) after confirmation. It warns when removing a citation
would leave messages or the greeting unrecorded. The bulk action sweeps orphaned events in revision-bound batches of
`MEMORY_REMOVE_EVENTS_MAX` and sends `orphans: true`, so the server skips any event whose citations its own transcript
still holds. Until the whole transcript is held, only individual removals are offered and each warns.

Timeline Read joins chapters, story, and coverage. It checks `memoryChapterOutOfDate` at a shared revision after all
members of that chapter are loaded or coverage is exhausted. `pressMemoryChapters` requires memory on. A batch checks
`/chapters/cost` and asks before two or more calls. Remake sends directly. After either action, the newest applicable
chapters read releases the controls.

See [Threads](threads.md) for panel targets, quiet-thread reports, composer reminders, and review.

### The Evidence missing tab

The panel lists this tab while contents' health counts flagged sections or the tab is selected. With health unavailable
the counts stay unknown, never 0: a notice says so and the tab stays listed by its page count, because the route still
scans flagged pages while live pages alone fit `MEMORY_HEALTH_ROUND_BYTES`. Past that, contents set
`unsupportedPagesUnavailable` and the panel offers Pages instead. `PagesTab` uses contents' `unsupportedPages` for its
filtered tree. Its contract owns selection and section display. Each accepted contents read passes through `onContents`
to update the panel count without a second request.

Keep sends `sectionKeep` with the tab's `preserve` checkbox, which starts checked. `keepAll` sends the keeps in turn
using each answer's revision. `sectionReverts` offers a [revert](records.md#the-revert-route) only when the latest
standing entry for the heading is a revertable writer change and its event is retracted or has been deleted while the
section remains flagged. See [retraction and edits](lifecycle.md#retraction-and-edits) for flagging.

### Panel edits

Pages serializes revision-bound [edits](records.md#the-edit-route). `sendChange` owns the optimistic copy and refusal
recovery. A [new page](pages.md#a-persons-page) uses the contents revision even when no page is open. An accepted page
edit advances that revision before contents rereads. Read-only keeps a Pages draft and disables Save. The reread when
the fence falls checks the draft's base before allowing another write.

Timeline sends text changes and repairs with the coverage revision. Its covered requests have a per-request 30 s bound
after sign-in, through the response body. A timed-out edit rereads before controls return because it may have committed.
[Read route deadlines](records.md#the-read-routes)

Settings writes chat overrides through `setChatMeta` in `src/ts/storage/chatStore.svelte.ts` and writer instructions on
the owner through `updateCharacter` in `src/ts/storage/characterStore.svelte.ts`. The
[writer](writer.md#pages-and-calls) owns how the prompt consumes those instructions.

### The writer line

`memoryWriterNotice` combines contents, current settings, and the newest receipt; its comment owns priority. Contents'
`writerBlockingReason` (`jobMemoryBlockingReason` over the chat's binding, no message read) overrides a receipt's
reason; it is absent for an unresolved binding and current only as of the contents read. The panel and receipt line
share `pressMemoryRecord`.

### Prompt fine-tuning

`StructuredMemoryPrompts` edits `fineTuning`, `analysisPrompt`, and `patchPrompt`. Enabling captures the preset id
across confirmation and the `default-prompts` fetch, then seeds only blank frames on that preset.

`parseCustomFrame` owns ChatML, CBS and required slots. Analysis requires `messages` and `scene`. The messages carry
[quote tags](writer.md#quote-evidence), with rules for references and verbatim copies. The scene slot carries the
current field limits, so they stay in the default frame's user message. Its system text stays stable with unchanged
candidate limit, key-line guidance, owner instructions, language and expanded preset instructions.

Patch requires `cast` and `previous`. A custom frame gets rules and format through `{{slot::rules}}` and
`{{slot::format}}`. Patch rules follow the [shown rows](page-updates.md#the-patch-call). Compaction has code-owned
frames. The writer owns `customPromptInvalid` and the custom patch's `inputTooLarge` check. Both count toward the pause.

`customPrompt` means fine-tuning was on, even if no frame ran, on runs, failed and recorded receipts, and send notices.
Failed custom receipts carry bounded, redacted `error` for the receipt line and Log. The panel reads current settings;
receipt and Log rows read their stored mode. It is not a health state; no badge warns about it.

### The test run

`runMemoryTest` handles the `memoryTest` job, with normal record admission followed by detached writer checks. The chat
slot and rebuild lock protect the command without a writer lease. See the `testRun.ts` header for replay selection and
`createMemoryTaskHost` in `server/src/prompt/memory/memoryTaskHost.ts` for detached capabilities. The writer's `dryRun`
still validates page changes. The answer crosses `done.result` as `StructuredMemoryTestResult` in
`shared/structuredMemory.ts`. The result uses the receipt's model-label and token-count helpers. An existing-page
refusal triggers a best-effort title lookup while the result stays visible. See `pressMemoryTest` for missing results.

### Reply screening

`memoryScreenReason` filters stored message text from writer windows without changing history or existing event
coverage. `WriterCadence` carries its lists, and the ceiling is found before screening, so pressing a screened reply
still confirms earlier text; a manual re-record can include screened sources while an automatic start leaves the mark.
Rebuild planning, cost preview and test runs use the screened-window rules. The `window.ts` header owns their ordering.
For the cost preview's preset lookup, see [writer State](writer.md#state).

### The health badge

`memoryHealthStates` derives badges for open and pinned Structured Memory chats with memory on. Its comment owns input
priority, including the open chat's preset threshold for a report's gap. `watchChatVisibility` rereads facts at the end
of a memory task seen running in the open chat, because a task leaves no report. `lastRunFailed` uses the same
`writerFailing` rule as a send, and feeds [the meter](#the-read-path), not badge priority. Contents' health feeds
[the writer line](#the-writer-line). See the [health route](records.md#the-read-routes) and its
[measurement](../../reports/measurements/server/structured-memory-health-read-2026-11-03.md).

`noteJobDone` marks a chat on `memoryRequiredOverCap`, including a followed preview error, and clears that chat's mark
on `done` with a message id. `DefaultChatScreen` shows health beside the meter even with the meter off. Pressing opens
the panel. In `src/lib/SideBars/chatStatus.ts`, `groupHealthState` uses `MEMORY_HEALTH_STATES` for character and folder
badges, and `CHAT_STATUS_PRIORITY` keeps health below unseen replies.

## State

- The read path stores nothing of its own: its records are [structured memory's](records.md#state).
- `laneSplit` never rewrites the stored `laneTargets` or `laneShares`: each mode ignores the other's, so switching back
  shows the values a person entered before. The targets a send used are on its report's `lanes`. What a send leaves is
  on the reply's `generationInfo`: the report in `context` and the receipt in `memory` ([Receipts](#receipts)).
- Panel rows derive from the held chat and route answers. In Pages, an edit answer or read replaces the tab's copy.

## Coupling

- The read uses HypaV3's `trimHistoryToContext`. See [memory selection](../memory.md#selection-in-assembleprompt) for
  the algorithm chain and [background memory tasks](../memory.md#background-memory-task) for the fence and warming.
- [Context report](../chat-pipeline.md#context-report) owns the shared parser and assembly accounting.
- Lane target changes also reach `src/lib/Setting/Pages/MemorySettings.svelte`, which uses the same budget helpers for
  the lane bar, amounts and timeline strip. See [writer State](writer.md#state).
- The panel reads the routes of [structured memory](records.md#the-read-routes) and writes through
  [its edit route](records.md#the-edit-route); the receipts of recorded and failed windows are written by
  [the writer's commit](writer.md#the-writer-task).

## Invariants

- Already-recorded sources gate writer windows. Prompt selection removes history by coverage and trim.
- The memory budget bounds admission to `items`. `sendManifest` caps `excluded` through `reportedMemoryExclusions` and
  carries the full count in `excludedTotal`.
- Native memory rows can contain non-object entries in an event's `sources` array. `coveredMessages` and
  `prepareRetrieval` skip those entries when deriving coverage, positions and retrieval eligibility. Valid anchors in
  the same event still count. The read leaves the stored row intact.
- `memory_runs` is authoritative. Receipts are display copies and never decide what the writer records.
  `memoryReceiptView` owns handling of absent or unknown stored data.

## Recipes

- A new Memory settings page control: expose a preset field only once something reads it, then add it to the list
  `MemorySettings.structuredMemory.test.ts` compares the page's editable controls with.
- A new writer slot: update `ANALYSIS_SLOT_NAMES` or `PATCH_SLOT_NAMES` and the matching slot builder in
  `server/src/prompt/memory/structured/prompts.ts`. Update `language.structuredMemory.settings.promptGuide` in
  `src/lang/en.ts` if the slot is exposed to a custom frame.
- A new panel tab: add one component to `TABS` taking `MemoryPanelTabProps`. A tab shown on a condition is filtered in
  the panel's `tabs`, which keeps a selected tab listed.
- A new stored code the panel or the receipt line shows: give it text in `memoryText.ts`, and keep reading the stored
  value as data of any shape (`memoryRunView`, `memoryReceiptView`).

## Tests

- `structured/lanes.test.ts` and `card.test.ts` use plain values and a fake tokenizer. `structured/retrieve.test.ts`
  uses a vector cache with a scripted embedding provider and covers unreadable event fields and non-object sources.
  `lore.test.ts` owns `searchMatch`.
- `assemble*.test.ts` fakes `memoryJob.structuredMemory`. `memoryJobs*.test.ts` and `promptRunner*.test.ts` cover the
  send, preview and command boundary on a real stack. `contextReport.test.ts` checks the stored report parser.
- `structuredMemoryRoutes*.test.ts` uses a second connection to poison a stored run body that a route must skip.
  `structuredMemory.test.ts` covers tab adapters and revision restarts. `StructuredMemoryPanel*.test.ts` mounts the
  panel and App with fake timers and scripted `authFetch`; `TimelineTab.test.ts` drives the Timeline request bounds.
- `LogTab.test.ts` covers loaded-row filters, summaries, token usage, and title resolution.
  `StructuredMemoryPanel.threads.test.ts` covers tab filters and review. `MemoryReceiptLine.svelte.test.ts` covers
  receipts. `ContextMeter.memory.svelte.test.ts` covers memory in the meter. Health uses `memoryStore.test.ts`,
  `structuredMemoryRoutes*.test.ts`, and `chatStatus.test.ts`.
- `MemorySettings.structuredMemory.test.ts` checks the preset control allowlist. Selection and openers are covered in
  `shared/tests/chatMemory.test.ts`, `ChatMemoryPanel.test.ts`, `DefaultChatScreen.controls.test.ts` and
  `CharConfig.emotions.test.ts`. Fine-tuning uses `prompts.test.ts` and `StructuredMemoryPrompts.test.ts`;
  `normalizeCollections.test.ts` covers persisted preset normalization.
- `util/memoryEval.mjs` runs the [evaluation harness](../../../server/src/tests/fixtures/memory/structured/README.md)
  over seeded chats with scripted writer answers and lexical embeddings. Use its section filters for retrieval, token
  and timing comparisons. It does not test real-model recall.
- Focused server and shared:
  `pnpm --silent test:agent memory/structured memoryJobs memoryTasks promptRunner assemble structuredMemoryRoutes normalizeCollections memoryStore lore.test shared/contextReport.test.ts shared/tests/chatMemory.test.ts shared/structuredMemory.test.ts`.
- Focused tab:
  `pnpm --silent test:agent structuredMemory StructuredMemory LogTab MemoryReceiptLine ContextMeter.memory ChatMemoryPanel Chat.interactions DefaultChatScreen.controls CharConfig.emotions src/ts/process/chatStatus.test.ts`.
  The read path has no slow or browser spec of its own. The [slow-test table](../test-harness.md#slow-test-table) lists
  shared-file cases in `promptRunner*.test.ts` and `lore.test.ts`.

## Known Hazards

### Limitations

- A deferred receipt describes its own window. A later flush updates records and leaves that receipt in place. Decision:
  Structured Memory Writer Cost D34.
- `verified` reads assembly's returned prompt. Plugin replacers and `request` triggers run later on every attempt, so
  removed lines still read verified; a provider gathering system entries (Ooba mode) undoes placement. A tag left in a
  kept message (an old echo, a paste) verifies a lost line. Decision: D8, archive.
- An ordinary preview runs the start trigger, whose edits can commit, and counts in `statics.messages`. An
  [OOC preview](../server-generation.md#prompt-job-execution) skips the trigger and uses a detached chat. Decision:
  Structured Memory slice 3c and OOC Session, archive.
- A tab older than the `structuredMemory` kind reads such a report as none and shows an older one.
- The receipt line knows nothing of the hold. On a held chat a newest reply with no receipt still offers record now, and
  the press gets the 409. After the choice an `awaitingAdoption` receipt keeps its words with no button until a run
  replaces it, and Coverage reads it `skipped`. The panel's writer line is right throughout. Decision: Structured Memory
  slice 6c, archive.
- Coverage's gap and leaving rows read the stored greeting and messages, where a send reads processed text: a reply a
  script blanks counts as a turn here, and uncovered history that no longer fits also trims at send time. The panel says
  so, and a preview is the exact form. Decision: Structured Memory D8, archive.
- A press that re-records an event can also record ordinary windows open under its message if the re-record windows
  leave room under `maxWriterWindows`. The shared `pressMemoryRecord` cost preview and confirmation apply
  ([cost preview](rebuild.md#the-cost-preview)). Decision: Structured Memory D3, archive.
- Coverage counts tokens with the tab's scope, whose model settings fall back when a chat's binding is missing, and a
  refresh with unchanged texts does not recount after a tokenizer change.
- Timeline rereads chapters only on `refresh` and after its own chapter actions and edits: a chapter change from another
  tab, or one that lands while another fence keeps the panel read-only, shows on the next `refresh`. Decision: Timeline
  Chapter Synopses C16, 2026-11-18.
- A Timeline search hit opened while a coverage reread is out settles in Read from the held coverage. If that reread
  marks the event retracted, Read keeps no row and shows no notice; the Manage segment lists the event. Decision: owner,
  2026-11-21 (found-issues review): the window is narrow and nothing is lost.
- A test run refuses Plugin models and request triggers that need a tab. It leaves request, diagnostics and job logs.
  Decision: Structured Memory slice 7c, archive.
- A test run replays over the records as they stand, so the window's own changes are already on the pages, and its
  answer can differ from what the run recorded. It costs up to two calls and asks first about neither.
- A custom prompt may leave out `{{slot::rules}}`: `takenBack` still shows in the cast, without the rule that says to
  respect it. The test run lists the slot. `memoryWorkCost` does not know a custom prompt's size.
- A seeded prompt is a copy: a later change of a default frame does not reach it, though a change of a slot's text does.
- A chat whose live pages alone exceed `MEMORY_HEALTH_ROUND_BYTES` lists no flagged page, so it offers Pages instead of
  the Evidence missing tab and its flagged sections have no keep or one-press revert; the page history's revert still
  works. Decision: owner, 2026-11-10, narrowed by Structured Memory Quality and Latency D2.
- The badge is a last observation: memory writes publish nothing, so a writer run or another tab's repair shows at the
  next read. Decision: Structured Memory slice 7e, archive.
- The badge uses report-derived gap and stale exclusions only for the open chat. Without a held report it derives
  staleness from stored stale events and pending repairs. Decision: Structured Memory slice 7e, archive.
- A reload loses the over-cap mark, and only the tab that followed the job holds it. Decision: Structured Memory slice
  7e, archive.
- Gap is the last send's dropped tokens, which a later recording does not rewrite, and a screened reply counts once it
  trims. Decision: Structured Memory slice 7e, archive.
- `overBudgetSections` counts code points, not `memorySectionOverBudget`'s UTF-16 units, so a body with astral
  characters near its budget can read differently.
- A screened reply can stay in the writer's context-only `previous` slot, and a user message strands when the next reply
  is already recorded. Decision: Structured Memory slice 7e, archive.
- Tokenization and cache reads dominate `selectMemory` in long chats. Recounting identical text within selection saved
  little; assembly has counts that selection could reuse. Late lanes can starve at small contexts. Decision: Found
  Issues Decisions, 2026-11-08 ([measurements](../../reports/measurements/server/structured-memory-2026-11-03.md)).
- Measurements of the default lane shares (`STRUCTURED_MEMORY_LANE_SHARES`) cover only the fixture chats. A small share
  can starve a lane's core round. Lending and the timeline's extension can spend what a lane leaves. A preset sets
  shares in `laneShares` under `auto` or token counts in `laneTargets` under `manual`. Decision: Structured Memory
  Recent Timeline D8 (owner, 2026-11-11); shares became a preset setting at the owner's request on 2026-11-12.
- The timeline batch-counts full candidates. In nine-probe medians for 1,000-turn ko/en fixtures (2026-11-12,
  `bb2ede7d6`), on-demand counting saved 91–164 of about 2,600 tokenizer calls and 9–15 ms of about 600 ms at 3,276 and
  6,553 tokens, within run-to-run spread. At 50,000 tokens it saved no calls, and sequential counting could require up
  to 200 network round trips. Small budgets can lose a long on-stage page at the default page share. Decision: Recent
  Timeline D14, 2026-11-11
  ([costs and lane shares](../../reports/measurements/server/structured-memory-timeline-2026-11-11.md)).
- The story date can lag in an unrecorded or undated tail. Only Gregorian dates get distance labels, and a date without
  a year counts as within the past year of the story. See the
  [design review](../../reports/audits/plan-runner/structured-memory-story-dates-2026-11-18.md).
- An `auto` character page adds at most one slot beyond `currentState`, `condition` and `relationships`: the best
  scoring at `pageSimilarity`. With embeddings off, failed or not yet warmed it adds none and reports `cold`; `always`
  shows every slot. Decision: Structured Memory Quality and Latency D4.

### Gotchas

- The evidence lane's older-message search requires lexical overlap and embeds at most `lexicalCandidates` excerpts per
  pass for semantic reranking; sources of retrieved events bypass the lexical gate. The pages lane has similarity as a
  channel of its own. `evidenceItems` in `server/src/prompt/memory/structured/retrieve.ts` owns both evidence paths.
- `eventVectorTexts` is what the writer warms; a retrieval that embeds other text pays for every event again.
- Every number in `RETRIEVAL_LIMITS` is a starting value, and a cosine threshold does not mean the same on every model.
  The stage is the scene page's `participants`, so a named thread waits for them.
- Each reply's stored context report grows with `items` and `excluded`. `lastMemoryManifest` in
  `server/src/data/memoryStore.ts` reads the newest report with an items list, including an empty list.
- Cold records can lose semantic matches for a send. `sendEmbeddings` shares the foreground `recordTexts` allowance
  across selection passes in a job. Deferred texts request silent warming through the task service, including when no
  writer window or ceiling is available. A retrieval and a warmer embedding the same texts at the same time share one
  provider call through the [embedding flights](../memory.md#embedding-flights); query vectors never share with
  documents.
- `readMemoryRecords` parses every live page whole each time it reads the records, including history that prompt
  selection never uses. The store has no page projection for the prompt.
- Writer cast and read path share `pageNamedInTexts` (`pages.ts`): CBS comments removed, then `namesKey` boundaries,
  which `relationshipBody` shares. "Eve" skips "evening", a Hangul, Kana, or Han name keeps its particle ("알이"), and a
  spaced name also matches space-free ("BLUEBIRD"), but "MaryAnn" misses "Mary Ann": add the spaced alias. Lore's
  `fullWordMatching` is no substitute: it splits on spaces and loses particles and punctuation.
- Coverage and Timeline hash cited messages on the main thread. A VM measurement recorded on 2026-11-02 puts the initial
  per-mount cost at about 230 ms for 14 MiB of cited messages. The `memoryMessageHasher` memo avoids hashing unchanged
  sources again. Streaming an uncited reply starts no source hash.
