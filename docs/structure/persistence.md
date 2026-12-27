# Persistence: Database, Records, Mutation Stores

## Scope

- Owns `Database` fields, settings views, wrappers, character and collection mutations, selection, browser import and
  device storage.
- See [chat fields](chat-metadata.md), [writes](chat-store.md), [checkpoints](chat-checkpoints.md),
  [recovery](draft-recovery.md), [sync](resource-sync.md), [feed](live-updates.md) and
  [server records](server-resources.md).
- See [assets](assets.md#asset-client), [imports](characters-modules.md#import-transports),
  [backup UI and conversion](backup-sync-hub.md) and [server backups](server-backups.md).

## Files

### Shared shapes

Keep [STRUCTURE T2](../../STRUCTURE.md#repository-wide-invariants) for shared code. See [lore](chat-pipeline.md#lore)
and [prompt templates](chat-pipeline.md#prompt-and-templates) for execution.

- `shared/sections.ts` partitions `Database` with `SECTION_FIELDS`, `COLLECTION_FIELDS`, `COLLECTION_SELECTION_FIELDS`,
  `ITEM_RECORD_FIELDS`, `FORWARDED_ROOT_KEYS` and `DROPPED_FIELDS`. See [Resources](#resources).
- `shared/resources.ts` and `shared/chats.ts`: resource and chat wire types and revision helpers.
- `shared/presets.ts`, `shared/characters.ts`, `shared/modules.ts`, `shared/personas.ts`, `shared/translatorPresets.ts`
  and `shared/togglePresets.ts` define record schemas and normalizers. See also `shared/settings.ts`, `shared/prompt.ts`
  and `shared/llm.ts` ([models](llm-requests.md)) for field types.
- `shared/recordPatch.ts`, `shared/mutationValidation.ts`: patch validation/application and mutation errors.
- `shared/onboarding.ts` (`normalizeOnboarding`, `normalizeCharacterOnboardingRecord`) owns
  [character onboarding](ui-theming.md#dialogs-popovers-and-portals) defaults, duplicate-ID validation, and binding
  attribute names; `onboarding` sits in `CHARACTER_SHAPE_FIELDS` and `CARD_SNAPSHOT_FIELDS`.
- `shared/ooc.ts` validates [stored OOC data](ooc-session.md#shared-records). `shared/inputHooks.ts` owns the schema and
  defaults for [input hooks](chat-pipeline.md).
- `shared/itemFolders.ts` defines `ItemFolder`, `normalizeItemFolders` and membership readers for the five folder
  collections. Their [display and membership rules](characters-modules.md#state) apply even after concurrent moves.
- `shared/chatCheckpoints.ts`, `shared/jobs.ts`, `shared/chatLoadPages.ts`, `shared/ids.ts`: checkpoint, job, chat
  load-count and id helpers. `shared/chatBinding.ts` belongs to [chat metadata](chat-metadata.md#files).
- [Storage and plugin routes](self-host-server.md#routes) use `shared/dataHealth.ts` (`DATA_HEALTH_REPAIR_ACTIONS`,
  `DataHealthReport`) and `shared/pluginUninstall.ts` (`PluginUninstallRequest`, `PluginUninstallResult`) on the wire
  only.
- `shared/naiImageOptions.ts` validates Lua `generateImage` options, including NovelAI per-character prompts. Nothing
  stores them. See [Lua callbacks](scripts-triggers.md#lua-callbacks-to-the-tab) and [media](media-aux.md).

Client re-exports live in `src/ts/storage/database.svelte.ts` (also `appVer`, `saveImage`),
`src/ts/storage/mutationValidation.ts` and `src/ts/chatLoadPages.ts`.

### Settings records

- `src/ts/storage/selection.svelte.ts` owns the tab's `selection`. `loadSelection` reads preset and persona ids and the
  global lorebook page from session storage, falling back to local storage. `persistSelection` stages imported ids for
  reload. [URLs](app-shell.md#url-routes) restore the character and open chat. `canSelectCharacter` excludes
  [archived groups](characters-modules.md#archived-groups) and
  [trashed characters](characters-modules.md#character-trash).
- `src/ts/storage/settingsViews.svelte.ts`: record views and lookup/write helpers (`settings`, `activePreset`,
  `activeModelPreset`, `activePersona`, `profileForSlot`, `PresetScope`, `writeModelRoot`). The selected chat's binding
  and fallback rules are in [Chat binding](chat-metadata.md#chat-binding).
- `src/ts/storage/presets.svelte.ts` handles `changeToPreset`, `copyPreset`, `importPreset`, `downloadPreset`,
  `applyPresetTemplate`, `copyModelPreset` and `removeModelPreset`. Templates target the tab's `editedPresetRecord()`.
  Export takes the named preset's context override, else a positive `editedMainProfile.maxContext`, else the default.
- Binary presets (`.risup`, `.risupreset`) have a 17 MiB file limit and a 16 MiB MessagePack limit (`inflatePreset` in
  `src/ts/storage/presetImport.ts`). `downloadPreset` enforces both for `.risup`. JSON imports skip these limits.
  `characterURLImport` removes `#import_preset=` before decoding it.
- `src/ts/storage/llmSecrets.svelte.ts`: masked state per write-only kind and the one credential write queue
  (`setSecret`, `clearSecret`, `deleteEntrySecret`, `setMaskedSecrets`, `mirrorFields`), each op tagged with its kind.
  `secretStatus` applies queued writes over the mask. `auxSecretSet` in `src/ts/storage/auxSecrets.ts` reads it for a
  `secrets` path ([auxiliary credentials](network-jobs.md#auxiliary-credentials)).
- `src/ts/storage/dataHealthClient.ts` sends the tab's epoch with `scanDataHealth` and the scanned epoch with
  `repairDataHealth` from [Storage](settings-i18n.md#pages). A 412 or mismatched reply calls `epochMismatch` in
  `resourceClient.ts`. Neither request has its own deadline. See [storage routes](self-host-server.md#storage-routes).
- `src/ts/storage/snapshots.svelte.ts` builds detached copies for plugins, `buildSettingsReport` and
  `buildBackupInventory`. `src/ts/storage/exportAsDataset.ts` writes `dataset.json`.
- `src/ts/storage/serverAuth.ts` handles `ensureAuth`, `authFetch` and `getNodeServerProxyAuth`. See [Access](#access).

### Mutation modules

Plugins, MCP and imports use these modules and the chat store. Read their headers and `isPlainObject` in
`shared/valueKinds.ts` for validation. Server [RisuAccess](mcp.md#server-job-tools) uses `server/src/mcp/internal.ts`
with shared validation. See [model-root writes](llm-requests.md#compatibility-model-root-writes) for partial writes and
warnings from `writeModelRoot`.

- `src/ts/storage/characterStore.svelte.ts`: characters (`characterList`, `characterSnapshot`, `selectedCharacter`,
  `addCharacter`, `updateCharacter`, `reconcileCharacterFields`, `removeCharacter`, `removeCharacters`,
  `selectCharacter`). `applySyncedCharacter` installs a synced record for resource sync. Patches refuse
  `CHARACTER_FIXED_FIELDS` from `shared/mutationValidation.ts`.
- `src/ts/storage/collectionStore.svelte.ts`: settings and collection writes (`updateSettings`, `addAuthRefresh`,
  `addCredential`, `deleteCredential`, `copyModelProfile`, `deleteModelProfile`, `incrementStatic`). See
  [LLM request invariants](llm-requests.md#invariants) for dangling credential and profile references.
  - `ItemFolderKind` collections use `addItemFolder`, `renameItemFolder`, `removeItemFolder` and `moveItemToFolder`.
    `removeModule`, `removePersona`, `removeModelPreset` and deletes in `botpreset.svelte` and `PluginSettings.svelte`
    call `dropItemFromFolders`. `setModules` and `setPersonas` leave memberships alone. See
    [modules](characters-modules.md#effective-modules) and [personas](characters-modules.md#personas).
  - See `upsertPlugin` for [host options](plugin-sandbox.md#state) kept on replacement and `setPluginArgument` for
    arguments.
- `src/ts/storage/pluginStorageStore.svelte.ts` owns `pluginCustomStorage`, including custom `setDatabase` keys and
  [reserved dictionaries](plugin-storage.md) listed in `shared/pluginStorage.ts`.
- `src/ts/storage/characterVersions.svelte.ts`: the tab's version snapshots and a chat's effective character; see
  [character versions](#character-versions). `shared/characterVersions.ts` holds the field partition
  (`CARD_SNAPSHOT_FIELDS`, `HEAD_LOCAL_CHARACTER_FIELDS`), `overlayCharacterVersion`, and the lifecycle routes' types.

### Record wrappers

Read the `src/ts/storage/records.svelte.ts` header for settings and character wrapper rules.

- Installation and writes: `initializeRecords`, `applyRaw`, `replaceRecord`, `batchRecordWrites`,
  `setRecordWriteListener`, `setCharacterWriteListener`.
- Wrapper identity and list operations: `trackedRecord`, `BY_ID_FIELDS`, `moveRecordListItem`, `replaceRecordList`,
  `DetachedWrapperError`, `DuplicateIdError`, `recordValueIdentity`.
- On character removal, `forgetCharacterNodes` uses `unpinBelow` to release cached targets even when a lazy reader keeps
  a wrapper. The wrapper throws while its id is absent and can follow a same-id re-add. See
  `recordNodePruning.svelte.test.ts` for nested entries and the guards around in-flight mutations.
- Save projections and adoption: `characterFieldStamp`, `itemFieldStamp`, `adoptCharacterValue`, `adoptItemValue`,
  `adoptPluginStorageValue`, `applyRawCharacter`, `patchRawCharacter`.
- Credential routing: `CredentialRefusedError`.

## Flows

### Resources

Kinds (`shared/resources.ts`):

- Singletons, id `main`: `presets` (`botPresets`), `modules`, `plugins`, `pluginStorage` (`pluginCustomStorage`),
  `pluginPermissions` (not in `Database`).
- The server creates and normalizes settings in `server/src/data/normalize/`. Section fields live in `providers`,
  `llmSecrets`, `secrets`, `memoryTranslateMedia` and `ui`. Collections with a saved selection (`translatorPresets`,
  `hypaV3Presets`) hold `{ items, selectedId }`. Toggle presets are a plain list (`normalizeTogglePresets` in
  `server/src/data/normalize/collections.ts`).
- `moduleFolders`, `personaFolders`, `presetFolders`, `modelPresetFolders` and `pluginFolders` are separate resources of
  `ItemFolder` lists, normalized in `server/src/data/normalize/collections.ts`. Members are item ids, except plugin
  names in `pluginFolders`. See the [folder merge rules](resource-sync.md#record-merge).
- A tab that does not know the `inputHooks` kind leaves it alone. It is one conflict unit. See `normalizeInputHooks` in
  `server/src/data/normalize/collections.ts` for missing versus saved lists.
- `providers.requestInterceptions` is a single field and conflict unit. `normalizeRequestInterceptions` in
  `shared/llm/interception.ts` defines admission and defaults. Native backups retain the rules. Settings reports and the
  plugin database projection omit them. See [LLM requests](llm-requests.md).
- `llmSecrets` and `secrets` reads are masked; `WRITE_ONLY_KINDS` in `shared/llmSecrets.ts` lists each kind's credential
  leaves. The `secrets` readable siblings (URLs, models, LoRAs, `freeApi`, `searchEngineId`) stay ordinary fields. The
  named credential metadata lives in `credentials`, and each value is stored by id in `llmSecrets.credentials`
  (`SECRET_ENTRY_MAPS`). See [credential writes](resource-sync.md#credential-writes), `normalizeLlmSecrets` in
  `server/src/data/normalize/llmSecrets.ts`, and the [leaf lists](llm-credentials.md#credentials).
- Read `normalizeUi` in `server/src/data/normalize/ui.ts` for `blockedRealmCreators` and `COMPLETION_WAIT_MAX_SECONDS`.
  The `ui` record also owns [Chat Trash retention](settings-i18n.md#pages), [memo display](settings-i18n.md#state), and
  the [chat history settings](chat-history.md#state), whose numeric defaults and ranges come from `shared/database.ts`.
- `ui.characterFavorites` is a `chaId` list (`normalizeIdList`). A permanent delete in `src/ts/characters.ts` prunes it;
  trash keeps it. `normalizeUi` drops a `sendKeyDesktop` or `sendKeyMobile` outside `SEND_KEY_MODES`.
  `resolveSendKeyMode` in `shared/database.ts` falls back to `sendWithEnter`
  ([interaction settings](settings-i18n.md#pages)).
- The per-record kinds are `characters` (id = `chaId`, without `chats`, `chatPage`, `reloadKeys`),
  [`characterVersions`](#character-versions) (snapshots read by id), and `inlays` ([chat pipeline](chat-pipeline.md)).
- Chats use their own tables and wire ops. See [server chat summaries](server-resources.md#chat-summaries) and
  [Chat Trash](chat-checkpoints.md#chat-trash) for the separate `trashedAt` mark.
- `ChatSummary` in `shared/chats.ts` carries `lastMessageAt` and `lastMessagePreview` of the last message by position.
  The server adds them at read time (`summaryWithHead`). `formatChatMessagePreview` collapses whitespace and cuts at 120
  characters. Follow [chat-store invariants](chat-store.md#invariants) for `CHAT_SUMMARY_FORMAT` and the
  [stored summary projection](server-resources.md#summary-projection) for `SUMMARY_PROJECTION_VERSION`.

### Browser-local import

`src/ts/bootstrap.ts` starts saving and awaits `importBrowserLocalData` in `src/ts/storage/browserLocalImport.ts` before
starting the feed and loading plugins. Read the importer's header and entrypoint for legacy stores, verification before
local deletion, permission revocations, and restore handling.

- While the server holds no character (the Playground's own record does not count), everything stays in the browser
  untouched. A RisuAI backup loaded after the first start replaces everything on the server, the permission grants
  included, so the data moves at the first boot after that load. Of what had moved before, only the
  [inlays](backup-sync-hub.md#upstream-library-import) stay.
- With the IndexedDB driver and a complete listing, skip absent databases. Otherwise probe all legacy stores through
  LocalForage. Opens overlap. Imports and verification run in order.
- Plugin storage and settings bound each flush and verification read separately (`waitForResourceFlush` in
  `src/ts/storage/resourceFlushWait.ts`, `VERIFICATION_READ_DEADLINE_MS` in the importer). A timed-out save continues in
  the background. The local entry stays for the next boot.
- An inlay with metadata but missing media goes through `repairInlayMedia` in `src/ts/process/files/inlays.ts`. Only a
  successful `verifyInlay` permits deleting the browser copy. The importer skips uploads and repairs over the
  [request body limit](self-host-server.md#request-bodies). A failed inlay stays local while later entries proceed,
  unless a restore stops the import.
- A plugin value, the Iris dialogue or the Google credentials that differ from the server's copy stay in this browser.
  `reportKeptEntries` names them once. Later boots skip the legacy keys listed in `risu_legacy_entries_kept`
  (`localStorage`), so a value deleted on the server does not return from here. Credential reads are masked: the engine
  id and the key's hint decide whether the pair is the same.
- `importPermissions` still removes verified legacy `plugin_permissions` entries if `localStorage.setItem` fails
  (`QuotaExceededError`, for example). Leftovers without a completion marker could restore revoked grants. A legacy Yes
  does not replace a No that the server holds.

### Access

- The UI edits settings through the views and characters through `selectedCharacter()`, `characterList()` and wrappers.
  Write chats through `chatStore.svelte.ts` or `chatEdits.ts`.
- For serialization, export, sync or plugin calls use a snapshot builder, `$state.snapshot` or `safeStructuredClone`.
  `buildDatabaseSubset` copies bulk data directly from records to avoid retaining nested wrappers. Full reads filter
  `characterOrder` to surviving ids captured before chat preparation. See [plugin data access](plugin-data-access.md).
- Named credential values never reach a plugin projection. `applyPluginKey` in `src/ts/plugins/apiV3/v3.svelte.ts`
  routes a root `credentials` key to plain `pluginCustomStorage` data. `updateSettings` refuses `llmSecrets` fields and
  any `secrets` credential leaf. Direct view and wrapper writes follow the [credential boundary](#record-wrappers).
- Before reading chats, `exportAsDataset` takes the name, description and lore from each non-group character's head,
  even for pinned chats. `readChatsDetached` flushes pending saves and refuses the read on a relevant discard or
  refusal. Export omits trashed chats. `buildBackupInventory` separately captures asset references, including image
  generation inputs, for [backup reports](backup-sync-hub.md).
- Requests share the first sign-in check (`checkAuth` in `serverAuth.ts`). At [boot](app-shell.md#boot) the password
  prompt waits for mount. `testAuth` learns clock offset from a valid server `Date`. On `incorrect` with skew of at
  least one token lifetime, `runAuthCheck` retries the probe once before prompting. The tab keeps the checked key and
  exported public key, signing each request afresh. A caller's signal ends only its own wait (`abortable`). See
  `authFetch` for the pre-dispatch check.
- `authCheckStep` applies `AUTH_CHECK_STEP_DEADLINE_MS` to key acquisition plus signing and to each auth fetch plus body
  read. Prompts and alerts are unbounded. An expired step releases the check and cannot install a late result. See
  `getKeyPair` for how a replacement joins a write in progress. On HTTP 400 plain-text `"already set"` from
  `/api/set_password`, `runAuthCheck` falls back to prompting for the existing password without alerting. `createAuth`
  checks `globalThis.crypto?.subtle` first and throws secure-context guidance mentioning HTTPS and `http://localhost`.

### Backend

- `server/src/routes/resources.ts` serves records and chats. `server/src/routes/storage.ts` serves asset files.
- Only [upstream archive import](backup-sync-hub.md#upstream-library-import) resolves cold payloads
  (`server/src/data/upstream/importCharacters.ts`). Live records treat a leftover `coldstorage` field or cold-chat
  marker as data.

### Character order repair

`src/ts/storage/characterOrder.ts` owns local `checkCharOrder` and full-inventory `checkCharOrderAtBoot`. A conflict
reload or feed update calls `onRemoteRecordApplied`. For another writer's order, `watchRemoteRecords` queues
`queueRemoteCharOrderRepair` (see its `readRefs` and restart rules). Character trash answers use `repairCharacterOrder`,
the `characterStore.svelte.ts` alias for `checkCharOrder`. See [archived groups](characters-modules.md#archived-groups).

### Character versions

`Chat.characterVersionId` pins a chat to a card listed in its owner's `versions`. The owner's current record is the
head. `characterVersions.svelte.ts` combines the two as on the [server](server-generation.md#effective-character).

- Snapshots stay out of boot and the mirror. `readRefs` reads on demand with one request in flight per id. The reactive
  cache holds `ready`, `missing` or `failed` entries for the current epoch. `readVersionRef` bounds each snapshot or
  head lookup to 30 s. Read failure is distinct from deletion. See the module header for retries and
  [live updates](live-updates.md#live-updates) for invalidation.
- `chatFollowsHead(ref)` checks for a group or unpinned chat without fetching. For display, `effectiveCharacter()` uses
  the selected chat by default. `effectiveCharacterState` identifies the head fallback while a pin is loading, missing
  or unreadable. `settledEffectiveCharacter` returns `undefined` in those states.
- `effectiveView` is stable per head and snapshot. Absent card fields stay absent. Other fields read live from the head.
  Writes through the view throw. Write the head directly.
- Actions await `resolveEffectiveCharacter(ref)` or `resolveEffectiveCharacterOrAlert`. They never substitute the head
  for a broken pin. A pin can arrive before the head lists it, so resolution checks the server in that case. Compare
  `chatVersionPin` before acting on a particular version. `resolveEffectiveCharacterSoon` can answer synchronously from
  cache. See `resolvedEffectiveCharacterNow` and `src/ts/process/loreOverrides.ts` for send admission.
- `mergeCharacterVersions`, `activateCharacterVersion` and `deleteCharacterVersion` post to `/api/character-versions/`
  through [resource sync](resource-sync.md#character-versions). `extractVersionAsCharacter` uses `addCharacter` to copy
  just the card. `prepareNewCharacter` supplies the first chat. Late or failed save confirmation warns the user and
  returns the new id.

### Selection and deletion

- Local deletion of the selected prompt preset prefers an active replacement (`removeListed` in
  `src/lib/Setting/botpreset.svelte`). After a remote deletion, `resolveTabPreset` takes the first remaining preset,
  even if archived. Local model preset and persona fallback rules are on `removeModelPreset` and `removePersona`.
  Reordering keeps the selected id.
- A deletion leaves chat bindings unchanged. The binding display shows the missing record and sending requires a
  replacement. Preset and persona deletion confirmations use `chatsBoundTo`.
- A module delete in the catalog captures `recordValueIdentity` before confirmation and passes it to `removeModule`. The
  same wrapper can point to a replacement by the time the dialog resolves, so an id or wrapper alone cannot identify the
  row.

## State

### Database

- `Database` is the flat compatibility shape in `shared/database.ts`; its fields' stored kinds are mapped under
  [Resources](#resources). `globalChatVariables` remains a read-only legacy toggle fallback.
- Shared `character`/`groupChat` shapes retain `chats` and `chatPage` for server job projections, cards, and plugin
  snapshots; `ClientCharacter`/`ClientGroup` in `characterStore.svelte.ts` omit them, so records hold no chats. A group
  has `type: 'group'` and member ids in `characters`, and stays an
  [archived record](characters-modules.md#archived-groups).
- The server owns `character.trashTime` and the `versions` of a stored character. `ownCharacterTrashTime` and
  `ownCharacterVersions` in `server/src/data/resourceStore.ts` keep the stored mark and list on every ordinary write,
  and `canonicalCharacter` in `src/ts/storage/resourceSync.svelte.ts` resets a local change to the held ones. Trash,
  restore, permanent delete and the purge are their own [requests](resource-sync.md#character-trash) and
  [server routes](server-resources.md#character-trash-store-side). [Version changes](#character-versions) are too.

### Device caches

The browser keeps both rebuildable caches and original device data. Server snapshots and file backups omit both.

- IndexedDB holds boot records in [`risu-boot-cache`](resource-sync.md#boot-cache), composer rows and eligible unsaved
  changes in [`risu-draft-journal`](draft-recovery.md), and [diagnostics](diagnostics.md#state) in `risu-browser-log`,
  `risu-traffic` and `risu-sw-diagnostics`.
- `hypaVector` (LocalForage) caches document vectors for the tab's [`HypaProcesser`](embeddings.md#coupling). Custom
  model keys also distinguish request model and routing URL.
- `tfCache` (Cache API): downloaded Transformers.js model files (`src/ts/process/transformers.ts` header). An imported
  VITS model is server assets mapped in `character.vits`, registered from `CharConfig.svelte`
  ([VITS import](media-aux.md#coupling)).
- `LLMTranslateCache` (LocalForage): translation cache. See [translation state](translation.md#state) and
  `clearLLMCache` in `src/ts/translator/translator.ts`.
- `localStorage`: `risu-selection`, `risu-selected-chats`, the plugin `SafeLocalStorage` (`safe_plugin_*`, documented to
  plugins as device-specific), and the device link preferences. Folder fold state
  (`src/ts/gui/itemFolderFold.svelte.ts`) and the character catalog sort (`src/lib/Others/characterCatalog.ts`) stay on
  the device too.
- `sessionStorage`: `risu-selection`, `risu-generation-client` and `risu-generation-jobs` (a reloaded tab reattaches:
  `resumeServerJobs`), `risu-generation-client-claim` (a copied session gets a new id). Remote Host keeps its unfinished
  command identities there for recovery after reload ([network jobs](network-jobs.md#remote-send)).
- `risu-transform-results` (IndexedDB) shares confirmed message display text across tabs by epoch and transform
  identity. Only reload-stable `editdisplay` results qualify. See `src/ts/parser/transformResults.ts` and
  [caches](cbs-rendering/transforms.md#caches) for the shared limits and exclusions.
- `DPoPDB` (IndexedDB) stores this browser's auth key pair with a non-extractable private key.
  `src/ts/storage/serverAuth.ts` uses `src/ts/util/keypair.ts` ([global-api](global-api.md#utilts)). `public/sw.js`
  reads it too.

## Coupling

- [Resource sync](resource-sync.md#coupling) owns saves and mirror updates. [Plugin data access](plugin-data-access.md)
  owns plugin projections and writes. [MCP](mcp.md#state) owns refresh tokens and tool call records.
- For detached character and chat exports see `src/ts/characterCards.ts` and
  [chat exports](characters-modules.md#chat-exports).

## Invariants

- `installBootRecords` accepts server-normalized settings without client defaults or legacy-key cleanup.
  `pluginCustomStorage._coldplugin` stays data. On first setup `applyFirstBootDefaults` selects a supported browser
  language when available and marks `didFirstSetup` before journal recovery. Initialize parents before assigning
  children (`??=`).
- Each `Database` field has one owner in `shared/sections.ts`. Boot, views, projections and `applyToMirror` share that
  partition. Update the map and normalizer [together](#recipes).
- Register a new kind in `server/src/data/kinds.ts` and `shared/resources.ts` (`RESOURCE_KIND` and
  `BOOT_CACHE_ELIGIBILITY`). `BOOT_RESOURCE_KINDS` includes new kinds by default. Explicitly filter out a kind the tab
  reads only by id, as for `characterVersions`. Every job-scope kind also needs a `DISPLAY_KIND_CLASSIFICATION` entry
  ([transform keys](cbs-rendering/transforms.md#recipes)).
- A singleton settings collection uses `COLLECTION_KIND`, `COLLECTION_FIELDS`, and a policy in
  `src/ts/storage/recordMerge.ts`. Add a `COLLECTION_SELECTION_FIELDS` entry if it carries a selected id. Kinds outside
  these generic settings maps need explicit boot and sync handling.
- Unchanged sections and collections must project to normalized text
  (`normalize(project(assemble(normalized))) === normalized`). Keep derived defaults (such as `resolveSendKeyMode` or
  view schema defaults) in read views and helpers so idle reloads write nothing.
- The tab and server share `normalizeCharacter` in `shared/characters.ts`. The tab uses it at admission
  (`prepareNewCharacter`), whole replacement (`replaceCharacterFields`), and save projection (`canonicalCharacter`). The
  server uses it on writes and in its normalization pass. Changes to fields read by value must also update
  `CHARACTER_SHAPE_FIELDS` for the save projection.
- Boot and selection never default character fields. Neither selection nor an ordinary send writes `lastInteraction` or
  moves the character revision. The trim question's memory answer writes only the chat.
- Change membership through `characterStore.svelte.ts` (`addPreparedCharacters` for a batch). Keep `chaId` stable.
  Settings and character wrapper writes queue saves regardless of selection. See [record wrappers](#record-wrappers) for
  installation and `batchRecordWrites`.
- Preserve [logical asset keys](assets.md#invariants).
- Add a prompt preset field to `botPreset` and `PRESET_DEFAULTS`. The shared partition and `normalizePreset` follow the
  defaults table. Read `kindsWithoutDefault` and `PRESET_NULLABLE_FIELDS` in `shared/presets.ts` for optional and
  nullable values. An optional `promptSettings` key, such as `loreCacheMode`, needs no default: normalization keeps
  unknown keys there, and upstream exports carry it.
- Every preset of each kind and every persona carries an `id`, assigned synchronously at creation (`normalizePreset`,
  `newPersonaId`, `createTranslatorPreset`, `createHypaV3Preset`, `createTogglePreset`). Copies and imports get fresh
  ids; the `.risup`, `.risutl`, and HypaV3 JSON exports carry none.
- Keep credentials out of presets, profiles and their exports. Profiles reference named keys by id. Server normalizers
  strip legacy keys and `downloadPreset` exports only listed fields. See [credentials](llm-credentials.md#credentials).
- `exportAsDataset` does no redaction. `buildSettingsReport` in `src/ts/storage/snapshots.svelte.ts` makes a file for
  other people, so it carries only the settings it names: numbers and switches (`REPORT_NUMBERS`), and ids of built-in
  choices and model ids (`REPORT_CHOICES`). Text and addresses a person types stay out.
- Preserve one-way migration of upstream `.bin` backups (`database.risudat`, cold records and assets) and old metatron
  backups holding `database.risudat`. `server/src/data/upstream/risuSave.ts` accepts legacy MessagePack and
  self-contained block saves. It refuses live block saves with external data.
- No migration is owed for version-1 and version-2 resource stores, fields and records marked "alpha, no migration", or
  removed browser stores outside the [browser-local import](#browser-local-import). Explain visible refusals.
- `RESOURCE_KIND.pluginPermissions` requires `grants` and `lastGrantTime`. `resets`, `standing`, `refused` and the
  boolean `allowPrivateNetwork` are optional. See `shared/resources.ts` and `server/src/data/kinds.ts`.

## Recipes

- Add a persisted setting:
  1. Add the field to `Database` in `shared/database.ts`.
  2. Give it its place in `shared/sections.ts` (`SECTION_FIELDS`, a collection, or a preset field in `PRESET_DEFAULTS`).
  3. A section field gets its JSON kind and fresh-boot default in its `SectionSpec` (`server/src/data/normalize/`; the
     type makes a missing entry an error), and any migration there; a preset field its default in `PRESET_DEFAULTS`. A
     model profile field also goes into `ModelProfile` and `MODEL_PROFILE_FIELDS`; `Database` keeps its root mirror.
  4. A field upstream lacks goes into `METATRON_ONLY_SETTINGS`
     ([upstream export](backup-sync-hub.md#upstream-database-export)), and a profile field also into
     `ROOT_ONLY_PROFILE_FIELDS`, so no exported preset copies it. The settings report leaves the field out until it is
     in one of its lists (see [Invariants](#invariants)).
  5. Verify: a fresh server shows the default, the value survives a reload, and an idle reload writes nothing.
- For collection resources follow [Invariants](#invariants) and steps 4–5. Verify save, reload, two-tab conflict and
  backup round trip.
- Classify new character fields in `CARD_SNAPSHOT_FIELDS` or `HEAD_LOCAL_CHARACTER_FIELDS`. Check
  [character versions](#character-versions) with pinned and unpinned chats.
- Add chat metadata: see [chat metadata](chat-metadata.md#recipes).
- Move more browser-local user data to the server: add a step to `importBrowserLocalData` and follow the
  [verification order](#browser-local-import).
- Change the asset backend: see the [asset client](assets.md#asset-client) and
  [server file layout](self-host-server.md#user-files).

## Tests

- Focused: `pnpm --silent test:agent records settingsViews presetViews characterStore collectionStore bootSnapshot`.
- Wrappers and field partition use
  `pnpm --silent test:agent presetSchema recordNodePruning characterFieldStamps moduleFieldStamps`.
- Import, sign-in and interchange use `pnpm --silent test:agent browserLocalImport serverAuth presetIds`.
- Credential queue and summaries use `pnpm --silent test:agent src/ts/storage/tests/llmSecrets shared/chats.test`.
- Character versions use
  `pnpm --silent test:agent src/ts/storage/tests/characterVersions.test.ts shared/tests/characterVersions.test.ts`.
- `src/ts/storage/tests/mutationStoresHarness.ts` boots mutation tests through `installBootRecords` against
  [`StoreBackedServer`](resource-sync.md#tests).
- `src/ts/storage/tests/installFlatDatabase.ts` uses `takeRecordFields.ts` to move fields out of the supplied fixture.
  Read the installed views afterwards. `installFlatDatabaseWithChats` also assembles legacy chats.
- `src/ts/storage/tests/reactiveProbe.svelte.ts` checks tracked reads and untracked writes with runes.
- `src/ts/storage/tests/derivedProbe.svelte.ts` runs a callback as a `$derived` body.
- `src/ts/storage/tests/bootSnapshot.test.ts` pins server-normalized defaults. For an intentional change, update the
  normalizer or `PRESET_DEFAULTS` together with the [boot fixture](../../src/ts/storage/tests/fixtures/boot/README.md).
- `src/ts/storage/tests/presetIds.test.ts` checks preset interchange against a pre-normalization reader.
  `src/ts/storage/tests/settingsViews.test.ts` checks projections against the shared partition.
- `slow`: two timed comparisons in `src/ts/storage/tests/projectionBindings.test.ts`.
- `e2e`: `e2e/0-idleReload.spec.ts`, `e2e/settingsPages.spec.ts`, `e2e/recordsCharacters.spec.ts`,
  `e2e/presetSelection.spec.ts`, `e2e/personaBinding.spec.ts` and `e2e/lazyChats.spec.ts` (dataset export).
- For order repair across boots and delayed reads, run
  `pnpm --silent test:agent bootstrap.journalRecovery characterOrderRepair`. For report redaction, run
  `pnpm --silent test:agent snapshots`.
- Not tested: a timing bound for a lorebook drag or preset reorder in the automated suite. The slow prototype comparison
  times both. Real UI measurements use `util/playwright/measureRecords.mjs` and `util/playwright/measureCharacters.mjs`
  manually.
- Not tested: the epoch checks in `dataHealthClient.ts`. `StorageHealth.test.ts` mocks the module.

## Known Hazards

### Limitations

- A browser's LocalForage `mcp-tool-calls` store is never read: a tool call remembered only there does not resolve
  (`chat.toolCalls` holds them). Decision: owed no migration ([compatibility rule](#invariants)).
- The section normalizers apply fresh-boot defaults with no cross-section migration: a root `formatversion` is dropped,
  and `providers.loreBookToken` takes its default (8000), not a value derived from older data. Decision: owed no
  migration ([compatibility rule](#invariants)).
- The server can normalize a value the tab accepted. The tab keeps its copy until reload or a server update. Decision:
  accepted limit (`collectionStore.svelte.ts` header).
- Concurrent `incrementStatic` calls use ordinary [conflict handling](resource-sync.md#record-merge). The count is best
  effort. Decision: whole-record writes (`incrementStatic`).
- A dangling id that no repair remembers stays hidden in the order until the next boot. Decision: unknown ids keep their
  place, since another tab's order can arrive before its characters (`checkCharOrder`).
- A folder this tab chose for its new character is lost with a discarded order write. The remote repair appends at the
  root. For failed reads and retries, see the entrypoint's comment. Decision: the repair only adds
  (`queueRemoteCharOrderRepair`).
- Trash or delete between repair read and write can leave a hidden root id if order otherwise stays unchanged. Sidebar
  and pins skip it until local or boot repair. Decision: owner, 2026-11-22. Cleanup in every tab raced other order
  writes.
- Browser import can lose another tab's change between `removeIfUnchanged` comparing and deleting the value. Decision:
  owner, 2026-11-10 (known-issues review), one-time import without a cross-tab lock.

### Gotchas

- `replaceCharacterAt` in `characterStore.svelte.ts` has only test callers. Plugin character writes go through
  `reconcileCharacterFields` with a read token, or `replaceCharacterFields` on the legacy path.
- [Atomic uninstall](resource-sync.md#plugin-uninstall) requires a unique plugin name. Removing the last row of that
  name drops it from `pluginFolders` in a separate write. Losing that write puts a later installation of that name in
  the old folder.
- `setCharacterOrder` in `collectionStore.svelte.ts` refuses a folder without a `data` list. `checkCharOrder` documents
  how repair handles a missing list or a folder emptied by filtering.
- A server job's MCP login writes `authRefreshes` through `refreshChanges` in `server/src/mcp/registry.ts`. The feed
  announces the revision for a read. Job hydration omits this kind. A concurrent tab save of the list can lose its
  addition on conflict and require another login. See [MCP limitations](mcp.md#limitations).
- The sidebar hides a held deletion or trash at once, resolving only own ids; its drag targets use persisted order
  positions, hidden slots included.
- Reads resolve through the wrappers on each access. In large lists a bulk writer changes the list in one write to limit
  re-renders ([measurements](../reports/measurements/client/projection-bindings-2026-10-04.md)).
- With large plugin data a warm boot's answer is mostly `plugins` and `pluginStorage`, which stay out of the boot cache
  ([measurements](../reports/measurements/client/boot-measurements-2026-10-29.md)).
