# Character Versions and Per-Chat Version Pinning Plan

Status: drafted 2026-12-08 at `d6cba45e5` from the owner's answers of 2026-12-08 (B-flow merge of imported characters,
merge-time choice for existing chats, read-only historical snapshots with standalone character extraction, head-only
card/upstream export, and full native backup retention). Audited before its run on 2026-12-08
([report](../reports/audits/plan-runner/character-versions-2026-12-08.md)); narrowed by that audit for the owner to
confirm: a merge copies no chat and leaves the source character in the catalog, a duplicate of a versioned character
leaves out its pinned chats, TTS mode and VITS model are head-local, read-only is a product promise, and partial
archives keep head-category snapshot assets only. Landed: 1 (`e5ac90003`), 2 (`88de312b1`), 3 (`70e25a4fe`), 4 (`df0954fe1`), 5 (`1d498d53e`), 6 (`d8e418489`).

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

- The card importers (`importCharacterCardSpec` and the off-spec converter in `src/ts/characterCards.ts`) mint a fresh
  `chaId` UUID and an initial `"Chat 1"`, so an updated card lands as an unrelated character. `prepareNewCharacter`
  (`src/ts/storage/characterStore.svelte.ts`) only fills an id and a default chat when the record lacks them, and can
  move `postHistoryInstructions` into that chat's note.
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
  existing catalog views, card exports, and plugins work unchanged, keeps the head-local fields (`chaId`, `type`,
  `chatFolders`, `trashTime`, `imported`, `lastInteraction`, the legacy `notes`, TTS settings `ttsMode` / `ttsSpeech` /
  `ttsReadOnlyQuoted` / `oaiVoice` / `oaiTTSConfig` / `voicevoxConfig` / `naittsConfig` / `gptSoVitsConfig` /
  `fishSpeechConfig` / `hfTTS` and the VITS model `vits`, `supaMemory` / `supaMemoryOnCount`,
  `structuredMemoryLanguage`, `structuredMemoryInstructions`, `customNotificationMessage`), and holds an ordered
  metadata list `versions?: CharacterVersionMeta[]`
  (`{ id: string, label: string, characterVersion: string, createdAt: number }`). The client facades `chats`,
  `chatPage`, and `reloadKeys` are never persisted and never enter a snapshot. Head-local is not version-independent:
  a pinned chat still uses the head's TTS, Structured Memory, and notification settings, and the live contents of the
  modules its snapshot's `modules` names. `structuredMemoryInstructions` travels with card import and export today;
  keeping it head-local is a deliberate exception, not a card-format fact.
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
  `backgroundCSS`, `bias`, `utilityBot`, `removedQuotes`, `escapeOutput`, `doNotChangeSeperateModels`,
  `lowLevelAccess`, `modules`, `moduleNamespace`, `customModuleToggle`, `prebuiltAssetCommand`, `prebuiltAssetStyle`,
  `prebuiltAssetExclude`, `tags`, `creator`, `characterVersion`, `additionalData`, `extentions`, `license`, `private`,
  `source`, `creation_date`, `modification_date`. Never holds a head-local field (above), `versions`, or a client
  facade.
