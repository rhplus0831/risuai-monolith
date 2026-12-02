# Audit Remediation Plan — Phase 2 (2026-12-02)

Status: complete, 2026-12-02 (Phase 1 archived at `91386ef53` in [archived plans](../archived-plan/README.md); owner decisions Q10–Q15 approved per default proposals). Landed: `1` (`08769d057`), `2` (`c7f9f2269`), `3` (`96f64c437`), `4` (`9a6746080`), `5` (`28d9004fa`), `6` (`1bb340a4c`), `7` (`db28499ea`), `8` (`a825bf47d`), `9` (`a82db4e20`), `10` (`05bd1b1ee`), `11` (`f22b83c39`), `12` (`f5b1d235f`), `13` (`eb5678edb`, `ecb090f63`, `aa690cba5`, `f6d6c78a3`, `5dd58ee1c`, `07953577e`, `e5cb13bfb`). Closes every remaining verified finding from [static-audit-2026-12-02.md](../reports/audits/codebase/static-audit-2026-12-02.md) across residual P2/P3 data-loss gaps, large-scale network/token/rendering/SQLite optimizations, storage GC, and compatibility-gated dead-code retirement (deferred and conservatively retained items recorded in [deferred-work.md](../backlog/deferred-work.md)).

Sources: [static-audit-2026-12-02.md](../reports/audits/codebase/static-audit-2026-12-02.md), [hotspot-audit-2026-12-02.md](../reports/audits/codebase/hotspot-audit-2026-12-02.md), [found-issues.md](../backlog/found-issues.md), and `docs/structure/`. Each wave starts with a focused pre-wave read against the post-Phase-1 `dev` tree (`STRUCTURE.md` protocol).

## Goal

Achieve 100% remediation coverage of the 2026-12-02 static and hotspot audits with zero unaddressed verified findings.

- **Wave 5 (`E1`–`E4`):** Eliminate every remaining P2/P3 data-loss, recovery-journal, reroll/OOC/translation concurrency, Structured Memory durability, and Chat History write-lock defect (`VDL-5`..`VDL-52` residual, `VDL-19`..`VDL-27b`, `SRV1-1`).
- **Wave 6 (`F1`–`F3`):** Deliver high-leverage network payload reductions (delta metadata/resync, lazy screens/runtimes, bounded Timeline/Log/OOC/Memo payloads) and LLM token/cache savings (stable prompt prefix layout, translation paragraph batching, auxiliary-call reductions).
- **Wave 7 (`G1`–`G2`):** Close large-chat client bottlenecks (windowed chat open paired with server budget, incremental streaming render, virtualized jump) and session memory leaks (managed Blob URLs, plugin stream/hook cleanup, bounded DOM lists).
- **Wave 8 (`H1`–`H3`):** Complete server SQLite I/O optimizations, automatic storage GC/compaction, and owner-approved retirement of test-only and legacy-compatibility dead code.

## Pre-Wave Owner Decisions Required Before Execution (Q10–Q15)

Phase 2 starts without blocking Wave 5 (`E1`–`E4` are pure durability fixes), while Waves 6–8 pause at six explicit product/compatibility gates:

| ID      | Target Slice                           | Decision Needed                                                                                                                                                                                       | Default Proposal                                                                                                                                                                                                                 |
| ------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Q10** | `F2` (`TOK1-2`, `TOK2-3`)              | Reordering mutable Structured Memory / card facts out of the early prompt prefix changes exact prompt layout.                                                                                         | Move mutable memory/fact blocks after static system/character instructions by default, keeping an opt-out or preset-order override where user templates place explicit slots.                                                    |
| **Q11** | `F2` (`TOK2-2`)                        | Increasing default Structured Memory `patchBatchEvents` trades per-turn freshness for lower token spend.                                                                                              | Raise default from `1` to `3` for new/default profiles (keep existing user overrides untouched) and document the trade-off.                                                                                                      |
| **Q12** | `F2` (`TOK2-8`)                        | Batching paragraphs across protected-line placeholders in LLM translation changes chunking behavior.                                                                                                  | Send multi-paragraph batches using indexed line-anchor markers with strict per-anchor validation and fallback to single-paragraph retry on mismatch.                                                                             |
| **Q13** | `H2` (`SRV2-2`, `SRV2-1`)              | Automatic unreferenced-asset deletion and live SQLite `VACUUM`/compaction carry storage-safety trade-offs.                                                                                            | Auto-reclaim unreferenced assets only after a conservative grace period (e.g., 7 days + recent-scan re-verification, skipping during maintenance/restore); run bounded `PRAGMA incremental_vacuum` instead of blocking `VACUUM`. |
| **Q14** | `H3` (`DC1-13..15`)                    | Retiring legacy routes/wire fields (`/proxy`, `GET /api/remove`, `GET /api/list`, `openai-completions`, `isGroupChat`, `progress` column, persisted `"pip"`, legacy settings/CSS `.strokeme`/`.bgc`). | Approve item-by-item retirement vs permanent compatibility retention before editing `H3`.                                                                                                                                        |
| **Q15** | `H3` (`DC2-6`, `DC1-10..12`, `DC2-10`) | Separating test-only code (client HypaV3 ~1,370 LOC oracle algorithm, `IconButton.svelte`, `alertPluginConfirm`, test wrappers) from production bundles.                                              | Move oracle/test-only helpers into test-only modules (`*.test-helper.ts`) so tests remain intact while production bundles shrink.                                                                                                |

