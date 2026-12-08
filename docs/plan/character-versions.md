# Character Versions and Per-Chat Version Pinning Plan

Status: drafted 2026-12-08 at `d6cba45e5` from the owner's answers of 2026-12-08 (B-flow merge of imported characters,
merge-time choice for existing chats, read-only historical snapshots with standalone character extraction, head-only
card/upstream export, and full native backup retention). No slice has landed yet.

Sources: `shared/database.ts` (`character`, `Chat`, `folder`), `shared/characters.ts` (`normalizeCharacter`,
`CHARACTER_TRASH_RETENTION_MS`), `shared/resources.ts` (`RESOURCE_KIND`, `BOOT_CACHE_ELIGIBILITY`), `shared/chats.ts`
(`ChatMeta`, `ChatSummary`, `CHAT_SUMMARY_FORMAT`), `shared/chatCheckpoints.ts` (`CHECKPOINT_CHAT_FIELDS`),
`shared/greetings.ts` (`greetingIndex`, `greetingText`), `shared/lore/overrides.ts` (`mergeOwnerLore`,
`orphanedOverrideEntries`), `shared/backups.ts` (`selectPartialBackupAssets`), `server/src/data/kinds.ts`
(`DEFAULT_RESOURCE_KINDS`), `server/src/data/normalize/characters.ts`, `server/src/data/chats.ts` (`normalizeChatMeta`),
`server/src/data/chatStore.ts` (`CHAT_TABLES_SQL`, `summaryFields`, `SUMMARY_PROJECTION_VERSION`, `writeChatMeta`,
`deleteCharacter`), `server/src/data/checkpointStore.ts` (`CHECKPOINT_TABLES_SQL`), `server/src/data/resourceStore.ts`
(`changeCharacterTrash`, `recordCharacterCascade`), `server/src/data/chatHistoryCapture.ts` (`restoreCapture`),
`server/src/data/assetLifecycle.ts`, `server/src/data/exportScrub/worker.ts`,
`server/src/data/upstream/assetReferences.ts` (`collectAssetReferences`),
`server/src/data/upstream/exportDatabase.ts` (`METATRON_CHARACTER_FIELDS`, `METATRON_CHAT_FIELDS`),
`server/src/routes/characterTrash.ts`, `server/src/jobs/generationJobs.ts` (`create`, `readOrphanedOverrideEntries`),
`server/src/jobs/jobScope.ts` (`jobScopeKinds`, `readCharacters`, `loadJobScope`, `refreshCharacter`),
`server/src/prompt/displayKinds.ts` (`DISPLAY_KIND_CLASSIFICATION`), `server/src/prompt/displayScope.ts`
(`scopedMemoKey`, `identityOf`, `load`), `server/src/routes/ooc.ts`, `server/src/routes/structuredMemory.ts`,
`server/src/prompt/memory/memoryTasks.ts`, `server/src/prompt/memory/structured/recordJob.ts`,
`server/src/prompt/runner.ts`, `src/ts/storage/characterStore.svelte.ts` (`prepareNewCharacter`, `addCharacter`),
`src/ts/storage/chatStore.svelte.ts` (`SUMMARY_FIELD_TYPES`), `src/ts/storage/chatSettingsCopy.ts`
(`SETTINGS_COPY_CHAT_FIELDS`), `src/ts/characters.ts` (`duplicateCharacter`, `importChatEnvelope`, `exportChat`),
`src/ts/characterCards.ts` (`importCharacterCardSpec`), `src/ts/plugins/apiV3/v3.svelte.ts` (`pluginPreservedChatKeys`),
`src/ts/process/loreOverrides.ts`, `src/lib/Others/CharacterContextMenu.svelte`,
`src/lib/SideBars/ChatBindingPanel.svelte`, and `src/lib/SideBars/CharConfig.svelte`, read at `d6cba45e5`; the
[characters and modules](../structure/characters-modules.md), [chat metadata](../structure/chat-metadata.md),
[chat store](../structure/chat-store.md), [server resources](../structure/server-resources.md),
[server generation](../structure/server-generation.md), [display transforms](../structure/cbs-rendering/transforms.md),
[assets](../structure/assets.md), [server backups](../structure/server-backups.md),
[backups and Realm](../structure/backup-sync-hub.md), and [UI and theming](../structure/ui-theming.md) guides.
Identifiers are the anchors; re-verify each cited location before editing (`STRUCTURE.md` protocol step 5).

