# Structured Memory Read Path: Lanes, Card, Manifest, Receipts, Health

## Scope

- Owns Structured Memory prompt selection, lanes and budgets, context reports and previews, receipts, health, and prompt
  fine-tuning with its test run.
- Follow [the panel](panel.md) for the memory panel's tabs, edits, writer line and Log, and [the area map](README.md)
  for records, projection, writer, lifecycle, rebuild, page tools and Threads. [Memory](../memory.md) owns algorithm and
  preset selection and the task service, [embeddings](../embeddings.md) the embedding processors.

## Files

- `server/src/prompt/memory/structured/lanes.ts`: budget sharing; `readBudget`, `spendLanes`, `LaneItem`, `rawWindow`.
- `server/src/prompt/memory/structured/retrieve.ts` prepares and ranks candidates with `prepareRetrieval`,
  `retrieveLanes` and `RETRIEVAL_LIMITS`. `recordVectorTexts` and `eventVectorTexts` also supply background warming.
- `server/src/prompt/memory/structured/pages.ts` shares page filters and vector text with the writer's
  `changedSectionTexts`.
- `server/src/prompt/memory/structured/card.ts`: card rendering and reservation, every lane's lines counted at once
  without tracking tags or per-line framing; `buildMemoryCard`, `RequiredOverLimit`, `pageLine`, `itemTag`,
  `stripCardItemTags`.
- `server/src/prompt/memory/structured/placementState.ts` defines process-local placement metadata, line hashes and
  policy defaults (`DEFAULT_PLACEMENT_POLICY`, `PlacementSnapshot`, `createPlacementStore`, `estimateCacheExpiry`),
  including `precedingPrefixHash` for an explicit `memory` card before history under snapshot lore coordination.
- `server/src/prompt/memory/structured/placement.ts`: committed `longTerm` prefix reuse, dynamic-slot `midTerm`
  rendering, lane order stabilization, low-water compaction, over-budget staged-candidate exclusion
  (`maximum - reservedTokens`), and preceding-cache-break coalescing (`coalescePendingLongTerm`, preserving affordable
  timeline details and `rawBuffer` without `lowWaterRatio` or `flowLowWaterCount` eviction); `buildPlacedMemoryCard`,
  `stabilizeLaneOrders`.
- `server/src/prompt/memory/structured/dynamicItems.ts`: the dynamic part as single records for a section that sends
  only changes; `pageParts`, `memoryDynamicSelection`, `memoryDynamicRecords`, `planMemoryDynamicUpdate`,
  `renderMemoryDynamicBase`, `shownMemoryTags`.