- **Boot and cache policy**: both boot request paths (`src/ts/storage/bootCache.ts` and the fallback in
  `src/ts/bootstrap.ts`) build their kind list from `Object.values(RESOURCE_KIND)` today, and the server answers the
  kinds it is asked for. A shared boot-kind list in `shared/resources.ts` that leaves out `characterVersions` replaces
  both, so snapshots are read on demand via `POST /api/resources/read` (`readRefs`) only when a pinned chat is viewed,
  switched, or extracted. `BOOT_CACHE_ELIGIBILITY.characterVersions` is `"eligible"` because the table is exhaustive;
  with the kind left out of boot the value has no effect.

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
  `shared/characterVersions.ts` returns a shallow copy of `base` in which every `CARD_SNAPSHOT_FIELDS` field is taken
  from `snapshot`, absence included: a field the snapshot lacks is deleted from the copy, so an optional field a newer
  head added never shows through on an older pinned chat. Every other field (`chaId`, `type`, `chatFolders`,
  `trashTime`, `versions`, and the head-local settings of D1, TTS mode and VITS model included) stays `base`'s. The
  merge and activation routes install a card as the head with the same field-domain replacement.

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
  2. Replace `target`'s `CARD_SNAPSHOT_FIELDS` with `source`'s card snapshot (field-domain replacement as in D3,
     absence included), preserving `target`'s head-local fields and appending `{ id: versionId, label: snapshotLabel, characterVersion: target.characterVersion || "", createdAt }`
     to `target.versions`.
  3. Update `targetChaId`'s existing chats:
     - `"pinPrevious"`: every chat of `targetChaId` (active and trashed) without `characterVersionId` gets
       `characterVersionId = versionId` through `writeChatMeta`.
     - `"followLatest"`: unpinned chats stay unpinned and their `fmIndex` goes through the greeting transition below,
       whether or not pruning is on; if `pruneOrphanedLoreOverrides` is true, remove orphaned entries from
       `loreOverrides`.
  4. Copy no chat and write nothing to `sourceChaId`. Only its head card is merged; it stays in the catalog with its
     chats, checkpoints, memory, and its own snapshots (if any). After a successful merge the dialog offers the existing
     Character Trash action for it (the same route and confirmation as the catalog's), which the user may decline.
  5. Record all resource and chat mutations in `changes` and publish to connected tabs after commit.
- Greeting transition (a shared helper in `shared/characterVersions.ts`, used by merge `"followLatest"`, activation,
  and the Chat Binding switch): a chat moving from card X to card Y keeps the greeting whose exact text it showed under
  X. Its new `fmIndex` is the index of that text among Y's greetings (`-1` for `firstMessage`, `0..n-1` for
  `alternateGreetings`, first match); when Y has no greeting with that text, `fmIndex` stays as stored and reads through
  `greetingIndex`. `group_only_greetings` is not read by `greetingText` and is not remapped.

### D5. Snapshot lifecycle: read-only archive, standalone clone, promote to head, delete, cascade

- **Read-only historical snapshots**: `CharConfig.svelte` always edits the head `characters` record. Read-only is the
  product's promise: no UI and no lifecycle route edits a snapshot in place. The generic resource routes stay as they
  are for every kind (an authenticated request can still PUT or DELETE a record by hand); a snapshot removed that way
  reads as missing (`characterVersionGone`, `삭제됨` in the binding row), and the chat can be switched to another
  version.
- **Clone as standalone character**: Client helper `extractVersionAsCharacter(chaId, versionId)` reads the
  `characterVersions` record via `readRefs`, builds a new character from `snapshot.card` (`chaId = v4()`,
  `name = "${card.name} (${snapshot.label})"`, `imported: true`, fresh `"Chat 1"`), adds it via `addCharacter` +
  `waitForResourceFlush`, and selects it. Users can then edit it in `CharConfig` or export it as PNG/CharX/JSON with no
  extra export branches.
- **Promote snapshot to head (`POST /api/character-versions/activate`)**: Fenced on epoch, maintenance, exact character
  revision, and generation locks; snapshots the current head first (so the displaced head is not lost), overlays the
  chosen snapshot's `card` onto the character head (field-domain replacement, D3), and optionally pins currently
  unpinned chats to the newly archived head snapshot per request flag (`pinUnpinnedChats?: boolean`). When it does not
  pin them, the unpinned chats move to the promoted card under the merge's `"followLatest"` rules: the greeting
  transition, and the `chatLoreOverrideOrphaned` refusal unless `pruneOrphanedLoreOverrides: true`. Chats already
  pinned to the promoted snapshot stay pinned to it; the snapshot is kept and still counts for `versionInUse`.
- **Delete snapshot (`POST /api/character-versions/delete`)**: Fenced on epoch, maintenance, and character revision;
  refuses with `409 { error: "versionInUse", chatCount }` if any active or trashed chat of `characterId` references
  `versionId`. Otherwise removes `versionId` from `character.versions` and deletes `characterVersions/{versionId}` in
  one transaction.
- **Duplicate**: `duplicateCharacter` (`src/ts/characters.ts`) copies the head without `versions` and copies only the
  chats with no `characterVersionId`; chats pinned to a snapshot are left out, and a notice after duplication says how
  many (when every chat was pinned, the duplicate gets the fresh default chat `prepareNewCharacter` supplies). Each
  snapshot can still be cloned out with `extractVersionAsCharacter`.
- **Character deletion cascade**: All three character deletion paths in `server/src/data/resourceStore.ts`
  (`applyChanges`, `delete`, `changeCharacterTrash("delete")`) delete owned `characterVersions` rows and record their
  resource tombstones alongside `recordCharacterCascade`.

### D6. Server runtime resolution (generation, display transforms, OOC, memory)

