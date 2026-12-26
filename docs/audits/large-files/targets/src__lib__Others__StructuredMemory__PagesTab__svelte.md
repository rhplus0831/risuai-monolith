## `src/lib/Others/StructuredMemory/PagesTab.svelte`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Structural redesign`
- **Priority**: `P1`
- **Necessity**: **70 / 100** | **Risk**: **53 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                            |                                    Value | Tag   | Source / Notes                                                                                                                             |
| --------------------------------- | ---------------------------------------: | ----- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Total lines                       |                                    4,587 | `[M]` | AST dossier `metrics.totalLines`                                                                                                           |
| Script / Markup / Style lines     |                        2,490 / 2,097 / 0 | `[M]` | `codeLines`: 2,419, `commentLines`: 61, `blankLines`: 9 (script block)                                                                     |
| Bytes                             |                                  205,147 | `[M]` | AST dossier `metrics.bytes`                                                                                                                |
| Estimated tokens (`bytes / 4`)    |                                   51,287 | `[E]` | AST dossier `metrics.estTokensChars4`                                                                                                      |
| Callables / Named functions       |                                 240 / 87 | `[M]` | `avg`: 15.3L, `p90`: 34L, `fnOver50`: 4, `fnOver100`: 0, `fnOver200`: 0                                                                    |
| Largest named function            |                 `send` (69L, L1601–1669) | `[M]` | Followed by `keepAll` (62L, L1789–1850), `changePageFact` (53L, L1044–1096), `createPage` (53L, L1933–1985)                                |
| Max cyclomatic complexity         |             28 (`changePageFact`, L1044) | `[M]` | `avgCyclomatic`: 5.92, `sumCyclomatic`: 515                                                                                                |
| Max cognitive complexity          |             28 (`changePageFact`, L1044) | `[M]` | `maxNesting`: 4                                                                                                                            |
| Template control blocks           | 173 `{#if}` / 45 `{#each}` / 0 `{@html}` | `[M]` | AST dossier; zero `{@html}` tags (plain-text rendering invariant)                                                                          |
| Imports (value / type)            |                              40 (39 / 1) | `[M]` | 36 unique repo files (35 value, 1 type) + 3 external (`@lucide/svelte`, `svelte`, `uuid`)                                                  |
| Exports (value / type)            |                                    0 / 0 | `[M]` | Leaf Svelte component; props via `$props()` at L186–202                                                                                    |
| Fan-in (prod / direct test)       |                                    2 / 1 | `[M]` | `StructuredMemoryPanel.svelte` (dynamic), `UnsupportedTab.svelte`; direct test `StructuredMemoryPanel.provenance.test.ts` (773L, 13 cases) |
| Module/component mutable bindings |                                       85 | `[M]` | AST dossier `moduleMutableBindings`; `moduleState` lists 147 entries (incl. props & deriveds)                                              |
| Svelte runes total                |                                      146 | `[M]` | Verified directly via `rg`/regex: 1 `$props`, 56 `$state`, 13 `$state.raw`, 55 `$derived`, 7 `$derived.by`, 14 `$effect`                   |
| Async functions / `await`         |                                  25 / 32 | `[M]` | AST dossier                                                                                                                                |
| Duplicate 8-line windows          |                      6 windows (1 group) | `[M]` | Verified at L1470–1482 vs L1499–1511 (12-line `untrack` auto-advance block)                                                                |

**Dossier anomaly check**: The AST dossier reports `sideEffectIndicators.fsCalls: 40` `[M]`. Direct regex verification across `PagesTab.svelte` proves this is a false positive: zero filesystem calls exist; the matches are local `read()` calls (HTTP refresh helper at L1331) and `open({ tab: ... })` callbacks (tab navigation prop) `[M]`.

### 2. Responsibilities & Code Locations