## Execution Schedule (Waves 5–8)

| Wave   | Parallel Slices                                       | Prerequisite                                  | Finding Coverage                                                                             |
| ------ | ----------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Wave 5 | `1 (E1)`, `2 (E2)`, `3 (E3)`, `4 (E4)`                | Phase 1 merged                                | All remaining `VDL-*` P2/P3 (45 items) + `SRV1-1`                                            |
| Wave 6 | `5 (F1)`, `6 (F2)`, `7 (F3)`                          | Wave 5 merged; Q10–Q12 for `F2`               | `NET1-1/2/5..11`, `NET2-3/5..11/16`, `TOK1-2/3/6/8..12/14`, `TOK2-1..3/8/11`                 |
| Wave 7 | `8 (G1)`, `9 (G2)`                                    | Wave 6 merged                                 | `NET1-3`, `SRV1-2`, `UI1-1..4/7..11`, `UI2-1..9/11`                                          |
| Wave 8 | `10 (H1)`, `11 (H2)` -> `12 (H3)` -> `13 (Close-out)` | Wave 7 merged; Q13 for `H2`; Q14–Q15 for `H3` | `SRV1-3..7/9..15`, `SRV2-1/2/4..14`, `DC1-1/2/10..15`, `DC2-5/6/10` + 8 post-group i18n keys |

## Slices

### 1. E1 — Boot Recovery Journal, Composer Drafts & Recovery Apply Durability (`VDL-19`, `VDL-20b..25b`) (_hard_)

Wave 5. Depends on Phase 1.

- Primary files: `src/ts/storage/draftJournal.ts`, `src/ts/storage/journalRecovery.ts`, `src/ts/process/composerDrafts.svelte.ts`, `src/ts/storage/chatStore.svelte.ts`, `src/lib/Others/MemoPanel.svelte`.
- Design:
  - `VDL-19`: Stamp composer drafts with tab-writer ID and monotonic version; clearing on send removes only a matching `(writerId, version)` so tab A never deletes tab B's newer draft.
  - `VDL-20b`: Check `moveToDrafts()` null results during boot recovery and reserve/quarantine failed conversions instead of silently allowing overwrite.
  - `VDL-21b`: Decouple page-lifetime composer journal availability from the 5s boot recovery budget; timeout pauses remaining replay without closing the journal or dropping `beforeunload` protection for new typing.
  - `VDL-22b`: Register active unsaved memo edits with the tab unload-hold guard alongside B4 draft preservation.
  - `VDL-23b` & `VDL-25b`: Keep source recovery drafts intact when Apply reports `targets: ["missing"]` until async fallback commits, and when a whole-chat `replace` draft conflicts with an existing chat (present conflict resolution instead of deleting the draft).
  - `VDL-24b`: Keep compact by-ID refusal retries bounded (preserve the compact layer until a replacement fits within the 16 MiB journal cap, or fail safely without dropping the compact layer).
- Verification: V6 regressions covering cross-tab composer sends, failed `moveToDrafts`, boot-budget expiry with live typing, `missing`/conflicted recovery Apply, and near-16 MiB by-ID retry.

### 2. E2 — Reroll, Message Edit, Trigger, OOC, Translation & Plugin Storage Concurrency (`VDL-24..26/29..32/36/47/48/50..52`) (_hard_)