## Goal

When a bot creator releases an updated card, the user imports the new card as usual and merges it into the existing
character as its new head version. The existing character keeps its `chaId`, chats, Structured Memory, checkpoints,
chat history, favorites, sidebar folder placement, and local user settings, while its previous card definition is
preserved as a read-only version snapshot that individual chats can stay pinned to, switch away from, or clone out as a
standalone character for editing and card export.

## Current State

- Every card importer (`src/ts/characterCards.ts` `importCharacterCardSpec`, Tavern/Realm imports, and
  `src/ts/storage/characterStore.svelte.ts` `prepareNewCharacter`) mints a fresh `chaId` UUID, so an updated card lands
  as an unrelated character with an empty default `"Chat 1"`.
- Chats and their dependent tables are strictly single-owner (`chats` has `UNIQUE (characterId, id)` and `chatOrders`
  has `characterId TEXT NOT NULL UNIQUE` in `server/src/data/chatStore.ts`; child tables `messages`, `chatSummaries`,
  `chatGroups`, `chatMemoryWrites`, `memory_*`, and `chatCheckpoints` key by `chats.seq`).
- Chat state depends on version-sensitive owner card fields: `Chat.fmIndex` indexes `firstMessage` /
  `alternateGreetings` (`shared/greetings.ts`); `Chat.loreOverrides` links by `entry.id` to `character.globalLore` and
  causes a `409 chatLoreOverrideOrphaned` generation refusal when an overridden entry is missing
  (`src/ts/process/loreOverrides.ts`, `server/src/jobs/generationJobs.ts`); `Chat.scriptstate` and message text interact
  with `triggerscript`, `customscript`, `emotionImages`, and `additionalAssets`.
- Boot (`POST /api/resources/boot`, `server/src/routes/resourceBoot.ts`) loads and caches whole `characters` records in
  the tab, so embedding full historical card copies inside `characters` rows would multiply boot and heap size.

## Decisions

### D1. Three-layer data model (owner head + on-demand version snapshots + per-chat pin)

- **Character head (`characters` kind, id = `chaId`)**: Keeps the current head (latest/representative) card fields so
  existing catalog views, card exports, and plugins work unchanged, keeps all version-independent local user fields
  (`chaId`, `chatFolders`, `trashTime`, `imported`, `lastInteraction`, TTS configs `ttsMode` / `ttsSpeech` /
  `ttsReadOnlyQuoted` / `oaiVoice` / `oaiTTSConfig` / `voicevoxConfig` / `naittsConfig` / `gptSoVitsConfig` /
  `fishSpeechConfig` / `hfTTS`, `supaMemory` / `supaMemoryOnCount`, `structuredMemoryLanguage`,
  `structuredMemoryInstructions`, `customNotificationMessage`), and holds an ordered metadata list
  `versions?: CharacterVersionMeta[]` (`{ id: string, label: string, characterVersion: string, createdAt: number }`).
- **Frozen card snapshots (`characterVersions` kind, id = `versionId`)**: A new non-singleton resource kind in
  `RESOURCE_KIND.characterVersions` (`shared/resources.ts`, `server/src/data/kinds.ts`). Each record has shape
  `{ id: string, characterId: string, label: string, createdAt: number, card: CharacterCardSnapshot }`, validated by an
  idempotent normalizer in `server/src/data/normalize/characterVersions.ts`.
- **`CARD_SNAPSHOT_FIELDS` (`shared/characterVersions.ts`)**: Strictly pure card/profile fields: `name`, `nickname`,
  `image`, `firstMessage`, `alternateGreetings`, `group_only_greetings`, `firstMsgIndex`, `desc`, `personality`,
  `scenario`, `exampleMessage`, `creatorNotes`, `systemPrompt`, `postHistoryInstructions`, `replaceGlobalNote`,
  `additionalText`, `translatorNote`, `depth_prompt`, `globalLore`, `loreSettings`, `loreExt`, `lorePlus`,
  `customscript`, `triggerscript`, `defaultVariables`, `scriptstate`, `emotionImages`, `additionalAssets`, `ccAssets`,
  `viewScreen`, `inlayViewScreen`, `largePortrait`, `hideChatIcon`, `sdData`, `newGenData`, `backgroundHTML`,
  `backgroundCSS`, `vits`, `bias`, `utilityBot`, `removedQuotes`, `escapeOutput`, `doNotChangeSeperateModels`,
  `lowLevelAccess`, `modules`, `moduleNamespace`, `customModuleToggle`, `prebuiltAssetCommand`, `prebuiltAssetStyle`,
  `prebuiltAssetExclude`, `tags`, `creator`, `characterVersion`, `additionalData`, `extentions`, `license`, `private`,
  `source`, `creation_date`, `modification_date`. Never holds `oaiTTSConfig`, `chats`, `chatPage`, `chatFolders`,
  `trashTime`, `versions`, or local notification/Structured Memory overrides.