| Responsibility                                                                           | Line Range(s)          | Key Symbols / Snippets                                                                                                                                                                                                                                                                                                                                                    | Approx. Lines | Tag   |
| ---------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------: | ----- |
| Imports, header contract, props & constants                                              | L1–245                 | Imports (`structuredMemory.svelte`, `shared/structuredMemory.ts`, UI GUI, sibling components), `$props()` (`chatRef`, `only`, `manualRefresh`), `ROWS_AT_ONCE`, `RECENT_EVENTS`, `FACTS_AT_ONCE`, `LORE_INACTIVE`                                                                                                                                                         |          ~245 | `[M]` |
| State declarations, lifecycle cleanup & 9 `useEditorDraft` slots                         | L246–470               | `contents`, `coverage`, `structuredFacts`, `copy`, `sceneBudget`, `compactPreview`, editor/relationship/naming/note/split states, `onDestroy`, `pageFactDraft`..`splitDraft`, `preserveForms`                                                                                                                                                                             |          ~225 | `[M]` |
| Derived projections, tree/grouping, validation & Read-part flags                         | L471–835               | `scenePlacePages`, `missingProseSlots`, `overBudgetIds`, `listedPages`, `orderedGroups`, `tree`, `sectionReverts`, `relationshipReverts`, `newNoteFits`, `sectionAddFits`, `relAddFits`, `selectedFacts`, `readParts`, `readPartCounts`, `splitFits`, `canImport`, `splittableHeadings`                                                                                   |          ~365 | `[M]` |
| Read helpers, naming events, coverage, facts CRUD & history/entry scroll                 | L836–1336              | `submitSearch`, `bodyParts`, `readSections`, `emptyFieldLabels`, `groupPageFacts`, `jumpToReadPart`, `readNamingEvents`, `readCoverage`, `readContents`, `readPageFacts`, `changePageFact`, `addPageFact`, `deletePageFact`, `editorOverrun`, `relEditorOverrun`, `closeOverrunNaming`, `keepRecord`, `openAskedEntry`, `readRecord`, `sceneQuery`/`countedScene`, `read` |          ~500 | `[M]` |
| Reactive effects (chat/refresh/selection reset, auto-advance, focus, fold prefs)         | L1338–1555             | `factsScope` reset, `read()` effect, chat-switch form reset, `naming*` reset, auto-advance (`only === "unsupported"` L1458–1483 & `overBudgetOnly` L1486–1512), `focus` jump effect L1515–1542, `togglePageGroup`                                                                                                                                                         |          ~218 | `[M]` |
| Serialized edit transport, compaction preview/apply, revert & bulk keep                  | L1563–1850             | `sendChange`, `send`, `canCompact`, `previewCompact`, `compactChanged`, `applyCompact`, `revert`, `keepSection`, `keepAll`                                                                                                                                                                                                                                                |          ~288 | `[M]` |
| Page tools (create, rename, aliases, trash, untrash, purge, prune, merge, split)         | L1856–2030, L2131–2298 | `runTool`, `startNewNote`, `createPage`, `startSectionAdd`, `addSection`, `removeSection`, `setScenePlacePage`, `startRename`, `startAliases`, `addAlias`, `trashPage`, `untrashPage`, `purgePage`, `pruneTrash`, `mergePage`, `splitPage`                                                                                                                                |          ~343 | `[M]` |
| Relationship editing & linking actions                                                   | L2032–2129             | `startRelationshipEdit`, `saveRelationship`, `startRelationshipAdd`, `addRelationship`, `linkRelationship`, `confirmRelationshipAction`                                                                                                                                                                                                                                   |           ~98 | `[M]` |
| Lorebook export, ZIP package import & section/history helpers                            | L2309–2489             | `exportToLore`, `importPackage`, `withSection`, `setContextMode`, `setGrade`, `setLock`, `releaseSection`, `startEdit`, `saveSection`, `toggleEntry`, `diffClass`                                                                                                                                                                                                         |          ~181 | `[M]` |
| Markup: section, greeting & relationship snippets                                        | L2492–3003             | `greetingSources`, `sectionBlock`, `recordSources`, `relationshipTarget`, `relationshipFlags`, `relationshipLong`, `relationshipsRead`, `relationshipBlock`, `relationshipsManage`                                                                                                                                                                                        |          ~512 | `[M]` |
| Markup: history, creation, section-add, rename/aliases & page-tools snippets             | L3004–3426             | `historyMarks`, `historyRow`, `newNoteForm`, `sectionAddControl`, `renameControl`, `aliasesControl`, `pageTools`                                                                                                                                                                                                                                                          |          ~423 | `[M]` |
| Markup: page links, naming events, per-page facts, knowledge & records fold              | L3427–3841             | `pageLinks`, `namingEventList`, `eventsNamingPage`, `pageFacts`/`pageFactRow`, `pageKnowledge`, `pageRecords`                                                                                                                                                                                                                                                             |          ~415 | `[M]` |
| Markup: compaction preview, entry lists, detail header/overview/body                     | L3842–4253             | `compactAction`, `compactComparison`, `entryLists`, `pageDetailHeader`, `pageOverview`, `pageDetailBody`                                                                                                                                                                                                                                                                  |          ~412 | `[M]` |
| Markup: list controls, search hits, import controls, trash group & `MemoryTwoPane` shell | L4254–4587             | `listControls`, `searchHits`, `importControls`, `listHeader`, `list`, `header`, `body`                                                                                                                                                                                                                                                                                    |          ~334 | `[M]` |

`[J]` This component merges **9+ distinct UI/workflow concerns** spanning three separate `docs/structure/structured-memory/` guides (`panel.md`, `pages.md`, `page-updates.md`) and additionally serves as the implementation behind `UnsupportedTab.svelte` via `only="unsupported"`.

### 3. Internal Call Structure & External Dependencies

