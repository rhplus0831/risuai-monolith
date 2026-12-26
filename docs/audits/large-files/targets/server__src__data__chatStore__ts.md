## `server/src/data/chatStore.ts`

> [!IMPORTANT]
> **Cross-Validation Note**: Canonical proposed path reconciliation (main-agent final review): use `server/src/data/memory/schema.ts` (instead of `server/src/data/memorySchema.ts`) to align with the `memoryStore.ts` proposal under `server/src/data/memory/`. Coordinate `server/src/data/storePrimitives.ts` contents with `server/src/data/resourceStore.ts` (`isValidResourceId`, `nextRevision`, `NOT_A_RESOURCE_DATABASE`, `ResourceValidationError`, `ResourceConflictError`, `serialize`, `snapshotRows`, `snapshotTableGroup`, `COUNT_USER_TURNS_SQL`, `STAGED_CHAT_SEQS`). See [04-dependency-analysis.md](../04-dependency-analysis.md).

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T1_5000plus`
- **Verdict**: `Structural redesign`
- **Priority**: `P0`
- **Necessity**: **87 / 100** | **Risk**: **61 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

Baseline commit: `433a985e0d7ed342f3b24d31fbf9d1e139870ec7` (2026-12-26).

| Metric                                   | Value                                         | Tag   | Notes                                                                                  |
| ---------------------------------------- | --------------------------------------------- | ----- | -------------------------------------------------------------------------------------- |
| Total lines                              | `5,687` (`wc -l`)                             | `[M]` | `split("\n")` yields 5,688 due to trailing newline                                     |
| Code / Comment / Blank lines             | `5,595` / `68` / `24`                         | `[M]` | From AST dossier (docblock lines inside SQL/TS counted as code by script)              |
| Bytes                                    | `286,268`                                     | `[M]` | `chatStore.ts`                                                                         |
| Est. tokens (`bytes / 4`)                | `71,567`                                      | `[E]` | Dossier `estTokensChars4`                                                              |
| Callables (all / named)                  | `296` / `163`                                 | `[M]` | Includes arrows, methods, factory inner fns                                            |
| Functions > 50L / > 100L / > 200L        | `11` / `8` / `4`                              | `[M]` | Top 8 verified below                                                                   |
| Max function (wrapper)                   | `createChatTables` — `3,184L` (`L2007-5190`)  | `[M]` | Factory wrapper (`cyc=1, cog=0`), 43 inner helpers + 44 returned methods               |
| Max cyclomatic (inner/leaf)              | `applyGroup` — `380` (`L3217-4351`, `1,135L`) | `[M]` | Sum cyclomatic `1,377`, avg `8.45`                                                     |
| Max cognitive                            | `applyGroup` — `741`                          | `[M]` | Followed by `walkChatSnapshot` (`155`), `prepareOp` (`148`)                            |
| Max nesting                              | `6` (`applyGroup`)                            | `[M]` | `walkChatSnapshot`: `5`; `planWindow`, `prepareOp`: `4`                                |
| Imports (total / value / type)           | `19` / `15` / `4`                             | `[M]` | Dossier; 16 unique repo files + `node:crypto`, `node:sqlite`                           |
| Exports (total / value / type)           | `34` (`20` value + `14` type)                 | `[M]` | Dossier `exportCount: 20, exportTypeCount: 14` verified via `rg "^export "`            |
| Fan-in (prod / prod-value / test direct) | `10` / `7` / `12`                             | `[M]` | 12 direct test files (`12,466L`, `274` cases) + extensive harness/indirect tests       |
| Module mutable bindings                  | `0`                                           | `[M]` | All mutable state lives inside `createChatTables` closure (7 bindings)                 |
| Svelte runes                             | `0`                                           | `[M]` | Pure server Node module (`node:sqlite` type-stripped TS)                               |
| Async functions / `await`                | `0` / `0`                                     | `[M]` | Strictly synchronous `DatabaseSync`                                                    |
| `try`/`catch` blocks / `console.*`       | `15` / `2`                                    | `[M]` | Both `console.warn` (`L1960`, `L5596`); zero `fetch`, zero timers                      |
| Duplicate 8-line windows                 | `6`                                           | `[M]` | All 6 in `MEMORY_TABLES_SQL` vs `MEMORY_REBUILD_TABLES_SQL` (`L241-279` vs `L313-351`) |

**Functions > 50 lines** `[M]`:

- `createChatTables` (`L2007-5190`): `3,184L`, `cyc=1`, `cog=0`, `nest=0` (factory wrapper)
- `applyGroup` (`L3217-4351`): `1,135L`, `cyc=380`, `cog=741`, `nest=6`
- `prepareOp` (`L1109-1435`): `327L`, `cyc=138`, `cog=148`, `nest=4`
- `walkChatSnapshot` (`L5276-5599`): `324L`, `cyc=104`, `cog=155`, `nest=5`
- `planWindow` (`L2448-2620`): `173L`, `cyc=32`, `cog=57`, `nest=4`
- `chatFeedChange` (`L2926-3083`): `158L`, `cyc=35`, `cog=50`, `nest=3`
- `searchBatch` (`L4766-4883`): `118L` (returned API method)
- `apply` (`L4919-5023`): `105L` (returned API method)
- `openChatSchema` (`L1676-1772`): `97L`, `cyc=16`, `cog=20`, `nest=3`
- `prepareChatGroups` (`L1442-1512`): `71L`, `cyc=3`, `cog=2`, `nest=1`
- `messageOrderAfterChange` (`L679-735`): `57L`, `cyc=22`, `cog=26`, `nest=2`

### 2. Responsibilities & Code Locations

Eleven distinct responsibilities coexist inside one file, spanning four `docs/structure/` owners (`server-resources`, `live-update-feed`, `structured-memory/projection`, `structured-memory/store`) plus references from `structured-memory/rebuild`, `structured-memory/lifecycle`, `chat-metadata`, `chat-checkpoints`, `chat-history`, and `server-generation`.

| Responsibility                                                                                          | Line range(s)                                                                      | Key symbols                                                                                                                                                                                                                                                                                                                                                                                                              | Approx. lines | Tag   |
| ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- | ----- |
| 1. Chat core SQLite DDL & query fragments                                                               | `L101-208`, `L409-485`                                                             | `CHAT_METADATA_SQL`, `CHAT_TABLES_SQL`, `TOUCHED_ROWS_SQL`, `CHAT_TABLE_COLUMNS`, `CHAT_GROUP_TABLE_SQL`, `CHAT_MEMORY_WRITES_SQL`, `CHAT_SUMMARY_TABLE_SQL`, `MESSAGE_ROLE_SQL`, `MESSAGE_CHECKPOINT_PREDICATE_SQL`, `CHAT_TRASH_INDEXES_SQL`, `CHAT_OPEN_SCHEMA_SQL`, `COUNT_USER_TURNS_SQL`, `MAX_CHAT_GROUP_IDS`                                                                                                     | `~185L`       | `[M]` |
| 2. Structured memory & rebuild DDL + citation triggers                                                  | `L210-408`, `L448-460`                                                             | `MEMORY_DECLINE_COLUMN_SQL`, `MEMORY_HELD_COLUMN_SQL`, `MEMORY_TABLES_SQL`, `MEMORY_REBUILD_TABLES_SQL`, `MEMORY_EVENT_SOURCE_TABLES`, `MEMORY_EVENT_SOURCES_SQL`, `MEMORY_CHAPTERS_SQL`, `MEMORY_ROUND_INDEXES_SQL`                                                                                                                                                                                                     | `~210L`       | `[M]` |
| 3. Core types, feed diffing & order replay helper                                                       | `L486-736`, `L834-924`                                                             | `PreparedOp`, `PreparedChatGroup`, `ChatWriteChange`, `ChatFeedPayloads`, `LiveChatChange`, `ChatMessageChanges`, `messageOrderAfterChange`, `chatMetaFields`, `chatRowDiff`                                                                                                                                                                                                                                             | `~340L`       | `[M]` |
| 4. Summary projection & activity memoization                                                            | `L766-833`, `L2206-2210`, `L2634-2652`, `L2726-2773`                               | `SUMMARY_PROJECTION_VERSION`, `summaryFields`, `summaryText`, `summaryWithHead`, `lastMessageHeads`, `lastMessageHead`, `freshSummaryText`, `chatSummary`                                                                                                                                                                                                                                                                | `~140L`       | `[M]` |
| 5. `ChatOp` validation, projection strip & batch preparation                                            | `L926-1541`                                                                        | `prepareMessage`, `withoutProjection`, `prepareWholeChat`, `prepareGeneration`, `preparePatchMessage`, `prepareIdList`, `prepareTextExpectation`, `meetsTextExpectation`, `prepareHeldExpectation`, `prepareOp`, `prepareChatGroups`, `prepareChatOrders`                                                                                                                                                                | `~615L`       | `[M]` |
| 6. Schema migrations & open-time recovery                                                               | `L1659-1772`                                                                       | `openChatSchema` (adds `trashedAt`, migrates v3→v4 inline `meta` to `chatMetadata`, runs `CHAT_OPEN_SCHEMA_SQL`, creates & settles `chatRerollAttempts`, backfills `memory_event_sources`, alters `memory_state`/`memory_rebuilds` incl. `runId`, rebuilds `chatSummaries`)                                                                                                                                              | `~114L`       | `[M]` |
| 7. Durable reroll rollback journal & recovery                                                           | `L1774-2001`, `L2023-2102`, `L2438-2446`, `L4400-4456`                             | `RerollAttemptWrite`, `restoreAttemptVariables`, `parseDurableRerollAttempt`, `withOriginalCandidate`, `settleRerollAttempt`, `withCandidateRevision`, `appendReplay`, `attempts`/`stagedAttempts`, `recordVariable`/`recordMap`, `prepareRerollRollback`, `unsettledReroll`, `settleReroll`, `dropRerollAttempts`                                                                                                       | `~375L`       | `[M]` |
| 8. Live write engine, `targetedMeta`, receipt skips, idempotency, generation fences, `ChatFeed` builder | `L2036-2037`, `L2104-2195`, `L2370-2403`, `L2654-2725`, `L2826-4351`, `L4919-5023` | `refusesHypaV3Data`, `chat_receipt_skips`, `isReceiptOnlyPatch`, `writeChatMeta`, `admitGeneration`, `closeFence`, `beginGeneration`, `refusedByLock`, `touchedRows`, `chatFeedChange`, `chatWriteChange`, `rememberedResult`, `mayHaveForgotten`, `rememberGroup`, `applyGroup`, `apply`                                                                                                                                | `~1,850L`     | `[M]` |
| 9. Read paths, window planning & byte charging                                                          | `L2211-2370`, `L2405-2437`, `L2448-2633`, `L4459-4645`, `L4674-4725`, `L5036-5189` | `planWindow`, `readRows`, `rowsBytes`, `readRecentMessages`, `readMessagesById`, `readRecentHistory`, `readMessageIndexes`, `readMessageEvidence`, `countUserTurns`, `readChatSummary`, `readChatMeta`, `cardChats`, `writeCardChats`, `listRevisions`, `readAll`, `readSummaries`, `readCollectionSummaries`, `readChat`, `readCollection`, `chatBytes`, `collectionBytes`, `collectionSummaryBytes`, `forgetChatMemos` | `~680L`       | `[M]` |
| 10. Trash state, chat orders, character delete & message search                                         | `L2775-2825`, `L4358-4375`, `L4647-4667`, `L4728-4918`, `L5196-5258`               | `createOrder`, `readOrder`, `ensureOrder`, `writeOrder`, `chatState`, `expiredTrashedChats`, `hasOtherActiveChat`, `setTrashedAt`, `deleteChat`, `deleteCharacter`, `MessageSearchScope`, `messageSearchSnippet`, `searchBatch`, `searchChatLabel`                                                                                                                                                                       | `~320L`       | `[M]` |
| 11. Native snapshot validation, staging sink & install copy                                             | `L5260-5687`                                                                       | `walkChatSnapshot`, `createChatStagingSink`, `STAGED_CHAT_SEQS`, `copyStagedChats`                                                                                                                                                                                                                                                                                                                                       | `~428L`       | `[M]` |

`[J]` Notice how SQLite DDL for structured memory (`MEMORY_TABLES_SQL`, `MEMORY_REBUILD_TABLES_SQL`, `MEMORY_EVENT_SOURCES_SQL`, `MEMORY_CHAPTERS_SQL`) lives in `chatStore.ts` purely because `openChatSchema` creates them on open, even though `memoryStore.ts` owns all memory table reads/writes.

### 3. Internal Call Structure & External Dependencies

**Internal call structure** `[M]`:

- Top-level preparation (`prepareChatGroups` → `prepareOp` → `prepareWholeChat`, `preparePatchMessage`, `prepareTextExpectation`, `prepareHeldExpectation`, `prepareGeneration`, `prepareIdList`, `withoutProjection`) is completely pure relative to SQLite; it depends only on `serialize`, `isValidResourceId`, `ResourceValidationError`, and `chats.ts` normalizers.
- `createChatTables` (`L2007-5190`) prepares **97** `db.prepare(...)` statements (`[M]`), initializes 7 closure state bindings, defines 43 inner helpers, and returns a **44-member** API object (`L4353-5189`). Every single one of those 44 methods is called by `server/src/data/resourceStore.ts` (`[M]`, verified via regex count — 1 to 4 call sites each).
- `applyGroup` (`L3217-4351`) is the central dispatch hub inside the factory: it closes over prepared statements, `attempts`/`stagedAttempts`, `lastMessageHeads`, `messageCounts`/`stagedMessageCounts`, `applyingOp`, `refusesHypaV3Data`, `recordVariable`/`recordMap`, `writeChatMeta`, `freshSummaryText`, `insertAt`, `admitGeneration`/`closeFence`/`beginGeneration`, `refusedByLock`, `touchedRows`, `chatFeedChange`, `chatWriteChange`, `rememberedResult`, `mayHaveForgotten`, and `rememberGroup`.
- `openChatSchema` (`L1676-1772`) calls `summaryText` and `settleRerollAttempt`.
- `walkChatSnapshot` (`L5276-5599`) shares `restoreAttemptVariables`, `parseDurableRerollAttempt`, `withOriginalCandidate`, `withCandidateRevision`, and `normalizeChatMeta`/`normalizeMessage`.

**Fan-out** (`16` repo files: `14` value + `2` type, plus `node:crypto`, `node:sqlite`) `[M]`:

- **Value (`server/`)**: `./chats.ts` (`L65-71`), `./resourceStore.ts` (`L72-80`: `isValidResourceId`, `nextRevision`, `NOT_A_RESOURCE_DATABASE`, `ResourceValidationError`, `serialize`, `snapshotRows`, `snapshotTableGroup`).
- **Value (`shared/`)**: `shared/chatMemory.ts`, `shared/chatMemos.ts`, `shared/chats.ts`, `shared/contextReport.ts`, `shared/ooc.ts`, `shared/rerollCandidates.ts`, `shared/resources.ts`, `shared/structuredMemory.ts`, `shared/textHash.ts`, `shared/translation/chatSettings.ts`, `shared/translation/hash.ts`, `shared/translation/messageTranslation.ts`.
- **Type-only**: `server/src/jobs/generationLock.ts` (`MessageGuard`), `shared/database.ts` (`Chat`, `ChatLoreOverride`, `Message`, `MessageTranslation`).

**Fan-in (prod)** (`10` files: `7` value + `3` type-only) `[M]`:

- `server/src/data/resourceStore.ts` — value (`11` symbols incl. `createChatTables`, `openChatSchema`, `prepareChatGroups`, `prepareChatOrders`, `walkChatSnapshot`, `createChatStagingSink`, `copyStagedChats`, `messageSearchSnippet`, `writesMessageText`, `CHAT_*_SQL`, `STAGED_CHAT_SEQS`) + `type RerollAttemptWrite`.
- `server/src/data/checkpointStore.ts` — value (`COUNT_USER_TURNS_SQL`, `STAGED_CHAT_SEQS`).
- `server/src/data/memoryStore.ts` — value (`STAGED_CHAT_SEQS`).
- `server/src/data/chatHistoryStore.ts` — value (`COUNT_USER_TURNS_SQL`).
- `server/src/data/upstream/importCharacters.ts` — value (`prepareChatGroups`).
- `server/src/jobs/generationJobs.ts` — value (`chatMetaFields`, `messageOrderAfterChange`) + `type ChatWriteChange`, `type RerollAttemptWrite`.
- `server/src/jobs/jobScope.ts` — value (`messageOrderAfterChange`) + `type ChatWriteChange`.
- Type-only: `server/src/data/withdrawals.ts` (`PreparedChatGroup`), `server/src/prompt/runner.ts` (`RerollAttemptWrite`), `server/src/routes/messageSearch.ts` (`MessageSearchPosition`).

**Circular dependency (SCC) membership** `[M]`:

- **7-file static value SCC** (identical to `inValueAllSCC`):
  `chatStore.ts`, `chats.ts`, `checkpointStore.ts`, `dataHealth.ts`, `memoryStore.ts`, `resourceStore.ts`, `snapshots.ts`.
  Verified exact edges causing the cycle:
  - `chatStore.ts` → VALUE `./chats.ts`, `./resourceStore.ts`
  - `chats.ts` → VALUE `./resourceStore.ts` (ONLY `isValidResourceId` & `ResourceValidationError` at `chats.ts:13`!)
  - `checkpointStore.ts` → VALUE `./chats.ts`, `./chatStore.ts`, `./memoryStore.ts`, `./resourceStore.ts`
  - `memoryStore.ts` → VALUE `./chatStore.ts` (ONLY `STAGED_CHAT_SEQS` at `memoryStore.ts:60`!), `./resourceStore.ts`
  - `dataHealth.ts` → VALUE `./resourceStore.ts`, `./snapshots.ts`
  - `snapshots.ts` → VALUE `./resourceStore.ts`
  - `resourceStore.ts` → VALUE `./dataHealth.ts`, `./checkpointStore.ts`, `./chatStore.ts`, `./memoryStore.ts`
- **31-file any-edge SCC** across `server/src/data/`, `server/src/http/`, `server/src/jobs/`, `server/src/llm/`, `server/src/routes/`.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable state**: `0` bindings `[M]`. All exported constants (`CHAT_TABLES_SQL`, `TOUCHED_ROWS_SQL`, `CHAT_TABLE_COLUMNS`, `CHAT_OPEN_SCHEMA_SQL`, `COUNT_USER_TURNS_SQL`, `MAX_CHAT_GROUP_IDS`, `SUMMARY_PROJECTION_VERSION`, `MAX_GENERATION_HISTORY`, `STAGED_CHAT_SEQS`) are immutable primitives/strings/read-only maps.
- **Closure mutable state inside `createChatTables`** (`7` bindings `[M]`):
  1. `attempts: Map<string, RerollAttempt>` (`L2023`) — live in-place reroll rollback state keyed by `characterId + "\0" + chatId`.
  2. `stagedAttempts: Map<string, RerollAttempt> | null` (`L2038`) — transaction-local clone created in `beginTransaction` (`L4378`), promoted on `commitTransaction`, discarded on `rollbackTransaction`.
  3. `lastMessageHeads: Map<number, LastMessageHead>` (`L2206`) — unbounded memo keyed by `chatSeq` (cleared on chat/character delete and `forgetChatMemos`; bypassed when `db.isTransaction`).
  4. `messageCounts: Map<number, number>` (`L2214`) — unbounded memo keyed by `chatSeq`.
  5. `stagedMessageCounts: Map<number, number | undefined> | null` (`L2215`) — transaction-staged count deltas (`undefined` = eviction sentinel).
  6. `fieldStatements: Map<string, StatementSync>` (`L2394`) — FIFO-evicted prepared-statement cache capped at `32` entries (`L2398`).
  7. `applyingOp: number` (`L2880`) — cross-function mutable index set inside `applyGroup`'s loop so `apply()`'s `catch` (`L4958`) can format `chats[${index}].ops[${applyingOp}]`.
- **Per-call hidden mutable state**: `cachedMeta` lazy getter defined via `Object.defineProperty(row, "meta", ...)` (`L3240-3246`) so message-only ops avoid reading `chatMetadata.meta`; `cachedMeta` is reset to `undefined` after `targetedMeta` writes (`L3739`).
- **Connection-scoped SQLite side effects**:
  - **97** `db.prepare(...)` statements inside `createChatTables` `[M]`.
  - Creates TEMP table `chat_receipt_skips` + TEMP trigger `chat_receipt_skips_delete` (`L2144-2147`) to track display-only `generationInfo.memory` receipt patches per `chatSeq` on this connection.
  - Registers custom deterministic SQLite function `message_search_nfc` (`L2313-2315`) for NFC-normalized message search.
  - `db.exec("BEGIN IMMEDIATE")` / `COMMIT` in `openChatSchema` (`L1677`, `L1771`).
  - Mutates `chats`, `chatMetadata`, `messages`, `chatOrders`, `chatSummaries`, `chatGroups`, `chatMemoryWrites`, `chatRerollAttempts` (and DDL/backfill on `memory_*`).
  - Invokes injected `hooks.projectsChat` and `hooks.beforeChatLoss` (`L2013-2021`) and reads `guard` (`MessageGuard`).
  - `2` `console.warn` calls (`L1960` unreadable reroll recovery payload, `L5596` repaired invalid `firstMessageDisabled` during snapshot walk) — neither logs chat text or credentials (compliant with `STRUCTURE.md` S4).
- **Dossier false-positive verification** `[M]`: Dossier `sideEffectIndicators` reported `fsCalls: 9` and `storageDom: 4`. Direct `rg`/AST scan verified **zero** `node:fs` calls and **zero** DOM/`localStorage`/`sessionStorage`/`window.` accesses (e.g., `window.count`/`window.oldest` at `L3168`, `L3172` are local objects for `groupWindow`, and comments mention `open`).
- **Ownership**: Single-process SQLite connection owned by `resourceStore.ts`. No `lowLevelAccess` or credential tables live here.

### 5. Async Processing, Execution Order & Data Consistency

- **Strictly synchronous (`asyncFnCount=0, awaitCount=0`)** `[M]`: Preserves `server-resources.md` Invariant that `store.transaction` is synchronous (`node:sqlite` `DatabaseSync`). No timers, promises, streams, or abort listeners inside `createChatTables` (only optional `AbortSignal` polling in `walkChatSnapshot` at `L5377`, `L5511`).
- **Transaction staging & `db.isTransaction` guards**:
  - `beginTransaction()` / `commitTransaction()` / `rollbackTransaction()` (`L4378-4398`) clone `attempts` (using `structuredClone` on `entries`) and initialize `stagedMessageCounts` so rolled-back writes never pollute committed memos.
  - `lastMessageHead` (`L2638`, `L2647`) and `messageCount` (`L2659`, `L2664`) bypass reading/filling memos when `db.isTransaction` is true without hooks, preventing a rollback from leaving stale data behind a reused revision.
  - `freshSummaryText` (`L2745`) skips best-effort `upsertSummary` inside transactions so a disk-full error cannot abort the caller's batch transaction and cause subsequent ops to autocommit.
- **Strict check ordering inside `applyGroup` (`L3249-3306`)**:
  1. `rememberedResult` (idempotency replay — bypasses locks, trash, revision checks!)
  2. `mayHaveForgotten` (`reason: "expired"` when `retry` is true and group window of 100 is full)
  3. `delete` op → `reason: "useTrash"`
  4. `row.trashedAt !== null` → `reason: "chatTrashed"`
  5. `refusedByLock` → `reason: "generating"` with locked `messageIds`
  6. `baseRevision` null/token/incarnation/`selectRestoreFloor`/`needsCurrent` check
  7. `attemptWrite` `"begin"` (validates live `guard` holder and absence of unsettled durable attempt) vs `"rollback"`
- **Generation fences & candidate revisions**:
  - `admitGeneration` (`L2835`), `closeFence` (`L2847`), `isKnownGeneration` (`L2854`), `beginGeneration` (`L2865`) enforce monotonic `generationSeq`, `generationFinal`, and `MAX_GENERATION_HISTORY = 8`.
  - `withCandidateRevision` (`L1979`) makes `candidatesRevision` store-owned; `append` cleans checkpoints off every row except `newestNonComment(chatSeq)` or live-job-owned rows (`L3785-3809`).
- **Write-time projection & memory guards**:
  - `withoutProjection` (`L945`) strips sealed `hypaV3Data` at preparation time.
  - `refusesHypaV3Data` (`L2036`) strips unsealed `hypaV3Data` at apply time when `hooks.projectsChat` is true and stored `hypaV3Data` holds no summaries, unless `restoredFields` (checkpoint load).
  - `chatMemoryWrites` (`L3648-3669`) fences stale `hypaV2Data`/`supaMemoryData` overwrites superseded by a job write, recording `refusedMeta` for Recovery Apply.
- **Loss capture & schema ordering**:
  - `hooks.beforeChatLoss` must fire before `replace` (`L3469`), multi-id `remove` (`L3974`), `deleteChat` (`L4729`), and each chat of `deleteCharacter` (`L4895`).
  - `openChatSchema` (`L1676-1772`) relies on `BEGIN IMMEDIATE` and exact step ordering: `trashedAt` column → v3→v4 `chatMetadata` split → `CHAT_OPEN_SCHEMA_SQL` → `chatRerollAttempts` create & settle → `memory_event_sources` backfill → `memory_state`/`memory_rebuilds` ALTERs & `runId` backfill → `chatSummaries` rebuild.
  - `copyStagedChats` (`L5652-5687`) picks one survivor per all-trashed character using _original_ marks before stamping fresh retention marks on remaining trashed chats, and populates `temp.stagedChatSeqs` before `copyStagedMemory`/`copyStagedCheckpoints` run.
- **Subtle consistency notes** `[J]`:
  - `advanceSummary.run(next, seq, revision)` (`L4187`, `L4448`, `L4666`, `L4721`) is a compare-and-set keyed on prior revision; if any write path forgets to pass the exact pre-bump revision, summary freshness silently degrades to fallback parsing.
  - `chat_receipt_skips` is a TEMP table (`L2144`), so receipt-skip offsets reset on every server restart or new connection — acceptable for dynamic-section compaction (process-local cache), though undocumented in `server-resources.md`.
  - `settleReroll` (`L4445-4452`) performs unchecked casts on `selectChatRevision.get` and `selectRerollAttempt.get`, assuming the caller verified `unsettledReroll` immediately prior.

### 6. Git Change Frequency, Churn & Co-Changed Files

From `dossier.git` `[M]`:

| Window                | Commits | Lines added | Lines deleted | Net growth | Total churn |
| --------------------- | ------- | ----------- | ------------- | ---------- | ----------- |
| Last 30 days          | `56`    | `+2,237`    | `-637`        | `+1,600`   | `2,874`     |
| Last 90 days          | `128`   | `+7,060`    | `-1,373`      | `+5,687`   | `8,433`     |
| Last 100 repo commits | `1`     | `+12`       | `-5`          | `+7`       | `17`        |

- Last commit touching file: `a25d8ac7d` (`2026-12-25T17:52:00+09:00`, `fix(sync): save a new character with its chats beside another device's change`).
- Distinct co-changed files (90d): **`602`** `[M]`.
- Top co-changed files (90d) `[M]`:
  1. `server/src/data/resourceStore.ts` (`60`)
  2. `src/ts/storage/chatStore.svelte.ts` (`44`)
  3. `shared/chats.ts` (`39`)
  4. `server/src/tests/chatStore.test.ts` (`30`)
  5. `docs/structure/self-host-server.md` (`29`)
  6. `docs/structure/server-resources.md` (`25`)
  7. `src/lang/en.ts` (`23`)
  8. `server/src/data/memoryStore.ts` (`21`)
  9. `docs/structure/persistence.md` (`21`)
  10. `docs/structure/chat-store.md` (`20`)
  11. `shared/resources.ts` (`19`)
  12. `src/lang/ko.ts` (`17`)

