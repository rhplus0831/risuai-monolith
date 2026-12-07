# Structured Memory Panel Readability Plan

Status: drafted 2026-12-07 at `606998316` from the owner's questions of the same day (the Pages and Facts tabs of the
memory panel are hard to read, and the list and the detail share one scroll), committed at `316c171b4`, then audited
against the code at that commit
([report](../reports/audits/plan-runner/structured-memory-panel-readability-2026-12-07.md)) and corrected in the same
commit as the report; no P1 is open. D1 to D11 are the owner's choices of 2026-12-07, made on four mockups shown in
that conversation; D12 on are this plan's own and open to the owner's change. From the audit: Back belongs to the
shell (slice 1), the two scroll modes with the panel's own scroll as the fallback (D12), the row budget of the folded
list (slice 4), the states of the naming read (slice 5), the rendered order for the cut and a jump (slice 6), and
which rows the status count counts (slice 7). Calls of the audit session that the owner can undo: an edit of a fact is
put away when its row closes or leaves the list (D26 and its Limitation), the language-change row shows only outside
the Settings tab (D22), and separate scrolling needs room (Limitations). Two claims wait for a real browser: the
height chain (A24, settled first by slice 1's browser spec) and focus, announcements and the browser's text search
across folds (A25, Manual Checks). After the audit the owner had the panel's sections split out of `read.md` into
`panel.md` (`e41ed5c2a`); the Guide lines and the guide-size rule below name the new guide, and nothing else changed.
Landed: 1 (`9f143e9a8`), 2 (`7f81521e3`), 3 (`9f8d74eeb`), 4 (`cd25eaf49`), 5 (`1a1f2a2ce`), 6 (`26b580d27`), 7 (`29030af9c`), 8 (`d2130193f`); every slice has landed.

Sources: the dialog shell, the status rows, `TABS`, `pressRebuild`, `chooseTab`, `languageChange` and the header
comment of `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte`; `select`, `createPage`, `runTool`,
`listedPages`, `treeRows`, `shownRows`, `usedPages`, `usedSlots`, `selectedFacts`, `effectiveView`, `LABEL`,
`FACTS_AT_ONCE`, `RELATIONSHIPS_AT_ONCE` and the snippets `pageDetail`, `pageFacts`, `pageMentions`,
`relationshipsRead`, `entryLists`, `listControls` and `searchHits` of `src/lib/Others/StructuredMemory/PagesTab.svelte`;
`filters`, `ordered`, `filtered`, `pageFilter`, `detailsId`, `editing`, `editDraft`, `startEdit` and `reveal` of
`src/lib/Others/StructuredMemory/FactsTab.svelte`; `src/lib/Others/StructuredMemory/MemoryEntryList.svelte`,
`MemoryPageShifts.svelte`, `SettingsTab.svelte` and `UnsupportedTab.svelte`; `groupPageShifts` in
`src/lib/Others/StructuredMemory/relationshipGraph.ts`; `MemoryPanelTabProps`, `memoryPageTree`, `memoryItemsUsed`
and `memoryWriterNotice` in `src/ts/process/structuredMemory.svelte.ts`;
`preference` in `src/ts/network/preference.ts`; `listing` in `server/src/data/memoryStore.ts` (read only, to bound
what the list can order by); `e2e/structuredMemoryUi.spec.ts`; `src/lang/en.ts`, `src/lang/ko.ts`; the
[panel](../structure/structured-memory/panel.md) and [read](../structure/structured-memory/read.md) guides and
[UX copy and glossary](../ux-copy.md). The identifiers are the anchors. Re-verify each cited location before editing
(`STRUCTURE.md` protocol step 5).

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
  beside the facts, which are split into secrets and common facts. A fact shows its text and one line of marks until
  it is pressed.
- **The panel's top is short (D4, D7).** One status row shows; the others wait behind a count. The three buttons of
  the rebuild offer move to the Settings tab.
- **Nothing is stored or sent differently.** No route, no stored record, no edit kind and no synced setting changes.

Not goals: ordering the list by last change or by grade, or filtering it by alias (these need new fields in the
server's page listing); splitting `PagesTab.svelte`; the layout of the eight other tabs; which edits exist.

## Terms

- **The shell**: the two-pane layout piece of slice 1: a list pane and a detail pane that each scroll, with an
  optional header pinned above the detail.
- **Narrow**: a viewport below Tailwind's `sm` breakpoint (640 px).
- **Status row**: one of the panel's lines between the tab bar and the selected tab (a failure, an offer, a notice).
- **Part**: one of the four groups of a page's Read view: Overview, Relationships, Facts, Records.
- **Contents order**: the order in which the contents answer lists pages, which is the order the store inserted them
  (`ORDER BY seq`; an update keeps a row's place).

## Current State

- **One scroll for every tab.** The panel puts the selected tab in a single container,
  `flex flex-col flex-1 min-h-0 overflow-y-auto`, below the title, the tab bar and the status rows. All eleven tabs of
  `TABS` render inside it. No element stands between that container and a tab's root: the lazy loader returns the
  component, `{#key}` adds none, and `UnsupportedTab.svelte` renders `PagesTab` directly.
- **The Pages layout.** `PagesTab.svelte`'s root is a column. Below `sm` the list stacks above the detail; from `sm` up
  they sit side by side (`sm:flex-row`, the list `sm:w-52 sm:shrink-0`). Neither has its own overflow or a sticky
  part, so the filter input, the list and the page's title scroll away together. `data-memory-page-detail` marks the
  detail column, which holds the record failure or a placeholder line and, once the record is held, `pageDetail`.
- **Choosing a page.** `select(id, guard)` returns early for the id already selected or when the draft question is
  declined; otherwise it clears the copy and reads the record. It does not touch any scroll position. The callers are
  list and trash rows, search hits and links inside the detail (presses), the `focus` effect for a jump from another
  tab, and the Evidence missing effect. `createPage` and `runTool` set the selection and install the returned record
  without `select`. Two targeted scrolls exist, both `scrollIntoView` with `block: "nearest"`: a history entry asked by
  a jump (`entryScroll`) and a search hit's entry in `MemoryEntryList.svelte`.
- **The Pages list.** `listedPages` narrows by a substring of the title. `memoryPageTree` groups rows: the scene first,
  then `MEMORY_PAGE_TYPES`' order, each group in contents order. The template flattens the groups and hangs each
  group's label, a plain label without a count, on the group's first row. `shownRows` shows 200 rows (`ROWS_AT_ONCE`)
  and a "show more" button; one effect raises it for a row selected from another tab and another resets it when the
  query changes. `usedPages` (`memoryItemsUsed(messages, "page")`) holds the pages that the newest valid send report
  verifiably used, and puts a dot on them. The trash follows the tree. The contents answer's page rows carry `id`,
  `title`, `type` and `bytes` only (`listing` in `memoryStore.ts`).
- **Evidence missing.** `UnsupportedTab.svelte` renders `PagesTab` with `only="unsupported"`. That mode lists the
  flagged pages and shows Manage without the view switch. It hides `listControls`, the text search, the trash and the
  import, and narrows prose, relationships and entries to the flagged records. An effect selects the first flagged page
  and, when the selected one is no longer flagged, the next one in contents order, wrapping around.
- **A page's Read view.** `pageDetail` renders, in this order: the title, the type badge and the Read/Manage switch; for
  a character page whose verified item in the last send's report carries `slots`, the slot diagnostics
  (`data-memory-page-slots`, before the view's branch, so in both views); then aliases and links, the prose sections,
  `relationshipsRead`, `entryLists`, `pageFacts` (not for the scene), and `pageMentions`: knowledge from events,
  `MemoryPageShifts`, the threads and the events that name the page. Section headings use `LABEL`
  (`text-xs font-semibold text-textcolor2`) while the body is the tab's `text-sm` in the main text colour. The Read
  stack is spaced by `gap-5` and its blocks by `gap-1` to `gap-3` inside.
- **What each block reads.** Overview and the relationships come from the page record. Page facts come from the chat's
  facts read. Knowledge, shifts, threads and events come from one naming read (`/find?page=`), which starts when a page
  is selected in Read and can be pending, failed, empty or cut short by the route's bound.
- **Four list styles in Read.** The current-state section is a filled block; `relationshipsRead` rows have no
  dividers; `MemoryEntryList.svelte` draws each entry as a bordered `article`; facts and knowledge use a divided list,
  as Manage's history does.
- **Buttons in Read.** `pageFacts` renders in both Read and Manage. Each fact row has "Open in Facts" and, outside the
  trash and Evidence missing, Reveal (a secret), Lock and Delete as outlined buttons; the Add opener, and its form once
  opened, follow the list. A failed facts read shows Retry. `selectedFacts` is every fact whose subject or holder is
  the page, untruncated.
- **What Read cuts short.** Relationships show eight (`RELATIONSHIPS_AT_ONCE`), knowledge eight (`FACTS_AT_ONCE`),
  relationship shifts six counterparts (`SHIFTS_AT_ONCE` in `MemoryPageShifts.svelte`), each with a show-all button.
- **The Facts tab.** One column: the filter control (`filters`: all, common, secret, and suppressed or Evidence
  missing only while they have facts or are the selected value), a search input, a page select (`pageFilter`: the
  non-scene pages in contents order), the Add button, then every fact of `filtered` as a bordered card in `updatedAt`
  order (`ordered`), 200 at once. `pageFilter` keeps a fact whose subject or holder is the page. A card holds the
  wrapping text, a row of grey badges (visibility first), the holders as chips, four to eight outlined buttons, and an
  "Evidence" toggle (`detailsId`, one open at a time) for the quote and the provenance links. `reveal(id)`, used by a
  jump from another tab and after an add, clears the filter, the search and `pageFilter`, opens the fact's evidence,
  raises the cut to the fact's index in `ordered` and scrolls its row into view.
- **A fact's edit.** `editing` and `editFields` live in the tab with their own draft slot (`editDraft`), and the form
  renders under the fact's row. Pressing Edit again on the same fact keeps the draft (`editDraft.preserve`) and
  clears `editing`; Edit restores it (`editDraft.restore`). A filter or the cut can hide the row while `editing` stays
  set, which leaves Add and the other rows' buttons off.
- **The status rows.** Between the tab bar and the tab the panel renders, each on its condition and in this order in
  the markup: the Evidence-missing-facts link; the transcript's loading or failure line; the contents read failure;
  the read-only, task and awaiting-sync lines (three conditions in one wrapper); the adoption offer; the writer line;
  the health-unavailable line; the pending page updates with Apply now; the custom-prompt note; the reset offer; and
  then either the rebuild run (progress, pause or resume, abandon) or the rebuild offer. The offer shows whenever
  contents are held, nothing is adoptable and no run exists: a description, a language-change warning when
  `languageChange` is set (`data-memory-rebuild-language`), and three buttons (`data-memory-rebuild-action`:
  `backfill`, `rebuild`, `fresh`). The panel's header comment says where adoption, the writer line, the reset and the
  rebuild sit relative to each other, and that pausing, resuming and abandoning a run are always a press away. A run
  can apply together with the pending updates and with a contents read failure; the adoption offer and a paused
  writer line never apply together.
- **Tab props.** A tab receives `MemoryPanelTabProps`, which carries `rebuild`, the panel's priced rebuild press;
  Pages, Timeline and Coverage pass it to `GreetingCitation` for a greeting repair. The panel gives every tab the same
  props, and `SettingsTab.svelte` reads `chatRef` and `readOnly` only. The panel's own state (`pressing`, `readOnly`,
  `taskLive`, `languageChange`, the held contents) is live whichever tab is selected.
- **State across tabs.** A tab component exists only while selected, so its local state (the Read/Manage choice, the
  selected page) ends with a tab switch.
- **Tests.** Twelve test files use `tests/panelHarness.ts` to mount the panel under happy-dom, which computes no
  layout and no scroll, and which keeps the text of a closed `<details>` in `textContent`.
  `e2e/structuredMemoryUi.spec.ts` drives the panel in headless Chrome at Playwright's default viewport; its fixture
  restores any records it is given. Tests select by `data-memory-*` attributes: `data-memory-page-detail` in six test
  and spec files and in the harness's Read/Manage helper, `data-memory-page-slots` in the pages tests and the spec, the
  status rows mostly in `StructuredMemoryPanel.test.ts` and `StructuredMemoryPanel.records.test.ts`.
- **Device-local preferences.** `preference()` keeps a boolean or a string in `localStorage` as JSON, returns a
  writable store and follows `storage` events. The character catalog also keeps its sort per device
  (`risu-character-catalog-sort`), with its own read and write.
- **Styles.** Tailwind finds class names by scanning the sources, `.ts` files under `src/lib/` included, so a class
  string that exists only in such a file is generated.

## Rules For Every Slice

- Presentation only. Nothing under `server/` or `shared/` changes, and a press sends what it sends today.
- Every existing `data-memory-*` selector keeps its name and what it marks. A slice says which selectors move behind a
  press or to another tab, and adds new ones for its new controls.
- The panel's scroll container stays as it is. The eight tabs this plan does not name scroll as today.
- A shared piece works for every component that uses it at the end of the slice that changes it. Facts takes the shell
  and the shared styles in slice 6 and looks as today until then.
- New markup that two components share goes into the new files this plan names. No existing snippet moves out of
  `PagesTab.svelte` (D11).
- Model text and stored strings render as plain text, never through `{@html}`. Colours and borders use theme tokens
  (U1). New strings go to `src/lang/en.ts` and `src/lang/ko.ts` together with their component, within the slot budgets
  and the Korean glossary of `docs/ux-copy.md` (U2).
- A component test asserts structure and state: which rows render, which pane is current, what a press does. An
  assertion about scroll position, visibility at a width, or size goes to `e2e/structuredMemoryUi.spec.ts`. Show each
  new test failing with its guarded line broken (V6). Run `pnpm check:tests` after adding a test file (V8).
- Comments, identifiers and test titles describe current behavior, never this plan or its slices (T5).
- Each slice updates the guide sections it names and checks that its new files resolve to the Structured Memory guide
  (`pnpm docs:owner <path>`; the folder's rule in `docs/structure/ownership.json` already covers them), then runs
  `pnpm check:docs`.
- The panel's guide is `panel.md`, 17,003 bytes at `e41ed5c2a`; its "Pages, Timeline, and Threads" section holds 4,759
  bytes against a target of 7,000 and a limit of 8,000, above which `pnpm check:docs` fails. Guide text for this plan
  replaces the sentences it makes wrong and adds only what an editor needs: the file, the selector, the rule. A slice
  whose text would bring that section near its target gives its topic its own `###` heading under Flows instead
  (Doc Maintenance, Guide outline). A slice that leaves the file near or over a file limit reports the bytes and
  neither splits nor trims: that is the owner's decision ([size limits](../structure/README.md#size-limits)).
- Full checks: `pnpm check`, `pnpm check:docs`, `pnpm format:check`, `pnpm --silent test:agent`, and the specs
  `pnpm --silent test:agent --e2e` selects for the diff.
- Workflows: `opus-lite` for a slice without a size, `opus-workflow` for a _hard_ slice.

## Order

1 to 8 in order, one at a time. Slices 1 to 5 all edit `PagesTab.svelte`. Slice 6 uses the shell of slice 1 and the
styles of slice 2. Slice 7 depends on no other slice's product code, but it shares `src/lang/en.ts`, `src/lang/ko.ts`,
`panel.md`, `e2e/structuredMemoryUi.spec.ts` and the panel's test files with the others, and
`src/ts/process/structuredMemory.svelte.ts` and its test with slices 4 and 6, so it does not run beside them. Slice 8
closes the plan.

## Slice 1. The two-pane shell in Pages and Evidence missing (_hard_, `panel.md`)

New file: `src/lib/Others/StructuredMemory/MemoryTwoPane.svelte`. Existing: `PagesTab.svelte`,
`StructuredMemoryPanel.pages.test.ts`, `e2e/structuredMemoryUi.spec.ts`, `src/lang/en.ts`, `src/lang/ko.ts` (the Back
label).

- **The shell.** `MemoryTwoPane.svelte` takes three snippets (the list, the detail's pinned header, the detail's body)
  and a bindable `pane` (`"list"` or `"detail"`). It fills the height its parent gives it. The list pane and the
  detail's body each have their own vertical overflow; the header sits above the body and does not scroll. It marks
  itself `data-memory-two-pane` with `data-pane`, and its scrolling elements `data-memory-pane-list` and
  `data-memory-pane-body`. Both panes stay mounted at every width.
- **Back belongs to the shell.** When narrow and the detail is current, the shell itself renders a Back control above
  the header (`data-memory-pane-back`), whatever the detail holds. A record read that is pending or has failed
  therefore still leaves a way back to the list.
- **Filling the panel.** `PagesTab.svelte`'s root takes the height of the panel's container (`flex-1 min-h-0`) and the
  shell takes what the root's other children leave (the Evidence missing checkbox, an import report, a failure). The
  shell keeps a minimum height. While the container gives it that much, the panes scroll and the container does not:
  every promise about separate scrolling and the pinned header is made for this state. When the container gives less
  (a very short viewport, a long import report above the shell), the container scrolls as today and the panes need
  not: the fallback, in which every control stays reachable.
- **What goes where.** The list pane holds `listControls` pinned above its scrolling part, then the used-in-last-send
  legend, the tree, the trash, or `searchHits`. `pageDetail` splits in place into two snippets: the header (title,
  type badge, Read/Manage switch), which renders once the record is held, and the body. Without a record the body
  holds what the detail column holds today: the record failure, the loading line or the select-a-page line.
  `data-memory-page-detail` stays on an element that contains the header and the body in every one of those states.
- **From the top.** When the selected id changes, the detail's body scrolls to its top. The two targeted scrolls
  still run after the record arrives and act on the nearest scroller, which is now the body.
- **Narrow.** Below `sm` the shell shows the pane `pane` names and hides the other; from `sm` up it shows both and
  ignores `pane`. `PagesTab.svelte` keeps `pane`, which starts as `"list"`.
  - It becomes `"detail"` when a navigation the user made is accepted: a list or trash row, a search hit, a link
    inside the detail, a jump from another tab (`focus`), and a page the user just created (`createPage`). A press on
    the row that is already selected counts. A `select` that the draft question declined does not.
  - It stays as it is when a page tool returns another page (`runTool`), and on the automatic first selection and
    the move to the next flagged page in Evidence missing.
  - Back sets `"list"`. It does not change the selection and so asks no draft question. With no page selected `pane`
    is `"list"`.
- Tests (`StructuredMemoryPanel.pages.test.ts`): `data-pane` after a row press, a press on the selected row, a jump, a
  created page, a declined draft question, Back, a cleared selection, and the Evidence missing first selection and
  advance; Back renders and works while the record read is pending and after it failed; `data-memory-page-detail`
  still contains the title and the sections.
- Browser spec, one new test whose fixture restores about thirty pages and one long page, at the default viewport and
  at a 390 px wide one that is set before the panel opens. Settle first that the root and the shell are bounded by
  the panel's container: this plan read that from the markup and the flex rules only.
  - scrolling the detail's body leaves the list's scroll position at 0 and keeps the title and the Read/Manage switch
    inside the viewport; scrolling the list leaves the body where it was;
  - after scrolling the body down, choosing another page leaves the body's scroll position at 0;
  - narrow: the list alone is visible; choosing a page shows the detail and hides the list; Back restores the list
    with the same page marked current;
  - the fallback: with a viewport too short for the shell's minimum, the panel's container scrolls and the last list
    row and the end of the page can both be reached;
  - the Timeline tab still scrolls in the panel's container.
- Guide: `panel.md` (Files: the new file; The memory panel: which tabs own their scroll and the fallback; The Evidence
  missing tab: the pane on the first selection and the advance; Tests: the browser check).

## Slice 2. Headings and one row style (`panel.md`)

New file: `src/lib/Others/StructuredMemory/panelStyles.ts`. Existing: `PagesTab.svelte`, `MemoryEntryList.svelte`,
`MemoryPageShifts.svelte`, `e2e/structuredMemoryUi.spec.ts`.

- **The constants.** `panelStyles.ts` exports class strings: a section heading (the body's size or larger, the main
  text colour, semibold), the spacing of a stack of sections and of one section's inside (the gap between sections
  larger than the gap inside one), a divided list and its row (what facts and knowledge use today), and the line
  height of prose paragraphs.
- **Read.** The six uses of `LABEL` in `PagesTab.svelte` (prose sections, relationships, page facts, knowledge, naming
  threads, naming events) and the same classes written out for the headings of `MemoryEntryList.svelte` and
  `MemoryPageShifts.svelte` take the heading constant. `LABEL` then has no use and goes. `relationshipsRead`, the
  threads list of `pageMentions` and the Read entries of `MemoryEntryList.svelte` use the divided list. Prose
  paragraphs take the line height. Sections keep `max-w-2xl`.
- **What keeps its small label.** The nested history heading of `MemoryRelationshipHistory.svelte` and the headings of
  the Relationships tab's graph, which are not section headings of a page.
- **The one filled block.** The current-state section keeps its fill: it is the only filled prose block of Read. The
  one-hop diagram keeps its own frame.
- **Manage.** Its section headings (History, the entry slots) use the heading constant. Its editors and entry cards
  keep their borders, since each holds controls.
- Tests: no component test, since nothing a press does changes. The browser test of slice 1 gains one assertion: the
  computed font size of a Read section heading is not smaller than that of the section's body.
- Guide: `panel.md` (Files: the new file; Tests: the heading assertion).

## Slice 3. Read is for reading (`panel.md`)

Existing: `PagesTab.svelte`, `StructuredMemoryPanel.facts.test.ts`, `StructuredMemoryPanel.pages.test.ts`,
`e2e/structuredMemoryUi.spec.ts`, `src/lang/en.ts`, `src/lang/ko.ts`.

- **Page facts in Read.** `pageFacts` learns which view it renders for. In Read a fact row shows the text, a lock mark
  for a secret, the page's stance, the badges and the other holders, and "Open in Facts" as a quiet link
  (`MemoryLinkButton`). It has no Reveal, Lock or Delete button, no Add opener and no add form. The facts read's
  Retry and the links to other pages stay. Secrets come first, then common facts, each in the order of
  `selectedFacts`; the first eight rows show (`FACTS_AT_ONCE`) and a show-all button reveals the rest, as the
  knowledge list does.
- **Page facts in Manage.** As today: every row with its buttons, then the Add opener and its form. The selectors
  `data-memory-page-fact-reveal`, `data-memory-page-fact-delete`, `data-memory-page-fact-add-open`,
  `data-memory-page-fact-add` and `data-memory-page-fact-add-save` exist in Manage only.
- **The diagnostics fold.** `data-memory-page-slots` becomes a `<details>` that starts closed. Its summary is one line
  with the number of slots the last send's report lists as included and as left out, counted from the same lines the
  block shows today; it does not claim a count of stored sections or entries. Its body is today's lines with today's
  selectors and today's condition. It is the first element of the detail's body in both views.
- The trash and Evidence missing are unchanged: they show Manage without the three buttons today.
- Tests: Read renders no Reveal, Lock, Delete, Add opener or add form and Manage does, sending the same edits; the
  eight-row cut and the secrets-first order; the fold is closed at first and holds the same lines. The browser spec
  opens the page's fold before an assertion that needs its lines visible.
- Guide: `panel.md` (Pages, Timeline, and Threads).

## Slice 4. The Pages list: folding, counts, order (`panel.md`)

Existing: `PagesTab.svelte`, `src/ts/process/structuredMemory.svelte.ts` and its test,
`StructuredMemoryPanel.pages.test.ts`, `tests/panelHarness.ts` when the preference reset is shared,
`src/lang/en.ts`, `src/lang/ko.ts`.

- **Group headers.** The list renders by group: a header for each group, whether or not its rows show, then the
  group's rows. A header is a button with a chevron, the type's name and the number of the group's rows after the
  title filter (`aria-expanded`, `data-memory-page-group-toggle`). `data-memory-page-group` stays on the header's
  `<li>`. The scene's group, which has one row, gets no button.
- **Folding.** Pressing a header folds or opens its group. The folded types are a device-local preference
  (`preference`, key `risu-memory-pages-folded`, the type names joined by commas; a name that is not a page type is
  ignored). A group that holds the selected page, and every group while the title filter has text, shows open
  whatever is stored.
- **Order.** A select offers three orders, a device-local preference (`risu-memory-pages-order`; a stored value that
  is none of the three reads as the default): used in the last send first (the default), by name, and contents order.
  The select sits beside the filter's form in `listControls`, not inside it, since that form's submit runs the text
  search. The order applies inside each group; the scene stays first and the type order stays. "Used first" puts the
  pages of `usedPages` first and keeps contents order inside them and inside the rest, so without a valid send report
  it is contents order. "By name" compares titles with a numeric, case-insensitive collator.
- **A pure function.** The ordering lives beside `memoryPageTree` in `structuredMemory.svelte.ts` as a function of the
  rows, the order and the used ids, with its own test.
- **The row budget.** `shownRows` is spent on the rows of open groups only. The list renders through the selected row
  whenever that row passes the filter, computed from the row's index and not raised by an effect, so a query reset, a
  fold or a change of order cannot cut the selection off.
- Evidence missing keeps its plain grouped list in contents order with no folding and no select: its automatic move
  to the next flagged page walks the contents' pages (D18).
- Tests: the pure function for the three orders, with and without used ids; a fold survives a remount and ignores an
  unknown stored name, and an unknown stored order reads as the default; the selected page's group and a filtered
  list show open; a selected row past the budget stays rendered after a query is cleared, a group is folded and the
  order changes; the counts follow the filter; the select reorders inside a group and leaves the scene first. The
  tests set and reset both preferences themselves: the writable keeps its value when the storage alone is cleared.
- Guide: `panel.md` (Pages, Timeline, and Threads; State: the two preferences; The Evidence missing tab: the list keeps
  contents order).

## Slice 5. The jump bar and folded Records (`panel.md`)

Existing: `PagesTab.svelte`, `StructuredMemoryPanel.pages.test.ts`, `StructuredMemoryPanel.pageRelationships.test.ts`,
`StructuredMemoryPanel.relationships.test.ts`, `e2e/structuredMemoryUi.spec.ts`, `src/lang/en.ts`, `src/lang/ko.ts`.

- **Parts.** Read orders its blocks into four parts, each marked `data-memory-page-part`:
  - Overview: aliases and links, the prose sections, the entry slots (`entryLists`);
  - Relationships: `relationshipsRead`;
  - Facts: `pageFacts`, then the knowledge list of `pageMentions`;
  - Records: `MemoryPageShifts`, the threads and the events that name the page.
- **The bar.** In Read the pinned header gains a row of buttons, one per part that renders for this page, with a count
  of what is loaded where one exists: the page's relationships, `selectedFacts`, the naming events
  (`data-memory-page-jump`). A scene has no facts block and no relationship or entry slots, and a note has no typed
  slots, so their bars are shorter. Pressing a button brings that part's heading into view below the pinned header,
  at the top of the body when the body can scroll that far. With fewer than two parts the bar is absent. The page
  stays one scroll; the bar is not a set of tabs.
- **Records.** The part is a `<details>` that starts closed (`data-memory-page-records`), so what is inside stays
  mounted and `MemoryPageShifts` keeps its filters while closed. Its summary line gives the loaded counts: events,
  threads, and the counterparts `groupPageShifts` returns. Pressing the line opens it, and so does pressing Records in
  the bar. It closes again when another page is selected. The event list keeps its own cap and its notice.
- **The naming read's states.** The read still starts at once in Read, since the counts and the knowledge list need
  it. While it is pending, the Records line says so. When it failed, the failure line
  (`data-memory-page-events-failure`) shows in the fold's place and is never inside the fold. The knowledge list is
  absent until the read has answered.
- Manage keeps its order and gets no bar. Evidence missing and the trash show Manage and are unchanged.
- Tests: the order of the parts and their selectors; a bar button per rendered part and none for a single part, for a
  character, a scene and a note; Records closed at first, opened by its line and by the bar, closed again after
  another selection; the pending and failed naming read; the counts. The existing relationship and naming tests open
  Records before they press its controls. The browser test of slice 1 gains: pressing Facts in the bar brings the
  facts heading into view below the pinned header.
- Guide: `panel.md` (Pages, Timeline, and Threads; Tests: the jump assertion).

## Slice 6. Facts by person (_hard_, `panel.md`)

New file: `src/lib/Others/StructuredMemory/MemoryFactPeople.svelte`. Existing: `FactsTab.svelte`,
`MemoryTwoPane.svelte`, `panelStyles.ts`, `src/ts/process/structuredMemory.svelte.ts` and its test,
`StructuredMemoryPanel.facts.test.ts`, `e2e/structuredMemoryUi.spec.ts`, `src/lang/en.ts`, `src/lang/ko.ts`.

- **Counting.** A fact counts for a page when the page is its subject or one of its holders, the rule `pageFilter`
  uses today, and once even when the page is both. All counts every fact once, including a fact without holders and
  one that names a page which cannot be chosen (missing, in the trash, or the scene); such a fact stays reachable
  under All and shows the missing-page label as today. A pure function in `structuredMemory.svelte.ts` turns the
  facts and the contents' pages into the list below, with its own test.
- **The people list** (`MemoryFactPeople.svelte`, the shell's list pane): "All" first, selected at the start (D3), with
  the number of facts and of secrets. Then the character pages that have a fact, most facts first and contents order
  among equals, each with its fact count and, when above zero, a lock and its secret count. Then two groups that start
  folded: the pages of other types that have a fact, and the character pages that have none. Scene pages and pages of
  other types without a fact are not listed. The choice is `pageFilter`, with `""` for All; a page that is gone resets
  it, as today.
- **Narrow.** Below `sm` the people list is hidden and the page select shows in the bar in its place, now with the
  people list's entries in the people list's order; from `sm` up the select is hidden. Both write `pageFilter`. The
  shell gets a mode for this: the list pane hidden when narrow, the detail always shown, no Back control (D19).
- **The bar**, pinned above the facts as the shell's header: the filter control, the search input and the Add button.
  The filter keeps today's five values and today's rule: suppressed and Evidence missing show only while their count
  is above zero or they are the selected value (D8). The counts are of the chosen page's facts. The notices (`notice`,
  the adoption hold, the limit) stay above the shell. The add form opens at the top of the scrolling list and is not
  tied to a row.
- **The list.** Under the filter value `all` the facts show as two headed groups, secrets then common facts, each with
  its count and in `updatedAt` order; an empty group is absent. Under any other value they are one list. `shown` (200
  at once) cuts the rows in this rendered order, and `reveal` computes the index it raises the cut to in the same
  order.
- **A row.** `data-memory-fact-item` stays on the `<li>`. Its head is a button (`aria-expanded`) with the fact's text
  in full, wrapping as today and never cut short, and one muted line below it: a lock for a secret, the subject, the
  holders' names, and the badges that apply (locked, corrected, suppressed, Evidence missing). A secret row also
  carries a coloured left border from a theme token; the grey visibility badge goes, since a common fact is the
  unmarked case. When a person is chosen and that person is a holder whose stance is `believes`, the head shows
  "Believes" (D9); a match by subject alone shows no stance.
- **A pressed row** (D10) shows, below its head: the subject and the holders as links to Pages with each holder's
  stance, the quote and the provenance links (`data-memory-fact-evidence`), the buttons with today's conditions and
  selectors, the keep hint, and the edit form while editing. One row is open at a time (`detailsId`). The separate
  "Evidence" toggle goes.
- **An edit lives in the open row** (D26). When the row being edited closes or leaves the list (its head pressed,
  another row opened, or a person, filter, search, cut or reread after which the row is no longer rendered), the edit
  is put away the way pressing Edit again puts it away today: `editDraft.preserve()` keeps the draft and `editing` is
  cleared, so `editing` is never set without its form on screen. Edit on that fact restores the draft while the fact
  is as it was (`editDraft.restore` needs the same fact and the same saved base). If the fact changed in between, for
  example by Reveal on that row, Edit opens the current fact and the typed text stays copyable under Unsaved editor
  drafts. A reread that finds the fact being edited changed or gone behaves as today: `preserve(true)`, `editing`
  cleared and the changed notice.
- **A jump** from another tab (`reveal`) chooses All, clears the filter and the search, opens the fact's row and
  scrolls it into view, as today.
- Tests: the pure function (counts, order, the two folded groups, a fact with no holders, a page that is both subject
  and holder, a fact naming a missing page); choosing a person narrows the list and the filter's counts, and a
  selected special value stays at zero; the two groups under `all` and one list otherwise; no button renders until a
  row is pressed, and each then sends today's edit (the existing tests open the row first); an edit put away by
  closing its row, by another row and by a person who does not hold the fact, restored by Edit, and after Reveal on
  that row opening the current fact with the draft kept as a conflict; a jump opens its row under All, also
  for a common fact that sits past the cut behind more than 200 secrets; the "Believes" mark; the select and the list
  share `pageFilter`. Browser spec: the people list and the facts scroll apart, and the bar stays in the viewport.
- Guide: `panel.md` (Files: the new file; The memory panel: Facts owns its scroll too; Pages, Timeline, and Threads:
  the Facts paragraph; Panel edits: when an edit is put away).

## Slice 7. The panel's top (_hard_, `panel.md`, `rebuild.md`, `lifecycle.md`)

Existing: `StructuredMemoryPanel.svelte`, `SettingsTab.svelte`, `src/ts/process/structuredMemory.svelte.ts` and its
test, `StructuredMemoryPanel.test.ts`, `StructuredMemoryPanel.records.test.ts`, `StructuredMemoryPanel.threads.test.ts`
(it reads the read-only marker), `e2e/structuredMemoryUi.spec.ts`, `e2e/structuredMemoryLog.spec.ts`,
`src/lang/en.ts`, `src/lang/ko.ts`.

- **Ranked rows.** Each status row keeps its markup, its condition and its selector, and becomes a snippet. The rows
  that apply are ordered by one pure, tested list of row keys in `structuredMemory.svelte.ts` (D7):
  1. failures: the transcript's load failure, the contents read failure;
  2. recording is held: the adoption offer, then the writer line when its notice is `paused`;
  3. a run: the rebuild run's row with its progress, stop line and buttons together, then the read-only, task and
     awaiting-sync lines;
  4. the pending page updates;
  5. the rest, in this order: the transcript's loading line, the writer line of any other kind, the
     health-unavailable line, the reset offer, the language-change notice, the Evidence-missing-facts link, the
     custom-prompt note.
- **What shows.** The first row is the primary row and renders as today. A rebuild run's row that is not the primary
  row renders directly below it (D20). The rows left after those are the remaining rows. When there are any, a button
  gives their number (`data-memory-status-more`, `aria-expanded`); pressing it shows them below, in rank order, and
  pressing it again hides them. A hidden row is not rendered, so its live region is absent while it is hidden. The
  choice lasts while the panel is open on the same chat.
- **The offer moves** (D4). The rebuild offer leaves the top. `MemoryPanelTabProps` gains an optional offer value: the
  press for a mode (`pressRebuild`), whether the buttons are off, and the language change. It is present on the
  condition the offer has today (contents held, nothing adoptable, no run), and the panel passes it like its other
  props. `SettingsTab.svelte` renders it as its last block: the description, the language-change warning when set,
  still marked `data-memory-rebuild-language`, and the three buttons with their selectors
  (`data-memory-rebuild-offer`, `data-memory-rebuild-action`) and today's off rule. The existing `rebuild` prop, the
  priced rebuild of a greeting repair, is unchanged.
- **The language change stays visible.** While the offer's condition holds, `languageChange` is set and the selected
  tab is not Settings, a status row of rank 5 carries the warning (`data-memory-language-notice`) and a button that
  selects the Settings tab through `chooseTab`. In Settings the offer's own warning says it.
- The panel's header comment is rewritten to state the ranks, the fold, the run's exception and where the offer is.
- Tests: the ranking function; with two rows only the first and the count render, and a press shows the second; a
  failure, the run's row and the pending updates together show two rows, the failure and the run, and count the
  rest, which holds the read-only line a run always brings and the pending updates; the offer is absent at the top
  and present in Settings with the same presses and off states; the language row shows outside Settings, selects it,
  and is absent there; a hidden row's `role="status"` element is not in the document. Existing tests that read a row
  which is now hidden press the count first, and the two browser specs do the same where their setup has more than
  one row.
- Guides: `panel.md` (The memory panel, Panel edits, The writer line), `rebuild.md` (Files, A run, The language change),
  `lifecycle.md` (The adoption choice).

## Slice 8. Close-out

- Run the full checks on the integrated tree.
- `docs/backlog/deferred-work.md`: record the items of Not In This Plan that are still wanted.
- `docs/backlog/manual-checks.md`: record the Manual Checks that were not run.
- `panel.md`: one pass over Files and Tests for the plan's new files, selectors and browser checks;
  `pnpm check:docs`.

## Decisions

The owner's, 2026-12-07:

- **D1. One plan for the six improvements, without the server.** They lean on each other: Facts reuses the shell, the
  jump bar sits in the pinned header, and Evidence missing shares the Pages component.
- **D2. The fact buttons of Read move to Manage.**
- **D3. Facts opens on "All".** The list of every fact and the jumps from other tabs keep working as today.
- **D4. The three buttons of the rebuild offer live in the Settings tab.** The priced rebuild that a greeting repair
  offers in Pages, Timeline and Coverage is another path and stays where it is.
- **D5. Narrow screens switch between the list and the detail.**
- **D6. The list is ordered by last-send use, by name, or in contents order.** Orders by last change or by grade, and
  a filter by alias, need fields the page listing does not carry.
- **D7. One status row shows, in this order: failures, recording held, a run, pending updates, the rest.**
- **D8. The suppressed and Evidence missing filters stay beside All, Common and Secret**, shown only while they have
  facts or are selected.
- **D9. A person who only believes a fact gets a "Believes" mark on that row while that person is chosen.**
- **D10. A fact's buttons and evidence show only on the pressed row.**
- **D11. New shared pieces go into new files, and `PagesTab.svelte` is not split.** A split for size waits for the
  owner.

This plan's own:

- **D12. Only Pages, Evidence missing and Facts own their scroll.** They make themselves as tall as the panel's
  container, so that container does not overflow for them while the shell fits; when it does not fit, the container's
  scroll is the fallback. The other tabs keep relying on the container.
- **D13. Both panes stay mounted.** The narrow switch is presentation, so drafts, selections and the component tests
  do not depend on the width.
- **D14. A new page shows from its top.** A targeted scroll (a history entry, a search hit) runs later and wins.
- **D15. The jump bar scrolls; it is not tabs.** A page stays one document and no part's content is unmounted. Manage
  gets no bar: its order follows the editing tasks.
- **D16. Records starts folded.** Events, threads and shifts are the longest and least read blocks of a page. Their
  counts stay visible on the fold's line.
- **D17. "Used first" is the default order.** The pages the newest send report verifiably used rise to the top of each
  group, and without such a report it is contents order. The order and the folded groups are per device.
- **D18. Evidence missing keeps contents order.** Its automatic move to the next flagged page walks the contents'
  pages, and a list that reorders under it would make the move look arbitrary.
- **D19. Narrow Facts keeps the select.** A list-then-detail switch would put a tap before the facts, which the tab
  shows at once today.
- **D20. The run's row is never hidden.** The panel promises that pausing, resuming and abandoning a run are always a
  press away.
- **D21. The adoption offer ranks with a paused writer.** While a chat waits for that choice nothing is recorded, and
  it is the recording choice the user has to settle.
- **D22. A language change keeps a row at the top outside Settings.** It is the one reason to rebuild that a person on
  another tab would not see. It is an ordinary rank-5 row and can be among the hidden ones.
- **D23. The diagnostics are folded, not removed.** They answer why a section was missing from a send.
- **D24. Page facts in Read show secrets first, eight rows at once**, the cut the knowledge list already uses.
- **D25. The shared styles are class constants, not components.** They are used inside snippets and three components,
  and a wrapper component per heading would add markup for no behavior.
- **D26. An edit is put away when its row closes or leaves the list.** It reuses what pressing Edit again does
  today, keeps the draft, and removes today's case of an edit that is active with its form off screen.

## Limitations

- **Layout is proved in one browser.** The component tests cannot see scroll or size. The browser spec checks the
  scroll separation at two widths in headless Chrome; whether the result reads well is judged by hand (Manual
  Checks).
- **Separate scrolling needs room.** On a viewport too short for the shell's minimum height, or below a long import
  report, Pages, Evidence missing and Facts scroll with the panel's container as today, and the pinned header can
  leave the screen.
- **The narrow switch follows the viewport, not the panel.** A panel at its minimum width on a wide screen still
  shows two panes.
- **"Used first" moves rows between sends.** A row's position changes when the newest send report changes. By name
  and contents order are stable.
- **A hidden status row announces itself only through the count.** A row that starts to apply while the others are
  hidden changes the number and nothing else; the count is a button, not a live region, and a hidden row's own live
  region does not exist until it is shown.
- **An edit of a fact is put away by navigation.** Opening another row, or choosing a person, filter or search under
  which the edited row is no longer listed, closes the form. The draft is kept for the tab session, in memory, as
  every editor draft is: Edit on that fact brings it back while the fact is unchanged, and after a change to the fact
  the typed text is under Unsaved editor drafts to copy. A page reload drops it, as it drops an open edit today.
- **The rebuild is one tab away.** A person who knew the buttons at the top finds them in Settings; only a language
  change points there.
- **Preferences are per browser profile.** The order and the folded groups are not synced and are shared by every
  chat.
- **Tab state still ends with a tab switch.** The selected page, the Read/Manage choice and an open Records fold are
  lost when another tab is chosen, as today.
- **Not checked by any test.** Where keyboard focus goes after Back hides the pane it was in or after a status row
  disappears, what a screen reader says at those moments, and what the browser's own text search finds inside a
  closed fold. They are in the Manual Checks.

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
  it was left. Back is there while a page is still loading.
- A character page in Read: the section headings stand out from the body, the lists look alike, and no editing
  control appears. What is left to press are links, show-all and fold toggles, the past-lines toggle, the shift
  filters and the jump bar. The same page in Manage has every control it had.
- The jump bar: each button brings its part's heading below the pinned header; Records opens from its line and from
  the bar, and the shift filters keep their choice after it is closed and opened again.
- The list: fold the Concept group, switch to Facts and back, and reopen the panel; the group is still folded. Choose
  "By name" and "Used in last send first" and compare with a page that the last send used.
- Evidence missing with several flagged pages: Keep on the last flagged section moves to the next page, and on a phone
  the detail stays shown.
- Facts, desktop: choose a person; the counts on the filter follow; secrets come first with a lock and a coloured
  edge; a long fact shows whole; pressing a row shows its quote and its buttons, and each button does what it did.
  Start an edit, choose another person, come back and press Edit: the typed text is there. Follow "Open in Facts"
  from a page: the fact's row opens under All.
- Facts, phone: the page select replaces the people list and narrows the same way.
- The panel's top in a chat with pending page updates and a custom prompt: one row with Apply now and "1 more". With a
  rebuild running and the connection cut: the failure row and the run's row both show.
- Settings: the three rebuild buttons ask and price as before. Change the memory language, then choose another tab: a
  row at the top says so and opens Settings (behind the count when another row comes first).
- A short window (a phone held sideways): Pages still lets every row and the end of a page be reached.
- Keyboard only and a screen reader: the folded groups, the Records fold, the status count and a fact row announce
  whether they are open, and every new control is reachable with Tab. After Back, after a row is hidden, and after a
  status row's button removes that row, focus is not lost to the page's start.
- The browser's own text search on a long page in Read: note whether it finds text inside the closed Records fold.
