# Wide review — 2026-12-01

What was reviewed: the 809 commits landed on `dev` between the first wide review (`880090b0f`, 2026-11-14) and
`12fa51c65` (2026-12-01, covering 27 retired plans), by eight read-only reviewer sessions split across single-layer
invariant/boundary sweeps and cross-layer server↔client seams. Findings were mediated by the orchestrator, accepted
defects were fixed in four parallel worktrees, and every fix received a V6-verified regression test.

## Method

1. **Eight non-overlapping read-only tracks**, following the Round 1 finding that invariant sweeps and route-boundary
   reviews yield the most defects per cut while seam reviews earn their cost across _boundaries between plans_:
   - **Batch 1 — Single-layer sweeps (`gpt-6.2-sol`, `xhigh`, read-only):**
     1. **Server route boundaries (`wr-routes`):** auth, validation, size/concurrency/disk/CPU bounds, and abort cleanup
        across all server routes added or modified in `880090b0f..12fa51c65`.
     2. **Client identity across `await`s (`wr-inv-awaits`):** stale chat/preset/selection/row identity across dialogs,
        pickers, and async fetches in client code changed since `880090b0f`.
     3. **Rendering sinks, secret redaction, and script permissions (`wr-inv-sinks`):** `{@html}`/CSS/DOM sinks,
        credential redaction across logs/exports/backups, and plugin/Lua/CBS permission boundaries.
     4. **Formats, normalization, and round-trips (`wr-inv-formats`):** persisted fields, normalization parity, and
        card/module/chat/upstream backup round-trips across recently added features.
   - **Batch 2 — Cross-layer server↔client seams (`gpt-6-astra`, `xhigh`, read-only):** 5. **Chat Trash seam (`wr-seam-trash`):** Chat Trash × storage, memory, history, checkpoints, jobs, OOC, plugins,
     and multi-tab sync. 6. **Sync/History/Checkpoints/Backups seam (`wr-seam-sync`):** Bounded Resource Writes/Client Waits, Chat History,
     Checkpoints, Asset Lifecycle, Upstream Intake, and client recovery drafts. 7. **Jobs/Remote/Plugins/Hooks seam (`wr-seam-jobs`):** Generation Jobs, Remote/Headless Host, Plugin Chat
     Instances, Completion Notifications, Input Hooks, Lore Popup, Request Interception, and Response Checks. 8. **Structured Memory & OOC seam (`wr-seam-memory`):** Writer Cost deferred batching/flush/rebuild, Chapters,
     Thread Reminders, Story Dates, Greeting Source, and OOC sessions.
2. Every reviewer checked [found-issues.md](../../../backlog/found-issues.md) first to avoid re-filing the 13 open
   entries, and Batch 2 tracks received Batch 1's finding list to avoid duplicates.
3. **Mediation:** The orchestrator verified contested findings against source, rejected contrived edge cases and
   threat-model mismatches, deferred plan-sized or owner-decision items to `found-issues.md`, and accepted the rest.
4. **Implementation and V6 tests:** Four disjoint worktrees (`wr-fix-routes`, `wr-fix-secfmt`, `wr-fix-awaits` on
   `gpt-6.2-sol`; `wr-fix-seams` on `gpt-6-astra`) implemented the 26 accepted fixes without writing tests. One sibling
   defect noted by `wr-fix-awaits` (`HeldTab.svelte` and `ThreadsTab.svelte` sharing the panel-owned contents sequence)
   was folded in directly. Two separate test-writer sessions (`gpt-6.2-sol`, `test_management: true`) added 51
   regression tests (52 originally; 1 speculative `backups.ts` sibling test was dropped when `backups.test.ts` showed
   native backup import pins its post-spool preflight headroom) and verified every kept test failed against `12fa51c65`
   (V6) before running the full suite on the integrated tree.

## Result

| Track                               | Model               |    P1 |     P2 |    P3 |    Accepted & fixed | Rejected / deferred              |
| ----------------------------------- | ------------------- | ----: | -----: | ----: | ------------------: | -------------------------------- |
| `wr-routes` (Server routes)         | `gpt-6.2-sol`       |     1 |      7 |     1 |                   7 | R1 rejected; R2 deferred         |
| `wr-inv-awaits` (Client awaits)     | `gpt-6.2-sol`       |     3 |      3 |     1 | 6 (+2 sibling tabs) | W6 rejected                      |
| `wr-inv-sinks` (Sinks & secrets)    | `gpt-6.2-sol`       |     2 |      2 |     0 |                   4 | — (HTML/CSS & permissions clean) |
| `wr-inv-formats` (Formats & parity) | `gpt-6.2-sol`       |     1 |      4 |     2 |                   6 | F3 deferred (owner decision)     |
| `wr-seam-trash` (Chat Trash seam)   | `gpt-6-astra`       |     0 |      1 |     0 |                   1 | —                                |
| `wr-seam-sync` (Sync/History seam)  | `gpt-6-astra`       |     0 |      0 |     1 |                   1 | —                                |
| `wr-seam-jobs` (Jobs/Remote seam)   | `gpt-6-astra`       |     0 |      1 |     0 |                   1 | —                                |
| `wr-seam-memory` (Memory/OOC seam)  | `gpt-6-astra`       |     0 |      0 |     0 |                   0 | — (all seams clean)              |
| **Total**                           | **4 Sol + 4 Astra** | **7** | **18** | **5** | **26 (+1 sibling)** | **2 rejected, 2 deferred**       |