Recent 15 commits (`git log --oneline -n 15`) are overwhelmingly multi-device conflict/sync fixes (`heldHash`, `patchLore`, `memoPins`, `selectCandidate`, `rerollRecovery`, `ooc` toggles, `hypaV3Data` guards) — proving `[J]` that `applyGroup` and `prepareOp` are the hottest parallel-development merge-conflict magnets in `server/src/data/`.

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal 8-line duplicates (`internalDuplicates8Line: 6`)** `[M]` — verified directly in source:
  All 6 repeated windows are verbatim column/constraint blocks duplicated between live `MEMORY_TABLES_SQL` (`L233-285`) and staged `MEMORY_REBUILD_TABLES_SQL` (`L298-357`):
  - `L241` vs `L313` (`memory_pages` vs `memory_staged_pages`)
  - `L251` / `L252` vs `L323` / `L324` (`memory_events` vs `memory_staged_events`)
  - `L261` vs `L333` (`memory_threads` vs `memory_staged_threads`)
  - `L278` / `L279` vs `L350` / `L351` (`memory_runs` vs `memory_staged_runs`)
    (Note: `MEMORY_EVENT_SOURCES_SQL` at `L373` _already_ parameterizes live vs staged via `MEMORY_EVENT_SOURCE_TABLES.map(...)`, whereas the record table DDL above it copy-pastes all 5 tables and the scene unique index manually!)
