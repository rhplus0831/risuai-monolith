# Inter-Module Dependency Analysis

- **Baseline commit**: `433a985e0d7ed342f3b24d31fbf9d1e139870ec7`
- **Graph scope**: **2,169** tracked `.ts`/`.svelte`/`.js`/`.mjs`/`.cjs` files across `src/`, `server/`, `shared/` (excluding `src/ts/rpack/`). SCC analysis runs over the **1,017** `production` nodes only.
- **Note on fixture imports**: Raw graph `fanInProd` includes `server/src/tests/fixtures/` files for `shared/structuredMemory.ts` (9 fixtures → **96** real prod importers) and `shared/promptCacheDiff.ts` (1 fixture → **1** real prod importer), and `assemble.ts` (2 fixtures → **2** real prod importers). Verified corrections appear in the individual target reports.

---

## 1. Repository-Wide Circular Dependency Census (Tarjan SCC) `[M]`

| Edge Type Included                                      | SCC Count | Sizes (descending)                              | Impact                                                                                           |
| ------------------------------------------------------- | --------: | ----------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **Static value edges** (non-dynamic, non-`import type`) |    **10** | `53, 7, 7, 3, 2, 2, 2, 2, 2, 2`                 | Highest risk: TDZ, ESM init-order sensitivity, Node type-stripping coupling, test mock fragility |
| **All value edges** (incl. dynamic `import()`)          |     **7** | `106, 7, 7, 3, 2, 2, 2`                         | Client static SCC expands to 106 files when dynamic imports merge in                             |
| **Any edge** (incl. `import type` / `export type`)      |    **14** | `124, 44, 31, 29, 6, 3, 3, 2, 2, 2, 2, 2, 2, 2` | Mostly benign at runtime under `verbatimModuleSyntax`, but increases cognitive coupling          |

### All 10 Static Value-Edge SCCs `[M]`

1. **Client Core SCC (53 files)**: `alert.ts`, `characterCards.ts`, `characters.ts`, `chatFold.svelte.ts`, `globalApi.svelte.ts`, `interchangeability.ts`, `lowLevelAccessImport.ts`, `model/credentials.ts`, `model/modellist.ts`, `network/auxFetch.ts`, `network/generationJobs.ts`, `parser/chatVar.svelte.ts`, `parser/parser.svelte.ts`, `parser/remoteMediaTrust.svelte.ts`, `parser/transformClient.ts`, `plugins/apiV3/pluginContext.ts`, `pngChunk.ts`, `process/chatMemoryInherit.svelte.ts`, `process/files/inlays.ts`, `process/infunctions.ts`, `process/mcp/{mcp,mcplib,pluginmcp}.ts`, `process/modules.ts`, `process/processzip.ts`, `process/request/{request,transport}.ts`, `process/stringlize.ts`, `process/templates/chatTemplate.ts`, `process/transformers.ts`, `realmTerms.ts`, `storage/{assetQueue,characterOrder,characterStore.svelte,characterVersions.svelte,charxImportClient,chatBinding.svelte,chatEdits,chatMemory.svelte,chatStore.svelte,database.svelte,moduleImportClient,presets.svelte,realmImportClient,resourceSync.svelte,serverImportClient}.ts`, `stores.svelte.ts`, `toggles/chatToggles.svelte.ts`, `tokenizer.ts`, `translator/{chatTranslation.svelte,storedTranslation.svelte,translator}.ts`, `util.ts` (all under `src/ts/`).
2. **Server Data SCC (7 files)**: `server/src/data/{chatStore,chats,checkpointStore,dataHealth,memoryStore,resourceStore,snapshots}.ts`.
3. **Server Prompt SCC (7 files)**: `server/src/prompt/{assemble,runner}.ts`, `server/src/prompt/memory/memoryTasks.ts`, `server/src/prompt/memory/structured/{chapters,rebuild,recordJob,testRun}.ts`.
4. **Server LLM SCC (3 files)**: `server/src/llm/{request.ts,openAI/requests.ts,openAI/responses.ts}`.
5. **Storage/Thumbnails (2 files)**: `server/src/http/assetThumbnails.ts` ↔ `server/src/routes/storage.ts` _(outside large-file set)_.
6. **Backups (2 files)**: `server/src/routes/backups.ts` ↔ `server/src/routes/backupsUpstreamExport.ts` _(outside large-file set)_.
7. **Server Commands (2 files)**: `src/ts/process/chatStatus.svelte.ts` ↔ `src/ts/process/serverCommands.ts`.
8. **Event Feed / Remote Send (2 files)**: `src/ts/network/eventFeed.ts` ↔ `src/ts/network/remoteSend.ts` _(outside large-file set)_.
9. **Hypa Memory (2 files)**: `src/ts/process/memory/contextualEmbedding.ts` ↔ `src/ts/process/memory/hypamemory.ts` _(outside large-file set)_.
10. **LoreBook UI (2 files)**: `src/lib/SideBars/LoreBook/LoreBookData.svelte` ↔ `src/lib/SideBars/LoreBook/LoreBookList.svelte` _(outside large-file set)_.

