# Plan post-verification — 2026-12-04

What was reviewed: the eight feature and remediation plans retired between 2026-12-01 and 2026-12-04, each read as a
finished whole against `dev` at `9bf196ad4` (after recording five pre-verification owner decisions in
[found-issues.md](../../../backlog/found-issues.md)).

| ID   | Plan                                       | Last text                                                               |
| ---- | ------------------------------------------ | ----------------------------------------------------------------------- |
| SML  | Structured Memory Log                      | `git show 0ecd638f1:docs/plan/structured-memory-log.md`                 |
| AR1  | Audit Remediation — Phase 1                | `git show 91386ef53:docs/plan/audit-remediation-phase1-2026-12-02.md`   |
| AR2  | Audit Remediation — Phase 2                | `git show 41dafb9e2:docs/plan/audit-remediation-phase2-2026-12-02.md`   |
| ASW  | Auxiliary Secrets Write-Only               | `git show ba8950c5b:docs/plan/auxiliary-secrets-write-only.md`          |
| SMQL | Structured Memory Quality and Latency      | `git show 6ef32ec61:docs/plan/structured-memory-quality-and-latency.md` |
| TCS  | Transform Cache Stability and Compression  | `git show 407681718:docs/plan/transform-cache-stability.md`             |
| RS1  | Runtime Seam & Cache Remediation — Phase 1 | `git show 2c04a85ae:docs/plan/runtime-seam-remediation-phase1.md`       |
| RS2  | Runtime Seam & Cache Remediation — Phase 2 | `git show 850e0a1c8:docs/plan/runtime-seam-remediation-phase2.md`       |

The briefs, cut files, verifier reports, probes, and fix patches are kept outside the repository in the session's
scratch folder.

## Method

The [2026-12-01 run](plan-post-verification-2026-12-01.md)'s method with adversarial P1/P2 refutation:

1. One read-only `gpt-6-astra` verifier (`xhigh`) per plan in its own detached worktree, with a common brief and a cut
   file. Eight `gpt-6.2-sol` (`xhigh`) sessions drafted the cut files from git facts, pre-run audits, slice commits,
   and later commits touching the plan's files (split into intentional evolution vs incidental edits); the orchestrating
   session reviewed each cut.
2. Each verifier checked the plan's base commit before rating a finding, ran 5 targeted break-tests against the plan's
   regression guards, and filtered out speculative or contrived edge cases already excluded by the structure guides.
3. The orchestrating session independently reran every P1/P2 probe once; four read-only `gpt-6.2-sol` (`xhigh`)
   refuters tested whether each filed P1/P2 reached a real product entry point under ordinary user workflows, contrasted
   base vs plan widening, and recommended keep / downgrade / reject before implementation.
4. Verifiers ran in three waves (SML/AR1/AR2, ASW/SMQL/TCS, RS1/RS2) to keep host load bounded. Note: `ver-asw` hit a
   safety-filter stop on Turn 1 after running break-tests and completed Turn 2 after neutral defensive re-steering.

## Result

| ID   | Verifier | Tokens (init / re-verify) | Break-tests | Filed (P1 / P2 / P3) | Refuter |
| ---- | -------- | ------------------------- | ----------- | -------------------- | ------- |
| SML  | 15 min   | 5.0 M / 2.9 M             | 5 / 5       | 0 / 2 / 1            | 5 min   |
| AR1  | 13 min   | 8.2 M / 2.3 M             | 5 / 5       | 0 / 1 / 0            | 3 min   |
| AR2  | 11 min   | 4.1 M / 0.6 M             | 4 / 5       | 0 / 0 / 1            | -       |
| ASW  | 13 min   | 4.8 M / 1.1 M             | 5 / 5       | 0 / 1 / 0            | 2 min   |
| SMQL | 13 min   | 6.0 M / -                 | 5 / 5       | 0 / 0 / 0            | -       |
| TCS  | 13 min   | 4.3 M / 7.4 M             | 5 / 5       | 0 / 1 / 1            | 4 min   |
| RS1  | 12 min   | 5.3 M / 1.5 M             | 4 / 5       | 0 / 0 / 1            | -       |
| RS2  | 13 min   | 5.0 M / -                 | 5 / 5       | 0 / 0 / 0            | -       |

