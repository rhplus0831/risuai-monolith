# Structured Memory

## Scope

The `structuredMemory` algorithm keeps events, pages with sections, threads and writer runs in `data/resources.sqlite`.
The server records memory during jobs and background tasks. Panel mutations also write the records. Prompt selection
reads them, and a compatibility projection answers readers expecting HypaV3's `hypaV3Data`. Choose a guide by the
operation you are changing. See the [plan archive](../../archived-plan/README.md) for design decisions and the
[backlog](../../README.md#backlog) for open work.

See [memory](../memory.md) for per-chat algorithm, preset and connection selection, the other algorithms, the memory
task service and embeddings. See [server resources](../server-resources.md) for the resource store's connection, epoch
and transactions.

## Guides

| Task                                                                                                                                                       | Guide                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Record and chapter shapes, limits and storage, read, edit, revert, clear and restore routes, revision-checked writes, Markdown export                      | [records](records.md)           |
| The HypaV3 projection: the view, the seal, the tab's mirror, a plugin read's refresh, the upstream export, the reset                                       | [projection](projection.md)     |
| Writer settings and overrides, reply and greeting sources, recording windows and tasks, admission, extraction, gap runs, record now and chapter generation | [writer](writer.md)             |
| Patch prompts, line deltas, deferring and flushing page updates, and section compaction                                                                    | [page updates](page-updates.md) |
| Prompt lanes and budgets, story dates, greeting coverage, context reports and previews, receipts, panel and health, prompt fine-tuning and its test run    | [read](read.md)                 |
| Thread prompt visibility, quiet-turn count and standing list, Threads tab, composer chip and memory-model review                                           | [threads](threads.md)           |
| Reconciliation and repairs, retraction, checkpoint restore, copies and branches, chat files and HypaV3 adoption                                            | [lifecycle](lifecycle.md)       |
| Rebuild, fresh rebuild, and backfill: a run, the plan, staging, the swap, the lock, the cost preview                                                       | [rebuild](rebuild.md)           |
| Whole-page tools for trash, merge, split, rename, aliases, personal notes, lorebook export and Markdown import                                             | [pages](pages.md)               |

## Files

The focused guides' `Files` sections name the symbols they own.

- `shared/structuredMemory.ts` is the shared record and route contract used by the tab and server. The
  [records guide](records.md#files) catalogs its cross-guide shapes and identifiers.
- `server/src/prompt/memory/structured/` contains the area's server modules; `src/lib/Others/StructuredMemory/` holds
  the panel and tabs. Each focused guide's `Files` section names the modules and symbols it owns.
- `server/src/data/memoryStore.ts` owns the record statements behind `store.memory` in
  `server/src/data/resourceStore.ts`. `server/src/routes/structuredMemory.ts` exposes the HTTP routes used by
  `src/ts/process/structuredMemory.svelte.ts`. New-chat copy and restore use
  `src/ts/process/chatMemoryInherit.svelte.ts`.
- The projection also crosses `src/ts/storage/chatStore.svelte.ts`, `src/ts/plugins/apiV3/v3.svelte.ts`,
  `server/src/data/resourceStore.ts`, and `server/src/data/upstream/exportDatabase.ts` ([projection](projection.md)).
  Checkpoint capture crosses `server/src/data/checkpointStore.ts` ([server resources](../server-resources.md),
  [lifecycle](lifecycle.md#files)).
- Shared identifiers, in [records](records.md#files): `STRUCTURED_MEMORY_ALGORITHM`, the persisted discriminator;
  `STRUCTURED_MEMORY_PATH`; the record types; the revision token `<epoch>:<chatSeq>:<revision>`.
