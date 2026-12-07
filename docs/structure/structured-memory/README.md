# Structured Memory

## Scope

The `structuredMemory` algorithm keeps events, pages with sections, threads, and runs in `data/resources.sqlite`. Jobs
and background tasks record windows. The chat's Log also shows standalone page flushes, chapter attempts, thread
reviews, and compaction previews. Panel edits change the records used by prompt selection and the HypaV3 compatibility
projection. See the [backlog](../../README.md#backlog) for open work.

See [memory](../memory.md) for per-chat algorithm, preset and connection selection, the other algorithms and the memory
task service, and [embeddings](../embeddings.md) for the embedding processors. See
[server resources](../server-resources.md) for the resource store's connection, epoch and transactions.

## Guides

| Task                                                                                                                                                                                           | Guide                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Record and chapter shapes, run summaries, read and edit routes, the tab's client, Markdown export                                                                                              | [records](records.md)           |
| Tables and their migrations, revision-checked writes, chapter storage and reconciliation, the run receipt cap and rollups, native snapshot admission                                           | [store](store.md)               |
| The HypaV3 projection: the view, the seal, the tab's mirror, a plugin read's refresh, the upstream export, the reset                                                                           | [projection](projection.md)     |
| Writer settings and overrides, reply and greeting sources, recording windows and tasks, admission, extraction, gap runs, record now and chapter generation                                     | [writer](writer.md)             |
| Patch prompts, structured entries, pending targets, deferring and flushing page updates with per-target settlement, section compaction and a person's compaction preview (`compactPreview.ts`) | [page updates](page-updates.md) |
| Prompt lanes and budgets, coverage, context reports, receipts, the meter, health, prompt fine-tuning and test runs                                                                             | [read](read.md)                 |
| The memory panel: its status lines and tabs (Pages, Facts, Relationships, Held, Timeline, Evidence missing, Coverage, Preview, Log, Settings), panel edits, the writer line                    | [panel](panel.md)               |
| Thread prompt visibility, quiet-turn count and standing list, Threads tab, composer chip and memory-model review                                                                               | [threads](threads.md)           |
| Reconciliation and repairs, retraction, checkpoint restore, copies and branches, chat files and HypaV3 adoption                                                                                | [lifecycle](lifecycle.md)       |
| Rebuild, fresh rebuild, and backfill: a run, the plan, staging, the swap, the lock, the cost preview                                                                                           | [rebuild](rebuild.md)           |
| Whole-page tools for trash and its pruning, merge, split, rename, aliases, a person's own pages, lorebook export and Markdown import                                                           | [pages](pages.md)               |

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
- Shared identifiers in `shared/structuredMemory.ts`: `STRUCTURED_MEMORY_ALGORITHM`, the persisted discriminator;
  `STRUCTURED_MEMORY_PATH`, the route prefix; the record types. A memory revision is the token
  `<epoch>:<chatSeq>:<revision>` ([store](store.md#invariants)).
