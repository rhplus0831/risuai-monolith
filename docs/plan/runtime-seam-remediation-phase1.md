# Runtime Seam & Cache Remediation Plan — Phase 1 (2026-12-03)

Status: planned; audited 2026-12-03 ([report](../reports/audits/plan-runner/runtime-seam-remediation-phase1-2026-12-03.md); `narrowed`: A6 coordinate-only transform scope in `S4`, A10 mapped-tier best-effort writer cache floors in `S9`; `limitation`: pre-`S6` already-unlinked memory inlays, cross-tab `Re-render` input-key contract); landed: 2 (`da69608e0`), 1 (`df9c0c32c`), 3 (`065ec4bb1`), 4 (`74957e309`), 5 (`770b1895f`), 6 (`d9ecc90ef`), 8 (`9499e2a5f`), 7 (`8be06b642`), 9 (`3d8281b39`), 10 (`a9dd2425d`), 11 (`9d21b93b4`), 12 (`181ec6096`). Covers 100% of confirmed P1 security and data/media-loss defects (6/6), 90% of P2 functional/recovery seams (9/10), all 9 newly identified XS–M performance/traffic/SQLite/prompt-cache wins, and `PROMOTE-1` (`requestHistory` prune hotspot; `PROMOTE-2` deferred to Phase 2) — **38 of 46** actionable items from [runtime-seam-audit-2026-12-03.md](../reports/audits/codebase/runtime-seam-audit-2026-12-03.md) in three production- and guide-disjoint parallel waves.

Sources: [runtime-seam-audit-2026-12-03.md](../reports/audits/codebase/runtime-seam-audit-2026-12-03.md) (`d7c5c142a`), [found-issues.md](../backlog/found-issues.md), [manual-checks.md](../backlog/manual-checks.md), and the owning architecture guides under `docs/structure/`. Historical byte and latency figures cited below come from the 2026-12-03 runtime audit baselines and serve as acceptance targets to verify on the integrated tree. For the remaining four `L`-sized architectural redesigns (`PERF-01`, `CS-05`, `CHAL-LLM-07`, `PROMOTE-3`/`F6`), two-step `knownKey` upload elision (`PROMOTE-2`), and three `P3 · M` lifecycle items (`CS-07`, `CS-14`, `CS-19`), see [runtime-seam-remediation-phase2.md](runtime-seam-remediation-phase2.md).

## Goal

Close every confirmed P1 defect and deliver the bounded, non-architectural traffic, cache, SQLite, and LLM prompt-cache wins without cross-slice merge conflicts:

- **Zero credential exposure or stale-epoch auxiliary dispatch (`CS-15`..`CS-18`):** validate header representability before logging, redact textual auxiliary responses (including error bodies) regardless of upstream MIME headers, enforce maintenance + `x-resource-epoch` admission on `/proxy2`, and block character TTS when a queued named-key or secret save was discarded.
- **Zero unreferenced-media false deletions and collision-safe history restore for captures with recoverable dependency records (`CS-08`..`CS-13`, `PERF-10`):** decode nested plugin-storage JSON strings in Asset GC, include `memory_chapters` and `chatRerollAttempts` in mark/re-mark, fence background history-worker captures against sweep unlinks, extract Structured Memory inlay dependencies into Chat History manifests, enforce monotonic `chatSeq` lineage ordering, and remap colliding inlay IDs on history restore while reconciling matching translation and memory-evidence hashes.
- **Safe windowed-chat interactions (`CS-01`..`CS-04`, `CS-06`):** gate both memory modals on full chat hydration with server-side message-absence checks on bulk orphan cleanup, replay operations on quarantined windowed chats instead of deadlocking on forbidden whole-chat snapshots, hydrate before `Remove subsequent` suffix slicing and Draft/BTW/Suggestion prompt construction, and hide tail-only reroll controls when `hasNewer` is true.
- **Eliminate proven Transform, HTTP, reconnect, and SQLite bottlenecks (`PERF-02`..`PERF-09`, `CS-20`, `PROMOTE-1`):** key display transforms by stable message coordinate (`startIndex + localOffset`) paired with `messageId` (removing coordinate-only transform misses on first send and older-page loads when pre-processed source and tracked dependencies are unchanged), decouple client candidate `knownKey` lookup from `viewport`, memoize per-probe `ReadGuard` variable digests and reconnect `hello` revision listings/digests, fetch workerless verified assets via cacheable `/api/asset/<hex>`, add `compressedJson` and early `no-store` coverage to remaining large/private routes, gate `requestHistory` job pruning (`70.7 ms/turn` baseline at 10k jobs), and install missing composite SQLite indexes on existing and fresh databases without breaking Chat History file validation.
- **Restore LLM prompt-cache prefix stability and script/token/MCP cache correctness (`CHAL-LLM-01`..`06`, `08`..`13`):** preserve static/history/volatile section boundaries across `pushPrompts` and `cachePoint` markers, place volatile memory after history in systemized layouts, add post-layout automatic markers with a static prefix anchor, cap OpenRouter and Anthropic wire `cache_control` breakpoints at 4 across initial and follow-up turns, advance Claude continuation markers over completed tool results, trim warmer payloads at the last breakpoint, mark eligible Structured Memory writer system prefixes when they meet the resolved model's minimum cacheable token threshold, allow plain-text `editprocess` replacements into the shared pure cache, and harden tokenizer/embedding/MCP cache keys and bounds.