- **Boot and cache policy**: `loadData` (`src/ts/bootstrap.ts`) does not request `characterVersions` at boot; snapshots
  are read on demand via `POST /api/resources/read` (`readRefs`) only when a pinned chat is viewed, switched, or
  extracted. `BOOT_CACHE_ELIGIBILITY.characterVersions` is `"eligible"`.

### D2. Per-chat version field (`Chat.characterVersionId`)

- `Chat.characterVersionId?: string` (`shared/database.ts`): absent/unset means the chat follows the character's current
  head; a string ID pins the chat to that `characterVersions` snapshot of its owner character.
- Projected in `ChatSummary` (`shared/chats.ts`, bumping `CHAT_SUMMARY_FORMAT` 4 → 5), `summaryFields`
  (`server/src/data/chatStore.ts`, bumping `SUMMARY_PROJECTION_VERSION` 4 → 5), and `SUMMARY_FIELD_TYPES`
  (`src/ts/storage/chatStore.svelte.ts`) so unloaded chats expose and update their version choice without full
  hydration.
- Field classification:
  - `CHECKPOINT_CHAT_FIELDS.characterVersionId = "capture"` (`shared/chatCheckpoints.ts`), restoring the version pin
    alongside captured `loreOverrides`, `fmIndex`, and `scriptstate`. On checkpoint load
    (`server/src/data/checkpointService.ts`), if the captured `characterVersionId` is no longer in the owner's
    `versions` list, unset `characterVersionId` in the composed metadata rather than creating a broken pin.
  - `SETTINGS_COPY_CHAT_FIELDS.characterVersionId = "copy"` (`src/ts/storage/chatSettingsCopy.ts`).
  - `METATRON_CHAT_FIELDS` includes `"characterVersionId"`, and `METATRON_CHARACTER_FIELDS` includes `"versions"`
    (`server/src/data/upstream/exportDatabase.ts`).
  - `pluginPreservedChatKeys` (`src/ts/plugins/apiV3/v3.svelte.ts`) includes `"characterVersionId"`.
  - Chat file import (`src/ts/characters.ts` `importChatEnvelope` / `importChat`) and Chat History capture restore
    (`server/src/data/chatHistoryCapture.ts`) retain `characterVersionId` only when present in the target character's
    `versions` list, dropping unknown IDs so cross-character or cross-server imports fall back cleanly to head.

### D3. Effective character overlay (`overlayCharacterVersion`)

- `overlayCharacterVersion(base: character, snapshot: CharacterCardSnapshot): character` in
  `shared/characterVersions.ts` returns a shallow copy of `base` with `snapshot`'s `CARD_SNAPSHOT_FIELDS` overlaid while
  keeping `base.chaId`, `base.chatFolders`, `base.trashTime`, `base.versions`, and `base`'s local user settings. If
  `base.ttsMode` was not customized away from `"vits"` / `""` / `"normal"`, `ttsMode` follows `snapshot.vits ? "vits" : base.ttsMode`.

### D4. Atomic B-flow merge route (`POST /api/character-versions/merge`)

- Merging already-imported character `sourceChaId` (`B`) into existing character `targetChaId` (`A`) runs on the server
  in one SQLite transaction (`server/src/routes/characterVersions.ts`), behind `auth.checkAuth`, the authenticated
  limiter, `RESOURCE_EPOCH_HEADER`, and `maintenance.assertOpen()` before and after body read.