- **Unreferenced private top-level declarations**: `[]` (`0`) `[M]`.
- **Repeated patterns inside `applyGroup` & `walkChatSnapshot`** `[M]`/`[J]`:
  - The 4-step metadata-commit sequence (`summaryAfter = summaryText(...)` → `writeChatMeta(...)` → `row = { ...row!, meta }` → `metaChanged = true; applied += 1`) is repeated across `patchLore` (`L3565-3569`), `meta` (`L3742-3746`), `selectCandidate` (`L4086-4090`), and reroll rollback (`L4157-4161`).
  - `rememberedResult` (`L3122-3157`) and `rememberGroup` (`L3176-3207`) mirror the same 9 optional `RememberedResult` field copies manually.
  - `applyGroup` shadows outer `row` at `L4031` (`for (const row of selectCarrierMessages.iterate(chatSeq))`), hurting readability inside a 1,135-line function.
  - `targetedBefore ?? {}` and `targetedAfter ?? {}` at `L4249` are redundant nullish coalescings (`targetedBefore` is always `Object.create(null)` and `targetedAfter` is assigned from it at `L3382`).
  - `walkChatSnapshot` re-queries and re-parses `selectRerollPayload` a second time for the target message row (`L5512-5520`) instead of passing or reusing the parsed attempt payload (deliberate memory tradeoff to avoid retaining 256 MiB in RAM, `[J]`, worth keeping as a comment when extracted).
  - `appendReplay` (`L1994-2001`) parses and re-stringifies JSON twice solely to omit `candidatesRevision`; acceptable for infrequent replay checks.