- `shared/dynamicCompaction.ts`: when that section is compacted; `DynamicCompactionPolicy`,
  `resolveDynamicCompactionPolicy`, `reachedDynamicLimits` ([limits](#dynamic-section-compaction)).
- `server/src/prompt/memory/structured/rawBuffer.ts`: contiguous covered raw history buffering and pressure-first
  yielding; `selectRawBuffer`, `firstRawAnchorId`, `yieldBufferedCovered`.
- `server/src/prompt/memory/structured/step.ts`: a send's read selection; `readMemoryRecords`, `MemoryRecords`,
  `readEntries`, `selectMemory`, `selectMemoryWithCoalesce` (returning optional `coalesce` and `retrim`), `writerState`,
  `sendManifest`.
- `server/src/prompt/assemble.ts`: job-side selection, placement and report; `structuredMemoryStep`, `takeItemTags`.
- `server/src/prompt/memory/structured/testRun.ts`: detached writer command; `runMemoryTest`.
- `shared/contextReport.ts`: report contract; `ContextReport.memory` (including `placement`),
  `reportedMemoryExclusions`, `CONTEXT_MEMORY_EXCLUDED`.
- `src/ts/process/index.svelte.ts`: preview entrypoint; `previewChatReport`. `shared/jobs.ts`: preview result contract;
  `GenerationPreviewResult`.
- The panel's coordinator and tab components are listed in [the panel guide](panel.md#files).
- `src/lib/ChatScreens/ContextMeter.svelte` displays the standing report and task status.
  `src/ts/process/chatStatus.svelte.ts` owns health observations; `watchChatVisibility`, `memoryHealthStates`.
- `src/lib/Others/StructuredMemory/MemoryManifest.svelte`: shared report view; `Props`, `writerReasonText`.
- `src/lib/Others/StructuredMemory/memoryText.ts` supplies localized codes, `memoryModelLabel`, `memoryEntityResolver`,
  and token formatting.
- `src/lib/Others/StructuredMemory/memoryRecordPress.ts`: command presses; `pressMemoryRecord`, `pressMemoryTest`,
  `pressMemoryFlush`, and `pressMemoryCompactPreview` ([preview](page-updates.md#compaction-preview)).
- `src/lib/Others/HypaV3Modal/taskStatusLine.ts`: shared task line; `memoryTaskStatusLine`.
- `src/ts/process/structuredMemory.svelte.ts` supplies the route client and adapters including `memoryReceiptView`,
  `joinMemoryCoverage`, `memoryRunView`, `memoryRunSummaryView`, and `requestMemoryPanelTarget`.
- `src/lib/ChatScreens/MemoryReceiptLine.svelte`: per-message receipt view; `stored`, `view`, `openChange`, `revert`.
- `src/lib/Setting/Pages/StructuredMemoryPrompts.svelte`: preset prompt editor; `tick`, `loadDefaults`, `test`.

## Flows

### The read path

`structuredMemoryStep` reads the job's records through `memoryJob.structuredMemory` before the
[writer hand-off](writer.md#the-writer-task), including previews and sends without background tasks. `loadJobScope`
applies the chat's preset through `chatHypaV3Preset` in `shared/chatMemory.ts`, which documents fallback.

1. `selectMemory` [reconciles](lifecycle.md#reconciliation-and-repairs) readable events with stored messages before
   retrieval. See the `step.ts` header for `coveredMessages` and `recordedMessages`. The greeting is outside the turn
   count. An active unsuppressed citation can cover it after a change. Only a matching citation supplies its text as
   evidence (`rawWindow` in `shared/structuredMemory.ts`, `evidenceItems` in `retrieve.ts`). A chat with
   `firstMessageDisabled` sends no greeting entry, so the read has no greeting source
   ([writer windows](writer.md#the-writers-windows)).
2. Before embedding, `selectMemory` raises `memoryRequiredOverCap` with pages and token counts if required pages exceed
   `requiredCap` or the required frame exceeds the total budget, including in previews and after a gap run. Individual
   lines and character fragments strip line-leading `[m:...]` tracking tags and subtract per-message framing overhead so
   preflight, selection, and final recheck agree on actual sent tokens. `preflightMemoryCard` disables similarity when
   no enabled optional frame has room.
3. The card enters history as `memo: "supaMemory"`. With a template `dynamic` card (`useDynamicSlot`), `longTerm` sits
   in the `memory` card (omitted when empty; `RULE_HEADER` leads the first populated tier), while `midTerm`
   (`Ongoing details:`) and `volatile` land at the first `dynamic` card as its [section](#dynamic-section-placement), or
   as they are (`midTerm → lore tail → volatile`) when no section fits. Without a `memory` card, assembly places an
   implicit `longTerm` prefix once before history and `dynamic`. See [prompt sections](../chat-pipeline.md#invariants)
   for `automaticCachePoint`.
4. `selectRawBuffer` retains a contiguous covered suffix before `window.start` up to `rawBufferMaxTokens` while keeping
   `windowTurns` unchanged. Buffered covered entries stay out of `evidence` and yield oldest-first under pressure
   without adding `gapTokens`. `trimHistoryToContext` preserves the window and continue target; only selection's
   `gapTokens` triggers the writer question. Final recheck can drop entries and add report gap tokens without
   reselection.

Assembly removes item and fragment tags after scripts and `editRequest`, before the final recheck, and reconciles
`memoryPlacement` so only surviving untouched prefix items/fragments and the surviving raw anchor are committed after a
successful non-preview, non-OOC send (`server/src/prompt/runner.ts`). `verifiedItems` checks surviving holders
(narrowing `slots.included` and marking `card: "partial"` on partial fragment drops) and `memoryBlock` indexes them for
Preview. Lost or untraced memory makes coverage unknown. Otherwise the recheck's accounted gap takes precedence, then
other raw history loss downgrades covered to unknown. `writerState` uses selected records and in-hand repair marks. The
writer stage, when present, reports a notice reason, `due` or `notDue`. After final writes and before `done`,
`handOffMemory` in `server/src/prompt/runner.ts` checks freshness and due work or a waiting manual start. See
[Threads](threads.md#prompt-visibility-and-quiet-turns) for `on-hold` exclusions and the quiet list.

`readBudget` derives targets from the applied maximum (`resolveLaneTargets`). `spendLanes` handles the core round,
lending and timeline extension. `flowItems` offers full lines and titles. A full timeline line can satisfy an evidence
dependency on an event and removes that event's exclusion. A title alone does neither. During batch compaction,
`trimOverflowPrefixFlow` trims oldest prefix `flow` items to low-water headroom and re-runs `spendLanes` over the
surviving timeline set so retrieved `events` previously deduplicated against `fullFlow` are re-evaluated. Background
warming uses `structuredMemoryEmbeddingLanes` even if a small send floors a positive share to zero.

On prefix reuse, `maxSeenPrefixFlowId` keeps the timeline boundary fixed while `seenPrefixFlowIds` tracks eligible
candidates through that boundary on the latest send, including those skipped for budget. A hidden or stale event leaves
this list. If it returns inside the span, selection reconsiders it during a rebuild. Newer events can still appear in
the volatile block until the next batch.

The `retrieve.ts` header owns stable `Turn N` labels (precomputed once per send via `completedTurnsByEntry`), absolute
per-event story dates, and the single trailing `Current point` anchor (`prepareRetrieval`, `formatStoryDate`). With a
template `dynamic` card (`useDynamicSlot`), `buildPlacedMemoryCard` pins and validates only `longTerm` in the cached
prefix while emitting the latest `midTerm` selection into the dynamic slot on every turn: `midTerm` edits, additions, or
deletions leave `longTerm` and preceding lore snapshots untouched without compacting the timeline or force-trimming
`rawBuffer`, while actual `longTerm` rebuilds or estimated TTL expiry coalesce maintenance onto one turn. Staged
`longTerm` candidates exceeding the optional budget (`maximum - reservedTokens`) are excluded from pending flush counts
and token totals across all `loreCacheMode` settings (`off`, `split`, `snapshot`) so un-admittable items cannot loop
rebuilds; affordable candidates keep normal flush thresholds and TTL expiry, while `intervening_prefix_changed` remains
snapshot-only with an explicit pre-history `memory` card. Pre-history cards ahead of `lorebook`/`memory` format before
initial selection so a real prefix change reclaims retained lore and `longTerm` space before budget rejection; if a
later snapshot `prefixChanged` frees lore tokens before history emission without a fresh `coalesce`, assembly calls
`retrim` (leaving post-merge growth to the final recheck). Committed `pages#longTerm` character fragments record
metadata-only `characterLongTerm` (`{ identity, abilityIds }`, never raw text); `resolveRetainedCharacterLongTerm`
re-verifies live visible `auto` pages against `rawHash` so off-stage characters and inactive abilities stay pinned until
compaction, while edits, suppressions, deletions, `never`/`always` flips, or zero `pages` target invalidate immediately
(`longTerm_changed`). Newly matched `identity` or `abilities` on a pinned character stage into `volatile` as
`#longTermStaged` until the next rebuild. The runner sets the TTL to the main connection's
[assumed cache lifetime](../llm-requests.md#provider-caching-and-tool-replay) and commits the start of the send's last
reply request as `committedAt`, as providers count from there. Character pages split across `CHARACTER_LONG_TERM_SLOTS`,
`CHARACTER_MID_TERM_SLOTS`, and `CHARACTER_DYNAMIC_SLOTS` in split mode and remain single-line when `useDynamicSlot` is
false. See `preferDynamicSlot` / `ignoreDynamicSlotPreference` in [chat pipeline](../chat-pipeline.md#invariants) for
mismatch enforcement and the `card.ts` header for layout.

The meter and Preview share `MemoryManifest`, including [slot reports](#page-selection-and-slot-reports). `eventsStatus`
keeps `rankEvents`' decision through later passes. Only the meter calls `standingMemoryReport` with the open chat's
[health facts](#the-health-badge) and latest receipt. Its comment explains how newer facts clear a stored failure. A
live task mark replaces pending, recorded or failed on the chip. The label can show `failed` again when the task ends
and health rereads.

### Dynamic section items

`MemorySelected.dynamic` holds what `midTerm` and `volatile` show as one item per record: a relationship, list entry,
section, fact, event, excerpt or thread, keyed by record id. `currentPoint` stays apart because it changes every turn.
`retrieve.ts` attaches a page's records to its line or fragment (`LanePart`), and `card.admitted` carries them past
spending. `planMemoryDynamicUpdate` compares them with the committed [section](../chat-pipeline.md#files):

- An item the selection lacks is checked against the records (`MemoryRecordState`). Unchanged, it stays as sent.
  Changed, its current text goes into the patch. Ended by the writer, it is marked removed.
- An event keeps its fullest sent form, so leaving the key-line window or changing lanes adds nothing.
- `rebuild` is `revoked` when any sent version, replaced ones included, may not be sent again: a record a person deleted
  or whose creation they reverted (told from the writer's removals by page history), `suppressed`, `never`, trash, a
  common fact made secret, or a source message changed, disabled or gone. Text the page still shows stands without its
  event, as on the card.
- Sections have no id, so a version keeps each text it used. For one no longer shown, `sectionStands` reads the page
  history from the change that replaced it: any later deletion by a person counts, whatever was written since, and so
  does a `suppressed` mark. The newest version also needs a rebuild when the bounded history lost those changes.
- `rebuild` is `promoted` when a held record settled into `longTerm`, and `budget` when `stable`, the current point and
  the section together pass the memory maximum.
- `rebuildItems` is the current selection alone. If item names push it past the maximum, the last admitted optional
  records go. Required ones never do: the answer is then the card's `RequiredOverLimit`, and the card, which did fit,
  can still be sent. `shownMemoryTags` names the manifest tags a section really shows.
- A relationship kept by name (a legacy line or a `name` target) is no item while a `never` page has that name, in the
  trash too (`MemoryRecords.trash`). Any other trashed page takes back each name no live page has or holds in a longer
  one (`pagesMeant`). The split card leaves it out too (`toldRelationships`).

### Dynamic section placement

Assembly sends the first `dynamic` card's lore and memory as a section: a base, then a numbered patch per send that
changed something. `planDynamicPlacement` replans it as the prompt settles, always from the one the chat's last
successful send committed.

- Text sent in front of the card, after hooks and the final recheck, that is not that send's (`DynamicSection.front`)
  rebuilds the section (`prefixChanged`), so growing history there does every turn. History trimmed behind it does not.
- History is trimmed first. If the prompt and its tools still do not fit, the section is compacted (`context`), then
  given up for the card's own parts: before the hooks, and in place after them unless one changed it.
- The runner commits after a successful send whose final prompt holds every entry in order (`findDynamicEntries`). Else
  the next send composes a new one, as after a restart, epoch change or chat invalidation. Previews and OOC commit
  nothing.
- A person's compaction (`compact`): [chat screen](../chat-screen.md#dynamic-section-compaction).

### Dynamic section compaction

`planDynamicSection` measures the committed section with this send's patch (`measureDynamicSection`, in the main model's
tokens) and rebuilds it once any limit of the `DynamicCompactionPolicy` is reached.

| Setting         | Reached when                                                                           | Default |
| --------------- | -------------------------------------------------------------------------------------- | ------: |
| `patchCount`    | that many patches follow the base                                                      |      20 |
| `itemChanges`   | one item was replaced, removed or brought back that often                              |       5 |
| `stalePercent`  | replaced and removed texts, each sent version once, are that share of all its tokens   |      20 |
| `patchTokens`   | the patches hold that many tokens                                                      |  10,000 |
| `onCacheExpiry` | on, and [`assumedCacheTtlMs`](../llm-requests.md#provider-caching-and-tool-replay) ran |      on |

- The defaults are starting points, not measured per model
  ([one session](../../reports/measurements/server/dynamic-section-session-2026-12-23.md)). `null` turns a limit off.
  `DynamicRequiredRebuild` reasons (`revoked`, `promoted`, `budget`) apply whatever the policy says.
- `chatDynamicCompactionPolicy` (`shared/chatMemory.ts`) gives the base: the memory preset's
  `structured.dynamicCompaction` while the chat runs Structured Memory, the defaults for any other chat, lore-only ones
  included. `mainDynamicCompactionPolicy` (`server/src/llm/request.ts`) puts the main connection's `dynamicCompaction`
  over it on every send.
- A connection stores only what it sets itself. An absent field inherits and `null` does not, so keep both through any
  copy. Neither record's settings enter the memory task fingerprint.

### Page selection and slot reports

- `prepareRetrieval` uses the scene's participants and visible `placePageId` as the stage, even if the scene itself is
  `never`. The cast includes visible pages on stage, named in recent text, one link away, or `always`. `foundPages`
  follows `page.links`, shown entries' `targetPageId`, and pinned, shown page relationships once. Similarity alone can
  find a page but does not extend the cast.
- The required lane offers the scene unless `never`, then all `always` pages with their shown prose and entries. Both
  page lanes filter relationships and show the legacy sections `standsAsSection` admits. A `never` page supplies no
  target title for entry vectors or labels.
- On an `auto` character, `currentState`, shown `condition`, and `onStage` `identity` qualify directly; off-stage
  `identity` needs `pageSimilarity`, as does the best legacy section. Other entries (`abilities`, etc.) share
  `entriesPerCharacter` places, which `relatedEntries` also applies per `auto` location, faction, item or concept page.
  Pin, cast link, recent label mention or similarity qualify an entry (ranked by pin, cast link, similarity, recency and
  id). The [writer's cast](writer.md#pages-and-calls) has its own limits.
- `knownFacts` adds unsuppressed `MemoryFact` records. A subject can show a common fact even if it also holds it
  offstage. Only on-stage holders show a stance. Holderless common facts fall back to the scene when no subject is in
  the cast, except for a `never` subject. `unawareFacts` can show an on-stage character's ignorance of a secret only
  when another holder is visible.

For `CHARACTER_SECTION_SLOTS`, `characterSlots` reports inclusion or `empty`, `filtered`, `cold` or `not-matched`
without text. Suppressed-only slots have no report. Once the transcript is complete,
[Pages](panel.md#pages-timeline-and-threads) shows only verified slots from the newest valid report
(`memoryPageSlotsUsed`).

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
Only the newest eligible reply shows a placeholder and Record now while it lacks an outcome. A detached older
[chat window](../chat-store.md#selection) shows stored outcomes only. Expanded receipts show input/output counts and
`memoryModelLabel`. An existing-page refusal reads contents and uses the saved title when present.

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

`readScreeningList` checks up to 64 entries per list and keeps whole phrases of at most 256 UTF-16 code units. Memory
settings reject an oversized preset import and keep an oversized edit as a draft until corrected. The preset collection
and editor use `storedStructuredMemorySettings` to retain older lists in full, with a warning in the editor. For runtime
reads, `normalizeStructuredMemorySettings` skips excess entries and overlong phrases. A shortened phrase could match
additional replies.

`memoryScreenReason` filters stored message text from writer windows without changing history or existing event
coverage. `WriterCadence` carries its lists, and the ceiling is found before screening, so pressing a screened reply
still confirms earlier text; a manual re-record can include screened sources while an automatic start leaves the mark.
Rebuild planning, cost preview and test runs use the screened-window rules. The `window.ts` header owns their ordering.
For the cost preview's preset lookup, see [writer State](writer.md#state).

### The health badge

`memoryHealthStates` documents badge priority for open and pinned Structured Memory chats with memory on, including the
open chat's preset gap threshold. A detached window (`hasNewer`) keeps the observed health facts and over-cap mark but
omits report-based signals until the tail is loaded. `watchChatVisibility` rereads health when an observed task ends in
the open chat because tasks leave no report. `lastRunFailed` uses the send's `writerFailing` rule and only feeds
[the meter](#the-read-path). Contents' health feeds [the writer line](panel.md#the-writer-line). See the
[health route](records.md#the-read-routes) and its
[measurement](../../reports/measurements/server/structured-memory-health-read-2026-11-03.md).

`noteJobDone` marks a chat on `memoryRequiredOverCap`, including a followed preview error, and clears that chat's mark
on `done` with a message id. `noteMemoryHealth` updates held health facts from accepted panel contents reads so fixes
clear the badge without waiting for panel close. `DefaultChatScreen` shows health beside the meter even with the meter
off; pressing opens the panel, and `pageOverBudget` requests Pages' `overBudget` filter. In
`src/lib/SideBars/chatStatus.ts`, `groupHealthState` uses `MEMORY_HEALTH_STATES` for character and folder badges, and
`CHAT_STATUS_PRIORITY` keeps health below unseen replies.

## State

- The read path uses [Structured Memory records](records.md#state) without storing its own.
- Each `laneSplit` mode ignores the other's settings. Switching preserves `laneTargets` and `laneShares` so switching
  back shows the previous values. The reply's `generationInfo.context` holds the report and its `lanes` targets.
  `generationInfo.memory` holds its [receipt](#receipts).
- The report's `dynamicSection` gives the section's action, reason and counts, and the replaced one's (`before`).
- The report's `memory.dynamic` sums the final token counts of the `midTerm` and `volatile` parts, or of the section's
  memory and the current point, once each (excluding any lore), included in `memory.tokens`. It is 0 when
  `useDynamicSlot` is off or both parts are empty, and absent in older reports or when any placed dynamic memory part
  was removed or altered. `memory.placement` persists the verified per-reply placement decision (`action`, optional
  `reason`, `staged`, `midTermIncluded`) for Generation Info in `AlertComp.svelte`. See `buildContextReport` in
  `server/src/prompt/assemble.ts`.

## Coupling

- The read uses HypaV3's `trimHistoryToContext`. See [algorithm selection](../memory.md#selection-in-assembleprompt) and
  [memory task fences and warming](../memory.md#background-memory-task).
- [Context report](../chat-pipeline.md#context-report) owns shared parsing and assembly accounting.
- `src/lib/Setting/Pages/MemorySettings.svelte` resolves its maximum with `resolveHypaV3Budget` and lane targets with
  `resolveLaneTargets`, as `readBudget` does, for its lane bar, amounts and timeline strip.
- [The writer's commit](writer.md#the-writer-task) writes recorded and failed window receipts.
- Snapshot lorebook coordination follows actual template order ([lore cache](../chat-pipeline.md#invariants)): a
  preceding `longTerm` rebuild triggers `prefixChanged` on a trailing `lorebook` only when sent bytes change, while a
  preceding `lorebook` or intervening prompt change (for an explicit `memory` card before history) coalesces valid,
  budget-fitting pending `longTerm` items. Previews and OOC ignore it.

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
- Add stored-code labels for panel or receipt display to `memoryText.ts`. Accept any stored shape in `memoryRunView` and
  `memoryReceiptView`.

## Tests

- `structured/lanes.test.ts` and `card.test.ts` use plain values and a fake tokenizer. `structured/pages.test.ts` covers
  `pageNamedInTexts` boundaries.
- `server/src/prompt/memory/structured/tests/retrieveHarness.ts` gives each `harness()` call an isolated SQLite vector
  cache, scripted embedding provider and cancellation controls. Its `event` fixture uses stale source indices by default
  so tests can distinguish stored and current message positions.
- `shared/tests/dynamicCompaction.test.ts` covers the limits and inheritance, `dynamicSection.test.ts` the measuring,
  and `jobRequestModelPreflight.test.ts` the main connection's settings.
- `server/src/tests/placementHarness.ts` runs consecutive sends through assembly on the test's clock, committing each
  one's placement states.
- `dynamicItems.test.ts` sends a chat turn by turn through `selectMemory` and a committed section, changing records with
  the writer's and the panel's own edit functions. Give each case a page or fact whose text no other item repeats.
- `retrieve.test.ts` covers unreadable events and non-object sources. `retrieve.entries.test.ts` and
  `retrieve.relationships.test.ts` check cast filtering, vector warming and omitted `abilities` slots. See
  `entries.test.ts` and `pageSchemas.test.ts` for entry selection and page-type rules.
- `assemble*.test.ts` fakes `memoryJob.structuredMemory`. `memoryJobs*.test.ts` and `promptRunner*.test.ts` cover the
  send, preview and command boundary on a real stack. `contextReport.test.ts` checks the stored report parser.
- `structuredMemoryRoutes*.test.ts` uses a second connection to poison a stored run body that a route must skip.
  `structuredMemory.test.ts` covers tab adapters and revision restarts. [The panel guide](panel.md#tests) lists the
  panel's component tests.
- `structured/facts.test.ts` covers `applyEventFacts`, `promptFacts`, and common fact retrieval with and without
  holders. `MemoryReceiptLine.svelte.test.ts`, `ContextMeter.memory.svelte.test.ts`, `memoryStore.test.ts`,
  `structuredMemoryRoutes*.test.ts`, and `chatStatus.test.ts` cover receipts, meter, and health.
- `MemorySettings.structuredMemory.test.ts` checks the preset control allowlist. Selection and openers are covered in
  `shared/tests/chatMemory.test.ts`, `ChatMemoryPanel.test.ts`, `DefaultChatScreen.controls.test.ts` and
  `CharConfig.emotions.test.ts`. Fine-tuning uses `prompts.test.ts` and `StructuredMemoryPrompts.test.ts`;
  `normalizeCollections.test.ts` covers persisted preset normalization.
- `util/memoryEval.mjs` runs the [evaluation harness](../../../server/src/tests/fixtures/memory/structured/README.md)
  over seeded chats with scripted writer answers and lexical embeddings. Use its section filters for retrieval, token
  and timing comparisons. It does not test real-model recall.
  `server/src/tests/fixtures/memory/structured/structuredEval.test.ts` checks bilingual chat generation, probe scoring,
  checkpoint replay and raw history accounting.
- Focused server and shared:
  `pnpm --silent test:agent memory/structured memoryJobs memoryTasks promptRunner assemble structuredMemoryRoutes normalizeCollections memoryStore shared/contextReport.test.ts shared/tests/chatMemory.test.ts shared/structuredMemory.test.ts`.
- Focused tab:
  `pnpm --silent test:agent structuredMemory StructuredMemory LogTab MemoryReceiptLine ContextMeter.memory ChatMemoryPanel Chat.interactions DefaultChatScreen.controls CharConfig.emotions src/ts/process/chatStatus.test.ts`.
- `pnpm --silent test:agent --e2e e2e/structuredMemoryUi.spec.ts` checks slot selection and omissions in Preview, the
  meter and Pages, including a failed embedding in Preview and the meter.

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
- `automaticCachePoint` leaves a section behind an open-ended `chat` range unmarked, as each send composes it anew.
- A selection that fills the memory maximum leaves the dynamic section no room for patches, so each change rebuilds it.
- Without a `dynamic` card, a relationship kept by the name of a `never` or trashed page stays, since that name matches
  no page. With one it is left out until the page is purged: with no record of the name left, it counts as any other. A
  page trashed by a tail deletion takes its names back like one a person trashed, since the record does not say which,
  so a relationship kept by that name is missing until a live page has the name.
- A record hidden, reworded and shown again between two sends reads as reworded, since no history keeps the hiding: a
  patch gives the new text and the old one stays in front of it until the next rebuild.
- A renamed page keeps its old title in the dynamic section's item names until the next rebuild. Text that names the
  page is updated.
- A quotation the dynamic section sent stays until the next rebuild while its message's stored text is unchanged, also
  after its event was withdrawn or a new regex script cuts that text. Decision: owner, 2026-12-25.
- A tab older than the `structuredMemory` kind reads such a report as none and shows an older one.
- On a held chat the receipt line offers record now for a newest reply with no receipt. The press gets 409. After the
  choice, `awaitingAdoption` keeps its text without a button until a run replaces it. Coverage reads it `skipped`. The
  writer line tracks the hold throughout. Decision: Structured Memory slice 6c, archive.
- A press that re-records an event can also record ordinary windows open under its message if the re-record windows
  leave room under `maxWriterWindows`. The shared `pressMemoryRecord` cost preview and confirmation apply
  ([cost preview](rebuild.md#the-cost-preview)). Decision: Structured Memory D3, archive.
- A test run refuses Plugin models and request triggers that need a tab. It leaves request, diagnostics and job logs.
  Decision: Structured Memory slice 7c, archive.
- A test run uses current records, including the window's page changes, so answers may differ. It makes up to two calls
  without asking.
- A custom prompt can omit `{{slot::rules}}`, leaving `takenBack` in the cast without its rule. The test run lists the
  slot. `memoryWorkCost` lacks the custom prompt size.
- Seeded prompts keep their copied default frame and receive later slot text changes.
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
- Tokenization and cache reads dominated `selectMemory` in the
  [long chat measurements](../../reports/measurements/server/structured-memory-2026-11-03.md), before
  [batched vector reads](../embeddings.md#embedding-processors). Recounting identical text within selection saved
  little. Assembly has counts that selection could reuse. Late lanes can starve at small contexts. See Found Issues
  Decisions, 2026-11-08.
- Default `STRUCTURED_MEMORY_LANE_SHARES` measurements cover fixtures only. Small shares can starve a core round.
  Lending and timeline extension use leftovers. Presets set `laneShares` for `auto` and token `laneTargets` for
  `manual`. Decision: Structured Memory Recent Timeline D8 (owner, 2026-11-11). Shares became a preset setting at the
  owner's request on 2026-11-12.
- The timeline batch-counts full candidates to avoid sequential tokenizer trips (measurements in `bb2ede7d6`). Small
  budgets can lose a long on-stage page at the default page share. See Recent Timeline D14 and
  [costs and lane shares](../../reports/measurements/server/structured-memory-timeline-2026-11-11.md).
- The story date can lag in an unrecorded or undated tail. Only Gregorian dates get distance labels, and a date without
  a year counts as within the past year of the story. See the
  [design review](../../reports/audits/plan-runner/structured-memory-story-dates-2026-11-18.md).

### Gotchas

- The evidence lane's older-message search requires lexical overlap and embeds at most `lexicalCandidates` excerpts per
  pass for semantic reranking; sources of retrieved events bypass the lexical gate. The pages lane has similarity as a
  channel of its own. `evidenceItems` in `server/src/prompt/memory/structured/retrieve.ts` owns both evidence paths.
- Keep `eventVectorTexts` and the page filters shared with the writer. For changed page rows, `changedSectionTexts`
  skips scene, `always`, `never` and suppressed rows but keeps visible target names.
- Every number in `RETRIEVAL_LIMITS` is a starting value, and a cosine threshold does not mean the same on every model.
- Each reply's stored context report grows with `items` and `excluded`. `lastMemoryManifest` in
  `server/src/data/memoryStore.ts` reads the newest report with an items list, including an empty list.
- Cold records can lose semantic matches for a send. `sendEmbeddings` shares the foreground `recordTexts` allowance
  across selection passes in a job. Deferred texts request silent warming through the task service, including when no
  writer window or ceiling is available. A retrieval and a warmer embedding the same texts at the same time share one
  provider call through the [embedding flights](../embeddings.md#embedding-flights); query vectors never share with
  documents.
- `readMemoryRecords` parses every page whole each time it reads the records, trashed ones and history included, though
  the prompt uses little of either. The store has no page projection for the prompt.
- Writer cast and read path share `pageNamedInTexts` (`pages.ts`): CBS comments removed, then `namesKey` boundaries,
  which `relationshipBody` shares. "Eve" skips "evening", a Hangul, Kana, or Han name keeps its particle ("알이"), and a
  spaced name also matches space-free ("BLUEBIRD"), but "MaryAnn" misses "Mary Ann": add the spaced alias. Lore's
  `fullWordMatching` is no substitute: it splits on spaces and loses particles and punctuation.
