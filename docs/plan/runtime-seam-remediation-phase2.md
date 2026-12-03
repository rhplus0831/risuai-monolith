# Runtime Seam & Cache Remediation Plan — Phase 2 (2026-12-03)

Status: planned follow-up (not yet audited or started; scheduled after [Phase 1](runtime-seam-remediation-phase1.md) lands on `dev`). Closes the remaining **8 of 46** actionable items from [runtime-seam-audit-2026-12-03.md](../reports/audits/codebase/runtime-seam-audit-2026-12-03.md): the four `L`-sized architectural slices (`PERF-01`, `CS-05`, `CHAL-LLM-07`, `PROMOTE-3`/`F6`), the two-step `knownKey` upload elision protocol (`PROMOTE-2`), and the three `P3 · M` lifecycle/UI polish slices (`CS-07`, `CS-14`, `CS-19`).

Sources: [runtime-seam-audit-2026-12-03.md](../reports/audits/codebase/runtime-seam-audit-2026-12-03.md) (`d7c5c142a`), [deferred-work.md](../backlog/deferred-work.md), and the owning guides under `docs/structure/`. Together with [Phase 1](runtime-seam-remediation-phase1.md) (`38` items), this plan achieves **100% (46/46)** coverage of the verified audit portfolio.

## Goal

Deliver the larger cross-layer protocol, residency, coalescing, and rendering-cache designs cleanly once Phase 1's correctness fences and stable transform coordinates are in place:

- **True end-to-end bounded chat residency (`PERF-01`):** keep large chats windowed across ordinary sends (`544 KB` first-send full read eliminated), Automatic Suggestions (`417 KB` open-time full read eliminated), and off-window multi-tab feed updates.
- **Authoritative client CBS & status UI on windowed chats (`CS-05`, `CS-07`):** preserve whole-chat semantics for `chatindex`, `lastmessageid`, `previouschatlog`, and history macros without holding the entire transcript in RAM, and present truthful whole-chat vs window-scoped figures in OOC, `ContextMeter`, and `DevTool`.
- **Service-wide cold embedding coalescing (`CHAL-LLM-07`):** deduplicate concurrent cold embedding flights across foreground retrievals, contextual chunk groups, and background warming.
- **Zero redundant transform source uploads & instant warm chat switching (`PROMOTE-2`, `PROMOTE-3` / `F6`):** elide the `136 KB` `targets[].source` upload on warm `knownKey` hits and reuse finished sanitized row rendering across `A → B → A` switches (`232.5 ms` Long Task eliminated).
- **Clean attachment claim handoff & epoch-namespaced transform IDB (`CS-14`, `CS-19`):** release composer inlay claims upon durable send and isolate persisted `transformResults` by epoch across multi-tab restore races.

## Pre-Run Owner Decisions (Q1–Q5)

Defaults below apply unless the owner overrides them before scheduling Phase 2 with `plan-runner`:

| ID     | Target Slice                | Decision Needed                                                                                                                                             | Default Proposal                                                                                                                                                                                                                                                                              |
| ------ | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Q1** | `1 (P2-1)` (`PERF-01`)      | Server send admission currently relies on client `ensureChatLoaded` (`ensureFullChatLoaded`); Automatic Suggestions and Draft/BTW need the latest `K` rows. | Admit server jobs against `{ chatId, revision }` + required metadata while keeping full hydration only when client-side hooks/plugins explicitly read history; add a bounded tail-slice read for Suggestions/hooks and refresh an anchored `chatWindows` slice on off-window feed mismatches. |
| **Q2** | `4 (P2-4)` (`CS-05`)        | Client pre-pass CBS macros (`{{previouschatlog}}`, `{{lastmessageid}}`, history macros) cannot read unloaded rows from `held.message`.                      | Supply `windowStart` + `totalMessages` to the client CBS host for index/count macros (`chatindex`, `lastmessageid`), and keep history-body macros server-evaluated (or trigger on-demand targeted slice reads when invoked in client-only contexts).                                          |
| **Q3** | `2 (P2-2)` (`CHAL-LLM-07`)  | Sharing in-flight embedding requests across foreground sends and the background warmer requires a cancellation policy when one caller aborts.               | Reference-count waiters per `(spaceKey, kind, text/groupKey)` flight; abort the upstream provider fetch only when the last waiter aborts, while detaching cancelled individual waiters immediately.                                                                                           |
| **Q4** | `5 (P2-5)` (`PROMOTE-2`)    | Omitting `targets[].source` on `POST /api/transform` when `knownKey` is present adds a two-step miss fallback round-trip on genuine cache misses.           | Send source-elided probes (`{ messageId, knownKey }` without `source`) only for stored messages carrying a hydrated/confirmed `knownKey`; server answers `same`, cached `results`, or `needSource: string[]` so misses upload `source` only for missed IDs.                                   |
| **Q5** | `6 (P2-6)` (`PROMOTE-3`/F6) | Caching finished sanitized HTML + extracted style handles across chat switches trades bounded client RAM for eliminating the `232.5 ms` remount Long Task.  | Add a bounded finished-render LRU (e.g. 256 rows / 8 MiB, invalidated on transform text, Markdown options, `cssImportPolicyVersion`, asset controller generation, or translation state change).                                                                                               |