- Request: `{ targetChaId, sourceChaId, targetRevision, sourceRevision, snapshotLabel, existingChatsMode: "pinPrevious" | "followLatest", pruneOrphanedLoreOverrides?: boolean }`.
- Guards and refusals:
  - `400` on invalid body or `targetChaId === sourceChaId`; `412` on epoch mismatch.
  - `409 { error: "groupArchived" }` if either character is a group.
  - `409 { error: "stale" }` if either character is missing, trashed (`trashTime`), or at a different revision.
  - `409 { error: "generating" }` if either character is held by `characterHeld`, `chatTables.characterLocked`, or an
    active memory rebuild.
  - When `existingChatsMode === "followLatest"` and `pruneOrphanedLoreOverrides !== true`, scan `targetChaId`'s
    unpinned chats (active and trashed) against `source`'s `globalLore`; if any chat would have orphaned
    `loreOverrides`, refuse before writing with
    `409 { error: "chatLoreOverrideOrphaned", chats: [{ chatId, name, entries }] }` so the dialog can offer pinning to
    the previous version or pruning orphans.
- Transaction steps:
  1. Extract `target`'s current `CARD_SNAPSHOT_FIELDS` into a new `characterVersions` record (`versionId = randomUUID()`).
  2. Replace `target`'s `CARD_SNAPSHOT_FIELDS` with `source`'s card snapshot, preserving `target`'s local user fields
     and appending `{ id: versionId, label: snapshotLabel, characterVersion: target.characterVersion || "", createdAt }`
     to `target.versions`.
  3. Update `targetChaId`'s existing chats:
     - `"pinPrevious"`: every chat of `targetChaId` (active and trashed) without `characterVersionId` gets
       `characterVersionId = versionId` through `writeChatMeta`.
     - `"followLatest"`: unpinned chats stay unpinned; if `pruneOrphanedLoreOverrides` is true, remove orphaned entries
       from `loreOverrides`, and remap `fmIndex >= 0` when the exact greeting string moved to another index in
       `source.alternateGreetings`.
  4. Copy meaningful active chats from `sourceChaId` into `targetChaId`:
     - Skip untouched default placeholder chats (`trashedAt === null`, 0 messages, blank `note`, empty `localLore`,
       `loreOverrides`, `memos`, `scriptstate`, and no Structured Memory rows or chapters).
     - Copy every other active chat of `sourceChaId` into `targetChaId` with a fresh `chatId` (unpinned, `folderId`
       cleared, `message.saying === sourceChaId` rewritten to `targetChaId`, `characterVersionId` unset so it uses the
       new head, and its `memory_state`, `memory_pages`, `memory_events`, `memory_threads`, `memory_facts`, and
       `memory_chapters` copied to the new `chatSeq` in the same transaction).
  5. Stamp `sourceChaId` with `trashTime = now()` (moving `B` and its original chats intact to Character Trash for 3-day
     undo/restore via `CHARACTER_TRASH_RETENTION_MS`).
  6. Record all resource, chat, and `chatOrders` mutations in `changes` and publish to connected tabs after commit.

### D5. Snapshot lifecycle: read-only archive, standalone clone, promote to head, delete, cascade

- **Read-only historical snapshots**: `CharConfig.svelte` always edits the head `characters` record. Historical
  snapshots are never edited in place.
- **Clone as standalone character**: Client helper `extractVersionAsCharacter(chaId, versionId)` reads the
  `characterVersions` record via `readRefs`, builds a new character from `snapshot.card` (`chaId = v4()`,
  `name = "${card.name} (${snapshot.label})"`, `imported: true`, fresh `"Chat 1"`), adds it via `addCharacter` +
  `waitForResourceFlush`, and selects it. Users can then edit it in `CharConfig` or export it as PNG/CharX/JSON with no
  extra export branches.
- **Promote snapshot to head (`POST /api/character-versions/activate`)**: Fenced on epoch, maintenance, exact character
  revision, and generation locks; snapshots the current head first (so the displaced head is not lost), overlays the
  chosen snapshot's `card` onto the character head, and optionally pins currently unpinned chats to the newly archived
  head snapshot per request flag (`pinUnpinnedChats?: boolean`).
- **Delete snapshot (`POST /api/character-versions/delete`)**: Fenced on epoch, maintenance, and character revision;
  refuses with `409 { error: "versionInUse", chatCount }` if any active or trashed chat of `characterId` references
  `versionId`. Otherwise removes `versionId` from `character.versions` and deletes `characterVersions/{versionId}` in
  one transaction.
- **Character deletion cascade**: All three character deletion paths in `server/src/data/resourceStore.ts`
  (`applyChanges`, `delete`, `changeCharacterTrash("delete")`) delete owned `characterVersions` rows and record their
  resource tombstones alongside `recordCharacterCascade`.

### D6. Server runtime resolution (generation, display transforms, OOC, memory)

