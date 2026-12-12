# Structured Memory Page Tools: Trash, Merge, Split, Lorebook Export, Package Import

## Scope

- Owns what a person does to a `structuredMemory` page as a whole: the trash, merge, split, rename, the alias list, a
  person's own page, the lorebook export, and importing a Markdown package.
- Page and section edits and the Markdown renderers are in [records](records.md). See
  [the panel](panel.md#pages-timeline-and-threads) for page navigation and [rebuild](rebuild.md#what-a-rebuild-keeps)
  for the lifetime of personal changes.

## Files

- `shared/structuredMemory.ts`: page-tool and import contracts; `MemoryPage.trashedAt`, `reshaped`, `namedByUser`,
  `StructuredMemoryContents.trash`, `trashBytes`, `StructuredMemoryTrashPruneAnswer`, `MEMORY_HISTORY_CHANGE_KINDS`,
  `StructuredMemoryPageTool`, `StructuredMemoryPageToolAnswer`, `MEMORY_PACKAGE_VERSION`, `StructuredMemoryImportFile`,
  `MEMORY_IMPORT_REFUSALS`, `StructuredMemoryImportRefusal`, `StructuredMemoryImportAnswer`.
- `server/src/prompt/memory/structured/pages.ts`: pure page tools. Start at `parseMemoryPageTool`, `pageToolIds`, and
  `applyPageTool`.
- `server/src/prompt/memory/structured/importPackage.ts`: pure package grammar and admission. Start at
  `parseMemoryPackage`.
- `server/src/data/memoryStore.ts`: trash column and listing boundary; `TRASHED_PAGE_COLUMN`, `recordRow`, `listing`,
  `trashStats`, `pruneTrash`.
- `server/src/routes/structuredMemory.ts`: page-tool and import HTTP boundary; `registerStructuredMemoryRoutes` and its
  `page-tools`, `trash/prune`, and `import` contracts.
- `src/lib/Others/StructuredMemory/PagesTab.svelte`: page-tool controls and lore export; `runTool`, `createPage`,
  `pruneTrash`, `exportToLore` and `importPackage`. Its section compaction controls are in
  [page updates](page-updates.md#files).
- `src/ts/process/structuredMemory.svelte.ts`: tab's tool and package client; `structuredMemoryPageTool`,
  `pruneStructuredMemoryTrash`, `packageFiles`, `importStructuredMemoryPackage`, and `buildStructuredMemoryPackage`.

## Flows

### The page tools route

`runTool` calls `structuredMemoryPageTool` through `POST STRUCTURED_MEMORY_PATH/:characterId/:chatId/page-tools`. The
route calls `applyPageTool`, checks the flagged pages with `flagUnsupportedSections`, and writes one change set at the
tab's revision. The tab selects the answered page and rereads contents. Admission follows
[the edit route](records.md#the-edit-route). The server's `fenced` also refuses a trashed chat with 409 `fenced`. The
panel makes the controls read-only during a known send, job, task, or rebuild. See [Panel edits](panel.md#panel-edits)
for draft handling as the fence lifts.

### A person's page

`createPage` posts `create` using the contents revision because a new page has no page revision of its own. The form
offers `MEMORY_CREATABLE_PAGE_TYPES`, starting on a note; each typed page takes one of `allowedProseSlots(type)` from
`PAGE_SLOT_SCHEMAS` as its heading, while `note` keeps free headings (switching types preserves compatible prose
headings and the note free-heading draft). `planPages` matches a writer's create by type and name, so the writer patches
a person's page instead of making a second one. The route checks `chatAdoptionHold` in the same step as the write so the
first page cannot silently settle a pending adoption choice. The tab opens the page from `applyPageTool` in Manage. Add
another section with [the edit route](records.md#the-edit-route) (`sectionAdd`, allowing missing standard prose slots on
typed pages and free headings on `note`), or remove one with `sectionDelete`. A server from before typed pages stores a
note whatever `type` says; `createPage` compares the answered type and says so.

The personal name and corrected section survive [a rebuild](rebuild.md#what-a-rebuild-keeps). The writer can still patch
an unlocked correction. See `flagUnsupportedSections` in `server/src/prompt/memory/structured/edits.ts` for how empty
provenance is treated.

### Rename and aliases

`renamedPage` and `aliasedPage` define title and alias admission. Alias editing replaces the list, so it can remove
names. A merge can leave more aliases than the editor admits. See `renamedPage` for when rename accepts an over-cap
list. A changed title or alias list sets `namedByUser` without adding a history entry. `closeOverrunNaming` closes a
naming form whose base the reread changed and keeps its text as a conflicted draft. See
[What a rebuild keeps](rebuild.md#what-a-rebuild-keeps) for the mark's effect.

### The trash

`/records/pages/:id` still reads a trashed page for the panel; `/edits` page edits and `/revert` refuse it 400. Trash
preserves reference ids, so restoring the page reconnects them where they still point to it. Use `applyPageTool` for
restore, purge, and name-collision rules. The Log resolves trashed titles from contents. After purge it uses the receipt
or run's saved label when present. [The Log](panel.md#the-log) owns that lookup.

The contents answer's `trashBytes` sums the trashed pages' stored JSON, history included (`store.memory.trashStats`).
The trash group in `PagesTab.svelte` shows it with the count and offers Empty trash and Prune older than 30 days, each
behind a confirmation. Both call `POST /trash/prune`, whose route header owns the body, the checks and the answer.
`store.memory.pruneTrash` checks the base revision and refuses as a conflict while the chat has a rebuild run. It
removes page rows and their history for good, as purge does, and leaves events and threads alone. Nothing prunes on its
own.

### What a merge or split does to history

`mergedPages` and `splitPages` leave heading blockers for [the revert route](records.md#the-revert-route). See
`revertChange` for refusals. `withHistory` uses [per-target pruning](records.md#state) so the newest blocker for each
target outlives the changes it blocks.

`remappedEvent` rewrites live page references on merge, including pending targets. Its comment describes which reason
wins when two pending targets coincide. `remapFactsOnMerge` remaps `MemoryFact` `subjectPageId` and `holders`, and
`mergedPages` remaps `scene.placePageId` when merging the linked location. Historical runs and the
`MemoryEvent.speakerId` restored from legacy group chats keep their original references.

A merge matches each source section against the first original target section with that heading. Entries match by slot
and label. Relationships match by target. Both join the first matching row, including rows moved earlier. A distinct
addition past `sectionsPerPage`, `entriesPerPage` or `relationshipsPerPage` stops the merge before the write.

Entry merges preserve evidence and marks and leave `entryId`/`entryBefore` history. Page links to the source remap on
every live page. Self-links on the target clear. The merge also updates `entryBefore.targetPageId` snapshots on the
target and other live pages so a later revert cannot reconnect an entry to the trashed source. On linked pages it
redirects `relationshipBefore` snapshots too, including deleted standings. A branch restores the earlier standing
against the surviving page. For older merges, `redirectedHistory` in `inherit.ts` follows a merge marker only when the
same relationship's next snapshot or live row identifies its new target without a gap.

Entries and relationships follow the same conflict rules, including relationships on other pages that now point to the
same target. A sole locked or user-corrected side wins a text conflict and retains its lock setting. If both or neither
side is protected, the join keeps both texts as disputed and unlocks the result. Equal texts retain either side's lock.
On a linked page, each redirected relationship gets a `merge` history entry. A join records both original relationship
ids so older reverts cannot undo the join on either side. Unrelated relationships keep their own revert history.

When only one entry is locked or user-corrected, its page and thread links stay with its text, even if both texts match
or a link is absent. A moved relationship or entry keeps its id unless the destination already uses it. In that case the
moved row and its merge history use a new id, so both rows remain independently editable after restoring and merging a
source again.

Split can move all entries of any typed page's entry slot and must leave at least one section, relationship group, or
entry slot on the original page. The editor exposes these slots alongside prose headings.

`reshaped` outlives history on a merge target and both split pages. See `seededPage` in
`server/src/prompt/memory/structured/rebuild.ts` for the seed and [Limitations](#limitations) for how a branch treats
their text.

### Lorebook export

`exportToLore` appends an inactive entry to the chat's `localLore` (including structured `page.relationships` formatted
under the relationships heading, plus structured list entries under their slots). Its comment gives the contract with
`setChatMeta`, `aliasSeeds`, the lore decorator parser, the read-only button, and the chat revision it writes outside
the memory fence.

### The import route

1. `importPackage` captures the chat and contents revision before the file picker, retaining both through confirmation
   and `importStructuredMemoryPackage`. `packageFiles` owns the tab's ZIP filter and declared Markdown size cap. The
   client sends Markdown to `POST STRUCTURED_MEMORY_PATH/:characterId/:chatId/import`, where the server applies its
   configured `restoreBodyBytes` to the JSON request, including escaping and file paths.
2. `parseMemoryPackage` owns the grammar, per-record validation, and refusal list. The route returns that list in
   `StructuredMemoryImportAnswer`. It reads `facts.md` (`MEMORY_PACKAGE_VERSION` 3) while accepting older v1/v2 packages
   without `facts.md`. The parser admits pages as live and uses `parseRestoredRecords` in `restore.ts`.
3. Parsing, epoch, fence, maintenance and empty-target checks, and the write at the tab's revision share one synchronous
   step. A chat with any rows or a pending `chatAdoptionHold`, or files with no admitted records, gets
   `imported: false`. The route header explains why add-only import is refused.

[Package export](records.md#the-markdown-package) owns the one-revision read and the sparse timeline defaults.
`renderMemoryTimeline` applies those defaults to the exported copy before the importer checks the event.

## State

- The record holds the authoritative `trashedAt` and true type. `recordRow` derives the SQL type column, which `listing`
  uses to separate live and trashed pages without reading the bodies.
- The tab holds a tool's form state per selected page, and the import report until another chat. The section, add,
  relationship edit/add, rename, alias, split and new-page forms register as
  [editor drafts](../ui-theming.md#editor-drafts), so `select` asks before leaving a changed form and a chat change
  keeps its text. Split allows moving `relationships` as a whole entry when structured relationships are present.

## Coupling

- Trash is kept deliberately. A checkpoint, snapshot, and backup keep it, walking rows through `recordRow`. A rebuild
  and a backfill leave it in storage. A JSON [chat file](lifecycle.md#chat-files) carries it. A copy, branch, and
  Markdown package omit it because they use `contents.pages`, so their events can still name an omitted page; restore
  and import accept those references.
- Any `contents.trash` entry makes the target ineligible for `/inherit`, `/restore`, and `/import`.
  [Adoption](lifecycle.md#the-adoption-choice) ignores trashed pages and runs for eligibility.
- A trashed name is unknown to the writer, which may create that name again. A pending page update naming a trashed page
  waits until restore or purge ([settling a batch](page-updates.md#settling-a-batch)).
- `parseRestoredRecords` in `restore.ts` checks named page fields, including `trashedAt`, `reshaped`, and `namedByUser`.
  Update its page shape check when changing the shared page contract.

## Invariants

- A reader of live pages starts from `contents.pages`. A reader by id must check the record's `trashedAt` and decide
  whether to refuse or show it. The listing column can disagree with the body after a rollback.
- The scene page accepts lorebook export. `applyPageTool` rejects scene mutations and `recordRow` refuses a trashed
  scene even during a snapshot walk.
- `toolEntry` in `pages.ts` owns the eventless history shape. Notes and added sections reuse `create` and `edit` because
  older chat-file readers check the closed list of kinds.
- The route commits the merge's page, event, thread, and fact remapping together. `mergedPages` defines which references
  and logs it leaves as written, including what happens when the source is restored, and refuses merges in either
  direction with `MemoryPageToolRefusal("invalid")` when a locked legacy section collides with a slot holding structured
  entries.
- Purge, merge, and split capture the chat before confirmation and carry it through `runTool`/`sendChange`; navigation
  never redirects the request to another chat.

## Recipes

- A new page tool: add it to `StructuredMemoryPageTool`, `parseMemoryPageTool`, `pageToolIds`, and `applyPageTool`, and
  give the tab a control that calls `runTool`.
- A new field holding a page id: classify it as a live reference or a historical one. Extend `remappedEvent` for live
  event references and the other branches of `mergedPages` for live page or thread references.
- A new package file: render it, read it in `parseMemoryPackage`, bump `MEMORY_PACKAGE_VERSION`, and keep the older
  version importing.

## Tests

- `server/src/tests/structuredMemoryRoutes*.test.ts` drives both routes, including the synchronous write fence, on a
  real app.
- `structured/importPackage.test.ts` reads `server/src/tests/fixtures/memoryPackage.json`, literal rendered files with
  bodies that hold the grammar's own delimiters. It loads `src/ts/process/tests/structuredMemoryPackage.ts` by computed
  path to round-trip files from the client ZIP builder. `src/ts/process/structuredMemory.test.ts` checks that the ZIP
  matches the fixture and reads files back through `parseMemoryPackage`. `structured/pages.test.ts` covers page tools.
- `structured/rebuild.test.ts` and `structured/inherit.test.ts` drive a `reshaped` page through a seed and a branch.
- `memoryStore.history.test.ts` and `restoreStage.test.ts` drive trash through a checkpoint, a snapshot, and a swap.
- `memoryStore.test.ts` drives `pruneTrash` and its refusals; `structuredMemoryRoutes.pages.test.ts` drives `trashBytes`
  and `/trash/prune`; `StructuredMemoryPanel.pageTools.test.ts` drives the trash controls.
- `src/ts/process/structuredMemory.test.ts` drives the client with `authFetch` scripted, and
  `StructuredMemoryPanel*.test.ts` the controls, with `activateLore` proving the exported entry stays inactive.
- Focused command:
  `pnpm --silent test:agent structuredMemory StructuredMemoryPanel.pageTools memoryStore restoreStage structured/pages.test.ts structured/importPackage.test.ts structured/rebuild.test.ts structured/inherit.test.ts`.
  No matching page-tool or package tests are tagged `slow` or run under `e2e`.
- Not tested: real file picking and the zip dialog in a browser.

## Known Hazards

### Limitations

Decisions: Structured Memory slice 7d, archive, unless an entry names another.

- A rollback brings trash back quietly. An older build lists a `trashed` row in `contents.pages` and takes the true type
  from the record, so a trashed page reaches its sends and writer again, while its panel tree, which groups by known
  types, hides the row. A write there sets the column to the true type and keeps `trashedAt`; after rolling forward that
  page reads as live until a tool writes it, and its detail shows Restore.
- A receipt keeps the title of its time, so after a rename an older receipt names the old title.
- Section and relationship edits support explicit addition (including missing standard prose slots on typed pages and
  free headings on `note`) and non-scene deletion (`sectionDelete`). Reverting a writer-created change still removes
  only that change through [the revert route](records.md#the-revert-route).
- A created page's whole-page `create` entry has no heading, so a rebuild, which keeps the history of marked headings,
  drops it.
- An older build's rebuild does not read `namedByUser`, so a renamed page with nothing else of a person's on it is
  written anew there; the field itself survives the older build's restore, which keeps unknown fields.
- An older build refuses a chat file holding a `merge` or `split` history entry whole, since its `restore.ts` checks the
  closed list.
- In a retained chat, page trash has no total size cap or expiry. Purge, the trash prune, a committed
  [fresh rebuild](rebuild.md#what-a-rebuild-keeps), or [the clear route](records.md#the-clear-route) can remove it.
- After a rebuild or a merge, a restored page can cite events that no longer exist. An id naming no event is not
  retracted, so nothing flags it.
- What a person took back on a merge's source stays on the trashed source, so the writer can propose it on the target.
- A branch keeps a reshaped page's text from past the branch point, flagged `unsupported` where a section names a behind
  event, and a send shows that text.
- The lorebook entry can be lost to a stale whole-array write of `localLore` from another tab, as any lore edit can.
- Round-based export can produce a package that exceeds import's client Markdown cap or server JSON cap.
- Hand edits have no round-trip guarantee: a mismatched body line count refuses the file. Decision: Structured Memory
  D5, archive.

### Gotchas

- `store.memory.pruneTrashedPages` (age or byte policy, no revision check) has no production caller; only
  `storageGc.test.ts` calls it. The route uses `pruneTrash`, so the trash [Limitation](#limitations) holds.
