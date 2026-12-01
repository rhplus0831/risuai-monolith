# Structured Memory Log Plan audit, 2026-12-01

- Plan: `docs/plan/structured-memory-log.md`
- Commit audited: `06793f3cb` (first draft cited `86afd8aec`; audited against `06793f3cb` after the 2026-12-01 backlog
  fixes). The confirmation turn read the uncommitted corrections in the working tree; the revised plan is the one
  committed with this report.
- Mode: `full` split into two read-only tracks — cross-layer server/shared/client core (D1–D10, Slices 1–3, standing
  re-checks) and narrow client UI/copy + all-slice file lists/parallelism (D11–D12, Slices 4–6, file lists across
  Slices 1–6) — followed by one read-only confirmation turn over the changed sentences.
- Models: GPT-6-Astra (`xhigh`, read-only, 2 turns, 4.3 M tokens) for cross-layer core; GPT-6.2-Sol (`xhigh`,
  read-only, 2 turns, 4.7 M tokens) for client UI and file lists. Both completed with `read_only_violation: false`.

**No P1 is `open`.** Two calls are the orchestrator's `narrowed` dispositions that the owner can undo: **A6** narrows
Log coverage to production Structured Memory stage requests (excluding internal transport retries inside
`requestChatDataOuter` and dry-run prompt tests), and **A7** omits a hidden staged failure row when a rebuild's final
flush halts with an error. One follow-up adjustment from the confirmation turn (**A3**) dropped the live-page title
fallback to avoid mislinking aliases across page types, keeping normalized title matching scoped strictly to
`receipt.pages`.

## Counts

Duplicates across the two tracks (C2 and U9, custom prompt frames omitting or repeating optional slots) were merged
into A5.

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------- | --------------------------- | -------- |
| P1         | 3           | 0                           | 0        |
| P2         | 13          | 1 (A3 live-title fallback)  | 0        |
| P3         | 8           | 0                           | 0        |
| unverified | 0           | 0                           | 0        |

## How it went

1. **First-draft audit (two parallel read-only tracks).** Cross-layer core (Astra) found 0 P1, 4 P2, and 4 P3, and
   confirmed that D3's non-revision-bumping `appendRun` is compatible with SQLite (`node:sqlite`, Node 24.21.0 /
   SQLite 3.53.4), `walkMemorySnapshot`, checkpoints, periodic snapshots, `GET /runs` descending pagination,
   `TimelineTab`, and `ThreadsTab`, and that server-side custom model names (`xcustom:::`) resolve via `jobScope.ts`
   -> `shared/llm/models.ts`. Client UI + file lists (Sol) found 3 P1, 10 P2 (1 overlapping C2), and 4 P3, verified
   every existing file path across Slices 1–6, and confirmed the wave schedule `1 -> (2 + 4) -> 3 -> 5 -> 6`.
2. **Mediation and plan revision.** All 3 P1s (A1–A3), 11 P2s (A4–A5, A8–A16), and all 8 P3s (A17–A24) were applied
   as `fixed in plan` without adding new storage columns or protocol changes. Two P2s were `narrowed` (A6, A7) to
   avoid disproportionate retry-layer instrumentation and hidden staged failure rows. Two coincidence/costly edge cases
   were kept out of P1/P2 under "Noted, not recommended".
3. **Confirmation turn.** Both auditors checked `git diff docs/plan/structured-memory-log.md` against `06793f3cb`.
   Zero new P1s appeared. Astra confirmed 7/8 items and noted two minor P3 wording spots on C7 (byte bound wording and
   Q4 consistency). Sol confirmed 12/13 items and flagged that A3's live-page title fallback could mislink an alias
   to an unrelated page type (e.g. a location alias matching a concept title), plus a typo (`pagesCandidates` ->
   `log.candidates`). All three were corrected immediately (dropping the live-page title fallback so A3 matches
   normalized titles only against `receipt.pages`).

## Findings

Each entry: id, severity, class, `today` or `introduced`; the plan sentence; the code; the disposition.

### P1

- **A1** (P1, method, introduced). D12 / Slice 5: "`MemoryLinkButton` jumps to Pages and Threads tabs." Trigger:
  click a live thread in an expanded Log run, including an ended thread. `MemoryPanelTarget`
  (`src/ts/process/structuredMemory.svelte.ts:2093`) has `id` only on `timeline`/`pages`, while `threads` accepts
  only `{ view?: "quiet"; review?: true }`, and `ThreadsTab.svelte` (`:95, :150, :254, :501`) defaults to the
  `unresolved` filter and paginated `shown`. **`fixed in plan`** (confirmed): extend `MemoryPanelTarget`'s `threads`
  variant with optional `id?: string`, make `ThreadsTab.svelte` select the thread's group filter, clear `query`,
  raise `shown`, and expand `openId`, and assign `structuredMemory.svelte.ts`, `ThreadsTab.svelte`, and an
  ended-thread focus test to Slice 5.
