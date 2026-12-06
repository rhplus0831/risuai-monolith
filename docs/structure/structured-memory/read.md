# Structured Memory Read Path: Lanes, Card, Manifest, Receipts, Panel

## Scope

- Owns Structured Memory prompt selection, lanes and budgets, context reports and previews, receipts, panel tabs and
  health, and prompt fine-tuning with its test run.
- Follow [the area map](README.md) for records, projection, writer, lifecycle, rebuild, page tools and Threads.
  [Memory](../memory.md) owns algorithm and preset selection and the task service, [embeddings](../embeddings.md) the
  embedding processors.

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
- `src/lib/Others/StructuredMemory/PagesTab.svelte`: page reader, editor, search, per-page facts, and flagged sections;
  `readRecord`, `sendChange`, `openAskedEntry`, `sectionReverts`.
- `src/lib/Others/StructuredMemory/FactsTab.svelte` & `MemoryFactHolders.svelte`: knowledge fact manager, filters, and
  holders editor.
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
  `pressMemoryFlush`, and `pressMemoryCompactPreview` ([compaction](page-updates.md#compaction)).
- `src/lib/Others/HypaV3Modal/taskStatusLine.ts`: shared task line; `memoryTaskStatusLine`.
- `src/ts/process/structuredMemory.svelte.ts` supplies the route client and adapters including `memoryReceiptView`,
  `joinMemoryCoverage`, `memoryRunView`, `memoryRunSummaryView`, and `requestMemoryPanelTarget`.
- `src/lib/ChatScreens/MemoryReceiptLine.svelte`: per-message receipt view; `stored`, `view`, `openChange`, `revert`.
- `src/lib/Setting/Pages/StructuredMemoryPrompts.svelte`: preset prompt editor; `tick`, `loadDefaults`, `test`.

## Flows

### The read path

`structuredMemoryStep` reads before the [writer hand-off](writer.md#the-writer-task), including previews and
service-free sends. Without `memoryJob.structuredMemory`, history stays raw and the report omits memory. `loadJobScope`
applies the chat's preset through `chatHypaV3Preset` in `shared/chatMemory.ts`, which documents fallback.

1. `selectMemory` [reconciles](lifecycle.md#reconciliation-and-repairs) readable events with stored messages before
   retrieval. See the `step.ts` header for `coveredMessages` and `recordedMessages`. The greeting is outside the turn
   count. An active unsuppressed citation can cover it after a change. Only a matching citation supplies its text as
   evidence (`rawWindow` in `shared/structuredMemory.ts`, `evidenceItems` in `retrieve.ts`). A chat with
   `firstMessageDisabled` sends no greeting entry, so the read has no greeting source
   ([writer windows](writer.md#the-writers-windows)).
2. Before embedding, `selectMemory` raises `memoryRequiredOverCap` with pages and token counts if required pages exceed
   `requiredCap` or the required frame exceeds the total budget, including in previews and after a gap run.
   `preflightMemoryCard` disables similarity when no enabled optional frame has room.
3. The card enters history as `memo: "supaMemory"`. With `volatileBeforeLastUser`, its volatile part bypasses history so
   it survives chat ranges. Assembly places it after formatting, before the latest user by provenance, else after the
   last memory entry, else at the end. The latest user turn is an entry of its own and automatic cache points skip
   memory entries ([prompt sections](../chat-pipeline.md#invariants)).
4. `trimHistoryToContext` preserves the window and older continue target. See `selectMemory`'s comment for the second
   evidence pass, fallback and empty-card gap. A protected tail that cannot fit fails the send. Only selection's
   `gapTokens` can trigger the writer question. The final token recheck can add report gap tokens and drop entries
   without reselection.

Assembly takes item tags after scripts and `editRequest`, before the final recheck. `verifiedItems` checks surviving
holders and `memoryBlock` indexes them for Preview. Lost or untraced memory makes coverage unknown. Otherwise the
recheck's accounted gap takes precedence, then other raw history loss downgrades covered to unknown. `writerState` uses
selected records and in-hand repair marks. The stage reports `due`. After final writes and before `done`,
`handOffMemory` in `server/src/prompt/runner.ts` checks freshness and due work or a waiting manual start. See
[Threads](threads.md#prompt-visibility-and-quiet-turns) for `on-hold` exclusions and the quiet list.

`readBudget` derives targets from the applied maximum (`resolveLaneTargets`). `flowItems`, `spendLanes`, and
`pageKnowledge` render recent timeline/events and structured `MemoryFact` records (showing on-stage/subject facts while
hiding `suppressed` facts and `contextMode === "never"` subjects/holders; unassigned common facts fall back to `scene`).
Warming lanes follow `structuredMemoryEmbeddingLanes`.

The `retrieve.ts` header owns the story date and its distance labels (`prepareRetrieval`, `storyDateDistance`). The
default `volatileBeforeLastUser` puts all lanes and the anchor in the volatile part. The rule header alone stays in the
prompt prefix. See `normalizeStructuredMemorySettings` for the preset toggle and the `card.ts` header for layout.

The meter and Preview share `MemoryManifest`. Character items list shown slots and exclusion codes without text
(`characterSlots` in `retrieve.ts`). `eventsStatus` keeps `rankEvents`' decision through later passes. Pages shows
verified slots from the newest valid report (`memoryPageSlotsUsed`). Only the meter calls `standingMemoryReport` with
the open chat's [health facts](#the-health-badge) and latest receipt. Its comment explains how newer facts clear a
stored failure. A live task mark replaces pending, recorded or failed on the chip. The label can show `failed` again
when the task ends and health rereads.

### Receipts

`generationInfo.memory` has two writers:

- After a task or `runMemoryRecord` writes memory, `commitWindow` copies the run's `recorded` or `failed` receipt to all
  window replies and preserves other generation info. Memory stays committed on receipt conflict. `MemoryRun.receipt`
  stays authoritative. See [writer files](writer.md#files).
- In `structuredMemoryStep`, `writerNotice` gives the send's reply `notAutomatic` (`awaitingAdoption`, `pluginModel`,
  `requestTrigger`, `localSummarization`) or `skipped` (`writerPaused`). It cannot await a task because no window may be
  due. A later recording replaces `memory`.

`MemoryReceiptLine`'s header owns feed patches, page links and revert. `Chat.svelte` renders it for replies in enabled
Structured Memory chats, including the `mobilechat` and `cardboard` footers. A local send or known job disables revert.
Expanded receipts show input/output counts and `memoryModelLabel`. An existing-page refusal reads contents and uses the
saved title when present.

### The Log

`LogTab` pages newest-first summaries. Pages and expansions name the first page's revision and `logGeneration`
([read routes](records.md#the-read-routes)), and a `changed` refusal of either restarts at cursor 0. Expansion caches
the full row until refresh. First-page totals survive pagination. Otherwise `memoryRunSummaryView` totals loaded runs.
Ratios use input/output tokens and available totals by kind and stage. Recording, flush, chapter/review and issue
filters cover loaded rows. Issues include failures, warnings and failed stages. The `ROWS_PER_WINDOW` mount window and
filter drop expanded details when changed. JSON export reads the whole Log, including stored
[retry prompts](writer.md#a-writer-run).

Cards show kind, trigger, local start time, resolved model with legacy stage fallback, and stage chips. Deferred
receipts and current pending marks distinguish past deferral from waiting work. `RunTokenBreakdown` shows available
input/output ratios. Expanded stages show model, calls, counts, duration, status and input shares, marking estimates.

Contents lookup is best-effort. `memoryEntityResolver` prefers live titles, trash titles, receipt titles, then run
labels. Missing UUIDs show a localized deleted-record label with an id tooltip. Live facts, candidates and warnings open
Pages or focus threads by id, including ended threads. Applied changes to a live or trashed page open it or a diff with
a history id; a deleted page's change is plain text. Unparsed answers stay plain text. `memoryModelLabel` prefers the
current name, then the saved one, with a localized label for missing custom models.

### The memory panel

`hypaV3ModalOpen` mounts the panel. It starts on Pages unless `takeMemoryPanelTarget` names a tab (`Pages`, `Facts`,
`Relationships`, `Threads`, `Held` sequence `beginContentsRead`). Display's `structuredMemoryModalWidth` bounds panel
width; concurrent `readStructuredMemoryContents` share a request by chat/epoch/write count, last departing reader
aborts. Preview runs on demand and ignores stale answers. Other tabs abort on teardown/chat change; `chatEntry(ref)`
supplies preset settings.

The panel and HypaV3 modal use `memoryTranscriptGate` to pin the chat while mounted and call `ensureFullChatLoaded`.
`chatWindow` must hold the transcript and metadata. The gate checks live residency since paging can re-window a pinned
chat ([chat store](../chat-store.md)). Failed or partial loads wait for Try again. The selected tab mounts during
loading and receives `transcriptComplete`. Only Log waits to mount. Until complete, the panel withholds reconciliation,
Coverage, message positions and “message gone” labels, last-send badges, Threads' quiet list, “now” anchor, add and
state changes, Timeline ages, re-record, keep, the orphan sweep and the writer line's record press.

The contents route in `server/src/routes/structuredMemory.ts` is authoritative for `adoption`, `rebuild`,
`recordedLanguage`, `health`, `unsupportedPages` and `heldCandidates`. The panel's header comment owns where the
[adoption choice](lifecycle.md#the-adoption-choice) and reset appear. [Rebuild controls](rebuild.md#a-run) keep the
read-only fence after task end until contents rereads. Releasing read-only also catches record-now work inside a
generation job.

“Apply now” appears for positive `health.pendingPatches` (missing means zero). Without health the panel counts active
marked rows and contents omits `pendingPatchStatus`. That status splits actionable and held events by stored targets
without reading messages ([deferring](page-updates.md#deferring-page-updates)). With holds, the line shows both counts
and explains why when none is actionable. The raw count still controls the button because flushing settles gone targets.
Pressing submits `memoryFlush`, toasts the result and refreshes. The panel's header comment lists what disables it. The
count adds no badge or meter state.

`HeldTab.svelte` lists active and dismissed [Held Candidates](records.md#held-candidates), refreshes the active count
through `onContents`, opens Pages after promotion and opens Timeline for an event.

Coverage and Timeline reconcile route facts against the whole transcript without writes. `joinMemoryCoverage` sets row
priority. Coverage, Timeline Manage and Pages share `GreetingCitation` jumps and repairs. Pages uses provenance to find
citations. Timeline Read offers the jump. `memoryItemsUsed` uses the meter's newest valid report for last-send badges.

### Pages, Timeline, and Threads

The [coverage route](records.md#the-read-routes) returns event facts in storage order at one revision.
`memoryTimelineRows` owns message order and aging. Pages hosts [page tools](pages.md). `open(target)` sets tab `focus`.
`jump(target)` calls `setChatOpen`, then `requestMessageJump` with a message id or `{ greeting: true }`, then closes the
panel.

Pages handles Read, Manage and history targets. For the saved scene's required-lane charge, Manage requests
`sceneBudget=1`. The server counts with the bound model and uses the tab's matching descriptor for Plugin. Counting
failure still returns the record.

- Pages and Timeline Read call `findStructuredMemory` through `memoryTextSearch`, which checks chat, refresh and trimmed
  draft before installing results. Hits open Pages or open or reveal an event in Timeline. See
  [read routes](records.md#the-read-routes) for bounds.
- `/find?page=...` joins knowledge facts, relationship shifts, threads and events. `PagesTab.svelte` shows per-page
  facts, navigates `kind: "fact"` hits to `FactsTab`, and rejects stale answers. `FactsTab.svelte` manages
  `factAdd`/`factEdit`/ `factLock`/`factSuppress`/`factKeep`/`factRelease`/`factDelete`.

`MemoryPageShifts.svelte` groups the already-loaded page mention events by counterparty without more requests. It shows
latest incoming/outgoing changes, filters, sorting, optional notes and expandable chronological history. Six rows
precede show-all. `MemoryOneHop.svelte` offers a responsive neighborhood view with measured curves on wide screens and
stacked clusters on mobile. Both link event history to Timeline and missing pages stay unlinked.

`RelationshipsTab.svelte` reads contents, `/relationships`, and `/relationship-standings`, aborting superseded reads and
accepting only current chat replies. `MemoryRelationshipGraph.svelte` provides filters (including minimum event shifts,
which leaves current-standing-only pairs behind when set above 0), node dragging, pan/zoom and separated node/pair
inspectors (Current standing vs Relationship shifts, plus unlinked name-only entries in the node inspector).
`relationshipGraph.ts` owns shared grouping, filtering, sorting, `standingsForPage` and deterministic force layout. SVG
projection uses screen pixels so font sizes and rounded direction pills remain constant during zoom; mutual directions
take separate curved paths, and standing-only page pairs render as dashed edges without inflating shift counts. Pointer
selection remembers the down target through pointer capture. Page targets can preselect a node.

`MemoryEntryList.svelte` renders each typed page's entry slots (`allowedEntrySlots`) in Read and Manage. Manage supports
item edits, optional page/thread links, locks, evidence keeps, preservation, release, and deletion. The 500-character
warning is advisory; user edits allow 4,000 characters. Search hits highlight and scroll to `entryId`, and history and
Log show entry labels.

In `PagesTab.svelte`, character pages render `MemoryPage.relationships` as per-target rows in Read and Manage (plus
target linking for `kind: "name"` rows, lock/delete/release controls, `unsupported` Keep/Revert resolution, and a
non-blocking warning badge from `relationshipStandingWarningChars` without applying preset writer caps). Receipt lines
(`MemoryReceiptLine.svelte`) and Log applied changes format `heading: "relationships"` with `relationshipTarget`.

Timeline pages bounded coverage newest-first at one revision. A jump can keep paging until its event appears. Read
fetches stories by loaded event id, keeps titles on failure and preserves valid dates without time text. Manage rereads
open events and checks the editor base. Timeline and Log share `MemoryEventFacts` and `storyTimeText`. Facts localize
headings and resolve page/thread references through maps or resolvers. An open callback links live records.

Manage confirms [retracted-event deletions](records.md#the-remove-route) and warns about lost message or greeting
coverage. The bulk orphan sweep sends `orphans: true` in revision-bound `MEMORY_REMOVE_EVENTS_MAX` batches. The server
skips events citing any messages it still holds. A partial transcript allows only individual removals, each with a
warning.

Timeline Read joins chapters, story, and coverage. It checks `memoryChapterOutOfDate` at a shared revision after all
members of that chapter are loaded or coverage is exhausted. `pressMemoryChapters` requires memory on. A batch checks
`/chapters/cost` and asks before two or more calls. Remake sends directly. After either action, the newest applicable
chapters read releases the controls.

See [Threads](threads.md) for panel targets, quiet-thread reports, composer reminders, and review.

### The Evidence missing tab

The panel lists Evidence missing when health counts flagged sections or the tab is selected. Without health, a notice
marks counts unknown and the page count still controls listing ([size limit](#limitations)). `PagesTab` filters its tree
by `unsupportedPages` and owns selection and section display. Accepted contents update the count through `onContents`
without a second request.

Keep sends `sectionKeep` with `preserve` checked by default. `keepAll` chains answer revisions. `sectionReverts` offers
a [revert](records.md#the-revert-route) when the heading's latest standing entry is a revertable writer change whose
event was retracted or deleted and the section remains flagged. See
[retraction and edits](lifecycle.md#retraction-and-edits).

### Panel edits

Pages serializes revision-bound [edits](records.md#the-edit-route). `sendChange` owns the optimistic copy and refusal
recovery. A [new page](pages.md#a-persons-page) uses the contents revision even with no open page. Accepted edits
advance it before rereads. Read-only keeps the draft and disables Save until a reread checks its base.

Timeline uses the coverage revision for text changes and repairs. Covered requests have a 30 s bound after sign-in
through the response body. A timed-out edit rereads before enabling controls because it may have committed.
[Read route deadlines](records.md#the-read-routes)

Settings writes chat overrides with `setChatMeta` in `src/ts/storage/chatStore.svelte.ts` and owner's
[writer instructions](writer.md#pages-and-calls) with `updateCharacter` in `src/ts/storage/characterStore.svelte.ts`.

### The writer line

`memoryWriterNotice` documents priority across contents, settings and newest receipt. Contents overrides the receipt
reason with `writerBlockingReason` from `jobMemoryBlockingReason` as of the read, using the binding without reading
messages. An unresolved binding omits it. The panel and receipt line share `pressMemoryRecord`.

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

`runMemoryTest` handles `memoryTest` with record admission, then detached writer checks. The chat slot and rebuild lock
protect it without a writer lease. See `testRun.ts` for replay and `createMemoryTaskHost` in
`server/src/prompt/memory/memoryTaskHost.ts` for detached capabilities. `dryRun` validates page changes. `done.result`
carries `StructuredMemoryTestResult` from `shared/structuredMemory.ts`. It shares receipt model and token helpers, and
stays visible during best-effort title lookup for existing-page refusals. See `pressMemoryTest` for missing results.

### Reply screening

`memoryScreenReason` filters stored message text from writer windows without changing history or existing event
coverage. `WriterCadence` carries its lists, and the ceiling is found before screening, so pressing a screened reply
still confirms earlier text; a manual re-record can include screened sources while an automatic start leaves the mark.
Rebuild planning, cost preview and test runs use the screened-window rules. The `window.ts` header owns their ordering.
For the cost preview's preset lookup, see [writer State](writer.md#state).

### The health badge

`memoryHealthStates` documents badge priority for open and pinned Structured Memory chats with memory on, including the
open chat's preset gap threshold. `watchChatVisibility` rereads health when an observed task ends in the open chat
because tasks leave no report. `lastRunFailed` uses the send's `writerFailing` rule and only feeds
[the meter](#the-read-path). Contents' health feeds [the writer line](#the-writer-line). See the
[health route](records.md#the-read-routes) and its
[measurement](../../reports/measurements/server/structured-memory-health-read-2026-11-03.md).

`noteJobDone` marks a chat on `memoryRequiredOverCap`, including a followed preview error, and clears that chat's mark
on `done` with a message id. `DefaultChatScreen` shows health beside the meter even with the meter off. Pressing opens
the panel. In `src/lib/SideBars/chatStatus.ts`, `groupHealthState` uses `MEMORY_HEALTH_STATES` for character and folder
badges, and `CHAT_STATUS_PRIORITY` keeps health below unseen replies.

## State

- The read path uses [Structured Memory records](records.md#state) without storing its own.
- Each `laneSplit` mode ignores the other's settings. Switching preserves `laneTargets` and `laneShares` so switching
  back shows the previous values. The reply's `generationInfo.context` holds the report and its `lanes` targets.
  `generationInfo.memory` holds its [receipt](#receipts).
- Panel rows derive from the held chat and route answers. A Pages edit or read answer replaces the tab's copy.

## Coupling

- The read uses HypaV3's `trimHistoryToContext`. See [algorithm selection](../memory.md#selection-in-assembleprompt) and
  [memory task fences and warming](../memory.md#background-memory-task).
- [Context report](../chat-pipeline.md#context-report) owns shared parsing and assembly accounting.
- `src/lib/Setting/Pages/MemorySettings.svelte` resolves its maximum with `resolveHypaV3Budget` and lane targets with
  `resolveLaneTargets`, as `readBudget` does, for its lane bar, amounts and timeline strip.
- The panel uses the [read](records.md#the-read-routes) and [edit](records.md#the-edit-route) routes.
  [The writer's commit](writer.md#the-writer-task) writes recorded and failed window receipts.

## Invariants

- Already-recorded sources gate writer windows. Prompt selection removes history by coverage and trim.
- The memory budget bounds admission to `items`. `sendManifest` caps `excluded` through `reportedMemoryExclusions` and
  carries the full count in `excludedTotal`.
- For coverage, positions and retrieval eligibility, `coveredMessages` and `prepareRetrieval` skip non-object `sources`
  entries and use valid anchors from the same native row. They leave the stored row intact.
- `memory_runs` is authoritative. Display receipts never drive recording. `memoryReceiptView` handles absent or unknown
  stored values.

## Recipes

- Add Memory settings controls for preset fields with readers. Update the editable-control list in
  `MemorySettings.structuredMemory.test.ts`.
- For a writer slot, update `ANALYSIS_SLOT_NAMES` or `PATCH_SLOT_NAMES`, `REQUIRED_SLOT_NAMES` if a frame must quote it,
  and the matching builder in `server/src/prompt/memory/structured/prompts.ts`. Update
  `language.structuredMemory.settings.promptGuide` in `src/lang/en.ts` if the slot is exposed to a custom frame.
- Add a new tab's lazy component to `tabLoaders` and its entry to `TABS`; the component takes `MemoryPanelTabProps`.
  Filter conditional tabs in `tabs`, keeping the selected tab listed.
- Add stored-code labels for panel or receipt display to `memoryText.ts`. Accept any stored shape in `memoryRunView` and
  `memoryReceiptView`.

## Tests

- `structured/lanes.test.ts` and `card.test.ts` use plain values and a fake tokenizer. `structured/retrieve.test.ts`
  uses a vector cache with a scripted embedding provider and covers unreadable event fields and non-object sources.
  `structured/pages.test.ts` covers `pageNamedInTexts` boundaries.
- `assemble*.test.ts` fakes `memoryJob.structuredMemory`. `memoryJobs*.test.ts` and `promptRunner*.test.ts` cover the
  send, preview and command boundary on a real stack. `contextReport.test.ts` checks the stored report parser.
- `structuredMemoryRoutes*.test.ts` uses a second connection to poison a stored run body that a route must skip.
  `structuredMemory.test.ts` covers tab adapters and revision restarts. `StructuredMemoryPanel*.test.ts` mounts the
  panel and App with fake timers and scripted `authFetch`; `TimelineTab.test.ts` drives the Timeline request bounds.
- `structured/facts.test.ts` covers `applyEventFacts`, `promptFacts`, and holderless fact retrieval. `LogTab.test.ts`,
  `StructuredMemoryPanel.facts.test.ts`, `StructuredMemoryPanel.threads.test.ts`, `MemoryReceiptLine.svelte.test.ts`,
  `ContextMeter.memory.svelte.test.ts`, `memoryStore.test.ts`, `structuredMemoryRoutes*.test.ts`, and
  `chatStatus.test.ts` cover panel tabs, receipts, meter, and health.
- `MemorySettings.structuredMemory.test.ts` checks the preset control allowlist. Selection and openers are covered in
  `shared/tests/chatMemory.test.ts`, `ChatMemoryPanel.test.ts`, `DefaultChatScreen.controls.test.ts` and
  `CharConfig.emotions.test.ts`. Fine-tuning uses `prompts.test.ts` and `StructuredMemoryPrompts.test.ts`;
  `normalizeCollections.test.ts` covers persisted preset normalization.
- `util/memoryEval.mjs` runs the [evaluation harness](../../../server/src/tests/fixtures/memory/structured/README.md)
  over seeded chats with scripted writer answers and lexical embeddings. Use its section filters for retrieval, token
  and timing comparisons. It does not test real-model recall.
- Focused server and shared:
  `pnpm --silent test:agent memory/structured memoryJobs memoryTasks promptRunner assemble structuredMemoryRoutes normalizeCollections memoryStore shared/contextReport.test.ts shared/tests/chatMemory.test.ts shared/structuredMemory.test.ts`.
- Focused tab:
  `pnpm --silent test:agent structuredMemory StructuredMemory LogTab MemoryReceiptLine ContextMeter.memory ChatMemoryPanel Chat.interactions DefaultChatScreen.controls CharConfig.emotions src/ts/process/chatStatus.test.ts`.
  The read path has no slow or browser spec of its own. The [slow-test table](../test-harness.md#slow-test-table) lists
  a shared-file case in `promptRunner.test.ts`.

## Known Hazards

### Limitations

- A deferred receipt describes its own window. A later flush updates records and leaves that receipt in place. Decision:
  Structured Memory Writer Cost D34.
- `verified` checks assembly's prompt before each attempt's plugin replacers and `request` triggers, so removed lines
  can stay verified. Collecting system entries in Ooba mode undoes placement. A surviving tag in an echo or paste
  verifies a lost line. Decision: D8, archive.
- An ordinary preview runs the start trigger, whose edits can commit, and counts in `statics.messages`. An
  [OOC preview](../server-generation.md#prompt-job-execution) skips the trigger and uses a detached chat. Decision:
  Structured Memory slice 3c and OOC Session, archive.
- A tab older than the `structuredMemory` kind reads such a report as none and shows an older one.
- On a held chat the receipt line offers record now for a newest reply with no receipt. The press gets 409. After the
  choice, `awaitingAdoption` keeps its text without a button until a run replaces it. Coverage reads it `skipped`. The
  writer line tracks the hold throughout. Decision: Structured Memory slice 6c, archive.
- Coverage's gap and leaving rows use stored messages and greeting. A reply blanked by a script still counts here, and
  over-budget uncovered history trims at send time. The panel explains this and preview shows the processed form.
  Decision: Structured Memory D8, archive.
- A press that re-records an event can also record ordinary windows open under its message if the re-record windows
  leave room under `maxWriterWindows`. The shared `pressMemoryRecord` cost preview and confirmation apply
  ([cost preview](rebuild.md#the-cost-preview)). Decision: Structured Memory D3, archive.
- Coverage counts tokens with the tab's scope, whose model settings fall back when a chat's binding is missing, and a
  refresh with unchanged texts does not recount after a tokenizer change.
- Timeline rereads chapters only on `refresh` and after its chapter actions and edits. Other-tab changes and changes
  during another read-only fence appear at the next `refresh`. Decision: Timeline Chapter Synopses C16, 2026-11-18.
- Timeline Read opens a search hit from held coverage. If an in-flight reread marks it retracted, the row disappears
  without notice and Manage still lists it. Decision: owner, 2026-11-21, found-issues review (narrow window, no loss).
- A test run refuses Plugin models and request triggers that need a tab. It leaves request, diagnostics and job logs.
  Decision: Structured Memory slice 7c, archive.
- A test run uses current records, including the window's page changes, so answers may differ. It makes up to two calls
  without asking.
- A custom prompt can omit `{{slot::rules}}`, leaving `takenBack` in the cast without its rule. The test run lists the
  slot. `memoryWorkCost` lacks the custom prompt size.
- Seeded prompts keep their copied default frame and receive later slot text changes.
- Above `MEMORY_HEALTH_ROUND_BYTES` in live pages alone, contents set `unsupportedPagesUnavailable` and the panel offers
  Pages without the flagged-page list, keep or one-press revert. Page history still offers revert. Decision: owner,
  2026-11-10, narrowed by Structured Memory Quality and Latency D2.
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
- Default `STRUCTURED_MEMORY_LANE_SHARES` measurements cover fixtures only. Small shares can starve a core round.
  Lending and timeline extension use leftovers. Presets set `laneShares` for `auto` and token `laneTargets` for
  `manual`. Decision: Structured Memory Recent Timeline D8 (owner, 2026-11-11). Shares became a preset setting at the
  owner's request on 2026-11-12.
- The timeline batch-counts full candidates. In nine-probe medians for 1,000-turn ko/en fixtures (2026-11-12,
  `bb2ede7d6`), on-demand counting saved 91–164 of about 2,600 tokenizer calls and 9–15 ms of about 600 ms at 3,276 and
  6,553 tokens, within run-to-run spread. At 50,000 tokens it saved no calls, and sequential counting could require up
  to 200 network round trips. Small budgets can lose a long on-stage page at the default page share. Decision: Recent
  Timeline D14, 2026-11-11
  ([costs and lane shares](../../reports/measurements/server/structured-memory-timeline-2026-11-11.md)).
- The story date can lag in an unrecorded or undated tail. Only Gregorian dates get distance labels, and a date without
  a year counts as within the past year of the story. See the
  [design review](../../reports/audits/plan-runner/structured-memory-story-dates-2026-11-18.md).
- An `auto` character page always offers `currentState` and unsuppressed condition entries, while `identity` requires
  `pageSimilarity`. `auto` `location`, `faction`, `item`, and `concept` pages offer standard prose plus up to eight
  matched entries (by pin, cast link, label mention, or similarity; ranked by pin, cast link, similarity, then recency,
  same as non-condition character entries). `always` pages offer all standard prose and entries (relationships stay
  filtered), and legacy non-slot headings on typed pages are ignored on read.
- The seven manifest slots report inclusion or empty, filtered, cold, and not-matched reasons. Suppressed-only slots are
  omitted from those reports. Entry vectors and target labels resolve titles only from visible pages, so `never` titles
  cannot appear through an entry link.

### Gotchas

- The evidence lane's older-message search requires lexical overlap and embeds at most `lexicalCandidates` excerpts per
  pass for semantic reranking; sources of retrieved events bypass the lexical gate. The pages lane has similarity as a
  channel of its own. `evidenceItems` in `server/src/prompt/memory/structured/retrieve.ts` owns both evidence paths.
- `eventVectorTexts` is what the writer warms; a retrieval that embeds other text pays for every event again.
- Every number in `RETRIEVAL_LIMITS` is a starting value, and a cosine threshold does not mean the same on every model.
  The stage is the scene page's `participants` and visible `placePageId`, so a named thread waits for them, and 1-hop
  `foundPages` links follow `page.links`, `pinned` structured page relationships, and unsuppressed nonblank entries with
  a `targetPageId`, for one hop only.
- Each reply's stored context report grows with `items` and `excluded`. `lastMemoryManifest` in
  `server/src/data/memoryStore.ts` reads the newest report with an items list, including an empty list.
- Cold records can lose semantic matches for a send. `sendEmbeddings` shares the foreground `recordTexts` allowance
  across selection passes in a job. Deferred texts request silent warming through the task service, including when no
  writer window or ceiling is available. A retrieval and a warmer embedding the same texts at the same time share one
  provider call through the [embedding flights](../embeddings.md#embedding-flights); query vectors never share with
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
