# Runtime Seam & Cache Remediation Plan — Phase 1 (2026-12-03)

Status: planned (not yet audited or started; anchored at `027d4edec`). Covers 100% of confirmed P1 security and data/media-loss defects (6/6), 90% of P2 functional/recovery seams (9/10), 100% of XS–M performance/traffic/SQLite/prompt-cache wins, and the newly quantified `requestHistory` prune hotspot — **38 of 46** actionable items from [runtime-seam-audit-2026-12-03.md](../reports/audits/codebase/runtime-seam-audit-2026-12-03.md) in three conflict-free parallel waves.

Sources: [runtime-seam-audit-2026-12-03.md](../reports/audits/codebase/runtime-seam-audit-2026-12-03.md) (`d7c5c142a`), [found-issues.md](../backlog/found-issues.md), [manual-checks.md](../backlog/manual-checks.md), and the owning architecture guides under `docs/structure/`. For the remaining four `L`-sized architectural redesigns (`PERF-01`, `CS-05`, `CHAL-LLM-07`, `PROMOTE-3`/`F6`), two-step `knownKey` upload elision (`PROMOTE-2`), and three `P3 · M` lifecycle items (`CS-07`, `CS-14`, `CS-19`), see [runtime-seam-remediation-phase2.md](runtime-seam-remediation-phase2.md).

## Goal

Close every confirmed P1 defect and deliver the bounded, non-architectural traffic, cache, SQLite, and LLM prompt-cache wins without cross-slice merge conflicts:

- **Zero credential leakage or stale-epoch auxiliary dispatch (`CS-15`..`CS-18`):** contain header-injection errors before logging, redact textual auxiliary responses regardless of upstream MIME headers, enforce `x-resource-epoch` on `/proxy2`, and block character TTS when a queued named-key save was discarded.
- **Zero unreferenced-media false deletions or history-restore media mismatches (`CS-08`..`CS-13`, `PERF-10`):** decode nested plugin-storage JSON strings in Asset GC, include `memory_chapters` and `chatRerollAttempts` in mark/re-mark, fence background history-worker commits against sweep unlinks, extract Structured Memory inlay dependencies into Chat History manifests, enforce monotonic `chatSeq` lineage ordering, and remap colliding inlay IDs on history restore.
- **Safe windowed-chat interactions (`CS-01`..`CS-04`, `CS-06`):** gate both memory modals on full chat hydration with server-side message-absence checks on orphan cleanup, replay operations on quarantined windowed chats instead of deadlocking on forbidden whole-chat snapshots, hydrate before `Remove subsequent` suffix slicing and Draft/BTW/Suggestion prompt construction, and hide tail-only reroll controls when `hasNewer` is true.
- **Eliminate proven Transform, HTTP, reconnect, and SQLite bottlenecks (`PERF-02`..`PERF-09`, `CS-20`, `PROMOTE-1`):** key display transforms by stable message coordinate/ID instead of window-relative `idx` (removing the 30–45-row miss wave on first send and older-page loads), decouple client candidate `knownKey` lookup from `viewport`, memoize per-probe `ReadGuard` variable digests and reconnect `hello` revision listings/digests, fetch workerless verified assets via cacheable `/api/asset/<hex>`, add `compressedJson` and early `no-store` coverage to remaining large/private routes, gate `requestHistory` job pruning (`70.7 ms/turn` at 10k jobs), and install missing composite SQLite indexes on existing and fresh databases.
- **Restore LLM prompt-cache prefix stability and script/token/MCP cache correctness (`CHAL-LLM-01`..`06`, `08`..`13`):** stop `pushPrompts` from merging across `cachePoint`, place volatile memory after history in systemized layouts, add post-layout automatic markers with a static prefix anchor, cap OpenRouter wire `cache_control` breakpoints at 4, advance Claude continuation markers over completed tool results, trim warmer payloads at the last breakpoint, mark eligible (`>=1,024`-token) Structured Memory writer system prefixes, allow plain-text `editprocess` replacements into the shared pure cache, and harden tokenizer/embedding/MCP cache keys and bounds.

## Workflow

Slice sizes map to workflows as in today's plans: _small_ → `opus-lite`, _medium_ / _hard_ → `opus-workflow`.

