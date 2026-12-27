# Chat Metadata: Stored Chat Fields, Bindings, Toggles, Messages

## Scope

- Owns [chat fields](#chat-fields), [bindings](#chat-binding), [toggles](#chat-toggles) and [messages](#messages). Add
  metadata through [Recipes](#recipes).
- For settings records see [persistence](persistence.md). For writes and selection see [chat store](chat-store.md). For
  tables see [server resources](server-resources.md#chat-summaries).

## Files

- `src/ts/storage/chatBinding.svelte.ts`: `chatBinding`, `chatDisplayIds`, `chatBindingPatch`, `initialChatBinding`,
  `importedChatBinding`, `chatsBoundTo`. `src/ts/storage/chatBindingPick.ts`: `pickBinding`. `shared/chatBinding.ts`:
  `resolveChatBinding`. `server/src/jobs/chatBinding.ts` checks the ids sent by the tab with `checkChatBinding`.
- `src/ts/storage/chatSettingsCopy.ts` and `shared/chatCheckpoints.ts` classify each `ChatMeta` field in
  `SETTINGS_COPY_CHAT_FIELDS` and `CHECKPOINT_CHAT_FIELDS` respectively.
- `src/ts/toggles/chatToggles.svelte.ts`: `setChatToggle`, `initialChatToggles`, `importedChatTogglePreset`.
  `src/ts/toggles/togglePresets.svelte.ts`: see [Chat toggles](#chat-toggles).
- `shared/chatValidation.ts` provides `chatMetaError` for chat imports, whole-chat writes and the server's
  `normalizeChatMeta`. `toolCallRecordError` checks each `toolCalls` entry against the call id, supported response
  pieces and `MAX_TOOL_CALL_RECORD_BYTES` in `shared/chats.ts`.
- `shared/chatMemos.ts`: `chatMemosError`, `MAX_CHAT_MEMOS`, `normalizeLegacyChatMemos`. `shared/rerollCandidates.ts`:
  the stored candidate fields.

## Flows

### Creating and restoring chats

- New Chat (`SideChatList.svelte`, `ChatList.svelte`) reads the character's selected active chat. With `newChatBinding`
  set to `inherit` (default), `initialChatBinding` takes existing ids without review and `initialChatTranslation` takes
  [translation settings](translation.md#state), even from a summary. `initialChatToggles` needs the source loaded for
  its map and link. `empty` skips all three. [Memory preferences](memory.md#state) inherit independently through
  `initialChatMemory`.
- For a settings-only copy a [window](chat-store.md#selection) suffices. `createChat` clones the fields
  `chatSettingsCopy` selects, including note, lore, `fmIndex`, binding with review and only the `toggle_` entries of
  `GLGlobalVariables`. Messages, memos, OOC log and memory records start empty.
- A full copy or branch retains the binding, version pin and memos. Both drop the list pin (`pinned`). A branch also
  drops `oocLog` and `oocSegment`. `createInheritingChat` strips message and candidate receipts before requesting memory
  inheritance.
- [Checkpoint loads](chat-checkpoints.md#chat-checkpoints) restore captured fields. They keep the current binding, memos
  and any custom keys outside `CHECKPOINT_CHAT_FIELDS`. In `GLGlobalVariables`, prompt toggles stay current and other
  entries come from the checkpoint.
- [Chat file import](characters-modules.md#chat-exports) and [history restore](chat-history.md) keep only local binding
  ids and set `bindingReview` (`importedChatBinding`, `server/src/data/chatHistoryCapture.ts`).
  [Upstream import](backup-sync-hub.md#upstream-database-import) binds converted presets and an existing or selected
  persona without review. `METATRON_CHAT_FIELDS` in `server/src/data/upstream/exportDatabase.ts` lists export omissions.

## State

### Chat fields

- `ChatMeta` in `shared/chats.ts` derives from `Chat` in `shared/database.ts`. `normalizeChatMeta` in
  `server/src/data/chats.ts` defaults `name`, `note`, `localLore` and `fmIndex` (`-1`). The tab's `prepareChatInput`
  defaults `fmIndex` from the character's `firstMsgIndex` when available.
- `summaryFields` in `server/src/data/chatStore.ts` projects stored metadata. `summaryWithHead` adds last-message time,
  preview and trash mark. Summary-only edits require `SUMMARY_FIELD_TYPES` in `src/ts/storage/chatStore.svelte.ts`. A
  [window](chat-store.md#selection) can omit `memos` or `oocLog`. Call `ensureChatMetaLoaded` before editing either.
- Memory preferences and `memoryTrimAck` appear in [chat summaries](chat-store.md#summaries-and-refresh).
  [Memory state](memory.md#state) covers inheritance and upstream export.
- Readers default absent `loreOverrides` to an empty list. `normalizeChatMeta` checks `loreOverridesError` and keeps the
  first override per entry id, matching the merge. Upstream import drops a refused value and keeps the chat. The
  transform cache key includes the list.
- `draftHookId` uses `draftHookOf` in `shared/inputHooks.ts`, so deleting a hook sweeps no chat. A fresh chat has no
  hook. Copies, branches, and chat imports carry the id.
- `Chat.loreBudgetWarnOff` is an optional boolean. The meter and send stop honor `true`, and the UI unsets it to restore
  warnings. Copies and chat imports carry it.
- `Chat.characterVersionId` pins the [character card](persistence.md#character-versions). Unset it to follow the owner's
  current card. `normalizeChatMeta` checks the id's shape. A chat file import or checkpoint load drops a pin absent from
  the owner's `versions`. Restoring a history capture also checks the snapshot record and owner. Summaries, checkpoints
  and settings-only copies carry the pin. Upstream export strips it.
- `Chat.firstMessageDisabled` is an optional boolean that `normalizeChatMeta` type-checks. Checkpoints capture it and
  the settings-only copy carries it. When it is `true`, prompt assembly, memory tasks, and Structured Memory leave out
  the greeting ([assembly](server-generation.md#prompt-job-execution), [memory](memory.md#memory-writes),
  [citations](structured-memory/records.md#invariants)).
- `Chat.onboardingDone` is an optional boolean that `chatMetaError` type-checks. Checkpoints capture it
  (`CHECKPOINT_CHAT_FIELDS`) and the settings-only copy drops it (`SETTINGS_COPY_CHAT_FIELDS`). See
  [onboarding](ui-theming.md#dialogs-popovers-and-portals).
- `shared/ooc.ts` validates [OOC sessions](ooc-session.md). See [map merges](chat-store.md#map-merges) for `oocLog`
  first-answer rules and memo writes.
- `Chat.memos` holds `ChatMemo` records outside summaries. `MAX_CHAT_MEMOS` caps additions. Concurrent writes and
  [chat imports](characters-modules.md#chat-exports) can exceed it because `chatMemosError` checks entries only. Chat
  imports and snapshot reads recover individual legacy cards with `normalizeLegacyChatMemos`.
- `isStreaming` and `activeStreamingDisplayOptimizationMode` remain in the type for old data. Writes omit them. See
  `streamingEntry` in [locks and streaming](chat-store.md#locks-and-streaming).

### Chat binding

Chats and summaries carry `bindedPersona`, `promptPresetId`, `modelPresetId` and `bindingReview`. Requests use
`personaId`, `presetId` and `modelPresetId` (`chatContextIds`). The server's `checkChatBinding` has three modes.

| Mode      | Caller                                             | Binding check                                                                                                                                 |
| --------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `send`    | Generation admission, previews, OOC, chat requests | `chatBinding` uses `resolveChatBinding`. Require three matching records, no pending review, and explicit `memoryMode` when memory is enabled. |
| `chain`   | Memory task after a `presetChain` pick             | Same completeness check (including `memoryMode` when memory is enabled); model preset and persona must match, only prompt preset can differ.  |
| `display` | Render or stored translation                       | Compare only existing bound ids. Ignore review and omit the `memoryMode` check. `chatDisplayIds` falls back per field to the tab.             |

- When `chatMemoryEnabled(chat, owner, settings)` is `true` and `chat.memoryMode` is unset or malformed,
  `resolveChatBinding` and server `checkChatBinding` (`readChatBindingState`) refuse `send` and `chain` with
  `ChatBindingProblem` `{ field: "memoryMode", reason: "unset" }` (409 `chatBindingIncomplete`).
- On an incomplete binding, `DefaultChatScreen.svelte` opens `ChatBindingDialog.svelte`, where `ChatMemoryPanel.svelte`
  (also in `OpenChatPanel.svelte`) highlights `memoryMode` with an inline hint to choose `HypaV3`, `Structured Memory`,
  or turn memory off.
- `loadTaskScope` in `server/src/prompt/memory/memoryTasks.ts` first rechecks the original binding with `send`. After a
  chain pick, it then calls `loadJobScope` in `server/src/jobs/jobScope.ts` with `chain`. All three effective records
  must exist, including the picked prompt preset.
- `setOpenChatBindingSource` feeds active settings views from `currentChatRef()` even while loading or on the
  closed-chat screen. Edited views follow the tab. A read can select the first record when the tab's choice is gone.
  Writes skip that fallback. Pass an explicit ref for background chats.
- `pickBinding` targets a panel's chat, or `null` for settings lists and Ctrl+1..9. It refuses a missing record, deleted
  chat or [trashed chat](chat-checkpoints.md#chat-trash). Picking leaves review unchanged. `chatBindingPatch` unbinds on
  `null` and clears review on `review: false`.
- [Plugin writes](plugin-data-access.md#gotchas) preserve these four fields, `memos` and `characterVersionId` on
  existing chats and omit them for new ones (`pluginPreservedChatKeys`).
- `ChatBindingPanel.svelte` offers version choice for a pin or stored versions. Even a deleted pin can return to Latest.
  A switch preserves the greeting by text (`transitionGreetingIndex`) or keeps `fmIndex` if the snapshot is gone. After
  confirming orphan removal it rechecks the destination and owner list, then applies pin, index and `loreOverrides`
  changes in one `setChatMeta`.

### Chat toggles

- `GLGlobalVariables` stores chat overrides, including string values under `toggle_<key>`. Saved toggle presets use bare
  keys in `values` and `kinds`. `resolveGlobalChatVar` in `shared/prompt/toggles.ts` reads chat then legacy
  `globalChatVariables`. Only defined toggles get kind defaults. An empty string counts for text and textarea toggles.
- Opening a chat or mounting the panel writes no defaults. `setChatToggle` uses `mergeChatMeta` on a loaded chat
  whenever the stored value changes, even for the first explicit default. Plugin chat results can merge any key.
- `Chat.togglePresetId` is outside the summary, metadata merge keys, and the transform key's metadata digest. A saved
  change still moves the chat revision, so transform results that read the transcript or a clock miss. See
  `importedChatTogglePreset` for link validation on chat file import. Values stay as sent. Upstream import removes empty
  `toggle_` values to preserve legacy fallback.
- `setChatToggle` and the chat operations in `togglePresets.svelte.ts` need a loaded chat outside the trash
  (`isActiveChat(ref)`), since `findChat(ref)` also returns a trashed one. The operations check it before the saved
  presets change. Overwrite replaces both preset maps to drop stale keys. Apply projects only defined keys
  (`toggleValuesForChat`), defaults missing or incompatible values, merges changed entries and links the preset. The
  unsent operations coalesce. Preserve unrelated keys.

### Messages

- `Message.chatId` in `shared/database.ts` is unique within a chat. Whole-chat writes assign missing ids and replace
  invalid or repeated ones. The tab's `prepareMessages` and server's `normalizeMessage` drop invalid message
  translations.
- `generationInfo.context` (`ContextReport`) travels with stored messages in checkpoints, JSON exports and backups. Full
  generation writes can set it. `setText` and `patchText` keep it, including text-only generation patches.
- `parseContextReport` defines which stored reports a reader accepts. For report fields and budgeting see the
  [chat pipeline](chat-pipeline.md#context-report) and [Structured Memory](structured-memory/README.md).
- `candidates`, `selected`, `candidatesRevision` and `scriptstateCheckpoint` store reply alternatives and variable
  state. The message itself carries the selected reply. `normalizeCandidateFields` refuses malformed fields for tab chat
  imports and strict op writes. Non-strict server reads and imports drop invalid fields. The server owns
  `candidatesRevision`.
- `discarded` sums the usage and cost of what a message no longer holds: versions `trimCandidates` dropped, failed
  rerolls in place, and replies a removal reroll replaced (`withDiscardedOf` hands them back on Undo). A failed send
  whose error text is added to an earlier reply counts there too. `messageFigures` lists all that was paid for a
  message, each request once, for the chat's cost chip and the
  [overview's totals](diagnostics.md#history-and-checked-failures). Chat files, the dataset, RisuAI exports and the CBS
  history macros leave the field out.
- `candidateOf` omits `promptInfo.promptText` and omits `generationInfo.context` unless `memory.placement` or
  `lore.cache` diagnostics are present (keeping a list-stripped `ContextReport`). `selectCandidateChange` refreshes the
  departing slot. It can evict older alternatives to fit the byte budget and refuses a switch if the pair cannot fit
  with either checkpoint active. See [reroll](chat-pipeline.md#reroll) and
  [append checkpoint cleanup](server-resources.md#chat-writes-and-checkpoints).

## Coupling

- [Chat writes](chat-store.md#chat-writes) change the [mirror](persistence.md#access).
  [Resources](persistence.md#resources) maps settings records.
- [Generation](server-generation.md#generation-admission) and
  [stored translation](translation.md#stored-request-and-refresh) use different [binding checks](#chat-binding). For
  deletion see [selection](persistence.md#selection-and-deletion).

## Invariants

- Sends resolve the binding through `resolveChatBinding` with no fallback, and missing chat and message fields take
  defaults ([STRUCTURE D2](../../STRUCTURE.md#data-and-persistence)).

## Recipes

- Add a field to `Chat` and check `ChatMeta`. Decide its validation in `chatMetaError` and align write defaults in
  `normalizeChatMeta` and `SERVER_META_DEFAULTS`. For maps check `CHAT_META_MERGE_KEYS`, for id lists
  `CHAT_META_LIST_KEYS` ([map merges](chat-store.md#map-merges)).
- Classify it in `CHECKPOINT_CHAT_FIELDS` and `SETTINGS_COPY_CHAT_FIELDS`. Check
  [creation](#creating-and-restoring-chats), [plugins](plugin-data-access.md) and
  [upstream interchange](backup-sync-hub.md#recipes).
- For an editable list field update `ChatSummary`, `summaryFields` and `SUMMARY_FIELD_TYPES`. Follow the
  [summary version rules](chat-store.md#invariants).

## Tests

- Chat bindings and toggles: `pnpm --silent test:agent chatBinding chatToggles togglePresets togglePresetValues`.
- `src/ts/storage/tests/chatBindingHarness.ts` builds chats with the requested binding fields. Its `bindingPersistence`
  checks for at most one chat group per commit and exposes both the queued operations and the stored summary. See the
  [shared save cycle](chat-store.md#tests).
- For copies, imports and validation run
  `pnpm --silent test:agent chatSettingsCopy charactersImportChat shared/chatMemos.test.ts server/src/tests/chats.test.ts`.
- For partial reads and checkpoint composition run `pnpm --silent test:agent chatWindowClient chatCheckpoints`.
- The binding panel's character version row:
  `pnpm --silent test:agent src/lib/SideBars/ChatBindingPanel.versions.test.ts`.
- Stored reply candidates: `pnpm --silent test:agent shared/tests/rerollCandidates.test.ts`.
- `e2e`: `e2e/chatBinding.spec.ts`. The binding panel's persona row is covered by `e2e/personaBinding.spec.ts`
  ([persistence](persistence.md#tests)).

## Known Hazards

### Gotchas

- A display can resolve all three ids even while a send is blocked. A chat picker marks only its existing bound id
  (`pickedId`). See [chat binding](#chat-binding).
- `pinned` puts the chat in the pinned list, `characterVersionId` selects a card and
  [`pinChat`](chat-store.md#pins-and-eviction) holds a chat across awaits. See
  [persistence](persistence.md#known-hazards) and [chat store](chat-store.md#known-hazards).
