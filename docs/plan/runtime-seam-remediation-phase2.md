# Runtime Seam & Cache Remediation Plan — Phase 2 (2026-12-03)

Status: planned follow-up; audited 2026-12-03 ([report](../reports/audits/plan-runner/runtime-seam-remediation-phase2-2026-12-03.md)) and re-audited 2026-12-04 after Phase 1 landed ([report](../reports/audits/plan-runner/runtime-seam-remediation-phase2-2026-12-04.md); `narrowed`: C1 older-window Send/Continue keeps today's full hydration in `P2-1`; `narrowed`: B3 non-`blob:` and CBS-free `<risu-style>` finished-HTML cache scope in `P2-6`, B4 on-demand hydration for async chat/display transcript-body CBS in `P2-4`; `limitation`: synchronous editor token estimates in `CharConfig`/`PromptPresetSettings`, tab-side display plugin reads in `P2-5`); Phase 1 landed on `dev` and is archived ([archived plans](../archived-plan/README.md)); landed: P2-2 (`1e692942b`), P2-3 (`44b3935ae`), P2-1 (`d5875725e`), P2-5 (`2edd96fff`). Closes the remaining **8 of 46** actionable items from [runtime-seam-audit-2026-12-03.md](../reports/audits/codebase/runtime-seam-audit-2026-12-03.md): the four `L`-sized architectural slices (`PERF-01`, `CS-05`, `CHAL-LLM-07`, `PROMOTE-3`/`F6`), the two-step `knownKey` upload elision protocol (`PROMOTE-2`), and the three `P3 · M` lifecycle/UI polish slices (`CS-07`, `CS-14`, `CS-19`).

Sources: [runtime-seam-audit-2026-12-03.md](../reports/audits/codebase/runtime-seam-audit-2026-12-03.md) (`d7c5c142a`), [deferred-work.md](../backlog/deferred-work.md), and the owning guides under `docs/structure/`. Together with Phase 1 (`38` items, archived: `git show 2c04a85ae:docs/plan/runtime-seam-remediation-phase1.md`), this plan achieves **100% (46/46)** allocation of the verified audit portfolio. Historical byte and Long Task figures cited below are baselines from the 2026-12-03 runtime audit and serve as acceptance targets to verify across both HTTP and WebSocket frames after implementation.

## Goal

Deliver the larger cross-layer protocol, residency, coalescing, and rendering-cache designs cleanly once Phase 1's correctness fences and stable transform coordinates are in place:

- **Bounded client chat residency across ordinary operations (`PERF-01`):** keep large chats windowed across ordinary sends from the live tail (`544 KB` baseline first-send full read), Automatic Suggestions (`417 KB` baseline open-time full read), Draft/BTW input hooks, job follow/recovery, and off-window multi-tab feed updates when no whole-history client consumer requires full hydration.
- **Authoritative client CBS & status UI on windowed chats (`CS-05`, `CS-07`):** preserve whole-chat semantics across async chat/display CBS entrypoints (`Chat.svelte` display pre-pass and `ParseMarkdown`) for `chatindex`, `lastmessageid`, `previouschatlog`, and history/transcript macros (keeping ordinary chats without client transcript-body macros bounded while hydrating on demand when a closed recognizer detects transcript-body readers or indirect field expansions), and present truthful whole-chat vs window-scoped figures in OOC, `ContextMeter`, and `DevTool`.
- **Service-wide cold embedding coalescing (`CHAL-LLM-07`):** deduplicate concurrent compatible cold embedding flights across foreground retrievals, contextual chunk groups, and background warming through the shared embedding service.
- **Elided warm transform source uploads & bounded finished-row reuse (`PROMOTE-2`, `PROMOTE-3` / `F6`):** replace `136 KB` baseline `targets[].source` uploads on warm `knownKey` probes with compact prepared-source SHA-256 digests, and reuse finished sanitized row rendering across `A → B → A` switches (`232.5 ms` baseline Long Task) for eligible non-`blob:`, static-CSS rows.
- **Clean attachment claim handoff & epoch-namespaced transform IDB (`CS-14`, `CS-19`):** release composer inlay claims upon confirmed durable referencing writes or removal of the last unsent draft owner, and isolate persisted `transformResults` by epoch across multi-tab restore races.

## Pre-Run Owner Decisions (Q1–Q5)

Defaults below apply unless the owner overrides them before scheduling Phase 2 with `plan-runner`:

| ID     | Target Slice                | Decision Needed                                                                                                                                                   | Default Proposal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------ | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Q1** | `1 (P2-1)` (`PERF-01`)      | Client preflight (`serverCommands.ts`), follow (`loadJobChat`), `withRequestChat` (`request.ts`), and job/feed recovery currently call `ensureChatLoaded`.        | Server job admission already validates `{ chatId, revision }`; scope client residency across preflight, `loadJobChat`, `withRequestChat`, and bounded job/feed resync (preserving streaming fences and covering all 3 `chatFeedChange` forms, manifests, and bodyless notices); read detached physical tails for Suggestions and backward-paged eligible tails (`historySlots.ts`) for `inputHooks.ts` without mutating `chat.message`.                                                                                                    |
| **Q2** | `4 (P2-4)` (`CS-05`)        | Synchronous client CBS callbacks (`parser.svelte.ts`, `registry.ts`) cannot `await` unloaded message bodies for `{{previouschatlog}}` and transcript-body macros. | Pass separate `absoluteChatIndex` (`startIndex + localOffset`) + `totalMessages` alongside local array index into `shared/cbs/types.ts` / `registry.ts` for scalar index/count macros, and run a conservative closed recognizer (covering all transcript-body macros/aliases and indirect `persona`/`mainprompt`/`authornote` expansions) before async chat/display CBS entrypoints (`Chat.svelte`, `ParseMarkdown`) to hydrate on demand whenever history-freeness is not proven.                                                         |
| **Q3** | `2 (P2-2)` (`CHAL-LLM-07`)  | Sharing in-flight embedding requests across foreground jobs and the detached warmer requires a cancellation and batch-isolation policy.                           | Own a service-lifetime in-flight registry inside `createEmbeddings(...)` (`embeddings.ts:86`) exposed through `forJob` across `HypaProcesser`, `HypaProcessorV2`, `HypaProcesserEx`, and `memoryTasks.ts` warmer, keeping query, document, and ordered contextual-group flights distinct, incorporating `S9`'s effective-URL digest and `vectorCache` generation fences, and aborting an upstream batch only when every logical flight in that physical batch has zero active waiters.                                                     |
| **Q4** | `5 (P2-5)` (`PROMOTE-2`)    | Server `targetKey` hashes client-prepared `target.source` (post-pre-pass and translation wrapper), not raw stored `Message.data`.                                 | Send `{ chatIndex, messageId, sourceDigest: sha256(preparedSource), knownKey }` without `source` bytes for non-streaming, non-`noCache` messages carrying a `knownKey`; server computes `targetKey` from `sourceDigest` and answers `same` / cached `results` on hit or `needSource` on miss, coexisting with plugin `pending` / `/api/transform/continue` and preserving capture/generation fences across the 1-RTT source upload retry.                                                                                                  |
| **Q5** | `6 (P2-6)` (`PROMOTE-3`/F6) | Post-transform `parseAdditionalAssets` + `parseInlayAssets` resolve assets/inlays, `blob:` URLs can be LRU-revoked, and `<risu-style>` hex-decodes before CBS.    | Run post-transform `parseAdditionalAssets` and `parseInlayAssets` before finished-render cache lookup, then admit sanitized HTML + unmounted `ChatRowStyles` descriptors into a bounded LRU (e.g. 256 rows / 8 MiB) strictly when the prepared output has no `blob:` URLs and every hex-decoded unevaluated `<risu-style>`/`<style>` block satisfies `isCbsPlainText`, keying on `(sha256(preparedPostAssetText), markdown/render options, cssImportPolicyVersion, exact translation text/mode)` and reacquiring style handles on remount. |

## Execution Schedule (Waves 4–6, Pairwise Disjoint Within Each Wave)

Every wave has pairwise disjoint production files, test files, and edited structure guides across all slices in that wave. `docs/structure/verified.json` is updated exclusively in sequential Slice 7 (`Close-out`).

| Wave   | Parallel Slices                    | Dependencies                           | Finding Coverage (`8` items)                 |
| ------ | ---------------------------------- | -------------------------------------- | -------------------------------------------- |
| Wave 4 | `1 (P2-1)`, `2 (P2-2)`, `3 (P2-3)` | Phase 1 landed; Q1, Q3                 | `PERF-01`, `CHAL-LLM-07`, `CS-14`, `CS-19`   |
| Wave 5 | `4 (P2-4)`, `5 (P2-5)`             | `4` after `1` (Q2); `5` after `3` (Q4) | `CS-05`, `CS-07`, `PROMOTE-2`                |
| Wave 6 | `6 (P2-6)` → `7 (Close-out)`       | `6` after `4,5` (Q5); `7` after `1..6` | `PROMOTE-3` (`F6`), full 46/46 audit closure |

## Slices

### 1. P2-1 — Consumer-Scoped Bounded Chat Residency (`PERF-01`, High · L) (_hard_)

Wave 4. Depends on Phase 1 (`S4`, `S7`) and Q1.

- Files: `shared/resources.ts`, `shared/jobs.ts`, `server/src/data/chatStore.ts`, `server/src/jobs/generationJobs.ts`, `src/ts/storage/chatStore.svelte.ts`, `src/ts/storage/resourceSync.svelte.ts`, `src/ts/network/generationJobs.ts`, `src/ts/network/jobChannel.ts`, `src/ts/process/serverCommands.ts`, `src/ts/process/request/request.ts`, `src/ts/process/request/transport.ts`, `src/ts/process/inputHooks.ts`, `src/lib/ChatScreens/Suggestion.svelte`.
- Design:
  - Scope client chat residency across `serverCommands.ts` preflight + `loadJobChat` follow/attach, `withRequestChat` (`request.ts`), and the server-routed tab request transport's per-target `ensureChatLoaded` (`request/transport.ts:280`) so ordinary server sends and auxiliary requests do not call `ensureFullChatLoaded` unless a whole-history client hook/plugin consumer requires it, preserving pins, pending local writes, owner tokens, and revision fences. A Send or Continue issued while the screen holds a detached older window (`hasNewer`) keeps today's `resolveSendTail` full hydration (`src/lib/ChatScreens/DefaultChatScreen.svelte:852`, called at `:929` and `:1467`; see Limitations); `DefaultChatScreen.svelte` is not in this slice.
  - Fetch detached physical-row tails for `Suggestion.svelte` and detached backward-paged `chatWindows` slices for `inputHooks.ts` (`history::K`, skipping disabled/comment rows until `K` eligible entries, `allBefore`, or index `0` per `historySlots.ts`) at a consistent revision without mutating `chat.message`.
  - Keep window recovery bounded across `eventFeed` (`resourceSync.svelte.ts`, covering all 3 `chatFeedChange` forms, ID manifests, and bodyless notices) and job recovery (`generationJobs.ts`, `jobChannel.ts`), refreshing a revision-consistent anchored window while preserving streaming fence metadata and never synthesizing durable `patchMessage` writes.
- Tests & V6: `src/ts/storage/tests/chatWindowClient.test.ts`, `src/ts/storage/tests/resourceSyncLive.test.ts`, `src/ts/process/serverCommands.recovery.test.ts`, `src/ts/process/request/tests/transport.test.ts`, `src/lib/ChatScreens/Suggestion.svelte.test.ts`, `src/ts/process/inputHooks.test.ts`.
- Guides edited: [chat-store.md](../structure/chat-store.md), [resource-sync.md](../structure/resource-sync.md), [live-updates.md](../structure/live-updates.md), [chat-pipeline.md](../structure/chat-pipeline.md), [network-jobs.md](../structure/network-jobs.md) (attach recovery and whole-chat delivery), [server-generation.md](../structure/server-generation.md) (callback-barrier reads).

### 2. P2-2 — Service-Wide In-Flight Cold Embedding Coalescing (`CHAL-LLM-07`, High · L) (_hard_)

Wave 4. Depends on Phase 1 (`S9`) and Q3.

- Files: `server/src/prompt/embeddings.ts`, `server/src/prompt/memory/memoryTasks.ts`, `server/src/prompt/memory/structured/retrieve.ts`, `server/src/prompt/memory/structured/writer.ts`, `server/src/prompt/memory/hypav2.ts`, `server/src/prompt/memory/hypav3.ts`, `server/src/prompt/memory/hanurai.ts`.
- Design:
  - Introduce a service-lifetime in-flight registry inside `createEmbeddings(...)` (`embeddings.ts:86`) exposed through each `forJob` environment across `HypaProcesser`, `HypaProcessorV2`, `HypaProcesserEx` (including direct contextual calls in `hypav3.ts`), and the detached warmer (`memoryTasks.ts`), keeping query, document, and ordered contextual-group (`groupDigest` with repeated-text positions) flights distinct and keyed with `S9`'s effective-URL endpoint digest (`embeddingSpaceKey`, `embeddings.ts:442`).
  - Own upstream `AbortController` lifecycles per physical provider batch, preventing stale-generation joins/writes when `vectorCache` advances on epoch sync/clear and aborting an upstream call only when every logical flight in that batch has zero active waiters.
- Tests & V6: `server/src/tests/embeddings.test.ts` verifying 8 concurrent compatible cold callers + warmer issue 1 upstream call per compatible batch, preserve query/document/group separation, and cancel upstream only when all waiters abort.
- Guides edited: [memory.md](../structure/memory.md), [read.md](../structure/structured-memory/read.md), [writer.md](../structure/structured-memory/writer.md).

### 3. P2-3 — Attachment Claim Ownership Handoff & Epoch-Isolated Transform Persistence (`CS-14`, `CS-19` P3 · M) (_medium_)

Wave 4. Depends on Phase 1.

- Files: `src/ts/process/files/inlays.ts`, `src/ts/process/composerDrafts.svelte.ts`, `src/ts/process/sendDraft.ts`, `src/lib/ChatScreens/DefaultChatScreen.svelte`, `src/ts/storage/draftJournal.ts`, `src/ts/parser/transformResults.ts`.
- Design:
  - Reference-count `createdClaims` ownership in `inlays.ts` across active composer attachments, pending/uncertain sends (`sendDraft.ts` / `DefaultChatScreen.svelte`), and journaled recovery drafts (`composerDrafts.svelte.ts` / `draftJournal.ts`), retaining renewal across uncertain/failed sends and releasing claims only upon a confirmed referencing chat/resource commit (not mere inlay metadata persistence) or removal of the last unsent owner (`CS-14`).
  - Namespace persisted IndexedDB records, metadata, message deletions, clears, and hydration scans by `epoch` (with bounded multi-epoch LRU eviction producing clean misses rather than permanent fence disablement, while preserving mismatch shutdown at `resourceClient.ts:152`) in `transformResults.ts` (`CS-19`).
- Tests & V6: `src/ts/process/files/tests/inlays.test.ts`, `src/lib/ChatScreens/DefaultChatScreen.drafts.test.ts`, `src/ts/parser/tests/transformResults.test.ts`.
- Guides edited: [assets.md](../structure/assets.md), [cbs-rendering.md](../structure/cbs-rendering.md).

### 4. P2-4 — Client CBS Absolute-Coordinate Contract & Truthful Window Status UI (`CS-05` P2 · L; `CS-07` P3 · M) (_hard_)

Wave 5. Depends on 1 (`P2-1`) and Q2.

- Files: `shared/cbs/types.ts`, `shared/cbs/evaluator.ts`, `shared/cbs/registry.ts`, `src/ts/parser/parser.svelte.ts`, `src/lib/ChatScreens/Chat.svelte`, `src/lib/ChatScreens/ContextMeter.svelte`, `src/ts/ooc/oocSession.svelte.ts`, `src/lib/Others/OocPanel.svelte`, `src/lib/SideBars/DevTool.svelte`, `src/ts/storage/chatStore.svelte.ts`, `src/lang/en.ts`, `src/lang/ko.ts`.
- Design:
  - Pass `absoluteChatIndex` (`startIndex + localOffset`) and authoritative `totalMessages` separately from local `held.message` array offsets (`registry.ts:203`) in `shared/cbs/types.ts`, `registry.ts`, `parser.svelte.ts`, and `Chat.svelte` (`displayPrePass`) so `chatindex` and `lastmessageid` preserve whole-chat semantics synchronously, and run a conservative closed recognizer (`evaluator.ts` / `registry.ts`) before the enumerated async chat/display CBS entrypoints (`Chat.svelte` `displayPrePass` and async `ParseMarkdown` in `parser.svelte.ts`) covering all transcript-body macros/aliases (`previouschatlog`/`previous_chat_log`, `history`/`messages`, `userhistory`/`usermessages`/`user_history`, `charhistory`/`charmessages`/`char_history`, `previouscharchat`, `previoususerchat`, `lastmessage`, `messageidleduration`) plus indirect field expansions (`persona`, `mainprompt`, `authornote`), hydrating on demand whenever evaluation is not proven history-free (`CS-05`).
  - Update OOC anchor/subsequent-count helpers (`oocSession.svelte.ts`, `OocPanel.svelte`), `ContextMeter.svelte` latest-report selection, and `DevTool.svelte` token counts to distinguish unloaded off-window state explicitly with localized window-scoped/unloaded labels (or authoritative reads) instead of reporting unloaded anchors as deleted (`CS-07`).
- Tests & V6: `src/ts/parser/tests/cbs/hostParity.test.ts` (covering prepends, off-window `previouschatlog`/aliases, indirect `persona`/`authornote` expansion, and nested macros across `displayPrePass` and `ParseMarkdown`), `src/lib/Others/OocPanel.test.ts`, `src/lib/ChatScreens/ContextMeter.svelte.test.ts`.
- Guides edited: [cbs-rendering.md](../structure/cbs-rendering.md), [ooc-session.md](../structure/ooc-session.md), [chat-pipeline.md](../structure/chat-pipeline.md).

### 5. P2-5 — Two-Step `knownKey` Transform Source-Upload Elision (`PROMOTE-2`, Med · M) (_medium_)

Wave 5. Depends on 3 (`P2-3`) and Q4.

- Files: `shared/transform.ts`, `server/src/routes/transform.ts`, `server/src/prompt/transform.ts`, `src/ts/parser/transformClient.ts`.
- Design:
  - Allow `TransformTarget` for non-streaming, non-`noCache` messages carrying a `knownKey` to omit `source` and send `sourceDigest: sha256(preparedSource)` on the initial `POST /api/transform` probe; server `targetKey` (`server/src/prompt/transform.ts:577`, source hashing at `:587`) uses `sourceDigest` when `source` is omitted, returning `same` / cached `results` on hit or `needSource` target descriptors on miss (coexisting cleanly with `pending` and `/api/transform/continue` plugin continuations) so `transformClient.ts` uploads `source` only for missed targets while retaining original capture, coordinate, abort, and generation fences (and revalidating after feed patches and manifest refreshes).
- Tests & V6: `src/ts/parser/tests/transformClient.test.ts`, `server/src/tests/transformService.test.ts`.
- Guides edited: [server-generation.md](../structure/server-generation.md) _(read-only context: `cbs-rendering.md`, edited in Wave 5 by `P2-4` and Wave 6 by `P2-6`)_.

### 6. P2-6 — Bounded Reusable Finished Row Rendering Across Remounts (`PROMOTE-3` / `F6`, High · L) (_hard_)

Wave 6. Depends on 4 (`P2-4`), 5 (`P2-5`), and Q5.

- Files: `src/lib/ChatScreens/ChatBody.svelte`, `src/lib/ChatScreens/Chat.svelte`, `src/lib/ChatScreens/Chats.svelte`, `src/lib/ChatScreens/ChatScreen.svelte`, `src/ts/parser/parser.svelte.ts`, `src/ts/parser/cssImportTrust.svelte.ts`.
- Design:
  - Split transform confirmation and post-transform `parseAdditionalAssets` + `parseInlayAssets` preparation ahead of `renderHighlightableMarkdown` / `DOMPurify` in `ChatBody.svelte` and `parser.svelte.ts`, and introduce a bounded finished-render LRU (capped by entry count and UTF-8 bytes) storing sanitized final HTML + unmounted `ChatRowStyles` descriptors (reacquired in the current screen's `chatStyles` registry on remount) keyed by `(sha256(preparedPostAssetText), markdown/render options, cssImportPolicyVersion, exact displayed translation text/mode)`, admitting entries strictly when the prepared output contains no `blob:` URLs, `noCache` is false, and every hex-decoded unevaluated `<risu-style>`/`<style>` block (`parser.svelte.ts:1515`) satisfies `isCbsPlainText`.
  - Narrow `cssImportTrust` policy changes to re-prepare only rows that contained `@import` rules or styles rather than restarting plain-prose bodies.
- Tests & V6: `src/lib/ChatScreens/ChatBody.svelte.test.ts`, `src/lib/ChatScreens/ChatBody.styles.svelte.test.ts`, `src/lib/ChatScreens/ChatBody.assets.svelte.test.ts` (including changed character asset under unchanged transform text), and `util/playwright/measureRenderWork.mjs` verification confirming `A → B → A` on 100 warm eligible rows skips `ParseMarkdown` markdown/DOMPurify formatting on unchanged rows.
- Guides edited: [cbs-rendering.md](../structure/cbs-rendering.md), [ui-theming.md](../structure/ui-theming.md).

### 7. Close-out — Full 46/46 Audit Closure & Archive (_small_)

Wave 6 final step. Depends on 1 to 6.

- Run full repository gates: `pnpm format:check`, `pnpm check`, `pnpm check:docs`, `pnpm check:tests`, bare `pnpm --silent test:agent`, `pnpm build`, and affected Playwright E2E specs, recording HTTP + WebSocket wire and render measurements against the baselines.
- Update [deferred-work.md](../backlog/deferred-work.md) to remove the `knownKey` upload elision entry (line 338) and only the completed `F6` portion of the compound render-budget entry (line 144, preserving `F3` and its other deferrals), refresh `docs/structure/verified.json` exclusively in this step for touched guides, and retire this plan to [archived-plan/README.md](../archived-plan/README.md).

## Limitations

- **Sends from a detached older window (`P2-1`):** A Send or Continue issued while the screen holds an older window of a large chat (`hasNewer`, reached by jumping back to an earlier message) still loads the whole chat once through `resolveSendTail` (`DefaultChatScreen.svelte:852`), as it does today, keeping today's authoritative-tail read, hydration, and scrolling behavior. Sends from the live tail, the ordinary case, stay windowed. Bounding this path (a tail window read through `loadChatWindow` in place of the full read) would put `DefaultChatScreen.svelte`, which `P2-3` edits in the same wave, into `P2-1`, serializing Wave 4 for a path that only a reader who jumped back to an earlier message reaches.
- **Job socket delivery and older-window feed recovery (`P2-1`):** `P2-1` bounds what the tab holds, not what the job socket sends: job attach, resync, and the callback barrier still deliver the whole chat over the WebSocket (no server or `shared/` change), and the client installs only a tail window from the first held row. Feed recovery for a detached older window (`hasNewer`) still reads the whole chat, because a `messageId` window centers on its message instead of starting there. A tail refresh reads the held rows plus 80, so when another tab appends more than 80 rows at once the oldest held rows leave the window until the reader scrolls back. Per-socket window delivery would need per-socket baselines, streaming rows, ownership handoff, and compatibility with older tabs. Decision: owner, 2026-12-04 (plan-runner run).
- **Fallback `blob:` media and live-CBS `<risu-style>` rows (`P2-6`):** Rows whose post-asset/post-inlay prepared text contains revocable `blob:` image/audio/video URLs or whose hex-decoded `<risu-style>`/`<style>` blocks contain live CBS expressions bypass the finished-HTML cache and retain today's remount resolution so media URLs and dynamic CSS never go stale.
- **Client transcript-body CBS macros and synchronous editor token estimates (`P2-4`):** Ordinary chats without client-side transcript-body macros remain bounded; async chat/display CBS entrypoints (`Chat.svelte` `displayPrePass`, `ParseMarkdown`) hydrate on demand when the closed recognizer cannot prove history-freeness, while synchronous non-chat editor token-estimate effects (`src/ts/tokenizer.ts:320` in `CharConfig` / `PromptPresetSettings`) remain window-scoped until the chat is hydrated.
- **Tab-side display plugin reads (`P2-5`):** Display plugin handlers reading mutable tab state beyond their script and arguments remain governed by the existing limitation (`docs/backlog/deferred-work.md:341`).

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
