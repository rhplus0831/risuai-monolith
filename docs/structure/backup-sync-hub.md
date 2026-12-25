# Backups, Realm Hub

## Scope

- Owns local `.bin` backup and snapshot UI, RisuAI-compatible backup conversion, Realm browsing, terms, creator blocking
  and card downloads, and the settings report export.
- Follow [server backups](server-backups.md#backup-and-import-internals) for the native archive format, snapshots,
  validation, staging, and routes. Follow [characters and modules](characters-modules.md#card-import) for card codecs.

## Files

- `src/ts/drive/backuplocal.ts` implements `SaveLocalBackup`, `SavePartialLocalBackup`, `SaveUpstreamLocalBackup`, and
  `LoadLocalBackup`. `src/ts/drive/streamToFile.ts` shares `streamToFile` with chat history. It uses
  [LocalWriter](global-api.md#other-globalapi-exports) for the worker handoff and Blob fallback.
- `src/ts/drive/upstreamBackupClient.ts` drives `restoreUpstreamBackup` and the export client (`tabExportRequest`,
  `prepareUpstreamExport`, `downloadUpstreamExport`, `cancelUpstreamExport`). See
  [upstream backup routes](server-backups.md#upstream-backup-routes).
- `src/lib/Setting/Pages/UpstreamImportReport.svelte` renders `alertUpstreamImportReport` through `AlertComp`. It uses
  the server's `UpstreamMissingAsset.expected` marker and caps the visible list at `MISSING_SHOWN`.
- `shared/upstreamBackup.ts` and `shared/upstreamExportReport.ts` hold the route contracts and report codes, mapped to
  `language.upstreamImport` and `language.upstreamExport`. `shared/backups.ts` owns `selectPartialBackupAssets`.
- `src/lib/Setting/Pages/Storage/storageController.svelte.ts` owns the snapshot actions in `StorageSnapshots.svelte`.
  `take` reuses `backupRefusedNote` from the file backup to describe refused writes. The
  [server restore flow](server-backups.md#snapshots-and-restore) and
  [checkpoint tables](server-resources.md#checkpoint-tables) describe the saved data.
- Realm, the Realm part of `src/ts/characterCards.ts`: `hubURL`, `getRisuHub`, `hubAdditionalHTML`, `hubType`,
  `getRealmInfo`, `showRealmInfoStore`, `downloadRisuHub`, `commitRealmCard`, `getHubResources`; its staged import
  client `src/ts/storage/realmImportClient.ts` (`prepareRealmImport`, `commitRealmImport`, `cancelRealmImport`,
  `cancelRealmImportOnPagehide`, `isRetriableRealmCommitRefusal`).
- `src/ts/realmBlocking.ts` (the creator-id block rules) and `src/ts/realmTerms.ts` (`REALM_TERMS_VERSION`, the RisuAI
  terms and privacy URLs, `ensureRealmTerms`, whose dialog is `src/ts/alert.ts` `alertRealmTerms`).
- `src/lib/UI/Realm/RealmMain.svelte` (browse), `src/lib/UI/Realm/RealmPopUp.svelte` (detail, block, Chat),
  `src/lib/UI/Realm/RealmBlockedCreators.svelte` (the menu's block list), `src/lib/UI/Realm/RealmHubIcon.svelte`,
  `src/lib/UI/Realm/RealmLicense.svelte` (`CCLicenseData`): each states its rules in its `<script>` contract.
- `src/lib/Setting/Pages/Advanced/SettingsExportButtons.svelte` exposes the redacted settings report
  (`buildSettingsReport` in `src/ts/storage/snapshots.svelte.ts`), the [request logs](diagnostics.md#browser), and
  statistics. Its localized labels are `showStatistics` and `exportSettingsForBugReport`.

### Compatible archive converters in `server/src/data/upstream/`

- `server/src/data/upstream/importContract.ts` shares staged paths and `UpstreamFormatError` across the route and
  worker. `server/src/data/upstream/importDatabase.ts` (`convertUpstreamDatabase`) uses
  `server/src/data/upstream/importCharacters.ts` (`convertCharacters`), `server/src/data/upstream/importCollections.ts`
  (`convertPluginStorage`) and `server/src/data/upstream/importRecords.ts` for record conversion.
- Both directions use `server/src/data/upstream/assetReferences.ts` (`collectUpstreamAssetReferences`,
  `collectAssetReferences`), `server/src/data/upstream/archive.ts` (`planUpstreamArchive`, `readColdRecord`,
  `readColdEntry`, `upstreamAssetRecordName`) and `server/src/data/upstream/risuSave.ts` (`decodeUpstreamSave`,
  `encodeUpstreamDatabase`, `writeUpstreamDatabase`).
- `server/src/data/upstream/exportStage.ts` (`stageUpstreamExport`) calls `server/src/data/upstream/exportDatabase.ts`
  (`buildUpstreamDatabase`). See [server backups](server-backups.md#upstream-backups) for workers and staging.

## Flows

### File backups and snapshots

- `src/lib/Setting/Pages/UserSettings.svelte` opens the file backup and restore dialogs, exports datasets, and links to
  the Storage page for server snapshots. `LoadLocalBackup` sends a file with `manifest.json` first to
  `POST /api/backups/import`; other files enter the upstream import flow.
- File exports and `StorageController.take` call `waitForResourceFlush(flushResources())` before requesting a copy. A
  failed or timed-out wait stops the request. A timeout stops only the caller's wait, so the shared write can still
  save. Leaving Storage cancels its wait. A successful flush can report discarded and refused edits. The backup or
  snapshot holds the server's copy and its UI reports the omitted edits.
- Native export streams the server's version-2 archive. `SaveLocalBackup` reports the manifest's `missing` keys and the
  references of a tab inventory, captured before the flush, that are absent from the manifest's assets.
  `SavePartialLocalBackup` labels the server's missing entries with that inventory. `selectPartialBackupAssets` selects
  from the archived snapshot on the server. Full export includes regular asset files within the archive size limit and
  lists keys it cannot archive as missing.
- `selectPartialBackupAssets` takes the profile image of a `characterVersions` snapshot just as for a character. See
  [server backups](server-backups.md#archive-export-and-import) for the full export's asset walk. Native and compatible
  archives include NovelAI and WaveSpeed references (`backupImageReferences` in `shared/backups.ts`). The tab copies
  their IDs to label missing images.
- Downloads use `keepAcrossDialogs` so Cancel returns after a dialog closes even while the stream is stalled. Cancel
  stops the reader and aborts the writer until `streamToFile` begins closing the file. Cleanup clears only the last wait
  this transfer installed.
- For native `.bin` restores, `restoreErrorText` asks the user to reload and check after a dispatched request loses its
  answer, its success body is unreadable, or a gateway status arrives without a server JSON error. The server can
  install after the tab stops waiting. A 413 without a server JSON error gets a proxy upload notice.
- Snapshot `restore` shows success or epoch conflict and reloads even if the snapshot list refresh fails. The tab that
  restores or imports reloads through `reloadKeepingTexts`, which first files unsaved editor text in the browser. Other
  tabs reload through [restore halt](live-updates.md#restore-halt). The Storage snapshot section's
  `storage.draftsBackupNote` explains why server backups exclude [browser drafts](draft-recovery.md).

### Compatible backup dialogs and selection

- RisuAI-compatible export uses `SaveUpstreamLocalBackup` for the key choice and report confirmation. After the flush,
  `prepareUpstreamExport(tabExportRequest(...))` projects one server copy with `tabSelectionIds` and the open chat
  (`currentChatRef` as `selectedChat`). The export uses tab preset and persona selection independently of the chat's
  bindings. The report's Yes consumes the token to download through `LocalWriter`. No cancels the stage. Refusals show
  the server's error when available, including the [busy prepare 409s](server-backups.md#upstream-backups).
- Upstream RisuAI backup restore (`restoreUpstreamBackup`, tab → server → every tab):
  - Upload and conversion show progress through `withServerImportWait`. Cancel ends the tab's prepare wait and any
    undisclosed stage expires. Prepare failure leaves the live store alone. A 412 reloads. Only the report dialog's
    Restore dispatches a commit, whose wait has no Cancel.
  - A `409 changedSinceReview`, including writes saved by any device during stage verification, reopens the report.
    Restore resends with `acceptWrites` set to the reported count. The safety snapshot includes accepted writes. See
    [upstream backups](server-backups.md#upstream-backups) for the server's recheck and stage hand-back.
  - When each commit is dispatched (`commitUpstreamImport`'s `beforeDispatch`), `resourceSync.svelte.ts`
    `beforeRestoreReload` registers a synchronous hook that writes the prepared selection with `selection.svelte.ts`
    `persistSelection` when a restore is detected, before the terminal notice. A successful answer writes its own
    selection and reloads. A fresh review, a definite refusal, or a readable answer of the wrong shape removes the hook.
    On an epoch refusal it is removed before `epochMismatch` runs.
  - A missing answer, a success status with unreadable JSON, or a gateway status without a server JSON error keeps the
    hook and says the restore may have happened. The client attempts to cancel any stage without a confirmed commit and
    removes the hook only when the server confirms the cancel with `UPSTREAM_IMPORT_CANCELLED_HEADER`. See
    `commitAnswerLost` and `failureText` for the classifications and proxy upload notice.

### RisuRealm terms

- `RealmMain` gates its first listing and leaves the Realm screen on decline. `getRisuHub`, `getRealmInfo`, and
  `downloadRisuHub` await `ensureRealmTerms` before sending their requests.

### Realm access

- Browse starts at `MainMenu` → `RealmMain` → `getRisuHub`. A block written by either `RealmPopUp` host or received
  through sync updates `settings.ui.blockedRealmCreators`. Both the listing response and `RealmMain`'s reactive filter
  apply it. The menu refetches after unblocking.
- The client checks the creator before opening `?realm=` details or preparing a download. The popup's Chat button
  supplies its known creator to `downloadRisuHub`. ID downloads look up a missing creator only when the block list has
  entries. See `getRealmInfo` and `downloadRisuHub` for lookup failure and missing metadata.
  `server/src/routes/importRealm.ts` relies on these client checks for creator blocking.

### Realm download

- The [server file import](server-backups.md#file-imports) sends PNG or CharX card text and a stage token to
  `downloadRisuHub`. `commitRealmCard` asks the card questions before it commits assets. It builds the character from
  the returned storage keys, then follows [import save acknowledgement](characters-modules.md#saving-imported-records).
  See `shared/realmImport.ts` for the stage limits and legacy JSON hand-off.
- `commitRealmCard` arms `cancelRealmImportOnPagehide` before prompting and keeps it armed through the one
  busy/maintenance retry and until commit succeeds or normal cancellation settles. See `isRetriableRealmCommitRefusal`
  and `REALM_COMMIT_RETRY_DELAY_MS` for the retry contract.
- The usual prepare and commit waits offer Cancel through `withServerImportWait`, including during the retry delay. A
  cancelled prepare leaves any undisclosed stage to expire. A cancelled commit attempts stage cleanup and skips
  character creation. The server may already have stored assets.

### Upstream database import

- The import worker passes the decoded database, cold records and archive asset keys to `convertUpstreamDatabase`. The
  converter compares `collectAssetReferences` on the converted library with the archive keys. It labels missing assets
  without a `.png` suffix as `expected` in the report.
- `convertCustomModels` binds credentials by original index before duplicate model ids are removed. `convertPresets`
  splits each surviving preset into a prompt and model pair with shared profiles. The selected pair takes current values
  from the root. Validation failures are reported per preset. If the selected pair fails, the import selects the first
  surviving or default records.
- `planUpstreamArchive` passes unusable asset names to the worker for the `asset-name-invalid` report. A reference to
  cold storage with no usable payload is reported as `cold-missing`, including oversized and malformed records.
- `decodeUpstreamSave` rebuilds split chats before conversion. `attachSplitChats` in `risuSave.ts` follows the `ids` of
  a type-7 character's `__risuSplitChats` marker, then appends unlisted type-3 chats in block order. Legacy lists also
  recover extra blocks. Duplicate character ids get independent copies. A missing listed chat, conflict or ownerless
  block refuses the file.
- Retired inert memory fields (`silentFields` in `importDatabase.ts`) are dropped silently, while `supaMemoryPrompt`
  still seeds the default HypaV3 preset when `hypaV3Presets` is absent (`convertHypaV3Presets`). Active legacy flags
  (`hypav2`, `hanuraiEnable`, `hypaMemory`, or `supaModelType` other than `"none"`) are reported as `removed-feature`
  (`reportRootFields`).
- Legacy saves reject MessagePack structured-clone references. The upstream writer encodes repeated values separately.
  Accepted MessagePack-only values in settings, plugin storage, chats, and messages use the store's JSON representation.
  `storedForm` and `storedValue` in `importRecords.ts` drive the `messagepack-value` report. An `undefined` object
  property is dropped without a report.

### Upstream library import

- Upstream `.bin` import keeps and normalizes archived groups and retains their chat records. `convertUpstreamDatabase`
  passes only non-group ids to `convertCharacterOrder`. The report labels the count "Group chats (kept, hidden)". See
  [archived groups](characters-modules.md#archived-groups).
- `importStage.ts` writes the converter's records in the order documented in `importDatabase.ts`. The order lets the
  store append chats in their upstream order after creating their owners.
- Cold storage is folded on import. See the `importCharacters.ts` header for cold characters, chats, and foreign swipes,
  and `convertPluginStorage` for cold plugin values. The compatible export writes characters and chats inline.
- RisuAI puts no inlays into a backup. An inlay that this server already has stays when a chat of the backup names it.
  One moved here from the old browser (`fromBrowser`) always stays, because a backup loaded later can name it. The
  prepare adds these records to the staged store (`options.inlays` in `convertUpstreamDatabase`), so the commit's one
  transaction installs them. No other inlay survives the replacement.
- `convertChat` binds chats to the converted prompt and model selections. It preserves `bindedPersona` when the id
  survives and otherwise uses the selected persona. It removes nonboolean `firstMessageDisabled` and malformed `memos`
  (`chatMemosError`) while retaining the chat.

### Upstream database export

- The [export worker](server-backups.md#upstream-backups) runs `stageUpstreamExport`, which passes the validated store
  copy to `buildUpstreamDatabase` and writes `database.risudat` with `writeUpstreamDatabase`. That writer streams
  MessagePack through gzip and removes the partial file once the output passes `MAX_ARCHIVE_RECORD_BYTES`.
- The worker returns every asset reference. The prepare route checks the inventory and files to fill `missing` and
  `counts.assets`. The download route streams assets by basename before the database.
- Before encoding, `stageUpstreamExport` fills empty legacy image-generation fields from the corresponding uploaded
  assets within the single-upload limit. Only the detached export gets inline bytes.
- `buildUpstreamDatabase` shares the section, collection, selection, and character helpers in
  `server/src/data/databaseProjection.ts` with `loadJobScope`.
- `upstreamPreset` flattens the chosen model preset into each prompt preset. `upstreamHypaV3Presets` converts memory
  budgets to upstream ratios. The report names presets with custom Structured Memory settings under
  `structured-memory-presets`. `upstreamChat` preserves legacy per-chat `supaMemoryData` (expanding compact `hypa:`
  checkpoints via `expandLegacyHypa` in `shared/legacyHypa.ts`), `hypaV2Data` and `lastMemory`.
- `upstreamCharacters` keeps archived group records and filters trashed chats before deriving `chatPage`, reporting the
  count as `trashed-chats`. Native backups keep the trash mark. Checkpoints are counted, not read, under `checkpoints`.
  Any exported chat with memory enabled sets its owner's `supaMemory`; a synthetic first chat inherits the owner's
  resolved default. `buildUpstreamDatabase` sets `hypaV3` true iff any character has `supaMemory` enabled and always
  writes `supaModelType: "none"`.
- Existing HypaV3 summaries take priority over the
  [unsealed projection](structured-memory/projection.md#the-hypav3-projection) for eligible Structured Memory chats. The
  compatible export counts excluded pages and threads, and the confirmation points to the native backup.
- `buildUpstreamDatabase` removes `METATRON_ONLY_SETTINGS` after forwarding roots. The `metatron-settings` report
  compares these fields with fresh-boot values and skips names in `UNREPORTED_SETTINGS`. A new metatron-only setting
  goes into `METATRON_ONLY_SETTINGS`. The five folder lists (`moduleFolders`, `personaFolders`, `presetFolders`,
  `modelPresetFolders`, `pluginFolders`) and `characterFavorites` are among them, so they start empty on import from
  upstream.
- After validation, `readSnapshotFile` retains only character and singleton resource rows for projection.
  `METATRON_CHARACTER_FIELDS` and `METATRON_CHAT_FIELDS` strip `versions` and `characterVersionId`, so each chat exports
  under the head card. It keeps the greeting index but drops `firstMessageDisabled`.
- `upstreamCharacters` reports omitted `structuredMemoryInstructions` as `character-fields`. `upstreamChat` reports
  omitted memos as `chat-fields` and omitted translations and reroll candidates as `message-translations` and
  `message-candidates`. See the exporter's field lists for the rest of the projection.
- `upstreamPlugins` compiles deferred TypeScript on the export copy via `shared/pluginCodeTranspiler.ts`, including
  disabled plugins. It reports successes as `plugin-typescript-compiled` and omits failures with
  `plugin-typescript-uncompilable`.
- See `upstreamPluginStorage` for the device-local and cold storage omissions. Upstream import writes legacy
  `_pluginStorage`, which [owned plugin storage](plugin-storage.md#plugin-storage) can read through. The compatible
  export walks assets referenced by retained custom values through `collectUpstreamAssetReferences`.

## State

- The shared `ui` record owns `realmTermsAccepted` and `blockedRealmCreators`. Acceptance defaults to `""`.
  `ensureRealmTerms` compares it with `REALM_TERMS_VERSION` and shares one pending dialog per tab.
- `OpenRealmStore` in `stores.svelte.ts` holds the home screen's Realm view. `showRealmInfoStore` holds the URL detail
  popup. See [screen selection](app-shell.md#screen-selection).
- `getRisuHub` publishes the last non-empty listing notice to the `hubAdditionalHTML` store. `RealmMain` sanitizes each
  update with `trimMarkdown` before rendering it.

## Coupling

- [Resource sync](resource-sync.md#save-cycle) owns pre-backup flushes and their discarded/refused keys.
  [Terminal and reload notices](global-api.md#terminal-and-reload-notices) stay visible independently of backup progress
  alerts.
- `src/ts/storage/resourceClient.ts` owns native archive and snapshot requests. Prepared imports share
  [NDJSON and cancelable waits](characters-modules.md#import-transports) through `src/ts/storage/serverImportClient.ts`
  `importOverServer`.
- Realm listing, details, and legacy card resources use [the server's hub proxy](self-host-server.md#proxy-routes)
  through `hubURL`. Staged card downloads use [the Realm import route](server-backups.md#file-import-routes).
- Asset GC in `server/src/data/assetLifecycle.ts` imports `decodeNestedAssetJson` for its recognizer, so a change to it
  changes what the sweep keeps: follow [asset mark](assets.md#asset-mark) and its `SNAPSHOT_RECOGNIZER_VERSION` rule.
  Its `collectUpstreamAssetReferences` call only attributes the scan report's per-owner bytes. The export scrub worker
  (`server/src/data/exportScrub/worker.ts`) decodes with it too, to find the references of a
  [full export](server-backups.md#archive-export-and-import).

## Invariants

- Native restores require the current resource schema. Follow [server restore validation](server-backups.md#validation)
  before changing the archive reader. Validation refusals precede maintenance and the safety snapshot, so running jobs
  continue. The tab displays the route's error.
- Upstream import is a one-way migration under the [compatibility rule](persistence.md#invariants), with a staged full
  replacement after review. See `planUpstreamArchive` for refusals such as Risu Account backups. SaveKV namespaces are
  skipped and listed without their `kv:` prefix, using the exception documented on `UpstreamReportEntry`. The import
  worker sets `omitKvValues` so the codec checks the JSON and retains only namespace names.
- Preserve the plugin-storage precedence documented on `convertPluginStorage` and the cold-record classification and
  selection documented on `readColdRecord` and `readColdEntry`.
- Restores replace resources and publish a new epoch, invalidating the tab's previous revisions. See the
  [server install contract](server-backups.md#invariants) and
  [asset repair rule](server-backups.md#backup-and-import-internals).
- Full and partial native archives omit `llmSecrets` and blank the auxiliary service keys of `secrets` through the
  [server scrub worker](server-backups.md#archive-export-and-import); the readable `secrets` fields (the DeepLX URL,
  WaveSpeed LoRAs, the search engine id) stay. Character TTS keys leave with `llmSecrets`; their bindings remain.
  Archives still carry the Iris dialogue, MCP OAuth secrets, plugin storage, and plugin grants. After a restore the user
  enters auxiliary and character TTS keys again. Server snapshots keep all keys.
- RisuAI-compatible export follows `includeSecrets`: character bindings become `oaiTTSConfig.apiKey` only when keys are
  included, and those keys count as used for named-key reporting. Bindings themselves are omitted. Google search
  credentials stay excluded as a fork-only setting.
- RisuAI has one Custom API connection for all models. When the main model uses none, the export takes its address,
  request model and format from the slot whose key it exports, or from the first slot that uses one (`customApi` in
  `buildUpstreamDatabase`). The key never goes out beside another server's address.
- Choosing No blanks character TTS keys, auxiliary keys and the text typed into plugin settings, omits provider keys,
  and removes MCP OAuth secrets and request header overrides. Endpoint URLs and LoRA links lose user name, query and
  fragment, and MCP addresses also the path, in module descriptions too; the report lists them (`addresses-shortened`).
  Data saved by plugins stays and can hold keys, which the question and the report (`pluginDataKept`) say. See
  `clearAuxiliaryKeys`, `clearPluginSettings` and `clearRequestCredentials`.
- Import converts character TTS keys into named credentials before emitting `llmSecrets`, reporting
  `character-tts-key-to-credential`.

## Recipes

- Add a partial-backup asset category in `selectPartialBackupAssets` in `shared/backups.ts`, its labels and inventory
  mapping in `backuplocal.ts` `partialAssets`, and the staged-resource query in `server/src/data/exportScrub/worker.ts`
  if another kind is needed. A full backup requests every stored asset.
- Change the archive format in the [server backup recipe](server-backups.md#recipes) and update `tryReadManifest` and
  `readFirstRecordName` in `backuplocal.ts` as the format requires. Add a round-trip test.
- Change what the RisuAI-compatible backup carries: the projection is `exportDatabase.ts`
  ([Upstream database export](#upstream-database-export); metatron-only chat fields go in `METATRON_CHAT_FIELDS`); a new
  report code goes into `shared/upstreamExportReport.ts` and `language.upstreamExport` (`en.ts`, `ko.ts`). The record
  layout (assets by basename, then `database.risudat`) is upstream's restore format: keep `upstreamAssetRecordName` in
  step with `planUpstreamArchive`, so this app's own import reads every export back.
- Change Realm in the `characterCards.ts` hub functions and the matching `Realm*` component. Check `hubURL` on Node
  (`/hub-proxy`). Bump `REALM_TERMS_VERSION` to request acceptance of revised terms or privacy policy.

## Tests

- Client/Realm tests:
  `pnpm --silent test:agent src/ts/drive src/ts/alertUpstreamImportReport.test.ts src/ts/characterCardsRealmImport.test.ts src/ts/realmBlocking.test.ts src/lib/UI/Realm/RealmMain.test.ts shared/tests/backups.test.ts`.
- Upstream conversion tests:
  `pnpm --silent test:agent server/src/tests/{upstreamArchive,upstreamRisuSave,upstreamImportReport,upstreamImportSettings,upstreamImportCharacters,upstreamExport,upstreamExport.credentials,upstreamExport.roundTrip}.test.ts`.
- `server/src/tests/upstreamExportHarness.ts` controls the seeded library, the fake keys (`KEYS`), the export clock
  (`NOW`), and the export-then-import round trip (`libraryRoundTrip`) for the `upstreamExport*.test.ts` files.
- `server/src/tests/fixtures/upstream/blockSave.ts` builds the block saves of the upstream import tests.
- The streaming writer: `server/src/tests/serverPerfH1.test.ts` "streams upstream MessagePack compatibly..." decodes
  `writeUpstreamDatabase` output against `encodeUpstreamDatabase` and checks the size cap.
- Run the route and worker checks from [server backups](server-backups.md#tests). The
  [slow-test table](test-harness.md#slow-test-table) covers the worker files and the tagged conversion check in
  `upstreamImportCharacters.test.ts` for edits to `importCharacters.ts` or `importRecords.ts`.
- `backuplocal.test.ts` fakes `authFetch`, `LocalWriter`, tab flushes, report dialogs, and restore-selection hooks.
- `src/lib/Others/AlertComp.test.ts` checks Cancel on stalled downloads after Escape dismisses an error, and cleanup
  when a transfer ends behind another dialog.
- `backuplocalSnapshot.test.ts` calls the real export route with a controlled tab inventory.
- `characterCardsRealmImport.test.ts` controls the Realm metadata and staged import replies.
- Manual compatibility check: `util/upstream/checkBinCompat.mjs` runs upstream's decoder/defaults against pinned
  `legacy` or `current` targets; `--bin` checks an existing export. The `current` target also runs upstream's plugin
  storage migration ([build/test platforms](build-test-platforms.md#files)).
- The import waits' Cancel (Realm prepare and commit, backup prepare) through the real alert store:
  `pnpm --silent test:agent src/ts/storage/tests/serverImportWait.test.ts`.
- Settings-report redaction: `pnpm --silent test:agent src/ts/storage/tests/snapshots.test.ts` (`buildSettingsReport`).
- Snapshot flush and refusal notes: `pnpm --silent test:agent src/lib/Setting/Pages/Storage/storageController.test.ts`.
- `e2e/backupRoundTrip.spec.ts` downloads a native backup through the app's worker and restores it from Settings.
- `backuplocal.test.ts` checks the export request's `selectedChat` alongside the tab's preset and persona.
- Not tested: terms-dialog rendering and `RealmMain` leaving on decline. The compatibility script does not run
  upstream's `LoadLocalBackup` or asset writes. `e2e/terminalNotice.spec.ts` simulates epoch changes to cover the reload
  notice.
- Not tested: `importDatabase.ts` `convertPresets` rethrowing an unexpected error rather than treating it as a
  `ResourceValidationError`; `upstreamImportSettings.test.ts` exercises validation refusals.

## Known Hazards

### Limitations

- A file referenced only by plugin data is outside the partial archive's categories. The first partial backup dialog
  (`partialBackupFirstConfirm`) lists plugin files as excluded. Decision: owner, 2026-11-20.
- A partial archive keeps a character version snapshot's assets only in the categories it keeps for characters, today
  the profile image; its emotions and additional assets are left out. Decision: Character Versions plan audit,
  2026-12-08 ([report](../reports/audits/plan-runner/character-versions-2026-12-08.md)).
- A missing asset referenced only by a `characterVersions` snapshot (such as a historical profile image) is listed by
  key under `"Unknown Asset"` in both partial and full native backup reports, because tab boot does not load snapshots.
  Decision: owner, 2026-12-09 (found-issues review).
- The upstream RisuAI `.bin` export drops `characterVersions` snapshots and `Chat.characterVersionId` pins; a pinned
  chat exports under the head card. Decision: owner, 2026-12-08.
- Realm legacy JSON loads hub resources through `getHubResources` in the tab. A transient fetch failure ends the import.
  A CharX card's embedded `module.risum` uses the tab's `readModule` to store its assets. Decision: Large Asset Import
  and Export, kept limits, [archive](../archived-plan/README.md).
- Without keys, `exportDatabase.ts` `clearAuxiliaryKeys` writes `authRefreshes: []` even when the field is absent;
  absence is not preserved in the upstream export. Decision: Upstream .bin Compatibility S6,
  [archive](../archived-plan/README.md).
- In `exportDatabase.ts` `placeNamedKeys`, a chosen slot whose named credential no longer exists leaves its upstream
  field unreserved, so a later slot can fill it with a different key (a Custom API key only when both slots use the same
  address). Decision: Upstream .bin Compatibility S6, [archive](../archived-plan/README.md).
- `importDatabase.ts` `convertPresets` reports a repaired model-profile reference as `modelPresets[<generated id>]`, so
  an invalid-setting example can contain an opaque id rather than a preset name. Decision: Upstream .bin Compatibility
  S3, [archive](../archived-plan/README.md).
- The RisuRealm terms gate is client-side only: `GET /hub-proxy/*` (unauthenticated) and `POST /api/import/realm` do not
  check `ui.realmTermsAccepted`. Decision: owner, 2026-11-10 (known-issues review): the gate is a notice to the server's
  owner, not a security boundary.
- Upstream backup prepare and Realm import have no client deadline. The waits end on their answer, a network failure, or
  Cancel. Passing `forceRedirect` to `downloadRisuHub` suppresses the initial prepare and commit waits. Commit progress
  still shows a wait with Cancel. Product callers use the visible waits. Decision: Bounded Client Waits D3 and D6,
  [archive](../archived-plan/README.md).

### Gotchas

- Keep the two encoders in `risuSave.ts` equivalent after decoding. Without `--bin`, `util/upstream/checkBinCompat.mjs`
  exercises **both**. `checkEncoder` uses `encodeUpstreamDatabase` directly and `checkExport` runs the export routes,
  including the streaming `writeUpstreamDatabase`. With `--bin`, it checks the supplied archives and skips those
  synthetic runs.
