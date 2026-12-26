# Server Circular-Dependency Reduction Results (Plan 1)

This report records the reproducible dependency-graph measurements, file size changes, compatibility checks, and regression verification for Plan 1 (**Reduce server-side circular dependencies**), comparing the pre-audit baseline (`433a985e0`), the pre-plan pilot baseline (`cb88d829c`), each intermediate phase commit, and the final implementation (`9acc3813f`).

## Summary Verdict

- **All three targeted server runtime SCCs are eliminated** across both `static` (static value imports/re-exports) and `value` (static + dynamic `import()`) graphs, with **zero replacement runtime cycles** (`0` added runtime SCCs, `0` new cyclic nodes).
- **Exact match with the pre-plan re-verification target** in [09-graph-review.md](09-graph-review.md):
  - `static` SCCs dropped from **10 → 7** (`[53, 7, 3, 2, 2, 2, 2, 2, 2, 2]` at `cb88d829c` → `[53, 2, 2, 2, 2, 2, 2]` at `9acc3813f`).
  - `value` (dynamic-inclusive) SCCs dropped from **7 → 4** (`[106, 7, 3, 2, 2, 2, 2]` at `cb88d829c` → `[106, 2, 2, 2]` at `9acc3813f`).
  - `all` (type-inclusive) SCC count remained **14**, while the server data type-inclusive group shrank from **31 → 26** files (five data modules exited even type-inclusive cycles) and `server/src/prompt/runner.ts` exited the 44-file prompt/jobs type-inclusive group.
- **Public compatibility preserved**: AST export comparison across 14 pre-existing core server modules (`cb88d829c..9acc3813f`: 11 modified in Plan 1 plus 3 unchanged core targets — `memoryTasks.ts`, `assemble.ts`, `openAI/requests.ts`) shows **0 dropped value exports** and **0 dropped type exports**; plain Node `v24.21.0` ESM loading verified `===` identity across all **23** public runtime re-exports (`1 + 6 + 8 + 2 + 3 + 2 + 1`: 22 Plan 1 re-exports plus `MEMORY_TASK_LIMITS` from Pilot 1) on 13 server modules.
- **No unexplained regressions**: Full default Vitest suite (`22,631 passed, 82 skipped` across 992 files), 4 new Plan 1 contract suites (`37 passed`), 6 affected slow-tagged server/shared test files (`14 passed, 91 skipped`), 9 affected Playwright E2E specs (`32 passed`), `pnpm check:changed`, `pnpm check`, `pnpm check:tests`, `pnpm check:docs`, and `pnpm format:changed` all passed. The single known baseline E2E failure (`e2e/transformAndWindowedSeam.spec.ts:424`, `a v3 display handler`) reproduced identically against `cb88d829c`.

---

## 1. Measured Revisions

| Revision                                   | Short       | Phase / Milestone                                                                                         |
| ------------------------------------------ | ----------- | --------------------------------------------------------------------------------------------------------- |
| `433a985e0d7ed342f3b24d31fbf9d1e139870ec7` | `433a985e0` | Pre-audit baseline ([04](04-dependency-analysis.md), [09](09-graph-review.md), [16](16-pilot-results.md)) |
| `cb88d829c7e53d6a5fe10bc9cdd3070f75ea8353` | `cb88d829c` | Pre-plan pilot baseline (after `limits.ts`, `src/ts/hash.ts`, `recoveryDecisions.ts`, `sameJson.ts`)      |
| `b7aa7fe19c9b28774cd7268a7dd444c2c2094b67` | `b7aa7fe19` | Phase 1 (`RM-16`): extract `server/src/prompt/memory/jobHost.ts` from `runner.ts`                         |
| `fcf99fa489d648f80e0829ff749e6e4e3c530af1` | `fcf99fa48` | Phase 2 (`RM-17`): extract `server/src/data/storePrimitives.ts` and redirect store consumers              |
| `4d8e294e7ff6e48eed03e91c38329a80159b3388` | `4d8e294e7` | Phase 3 (`RM-18`): centralize Structured Memory SQLite schema in `server/src/data/memory/schema.ts`       |
| `9acc3813fb9adee1dbe14f12baa3e9acf5659efb` | `9acc3813f` | Phase 4 (`RM-19`): move output-token cap helpers to `server/src/llm/shared.ts` and direct-import adapter  |

All six revisions were measured with the exact same AST analyzer and Tarjan SCC algorithm in [graph-review.mjs](graph-review.mjs) (`--measure` / `--json`).

---

## 2. Graph Algorithm and Edge Classification

[graph-review.mjs](graph-review.mjs) scans `.ts`, `.js`, `.mjs`, `.cjs`, and `.svelte` files under `src/`, `server/`, and `shared/` (excluding `src/ts/rpack/`). Production nodes exclude `/tests/`, `/fixtures/`, `^src/lang/`, `.d.ts`, and `.(test|spec).` files. Every measured revision reported **0 parse errors**, **0 non-literal dynamic imports in production**, and the same **7 out-of-scope unresolved specifiers** (`src/etc/Airisu.webp`, `src/etc/bg.jpg`, `src/etc/send.mp3`, `src/ts/rpack/rpack_js`, `src/ts/rpack/rpack_js.js`, `version.json`, `vitest.testNetwork.ts`).

Directed edges between production modules are classified into three modes:

1. **`static` (runtime static value edges)**: `import` / `export ... from` declarations that import or re-export at least one runtime binding (including side-effect imports, `export *`, and mixed value+type declarations).
2. **`value` (all runtime value edges)**: `static` plus string-literal dynamic `import("...")` calls.
3. **`all` (runtime + type-only edges)**: `value` plus `import type`, `export type`, type-only named bindings, and `import("...").T` (`ImportTypeNode`). Under `verbatimModuleSyntax` and Node type stripping, type-only edges are erased at runtime.

### Phase-by-Phase Progression

