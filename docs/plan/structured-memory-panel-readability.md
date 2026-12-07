# Structured Memory Panel Readability Plan

Status: drafted 2026-12-07 at `606998316` from the owner's questions of the same day (the Pages and Facts tabs of the
memory panel are hard to read, and the list and the detail share one scroll). Not audited yet. D1 to D11 are the
owner's choices of 2026-12-07, made on four mockups shown in that conversation; D12 on are this plan's own and open to
the owner's change. No slice has landed.

Sources: the dialog shell, the status rows, `TABS`, `pressRebuild`, `languageChange` and the header comment of
`src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte`; `select`, `listedPages`, `treeRows`, `shownRows`,
`usedPages`, `selectedFacts`, `effectiveView`, `LABEL`, `FACTS_AT_ONCE`, `RELATIONSHIPS_AT_ONCE` and the snippets
`pageDetail`, `pageFacts`, `pageMentions`, `relationshipsRead`, `entryLists`, `listControls` and `searchHits` of
`src/lib/Others/StructuredMemory/PagesTab.svelte`; `filters`, `ordered`, `filtered`, `pageFilter`, `detailsId` and
`reveal` of `src/lib/Others/StructuredMemory/FactsTab.svelte`; `src/lib/Others/StructuredMemory/MemoryEntryList.svelte`,
`MemoryPageShifts.svelte`, `SettingsTab.svelte` and `UnsupportedTab.svelte`; `MemoryPanelTabProps`, `memoryPageTree`,
`memoryItemsUsed` and `memoryWriterNotice` in `src/ts/process/structuredMemory.svelte.ts`; `preference` in
`src/ts/network/preference.ts`; `listing` in `server/src/data/memoryStore.ts` (read only, to bound what the list can
order by); `e2e/structuredMemoryUi.spec.ts`; `src/lang/en.ts`, `src/lang/ko.ts`; the
[read guide](../structure/structured-memory/read.md) and [UX copy and glossary](../ux-copy.md). The identifiers are
the anchors. Re-verify each cited location before editing (`STRUCTURE.md` protocol step 5).

## Goal

A person reading a chat's memory finds a page, or what one person knows, without losing their place, and sees at a
glance where a section starts and which fact is a secret.

- **The list and the detail scroll apart (D1, D5).** In Pages, Evidence missing and Facts the list and the detail each
  scroll on their own. A page's title and its Read/Manage switch stay in view, and choosing a page shows it from its
  top. On a narrow screen Pages shows the list or the detail, one at a time.
- **A page reads as a document (D2).** A section heading is at least as large as the body text, every plain list uses
  one row style, and Read holds no edit buttons. The last-send diagnostics of a character page are folded.
- **A long list stays findable.** The groups of the Pages list fold and show their counts, and the list can be ordered
  by last-send use or by name (D6).
- **A long page is navigable.** A bar under the page's title jumps to Overview, Relationships, Facts and Records, and
  Records starts folded.
- **Facts are organised by person (D3, D8, D9, D10).** Facts gets a list of people with their fact and secret counts
  beside the facts, which are split into secrets and common facts. A fact is one or two lines until it is pressed.
- **The panel's top is short (D4, D7).** One status row shows; the others wait behind a count. The three rebuild
  buttons move to the Settings tab.
- **Nothing is stored or sent differently.** No route, no stored record, no edit kind and no synced setting changes.

