# Structured Memory Log Plan

Status: audited draft, 2026-12-01 (audited at `06793f3cb`; report in
[structured-memory-log-2026-12-01.md](../reports/audits/plan-runner/structured-memory-log-2026-12-01.md), 0 open P1;
two orchestrator `narrowed` calls the owner can undo: A6 scopes Log coverage to production stage requests excluding
transport retries and dry-run prompt tests, and A7 omits a hidden staged failure row when a rebuild's final flush
halts with an error). Covers full integration: human-readable entity/model resolution, per-stage and per-slot token
accounting, unified logging for standalone flushes, chapters, and thread reviews, and a redesigned Log tab with
summary metrics, ratios, and filters. Holds the owner's decisions on Q1–Q5 of 2026-12-01
([Owner decisions](#owner-decisions-2026-12-01)).

Sources: the [Structured Memory guides](../structure/structured-memory/README.md) (records, writer, read, threads,
rebuild, page-updates), [UX copy and glossary](../ux-copy.md), [deferred work](../backlog/deferred-work.md)
(Structured Memory Writer Cost), and the source audited at `06793f3cb`. Identifiers are the anchors; re-verify each
cited location before editing (`STRUCTURE.md` protocol step 5).

## Goal

A person opening Structured Memory's Log tab sees human-readable names instead of internal UIDs, understands where
input and output tokens were spent across stages and prompt sections, and can inspect every production Structured
Memory stage request (writer, standalone flush, chapter, thread review) in one place.

- Every page, thread, candidate, warning, and custom model in the Log resolves to a readable name (with clickable
  links to live pages and threads, and a muted deleted-record label instead of raw UUID prose when gone).
- Every writer run records per-stage (`analysis`, `patch`, `compact`) calls, tokens, duration, model, status
  (including `reused` and `deferred`), and per-slot input token breakdown (`system`, `cast`, `scene`, `threads`,
  `previous`, `messages`, `sections`), plus run start time and trigger.
- Standalone page-update flushes (`memoryFlush` and rebuild final flush), chapter calls (`makeChapters` /
  `remakeChapter`), and thread reviews (`memoryThreadReview`) write settled non-writer runs to `memory_runs` without
  affecting writer failure/pause detection, replay, `recordedLanguage`, test-run window lookup, or existing
  revisions for chapters and thread reviews.
- The Log tab opens with a token summary and input/output ratio bar, filters by run kind and warning/failure state,
  shows compact stage chips and applied page changes (`receipt.pages`), and expands to a visual token breakdown
  alongside resolved extraction details.

Not goals: provider-reported token usage or cached-token billing fields, dollar cost estimation, keeping raw
prompts after a run settles, editing or deleting individual runs from the Log, or changing what a chat send reads
from Structured Memory. See [Outside this plan](#outside-this-plan).

Words: a **writer run** is a `MemoryRun` whose `kind` is absent or `"record"` (recording a chat window). An
**auxiliary run** is a `MemoryRun` whose `kind` is `"flush"`, `"chapter"`, or `"threadReview"`. A **stage** is one
model-call phase inside a run (`analysis`, `patch`, `compact`, `chapter`, `threadReview`). A **slot bucket** is one
named share of a stage's input tokens (`system`, `cast`, `scene`, `threads`, `previous`, `messages`, `sections`,
`events`).

## Current State

Evidence labels: **read** (source read at `86afd8aec` and verified against `06793f3cb`).

- **Raw page and thread UIDs appear throughout `LogTab.svelte`** (read). `TimelineTab.svelte` (L330–333, L840–867),
  `PagesTab.svelte` (L485), `ThreadsTab.svelte` (L206), and `PreviewTab.svelte` (L74–76) read
  `readStructuredMemoryContents` to map page and thread ids to titles. `LogTab.svelte` reads only `/runs` and passes
  neither `pageTitles` nor `threadTitles`: `event.participants.join(", ")` (L150) prints raw page UUIDs,
  `<MemoryEventFacts {event} />` (L161) falls back to raw `pageId`/`threadId` (`MemoryEventFacts.svelte` L18–19)
  for `stateChanges`, `knowledge` (`pageId` and `knowers`), `relationshipShifts` (`from` and `to`), and `threads`
  (`who`, `closed`, `moved`).
- **Existing-page candidates, refusals, warnings, and section keys also show internal values** (read).
  `candidateText` (`src/ts/process/structuredMemory.svelte.ts` L432–435) returns `targetId` (a raw page UUID) whenever
  a candidate updates an existing page rather than creating one; `LogTab.svelte` lists both creates and updates
  under `log.candidates` (`"Page candidates"` in `en.ts` L3341, still `"새 문서 후보"` in `ko.ts` L3287) and renders
  `refused` with the same helper (L184–189). `MemoryEventFacts.svelte` (L39) prints raw `change.section` keys
  (`currentState`, `openContinuity`) rather than localized `pages.headings`. `admitAnalysis`
  (`server/src/prompt/memory/structured/analysis.ts` L644, L723–729) puts raw `threadId` in `unknownThread`/
  `endedThread` warning `detail` and raw `pageId` in `unknownPage` `pageId` (with field name in `detail`), while
  section warnings carry `pageId` and `heading` (`pages.ts` L601) which `receiptLists` drops.
- **Custom model ids print as `xcustom:::<uuid>`** (read). `openRun` (`server/src/prompt/memory/structured/writer.ts`
  L685) stores `memoryModel.aiModel` in `run.model`; `CustomModelsSettings.svelte` (L235) generates custom model ids
  as `"xcustom:::" + v4()`. Unlike `Chat.svelte` (L1502), neither `LogTab.svelte` (L254, L269) nor
  `MemoryReceiptLine.svelte` (L266) resolves model ids through `getModelInfo` (`src/ts/model/modellist.ts`). In
  addition, OpenAI, Anthropic, and Google adapters do not populate `response.model`, so `writer.ts` (L1122–1124)
  leaves `stageModels` empty for most providers even when stage connections are configured.
- **Tokens are stored only as one run-level sum** (read). `MemoryRun` (`shared/structuredMemory.ts` L971–1014)
  carries only `inputTokens`, `outputTokens`, and `durationMs`. `createStructuredWriter` (`writer.ts` L743, L1135,
  L1255, L1319) adds analysis, patch, and compaction tokens into those two totals. Prompt assembly (`prompts.ts`
  L62–77, L526–625, L680–748, L754–819) fills named slots (`format`, `rules`, `language`, `cast`, `scene`, `threads`,
  `previous`, `messages`, `page`, `section`, `sections`, `events`) before tokenizing the assembled messages, and
  `commitWindow` strips `input` and `patchInput` from settled runs except pending runs and the newest failed or
  skipped writer run kept for replay (`pruneRunPrompts`, `memoryStore.ts` L474, L626), so per-stage and per-slot
  shares cannot be recovered after the run ends.
- **`LogTab.svelte` omits applied changes, timestamps, summaries, and filters** (read). `MemoryRun.receipt.pages`
  already carries created/updated page titles and sections, and `receipt.patchDeferred` marks deferred updates, yet
  `LogTab.svelte` renders only `analysis` (the raw extraction draft) and never renders `receipt.pages` or
  `patchDeferred`. `MemoryRun` stores no timestamp (`startedAt`) and no trigger. `LogTab.svelte` has no aggregate
  summary header and no filter controls.
- **Non-writer LLM calls are absent from `memory_runs`** (read). `flushPendingPatches` (`writer.ts` L1412–1464,
  called by `flushJob.ts` L78 and rebuild final flush in `memoryTasks.ts` L1529), `makeChapters`/`remakeChapter`
  (`chapters.ts` L129–276, called by `memoryTasks.ts` L1183 and `runMemoryChapters`), and `runMemoryThreadReview`
  (`threadReview.ts` L67–144) all call `createMemoryTaskHost` (which already returns `{ host, tokenizer }`), yet none
  writes a `MemoryRun` row.
- **Several readers assume every row in `memory_runs` is a writer run** (read). `writerPaused` and `writerFailing`
  (`shared/structuredMemory.ts` L1893–1913) read every row in `runs` (fed from `memoryStore.ts` `selectRunResults`
  L942 and `StructuredMemoryPanel.svelte` L247); `keptPromptRunIds` (`memoryStore.ts` L474) keeps prompts on the
  newest failed/skipped row; `replayedInput` (`writer.ts` L488) reads the newest non-recorded row; `openRun`
  (`writer.ts` L675) marks `pending` rows `skipped`; `recordedLanguage` (`routes/structuredMemory.ts` L922) reads the
  newest `recorded` row; `/coverage` (`routes/structuredMemory.ts` L1079–1122) reads every non-recorded row;
  `testWindow` (`testRun.ts` L114) reads `runs.at(-1)`; `rebuildStore` (`rebuild.ts` L646) sets `advance` when
  `changes.runs` has any `recorded` row.
- **Chapter and thread-review commands do not advance `memory_state.revision`** (read). `createChapterTables`
  (`memoryStore.ts` L787–811) writes `memory_chapters` without bumping `memory_state.revision`; `TimelineTab.svelte`
  (L76–78, L396–412) relies on matching `coverage`, `story`, and `chapters` revisions and rereads only chapters after
  chapter actions. `ThreadsTab.svelte` (L187–199, L349) keeps `contents.revision` across `pressMemoryThreadReview`
  so accepting a proposed verdict edits immediately at that revision.
- **Runs route pagination is lazy and bounded** (read). `GET /runs` (`routes/structuredMemory.ts` L1207–1224) serves
  at most `MEMORY_RUNS_ROUND_ROWS` (50) runs per round in descending `seq` order using `readKindPage`
  (`memoryStore.ts` L1164–1181), tied to `revision`. `ContextMeter.svelte` (L669–746) establishes the app's visual
  pattern for token breakdowns using theme tokens from `src/styles.css` (`primary-500`, `secondary-500`,
  `warning-500`, `meter-lore`, `meter-character`, `meter-memory`, `neutral-400`).

## Decisions

### Run schema and writer-run isolation

- **D1. Optional run kind, trigger, timestamp, usage, labels, model name, and subject on `MemoryRun`.**
  `shared/structuredMemory.ts` adds:
  - `MEMORY_RUN_KINDS = ["record", "flush", "chapter", "threadReview"] as const` and `MemoryRunKind`.
  - `MEMORY_RUN_TRIGGERS = ["auto", "manual", "rerecord", "gap", "rebuild", "fresh", "backfill"] as const` and
    `MemoryRunTrigger`.
  - `MEMORY_USAGE_STAGES = ["analysis", "patch", "compact", "chapter", "threadReview"] as const`,
    `MEMORY_USAGE_STATUSES = ["ok", "failed", "reused", "deferred"] as const`, and
    `MEMORY_INPUT_BREAKDOWN_BUCKETS = ["system", "cast", "scene", "threads", "previous", "messages", "sections", "events"] as const`.
  - `MemoryInputBreakdown`: `Partial<Record<MemoryInputBreakdownBucket, number>> & { estimated?: true }`.
  - `MemoryStageUsage`: `{ stage, calls, inputTokens, outputTokens, durationMs, model?, modelName?, status?, inputBreakdown? }`.
  - `MemoryRunUsage`: `{ stages: MemoryStageUsage[] }`.
  - `MemoryRunSubject`: a compact discriminated union for non-window runs:
    - `{ kind: "flush"; events: number; pages: number; eventTitles?: string[] }`
    - `{ kind: "chapter"; title?: string; events: number; remake?: true }`
    - `{ kind: "threadReview"; threads: number; verdicts?: { done: number; cancelled: number; keep: number } }`
  - Optional fields on `MemoryRun`: `kind?: MemoryRunKind`, `trigger?: MemoryRunTrigger`, `startedAt?: number`,
    `usage?: MemoryRunUsage`, `labels?: Record<string, string>`, `modelName?: string`, `subject?: MemoryRunSubject`.
    No SQLite column is added, `MEMORY_RUN_RESULTS` is unchanged, and every stored run from before this plan stays
    valid. Absent `kind` means `"record"`.
- **D2. Writer-run isolation across every consumer of `memory_runs`.**
  `shared/structuredMemory.ts` exports `isWriterRun(run: Pick<MemoryRun, "kind">): boolean`
  (`run.kind === undefined || run.kind === "record"`).
  - `prepareTable` (`memoryStore.ts` L297–299) selects
    `CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END AS kind` for `runs` (mirroring
    `events.pendingPatch`); `listing` attaches `kind` to `StructuredMemoryContents["runs"][number]` only when it is
    a known non-`"record"` `MemoryRunKind`, keeping existing `"record"` rows byte-identical.
  - `writerPaused` and `writerFailing` (`shared/structuredMemory.ts`) accept
    `readonly Pick<MemoryRun, "result" | "kind">[]` and ignore rows where `!isWriterRun(row)`.
  - `selectRunResults` (`memoryStore.ts` L942) selects `result` and `kind` (or filters in SQL to writer runs) so
    `readHealth` and `StructuredMemoryPanel.svelte` agree identically.
  - `keptPromptRunIds` (`memoryStore.ts` L474), `replayedInput` (`writer.ts` L488), `openRun` pending cleanup
    (`writer.ts` L675), `recordedLanguage` (`routes/structuredMemory.ts` L922), `/coverage` non-recorded run
    selection (`routes/structuredMemory.ts` L1079–1122, filtered before pagination), `testWindow` (`testRun.ts`
    L114), and `rebuildStore`'s `advance` flag (`rebuild.ts` L646) all filter to `isWriterRun`. Also review
    `util/memoryEval.mjs` (L258–274) so writer-failure assertions do not conflate auxiliary failures.
  - Auxiliary runs are always written settled (`"recorded"` or `"failed"`), never `"pending"`, and never store
    `input` or `patchInput`.
- **D3. Non-revision-bumping `appendRun` for auxiliary runs that do not change pages/events/threads.**
  `memoryStore.ts` adds `appendRun(characterId, chatId, run)` and `resourceStore.ts` wraps it as
  `store.memory.appendRun(characterId, chatId, epoch, run)` (mirroring `store.memory.chapters.add` with
  `assertWritable()`, `assertEpochNow(epoch)`, `transactionInScope`, `countWrite()`).
  - Refuses any run where `isWriterRun(run)` or `run.result === "pending"` (`ResourceValidationError`).
  - Refuses when a rebuild holds the chat (`ResourceConflictError`) or the chat does not exist
    (`ResourceConflictError(null)`).
  - Validates the serialized record with `checkMemoryRow("runs", ...)`.
  - Ensures a `memory_state` row exists for the chat (`INSERT OR IGNORE ... VALUES (?, 1, 0, '[]')`) so snapshots
    (`walkMemorySnapshot`) remain valid, and inserts into `memory_runs` **without advancing `memory_state.revision`**
    when `memory_state` already exists.
  - Because `GET /runs` paginates descending by `seq <= next`, appending a newer run at a higher `seq` never
    duplicates or skips older rows in an in-flight pagination or export walk, while keeping `TimelineTab`'s
    `coverage`/`story`/`chapters` revision equality, `ThreadsTab`'s post-review edit revision, and
    `readProjectionRevisions` completely undisturbed.

### Per-stage and per-slot token accounting

- **D4. Exact slot tokenization locally; proportional UTF-8 byte estimate for remote tokenizers (Q3).**
  A shared server helper `measureInputBreakdown` in `server/src/prompt/memory/structured/usage.ts` (imported by
  `writer.ts`, `chapters.ts`, and `threadReview.ts`) computes a stage's `MemoryInputBreakdown` from
  `{ callInputTokens, formated, slotOccurrences, host, tokenPolicy }`:
  - Prompt builders in `prompts.ts` record the actual filled slot occurrences inserted by `fillSlots` (0 for optional
    slots omitted from a custom frame, repeated entries when a custom frame repeats a slot), skipping empty values
    (`""` or the `"(none)"` placeholder `NONE` exported from `prompts.ts`).
  - When `tokenPolicy` selects a local tokenizer (`selectTokenizer(...)` `kind !== "googleCloud"`, or absent in
    unit-test hosts), count each unique non-empty slot text in parallel with `Promise.all` via `host.tokenize(text)`
    and multiply by its occurrence count in the rendered frame. Set `system = Math.max(0, callInputTokens - sum(dataSlots))`.
  - When `tokenPolicy` selects the remote Google tokenizer (`kind === "googleCloud"`, `shared/tokenizerChoice.ts`
    L45), make zero extra network calls: compute UTF-8 byte lengths for each inserted data slot occurrence and
    `systemBytes = Math.max(0, totalPromptBytes - sum(dataSlotBytes))`, distribute `callInputTokens` proportionally
    with largest-remainder rounding so the buckets sum to `callInputTokens`, and set `estimated: true`.
  - Callers pass `tokenPolicy` (or its resolved `TokenizerChoice`) explicitly into `flushPendingPatches`,
    `ChapterCall`, and `runMemoryThreadReview` from `input.tokenPolicy` / `base` (`memoryTaskHost.ts` L106, L170),
    since `MemoryTokenizer` only exposes `tokenizeChat`.
  - Slot mappings by stage:
    - `analysis`: `system` + `cast`, `scene`, `threads`, `previous`, `messages`.
    - `patch`: `system` + `cast`, `previous`.
    - `compact`: `system` + `sections` (for single-section compaction, `page` + `section` combined as `sections`;
      accumulated across chunks and any single-section fallbacks, carrying slot provenance through the compaction
      callback).
    - `chapter`: `system` + `events`.
    - `threadReview`: `system` + `threads`, `events`.
- **D5. Writer stage recording, deferred/reused states, and stage model fallback.**
  `createStructuredWriter` (`writer.ts`) records:
  - `startedAt: now()` when the run starts, and `trigger` passed from its caller (`memoryTasks.ts`: `"auto"`,
    `"manual"`, `"rerecord"`, `"rebuild"`, `"fresh"`, `"backfill"`; `recordJob.ts`: `"manual"`, `"rerecord"`,
    `"gap"`).
  - For each stage (`analysis`, `patch`, `compact`), resolves the stage's configured model via
    `resolveScopeMemoryModel(arg.scope, stage === "analysis" ? undefined : stageProfiles[stage])` before the call
    (handling refused/missing branches defensively). Each `MemoryStageUsage.model` takes
    `response.model ?? resolved.aiModel` (never empty for OpenAI/Anthropic/Google/Custom models), and `stageModels`
    follows the same fallback whenever `keepStageModels` is true.
  - When a resolved model's `modelInfo.name` is non-empty and differs from its `aiModel` (notably `xcustom:::<uuid>`
    custom models, resolved server-side via `jobScope.ts` L427 -> `shared/llm/models.ts` L847), record `modelName`
    on the stage and run (Q4).
  - Stage timing uses `now()` around each stage's calls (`durationMs` per stage; `run.durationMs` stays total
    writer duration before commit/warming). Each stage counts production `host.request` calls (excluding internal
    transport retries inside `requestChatDataOuter`).
  - Analysis retry reuse: when `opened.analysis !== undefined`, record an `analysis` stage entry with `calls: 0`,
    `inputTokens: 0`, `outputTokens: 0`, `durationMs: 0`, `status: "reused"`. When replaying `input` without stored
    `analysis`, carry the replayed run's prior `analysis` stage `inputBreakdown` from `usage.stages` if present
    (omitting `inputBreakdown` for legacy runs).
  - Deferred patch: when `patchDeferred` is true at settlement, append `{ stage: "patch", calls: 0, inputTokens: 0, outputTokens: 0, durationMs: 0, status: "deferred" }` so the Log explicitly shows patching was deferred during that run.
  - Compaction: accumulate `calls`, `inputTokens`, `outputTokens`, `durationMs`, and `inputBreakdown` across all
    chunk calls and fallback single calls; `status` is `"ok"` if at least one compaction call succeeded, else
    `"failed"`.
  - `run.inputTokens` and `run.outputTokens` remain the exact sums of all stage input/output tokens so existing
    callers, receipts, and tests stay consistent.