One slice is one session and one commit. Slices within the same wave own pairwise disjoint production file lists and run concurrently in isolated worktrees under `/home/codex/worktrees/`. Identifiers are lookup anchors; re-verify each cited location before editing (`STRUCTURE.md` protocol step 5). Audit decisions against the code before scheduling a `plan-runner` run (`docs/plan/README.md`).

## Decisions

Defaults below apply unless the owner overrides them before the run starts.

- **D1 (`S1` — Auxiliary proxy safety and fences):**
  - Validate header value representability inside `planAuxOp` (`server/src/llm/auxOps.ts`) and catch `Headers.set` exceptions locally, returning a fixed credential-free `400` error; do not ban multiline values globally on non-header credential slots (`CS-15`).
  - Declare an expected response category (`"json" | "text" | "binary"`) per operation in `auxOps.ts`; inspect and redact textual/structured responses in `server/src/routes/proxy.ts` regardless of upstream `Content-Type`, reserving unchecked streaming strictly for declared binary media operations (`CS-16`).
  - Send `x-resource-epoch` from `src/ts/network/auxFetch.ts` and verify maintenance + current `store.epoch()` in `/proxy2` after body read and immediately before credential resolution/dispatch, returning `412 EpochMismatch` routed through normal client epoch handling (`CS-17`).
  - Capture queued secret/credential write identities before flushing in `auxFetch.ts` and abort dispatch when any relevant `secrets/main` or `llmSecrets/credentials/~<id>` write was discarded or refused (`CS-18`).

- **D2 (`S2`, `S6` — Asset GC reference parity, worker fence, and Chat History media fidelity):**
  - Share bounded two-layer nested JSON string decoding (matching `server/src/data/upstream/assetReferences.ts:76`) across initial mark, snapshot indexing, and synchronous deletion re-mark in `assetLifecycle.ts` / `resourceStore.ts`, include `memory_chapters.data` and `chatRerollAttempts.payload` (decoding its serialized `message`), and bump snapshot reference-index version so stale cached snapshot indexes rebuild cleanly (`CS-08`, `CS-13`).
  - Register an in-flight capture token on `ChatHistoryStore` before posting work to `examineRunner.ts`, held until the worker's reply is processed (or worker termination completes); `assetLifecycle.sweep` defers or drains in-flight worker captures before final history recheck and unlink (`CS-10`).
  - Extract inlay dependencies from all captured Structured Memory chunks (`pages`, `events`, `threads`) alongside messages/metadata in `chatHistoryStore.ts`, reject prepared captures whose `chatSeq` precedes the lineage's recorded incarnation within the same epoch, and on `restoreCapture` preserve existing live inlays while allocating fresh inlay IDs (rewriting markers across restored messages, candidates, translations, metadata, and memory) whenever an existing inlay ID maps to a different asset (`CS-09`, `CS-11`, `CS-12`).

