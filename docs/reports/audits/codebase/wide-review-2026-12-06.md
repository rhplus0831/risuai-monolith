# Wide review — 2026-12-06

What was reviewed: the 303 commits landed on `dev` between Wide Review Round 2 (`12fa51c65`, 2026-12-01) and `0aa7546a9`
(2026-12-06, covering Auxiliary Secrets Write-Only, Structured Memory Log and Quality/Latency, Transform Cache Stability
and Compression, Runtime Seam Phases 1 and 2, Per-Device Plugin Off, Stages 3–5C, and Stage 6 Playwright E2E expansion),
by eight non-overlapping read-only reviewer sessions split across single-layer invariant/boundary sweeps and cross-layer
server↔client seams. Findings were mediated by the orchestrator against source, accepted defects were fixed across four
parallel worktrees, V6-verified regression tests were added across two dedicated test-writer worktrees, and a final
read-only verification pass checked the integrated diff and resolved two P2 regressions before merge completion.

## Method

1. **Eight non-overlapping read-only tracks**, mirroring Round 2:
   - **Batch 1 — Single-layer sweeps (`gpt-6.2-sol`, `xhigh`, read-only):**
     1. **Server route boundaries (`wr3-routes`):** auth/JWT, input validation, size/concurrency/disk/CPU bounds,
        rate-limiter buckets, `no-store`, shutdown admission, and abort cleanup across routes touched in `12fa51c65..0aa7546a9`.
     2. **Client identity across `await`s (`wr3-inv-awaits`):** stale chat/character/preset/plugin/selection identity across
        dialogs, async fetches, unmount invalidation, navigation anchors, and rollbacks.
     3. **Rendering sinks, secret redaction, and boundaries (`wr3-inv-sinks`):** `{@html}`/CSS/DOM sinks, write-only
        auxiliary secret redaction across logs/exports/errors/responses, SSRF guards, and plugin/Lua/CBS permissions.
     4. **Formats, normalization, and parity (`wr3-inv-formats`):** persisted fields, normalization parity,
        `CHAT_SUMMARY_FORMAT = 4`, `ItemFolder` collections, `characterFavorites`, `firstMessageDisabled`, `sendKeyDesktop`/`sendKeyMobile`,
        `duplicateCharacter` ID remapping, split-chat import, upstream export parity, and `risuai.d.ts`.
   - **Batch 2 — Cross-layer server↔client seams (`gpt-6-astra`, `xhigh`, read-only):** 5. **Runtime Seam (`wr3-seam-runtime`):** window reads, detached windows, full hydration vs window end, transform
     cache stability, `readAsset` 304 caching, inlay claim leases, and OOC lazy log reconciliation. 6. **Structured Memory Seam (`wr3-seam-memory`):** Log, health check thresholds, held-only pending patches, thread
     rename rollback, chapters, compaction, `message.saying`, trash/purge, and HTML export notices. 7. **Catalog & Stage 5B/5C Seam (`wr3-seam-catalog`):** `P7` folders, `A17` favorites/sort/duplicate, `A5` Recent
     Chats (`lastMessageHeads`), `P8` lorebook bulk edit, `P10`/`P11` greeting/send keys, and message navigation. 8. **Ops, Plugins, Auxiliary Secrets & E2E Seam (`wr3-seam-ops-plugins`):** `/health`, reload notices, data-health
     scan/repair, atomic plugin uninstall, Per-Device Plugin Off, write-only credentials, read baselines, and Stage 6 E2E.
2. Every reviewer checked [found-issues.md](../../../backlog/found-issues.md) and
   [known-issues.md](../../../backlog/known-issues.md) first to avoid re-filing tracked items, and Batch 2 received
   Batch 1's finding list to avoid duplicates.
3. **Mediation:** Of 47 reported findings (0 P1, 36 P2, 11 P3), the orchestrator accepted and fixed 34, deferred 10 to
   `found-issues.md`, and rejected 3.