- Shared server helper `resolveEffectiveCharacter(store, kinds, characterId, chat)`:
  - When `chat?.characterVersionId` is unset, returns the stored `characters/{characterId}` record.
  - When `chat.characterVersionId` is set, verifies membership in `owner.versions` and reads
    `characterVersions/{chat.characterVersionId}`; if missing, returns a `{ missingVersionId }` status that generation
    admission (`generationJobs.ts`) and `loadJobScope` (`jobScope.ts`) refuse with
    `409 { error: "characterVersionGone", versionId }`.
  - Overlays `snapshot.card` onto `owner` via `overlayCharacterVersion`.
- Consumers:
  - `server/src/jobs/generationJobs.ts` admission and `server/src/routes/ooc.ts` check `readOrphanedOverrideEntries`
    against the effective character's `globalLore`.
  - `server/src/jobs/jobScope.ts` `loadJobScope` and `refreshCharacter` apply the overlay to `owner`. When a chat is
    pinned to a historical `characterVersionId`, server-side character-mutation effects in Lua (`server/src/lua/bindings.ts`)
    and internal MCP (`server/src/mcp/internal.ts`) targeting `scope.characterId` refuse writes to frozen card fields
    (chat-local `localLore` and `scriptstate` writes remain allowed).
  - `server/src/prompt/displayKinds.ts` and `server/src/prompt/displayScope.ts`: `characterVersions` stays out of
    whole-kind `configurationKinds`; `displayScope.load` reads only `chat.characterVersionId` via `readRefs` and mixes
    `[chat.characterVersionId ?? null, versionRevision ?? null]` into `ownerIdentity` and `scopedMemoKey` so display
    transform caches isolate versions accurately.
  - `server/src/routes/structuredMemory.ts`, `server/src/prompt/memory/memoryTasks.ts`,
    `server/src/prompt/memory/structured/recordJob.ts`, and `server/src/prompt/runner.ts` resolve `greetingText` from
    the effective character while reading `structuredMemoryLanguage` / `structuredMemoryInstructions` from `owner`.

### D7. Client effective view and UI surfaces

- `src/ts/storage/characterVersions.svelte.ts`: holds an in-tab reactive map of loaded `characterVersions` records,
  fetches on demand with `readRefs` (deduplicated per `versionId`), invalidates on live-update feed events for
  `characterVersions` and on epoch changes, and exposes `effectiveCharacter(chatRef?)` (falling back to the head wrapper
  while a snapshot is loading or when unpinned).
- Chat-scoped client readers (`DefaultChatScreen.svelte`, `Chat.svelte`, `BackgroundDom.svelte`, `Suggestion.svelte`,
  `src/ts/process/loreOverrides.ts`, `src/ts/process/lorebook.svelte.ts`, `src/ts/process/modules.ts`,
  `src/ts/process/command.ts`, `src/ts/process/tts.ts`, `src/ts/process/templates/chatTemplate.ts`, and TXT/HTML chat
  exports in `src/ts/characters.ts`) use `effectiveCharacter` for the target/open chat so greetings, CBS macros,
  backgrounds, emotions, assets, and lore override checks match the server job.
- UI entrypoints:
  1. **Catalog & Editor Merge trigger**: `"다른 캐릭터에 새 버전으로 병합..."` in
     `src/lib/Others/CharacterContextMenu.svelte` and `src/lib/SideBars/CharConfig.svelte`, opening
     `src/lib/Others/CharacterVersionMergeDialog.svelte` (target character search/picker, label input defaulted from
     `target.characterVersion` or `"v1"`, choice between `"기존 채팅을 이전 버전으로 고정 (권장)"` and
     `"기존 채팅도 새 버전으로 일괄 전환"`, and orphan-override confirmation when needed).
  2. **Per-chat version binding**: `src/lib/SideBars/ChatBindingPanel.svelte` renders a `"캐릭터 버전"` row whenever the
     owner character has `versions.length > 0`, showing `"최신 버전"` or the pinned snapshot label (or `삭제됨` in red
     when missing), and opens a version-switch modal/picker that reconciles `fmIndex` and warns before pruning any
     incompatible `loreOverrides`.
  3. **Version History in `CharConfig.svelte`**: Shows a banner when the open chat is pinned to an older snapshot, and
     lists stored snapshots (with pinned-chat counts) offering `"별도 캐릭터로 복제"`, `"대표 버전으로 되돌리기"`, and
     `"삭제"`.