## Workflow

Slice sizes map to workflows as in today's plans: _small_ → `opus-lite`, _medium_ / _hard_ → `opus-workflow`.

One slice is one session and one commit. Slices within the same wave own pairwise disjoint production files, test files, and edited structure guides, and run concurrently in isolated worktrees under `/home/codex/worktrees/`. `docs/structure/verified.json` is updated exclusively in sequential Slice 12 (`Close-out`). Identifiers are lookup anchors; re-verify each cited location before editing (`STRUCTURE.md` protocol step 5).

## Decisions

Defaults below apply unless the owner overrides them before the run starts.

- **D1 (`S1` — Auxiliary proxy validation, redaction, and fences):**
  - Validate header value representability inside `planAuxOp` (`server/src/llm/auxOps.ts`) and catch `Headers.set` exceptions locally, returning a fixed credential-free `400` error; do not ban multiline values globally on non-header credential slots (`CS-15`).
  - Declare an expected response category (`"json" | "text" | "binary"`) per operation in `auxOps.ts`; inspect and redact textual/structured responses (including upstream error responses) in `server/src/routes/proxy.ts` regardless of upstream `Content-Type`, reserving unchecked streaming strictly for declared binary media operations (`CS-16`).
  - Wire an epoch/maintenance admission callback from `server/src/app.ts` into `registerProxyRoutes`, send `x-resource-epoch` from `src/ts/network/auxFetch.ts`, read the `/proxy2` body before resolving stored credentials, perform synchronous maintenance + `store.epoch()` admission immediately before credential lookup/dispatch, and explicitly route `412 EpochMismatch` responses in `auxFetch.ts` through `epochMismatch` (`src/ts/storage/resourceClient.ts`) (`CS-17`).
  - Capture queued secret/credential write identities before flushing in `auxFetch.ts` and abort dispatch when any relevant `secrets/main` or `llmSecrets/credentials/~<id>` write was discarded or refused (`CS-18`).

- **D2 (`S2`, `S6` — Asset GC reference parity, worker fence, and Chat History media fidelity):**
  - Share bounded two-layer nested JSON string decoding (matching `server/src/data/upstream/assetReferences.ts:76`) across initial mark, snapshot indexing, and synchronous deletion re-mark in `assetLifecycle.ts` / `resourceStore.ts`, include `memory_chapters.data` and `chatRerollAttempts.payload` (decoding its serialized `message`) with optional-table tolerance on older snapshots, and introduce a persisted recognizer version for `snapshotIndexed` that invalidates `snapshotIndexed`, `snapshotRefs`, and `snapshotInlays` together when absent or outdated (`CS-08`, `CS-13`).
  - Wire a `beginCaptureFlight` token callback from `chatHistoryPass.ts` into `examineRunner.ts`, acquired before `postMessage` and released only after processing the worker's reply or completing worker termination; `assetLifecycle.sweep` defers the affected sweep batch while any worker capture flight is active (`CS-10`).
  - Extract inlay dependencies from all captured Structured Memory chunks (`pages`, `events`, `threads`) alongside messages/metadata in `chatHistoryStore.ts` while retaining the existing `dependencies.inlays` manifest shape validated by `chatHistoryFile/validate.ts:233`, reject prepared captures whose `chatSeq` precedes the lineage's recorded incarnation within the same epoch, and on `restoreCapture` preserve existing live inlays while allocating fresh inlay IDs (rewriting markers across restored messages, candidates, translations, metadata, and memory, and recomputing `MessageTranslation.sourceHash` plus Structured Memory evidence hashes—preserving hash version—strictly for records whose captured hash matched the pre-remap captured text) whenever an existing inlay ID maps to a different asset (`CS-09`, `CS-11`, `CS-12`).