## Execution Schedule (Waves 4–6, Pairwise Disjoint Within Each Wave)

| Wave   | Parallel Slices                    | Dependencies                           | Finding Coverage (`8` items)                 |
| ------ | ---------------------------------- | -------------------------------------- | -------------------------------------------- |
| Wave 4 | `1 (P2-1)`, `2 (P2-2)`, `3 (P2-3)` | Phase 1 landed; Q1, Q3                 | `PERF-01`, `CHAL-LLM-07`, `CS-14`, `CS-19`   |
| Wave 5 | `4 (P2-4)`, `5 (P2-5)`             | `4` after `1` (Q2); `5` after `3` (Q4) | `CS-05`, `CS-07`, `PROMOTE-2`                |
| Wave 6 | `6 (P2-6)` → `7 (Close-out)`       | `6` after `4,5` (Q5); `7` after `1..6` | `PROMOTE-3` (`F6`), full 46/46 audit closure |

## Slices

### 1. P2-1 — Consumer-Scoped Bounded Chat Residency (`PERF-01`, High · L) (_hard_)

Wave 4. Depends on Phase 1 (`S4`, `S7`) and Q1.

- Files: `shared/resources.ts`, `server/src/data/chatStore.ts`, `src/ts/storage/chatStore.svelte.ts`, `src/ts/storage/resourceSync.svelte.ts`, `src/ts/process/serverCommands.ts`, `src/ts/process/inputHooks.ts`, `src/lib/ChatScreens/Suggestion.svelte`.
- Design:
  - Decouple ordinary server-job preflight (`serverCommands.ts`) from `ensureFullChatLoaded` when no client-side history-reading plugin/hook requires the full transcript, preserving pins, pending local writes, and revision fences.
  - Fetch bounded authoritative tail slices for `Suggestion.svelte` and `inputHooks.ts` (`history::K`) instead of hydrating all `M` messages.
  - On off-window `eventFeed` row/patch mismatches (`resourceSync.svelte.ts`), refresh a revision-consistent anchored `chatWindows` slice around the visible anchor rather than upgrading to a whole-chat read.
- Tests & V6: `chatStore` window residency tests, `serverCommands` bounded-send tests, `Suggestion.svelte.test.ts`, and two-tab off-window edit tests verifying zero whole-chat `chats` reads on a 500-message chat.
- Guides: [chat-store.md](../structure/chat-store.md), [resource-sync.md](../structure/resource-sync.md), [live-updates.md](../structure/live-updates.md), [chat-pipeline.md](../structure/chat-pipeline.md).

### 2. P2-2 — Service-Wide In-Flight Cold Embedding Coalescing (`CHAL-LLM-07`, High · L) (_hard_)

Wave 4. Depends on Phase 1 (`S9`) and Q3.

- Files: `server/src/prompt/embeddings.ts`, `server/src/prompt/memory/structured/retrieve.ts`, `server/src/prompt/memory/structured/writer.ts`, `server/src/prompt/memory/hypav2.ts`, `server/src/prompt/memory/hypav3.ts`, `server/src/prompt/memory/hanurai.ts`.
- Design:
  - Introduce a service-owned in-flight registry in `embeddings.ts` keyed by `(spaceKey, inputType, text)` for single/batch embeddings and `(spaceKey, groupDigest)` for ordered contextual groups, shared across all `EmbeddingProcessor` instances and the detached warmer.
  - Enforce epoch/generation fences and reference-counted `AbortSignal` propagation so cancelling one caller detaches only that waiter unless it is the last active waiter.