- Shared server helper `resolveEffectiveCharacter(store, kinds, characterId, chat)`:
  - When `chat?.characterVersionId` is unset, returns the stored `characters/{characterId}` record.
  - When `chat.characterVersionId` is set, verifies membership in `owner.versions`, reads
    `characterVersions/{chat.characterVersionId}`, and checks that its `characterId` is `owner.chaId`; if any of these
    fails, returns a `{ missingVersionId }` status that generation
    admission (`generationJobs.ts`) and `loadJobScope` (`jobScope.ts`) refuse with
    `409 { error: "characterVersionGone", versionId }`.
  - Overlays `snapshot.card` onto `owner` via `overlayCharacterVersion`.
- Consumers:
  - `server/src/jobs/generationJobs.ts` admission and `server/src/routes/ooc.ts` check `readOrphanedOverrideEntries`
    against the effective character's `globalLore`.
  - `server/src/jobs/jobScope.ts` `loadJobScope` and `refreshCharacter` apply the overlay to `owner`;
    `refreshCharacter`'s early return compares the chat's pin and the snapshot's revision as well as the head revision.
    When a chat is pinned to a historical `characterVersionId`, character writes to card fields are refused: Lua and
    native trigger effects converge on `patchCharacter` (`server/src/lua/bindings.ts`), so one field-aware guard there
    covers both, and internal MCP (`server/src/mcp/internal.ts`) has its own patch writer and its own guard (chat-local
    `localLore` and `scriptstate` writes remain allowed). Internal MCP's getters for `scope.characterId` read the
    effective character; its catalog-wide reads stay head-based.
  - `server/src/prompt/displayKinds.ts` and `server/src/prompt/displayScope.ts`: `characterVersions` stays out of
    whole-kind `configurationKinds`; `displayScope.load` reads only `chat.characterVersionId` via `readRefs` and mixes
    `[chat.characterVersionId ?? null, versionRevision ?? null]` into `ownerIdentity` and `scopedMemoKey` so display
    transform caches isolate versions accurately. The fast cache probe in `server/src/prompt/transform.ts` resolves
    owner identities the same way.
  - `server/src/routes/structuredMemory.ts`, `server/src/prompt/memory/memoryTasks.ts`,
    `server/src/prompt/memory/structured/recordJob.ts`, `server/src/prompt/runner.ts`,
    `server/src/prompt/memory/structured/writer.ts` (`commitWindow`'s greeting check against
    `server/src/prompt/memory/structured/window.ts`), and the cost and window planning in
    `server/src/prompt/memory/structured/rebuild.ts` resolve `greetingText` from the effective character while reading
    `structuredMemoryLanguage` / `structuredMemoryInstructions` from `owner`.
  - Chat-scoped auxiliary requests (`server/src/llm/requests.ts` through `server/src/llm/settings.ts`) take the
    character name from the effective character. Where a `JobScope` already supplies the character, consumers use it
    instead of a new projection.

### D7. Client effective view and UI surfaces

- `src/ts/storage/characterVersions.svelte.ts`: holds an in-tab reactive map of loaded `characterVersions` records,
  fetches on demand with `readRefs` (deduplicated per `versionId`), invalidates on live-update feed events for
  `characterVersions` and on epoch changes, and exposes `effectiveCharacter(chatRef?)` (falling back to the head wrapper
  while a snapshot is loading or when unpinned).
- Chat-scoped client readers (`DefaultChatScreen.svelte`, `Chat.svelte`, `ChatBody.svelte`, `ChatScreen.svelte`,
  `BackgroundDom.svelte`, `Suggestion.svelte`, `LoreOverrideList.svelte`, `LoreBookData.svelte`,
  `src/ts/process/loreOverrides.ts`, `src/ts/process/lorebook.svelte.ts`, `src/ts/process/modules.ts`,
  `src/ts/process/command.ts`, `src/ts/process/templates/chatTemplate.ts`, `src/ts/parser/chatVar.svelte.ts`
  (`getChatVar` / `getChatVarOf` default variables), `src/ts/parser/parser.svelte.ts` (source icons and the CBS host's
  character), `src/ts/translator/translator.ts` (translator note and regex character), the image callbacks and
  output-listener character copies in `src/ts/network/jobChannel.ts`, the tab MCP host
  `src/ts/process/mcp/risuaccess/host.ts`, and TXT/HTML chat exports in `src/ts/characters.ts`) use
  `effectiveCharacter` for the target/open chat so greetings, CBS macros, backgrounds, emotions, assets, translation,
  and lore override checks match the server job. On a pinned chat the tab MCP host refuses writes to card fields like
  the server's. `src/ts/process/tts.ts` reads only head-local fields and stays on the head.
