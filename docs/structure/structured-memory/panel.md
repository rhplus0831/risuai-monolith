# Structured Memory Panel: Tabs, Edits, Writer Line, Log

## Scope

- Owns the memory panel: its coordinator, the status lines above the selected tab, the Pages, Facts, Relationships,
  Held, Timeline, Evidence missing, Coverage, Preview, Log and Settings tabs, panel edits and the writer line.
- Follow [the area map](README.md) for records, writer, lifecycle and rebuild. [Read](read.md) owns prompt selection,
  context reports, receipts, the meter and the health badge, [Threads](threads.md) the Threads tab, and
  [pages](pages.md) the page tools that Pages hosts.

## Files

- `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte`: panel coordinator; `TABS`, `refresh`, `readOnly`.
- `src/App.svelte` mounts the panel. `src/lib/ChatScreens/DefaultChatScreen.svelte` and
  `src/lib/SideBars/CharConfig.svelte` open it.
- `src/lib/Others/StructuredMemory/GreetingCitation.svelte` handles greeting-source navigation and revision-bound
  repairs across Coverage, Timeline and Pages.
- `src/lib/Others/StructuredMemory/CoverageTab.svelte`: message coverage view; `reconciled`, `coverage`, `countedChats`.
- `src/lib/Others/StructuredMemory/PreviewTab.svelte`: preview view; `run`.
- `src/lib/Others/StructuredMemory/PagesTab.svelte`: page reader, editor, search, per-page facts, and flagged sections;
  `readRecord`, `sendChange`, `openAskedEntry`, `sectionReverts`.
- `src/lib/Others/StructuredMemory/MemoryTwoPane.svelte`: the two-pane shell of Pages, Evidence missing and Facts; a
  list pane and a detail body that scroll apart, a pinned header, the body's scroll reset on `resetKey`, and below `sm`
  either the `pane` switch with Back (`narrow="switch"`) or the detail alone (`narrow="detail"`). Its root is
  `data-memory-two-pane`, with the shown pane in `data-pane`.
- `src/lib/Others/StructuredMemory/focusNewMemoryForm.ts` scrolls the New page and Add fact forms into view when they
  mount and focuses the first field.
- `src/lib/Others/StructuredMemory/panelStyles.ts`: class strings shared by the page reader and editor and the Facts
  tab: the section heading, the gaps between and inside sections, the divided list and its row, and the prose line
  height.
- `src/lib/Others/StructuredMemory/FactsTab.svelte`, `MemoryFactHolders.svelte`, `MemoryFactPeople.svelte` &
  `MemoryFactMatrix.svelte`: knowledge fact manager, filters, holders editor, people list (fed by `memoryFactPeople` in
  `structuredMemory.svelte.ts`), and read-only character matrix.
- `src/lib/Others/StructuredMemory/UnsupportedTab.svelte`: the Evidence missing tab, `PagesTab` under
  `only="unsupported"`.
- `src/lib/Others/StructuredMemory/TimelineTab.svelte`: event Read and Manage views (Manage also surfaces retained
  chapters with only retracted surviving members once chapter and coverage revisions match and member statuses are
  known, with chapter-only Delete), Read's text search, the check notice, and repairs; `reconciled`, `readStory`,
  `reveal`, `sendRepair`, `rerecord`.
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

`hypaV3ModalOpen` mounts the panel. It starts on Pages unless `takeMemoryPanelTarget` requests a destination in Pages,
Facts, Relationships, Timeline or Threads. Pages, Facts, Relationships, Threads and Held use `beginContentsRead` to
sequence contents updates. `TABS` splits into the five story tabs (`Pages`, `Relationships`, `Facts`, `Timeline`,
`Threads`, with `Facts` counting `isAsymmetricMemoryFact` items) and the inspection/settings tabs (`Held`,
`Unsupported`, `Coverage`, `Preview`, `Log`, `Settings`) toggled via `data-memory-panel-tools` (whose count sums active
held candidates and flagged evidence sections or pages). Display's `structuredMemoryModalWidth` bounds panel width;
concurrent `readStructuredMemoryContents` share a request by chat/epoch/write count, last departing reader aborts.
Preview runs on demand and ignores stale answers. Other tabs abort on teardown/chat change; `chatEntry(ref)` supplies
preset settings.

The selected tab renders in one container that scrolls. Pages, Evidence missing and Facts fill its height and scroll
inside `MemoryTwoPane` (`data-memory-pane-list`, `data-memory-pane-body`), so the title and Read/Manage switch, or the
Facts bar, stay pinned. Below the shell's minimum height the container scrolls instead, and every control stays
reachable. Other tabs scroll in the container. Choosing another page scrolls the body to its top before a history entry
or search hit scrolls; a reset that comes while the body is hidden waits until it shows. Below `sm` one pane shows:
`pane` turns to `"detail"` when `select` accepts a navigation the user made (rows, search hits, links in the detail,
`focus`, `createPage`), stays for `runTool`, and Back (`data-memory-pane-back`) or a cleared selection sets `"list"`.