Not goals: ordering the list by last change or by grade, or filtering it by alias (both need new fields in the
server's page listing); splitting `PagesTab.svelte`; the layout of the eight other tabs; which edits exist.

## Terms

- **The shell**: the two-pane layout piece of slice 1: a list pane and a detail pane that each scroll, with an
  optional header pinned above the detail.
- **Narrow**: a viewport below Tailwind's `sm` breakpoint (640 px).
- **Status row**: one of the panel's lines between the tab bar and the selected tab (a failure, an offer, a notice).
- **Part**: one of the four groups of a page's Read view: Overview, Relationships, Facts, Records.

## Current State

- **One scroll for every tab.** The panel puts the selected tab in a single container,
  `flex flex-col flex-1 min-h-0 overflow-y-auto`, below the title, the tab bar and the status rows. All eleven tabs of
  `TABS` render inside it.
- **The Pages layout.** `PagesTab.svelte`'s root is a column. Below `sm` the list stacks above the detail; from `sm` up
  they sit side by side (`sm:flex-row`, the list `sm:w-52 sm:shrink-0`). Neither has its own overflow or a sticky
  part, so the filter input, the list and the page's title scroll away together. `data-memory-page-detail` marks the
  detail column.
- **Choosing a page.** `select(id, guard)` clears the copy and reads the record. It does not touch any scroll
  position. Two targeted scrolls exist: a history entry asked by a jump (`entryScroll`, `scrollIntoView` with
  `block: "nearest"`) and a search hit's entry in `MemoryEntryList.svelte`.
- **The Pages list.** `listedPages` narrows by a substring of the title. `memoryPageTree` groups rows: the scene first,
  then `MEMORY_PAGE_TYPES`' order, each group in the order the contents answer gives, which is creation order. A group
  header is a plain label without a count. `shownRows` shows 200 rows (`ROWS_AT_ONCE`) and a "show more" button; an
  effect raises it for a row selected from another tab. `usedPages` (`memoryItemsUsed(messages, "page")`) puts a dot
  on a page the last send used. The trash follows the tree. The contents answer's page rows carry `id`, `title`,
  `type` and `bytes` only (`listing` in `memoryStore.ts`).
- **Evidence missing.** `UnsupportedTab.svelte` renders `PagesTab` with `only="unsupported"`. That mode lists the
  flagged pages, shows Manage, hides `listControls`, and an effect selects the next flagged page in contents order
  when the selected one is no longer flagged.
- **A page's Read view.** `pageDetail` renders, in this order: the title, the type badge and the Read/Manage switch; for
  a character page with a last-send report, the stored-sections diagnostics (`data-memory-page-slots`); then aliases
  and links, the prose sections, `relationshipsRead`, `entryLists`, `pageFacts` (not for the scene), and
  `pageMentions`: knowledge from events, `MemoryPageShifts`, the threads and the events that name the page. Section
  headings use `LABEL` (`text-xs font-semibold text-textcolor2`) while the body is the tab's `text-sm` in the main text
  colour; the sections are spaced by `gap-5` and each section by `gap-1`.
- **Four list styles in Read.** The current-state section is a filled box; `relationshipsRead` rows have no dividers;
  `MemoryEntryList.svelte` draws each entry as a bordered `article`; facts, knowledge and history use a divided list.
- **Buttons in Read.** `pageFacts` renders in both Read and Manage. Each fact row has "Open in Facts" and, outside the
  trash and Evidence missing, Reveal (a secret), Lock and Delete as outlined buttons, and the add form follows the
  list. `selectedFacts` is every fact whose subject or holder is the page, untruncated.
- **What Read cuts short.** Relationships show eight (`RELATIONSHIPS_AT_ONCE`), knowledge eight (`FACTS_AT_ONCE`),
  relationship shifts six counterparts (`SHIFTS_AT_ONCE` in `MemoryPageShifts.svelte`), each with a show-all button.
- **The Facts tab.** One column: the filter control (`filters`: all, common, secret, and suppressed or Evidence
  missing only while they have facts), a search input, a page select (`pageFilter`: the non-scene pages in contents
  order), the Add button, then every fact of `filtered` as a bordered card in `updatedAt` order (`ordered`), 200 at
  once. `pageFilter` keeps a fact whose subject or holder is the page. A card holds the text, a row of grey badges
  (visibility first), the holders as chips, four to eight outlined buttons, and an "Evidence" toggle (`detailsId`, one
  open at a time) for the quote and the provenance links. `reveal(id)`, used by a jump from another tab, clears the
  filter, the search and `pageFilter`, opens the fact's evidence and scrolls its row into view.
- **The status rows.** Between the tab bar and the tab the panel renders, each on its condition and in this order: the
  Evidence-missing-facts link; the transcript's loading or failure line; the contents read failure; the read-only,
  task and awaiting-sync lines; the adoption offer; the writer line; the health-unavailable line; the pending page
  updates with Apply now; the custom-prompt note; the reset offer; and then either the rebuild run (progress, pause or
  resume, abandon) or the rebuild offer. The offer shows whenever contents are held, nothing is adoptable and no run
  exists: a description, a language-change warning when `languageChange` is set, and three buttons
  (`data-memory-rebuild-action`: `backfill`, `rebuild`, `fresh`). The panel's header comment states this order and
  that pausing, resuming and abandoning a run are always a press away.
- **Tab props.** A tab receives `MemoryPanelTabProps`, which carries `rebuild`, the panel's priced rebuild press;
  Timeline and Pages pass it on. `SettingsTab.svelte` reads `chatRef` and `readOnly` only.
- **State across tabs.** A tab component exists only while selected, so its local state (the Read/Manage choice, the
  selected page) ends with a tab switch.
- **Tests.** Twelve test files use `tests/panelHarness.ts` to mount the panel under happy-dom, which computes no
  layout and no scroll. `e2e/structuredMemoryUi.spec.ts` drives the panel in a browser. Tests select by
  `data-memory-*` attributes: `data-memory-page-detail` in eight files, `data-memory-page-slots` in the pages tests
  and the spec, the status rows mostly in `StructuredMemoryPanel.test.ts` and `StructuredMemoryPanel.records.test.ts`.
- **Device-local preferences.** `preference()` keeps a boolean or a string in `localStorage`. The character catalog
  already keeps its sort this way (`risu-character-catalog-sort`).

## Rules For Every Slice

- Presentation only. Nothing under `server/` or `shared/` changes, and a press sends what it sends today.
- Every existing `data-memory-*` selector keeps its name and what it marks. A slice says which selectors move behind a
  press or to another tab, and adds new ones for its new controls.
- The panel's scroll container stays as it is. The eight tabs this plan does not name scroll as today.
- A slice that changes a shared piece changes every user of it, so Pages, Evidence missing and Facts look alike at
  each slice's end.
- New markup that two components share goes into the new files this plan names. No existing snippet moves out of
  `PagesTab.svelte` (D11).
- Model text and stored strings stay plain text (S1). Colours and borders use theme tokens (U1). New strings go to
  `src/lang/en.ts` and `src/lang/ko.ts` together with their component, within the slot budgets and the Korean glossary
  of `docs/ux-copy.md` (U2).
- A component test asserts structure and state: which rows render, which pane is current, what a press does. An
  assertion about scroll position, visibility at a width, or size goes to `e2e/structuredMemoryUi.spec.ts`. Show each
  new test failing with its guarded line broken (V6). Run `pnpm check:tests` after adding a test file (V8).
- Comments, identifiers and test titles describe current behavior, never this plan or its slices (T5).
- Each slice updates the guide sections it names and the ownership of its new files (`pnpm docs:owner <path>`,
  `pnpm check:docs`).
- `read.md` is 39,282 bytes at `606998316`, 718 below its soft limit. Guide text for this plan replaces the sentences
  it makes wrong and adds only what an editor needs: the file, the selector, the rule. A slice that leaves `read.md`
  over the soft limit reports its bytes and the overage and neither splits nor trims it: that is the owner's decision
  ([size limits](../structure/README.md#size-limits)).
- Full checks: `pnpm check`, `pnpm check:docs`, `pnpm format:check`, `pnpm --silent test:agent`, and the specs
  `pnpm --silent test:agent --e2e` selects for the diff.
- Workflows: `opus-lite` for a slice without a size, `opus-workflow` for a _hard_ slice.

## Order

1 to 8 in order, one at a time. Slices 1 to 5 all edit `PagesTab.svelte`. Slice 6 uses the shell of slice 1 and the
styles of slice 2. Slice 7 depends on no other slice's product code, but it shares `src/lang/en.ts`, `src/lang/ko.ts`,
`read.md`, `e2e/structuredMemoryUi.spec.ts` and the panel's test files with the others, so it does not run beside
them. Slice 8 closes the plan.

## Slice 1. The two-pane shell in Pages and Evidence missing (_hard_, `read.md`)

New file: `src/lib/Others/StructuredMemory/MemoryTwoPane.svelte`. Existing: `PagesTab.svelte`,
`StructuredMemoryPanel.pages.test.ts`, `e2e/structuredMemoryUi.spec.ts`.

- **The shell.** `MemoryTwoPane.svelte` takes three snippets (the list, the detail's pinned header, the detail's body)
  and a bindable `pane` (`"list"` or `"detail"`). It fills the height its parent gives it. The list pane and the
  detail's body each have their own vertical overflow; the header sits above the body and does not scroll. It marks
  itself `data-memory-two-pane` with `data-pane`, and its scrolling elements `data-memory-pane-list` and
  `data-memory-pane-body`. Both panes stay mounted at every width.
- **Filling the panel.** `PagesTab.svelte`'s root takes the height of the panel's container (`flex-1 min-h-0`) and the
  shell takes what the root's other children leave (the Evidence missing checkbox, an import report, a failure). The
  shell keeps a minimum height: when less is left, the panel's container scrolls, as today.
- **What goes where.** The list pane holds `listControls` pinned above its scrolling part, then the used-in-last-send
  legend, the tree, the trash, or `searchHits`. `pageDetail` splits in place into two snippets: the header (title,
  type badge, Read/Manage switch) and the body (everything else). `data-memory-page-detail` stays on an element that
  contains both.
- **From the top.** When the selected page changes, the detail's body scrolls to its top. The two targeted scrolls
  still run after the record arrives and act on the nearest scroller, which is now the body.
- **Narrow.** Below `sm` the shell shows the pane `pane` names and hides the other; from `sm` up it shows both and
  ignores `pane`. `PagesTab.svelte` keeps `pane`: it starts as `"list"`; pressing a list row or a search hit, a link
  inside the detail, or a jump from another tab (`focus`) sets `"detail"`, including a press on the row that is
  already selected; a Back button in the header (`data-memory-pane-back`, shown only when narrow) sets `"list"`; with
  no page selected it is `"list"`. The automatic move to the next flagged page in Evidence missing leaves `pane` as
  it is. Back does not change the selection and so asks no draft question.
- Tests (`StructuredMemoryPanel.pages.test.ts`): `data-pane` after a row press, a press on the selected row, a jump,
  Back, a cleared selection, and the Evidence missing auto-advance; `data-memory-page-detail` still contains the
  title and the sections.
- Browser spec, one new test with a chat of enough pages and a long page to overflow both panes, at the default
  viewport and at a 390 px wide one:
  - scrolling the detail's body leaves the list's scroll position at 0 and keeps the title and the Read/Manage switch
    inside the viewport; scrolling the list leaves the body where it was;
  - after scrolling the body down, choosing another page leaves the body's scroll position at 0;
  - narrow: the list alone is visible; choosing a page shows the detail and hides the list; Back restores the list
    with the same page marked current;
  - the Timeline tab still scrolls in the panel's container.
- Guide: `read.md` (Files: the new file; The memory panel: which tabs own their scroll; Tests: the browser check).

## Slice 2. Headings and one row style (`read.md`)

New file: `src/lib/Others/StructuredMemory/panelStyles.ts`. Existing: `PagesTab.svelte`, `MemoryEntryList.svelte`,
`MemoryPageShifts.svelte`, `e2e/structuredMemoryUi.spec.ts`.

- **The constants.** `panelStyles.ts` exports class strings: a section heading (the body's size or larger, the main
  text colour, semibold), the spacing of a stack of sections and of one section's inside (the gap between sections
  larger than the gap inside one), a divided list and its row (what facts, knowledge and history use today), and the
  line height of prose paragraphs.
- **Read.** The section headings of `pageDetail`, `pageFacts`, `pageMentions`, `MemoryEntryList.svelte` and
  `MemoryPageShifts.svelte` use the heading constant in place of `LABEL` and the two local copies of its classes.
  `relationshipsRead`, the threads list of `pageMentions` and the Read entries of `MemoryEntryList.svelte` use the
  divided list. Prose paragraphs take the line height. Sections keep `max-w-2xl`.
- **The one box.** The current-state section keeps its filled box: it is the only boxed block of Read.
- **Manage.** Its headings (History, the entry slots) use the heading constant. Its editors and entry cards keep their
  borders, since each holds controls.
- `LABEL` stays for the small labels that are not section headings; remove it if none is left.
- Tests: no component test, since nothing a press does changes. The browser test of slice 1 gains one assertion: the
  computed font size of a Read section heading is not smaller than that of the section's body.
- Guide: `read.md` (Files: the new file).

## Slice 3. Read is for reading (`read.md`)

Existing: `PagesTab.svelte`, `StructuredMemoryPanel.facts.test.ts`, `StructuredMemoryPanel.pages.test.ts`,
`StructuredMemoryPanel.test.ts`, `e2e/structuredMemoryUi.spec.ts`, `src/lang/en.ts`, `src/lang/ko.ts`.

- **Page facts in Read.** `pageFacts` learns which view it renders for. In Read a fact row shows the text, a lock mark
  for a secret, the page's stance, the badges and the other holders, and "Open in Facts" as a quiet link
  (`MemoryLinkButton`). It has no Reveal, Lock or Delete button and no add form. Secrets come first, then common
  facts, each in the order of `selectedFacts`; the first eight rows show (`FACTS_AT_ONCE`) and a show-all button
  reveals the rest, as the knowledge list does.
- **Page facts in Manage.** As today: every row with its buttons, then the add form. `data-memory-page-fact-reveal`,
  `data-memory-page-fact-delete` and `data-memory-page-fact-add` exist in Manage only.
- **The diagnostics fold.** `data-memory-page-slots` becomes a `<details>` that starts closed. Its summary is one line
  with the number of sections the last send included and left out; its body is today's lines with today's selectors.
  It is the first element of the detail's body in both views.
- The trash and Evidence missing are unchanged: they show Manage without the three buttons today.
- Tests: Read renders no Reveal, Lock, Delete or add form and Manage does, sending the same edits; the eight-row cut
  and the secrets-first order; the fold is closed at first and holds the same lines. The browser spec opens the fold
  before it reads the slot lines.
- Guide: `read.md` (Pages, Timeline, and Threads).

## Slice 4. The Pages list: folding, counts, order (`read.md`)

Existing: `PagesTab.svelte`, `src/ts/process/structuredMemory.svelte.ts` and its test,
`StructuredMemoryPanel.pages.test.ts`, `src/lang/en.ts`, `src/lang/ko.ts`.

- **Group headers.** A group's header becomes a button with a chevron, the type's name and the number of its rows
  after the title filter (`aria-expanded`, `data-memory-page-group-toggle`). `data-memory-page-group` stays on the
  header's `<li>`. The scene's group, which has one row, gets no button.
- **Folding.** Pressing a header folds or opens its group. The folded types are a device-local preference
  (`preference`, key `risu-memory-pages-folded`, the type names joined by commas; unknown names are ignored). A group
  that holds the selected page, and every group while the title filter has text, shows open whatever is stored.
- **Order.** A select in `listControls` offers three orders, a device-local preference (`risu-memory-pages-order`):
  used in the last send first (the default), by name, and creation order. The order applies inside each group; the
  scene stays first and the type order stays. "Used first" keeps creation order inside the used rows and inside the
  rest, so without a last-send report it is creation order. "By name" compares titles with a numeric,
  case-insensitive collator.
- **A pure function.** The ordering lives beside `memoryPageTree` in `structuredMemory.svelte.ts` as a function of the
  rows, the order and the used ids, with its own test.
- `shownRows` counts the rows of open groups, and the effect that keeps a selected row reachable still holds, since
  the selected page's group is open.
- Evidence missing keeps its plain grouped list in contents order with no folding and no select: its automatic move
  to the next flagged page follows that order (D18).
- Tests: the pure function for the three orders, with and without used ids; a fold survives a remount and ignores an
  unknown stored name; the selected page's group and a filtered list show open; the counts follow the filter; the
  select reorders inside a group and leaves the scene first.
- Guide: `read.md` (Pages, Timeline, and Threads; State: the two preferences).

## Slice 5. The jump bar and folded Records (`read.md`)

Existing: `PagesTab.svelte`, `StructuredMemoryPanel.pages.test.ts`, `StructuredMemoryPanel.pageRelationships.test.ts`,
`e2e/structuredMemoryUi.spec.ts`, `src/lang/en.ts`, `src/lang/ko.ts`.

- **Parts.** Read orders its blocks into four parts, each marked `data-memory-page-part`:
  - Overview: aliases and links, the prose sections, the entry slots (`entryLists`);
  - Relationships: `relationshipsRead`;
  - Facts: `pageFacts`, then the knowledge list of `pageMentions`;
  - Records: `MemoryPageShifts`, the threads and the events that name the page.
- **The bar.** In Read the pinned header gains a row of buttons, one per part that has content, with a count where one
  exists: the relationships of the page, `selectedFacts`, the naming events (`data-memory-page-jump`). Pressing one
  scrolls the detail's body so that part's heading is at the top. With fewer than two parts the bar is absent. The
  page stays one scroll; the bar is not a set of tabs.
- **Records.** The part starts folded behind one line that gives its counts (events, threads, counterparts with
  shifts; `data-memory-page-records`). Pressing the line opens it, and so does pressing Records in the bar. It folds
  again when another page is selected. The read of the naming events still starts at once in Read, since the counts
  and the knowledge list need it.
- Manage keeps its order and gets no bar. Evidence missing and the trash show Manage and are unchanged.
- Tests: the order of the parts and their selectors; a bar button per part with content and none for a single part;
  Records closed at first, opened by its line and by the bar, closed again after another selection; the counts. The
  browser test of slice 1 gains: pressing Facts in the bar brings the facts heading to the top of the body, below the
  pinned header.
- Guide: `read.md` (Pages, Timeline, and Threads).

## Slice 6. Facts by person (_hard_, `read.md`)

New file: `src/lib/Others/StructuredMemory/MemoryFactPeople.svelte`. Existing: `FactsTab.svelte`,
`MemoryTwoPane.svelte`, `src/ts/process/structuredMemory.svelte.ts` and its test, `StructuredMemoryPanel.facts.test.ts`,
`e2e/structuredMemoryUi.spec.ts`, `src/lang/en.ts`, `src/lang/ko.ts`.

- **Counting.** A fact counts for a page when the page is its subject or one of its holders, the rule `pageFilter`
  uses today. A pure function in `structuredMemory.svelte.ts` turns the facts and the contents' pages into the list
  below, with its own test.
- **The people list** (`MemoryFactPeople.svelte`, the shell's list pane): "All" first, selected at the start (D3), with
  the number of facts and of secrets. Then the character pages that have a fact, most facts first and contents order
  among equals, each with its fact count and, when above zero, a lock and its secret count. Then two groups that start
  folded: the pages of other types that have a fact, and the character pages that have none. Scene pages and pages of
  other types without a fact are not listed. The choice is `pageFilter`, with `""` for All; a page that is gone resets
  it, as today.
- **Narrow.** Below `sm` the people list is hidden and today's page select shows in the bar in its place, with the
  same entries in the same order; from `sm` up the select is hidden. Both write `pageFilter`. The shell gets a mode for
  this: the list pane hidden when narrow, the detail always shown, no Back button (D19).
- **The bar**, pinned above the facts as the shell's header: the filter control, the search input and the Add button.
  The filter keeps today's five values and the rule that hides suppressed and Evidence missing at zero (D8); its
  counts are of the chosen page's facts. The notices (`notice`, the adoption hold, the limit) stay above the shell.
  The add form opens at the top of the scrolling list.
- **The list.** Under the filter value `all` the facts show as two headed groups, secrets then common facts, each with
  its count and in `updatedAt` order; an empty group is absent. Under any other value they are one list. `shown` (200
  at once) counts rows across the groups.
- **A row.** `data-memory-fact-item` stays on the `<li>`. Its head is a button (`aria-expanded`) with the fact's whole
  text on the first line and, muted on the second, a lock for a secret, the subject, the holders' names, and the
  badges that apply (locked, corrected, suppressed, Evidence missing). A secret row also carries a coloured left
  border from a theme token; the grey visibility badge goes, since a common fact is the unmarked case. When a person
  is chosen and that person's stance toward the fact is `believes`, the head shows "Believes" (D9).
- **A pressed row** (D10) shows, below its head: the subject and the holders as links to Pages with each holder's
  stance, the quote and the provenance links (`data-memory-fact-evidence`), the buttons with today's conditions and
  selectors, the keep hint, and the edit form while editing. One row is open at a time (`detailsId`). The separate
  "Evidence" toggle goes.
- **A jump** from another tab (`reveal`) chooses All, clears the filter and the search, opens the fact's row and
  scrolls it into view, as today.
- Tests: the pure function (counts, order, the two folded groups, a fact with no holders); choosing a person narrows
  the list and the filter's counts; the two groups under `all` and one list otherwise; no button renders until a row
  is pressed, and each then sends today's edit; a jump opens its row under All; the "Believes" mark; the select and
  the list share `pageFilter`. Browser spec: the people list and the facts scroll apart, and the bar stays in the
  viewport.
- Guide: `read.md` (Files: the new file; Pages, Timeline, and Threads: the Facts paragraph).

## Slice 7. The panel's top (_hard_, `read.md`, `rebuild.md`, `lifecycle.md`)

Existing: `StructuredMemoryPanel.svelte`, `SettingsTab.svelte`, `src/ts/process/structuredMemory.svelte.ts`,
`StructuredMemoryPanel.test.ts`, `StructuredMemoryPanel.records.test.ts`, `e2e/structuredMemoryUi.spec.ts`,
`e2e/structuredMemoryLog.spec.ts`, `src/lang/en.ts`, `src/lang/ko.ts`.

- **Ranked rows.** Each status row keeps its markup, its condition and its selector, and becomes a snippet. The rows
  that apply are ordered by one pure, tested list of row keys (D7):
  1. failures: the transcript's load failure, the contents read failure;
  2. recording is held: the adoption offer, then the writer line when its notice is `paused`;
  3. a run: the rebuild run's row, then the read-only, task and awaiting-sync lines;
  4. the pending page updates;
  5. the rest, in today's order: the transcript's loading line, the writer line of any other kind, the
     health-unavailable line, the reset offer, the language-change notice, the Evidence-missing-facts link, the
     custom-prompt note.
- **One row shows.** The first row renders as today. When others apply, a button after it gives their number
  (`data-memory-status-more`, `aria-expanded`); pressing it shows them below in rank order, and pressing it again
  hides them. A hidden row is not rendered. The choice lasts while the panel is open on the same chat.
- **The run's row is never hidden.** When a rebuild run exists and its row is not the first, it shows directly below
  the first row (D20).
- **The offer moves.** The rebuild offer leaves the top. `MemoryPanelTabProps` gains an optional offer value: the
  press for a mode, whether the buttons are off, and the language change. It is present on the condition the offer has
  today (contents held, nothing adoptable, no run). `SettingsTab.svelte` renders it as its last block: the description,
  the language-change warning when set, and the three buttons with their selectors (`data-memory-rebuild-offer`,
  `data-memory-rebuild-action`) and today's off rule. The existing `rebuild` prop is unchanged.
- **The language change stays visible.** While the offer is present and `languageChange` is set, a status row of rank 5
  carries the warning (`data-memory-rebuild-language`) and a button that opens the Settings tab.
- The panel's header comment is rewritten to state the ranks, the fold, the run's exception and where the offer is.
- Tests: the ranking function; with two rows only the first and the count render, and a press shows the second; the
  run's row beside a failure; the offer is absent at the top and present in Settings with the same presses and off
  states; the language row opens Settings. Existing tests that read a row which is now hidden press the count first.
  The two browser specs do the same where their setup has more than one row.
- Guides: `read.md` (The memory panel, Panel edits), `rebuild.md` (where the rebuild controls are), `lifecycle.md`
  (where the adoption choice and the reset appear).

## Slice 8. Close-out

- Run the full checks on the integrated tree.
- `docs/backlog/deferred-work.md`: record the items of Not In This Plan that are still wanted.
- `docs/backlog/manual-checks.md`: record the Manual Checks that were not run.
- `read.md`: one pass over Files and Tests for the plan's new files, selectors and browser checks; `pnpm check:docs`.

## Decisions

The owner's, 2026-12-07:

- **D1. One plan for the six improvements, without the server.** They lean on each other: Facts reuses the shell, the
  jump bar sits in the pinned header, and Evidence missing shares the Pages component.
- **D2. The fact buttons of Read move to Manage.**
- **D3. Facts opens on "All".** The flat list of every fact and the jumps from other tabs keep working as today.
- **D4. The three rebuild buttons live in the Settings tab.**
- **D5. Narrow screens switch between the list and the detail.**
- **D6. The list is ordered by last-send use, by name, or as today.** Nothing else is possible without the server.
- **D7. One status row shows, in this order: failures, recording held, a run, pending updates, the rest.**
- **D8. The suppressed and Evidence missing filters stay beside All, Common and Secret**, shown only while they have
  facts.
- **D9. A person who only believes a fact gets a "Believes" mark on that row while that person is chosen.**
- **D10. A fact's buttons and evidence show only on the pressed row.**
- **D11. New shared pieces go into new files, and `PagesTab.svelte` is not split.** A split for size waits for the
  owner.

This plan's own:

- **D12. Only Pages, Evidence missing and Facts own their scroll.** They make themselves as tall as the panel's
  container, so that container never overflows for them and needs no change. The other tabs keep relying on it.
- **D13. Both panes stay mounted.** The narrow switch is presentation, so drafts, selections and the component tests
  do not depend on the width.
- **D14. A new page shows from its top.** A targeted scroll (a history entry, a search hit) runs later and wins.
- **D15. The jump bar scrolls; it is not tabs.** A page stays one document that a text search of the browser covers,
  and no part's content is unmounted. Manage gets no bar: its order follows the editing tasks.
- **D16. Records starts folded.** Events, threads and shifts are the longest and least read blocks of a page. Their
  counts stay visible on the fold's line.
- **D17. "Used first" is the default order.** The pages of the current scene rise to the top of each group, and
  without a report it is today's order. The order and the folded groups are per device, as the catalog's sort is.
- **D18. Evidence missing keeps contents order.** Its automatic move to the next flagged page follows that order, and
  a list that reorders under it would make the move look arbitrary.
- **D19. Narrow Facts keeps the select.** A list-then-detail switch would put a tap before the facts, which the tab
  shows at once today.
- **D20. The run's row is never hidden.** The panel promises that pausing, resuming and abandoning a run are always a
  press away.
- **D21. The adoption offer ranks with a paused writer.** While a chat waits for that choice nothing is recorded, and
  the choice is the only thing to press.
- **D22. A language change keeps a row at the top.** It is the one reason to rebuild that the user cannot see from
  the Settings tab alone.
- **D23. The diagnostics are folded, not removed.** They answer why a section was missing from a send.
- **D24. Page facts in Read show secrets first, eight rows at once**, the cut the knowledge list already uses.
- **D25. The shared styles are class constants, not components.** They are used inside snippets and three components,
  and a wrapper component per heading would add markup for no behavior.

## Limitations

- **Layout is proved in one browser.** The component tests cannot see scroll or size. The browser spec checks the
  scroll separation at two widths in headless Chrome; whether the result reads well is judged by hand (Manual
  Checks).
- **The narrow switch follows the viewport, not the panel.** A panel at its minimum width on a wide screen still
  shows two panes.
- **"Used first" moves rows between sends.** A row's position changes when the last send's report changes. By name
  and creation order are stable.
- **A hidden status row announces itself only through the count.** A row that starts to apply while the others are
  hidden changes the number and nothing else.
- **The rebuild is one tab away.** A person who knew the buttons at the top finds them in Settings; only a language
  change points there.
- **Preferences are per browser profile.** The order and the folded groups are not synced and are shared by every
  chat.
- **Tab state still ends with a tab switch.** The selected page, the Read/Manage choice and an open Records fold are
  lost when another tab is chosen, as today.

## Not In This Plan

- Ordering the Pages list by last change or by grade, and filtering it by alias. The page listing carries `id`,
  `title`, `type` and `bytes`; these need new listing fields.
- Ordering a page's relationships by their latest change.
- Splitting `PagesTab.svelte`, or moving its existing snippets into components.
- The layout of the Relationships, Held, Timeline, Threads, Coverage, Preview, Log and Settings tabs, and the tab bar
  itself.
- Keeping the selected page, the view or the folds across tab switches or panel openings.
- Any change to the edits, to what Manage offers, or to the routes.

## Manual Checks

Run on a desktop browser and on a phone, with a chat that has at least thirty character pages, a character page with
more than eight relationships and more than eight facts, and at least one secret. Unrun checks go to
`docs/backlog/manual-checks.md` at close-out.

- Pages, desktop: scroll a long page to its end, then choose another person in the list without scrolling back. The
  new page shows from its top, and the title and the Read/Manage switch never leave the screen.
- Pages, phone: the list fills the tab; choosing a page shows the page alone; Back returns to the list at the place
  it was left.
- A character page in Read: the section headings stand out from the body, the lists look alike, and no button other
  than links and show-all appears. The same page in Manage has every control it had.
- The jump bar: each button lands on its part's heading below the pinned header; Records opens from its line and from
  the bar.
- The list: fold the Concept group, switch to Facts and back, and reopen the panel; the group is still folded. Choose
  "By name" and "Used in last send first" and compare with a page that the last send used.
- Evidence missing with several flagged pages: Keep on the last flagged section moves to the next page, and on a phone
  the detail stays shown.
- Facts, desktop: choose a person; the counts on the filter follow; secrets come first with a lock and a coloured
  edge; pressing a row shows its quote and its buttons, and each button does what it did. Follow "Open in Facts" from
  a page: the fact's row opens under All.
- Facts, phone: the page select replaces the people list and narrows the same way.
- The panel's top in a chat with pending page updates and a custom prompt: one row with Apply now and "1 more". With a
  rebuild running and the connection cut: the failure row and the run's row both show.
- Settings: the three rebuild buttons ask and price as before. Change the memory language: a row at the top says so
  and opens Settings.
- A screen reader or keyboard only: the folded groups, the fold of Records, the status count and a fact row announce
  whether they are open, and every new control is reachable with Tab.