### Accepted and fixed (26 findings + 1 sibling fix)

- **Server route boundaries (R3–R9):** single in-flight export slot (`409` on overlap) in `chatHistory.ts`; pre-spool
  and periodic 4 MiB free-space checks in `spool.ts` for unknown-length chat-history imports, post-validation
  install-space check, and `ENOSPC` → `507`; shared 8-slot in-flight cap (`429`) across `/api/tokens/count` and
  `/api/tokens/encode`; `405` on `HEAD` and `400` on malformed explicit `contractVersion` before pickup in
  `remoteCommands.ts`; `c.req.raw.signal` propagation into scene-budget token counting in `structuredMemory.ts`; `400`
  ID validation on `requestHistory.ts` filters.
- **Credential redaction (S1–S4):** omit `header::*` rows from `additionalParams` in bug-report settings snapshots
  (`snapshots.svelte.ts`) and keys-off RisuAI-compatible backups (`exportDatabase.ts`); shared credential-aware URL
  query/userinfo redaction (`shared/logRedaction.ts`) applied across `redact.ts`, support shares, Tab Request Logs
  (`globalApi.svelte.ts`), bug-report snapshots, and keys-off backups; `logFetch: false` on MCP OAuth helper exchange;
  `mcp-session-id` header redaction and event-name-only logging on legacy MCP SSE endpoint announcements (`mcplib.ts`).
- **Formats & upstream export parity (F1, F2, F4–F7):** report omitted trashed chats and customized Structured Memory
  presets under `Left out` in `exportDatabase.ts` / `upstreamExportReport.ts` (`en.ts`, `ko.ts`); strip `memoMarkdown`
  from upstream export; emit `use_regex` in V2 card lorebook exports (`characterCards.ts`); consume `moduleNoneImage`
  on CharX-to-module import so iconless modules remain eligible for RisuM Legacy export (`modules.ts`); resolve active
  `chat.fmIndex` greeting via `greetingText` in TXT and HTML Embed chat exports (`characters.ts`).
- **Client identity across `await`s (W1–W5, W7 + `HeldTab`/`ThreadsTab` sibling):** capture preset ID across
  confirmation + `loadDefaults()` in `StructuredMemoryPrompts.svelte` / `MemorySettings.svelte`; recheck live chat &
  message and merge single bookmark/name after `alertInput` in `Chat.svelte`; token-guard combined preview/bytes writes
  and Delete/reset cancellation across NovelAI 4.5 and WaveSpeed reference uploads in `ImageGenerationSettings.svelte`;
  unmount invalidation and panel-owned contents sequence across `StructuredMemoryPanel.svelte`, `PagesTab.svelte`,
  `HeldTab.svelte`, and `ThreadsTab.svelte`; capture expansion object and busy-flag cleanup across translation awaits in
  `modal-summary-item.svelte`; chat-ownership check before invalidating composer translation after `/speak` in
  `DefaultChatScreen.svelte`.
- **Cross-layer seams (T1, J1, Y1):** subscribe `oocSession.svelte.ts` to `onChatTrashed` and chat removal to abort
  active standalone OOC flights synchronously; share Remote Host completion-hold policy (`completionHoldMs` + detached
  `waitForCompletionRelease`) with local/plugin `sendChat()` (`remoteHost.ts`, `index.svelte.ts`); classify server
  `409 { reason: "chatTrashed", revision }` as a definite refusal in `chatCheckpoints.svelte.ts`.

### Rejected or deferred (4 findings)

- **R1 (rejected — out of threat model):** issuing per-tab private relay credentials across tabs of the same single-owner
  JWT account requires a broad WS/HTTP/client protocol redesign without adding a security boundary over the shared JWT.
- **W6 (rejected — contrived edge case / high cost):** triggering browser Back while `MemoPanel`'s discard confirmation
  modal is open and cancelling it does not justify adding an external persistent memo-draft store outside `MemoPanel`.
- **R2 (deferred to `found-issues.md`):** adding a byte budget to `POST /api/chat-history/read` needs a paginated read
  protocol so users are not locked out of recovering large saved captures.
- **F3 (deferred to `found-issues.md` — owner decision):** `Format Group in Single` (`sendName`) still routes through
  hidden `groupTemplate`/`groupOtherBotRole` fields; changing its emitted role silently would break imported RisuAI
  presets that rely on it.
- **Outside-scope siblings left untouched:** `server/src/routes/proxy.ts:391` rethrows fetch/URL validation errors to
  `app.ts:789` where Node's error message can include a credential-bearing URL; `server/src/routes/backups.ts:509`
  keeps its existing post-spool preflight headroom contract pinned by `server/src/tests/backups.test.ts`.

## Verification

- **Tests:** +51 new regression tests (+1 extended) across 26 test files (all V6-verified against `12fa51c65`).
- **Whole-suite gate:** `pnpm format:changed` (plus `prettier --check` on new files), `pnpm check` (`tsc e2e`,
  `tsc server`, `svelte-check`), `pnpm check:docs`, `pnpm check:tests`, and bare `pnpm --silent test:agent` all
  passed on the integrated tree.
- **Codex quota:** 8 review sessions + 4 implementers + 2 test writers used +5 percentage points of weekly quota
  (32% → 37%).