The panel and HypaV3 modal use `memoryTranscriptGate` to pin the chat while mounted and call `ensureFullChatLoaded`.
`chatWindow` must hold the transcript and metadata. The gate checks live residency since paging can re-window a pinned
chat ([chat store](../chat-store.md)). Failed or partial loads wait for Try again. The selected tab mounts during
loading and receives `transcriptComplete`. Only Log waits to mount. Until complete, the panel withholds reconciliation,
Coverage, message positions and “message gone” labels, last-send badges, Threads' quiet list, “now” anchor, add and
state changes, Timeline ages, re-record, keep, the orphan sweep and the writer line's record press.

The contents route in `server/src/routes/structuredMemory.ts` is authoritative for `adoption`, `rebuild`,
`recordedLanguage`, `health`, `unsupportedPages` and `heldCandidates`. [Rebuild controls](rebuild.md#a-run) keep the
read-only fence after task end until contents rereads. Releasing read-only also catches record-now work inside a
generation job. `activeTabValue` keeps the contents read alive across tab count changes. `pressRun` reuses the refresh
when a followed job ends. A direct clear still refreshes after confirmation, even if a job ended during the question.

The status rows between the tab bar and the tab are ordered by `rankMemoryStatusRows` over `MEMORY_STATUS_ROWS`:
failures, the [adoption choice](lifecycle.md#the-adoption-choice) and a paused writer line, a rebuild run and the
read-only lines, pending page updates, then the rest; the header comment gives the whole order. The first row renders. A
run's row is never hidden and follows it, so pause, resume and abandon stay a press away. The rest render only after the
count button (`data-memory-status-more`) is pressed, a choice kept for the chat while the panel is open. Hiding a row
changes rendering only. The rebuild offer is Settings' last block, passed as `rebuildOffer` while contents are held with
nothing adoptable and no run. Outside Settings a language change adds a row (`data-memory-language-notice`) whose button
opens Settings.

“Apply now” appears for positive `health.pendingPatches` (missing means zero). Without health the panel counts active
marked rows and contents omits `pendingPatchStatus`. That status splits actionable and held events by stored targets
without reading messages ([deferring](page-updates.md#deferring-page-updates)). With holds, the line shows both counts
and explains why when none is actionable. The raw count still controls the button because flushing settles gone targets.
Pressing submits `memoryFlush`, toasts the result and refreshes. The panel's header comment lists what disables it. The
count adds no badge or meter state.

`HeldTab.svelte` lists active and dismissed [Held Candidates](records.md#held-candidates), refreshes the active count
through `onContents`, opens Pages after promotion and opens Timeline for an event. Other accepted actions install the
returned list and revision. A failed action or a refresh during the write triggers a contents read.

Coverage and Timeline reconcile route facts against the whole transcript without writes. `joinMemoryCoverage` sets row
priority. Coverage, Timeline Manage and Pages share `GreetingCitation` jumps and repairs. Pages Manage reads coverage
for provenance citations and checks the current greeting without hashing cited messages. Timeline Read offers the jump.
`memoryItemsUsed` uses the meter's newest valid report for last-send badges.

### Pages, Timeline, and Threads

The [coverage route](records.md#the-read-routes) returns event facts in storage order at one revision.
`memoryTimelineRows` owns message order and aging. Pages hosts [page tools](pages.md). `open(target)` sets tab `focus`.
`jump(target)` calls `setChatOpen`, then `requestMessageJump` with a message id or `{ greeting: true }`, then closes the
panel.

The Pages list groups title matches with `memoryPageTree`, the scene first. Every other group's header is a button
(`data-memory-page-group-toggle`, `aria-expanded`) with the number of title matches, and folds the group. A group
holding the selected page, and every group while the title filter has text, shows open. The order select
(`data-memory-page-order`) orders rows inside each group with `memoryPageOrder`: used in the last send first (the
default, else contents order), by name, or as added. `shownRows` counts open groups' rows only. The list always renders
through the selected row. Show more adds up to 200 rows from that visible limit, even after a filter clears.

Pages handles Read, Manage and history targets. For the saved scene's required-lane charge, Manage requests
`sceneBudget=only` (`readStructuredMemorySceneBudget`), which answers the charge and revision without the page. The
server counts with the bound model and uses the tab's matching descriptor for Plugin. Pages reuses the last successful
count while the saved chat, eligible greeting text, memory revision, model and tokenizer settings, and required cap
agree. The greeting can name a relationship in a short chat. A pinned chat uses its snapshot's greeting. Pressing
Refresh forces a new count. A failed count shows as unavailable and can be retried by reopening Manage.

- Pages and Timeline Read call `findStructuredMemory` through `memoryTextSearch`, which checks chat, refresh and trimmed
  draft before installing results. Page hits open Pages, fact hits open Facts, and event hits open or reveal an event in
  Timeline. See [read routes](records.md#the-read-routes) for bounds.
- `/find?page=...` joins knowledge facts, relationship shifts, threads and events. `PagesTab.svelte` shows per-page
  facts, navigates `kind: "fact"` hits to `FactsTab`, and rejects stale answers. `FactsTab.svelte` manages
  `factAdd`/`factEdit`/ `factLock`/`factSuppress`/`factKeep`/`factRelease`/`factDelete`.
- Read holds no edit controls. Its page facts (`pageFacts`) list secrets first, eight at once
  (`data-memory-page-facts-all`), hiding lock/edit badges and grouping character facts by perspective
  (`data-memory-page-fact-group`), with "Open in Facts" inline; Reveal, Lock, Delete and Add
  (`data-memory-page-fact-reveal`, `-delete`, `-add-open`, `-add`, `-add-save`) render in Manage only.
- A character page's last-send slot lines (`data-memory-page-slots`) render only in Manage as a closed `<details>` first
  in the body; its summary counts the slots the report includes and leaves out, not stored sections.

`MemoryPageShifts.svelte` groups the already-loaded page mention events by counterparty without more requests. It shows
latest incoming/outgoing changes, filters, sorting, optional notes and expandable chronological history. Six rows
precede show-all. `MemoryOneHop.svelte` offers a responsive neighborhood view with measured curves on wide screens and
stacked clusters on mobile. Both link event history to Timeline and missing pages stay unlinked.

`RelationshipsTab.svelte` reads contents, `/relationships`, and `/relationship-standings`, aborting superseded reads and
accepting only current chat replies. The panel keys the tab by chat identity. Refresh keeps the graph mounted so search,
filters and valid selections survive. If the visible pairs stay the same, refresh also preserves node positions, pan and
zoom. `MemoryRelationshipGraph.svelte` provides filters (including minimum event shifts, which leaves
current-standing-only pairs behind when set above 0), node dragging, pan/zoom and separated node/pair inspectors
(Current standing vs Relationship shifts, plus unlinked name-only entries in the node inspector). `relationshipGraph.ts`
owns shared grouping, filtering, sorting, `standingsForPage` and deterministic force layout. SVG projection uses screen
pixels so font sizes and rounded direction pills remain constant during zoom; mutual directions take separate curved
paths, and standing-only page pairs render as dashed edges without inflating shift counts. Pointer selection remembers
the down target through pointer capture. Page targets can preselect a node.

`MemoryEntryList.svelte` renders each typed page's entry slots (`allowedEntrySlots`), hiding empty slots in Read while
keeping them in Manage. Manage supports item edits, optional page/thread links, locks, evidence keeps, preservation,
release, and deletion. The 500-character warning is advisory; user edits allow 4,000 characters. Search hits highlight
and scroll to `entryId`, and history and Log show entry labels.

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
scrolls the part to the top of the detail's body; it unmounts nothing. Manage, the trash and Evidence missing get no
bar.

Records is a closed `<details>` (`data-memory-page-records`) whose summary counts events, threads and the counterparts
of `groupPageShifts`; its contents stay mounted while closed, so the shift filters survive. Records in the bar opens it
first, and selecting another page closes it. While the naming read is pending the part is a loading line; when it
failed, the part holds `data-memory-page-events-failure` outside any fold; an answer with no events and no threads
leaves the part out.

### The Evidence missing tab

The panel lists Evidence missing when health counts flagged sections or the tab is selected. Without health, a notice
marks counts unknown and the page count still controls listing ([size limit](#limitations)). `PagesTab` filters its tree
by `unsupportedPages` and owns selection and section display. Its list keeps contents order with plain group labels, no
folding and no order select, since the move to the next flagged page walks the contents' pages. Its automatic first
selection and its move to the next flagged page leave the narrow `pane` as it is. Accepted contents update the count
through `onContents` without a second request.

Keep sends `sectionKeep` with `preserve` checked by default. `keepAll` chains answer revisions. `sectionReverts` offers
a [revert](records.md#the-revert-route) when the heading's latest standing entry is a revertable writer change whose
event was retracted or deleted and the section remains flagged. See
[retraction and edits](lifecycle.md#retraction-and-edits).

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

The bar pinned above the facts holds the filter (defaulting to `"asymmetric"` via `isAsymmetricMemoryFact`), the view
toggle (`data-memory-fact-view` switching between List and read-only `MemoryFactMatrix.svelte` `data-memory-fact-matrix`
with `data-memory-fact-matrix-scope`), the search and Add; the filter counts the chosen page's facts. Choosing a page in
List groups rows by `data-memory-fact-role-group` (`knows`, `believes`, `unaware`, `about`); under All with no chosen
page the facts show as secrets, then common facts (`data-memory-fact-group`), each by `updatedAt`. `shown` cuts and
`reveal` indexes this rendered order (switching to List and widening to `"all"` when needed). A row's head
(`data-memory-fact-toggle`, `aria-expanded`) holds the whole text and asymmetry chips (knowers, misbelievers,
`data-memory-fact-unaware-subject`, and `data-memory-fact-unaware-stage` from `scene.participants`); a secret row has a
coloured left edge. Only the open row (`detailsId`) shows links, evidence (`data-memory-fact-evidence`), buttons and the
edit form.

The evidence review status button opens the list with the Missing evidence filter selected. It clears the person and
search filters so the list covers the same facts as the chat-wide count, even from the matrix.

### Panel edits

Pages serializes revision-bound [edits](records.md#the-edit-route). `sendChange` owns the optimistic copy and refusal
recovery. A [new page](pages.md#a-persons-page) uses the contents revision even with no open page. Accepted edits
advance it before rereads. Read-only keeps the draft and disables Save until a reread checks its base.

An open fact edit lives in its row: when the row closes or leaves the rendered list, FactsTab calls
`editDraft.preserve()` and clears `editing`, as a second press on Edit does, and Edit restores the draft while
`fieldsOf(fact)` is unchanged. A reread that finds the edited fact changed still preserves it as a conflict with
`text.changed`. After a confirmed fact edit the tab updates that record and rereads contents for the panel counts. It
reloads fact bodies and scene participants if the revision moved or the edit was unconfirmed.

Timeline uses the coverage revision for text changes and repairs. Covered requests have a 30 s bound after sign-in
through the response body. A timed-out edit rereads before enabling controls because it may have committed.
[Read route deadlines](records.md#the-read-routes)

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
the display detail until refresh. First-page totals survive pagination. Otherwise `memoryRunSummaryView` totals loaded
runs. Ratios use input/output tokens and available totals by kind and stage. Recording, flush, chapter/review and issue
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
- Pages, Timeline and Threads write through the memory routes, and the panel's `readOnly` disables their controls before
  the server's write fence decides. [Panel edits](#panel-edits) are revision-bound.

## Recipes

- Add a new tab's lazy component to `tabLoaders` and its entry to `TABS`; the component takes `MemoryPanelTabProps`.
  Filter conditional tabs in `tabs`, keeping the selected tab listed.

## Tests

- `StructuredMemoryPanel*.test.ts` mounts the panel and App with fake timers and scripted `authFetch`;
  `TimelineTab.test.ts` drives the Timeline request bounds.
- `LogTab.test.ts`, `StructuredMemoryPanel.facts.test.ts` and `StructuredMemoryPanel.threads.test.ts` cover the Log,
  Facts and Threads tabs.
- `StructuredMemoryPanel.pages.test.ts` checks the shell's `data-pane`, the list's folds, counts and orders, the jump
  bar and the Records fold. It sets and resets `memoryPagesFoldedPreference` and `memoryPagesOrderPreference` itself,
  since clearing `localStorage` leaves the writables' values. `memoryPageOrder`, `memoryFactPeople` and
  `rankMemoryStatusRows` have their own cases in `src/ts/process/structuredMemory.test.ts`.
- A test that reads a status row behind the count calls the harness's `expandStatusRows` first, and the browser spec
  presses `data-memory-status-more`.
- `e2e/structuredMemoryUi.spec.ts` checks independent scrolling, pinned headers, page scroll reset, narrow Back
  navigation, the short-viewport fallback and Timeline's container scroll. It checks Read heading size and the jump to
  Facts below the pinned header. At wide and 390 px widths it checks that New page and Add fact reveal and focus the
  first field from the bottom of a long list.
- Focused: the tab command under [read's tests](read.md#tests) runs the panel's test files.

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
- A tab switch reads `/contents` again; only a read in flight is shared. Memory writes from another device move no chat
  revision or feed entry, so a kept answer would hide them until a refresh. Decision: Transport Traffic Remediation plan
  audit (A2), 2026-12-09.

### Gotchas

- Coverage and Timeline hash cited messages on the main thread. A VM measurement recorded on 2026-11-02 puts the initial
  per-mount cost at about 230 ms for 14 MiB of cited messages. The `memoryMessageHasher` memo avoids hashing unchanged
  sources again. Streaming an uncited reply starts no source hash.