- **D6. Bounded entity label snapshot on runs (Q4).**
  At run settlement (success or failure), collect the titles of every page and thread id referenced by the run
  (`analysis.event` participants/stateChanges/knowledge/knowers/relationshipShifts/threads, `pageCandidates`
  `targetId`, `receipt.refused` `targetId`, `receipt.warnings` `pageId`/`detail` thread ids, and newly created pages
  in `plan.created`), capped at 32 entries with each value clamped to `LIMITS.labelChars`, and store in `run.labels`
  when non-empty. Stored `run.labels` remains small relative to the 4 MiB `RUN_RECORD_MARGIN_BYTES`.

### Unified auxiliary run logging

- **D7. Standalone flush (`flushPendingPatches`).**
  `flushPendingPatches` (`writer.ts`) accepts `tokenPolicy` (or resolved `TokenizerChoice`) and `trigger`, and tracks
  `startedAt: now()`, `patch` and optional `compact` `MemoryStageUsage` (with `inputBreakdown`, `durationMs`, `model`,
  `modelName`), `labels`, and `subject: { kind: "flush", events, pages, eventTitles }` (clamped list of up to 8
  settled event titles).
  - On commit success, include the settled `MemoryRun` (`kind: "flush"`, `trigger: arg.trigger ?? "manual"`,
    `result: "recorded"`, `window: []`, `patches`, `receipt`) in the same `commit` change set alongside the updated
    pages and cleared events. In a rebuild's final flush (`memoryTasks.ts` L1529, with rebuild trigger), this lands
    in `memory_staged_runs` and swaps into live `memory_runs` on `swap` without advancing `cursor` (D2).
  - On LLM or parse failure in a standalone flush (`flushJob.ts`), emit a settled `kind: "flush"`, `result: "failed"`
    run via an optional `recordFailure?(run: MemoryRun): void` callback wired to `store.memory.appendRun` (swallowing
    log-write conflicts so the primary error still surfaces), leaving pages, events, `pendingPatch`, and
    `memory_state.revision` intact. A failed rebuild final flush halts the rebuild with its error and writes no
    hidden staged failure row (A7, `narrowed`).