- **Internal clusters** `[J]`: Nearly every snippet (lines 2492–4587) closes directly over top-level `$state`/`$derived` bindings and mutator functions rather than accepting explicit props — creating a dense flat closure graph of 232 top-level declarations and 21 top-level call-graph roots `[M]`. Key hubs inside the script block are `sendChange` (called by `send`, `keepAll`, `runTool`, `applyCompact`), `readContents`/`readRecord`/`read` (called across mutations and `$effect`s), `keepRecord` (centralizes optimistic/server copy updates and overrun checks), and `resetTools`/`preserveForms` (called on selection, chat switch, tool success, and `recordGone`) `[M]`.
- **Fan-out (36 repo files: 35 value, 1 type-only)** `[M]`:
  - Core memory stack: `shared/structuredMemory.ts` (value), `src/ts/process/structuredMemory.svelte.ts` (value), `shared/chatMemory.ts`, `shared/prompt.ts`, `shared/database.ts` (`import type` only).
  - Storage & state: `chatStore.svelte.ts` (`chatOwnerToken`, `chatEntry`, `findChat`, `heldChatRevision`, `setChatMeta`), `characterStore.svelte.ts`, `characterVersions.svelte.ts`, `chatBinding.svelte.ts`, `settingsViews.svelte.ts`, `editorDrafts.svelte.ts`, `modellist.ts`, `pluginHooks.ts`, `tokenizer.ts`.
  - Utilities/UI: `alert.ts`, `lang/index.ts`, `util.ts` (`selectSingleFileHandle`), `requestLogView.ts` (`formatBytes`), 7 `src/lib/UI/GUI/*` controls, 8 sibling `StructuredMemory/*` components/helpers (`MemoryEntryList`, `MemoryPageShifts`, `MemoryTwoPane`, `GreetingCitation`, `MemoryFactHolders`, `MemoryLinkButton`, `focusNewMemoryForm`, `memoryRecordPress`, `memoryText`, `panelStyles`, `relationshipGraph`).
  - External packages: `@lucide/svelte`, `svelte`, `uuid` (`v4` for lorebook export) `[M]`.
- **Fan-in (2 prod, 1 direct test)** `[M]`:
  - `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte:8` (dynamic `lazyComponent(() => import("./PagesTab.svelte"))`).
  - `src/lib/Others/StructuredMemory/UnsupportedTab.svelte:8` (`<PagesTab {...props} only="unsupported" />`).
- **SCC / Cycle membership** `[M]`: `inValueStaticSCC: []`, `inValueAllSCC: []`, `inAnyEdgeSCC: []` — completely acyclic.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Component reactive state (146 runes; 85 mutable bindings)** `[M]`:
  - 56 `$state` + 13 `$state.raw` bindings covering remote reads (`contents`, `coverage`, `structuredFacts`, `copy`, `sceneBudget`), navigation (`selectedId`, `pane`, `view`, `highlightedEntry`), compaction (`compacting`, `compactPreview`), section/relationship editors (7 bindings), new-page & section-add forms (8 bindings), rename/alias forms (5 bindings), merge/split forms (4 bindings), page-fact form (2 bindings), and import report (1 binding).
  - 55 `$derived` + 7 `$derived.by` expressions including heavy computed projections (`sceneQuery`, `sectionReverts`, `relationshipReverts`, `tree`, `readParts`).
  - 14 `$effect` blocks driving network reads (`read()`, `readNamingEvents`, `sceneBudget`), state resets (facts, forms, naming), auto-advance (unsupported, over-budget), jump/focus navigation, history scroll-into-view, `shownRows` reset, and `pane` collapse `[M]`.
- **Cross-component / shared state touched**:
  - `memoryPagesFoldedPreference` & `memoryPagesOrderPreference` (device-local `localStorage`-backed preference stores in `structuredMemory.svelte.ts:3539-3541`) `[M]`.
  - `memoryPagesSession.compactDraftAcknowledged` (tab-session mutable flag read/written at L1692, L1699) `[M]`.
  - `useEditorDraftScope()` + 9 `useEditorDraft()` slots registered with `src/ts/gui/editorDrafts.svelte.ts` (`pageFactDraft`, `sectionDraft`, `relEditDraft`, `relAddDraft`, `renameDraft`, `aliasDraft`, `noteDraft`, `addDraft`, `splitDraft`, L356–455) `[M]`.
  - `setChatMeta(chatRef, { localLore: ... })` inside `exportToLore` (L2345) — writes directly to the chat store's metadata `[M]`.
- **Side effects & I/O**:
  - HTTP reads/writes delegated to `structuredMemory.svelte.ts` (`readStructuredMemoryContents`, `readStructuredMemoryRecord`, `editStructuredMemory`, `structuredMemoryPageTool`, `pruneStructuredMemoryTrash`, `importStructuredMemoryPackage`, `readStructuredMemoryFacts`, `readStructuredMemoryCoverage`, `readStructuredMemorySceneBudget`, `findStructuredMemory`, `revertStructuredMemoryChange`).
  - User dialogs via `alertConfirm`, `alertError`, `alertToast` (`src/ts/alert.ts`).
  - File picker via `selectSingleFileHandle(["zip"])` (`importPackage`, L2362) `[M]`.
  - `consoleCalls: 1` `[M]`, `unsafeHtml: 0` `[M]` (all record text stays plain; satisfies S1) `[M]`.
- **Ownership**: `PagesTab.svelte` exclusively owns its transient form/editor state; the server owns record revisions, merge/split/tool rules, and authoritative fields (`docs/structure/structured-memory/panel.md:268`).

### 5. Async Processing, Execution Order & Data Consistency

- **Concurrency & staleness guards** `[M]`:
  - 5 separate `AbortController` references (`contentsController`, `coverageController`, `recordController`, `namingController`, `factsController`), all aborted in `onDestroy` (L253–261).
  - Monotonic counters: `factsRead` (L271, bumped on abort/destroy/scope change), `previewSelection` (L303, bumped on chat/page change so late compaction previews cannot cross selections), `countedScene` cache keyed by full JSON tuple incl. `heldChatRevision`, `greeting.text`, `tabTokenScope`, `manualRefresh` (L1286–1306).
  - `sending` flag serializes mutations (`sendChange` L1570–1594, `changePageFact` L1044–1096, `pruneTrash` L2200–2240, `createPage` L1933–1985, `importPackage` L2356–2389) and aborts competing `recordController` reads before optimistic writes.