### D8. Backups, exports, and asset retention

- Card exports (`.png`, `.charx`, `.json`) and RisuAI-compatible upstream `.bin` exports emit the head character and
  strip `versions` and `characterVersionId`.
- Native snapshots and v2 backup archives retain `characterVersions` and `Chat.characterVersionId`.
  `collectAssetReferences` (`server/src/data/upstream/assetReferences.ts`), `selectPartialBackupAssets`
  (`shared/backups.ts`), and `server/src/data/exportScrub/worker.ts` include `RESOURCE_KIND.characterVersions` so full
  and partial native archives keep every asset referenced by historical snapshots (filenames with spaces/punctuation
  included). `server/src/data/assetLifecycle.ts` already walks all live and snapshot `resources` JSON rows.

## Limitations

- Historical snapshots are read-only; editing an older version requires cloning it out as a standalone character (and
  optionally merging it back as a newer version). Decision: owner, 2026-12-08.
- Upstream RisuAI `.bin` export drops historical `characterVersions` snapshots and `Chat.characterVersionId` pins; chats
  exported to upstream carry the head character definition. Decision: owner, 2026-12-08.
- Earlier `chat-history.sqlite` captures recorded under `sourceChaId` before a merge remain under `sourceChaId`'s
  lineage in Settings › Storage; copied chats on `targetChaId` start fresh lineages on the next history pass.

## Rules For Every Slice

- Read `STRUCTURE.md` Repository-Wide Invariants and the owning guide sections before editing.
- Keep `characterVersions` out of initial boot payloads and whole-kind display scope loads.
- Preserve persisted spellings and exhaustive metadata tables (`BOOT_CACHE_ELIGIBILITY`, `CHECKPOINT_CHAT_FIELDS`,
  `SETTINGS_COPY_CHAT_FIELDS`, `METATRON_CHARACTER_FIELDS`, `METATRON_CHAT_FIELDS`, `DISPLAY_KIND_CLASSIFICATION`).
- Run `pnpm check:changed` (or `pnpm check`) and focused tests while iterating, then bare `pnpm --silent test:agent`
  and `pnpm check:tests` (when adding test files) before finishing a slice (`STRUCTURE.md` V1–V9).

## Slices

### 1. Shared snapshot schema, `characterVersions` resource kind, chat metadata, and backup/asset wiring (_medium_)

- `shared/database.ts`, `shared/characterVersions.ts`: `CharacterVersionMeta`, `CharacterCardSnapshot`,
  `CARD_SNAPSHOT_FIELDS`, `extractCardSnapshot`, `overlayCharacterVersion`, `character.versions`, and
  `Chat.characterVersionId` (D1–D3).
- `shared/resources.ts`, `server/src/data/kinds.ts`, `server/src/data/normalize/characterVersions.ts`,
  `server/src/data/normalize/characters.ts`: register `RESOURCE_KIND.characterVersions`, `BOOT_CACHE_ELIGIBILITY`, and
  idempotent normalization for snapshots and `character.versions` (D1).
- `shared/chats.ts`, `server/src/data/chats.ts`, `server/src/data/chatStore.ts`, `shared/chatCheckpoints.ts`,
  `server/src/data/checkpointService.ts`, `src/ts/storage/chatSettingsCopy.ts`: add `characterVersionId` to `ChatMeta`,
  `ChatSummary`, `CHAT_SUMMARY_FORMAT` (5), `SUMMARY_PROJECTION_VERSION` (5), `CHECKPOINT_CHAT_FIELDS` (`"capture"` with
  missing-version clear on load), and `SETTINGS_COPY_CHAT_FIELDS` (`"copy"`) (D2).
- `server/src/data/resourceStore.ts`: cascade deletion and tombstones of owned `characterVersions` across all three
  character deletion paths (D5).
- `server/src/data/upstream/exportDatabase.ts`, `server/src/data/upstream/assetReferences.ts`, `shared/backups.ts`,
  `server/src/data/exportScrub/worker.ts`: strip `versions` and `characterVersionId` on upstream export; retain snapshot
  assets in full and partial native v2 exports (D8).
- Tests: unit tests for `extractCardSnapshot` / `overlayCharacterVersion` (local user settings preserved, card fields
  replaced), normalizer idempotence, summary projection rebuild, checkpoint capture/load with live and deleted version
  IDs, character permanent-delete cascade, upstream export stripping, and native backup scrub asset retention.

