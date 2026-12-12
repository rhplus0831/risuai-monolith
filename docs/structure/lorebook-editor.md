# Lorebook Editor: Lore Lists, Bulk Actions, Chat Lore Overrides

## Scope

- Owns the character editor's lorebook tabs: the character and chat lore lists, their rows, filter and bulk actions, the
  chat lore override list, and the lore fence in the editor UI.
- Activation at prompt time belongs to [Lore matching](chat-pipeline.md#lore-matching), the chat lore drafts and their
  send fence to [whole-chat writers](chat-store.md#whole-chat-writers), and card lore, character creation and lore file
  import results to [characters and modules](characters-modules.md#scope).

## Files

### Lorebook editor

- `src/lib/SideBars/LoreBook/LoreBookSetting.svelte` (the lore tabs), `src/lib/SideBars/LoreBook/LoreBookList.svelte`
  (`removeEntry`, open details, `LORE_FILTER`, `filterMatches`, bulk selection through `LORE_SELECTION` and
  `deleteSelected`), `src/lib/SideBars/LoreBook/LoreBookData.svelte` (`activateLocally`, the delete cascade),
  `src/lib/SideBars/LoreBook/LoreEntryFields.svelte` (fields and token counter).
- `src/ts/process/lorebook.svelte.ts`: `importLoreBook` and `exportLoreBook` handle character and chat lore.
- `readLorebookFile` in `src/ts/process/lorebookImport.ts` reads native and external lore for the character, chat and
  module editors. `prepareLorebookImport` also runs on [module imports](characters-modules.md#module-import).

### Chat lore overrides

- `src/lib/SideBars/LoreBook/LoreOverrideList.svelte` / `src/lib/SideBars/LoreBook/LoreOverrideRow.svelte`: the chat
  owner's `globalLore` with an Original/Override/Off state per entry (`stateFor`) and On/Off per folder, matched by
  `mergeOwnerLore` (`shared/lore/overrides.ts`) and written through `useLoreOverridesDraft`
  (`src/ts/storage/loreOverridesDraft.svelte.ts`) after the loaded-chat and [send-fence](#lorebook-rows-and-writers)
  checks. Their component contracts hold the state rules and orphans.

## Flows

- Chat lore edits write through the drafts under the send fence: [Lorebook rows and writers](#lorebook-rows-and-writers)
  and [whole-chat writers](chat-store.md#whole-chat-writers).

## State

- Character and chat lore are editing targets. Settings-level global lore pages (`Database.loreBook`) remain stored for
  snapshots and upstream backups, with no editor or file action.

## Coupling

- [Card formats](characters-modules.md#card-formats) owns the card readers and `convertCharbook`,
  [Character creation](characters-modules.md#character-creation) owns `prepareNewCharacter`, and
  [Import results](characters-modules.md#import-results) owns the `importLoreBook` write paths.

## Invariants

### Lorebook rows and writers

- `LoreBookList` rows are keyed by entry and guard reads and writes against live-list membership, dropping a stale write
  when another update replaces or removes the entry.
- `LoreBookList` rebuilds its Svelte arrays after SortableJS DOM moves. Avoid `bind:list[i]` in any other unkeyed list
  that can change while a focused input is removed.
- Character creation (`prepareNewCharacter`), lorebook file imports and module imports convert entries below
  `bookVersion` 2 with `upgradeLorebook` (`shared/modules.ts`). It converts nonzero `activationPercent` values to the
  `@@probability` lines that activation reads. Later edits keep the content as written.
- The editor ignores `lorePlus` so entries keep their activation fields. Cards and snapshots still carry the flag.
- Turning off Use Global Settings copies the depth and budget and keeps recursive scanning enabled, matching
  [activation](chat-pipeline.md#lore-matching) without character settings.
- A malformed entry refuses the whole lorebook import, including every file selected together in the module editor. The
  import checks string content, keys and comment before writing. Missing keys and comments default to empty text.
- The character, chat and module editors set `bookVersion` 2 when creating entries, including entries inside folders.
  [Page export](structured-memory/pages.md#files), MCP module info and [RisuAccess](mcp.md#risuaccess) also set it on
  new entries. [Character conversion](characters-modules.md#personas-and-conversion) sets it on the module entries
  generated from the description, greetings and global note replacement to preserve literal `<user>`, `<char>` and
  `@@end` text through export and re-import. Copied lore keeps its original version.
- V2/V3 card writers carry each lore entry's `bookVersion` in `extensions.risu_bookVersion`; `convertCharbook` restores
  numeric versions before creation's legacy text migration. Missing or nonnumeric versions retain that migration.
- Whole-list writes of `localLore` or `loreOverrides` must honor the [lore fence](chat-store.md#whole-chat-writers).
  Keep the write-time check after a dialog or picker. `loreWriteFenced` observes local sends, followed jobs, generation
  locks, and running jobs from the feed, including previews. Fenced writes report `chatGenerating`.
- See `exportLoreBook` for the unloaded-chat check (`localLoreExportNotLoaded`).
- The `LoreBookSetting`, `LoreBookData` and `LoreOverrideList` contracts name the controls the fence locks (export stays
  available) and the `offOverrideIds` precedence.
- `LoreOverrideList` resolves Turn Off All in owner order before assigning ids or appending copies. This avoids
  rebuilding the owner and draft indexes for each new entry. The last remaining owner of a duplicate id keeps it. A
  pinned chat skips new copies that would require changing its snapshot's ids.
- A pinned chat offers local activation only for an entry whose id matches an entry in the loaded snapshot
  (`canActivateLocally`). The CHAT, folder and selection toggles skip `child` links. Activation skips a keyless link
  with `alwaysActive` off, so the checkbox shows it unchecked and checking it re-enables the link in place. The chat row
  also offers Enable (`canEnableChild`) when the settled card holds the parent and no override turns it off. This lets a
  user restore a link whose parent exists only in the pinned version.
- A fenced entry's prompt stays one mounted `TextAreaInput` with `readonly={disabled}`: an open popup keeps its text,
  turns read-only during the fence and editable after it, and a close after the fence saves through the lore writer.
  Every `LoreEntryFields` use passes [`onPopupUnsaved`](ui-theming.md#gui-primitives) (`lorePopupUnsaved`) for text it
  could not save ([Limitations](#limitations)).
- Preserve `LoreBookData`'s delete cascade (its component contract): delete buttons capture click-time
  `recordValueIdentity`, and `LoreBookList`'s `removeEntry` verifies it before mutating or cascading child links.
- Bulk delete (`deleteSelected` in `LoreBookList`) repeats the cascade for the selected entries: it refuses when a
  fenced head-following chat links one, rechecks the chat and owner after confirmation, and removes the linked `child`
  entries with one `setChatMeta`. Both `LoreBookData` and `deleteSelected` check `chatFollowsHead(ref)` and skip
  head-lore delete cascades and fences onto pinned chats.
- `LoreBookSetting` auto-open (`settledEffectiveCharacter`) and `LoreOverrideList` orphan rendering and `resolveOrphan`
  gate on settled snapshot state, rendering `language.loading`, `characterVersions.loadFailed`, or
  `characterVersions.pinnedGoneNotice` while loading, failed, or missing.
- A [chat window](chat-store.md#selection) holds both lore lists. Override release, orphan Delete and Move and character
  lore deletion with a child-link cascade pin the chat through confirmation and recheck the current lists without
  loading the full transcript. Orphan actions recheck the selected override object itself.
- Bulk selection belongs to the root `LoreBookList` and holds entries by `recordValueIdentity`, so an entry replaced by
  another writer drops out. Selection turns drag off. Bulk active, move and delete each write the whole list once and
  recheck the chat draft and fence for chat lore. Folders cannot be selected.

## Recipes

- Change the lorebook editor: `LoreBookSetting`/`LoreBookList`/`LoreBookData`, `LoreEntryFields`,
  `LoreOverrideList`/`LoreOverrideRow`. Keep `mode`, `id`, `folder`, and `bookVersion`.

## Tests

- Run `pnpm --silent test:agent src/lib/SideBars/LoreBook src/ts/process/lorebook` and the browser spec
  `e2e/chatLoreOverrides.spec.ts`. For module imports, run
  `pnpm --silent test:agent src/lib/Setting/Pages/Module/ModuleMenu.assets.test.ts src/ts/process/modulesImportPrepare.test.ts`.
- Lore editor tests use real records and chat drafts. The SortableJS fake in `LoreBookList.test.ts` records options and
  lifecycle, including re-enabling drag after the filter clears.
- Not tested: the performance cost of lorebook drag sorting, and a completed reorder through `onEnd` after the lorebook
  filter clears.

## Known Hazards

### Limitations

- Pinning a duplicate-id original assigns it a fresh id. This can detach another chat's `child` link or make another
  chat's override match a different entry; the previously ambiguous link is not migrated. Decision: Chat Lore Override
  States, duplicate owner ids out of scope, [archive](../archived-plan/README.md).
- A lore prompt popup closed while the chat's [fence](#lorebook-rows-and-writers) is up does not save: its text is shown
  for copying and is pasted again after the reply. A job that replaces the lore list under an open popup closes it the
  same way. Popup text lives only in the popup, so a reload or a closed tab loses it, fenced or not. Decision: Lore
  Popup Through a Fence, Limitations, [archive](../archived-plan/README.md).
- The chat lore drafts write the whole `localLore` or `loreOverrides` list, and the server takes it from a stale base: a
  popup close or inline edit made after the fence falls but before the tab installed a job's lore change, or after a
  feed retirement hid that job, drops the job's entries. Decision: Lore Popup Through a Fence, Limitations (no
  conditional chat writes), [archive](../archived-plan/README.md).

### Gotchas

- `LoreEntryFields.svelte` calls `tokenCountInput` inside its content effect, so CBS expansion runs synchronously on
  each content edit before `createTokenCountField` debounces the server count; expensive CBS still occupies the tab
  while typing.
- `LoreOverrideList.svelte` keys orphan rows by override object, and `resolveOrphan` targets the selected object. A
  write of `loreOverrides` can collapse the remaining rows that share an id: both `setChatMeta` and the server's
  `normalizeChatMeta` use `firstOverridePerId`.