Wave 5. Depends on Phase 1.

- Primary files: `server/src/data/chatStore.ts`, `server/src/prompt/runner.ts`, `shared/rerollCandidates.ts`, `server/src/jobs/chatResult.ts`, `src/lib/ChatScreens/{DefaultChatScreen,Chat}.svelte`, `src/ts/ooc/oocSession.svelte.ts`, `src/ts/plugins/apiV3/v3.svelte.ts`, `server/src/prompt/memory/supaMemory.ts`, `server/src/prompt/assemble.ts`, `server/src/translation/runner.ts`, `src/ts/storage/{chatStore,pluginStorageStore}.svelte.ts`.
- Design:
  - `VDL-24`: Require expected text/candidate/revision preconditions on `setText` so stale edits cannot overwrite Continue or a switched reroll candidate.
  - `VDL-25`, `VDL-26`, `VDL-51`: Persist reroll provenance durably across server restart; defer 17th-candidate eviction until the new candidate commits (keeping full rollback list on failure); harden oversized reroll crash boundaries with atomic swap/budget checks.
  - `VDL-29`: Reconcile async trigger outputs with field-level/message-level baselines so concurrent edits survive.
  - `VDL-30`: Admit the removal-reroll job (or fence atomically on server) before flushing the deletion so rejected jobs do not delete the target message.
  - `VDL-31` & `VDL-50`: Defer 200-exchange OOC pruning until preview/submission succeeds and preserve uncommitted partial OOC answers on interruption/reload recovery.
  - `VDL-32`: Preserve `realArg` when plugin-mediated script replacement runs in `v3.svelte.ts`.
  - `VDL-36`: Prevent enabling legacy Hypa on plain SupaMemory from initializing an empty `hypa:` blob and overwriting existing plain memory; require explicit conversion or preserve source data.
  - `VDL-47` & `VDL-48`: Require explicit confirmation (or `force: true`) before ordinary translation toggle overwrites a stale hand-edited translation; send `expectTranslation` from the manual translation editor.
  - `VDL-52`: Add per-key expected-version / CAS checks to dedicated plugin storage (`pluginStorageStore.svelte.ts`).
- Verification: Deterministic concurrency and restart-recovery V6 tests for each defect class.

### 3. E3 — Structured Memory Durability, Inheritance, Rebuild & Export Fidelity (`VDL-5/42`, `VDL-37..41/43..46/49`) (_hard_)

Wave 5. Depends on Phase 1.

- Primary files: `src/ts/process/chatMemoryInherit.svelte.ts`, `server/src/data/memoryStore.ts`, `server/src/prompt/memory/structured/{rebuild,writer,inherit,edits,reconcile}.ts`, `server/src/routes/structuredMemory.ts`, `src/ts/characters.ts` / chat exporters.
- Design:
  - `VDL-5`/`VDL-42` (copy/import remainder): Move chat copy/import memory transfer to an awaited atomic server operation (mirroring `ce885a20f` history restore).
  - `VDL-37`: Preserve user-corrected event text during rebuild regrouping instead of transferring `userCorrected` onto regenerated text.
  - `VDL-38`: Clear `pendingPatch` only for targets actually applied by a deferred flush; retain unapplied targets.
  - `VDL-39`: Keep surviving turns' page changes intact during batch rewind instead of reverting them.
  - `VDL-40` & `VDL-41`: Include Timeline chapters in native backup/restore and preserve or explicitly rebuild chapters rather than dropping them silently.
  - `VDL-43`: Include Structured Memory (and optional Page Trash metadata) in full JSON chat exports or warn clearly on HTML/lossy exports.
  - `VDL-44`: Preserve manual thread-reminder choices when a thread's sole opening event is retracted.
  - `VDL-45`, `VDL-46`, `VDL-49`: Surface explicit user notices on reroll/post-commit memory repair gaps and log/surface chapter usage-log write failures instead of swallowing them.
- Verification: Server store/rebuild/export V6 regressions verifying zero silent chapter, correction, reminder, or pending-patch loss.

### 4. E4 — History Write-Lock Offload, Cards, Backups, Media & Memo/Folder Gaps (`VDL-10`+`SRV1-1`, `VDL-6..9/11/14..18/22/27b/33/34`) (_hard_)