- **Confirmed-write-across-chat-switch contract**:
  - `pages.md:187` specifies: _"Purge, merge and split capture the chat before confirmation and carry it through `runTool` and `sendChange`. Merge and split also capture the source page and revision before the prompt."_
  - Verified in `StructuredMemoryPanel.pageTools.test.ts:720-780` (explicitly tests `purge`, `merge`, `split`, and `importPackage` keeping their target chat after switching chats during confirmation/file pick).
- **Verified subtle inconsistency (`purgePage`, L2189–2198)** `[M]`:
  - `mergePage` (L2242–2266) and `splitPage` (L2276–2298) capture both `baseRevision = copy.revision` and `source = copy.data` before `await alertConfirm`.
  - `purgePage` (L2194–2196) captures `id`, `title`, and `ref`, then calls `runTool({ kind: "purge", pageId: id }, ref)` **without** `baseRevision` or `pageData`.
  - If the user switches chats while the confirmation dialog is open: (a) if the new chat has no selected page (`copy === null`), `runTool` silently returns at L1857 (`if (!pageData) return;`) and drops the confirmed purge; (b) if the new chat has a page selected, `sendChange` sends the **new** chat's `revision` token (wrong `chatSeq`) with the **old** chat's `ref` and `pageId`, triggering a guaranteed 409 `changed` error instead of using the confirmed page's revision.
- **Verified subtle inconsistency (`importPackage`, L2363–2374)** `[M]`:
  - `importPackage` uses `(sameChat(ref) && (!mounted || controlsOff))` on lines 2363, 2367, and 2370 — intentionally allowing a picked import to survive a chat switch (tested at `StructuredMemoryPanel.pageTools.test.ts:781`). However, switching chats during `selectSingleFileHandle` skips the `!mounted || controlsOff` guard and still shows `alertConfirm` on the new chat before sending to the old `ref`.
- **Sequential multi-edit revision chaining (`keepAll`, L1789–1850)** `[M]`: Runs `entryKeep`, `sectionKeep`, and `relationshipKeep` sequentially, threading each answer's `revision` into the next edit. If edit _k_ fails mid-sequence, earlier keeps remain committed server-side while the UI rolls `copy` back to `before` and rereads (`sendChange` L1590–1591) — server state stays consistent and the reread converges.
- **Draft-overrun protection** (`keepRecord`, L1172–1188; `closeOverrunNaming`, L1154–1169) `[M]`: Compares stored bases against open section/relationship/rename/alias editors and preserves dirty drafts as conflicts when the server moves underneath.
- **Optimistic update on `changePageFact`** (L1044–1096) `[M]`: Aborts 3 controllers, advances `factsRevision` and `contents.revision` on `"ok"`, and always rereads `readContents()` (and `readRecord` if revisions diverged or failed) because a timed-out write may have committed.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **30-day** `[M]`: 42 commits | +3,133 / -899 lines (net +2,234, churn 4,032).
- **90-day** `[M]`: 67 commits | +6,084 / -1,497 lines (net +4,587, churn 7,581). _(Created within the 90-day window; growing at ~75 net lines/day over the last 30 days.)_
- **100-commit repo tail** `[M]`: 0 commits | Last commit `25c4ce61b` (2026-12-25T08:53:08+09:00).
- **Co-change breadth** `[M]`: 351 distinct files in 90d. Top co-changed files:
  - `src/lang/en.ts` (38), `src/lang/ko.ts` (34)
  - `src/ts/process/structuredMemory.svelte.ts` (33)
  - `src/lib/Others/StructuredMemory/StructuredMemoryPanel.test.ts` (28)
  - `docs/structure/structured-memory/read.md` (24), `shared/structuredMemory.ts` (24), `server/src/routes/structuredMemory.ts` (23), `docs/structure/structured-memory/records.md` (22)
  - `StructuredMemoryPanel.pages.test.ts` (19), `StructuredMemoryPanel.svelte` (19), `structuredMemoryRoutes.test.ts` (17), `structuredMemory.test.ts` (16).
- **Conflict hotspot assessment** `[J]`: Because nearly every Structured Memory feature (facts, relationships, compaction, entries, page tools, over-budget filter, provenance) lands inside this single `.svelte` file, parallel feature branches touch `PagesTab.svelte` simultaneously — 42 commits in 30 days with +2,234 net growth is unsustainable without decomposition.

### 7. Duplication, Dead Code & Over-Abstraction

- **Verified internal duplicate (`internalDuplicates8Line`)** `[M]`:
  - `PagesTab.svelte:1470-1482` (unsupported auto-advance `$effect`) and `PagesTab.svelte:1499-1511` (over-budget auto-advance `$effect`) contain an identical 12-line `untrack(() => { if (next) { void select(next.id, { guard: false, reveal: false }); } else { preserveForms(); resetTools(); recordController?.abort(); selectedId = null; copy = null; editor = null; openEntry = null; } })` block. A single `advanceTo(nextId)` helper (or unified filtered-advance helper) eliminates both the duplication and drift risk.