- **A2** (P1, outcome, introduced). D11 / D12: "`changes: receiptChanges(stored.receipt?.pages)`" for rows of
  "created/updated pages and localized section headings." Trigger: expand a run that changed a relationship link or
  only scene participants (writing an existing page with no section `historyId`, `pages.ts:649,743,829,841`,
  `writer.ts:1354`) or a legacy section row without `historyId`. `receiptChanges`
  (`src/ts/process/structuredMemory.svelte.ts:438`) omits non-created pages lacking section `historyId`.
  **`fixed in plan`** (confirmed): add a page-level projection (`receiptPageChanges`) for `MemoryRunView.changes`
  that retains every page and heading in `receipt.pages` (jumping to `historyId` when present and plain page target
  otherwise), keeping `receiptChanges` intact for `MemoryReceiptLine`'s revert flow.
- **A3** (P1, outcome, introduced). D11 / D12: "`memoryEntityLabel(id, kind, sources)`" falls back to deleted labels
  for unmatched draft strings. Trigger: the model uses the exact title of a newly created page in `participants` or
  another reference (`prompts.ts:188`); `writer.ts:1177` stores `parsed.analysis` before `admitRecording` converts
  draft names to UUIDs (`analysis.ts:641,678`), so ID-only lookup would mislabel a newly created page (or refused
  create candidate) as deleted. **`fixed in plan`** (adjusted after confirmation): after ID lookups, match normalized
  titles for `kind === "page"` strictly against `receipt.pages` (following its `pageId` to live/trash so renamed
  pages link cleanly, without falling back to arbitrary live-page titles that could mislink an alias across page
  types); apply the localized deleted fallback only for internal UUIDs, leaving non-UUID draft names as plain
  unlinked text.

### P2

- **A4** (P2, method, introduced). D4 / D7–D9: checked `kind === "google"` and omitted `tokenPolicy` from
  `FlushArg` and `ChapterCall`. `shared/tokenizerChoice.ts:45,219` defines `"googleCloud"`, `writer.ts:187` and
  `chapters.ts:42` carry no `tokenPolicy`, and `MemoryTokenizer` (`host.ts:85`) exposes only `tokenizeChat`.
  **`fixed in plan`** (confirmed): check `"googleCloud"` and pass `tokenPolicy` (from `input.tokenPolicy` / `base`,
  `memoryTaskHost.ts:106,170`) into `flushPendingPatches`, `ChapterCall`, and `runMemoryThreadReview`.
- **A5** (P2, outcome, introduced; merged C2 + U9). D4 / Slice 2: counting the raw slot dictionary once charges
  optional slots omitted from a custom prompt frame and undercounts repeated slots (`prompts.ts:77,532,681–686,739–748`).
  **`fixed in plan`** (confirmed): expose actual inserted slot occurrences from `fillSlots`, add `prompts.test.ts` to
  Slice 2, and normalize stacked bar widths to bucket sums with a zero-token display rule in Slice 5.
- **A6** (P2, method, today). Goal: "inspect every LLM call Structured Memory makes in one place." One
  `host.request` can execute multiple transport retries or discard rejected answers inside `requestChatDataOuter`
  (`server/src/llm/outer.ts:158,187,208,227`), and prompt tests run with `dryRun: true` (`testRun.ts:260–280`).
  **`narrowed`** (confirmed): Goal and Limitations now specify production Structured Memory stage requests,
  excluding internal transport retries and dry-run prompt tests.
- **A7** (P2, method, introduced). D7 / Slice 3: rebuild's final flush (`memoryTasks.ts:1529`) runs on a rebuild-held
  chat where D3's live `appendRun` must refuse, and staged runs stay invisible until `swap` (`memoryStore.ts:1507`).
  **`narrowed`** (confirmed): standalone `flushJob.ts` logs both success and failure runs, while a failed rebuild
  final flush halts the rebuild with its error without writing a hidden staged failure row.
- **A8** (P2, method, introduced). Slice 4 / Slice 5: `parseRunsRound` (`structuredMemory.svelte.ts:981`) returns
  the raw body and `LogTab.svelte:66` stores no `summary`. **`fixed in plan`** (confirmed): Slice 4 defensively
  validates optional `summary` and defaults absent legacy `kind` to `"record"`; Slice 5 installs/clears `summary` on
  cursor `0`, retains it across `더 불러오기`, and preserves log export's `{ logVersion, revision, runs }` shape.
- **A9** (P2, method, introduced). Slice 4 / Slice 5: Slice 4 referenced `language.structuredMemory.log.deletedCustomModel`
  and deleted-entity copy while only Slice 5 edited `src/lang/en.ts` and `src/lang/ko.ts` (`src/lang/index.ts:16`).
  **`fixed in plan`** (confirmed): move shared fallback and ratio locale edits into Slice 4; keep Log-specific copy
  in Slice 5.
- **A10** (P2, method, introduced). D11 / Q5: `StructuredMemoryTestResult` (`shared/structuredMemory.ts:1285`,
  `testRun.ts:175`) carries `refused` without `pages`, `labels`, or `modelName`. **`fixed in plan`** (confirmed):
  preserve `targetId` in the shared display shape, let `StructuredMemoryPrompts.svelte` (`:116`) perform a
  best-effort `readStructuredMemoryContents(ref)` when `result.refused` contains a `targetId`, and add
  `StructuredMemoryPrompts.test.ts` to Slice 4.
