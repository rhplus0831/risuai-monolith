# Structured Memory Panel Readability Plan audit, 2026-12-07

- Plan: `docs/plan/structured-memory-panel-readability.md`
- Commit audited: `316c171b4`. The confirmation turn read the uncommitted corrections in the working tree.
- Mode: `full`, then one read-only confirmation turn over the changed sentences. No fresh view was needed: no P1 was
  open after the first attempt.
- Model: GPT-6.2-Sol (`xhigh`, read-only, 2 turns, about 16 minutes and 7.2 M tokens), Sol because the plan changes
  nothing under `server/` or `shared/`; `read_only_violation: false` after both turns. The auditor ran no Vitest and
  no Playwright; it probed happy-dom and the Tailwind compiler in memory.

**No P1 is `open`.** The one P1 (A1) and twenty of the twenty-two P2 and P3 findings were corrected in the plan and
confirmed. Two P2 corrections were disputed on their wording and were then rewritten in the auditor's words, after
the last turn, so they were not read again: **A9** (an edit of a fact is put away when its row closes or leaves the
list; the dispute was that "Edit restores it" holds only while the fact is unchanged) and **A13** (the status count;
the dispute was one test sentence that gave the wrong number). Two claims stay `unverified`, both about a real
browser (A24, A25).

Calls of this session that the owner can undo: **A9** adds a rule, D26, with its Limitation ("An edit of a fact is put
away by navigation"); **A14** shows the language-change row only outside the Settings tab (D22); **A2** records that
separate scrolling needs room and that the panel's own scroll is the fallback (D12, Limitations).

## Counts

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------- | --------------------------- | -------- |
| P1         | 1           | 0                           | 0        |
| P2         | 13          | 0                           | 0        |
| P3         | 9           | 0                           | 0        |
| unverified | 2           | 0                           | 2        |

## How it went

1. **Audit.** Sol checked the Current State claim by claim and found most of it right (the single scroll container
   with no wrapper between it and a tab's root, the Pages layout, the list's grouping and cut, the Read order, the
   Facts column, the status rows' order and conditions, the harness and selector counts apart from one). Its findings
   were almost all about the new behavior: states the draft did not cover (a pending or failed record read behind
   Back, a short viewport, the naming read while pending or failed, an edit whose form leaves the screen, a selected
   filter at zero), orders that the draft assumed were the same (the rendered order of facts and the cut, the group
   headers and the row budget), and wording that promised more than the data gives (slot counts, "the current scene",
   "creation order").
2. **First attempt.** Every finding was answered in the plan with a corrected sentence that keeps the product's
   behavior; A9 alone added a rule, built on what pressing Edit again does today. The confirmation turn confirmed
   A1 to A8, A10 to A12 and A14 to A23, disputed A9 and A13 as described above, left A24 and A25 unverified, and filed
   no new finding. Its three "Noted" lines were applied (the slots gate in Current State, the Limitation's wording
   for an edit, and the language manual check).
3. **After the last turn.** The identifiers the corrections rely on were read in the source before the commit:
   `restoreEditorDraft` needs the same identity and saved base and marks other drafts conflicted
   (`src/ts/gui/editorDrafts.svelte.ts:199`); the reread that finds an edited fact changed calls `preserve(true)` and
   shows the changed notice (`src/lib/Others/StructuredMemory/FactsTab.svelte:187`); `groupPageShifts` lives in
   `relationshipGraph.ts:53`; the five page-fact selectors exist (`PagesTab.svelte:3304`, `:3358`, `:3368`).

## Findings

### P1

- **A1 — Back must render before a page record arrives.** `method`, introduced. Slice 1 put the Back button in the
  page header, which `pageDetail` renders only once the record is held (`PagesTab.svelte:4039`); on a phone, a page
  whose read is pending or failed would have hidden the list with no way back. Trigger: at phone width, press a page
  whose read fails. **Fixed in plan** (confirmed): the shell renders Back whenever the detail is current, the header
  snippet waits for the record, and the tests cover a pending and a failed read.

### P2

- **A2 — the outer scroller had two contracts.** `method`, introduced. D12 said the container never overflows while
  slice 1 kept a minimum height under which it does. **Fixed in plan** (confirmed): two stated modes, the promises
  made for the one where the shell fits, a Limitation for the other, and a separate browser check of the fallback.
- **A3 — the pane rule missed selections that do not pass `select`.** `method`, introduced. `createPage`
  (`PagesTab.svelte:1663`) and `runTool` (`:1586`) install a record directly, and `select` returns early when the
  draft question is declined. **Fixed in plan** (confirmed): an accepted user navigation and a created page show the
  detail; a tool result and the Evidence missing selection leave the pane.
- **A4 — "look alike at each slice's end" contradicted the order.** `method`. Facts takes the shell in slice 6.
  **Fixed in plan** (confirmed): a shared piece works for every component that uses it at that slice's end.
- **A5 — the slot report supports counts of reported slots only.** `method`, introduced. `usedSlots` cannot say how
  many stored sections or entries were left out (`PagesTab.svelte:469`, `shared/contextReport.ts:568`). **Fixed in
  plan** (confirmed): the summary counts the lines the block shows.
- **A6 — group headers and the row cap need separate inputs.** `method`, introduced. The label hangs on a group's
  first row and the cap slices the flattened rows (`PagesTab.svelte:3950`); the selected-row effect reads the cap
  untracked and another effect resets it (`:1278`). **Fixed in plan** (confirmed): the list renders by group, the
  budget is spent on open groups, the selected row is kept by a computed index, and the order select sits beside the
  filter's form.
- **A7 — "used first" follows a stored report, not the live scene.** `method`. `memoryItemsUsed` reads the newest
  valid send report (`structuredMemory.svelte.ts:3459`), and the listing order is insertion order
  (`server/src/data/memoryStore.ts:323`). **Fixed in plan** (confirmed): the Term "contents order", D6 and D17
  reworded, an unknown stored order reads as the default.
- **A8 — the jump bar needs a reachable alignment and defined empty and error states.** `method`, introduced. A short
  last part cannot reach the top, and the naming read can be pending, failed or cut short (`PagesTab.svelte:767`,
  `:3379`). **Fixed in plan** (confirmed): "into view below the pinned header", buttons for rendered parts with loaded
  counts, Records as a `<details>` that keeps its content mounted, and the failure line outside the fold.
- **A9 — an edit can stay active after its form disappears.** `outcome`; a filter or the cut can hide the form today,
  and tying it to the open row adds ordinary ways. `editing` lives in the tab with its own draft slot
  (`FactsTab.svelte:91`, `:104`). **Fixed in plan** with a new rule (D26): when the row closes or leaves the list the
  edit is put away as pressing Edit again does (`:278`), the draft kept. The confirmation turn **disputed** the
  unqualified "Edit restores it": restoration needs the same fact and saved base, so after a change to the fact (a
  Reveal on that row) Edit opens the current fact and the typed text stays copyable under Unsaved editor drafts, and
  the reread path that clears a changed edit must stay as today. Slice 6, D26 and the Limitation were rewritten in
  those words and not read again. What the plan adds for a user: an edit closes on navigation, which is the plan's own
  decision for the owner.
- **A10 — a selected special filter must stay at zero.** `method`. `filters` keeps a zero-count special value while
  it is selected (`FactsTab.svelte:131`); counts by person would have dropped it. **Fixed in plan** (confirmed).
- **A11 — a fact jump must raise the cut in the rendered order.** `method`, introduced. `reveal` uses the index in
  `ordered` (`FactsTab.svelte:239`), which is no longer the rendered index once secrets come first. **Fixed in plan**
  (confirmed), with a test of a common fact behind more than 200 secrets.
- **A12 — the compact fact row needs its full text.** `outcome`, introduced. "One or two lines" read as a cut.
  **Fixed in plan** (confirmed): the head carries the whole wrapping text.
- **A13 — which rows the status count counts.** `method`, introduced. With the run's row always shown, "the others"
  was ambiguous, and a run always brings the read-only line (`StructuredMemoryPanel.svelte:269`). **Fixed in plan**:
  a primary row, the run's row below it, and the remaining rows behind the count. The confirmation turn **disputed**
  one test sentence that said the count was one for a failure, a run and pending updates; it is at least two. The
  sentence was corrected and not read again.
- **A14 — the moved language warning needs one selector and a visibility rule.** `method`, introduced. **Fixed in
  plan** (confirmed): the status row shows only outside Settings, is marked `data-memory-language-notice`, and
  selects Settings through `chooseTab`; `data-memory-rebuild-language` stays on the offer's warning.

### P3

All **fixed in plan** (confirmed).

- **A15.** The Read spacing, history as a Manage list, the eight heading sites that take the constant, and what keeps
  its small label.
- **A16.** What Evidence missing hides and narrows; the Add opener apart from its form; the five page-fact selectors.
- **A17.** The narrow select takes the people list's entries; counting once per page; "Believes" needs a holder.
- **A18.** Coverage also passes `rebuild`; D4 is scoped to the offer's three buttons.
- **A19.** The markup, not the comment, fixes the rows' order; D21's wording; a hidden row's live region is absent.
- **A20.** `data-memory-page-detail` is read in six test and spec files and the harness helper.
- **A21.** `preference()` and the catalog's own storage differ; the tests reset both preferences.
- **A22.** File lists: the language files in slice 1, the relationships test in slice 5, `panelStyles.ts` in slice 6,
  the helper's test and the threads test in slice 7; ownership is covered by the folder's rule.
- **A23.** The guide sections each slice changes.

### Unverified

- **A24 — browser height, overflow and the 390 px opener.** Read from the markup and the flex rules only. Slice 1's
  browser spec settles the height chain first, sets the narrow viewport before the panel opens, and checks the
  fallback.
- **A25 — browser text search, focus and announcements across folds.** D15 no longer claims what the browser's text
  search covers; a Limitation and three Manual Checks carry the rest.

## Noted, not recommended

- An adoption offer and a cached run can both be represented; no ordinary path starts a rebuild while the offer is
  active, and the run's exception covers a combined answer.
- A search hit's entry that is selected again does not scroll again; this is today's behavior.

## Noted in the confirmation turn

- Current State should say the verified page item must carry `slots`. Applied.
- The edit Limitation should tie a person, filter or search change to the row leaving the list, and say drafts last
  for the tab session. Applied.
- The language manual check should allow opening the count when another row comes first. Applied.

## After the audit

On 2026-12-07 the owner had the panel's sections split out of `read.md` into `panel.md` (`e41ed5c2a`), so that the
plan's guide edits have room. The plan's Guide lines, its guide-size rule, its Order paragraph and its Sources name the
new guide; that change is in the same commit as this note. No decision, slice text, file list or test list changed,
and nothing was audited again. Where A23 above says `read.md`, the sections it means are now in `panel.md`.