Wave 5. Depends on Phase 1.

- Primary files: `server/src/data/{chatHistoryStore,chatHistoryLoss,snapshots}.ts`, `src/ts/characterCards.ts`, `src/ts/process/files/inlays.ts`, `src/ts/chatMemos.ts`, `src/ts/storage/resourceSync.svelte.ts`, backup/export modules.
- Design:
  - `VDL-10` & `SRV1-1`: Prepare Chat History capture payloads outside the SQLite writer transaction (reading a consistent snapshot and hashing/staging before acquiring `BEGIN IMMEDIATE` for commit), eliminating the 5s busy-timeout lock contention that drops before-loss captures.
  - `VDL-6` & `VDL-8`: Round-trip VITS voice models and `structuredMemoryInstructions` in default V3/CharX card export and import.
  - `VDL-7`, `VDL-9`, `VDL-14`, `VDL-15`: Persist snapshot restart baseline metadata across restart; include chapters/staging checks in native restore; report checkpoints in compatible backup reports and absent-media warnings in native backups.
  - `VDL-11` & `VDL-16`: Record/protect character asset maps and inlay refs referenced by active Chat History captures against premature sweep, and guard unsent composer attachments with a grace/active-draft fence.
  - `VDL-17`/`VDL-33` & `VDL-18`: Unify legacy memo validation and make Pin/Unpin a targeted flag patch instead of overwriting concurrent memo body edits.
  - `VDL-22`, `VDL-27b`, `VDL-34`: Add merge/CAS protection for custom storage replacement, fence folder deletion against newer assignments, and harden archived-group folder placement repair.
- Verification: Contention benchmark/test proving concurrent foreground pin/before-loss capture succeeds while scheduled capture prepares; card/memo/folder V6 regressions.

### 5. F1 — Generation Jobs Delta Payloads, Resync & EventFeed Efficiency (`NET1-1/2/5/6/8..11`) (_hard_)

Wave 6. Depends on Wave 5.

- Primary files: `server/src/jobs/generationJobs.ts`, `server/src/routes/events.ts`, `src/ts/network/eventFeed.ts`, `src/ts/storage/{chatStore,resourceSync}.svelte.ts`.
- Design:
  - `NET1-1`: Emit key-level metadata patches/deltas instead of the entire chat metadata object on single-key changes.
  - `NET1-2` & `NET1-5`: Target job attach/resync recovery to the requesting socket and omit unchanged retained candidates from checkpoint resends to viewers.
  - `NET1-6`, `NET1-8`, `NET1-9`: Send revision data deltas where small, skip re-hydrating unchanged records on job callbacks, and patch modified lore/message fields instead of full-value saves.
  - `NET1-10` & `NET1-11`: Eliminate duplicate revision listing on initial `EventFeed` connect and coalesce redundant Remote Send status GETs.
- Verification: Wire-payload size assertions (e.g., 1-key memo metadata update emits O(delta) bytes, not O(all memos)) and multi-socket delivery tests.

### 6. F2 — Prompt Prefix Cache Layout, Translation Batching & Aux Token Savings (`TOK1-2/3/6/8..12/14`, `TOK2-1..3/8/11`) (_hard_)

Wave 6. Depends on Wave 5 and Owner Decisions Q10–Q12.

- Primary files: `server/src/prompt/memory/structured/{step,card,writer}.ts`, `shared/structuredMemory.ts`, `shared/translation/pipeline.ts`, `server/src/llm/{google,toolSchemas}.ts`, `server/src/prompt/assemble.ts`, `src/ts/tokenizer.ts`, `src/ts/process/tts.ts`.
- Design:
  - `TOK1-2`/`TOK2-3` (Q10): Place mutable Structured Memory / card sections after the stable prefix to maximize provider prompt-cache hit rate.
  - `TOK2-2` (Q11): Tune default `patchBatchEvents` and batching controls to avoid resending full page payloads every single turn.
  - `TOK2-8` (Q12): Batch consecutive paragraphs across protected-line markers in LLM translation instead of issuing one full LLM call per paragraph.
  - `TOK1-3`, `TOK1-6`, `TOK1-8`, `TOK1-9`: Deduplicate identical MCP tool descriptors, flatten nested Gemini overload retries into the single outer budget, disable HypaV2/correction side-work during dry-run prompt previews, and warn/deduplicate template-driven duplicate history slices.
  - `TOK1-10..12`, `TOK1-14`, `TOK2-1`, `TOK2-11`: Refine pre-injection lore budget accounting, memoize repeated cached token count lookups, avoid redundant worker buffer transfers on count-only misses, trim/gate CoT prose instruction, defer intermediate section embeddings during rebuilds until final flush, and cache identical TTS synthesis outputs.