- **A11** (P2, method, introduced). D12 / Slice 4–5: warning shapes differ (`unknownThread`/`endedThread` store
  `threadId` in `detail`; `unknownPage` stores `pageId` in `pageId` and field name in `detail`; section warnings
  store `pageId` + `heading`, `analysis.ts:644,723`, `pages.ts:601`), and `receiptLists` (`structuredMemory.svelte.ts:461`)
  dropped `pageId` and `heading`. **`fixed in plan`** (confirmed): retain optional `pageId`/`heading` in Slice 4 and
  resolve each format cleanly in Slice 5.
- **A12** (P2, outcome, introduced). D12: showing a live `"문서 업데이트 대기 중"` badge from `receipt.patchDeferred`
  mislabels already-flushed historical runs (`writer.ts:1366,1527`). **`fixed in plan`** (confirmed): expose
  `eventId` on `MemoryRunView`, show `"문서 업데이트 대기 중"` only when `contents` shows that active event still has
  `pendingPatch: true`, and label historical deferrals as `"문서 업데이트 보류됨"`.
- **A13** (P2, method, introduced). Slice 4: localizing `change.section` in `MemoryEventFacts.svelte:39` changes
  `state` to `State` and breaks `StructuredMemoryPanel.timeline.test.ts:1110,1165` (only `TimelineTab.test.ts` was
  listed). **`fixed in plan`** (confirmed): add `StructuredMemoryPanel.timeline.test.ts` to Slice 4 and preserve
  `MemoryEventFacts`'s `pageTitles`/`threadTitles` props for `TimelineTab.svelte`.
- **A14** (P2, method, introduced). Slice 1: `server/src/tests/structuredMemoryRoutes.lifecycle.test.ts:313,682`
  asserts exact first-page `/runs` response equality and fails once cursor `0` adds `summary`. **`fixed in plan`**
  (confirmed): add that test file to Slice 1.
- **A15** (P2, method, introduced). Slice 3: `server/src/tests/memoryJobs.structuredCommands.test.ts:88,120,223,256`
  asserts zero runs after flush and chapter commands (only `memoryJobs.test.ts` was listed). **`fixed in plan`**
  (confirmed): add the split test file to Slice 3.
- **A16** (P2, method, introduced). Slice 5: `StructuredMemoryPanel.records.test.ts:154–176` asserts exact
  `readStructuredMemoryContents` counts on switching to Log. **`fixed in plan`** (confirmed): add
  `StructuredMemoryPanel.records.test.ts` to Slice 5 to update its Log-tab request-count expectations.

### P3

- **A17** to **A24**: filter `/coverage` (`routes/structuredMemory.ts:1079–1122`) to `isWriterRun` before pagination
  and check `util/memoryEval.mjs:258–274` (A17); reference prior `analysis` stage `inputBreakdown` inside
  `usage.stages` on replay (A18); replace D6's 4 KB claim with relative margin wording and align Q4 with the 32-entry
  cap limitation (A19); refresh stale anchors and prompt-retention wording (A20); note English already says
  `"Page candidates"` (`log.candidates`, `en.ts:3341`, A21); define `memoryModelLabel` fallback order for echoed
  unknown / empty ids (A22); add `docs/structure/structured-memory/page-updates.md` to Slice 6 (A23); scope the
  manual zero-UID check to structured fields (A24). All **`fixed in plan`** (confirmed, with A19 and A21 wording
  polished after confirmation).

## Standing re-checks

| Item                                            | Current evidence (`06793f3cb`)                                                              | Relation to this plan                                                                                                            |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `patchMessage` closes an open generation fence  | `server/src/data/chatStore.ts:2724–2740`                                                    | Writer receipts already use it (`writer.ts:623–635`); auxiliary runs write only to memory storage and never patch chat messages. |
| Chat feed change forms and manifest cap         | `server/src/data/chatStore.ts:2022–2064,2128–2144`; 64 KiB cap at `shared/resources.ts:572` | Auxiliary memory writes publish no chat feed (`resourceStore.ts:2214`).                                                          |
| `STORE_TABLES_SQL` runs only on fresh databases | `server/src/data/resourceStore.ts:4052–4058`; staging at `:795`                             | Slice 1 adds no SQLite columns, so no migration through `STORE_TABLES_SQL` is needed.                                            |
| `sendText` socket handoff semantics             | `server/src/jobs/generationJobs.ts:1065–1093`                                               | Auxiliary logging runs on operation settlement, never conditioned on WebSocket job-notice delivery.                              |

## Noted, not recommended

- A newer auxiliary `appendRun` between `/runs` cursor rounds can change `total` without changing `revision` or the
  first-page summary; keep the summary captured on cursor `0` rather than adding a separate log-revision protocol.
- A simultaneous epoch replacement or rebuild can prevent best-effort `appendRun` after a chapter or thread-review
  call finishes; preserve the primary result/error and skip the log row rather than adding a cross-epoch logging
  queue.