- Tests & V6: `server/src/tests/embeddings.test.ts` verifying 8 concurrent cold processors + warmer issue exactly 1 upstream provider call and cancel cleanly only when all waiters abort.
- Guides: [memory.md](../structure/memory.md), [read.md](../structure/structured-memory/read.md), [writer.md](../structure/structured-memory/writer.md).

### 3. P2-3 — Attachment Claim Ownership Handoff & Epoch-Isolated Transform Persistence (`CS-14`, `CS-19` P3 · M) (_medium_)

Wave 4. Depends on Phase 1.

- Files: `src/ts/process/files/inlays.ts`, `src/ts/process/composerDrafts.svelte.ts`, `src/ts/storage/draftJournal.ts`, `src/ts/parser/transformResults.ts`.
- Design:
  - Tie `createdClaims` in `inlays.ts` to active composer attachment / unsent draft ownership and release claims once the owning message or resource write commits durably (`CS-14`).
  - Namespace persisted IndexedDB records and metadata by `epoch` (with bounded multi-epoch LRU eviction) in `transformResults.ts` so a delayed pre-restore tab initializer cannot wipe a post-restore tab's mirror or permanently disable its persistence on fence conflict (`CS-19`).
- Tests & V6: `inlays.test.ts` (lease renewal stops after send + chat deletion) and `transformResults.test.ts` (two-instance cross-epoch `fake-indexeddb` race).
- Guides: [assets.md](../structure/assets.md), [cbs-rendering.md](../structure/cbs-rendering.md).

### 4. P2-4 — Client CBS Absolute-Coordinate Contract & Truthful Window Status UI (`CS-05` P2 · L; `CS-07` P3 · M) (_hard_)

Wave 5. Depends on 1 (`P2-1`) and Q2.

- Files: `shared/cbs/registry.ts`, `src/ts/parser/parser.svelte.ts`, `src/lib/ChatScreens/Chat.svelte`, `src/lib/ChatScreens/ContextMeter.svelte`, `src/ts/ooc/oocSession.svelte.ts`, `src/lib/Others/OocPanel.svelte`, `src/lib/SideBars/DevTool.svelte`, `src/ts/storage/chatStore.svelte.ts`.
- Design:
  - Separate absolute message coordinates (`windowStart + idx`) and authoritative `totalMessages` from local `held.message` array indexing in the client CBS host (`parser.svelte.ts` / `registry.ts`) so `chatindex`, `lastmessageid`, and `previouschatlog` preserve whole-chat semantics across paging (`CS-05`).
  - Update OOC anchor/subsequent-count helpers (`oocSession.svelte.ts`, `OocPanel.svelte`), `ContextMeter.svelte` latest-report selection, and `DevTool.svelte` token counts to use authoritative server metadata/counts or explicitly label window-scoped values instead of reporting unloaded anchors as missing (`CS-07`).
- Tests & V6: CBS parity tests before/after older-page loads (`parser` tests) and UI status tests on bounded 500-row chats (`OocPanel.test.ts`, `ContextMeter` tests).
- Guides: [cbs-rendering.md](../structure/cbs-rendering.md), [ooc-session.md](../structure/ooc-session.md), [chat-pipeline.md](../structure/chat-pipeline.md).

### 5. P2-5 — Two-Step `knownKey` Transform Source-Upload Elision (`PROMOTE-2`, Med · M) (_medium_)

Wave 5. Depends on 3 (`P2-3`) and Q4.

- Files: `shared/transform.ts`, `server/src/routes/transform.ts`, `server/src/prompt/transform.ts`, `src/ts/parser/transformClient.ts`.
- Design:
  - Allow `TransformTarget` for stored messages with a `knownKey` to omit `source` on the initial `POST /api/transform` probe; server verifies `messageId` + current stored message source digest + `knownKey` against `ReadGuard` / cache, answering `same` (or cached `results`) on hit and `needSource` IDs on miss so `transformClient.ts` uploads `source` only for missed targets.
- Tests & V6: `transform.test.ts`, `transformService.test.ts`, and `transformClient.test.ts` verifying ~0 source upload bytes on warm reopen hits, clean 1-retry fallback on server restart/eviction/edit, and generation-fence preservation.
- Guides: [server-generation.md](../structure/server-generation.md), [cbs-rendering.md](../structure/cbs-rendering.md).