- Verification: Deterministic prompt-order, call-count, and token-count regressions across mocked LLM/TTS/tokenizer harnesses.

### 7. F3 — Bundle Lazy Loading & Panel/Payload Slimming (`NET1-7/NET2-6`, `NET2-3/5/7..11/16`) (_medium_)

Wave 6. Depends on Wave 5.

- Primary files: `src/ts/process/structuredMemory.svelte.ts`, `src/ts/process/chatStatus.svelte.ts`, `src/lib/Setting/**`, `src/lib/Others/StructuredMemory/LogTab.svelte`, `src/ts/ooc/**`, `src/ts/plugins/**`, lazy-loaded UI utilities (math/DevTool/Jinja).
- Design:
  - `NET2-3`: Window Structured Memory Timeline fetches so initial open stops once the visible window is filled instead of draining every event round.
  - `NET2-5` & `NET2-16`: Dynamically import closed Settings/Memory screens and heavy math/DevTool/Jinja modules on demand.
  - `NET1-7`/`NET2-6`: Skip fetching disabled plugin scripts/storage on boot and defer plugin runtime hydration until enabled.
  - `NET2-7`..`NET2-11`: Fetch thread reminders by ID set (`<=20`) instead of all threads; serve slim summary rows for collapsed Log entries (fetch analysis/patch detail on expand); build OOC prompts server-side without tab round-trip; exclude full Memo/OOC bodies from initial transcript hydration; add versioned immutable thumbnail URLs and clean fallback.
- Verification: `pnpm build` chunk-graph verification, request-count/byte-budget tests, and UI interaction regressions.

### 8. G1 — Windowed Chat Open, Incremental Streaming Render & Virtualized Jump (`NET1-3`+`SRV1-2`+`UI1-7`, `UI1-1..4/8..11`) (_hard_)

Wave 7. Depends on Wave 6.

- Primary files: `server/src/data/{resourceStore,chatStore}.ts`, `src/ts/storage/chatStore.svelte.ts`, `src/lib/ChatScreens/{DefaultChatScreen,Chat,messageJump}.*`, `src/lib/Others/ChatBranch*`.
- Design:
  - `NET1-3` + `SRV1-2` + `UI1-7`: Paginate initial live-chat open so oversized transcripts honor the server response byte budget (loading the recent viewport first and paging older history on scroll/jump without full-chat deep clone).
  - `UI1-1`: Incrementally parse/render growing streaming replies (caching stable completed blocks and re-parsing only the active tail) so per-frame cost is O(delta), not O(reply length).
  - `UI1-2`: Virtualize jump-to-message (`messageJump.ts`) around a target window instead of mounting every intervening row from tail to target.
  - `UI1-3`, `UI1-4`, `UI1-8..11`: Avoid full-transcript remapping on structural updates; scope reader-lock/resize reactivity away from unaffected rows; share per-chat CSS preparation; eliminate quadratic branch-tree slicing; throttle telemetry badges; replace O(K*N) screenshot selection lookup with an ID map.
- Verification: Algorithmic operation-count assertions (no quadratic growth, bounded mounted rows on jump, bounded bytes on oversized chat open) and streaming render correctness tests.

### 9. G2 — Media Blob URL Lifetime & Client Session Memory Leaks (`UI2-1..9/11`) (_medium_)

Wave 7. Depends on Wave 6.

- Primary files: `src/ts/globalApi.svelte.ts`, `src/ts/process/files/inlays.ts`, `src/ts/plugins/apiV3/{factory,v3.svelte}.ts`, `src/ts/process/structuredMemory.svelte.ts`, `src/lib/Others/StructuredMemory/{LogTab,TimelineTab}.svelte`, `src/lib/Setting/Pages/Storage/StorageChatHistory.svelte`, `src/ts/ooc/**`.
- Design:
  - `UI2-1` & `UI2-2`: Introduce a ref-counted / LRU Blob URL manager for fallback media and inlays (revoking evicted/unmounted URLs deterministically) and bound the `html-to-image` URL resource cache.
  - `UI2-3` & `UI2-4`: Enforce expiry/TTL on partially read Plugin Chat Instances streams (`factory.ts`) and release hook/panel unload closures on unregister (`v3.svelte.ts`).
  - `UI2-5..9`, `UI2-11`: Prune OOC row-flag maps and quiet-thread anchor sets on chat/message removal; abort in-flight Structured Memory reads on tab switch; decouple streaming ticks from full Timeline scans/sorts; window/cap mounted DOM rows in LogTab and Chat History pagination; bound completed memory-task bookkeeping.