- **D8. Chapter creation and remake (`chapters.ts`).**
  `ChapterCall` receives `tokenizer: MemoryTokenizer` (already returned by `createMemoryTaskHost` in `chapters.ts`
  L255 and `memoryTasks.ts` L1176), `tokenPolicy` (from `base` / `input`), and `trigger: "auto" | "manual"`, plus
  optional `now?: () => number`.
  - One settled `MemoryRun` (`kind: "chapter"`) is recorded **per chapter LLM attempt** (`makeChapters` unit or
    `remakeChapter` call, Q2), covering returned failure reasons, changed members, validation failures, and thrown
    host/guard errors. Measures `inputTokens` via `tokenizer.tokenizeChat`, `outputTokens` via `host.tokenize`,
    `inputBreakdown: { system, events }`, `durationMs`, `startedAt`, `model`, `modelName`, and
    `subject: { kind: "chapter", title, events: unit.length, ...(remake ? { remake: true } : {}) }`.
  - Written via `store.memory.appendRun` after `chapters.add` / `chapters.replace` succeeds (`result: "recorded"`)
    or when the model call / parse / save fails (`result: "failed"`, redacted `error`). A failure in `appendRun` is
    logged and ignored so it never turns a saved chapter into a failed command.
- **D9. Thread review (`threadReview.ts`).**
  `runMemoryThreadReview` takes `{ host, tokenizer }` from `createMemoryTaskHost` (L102) and `tokenPolicy` from
  `base`, resolving its stage model through `stageProfiles.review` (L118, L127). When `threads.length > 0`, it
  measures `inputTokens`, `outputTokens`, `inputBreakdown: { system, threads, events }`, `durationMs`, `startedAt`,
  `model`, `modelName`, and `subject: { kind: "threadReview", threads: threads.length, verdicts }`, and writes one
  settled `MemoryRun` (`kind: "threadReview"`, `trigger: "manual"`) via `store.memory.appendRun` on both success
  (`result: "recorded"`) and LLM/parse/host failure (`result: "failed"`). A failure in `appendRun` never breaks the
  returned review suggestions.

