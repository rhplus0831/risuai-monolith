# Lorebook Editor: Lore Lists, Bulk Actions, Chat Lore Overrides

## Scope

- Owns the character editor's lorebook tabs, the lists shared with module settings, their filters and bulk actions,
  lorebook file validation, chat overrides and the write fence in the editor.
- Activation at prompt time belongs to [Lore matching](chat-pipeline.md#lore-matching), the chat lore drafts and their
  send fence to [whole-chat writers](chat-store.md#whole-chat-writers), and card lore, character creation and lore file
  import results to [characters and modules](characters-modules.md#scope).

## Files

### Lorebook editor

- `src/lib/SideBars/LoreBook/LoreBookSetting.svelte` owns the tabs, bulk toggles and override accordion.
- `src/lib/SideBars/LoreBook/LoreBookList.svelte` owns recursive lists. Start with `LORE_FILTER` and `filterMatches` for
  search, `LORE_SELECTION` and `deleteSelected` for bulk actions, and `removeEntry` for a single delete.
- `src/ts/process/lorebookFolders.ts` owns `folderKey`, `shownFolderKeysWithout`, and `getLoreBookSubtree` for recursive
  folder traversal with cycle and shared-key guards.
- `src/lib/SideBars/LoreBook/LoreBookData.svelte` renders entries, folders and child links. See `activateLocally` for
  link creation and the header for deletion. `src/lib/SideBars/LoreBook/LoreEntryFields.svelte` shares the fields and
  token counter with override rows.
- `src/ts/process/lorebook.svelte.ts`: `importLoreBook` and `exportLoreBook` handle character and chat lore.
- `readLorebookFile` in `src/ts/process/lorebookImport.ts` reads native and external lore for the character, chat and
  module editors. `prepareLorebookImport` also runs on [module imports](characters-modules.md#module-import).

### Chat lore overrides

- `src/lib/SideBars/LoreBook/LoreOverrideList.svelte` matches the first override to the first owner entry per id before
  grouping folders, as `mergeOwnerLore` in `shared/lore/overrides.ts` does. See `ownerIndex`, `draftPositions` and
  `overrideFor`.
- `src/lib/SideBars/LoreBook/LoreOverrideRow.svelte` binds `rowState` through `setRowState`. Entries have
  Original/Override/Off and folders have On/Off. `stateFor` supplies the control's accessible label.

## Flows

- `LoreBudgetStopDialog.svelte` can open the editor via `loreBookSubmenuRequest`. `LoreBookSetting` consumes the request
  on mount or while open. On a pinned chat, Manage Lorebook requests the Chat tab.
- `useLocalLoreDraft` and `useLoreOverridesDraft` in `src/ts/storage/{localLoreDraft,loreOverridesDraft}.svelte.ts`
  synchronize the selected chat's lists through `createChatFieldDraft`. A [fenced](#lorebook-rows-and-writers) edit
  reverts to the synchronized value. See [whole-chat writers](chat-store.md#whole-chat-writers). A chat entry gets an id
  when it is added, imported or first edited (`giveLoreIds`), never by loading the chat.
- Override and Off keep an editable copy. Folder Off suppresses current and future descendants by the owner's folder
  keys, leaving their own states intact. Turn Off All instead writes individual entries in owner order and leaves folder
  states intact. `release` and `resolveOrphan` write directly through `setChatMeta`.
- A [chat window](chat-store.md#selection) holds both lore lists. Override release, orphan Delete and Move and character
  lore deletion with a child-link cascade pin the chat through confirmation and recheck the current lists. A local file
  import still requests full history through `ensureChatLoaded`.

## State

- The Character tab edits the head's `globalLore`. The Chat tab edits `localLore` and `loreOverrides` against the
  [card the chat uses](characters-modules.md#character-versions). `ModuleMenu.svelte` supplies `externalLoreBooks`.
  Settings-level pages (`Database.loreBook`) remain stored for snapshots and upstream backups, with no editor or file
  action.
- The root list shares its query, selection and `useLoreLinks` lookups with nested lists. Search matches names and keys,
  including a child link's parent. Hidden rows stay mounted. A rename alone preserves the current matches, while an
  owner change clears the query. See `rootMatches` for appends and draft resyncs.

## Coupling

- [Card formats](characters-modules.md#card-formats) owns the card readers and `convertCharbook`,
  [Character creation](characters-modules.md#character-creation) owns `prepareNewCharacter`, and
  [Import results](characters-modules.md#import-results) owns the `importLoreBook` write paths.
- Before consuming input, [Send](chat-pipeline.md#send) checks `refuseOrphanedOverrides` in
  `src/ts/process/loreOverrides.ts`. Like the editor, it checks orphans against the pinned snapshot when available. A
  known missing snapshot blocks the send locally. An unresolved snapshot leaves the decision to server admission.

## Invariants

### Lorebook rows and writers

- `LoreBookList` rows are keyed by entry and guard reads and writes against live-list membership, dropping a stale write
  when another update replaces or removes the entry.
- `LoreBookList` rebuilds the list after SortableJS DOM moves. Filtering, selection and the chat lock disable drag.
  `listHolding` treats a row index as a hint. Avoid `bind:list[i]` in unkeyed lists that can change while a focused
  input is removed.
- Bulk selection tracks `recordValueIdentity` at the root. Select Visible gathers non-folder rows from expanded lists.
  Only the action's own replacements inherit selection. Bulk active, move and delete each write the list once and
  recheck the chat draft and fence for chat lore.
- The editor ignores `lorePlus` so entries keep their activation fields. Cards and snapshots still carry the flag.
- Turning off Use Global Settings copies the depth and budget and keeps recursive scanning enabled, matching
  [activation](chat-pipeline.md#lore-matching) without character settings.
- Whole-list writes of `localLore` or `loreOverrides` must honor the [lore fence](chat-store.md#whole-chat-writers).
  Keep the write-time check after a dialog or picker. `loreWriteFenced` observes local sends, followed jobs, generation
  locks, and running jobs from the feed, including previews. Fenced writes report `chatGenerating`.
- Export stays available during the fence. `exportLoreBook` refuses a local export until the chat loads
  (`localLoreExportNotLoaded`). See `LoreBookSetting`, `LoreBookData` and `LoreOverrideList` for the locked controls.
- A fenced entry's prompt stays one mounted `TextAreaInput` with `readonly={disabled}`: an open popup keeps its text,
  turns read-only during the fence and editable after it, and a close after the fence saves through the lore writer.
  Every `LoreEntryFields` use passes [`onPopupUnsaved`](ui-theming.md#gui-primitives) (`lorePopupUnsaved`) for text it
  could not save ([Limitations](#limitations)).
- `removeEntry` revalidates `recordValueIdentity` and the confirmed `captureRemovalPlan` (outer `shared`,
  `removedIdentities`, and `removedIds`) before deleting an entry or an unshared subtree (`getLoreBookSubtree`). Nothing
  is deleted if sharing, descendant membership, or lost ids changed during confirmation.
- A folder owns members only through a nonempty key (`folderKey`), so a keyless folder is deleted alone. So is one whose
  key another folder outside it still shows (`folderShared`), while descendant keys reachable from another live folder
  (`shownFolderKeysWithout`) are not expanded.
- Both `LoreBookData` and `deleteSelected` cascade character lore deletions to the captured chat only when
  `chatFollowsHead(ref)`. Recheck the owner and fence after confirmation. Refuse deletion if the fenced chat links a
  target. Otherwise remove matching `child` links in one `setChatMeta`. A link stays while another entry of the list has
  its id (`idsLostWith`).
- Adding an entry to a keyless folder first gives the folder a `\uf000folder:` key, because activation skips folder rows
  by that prefix.

### Links and overrides

- Local activation links a character entry by id. On a pinned chat `canActivateLocally` requires a matching parent in
  the loaded snapshot. `offOverrideIds` takes precedence over links. The CHAT, folder and selection activation toggles
  skip `child` rows.
- A keyless link with `alwaysActive` off is inactive. Checking it re-enables it in place. The chat row also offers
  Enable (`canEnableChild`) when the settled card holds the parent and no override turns it off, including when only the
  pinned version has the parent.
- Finish Turn Off All lookups before assigning ids or appending copies to avoid rebuilding indexes per entry. The last
  remaining owner of a duplicate id keeps it. A pinned chat skips copies that require changing snapshot ids.
- `LoreBookSetting` auto-open (`settledEffectiveCharacter`) and `LoreOverrideList` orphan rendering and `resolveOrphan`
  gate on settled snapshot state, rendering `language.loading`, `characterVersions.loadFailed`, or
  `characterVersions.pinnedGoneNotice` while loading, failed, or missing.
- Orphan actions recheck the selected override object and card version. Move is available only for an on override. It
  removes that object and appends a copy with a fresh id and no folder to `localLore` in one write.

### File compatibility

- A malformed entry refuses the whole lorebook import, including all files selected together in the module editor.
  `prepareLorebookImport` requires string content, keys and comment. Missing keys and comments default to empty text.
- `importLoreBook`, the module editor's import and `applyModule` append rows through `renewClashingLoreKeys`
  (`lorebookImport.ts`). A folder or entry the list already has gets its own key or id, because two folders with one key
  show the same entries, and a link names the first entry with its id.
- Character creation (`prepareNewCharacter`), lorebook file imports and module imports convert legacy entries below
  `bookVersion` 2 with `upgradeLorebook` (`shared/modules.ts`). It converts nonzero `activationPercent` values to
  `@@probability` lines. Later edits keep the content as written.
- Use `bookVersion` 2 for newly authored entries and folders to preserve literal `<user>`, `<char>` and `@@end` on
  re-import. This includes nested entries, modules, [page exports](structured-memory/pages.md#files), MCP module info,
  [RisuAccess](mcp.md#risuaccess) and [character conversion](characters-modules.md#personas-and-conversion) from
  descriptions, greetings and global note replacements. Copied lore keeps its version.
- V2/V3 card writers store `extensions.risu_bookVersion`. `convertCharbook` restores numeric versions before the
  creation migration. Missing or nonnumeric versions still take the legacy path.

## Recipes

- Change the lorebook editor: `LoreBookSetting`/`LoreBookList`/`LoreBookData`, `LoreEntryFields`,
  `LoreOverrideList`/`LoreOverrideRow`. Keep `mode`, `id`, `folder`, and `bookVersion`.

## Tests

- Run `pnpm --silent test:agent src/lib/SideBars/LoreBook src/ts/process/lorebook`. No editor tests are tagged `slow`.
  For imports and card round trips add `src/ts/characterCardsRoundTrip.test.ts` and run
  `pnpm --silent test:agent src/lib/Setting/Pages/Module/ModuleMenu.assets.test.ts src/ts/process/modulesImportPrepare.test.ts`.
- `pnpm --silent test:agent --e2e e2e/chatLoreOverrides.spec.ts` checks persistence, orphan refusal and folder Off.
- Lore editor tests use real records and chat drafts. `LoreBookList.test.ts` holds a bulk deletion confirmation open to
  check that a send starting during the dialog protects linked entries.
- The SortableJS fake in `LoreBookList.test.ts` records options and lifecycle. After clearing the filter, the test
  checks that drag is enabled, moves a DOM row, calls the captured `onEnd` and checks both the character's `globalLore`
  order and the rendered rows.
- The editor suite does not measure the performance cost of lorebook drag sorting.

## Known Hazards

### Limitations

- Pinning a duplicate-id original assigns it a fresh id. This can detach another chat's `child` link or make another
  chat's override match a different entry; the previously ambiguous link is not migrated. Decision: Chat Lore Override
  States, duplicate owner ids out of scope, [archive](../archived-plan/README.md).
- A lore prompt popup closed while the chat's [fence](#lorebook-rows-and-writers) is up does not save: its text is shown
  for copying and is pasted again after the reply. A job that replaces the lore list under an open popup closes it the
  same way. Popup text lives only in the popup, so a reload or a closed tab loses it, fenced or not. Decision: Lore
  Popup Through a Fence, Limitations, [archive](../archived-plan/README.md).
- A chat lore change made from a list that lacks a stored entry, or of an entry that another writer changed or removed,
  is [refused whole](chat-store.md#chat-writes), not merged. This includes a popup close or inline edit made after the
  fence falls but before the tab installed a job's entries, or after a feed retirement hid that job. Two devices that
  only reorder entries do not conflict: the later order wins. Decision: owner, 2026-12-25.

### Gotchas

- `LoreEntryFields.svelte` calls `tokenCountInput` inside its content effect, so CBS expansion runs synchronously on
  each content edit before `createTokenCountField` debounces the server count; expensive CBS still occupies the tab
  while typing.
- `LoreOverrideList.svelte` keys orphan rows by override object, and `resolveOrphan` targets the selected object. A
  write of `loreOverrides` can collapse the remaining rows that share an id: both `setChatMeta` and the server's
  `normalizeChatMeta` use `firstOverridePerId`.