### 2. Server version lifecycle routes: atomic merge, promote to head, and delete (_hard_)

Depends on 1.

- `server/src/routes/characterVersions.ts` and store transaction helpers, wired in `server/src/app.ts`:
  `POST /api/character-versions/merge`, `POST /api/character-versions/activate`, and
  `POST /api/character-versions/delete` (D4, D5).
- Implement epoch, maintenance, revision, group, `characterHeld`, chat-lock, and memory-rebuild fences; orphaned
  `loreOverrides` precheck and optional pruning; `fmIndex` text-match remapping; meaningful-chat detection and atomic
  chat + Structured Memory (`memory_*` and `memory_chapters`) copy from `sourceChaId` to `targetChaId` with
  `saying` rewrite; `sourceChaId` move to Character Trash; feed event publication after commit.
- Tests (`server/src/tests/characterVersions.test.ts`): merge under `"pinPrevious"` and `"followLatest"`; orphaned lore
  override `409` refusal and `pruneOrphanedLoreOverrides: true` cleanup; empty default `"Chat 1"` skipped while chatted
  and memory-bearing chats copy over with chapters/pages/events/threads intact; `sourceChaId` lands in Character Trash
  and restores whole; generation/rebuild lock `409` refusals; stale revision and `412` epoch refusals; `activate`
  archives current head and swaps snapshot in; `delete` refuses `versionInUse` across active and trashed chats and
  succeeds once unreferenced.

### 3. Server runtime overlay across generation, display transforms, OOC, memory, and history restore (_medium_)

Depends on 1.

- Shared server helper `resolveEffectiveCharacter` (`server/src/jobs/` or `server/src/data/`): resolves head vs pinned
  `characterVersions` record and reports `characterVersionGone` when dangling (D6).
- `server/src/jobs/generationJobs.ts` and `server/src/routes/ooc.ts`: check `characterVersionGone` and run
  `readOrphanedOverrideEntries` against the effective character's `globalLore`.
- `server/src/jobs/jobScope.ts`, `server/src/lua/bindings.ts`, `server/src/mcp/internal.ts`: overlay effective character
  in `loadJobScope` and `refreshCharacter`; refuse Lua/MCP character-level writes on pinned historical chats while
  allowing chat-local writes.
- `server/src/prompt/displayKinds.ts` and `server/src/prompt/displayScope.ts`: on-demand `readRefs` of
  `chat.characterVersionId` and version-scoped `ownerIdentity` / `scopedMemoKey` cache keys.
- `server/src/routes/structuredMemory.ts`, `server/src/prompt/memory/memoryTasks.ts`,
  `server/src/prompt/memory/structured/recordJob.ts`, `server/src/prompt/runner.ts`, and
  `server/src/data/chatHistoryCapture.ts`: resolve `greetingText` from the effective character while keeping owner-level
  Structured Memory settings; drop unknown `characterVersionId` on history capture restore.
- Tests: pinned chat prompt assembly uses v1 prompt/lore/triggers/greetings after head updates to v2; unpinned chat uses
  v2; v1 `loreOverrides` pass admission on a v1-pinned chat even after v2 deletes that lore entry; dangling
  `characterVersionId` returns `409 characterVersionGone`; display transform cache separates v1 and v2 renders; history
  capture restore drops missing version IDs.

### 4. Client version store, effective character view, standalone extraction, and chat readers (_hard_)

Depends on 2, 3.

- `src/ts/storage/characterVersions.svelte.ts`: on-demand `readRefs` loader and cache for `characterVersions`, feed and
  epoch invalidation, `effectiveCharacter(chatRef?)`, client calls for `merge`, `activate`, `delete`, and
  `extractVersionAsCharacter` (cloning a snapshot into a new standalone character via `addCharacter`) (D5, D7).
- `src/ts/storage/chatStore.svelte.ts` (`SUMMARY_FIELD_TYPES.characterVersionId`), `src/ts/characters.ts`
  (`importChatEnvelope`, `importChat`, TXT/HTML `exportChat`), and `src/ts/plugins/apiV3/v3.svelte.ts`
  (`pluginPreservedChatKeys`) (D2, D7).