- **D3 (`S3`, `S7` — Windowed-chat safety gates before Phase 2's full residency redesign):**
  - Gate `StructuredMemoryPanel` and `HypaV3Modal` transcript-dependent views/actions on pinned, identity-checked full chat hydration, and validate server-side message absence in `reconcile.ts` / `structuredMemory.ts` specifically for bulk orphan retracted-event cleanup while keeping explicit single-event deletion intact (`CS-01`).
  - In `chatStore.svelte.ts`, replay retained operation layers (never whole-chat `sendChat` snapshots) when releasing refusal quarantine on a windowed chat or capturing `gone: true` conflicts, run refusal-release admission before mutating the mirror, and support draft/operation export from `RefusedDataBanner.svelte` when full hydration is blocked (`CS-02`).
  - Pin and fully hydrate before computing `Remove subsequent` suffixes (`Chat.svelte`) and before formatting Draft/BTW (`inputHooks.ts`) or `Suggestion.svelte` prompts; hide tail-only reroll controls when `chatWindow(ref).hasNewer` is true and resolve authoritative tail role for empty-send `useSayNothing` (`CS-03`, `CS-04`, `CS-06`). _(Phase 2 `PERF-01` later optimizes Suggestions/send away from full hydration without losing correctness.)_

- **D4 (`S4` — Display transform stable coordinate, viewport lookup split, and guard memo):**
  - Pass each message's stable absolute transcript coordinate (`windowStart + localOffset` when known, paired with `messageId`) separately from the held array offset used by local UI array lookups, keying both `transformClient.ts` and `server/src/prompt/transform.ts` by the stable coordinate/ID so prepending older pages or hydrating the chat never invalidates already-rendered rows (`PERF-02`).
  - Split client candidate `knownKey` lookup in `transformClient.ts` from `client.viewport` / `client.browserLanguage` while continuing to send `client` on `/api/transform` so server `ReadGuard` validates viewport/language reads; withhold provisional display across viewport/language changes unless confirmed (`PERF-03`).
  - Memoize per-variable/whole-map/environment SHA-256 digests once per request probe in `transformCache.ts` (`PERF-05`), and preserve property order when hashing `localLore` / `loreOverrides` in `transform.ts` (`CS-20`).

- **D5 (`S5`, `S9`, `S11` — LLM prompt-cache stability and server cache bounds):**
  - Never merge subsequent prompt entries into an entry carrying `cachePoint: true` in `pushPrompts` (`assemble.ts`), and insert volatile Structured Memory immediately before the latest user turn prior to `Send Chat As System` role flattening (`CHAL-LLM-01`).
  - Move automatic `cachePoint` selection after final prompt layout so both template and legacy/systemized modes participate, reserving one stable anchor at the end of eligible static system/card blocks before sliding history/volatile memory (`CHAL-LLM-02`), enforcing a post-expansion 4-marker wire cap on OpenRouter/Anthropic (`CHAL-LLM-04`), advancing one rolling marker onto completed tool-result blocks during Claude tool loops (`CHAL-LLM-05`), and truncating `claudeObserver.ts` warm requests at the last `cache_control` boundary (`CHAL-LLM-06`).
  - Split invariant instructions from target-specific rule suffixes in Structured Memory `analysis` and `patch` builders (`prompts.ts`) and attach `cachePoint: true` only when the stable prefix meets the resolved model's minimum cache threshold (`>=1,024` tokens on standard Claude tiers; skip short compaction and default translation) (`CHAL-LLM-03`).
  - Treat dependency-free plain-text parse callbacks (`isCbsPlainText` true, preserving length/abort checks) as pure in `server/src/prompt/scripts.ts` (`CHAL-LLM-10`), tuple-frame job-local regex keys in `shared/scripts/regex.ts` (`CHAL-LLM-13`), hash effective redacted routing URLs in `embeddings.ts` (`CHAL-LLM-09`), keep Google fallback counts out of durable encode caches in `tokens.ts` along with a separate family-keyed scalar count LRU + byte-bounded ID LRU (`CHAL-LLM-08`, `CHAL-LLM-11`), and bind MCP `tools/list` promises/catalogs to session generation with `notifications/tools/list_changed` invalidation (`CHAL-LLM-12`).

- **D6 (`S8`, `S10` — SQLite open-time index rule, `requestHistory` prune gate, and HTTP polish):**
  - Per the plan-runner re-check list (`STORE_TABLES_SQL` runs only on fresh databases), install `resources(kind, seq)`, `memory_staged_{pages,events,threads,runs}(chatSeq, seq)`, and unpinned `historyCaptures` retention partial indexes via idempotent `CREATE INDEX IF NOT EXISTS` during store open on existing databases as well as fresh schemas, restore `seq` range bounds on staged pagination, and split `beforeLoss` vs ordinary retention into separate indexed range queries (`PERF-09`).
  - Maintain running job row/byte totals in `requestHistory.ts`, run job pruning only on job writes or cap changes (keeping the under-cap fast return for request writes), and prepare the eviction statement once (`PROMOTE-1`).
  - Route `PUT /api/resources/:kind/:id`, `POST /api/resources/batch`, and `GET /api/request-history/jobs` 200 answers through `compressedJson` (`PERF-07`), extend outer `Cache-Control: no-store` middleware across `/api/{read,list,remove,write,assets/missing,assets/read,assets/write}`, `/proxy`, `/proxy2`, `/api/{test_auth,login,crypto,set_password}`, and `/api/backups/*` (`PERF-08`), memoize `hello` revision list + digest per committed store revision/epoch (`PERF-06`), and fetch verified workerless original assets via signed `/api/asset/<hex>` in `assetClient.ts` (`PERF-04`).

## Execution Schedule (3 Conflict-Free Parallel Waves)

Every wave has pairwise disjoint production file lists across all slices in that wave.

| Wave   | Parallel Slices                                  | Dependencies                                         | Finding Coverage (`38` items)                                                                                          |
| ------ | ------------------------------------------------ | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Wave 1 | `1 (S1)`, `2 (S2)`, `3 (S3)`, `4 (S4)`, `5 (S5)` | None                                                 | `CS-15..18`, `CS-08`, `CS-13`, `PERF-10`, `CS-01`, `PERF-02`, `PERF-03`, `PERF-05`, `CS-20`, `CHAL-LLM-01/02/04/05/06` |
| Wave 2 | `6 (S6)`, `7 (S7)`, `8 (S8)`, `9 (S9)`           | `6` after `2`; `7` after `4`; `8` after `1`          | `CS-09..12`, `CS-02..04`, `CS-06`, `PROMOTE-1`, `PERF-04`, `PERF-06..08`, `CHAL-LLM-03/08..10/13`                      |
| Wave 3 | `10 (S10)`, `11 (S11)` → `12 (Close-out)`        | `10` after `2,6`; `11` after `9`; `12` after `1..11` | `PERF-09`, `CHAL-LLM-11`, `CHAL-LLM-12`, integrated gates & guide sync                                                 |

## Slices

### 1. S1 — Auxiliary Proxy Credential Containment, MIME Redaction, Epoch Fence & TTS Save Guard (`CS-15`, `CS-16` P1; `CS-17`, `CS-18` P2) (_medium_)

Wave 1. No dependencies. Implements D1.

- Files: `server/src/llm/auxOps.ts`, `server/src/routes/proxy.ts`, `src/ts/network/auxFetch.ts`, `src/ts/storage/resourceSync.svelte.ts`.
- Design:
  - Catch/validate header construction inside `planAuxOp` without embedding secret text (`CS-15`).
  - Add response category metadata per aux op and run textual/decoded-JSON credential redaction on `/proxy2` regardless of upstream `Content-Type` (`CS-16`).
  - Attach `x-resource-epoch` in `auxFetch.ts` and enforce epoch + maintenance admission in `proxy.ts` before credential lookup/dispatch (`CS-17`).
  - Snapshot pending secret/named-credential write IDs before flushing in `auxFetch.ts` and refuse dispatch if a relevant `llmSecrets/credentials/~<id>` or `secrets/main` write was discarded (`CS-18`).
- Tests & V6: `server/src/tests/proxyRoutes.test.ts` / `auxOps` tests and `src/ts/process/imageAuxCredentials.test.ts` / `translatorAuxCredentials.test.ts` verifying zero secret bytes in error logs or `text/plain` responses, `412` on stale epoch, and blocked TTS after named-key discard.
- Guides: [self-host-server.md](../structure/self-host-server.md), [llm-requests.md](../structure/llm-requests.md), [network-jobs.md](../structure/network-jobs.md).

### 2. S2 — Asset GC Nested Plugin JSON Decoding, Root Inventory & Verification Recheck (`CS-08` P1; `CS-13` P2; `PERF-10` Low) (_medium_)

Wave 1. No dependencies. Implements D2 (part 1) and `PERF-10`.

- Files: `server/src/data/assetLifecycle.ts`, `server/src/data/resourceStore.ts`, `server/src/http/assetVerification.ts`, `server/src/data/upstream/assetReferences.ts`.
- Design:
  - Apply bounded two-layer nested JSON string decoding during `assetLifecycle` mark, snapshot indexing, and `resourceStore` deletion re-mark so escaped `assets\u002f...` references in plugin storage stay rooted; bump snapshot reference-index version (`CS-08`).
  - Add `memory_chapters` (`data`) and `chatRerollAttempts` (`payload` + nested serialized `message`) to the shared mark and synchronous re-mark inventory, tolerating older snapshots without those tables (`CS-13`).
  - In `assetVerification.ts`, revalidate foreground presence checks against newly recorded identical-file verifications instead of failing the batch when background verification advances the generation counter (`PERF-10`).
- Tests & V6: `server/src/tests/assetLifecycle.test.ts`, `storageGc.test.ts`, and `assetRoute.test.ts`.
- Guides: [self-host-server.md](../structure/self-host-server.md), [assets.md](../structure/assets.md).

### 3. S3 — Memory Modal Completeness Gate & Authoritative Orphan Cleanup (`CS-01` P1) (_medium_)

Wave 1. No dependencies. Implements D3 (part 1).

- Files: `src/App.svelte`, `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte`, `src/lib/Others/StructuredMemory/TimelineTab.svelte`, `src/lib/Others/StructuredMemory/CoverageTab.svelte`, `src/lib/Others/StructuredMemory/PagesTab.svelte`, `src/lib/Others/StructuredMemory/ThreadsTab.svelte`, `src/ts/process/structuredMemory.svelte.ts`, `src/lib/Others/HypaV3Modal.svelte`, `src/lib/Others/HypaV3Modal/modal-summary-item.svelte`, `src/lib/Others/HypaV3Modal/modal-footer.svelte`, `server/src/prompt/memory/structured/reconcile.ts`, `server/src/routes/structuredMemory.ts`.
- Design:
  - Add a shared pinned, chat-identity-checked full-hydration gate before enabling transcript-derived status, orphan classification, thread "now" anchors, or HypaV3 summary expansion/next-target calculation across `StructuredMemoryPanel` and `HypaV3Modal`.
  - Distinguish bulk orphan cleanup from explicit single-event deletion on `POST /api/memory/structured/:characterId/:chatId/events/remove` (`reconcile.ts`), verifying against the authoritative server transcript that cited messages are genuinely absent before deleting orphan candidates.
- Tests & V6: `StructuredMemoryPanel.timeline.test.ts`, `StructuredMemoryPanel.threads.test.ts`, `HypaV3Modal` tests, and `structuredMemoryRoutes.test.ts` verifying that a bounded 30-row window on a 100-row chat never deletes or marks orphaned events citing `m10`.
- Guides: [read.md](../structure/structured-memory/read.md), [lifecycle.md](../structure/structured-memory/lifecycle.md), [memory.md](../structure/memory.md).

### 4. S4 — Transform Stable Message Coordinate, Viewport Candidate Lookup, Guard Digest Memo & Lore Order (`PERF-02` High; `PERF-03`, `PERF-05` Med; `CS-20` P3) (_hard_)

Wave 1. No dependencies. Implements D4.

- Files: `shared/transform.ts`, `src/lib/ChatScreens/Chats.svelte`, `src/lib/ChatScreens/Chat.svelte`, `src/lib/ChatScreens/ChatBody.svelte`, `src/ts/parser/transformClient.ts`, `server/src/prompt/transform.ts`, `server/src/prompt/transformCache.ts`.
- Design:
  - Thread stable absolute message coordinates (`windowStart + offset`) alongside `messageId` into `ChatBody` / `transformClient.ts` / `server/src/prompt/transform.ts` without changing local editing array offsets, eliminating the 30–45-row transform miss wave when older pages prepend or full hydration completes (`PERF-02`).
  - Exclude `client.viewport` and `client.browserLanguage` from client candidate `knownKey` lookup in `transformClient.ts` while still sending `client` for server `ReadGuard` validation and withholding unconfirmed cross-viewport provisional text (`PERF-03`).
  - Memoize variable, whole-map, and client-environment SHA-256 digests per request/probe in `transformCache.ts` (`PERF-05`).
  - Preserve property order when hashing chat `localLore` / `loreOverrides` in `server/src/prompt/transform.ts` so `{{lorebook}}` JSON order changes invalidate cleanly (`CS-20`).
- Tests & V6: `src/ts/parser/tests/transformClient.test.ts`, `server/src/tests/transformService.test.ts`, and `Chat.settledRender.svelte.test.ts`.
- Guides: [cbs-rendering.md](../structure/cbs-rendering.md), [server-generation.md](../structure/server-generation.md).

### 5. S5 — LLM Prompt-Cache Boundaries, Static Anchor, OpenRouter Cap, Tool Continuation & Warmer (`CHAL-LLM-01`, `CHAL-LLM-02`, `CHAL-LLM-04` High; `CHAL-LLM-05` Med; `CHAL-LLM-06` Low) (_hard_)

Wave 1. No dependencies. Implements D5 (main-chat caching).

- Files: `server/src/prompt/assemble.ts`, `server/src/llm/openAI/requests.ts`, `server/src/llm/anthropic.ts`, `server/src/llm/claudeObserver.ts`.
- Design:
  - Stop `pushPrompts` in `assemble.ts` from merging entries across `last.cachePoint` or `chat.cachePoint`, and place volatile Structured Memory immediately before the latest user message prior to `Send Chat As System` role merging (`CHAL-LLM-01`).
  - Run automatic cache-point placement once after final layout across both template and legacy/systemized modes, reserving one eligible static system/card anchor before sliding history/volatile memory (`CHAL-LLM-02`).
  - Enforce a unified post-expansion 4-breakpoint `cache_control` budget in `openAI/requests.ts` (OpenRouter) and `anthropic.ts` after remembered-tool expansion (`CHAL-LLM-04`).
  - Advance a bounded continuation `cache_control` marker onto completed `tool_result` blocks across multi-round Claude tool loops while keeping static anchors and thinking blocks intact (`CHAL-LLM-05`).
  - Truncate `claudeObserver.ts` cache-warming payloads at the final marked block with minimal valid continuation (`CHAL-LLM-06`).
- Tests & V6: `server/src/tests/assemble*.test.ts`, `llmProviderAdapters.test.ts`, `llmServices.test.ts`.
- Guides: [llm-requests.md](../structure/llm-requests.md), [chat-pipeline.md](../structure/chat-pipeline.md), [projection.md](../structure/structured-memory/projection.md).

### 6. S6 — Chat History Memory-Inlay Dependencies, Worker Sweep Fence, Incarnation Ordering & Collision-Safe Restore (`CS-09`, `CS-10` P1; `CS-11`, `CS-12` P2) (_hard_)

Wave 2. Depends on 2 (`S2`). Implements D2 (part 2).

- Files: `server/src/data/chatHistoryStore.ts`, `server/src/data/chatHistoryCapture.ts`, `server/src/data/chatHistoryFile/examineRunner.ts`, `server/src/data/assetLifecycle.ts`.
- Design:
  - Scan captured Structured Memory page/event/thread chunks during dependency extraction in `chatHistoryStore.ts` so memory-only `{{inlay::I}}` asset mappings are recorded in `dependencies.inlays`, with manifest-version compatibility (`CS-09`).
  - Track active worker capture flights on `ChatHistoryStore` from dispatch through reply settlement/termination and fence `assetLifecycle.sweep` against in-flight commits (`CS-10`).
  - Reject prepared captures whose `chatSeq` is older than the lineage's recorded `chatSeq` within the same epoch (`CS-11`).
  - In `chatHistoryCapture.ts` (`restoreCapture`), compare existing live inlay mappings against captured dependency records; reuse identical mappings, recreate missing ones, and allocate fresh inlay IDs with consistent marker rewriting across restored messages, candidates, translations, metadata, and memory when live and captured mappings differ (`CS-12`).
- Tests & V6: `chatHistoryStore.test.ts`, `chatHistoryRoutes.test.ts`, `assetLifecycle.test.ts`.
- Guides: [chat-history.md](../structure/chat-history.md), [self-host-server.md](../structure/self-host-server.md).

### 7. S7 — Windowed-Chat Quarantine Recovery, Suffix Delete, Historical Tail Controls & Pre-Prompt Hydration (`CS-02`, `CS-03`, `CS-04`, `CS-06` P2) (_hard_)

Wave 2. Depends on 4 (`S4`). Implements D3 (part 2).

- Files: `src/ts/storage/chatStore.svelte.ts`, `src/lib/UI/RefusedDataBanner.svelte`, `src/lib/ChatScreens/Chat.svelte`, `src/lib/ChatScreens/Chats.svelte`, `src/lib/ChatScreens/DefaultChatScreen.svelte`, `src/lib/ChatScreens/Suggestion.svelte`, `src/ts/process/inputHooks.ts`.
- Design:
  - Replay retained operation layers in `releaseChatRefusal` and `gone: true` conflict capture when a chat is windowed (never calling whole-chat `sendChat` on partial state), perform refusal-release admission before mutating the mirror, and allow draft/operation JSON export from `RefusedDataBanner.svelte` when full hydration is unavailable (`CS-02`).
  - Share an async removal helper in `Chat.svelte` that pins, hydrates, and re-resolves the target message ID before computing `Remove subsequent` IDs (`CS-03`).
  - Hide tail-only reroll/continue row controls in `Chats.svelte` while `chatWindow(ref).hasNewer` is true, and resolve authoritative tail role before `useSayNothing` in `DefaultChatScreen.svelte` (`CS-04`).
  - Hydrate (retaining chat pin and rechecking owner/abort) before building history prompts in `inputHooks.ts` and `Suggestion.svelte` (`CS-06`).
- Tests & V6: `chatStore.recovery.test.ts`, `Chat.interactions.svelte.test.ts`, `DefaultChatScreen` / `Suggestion.svelte.test.ts`, `inputHooks.test.ts`.
- Guides: [chat-store.md](../structure/chat-store.md), [chat-pipeline.md](../structure/chat-pipeline.md), [draft-recovery.md](../structure/draft-recovery.md).

### 8. S8 — Request-History Prune Gate, HTTP Compression, Early `no-store`, Reconnect `hello` Memo & Signed Asset Fallback (`PROMOTE-1` High; `PERF-04`, `PERF-06`, `PERF-07` Med; `PERF-08` Low) (_medium_)

Wave 2. Depends on 1 (`S1`). Implements D6 (part 1).

- Files: `server/src/data/requestHistory.ts`, `server/src/routes/requestHistory.ts`, `server/src/routes/resources.ts`, `server/src/routes/events.ts`, `server/src/app.ts`, `src/ts/storage/assetClient.ts`.
- Design:
  - Track job row/byte totals in `requestHistory.ts`, restore the under-cap early return on request writes, run job eviction only on job writes/cap changes, and prepare the job byte-eviction statement once (`PROMOTE-1`).
  - Wrap 200 responses of `PUT /api/resources/:kind/:id`, `POST /api/resources/batch`, and `GET /api/request-history/jobs` in `compressedJson` (`PERF-07`).
  - Extend early family-level `Cache-Control: no-store` middleware in `app.ts` to cover storage read/list/write/missing, `/proxy`, `/proxy2`, auth routes, and `/api/backups/*` including early refusals (`PERF-08`).
  - Memoize the revision listing and short digest served on `/api/events/ws` `hello` (`app.ts` / `events.ts`) keyed by committed store revision and epoch (`PERF-06`).
  - In `assetClient.ts` (`readAsset`), fetch eligible `assets/...` keys through signed `/api/asset/<hex>` before constructing workerless fallback blobs, preserving legacy-key `/api/read` fallback (`PERF-04`).
- Tests & V6: `requestHistoryRoutes.test.ts`, `resourceCompression.test.ts`, `app.test.ts`, `events` feed tests, `assetClient` tests.
- Guides: [diagnostics.md](../structure/diagnostics.md), [self-host-server.md](../structure/self-host-server.md), [live-update-feed.md](../structure/live-update-feed.md), [assets.md](../structure/assets.md).

### 9. S9 — Pure `editprocess` Regex Cache, Auxiliary Memory Cache Markers, Embedding URL Digest & Google Count Fallback (`CHAL-LLM-03`, `CHAL-LLM-08`, `CHAL-LLM-09`, `CHAL-LLM-10` Med; `CHAL-LLM-13` Low) (_medium_)

Wave 2. No Wave 1/2 file overlap. Implements D5 (auxiliary/script/embedding keys).

- Files: `shared/scripts/regex.ts`, `server/src/prompt/scripts.ts`, `server/src/prompt/memory/structured/prompts.ts`, `server/src/prompt/memory/structured/writer.ts`, `server/src/prompt/embeddings.ts`, `server/src/prompt/tokens.ts`.
- Design:
  - Keep `editprocess` runs pure in `server/src/prompt/scripts.ts` when `replaceAndParse` invokes the host callback on CBS-free plain text (`isCbsPlainText` covering `{{`, `{#`, speaker tags, etc., while retaining size/abort checks) (`CHAL-LLM-10`), and tuple-frame job-local regex keys in `shared/scripts/regex.ts` (`CHAL-LLM-13`).
  - Structure default `analysis` and `patch` system prompts in `prompts.ts` / `writer.ts` so invariant instructions sit in a leading block before target-varying rules, attaching `cachePoint: true` when the resolved provider/model threshold is met (`CHAL-LLM-03`).
  - Replace query-stripping `embeddingSpaceKey` in `embeddings.ts` with a versioned SHA-256 digest of the effective routing URL so `?model=A` and `?model=B` never share vectors while keeping credentials out of persisted keys (`CHAL-LLM-09`).
  - Prevent non-200 Google token-count local fallbacks from entering the generic encode cache in `tokens.ts`, retaining remote Google counts in `googleCache` only on HTTP 200 (`CHAL-LLM-08`).
- Tests & V6: `regex.test.ts`, `scripts` / `editprocess` cache tests, `structuredMemory` writer prompt tests, `embeddings.test.ts`, `tokens` tests.
- Guides: [scripts-triggers.md](../structure/scripts-triggers.md), [writer.md](../structure/structured-memory/writer.md), [memory.md](../structure/memory.md), [llm-requests.md](../structure/llm-requests.md).

### 10. S10 — Ordered SQLite Indexes & Priority-Split History Retention (`PERF-09` Med) (_medium_)

Wave 3. Depends on 2 (`S2`) and 6 (`S6`). Implements D6 (part 2).

- Files: `server/src/data/resourceStore.ts`, `server/src/data/memoryStore.ts`, `server/src/data/chatHistoryStore.ts`.
- Design:
  - Install idempotent `CREATE INDEX IF NOT EXISTS` on store open (both existing and new databases, never only `STORE_TABLES_SQL`): `resources_kind_seq ON resources (kind, seq)`, `memory_staged_{pages,events,threads,runs}_chat_seq ON memory_staged_*(chatSeq, seq)` (restoring `seq` range bounds on staged pagination), and unpinned `historyCaptures` partial indexes separating `beforeLoss` from ordinary captures.
  - Rewrite `chatHistoryStore.ts` size-retention candidate selection into priority-ordered indexed range queries without a full-table expression sort, preserving pin and newest-lineage-capture protection.
- Tests & V6: `EXPLAIN QUERY PLAN` assertions and retention parity tests in `resourceStore.test.ts`, `structuredMemoryRoutes.test.ts`, and `chatHistoryRetention.test.ts` (including opening an existing pre-index SQLite database).
- Guides: [server-resources.md](../structure/server-resources.md), [records.md](../structure/structured-memory/records.md), [chat-history.md](../structure/chat-history.md).

### 11. S11 — Scalar Tokenizer Count LRU, Byte-Bounded ID Cache & Session-Fenced MCP Catalogs (`CHAL-LLM-11`, `CHAL-LLM-12` Med) (_medium_)

Wave 3. Depends on 9 (`S9`). Implements D5 (tokenizer bounds & MCP catalogs).

- Files: `server/src/prompt/tokens.ts`, `server/src/mcp/client.ts`.
- Design:
  - Split a bounded scalar count LRU keyed by `(family, countVersion, text)` (promoting persistent SQLite count hits) from a byte-bounded encoded-ID LRU with per-entry and total-byte caps (accounting for key strings and typed arrays) in `tokens.ts` (`CHAL-LLM-11`).
  - Bind MCP `tools/list` in-flight promises and cached catalogs (including empty `[]` results) to a monotonic session generation in `server/src/mcp/client.ts`, clearing on session reset and supported `notifications/tools/list_changed` events (`CHAL-LLM-12`).
- Tests & V6: `tokens` unit tests (byte eviction, same-family model switch zero disk re-reads) and `mcp` client tests (8 concurrent cold list coalescing, empty list caching, post-reset refresh).
- Guides: [llm-requests.md](../structure/llm-requests.md), [server-generation.md](../structure/server-generation.md).

### 12. Close-out — Integrated Verification, Backlog Sync & Archive (_small_)

Wave 3 final step. Depends on 1 to 11.

- Run full V1 verification on the integrated tree: `pnpm format:check`, `pnpm check`, `pnpm check:docs`, `pnpm check:tests`, bare `pnpm --silent test:agent`, and affected Playwright specs (`e2e/serverTransform.spec.ts`, `e2e/transformGolden.spec.ts`).
- Remove closed entries from [found-issues.md](../backlog/found-issues.md) (`requestHistory` `pruneTo` at line 97), clear owner-accepted headless-verified desktop items in [manual-checks.md](../backlog/manual-checks.md), and refresh `docs/structure/verified.json` for touched guides.
- Retire this plan to [archived-plan/README.md](../archived-plan/README.md) and proceed to [Phase 2](runtime-seam-remediation-phase2.md).

## Manual Checks

- Open a 100-message chat with a 30-row window, open Structured Memory → Timeline → Manage, and confirm retracted events citing `m10` are not offered as orphaned; jump to `m20` and confirm historical rows hide tail Reroll while `Remove subsequent` deletes `m20..m99`.
- Scroll up to load 15 older messages in a styled chat and resize the window before revisiting: confirm DevTools Network shows zero re-transforms of the initial 30 rows on prepend and compact `same` confirmations on post-resize revisit.