- **No dead/legacy compatibility stubs that should be deleted blindly**: schema v3→v4 migration (`L1684-1692`), `trashedAt` ALTER (`L1680-1682`), `memory_state`/`memory_rebuilds` ALTERs (`L1716-1732`), and `firstMessageDisabled` snapshot cleanup (`L5426-5433`) are intentional live upgrade/recovery paths required by `server-resources.md`.

### 8. Test Coverage & Regression Risks

**Runtime line/branch coverage not measured** (no coverage run in scope).

**Direct static-importing tests** (`12` files, `12,466L`, `274` cases from dossier `[M]`):

- `resourceStore.test.ts` (`2,248L`, `53` cases)
- `chatFeedPatches.test.ts` (`1,463L`, `36` cases)
- `chatCheckpoints.test.ts` (`1,271L`, `26` cases)
- `chatStore.test.ts` (`1,262L`, `24` cases)
- `chatSummaries.test.ts` (`993L`, `21` cases)
- `chatStore.snapshots.test.ts` (`945L`, `10` cases)
- `chats.test.ts` (`885L`, `24` cases)
- `serverPerfH1.test.ts` (`857L`, `18` cases)
- `backups.chats.test.ts` (`807L`, `14` cases)
- `backups.snapshots.test.ts` (`774L`, `18` cases)
- `chatStore.replay.test.ts` (`689L`, `15` cases)
- `chatPatch.test.ts` (`272L`, `15` cases, type-only import)