4. **Implementation, V6 tests, and post-fix verification:** Four disjoint worktrees (`wr3-fix-server`, `wr3-fix-formats`,
   `wr3-fix-ui-plugins` on `gpt-6.2-sol`; `wr3-fix-runtime` on `gpt-6-astra`) implemented the 34 accepted fixes without
   adding tests (with `PagesTab.svelte` adjusted so `merge`/`split`/`import` preserve the existing cross-chat pending-action
   contract while enforcing `baseRevision` and same-chat unmount cancellation). Two dedicated test-writer sessions
   (`wr3-tests-server`, `wr3-tests-client`, `gpt-6.2-sol`, `test_management: true`) added 60 V6-verified regression cases
   across 29 existing test files (every new case failed against `0aa7546a9` before passing on the fix branch). A read-only
   post-fix audit (`wr3-post-review`, `gpt-6-astra`) caught two P2 regressions introduced during fixing (`S3` short-credential
   redaction filtered out of `proxy.ts` error/header redactor; `W1` `pluginsStarted(name)` releasing before sibling restarted
   guests settled). Both regressions were fixed and covered by 2 additional regression checks, after which Turn 2 of
   `wr3-post-review` returned `PASS` with zero findings.

## Result

| Track                               | Model               |    P1 |     P2 |     P3 | Accepted & fixed | Rejected / deferred                                      |
| ----------------------------------- | ------------------- | ----: | -----: | -----: | ---------------: | -------------------------------------------------------- |
| `wr3-routes` (Server routes)        | `gpt-6.2-sol`       |     0 |     13 |      3 |                7 | R4, R15 rejected; R5, R6, R8, R9, R10, R12, R16 deferred |
| `wr3-inv-awaits` (Client awaits)    | `gpt-6.2-sol`       |     0 |      7 |      4 |               10 | W4 deferred                                              |
| `wr3-inv-sinks` (Sinks & secrets)   | `gpt-6.2-sol`       |     0 |      5 |      0 |                4 | S5 rejected                                              |
| `wr3-inv-formats` (Formats/parity)  | `gpt-6.2-sol`       |     0 |      5 |      3 |                7 | F5 deferred                                              |
| `wr3-seam-runtime` (Runtime seam)   | `gpt-6-astra`       |     0 |      4 |      0 |                4 | —                                                        |
| `wr3-seam-memory` (Memory seam)     | `gpt-6-astra`       |     0 |      1 |      1 |                1 | M2 deferred                                              |
| `wr3-seam-catalog` (Catalog seam)   | `gpt-6-astra`       |     0 |      1 |      0 |                1 | —                                                        |
| `wr3-seam-ops-plugins` (Ops/Plugin) | `gpt-6-astra`       |     0 |      0 |      0 |                0 | —                                                        |
| **Total**                           | **4 Sol + 4 Astra** | **0** | **36** | **11** |           **34** | **3 rejected, 10 deferred**                              |

### Accepted and fixed (34 findings across 37 files)

- **Server routes & shutdown (`R1`, `R2`, `R3`, `R7`, `R11`, `R13`, `R14`, `S3`, `S4`, `M1`):** reject empty-string
  SHA-256 `RISU_PASSWORD_SHA256` seeds in `listenConfig.ts` matching `auth.ts`; bound auxiliary proxy upstream inspections
  to 16 MiB and cancel stalled uploads on deadline/abort, retain all-length credential redaction for upstream errors and
  debug headers alongside exact short-echo checks on JSON/text responses, and sniff binary media signatures before unchecked
  streaming (`proxy.ts`, `auxOps.ts`); serialize `/api/storage/health/repair` before snapshotting and propagate request
  cancellation (`data/dataHealth.ts`, `routes/dataHealth.ts`, `snapshots.ts`); refuse `/api/transform`, `/api/write`, and
  credentialed `/proxy` calls with `503 Retry-After: 5` on shutdown (`app.ts`, `transform.ts`, `storage.ts`); hold OOC
  per-chat admission through SSE stream completion under a process-wide cap (`ooc.ts`); enforce a 128 KiB PUT cap and
  `no-store` across all credential refusals (`llmSecrets.ts`); classify trashed patch targets from metadata alone in
  `structuredMemory.ts`.
- **Formats, CBS, exports & character operations (`S1`, `F1`, `F2`, `F3`, `F4`, `F6`, `F7`, `F8`, `W8`):** scrub `header::*`
  lines from `customModels[].params` on key-free export and strip/report `sendKeyDesktop`/`sendKeyMobile` in
  `exportDatabase.ts`; repair legacy non-boolean `firstMessageDisabled` during split-chat import and snapshot recovery
  (`importCharacters.ts`, `server/src/data/chatStore.ts`); remap self `Message.saying` and strip `generationInfo.memory`
  receipts (messages and candidates) in `duplicateCharacter`, and clear character selection in `removeChar` only when
  deleting the active character (`characters.ts`, `chatMemoryInherit.svelte.ts`); honor `firstMessageDisabled` in
  `previouscharchat`/`previoususerchat`/`history` CBS (`shared/cbs/registry.ts`); avoid splitting UTF-16 surrogate pairs in
  `formatChatMessagePreview` (`shared/chats.ts`); expose optional `lastMessagePreview` in `risuai.d.ts` `getDatabase`
  summaries declarations.