- The head fallback while a snapshot loads is for display only. Actions that act on the result (TXT/HTML export,
  `refuseOrphanedOverrides`, translation, image callbacks, a write) await the resolved effective character. The one
  exception is a chat whose pinned snapshot is missing: switching it to the head or another version needs no old card,
  so the greeting transition keeps the stored `fmIndex` and the orphan check runs against the target card alone.
  Catalog, editor, and plugin character APIs stay head-based.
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
  `collectAssetReferences` (`server/src/data/upstream/assetReferences.ts`, mapping a snapshot's nested `card`),
  `selectPartialBackupAssets` (`shared/backups.ts`), and `server/src/data/exportScrub/worker.ts` include
  `RESOURCE_KIND.characterVersions`: full native archives keep every asset referenced by historical snapshots
  (filenames with spaces/punctuation included), and partial archives select snapshot assets by the same categories they
  select for head characters (today the profile image). `server/src/data/assetLifecycle.ts` already walks all live and
  snapshot `resources` JSON rows.

## Limitations

- Historical snapshots are read-only; editing an older version requires cloning it out as a standalone character (and
  optionally merging it back as a newer version). Decision: owner, 2026-12-08.
- Upstream RisuAI `.bin` export drops historical `characterVersions` snapshots and `Chat.characterVersionId` pins; chats
  exported to upstream carry the head character definition. Decision: owner, 2026-12-08.
- A merge copies no chat from `sourceChaId` and leaves it in the catalog as a separate character with its chats; the
  user moves it to Character Trash (the dialog offers it) or keeps it.
- TTS mode, voice settings, and the VITS model `vits` are head-local: a pinned chat speaks with the head's voice, a
  merge does not install the source card's VITS model into the target, historical snapshots do not keep a VITS model,
  and a snapshot cloned out with `extractVersionAsCharacter` has none to export.
- On a chat pinned to a historical snapshot, trigger, Lua, and MCP writes to card fields are refused (chat-local
  `localLore` and `scriptstate` writes stay allowed), so a historical script that edits its own card behaves
  differently once pinned.
- Duplicating a character that has versions copies its head and its unpinned chats only (D5).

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
  `CARD_SNAPSHOT_FIELDS`, `extractCardSnapshot`, `overlayCharacterVersion` (field-domain replacement), the greeting
  transition helper, the lifecycle routes' request, answer, and refusal types, `character.versions`, and
  `Chat.characterVersionId` (D1–D4).
- `shared/resources.ts`, `src/ts/storage/bootCache.ts`, `src/ts/bootstrap.ts`: the shared boot-kind list without
  `characterVersions`, used by both boot request paths; `util/playwright/checkBootCache.mjs` and
  `util/playwright/measureBoot.mjs` enumerate kinds for their boot comparisons and follow the same list (D1).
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
  replaced, an optional field a newer head added absent on the overlay), the greeting transition (main and alternate
  moves, no match), boot requests leaving out `characterVersions`, the exact kind list in
  `server/src/tests/kinds.test.ts` and the classification table in `server/src/tests/chatCheckpoints.test.ts`,
  normalizer idempotence, summary projection rebuild, checkpoint capture/load with live and deleted version
  IDs, character permanent-delete cascade, upstream export stripping, and native backup scrub asset retention.

### 2. Server version lifecycle routes: atomic merge, promote to head, and delete (_hard_)

Depends on 1.

- `server/src/routes/characterVersions.ts` and its store transaction helpers in `server/src/data/resourceStore.ts`
  and `server/src/data/chatStore.ts` (public `applyChanges` and `changeCharacterTrash` cannot nest inside
  `store.transaction`), wired in `server/src/app.ts`:
  `POST /api/character-versions/merge`, `POST /api/character-versions/activate`, and
  `POST /api/character-versions/delete` (D4, D5).
- Implement epoch, maintenance, revision, group, `characterHeld`, chat-lock, and memory-rebuild fences; orphaned
  `loreOverrides` precheck and optional pruning for merge and activation; the greeting transition; feed event
  publication after commit. The merge writes nothing to the source character.
