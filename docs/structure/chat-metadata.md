# Chat Metadata: Stored Chat Fields, Bindings, Toggles, Messages

## Scope

- Owns the stored fields of a chat and its messages: how checkpoints, copies, imports, summaries and upstream export
  treat each field, the chat's binding, its toggle values and toggle preset link, and stored message fields. Add chat
  metadata through [Recipes](#recipes). See [Chat fields](#chat-fields), [Chat binding](#chat-binding),
  [Chat toggles](#chat-toggles) and [Messages](#messages).
- Not here: the `Database` partition, settings records, settings views and the persisted setting recipe
  ([persistence](persistence.md)); chat writes, merges and selection ([chat store](chat-store.md)); checkpoints
  ([chat checkpoints](chat-checkpoints.md)); the server's chat tables and summaries
  ([server resources](server-resources.md#chat-summaries)).

## Files

Each module's rules are in its doc comments; an entry names the path and what to look up.

- `src/ts/storage/chatBinding.svelte.ts`: `chatBinding`, `chatDisplayIds`, `chatBindingPatch`, `initialChatBinding`,
  `importedChatBinding`, `chatsBoundTo`. `src/ts/storage/chatBindingPick.ts`: `pickBinding`. `shared/chatBinding.ts`:
  `resolveChatBinding`.
- `src/ts/storage/chatSettingsCopy.ts`: `SETTINGS_COPY_CHAT_FIELDS`.
- `src/ts/toggles/chatToggles.svelte.ts`: `setChatToggle`, `initialChatToggles`, `importedChatTogglePreset`.
  `src/ts/toggles/togglePresets.svelte.ts`: see [Chat toggles](#chat-toggles).
- In `shared/chatValidation.ts`, `chatMetaError` checks metadata for chat imports, whole-chat writes and the server's
  `normalizeChatMeta`.
- `shared/chatMemos.ts`: `chatMemosError`, `MAX_CHAT_MEMOS`, `normalizeLegacyChatMemos`. `shared/rerollCandidates.ts`:
  the stored candidate fields.

## Flows

- Chats are read from the mirror and changed through the chat module; see [access](persistence.md#access) and
  [chat writes](chat-store.md#chat-writes).

## State

### Chat fields

- `ChatMeta` in `shared/chats.ts` derives from `Chat` in `shared/database.ts`. Read `normalizeChatMeta` in
  `server/src/data/chats.ts` for write defaults. See [translation state](translation.md#state) for translation fields.
- Tables classify every `ChatMeta` field: `CHECKPOINT_CHAT_FIELDS` (capture, keep the current value on a checkpoint
  load, or split), `SETTINGS_COPY_CHAT_FIELDS` in `src/ts/storage/chatSettingsCopy.ts` (the chat row's settings-only
  copy), and `METATRON_CHAT_FIELDS` in `server/src/data/upstream/exportDatabase.ts` (stripped on upstream export).
  Summaries carry only what `summaryFields` in `server/src/data/chatStore.ts` projects.
- Checkpoint loads keep the current values of custom metadata keys outside `CHECKPOINT_CHAT_FIELDS`.
- Memory preferences and `memoryTrimAck` appear in [chat summaries](chat-store.md#summaries-and-refresh).
  [Memory state](memory.md#state) covers inheritance and upstream export.
- Readers default absent `loreOverrides` to an empty list. `normalizeChatMeta` checks `loreOverridesError` and keeps the
  first override per entry id, matching the merge. Upstream import drops a refused value and keeps the chat. The
  transform cache key includes the list.
- `draftHookId` uses `draftHookOf` in `shared/inputHooks.ts`, so deleting a hook sweeps no chat. A fresh chat has no
  hook. Copies, branches, and chat imports carry the id.
- `Chat.loreBudgetWarnOff` is an optional boolean. The meter and send stop honor `true`, and the UI unsets it to restore
  warnings. Copies and chat imports carry it.
- `Chat.characterVersionId` is an optional resource id naming the `characterVersions` snapshot of its owner that the
  chat is pinned to; absent, the chat follows the owner's current card. `normalizeChatMeta` refuses any other value.
  Summaries project it, checkpoints capture it (a load drops a pin the owner's `versions` no longer lists), the
  settings-only copy carries it, and upstream export strips it.
- `Chat.firstMessageDisabled` is an optional boolean that `normalizeChatMeta` type-checks. Checkpoints capture it and
  the settings-only copy carries it. When it is `true`, prompt assembly, memory tasks, and Structured Memory leave out
  the greeting ([assembly](server-generation.md#prompt-job-execution), [memory](memory.md#memory-writes),
  [citations](structured-memory/records.md#invariants)).
- For `oocLog` merge and first-answer rules see [Map merges](chat-store.md#map-merges). `shared/ooc.ts` defines the
  limits and validators shared by imports and server writes. A branch drops the log and segment.
- `Chat.memos` is an optional map of `ChatMemo` records kept outside summaries. A full copy or branch carries the map.
  See [memo writes](chat-store.md#map-merges), [checkpoints](chat-checkpoints.md#chat-checkpoints), and
  [chat exports](characters-modules.md#chat-exports).
- `chatMemosError` in `shared/chatMemos.ts` owns entry validation. The panel and add action cap new cards at
  `MAX_CHAT_MEMOS`. The shared validator has no map-size cap, so concurrent additions and imports can retain more. Chat
  imports and snapshot reads recover legacy cards one by one through `normalizeLegacyChatMemos`.
- An interactive chat window omits `memos` and `oocLog` until a panel loads them. See
  [Selection](chat-store.md#selection).
- `isStreaming`/`activeStreamingDisplayOptimizationMode` remain in the type for old data, never stored; a chat's
  streaming message is its `streamingEntry`.
- For a settings-only copy, `SideChatList.svelte` passes `chatSettingsCopy` to `createChat`. The copy starts with no
  message rows or inherited memory records. The chat screen uses the copied `fmIndex` to select the greeting.

### Chat binding

- `bindedPersona`, `promptPresetId`, `modelPresetId`, and `bindingReview` travel in chat summaries. Use `chatBinding`
  for sends, `chatDisplayIds` for rendering, and `chatBindingPatch` for writes. The first calls `resolveChatBinding` in
  `shared/chatBinding.ts`. The others document display fallback and metadata patching.
- The binding panel's pickers name a chat. Settings, their lists, and Ctrl+1..9 select for the tab. Use the explicit
  `target` in `pickBinding` (`src/ts/storage/chatBindingPick.ts`), which refuses a stale picker when the chat is in the
  [Trash](chat-checkpoints.md#chat-trash) or gone.
- Chat-side readers use the active family of `settingsViews.svelte.ts`. The chat store registers the binding source with
  `setOpenChatBindingSource`, using summary fields while the chat loads. The settings screen uses the edited family over
  the tab's selection. Its writes have no first-record fallback.
- `ChatBindingPanel.svelte` shows the "Character version" picker when the owner has stored versions or the chat has a
  pin. A deleted pin can return to Latest even when no snapshots remain. A switch keeps the shown greeting by text
  (`transitionGreetingIndex`) or retains `fmIndex` if the old snapshot is gone. After confirmation to prune incompatible
  lore overrides, it rechecks the destination snapshot and the owner's version list before writing `characterVersionId`,
  `fmIndex`, and `loreOverrides` in one `setChatMeta`.
- Read `initialChatBinding` and `importedChatBinding` in `src/ts/storage/chatBinding.svelte.ts` for fresh and imported
  chats. A full copy or branch keeps its source's binding. Plugin writes preserve the four fields through
  `pluginPreservedChatKeys` ([plugin write rules](plugin-data-access.md#gotchas)).

### Chat toggles

- `GLGlobalVariables`: the chat's variable overrides, prompt toggles included (`toggle_<key>` → string), not a summary
  field. `setChatToggle` merges one entry (`mergeChatMeta`), only while loaded and only when the stored value changes. A
  plugin chat result can merge any key, and `resolveGlobalChatVar` takes overrides without the toggle prefix too.
- `initialChatToggles` in `src/ts/toggles/chatToggles.svelte.ts` documents what a new chat inherits. Opening a chat or
  mounting the panel writes no defaults.
- Checkpoint loads use the `GLGlobalVariables` split defined in `shared/chatCheckpoints.ts`.
- `Chat.togglePresetId` is outside the summary, metadata merge keys, and the transform key's metadata digest. A saved
  change still moves the chat revision, so transform results that read the transcript or a clock miss. See
  `importedChatTogglePreset` for link validation on import. Imported toggle values stay as sent.
- `togglePresets.svelte.ts`: chat operations require `findChat(ref)`; overwrite replaces both maps to drop stale keys.
  Apply projects only defined keys (`toggleValuesForChat`), defaults missing or incompatible values, merges only entries
  whose raw values differ, then links; the two unsent writes coalesce. Never replace the whole map.

### Messages

- `Message` is defined in `shared/database.ts`; `chatId` is its stable per-chat id, assigned by the module.
- `generationInfo.context` (`ContextReport`) travels with the stored message in checkpoints, exports, and backups. A
  full generation write can set it. A `setText` or `patchText` write, including a text-only generation patch, keeps the
  stored report.
- `parseContextReport` defines which stored reports a reader accepts. For report fields and budgeting see the
  [chat pipeline](chat-pipeline.md#context-report) and [Structured Memory](structured-memory/README.md).
- `candidates`, `selected`, `candidatesRevision`, `scriptstateCheckpoint` (`shared/rerollCandidates.ts`): a reply's
  alternatives, its own fields the selected one's. Chat file imports in the tab and op writes refuse a bad field.
  Non-strict server reads and imports drop it. The store owns `candidatesRevision`. An append clears other checkpoints.

## Coupling

- [Resources](persistence.md#resources) maps the settings records and routes chats to their own tables and wire ops.
- The binding readers use the views of [Settings records](persistence.md#settings-records). Preset and persona deletion
  leaves bindings unchanged ([Selection and deletion](persistence.md#selection-and-deletion)).

## Invariants

- Sends resolve the binding through `resolveChatBinding` with no fallback, and missing chat and message fields take
  defaults ([STRUCTURE D2](../../STRUCTURE.md#data-and-persistence)).

## Recipes

- Add chat metadata: start with `Chat` and `ChatMeta`. Classify the field in `CHECKPOINT_CHAT_FIELDS` and
  `SETTINGS_COPY_CHAT_FIELDS`. Check server summary projection, plugin writes, and
  [upstream interchange](backup-sync-hub.md#recipes).

## Tests

- Chat bindings and toggles: `pnpm --silent test:agent chatBinding chatToggles togglePresets togglePresetValues`.
- Copied chat settings: `pnpm --silent test:agent chatSettingsCopy`.
- The binding panel's character version row:
  `pnpm --silent test:agent src/lib/SideBars/ChatBindingPanel.versions.test.ts`.
- Stored reply candidates: `pnpm --silent test:agent shared/tests/rerollCandidates.test.ts`.
- `e2e`: `e2e/chatBinding.spec.ts`. The binding panel's persona row is covered by `e2e/personaBinding.spec.ts`
  ([persistence](persistence.md#tests)).

## Known Hazards

Hazards of the stores that write these fields live with their owners: [persistence](persistence.md#known-hazards) and
[chat store](chat-store.md#known-hazards).