- **D3 (`S3`, `S7` — Windowed-chat safety gates before Phase 2's full residency redesign):**
  - Gate `StructuredMemoryPanel` and `HypaV3Modal` transcript-dependent views/actions on pinned, identity-checked full chat hydration, and validate server-side message absence (including greeting citations, matching `TimelineTab.svelte:265`) in `reconcile.ts` / `structuredMemory.ts` specifically for bulk orphan retracted-event cleanup while keeping explicit single-event deletion intact (`CS-01`).
  - In `chatStore.svelte.ts`, replay retained operation layers (retaining generation-fence admission and never sending whole-chat `sendChat` snapshots) when releasing refusal quarantine on a windowed chat or capturing `gone: true` conflicts, run refusal-release admission before mutating the mirror, and support draft/operation export from `RefusedDataBanner.svelte` when full hydration is blocked without claiming a complete chat snapshot (`CS-02`).
  - Pin and fully hydrate before computing `Remove subsequent` suffixes (both removal paths in `Chat.svelte`) and before formatting Draft/BTW (`inputHooks.ts`) or `Suggestion.svelte` prompts; hide tail-only reroll controls when `chatWindow(ref).hasNewer` is true and resolve authoritative tail role for empty-send `useSayNothing` (`CS-03`, `CS-04`, `CS-06`). _(Phase 2 `PERF-01` later optimizes Suggestions/send away from full hydration without losing correctness.)_

- **D4 (`S4` — Display transform stable coordinate, viewport lookup split, and guard memo):**
  - Capture each message's stable absolute transcript coordinate (`startIndex + localOffset` when known, paired with `messageId`) before awaits and pass it separately from the local held-array offset used by UI array lookups, keying both `transformClient.ts` and `server/src/prompt/transform.ts` by the stable coordinate/ID so prepending older pages or hydrating eliminates coordinate-only `/api/transform` misses when pre-pass source and tracked dependencies are unchanged (`PERF-02`).
  - Split client candidate `knownKey` lookup in `transformClient.ts` from `client.viewport` / `client.browserLanguage` using in-memory tab environment tracking (without changing the persisted `transformResults.ts` record layout) while continuing to send `client` on `/api/transform` so server `ReadGuard` validates viewport/language reads; withhold provisional display across in-tab viewport/language changes until confirmed (`PERF-03`).
  - Memoize per-variable/whole-map/environment SHA-256 digests once per request probe in `transformCache.ts` (`PERF-05`), and preserve property order when hashing `localLore` / `loreOverrides` in `transform.ts` (`CS-20`).

- **D5 (`S5`, `S9`, `S11` — LLM prompt-cache stability and server cache bounds):**
  - Preserve `static` / `history` / `volatile memory` section boundaries during `pushPrompts` (`assemble.ts`) via a lightweight internal boundary tag in addition to never merging across `last.cachePoint` or `chat.cachePoint` (including under `Send Chat As System` when the `newChat` separator is omitted), and insert volatile Structured Memory immediately before the latest user turn prior to role flattening (`CHAL-LLM-01`).
  - Run automatic `cachePoint` selection after final prompt layout and trimming so both template and legacy/systemized modes participate, reserving one stable anchor at the end of eligible static system/card blocks before sliding history/volatile memory (`CHAL-LLM-02`), enforcing a post-expansion 4-marker wire cap on OpenRouter and Anthropic across both initial requests and tool-loop follow-ups (`CHAL-LLM-04`), advancing one rolling marker onto completed tool-result blocks during Claude tool loops (`CHAL-LLM-05`), and truncating `claudeObserver.ts` warm requests at the last `cache_control` boundary while keeping thinking-mode exclusions intact (`CHAL-LLM-06`).
  - Split invariant instructions from target-specific rule suffixes in Structured Memory `analysis` and `patch` builders (`prompts.ts`) and attach `cachePoint: true` across both primary writer calls (`writer.ts:1232`) and deferred/manual patch flushes (`writer.ts:1613`) only when the resolved stage model maps to a supported Claude cache tier (`4,096` minimum tokens for Opus 4.5/4.6 and Haiku 4.5; `2,048` for Haiku 3/3.5; `1,024` for Sonnet 3.7/4.x and Opus 4/4.1; omit on unresolved/custom routes or shorter prefixes, estimated on a best-effort basis via the existing `host.tokenize` counter with provider usage determining whether caching occurred) (`CHAL-LLM-03`).
  - Treat dependency-free plain-text parse callbacks (`isCbsPlainText` true, preserving length/abort checks) as pure in `server/src/prompt/scripts.ts` (`CHAL-LLM-10`), tuple-frame job-local regex keys in `shared/scripts/regex.ts` (`CHAL-LLM-13`), hash effective routing URLs in `embeddings.ts` preserving non-credential query parameters (`?model=...`) while stripping userinfo and secret query keys (`CHAL-LLM-09`), keep non-200 Google local fallback counts out of the in-memory generic `LRUMap` encode cache in `tokens.ts` (`CHAL-LLM-08`), add a separate family-keyed scalar count LRU + byte-bounded ID LRU (`CHAL-LLM-11`), and bind MCP `tools/list` promises/catalogs to session generation with `notifications/tools/list_changed` invalidation of both stored and in-flight publications (`CHAL-LLM-12`).

- **D6 (`S8`, `S10` — SQLite open-time index rule, history layout allowlist, `requestHistory` prune gate, and HTTP polish):**
  - Per the plan-runner re-check list (`STORE_TABLES_SQL` runs only on fresh databases), install `resources(kind, seq)`, `memory_staged_{pages,events,threads,runs}(chatSeq, seq)` (eliminating temp B-tree sorts on staged `ORDER BY seq` reads and existing `selectPage` `seq` range queries), and unpinned `historyCaptures` retention partial indexes via idempotent `CREATE INDEX IF NOT EXISTS` during store open on existing databases as well as fresh schemas; allowlist those optional `historyCaptures` performance indexes in `server/src/data/chatHistoryFile/validate.ts` (`layoutOf`) so both pre-index and post-index history files pass layout validation without bumping `SCHEMA_VERSION`, and split `beforeLoss` vs ordinary retention into separate indexed range queries (`PERF-09`).
  - Maintain running job row/byte totals across open, insert, finish, clear, prune, and cap changes in `requestHistory.ts`, run job pruning only on job writes or cap changes (keeping the under-cap fast return for request writes), and prepare the eviction statement once (`PROMOTE-1`).
  - Route `PUT /api/resources/:kind/:id`, `POST /api/resources/batch`, and `GET /api/request-history/jobs` 200 answers through `compressedJson` (`PERF-07`), extend outer `Cache-Control: no-store` middleware across `/api/{read,list,remove,write,assets/missing,assets/read,assets/write}`, `/proxy`, `/proxy2`, `/api/{test_auth,login,crypto,set_password}`, and `/api/backups/*` (`PERF-08`), memoize only the `hello` revision listing + digest per committed store revision/epoch while keeping dynamic `hello` fields live (`PERF-06`), and fetch verified workerless original assets via signed `/api/asset/<hex>` in `assetClient.ts` while preserving retry/abort semantics and legacy-key `/api/read` fallback (`PERF-04`).

## Execution Schedule (3 Disjoint Parallel Waves)

Every wave has pairwise disjoint production files, test files, and edited structure guides across all slices in that wave.

| Wave   | Parallel Slices                                  | Dependencies                                           | Finding Coverage (`38` items)                                                                                          |
| ------ | ------------------------------------------------ | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Wave 1 | `1 (S1)`, `2 (S2)`, `3 (S3)`, `4 (S4)`, `5 (S5)` | None                                                   | `CS-15..18`, `CS-08`, `CS-13`, `PERF-10`, `CS-01`, `PERF-02`, `PERF-03`, `PERF-05`, `CS-20`, `CHAL-LLM-01/02/04/05/06` |
| Wave 2 | `6 (S6)`, `7 (S7)`, `8 (S8)`, `9 (S9)`           | `6` after `2`; `7` after `4`; `8` after `1`            | `CS-09..12`, `CS-02..04`, `CS-06`, `PROMOTE-1`, `PERF-04`, `PERF-06..08`, `CHAL-LLM-03/08..10/13`                      |
| Wave 3 | `10 (S10)`, `11 (S11)` → `12 (Close-out)`        | `10` after `2,3,6`; `11` after `9`; `12` after `1..11` | `PERF-09`, `CHAL-LLM-11`, `CHAL-LLM-12`, integrated gates & guide sync                                                 |

## Slices

### 1. S1 — Auxiliary Proxy Header Validation, Category Redaction, Epoch Check & Queued Write Guard (`CS-15`, `CS-16` P1; `CS-17`, `CS-18` P2) (_medium_)

Wave 1. No dependencies. Implements D1.

- Files: `server/src/app.ts`, `server/src/llm/auxOps.ts`, `server/src/routes/proxy.ts`, `src/ts/network/auxFetch.ts`, `src/ts/storage/resourceClient.ts`, `src/ts/storage/resourceSync.svelte.ts`.
- Design:
  - Catch/validate header construction inside `planAuxOp` without embedding secret text (`CS-15`).
  - Add response category metadata per aux op and run textual/decoded-JSON credential redaction on `/proxy2` (including upstream error responses) regardless of upstream `Content-Type` (`CS-16`).
  - Pass an epoch/maintenance admission callback from `app.ts` into `registerProxyRoutes`, attach `x-resource-epoch` in `auxFetch.ts`, read the request body before resolving stored credentials in `proxy.ts`, run synchronous maintenance + `store.epoch()` admission right before credential lookup/dispatch, and route `412 EpochMismatch` in `auxFetch.ts` through `epochMismatch` (`CS-17`).
  - Snapshot pending secret/named-credential write IDs before flushing in `auxFetch.ts` and refuse dispatch if a relevant `llmSecrets/credentials/~<id>` or `secrets/main` write was discarded (`CS-18`).
- Tests & V6: `server/src/tests/proxy.test.ts`, `src/ts/network/auxFetch.test.ts`, `src/ts/process/imageAuxCredentials.test.ts`, `src/ts/translator/translatorAuxCredentials.test.ts`.
- Guides edited: [network-jobs.md](../structure/network-jobs.md) _(read-only context: `self-host-server.md`, `llm-requests.md`; server `/proxy2` notes folded into `self-host-server.md` by `S8` in Wave 2)_.

### 2. S2 — Asset GC Nested Plugin JSON Decoding, Root Inventory & Verification Recheck (`CS-08` P1; `CS-13` P2; `PERF-10` Low) (_medium_)

Wave 1. No dependencies. Implements D2 (part 1) and `PERF-10`.

- Files: `server/src/data/assetLifecycle.ts`, `server/src/data/resourceStore.ts`, `server/src/http/assetVerification.ts`, `server/src/data/upstream/assetReferences.ts`.
- Design:
  - Apply bounded two-layer nested JSON string decoding during `assetLifecycle` mark, snapshot indexing, and `resourceStore` deletion re-mark so escaped `assets\u002f...` references in plugin storage stay rooted; introduce a persisted recognizer version for `snapshotIndexed` and invalidate `snapshotIndexed`, `snapshotRefs`, and `snapshotInlays` together when absent or outdated (`CS-08`).
  - Add `memory_chapters` (`data`) and `chatRerollAttempts` (`payload` + nested serialized `message`) to the shared mark and synchronous re-mark inventory, tolerating older snapshots without those tables (`CS-13`).
  - In `assetVerification.ts`, revalidate foreground presence checks against newly recorded identical-file verifications (preserving file-identity checks) instead of failing the batch when background verification advances the generation counter (`PERF-10`).
- Tests & V6: `server/src/tests/assetLifecycle.test.ts`, `server/src/tests/storageGc.test.ts`, `server/src/tests/assetRoute.test.ts`.
- Guides edited: [self-host-server.md](../structure/self-host-server.md), [assets.md](../structure/assets.md).

### 3. S3 — Memory Modal Completeness Gate & Authoritative Orphan Cleanup (`CS-01` P1) (_medium_)

Wave 1. No dependencies. Implements D3 (part 1).

- Files: `src/App.svelte`, `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte`, `src/lib/Others/StructuredMemory/TimelineTab.svelte`, `src/lib/Others/StructuredMemory/CoverageTab.svelte`, `src/lib/Others/StructuredMemory/PagesTab.svelte`, `src/lib/Others/StructuredMemory/ThreadsTab.svelte`, `src/ts/process/structuredMemory.svelte.ts`, `src/lib/Others/HypaV3Modal.svelte`, `src/lib/Others/HypaV3Modal/modal-summary-item.svelte`, `src/lib/Others/HypaV3Modal/modal-footer.svelte`, `server/src/prompt/memory/structured/reconcile.ts`, `server/src/routes/structuredMemory.ts`.
- Design:
  - Add a shared pinned, chat-identity-checked full-hydration gate before enabling transcript-derived status, orphan classification, thread "now" anchors, or HypaV3 summary expansion/next-target calculation across `StructuredMemoryPanel` and `HypaV3Modal`.
  - Distinguish bulk orphan cleanup from explicit single-event deletion on `POST /api/memory/structured/:characterId/:chatId/events/remove` (`reconcile.ts`), verifying against the authoritative server transcript (including greeting citations) that cited messages are genuinely absent before deleting orphan candidates.
- Tests & V6: `src/lib/Others/StructuredMemory/StructuredMemoryPanel.timeline.test.ts`, `src/lib/Others/StructuredMemory/StructuredMemoryPanel.threads.test.ts`, `src/lib/Others/HypaV3Modal.fence.test.ts`, `server/src/tests/structuredMemoryRoutes.test.ts`.
- Guides edited: [read.md](../structure/structured-memory/read.md), [lifecycle.md](../structure/structured-memory/lifecycle.md), [memory.md](../structure/memory.md).

### 4. S4 — Transform Stable Message Coordinate, Viewport Candidate Lookup, Guard Digest Memo & Lore Order (`PERF-02` High; `PERF-03`, `PERF-05` Med; `CS-20` P3) (_hard_)

Wave 1. No dependencies. Implements D4.

- Files: `shared/transform.ts`, `src/lib/ChatScreens/Chats.svelte`, `src/lib/ChatScreens/Chat.svelte`, `src/lib/ChatScreens/ChatBody.svelte`, `src/ts/parser/transformClient.ts`, `server/src/prompt/transform.ts`, `server/src/prompt/transformCache.ts`.
- Design:
  - Capture stable absolute message coordinates (`startIndex + localOffset`) alongside `messageId` before awaits and thread them into `ChatBody` / `transformClient.ts` / `server/src/prompt/transform.ts` without changing local array offsets, eliminating coordinate-only transform misses when older pages prepend or full hydration completes and pre-pass output + tracked dependencies are unchanged (`PERF-02`).
  - Exclude `client.viewport` and `client.browserLanguage` from client candidate `knownKey` lookup in `transformClient.ts` (tracking in-tab environment provenance in memory without altering `transformResults.ts`) while still sending `client` for server `ReadGuard` validation and withholding unconfirmed cross-viewport provisional text (`PERF-03`).
  - Memoize variable, whole-map, and client-environment SHA-256 digests per request/probe in `transformCache.ts` (`PERF-05`).
  - Preserve property order when hashing chat `localLore` / `loreOverrides` in `server/src/prompt/transform.ts` so `{{lorebook}}` JSON order changes invalidate cleanly (`CS-20`).
- Tests & V6: `src/ts/parser/tests/transformClient.test.ts`, `server/src/tests/transformService.test.ts`, `src/lib/ChatScreens/Chat.settledRender.svelte.test.ts`.
- Guides edited: [cbs-rendering.md](../structure/cbs-rendering.md), [server-generation.md](../structure/server-generation.md).

### 5. S5 — LLM Prompt-Cache Boundaries, Static Anchor, OpenRouter Cap, Tool Continuation & Warmer (`CHAL-LLM-01`, `CHAL-LLM-02`, `CHAL-LLM-04` High; `CHAL-LLM-05` Med; `CHAL-LLM-06` Low) (_hard_)

Wave 1. No dependencies. Implements D5 (main-chat caching).

- Files: `server/src/prompt/assemble.ts`, `server/src/llm/openAI/requests.ts`, `server/src/llm/anthropic.ts`, `server/src/llm/claudeObserver.ts`.
- Design:
  - Preserve `static` / `history` / `volatile memory` section boundaries in `pushPrompts` (`assemble.ts`) in addition to stopping merges across `last.cachePoint` or `chat.cachePoint` (including under `Send Chat As System` without a `newChat` separator), and place volatile Structured Memory immediately before the latest user message prior to role merging (`CHAL-LLM-01`).
  - Run automatic cache-point placement once after final layout and trimming across both template and legacy/systemized modes, reserving one eligible static system/card anchor before sliding history/volatile memory (`CHAL-LLM-02`).
  - Enforce a unified post-expansion 4-breakpoint `cache_control` budget in `openAI/requests.ts` (OpenRouter) and `anthropic.ts` after remembered-tool expansion and across tool-loop follow-up turns (`CHAL-LLM-04`).
  - Advance a bounded continuation `cache_control` marker onto completed `tool_result` blocks across multi-round Claude tool loops while keeping static anchors and thinking blocks intact (`CHAL-LLM-05`).
  - Truncate `claudeObserver.ts` cache-warming payloads at the final marked block with minimal valid continuation while keeping thinking-mode exclusions intact (`CHAL-LLM-06`).
- Tests & V6: `server/src/tests/assemble.test.ts`, `server/src/tests/assemble.structuredMemory.test.ts`, `server/src/tests/llmProviderAdapters.test.ts`, `server/src/tests/llmServices.test.ts`.
- Guides edited: [llm-requests.md](../structure/llm-requests.md), [chat-pipeline.md](../structure/chat-pipeline.md), [projection.md](../structure/structured-memory/projection.md).

### 6. S6 — Chat History Memory-Inlay Dependencies, Worker Sweep Fence, Incarnation Ordering & Collision-Safe Restore (`CS-09`, `CS-10` P1; `CS-11`, `CS-12` P2) (_hard_)

Wave 2. Depends on 2 (`S2`). Implements D2 (part 2).

- Files: `server/src/data/chatHistoryStore.ts`, `server/src/data/chatHistoryCapture.ts`, `server/src/data/chatHistoryPass.ts`, `server/src/data/chatHistoryFile/examineRunner.ts`, `server/src/data/assetLifecycle.ts`.
- Design:
  - Scan captured Structured Memory page/event/thread chunks during dependency extraction in `chatHistoryStore.ts` so memory-only `{{inlay::I}}` asset mappings are recorded in `dependencies.inlays` using the existing validator-compatible manifest shape (`CS-09`).
  - Wire a `beginCaptureFlight` token callback from `chatHistoryPass.ts` into `examineRunner.ts`, held from `postMessage` through reply settlement or worker termination, and defer `assetLifecycle.sweep` batches while any worker flight is active (`CS-10`).
  - Reject prepared captures whose `chatSeq` is older than the lineage's recorded `chatSeq` within the same epoch (`CS-11`).
  - In `chatHistoryCapture.ts` (`restoreCapture`), compare existing live inlay mappings against captured dependency records; reuse identical mappings, recreate missing ones, and allocate fresh inlay IDs with consistent marker rewriting across restored messages, candidates, translations, metadata, and memory—recomputing `MessageTranslation.sourceHash` and Structured Memory evidence hashes (preserving hash version) strictly where the captured hash matched the pre-remap captured text (`CS-12`).
- Tests & V6: `server/src/tests/chatHistoryStore.test.ts`, `server/src/tests/chatHistoryRoutes.test.ts`, `server/src/tests/chatHistoryPass.test.ts`, `server/src/tests/assetLifecycle.test.ts`.
- Guides edited: [chat-history.md](../structure/chat-history.md) _(read-only context: `self-host-server.md`, updated in Wave 2 by `S8`)_.

### 7. S7 — Windowed-Chat Quarantine Recovery, Suffix Delete, Historical Tail Controls & Pre-Prompt Hydration (`CS-02`, `CS-03`, `CS-04`, `CS-06` P2) (_hard_)

Wave 2. Depends on 4 (`S4`). Implements D3 (part 2).

- Files: `src/ts/storage/chatStore.svelte.ts`, `src/lib/UI/RefusedDataBanner.svelte`, `src/lib/ChatScreens/Chat.svelte`, `src/lib/ChatScreens/Chats.svelte`, `src/lib/ChatScreens/DefaultChatScreen.svelte`, `src/lib/ChatScreens/Suggestion.svelte`, `src/ts/process/inputHooks.ts`.
- Design:
  - Replay retained operation layers (preserving generation-fence admission) in `releaseChatRefusal` and `gone: true` conflict capture when a chat is windowed (never calling whole-chat `sendChat` on partial state), perform refusal-release admission before mutating the mirror, and allow draft/operation JSON export from `RefusedDataBanner.svelte` when full hydration is unavailable without claiming a complete chat snapshot (`CS-02`).
  - Share an async removal helper across both suffix-delete paths in `Chat.svelte` that pins, hydrates, and re-resolves the target message ID before computing `Remove subsequent` IDs (`CS-03`).
  - Hide tail-only reroll/continue row controls in `Chats.svelte` while `chatWindow(ref).hasNewer` is true, and resolve authoritative tail role before `useSayNothing` in `DefaultChatScreen.svelte` (`CS-04`).
  - Hydrate (retaining chat pin and rechecking owner/abort) before building history prompts in `inputHooks.ts` and `Suggestion.svelte` (`CS-06`).
- Tests & V6: `src/ts/storage/tests/chatStore.recovery.test.ts`, `src/lib/ChatScreens/Chat.interactions.svelte.test.ts`, `src/lib/ChatScreens/DefaultChatScreen.controls.test.ts`, `src/lib/ChatScreens/Suggestion.svelte.test.ts`, `src/ts/process/inputHooks.test.ts`.
- Guides edited: [chat-store.md](../structure/chat-store.md), [chat-pipeline.md](../structure/chat-pipeline.md), [draft-recovery.md](../structure/draft-recovery.md).

### 8. S8 — Request-History Prune Gate, HTTP Compression, Early `no-store`, Reconnect `hello` Memo & Signed Asset Fallback (`PROMOTE-1` High; `PERF-04`, `PERF-06`, `PERF-07` Med; `PERF-08` Low) (_medium_)

Wave 2. Depends on 1 (`S1`). Implements D6 (part 1).

- Files: `server/src/data/requestHistory.ts`, `server/src/routes/requestHistory.ts`, `server/src/routes/resources.ts`, `server/src/routes/events.ts`, `server/src/app.ts`, `src/ts/storage/assetClient.ts`.
- Design:
  - Track job row/byte totals across open, insert, finish, clear, prune, and cap changes in `requestHistory.ts`, restore the under-cap early return on request writes, run job eviction only on job writes/cap changes, and prepare the job byte-eviction statement once (`PROMOTE-1`).
  - Wrap 200 responses of `PUT /api/resources/:kind/:id`, `POST /api/resources/batch`, and `GET /api/request-history/jobs` in `compressedJson` (`PERF-07`).
  - Extend early family-level `Cache-Control: no-store` middleware in `app.ts` to cover storage read/list/write/missing, `/proxy`, `/proxy2`, auth routes, and `/api/backups/*` including early refusals (`PERF-08`).
  - Memoize only the revision listing and short digest served on `/api/events/ws` `hello` (`app.ts` / `events.ts`) keyed by committed store revision and epoch, leaving dynamic `hello` fields live (`PERF-06`).
  - In `assetClient.ts` (`readAsset`), fetch eligible `assets/...` keys through signed `/api/asset/<hex>` before constructing workerless fallback blobs, preserving retry/abort behavior, missing-asset mapping (`404`), and legacy-key `/api/read` fallback (`PERF-04`).
- Tests & V6: `server/src/tests/requestHistoryRoutes.test.ts`, `server/src/tests/resourceCompression.test.ts`, `server/src/tests/app.test.ts`, `server/src/tests/events.test.ts`, `src/ts/storage/tests/assetClient.test.ts`.
- Guides edited: [diagnostics.md](../structure/diagnostics.md), [self-host-server.md](../structure/self-host-server.md), [live-update-feed.md](../structure/live-update-feed.md), [assets.md](../structure/assets.md).

### 9. S9 — Pure `editprocess` Regex Cache, Auxiliary Memory Cache Markers, Embedding URL Digest & Google Count Fallback (`CHAL-LLM-03`, `CHAL-LLM-08`, `CHAL-LLM-09`, `CHAL-LLM-10` Med; `CHAL-LLM-13` Low) (_medium_)

Wave 2. No Wave 1/2 file overlap. Implements D5 (auxiliary/script/embedding keys).

- Files: `shared/scripts/regex.ts`, `server/src/prompt/scripts.ts`, `server/src/prompt/memory/structured/prompts.ts`, `server/src/prompt/memory/structured/writer.ts`, `server/src/prompt/embeddings.ts`, `server/src/prompt/tokens.ts`.
- Design:
  - Keep `editprocess` runs pure in `server/src/prompt/scripts.ts` when `replaceAndParse` invokes the host callback on CBS-free plain text (`isCbsPlainText` covering `{{`, `{#`, speaker tags, etc., while retaining size/abort checks) (`CHAL-LLM-10`), and tuple-frame job-local regex keys in `shared/scripts/regex.ts` (`CHAL-LLM-13`).
  - Structure default `analysis` and `patch` system prompts in `prompts.ts` / `writer.ts` so invariant instructions sit in a leading block before target-varying rules, attaching `cachePoint: true` across both primary writer runs (`writer.ts:1232`) and deferred/manual patch flushes (`writer.ts:1613`) only when the resolved stage model maps to an explicit supported Claude cache tier (`4,096` for Opus 4.5/4.6 and Haiku 4.5; `2,048` for Haiku 3/3.5; `1,024` for Sonnet 3.7/4.x and Opus 4/4.1; omitted on unresolved/custom routes or prefixes below threshold using best-effort `host.tokenize` estimation) (`CHAL-LLM-03`).
  - Replace query-stripping `embeddingSpaceKey` in `embeddings.ts` with a versioned SHA-256 digest of the effective routing URL preserving non-credential query parameters (`?model=...`) while stripping userinfo and secret query keys (`CHAL-LLM-09`).
  - Prevent non-200 Google token-count local fallbacks from entering the in-memory generic `LRUMap` encode cache in `tokens.ts`, retaining remote Google counts in `googleCache` only on HTTP 200 (`CHAL-LLM-08`).
- Tests & V6: `server/src/tests/regex.test.ts`, `server/src/tests/promptRunner.scriptCache.test.ts`, `server/src/prompt/memory/structured/prompts.test.ts`, `server/src/tests/embeddings.test.ts`, `server/src/tests/tokens.test.ts`.
- Guides edited: [scripts-triggers.md](../structure/scripts-triggers.md), [writer.md](../structure/structured-memory/writer.md), [memory.md](../structure/memory.md), [llm-requests.md](../structure/llm-requests.md).

### 10. S10 — Ordered SQLite Indexes, History File Layout Compatibility & Priority-Split History Retention (`PERF-09` Med) (_medium_)

Wave 3. Depends on 2 (`S2`), 3 (`S3`), and 6 (`S6`). Implements D6 (part 2).

- Files: `server/src/data/resourceStore.ts`, `server/src/data/memoryStore.ts`, `server/src/data/chatHistoryStore.ts`, `server/src/data/chatHistoryFile/validate.ts`.
- Design:
  - Install idempotent `CREATE INDEX IF NOT EXISTS` on store open (both existing and new databases, never only `STORE_TABLES_SQL`): `resources_kind_seq ON resources (kind, seq)`, `memory_staged_{pages,events,threads,runs}_chat_seq ON memory_staged_*(chatSeq, seq)` (eliminating temp B-tree sorts on staged `ORDER BY seq` reads and `selectPage` `seq` range queries), and unpinned `historyCaptures` partial indexes separating `beforeLoss` from ordinary captures.
  - Allowlist the optional `historyCaptures` retention partial indexes in `server/src/data/chatHistoryFile/validate.ts` (`layoutOf`) while preserving full table/column/foreign-key validation so both pre-`S10` and post-`S10` history exports import cleanly without bumping `SCHEMA_VERSION`.
  - Rewrite `chatHistoryStore.ts` size-retention candidate selection into priority-ordered indexed range queries without a full-table expression sort, preserving pin and newest-lineage-capture protection.
- Tests & V6: `EXPLAIN QUERY PLAN` assertions, pre/post-index export/import compatibility, and retention parity tests in `server/src/tests/resourceStore.test.ts`, `server/src/tests/structuredMemoryRoutes.test.ts`, `server/src/tests/chatHistoryFile.test.ts`, and `server/src/tests/chatHistoryRetention.test.ts` (including opening an existing pre-index SQLite database).
- Guides edited: [server-resources.md](../structure/server-resources.md), [records.md](../structure/structured-memory/records.md), [chat-history.md](../structure/chat-history.md).

### 11. S11 — Scalar Tokenizer Count LRU, Byte-Bounded ID Cache & Session-Fenced MCP Catalogs (`CHAL-LLM-11`, `CHAL-LLM-12` Med) (_medium_)

Wave 3. Depends on 9 (`S9`). Implements D5 (tokenizer bounds & MCP catalogs).

- Files: `server/src/prompt/tokens.ts`, `server/src/mcp/client.ts`.
- Design:
  - Split a bounded scalar count LRU keyed by `(family, countVersion, text)` (preserving the `countVersions.ts` family/version/Unicode identity and promoting persistent SQLite count hits) from a byte-bounded encoded-ID LRU with per-entry and total-byte caps (accounting for key strings and typed arrays) in `tokens.ts` (`CHAL-LLM-11`).
  - Bind MCP `tools/list` in-flight promises and cached catalogs (including empty `[]` results) to a monotonic session generation in `server/src/mcp/client.ts`, invalidating both cached arrays and in-flight publications on session reset and `notifications/tools/list_changed` events while ensuring an aborted individual waiter does not cancel other active callers (`CHAL-LLM-12`).
- Tests & V6: `server/src/tests/tokens.test.ts` (byte eviction, same-family model switch zero disk re-reads) and `server/src/tests/mcp.test.ts` (8 concurrent cold list coalescing, empty list caching, post-reset and `list_changed` refresh).
- Guides edited: [llm-requests.md](../structure/llm-requests.md), [server-generation.md](../structure/server-generation.md).

### 12. Close-out — Integrated Verification, Backlog Sync & Archive (_small_)

Wave 3 final step. Depends on 1 to 11.

- Run full V1 verification on the integrated tree: `pnpm format:check`, `pnpm check`, `pnpm check:docs`, `pnpm check:tests`, bare `pnpm --silent test:agent`, and affected Playwright specs (`e2e/serverTransform.spec.ts`, `e2e/transformGolden.spec.ts`), recording fresh integrated measurements.
- Remove closed entries from [found-issues.md](../backlog/found-issues.md) (`requestHistory` `pruneTo` at line 97), clear owner-accepted headless-verified desktop items in [manual-checks.md](../backlog/manual-checks.md), and refresh `docs/structure/verified.json` exclusively in this sequential step for all touched guides.
- Retire this plan to [archived-plan/README.md](../archived-plan/README.md) and proceed to [Phase 2](runtime-seam-remediation-phase2.md).

## Limitations

- **Client pre-pass index/history CBS before Phase 2 (`S4`):** `S4` eliminates coordinate-only `/api/transform` misses when pre-processed `source` and tracked server dependencies are unchanged; rows whose client display pre-pass expands local-offset macros (`{{chatindex}}`, `{{previouschatlog}}`) continue to re-evaluate on prepend until Phase 2 `P2-4` separates client CBS coordinates.
- **High-floor Structured Memory writer models (`S9`):** `CHAL-LLM-03` attaches `cachePoint: true` only on explicitly mapped Claude cache models whose invariant writer prefix meets the model's minimum cacheable floor (`1,024` / `2,048` / `4,096` tokens); unresolved/custom routes and `4,096`-token-floor models (such as Claude Opus 4.5/4.6 and Haiku 4.5) omit the marker rather than spending a breakpoint below floor.
- **Pre-`S6` captures with already-unlinked memory inlays (`S6`):** `S6` prevents future memory-inlay sweeps and collision overwrites for captures with recoverable dependency records, and cannot reconstruct asset bytes already unlinked before `S6` landed.
- **Cross-tab `Re-render` under shared input keys (`S4`):** As documented at `src/ts/parser/transformResults.ts:13` and `shared/transform.ts:61`, `same` certifies unchanged tracked inputs rather than cross-tab forced-rerender ordering.

## Manual Checks

- Open a 100-message chat with a 30-row window, open Structured Memory → Timeline → Manage, and confirm retracted events citing `m10` are not offered as orphaned; jump to `m20` and confirm historical rows hide tail Reroll while `Remove subsequent` deletes `m20..m99`.
- Scroll up to load 15 older messages in a styled chat without client index/history CBS or viewport-reading server scripts, then resize the window before revisiting: confirm DevTools Network shows zero coordinate-only `/api/transform` misses for the initial 30 rows on prepend, compact `same` confirmations on post-resize revisit for viewport-independent rows, and fresh recomputation for rows whose server scripts read viewport dimensions.