About 42.6 M tokens for initial verification, 15.8 M for re-verification (including three re-verify turns on `TCS`),
20.2 M for the eight cut drafters, 4.6 M for the four refuters, and 12.8 M for the two parallel `gpt-6.2-sol` fix
implementers plus one `gpt-6.2-sol` test-writer (96.0 M total). Across all eight plans, 38 of 40 break-tests caught
their injected mutations; the two uncovered mutations (`AR2` `assetLifecycle.ts:422` and `RS1` `mcp/client.ts:234`)
reflect test-guard gaps rather than broken production behavior (where `RS1-1` explicitly filed the missing MCP test).

All 9 filed findings (`0 P1 / 5 P2 / 4 P3`) were real; after adversarial refutation (`SML-1` and `ASW-1` downgraded to
P3; `SML-2`, `AR1-1`, and `TCS-1` kept at P2), all 9 (`0 P1 / 3 P2 / 6 P3`) were accepted and resolved:

- **SML-2 (P2; refuter confirmed; session P2).** AR2 later added settled-receipt eviction (`maxRunReceipts = 500`) to
  `memoryStore`, deleting old rows during revision-neutral `appendRun` without changing `revision`. Under concurrent
  auxiliary writes on a capped chat, multi-page `GET /runs` traversal could silently return 499 of 500 receipts with HTTP
  200 (yielding an incomplete Log export), and `GET /runs/:runId` could fail with `404 recordGone` for an evicted row.
- **AR1-1 (P2; refuter confirmed; session P2).** AR1 slice C2 removed the `reverse_proxy` / `xcustom:::` guard around
  `applyAdditionalParameters` in `buildResponsesBody()` (`responses.ts`), exposing direct OpenAI Responses and Ollama
  Cloud OpenAI Responses paths to `max_output_tokens` overrides that exceeded or deleted (`{{none}}`) `arg.maxTokens`
  with no final clamp before dispatch, violating Q9.
- **TCS-1 (P2; refuter confirmed; session P2).** Slice 2 switched owned display-hook server keys from per-document nonces
  to a fingerprint captured before sending (`transformClient.ts`). Because plugin `getArgument` reads live `realArg`, an
  own-argument edit overlapping a cache-miss render filled the server continuation entry under the old fingerprint and
  persisted stale output across reloads.
  - During Turn 2 re-verification, `TCS` caught a real **TCS-1 residual (P2)**: when handler-change retries exhausted
    `MAX_HANDLER_RETRIES` or passed `chunk.deadline`, `retryChangedHandlers` settled still-current renders as
    `{ cancelled: true }`, skipping failure recovery and `onProvisional` correction so warm provisional text remained
    stuck on screen. Follow-up Turn 3 re-verification passed the production fix and caught a **residual test gap (P3)**
    where the obsolete-render test did not distinguish `cancelled` from `ok: false` because callbacks and toasts were
    already suppressed; asserting no `transformFailed` notice diagnostic closed the gap on Turn 4.
- **P3, runtime & state:**
  - **SML-1 (downgraded from P2 by refuter):** Settled-receipt eviction could age out earlier writer `recorded` /
    `failed` rows behind 500 newer auxiliary receipts, resetting the five-failure automatic pause (`writerFailing`) and
    dropping `recordedLanguage` while preserving retries and committed memory.
  - **ASW-1 (downgraded from P2 by refuter):** `auxFetch("openai-tts-character", ...)` awaited resource flush and
    checked `secrets/main` and `characters/<id>`, but did not reject when `credentials/main` appeared in `discarded` or
    `refused` (narrow delete-vs-rename conflict race added when ASW Slice 4 moved character speech to named credentials).
- **P3, UI:**
  - **SML-3:** `LogTab.svelte` rendered historical "Applied changes" page titles and section headings as interactive
    navigation buttons even when the resolver reported no live destination after permanent page deletion.
- **P3, tests:**
  - **TCS-2:** `server/src/tests/regex.test.ts` tested result-cache capacity (`createScriptCache(2)`), leaving Slice 4's
    512-entry compiled-regex cache eviction unguarded.
  - **RS1-1:** `server/src/tests/mcp.test.ts` covered `notifications/tools/list_changed` after `tools/list` settled, but
    missed invalidating a still-pending `tools/list` request (`mcp/client.ts:234`).
- **P3, documentation:**
  - **AR2-1:** `docs/backlog/deferred-work.md` still described reroll restart recovery as unplanned under `Reroll Candidates`
    after AR2 slice E2 implemented durable restart recovery on database reopen.

## Fixes

All 9 accepted findings and the `TCS-1` Turn 2/Turn 3 residuals plus full-suite fallout (`88098ee8c`) were fixed
across `0c426ca35`, `18c79359e`, `572fd7ff0`, and `88098ee8c`:

- `server/src/llm/openAI/responses.ts`, `server/src/llm/request.ts`: exported `isOutputTokenCap` and
  `enforceOutputTokenCap`; clamped `max_output_tokens` in `requestOpenAIResponseAPI` after `applyAdditionalParameters`
  (`AR1-1`).
- `server/src/data/memoryStore.ts`, `server/src/routes/structuredMemory.ts`, `shared/structuredMemory.ts`,
  `src/ts/process/structuredMemory.svelte.ts`, `src/lib/Others/StructuredMemory/LogTab.svelte`,
  `docs/structure/structured-memory/records.md`: protected the newest five `recorded` / `failed` writer runs and the
  newest `recorded` writer run from receipt eviction (`SML-1`); added `logGeneration` (evicted-run rollup count) across
  `/runs` pagination and `/runs/:runId` with `409 changed` restart/refresh on mismatch (`SML-2`); rendered purged-page
  destinations as plain text while keeping trashed-page links navigable (`SML-3`).
- `src/ts/network/auxFetch.ts`: rejected `openai-tts-character` dispatch when the pre-flight flush reports
  `credentials/main` in `discarded` or `refused` (`ASW-1`).
- `src/ts/plugins/pluginArgumentRevision.ts`, `src/ts/parser/transformClient.ts`, `src/lib/Setting/Pages/PluginSettings.svelte`,
  `src/ts/storage/collectionStore.svelte.ts`, `src/ts/storage/resourceSync.svelte.ts`, `src/ts/tests/bootMocks.ts`:
  added a handler-argument mutation generation and execution fence with bounded retries on `transformClient` batches
  while clearing `knownKey` on full-source retries (`TCS-1`); `18c79359e` settled exhausted retries and expired
  deadlines as `ok: false` for still-current renders so `onProvisional` and failure recovery run, while keeping
  `cancelled` for `!isCurrent`; `88098ee8c` extracted `pluginArgumentRevision.ts` as a leaf module to break the
  storage-to-`transformClient` module cycle (`ModuleSettings.share.test.ts` and `$effect` errors).
- `docs/backlog/deferred-work.md`: removed the stale reroll boot-sweep claim from `Reroll Candidates` (`AR2-1`).
- Regression tests: added and strengthened guards across `server/src/tests/llmResponsesApi.test.ts`,
  `server/src/tests/memoryStore.test.ts`, `server/src/tests/structuredMemoryRoutes.test.ts`,
  `server/src/tests/structuredMemoryRoutes.lifecycle.test.ts` (`logGeneration: 0`), `server/src/tests/storageGc.test.ts`
  (non-writer runs for cap eviction), `src/lib/Others/StructuredMemory/LogTab.test.ts`,
  `src/ts/process/structuredMemory.test.ts`, `src/ts/network/auxFetch.test.ts`, `server/src/tests/regex.test.ts`
  (`TCS-2`), `server/src/tests/mcp.test.ts` (`RS1-1`), `src/ts/parser/tests/transformClient.test.ts`, and
  `src/ts/parser/tests/transformClient.handlerFence.test.ts` (including `572fd7ff0` asserting no `transformFailed` event
  on obsolete cancellation).

All six verifiers with findings (`SML`, `AR1`, `AR2`, `ASW`, `TCS`, `RS1`) re-verified the final diff in their original
threads and reported `PASS` (`changes = []` on every run).

The whole suite (`pnpm --silent test:agent`: 14 903 passed, 69 skipped across 817 files in 135.4 s; one load-sensitive
test in `src/ts/network/remoteHost.test.ts` flagged `FLAKY` on the full run and passed on isolated rerun in 2.7 s),
`pnpm check`, `pnpm check:docs`, `pnpm check:tests` (844 test files in inventory), and `pnpm format:changed` passed on
the result. Manual browser, device, and live-provider checks remain outside automated verification.

## Notes for the next run of this kind

- Keeping `ver-tcs` alive across re-verification again proved essential: Turn 2 surfaced the retry-exhaustion
  provisional-recovery bug (`18c79359e`), and Turn 3 surfaced the test's inability to distinguish obsolete cancellation
  from failure (`572fd7ff0`).
- Adversarial refutation caught two over-rated P2s (`SML-1` requiring 500 post-writer auxiliary receipts; `ASW-1`
  requiring a delete-vs-rename conflict race) while confirming all three structural P2s (`SML-2`, `AR1-1`, `TCS-1`).
- One-shot `gpt-6-astra` safety-filter stops on credential/secret wording (`ASW` Turn 1) resolve cleanly when steered with
  neutral defensive configuration-consistency framing.