- **Unreferenced private top-level declarations** `[M]`: 0 (`unreferencedPrivateTopLevel: []`).
- **Repeated patterns (structural, not 8-line literal)** `[J]`:
  - Error/refusal branching (`if (result.outcome === "failed") alertError(toolText.refused(result.error)); else if (result.outcome === "refused" && result.reason !== "epoch") alertError(...)`) repeats across `sendChange` (L1580–1584), `createPage` (L1978–1982), and `pruneTrash` (L2218–2222).
  - Clearing the selected page (`recordController?.abort(); selectedId = null; copy = null; editor = null; openEntry = null;`) repeats in L1476–1480, L1505–1509, L1883–1885, L2231–2236, and L1448–1453.
  - `only === "unsupported" ? open({ tab: "pages", id }) : select(id)` repeats across L2694, L3436, and L3921.
- **No over-abstraction** `[J]`: The problem is the opposite — under-decomposition into a single 4,587L flat component closure.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage**: Not measured (no coverage run in scope).
- **Direct importing tests** `[M]`:
  - `src/lib/Others/StructuredMemory/StructuredMemoryPanel.provenance.test.ts` (773L, 13 cases).
- **Indirect tests verified via `rg`** `[M]`:
  - 10 additional component suites mount `StructuredMemoryPanel.svelte` (which dynamically imports `PagesTab.svelte`) and exercise `PagesTab` DOM selectors/flows:
    - `StructuredMemoryPanel.pages.test.ts` (1,851L / ~34–41 cases) — tree folds, order, pane switch, compaction preview/apply/discard/changed, purge return-to-list.
    - `StructuredMemoryPanel.timeline.test.ts` (1,902L / ~36–44 cases), `StructuredMemoryPanel.test.ts` (1,836L / ~33–41 cases), `StructuredMemoryPanel.records.test.ts` (1,707L / ~33–35 cases), `StructuredMemoryPanel.facts.test.ts` (1,453L / ~23–26 cases), `StructuredMemoryPanel.pageTools.test.ts` (1,106L / ~18–22 cases — trash prune, purge/merge/split across chat switch, import across fallback), `StructuredMemoryPanel.pageRelationships.test.ts` (773L / ~7 cases), `StructuredMemoryPanel.relationships.test.ts` (472L / ~6 cases), `StructuredMemoryPanel.entries.test.ts` (324L), `StructuredMemoryPanel.pageSchemas.test.ts` (297L).
  - Browser E2E specs: `e2e/structuredMemoryUi.spec.ts` (9 `test(` blocks — scrolling, pinned header, jump bar, New page focus, Trash prune/empty) and `e2e/structuredMemoryLog.spec.ts` (1 `test(` block — purge retention in Log).
- **Notable untested/under-tested risky paths** `[M]`/`[J]`:
  - `purgePage` switching to a chat with `copy === null` or asserting the **sent `revision`** matches the confirmed chat's `copy.revision` (`StructuredMemoryPanel.pageTools.test.ts:720-780` mocks 409 for all POSTs and only asserts `url` and `tool`, masking the missing `baseRevision`/`pageData` capture!).
  - Real browser file picking and ZIP dialog for `importPackage` (explicitly listed as untested in `docs/structure/structured-memory/pages.md:214`).
  - `exportToLore` error branch and relationship/entry slot formatting edge cases when legacy `relationships` section coexists with structured relationships.
  - Interactions between 14 `$effect` blocks during rapid chat + selection + `manualRefresh` transitions.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Estimated token cost**: ~51,287 tokens `[E]` (`bytes / 4`). Exceeds targeted single-read windows (46 KB / 800L limit in read tools) by **~5.7×** `[M]`, requiring 6+ sequential window reads to comprehend both script mutations and snippet consumers.
- **Why agents over-read it**: State bindings (L247–354), draft registrations (L356–455), derived gates (L471–835), actions (L922–2489), and snippet consumers (L2492–4587) are separated by 2,000–3,500 lines. Editing a single feature (e.g., relationships or compaction) forces checking `resetTools`, `preserveForms`, `controlsOff`, `actionsOff`, and `keepRecord` across the file.
- **Owning docs checked** (`node util/docsRead.mjs`):
  - `docs/structure/structured-memory/panel.md` (`Scope`, `Files`, `The memory panel`, `A page's Read parts`, `Panel edits`, `State`, `Invariants`).
  - `docs/structure/structured-memory/pages.md` (`--all`).
  - `docs/structure/structured-memory/page-updates.md` (`Compaction preview`).