- Verification: Fake-timer/ref-count/abort V6 tests verifying Blob URL revocation, stream expiry, closure release, and bounded map/DOM sizes.

### 10. H1 — Server SQLite Query, Partial Metadata & Streaming Upload Optimization (`SRV1-3..7/9..15`) (_hard_)

Wave 8. Depends on Wave 7.

- Primary files: `server/src/jobs/{generationJobs,runSetup}.ts`, `server/src/data/{chatStore,memoryStore,chatHistoryStore,requestHistory,assetLifecycle}.ts`, `server/src/routes/storage.ts`, export workers.
- Design:
  - `SRV1-3`, `SRV1-5`, `SRV1-6`: Share loaded transcript snapshots between job admission and runner setup; index/track latest writer settlement instead of linear run-log scans; move auto-checkpoint recut/hashing outside the write transaction.
  - `SRV1-4` (remainder), `SRV1-7`, `SRV1-9`, `SRV1-10`, `SRV1-11`: Optimize remaining Structured Memory page/event queries; support targeted metadata field updates without full JSON blob rewrite; batch/chunk per-capture history trimming; cache chapter plan inputs; add selective indexes or bounded scans for request-history filters.
  - `SRV1-12`..`SRV1-15`: Stream-hash up-to-100 MiB media uploads to temp storage instead of buffering in RAM; narrow asset-sweep recheck reference scans; keep maintenance restore bounded; stream upstream export worker writes to cap RSS.
- Verification: `EXPLAIN QUERY PLAN` assertions, streaming upload memory-bound tests, and full server storage test suite.

### 11. H2 — Automatic Storage GC, Compaction & Cache Bounds (`SRV2-1/2/4..14`) (_medium_)

Wave 8. Depends on Wave 7 and Owner Decision Q13.

- Primary files: `server/src/data/{assetLifecycle,chatStore,resourceStore,memoryStore,chatHistoryStore,requestHistory,snapshots}.ts`, embedding/thumbnail/plugin-storage services.
- Design:
  - `SRV2-2` (Q13): Add opt-in/default safe scheduled reclamation for unreferenced media assets after a grace period with re-verification inside maintenance/generation fences.
  - `SRV2-1` (Q13): Enable `auto_vacuum = INCREMENTAL` and bounded periodic `PRAGMA incremental_vacuum` on live SQLite databases so freelist slack is not copied endlessly into rotating snapshots.
  - `SRV2-4`..`SRV2-14`: Cap Transformers model weight cache, Structured Memory run receipts, and thumbnail caches; sweep invalidated rebuild staging rows, orphan chapters, failed import-staging files, and interrupted support-share bundles promptly; enforce before-loss capture disk budgets with safe preservation policy; apply lowered checkpoint/request-history caps immediately on setting change; clean up plugin storage namespaces on interrupted uninstall; document/bound Page Trash retention policy.
- Verification: Deterministic storage-GC V6 suites with fake clocks verifying zero live-asset deletion and guaranteed orphan reclamation.

### 12. H3 — Guarded & Owner-Approved Residual Dead-Code Retirement (`DC1-1/2/10..15`, `DC2-5/6/10`) (_medium_)

Wave 8. Depends on 10 (`H1`), 11 (`H2`), and Owner Decisions Q14–Q15.

- Scope:
  - Add explicit post-await archive guards in `SideChatList.svelte`, `serverGeneration.ts`, and `runner.ts` owner refresh, then retire remaining delayed-group branches (`DC1-2`, `DC2-5`) and `DC1-1` group job-kind checks plus the 8 post-group i18n keys.
  - Per Q15, relocate test-only client HypaV3 generation algorithm (`DC2-6`, preserving live modal/preset exports in `hypav3.ts`), `IconButton.svelte`, inline highlighted-editor branch, `alertPluginConfirm`, and store/shared test wrappers (`DC1-10..12`, `DC2-10`) out of production bundles.
  - Per Q14, retire approved legacy routes/wire fields (`/proxy`, `GET /api/remove`, `GET /api/list`, `openai-completions`, `isGroupChat`, `progress`, persisted `"pip"`, legacy settings/import fields, `.strokeme`/`.bgc`) and update `docs/structure/ownership.json` and affected guides in the same change.
