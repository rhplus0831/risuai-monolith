# Structured Memory

## Scope

The `structuredMemory` algorithm keeps pages, events, threads, facts and runs in `data/resources.sqlite`. Timeline
chapters have separate storage. Jobs and background tasks record windows of chat messages. Prompt selection reads the
records. The HypaV3 compatibility projection derives summaries from events. The Log also shows standalone page flushes,
chapter attempts, thread reviews and compaction previews.

See [memory](../memory.md) for per-chat algorithm, preset and connection selection, the other algorithms and the memory
task service, and [embeddings](../embeddings.md) for the embedding processors. See
[server resources](../server-resources.md) for the resource store's connection, epoch and transactions.

## Guides

| Task                                                                                                                                 | Guide                           |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| Record shapes, page slots, search, run summaries, read and edit routes, tab client, Markdown export                                  | [records](records.md)           |
| Tables, migrations, revision checks, chapter storage, receipt cap, rollups and native snapshots                                      | [store](store.md)               |
| HypaV3 view, seal, tab mirror, plugin refresh, upstream export and reset                                                             | [projection](projection.md)     |
| Writer settings, sources, window planning, admission, extraction, gap runs, record now and chapters                                  | [writer](writer.md)             |
| Patch prompts, structured entries, per-target deferral and flush, compaction and its preview                                         | [page updates](page-updates.md) |
| Prompt lanes and budgets, coverage, context reports, receipts, meter, health, prompt tuning and test runs                            | [read](read.md)                 |
| Panel edits, Pages, Relationships, Facts & secrets, Timeline, Held candidates, Missing evidence, Coverage, Preview, Log and Settings | [panel](panel.md)               |
| Threads tab, prompt visibility, quiet turns, standing list, composer chip and memory-model review                                    | [threads](threads.md)           |
| Reconciliation, repairs, retraction, checkpoints, copies, branches, chat files and HypaV3 adoption                                   | [lifecycle](lifecycle.md)       |
| Rebuild, fresh rebuild and backfill, including cost preview, staging, swap and lock                                                  | [rebuild](rebuild.md)           |
| Page creation, trash, pruning, merge, split, rename, aliases, lorebook export and Markdown import                                    | [pages](pages.md)               |

For template placement, patch reuse and compaction of the prompt, see [dynamic prompts](../dynamic-prompt.md).

For shared test fixtures, see [routes](records.md#tests), [retrieval](read.md#tests), [panel mounts](panel.md#tests) and
[jobs and tasks](../memory.md#tests).

## Files

- `shared/structuredMemory.ts` is the shared record and route contract used by the tab and server. The
  [records guide](records.md#files) catalogs its cross-guide shapes and identifiers.
- `server/src/prompt/memory/structured/` contains the server's prompt and record logic.
  `src/lib/Others/StructuredMemory/` holds the panel and tabs. Each focused guide's `Files` section names the modules
  and symbols it owns.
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
