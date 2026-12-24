# Structured Memory Panel: Tabs, Edits, Writer Line, Log

## Scope

- Owns the memory panel, its status lines, Pages, Facts & secrets, Relationships, Held candidates, Timeline, Missing
  evidence, Coverage, Preview, Log, Settings, panel edits and the writer line.
- Follow [the area map](README.md) for records, writer, lifecycle and rebuild. [Read](read.md) owns prompt selection,
  context reports, receipts, the meter and the health badge, [Threads](threads.md) the Threads tab, and
  [pages](pages.md) the page tools that Pages hosts.

## Files

- `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte` coordinates `tabLoaders`, `TABS`, `refresh` and
  `readOnly`.
- `src/App.svelte` mounts the panel. `src/lib/ChatScreens/DefaultChatScreen.svelte` and
  `src/lib/SideBars/CharConfig.svelte` open it.
- `src/lib/Others/StructuredMemory/GreetingCitation.svelte` handles greeting-source navigation and revision-bound
  repairs across Coverage, Timeline and Pages.
- `src/lib/Others/StructuredMemory/CoverageTab.svelte`: message coverage view; `reconciled`, `coverage`, `countedChats`.
- `src/lib/Others/StructuredMemory/PreviewTab.svelte`: preview view; `run`.
- `src/lib/Others/StructuredMemory/PagesTab.svelte`: page reader, editor, search, per-page facts, and flagged sections;
  `readRecord`, `sendChange`, `openAskedEntry`, `sectionReverts`.
- `src/lib/Others/StructuredMemory/MemoryEntryList.svelte` edits one page slot's structured entries.
- `src/lib/Others/StructuredMemory/RelationshipsTab.svelte` loads the `MemoryRelationshipGraph.svelte` view.
  `MemoryPageShifts.svelte` and `MemoryOneHop.svelte` show a single page's neighborhood. All three use
  `relationshipGraph.ts` and `MemoryRelationshipHistory.svelte`.
- `src/lib/Others/StructuredMemory/MemoryTwoPane.svelte` owns the shared list and detail shell, `data-memory-two-pane`,
  `data-pane` and `resetKey`.
- `src/lib/Others/StructuredMemory/focusNewMemoryForm.ts` scrolls the New page and Add fact forms into view when they
  mount and focuses the first field.
- `src/lib/Others/StructuredMemory/panelStyles.ts` shares heading, section, list and prose styles across Pages and
  Facts.
- `src/lib/Others/StructuredMemory/FactsTab.svelte`, `MemoryFactHolders.svelte`, `MemoryFactPeople.svelte` &
  `MemoryFactMatrix.svelte`: knowledge fact manager, filters, holders editor, people list (fed by `memoryFactPeople` in
  `structuredMemory.svelte.ts`), and read-only character matrix.
- `src/lib/Others/StructuredMemory/UnsupportedTab.svelte` wraps `PagesTab` with `only="unsupported"` for Missing
  evidence. `HeldTab.svelte` manages held candidates.
- `src/lib/Others/StructuredMemory/TimelineTab.svelte` owns event Read and Manage views, chapters, search, the check
  notice and repairs. See `reconciled`, `readStory`, `reveal`, `sendRepair` and `rerecord`.
- `src/lib/Others/StructuredMemory/LogTab.svelte` owns run summaries, filters, `readRound`, and `exportLog`.
  `RunTokenBreakdown.svelte` renders ratios and expanded stage and slot usage.
- `src/lib/Others/StructuredMemory/MemoryEventFacts.svelte`: an event's state changes, knowledge, relationship shifts,
  and thread changes, shared by Log and Timeline; `Props`.
- `src/lib/Others/StructuredMemory/SettingsTab.svelte`: chat override editor, the owner's writer instructions, and the
  rebuild offer from the panel's `rebuildOffer`; `setLanguage`, `setHighlightMode`, `setOwnerInstructions`.
