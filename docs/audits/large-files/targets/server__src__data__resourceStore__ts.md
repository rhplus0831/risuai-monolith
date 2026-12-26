## `server/src/data/resourceStore.ts`

> [!IMPORTANT]
> **Cross-Validation Note**: Canonical proposed path reconciliation (main-agent final review): `server/src/data/storePrimitives.ts` also receives `COUNT_USER_TURNS_SQL` and `STAGED_CHAT_SEQS` from `server/src/data/chatStore.ts` so all 7 files in the `server/src/data/` static value SCC break in one step. See [04-dependency-analysis.md](../04-dependency-analysis.md).

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T1_5000plus`
- **Verdict**: `Partial extraction`
- **Priority**: `P0`
- **Necessity**: **85 / 100** | **Risk**: **73 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                                   | Value                                                                                                                                                                                                             | Source                                                                                                         |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Total lines                              | `5,737`                                                                                                                                                                                                           | `[M]` dossier JSON & `wc` check                                                                                |
| Code / Comment / Blank lines             | `5,703` / `32` / `2`                                                                                                                                                                                              | `[M]` dossier JSON (note: AST script counts JSDoc/block lines differently; file contains extensive docstrings) |
| File size (bytes)                        | `278,018`                                                                                                                                                                                                         | `[M]` dossier JSON                                                                                             |
| Estimated tokens (`bytes / 4`)           | `69,505`                                                                                                                                                                                                          | `[E]` dossier JSON                                                                                             |
| Callable count (all / named)             | `436` / `272`                                                                                                                                                                                                     | `[M]` dossier JSON                                                                                             |
| Functions `>50L` / `>100L` / `>200L`     | `17` / `7` / `2`                                                                                                                                                                                                  | `[M]` dossier JSON                                                                                             |
| Longest function                         | `createResourceStore` (`3,981L`, L1146–5126; factory wrapper, not leaf logic)                                                                                                                                     | `[M]` dossier JSON & source                                                                                    |
| Longest non-wrapper function             | `applyChangesInScope` (`347L`, L2396–2742)                                                                                                                                                                        | `[M]` dossier JSON & source                                                                                    |
| Max cyclomatic complexity                | `39` (`applyChangesInScope`, L2396)                                                                                                                                                                               | `[M]` dossier JSON                                                                                             |
| Avg / Sum cyclomatic complexity          | `3.35` / `911`                                                                                                                                                                                                    | `[M]` dossier JSON                                                                                             |
| Max cognitive complexity                 | `55` (`walkSnapshotFile`, L823–952)                                                                                                                                                                               | `[M]` dossier JSON                                                                                             |
| Max nesting depth                        | `5`                                                                                                                                                                                                               | `[M]` dossier JSON                                                                                             |
| Inner factory decls (dossier)            | `73` entries (`71` distinct — `versionHeads` appears 3x due to 2 TS overloads at L2869–2876 + impl at L2877–2901); dossier stops at L3025 and omits `store` literal methods (L3027–5122) and their nested helpers | `[M]` dossier JSON & source                                                                                    |
| Imports (total / value / type-only)      | `39` / `27` / `12` (unique internal targets: `31` total, `20` value; `7` `node:*` builtins)                                                                                                                       | `[M]` dossier JSON                                                                                             |
| Exports (value / type-only / total)      | `23` / `14` / `37` (incl. `isValidResourceId` re-export, 3 constants, 8 error classes, 11 value functions/factory, 14 types)                                                                                      | `[M]` dossier JSON & source scan                                                                               |
| Fan-in (prod total / prod value / tests) | `89` / `65` / `114` (`97,474` direct test lines, `2,231` direct test cases across all importing tests)                                                                                                            | `[M]` dossier JSON                                                                                             |
| Module mutable bindings                  | `1` genuine `let` (`snapshotIndexes`, L743); `1` `ReadonlySet` (`RETIRED_KINDS`, L178, never mutated)                                                                                                             | `[M]` source inspection                                                                                        |
| Factory closure mutable bindings         | `17` `let` bindings + `12` mutable containers (`Map`/`Set`/`Array`/`AsyncLocalStorage`) + `37` init-block prepared statements (`57` total `db.prepare` calls)                                                     | `[M]` source scan                                                                                              |
| Async / `await` counts                   | `2` / `2` (`searchMessages` L4669 / `await options.yieldTurn()` L4809; `backupTo` L4966 / `await backup(db, file)` L4968)                                                                                         | `[M]` dossier JSON & source                                                                                    |
| Duplicate 8-line windows                 | `1` group (`2` occurrences: L4333 & L4532 — trash admission boilerplate)                                                                                                                                          | `[M]` dossier JSON & source                                                                                    |
| Side-effect indicators                   | `fsCalls: 8`, `consoleCalls: 5`, `tryCatchBlocks: 31`, `fetchCalls: 0`, `timers: 0`, `storageDom: 0`, `unsafeHtml: 0`, `todoFixme: 0`                                                                             | `[M]` dossier JSON                                                                                             |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                       | Line range(s) | Key symbols / functions                                                                                                                                                                                                                                                                                                                                                                                                 | Approx. lines | Evidence |
| ---------------------------------------------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------- |
| Imports & module header                                                                              | L1–150        | 31 internal modules + 7 `node:*` builtins                                                                                                                                                                                                                                                                                                                                                                               | ~150          | `[M]`    |
| Schema SQL, constants, error classes, types & `nextRevision`                                         | L152–555      | `SCHEMA_VERSION`, `STORE_TABLES_SQL`, `NOT_A_RESOURCE_DATABASE`, `RETIRED_KINDS`, `DELETION_LIMITS`, `NORMALIZATION_VERSION`, `BUSY_TIMEOUT_MS`, `PATCH_BASES_*`, 8 error classes, `nextRevision`, `ResourceBatchOperation`, `AppliedChanges`, `CheckpointTransaction`, `ReadRefsOptions`, `PatchBase`, `ChangeAccumulator`, `coalescedChat`, `TransactionBody`                                                         | ~404          | `[M]`    |
| Snapshot validation, legacy migrations, read/write/staging & stamp (top half)                        | L557–1130     | `snapshotRows`, `snapshotTableGroup`, `characterTtsRewrites`, `supaMemoryPromptRewrites`, `legacyRewrites`, `snapshotIndexes`, `snapshotIndexDefinitions`, `checkSnapshotExpressions`, `walkSnapshotFile`, `readSnapshotFile`, `writeValidatedStore`, `omittedStagedRebuilds`, `assertStagedFileStat`, `assertStagedHeader`, `normalizationStamp`                                                                       | ~574          | `[M]`    |
| Factory bootstrap, prepared SQL & startup normalization                                              | L1146–1445    | `createResourceStore`, `pendingPluginStorageDeletion`, 37 prepared statements, `deleteRetiredKinds`, `materializeSingletons`, `keepLongerLimits`, `writeNormalizationStamp`, `normalizeRecords`, `migrateLegacyRecords`, `normalizeStoredRecords`, `openChatSchema`, `changes` table                                                                                                                                    | ~300          | `[M]`    |
| Replay cache, transaction/notice queues & feed publishing                                            | L1446–1911    | `replayPayloads`, `retainPayload`, `cursor`, `transactionScope`, `checkpointCallbackScope`, `sourceGenerations`, `beginTransaction`, `commitTransaction`, `rollbackTransaction`, `notifyListeners`, `deliverInvalidations`, `changeAccumulator`, `mergeChanges`, `budgetedEntries`, `recordResource`, `recordChat`, `recordStreaming`, `recordOrder`, `recordCharacterCascade`, `deleteCharacterVersions`, `publishing` | ~466          | `[M]`    |
| Sub-store wiring, server-owned character fields, guards & reroll helpers                             | L1912–2228    | `parseToken`, `createMemoryTables`, `createCheckpointTables`, `createChatTables`, `ownCharacterTrashTime`, `ownCharacterVersions`, `withServerFields`, `normalizeWriteInput`, `characterTrashed`, `assertCharacterVersionOwner`, `assertOpen`, `assertWritable`, `atomically`, `settleReroll`, `writePatch`, `patchBases`, `patchBase`, `rememberPatchBase`, `readOne`, `readKind`, `readPinnedName`                    | ~317          | `[M]`    |
| Structured memory projection overlay & `readNamed`                                                   | L2230–2390    | `projectsMode`, `storedChatProjects`, `overlaysMemoryProjection`, `sealedMemoryProjection`, `unprojectedChats`, `overlayMemoryProjection`, `readNamed` (incl. inline batched collection projection L2330–2372)                                                                                                                                                                                                          | ~161          | `[M]`    |
| Atomic batch writer & synchronous transaction runner                                                 | L2391–2788    | `applyChangesInScope` (347L, incl. `runCheckpointCallback`), `transactionInScope`, `assertEpochNow`                                                                                                                                                                                                                                                                                                                     | ~398          | `[M]`    |
| Plugin storage pruning/reconciliation & `dataHealth` wiring                                          | L2790–2856    | `pruneOwnedStorage`, `reconcilePluginStorageInTransaction`, `createDataHealthAdapter`                                                                                                                                                                                                                                                                                                                                   | ~67           | `[M]`    |
| Character version mutation helpers                                                                   | L2858–3025    | `VersionHead`, `versionHeads` (2 overloads + impl), `versionChangeHeld`, `listedVersions`, `replaceHeadCard`                                                                                                                                                                                                                                                                                                            | ~168          | `[M]`    |
| `store` façade: plugin uninstall, WAL/vacuum, meta accessors                                         | L3027–3145    | `dataHealth`, `reconcilePendingPluginStorageDeletions`, `deletePluginAndOwnedStorage`, `checkpointWal`, `incrementalVacuum`, `epoch`, `writeCount`, `durableWriteCount`, `storageDirectory`                                                                                                                                                                                                                             | ~119          | `[M]`    |
| Asset & inlay reference SQL scan                                                                     | L3147–3232    | `readAssetReferenceText` (hardcodes `resources`, `chatMetadata`, `messages`, `memory_*`, `memory_staged_*`, `chatRerollAttempts`, `chatCheckpoints`, `checkpointPages`)                                                                                                                                                                                                                                                 | ~86           | `[M]`    |
| `store.checkpoints` & `store.memory` (incl. `chapters`, `rebuild`, projections, health)              | L3234–3711    | `checkpoints.{save,list,rename,delete,compose,cardForLoad,readMemory,readPolicy,writePolicy,sweep}`, `memory.{write,appendRun,chapters,forEachEvent,readProjection,readProjectionRevisions,readHealth,readWriterSettings,rebuild,...}`                                                                                                                                                                                  | ~478          | `[M]`    |
| Resource/character reads, `readKinds`, `readRefs`, `readRefsWithinBudget`, `put`, `delete`           | L3713–4112    | `assertEpoch`, `revisionOf`, `get`, `activeCharacters`, `readCharacterName`, `readCharacter`, `readKinds`, `readRefs`, `readRefsWithinBudget`, `put`, `delete`                                                                                                                                                                                                                                                          | ~400          | `[M]`    |
| Revision listing, replay (`listChanges`), source generation & listeners                              | L4114–4281    | `listChatRevisions`, `listRevisions`, `cursor`, `listChanges`, `readChatSource`, `chatSourceGeneration`, `onChatInvalidated`, `onMessagesChanged`, `withdrawals`, `onWithdrawn`, `chatRevision`                                                                                                                                                                                                                         | ~168          | `[M]`    |
| Character trash, character versions & chat trash APIs                                                | L4283–4590    | `expiredTrashedCharacters`, `changeCharacterTrash`, `mergeCharacterVersion`, `activateCharacterVersion`, `deleteCharacterVersion`, `chatTrashState`, `expiredTrashedChats`, `changeChatTrash`                                                                                                                                                                                                                           | ~308          | `[M]`    |
| Chat read passthroughs & async `searchMessages`                                                      | L4592–4818    | `messagesLocked`, `readRecentMessages`, `readMessagesById`, `readRecentHistory`, `readMessageIndexes`, `readMessageEvidence`, `countUserTurns`, `chatSummary`, `chatMeta`, `searchMessages`                                                                                                                                                                                                                             | ~227          | `[M]`    |
| Reroll helpers, `applyChanges`, `publishStreaming`, `transaction`, `backupTo`, `replaceAll`, `close` | L4820–5126    | `readKindRevisions`, `prepareRerollRollback`, `settleRerollAttempt`, `dropRerollAttempts`, `applyChanges`, `publishStreaming`, `transaction`, `backupTo`, `replaceAll`, `close`                                                                                                                                                                                                                                         | ~307          | `[M]`    |
| Record patch & feed-patch diff engine (bottom half)                                                  | L5128–5532    | `preparePatch`, `cutRecord`, `patchBaseUnits`, `dictionaryParts`, `patchParts` (168L), `canonicalPart`, `storedParts`, `defineField`, `feedPartsPatch`, `feedPatch`, `copyFeedPatch`                                                                                                                                                                                                                                    | ~405          | `[M]`    |
| Snapshot header helpers (split from L557–1130!)                                                      | L5534–5593    | `isPositiveSafeInteger`, `snapshotTableColumns`, `assertSnapshotHeader`                                                                                                                                                                                                                                                                                                                                                 | ~60           | `[M]`    |
| JSON serialization, depth validation & SQLite connection bootstrap                                   | L5595–5737    | `normalizeInput`, `serialize`, `stringifyStored`, `readStored`, `rejectNonFiniteNumber`, `assertStoredJson`, `isThenable`, `initialize`                                                                                                                                                                                                                                                                                 | ~143          | `[M]`    |

`[J]` This file combines **10+ distinct concerns** across **4 `docs/structure/` owners** (`server-resources`, `structured-memory/projection`, `structured-memory/store`, `live-update-feed`) plus snapshot/restore validation (`server-backups`), asset reference scanning (`assets`), legacy credential/preset migrations, plugin uninstall reconciliation, async message search, and a pure incremental JSON patch engine. Worse, top-level snapshot helpers are physically split across L557–1130 and L5534–5593 on opposite sides of the 3,981-line factory.

### 3. Internal Call Structure & External Dependencies

- **Internal cluster flow** `[M]`:
  - `createResourceStore` (L1146–5126) is the central hub calling leaf error classes, `nextRevision`, `coalescedChat`, `legacyRewrites`, `assertStagedFileStat`, `assertStagedHeader`, `normalizationStamp`, the patch engine (`preparePatch`..`feedPatch`), `normalizeInput`, `serialize`, `isThenable`, and `initialize`.
  - Top-level `walkSnapshotFile` (L823–952) calls `assertSnapshotHeader` (L5553), `checkSnapshotExpressions` (L763 -> `snapshotIndexDefinitions` L746), `legacyRewrites` (L739 -> `characterTtsRewrites` L658 + `supaMemoryPromptRewrites` L704), `snapshotRows` (L565), `isPositiveSafeInteger` (L5534), `normalizeInput` (L5601), `serialize` (L5614), and delegates to `walkChatSnapshot`, `walkCheckpointSnapshot`, and `walkMemorySnapshot`.
  - Inside the factory, `applyChangesInScope` (L2396), `put` (L4004), `delete` (L4080), `changeCharacterTrash` (L4311), `changeChatTrash` (L4516), `replaceHeadCard` (L2940), `deletePluginAndOwnedStorage` (L3033), and `store.memory`/`store.checkpoints` mutations all converge on `beginTransaction`/`commitTransaction`/`rollbackTransaction`, `publishing`, `record*`, `noteWithdrawal`, `recordInvalidation`, and `countWrite`.
  - `commitTransaction` (L1597) reaches **forward** into a late-bound `let reconcilePluginDeletions` (L1596, assigned at L5123 to `reconcilePluginStorageInTransaction` at L2824).
- **Key fan-out (`31` internal targets, `20` value)** `[M]`:
  - `server/src/data/`: `chatStore.ts` (val), `memoryStore.ts` (val), `checkpointStore.ts` (val), `dataHealth.ts` (val), `migrations/characterTtsCredentials.ts` (val), `recordPatchText.ts` (val), `sqliteMaintenance.ts` (val), `withdrawals.ts` (val), `changeFeed.ts` (type), `kinds.ts` (type), `restore/stageValidatedSnapshot.ts` (type).
  - `server/src/jobs/`: `effectiveCharacter.ts` (val: `overlayPinnedVersion`), `generationLock.ts` (type: `MessageGuard`).
  - `shared/`: 11 value (`characters`, `characterVersions`, `chatMemory`, `greetings`, `hypaV3Presets`, `jobs`, `lore/overrides`, `recordPatch`, `resources`, `structuredMemory`, `valueKinds`) + 7 type (`buildInfo`, `chats`, `database`, `events`, `memory`, `messageSearch`, `pluginUninstall`).
  - External builtins (`7`): `node:async_hooks`, `node:crypto`, `node:fs`, `node:path`, `node:sqlite`, `node:url`, `node:util`.
- **Key fan-in (`89` prod, `65` value, `114` tests)** `[M]`:
  - Core server wiring: `server/src/app.ts`, routes (`resources`, `resourceBoot`, `events`, `backups*`, `characterTrash`, `characterVersions`, `chatHistory`, `chatTrash`, `dynamicSection`, `generations`, `llm`, `llmSecrets`, `memoryTasks`, `messageSearch`, `ooc`, `pluginUninstall`, `remoteCommands`, `structuredMemory`, `transform`, `translate`), jobs (`chatBinding`, `chatResult`, `generationJobs`, `jobScope`, `runSetup`), MCP (`internal`, `jobTools`, `registry`), prompt/memory writers (`displayScope`, `memoryTasks`, `structured/*`, `transform`), translation (`runner`), normalizers (`normalize/*` import `ResourceValidationError`/`isValidResourceId`).
  - Value export consumer check `[M]`: `isValidResourceId` (54 prod files), `ResourceValidationError` (31), `serialize` (21), `ResourceConflictError` (15), `ResourceEpochError` (9), `ResourceBatchConflictError` (7), `ResourceStoreClosedError` (6), `nextRevision` (6), `createResourceStore` (4), `writeValidatedStore` (4), `snapshotRows` (3), `snapshotTableGroup` (3), `readSnapshotFile` (3), `NOT_A_RESOURCE_DATABASE` (2), `BUSY_TIMEOUT_MS` (2), `omittedStagedRebuilds` (2), `CommittedWriteError` (1), `MessageSearchEpochError` (1), `assertStagedFileStat` (1). `NORMALIZATION_VERSION`, `JobTokenError`, `walkSnapshotFile`, `normalizationStamp` have `0` external prod importers (`total` 3, 3, 1, 3 — used internally and/or by tests).
- **SCC membership & exact value edges** `[M]`:
  - **7-file static value SCC**: `chatStore.ts`, `chats.ts`, `checkpointStore.ts`, `dataHealth.ts`, `memoryStore.ts`, `resourceStore.ts`, `snapshots.ts`.
  - **31-file any-edge SCC** (adds `kinds.ts`, `normalize/*`, `requestHistory.ts`, `stageValidatedSnapshot.ts`, `withdrawals.ts`, `assetThumbnails.ts`, `jobs/{chatBinding,effectiveCharacter}.ts`, `llm/*`, `routes/storage.ts`).
  - **Critical finding** `[M]`: Every single one of the other 6 files in the 7-file static value SCC imports `resourceStore.ts` **exclusively for pure leaf primitives** (plus `import type { ResourceStore }` in `dataHealth.ts` and `snapshots.ts`):
    - `chats.ts` (L13): `isValidResourceId`, `ResourceValidationError`
    - `chatStore.ts` (L80): `isValidResourceId`, `nextRevision`, `NOT_A_RESOURCE_DATABASE`, `ResourceValidationError`, `serialize`, `snapshotRows`, `snapshotTableGroup`
    - `checkpointStore.ts` (L46): `isValidResourceId`, `nextRevision`, `ResourceConflictError`, `ResourceValidationError`, `serialize`, `snapshotRows`, `snapshotTableGroup`
    - `memoryStore.ts` (L69): `isValidResourceId`, `nextRevision`, `ResourceConflictError`, `ResourceValidationError`, `serialize`, `snapshotRows`, `snapshotTableGroup`
    - `dataHealth.ts` (L12): `nextRevision`, `ResourceValidationError`, `type ResourceStore`
    - `snapshots.ts` (L10): `ResourceValidationError`, `type ResourceStore`
  - `[J]` This makes the 7-file static value SCC completely accidental and cleanly breakable in a single leaf extraction (`storePrimitives.ts`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level state** `[M]`:
  - `snapshotIndexes` (L743): `let` cache lazily built once in `snapshotIndexDefinitions()` (L746–757) from an in-memory `DatabaseSync(":memory:")` running `CHAT_TABLES_SQL + CHAT_OPEN_SCHEMA_SQL + snapshotRunIndexesSql()`.
  - `RETIRED_KINDS` (L178): `ReadonlySet<string>` containing `"customSidebarItems"` (flagged as mutable container by AST script, never mutated).
- **Factory closure mutable state (17 `let` + 12 mutable containers + 37 prepared statements)** `[M]`:
  - Store identity & lifecycle: `epoch` (L1192), `closed` (L1414), `writeCount` (L1421), `hasPendingPluginDeletions` (L1201), `reconcilePluginDeletions` (L1596 — late-bound callback).
  - Replay cache: `replayPayloads` (`Map`, L1463, capped at `4,096` entries / `2 MiB` at L1475), `replayBytes` (L1464).
  - Transaction & callback guards: `transactionState` (L1488), `transactionScope` (`AsyncLocalStorage`, L1493), `checkpointCallbackScope` (`AsyncLocalStorage`, L1495).
  - Notice & source-generation queues: `sourceGenerations` (`Map`, L1507), `lastSourceGeneration` (L1508), `baseSourceGeneration` (L1509), `transactionInvalidations` (L1515), `transactionChanges` (L1518), `invalidationListeners` (`Set`, L1519), `pendingInvalidations` (array, L1521), `transactionMessageChanges` (L1523), `messageChangeListeners` (`Set`, L1524), `pendingMessageChanges` (array, L1526), `transactionWithdrawals` (L1528), `withdrawalListeners` (`Set`, L1529), `pendingWithdrawals` (array, L1530), `withdrawalCount` (L1531), `deliveringInvalidations` (L1532), `publishingDepth` (L1537), `publishingScope` (L1691).
  - Caches: `patchBases` (`Map`, L2132, max 4 entries / 64M est. UTF-16 units), `unprojectedChats` (`Set`, L2265 — deduplicates warning logs).
- **Persistent I/O & side effects** `[M]`:
  - Single-process `node:sqlite` `DatabaseSync` connection with `journal_mode=WAL`, `synchronous=FULL` (or `NORMAL` by option), `busy_timeout=5000`, `foreign_keys=ON`, incremental auto-vacuum (`initialize`, L5692–5737).
  - Direct filesystem calls: `mkdirSync` (L1190), `closeSync`/`openSync(..., "wx")` (L1037), `lstatSync` (L5005), `backup(db, file)` (L4968), `ATTACH DATABASE ... ?mode=ro&immutable=1` (L5012).
  - `console.warn`/`console.error` (5 calls: L1653, L2063, L2285, L2365, L5083).
  - Security/ownership boundaries: `llmSecrets`/`secrets` reject patches via `kind.project || kind.prepareWrite` (L5135) and are excluded from feed diffs (`HIDDEN_HYDRATION_KINDS`, L5453, L5519); server owns character `trashTime` (`ownCharacterTrashTime`, L1953) and `versions` (`ownCharacterVersions`, L1964); `store.memory.rebuild` and `applyChanges` enforce `epoch` and `jobToken`.
- **Minor cleanup asymmetry found** `[M]`: `close()` (L5111–5122) clears `patchBases`, `sourceGenerations`, `invalidationListeners`, and `messageChangeListeners`, **but omits `withdrawalListeners.clear()`** (also leaves `unprojectedChats`, `replayPayloads`, and pending arrays uncleared).
- **Clock inconsistency found** `[M]`: `changeChatTrash` (L4581) calls `Date.now()` directly instead of the injected `now()` clock used by `changeCharacterTrash` (L4369), `ownCharacterTrashTime` (L1956), `replaceHeadCard` (L2997), and `replaceAll` (L5047).

### 5. Async Processing, Execution Order & Data Consistency

- **Synchronous write invariant** `[M]`: All mutations execute synchronously under `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`. Both `transactionInScope` (L2756–2767) and `runCheckpointCallback` (L2531–2549) reject returned thenables (`isThenable`, L5678) and wrap execution in `AsyncLocalStorage` (`transactionScope`, `checkpointCallbackScope`) so escaped async continuations/timers throw instead of autocommitting after rollback.
- **Publication & notice ordering** `[M]`:
  - `publishing` (L1862–1911) tracks `publishingDepth` and `publishingScope` (with nested `committed` accumulators preserved if an enclosing write throws).
  - Only the outermost scope applies `budgetedEntries` (`MAX_FEED_PUBLICATION_PATCH_BYTES`, L1740), calls `retainPayload`, and emits a single `change` frame with `changes.cursor` (captured at `COMMIT`, L1608–1610).
  - `deliverInvalidations` (L1665–1685) waits until `publishingDepth === 0` and drains strictly in order: `pendingWithdrawals` -> `pendingInvalidations` -> `pendingMessageChanges`, preventing nested re-entrant delivery.
- **Data consistency mechanisms** `[M]`:
  - Opaque revision token `<epoch>:<seq>:<revision>` prevents cross-restore and cross-incarnation stale writes (`parseToken`, L1913; `nextRevision`, L331).
  - `applyChangesInScope` (L2396–2742) validates all ops, rejects deleting a character while also mutating its chats or `characterVersions`, settles interrupted rerolls (`settleReroll` before or after write depending on `writtenOver`, L2474–2488, L2734–2736), checks `characterLocked`/`characterTrashed`/job tokens before revision checks, runs `inTransaction.{before,after}` hooks synchronously, and records `durableWriteCount` + `changes` rows + retention pruning inside the committing transaction.
  - `replaceAll` (L5002–5109) re-checks `lstat` + staged header, attaches `staged` read-only, preserves longer `DELETION_LIMITS` (`keepLongerLimits`, L1317), refreshes valid character `trashTime` to `now()` (keeping `0` and removing invalid marks), explicitly deletes any legacy `memory_staged_*`/`memory_rebuilds` rows, copies chats/memory/checkpoints through temporary seq maps, swaps epoch/stamp/durable count atomically, detaches in `finally`, and clears process-local caches/emits `{ type: "epoch" }` strictly after `COMMIT`.
- **Two async entry points** `[M]`:
  - `searchMessages` (L4669–4818): yields between synchronous SQLite batches via `options.yieldTurn()`, checks `assertOpen()`, `options.between?.()`, `options.signal?.throwIfAborted()`, and `epoch !== startEpoch` (`MessageSearchEpochError`) after every yield. Refuses to start inside a transaction (`db.isTransaction`).
  - `backupTo` (L4966–4975): runs `node:sqlite` online `backup(db, file)`, then opens the copy to switch `journal_mode = DELETE` (self-contained file).

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Churn metrics** `[M]` (dossier JSON; baseline `433a985e0d`, last touch `a25d8ac7d` on 2026-12-25):
  - `30d`: **69 commits** (`+2,207 / -545`, net **`+1,662`**, churn `2,752`).
  - `90d`: **150 commits** (`+7,431 / -1,694`, net **`+5,737`**, churn `9,125`).
  - `100c` (last 100 repo commits): `1` commit (`+8 / -3`, net `+5`).
  - `cochangeDistinct90d`: **701 distinct files** co-changed in 90 days!
- **Top co-changed files (90d)** `[M]`:
  1. `server/src/data/chatStore.ts` (`60`)
  2. `docs/structure/self-host-server.md` (`41`)
  3. `server/src/data/memoryStore.ts` (`32`)
  4. `docs/structure/server-resources.md` (`29`)
  5. `src/lang/en.ts` (`26`)
  6. `server/src/app.ts` (`24`)
  7. `docs/structure/persistence.md` (`22`), `server/src/tests/resourceStore.test.ts` (`22`), `shared/resources.ts` (`22`)
  8. `docs/structure/structured-memory/records.md` (`21`)
  9. `src/ts/storage/resourceSync.svelte.ts` (`20`)
  10. `server/src/routes/structuredMemory.ts` (`19`)
- `[J]` Almost every backend feature touching persistence, sync, structured memory, trash, versions, rerolls, assets, or migrations collides on `resourceStore.ts` + `chatStore.ts` + `memoryStore.ts`. The 60x co-change with `chatStore.ts` and 701 distinct co-changed files make this the single highest parallel-development merge-conflict hotspot in `server/`.

### 7. Duplication, Dead Code & Over-Abstraction

- **Verified dossier `internalDuplicates8Line`** `[M]`:
  - `L4333` (`changeCharacterTrash`) and `L4532` (`changeChatTrash`): verified identical 8-line base-token/incarnation/delete-revision check (`!base || base.seq !== row.seq || base.revision > row.revision || (action === "delete" && revision !== current)`), plus mirrored `notTrashed`, `purge`, `generating`, and idempotent trash/restore branching across L4311–4382 and L4516–4590.
- **Verified additional duplication not caught by 8-line window** `[M]`:
  - **Projection overlay warning & sealing**: `overlayMemoryProjection` (L2272–2288) and the inline batched collection loop in `readNamed` (L2330–2372) duplicate `unprojectedChats` try/catch warning formatting and `sealHypaV3Data(projectChatMemory(...))` logic.
  - **Plugin installed-set & owned-namespace filter**: `pruneOwnedStorage` (L2790–2823) and `removedStorageKeys` inside `deletePluginAndOwnedStorage` (L3063–3090) repeat reading `plugins` as an array, building `installed`, and checking `!key.includes("\u0000") && ...` / `key.split("\u0000", 1)[0]`.
- **Verified `unreferencedPrivateTopLevel`** `[M]`: `[]` (none).
- **Dead / unused-in-prod & doc-noted paths** `[M]`:
  - `store.memory.pruneTrashedPages` (L3331–3338): zero prod callers (only `storageGc.test.ts:587-595`; already noted as a gotcha in `docs/structure/structured-memory/store.md:193`).
  - `walkSnapshotFile`, `normalizationStamp`, `NORMALIZATION_VERSION`, `JobTokenError`: `0` external prod importers (internal or test exports — keep exported as part of the module contract/tests).
- **Indirection / operational quirk** `[M]`:
  - Late-bound `let reconcilePluginDeletions` (L1596, called inside every `commitTransaction()` at L1598, assigned at L5123). If a queued plugin name remains installed, `hasPendingPluginDeletions` stays `true` (L2834) and `reconcilePluginStorageInTransaction()` re-queries `pendingPluginStorageDeletion` and `store.get(plugins)` on **every subsequent commit**.
  - Thin passthrough facades (`store.checkpoints.*` L3234–3320, `store.memory.chapters.*` L3436–3471, chat read passthroughs L4596–4652) are **appropriate** boundary wrappers enforcing `assertOpen()`/`assertWritable()`/`assertEpochNow()`/`countWrite()`, not over-abstraction.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage**: **Not measured (no coverage run in scope).**
- **Direct importing tests** `[M]`: `114` test files (`97,474` total lines, `2,231` test cases). Key suites verified:
  - `server/src/tests/resourceStore.test.ts` (`2,248L`, `53` cases): replay cursors/pruning, durability pragmas, revision tokens, kinds/singletons, `readKinds`/`readRefs`/`applyChanges`, snapshots/retired kinds/`backupTo`/`replaceAll`, `serialize` edge cases (depth 256/257, non-finite, `Number` box bigint), `transaction` thenable/timer/compile-time checks, field/nested/item patches, staged file stat, `readAssetReferenceText`, character trash cascade, budgeted `chatSummaries` & batched collection projections.
  - `resourcePatchParts.test.ts` (`946L`, `18` cases; includes `slow` production cache-budget test).
  - `normalizationPass.test.ts` (`1,236L`, `32` cases), `rerollRecovery.test.ts` (`733L`, `21` cases), `messageSearch.test.ts` (`1,145L`, `32` cases), `snapshots.test.ts` (`952L`, `23` cases), `backups.snapshots.test.ts` (`774L`, `15` cases), `chatSourceGeneration.test.ts` (`571L`, `15` cases), `withdrawals.test.ts` (`328L`, `4` cases), `resources.test.ts` (`885L`, `24` cases), `resourcesChats.test.ts` (`1,045L`, `17` cases), `changeFeed.test.ts` (`22` cases), `changeFeed.patches.test.ts` (`13` cases), `dataHealth.test.ts` (`17` cases), `assetLifecycle.test.ts` (`41` cases).
- **Indirect route/integration tests verified via `rg`** `[M]`:
  - `mergeCharacterVersion`, `activateCharacterVersion`, `deleteCharacterVersion` have `0` direct unit calls on `store.*` — covered via `server/src/routes/characterVersions.ts` in `characterVersions.test.ts` (`886L`, `12` cases).
  - `deletePluginAndOwnedStorage` tested in `storageGc.test.ts` (L951, L977, L1044) and via `routes/pluginUninstall.ts` in `pluginUninstall.test.ts` (`185L`, `2` cases).
  - `changeCharacterTrash` / `changeChatTrash` / `expiredTrashed*` covered in `characterTrash.test.ts` (`5`), `characterTrashPurge.test.ts` (`9`), `chatTrash.test.ts` (`6`), `chatTrashPurge.test.ts` (`8`).
  - `activeCharacters` (`mcp/internal.ts:245`), `listChatRevisions` (`routes/resourceBoot.ts:196`), `durableWriteCount` (`snapshots.ts:180,412`), `prepareRerollRollback`/`settleRerollAttempt` (`jobs/generationJobs.ts:2447,3048`), `reconcilePendingPluginStorageDeletions` (`app.ts:667`), `assertStagedFileStat` (`restore/stageValidatedSnapshot.ts:77`) are covered indirectly.
- **Explicitly untested / thin risky paths** `[M]`/`[J]`:
  - `reconcilePendingPluginStorageDeletions` (maintenance path) has `0` direct test hits (and no test verifying commit-time re-query behavior when a pending plugin name is reinstalled).
  - `close()` listener cleanup (`withdrawalListeners` omission) has no dedicated assertion.
  - `changeChatTrash` timestamp uses `Date.now()` instead of injected `now()`, making deterministic clock-injection tests (`V3`) impossible for chat trash timestamps without faking global time.
  - `patchParts` fallback branches (`toJSON` field/result, `dictionaryParts` failure on malformed nested JSON, non-plain-object normalized output) and `replaceAll` `DETACH` failure / mid-restore rollback leaving `hasPendingPluginDeletions` intact warrant targeted tests before extraction.
  - `characterTtsRewrites` / `supaMemoryPromptRewrites` / `checkSnapshotExpressions` have `0` direct unit hits (covered only through full snapshot/open tests).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost**: `~69,505` estimated tokens `[E]` (`278,018` bytes, `5,737` lines). Exceeds single `read_file` limits (800L / 46 KB) by **8x+**, spans **4 guides** in `docs/structure/ownership.json:108-127`, scatters top-level helpers on both sides of a `3,981L` factory (L557–1130 vs L5128–5737), and hides 60+ `store` methods outside the AST dossier's `innerFactoryDecls` window.
- **Owning guide checks** (read via `node util/docsRead.mjs`):
  - `docs/structure/server-resources.md` (`35,945` bytes): **Mostly accurate**, minor omissions:
    - `Store tables` (`server-resources.md:275`), `Store connection` (`:331`), `Plugin uninstall store side` (`:206`), `Character trash store side` (`:217`), `Character version store side` (`:236`), `Known Hazards` (`:452`) match the implementation accurately (`STORE_TABLES_SQL` L158, `reconcilePluginStorageInTransaction` L2824 / `app.ts:667`, `ownCharacterTrashTime` L1953, `ownCharacterVersions` L1964, `replaceHeadCard` L2940).
    - `Process memory` (`server-resources.md:340-348`) matches `retainPayload` (`4,096` / `2 MiB`, L1475) and listeners, **but omits `unprojectedChats` (L2265) and `hasPendingPluginDeletions` (L1201)**.
    - `Files > Store and chats` (`server-resources.md:14-18`) does not list `searchMessages`, `readAssetReferenceText`, `backupTo`, `listChanges`, or `replaceHeadCard` explicitly (covered only indirectly in sub-flows).
  - `docs/structure/structured-memory/projection.md` (`15,538` bytes): Accurate on `sealedMemoryProjection`, `overlayMemoryProjection`, `readProjection`, `readProjectionRevisions`; **does not mention** the duplicated inline batch collection projection loop in `readNamed` (L2330–2372).
  - `docs/structure/structured-memory/store.md` (`14,683` bytes): Accurate on `store.memory.write` (L3390–3421), `store.memory.chapters` (L3436–3471), and the `pruneTrashedPages` gotcha (`:193`, matches L3331–3338).
  - `docs/structure/live-update-feed.md` (`15,410` bytes): Accurate on `publishing` (L1862), `budgetedEntries` (L1740), `coalescedChat` (L528), `recordChat` (L1792), and `retainPayload` (L1466).
- **Verified stale/incomplete docstrings in `resourceStore.ts` itself** `[M]`:
  - `beforeChatLoss` option (L1168–1174) omits `changeCharacterTrash("delete")`, which calls `chatTables.deleteCharacter(id)` (L4363).
  - `overlaysMemoryProjection` docstring (L2241–2244) says "has whole chats to answer", omitting `chatCollections`.
  - `docs/structure/test-harness.md:357` references `server/src/data/resourceStore.ts` as the trigger for the `slow` `resourcePatchParts.test.ts` budget test (must be updated if `recordPatchEngine.ts` is extracted).

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Partial extraction`** (NOT a rewrite and NOT line-count dogma). `resourceStore.ts` should remain the single cohesive SQLite store façade and exclusive owner of `db`, `epoch`, transaction/AsyncLocalStorage boundaries, publishing depth, and commit-ordered notice delivery. Extracting **7 cohesive, independently testable modules** aligned with existing `server/src/data/` conventions (`createDataHealthAdapter`, `recordPatchText.ts`, `sqliteMaintenance.ts`, `migrations/`) eliminates the entire 7-file static value SCC, isolates pure validation/patching/snapshot logic from live DB state, removes the late-bound `reconcilePluginDeletions` forward reference, and shrinks the core store from `5,737L` to `~3,750–3,850L` `[E]`.

- **Extractable Units (Functions, Types, Responsibilities)**:
  1. **`server/src/data/storePrimitives.ts`** (~320L — leaf module, breaks the 7-file SCC)
     - Moves: `NOT_A_RESOURCE_DATABASE`, `NORMALIZATION_VERSION`, `BUSY_TIMEOUT_MS`, `MAX_JSON_DEPTH`, 8 error classes (L218–321), `StoredResource`, `nextRevision` (L331–337), `isValidResourceId` re-export, `TransactionBody` (L550–555), `snapshotRows` (L565–594), `snapshotTableGroup` (L602–646), `isPositiveSafeInteger` (L5534–5536), `normalizeInput`, `serialize`, `stringifyStored`, `readStored`, `rejectNonFiniteNumber`, `assertStoredJson`, `isThenable` (L5601–5684).
     - **Why `snapshotRows`/`snapshotTableGroup` belong here**: `chatStore.ts`, `checkpointStore.ts`, and `memoryStore.ts` all import them as values; placing them in `storeSnapshot.ts` would create a new 4-file value cycle.
  2. **`server/src/data/storeSnapshot.ts`** (~630L — snapshot validation, staging, legacy migrations, schema bootstrap)
     - Moves: `SCHEMA_VERSION`, `STORE_TABLES_SQL`, `RETIRED_KINDS`, `ValidatedSnapshot`, `SnapshotSink`, `LegacyRewrite`, `ttsFields`, `characterTtsRewrites`, `supaMemoryPromptRewrites`, `legacyRewrites`, `snapshotIndexes`, `snapshotIndexDefinitions`, `checkSnapshotExpressions`, `walkSnapshotFile`, `readSnapshotFile`, `writeValidatedStore`, `omittedStagedRebuilds`, `assertStagedFileStat`, `assertStagedHeader`, `normalizationStamp`, `snapshotTableColumns`, `assertSnapshotHeader`, `initialize` (L157–179, L361–382, L648–1130, L5539–5593, L5692–5737).
     - Re-unifies the currently split top/bottom snapshot helpers in one file.
  3. **`server/src/data/recordPatchEngine.ts`** (~430L — pure incremental JSON patch & feed-patch diff engine + LRU cache)
     - Moves: `PATCH_BASES_*` (L200–212), `PreparedPatch`, `FieldPatchBase`, `PatchBase`, `PatchedParts` (L477–495), `preparePatch`..`copyFeedPatch` (L5128–5532), plus a cohesive `createPatchBaseCache(maxUnits)` helper replacing the inline `patchBases` Map management (`patchBase`, `rememberPatchBase`, `clear`, `delete`).
     - Zero SQLite dependency; mirrors sibling `server/src/data/recordPatchText.ts`.
  4. **`server/src/data/pluginStorageOps.ts`** (~150L — adapter following `createDataHealthAdapter`)
     - Moves: `pendingPluginStorageDeletion` table DDL/state (`hasPendingPluginDeletions`), shared installed-plugin/owned-namespace predicate helper (deduplicating L2790–2823 and L3063–3090), `pruneOwnedStorage`, `reconcilePluginStorageInTransaction`, `reconcilePendingPluginStorageDeletions`, `deletePluginAndOwnedStorage`.
     - Eliminates the late-bound `let reconcilePluginDeletions` forward reference (L1596/L5123) and 5 scattered `hasPendingPluginDeletions` sync sites.
  5. **`server/src/data/characterVersionOps.ts`** (~280L — adapter following `createDataHealthAdapter`)
     - Moves: `VersionHead`, `versionHeads`, `versionChangeHeld`, `listedVersions`, `replaceHeadCard` (L2858–3025), `mergeCharacterVersion`, `activateCharacterVersion`, `deleteCharacterVersion` (L4384–4495).
     - Narrow `hooks` object injects `transaction`, `assertEpochNow`, `put`, `delete`, `recordChat`, `countWrite`, `now`, `cardChats`, `writeCardChats`, `characterLocked`, `rebuilding`, `assertId`.
  6. **`server/src/data/resourceTrashOps.ts`** (~200L — adapter following `createDataHealthAdapter`)
     - Moves: `expiredTrashedCharacters`, `changeCharacterTrash` (L4283–4382), `chatTrashState`, `expiredTrashedChats`, `changeChatTrash` (L4497–4590), plus a shared `checkTrashRevision` helper eliminating the verified L4333/L4532 duplicate and fixing `Date.now()` -> `now()` at L4581.
  7. **`server/src/data/messageSearch.ts`** (~230L — standalone async search coordinator)
     - Moves: `PLAYGROUND_CHARACTER_ID`, `MessageSearchLimits`, `MessageSearchOutcome`, search prepared statements (`selectSearchCharacter`, `selectCharactersNamed`, `selectSearchVersions`, `selectSearchVersionName`), `readPinnedName` (L2203–2228), `searchMessages` (L4669–4818). Injects `getEpoch()` (live closure getter), `assertOpen()`, `isInTransaction()`, `chatTables`, `kinds`, `token`.
       _(Optional low-priority phase 8)_: `server/src/data/feedPublication.ts` (~200L pure helpers: `coalescedChat`, `changeAccumulator`, `mergeChanges`, `budgetedEntries`) if `live-update-feed` work later needs isolated testing without SQLite. Do **not** split `readAssetReferenceText` (86L) into its own file yet.

- **Parts That Must NOT Be Separated (& Why)**:
  - `beginTransaction` / `commitTransaction` / `rollbackTransaction`, `transactionState`, `transactionScope`, `checkpointCallbackScope`, `db` ownership: atomicity and `AsyncLocalStorage` escape prevention depend on one synchronous control plane.
  - `publishing`, `publishingDepth`, `publishingScope`, `deliverInvalidations`: strict ordering guarantee (feed `change` frame before `withdrawal` -> `invalidation` -> `messageChange`, nested commits surviving enclosing rollback).
  - `applyChangesInScope`, `put`, `delete`, `writePatch` commit wiring, `recordResource`/`recordChat`/`recordOrder`/`recordInvalidation`/`noteWithdrawal`, `countWrite`: all share atomic transaction boundaries, withdrawal capture before mutation, and change-log cursor insertion.
  - `replaceAll` transaction & post-commit state swap (L5002–5109): must synchronously update `epoch`, `replayPayloads`, `patchBases`, `sourceGenerations`, `baseSourceGeneration`, `hasPendingPluginDeletions`, `writeCount`, chat memos, reroll attempts, and emit `{ type: "epoch" }`.
  - Thin `store.checkpoints.*` and `store.memory.*` wrappers: they already delegate SQL to `checkpointStore.ts` and `memoryStore.ts`; extracting wrappers would only add hops.

- **Proposed File & Directory Structure** (matches existing `server/src/data/` flat convention + `dataHealth.ts` adapter pattern):

  ```text
  server/src/data/
    storePrimitives.ts        # leaf errors, validation, serialize, nextRevision, snapshotRows/TableGroup
    storeSnapshot.ts          # schema DDL, legacy migrations, snapshot walk/read/write, initialize
    recordPatchEngine.ts      # pure incremental patch/feed-patch diff engine + createPatchBaseCache
    pluginStorageOps.ts       # createPluginStorageAdapter(db, hooks)
    characterVersionOps.ts    # createCharacterVersionAdapter(db, hooks)
    resourceTrashOps.ts       # createResourceTrashAdapter(db, hooks)
    messageSearch.ts          # createMessageSearchAdapter(db, hooks)
    resourceStore.ts          # core store façade, tx/publishing/epoch/replay, re-exports existing public API
    chatStore.ts              # (imports primitives from ./storePrimitives.ts)
    chats.ts                  # (imports primitives from ./storePrimitives.ts)
    checkpointStore.ts        # (imports primitives from ./storePrimitives.ts)
    memoryStore.ts            # (imports primitives from ./storePrimitives.ts)
    dataHealth.ts             # (imports primitives from ./storePrimitives.ts + import type ResourceStore)
    snapshots.ts              # (imports primitives from ./storePrimitives.ts + import type ResourceStore)
  ```

- **Dependencies Before vs After**:

  ```text
  Before:  resourceStore.ts <--> {chatStore, chats, checkpointStore, dataHealth, memoryStore, snapshots}   [7-file static value SCC]

  After:   storePrimitives.ts  (leaf — zero internal server/src/data/ value imports)
             ├── chats.ts
             ├── chatStore.ts
             ├── memoryStore.ts
             ├── checkpointStore.ts
             ├── recordPatchEngine.ts (+ recordPatchText.ts)
             ├── storeSnapshot.ts (+ chatStore, checkpointStore, memoryStore, migrations/characterTtsCredentials)
             ├── dataHealth.ts (import type ResourceStore)
             ├── snapshots.ts (import type ResourceStore)
             ├── pluginStorageOps.ts (hooks only)
             ├── characterVersionOps.ts (hooks only)
             ├── resourceTrashOps.ts (hooks only)
             ├── messageSearch.ts (hooks only)
             └── resourceStore.ts (composes all of the above; re-exports all public symbols)
  ```

- **Circular Dependency Prevention Strategy**:
  - Strict DAG: `storePrimitives.ts` -> `{chats, chatStore, memoryStore, checkpointStore, recordPatchEngine}` -> `storeSnapshot.ts` -> `resourceStore.ts`.
  - Adapters (`pluginStorageOps`, `characterVersionOps`, `resourceTrashOps`, `messageSearch`) accept narrow typed `hooks` bags (matching `createDataHealthAdapter` at `dataHealth.ts:77-88`) and never import `resourceStore.ts` at runtime.
  - All new files obey Node type-stripping rules (`server/tsconfig.json`): relative `.ts` extensions, `import type` (`verbatimModuleSyntax`), `erasableSyntaxOnly` (no enums/namespaces/parameter properties).
  - Switching the 6 sibling files from `./resourceStore.ts` to `./storePrimitives.ts` eliminates the 7-file static value SCC immediately.

- **Preserving Existing Public APIs**:
  - Keep every current export (`NOT_A_RESOURCE_DATABASE`, `NORMALIZATION_VERSION`, `BUSY_TIMEOUT_MS`, all 8 error classes, `nextRevision`, `isValidResourceId`, `snapshotRows`, `snapshotTableGroup`, `walkSnapshotFile`, `readSnapshotFile`, `writeValidatedStore`, `omittedStagedRebuilds`, `assertStagedFileStat`, `normalizationStamp`, `createResourceStore`, `serialize`, and all exported types) re-exported verbatim from `server/src/data/resourceStore.ts` so all `89` prod and `114` test importers continue unchanged.
  - Preserve the exact `ResourceStore` return object shape, error names/messages, revision token format, SQLite schema v4, and wire payloads.

- **Phased Extraction Sequence** (small, independently mergeable PRs):
  1. **Phase 1 — Break the 7-file SCC**: Create `storePrimitives.ts`, re-export from `resourceStore.ts`, switch the 6 sibling `server/src/data/` files (`chats`, `chatStore`, `checkpointStore`, `dataHealth`, `memoryStore`, `snapshots`) to import leaf primitives from `./storePrimitives.ts`. Zero behavioral change.
  2. **Phase 2 — Pure patch engine**: Extract `recordPatchEngine.ts` + `createPatchBaseCache`. Re-export nothing new externally; update `docs/structure/test-harness.md:357`.
  3. **Phase 3 — Snapshot & bootstrap module**: Extract `storeSnapshot.ts` (unifying L557–1130, L5539–5593, L5692–5737, `STORE_TABLES_SQL`, `SCHEMA_VERSION`, `RETIRED_KINDS`). Re-export public snapshot API from `resourceStore.ts`.
  4. **Phase 4 — Cohesive plugin & trash adapters** (plus two surgical fixes): Extract `pluginStorageOps.ts` (removing late-bound `reconcilePluginDeletions` and deduplicating namespace predicate) and `resourceTrashOps.ts` (deduplicating L4333/L4532 check and fixing `Date.now()` -> `now()` at L4581). Also add `withdrawalListeners.clear()` in `close()`.
  5. **Phase 5 — Character version & message search adapters**: Extract `characterVersionOps.ts` and `messageSearch.ts` (moving 4 search statements + `readPinnedName`). Deduplicate `unprojectedChats` warning helper between `overlayMemoryProjection` and `readNamed` inside `resourceStore.ts`.
  6. **Phase 6 — Docs & ownership update**: Update `docs/structure/ownership.json`, `server-resources.md`, `server-backups.md`, `live-update-feed.md`, `structured-memory/projection.md`, `test-harness.md`, and the two incomplete docstrings (`beforeChatLoss`, `overlaysMemoryProjection`).

- **Tests to Reinforce Beforehand**:
  - Direct unit tests for `reconcilePendingPluginStorageDeletions` (including a pending plugin name that is currently reinstalled — verify commit behavior).
  - Direct test asserting `close()` clears `withdrawalListeners` (alongside invalidation and message-change listeners).
  - Clock-injected test for `changeChatTrash("trash")` once `now()` is wired in Phase 4 (separate small test-first commit per `V6`).
  - Targeted `patchParts` fallback edge tests (`toJSON` field, malformed nested dictionary JSON falling back from `dictionaryParts`, non-plain-object normalized return).
  - `replaceAll` rollback test confirming `hasPendingPluginDeletions`, `epoch`, `patchBases`, and `sourceGenerations` remain untouched on failure.
  - Direct unit tests for `characterTtsRewrites` / `supaMemoryPromptRewrites` / `checkSnapshotExpressions` if desired during Phase 3.

- **Phase-by-Phase Verification Methods**:
  - Every phase: `pnpm check:changed` (plus `pnpm check` after Phase 1 SCC change if touching shared imports), `pnpm --silent test:agent --changed`.
  - Phase 1: `pnpm --silent test:agent server/src/tests/{resourceStore,chats,chatStore*,checkpoint*,memoryStore*,dataHealth,snapshots}.test.ts` + cycle-check script confirming the 7-file value SCC is gone.
  - Phase 2: `pnpm --silent test:agent server/src/tests/{resourcePatchParts,recordPatchText,changeFeed.patches}.test.ts` plus `--all` for the `slow` `resourcePatchParts.test.ts` production budget test (`docs/structure/test-harness.md:357`).
  - Phase 3: `pnpm --silent test:agent server/src/tests/{resourceStore,normalizationPass,snapshots,backups.snapshots,upstreamExport}.test.ts`.
  - Phase 4: `pnpm --silent test:agent server/src/tests/{storageGc,pluginUninstall,characterTrash,characterTrashPurge,chatTrash,chatTrashPurge}.test.ts`.
  - Phase 5: `pnpm --silent test:agent server/src/tests/{characterVersions,messageSearch,resources,resourcesChats}.test.ts`.
  - Phase 6: `pnpm check:docs` and `pnpm check:tests` (if tests are added/moved), plus `rg` export sweep per `V4`.
  - Cross-layer sanity: `e2e/lazyChats.spec.ts` and `e2e/multiClient.spec.ts` after Phase 4/5 if running browser checks.

- **Anticipated Side Effects & Rollback Procedures**:
  - **Side effects**: Minor extra module imports at startup; possible subtle ESM evaluation order bug ONLY if `storePrimitives.ts` accidentally gains a runtime import back into `data/`; possible drift in `source`-text links inside `docs/reports/` (historical audits stay unchanged).
  - **Rollback**: Each phase is one self-contained PR with zero schema, wire, or public-API changes. Reverting any single phase PR restores the previous layout cleanly; `resourceStore.ts` keeps all re-exports throughout.

- **Tradeoffs / Drawbacks of Separation**:
  - Adds 7 files in `server/src/data/` (from ~29 `.ts` files to ~36) and introduces narrow `hooks` interfaces in 4 adapters (minor indirection when tracing a write from `store.changeChatTrash` into `resourceTrashOps.ts`).
  - `resourceStore.ts` itself remains ~3,750–3,850L `[E]` after Phase 5 because the core transaction/publishing/read/write/projection/memory/checkpoint façade stays unified — pushing further without real cohesion gain would cause over-fragmentation.
  - Because `resourceStore.ts` co-changes 60x with `chatStore.ts`, Phase 1–5 PRs must be scheduled cleanly with any concurrent `chatStore.ts` / `memoryStore.ts` refactoring to avoid merge conflicts.

- **Expected Agent Efficiency Gains** `[E]`:
  - Tasks scoped to patching (`~430L` / `~5k` tokens), snapshots/migrations (`~630L` / `~7.5k` tokens), character versions (`~280L` / `~3.5k` tokens), trash (`~200L` / `~2.5k` tokens), plugin storage (`~150L` / `~2k` tokens), or message search (`~230L` / `~2.8k` tokens) drop from reading a **`~69.5k`-token** monolith to single-read **`2k–8k`-token** modules — an estimated **85–95% read-token reduction** for targeted domain edits, and **~33% reduction** (`~69.5k` -> `~46k–48k` est. tokens) even when editing the core store itself `[E]`.

### 11. Scoring Breakdown

| Dimension           | Category                          | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                                                                                                                                                                                                        |
| ------------------- | --------------------------------- | ------- | ------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | 1. Responsibility entanglement    | 25      | **23** | High       | `[M]`/`[J]` 10+ distinct concerns across 4 `docs/structure/` owners (`server-resources`, `structured-memory/projection`, `structured-memory/store`, `live-update-feed`) plus snapshots, asset scanning, legacy migrations, plugin uninstall, trash, versions, search, and patch engine.                                                         |
| Necessity           | 2. Change frequency & growth rate | 20      | **18** | High       | `[M]` `commits90d: 150`, `commits30d: 69`, `net30d: +1,662`, `net90d: +5,737`, `commits100c: 1`; extreme sustained churn in 30d/90d with positive growth (not capped at 20 due to `commits100c: 1`).                                                                                                                                            |
| Necessity           | 3. Function complexity            | 15      | **9**  | High       | `[M]` Wrapper line count excluded per rubric. Inner leaf max cyclomatic `39` (`applyChangesInScope`, 347L), max cognitive `55` (`walkSnapshotFile`, 130L), max nesting `5`, `6` non-wrapper fns `>= 100L`, plus `+2` for the `3,981L` closure spanning 29 mutable bindings.                                                                     |
| Necessity           | 4. Dependencies & coupling        | 15      | **13** | High       | `[M]` `fanOut: 31` (`20` value), `fanInProd: 89` (`65` value), `fanInTest: 114`, `7`-file static value SCC (`31`-file any-edge SCC), `cochangeDistinct90d: 701` (`60` with `chatStore.ts`).                                                                                                                                                     |
| Necessity           | 5. Agent navigation cost          | 15      | **14** | High       | `[E]` `~69,505` est. tokens (>60k band), `[M]` 8+ sequential read windows, 4 owning guides, snapshot helpers split at L557–1130 and L5534–5593 around a 3,981L factory, `store` methods omitted from AST `innerFactoryDecls`.                                                                                                                   |
| Necessity           | 6. File size                      | 10      | **8**  | High       | `[M]` Exact `5,737` lines (`5,000–5,999` band = `8`).                                                                                                                                                                                                                                                                                           |
| **Necessity Total** |                                   | **100** | **85** | **High**   | **Exceeds P0 threshold (`>= 80`) with extreme active churn.**                                                                                                                                                                                                                                                                                   |
| Risk                | 1. Data consistency & loss risk   | 25      | **24** | High       | `[M]`/`[J]` Primary source-of-truth SQLite store owning durable writes, epoch/revision tokens, `replaceAll`, deletion limits, trash/version cascades, reroll recovery, and legacy credential migrations.                                                                                                                                        |
| Risk                | 2. Shared state & side effects    | 20      | **17** | High       | `[M]` `17` `let` + `12` mutable containers + `37` init-block prepared statements in closure + `1` module `let` (`snapshotIndexes`), late-bound `reconcilePluginDeletions`, `AsyncLocalStorage` scopes, LRU/replay/invalidation caches, `node:sqlite` + `node:fs` I/O, write-only secret boundaries.                                             |
| Risk                | 3. Lack of tests                  | 20      | **5**  | Medium     | `[M]` `114` direct test files (`2,231` cases) + strong route/integration coverage via `rg`. Runtime coverage not measured. Minor gaps: `reconcilePendingPluginStorageDeletions`, `close()` listener cleanup, `Date.now()` clock gap in `changeChatTrash`, `patchParts` / `replaceAll` failure branches, indirect-only version/migration checks. |
| Risk                | 4. Async & order dependencies     | 15      | **11** | High       | `[M]` Only `2` async fns (`2` awaits), **but** strict sync `BEGIN IMMEDIATE` + `AsyncLocalStorage` escape guards, `publishingDepth` + ordered post-commit notice draining, `settleReroll` ordering, `replaceAll` `ATTACH`/commit/`DETACH`/epoch sequence, epoch-fenced yield loop in `searchMessages`.                                          |
| Risk                | 5. Impact on external APIs        | 10      | **9**  | High       | `[M]` `89` prod importers, `23` value + `14` type exports (`37` total); owns SQLite v4 persisted schema, revision token contract, `changes` cursor replay protocol, `ChangeSet` payloads, and backs core HTTP/MCP/job routes.                                                                                                                   |
| Risk                | 6. Circular dependency risk       | 10      | **7**  | High       | `[M]` Embedded in `7`-file static value SCC under Node type-stripping (`erasableSyntaxOnly`, `verbatimModuleSyntax`, `.ts` imports). Mitigable to acyclic DAG because all 6 peers only need leaf primitives.                                                                                                                                    |
| **Risk Total**      |                                   | **100** | **73** | **High**   | **High structural risk requiring phased, test-verified extraction preserving public APIs and transaction boundaries.**                                                                                                                                                                                                                          |