**Additional harness & indirect integration tests verified via `rg`** `[M]`:

- Via `chatStoreHarness.ts`: `chatStore.messages.test.ts` (`1,809L`, `~39` cases), `chatStore.meta.test.ts` (`1,353L`, `~41` cases), `chatStore.textExpectation.test.ts` (`288L`, `~8` cases), `rerollRecovery.test.ts` (`734L`, `~27` cases), `chatWindowEfficiency.test.ts` (`669L`, `~12` cases).
- Via store/routes: `messageSearch.test.ts` (`1,146L`, `~35` cases), `chatTrash.test.ts` (`263L`, `~6` cases), `chatTrashPurge.test.ts` (`300L`, `~8` cases), `chatMetadataCoalescing.test.ts` (`863L`, `~26` cases), `chatMetadataCoalescingEvents.test.ts` (`368L`, `~5` cases), `resourcesBatch.test.ts` (`489L`), `resourcesChats.test.ts` (`1,046L`), `chatHistoryLoss.test.ts` (`465L`), `chatSourceGeneration.test.ts` (`572L`), `generationReceipts.test.ts` (`931L`), `generationChatBaseline.test.ts` (`477L`), `restoreStage.test.ts` (`979L`), `dataHealth.test.ts` (`717L`), `memoryStore.test.ts` (`1,888L`), `upstreamImportCharacters.test.ts` (`1,868L`).
- E2E specs referencing `chatStore.ts`: `e2e/rerollCandidates.spec.ts`, `e2e/multiClientGeneration.spec.ts`, `e2e/multiClient.spec.ts` (plus `e2e/lazyChats.spec.ts`).

**Verified coverage gaps / regression risks** `[M]`/`[J]`:

- `chat_receipt_skips` / `isReceiptOnlyPatch` / `ignoreMemoryReceipts` (`L2144-2170`, `L3894`, `L4459-4466`): **zero** direct tests found by `rg`; only indirect `generationInfo.memory` patches appear in `promptRunner.dynamicControlsPlanning.test.ts:178` and `dynamicSectionRoutes.test.ts:389` (no direct test asserting `chatRevision(..., { ignoreMemoryReceipts: true })`, rollback behavior, or `chat_receipt_skips_delete` trigger cleanup).
- `MAX_REROLL_ROLLBACK_TOTAL_BYTES` (`L1869`, 256 MiB cross-chat aggregate budget): zero literal references in `server/src/tests/` (only the single-row cap is tested at `rerollRecovery.test.ts:183`).
- `walkChatSnapshot` `firstMessageDisabled` legacy repair path (`L5426-5433`, `L5596`): no direct test hit matched in `server/src/tests/`.
- `applyGroup` combinatorial interactions (`cyc=380`, `cog=741`): multi-op groups mixing `targetedMeta` + `patchLore` / `selectCandidate`, `append` checkpoint cleanup + `generation` ownership changes in the same group, and `openChatSchema` receiving a database needing _all_ legacy migrations simultaneously (v3→v4 + `trashedAt` + `memory_event_sources` backfill + `runId` backfill + corrupt `chatRerollAttempts`) carry high subtle regression risk without targeted characterization tests.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost**: `~71,567` estimated tokens (`bytes/4`) `[E]` across `5,687` lines `[M]`. Even targeted edits (e.g., adding one `ChatOp` field or touching `planWindow`) exceed single `read_file` windows (`800L`), forcing agents to read scattered slices across `L486-545` (types), `L1109-1435` (`prepareOp`), `L2104-2446` (prepared statements), `L2687-2725` (`writeChatMeta`), and `L3217-4351` (`applyGroup`).
- **Owning guides checked via `node util/docsRead.mjs`**:
  - `docs/structure/server-resources.md` (`35,945` bytes) — sections read: `Store and chats`, `Read budget`, `Chat summaries`, `Chat writes and checkpoints`, `Chat Trash`, `Chat Trash retention`, `Store tables`, `Summary projection`, `Store open and normalization`, `Store connection`, `Process memory`, `Coupling`, `Invariants`, `Recipes`, `Tests`, `Known Hazards`.
  - `docs/structure/live-update-feed.md` (`15,410` bytes) — sections read: `Own chat changes`, `Feed chat entries`, `Invariants`.
  - `docs/structure/structured-memory/projection.md` (`15,538` bytes) — sections read: `Files`, `The HypaV3 projection`.
  - `docs/structure/structured-memory/store.md` (`14,683` bytes) — sections read: `Memory tables`, `Invariants`.