- `src/lib/Others/StructuredMemory/MemoryLinkButton.svelte`: record and message link; `Props`.
- `src/ts/process/structuredMemory.svelte.ts` supplies the tabs' props and jump targets; `MemoryPanelTabProps`,
  `rankMemoryStatusRows` and `MEMORY_STATUS_ROWS`, `MemoryPanelTarget`, `takeMemoryPanelTarget`, `memoryTranscriptGate`,
  `memoryWriterNotice`. [Read](read.md#files) lists its route client and adapters, `memoryText.ts` and
  `memoryRecordPress.ts`.

## Flows

### The memory panel

`hypaV3ModalOpen` mounts the panel. It starts on Pages unless `takeMemoryPanelTarget` names a story destination (Pages,
Relationships, Facts, Timeline or Threads). Display's `structuredMemoryModalWidth` bounds the width. `toggleTools`
switches between story tabs and tools (Held, Missing evidence, Coverage, Preview, Log, Settings). It remembers the last
available tab in each group until the chat changes. With no remembered tool, it prefers flagged pages, then active held
candidates, then Settings. The `data-memory-panel-tools` count sums active held candidates and flagged sections or
pages. The Facts badge counts `isAsymmetricMemoryFact` items.

The coordinator tracks completed contents reads by chat identity and `refresh`. Pages, Facts, Relationships, Threads and
Held request contents on mount. `beginContentsRead` numbers requests so older answers cannot replace newer ones.
Concurrent `readStructuredMemoryContents` calls share compatible reads by chat, epoch and write count. The last
departing reader aborts the request. Preview runs only on demand. `chatEntry(ref)` supplies preset settings.

The selected tab renders in one container that scrolls. Pages, Missing evidence and Facts fill its height and scroll
inside `MemoryTwoPane` (`data-memory-pane-list`, `data-memory-pane-body`), so the title and Read/Manage switch, or the
Facts bar, stay pinned. Below the shell's minimum height the container scrolls instead, and every control stays
reachable. Other tabs scroll in the container. Choosing another page scrolls the body to its top before a history entry
or search hit scrolls. A reset while hidden waits until the body shows. Below `sm`, Pages uses `narrow="switch"`. `pane`
turns to `"detail"` when `select` accepts a navigation (rows, search hits, links, `focus`, `createPage`), stays for
`runTool`, and returns to `"list"` on Back (`data-memory-pane-back`) or a cleared selection.

The panel and HypaV3 modal use `memoryTranscriptGate` to pin the chat while mounted and call `ensureFullChatLoaded`.
`findChat(ref)` must resolve and `chatWindow(ref)` must be `undefined`. The gate checks live residency since paging can
re-window a pinned chat ([chat store](../chat-store.md)). Failed or partial loads wait for Try again. The selected tab
mounts during loading and receives `transcriptComplete`. Only Log waits to mount. Until complete, the panel withholds
reconciliation, Coverage, message positions and “message gone” labels, last-send badges, Threads' quiet list, “now”
anchor, add and state changes, Timeline ages, re-record, keep, the orphan sweep and the writer line's record press.

The contents route in `server/src/routes/structuredMemory.ts` is authoritative for `adoption`, `rebuild`,
`recordedLanguage`, `health`, `unsupportedPages` and `heldCandidates`. [Rebuild controls](rebuild.md#a-run) keep the
read-only fence after task end until contents rereads. Releasing read-only also catches record-now work inside a
generation job. `activeTabValue` keeps the contents read alive across tab count changes. `pressRun` reuses the refresh
when a followed job ends. A direct clear still refreshes after confirmation, even if a job ended during the question,
while the panel is open on the chat the press started in.

`rankMemoryStatusRows` shows the first applicable `MEMORY_STATUS_ROWS` entry, prioritizing failures, the
[adoption choice](lifecycle.md#the-adoption-choice) and writer pause. An active rebuild always keeps its controls
visible, and a live non-rebuild task keeps `busy` visible with a cancel button. `data-memory-status-more` expands the
remaining rows until collapsed or the chat changes. Hidden rows still update. Settings ends with `rebuildOffer` while
contents are held with nothing adoptable and no run. Outside Settings, a language change adds a row
(`data-memory-language-notice`) that opens Settings. Positive `overBudgetSections` adds a row that opens Pages with its
`overBudget` filter.

“Apply now” appears for positive `health.pendingPatches` (missing means zero). Without health the panel counts active
marked rows and contents omits `pendingPatchStatus`. That status splits actionable and held events by stored targets
without reading messages ([deferring](page-updates.md#deferring-page-updates)). With holds, the line shows both counts
and explains why when none is actionable. The raw count still controls the button because flushing settles gone targets.
Pressing submits `memoryFlush`, toasts the result and refreshes. The panel's header comment lists what disables it. The
count adds no badge or meter state.

`HeldTab.svelte` lists active and dismissed [Held Candidates](records.md#held-candidates), refreshes the active count
through `onContents`, opens Pages after promotion and opens Timeline for an event. Other accepted actions install the
returned list and revision. A failed action or a refresh during the write triggers a contents read.

### Coverage and citations

Coverage and Timeline reconcile route facts against the whole transcript without writes. `joinMemoryCoverage` sets row
priority. During streaming, Coverage passes the current reply's nonblank and screening states separately so unchanged
states need no new join per chunk. Only changes to the roles or text of gap and leaving rows trigger fresh counts
(`countedChats`). Citation hashes remain reactive.

Coverage, Timeline Manage and Pages share `GreetingCitation` jumps and repairs. Pages Manage reads coverage for
provenance citations and checks the current greeting without hashing cited messages. Timeline Read offers the jump.
`memoryItemsUsed` uses the meter's newest valid report for last-send badges.

### Pages, Timeline, and Threads

`memoryTimelineRows` places and ages events from the [coverage route](records.md#the-read-routes). Pages hosts
[page tools](pages.md). `open(target)` sets tab `focus`. `jump(target)` calls `setChatOpen`, then `requestMessageJump`
with a message id or `{ greeting: true }`, then closes the panel.

`memoryPageTree` groups title matches, scene first. Other groups fold via `data-memory-page-group-toggle`
(`aria-expanded`, match count). The selected group and all matches during a title filter stay open. `memoryPageOrder`
sorts within groups by last-send use (default, then contents order), name or creation order (`data-memory-page-order`).
`shownRows` counts open rows only. Rendering extends through the selection. Show more adds up to 200 rows from that
limit, even after the filter clears.

Pages handles Read, Manage, history and `overBudget` filter targets (`overBudgetPages`). Over-budget pages and prose
sections carry warning badges (`memorySectionHealthBudget`), section editing shows the length budget beside the editor
limit, and compaction previews warn when a shorter draft still exceeds budget. For the saved scene's required-lane
charge, Manage requests `sceneBudget=only` (`readStructuredMemorySceneBudget`), which answers the charge and revision
without the page. The server counts with the bound model and uses the tab's matching descriptor for Plugin. Pages reuses
the last successful count while the saved chat, eligible greeting text, memory revision, model and tokenizer settings,
and required cap agree. The greeting can name a relationship in a short chat. A pinned chat uses its snapshot's
greeting. Pressing Refresh forces a new count. A failed count shows as unavailable and can be retried by reopening
Manage.

- Pages and Timeline Read call `findStructuredMemory` through `memoryTextSearch`, which checks chat, refresh and trimmed
  draft before installing results. Page hits open Pages, fact hits open Facts, and event hits open or reveal an event in
  Timeline. See [read routes](records.md#the-read-routes) for bounds.
- `readNamingEvents` uses `/find?page=...&view=recent` for event mentions, relationship shifts and threads.
  `readPageFacts` fetches the actual fact bodies at the contents revision when its fact listing is nonempty.
  `selectedFacts` matches a page as subject or holder. Event knowledge and the current fact list can differ.
- Read holds no edit controls. Its page facts (`pageFacts`) list secrets first, eight at once
  (`data-memory-page-facts-all`), hiding lock/edit badges and grouping character facts by perspective
  (`data-memory-page-fact-group`), with "Open in Facts" inline. Reveal, Lock, Delete and Add
  (`data-memory-page-fact-reveal`, `-delete`, `-add-open`, `-add`, `-add-save`) render in Manage only.
- A character page's last-send slot lines (`data-memory-page-slots`) render only in Manage. The closed `<details>`
  counts included and omitted [report slots](read.md#page-selection-and-slot-reports).

`MemoryEntryList.svelte` renders each typed page's entry slots (`allowedEntrySlots`), hiding empty slots in Read while
keeping them in Manage. Manage supports item edits, optional page/thread links, locks, evidence keeps, preservation,
release, and deletion. The 500-character warning is advisory. User edits allow 4,000 characters. Search hits highlight
and scroll to `entryId`, and history and Log show entry labels.

Timeline requests newest-first coverage windows with `eventsOnly` at one revision. A jump can keep paging until its
event appears. Read fetches stories by newly loaded event id, keeps titles on failure and preserves valid dates without
time text. When the revision moved after the coverage read, the story read is refused `changed`. Read then loads
coverage and stories again once (`storyRetried`) before showing the failure. Manage rereads open events and checks the
editor base. Timeline and Log share `MemoryEventFacts` and `storyTimeText`. Facts localize headings and resolve
page/thread references through maps or resolvers. An open callback links live records.

Manage confirms [retracted-event deletions](records.md#the-remove-route) and warns about lost message or greeting
coverage. The bulk orphan sweep sends `orphans: true` in revision-bound `MEMORY_REMOVE_EVENTS_MAX` batches. The server
skips events citing any messages it still holds. A partial transcript allows only individual removals, each with a
warning.

Timeline Read joins chapters, story, and coverage. It checks `memoryChapterOutOfDate` at a shared revision after all
members of that chapter are loaded or coverage is exhausted. `pressMemoryChapters` requires memory on. A batch checks
`/chapters/cost` and asks before two or more calls. Remake sends directly. After either action, the newest applicable
chapters read releases the controls. Manage offers chapter-only Delete for retained chapters with only retracted
surviving members once chapter and coverage revisions match and member statuses are known.

See [Threads](threads.md) for panel targets, quiet-thread reports, composer reminders, and review.

### Relationships

`PagesTab.svelte` shows `MemoryPage.relationships` per target. Manage supports linking `kind: "name"` targets, lock,
delete and release. `relationshipStandingWarningChars` gives an advisory warning independent of writer caps.
`MemoryReceiptLine.svelte` and Log label `heading: "relationships"` changes with `relationshipTarget`.

`MemoryPageShifts.svelte` groups the loaded event mentions by counterparty without another request. It shows latest
incoming and outgoing changes, filters, sort, notes and six rows before show-all. `MemoryOneHop.svelte` uses measured
curves on wide screens and stacked clusters on mobile. Both share chronological history links to Timeline with the
graph. Missing pages stay unlinked.

`RelationshipsTab.svelte` reads contents, `/relationships` and `/relationship-standings` concurrently, ignoring
superseded answers. A refresh keeps the graph mounted for the same chat, preserving filters, search and valid
selections. Unchanged visible pairs also keep node positions, pan and zoom. `relationshipGraph.ts` owns grouping,
sorting, `standingsForPage` and deterministic layout. In `MemoryRelationshipGraph.svelte`, standing-only pairs have
dashed edges, add no event shifts and disappear above a zero shift minimum. The node inspector includes unlinked names.
Page targets can preselect a node. Screen coordinates keep labels fixed in size during zoom, mutual directions follow
separate curves and pointer capture retains the initial target.

### A page's Read parts

`PagesTab.svelte` groups Read into parts, each marked `data-memory-page-part`, in this order: `overview` (aliases and
links, prose sections, `entryLists`, the no-sections line, and on typed non-scene pages `data-memory-page-empty-fields`
with `data-memory-page-empty-manage` listing missing schema fields), `relationships` (`relationshipsRead`), `facts`
(`pageFacts`, omitted once settled empty), and `records` (`MemoryPageShifts`, the threads and the events naming the
page). Below `records`, the `/find?page=` event knowledge log renders inside a closed `<details>`
(`data-memory-page-knowledge`). `readParts` decides which parts render and feeds both the body and the bar, so the two
agree.

With two or more parts, the pinned header holds the jump bar: one button per part (`data-memory-page-jump`) with the
loaded count of relationships, `selectedFacts` while the facts read is held, or naming events once answered. A press
scrolls the part to the top of the detail's body without unmounting it. Manage, the trash and Missing evidence get no
bar.

Records is a closed `<details>` (`data-memory-page-records`) whose summary counts events, threads and the counterparts
of `groupPageShifts`; its contents stay mounted while closed, so the shift filters survive. Records in the bar opens it
first, and selecting another page closes it. While the naming read is pending the part is a loading line; when it
failed, the part holds `data-memory-page-events-failure` outside any fold; an answer with no events and no threads
leaves the part out.

### The Missing evidence tab

The panel lists Missing evidence when health counts flagged sections or the tab is selected. Without health, it lists
the tab with a page count even at zero, unless `unsupportedPagesUnavailable` forces a return to Pages
([size limit](#limitations)). `PagesTab` filters its tree by `unsupportedPages` and owns selection and section display.
Its list keeps contents order with plain group labels, no folding and no order select, since the move to the next
flagged page walks the contents' pages. Its automatic first selection and its move to the next flagged page leave the
narrow `pane` as it is. Accepted contents update the count through `beginContentsRead` without a second request.

Keep all on page (`keepAll`) sends `entryKeep`, `sectionKeep`, then `relationshipKeep` edits for flagged items. It
passes the tab's `preserve` choice (default on), chaining answer revisions until a refusal or completion. Individual
entry keeps use the checkbox in `MemoryEntryList`. For flagged sections and relationships, `sectionReverts` and
`relationshipReverts` offer a [revert](records.md#the-revert-route) for the latest standing writer change when its event
was retracted or deleted and the change is revertible. See [retraction and edits](lifecycle.md#retraction-and-edits).

### The Facts tab

`memoryFactPeople` counts a fact once for each live non-scene page that is its subject or a holder, while keeping held
`secrets` separate from `unawareSecrets` (non-suppressed secrets about that page that it does not hold); All counts
every fact, including one without holders or naming only missing pages. `MemoryFactPeople.svelte`
(`data-memory-fact-people`) lists All, then character pages with facts (most first, contents order on ties), showing
`data-memory-fact-person-unaware` when `unawareSecrets > 0`, then two groups that start folded
(`data-memory-fact-people-group`: other types with facts, characters without): a group holding the chosen page shows
open. A row (`data-memory-fact-person`, `""` for All) sets `pageFilter`; a chosen page that leaves the list resets it to
All. Below `sm` the shell uses `narrow="detail"` and the bar's select (`data-memory-fact-person-select`) takes the
list's place with the same entries.

The pinned bar holds the filter (default `"asymmetric"` via `isAsymmetricMemoryFact`), the List and Matrix switch
(`data-memory-fact-view`), search and Add. Filter counts use the chosen page's facts. Choosing a page in List groups
rows by `data-memory-fact-role-group` (`knows`, `believes`, `unaware`, `about`); under All with no chosen page the facts
show as secrets, then common facts (`data-memory-fact-group`), each by `updatedAt`. `shown` cuts and `reveal` indexes
this rendered order (switching to List and widening to `"all"` when needed). A row's head (`data-memory-fact-toggle`,
`aria-expanded`) holds the whole text and asymmetry chips (knowers, misbelievers, `data-memory-fact-unaware-subject`,
and `data-memory-fact-unaware-stage` from `sceneParticipants`). A secret row has a coloured left edge. Only the open row
(`detailsId`) shows links, evidence (`data-memory-fact-evidence`), buttons and the edit form.

When contents lists a scene, `FactsTab` requests `sceneParticipants` with the fact bodies at that revision. The
read-only `MemoryFactMatrix.svelte` (`data-memory-fact-matrix`) uses the filtered facts and shows `MATRIX_ROWS_AT_ONCE`
rows before Show more. `FactsTab` passes every filter in `resetKey`. A changed filter or matrix scope starts the count
over, while a data refresh keeps it. The matrix's Relevant scope (`data-memory-fact-matrix-scope`) puts on-stage
characters first, then other referenced characters, falling back to all characters when neither group has members.
Selecting a fact returns to List.

The evidence review status button opens the list with the Missing evidence filter selected. It clears the person and
search filters so the list covers the same facts as the chat-wide count, even from the matrix.

### Panel edits

Pages serializes revision-bound [edits](records.md#the-edit-route). `sendChange` owns the optimistic copy and refusal
recovery. A [new page](pages.md#a-persons-page) uses the contents revision even with no open page. Accepted edits
advance it before rereads. Read-only keeps the draft and disables Save until a reread checks its base.

The panel guards tab switches, close, `open` and `jump` with `draftScope.leave()` when dirty. Recheck chat identity and
mount after the wait. See [editor drafts](../ui-theming.md#editor-drafts).

`FactsTab.svelte` handles `factAdd`, `factEdit`, `factLock`, `factSuppress`, `factKeep`, `factRelease` and `factDelete`.
When an edited row closes or leaves the list, FactsTab calls `editDraft.preserve()` and clears `editing`, as a second
press on Edit does, and Edit restores the draft while `fieldsOf(fact)` is unchanged. A reread that finds the edited fact
changed still preserves it as a conflict with `text.changed`. After a confirmed fact edit the tab updates that record
and rereads contents for the panel counts. It reloads fact bodies and scene participants if the revision moved or the
edit was unconfirmed.

Timeline uses the coverage revision for repairs. Text changes and mark releases name the revision of the open record
(`openRevision`), because a paging or story reread can leave coverage newer than the text shown. Repairs and removals
reread that record with coverage. Covered requests have a 30 s bound after sign-in through the response body. A
timed-out edit rereads before enabling controls because it may have committed.
[Read route deadlines](records.md#the-read-routes)

A question can outlast the chat selection, the tab or a fence, so a confirmed change rechecks its target:

- Decline, Reset and the rebuild offers need the panel open on the same chat and `writable` (neither read-only nor a
  live memory task). The rebuild questions take this check as `beforeSend` in `memoryRecordPress.ts`.
- Abandon checks only the mount and the chat, because the run it ends is what holds read-only.
- Timeline's Retract, release and removal need the mounted tab, the same chat and a panel that is not read-only.
- In Pages, record edits go through `send`, which drops an edit whose page is no longer the held copy or whose tab is
  gone. Releasing a corrected section also rechecks `inTrash` and `actionsOff` (controls off or an editor open). Page
  tools call `sendChange` directly and [keep the chat they were confirmed in](pages.md#invariants).

Settings writes chat overrides with `setChatMeta` in `src/ts/storage/chatStore.svelte.ts` and owner's
[writer instructions](writer.md#pages-and-calls) with `updateCharacter` in `src/ts/storage/characterStore.svelte.ts`.
Its rebuild offer presses the panel's `pressRebuild`, priced and asked first, and is off while a press runs, read-only
holds or a memory task is live.

### The writer line

`memoryWriterNotice` documents priority across contents, settings and newest receipt. Contents overrides the receipt
reason with `writerBlockingReason` from `jobMemoryBlockingReason` as of the read, using the binding without reading
messages. An unresolved binding omits it. The panel and receipt line share `pressMemoryRecord`. A `paused` notice ranks
with the adoption choice among the status rows, and any other kind with the rest.

### The Log

`LogTab` pages newest-first summaries. Pages and expansions name the first page's revision and `logGeneration`
([read routes](records.md#the-read-routes)), and a `changed` refusal of either restarts at cursor 0. Expansion caches
the display detail within the current `ROWS_PER_WINDOW` window until refresh or filter change. First-page totals survive
pagination. Otherwise `memoryRunSummaryView` totals loaded runs. Ratios use input/output tokens and available totals by
kind and stage. Filters cover loaded rows. The “Chapters and reviews” filter includes chapters, thread reviews and
standalone `compact` runs from previews and rebuilds. “Failures and warnings” includes failed stages. JSON export reads
the whole Log, including stored [retry prompts](writer.md#a-writer-run).

Cards show kind, trigger, local start time, resolved model with legacy stage fallback, and stage chips. Deferred
receipts and current pending marks distinguish past deferral from waiting work. `RunTokenBreakdown` shows available
input/output ratios. Expanded stages show model, calls, counts, duration, status and input shares, marking estimates.

Contents lookup is best-effort. `memoryEntityResolver` prefers live titles, trash titles, receipt titles, then run
labels. Missing UUIDs show a localized deleted-record label with an id tooltip. Live facts, candidates and warnings open
Pages or focus threads by id, including ended threads. Applied changes to a live or trashed page open it or a diff with
a history id; a deleted page's change is plain text. Unparsed answers stay plain text. `memoryModelLabel` prefers the
current name, then the saved one, with a localized label for missing custom models.

## State

- Panel rows derive from the held chat and route answers. A Pages edit or read answer replaces the tab's copy.
- The Pages list's folded groups and order are device-local `preference` stores in `structuredMemory.svelte.ts`:
  `memoryPagesFoldedPreference` (`risu-memory-pages-folded`, type names joined by commas, unknown names and the scene
  ignored) and `memoryPagesOrderPreference` (`risu-memory-pages-order`, an unknown value reads as `used`). Tests set and
  reset the stores themselves, since clearing `localStorage` leaves their values.

## Coupling

- The panel uses the [read](records.md#the-read-routes) and [edit](records.md#the-edit-route) routes.
- [Receipts](read.md#receipts) hand the panel a target, and [the health badge](read.md#the-health-badge) opens it.

## Invariants

- A tab component exists only while it is selected and takes `MemoryPanelTabProps`. State that must outlive a tab switch
  belongs to the panel. See the panel's header comment.
- Pages, Facts, Held, Timeline and Threads write through the memory routes. The panel's `readOnly` disables controls
  before the server's write fence decides. [Panel edits](#panel-edits) are revision-bound.

## Recipes

- Register a new tab in `tabLoaders`, `TABS` and either `STORY_TAB_VALUES` or `TOOL_TAB_VALUES`. The corresponding
  `storyTabs` or `toolTabs` filter determines whether it reaches `allTabs`. Keep the selected tab reachable or provide a
  fallback when its condition changes.

## Tests

- `src/lib/Others/StructuredMemory/tests/panelMocks.ts` provides `createPanelIo` for each suite's hoisted picker, job,
  fetch and download mocks. Register `vi.mock` in the test file and pass the handles to `setupStructuredMemoryPanel`.
- `src/lib/Others/StructuredMemory/tests/panelHarness.ts` supplies chat fixtures, fake timers and scripted `authFetch`
  to `StructuredMemoryPanel*.test.ts` and `LogTab.test.ts`. `open` tracks the panel for teardown. Use `trackPanelMount`
  for direct mounts and await `unmountPanel()` before remounting. Call `expandStatusRows` before testing a hidden row.
  `e2e/structuredMemoryUi.spec.ts` presses `data-memory-status-more`.
- `StructuredMemoryPanel.test.ts` checks which contents reads remain active across tab changes, chat switches and
  unmount. `StructuredMemoryPanel.records.test.ts` changes the rebuild run during Abandon confirmation and checks the
  captured run ID and the refresh after a conflict.
- `TimelineTab.test.ts` drives Timeline request bounds. `structuredMemoryTextSearch.test.ts` checks stale searches.
  `relationshipGraph.test.ts` checks grouping, filtering and layout. `StructuredMemoryPanel.relationships.test.ts`
  covers refresh and selection. See `StructuredMemoryPanel.entries.test.ts` and
  `StructuredMemoryPanel.pageSchemas.test.ts` for page controls.
  `src/lib/Others/StructuredMemory/StructuredMemoryPanel.pageRelationships.test.ts` exercises Keep and Revert for
  flagged relationships.
- `LogTab.test.ts`, `StructuredMemoryPanel.facts.test.ts` and `StructuredMemoryPanel.threads.test.ts` cover the Log,
  Facts and Threads tabs.
- `StructuredMemoryPanel.pages.test.ts` checks the shell's `data-pane`, the list's folds, counts and orders, the jump
  bar and the Records fold. Reset [device preferences](#state) directly. `memoryPageOrder`, `memoryFactPeople` and
  `rankMemoryStatusRows` have their own cases in `src/ts/process/structuredMemory.test.ts`.
- `e2e/structuredMemoryUi.spec.ts` checks independent scrolling, pinned headers, page scroll reset, narrow Back
  navigation, the short-viewport fallback and Timeline's container scroll. It checks Read heading size and the jump to
  Facts below the pinned header. At wide and 390 px widths it checks that New page and Add fact reveal and focus the
  first field from the bottom of a long list.
- `e2e/structuredMemoryLog.spec.ts` checks whole-chat totals while filtering runs, links to pages and ended threads, and
  expanded cards at 375 px.
- `e2e/transformAndWindowedSeam.spec.ts` checks that Timeline keeps the orphan sweep hidden for a retracted event citing
  a message outside the initial window, both while the full transcript loads and after it arrives.
- Run `pnpm --silent test:agent src/lib/Others/StructuredMemory structuredMemory` for component tests and
  `pnpm --silent test:agent --e2e e2e/{structuredMemoryUi,structuredMemoryLog,transformAndWindowedSeam}.spec.ts` for
  browser coverage. See [read tests](read.md#tests) for slot checks in Preview, the meter and Pages.

## Known Hazards

### Limitations

- Coverage's gap and leaving rows use stored messages and greeting. A reply blanked by a script still counts here, and
  over-budget uncovered history trims at send time. The panel explains this and preview shows the processed form.
  Decision: Structured Memory D8, archive.
- Coverage counts tokens with the tab's scope, whose model settings fall back when a chat's binding is missing, and a
  refresh with unchanged texts does not recount after a tokenizer change.
- Timeline rereads chapters only on `refresh` and after its chapter actions and edits. Other-tab changes and changes
  during another read-only fence appear at the next `refresh`. Decision: Timeline Chapter Synopses C16, 2026-11-18.
- Timeline Read opens a search hit from held coverage. If an in-flight reread marks it retracted, the row disappears
  without notice and Manage still lists it. Decision: owner, 2026-11-21, found-issues review (narrow window, no loss).
- Above `MEMORY_HEALTH_ROUND_BYTES` in live pages alone, contents set `unsupportedPagesUnavailable` and the panel offers
  Pages without the flagged-page list, keep or one-press revert. Page history still offers revert. Decision: owner,
  2026-11-10, narrowed by Structured Memory Quality and Latency D2.
- Opening the panel or the HypaV3 modal loads the whole chat (`memoryTranscriptGate`) for citation reconciliation,
  coverage, positions and writer fences. Decision: owner, 2026-12-09, transport-traffic audit.
- Coverage uploads its gap and leaving rows' text to `/api/tokens/count`. Decision: owner, 2026-12-09, transport-traffic
  audit (a count by message reference is deferred).
- A newly mounted tab needing contents reads the chat's memory route again. Only a read in flight is shared. Memory
  writes from another device move no chat revision or feed entry, so a kept answer would hide them until a refresh.
  Decision: Transport Traffic Remediation plan audit (A2), 2026-12-09.

### Gotchas

- Coverage and Timeline hash cited messages on the main thread. A VM measurement recorded on 2026-11-02 puts the initial
  per-mount cost at about 230 ms for 14 MiB of cited messages. The `memoryMessageHasher` memo avoids hashing unchanged
  sources again. Streaming an uncited reply starts no source hash.