- **UI, plugins & stored translation (`W1`, `W3`, `W6`, `S2`, `W7`, `W11`, `C1`):** track per-tab startup across all
  restarted guests during reactivation and "Load until reload" (`devicePlugins.ts`, `plugins.svelte.ts`); avoid duplicate
  post-uninstall storage deletion after atomic server removal (`PluginSettings.svelte`); validate captured plugin update
  baselines before replacing installed entries (`plugins.svelte.ts`); enforce `auxRequestRefusal()` on stored-message
  translation before start and in `beforeDispatch` (`storedTranslation.svelte.ts`); bind `mergePage`/`splitPage` to
  captured `baseRevision` and cancel same-chat unmounted `PagesTab` operations (`PagesTab.svelte`); add explicit empty-folder
  and empty-root drop targets in `botpreset.svelte`.
- **Client runtime, OOC, inlays & window hydration (`W2`, `W5`, `W9`, `W10`, `RT1`, `RT2`, `RT3`, `RT4`):** snapshot
  composer text and attachments before awaiting `ensureFullChatLoaded` in Send/Continue and preserve newer edits in
  `composerDrafts.svelte.ts` / `DefaultChatScreen.svelte`; synchronize display/navigation generation across `pageHistory`
  and `runMessageJump`, and clear `windowEnd` when a disappeared historical anchor is hydrated (`DefaultChatScreen.svelte`);
  discard stale `Suggestion.svelte` responses when transcript history moved on; bound inlay `getMeta` renewals and run
  independent renewals with bounded concurrency (`inlays.ts`); reconcile recovered OOC partial text once `oocLog` hydrates
  with a stored answer (`oocSession.svelte.ts`, `OocPanel.svelte`); preserve active `serverGenerations` streamed text across
  equal-revision `loadChatWindow` replacements and advance `recordChatInstall` on newer window revisions (`chatStore.svelte.ts`).

### Rejected or deferred (3 rejected, 10 deferred)

- **R4 (rejected — out of threat model):** single-owner JWT holders stalling their own uploads below the byte cap is not an
  untrusted multi-tenant boundary.
- **R15 (rejected — contrived edge case / bounded work):** the shared cold-thumbnail flight bounds generation work; holding
  an open file descriptor only across a disconnected wait does not justify re-architecting descriptor handoff.
- **S5 (rejected — disproportionate cost):** intercepting HTTP redirects and nested CSS `@import` chains requires a full
  recursive server-side stylesheet proxy rather than client URL approval.
- **Deferred to [found-issues.md](../../../backlog/found-issues.md) (10):** `R5` (transform digest probe aggregate
  response budget), `R6` (data-health scan worker offload), `R8` (chat-history transfer concurrency/deadline), `R9`
  (backup export reservation/abort), `R10` (`/api/write` staging space/budget), `R12` (Structured Memory `/coverage`
  retained writer runs & by-ID byte budget), `R16` (plugin uninstall response size), `W4` (Abandon rebuild runId check),
  `F5` (TypeScript plugins in upstream-compatible backups), and `M2` (Timeline UI access to retained chapters with only
  retracted members).

## Verification

- **Regression tests:** +60 V6-verified regression cases added across 29 existing test files (all verified failing against
  `0aa7546a9` before passing on the integrated fixes), plus 2 post-fix verification cases for `S3` (`proxy.test.ts`) and
  `W1` (`pluginDeferredReload.test.ts`).
- **Playwright E2E:** `pnpm --silent test:agent --e2e e2e/auxiliarySecrets.spec.ts e2e/structuredMemoryUi.spec.ts e2e/oocSession.spec.ts e2e/transformAndWindowedSeam.spec.ts e2e/stage5Features.spec.ts`
  passed **19/19** (7.0m).
- **Whole-suite gate:** `pnpm format:changed` (69 files), `pnpm check --force` (4/4 programs in 43.6 s, 0 errors/warnings),
  `pnpm check:docs` (`OK, 5 near the budget, tree 1300777 bytes`), `pnpm check:tests` (`OK: 870 test files`), and
  `pnpm --silent test:agent` (**15,300 passed, 69 skipped across 837 files**) all passed on the integrated tree.