_(Note: 5 of the 10 static value SCCs — #1, #2, #3, #4, and #7, covering 72 files — are directly targeted by this audit's extraction designs!)_

---

## 2. Surgical SCC Dissolution Blueprints

### 2.1 Dissolving the 7-File `server/src/data/` Static Value SCC

```mermaid
flowchart LR
  subgraph Before["Before (7-file Static Value SCC)"]
    RS["resourceStore.ts (5,737L)"] <--> CS["chatStore.ts (5,687L)"]
    RS <--> MS["memoryStore.ts (2,805L)"]
    CS --> MS
    CP["checkpointStore.ts"] --> RS
    CP --> CS
    CP --> MS
    CH["chats.ts"] --> RS
    DH["dataHealth.ts"] --> RS
    SN["snapshots.ts"] --> RS
  end
  subgraph After["After (Strict DAG)"]
    SP["storePrimitives.ts (new leaf)"]
    MEMS["memory/schema.ts (new leaf)"]
    RS2["resourceStore.ts"] --> CS2["chatStore.ts"]
    RS2 --> MS2["memoryStore.ts"]
    CS2 --> SP
    CS2 --> MEMS
    MS2 --> SP
    MS2 --> MEMS
    RS2 --> SP
    CP2["checkpointStore.ts"] --> SP
    CH2["chats.ts"] --> SP
    DH2["dataHealth.ts"] --> SP
    SN2["snapshots.ts"] --> SP
  end
```

- **Extracted leaf `server/src/data/storePrimitives.ts`** holds: `isValidResourceId`, `nextRevision`, `NOT_A_RESOURCE_DATABASE`, `ResourceValidationError`, `ResourceConflictError`, `serialize`, `snapshotRows`, `snapshotTableGroup` (from `resourceStore.ts`), plus `COUNT_USER_TURNS_SQL` and `STAGED_CHAT_SEQS` (from `chatStore.ts`).
- **Critical placement rule**: `snapshotRows` / `snapshotTableGroup` MUST live in `storePrimitives.ts` (not `storeSnapshot.ts`) or a new 4-file cycle forms immediately.
- **Extracted leaf `server/src/data/memory/schema.ts`** holds deduplicated `MEMORY_*_SQL` (from `chatStore.ts`) + memory-store DDL helpers (from `memoryStore.ts`).

### 2.2 Dissolving the 7-File `server/src/prompt/` Static Value SCC

```mermaid
flowchart LR
  subgraph Before["Before (7-file Static Value SCC)"]
    A["assemble.ts (5,506L)"] --> MT["memoryTasks.ts (2,318L)"]
    MT --> REC["chapters / rebuild / recordJob / testRun"]
    REC --> R["runner.ts (3,024L)"]
    R --> A
  end
  subgraph After["After (Strict DAG)"]
    LIM["memory/limits.ts (new leaf)"]
    JH["memory/jobHost.ts (new leaf)"]
    A2["assemble.ts"] --> LIM
    MT2["memoryTasks.ts"] --> LIM
    MT2 --> JH
    REC2["chapters / rebuild / recordJob / testRun"] --> LIM
    REC2 --> JH
    R2["runner.ts"] --> A2
    R2 --> JH
  end
```

- **Root causes verified**: `assemble.ts:138` imports _only_ `MEMORY_TASK_LIMITS` from `memoryTasks.ts` (used at `:896`). Eight of `runner.ts`'s 9 production callers import _only_ the 6 job-to-memory helpers (`runner.ts:809-1018`).
- **Layering rule**: `jobHost.ts` imports `hasRequestTriggers`/`parseChatML` from `../triggers.ts` — `server/src/prompt/triggers/` must stay strictly below `jobHost.ts` and `runner.ts`.

### 2.3 Dissolving the 3-File `server/src/llm/` Static Value SCC

```mermaid
flowchart LR
  subgraph Before["Before (3-file Static Value SCC)"]
    RQ["llm/request.ts"] --> OAR["openAI/requests.ts"]
    OAR -->|"export { requestOpenAIResponseAPI } (:66)"| OARES["openAI/responses.ts"]
    OARES -->|"isOutputTokenCap / enforceOutputTokenCap"| RQ
  end
  subgraph After["After (Strict DAG)"]
    SH["llm/shared.ts (existing, 18KB)"]
    RQ2["llm/request.ts"] --> SH
    RQ2 --> OAR2["openAI/requests.ts"]
    RQ2 --> OARES2["openAI/responses.ts"]
    OAR2 --> SH
    OARES2 --> SH
  end
```

- **Double fix**: Move `isOutputTokenCap`, `enforceOutputTokenCap`, `invalidOutputTokenCap` (plus shared `stopsToolLoop` and `autofillRequestUrl`) into existing `server/src/llm/shared.ts`, AND replace `openAI/requests.ts:66`'s barrel re-export by importing `requestOpenAIResponseAPI` directly in `llm/request.ts:33`.

### 2.4 Breaking High-Value Client SCC Edges

- **`src/ts/process/serverCommands.ts` ↔ `src/ts/process/chatStatus.svelte.ts` (2-file static SCC)**: Extract `src/ts/process/followedJobs.ts` (`followedJobs`, `loadingJobChats`, `viewingJobs`, `followedJobsOf`, `chatStatusKey`), eliminating the lazy `fromStore` workaround in `chatStatus.svelte.ts:40,72`.
- **`src/ts/process/structuredMemory.svelte.ts` (106-file dynamic-value SCC)**: Move the single `void import("../alert")` call from `structuredMemory.svelte.ts:4235` to its sole production caller `memoryRecordPress.ts:159`, severing the 4,347L module completely out of the 106-file value SCC.
- **`src/ts/parser/parser.svelte.ts` import-side-effect hub (53-file static SCC)**: Extract **`src/ts/hash.ts`** (3-line `hasher`) so `characterCards.ts:56` and `globalApi.svelte.ts:10` stop pulling global `DOMPurify.addHook` and 3 `$effect.root` blocks on import.
- **`src/ts/storage/chatStore.svelte.ts` (53-file static SCC, 167 prod importers)**: Only **1** outgoing static value edge enters the SCC (`src/ts/alert.ts` at `:86`, which imports only `type { ChatRef }` back). Keeping `chatStore.svelte.ts` as a thin facade while moving `firstWords`/`loreLabel`/`refusedTitles` to `src/ts/storage/chatNoticeLabels.ts` breaks unnecessary store coupling from `journalRecovery.ts` and `ReloadNotice.svelte`.
- **Remaining 53-file client core SCC**: Full dissolution requires follow-up work across non-large-file members (`database.svelte.ts`, `stores.svelte.ts`, `alert.ts`, `characterStore.svelte.ts`, `chatEdits.ts`, `modules.ts`, etc.) outside this audit's extraction PRs. Every proposed client extraction strictly avoids adding _new_ back-edges into the SCC.

### 2.5 Minor Cross-File Cycles Also Found

- **`server/src/prompt/memory/structured/retrieve.ts:50` ↔ `dynamicItems.ts:68`** (type-only cycle inside 44-file `inAnyEdgeSCC`): Move `PageReading` and `PlacedEvent` types into `lanes.ts`.
- **`server/src/jobs/generationJobs.ts` ← `server/src/llm/requests.ts`** (single-helper runtime edge for `markFailure` + duplicated 30-min timeout): Extract `server/src/jobs/jobFailure.ts` (`markFailure`, `JOB_MAX_DURATION_MS`).
- **`server/src/routes/structuredMemory.ts:144` → `server/src/prompt/memory/structured/writer.ts`** (2-helper edge for `allowsAdoption`, `chatAdoptionHold`): Extract `server/src/prompt/memory/structured/writerSettings.ts`.
- **`server/src/data/chatHistoryStore.ts` → `server/src/routes/storage.ts`** (inward layer inversion for `isAssetStorageKey`): Candidate for a future `server/src/data/assetKeys.ts` leaf if touched.
- **`server/src/prompt/memory/structured/{edits,pages,facts}.ts`** (3-file type-only SCC via `EditStamp`): Benign under `import type`.
- **`shared/{database,jobs,contextReport,structuredMemory}.ts`** (29-file type-only SCC): Strictly `import type`; keep `database.ts`, `jobs.ts`, and `contextReport.ts` untouched to avoid injecting runtime edges.

---

## 3. Hubs Among the 55 Audited Targets `[M]`

Across the 55 audited targets themselves, there are **237 directed import edges**:

| Highest Fan-In (among 55 targets)       | Edges | Highest Fan-Out (among 55 targets)              | Edges |
| --------------------------------------- | ----: | ----------------------------------------------- | ----: |
| `shared/database.ts`                    |    34 | `src/lib/ChatScreens/DefaultChatScreen.svelte`  |    13 |
| `shared/structuredMemory.ts`            |    27 | `server/src/prompt/assemble.ts`                 |    11 |
| `src/ts/storage/chatStore.svelte.ts`    |    16 | `server/src/prompt/runner.ts`                   |    11 |
| `shared/jobs.ts`                        |    15 | `src/ts/plugins/apiV3/v3.svelte.ts`             |    10 |
| `src/ts/globalApi.svelte.ts`            |    10 | `server/src/routes/structuredMemory.ts`         |    10 |
| `server/src/data/resourceStore.ts`      |    10 | `server/src/prompt/memory/memoryTasks.ts`       |    10 |
| `src/ts/storage/resourceSync.svelte.ts` |     9 | `server/src/app.ts`                             |    10 |
| `src/ts/storage/records.svelte.ts`      |     7 | `server/src/prompt/memory/structured/writer.ts` |     9 |
| `server/src/data/memoryStore.ts`        |     7 | `src/lib/ChatScreens/Chat.svelte`               |     8 |
| `shared/contextReport.ts`               |     7 | `src/ts/characters.ts`                          |     8 |

---

## 4. Canonical Reconciled Proposed Paths (Cross-Target Deduplicated)

| Canonical New / Target Path                             | Source File(s)                                                      | Primary Purpose                                                                                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `server/src/data/storePrimitives.ts`                    | `resourceStore.ts`, `chatStore.ts`                                  | Leaf validators, errors, revision/snapshot helpers, `COUNT_USER_TURNS_SQL`, `STAGED_CHAT_SEQS` (breaks 7-file data SCC)             |
| `server/src/data/memory/schema.ts`                      | `chatStore.ts`, `memoryStore.ts`                                    | Deduplicated `MEMORY_*_SQL` DDL + memory schema helpers                                                                             |
| `server/src/data/memory/sourceHash.ts`                  | `memoryStore.ts`                                                    | Pure `messageSourceHash` leaf (cuts hash-only callers from data SCC)                                                                |
| `server/src/prompt/memory/limits.ts`                    | `assemble.ts`, `memoryTasks.ts`                                     | `MEMORY_TASK_LIMITS` + `MemoryTaskLimits` (zero imports, breaks prompt SCC)                                                         |
| `server/src/prompt/memory/jobHost.ts`                   | `runner.ts` (+ dedup `memoryTasks.ts`)                              | 6 job-to-memory adapter helpers (breaks residual 6-file prompt SCC)                                                                 |
| `server/src/llm/shared.ts` _(existing)_                 | `llm/request.ts`, `openAI/requests.ts`, `anthropic.ts`              | `isOutputTokenCap`, `enforceOutputTokenCap`, `invalidOutputTokenCap`, `stopsToolLoop`, `autofillRequestUrl` (breaks 3-file LLM SCC) |
| `server/src/jobs/jobFailure.ts`                         | `generationJobs.ts` (+ dedup `llm/requests.ts`)                     | `markFailure` + `JOB_MAX_DURATION_MS`                                                                                               |
| `server/src/prompt/memory/structured/writerSettings.ts` | `writer.ts`                                                         | `allowsAdoption` + `chatAdoptionHold` (cuts `routes/structuredMemory.ts → writer.ts`)                                               |
| `src/ts/hash.ts`                                        | `parser.svelte.ts` (`characterCards.ts`, `globalApi.svelte.ts`)     | 3-line SHA-256 `hasher` (avoids DOMPurify/`$effect.root` side effects on import)                                                    |
| `src/ts/storage/chatNoticeLabels.ts`                    | `chatStore.svelte.ts` (`journalRecovery.ts`, `ReloadNotice.svelte`) | Pure `firstWords`, `loreLabel`, `refusedTitles` formatters                                                                          |
| `src/ts/process/followedJobs.ts`                        | `serverCommands.ts`                                                 | Store/key helpers (breaks 2-file `serverCommands ↔ chatStatus` SCC)                                                                 |
| _(move call)_ `memoryRecordPress.ts:159`                | `structuredMemory.svelte.ts:4235`                                   | Relocate `alertError` toast (breaks 106-file dynamic SCC for Structured Memory)                                                     |

_(Special naming/build guardrails: preserve `vite.config.ts:36` `logSites` when extracting `v3.svelte.ts`; rename `recoverJobChat` internally to `recoverBarrierJobChat` in `jobChannel.ts` vs `recoverFollowedJobChat` in `serverCommands.ts`; defer renaming `server/src/llm/request.ts` vs `requests.ts` to avoid 56+ caller churn during extractions.)_