- **Guide accuracy & concrete discrepancies verified against source** `[M]`:
  - **Accurate**: `server-resources.md:141-181` accurately matches `applyGroup`, `omitUnchangedMessageIds`, `TextEditExpectation`, `heldHash`/`expect`/`expectMemos`, `chatMemosError`, `targetedMeta` (100-key cap, lone `toolCalls` merge), `TOUCHED_ROWS_SQL`, `beforeChatLoss`, and `chatRerollAttempts` recovery. `live-update-feed.md:88-120` accurately matches `chatFeedChange`, `SMALL_FEED_PATCH_BYTES`, `chatRowDiff`, `summaryBase`, and `headBefore`/`lastMessageHead`. `structured-memory/projection.md:22-23` and `structured-memory/store.md:65-79` match `withoutProjection`, `refusesHypaV3Data`, `MEMORY_TABLES_SQL`, `MEMORY_CHAPTERS_SQL`, and `memory_event_sources`.
  - **Omission 1 (`chat_receipt_skips` / `ignoreMemoryReceipts`)**: `server-resources.md` has zero mention of the `chat_receipt_skips` temp table (`chatStore.ts:2144`), `isReceiptOnlyPatch` (`chatStore.ts:2153`), or `chatRevision(..., { ignoreMemoryReceipts: true })` (`chatStore.ts:4459`).
  - **Omission 2 (`CHAT_OPEN_SCHEMA_SQL` comment/doc precision)**: `chatStore.ts:464` states `CHAT_OPEN_SCHEMA_SQL` is "what `openChatSchema` adds", yet `chatRerollAttempts` is created inline in `openChatSchema` (`L1694-1699`) rather than in `CHAT_OPEN_SCHEMA_SQL` (intentional because staged stores settle attempts before staging, but surprising when searching DDL).
  - **Omission 3 (DDL placement)**: `server-resources.md:279` says `chatStore.ts` defines chats, messages, fences, chat orders, and indexes, without noting that `MEMORY_TABLES_SQL`, `MEMORY_REBUILD_TABLES_SQL`, `MEMORY_EVENT_SOURCES_SQL`, and `MEMORY_CHAPTERS_SQL` live there too (only `structured-memory/store.md:15` and `rebuild.md:22` mention it).
  - **Omission 4 (`expectFolderId` & `expectTranslation`)**: `server-resources.md:141-181` omits `expectFolderId` (only `chat-store.md:130` and `ui-theming.md:270` mention it) and `setTranslation.expectTranslation`.
  - **Maintenance footprint**: `docs/structure/ownership.json` has **4** separate match entries for `server/src/data/chatStore.ts` (`L128, 134, 140, 146`), and 11+ guide files cite symbols by file name.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Structural redesign`** (`P0`). The primary driver is _not_ line count — it is (a) a **1,135L / `cyc=380` / `cog=741`** `applyGroup` hub fused into a **3,184L** closure with 97 prepared statements, (b) **11 orthogonal responsibilities** spanning 4 `docs/structure/` owners (including memory/rebuild DDL, message search, feed diffing, and snapshot validation), (c) extreme active churn (`56` commits/30d, `128`/90d, `602` co-changed files) concentrating parallel conflicts inside one file, and (d) a **7-file static value SCC** caused by a handful of leaf primitives trapped inside `resourceStore.ts` and `chatStore.ts`.
- **Extractable Units (Functions, Types, Responsibilities)**:
  1. **`server/src/data/storePrimitives.ts`** _(leaf — breaks the 7-file SCC!)_: Move `ResourceValidationError`, `NOT_A_RESOURCE_DATABASE`, `nextRevision`, `serialize`, `snapshotRows`, `snapshotTableGroup` out of `resourceStore.ts` (re-exporting them from `resourceStore.ts` for full backward compatibility).
  2. **`server/src/data/memory/schema.ts`** _(or `server/src/data/memorySchema.ts` — keeps flat `data/` convention)_: Move `MEMORY_DECLINE_COLUMN_SQL`, `MEMORY_HELD_COLUMN_SQL`, `MEMORY_TABLES_SQL` (deduping via a shared builder matching `MEMORY_EVENT_SOURCES_SQL`), `MEMORY_REBUILD_TABLES_SQL`, `MEMORY_EVENT_SOURCE_TABLES`, `MEMORY_EVENT_SOURCES_SQL`, `MEMORY_CHAPTERS_SQL`, `MEMORY_ROUND_INDEXES_SQL` (`L210-408`, `L448-460`).
  3. **`server/src/data/chat/schema.ts`**: `CHAT_METADATA_SQL`, `CHAT_TABLES_SQL`, `TOUCHED_ROWS_SQL`, `CHAT_TABLE_COLUMNS`, `CHAT_OPEN_SCHEMA_SQL` (importing memory DDL from `memorySchema.ts`), `COUNT_USER_TURNS_SQL`, `STAGED_CHAT_SEQS`, `MAX_CHAT_GROUP_IDS`, `MAX_GENERATION_HISTORY`, `SUMMARY_PROJECTION_VERSION`, `MESSAGE_CHECKPOINT_PREDICATE_SQL`, `openChatSchema` (`L101-208`, `L409-485`, `L1676-1772`, `L5643`). `checkpointStore.ts`, `memoryStore.ts`, and `chatHistoryStore.ts` switch to importing `COUNT_USER_TURNS_SQL` / `STAGED_CHAT_SEQS` directly from `chat/schema.ts`.
  4. **`server/src/data/chat/types.ts`**: Shared internal & exported types (`PreparedOp`, `PreparedChatGroup`, `PreparedChatOrder`, `ChatRow`, `ChatSummaryRow`, `StoredSummary`, `ChatMetaWrite`, `CardChat`, `CardChatWrite`, `MessageRow`, `ChatMessageChanges`, `ChatSnapshotRows`, `ChatSnapshotSink`, `ChatWriteChange`, `LiveChatChange`, `RerollAttemptWrite`, `MessageSearch*`, `TokenFunctions`, `ChatChangeConflict`, `isPlainObject`, `isUnseen`, `sameJson`, `isNonNegativeSafeInteger`, `isPositiveSafeInteger`).
  5. **`server/src/data/chat/summary.ts`**: `summaryFields`, `summaryText`, `summaryWithHead`, plus optional helper factory `createChatSummaryOps` wrapping `freshSummaryText`, `lastMessageHead`, `chatSummary`, `lastMessageHeads` (`L766-833`, `L2206-2210`, `L2634-2652`, `L2726-2773`).
  6. **`server/src/data/chat/feedDiff.ts`**: Pure `messageOrderAfterChange`, `chatMetaFields`, `chatRowDiff`, and `chatFeedChange` / `chatWriteChange` (`L679-735`, `L834-924`, `L2926-3114`) accepting `FeedMetadata`, row iterator, and `MAX_FEED_PATCH_BYTES`/`SMALL_FEED_PATCH_BYTES`.
  7. **`server/src/data/chat/prepare.ts`**: `prepareMessage`, `withoutProjection`, `prepareWholeChat`, `prepareGeneration`, `isStringArray`, `preparePatchMessage`, `prepareIdList`, `prepareTextExpectation`, `meetsTextExpectation`, `prepareHeldExpectation`, `prepareOp` (split into per-op helpers like `prepareMetaOp`, `preparePatchLoreOp`, `prepareSetTranslationOp`), `prepareChatGroups`, `prepareChatOrders`, `lockedTargets`, `writesMessageText` (`L926-1541`, `L1618-1655`).
  8. **`server/src/data/chat/rerollRecovery.ts`**: `restoreAttemptVariables`, `parseDurableRerollAttempt`, `MAX_REROLL_ROLLBACK_BYTES`, `MAX_REROLL_ROLLBACK_TOTAL_BYTES`, `readMessage`, `hasCandidateCheckpoints`, `withOriginalCandidate`, `settleRerollAttempt`, `withCandidateRevision`, `appendReplay`, and `createRerollAttemptTracker` encapsulating `attempts`, `stagedAttempts`, `liveAttempt`, `recordVariable`, `recordMap`, `beginTransaction`/`commitTransaction`/`rollbackTransaction` slice, `prepareRerollRollback`, `unsettledReroll`, `settleReroll`, `dropRerollAttempts` (`L1774-2001`, `L2023-2102`, `L2438-2446`, `L4400-4456`).
  9. **`server/src/data/chat/search.ts`**: `messageSearchSnippet`, `foldAscii`, `sliceWhole`, and `createChatSearch` encapsulating `message_search_nfc`, `searchChatLabel`, `searchBatch` (`L2302-2320`, `L4744-4883`, `L5196-5258`).
  10. **`server/src/data/chat/window.ts`**: `planWindow`, `readRows`, `rowsBytes`, `OMISSIBLE_WINDOW_META`, `WINDOW_META_COUNTS`, `fieldStatement` cache (passed in or encapsulated) (`L2394-2620`, `L4473-4535`).
  11. **`server/src/data/chat/snapshot.ts`**: `walkChatSnapshot`, `createChatStagingSink`, `copyStagedChats` (`L5260-5687`, excluding `STAGED_CHAT_SEQS` in `schema.ts`).
  12. **`server/src/data/chat/applyOps.ts`**: Decompose `applyGroup` into a small orchestrator (~120L) plus cohesive op handlers sharing a typed `GroupApplyContext` (pre-checks & idempotency, `applyCreate`, `applyReplace`, `applyPatchLore`, `applyMeta`, `applyAppend`, `applyMessageEdit`, `applyRemove`, `applyBegin`, `applySelectCandidate`, `applySetTranslation`, `commitMetaChange` helper eliminating the 4× repeated metadata-commit snippet, `finalizeGroup`).
- **Parts That Must NOT Be Separated (& Why)**:
  - **The synchronous `db.transaction` boundary & `writeChatMeta` single-writer invariant**: `writeChatMeta` (`L2687-2724`) must keep writing `chatMetadata.meta` and `chatSummaries` together in the same synchronous transaction; never split projection updates into post-commit hooks or async calls.
  - **`applyGroup` pre-check order**: `rememberedResult` → `expired` → `useTrash` → `chatTrashed` → `refusedByLock` → `baseRevision`/`selectRestoreFloor` must remain one linear gate inside `applyGroup` before any op mutates state.
  - **Transaction staging of `attempts`/`stagedAttempts` and `messageCounts`/`stagedMessageCounts`**: Both must flip atomically with `beginTransaction`/`commitTransaction`/`rollbackTransaction` driven by `resourceStore.ts`.
  - **`openChatSchema` single `BEGIN IMMEDIATE` transaction**: `trashedAt`, v3→v4 split, DDL, reroll recovery, event-source backfill, memory column ALTERs, and summary rebuild must execute inside one transaction in their current order.
  - **`walkChatSnapshot` row-streaming validation**: Keep single-row streaming (`snapshotRows`) and re-reading `selectRerollPayload` rather than buffering all payloads in memory (protects the 256 MiB budget).
- **Proposed File & Directory Structure** (matching existing `server/src/data/normalize/` and `server/src/data/restore/` subfolder conventions):
  ```text
  server/src/data/
    storePrimitives.ts        # leaf errors/serialize/nextRevision/snapshot helpers (breaks 7-file SCC)
    memorySchema.ts           # MEMORY_*_SQL (deduped live+staged table builder)
    chatStore.ts              # slim facade (~250-350L): createChatTables wiring + public re-exports
    chat/
      types.ts                # shared chat store types, ChatChangeConflict, pure JSON/int helpers
      schema.ts               # CHAT_*_SQL, STAGED_CHAT_SEQS, COUNT_USER_TURNS_SQL, openChatSchema
      summary.ts              # summaryFields/Text/WithHead, freshSummaryText, lastMessageHead(s)
      feedDiff.ts             # messageOrderAfterChange, chatMetaFields, chatRowDiff, chatFeedChange
      prepare.ts              # prepareChatGroups, prepareChatOrders, prepareOp, withoutProjection
      rerollRecovery.ts       # durable reroll journal & variable provenance tracker
      window.ts               # planWindow, readRows, rowsBytes
      search.ts               # messageSearchSnippet, searchBatch, searchChatLabel
      applyOps.ts             # GroupApplyContext + per-op handlers + commitMetaChange + finalizeGroup
      snapshot.ts             # walkChatSnapshot, createChatStagingSink, copyStagedChats
  ```
- **Dependencies Before vs After**:
  - _Before_: `resourceStore.ts ↔ chatStore.ts ↔ chats.ts ↔ resourceStore.ts`, `checkpointStore.ts → chatStore.ts → resourceStore.ts`, `memoryStore.ts → chatStore.ts → resourceStore.ts` (7-file static value SCC!).
  - _After_:
    ```text
    storePrimitives.ts (zero data/* imports)
       ↑
    chats.ts, memorySchema.ts, chat/types.ts
       ↑
    chat/{schema,summary,feedDiff,prepare,rerollRecovery,window,search,snapshot}.ts
       ↑
    chat/applyOps.ts → chatStore.ts (facade)
       ↑
    resourceStore.ts, checkpointStore.ts (→ chat/schema.ts), memoryStore.ts (→ chat/schema.ts, memorySchema.ts)
    ```
    Strict DAG with **zero** static value cycles across all 7 files!
- **Circular Dependency Prevention Strategy**:
  - Leaf `storePrimitives.ts` imports nothing from `server/src/data/`.
  - All internal modules use relative `.ts` imports, `import type` for types, and erasable TypeScript (required for Node >= 24 type stripping per `STRUCTURE.md` T1/T2 — no enums, no parameter properties, no runtime namespaces).
  - `chat/applyOps.ts` receives `db`, prepared statements, `guard`, `hooks`, `tokens`, and state trackers via `GroupApplyContext` (dependency injection, no back-import to `chatStore.ts` or `resourceStore.ts`).
  - `memorySchema.ts` is pure SQL string exports imported by `chat/schema.ts` and `memoryStore.ts` (eliminates `memoryStore.ts → chatStore.ts`).
- **Preserving Existing Public APIs**:
  - Keep `server/src/data/chatStore.ts` re-exporting all **20 value** and **14 type** exports unchanged (`createChatTables`, `openChatSchema`, `prepareChatGroups`, `prepareChatOrders`, `walkChatSnapshot`, `createChatStagingSink`, `copyStagedChats`, `chatMetaFields`, `messageOrderAfterChange`, `writesMessageText`, `messageSearchSnippet`, `CHAT_*_SQL`, `COUNT_USER_TURNS_SQL`, `STAGED_CHAT_SEQS`, `MAX_CHAT_GROUP_IDS`, `MAX_GENERATION_HISTORY`, `SUMMARY_PROJECTION_VERSION`, plus all 14 exported types).
  - Zero changes to HTTP routes, `ChatOp` wire shapes, `LiveChatChange`, SQLite table/column names, snapshot layout, or `SUMMARY_PROJECTION_VERSION`.
- **Phased Extraction Sequence** (each phase a small, independently mergeable PR):
  1. **Phase 0 (Docs & Test Safety Net)**: Add focused tests for `chat_receipt_skips`/`ignoreMemoryReceipts`, `MAX_REROLL_ROLLBACK_TOTAL_BYTES`, `firstMessageDisabled` snapshot repair, and combined legacy `openChatSchema` migrations. Document `ignoreMemoryReceipts` in `server-resources.md`.
  2. **Phase 1 (Break the 7-file SCC)**: Extract `storePrimitives.ts` (re-export from `resourceStore.ts`) and `memorySchema.ts` (deduplicating live/staged table SQL). Point `chats.ts` to `storePrimitives.ts`. Verify zero SCC between `chats.ts`, `memoryStore.ts`, `chatStore.ts`, `checkpointStore.ts`, `resourceStore.ts`.
  3. **Phase 2 (Pure leaf modules)**: Extract `chat/types.ts`, `chat/prepare.ts` (decomposing `prepareOp` per op), `chat/summary.ts` (pure helpers first), and `chat/feedDiff.ts` (`messageOrderAfterChange`, `chatMetaFields`, `chatRowDiff`).
  4. **Phase 3 (Schema & Snapshot)**: Extract `chat/schema.ts` (`CHAT_*_SQL`, `STAGED_CHAT_SEQS`, `COUNT_USER_TURNS_SQL`, `openChatSchema`) and `chat/snapshot.ts` (`walkChatSnapshot`, `createChatStagingSink`, `copyStagedChats`). Update `checkpointStore.ts`, `memoryStore.ts`, and `chatHistoryStore.ts` to import leaf constants from `chat/schema.ts`.
  5. **Phase 4 (Stateful sub-engines inside `createChatTables`)**: Extract `chat/search.ts`, `chat/window.ts`, and `chat/rerollRecovery.ts`.
  6. **Phase 5 (`applyGroup` decomposition)**: Extract `chat/applyOps.ts` with typed `GroupApplyContext` and per-op handlers (`applyMeta`, `applyMessageEdit`, `applyAppend`, etc.) + `commitMetaChange` helper; replace closure `applyingOp` mutation with explicit op-index wrapping on thrown `ResourceValidationError`.
  7. **Phase 6 (Docs & Ownership update)**: Update `docs/structure/ownership.json` (`chatStore.ts` + `chat/*.ts`, `memorySchema.ts`, `storePrimitives.ts`) and cross-links across the owning guides (`server-resources`, `live-update-feed`, `structured-memory/*`).
- **Tests to Reinforce Beforehand**:
  - Direct tests for `isReceiptOnlyPatch` + `chatRevision(..., { ignoreMemoryReceipts: true })` (apply, rollback, non-receipt patch, candidate cleanup, chat deletion trigger cleanup).
  - `MAX_REROLL_ROLLBACK_TOTAL_BYTES` enforcement with injected/scaled budget or boundary test.
  - `walkChatSnapshot` repairing non-boolean `firstMessageDisabled` and rejecting malformed `chatRerollAttempts` payloads.
  - Combined `openChatSchema` test upgrading a synthetic v3 fixture lacking `trashedAt`, `memory_event_sources`, `adoptionDeclined`, `heldCandidates`, and `runId` in one open.
  - Multi-op `applyGroup` matrix: `targetedMeta` combined with `append` checkpoint cleanup, `patchLore` / `selectCandidate` in same group (forcing whole-metadata path), and `refusesHypaV3Data` across both `meta` and `replace`.
- **Phase-by-Phase Verification Methods**:
  - After every phase: `pnpm check:changed`, `pnpm format:changed`, focused Vitest suite per `server-resources.md`:
    `pnpm --silent test:agent server/src/tests/{resourceStore,normalizationPass,chats,chatStore*,chatPatch,chatSourceGeneration,chatSummaries,chatCheckpoint*,sqliteSynchronous,rerollRecovery,chatFeedPatches,messageSearch,chatWindowEfficiency,chatTrash*,backups.chats,backups.snapshots,serverPerfH1}.test.ts`
  - Plus `pnpm --silent test:agent --changed` (or bare `pnpm test:agent` for Phase 1 SCC break across `server/src/data/`).
  - After Phase 0 tests: `pnpm check:tests`.
  - After Phase 6 doc updates: `pnpm check:docs` + `pnpm exec prettier --write <touched docs>`.
  - After Phase 5 (`applyGroup` split): `pnpm --silent test:agent --e2e e2e/lazyChats.spec.ts e2e/multiClient.spec.ts e2e/rerollCandidates.spec.ts e2e/multiClientGeneration.spec.ts` (note: human/runner gate per repo config if required; mark unverified if skipped).
  - Before each phase commit: `rg` changed exports across `src`, `server`, `shared`, `util`, `e2e`, `docs` (`STRUCTURE.md` V4).
- **Anticipated Side Effects & Rollback Procedures**:
  - _Primary risk_: Subtle behavioral drift during Phase 5 (`applyGroup` split) in check ordering, `targetedMeta` vs whole-meta fallback, or `attempts`/`stagedAttempts` rollback state, or ESM TDZ if any new module accidentally re-imports `resourceStore.ts`.
  - _Mitigation / Rollback_: One small PR per phase with unchanged facade re-exports. Any failing phase reverts cleanly via a single `git revert` with zero SQLite schema migration or client wire-format rollback needed.
- **Tradeoffs / Drawbacks of Separation**:
  - Jumps from 1 file to ~12 files inside `server/src/data/` (requires defining `GroupApplyContext` interface carrying prepared statements and callbacks, adding mild indirection/plumbing).
  - Extra file hops when tracing a cross-cutting bug that spans `prepare.ts` → `applyOps.ts` → `feedDiff.ts` → `summary.ts`.
  - Temporarily broadens `docs/structure/ownership.json` entries and requires coordinating with concurrent `resourceStore.ts` / `memoryStore.ts` work (since Phase 1 touches shared imports).
  - Splitting `applyGroup` requires careful discipline not to create premature generic op-runner abstractions — plain named per-op functions over a concrete `GroupApplyContext` stay readable and idiomatic.
- **Expected Agent Efficiency Gains** `[E]`:
  - Today: editing a single concern (e.g., `planWindow`, `searchBatch`, `prepareOp`, or `walkChatSnapshot`) often triggers reads across `25k-71k` tokens of `chatStore.ts`.
  - After extraction: focused tasks load **1–2** cohesive files (`~3k-12k` est. tokens each — an estimated **`75-85%` token reduction** on targeted edits to search, windowing, snapshots, validation, feed diffing, or reroll recovery) and drastically reduce parallel git merge conflicts across the 602 co-changed files.

### 11. Scoring Breakdown

#### Necessity (`87 / 100`)

| Category                       | Max | Score | Confidence | Evidence-based Rationale                                                                                                                                                                                                                                                                                                                          |
| ------------------------------ | --- | ----- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Responsibility entanglement    | 25  | 23    | High       | `[M]` 11 distinct concerns across 4 `docsOwner` guides (chat DDL, memory/rebuild DDL + triggers, open-time migrations, `ChatOp` prep, live write engine, reroll journal, summary projection, feed diffing, window/reads, trash/orders/search, snapshot walk/install). Slight deduction because most share the `chats`/`messages` SQLite contract. |
| Change frequency & growth rate | 20  | 18    | High       | `[M]` `commits30d=56` (`>=50`), `commits90d=128` (`>=120`), `net30d=+1,600`, `net90d=+5,687`, `churn90d=8,433`; last commit `2026-12-25` (1 day before baseline). Band `16-20`; `-2` from max because `commits100c=1`.                                                                                                                            |
| Function complexity            | 15  | 15    | High       | `[M]` Inner `applyGroup` is `1,135L` with `cyc=380`, `cog=741`, `nest=6` (nearly 3× severe thresholds `140`/`250`), plus `prepareOp` (`327L`, `cyc=138`, `cog=148`), `walkChatSnapshot` (`324L`, `cyc=104`, `cog=155`), `planWindow` (`173L`), `chatFeedChange` (`158L`), inside a `3,184L` factory closure.                                      |
| Dependencies & coupling        | 15  | 9     | High       | `[M]` `fanOut=16` (`14` value), `fanInProd=10` (`7` value), embedded in the **7-file static value SCC** (and 31-file any-edge SCC), `cochangeDistinct90d=602` (`resourceStore.ts` co-changed `60`×). Top of `6-9` High band (not hub fan-in).                                                                                                     |
| Agent navigation cost          | 15  | 14    | High       | `[E]`/`[M]` `~71,567` est. tokens (`>60k` Extreme band), `5,687` lines (7× a single `800L` read window), `applyGroup` separated by >1,000L from its prepared statements and caches, spans 4+ guides with minor undocumented temp-table state (`chat_receipt_skips`).                                                                              |
| File size                      | 10  | 8     | High       | `[M]` `5,687` lines falls squarely in `5,000-5,999: 8`.                                                                                                                                                                                                                                                                                           |

#### Risk (`61 / 100`)

| Category                     | Max | Score | Confidence | Evidence-based Rationale                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------- | --- | ----- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data consistency & loss risk | 25  | 24    | High       | `[M]`/`[J]` Primary source-of-truth SQLite store for all chats, messages, orders, fences, trash marks, idempotency receipts, checkpoint restore floors, reroll journals, v3→v4 migration, and restore install. Bugs can corrupt, lose, duplicate, or resurrect persisted chat history.                                                                                                                |
| Shared state & side effects  | 20  | 11    | Medium     | `[M]` `0` module globals, `7` mutable closure bindings (`attempts`, `stagedAttempts`, `lastMessageHeads`, `messageCounts`, `stagedMessageCounts`, `fieldStatements`, `applyingOp`) + `97` prepared statements + TEMP table/trigger + custom SQLite fn + persistent DB I/O + `guard` coupling. Top of `8-11` band (verified `fsCalls`/`storageDom` dossier hits are false positives).                  |
| Lack of tests                | 20  | 5     | Medium     | `[M]` Strong coverage: `12` direct files (`12,466L`, `274` cases) + `20+` indirect/harness suites (e.g. `chatStore.messages`, `chatStore.meta`, `rerollRecovery`, `messageSearch`, `chatWindowEfficiency`, `chatTrash*`) + E2E specs. Gaps: `chat_receipt_skips`/`ignoreMemoryReceipts`, `MAX_REROLL_ROLLBACK_TOTAL_BYTES`, `firstMessageDisabled` walk repair, runtime branch coverage not measured. |
| Async & order dependencies   | 15  | 5     | Medium     | `[M]` `asyncFnCount=0, awaitCount=0` (strictly synchronous `DatabaseSync`), keeping it well below async-race bands; elevated above `0-2` due to `db.isTransaction` memo gating, staged rollback commit order, `BEGIN IMMEDIATE` migration ordering, `applyGroup` gate ordering, generation fences, and `MessageGuard` checks.                                                                         |
| Impact on external APIs      | 10  | 9     | High       | `[M]` Persisted SQLite v4 schema & snapshot layout, cross-client `ChatOp` / `LiveChatChange` / `ChatFeedPayloads` / `chatWindows` / `messageSearch` contracts, `20` value + `14` type exports. Band `9-10`.                                                                                                                                                                                           |
| Circular dependency risk     | 10  | 7     | High       | `[M]` Embedded in **7-file static value SCC** (`chatStore.ts`, `chats.ts`, `checkpointStore.ts`, `dataHealth.ts`, `memoryStore.ts`, `resourceStore.ts`, `snapshots.ts`) under Node >= 24 type-stripping ESM semantics. Naive splitting risks TDZ unless leaf primitives are extracted first. Band `6-8`.                                                                                              |