- **Concrete documentation accuracy checks**:
  - `panel.md:21-22` **understates scope**: describes `PagesTab.svelte` as _"page reader, editor, search, per-page facts, and flagged sections; `readRecord`, `sendChange`, `openAskedEntry`, `sectionReverts`"_, omitting relationships editing/linking, page tools, compaction preview/apply, lorebook export, ZIP import, and over-budget filter (these live in `panel.md:182`, `pages.md:25`, and `page-updates.md:27`, without cross-links in the `Files` bullet).
  - `panel.md:199-216` (`A page's Read parts`): accurate against `readParts` / `pageRecords` / `data-memory-page-part` landmarks (L2735, L3776–3792, L3970, L4119).
  - `pages.md:187` (`Invariants`): states _"Purge, merge and split capture the chat before confirmation and carry it through `runTool` and `sendChange`. Merge and split also capture the source page and revision before the prompt."_ Accurate to code — and notably confirms that `purgePage`'s omission of `baseRevision`/`pageData` (L2194–2196) is not intentional protection.
  - `page-updates.md:137-151` (`Compaction preview`): matches `previewCompact`, `compactChanged`, `applyCompact`, and `memoryPagesSession.compactDraftAcknowledged` (L1671–1762).

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Structural redesign` — Not for line-count reduction, but because 4,587L with 146 runes, 85 mutable bindings, 9 `useEditorDraft` slots, and 42 commits/30d causes constant merge conflicts and spreads cross-cutting state invariants across 3,500+ lines of a single flat closure. The repository's own `src/lib/Others/StructuredMemory/` folder already decomposes sibling features into focused Svelte 5 components and `.ts` helpers (`MemoryEntryList.svelte`, `MemoryFactHolders.svelte`, `MemoryPageShifts.svelte`, `GreetingCitation.svelte`, `relationshipGraph.ts`).
- **Extractable Units (Target Path, Symbols/Lines, Cohesive Purpose)**:
  1. `src/lib/Others/StructuredMemory/PagesRelationshipsSection.svelte` — `relationshipsRead`, `relationshipBlock`, `relationshipsManage`, `relationshipTarget`, `relationshipFlags`, `relationshipLong` (L2688–3003) + `relEditor*`/`relAdd*`/`relLink*` state & `startRelationshipEdit`, `saveRelationship`, `startRelationshipAdd`, `addRelationship`, `linkRelationship`, `confirmRelationshipAction` (L2032–2129, L319–327, L670–688, L710–724, L807–820, L1142–1151) + `relEditDraft`/`relAddDraft`. Encapsulates the entire relationship CRUD/linking feature.
  2. `src/lib/Others/StructuredMemory/PagesFactsSection.svelte` — `pageFacts`, `pageFactRow` (L3513–3723) + `structuredFacts`/`factsRevision`/`factsFailure`/`factsController`/`factsRead`/`factsScope`/`factsRequestKey`/`pageFactOpen`/`pageFactFields` state + `readPageFacts`, `changePageFact`, `startPageFact`, `addPageFact`, `deletePageFact` (L267–282, L737–765, L888–901, L1009–1134) + `pageFactDraft`. Eliminates the 3-controller abort tangle from the parent shell.
  3. `src/lib/Others/StructuredMemory/PagesCompactControls.svelte` (or `.ts` + snippet component) — `compacting`, `compactPreview`, `previewSelection`, `canCompact`, `previewCompact`, `compactChanged`, `applyCompact` (L298–315, L1671–1762), `compactAction` & `compactComparison` (L3842–3904).
  4. `src/lib/Others/StructuredMemory/PagesToolsBar.svelte` (plus `pageLoreExport.ts` pure helper) — `renameControl`, `aliasesControl`, `pageTools` (L3220–3426), `newNoteForm` (L3079–3158), `sectionAddControl` (L3159–3219), `rename*`/`aliases*`/`merge*`/`split*`/`newNote*` states & handlers (`runTool`, `createPage`, `startRename`, `startAliases`, `addAlias`, `trashPage`, `untrashPage`, `purgePage`, `pruneTrash`, `mergePage`, `splitPage`), `renameDraft`/`aliasDraft`/`noteDraft`/`addDraft`/`splitDraft`. Pure lorebook builder (`exportToLore` body formatting L2315–2343) moves to `pageLoreExport.ts` for direct unit testing.
  5. `src/lib/Others/StructuredMemory/PagesHistorySection.svelte` — `historyMarks`, `historyRow` (L3004–3078), `openEntry`/`diff`/`historyList`/`entryScroll`/`askedEntry` & `toggleEntry`, `diffClass`, `openAskedEntry`, `entryScroll` effect (L1195–1238, L2463–2489).
  6. `src/lib/Others/StructuredMemory/PagesTreeSidebar.svelte` — `listControls`, `searchHits`, `importControls`, `listHeader`, `list` (L4254–4569), `memoryTextSearch` wiring, `pageOrder`/`foldedPageTypes`/`togglePageGroup`, `tree`/`orderedGroups`/`listedPages`/`shownRows`, and `importPackage` (or passed as callback).
  7. `src/lib/Others/StructuredMemory/PagesRecordsFold.svelte` — `pageLinks`, `namingEventList`, `eventsNamingPage`, `pageKnowledge`, `pageRecords` (L3427–3841) + `naming*` state & `readNamingEvents` (L554–571, L922–940, L1369–1399).
     _(Keep shared `clearSelection()` and `advanceFilteredPage()` helpers local inside `PagesTab.svelte` to eliminate the L1470–1482 / L1499–1511 duplicate.)_
- **Parts That Must NOT Be Separated (& Why)**:
  - `sendChange` serialization & `sending` lock must remain owned by ONE coordinator (`PagesTab.svelte`), passed down as an action callback (e.g., `onEdit`, `onTool`, `onSendChange`) — splitting `sending` across children would allow concurrent revision-conflicting writes on the same page.
  - `draftScope = useEditorDraftScope()` must stay at `PagesTab.svelte` level so parent tab-switch/close guards see every child form's dirty state (`panel.md:271-272`). Child components register `useEditorDraft(...)` within the same component context (verified compatible with Svelte context lookup — must verify `useEditorDraft` uses Svelte context rather than prop passing before extracting).
  - `readRecord` / `keepRecord` / `copy` optimistic copy & `recordController` must stay single-owned in `PagesTab.svelte` so optimistic edits, `revert`, `keepAll`, and `readContents` never race across sibling copies.
  - `only="unsupported"` mode must stay routed through `PagesTab.svelte` (via `UnsupportedTab.svelte`) until proven simpler to split, preserving selection auto-advance & shared section blocks.
- **Proposed File & Directory Structure** (matches flat `Memory*` convention in `src/lib/Others/StructuredMemory/`):
  ```text
  src/lib/Others/StructuredMemory/
    PagesTab.svelte                      # Coordinator: contents/copy/coverage, sendChange, read/manage shell, draftScope
    PagesTreeSidebar.svelte              # Search, filters, folds, order, row budget, trash group, import trigger
    PagesRecordsFold.svelte              # Links, naming events, MemoryPageShifts, threads, knowledge log
    PagesFactsSection.svelte             # Per-page facts read/CRUD + pageFactDraft
    PagesRelationshipsSection.svelte     # Relationships read/manage/link + relEditDraft/relAddDraft
    PagesHistorySection.svelte           # History list, diff toggle, historyId scroll-into-view
    PagesToolsBar.svelte                 # New page, section add, rename, aliases, merge, split, trash/purge
    PagesCompactControls.svelte          # Compaction preview/confirm/comparison/apply
    pageLoreExport.ts                    # Pure loreBook entry formatter from MemoryPage
    UnsupportedTab.svelte                # Unchanged wrapper (<PagesTab {...props} only="unsupported" />)
  ```
- **Dependencies Before vs After**:
  - _Before_: `StructuredMemoryPanel` / `UnsupportedTab` -> `PagesTab.svelte` (36 imports, 146 runes, 232 top-level decls, flat closure).
  - _After_: `StructuredMemoryPanel` / `UnsupportedTab` -> `PagesTab.svelte` (~1,000–1,300L coordinator `[E]`) -> 7 focused child components + `pageLoreExport.ts`, each taking typed props (`copy`, `readOnly`, `controlsOff`, `onSendChange` / `onRefresh`) and keeping zero sibling-to-sibling imports.
- **Circular Dependency Prevention Strategy**: Strict top-down component tree (`PagesTab` -> `Pages*Section`), shared pure helpers imported from `structuredMemory.svelte.ts` / `shared/structuredMemory.ts` / `panelStyles.ts` / `memoryText.ts`. No child imports `PagesTab.svelte`. Any shared types (`PageFactFields`, `PageReadPart`) live in a tiny `import type` or in the owning child component.
- **Preserving Existing Public APIs**: `PagesTab.svelte` keeps identical `$props()` (`MemoryPanelTabProps & { only?: "unsupported"; manualRefresh?: number }`), identical `data-memory-*` selectors for all Vitest and Playwright specs, identical `memoryPagesFoldedPreference` / `memoryPagesOrderPreference` / `memoryPagesSession` keys, and identical confirmed-write-across-chat-switch semantics (plus fixing `purgePage` to capture `baseRevision` and `pageData` like `mergePage`/`splitPage`).
- **Phased Extraction Sequence** (each PR small, independently verifiable):
  1. Fix `purgePage` to capture `baseRevision` & `pageData` (with regression test checking sent `revision` and `copy === null` chat-switch) + extract duplicate `advanceTo` / `clearSelection` helpers inside `PagesTab.svelte`.
  2. Extract `pageLoreExport.ts` (pure helper + unit test).
  3. Extract `PagesHistorySection.svelte` (self-contained diff/scroll UI, smallest state footprint).
  4. Extract `PagesCompactControls.svelte` (isolated compaction preview/apply flow).
  5. Extract `PagesRecordsFold.svelte` (read-only naming/events/knowledge fold).
  6. Extract `PagesRelationshipsSection.svelte` (rel CRUD + 2 draft slots).
  7. Extract `PagesFactsSection.svelte` (isolated `structuredFacts` fetch + `changePageFact` — verify `sending` lock passed cleanly through coordinator callbacks).
  8. Extract `PagesToolsBar.svelte` (create/rename/aliases/merge/split/trash/purge + 5 draft slots).
  9. Extract `PagesTreeSidebar.svelte` (search/tree/trash list + import button).
- **Tests to Reinforce Beforehand**:
  - Strengthen `StructuredMemoryPanel.pageTools.test.ts:720-780` to assert `purge` sends the **confirmed chat's** `copy.revision` (not the switched chat's revision) and still fires when the destination chat has no selected page.
  - Add a unit test for `pageLoreExport.ts` covering legacy vs structured `relationships` coexistence and `LORE_INACTIVE` (`@@dont_activate`).
  - Add a focused test for `importPackage` behavior when switching chats mid-file-pick.
- **Phase-by-Phase Verification Methods**:
  - After each step: `pnpm check:changed`, `pnpm --silent test:agent src/lib/Others/StructuredMemory`, `pnpm check:tests` (if adding test files).
  - After structural steps 6–9: `pnpm --silent test:agent --e2e e2e/{structuredMemoryUi,structuredMemoryLog}.spec.ts`.
  - After final doc update to `docs/structure/structured-memory/panel.md` and `pages.md`: `pnpm check:docs` and `pnpm format:changed`.
- **Anticipated Side Effects & Rollback Procedures**:
  - Main risk is breaking Svelte `useEditorDraft` registration/destruction lifecycle or `draftScope.dirty()` timing when moving forms into child components that unmount on page change (`{#if}` vs `{#key}`), or changing `data-memory-*` DOM nesting checked by E2E scroll selectors.
  - Rollback: each phase is a single standalone PR; revert that commit cleanly without touching server/shared contracts or persisted formats.
- **Tradeoffs / Drawbacks of Separation**:
  - Adds 8 new files in `src/lib/Others/StructuredMemory/` (already 25+ product files, so directory grows noticeably).
  - Cross-component callback plumbing (`sending`, `controlsOff`, `onEdit`, `onTool`, `onPreserveForms`) adds ~200–300L of explicit prop interfaces vs implicit closure access `[E]`.
  - `changePageFact` still coordinates aborts of `contentsController`/`recordController`, requiring explicit callback hooks from `PagesTab` rather than direct closure mutation.
- **Expected Agent Efficiency Gains** `[E]`:
  - Editing any single feature (relationships, facts, compaction, history, tree, page tools) drops from reading a ~51.3k-token monolith to reading a ~3k–9k-token focused component + ~10k–14k-token coordinator shell (**~65–75% token reduction per targeted task**), and sharply reduces parallel-branch merge conflicts in `PagesTab.svelte`.

### 11. Scoring Breakdown

| Dimension     | Category                       |     Max |  Score | Confidence | Evidence-Based Rationale                                                                                                                                                                                 |
| ------------- | ------------------------------ | ------: | -----: | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Necessity** | Responsibility entanglement    |      25 |     22 | High       | `[M]`/`[J]` 9+ distinct UI/workflow concerns across 3 `structured-memory` guides (`panel`, `pages`, `page-updates`) plus `only="unsupported"` mode; 146 runes & 9 draft slots in one closure.            |
| **Necessity** | Change frequency & growth rate |      20 |     14 | High       | `[M]` Band 12–15: 42 commits/30d, +2,234 net/30d (>=1,000), 67 commits/90d, +4,587 net/90d, 0 in 100c.                                                                                                   |
| **Necessity** | Function complexity            |      15 |      5 | High       | `[M]` Band 3–5: `maxCyclomatic` 28 (`changePageFact` L1044), `maxCognitive` 28, `maxNesting` 4, 0 leaf fns > 100L; upper end of band due to 4 fns > 50L + 173 `{#if}` / 45 `{#each}` template branches.  |
| **Necessity** | Dependencies & coupling        |      15 |     10 | High       | `[M]` Band 10–12: `fanOutCount` 36 (31–55), 35 value edges, `cochangeDistinct90d` 351; acyclic, `fanInProd` 2.                                                                                           |
| **Necessity** | Agent navigation cost          |      15 |     12 | High       | `[E]`/`[M]` Band 10–12: ~51,287 est. tokens (40k–60k), 4,587L (~5.7× single-read window), invariants split across 3+ guides & `panel.md:21-22` understates scope.                                        |
| **Necessity** | File size                      |      10 |      7 | High       | `[M]` Exact band `4,000–4,999`: 4,587L.                                                                                                                                                                  |
|               | **Necessity Total**            | **100** | **70** | **High**   | **Band 65–79 -> P1**                                                                                                                                                                                     |
| **Risk**      | Data consistency & loss risk   |      25 |     16 | High       | `[M]`/`[J]` Band 15–19: edits/reverts/merges/splits/purges/trash-pruning/fact CRUD + `localLore` writes + `useEditorDraft` conflict preservation; server remains authoritative DB engine.                |
| **Risk**      | Shared state & side effects    |      20 |     17 | High       | `[M]` Band 16–20: 146 runes, 85 mutable bindings, 5 `AbortController`s, 9 draft slots, `setChatMeta`, preference stores, `memoryPagesSession`, dialogs, file picker.                                     |
| **Risk**      | Lack of tests                  |      20 |      6 | High       | `[M]` Band 4–7: 1 direct suite (773L/13 cases) + 10 indirect `StructuredMemoryPanel*.test.ts` suites + 2 Playwright specs; minor gaps on `purgePage` revision check, `exportToLore`, browser ZIP picker. |
| **Risk**      | Async & order dependencies     |      15 |     11 | High       | `[M]` Band 10–12: 25 async / 32 `await`, 5 `AbortController`s, `sending` lock, `previewSelection`/`factsRead`/`countedScene` guards, confirmed-write-across-chat-switch contract, sequential `keepAll`.  |
| **Risk**      | Impact on external APIs        |      10 |      2 | High       | `[M]` Band 0–2: 2 internal prod importers, 0 exports, no HTTP/Plugin/MCP/persisted format owned (internal `data-memory-*` selectors only).                                                               |
| **Risk**      | Circular dependency risk       |      10 |      1 | High       | `[M]` Band 0–1: acyclic across static, dynamic, and type-only graphs.                                                                                                                                    |
|               | **Risk Total**                 | **100** | **53** | **High**   | **Moderate-elevated risk; well-guarded by existing panel suites**                                                                                                                                        |