- Tests (`server/src/tests/characterVersions.test.ts`): merge under `"pinPrevious"` and `"followLatest"`; orphaned lore
  override `409` refusal and `pruneOrphanedLoreOverrides: true` cleanup; a greeting reorder remapped without pruning;
  the source character stays in the catalog unchanged (record, chats, and memory); generation/rebuild lock `409`
  refusals; stale revision and `412` epoch refusals; `activate` archives current head and swaps snapshot in, with and
  without pinning (greeting transition and orphan refusal when not pinning); `delete` refuses `versionInUse` across
  active and trashed chats and succeeds once unreferenced.

### 3. Server runtime overlay across generation, display transforms, OOC, memory, and history restore (_medium_)

Depends on 1.

- Shared server helper `resolveEffectiveCharacter` (`server/src/jobs/effectiveCharacter.ts`): resolves head vs pinned
  `characterVersions` record (membership and ownership) and reports `characterVersionGone` when dangling (D6).
- `server/src/jobs/generationJobs.ts` and `server/src/routes/ooc.ts`: check `characterVersionGone` and run
  `readOrphanedOverrideEntries` against the effective character's `globalLore`.
- `server/src/jobs/jobScope.ts`, `server/src/lua/bindings.ts`, `server/src/mcp/internal.ts`: overlay effective character
  in `loadJobScope` and `refreshCharacter`; refuse Lua/MCP character-level writes on pinned historical chats while
  allowing chat-local writes.
- `server/src/prompt/displayKinds.ts`, `server/src/prompt/displayScope.ts`, and `server/src/prompt/transform.ts`:
  on-demand `readRefs` of `chat.characterVersionId` and version-scoped `ownerIdentity` / `scopedMemoKey` cache keys,
  used by the fast cache probe too.
- `server/src/routes/structuredMemory.ts`, `server/src/prompt/memory/memoryTasks.ts`,
  `server/src/prompt/memory/structured/recordJob.ts`, `server/src/prompt/memory/structured/writer.ts`,
  `server/src/prompt/memory/structured/window.ts`, `server/src/prompt/memory/structured/rebuild.ts`,
  `server/src/prompt/runner.ts`, `server/src/llm/settings.ts`, `server/src/llm/requests.ts`, and
  `server/src/data/chatHistoryCapture.ts`: resolve `greetingText` and the chat-scoped character name from the effective
  character while keeping owner-level Structured Memory settings; drop unknown `characterVersionId` on history capture
  restore (the capture restores under its original character, so membership is checked against that character).
- Tests: pinned chat prompt assembly uses v1 prompt/lore/triggers/greetings after head updates to v2; unpinned chat uses
  v2; v1 `loreOverrides` pass admission on a v1-pinned chat even after v2 deletes that lore entry; dangling
  `characterVersionId` returns `409 characterVersionGone`; a Structured Memory window recorded on a v1-pinned chat
  commits after the head's greeting changed; display transform cache separates v1 and v2 renders; history capture
  restore drops missing version IDs.

### 4. Client version store, effective character view, standalone extraction, and chat readers (_hard_)

Depends on 2, 3.

- `src/ts/storage/characterVersions.svelte.ts`: on-demand `readRefs` loader and cache for `characterVersions`, feed and
  epoch invalidation, `effectiveCharacter(chatRef?)`, client calls for `merge`, `activate`, `delete`, and
  `extractVersionAsCharacter` (cloning a snapshot into a new standalone character via `addCharacter`) (D5, D7).
- `src/ts/storage/chatStore.svelte.ts` (`SUMMARY_FIELD_TYPES.characterVersionId`), `src/ts/characters.ts` (pin
  validation in `addChats`, where every chat import format converges; `importChatEnvelope`, `importChat`, TXT/HTML
  `exportChat`; and `duplicateCharacter` per D5), and `src/ts/plugins/apiV3/v3.svelte.ts` (`pluginPreservedChatKeys`)
  (D2, D5, D7); `src/lang/en.ts` and `src/lang/ko.ts` for the duplicate notice and any error this slice shows.