| Revision    | Scanned |  Prod | Static edges | Dynamic edges | Type edges | Mode totals (`s`/`v`/`a`) | `static` SCCs                   | `value` SCCs              | `all` SCCs                                  |
| ----------- | ------: | ----: | -----------: | ------------: | ---------: | ------------------------- | ------------------------------- | ------------------------- | ------------------------------------------- |
| `433a985e0` |   2,169 | 1,016 |        5,220 |           156 |      1,184 | `5220 / 5375 / 6507`      | **10** `[53,7,7,3,2,2,2,2,2,2]` | **7** `[106,7,7,3,2,2,2]` | **14** `[124,44,31,29,6,3,3,2,2,2,2,2,2,2]` |
| `cb88d829c` |   2,176 | 1,020 |        5,225 |           156 |      1,186 | `5225 / 5380 / 6514`      | **10** `[53,7,3,2,2,2,2,2,2,2]` | **7** `[106,7,3,2,2,2,2]` | **14** `[124,44,31,29,6,3,3,2,2,2,2,2,2,2]` |
| `b7aa7fe19` |   2,178 | 1,021 |        5,232 |           156 |      1,189 | `5232 / 5387 / 6524`      | **9** `[53,7,3,2,2,2,2,2,2]`    | **6** `[106,7,3,2,2,2]`   | **14** `[124,44,31,29,6,3,3,2,2,2,2,2,2,2]` |
| `fcf99fa48` |   2,180 | 1,022 |        5,232 |           156 |      1,191 | `5232 / 5387 / 6526`      | **8** `[53,3,2,2,2,2,2,2]`      | **5** `[106,3,2,2,2]`     | **14** `[124,44,29,26,6,3,3,2,2,2,2,2,2,2]` |
| `4d8e294e7` |   2,182 | 1,023 |        5,236 |           156 |      1,191 | `5236 / 5391 / 6530`      | **8** `[53,3,2,2,2,2,2,2]`      | **5** `[106,3,2,2,2]`     | **14** `[124,44,29,26,6,3,3,2,2,2,2,2,2,2]` |
| `9acc3813f` |   2,183 | 1,023 |        5,237 |           156 |      1,191 | `5237 / 5392 / 6531`      | **7** `[53,2,2,2,2,2,2]`        | **4** `[106,2,2,2]`       | **14** `[124,44,29,26,6,3,3,2,2,2,2,2,2,2]` |

_Note on edge totals_: Each mode deduplicates directed `(source, target)` pairs. At `9acc3813f`, 1 directed pair carries both a `static` and a `dynamic` edge (`5237 + 156 - 5392 = 1`), and 52 directed pairs carry both a runtime (`value`) edge and a separate `type` edge (`5392 + 1191 - 6531 = 52`).

### Reconciliation With Pre-Plan Expectations

- **Pilot baseline vs. pre-audit baseline**: Pilot 1 (`13d16c1fb`, extracting `server/src/prompt/memory/limits.ts`) already removed 5 of the 7 prompt modules (`assemble.ts`, `memoryTasks.ts`, `chapters.ts`, `rebuild.ts`, `testRun.ts`) from the prompt SCC, shrinking it from 7 files to 2 (`[recordJob.ts, runner.ts]`), so `cb88d829c` started with **10** `static` SCCs (`[53, 7, 3, 2, 2, 2, 2, 2, 2, 2]`) and **7** `value` SCCs (`[106, 7, 3, 2, 2, 2, 2]`).
- **Exact match with [09-graph-review.md](09-graph-review.md)**: Plan 1 reduced `static` SCCs from **10 → 7** and `value` SCCs from **7 → 4**, matching [09-graph-review.md](09-graph-review.md) (`53,2,2,2,2,2,2` static; `106,2,2,2` dynamic-inclusive) with **zero divergence**.
- **Difference from [06-phased-refactoring-roadmap.md](06-phased-refactoring-roadmap.md)**: Section 4 of `06` originally projected `10 → 5` static SCCs assuming Wave 0 would also break client cycles (including `serverCommands.ts ↔ chatStatus.svelte.ts`). As independently established in [09-graph-review.md](09-graph-review.md), `chatStatus.svelte.ts` still calls `readChatAgain` from `serverCommands.ts`, and client-side restructuring was intentionally kept out of Plan 1.

---

## 3. Named SCC Membership (Before vs. After)

### 3.1 Dissolved Server Runtime SCCs (`static` and `value`)

All three targeted server cycles dissolved completely in both `static` and `value` modes:

1. **Prompt runtime SCC** (7 files at `433a985e0` → 2 files at `cb88d829c` → **dissolved in `b7aa7fe19`**):
   - At `433a985e0`: `server/src/prompt/{assemble,runner}.ts`, `server/src/prompt/memory/memoryTasks.ts`, `server/src/prompt/memory/structured/{chapters,rebuild,recordJob,testRun}.ts` (15 internal static edges).
   - At `cb88d829c`: `server/src/prompt/memory/structured/recordJob.ts`, `server/src/prompt/runner.ts` (2 internal static edges).
   - At `b7aa7fe19`..`9acc3813f`: **none** (0 cyclic nodes in `static` and `value`).
2. **Data runtime SCC** (7 files at `433a985e0` and `cb88d829c` → **dissolved in `fcf99fa48`**; schema centralized in `4d8e294e7`):
   - At `cb88d829c`: `server/src/data/{chatStore,chats,checkpointStore,dataHealth,memoryStore,resourceStore,snapshots}.ts` (16 internal static edges).
   - At `fcf99fa48`..`9acc3813f`: **none** (0 cyclic nodes in `static` and `value`).
3. **LLM runtime SCC** (3 files at `433a985e0`..`4d8e294e7` → **dissolved in `9acc3813f`**):
   - At `cb88d829c`: `server/src/llm/{request.ts,openAI/requests.ts,openAI/responses.ts}` (3 internal static edges).
   - At `9acc3813f`: **none** (0 cyclic nodes in `static` and `value`).

Across `cb88d829c → 9acc3813f`, **12 server modules** exited runtime SCCs (`chatStore.ts`, `chats.ts`, `checkpointStore.ts`, `dataHealth.ts`, `memoryStore.ts`, `resourceStore.ts`, `snapshots.ts`, `openAI/requests.ts`, `openAI/responses.ts`, `llm/request.ts`, `recordJob.ts`, `runner.ts`), and **0 modules** entered any runtime SCC. Together with Pilot 1's 5 prompt modules, all **17** server files from the original three SCCs are now runtime-acyclic.