### Chat-wide run summary on `GET /runs` (Q1)

- **D10. Aggregate summary returned on cursor `0`.**
  `memoryStore.ts` adds `summarizeRuns(characterId, chatId, budgetBytes = MEMORY_HEALTH_ROUND_BYTES): StructuredMemoryRunsSummary | "unavailable" | null`:
  - Checks total `octet_length(data)` of `memory_runs` for the chat first (avoiding loading/parsing oversized JSON
    bodies, using the repo's `node:sqlite` runtime); if over `budgetBytes` (16 MiB), returns `"unavailable"`.
  - Otherwise runs one SQLite pass over `memory_runs` (tolerating legacy rows and absent/malformed optional metric
    fields) returning: `totalRuns`, `inputTokens`, `outputTokens`, `durationMs`, `failedRuns`, `deferredRuns`,
    `byKind: Partial<Record<MemoryRunKind, { runs: number; inputTokens: number; outputTokens: number }>>`, and
    `byStage: Partial<Record<MemoryUsageStage, { calls: number; inputTokens: number; outputTokens: number }>>`
    (counting runs that carry `usage.stages`, with a `detailedRuns` counter so the UI knows whether stage totals
    cover all runs or only post-upgrade runs).
  - `GET /runs` (`routes/structuredMemory.ts` L1207) attaches `summary` only when `cursor === 0` (leaving subsequent
    pagination rounds minimal). `parseRunsRound` (`src/ts/process/structuredMemory.svelte.ts` L981) defensively
    validates optional `summary`. When `summary` is `"unavailable"` or absent, `LogTab.svelte` computes the same
    shape over currently loaded `views` and labels it as "loaded runs". Log export (`buildStructuredMemoryLog`)
    keeps its existing `{ logVersion, revision, runs }` envelope unchanged.

### Client resolution, shared receipt improvements, and `LogTab` UX

- **D11. Entity and model resolution helpers (no raw UIDs in visible text).**
  - `src/lib/Others/StructuredMemory/memoryText.ts` adds:
    - `memoryModelLabel(modelId: string | undefined, modelName?: string): string`: called inside tracked rendering or
      `$derived` so custom-model renames/deletions stay reactive. Calls `getModelInfo(modelId)`
      (`src/ts/model/modellist.ts`). If `modelId` is non-empty and resolves to a live catalogue or custom model (i.e.,
      `info.name` is non-empty, not `"Unknown"`, and does not simply echo an unknown/deleted `modelId`), returns
      `info.shortName || info.name`; else prefers stored `modelName` when non-empty (preserving deleted custom-model
      and unknown-model display names); else returns a friendly fallback for unresolved `xcustom:::` ids
      (`language.structuredMemory.log.deletedCustomModel` with raw id in `title`); else `modelId` (or empty if
      absent).
    - `memoryEntityLabel(reference, kind, sources)`: checks in order:
      1. Live `pages`/`threads` from `contents` by `id` (`linkable: true`),
      2. `contents.trash` by `id` for trashed pages (`trashed: true`),
      3. `receipt.pages` by `pageId`,
      4. `run.labels[reference]`,
      5. When `kind === "page"` (covering draft `analysis` names written before admission converts new-page titles to
         UUIDs, `writer.ts` L1177, `analysis.ts` L641): unambiguous normalized-title match (`trim().toLowerCase()`)
         in `receipt.pages` only (following its `pageId` through live/trash so even renamed pages link cleanly,
         without falling back to arbitrary live-page titles that could mislink an alias to another page type),
      6. If still unmatched and `reference` is an internal UUID, return the localized fallback (`삭제된 문서` /
         `삭제된 스레드`, `missing: true`, raw id exposed only via `title` tooltip); otherwise keep non-UUID readable
         draft names (e.g. a refused create candidate or alias) as plain unlinked text rather than mislabeling them as
         deleted.
  - `src/ts/process/structuredMemory.svelte.ts`:
    - `memoryRunView` parses all new optional `MemoryRun` fields defensively (`kind`, defaulting absent legacy `kind`
      to `"record"`, `trigger`, `startedAt`, `usage`, `labels`, `modelName`, `subject`, `eventId`, `patchDeferred`),
      preserves `targetId?: string` on `candidates` and `refused`, preserves optional `pageId` and `heading` on
      `receiptLists` `warnings`, and exposes a page-level applied-changes projection (`receiptPageChanges`) on
      `MemoryRunView.changes` that retains every created or updated page in `receipt.pages` and all its headings
      (using `historyId` for a history-diff jump when present and a plain page jump otherwise, while keeping
      `receiptChanges` unchanged for `MemoryReceiptLine`'s revert-specific behavior).
    - `MemoryEventFacts.svelte` localizes `change.section` via `codeText(language.structuredMemory.pages.headings, change.section)`,
      keeps its existing `pageTitles`/`threadTitles` props working for `TimelineTab.svelte`, and accepts optional
      entity-resolver / link callbacks (`resolvePage`, `resolveThread`, `onOpenPage`, `onOpenThread`) for `LogTab`.
  - `MemoryReceiptLine.svelte` and `StructuredMemoryPrompts.svelte` adopt `memoryModelLabel`, display compact
    input/output percentages beside token counts (with a safe zero-token rule, avoiding `ContextMeter`'s
    zero-denominator `100%`), and resolve existing-page `refused` labels where known (`MemoryReceiptLine` via
    `receipt.pages` + live titles when present; `StructuredMemoryPrompts` via a best-effort
    `readStructuredMemoryContents(ref)` when a test result's `refused` contains a `targetId`, Q5).
- **D12. Redesigned `LogTab.svelte`, thread deep-link target, and `RunTokenBreakdown.svelte`.**
  - `MemoryPanelTarget` (`src/ts/process/structuredMemory.svelte.ts` L2093) adds optional `id?: string` to the
    `threads` variant, and `ThreadsTab.svelte` handles `focus.id` by switching to the thread's group filter
    (`unresolved`/`onHold`/`ended`), clearing `query`, increasing `shown` if needed, and expanding `openId`, so
    clicking any live thread in `LogTab` (including ended threads) opens that exact thread.
  - `LogTab.svelte` accepts `open` from `MemoryPanelTabProps` (already passed by `StructuredMemoryPanel.svelte`
    L793) and fetches `readStructuredMemoryContents` in parallel with round `0` of `/runs` (independently settleable:
    a slow or failed contents read never blocks the log, falling back to `receipt.pages` + `run.labels` + deleted
    labels). On each accepted cursor-`0` response it installs or clears `summary`, retains it across `더 불러오기`
    rounds, and aggregates loaded rows when `summary` is `"unavailable"` or absent.
  - **Summary header**: displays total tokens, **input vs output stacked ratio bar** (`bg-primary-500` for input,
    `bg-secondary-500` for output) with exact `%` (hiding/omitting percentages on zero-token sums), per-run average,
    failure/historical-deferred counts, and a compact stage/kind breakdown bar when detailed runs exist. Shows
    whether numbers cover the whole chat or loaded runs.
  - **Filter strip**: client-side filter over loaded runs (`전체` / `기록` / `문서 적용` / `챕터·검토` / `실패·경고`),
    plus an indicator when more older runs remain (`더 불러오기`).
  - **Collapsed run card**:
    - Line 1: kind/result status pill, trigger tag (`자동`/`수동`/`재기록`/`재생성` 등), range or subject summary
      (`메시지 #12~#14 (3)` / `사건 3건 반영` / `챕터: ...` / `스레드 4건 검토`), relative/formatted timestamp
      (`startedAt`), and `마지막 전송에 포함됨` or pending/deferred badges: when `contents` is loaded and
      `run.eventId` matches an active event with `pendingPatch: true`, show `문서 업데이트 대기 중`; otherwise when
      `run.patchDeferred` is true (already flushed or contents unavailable), label it historically as
      `문서 업데이트 보류됨` (matching stage `deferred` and summary `deferredRuns`).
    - Line 2: resolved model name, duration, **inline input/output ratio bar + percentage** (e.g.,
      `총 7,840 · 입력 7,280 (93%) · 출력 560 (7%)`), and compact per-stage chips (e.g., `분석 4,120→290`,
      `문서 업데이트 3,160→270` or `문서 업데이트 보류됨`, `압축 ×2`).
  - **Expanded run card (clear visual sections)**:
    1. **토큰 사용 분석 (`RunTokenBreakdown.svelte`)**:
       - Stage table/bars: each stage's calls, model name, duration, input/output tokens, and share of the run (with
         no bar/percentage noise on zero-token stages such as `reused` or `deferred`).
       - Prompt input breakdown per stage: horizontal stacked bar (sized proportionally to the sum of rendered
         buckets so non-additive local BPE counts never overflow 100%) + labeled list (`시스템·규칙`, `문서 목록` /
         `대상 문서`, `현재 장면`, `열린 스레드`, `직전 문맥` / `사건 데이터`, `대상 메시지`, `압축 섹션`,
         `사건 목록`) using theme tokens (`bg-neutral-400`, `bg-meter-character`, `bg-meter-memory`,
         `bg-meter-lore`, `bg-primary-500`, `bg-secondary-500`, `bg-warning-500`). Shows a muted `~추산` note only
         when `estimated: true`. Legacy runs without `usage` show the run-level input/output ratio bar and a brief
         note that per-stage breakdown is available for new runs.
    2. **적용된 변경 (`receipt.pages`)**: clickable `MemoryLinkButton` rows for every created/updated page (including
       pages without section `historyId`, such as relationship or scene-participant updates) and localized section
       headings.
    3. **추출 내역 / 실행 상세**: resolved participants (with `MemoryLinkButton` for live pages), resolved
       `MemoryEventFacts`, `문서 반영 후보` (explicitly badged `새 문서` vs `기존 문서 업데이트` instead of
       Korean `"새 문서 후보"`), resolved `refused`, `unverified`, resolved `warnings` (treating `detail` as a thread
       ID only for `unknownThread`/`endedThread`, resolving `pageId` + localized `heading` separately, and keeping
       other diagnostic text intact), and unparsed `answer` on parse failure. All model/chat text stays plain text
       (never `{@html}`, obeying S1).
  - All new strings follow `docs/ux-copy.md` (outcome-first English in `src/lang/en.ts`, matching Korean glossary
    `문서`, `사건`, `스레드`, `챕터`, `메모리` and polite register in `src/lang/ko.ts`).

### Owner decisions (2026-12-01)

Confirmed by the owner across Q1–Q5 (all Option A):

- **Q1 (summary scope):** `GET /runs` on cursor `0` returns a chat-wide SQLite `summary` (falling back to loaded
  runs when `memory_runs` bytes exceed `MEMORY_HEALTH_ROUND_BYTES`) (D10).
- **Q2 (multi-chapter granularity):** One `kind: "chapter"` run row is recorded per chapter LLM attempt in both
  automatic (`limit: 1`) and manual (`limit: N` / remake) runs (D8).
- **Q3 (remote tokenizer slot breakdown):** Keep exact `inputTokens`, and estimate per-slot `inputBreakdown` by
  UTF-8 byte proportion with `estimated: true` (`~추산`) under Google remote tokenizing, with zero extra network
  calls (D4).
- **Q4 (deleted entity and custom-model labels):** Store a bounded `labels` snapshot (<= 32 entries) and custom
  `modelName` on newly written runs, falling back to `삭제된 문서`/`삭제된 스레드` (raw id in tooltip) for
  pre-upgrade runs (and post-upgrade runs exceeding the 32-entry cap) whose targets are gone (D5, D6, D11).
- **Q5 (receipt and prompt-test parity):** Share `memoryModelLabel`, compact input/output ratio display, and
  refused-candidate title resolution with `MemoryReceiptLine.svelte` and `StructuredMemoryPrompts.svelte` (D11).

## Limitations

- **Pre-upgrade runs lack stage/slot breakdown and timestamps.** Stored `MemoryRun` rows written before this plan
  have only total `inputTokens`/`outputTokens` and no `usage`, `startedAt`, `trigger`, or `labels`. They still
  benefit from live/trash/`receipt.pages` title resolution, `getModelInfo` custom-model display names, input/output
  ratio bars, and applied-change rows, while showing a compact note where per-stage breakdown is absent.
- **Tokenizer counts are client/server local estimates, not provider billing telemetry.** Input and output tokens
  remain measured by the chat's configured tokenizer (`ChatTokenCounter` / `host.tokenize`), matching the rest of
  the app (`ContextMeter`, `MemoryReceiptLine`). Under a Google remote tokenizer (Q3), per-slot shares are
  UTF-8 byte-proportional estimates marked `~추산`, while total `inputTokens` stays exact.
- **BPE boundary variance.** Summing individually tokenized slots can differ from the full assembled message count
  by a few tokens; `system` absorbs framing and BPE boundary slack (`Math.max(0, callInputTokens - sum(dataSlots))`),
  so slot bars represent practical proportions rather than additive byte partitions.
- **Very large chats fall back to loaded-run summaries.** When `memory_runs` stored bytes exceed
  `MEMORY_HEALTH_ROUND_BYTES`, `summarizeRuns` returns `"unavailable"` and `LogTab` aggregates only the loaded
  rounds rather than scanning unboundedly.
- **Filter applies to loaded rounds.** Filtering in `LogTab` operates over runs fetched so far (initially up to 50);
  matching older runs appear as the person clicks `더 불러오기`.
- **Deleted records without a snapshot cannot recover their original title.** Pre-upgrade runs (and post-upgrade
  runs that reference more than 32 distinct entities, exceeding the `run.labels` cap) referencing a page or thread
  that was permanently deleted and not in `receipt.pages` show a `삭제된 문서`/`삭제된 스레드` label with the raw
  UUID in a tooltip.
- **Stage request scope (A6, `narrowed`).** Each stage records production `host.request` calls settled by Structured
  Memory; internal transport retries or rejected intermediate attempts inside `requestChatDataOuter` and in-memory
  `dryRun` prompt tests (`testRun.ts`) are not logged to `memory_runs`.
- **Best-effort auxiliary log writes and rebuild flush failures (A7, `narrowed`).** If `appendRun` fails due to a
  concurrent rebuild, epoch replacement, or deleted chat after a chapter or thread-review call finishes, the log row
  is skipped rather than discarding the completed chapter or review verdicts. A rebuild's final flush logs its settled
  run on commit success (swapped into live `memory_runs` on `swap`), while a failed rebuild final flush halts the
  rebuild with its error without writing a hidden staged failure row.
- **Snapshot-like pagination under live auxiliary appends.** Because `appendRun` appends at a newer `seq` without
  bumping `memory_state.revision`, an in-flight `/runs` traversal or log export never duplicates or skips older rows,
  while newly appended runs appear on the next refresh (and `total` can grow independently of the first-round
  summary captured on cursor `0`).

## Rules For Every Slice

- Read `STRUCTURE.md`, then the guide of each file the slice touches (`pnpm docs:owner <path>`), with
  `pnpm docs:read`.
- Keep `shared/` erasable TypeScript with relative `.ts` imports and `import type` (T2). No SQLite table gains a
  column and no stored discriminator changes its spelling (D5).
- Preserve all writer invariants: auxiliary runs (`flush`, `chapter`, `threadReview`) never trigger `writerPaused`
  or `writerFailing`, never displace a failed writer run in `keptPromptRunIds` or `replayedInput`, never change
  `recordedLanguage` or `testWindow`, and `chapter`/`threadReview` runs never move an existing
  `memory_state.revision`.
- Keep all model text and stored strings plain text (never `{@html}`, S1). Use theme tokens from `src/styles.css`
  (U1). Add user-visible strings to both `src/lang/en.ts` and `src/lang/ko.ts` following `docs/ux-copy.md` (U2).
- Tests use fake clocks (`now` option / `vi.useFakeTimers`) and held promises; none waits in real time (V3). Show
  each new test failing with its guarded line broken (V6). Run `pnpm check:tests` after adding any test file (V8).
- Comments, identifiers, and test titles describe current behavior, never this plan or its slices (T5).
- Each slice runs its focused tests (`pnpm --silent test:agent ...`), `pnpm --silent check:changed`, and
  `pnpm --silent format:check`.

## Slices

### 1. Shared run contract, writer-run isolation, and store support (_hard_)

- `shared/structuredMemory.ts`: add `MEMORY_RUN_KINDS`, `MEMORY_RUN_TRIGGERS`, `MEMORY_USAGE_STAGES`,
  `MEMORY_USAGE_STATUSES`, `MEMORY_INPUT_BREAKDOWN_BUCKETS`, `MemoryInputBreakdown`, `MemoryStageUsage`,
  `MemoryRunUsage`, `MemoryRunSubject`, `StructuredMemoryRunsSummary`, optional fields on `MemoryRun`,
  `isWriterRun`, `kind` on `StructuredMemoryContents["runs"][number]`, and `summary` on
  `StructuredMemoryRunsRound`; filter `writerPaused` and `writerFailing` through `isWriterRun`.
- `server/src/data/memoryStore.ts` & `server/src/data/resourceStore.ts`: select `runs.kind` in `prepareTable`'s
  `selectContents`; filter `keptPromptRunIds` and `readHealth`'s `selectRunResults` to writer runs; add
  `appendRun` (and `store.memory.appendRun` wrapper); add `summarizeRuns` with `budgetBytes` cap (Q1).
- `server/src/routes/structuredMemory.ts`: filter `recordedLanguage` and `/coverage` non-recorded run selection
  (before pagination) to `isWriterRun`; attach `summary` on `GET /runs` when `cursor === 0` (Q1).
- `server/src/prompt/memory/structured/writer.ts` (`replayedInput`, `openRun`), `testRun.ts` (`testWindow`),
  `rebuild.ts` (`rebuildStore` `advance`): guard writer-only lookups with `isWriterRun`.
- Tests: `shared/structuredMemory.test.ts` (`isWriterRun`, `writerPaused`, `writerFailing` ignore auxiliary runs),
  `server/src/tests/memoryStore.test.ts` (`appendRun` preserves existing `memory_state.revision`, creates state at
  revision 1 if absent, refuses writer/pending runs and rebuild-held chats, passes `walkMemorySnapshot`;
  `keptPromptRunIds` and `readHealth` ignore auxiliary runs; `summarizeRuns` totals, malformed-field tolerance, and
  budget `"unavailable"`), `server/src/tests/structuredMemoryRoutes.test.ts` (`recordedLanguage` and `/coverage`
  ignore auxiliary runs; `GET /runs` returns `summary` on cursor `0` and omits it on later pages), and
  `server/src/tests/structuredMemoryRoutes.lifecycle.test.ts` (update exact cursor-`0` `/runs` response assertions).

### 2. Writer per-stage & per-slot token accounting, timestamps, stage models, and labels (_hard_)

Depends on 1.

- `server/src/prompt/memory/structured/prompts.ts`: export `NONE` (or slot-empty check) and let prompt builders
  expose the actual filled slot occurrences inserted by `fillSlots` alongside `formated` (omitted optional slots
  count 0; repeated slots count each occurrence).
- `server/src/prompt/memory/structured/usage.ts` (new): `measureInputBreakdown` (exact parallel `host.tokenize` for
  local tokenizers; UTF-8 byte-proportional estimate with `estimated: true` for Google remote tokenizer
  `kind === "googleCloud"` per Q3), stage-model display name resolution, and bounded `collectRunLabels` helper
  (<= 32 entries, clamped to `LIMITS.labelChars`, per Q4).
- `server/src/prompt/memory/structured/writer.ts`: populate `startedAt`, `trigger`, `modelName`, `usage.stages`
  (`analysis`, `patch`, `compact`, carrying slot provenance through the compaction callback and including `reused`
  and `deferred`), stage-model fallback when provider omits `response.model`, prior `analysis` stage `inputBreakdown`
  reuse on `input` replay, and `labels` on both recorded and failed runs.
- `server/src/prompt/memory/memoryTasks.ts` & `server/src/prompt/memory/structured/recordJob.ts`: pass `trigger`
  into writer invocations (`auto`, `manual`, `rerecord`, `gap`, `rebuild`, `fresh`, `backfill`).
- Tests: `server/src/prompt/memory/structured/prompts.test.ts` (slot occurrence capture for default, omitted, and
  repeated custom-frame slots), `server/src/tests/memoryTasks.recording.test.ts`, `memoryTasks.replay.test.ts`,
  `memoryTasks.batch.test.ts`, `memoryTasks.rebuild.test.ts` (verify `usage.stages` sums match `inputTokens`/
  `outputTokens`, `inputBreakdown` buckets for analysis/patch/compact, `reused` analysis on retry, `deferred` patch
  stage, Google remote tokenizer `kind === "googleCloud"` `estimated: true` with zero extra `tokenize` calls,
  `stageModels` fallback, `modelName` for `xcustom:::`, `labels` cap, and `startedAt` with fake clock).

### 3. Unified logging for flush, chapters, and thread review (_hard_)

Depends on 1 and 2.

- `server/src/prompt/memory/structured/writer.ts` (`flushPendingPatches`), `flushJob.ts`,
  `server/src/prompt/memory/memoryTasks.ts` (rebuild final flush): accept `tokenPolicy` (or resolved
  `TokenizerChoice`) and `trigger`; build `kind: "flush"` `MemoryRun` with `usage.stages` (`patch`, optional
  `compact`), `labels`, `subject`, `patches`, and `receipt`; write in the commit on success (including rebuild final
  flush into staged runs) and via `recordFailure` (`appendRun` in `flushJob.ts`) on standalone call/parse failure.
- `server/src/prompt/memory/structured/chapters.ts` & `server/src/prompt/memory/memoryTasks.ts` (auto-chapter step):
  pass `tokenizer`, `tokenPolicy`, `trigger`, and optional `now` into `ChapterCall`; record one settled
  `kind: "chapter"` run per attempt (Q2, across returned failure reasons, changed members, validation errors, and
  thrown host/guard errors) via `store.memory.appendRun` without bumping `memory_state.revision`.
- `server/src/prompt/memory/structured/threadReview.ts`: pass `tokenizer` from `createMemoryTaskHost` and
  `tokenPolicy` from `base`, resolving model info via `stageProfiles.review`; record one settled
  `kind: "threadReview"` run via `store.memory.appendRun` on both success and failure without bumping
  `memory_state.revision`.
- `util/memoryEval.mjs` (review L258–274): ensure rebuild failure assertions distinguish writer failures from
  auxiliary runs if applicable.
- Tests: `server/src/prompt/memory/structured/chapters.test.ts`, `threadReview.test.ts`, `rebuild.test.ts`,
  `server/src/tests/memoryTasks.batch.test.ts`, `server/src/tests/memoryJobs.test.ts`, and
  `server/src/tests/memoryJobs.structuredCommands.test.ts` (update zero-run assertions to verify auxiliary kind,
  count, revision stability, zero extra remote counts under `googleCloud`, staged flush swap without double-advancing
  cursor, and zero impact on `writerPaused`/`writerFailing`/`replayedInput`/`testWindow`).

### 4. Client view models, entity/model resolution, and shared receipt/facts fixes (_hard_)

Depends on 1 (can run in parallel with Slice 2).

- `src/ts/process/structuredMemory.svelte.ts`: defensively validate optional `summary` in `parseRunsRound`; extend
  `MemoryRunView` and `memoryRunView` to parse `kind` (defaulting absent legacy `kind` to `"record"`), `trigger`,
  `startedAt`, `usage`, `labels`, `modelName`, `subject`, `eventId`, `patchDeferred`, `changes` via page-level
  `receiptPageChanges` (retaining pages without section `historyId` while preserving `receiptChanges` for
  `MemoryReceiptLine`), `targetId` on `candidates` and `refused`, and optional `pageId`/`heading` on `receiptLists`
  `warnings`; add `memoryRunSummaryView` helper.
- `src/lib/Others/StructuredMemory/memoryText.ts`: add `memoryModelLabel` (with unknown/missing-id fallback order),
  `memoryEntityLabel` / `memoryEntityResolver` (live id -> trash id -> `receipt.pages` id -> `run.labels` ->
  unambiguous `receipt.pages` title match for draft page names -> UUID-only deleted fallback), timestamp
  formatting, and safe zero-token ratio formatting helpers.
- `src/lib/Others/StructuredMemory/MemoryEventFacts.svelte`: localize `change.section` via `pages.headings`; keep
  existing `pageTitles`/`threadTitles` props working for `TimelineTab.svelte` and accept optional entity-resolver /
  link callbacks for `LogTab`.
- `src/lib/ChatScreens/MemoryReceiptLine.svelte` & `src/lib/Setting/Pages/StructuredMemoryPrompts.svelte` (Q5):
  use `memoryModelLabel` for model display, add compact input/output share next to token counts, and resolve
  refused existing-page titles when available (`StructuredMemoryPrompts` performs a best-effort
  `readStructuredMemoryContents(ref)` when `result.refused` contains a `targetId`).
- `src/lang/en.ts` & `src/lang/ko.ts`: add shared fallback and ratio copy used by `memoryText.ts`,
  `MemoryReceiptLine.svelte`, and `MemoryEventFacts.svelte` (`deletedCustomModel`, deleted-page/deleted-thread
  labels, ratio strings) following `docs/ux-copy.md`.
- Tests: `src/ts/process/structuredMemory.test.ts`, `src/lib/ChatScreens/MemoryReceiptLine.svelte.test.ts`,
  `src/lib/Setting/Pages/StructuredMemoryPrompts.test.ts`, `src/lib/Others/StructuredMemory/TimelineTab.test.ts`,
  and `src/lib/Others/StructuredMemory/StructuredMemoryPanel.timeline.test.ts` (update localized section-heading
  expectation).

### 5. Redesigned `LogTab.svelte`, thread deep-link, `RunTokenBreakdown.svelte`, and Log UX copy (_hard_)

Depends on 4 (and integrates with data written in 2 and 3).

- `src/ts/process/structuredMemory.svelte.ts` & `src/lib/Others/StructuredMemory/ThreadsTab.svelte`: add optional
  `id?: string` to `MemoryPanelTarget`'s `threads` variant and teach `ThreadsTab.svelte` to reveal (selecting the
  thread's group filter, clearing `query`, raising `shown`) and expand the targeted thread on `focus`.
- `src/lib/Others/StructuredMemory/RunTokenBreakdown.svelte` (new): renders run-level input/output ratio bar,
  stage breakdown rows (calls, model, duration, input/output tokens, status pills; no bar noise on zero-token
  stages), and per-stage prompt slot breakdown bars (widths normalized to bucket sum) with `~추산` indicator when
  `estimated: true` and graceful fallback for legacy runs without `usage`.
- `src/lib/Others/StructuredMemory/LogTab.svelte`:
  - Read `readStructuredMemoryContents` alongside round `0` of `/runs` (independently settleable, non-fatal
    fallback); install/clear `summary` on accepted cursor-`0` responses and retain it across `더 불러오기` rounds.
  - Add top summary card (chat-wide `summary` or loaded-run aggregate, input/output stacked bar, averages,
    stage/kind shares, failure/historical-deferred counts).
  - Add filter controls (`전체`, `기록`, `문서 적용`, `챕터·검토`, `실패·경고`).
  - Redesign collapsed and expanded cards: kind/trigger/timestamp badges, model display name, live-pending vs
    historical-deferred badge (`eventId` + `contents.events.pendingPatch`), inline input/output ratio bar, compact
    stage chips, `RunTokenBreakdown`, clickable `receipt.pages` applied changes (including pages without section
    `historyId`), resolved participants/facts/candidates (`새 문서` vs `업데이트`)/refused/warnings (`detail` thread
    ID only for `unknownThread`/`endedThread`; `pageId` + `heading` separately) with `MemoryLinkButton` jumps to
    Pages and Threads tabs.
- `src/lang/en.ts` & `src/lang/ko.ts`: add Log summary, filter, stage, slot bucket, kind, trigger, and candidate
  strings (fixing Korean `"새 문서 후보"`) following `docs/ux-copy.md`.
- Tests: `src/lib/Others/StructuredMemory/LogTab.test.ts` (new; run `pnpm check:tests`),
  `src/lib/Others/StructuredMemory/StructuredMemoryPanel.test.ts`, and
  `src/lib/Others/StructuredMemory/StructuredMemoryPanel.records.test.ts` (update Log-tab contents request-count
  expectations; cover UID resolution across live/trash/receipt/labels/draft-title/deleted, `xcustom:::` custom model
  name display, stage & slot breakdown rendering, `estimated` note, legacy run fallback, auxiliary
  `flush`/`chapter`/`threadReview` cards, summary header, filters, `open` tab navigation including ended-thread
  focus, and plain-text XSS safety).

### 6. Close-out (_small_)

Depends on 1 to 5.

- Run full verification on the integrated tree (V1): `pnpm check`, bare `pnpm --silent test:agent`,
  `pnpm check:tests`, and `pnpm format:check`.
- Update guides and run `pnpm check:docs`:
  - [records](../structure/structured-memory/records.md) (new optional `MemoryRun` fields, `isWriterRun`,
    `appendRun`, `summarizeRuns`, `GET /runs` summary)
  - [writer](../structure/structured-memory/writer.md) (per-stage/per-slot token accounting, `startedAt`, `trigger`,
    `labels`, flush and chapter run logging)
  - [page-updates](../structure/structured-memory/page-updates.md) (standalone and rebuild flush run logging)
  - [read](../structure/structured-memory/read.md) (`LogTab.svelte`, `RunTokenBreakdown.svelte`, `ThreadsTab.svelte`
    thread-id focus, `MemoryEventFacts.svelte` section localization and entity resolution, `MemoryReceiptLine.svelte`
    model label)
  - [threads](../structure/structured-memory/threads.md) (`threadReview` auxiliary run logging)
  - [rebuild](../structure/structured-memory/rebuild.md) (staged flush run and `isWriterRun` cursor advance)
- Update [deferred work](../backlog/deferred-work.md) (remove shipped items under Structured Memory Writer Cost and
  record remaining items from Outside this plan) and [manual checks](../backlog/manual-checks.md).

## Outside this plan

- Provider-reported billing token counts (`prompt_tokens`, `completion_tokens`, cached prompt tokens) and monetary
  cost calculation.
- Retaining raw prompt text (`input`/`patchInput`) on settled runs or adding a raw-prompt inspector in the Log.
- Deleting, clearing, or exporting filtered subsets of individual runs from the Log tab.
- Server-side filtered `/runs` queries (pagination over filtered kinds on chats with hundreds of runs).
- Separating preset `instructions` and character `ownerInstructions` into their own slot buckets apart from
  `system`.
- Per-run timeline charts / multi-chat analytics outside the open chat's memory panel.

## Manual Checks

- Record a turn with a custom model (`xcustom:::`) and separate stage connections for patch and compaction: the Log
  card shows human-readable model names (no `xcustom:::` UUID), per-stage tokens, and per-slot input percentages
  that sum coherently.
- Expand a recorded run referencing characters, locations, knowledge, relationship shifts, threads, and existing-page
  candidates: zero raw page or thread UUIDs appear in any structured field (unparsed raw model responses on parse
  failure remain plain text), section headings are localized, and clicking a live page or thread (including an ended
  thread) opens it in its tab.
- Delete or trash a page referenced by an older run and reopen the Log: trashed pages keep their title and
  permanently deleted pages show the preserved label snapshot (or `삭제된 문서` with tooltip for pre-upgrade runs),
  never a raw UUID.
- Trigger deferred batching (`patchBatchEvents: 3`), then run "Apply now" (`memoryFlush`), "Make chapters"
  (`memoryChapters`), and "Review threads" (`memoryThreadReview`): each appears in the Log with its kind, token
  breakdown, and outcome; out-of-date chapter detection in Timeline and immediate proposal acceptance in Threads
  continue working without `409 changed` errors.
- Trigger a failure in a chapter or thread review call (e.g., invalid endpoint on the stage connection): the failed
  run appears in the Log with its error, while automatic window recording is not paused and the health badge does
  not report writer failure.
- Test on a phone-width viewport (`375px`): summary ratio bar, filter chips, stage chips, and per-slot breakdown
  rows wrap cleanly without horizontal overflow.