- Wire `effectiveCharacter` through chat-scoped client consumers: `src/ts/process/loreOverrides.ts`,
  `src/ts/process/lorebook.svelte.ts`, `src/ts/process/modules.ts`, `src/ts/process/command.ts`,
  `src/ts/process/templates/chatTemplate.ts`, `src/ts/parser/chatVar.svelte.ts`, `src/ts/parser/parser.svelte.ts`,
  `src/ts/translator/translator.ts`, `src/ts/network/jobChannel.ts` (with the job's chat identity carried in
  `shared/jobs.ts` where a callback needs it), `src/ts/process/mcp/risuaccess/host.ts`,
  `src/lib/ChatScreens/DefaultChatScreen.svelte`, `src/lib/ChatScreens/Chat.svelte`,
  `src/lib/ChatScreens/ChatBody.svelte`, `src/lib/ChatScreens/ChatScreen.svelte`,
  `src/lib/ChatScreens/BackgroundDom.svelte`, `src/lib/ChatScreens/Suggestion.svelte`,
  `src/lib/SideBars/LoreBook/LoreOverrideList.svelte`, and `src/lib/SideBars/LoreBook/LoreBookData.svelte`.
- Tests: lazy snapshot load and reactive update when `characterVersionId` changes; feed invalidation; client
  `refuseOrphanedOverrides` checks pinned snapshot lore; `extractVersionAsCharacter` creates an independent editable/
  exportable character without mutating the source; chat import drops unknown `characterVersionId`; plugin chat writes
  preserve `characterVersionId`; duplicating a versioned character leaves out its pinned chats and its `versions`;
  pinned chat variables default from the snapshot's `defaultVariables`.

### 5. UI: Merge dialog, Chat Binding version switcher, and `CharConfig` version manager (_medium_)

Depends on 4.

- `src/lib/Others/CharacterContextMenu.svelte` and `src/lib/SideBars/CharConfig.svelte`: entry action opening
  `src/lib/Others/CharacterVersionMergeDialog.svelte` (target character search/selection, version label, `"이전 버전으로
고정 (권장)"` vs `"새 버전으로 일괄 전환"`, and orphan-override resolution) (D4, D7).
- `src/lib/SideBars/ChatBindingPanel.svelte`: `"캐릭터 버전"` row (shown only when `owner.versions?.length > 0`),
  displaying `"최신 버전"`, the pinned snapshot label, or `삭제됨`, with a switcher dialog that remaps `fmIndex` by the
  shared greeting transition and handles `loreOverrides` conflicts before updating `characterVersionId` (D4, D7). The
  merge dialog's success state offers the existing Character Trash action for the source character (D4 step 4).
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
  `src/ts/storage/characterVersions.svelte.ts`, `src/lib/Others/CharacterVersionMergeDialog.svelte`,
  `server/src/jobs/effectiveCharacter.ts`, `server/src/tests/characterVersions.test.ts`) and document
  shipped contracts and Limitations in [characters and modules](../structure/characters-modules.md),
  [chat metadata](../structure/chat-metadata.md), [server resources](../structure/server-resources.md),
  [server generation](../structure/server-generation.md), [display transforms](../structure/cbs-rendering/transforms.md),
  [backups and Realm](../structure/backup-sync-hub.md), and [UI and theming](../structure/ui-theming.md), plus the
  sections each earlier slice changed in resource sync (boot cache), server backups, assets, Structured Memory
  (writer, lifecycle), scripts and triggers, MCP, chat history, chat store, plugin data access, CBS runtime,
  translation, media, and live updates, where not already updated by that slice.
- Run Prettier, `pnpm docs:ledger`, and `pnpm check:docs`; once all slices land, archive the plan in
  `docs/archived-plan/README.md`, reset `docs/plan/README.md`, and record unrun manual checks in
  `docs/backlog/manual-checks.md`.

## Manual Checks

- Import v1 of a card, chat for several turns with Structured Memory and a chat lore override enabled, then import v2
  (where a greeting changed and an overridden lore entry was removed) and merge v2 into v1 choosing `"이전 버전으로
고정"`: verify the existing chat continues on v1 with its greeting, lore override, and memory intact, while a newly
  created chat uses v2, and v2's imported character stays in the catalog until the dialog's Character Trash offer
  moves it there, from where it restores cleanly.
- Switch the v1-pinned chat to `"최신 버전"` in the Chat Binding panel: verify the orphan lore override prompt appears,
  switching updates the chat screen (greeting/background/assets) immediately, and sending succeeds.
- In `CharConfig` › Version History, click `"별도 캐릭터로 복제"` on the v1 snapshot: verify a standalone character is
  created in the catalog, edits in `CharConfig` without affecting the v1-pinned chat, and exports cleanly as `.charx` /
  `.png`.
- Two open tabs on the same character: merge v2 into v1 in tab A; verify tab B receives the updated head character,
  and pinned chat summaries live without reload, while the source character stays visible.