### 6. P2-6 — Bounded Reusable Finished Row Rendering Across Remounts (`PROMOTE-3` / `F6`, High · L) (_hard_)

Wave 6. Depends on 4 (`P2-4`), 5 (`P2-5`), and Q5.

- Files: `src/lib/ChatScreens/ChatBody.svelte`, `src/lib/ChatScreens/Chat.svelte`, `src/lib/ChatScreens/Chats.svelte`, `src/lib/ChatScreens/ChatScreen.svelte`, `src/ts/parser/parser.svelte.ts`, `src/ts/parser/cssImportTrust.svelte.ts`.
- Design:
  - Introduce a bounded finished-render cache (capped by entry count and UTF-8 bytes) storing sanitized final HTML + extracted scoped-style descriptors keyed by `(confirmed/provisional text digest, markdown/render options, cssImportPolicyVersion, asset controller generation, translation display state)`.
  - Narrow `cssImportTrust` policy changes to re-prepare only rows that contained `@import` rules or styles rather than restarting plain-prose bodies.
- Tests & V6: `ChatBody.svelte.test.ts`, `ChatBody.styles.svelte.test.ts`, and `measureRenderWork.mjs` / timing verification confirming `A → B → A` on 100 warm rows skips `ParseMarkdown` and `DOMPurify` on unchanged rows.
- Guides: [cbs-rendering.md](../structure/cbs-rendering.md), [ui-theming.md](../structure/ui-theming.md).

### 7. Close-out — Full 46/46 Audit Closure & Archive (_small_)

Wave 6 final step. Depends on 1 to 6.

- Run full repository gates: `pnpm format:check`, `pnpm check`, `pnpm check:docs`, `pnpm check:tests`, bare `pnpm --silent test:agent`, `pnpm build`, and affected Playwright E2E specs.
- Remove closed entries from [deferred-work.md](../backlog/deferred-work.md) (`knownKey` upload elision line 338, `F6` mount/parse work line 144), update owning guides and `docs/structure/verified.json`, and retire this plan to [archived-plan/README.md](../archived-plan/README.md).

---

## Complete 100% Audit Traceability Matrix (`46 / 46`)

Every verified NEW finding (`43`) and promoted backlog item (`3`) in [runtime-seam-audit-2026-12-03.md](../reports/audits/codebase/runtime-seam-audit-2026-12-03.md) maps to exactly one slice:

| Domain & Group                             | Canonical IDs                                                                                      |  Count | Assigned Plan & Slice                                        |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- | -----: | ------------------------------------------------------------ |
| Safety & Security **P1** (`6/6`)           | `CS-01`, `CS-08`, `CS-09`, `CS-10`, `CS-15`, `CS-16`                                               |      6 | **Phase 1** (`S3`, `S2`, `S6`, `S1`)                         |
| Functional & Sync Seams **P2** (`10/10`)   | `CS-02..04`, `CS-06`, `CS-11..13`, `CS-17`, `CS-18`; `CS-05`                                       |     10 | **Phase 1** (`S7`, `S6`, `S2`, `S1`) + **Phase 2** (`P2-4`)  |
| Status & Lifecycle **P3** (`4/4`)          | `CS-20`; `CS-07`, `CS-14`, `CS-19`                                                                 |      4 | **Phase 1** (`S4`) + **Phase 2** (`P2-4`, `P2-3`)            |
| Client/Server Perf & SQLite **NEW** (`10`) | `PERF-02..10`; `PERF-01`                                                                           |     10 | **Phase 1** (`S4`, `S8`, `S10`, `S2`) + **Phase 2** (`P2-1`) |
| LLM Cache, Embeddings & Tokens (`13/13`)   | `CHAL-LLM-01..06`, `08..13`; `CHAL-LLM-07`                                                         |     13 | **Phase 1** (`S5`, `S9`, `S11`) + **Phase 2** (`P2-2`)       |
| Quantified Backlog Promotions (`3/3`)      | `PROMOTE-1` (`requestHistory` prune); `PROMOTE-2` (`knownKey` elision), `PROMOTE-3` (`F6` remount) |      3 | **Phase 1** (`S8`) + **Phase 2** (`P2-5`, `P2-6`)            |
| **Total**                                  | **All verified actionable items**                                                                  | **46** | **Phase 1 (`38` items) + Phase 2 (`8` items)**               |