### 3.2 Remaining `static` SCCs at `9acc3813f` (7 groups, all unchanged from baseline)

|   # | Size | Internal edges | Scope                 | Named members                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --: | ---: | -------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|   1 |   53 | `static=219`   | Client (out of scope) | `src/ts/{alert,characterCards,characters,chatFold.svelte,globalApi.svelte,interchangeability,lowLevelAccessImport,pngChunk,realmTerms,stores.svelte,tokenizer,util}.ts`, `src/ts/model/{credentials,modellist}.ts`, `src/ts/network/{auxFetch,generationJobs}.ts`, `src/ts/parser/{chatVar.svelte,parser.svelte,remoteMediaTrust.svelte,transformClient}.ts`, `src/ts/plugins/apiV3/pluginContext.ts`, `src/ts/process/{chatMemoryInherit.svelte,files/inlays,infunctions,mcp/mcp,mcp/mcplib,mcp/pluginmcp,modules,processzip,request/request,request/transport,stringlize,templates/chatTemplate,transformers}.ts`, `src/ts/storage/{assetQueue,characterOrder,characterStore.svelte,characterVersions.svelte,charxImportClient,chatBinding.svelte,chatEdits,chatMemory.svelte,chatStore.svelte,database.svelte,moduleImportClient,presets.svelte,realmImportClient,resourceSync.svelte,serverImportClient}.ts`, `src/ts/toggles/chatToggles.svelte.ts`, `src/ts/translator/{chatTranslation.svelte,storedTranslation.svelte,translator}.ts` |
|   2 |    2 | `static=2`     | Server (non-targeted) | `server/src/http/assetThumbnails.ts`, `server/src/routes/storage.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
|   3 |    2 | `static=2`     | Server (non-targeted) | `server/src/routes/backups.ts`, `server/src/routes/backupsUpstreamExport.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
|   4 |    2 | `static=2`     | Client (out of scope) | `src/lib/SideBars/LoreBook/LoreBookData.svelte`, `src/lib/SideBars/LoreBook/LoreBookList.svelte`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
|   5 |    2 | `static=2`     | Client (out of scope) | `src/ts/network/eventFeed.ts`, `src/ts/network/remoteSend.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
|   6 |    2 | `static=2`     | Client (out of scope) | `src/ts/process/chatStatus.svelte.ts`, `src/ts/process/serverCommands.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
|   7 |    2 | `static=2`     | Client (out of scope) | `src/ts/process/memory/contextualEmbedding.ts`, `src/ts/process/memory/hypamemory.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

### 3.3 Remaining `value` (Static + Dynamic) SCCs at `9acc3813f` (4 groups, all unchanged from baseline)

|   # | Size | Internal edges                | Notes                                                                                                                                               |
| --: | ---: | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
|   1 |  106 | `static=461, dynamic-only=48` | Client core SCC expanded by dynamic `import()`, absorbing static groups #1 (53), #5 (2), #6 (2), #7 (2) plus 47 other client modules (`src/ts/**`). |
|   2 |    2 | `static=2, dynamic-only=0`    | `server/src/http/assetThumbnails.ts`, `server/src/routes/storage.ts`                                                                                |
|   3 |    2 | `static=2, dynamic-only=0`    | `server/src/routes/backups.ts`, `server/src/routes/backupsUpstreamExport.ts`                                                                        |
|   4 |    2 | `static=2, dynamic-only=0`    | `src/lib/SideBars/LoreBook/LoreBookData.svelte`, `src/lib/SideBars/LoreBook/LoreBookList.svelte`                                                    |

### 3.4 Type-Inclusive (`all`) SCCs at `9acc3813f` (14 groups)

Total `all` SCC count stayed **14**, with two targeted server groups changing membership while remaining strictly type-dependent (no runtime cycle):

|    # | Size (`cb88d829c` → `9acc3813f`) | Internal edges at `9acc3813f`               | Area / Change                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---: | -------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|    1 | 124 → 124                        | `static=525, dynamic-only=53, type-only=62` | Client (unchanged)                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
|    2 | 44 → 44                          | `static=137, dynamic-only=0, type-only=65`  | Server prompt/jobs/structured memory: `runner.ts` **exited**; `jobHost.ts` entered strictly via `import type` (`jobHost.ts -[type]-> assemble.ts`, `jobHost.ts → runSetup.ts -[type]-> memoryTasks.ts`). Internal static edges dropped `149 → 146 → 137`.                                                                                                                                                                                                                 |
|    3 | 29 → 29                          | `static=21, dynamic-only=0, type-only=52`   | `shared/*.ts` type-inclusive SCC (unchanged; ranked #4 at `cb88d829c` behind the 31-file data group)                                                                                                                                                                                                                                                                                                                                                                      |
|    4 | **31 → 26**                      | `static=42, dynamic-only=0, type-only=15`   | Server data/normalize/storage/llm-settings: **5 files exited completely** in `fcf99fa48` (`chatStore.ts`, `chats.ts`, `checkpointStore.ts`, `memoryStore.ts`, `withdrawals.ts`). Remaining data targets (`resourceStore.ts`, `dataHealth.ts`, `snapshots.ts`) stay linked only via `import type` (`dataHealth.ts -[type]-> resourceStore.ts`, `snapshots.ts -[type]-> resourceStore.ts`) alongside `llm/shared.ts` and non-targeted `kinds.ts`/`routes/storage.ts` edges. |
|    5 | 6 → 6                            | `static=7, dynamic-only=0, type-only=5`     | Server LLM adapters (`anthropic.ts`, `google.ts`, `openAI/requests.ts`, `openAI/responses.ts`, `openAI/shared.ts`, `request.ts`): `openAI/responses.ts → request.ts` converted from `static` to `type-only` (`type-only` internal edges `4 → 5`).                                                                                                                                                                                                                         |
|    6 | 3 → 3                            | `static=3, dynamic-only=0, type-only=1`     | `server/src/data/upstream/{importCharacters,importCollections,importDatabase}.ts` (unchanged)                                                                                                                                                                                                                                                                                                                                                                             |
|    7 | 3 → 3                            | `static=2, dynamic-only=0, type-only=2`     | `server/src/prompt/memory/structured/{edits,facts,pages}.ts` (unchanged)                                                                                                                                                                                                                                                                                                                                                                                                  |
| 8–14 | seven 2-file groups              | 5 pure `type-only=2`, 2 `static=2`          | `exportScrub/{runner,worker}`, `restore/{validateRunner,validateWorker}`, `diagnostics/{journal,log}`, `llm/{context,openrouter}`, `routes/{backups,backupsUpstreamExport}`, `shared/mcp/risuaccess/{host,reads}`, `LoreBook/{LoreBookData,LoreBookList}` (unchanged)                                                                                                                                                                                                     |

Every newly extracted leaf module — `server/src/prompt/memory/limits.ts`, `server/src/data/storePrimitives.ts`, and `server/src/data/memory/schema.ts` — is in **0 SCCs across all three modes** (`static`, `value`, and `all`). `server/src/prompt/memory/jobHost.ts` is in **0 runtime SCCs** (`static`, `value`) and enters `all` SCC #2 only through `import type`.

---

## 4. Remaining Directed Routes (`cb88d829c` vs. `9acc3813f`)

### 4.1 Targeted Server Routes

| Area   | Route                                                                            | `cb88d829c` (`static` / `value`)                         | `9acc3813f` (`static` / `value`)            | `9acc3813f` (`all`, type-inclusive)                                         |
| ------ | -------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------- |
| Prompt | `recordJob.ts` → `runner.ts`                                                     | `recordJob.ts → runner.ts`                               | **`none`**                                  | **`none`**                                                                  |
| Prompt | `chapters/rebuild/testRun/flushJob/compactPreview/threadReview.ts` → `runner.ts` | direct static edge (all 6)                               | **`none`** (all 6)                          | **`none`** (all 6)                                                          |
| Prompt | `routes/structuredMemory.ts` → `runner.ts`                                       | `routes/structuredMemory.ts → runner.ts`                 | **`none`**                                  | **`none`**                                                                  |
| Prompt | `memoryTasks.ts` → `assemble.ts`                                                 | `memoryTasks.ts → chapters.ts → runner.ts → assemble.ts` | **`none`**                                  | `memoryTasks.ts → chapters.ts → jobHost.ts -[type]-> assemble.ts`           |
| Prompt | `jobHost.ts` → `runner.ts` / `assemble.ts` / `memoryTasks.ts`                    | `missing`                                                | **`none`** (all 3)                          | `none` / `-[type]-> assemble.ts` / `→ runSetup.ts -[type]-> memoryTasks.ts` |
| Prompt | `runner.ts` → `recordJob.ts` / `assemble.ts`                                     | direct one-way static                                    | direct one-way static (expected)            | same                                                                        |
| Data   | `chatStore.ts` → `resourceStore.ts`                                              | `chatStore.ts → resourceStore.ts`                        | **`none`**                                  | **`none`**                                                                  |
| Data   | `memoryStore.ts` → `resourceStore.ts`                                            | `memoryStore.ts → resourceStore.ts`                      | **`none`**                                  | **`none`**                                                                  |
| Data   | `checkpointStore.ts` → `resourceStore.ts`                                        | `checkpointStore.ts → resourceStore.ts`                  | **`none`**                                  | **`none`**                                                                  |
| Data   | `chatStore.ts` → `memoryStore.ts`                                                | `chatStore.ts → resourceStore.ts → memoryStore.ts`       | **`none`**                                  | **`none`**                                                                  |
| Data   | `memoryStore.ts` → `chatStore.ts`                                                | `memoryStore.ts → chatStore.ts`                          | **`none`**                                  | **`none`**                                                                  |
| Data   | `checkpointStore.ts` → `chatStore.ts`                                            | `checkpointStore.ts → chatStore.ts`                      | **`none`**                                  | **`none`**                                                                  |
| Data   | `chats.ts` → `resourceStore.ts`                                                  | `chats.ts → resourceStore.ts`                            | **`none`**                                  | **`none`**                                                                  |
| Data   | `dataHealth.ts` → `resourceStore.ts`                                             | `dataHealth.ts → resourceStore.ts`                       | **`none`**                                  | `dataHealth.ts -[type]-> resourceStore.ts`                                  |
| Data   | `snapshots.ts` → `resourceStore.ts`                                              | `snapshots.ts → resourceStore.ts`                        | **`none`**                                  | `snapshots.ts -[type]-> resourceStore.ts`                                   |
| Data   | `storePrimitives.ts` → `resourceStore.ts` / `chatStore.ts`                       | `missing`                                                | **`none`**                                  | **`none`**                                                                  |
| Data   | `memory/schema.ts` → `chatStore.ts` / `memoryStore.ts`                           | `missing`                                                | **`none`**                                  | **`none`**                                                                  |
| Data   | `resourceStore.ts` → `chatStore.ts` / `memoryStore.ts` / `checkpointStore.ts`    | direct one-way static                                    | direct one-way static (expected)            | same                                                                        |
| Data   | `checkpointStore.ts` → `memoryStore.ts`                                          | direct one-way static                                    | direct one-way static (expected)            | same                                                                        |
| LLM    | `openAI/responses.ts` → `llm/request.ts`                                         | `openAI/responses.ts → request.ts`                       | **`none`**                                  | `openAI/responses.ts -[type]-> request.ts`                                  |
| LLM    | `openAI/requests.ts` → `llm/request.ts`                                          | `openAI/requests.ts → openAI/responses.ts → request.ts`  | **`none`**                                  | `openAI/requests.ts -[type]-> request.ts`                                   |
| LLM    | `openAI/responses.ts` → `openAI/requests.ts`                                     | `openAI/responses.ts → request.ts → openAI/requests.ts`  | **`none`**                                  | `openAI/responses.ts -[type]-> request.ts → openAI/requests.ts`             |
| LLM    | `llm/request.ts` → `openAI/responses.ts`                                         | `request.ts → openAI/requests.ts → openAI/responses.ts`  | `request.ts → openAI/responses.ts` (direct) | same                                                                        |
| LLM    | `llm/shared.ts` → `request.ts` / `openAI/requests.ts` / `openAI/responses.ts`    | `none`                                                   | **`none`** (all 3)                          | **`none`** (all 3)                                                          |

### 4.2 Non-Targeted Residual Server Routes (Out of Plan 1 Scope)

The following one-way or type-only server couplings noted in [04](04-dependency-analysis.md) and [09](09-graph-review.md) remain intentionally untouched:

- `server/src/llm/requests.ts → server/src/jobs/generationJobs.ts` (`markFailure`; reverse is `none` at runtime, type-only via `jobTiming.ts -[type]-> runSetup.ts -[type]-> llm/requests.ts`).
- `server/src/routes/structuredMemory.ts → server/src/prompt/memory/structured/writer.ts` (`allowsAdoption`, `chatAdoptionHold`; reverse is `none`).
- `server/src/data/chatHistoryStore.ts → server/src/routes/storage.ts` and `server/src/data/kinds.ts → server/src/routes/storage.ts` (`isAssetStorageKey`).
- `server/src/data/kinds.ts → server/src/data/resourceStore.ts` (`ResourceValidationError`).
- `server/src/data/chatHistoryStore.ts` still reads `COUNT_USER_TURNS_SQL` through `chatStore.ts` (facade) and `BUSY_TIMEOUT_MS` from `resourceStore.ts` (it moved `MEMORY_RECORD_TABLES` to `memory/schema.ts` in Phase 3, reducing `memoryStore.ts` static fan-in from 12 to 11).
- `server/src/prompt/memory/structured/dynamicItems.ts -[type]-> retrieve.ts` paired with `retrieve.ts → dynamicItems.ts` (type-only cycle inside `all` SCC #2).

---

## 5. Changed File Sizes, Fan-In/Out, and Static Reachability

Measured with uniform LF-aware line counting (`countLines`) and byte lengths from [graph-review.mjs](graph-review.mjs) across `433a985e0`, `cb88d829c`, and `9acc3813f`. Static reachability (`reach`) counts the module itself plus all production modules transitively reachable over `static` value edges. These are structural graph metrics, not runtime latency or bundle benchmarks.

### 5.1 Extracted and Shrunk Plan 1 Production Modules

| File                                             | `433a985e0`       | `cb88d829c`       | `9acc3813f`       | Line delta (`cb88d829c` → `9acc3813f`) | Static `in`/`out`/`reach` (`cb88d829c` → `9acc3813f`) |
| ------------------------------------------------ | ----------------- | ----------------- | ----------------- | -------------------------------------: | ----------------------------------------------------- |
| `server/src/prompt/runner.ts`                    | 3,024L / 140,111B | 3,024L / 140,111B | 2,814L / 131,869B |                                 `-210` | `9/44/224` → `1/43/227`                               |
| `server/src/prompt/memory/jobHost.ts` _(new)_    | —                 | —                 | 245L / 9,569B     |                                 `+245` | `—` → `9/8/179`                                       |
| `server/src/prompt/memory/limits.ts` _(pilot 1)_ | —                 | 41L / 1,765B      | 41L / 1,765B      |                                    `0` | `4/0/1` → `4/0/1`                                     |
| `server/src/prompt/memory/memoryTasks.ts`        | 2,318L / 103,615B | 2,279L / 101,996B | 2,279L / 101,996B |                                    `0` | `1/28/229` → `1/28/213`                               |
| `server/src/prompt/assemble.ts`                  | 5,506L / 246,619B | 5,506L / 246,614B | 5,506L / 246,614B |                                    `0` | `2/29/210` → `2/29/212`                               |
| `server/src/data/resourceStore.ts`               | 5,737L / 278,018B | 5,737L / 278,018B | 5,547L / 269,545B |                                 `-190` | `62/20/53` → `56/22/55`                               |
| `server/src/data/chatStore.ts`                   | 5,687L / 286,268B | 5,687L / 286,268B | 5,474L / 275,848B |                                 `-213` | `7/14/53` → `5/15/30`                                 |
| `server/src/data/memoryStore.ts`                 | 2,805L / 143,912B | 2,805L / 143,912B | 2,660L / 136,700B |                                 `-145` | `12/6/53` → `11/6/14`                                 |
| `server/src/data/checkpointStore.ts`             | 1,109L / 51,267B  | 1,109L / 51,267B  | 1,110L / 51,250B  |                                   `+1` | `1/9/53` → `1/8/27`                                   |
| `server/src/data/chats.ts`                       | 172L / 7,842B     | 172L / 7,842B     | 172L / 7,844B     |                                    `0` | `5/7/53` → `5/7/23`                                   |
| `server/src/data/dataHealth.ts`                  | 271L / 13,275B    | 271L / 13,275B    | 272L / 13,314B    |                                   `+1` | `2/5/53` → `2/5/12`                                   |
| `server/src/data/snapshots.ts`                   | 628L / 26,783B    | 628L / 26,783B    | 629L / 26,822B    |                                   `+1` | `16/4/53` → `16/4/6`                                  |
| `server/src/data/storePrimitives.ts` _(new)_     | —                 | —                 | 232L / 9,959B     |                                 `+232` | `—` → `7/1/2`                                         |
| `server/src/data/memory/schema.ts` _(new)_       | —                 | —                 | 399L / 18,903B    |                                 `+399` | `—` → `4/1/11`                                        |
| `server/src/llm/request.ts`                      | 2,194L / 82,158B  | 2,194L / 82,158B  | 2,174L / 81,468B  |                                  `-20` | `7/21/52` → `6/22/52`                                 |
| `server/src/llm/shared.ts`                       | 451L / 18,004B    | 451L / 18,004B    | 481L / 19,165B    |                                  `+30` | `8/3/6` → `8/4/7`                                     |
| `server/src/llm/openAI/requests.ts`              | 1,564L / 66,900B  | 1,564L / 66,900B  | 1,564L / 66,900B  |                                    `0` | `1/15/52` → `1/15/31`                                 |
| `server/src/llm/openAI/responses.ts`             | 1,175L / 44,194B  | 1,175L / 44,194B  | 1,171L / 44,171B  |                                   `-4` | `1/10/52` → `2/9/20`                                  |

### 5.2 Aggregate Plan 1 Size Deltas (`cb88d829c..9acc3813f`)

- **Production files (27 modified or added)**: `32,457L → 32,584L` (**`+127` net lines**; `+876L` in 3 new extracted modules, `+30L` in `llm/shared.ts`, `+2L` from two `import type` additions in `dataHealth.ts` and `snapshots.ts`, `+1L` from multi-line value import formatting in `checkpointStore.ts`, `-782L` removed from the six source modules). The remaining 13 touched production files had `0` net line delta (import-path or comment updates only: `host.ts`, `memoryTaskHost.ts`, `chapters.ts`, `compactPreview.ts`, `flushJob.ts`, `rebuild.ts`, `recordJob.ts`, `testRun.ts`, `threadReview.ts`, `routes/structuredMemory.ts`, `shared/prompt/chatTokens.ts`, `checkpointService.ts`, `chatHistoryStore.ts`).
- **Contract / regression test files (4 added)**: **+1,242 lines** (`server/src/prompt/memory/jobHost.test.ts` 302L, `server/src/tests/storePrimitives.test.ts` 259L, `server/src/tests/memorySchema.test.ts` 265L, `server/src/tests/llmOutputTokenCap.test.ts` 416L).
- **Guide ownership**: Verified via `pnpm docs:owner` — `memory/limits.ts`, `memory/jobHost.ts`, and `jobHost.test.ts` map to `memory`; `storePrimitives.ts` and `storePrimitives.test.ts` map to `server-resources`; `data/memory/schema.ts` and `memorySchema.test.ts` map to `structured-memory/store`; `llm/shared.ts` and `llmOutputTokenCap.test.ts` map to `llm-requests`.

---

## 6. Reproducible Measurement and Compatibility Commands

### 6.1 Graph Measurement Commands

Run from the repository root using the extended [graph-review.mjs](graph-review.mjs):

```sh
script="$PWD/docs/audits/large-files/graph-review.mjs"

# Measure the current working tree (human-readable text, or add --json for structured diffing)
node "$script" --measure

# Re-measure any historical commit with the exact same algorithm
for rev in 433a985e0 cb88d829c b7aa7fe19 fcf99fa48 4d8e294e7; do
  tmp=$(mktemp -d)
  git archive "$rev" src server shared | tar -x -C "$tmp"
  git -C "$tmp" init -q
  git -C "$tmp" add -f src server shared
  echo "=== $rev ==="
  (cd "$tmp" && node "$script" --measure)
  rm -rf "$tmp"
done
```

### 6.2 Compatibility Check Commands

Plain Node ESM runtime identity check across all **23** public runtime re-exports (`1 + 6 + 8 + 2 + 3 + 2 + 1`) on 13 server modules:

```sh
node --input-type=module -e '
import assert from "node:assert/strict";
import * as limits from "./server/src/prompt/memory/limits.ts";
import * as memoryTasks from "./server/src/prompt/memory/memoryTasks.ts";
import * as jobHost from "./server/src/prompt/memory/jobHost.ts";
import * as runner from "./server/src/prompt/runner.ts";
import * as storePrimitives from "./server/src/data/storePrimitives.ts";
import * as memorySchema from "./server/src/data/memory/schema.ts";
import * as resourceStore from "./server/src/data/resourceStore.ts";
import * as chatStore from "./server/src/data/chatStore.ts";
import * as memoryStore from "./server/src/data/memoryStore.ts";
import * as llmShared from "./server/src/llm/shared.ts";
import * as llmRequest from "./server/src/llm/request.ts";
import * as openAIRequests from "./server/src/llm/openAI/requests.ts";
import * as openAIResponses from "./server/src/llm/openAI/responses.ts";

const checks = [
  ["memoryTasks", memoryTasks, limits, ["MEMORY_TASK_LIMITS"]],
  ["runner", runner, jobHost, ["acquireJobWriter", "createJobMemoryHost", "jobChatTokenCounter", "jobMemoryBlockingReason", "jobMemoryTaskBase", "openJobMemoryRun"]],
  ["resourceStore", resourceStore, storePrimitives, ["isValidResourceId", "nextRevision", "NOT_A_RESOURCE_DATABASE", "ResourceConflictError", "ResourceValidationError", "serialize", "snapshotRows", "snapshotTableGroup"]],
  ["chatStore", chatStore, storePrimitives, ["COUNT_USER_TURNS_SQL", "STAGED_CHAT_SEQS"]],
  ["memoryStore", memoryStore, memorySchema, ["MEMORY_RECORD_TABLES", "openMemoryRollups", "snapshotRunIndexesSql"]],
  ["llm/request", llmRequest, llmShared, ["enforceOutputTokenCap", "isOutputTokenCap"]],
  ["openAI/requests", openAIRequests, openAIResponses, ["requestOpenAIResponseAPI"]],
];
let checked = 0;
for (const [label, facade, leaf, names] of checks) {
  for (const name of names) {
    assert.notEqual(leaf[name], undefined, `${label}.${name} defined`);
    assert.equal(facade[name], leaf[name], `${label}.${name} identity`);
    checked++;
  }
}
console.log(`Plain Node ${process.version} ESM identity OK: ${checked} runtime re-exports verified across 13 server modules`);
'
```

TypeScript AST public export diff (`cb88d829c..9acc3813f`) across the 14 pre-existing core server modules (11 modified in Plan 1 plus 3 unchanged core targets — `memoryTasks.ts`, `assemble.ts`, `openAI/requests.ts`):

```sh
node --input-type=module -e '
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";

const exportsOf = (src, file) => {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const value = new Set(), type = new Set();
  for (const st of sf.statements) {
    const mods = ts.canHaveModifiers(st) ? ts.getModifiers(st) : undefined;
    const isExp = mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause)) {
      for (const el of st.exportClause.elements) (st.isTypeOnly || el.isTypeOnly ? type : value).add(el.name.text);
    } else if (isExp) {
      if (ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) type.add(st.name.text);
      else if (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isEnumDeclaration(st)) {
        if (st.name) value.add(st.name.text);
      } else if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) value.add(d.name.text);
      }
    }
  }
  return { value, type };
};

const files = [
  "server/src/prompt/runner.ts",
  "server/src/prompt/assemble.ts",
  "server/src/prompt/memory/memoryTasks.ts",
  "server/src/data/resourceStore.ts",
  "server/src/data/chatStore.ts",
  "server/src/data/memoryStore.ts",
  "server/src/data/checkpointStore.ts",
  "server/src/data/chats.ts",
  "server/src/data/dataHealth.ts",
  "server/src/data/snapshots.ts",
  "server/src/llm/request.ts",
  "server/src/llm/shared.ts",
  "server/src/llm/openAI/requests.ts",
  "server/src/llm/openAI/responses.ts",
];
let modified = 0, unchanged = 0;
for (const file of files) {
  const before = execFileSync("git", ["show", `cb88d829c:${file}`], { encoding: "utf8" });
  const after = readFileSync(file, "utf8");
  if (before === after) unchanged++; else modified++;
  const eb = exportsOf(before, file), ea = exportsOf(after, file);
  const droppedVal = [...eb.value].filter((x) => !ea.value.has(x));
  const droppedType = [...eb.type].filter((x) => !ea.type.has(x) && !ea.value.has(x));
  assert.deepEqual(droppedVal, [], `${file} dropped value exports`);
  assert.deepEqual(droppedType, [], `${file} dropped type exports`);
}
console.log(`AST export diff OK: 0 dropped value or type exports across ${files.length} pre-existing core server modules (${modified} modified in Plan 1, ${unchanged} unchanged)`);
'
```

---

## 7. Regression Verification Results

All checks below were executed on the final code tree (`9acc3813f` plus the [graph-review.mjs](graph-review.mjs) measurement extension).

| Check                                    | Command                                                                                                                                                                                                                                                                                  | Outcome               | Counts / Details                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Graph measurement                        | `node docs/audits/large-files/graph-review.mjs --measure`                                                                                                                                                                                                                                | **PASS**              | 1,023 prod modules; `static` 7 `[53,2,2,2,2,2,2]`; `value` 4 `[106,2,2,2]`; `all` 14 `[124,44,29,26,6,3,3,2,2,2,2,2,2,2]`; 0 parse errors; 0 non-literal prod imports                                                                                                                                                                                                                                                        |
| Plain Node ESM identity                  | Plain Node ESM identity script in [Section 6.2](#62-compatibility-check-commands) (`node --input-type=module -e ...`)                                                                                                                                                                    | **PASS**              | Node `v24.21.0`: all **23** public runtime re-exports (`1 + 6 + 8 + 2 + 3 + 2 + 1`: 22 Plan 1 re-exports plus `MEMORY_TASK_LIMITS` from Pilot 1) defined and strictly `===` their leaf implementations across 13 server modules (`memoryTasks`/`limits`, `runner`/`jobHost`, `resourceStore`/`chatStore`/`storePrimitives`, `memoryStore`/`memory/schema`, `llm/request`/`llm/shared`, `openAI/requests`/`openAI/responses`) |
| AST export diff (`cb88d829c..9acc3813f`) | AST export comparison script in [Section 6.2](#62-compatibility-check-commands) (`node --input-type=module -e ...`)                                                                                                                                                                      | **PASS**              | `0` dropped value exports and `0` dropped type exports across 14 pre-existing core server modules (11 modified in Plan 1, 3 unchanged: `memoryTasks.ts`, `assemble.ts`, `openAI/requests.ts`)                                                                                                                                                                                                                                |
| Type check (changed)                     | `pnpm check:changed`                                                                                                                                                                                                                                                                     | **PASS**              | 4 of 4 programs (`svelte-check`, `tsc server`, `tsc e2e`, `tsc util`), 0 errors, 0 warnings (base `2713e782e`, 871 changed paths)                                                                                                                                                                                                                                                                                            |
| Type check (Plan 1 diff)                 | `pnpm check:changed --base cb88d829c7e53d6a5fe10bc9cdd3070f75ea8353`                                                                                                                                                                                                                     | **PASS**              | 4 of 4 programs, 0 errors, 0 warnings (44 changed paths including `RM-20` audit docs; owners verified)                                                                                                                                                                                                                                                                                                                       |
| Type check (full)                        | `pnpm check`                                                                                                                                                                                                                                                                             | **PASS**              | 4 of 4 programs, 0 errors, 0 warnings                                                                                                                                                                                                                                                                                                                                                                                        |
| Test inventory & budgets                 | `pnpm check:tests`                                                                                                                                                                                                                                                                       | **PASS**              | `OK: 1029 test files, slow table, product imports, file budgets` (+4 test files over `16-pilot-results.md`'s 1,025)                                                                                                                                                                                                                                                                                                          |
| Docs budgets & links                     | `pnpm check:docs`                                                                                                                                                                                                                                                                        | **PASS**              | `OK, 2 near the budget, tree 1570252 bytes` (`memory.md` 36,483B, `server-resources.md` 36,394B vs 36,000B target)                                                                                                                                                                                                                                                                                                           |
| Formatting                               | `pnpm format:changed`                                                                                                                                                                                                                                                                    | **PASS**              | `prettier --check` exit 0 across changed files (including `graph-review.mjs`, `17-server-cycle-results.md`, `README.md`)                                                                                                                                                                                                                                                                                                     |
| Full default unit suite                  | `pnpm --silent test:agent`                                                                                                                                                                                                                                                               | **PASS**              | **`22,631 passed, 82 skipped, 0 failed`** (`992 files, 193.2s`; exact +4 files / +37 tests vs `16-pilot-results.md`'s `22,594 passed, 82 skipped, 988 files`)                                                                                                                                                                                                                                                                |
| Plan 1 contract suites                   | `pnpm --silent test:agent server/src/prompt/memory/jobHost.test.ts server/src/tests/storePrimitives.test.ts server/src/tests/memorySchema.test.ts server/src/tests/llmOutputTokenCap.test.ts`                                                                                            | **PASS**              | **`37 passed, 0 skipped, 0 failed`** (`4 files, 0.8s`)                                                                                                                                                                                                                                                                                                                                                                       |
| Pilot 9-file baseline suite              | `pnpm --silent test:agent server/src/tests/{memoryTasks.wiring,memoryTasks.recording,memoryTasks.rebuild,assemble.structuredMemory,memoryJobs.structured}.test.ts src/ts/{characterCardsRealmImport,globalApiRetention,plugins/apiV3/permissions,storage/tests/journalRecovery}.test.ts` | **PASS**              | **`457 passed, 0 skipped, 0 failed`** (`9 files, 13.5s`; matches `16-pilot-results.md`'s 457 passed)                                                                                                                                                                                                                                                                                                                         |
| Affected slow tests                      | `pnpm --silent test:agent --tags-filter=slow server/src/tests/resourcePatchParts.test.ts server/src/tests/sharedImports.test.ts server/src/tests/llmCharsetRetries.test.ts server/src/tests/shutdown.test.ts server/src/tests/restoreWorker.test.ts server/src/tests/backups.test.ts`    | **PASS**              | **`14 passed, 91 skipped, 0 failed`** (`6 files, 6.8s`; skipped tests are the non-`slow` tests in those files, already passed in the full default suite)                                                                                                                                                                                                                                                                     |
| Affected E2E (auto-selected)             | `pnpm --silent test:agent --e2e --e2e-since=cb88d829c7e53d6a5fe10bc9cdd3070f75ea8353`                                                                                                                                                                                                    | **PASS**              | **`22 passed, 0 skipped, 0 failed`** (`5 specs, 3.7m`: `multiClient`, `multiClientGeneration`, `rerollCandidates`, `structuredMemoryLog`, `structuredMemoryUi`)                                                                                                                                                                                                                                                              |
| Affected E2E (unnamed server areas)      | `pnpm --silent test:agent --e2e e2e/chatHistoryAndTrash.spec.ts e2e/backupRoundTrip.spec.ts e2e/stage5Features.spec.ts e2e/chatBinding.spec.ts`                                                                                                                                          | **PASS**              | **`10 passed, 0 skipped, 0 failed`** (`4 specs, 2.0m`)                                                                                                                                                                                                                                                                                                                                                                       |
| Known baseline E2E failure (HEAD)        | `pnpm --silent test:agent --e2e --force e2e/transformAndWindowedSeam.spec.ts -g 'a v3 display handler'`                                                                                                                                                                                  | **FAIL (baseline)**   | `0 passed, 1 failed`: `{"error":"ops[3]: pluginPermissions cannot be deleted"}` (HTTP 400 in cleanup)                                                                                                                                                                                                                                                                                                                        |
| Known baseline E2E failure (`cb88d829c`) | Isolated `git archive cb88d829c` + `pnpm exec playwright test e2e/transformAndWindowedSeam.spec.ts -g 'a v3 display handler'`                                                                                                                                                            | **FAIL (reproduced)** | `0 passed, 1 failed` (`17.9s`): byte-for-byte identical HTTP 400 cleanup error                                                                                                                                                                                                                                                                                                                                               |

### Baseline Failure Reproduction Details

In `e2e/transformAndWindowedSeam.spec.ts:424` (`a v3 display handler reuses unchanged reloads and invalidates after a plugin argument changes`), the `withChat` cleanup routine at lines `190–205` attempts to delete `pluginPermissions` when the test store did not originally contain it. `server/src/data/resourceStore.ts`'s `assertDeletable` rejects deletion of singleton resources (`ResourceValidationError: "pluginPermissions cannot be deleted"`, HTTP 400) — located at line `2165` on `cb88d829c` and shifted to line `2048` on `9acc3813f` after extracting `storePrimitives.ts`. This failure already existed before the pilots ([16-pilot-results.md](16-pilot-results.md)) and reproduced identically against `cb88d829c`; fixing the test cleanup or singleton deletion policy is out of scope for Plan 1.

### Unverified Checks

Per `STRUCTURE.md` V5, the following checks were not executed because Plan 1 touched only server modules, a comment in `shared/prompt/chatTokens.ts`, server tests, and docs:

- The remaining 27 Playwright E2E specs (outside the 9 affected Plan 1 specs and the 1 reproduced baseline failure).
- Slow-tagged Vitest suites outside the 6 affected server/shared files (e.g., client hydration/projection timing tests, cold tokenizer suites, Lua/script worker deadline tests, upstream CharX/PNG cap tests).
- Full production client bundle build (`pnpm build`), as no Vite/Svelte build inputs or client modules changed.

---

## 8. Residual Risks and Follow-Up Notes

1. **Re-introduction via facade imports or `import type` widening**: All compatibility facades (`runner.ts`, `resourceStore.ts`, `chatStore.ts`, `memoryStore.ts`, `llm/request.ts`, `openAI/requests.ts`) intentionally keep public re-exports. If a new or modified internal server module imports through a facade instead of the leaf (`jobHost.ts`, `limits.ts`, `storePrimitives.ts`, `memory/schema.ts`, `llm/shared.ts`), or turns a type-only import back into a value import (`openAI/responses.ts → request.ts`, `dataHealth.ts`/`snapshots.ts → resourceStore.ts`, `jobHost.ts → assemble.ts`), a runtime cycle can re-form. Re-running `node docs/audits/large-files/graph-review.mjs --measure` catches this immediately.
2. **Remaining non-targeted cycles**: Two small server runtime cycles (`assetThumbnails.ts ↔ routes/storage.ts`, `routes/backups.ts ↔ routes/backupsUpstreamExport.ts`), the client 53-file static / 106-file dynamic-inclusive SCC, and four client 2-file static cycles (`LoreBookData.svelte ↔ LoreBookList.svelte`, `eventFeed.ts ↔ remoteSend.ts`, `chatStatus.svelte.ts ↔ serverCommands.ts`, `contextualEmbedding.ts ↔ hypamemory.ts`) remain outside Plan 1's scope.
3. **Remaining server layer inversions**: `data/chatHistoryStore.ts` and `data/kinds.ts` still import `isAssetStorageKey` from `routes/storage.ts`, `data/kinds.ts` still imports `ResourceValidationError` from `resourceStore.ts`, `llm/requests.ts` still imports `markFailure` from `jobs/generationJobs.ts`, and `routes/structuredMemory.ts` still imports adoption helpers from `structured/writer.ts`. None of these currently form a runtime SCC.
4. **Guide size headroom**: `docs/structure/memory.md` (36,483B) and `docs/structure/server-resources.md` (36,394B) sit slightly over the 36,000B target (3,517B and 3,606B below the soft limit); future edits to those guides should stay mindful of budget trimming.