- Guardrails: Never remove live `HypaV3Modal`/`MemorySettings` exports, `convertPdfToImages`, or `SizeStore.w`.

### 13. Close-out — Full Audit Closure & Documentation Archive (_small_)

Wave 8 final step. Depends on 1 to 12.

- Run full V1 verification: `pnpm format:check`, `pnpm check`, `pnpm check:docs`, `pnpm check:tests`, bare `pnpm --silent test:agent`, `pnpm build`, and full Playwright E2E suite.
- Update [found-issues.md](../backlog/found-issues.md), [deferred-work.md](../backlog/deferred-work.md), affected `docs/structure/**` guides, and `docs/structure/verified.json`.
- Retire this plan to `docs/archived-plan/README.md` with a final closure summary linked to both 2026-12-02 audit reports.

## Complete 100% Audit Traceability Matrix

Every verified finding across both 2026-12-02 audit reports maps to exactly one resolution path:

| Audit Source & Domain             | Finding IDs                                                                                                             | Resolution                                                                                                       |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Hotspot Audit (`43/43`)           | `HS1-1..6`, `HS2-1..7`, `HS3-1..18`, `HS4-1..4`, `HS5-1..8`                                                             | **Phase 1** (`A1`, `A3`, `A4`, `B1`, `B2`, `B3`, `B4`, `C1`, `C2`, `C3`)                                         |
| Static Data-Loss P1 (`4/4`)       | `VDL-1`, `VDL-20`, `VDL-21`, `VDL-35`                                                                                   | **Phase 1** (`A2`, `A3`, `B1`)                                                                                   |
| Static Data-Loss P2/P3 Core (`9`) | `VDL-2/3/4/12/13/23/26b/27/28`                                                                                          | **Phase 1** (`A2`, `A4`, `B1`, `B2`, `B4`)                                                                       |
| Static Data-Loss Residual (`45`)  | `VDL-5/42` (copy/import), `VDL-6..11/14..19/20b..25b/27b`, `VDL-22/24..26/29..34/36..41/43..52`                         | **Phase 2 Wave 5** (`E1`, `E2`, `E3`, `E4`) _(history-restore part of `VDL-5/42` already landed in `ce885a20f`)_ |
| Static Network (`27`)             | `NET1-4`, `NET2-1/4/12..15` (`7`); `NET2-2` (`ce885a20f`); `NET1-1..3/5..11`, `NET2-3/5..11/16` (`19`)                  | **Phase 1** (`D1-Core`, `D1-Tail`) + **Phase 2** (`F1`, `F3`, `G1`)                                              |
| Static Tokens (`26`)              | `TOK1-1/4/5/7/13`, `TOK2-4..7/9/10/12` (`12`); `TOK1-2/3/6/8..12/14`, `TOK2-1..3/8/11` (`14`)                           | **Phase 1** (`C1`, `C2`, `C4`, `D2`) + **Phase 2** (`F2`)                                                        |
| Static UI (`22`)                  | `UI1-5/6`, `UI2-10` (`3`); `UI1-1..4/7..11`, `UI2-1..9/11` (`19`)                                                       | **Phase 1** (`D2`) + **Phase 2** (`G1`, `G2`)                                                                    |
| Static Server (`29`)              | `SRV1-8`, `SRV1-4` partial, `SRV2-3` (`3`); `SRV1-1/2/3..7/9..15`, `SRV2-1/2/4..14` (`26`)                              | **Phase 1** (`D3`) + **Phase 2** (`E4`, `G1`, `H1`, `H2`)                                                        |
| Static Dead Code                  | Safe deletions (`DC1-5..9/12`, `DC2-1..3/5/8/9/11/14..16`); Test-only & Owner-decision (`DC1-1/2/10..15`, `DC2-5/6/10`) | **Phase 1** (`D4`) + **Phase 2** (`H3`); live guardrails preserved                                               |