- Wire `effectiveCharacter` through chat-scoped client consumers: `src/ts/process/loreOverrides.ts`,
  `src/ts/process/lorebook.svelte.ts`, `src/ts/process/modules.ts`, `src/ts/process/command.ts`,
  `src/ts/process/tts.ts`, `src/ts/process/templates/chatTemplate.ts`, `src/lib/ChatScreens/DefaultChatScreen.svelte`,
  `src/lib/ChatScreens/Chat.svelte`, `src/lib/ChatScreens/BackgroundDom.svelte`, and
  `src/lib/ChatScreens/Suggestion.svelte`.
- Tests: lazy snapshot load and reactive update when `characterVersionId` changes; feed invalidation; client
  `refuseOrphanedOverrides` checks pinned snapshot lore; `extractVersionAsCharacter` creates an independent editable/
  exportable character without mutating the source; chat import drops unknown `characterVersionId`; plugin chat writes
  preserve `characterVersionId`.

### 5. UI: Merge dialog, Chat Binding version switcher, and `CharConfig` version manager (_medium_)

Depends on 4.

- `src/lib/Others/CharacterContextMenu.svelte` and `src/lib/SideBars/CharConfig.svelte`: entry action opening
  `src/lib/Others/CharacterVersionMergeDialog.svelte` (target character search/selection, version label, `"이전 버전으로
고정 (권장)"` vs `"새 버전으로 일괄 전환"`, and orphan-override resolution) (D4, D7).
- `src/lib/SideBars/ChatBindingPanel.svelte`: `"캐릭터 버전"` row (shown only when `owner.versions?.length > 0`),
  displaying `"최신 버전"`, the pinned snapshot label, or `삭제됨`, with a switcher dialog that remaps `fmIndex` and
  handles `loreOverrides` conflicts before updating `characterVersionId` (D7).
- `src/lib/SideBars/CharConfig.svelte`: read-only notice banner when viewing `CharConfig` while the active chat is
  pinned to a historical snapshot, plus a Version History section with `"별도 캐릭터로 복제"`, `"대표 버전으로
되돌리기"`, and `"삭제"` (disabled with chat count when in use) (D5, D7).
- `src/lang/en.ts` and `src/lang/ko.ts`: localization strings for merge, binding row, notices, and errors.
- Tests: component tests for `CharacterContextMenu`, `CharacterVersionMergeDialog`, `ChatBindingPanel` (hidden when no
  versions, visible and switchable when versions exist, missing-version state), and `CharConfig` version actions.

### 6. Architecture guides, ownership, and close-out (_small_)

Depends on 5.

- Update `docs/structure/ownership.json` for new files (`shared/characterVersions.ts`,
  `server/src/data/normalize/characterVersions.ts`, `server/src/routes/characterVersions.ts`,
  `src/ts/storage/characterVersions.svelte.ts`, `src/lib/Others/CharacterVersionMergeDialog.svelte`) and document
  shipped contracts and Limitations in [characters and modules](../structure/characters-modules.md),
  [chat metadata](../structure/chat-metadata.md), [server resources](../structure/server-resources.md),
  [server generation](../structure/server-generation.md), [display transforms](../structure/cbs-rendering/transforms.md),
  [backups and Realm](../structure/backup-sync-hub.md), and [UI and theming](../structure/ui-theming.md).
- Run Prettier, `pnpm docs:ledger`, and `pnpm check:docs`; once all slices land, archive the plan in
  `docs/archived-plan/README.md`, reset `docs/plan/README.md`, and record unrun manual checks in
  `docs/backlog/manual-checks.md`.

## Manual Checks

- Import v1 of a card, chat for several turns with Structured Memory and a chat lore override enabled, then import v2
  (where a greeting changed and an overridden lore entry was removed) and merge v2 into v1 choosing `"이전 버전으로
고정"`: verify the existing chat continues on v1 with its greeting, lore override, and memory intact, while a newly
  created chat uses v2, and v2's original temporary character appears in Character Trash and restores cleanly.
- Switch the v1-pinned chat to `"최신 버전"` in the Chat Binding panel: verify the orphan lore override prompt appears,
  switching updates the chat screen (greeting/background/assets) immediately, and sending succeeds.
- In `CharConfig` › Version History, click `"별도 캐릭터로 복제"` on the v1 snapshot: verify a standalone character is
  created in the catalog, edits in `CharConfig` without affecting the v1-pinned chat, and exports cleanly as `.charx` /
  `.png`.
- Two open tabs on the same character: merge v2 into v1 in tab A; verify tab B receives the updated head character,
  trashed source character, copied chats, and pinned chat summaries live without reload.
