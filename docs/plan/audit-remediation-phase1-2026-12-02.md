# Audit Remediation Plan — Phase 1 (2026-12-02)

Status: complete, 2026-12-02 (anchored at `8414a89ad`). Landed: `1` (`e3cad4f4b`), `2` (`f58807bc8`), `3` (`e131b6f1e`), `4` (`2cf68b455`), `5` (`707b48531`), `6` (`fd404771a`), `7` (`3615017a3`), `8` (`ff2a6b01c`), `9` (`89c5a8447`), `10` (`2855f0b0a`), `11` (`689e93cd9`), `12` (`ce6d4ac63`), `13` (`caeff7c29`), `14` (`594bf20ed`), `15` (`ea5f7c68d`), `16` (`31e739caa`), `17` (`b83908a76`), `18` (`6760c8a46`, full V1 gates + Playwright E2E green). Covers 100% of confirmed P1 defects (9/9), 100% of the hotspot call-site/UI-flow audit (43/43), 100% of static-audit high-ROI quick wins (12/12), core P2 data-loss defects, and safe dead-code/payload cleanup. All nine owner decisions (Q1–Q9) are recorded below.

Sources: [static-audit-2026-12-02.md](../reports/audits/codebase/static-audit-2026-12-02.md) (baseline `7e7ee3129`), [hotspot-audit-2026-12-02.md](../reports/audits/codebase/hotspot-audit-2026-12-02.md) (follow-up `306487400`), and repository structure guides under `docs/structure/`. For the remaining static-audit P2/P3 durability, large-scale efficiency, and compatibility-gated cleanup items, see [audit-remediation-phase2-2026-12-02.md](audit-remediation-phase2-2026-12-02.md).

## Goal

Eliminate every confirmed P1 security, data-loss, and wrong-target write defect, close all 43 hotspot audit findings, land the 12 high-ROI quick wins, and remove the verified safe dead code (including the unused 17.48 MB Gemma tokenizer JSON and 50 dead i18n keys) in four conflict-free parallel waves.

- Zero empty-password initial auth installation (`HS5-3`), zero browser-clock or post-restore Character Trash purges (`VDL-1`, `VDL-2`), zero disabled-message summary deletion or index-shifted `@@inject` overwrites (`VDL-35`, `HS1-1`..`HS1-6`), and durable epoch/generation fences for Chat History (`HS2-1`, `HS2-7`, `VDL-3/4/12/13`).
- Two-tier Plugin v3 write safety (`VDL-20`, `VDL-21`, `HS2-2`..`HS2-6`, `VDL-27`, `VDL-28`), shared PopupEditor layer/Escape/draft protection (`HS5-4`..`HS5-7`, `HS4-3`, `VDL-26b`), identity-bound Plugin/Trigger/OOC/delete flows (`HS5-1`, `HS5-2`, `HS5-8`, `VDL-23`, `HS4-4`), and CSS `@import` policy reactivity (`HS4-1`, `HS4-2`).
- Complete LLM adapter, retry, budget, embedding, and translation savings (`HS3-1`..`HS3-18`, `TOK1-1/4/5/7/13`, `TOK2-4..7/9/10/12`).
- High-ROI network, client render, SQLite index, snapshot GC, lazy locale, plugin paging, and safe dead-code cleanups (`NET1-4`, `NET2-1/4/12..15`, `UI1-5/6`, `UI2-10`, `SRV1-8`, `SRV1-4` partial, `SRV2-3`, `DC1-5..9/12`, `DC2-1..3/5/8/9/11/14..16`).

## Owner Decisions (2026-12-02 — Confirmed 9/9)

1. **Q1 (`A2`, Character Trash deletion boundary):** Refuse generic deletion of already-trashed characters and require `POST /api/character-trash/delete`; retain existing explicit structural deletion of active characters.
2. **Q2 (`A3`, Browser plugin `editoutput` hooks with multi-candidates):** When a browser plugin `editoutput` hook is registered, process the selected reply normally and omit extra candidates with an explicit notice; never persist raw alternatives.
3. **Q3 (`A3`, Lore activation filter scope):** Filter `activateLore()` through `eligibleHistory()` before `searchMatch()` scan-depth slicing; preserve `@@every` and minimum-message decorator semantics.
4. **Q4 (`A4`, Importing pinned captures into empty history):** Preserve imported `pinned` flags and enforce `MAX_PINNED_CHAT_HISTORY_CAPTURES` (200) before and inside installation.
5. **Q5 (`B1`, Plugin v3 two-tier write safety):**
   - **Tier 1 (unconditional physical block, no opt-in):** Reject mismatched payload IDs in `setChatToIndex` and `setCharacterToIndex` (`VDL-21`, `HS2-2`); issue RPC-safe `__risuReadToken` baselines and 3-way character field diffs so normal read-modify-write plugins work without opt-in.
   - **Tier 2 (default physically blocked + per-plugin opt-in):** Block implicit character deletion on `setDatabase`/`setDatabaseLite` omission and baseline-less overwrites of existing records by default with warning log and user notice. Provide a per-plugin `allowLegacyUnsafeWrites` toggle (default `false`) in `PluginSettings.svelte` gated by an explicit data-loss `alertConfirm`, isolated per plugin, and preserved as host-owned so plugins cannot self-escalate it.
6. **Q6 (`B3`, CSS `@import` policy changes with non-legacy `pretranslate`):** Invalidate upstream `ChatBody` `pretranslate` when `cssImportPolicyVersion` changes, accepting one re-translation on policy change.
7. **Q7 (`B4`, `PopupEditor` close behavior):** Keep X/scrim/Escape as accept/write-back when valid; auto-preserve dirty text to tab-session `UnsavedEditorDrafts` on invalidation, read-only close, or unmount.
8. **Q8 (`C1`/`C2`, Claude proxy blocks and Responses `incomplete`):** Send structured Anthropic content blocks by default through `reverse_proxy`; return `noRetry: true` failure with partial text diagnostics on Responses `status: "incomplete"`.
9. **Q9 (`C2`/`C3`, Standalone budgets and `arg.maxTokens` precedence):** Cap standalone `/api/llm/request` at 64 tool calls and 65 generation POSTs; additional parameters may lower `arg.maxTokens` but never raise or remove it.

## Execution Schedule (4 Conflict-Free Parallel Waves)

Slices within the same wave own disjoint production files and can run concurrently in separate worktrees under `/home/codex/worktrees/`.

| Wave   | Parallel Slices                                                 | Dependencies                                                      | Finding Coverage                                                                                                                               |
| ------ | --------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Wave 1 | `1 (A1)`, `2 (C1)`, `3 (B3)`, `4 (D1-Core)`, `5 (D2)`, `6 (D3)` | None                                                              | `HS5-3`, `TOK1-1/4/7`, `HS3-2/14/18`, `HS4-1/2`, `NET1-4`, `NET2-12..15`, `UI1-5/6`, `UI2-10`, `TOK2-12`, `SRV1-8`, `SRV1-4` partial, `SRV2-3` |
| Wave 2 | `7 (A2)`, `8 (A3)`, `9 (C2)`, `10 (B4)`                         | `9` after `2`                                                     | `VDL-1/2/35`, `HS1-1..6`, `TOK1-5`, `HS3-1/3/5/11/13/14/16/17`, `HS5-4..7`, `HS4-3`, `VDL-26b`                                                 |
| Wave 3 | `11 (A4)`, `12 (B1)`, `13 (B2)`, `14 (C3)`, `15 (C4)`           | `12` after `7,8`; `13` after `10`; `14` after `2`; `15` after `8` | `HS2-1/7`, `VDL-3/4/12/13`, `VDL-20/21/27/28`, `HS2-2..6`, `HS5-1/2/8`, `VDL-23`, `HS4-4`, `HS3-4/6..10/12/15`, `TOK2-4..7/9/10`, `TOK1-13`    |
| Wave 4 | `16 (D1-Tail)` -> `17 (D4)` -> `18 (Close-out)`                 | `16` after `7,12,13`; `17` after `16,6,15`                        | `NET2-1/4`, `DC1-5..9/12`, `DC2-1..3/5/8/9/11/14..16`, 17.48 MB Gemma JSON, 50 i18n keys                                                       |

## Slices

### 1. A1 — Initial Server Password Setup Guard (`HS5-3`, P1) (_small_)

Wave 1. No dependencies.

- Files: `src/lang/en.ts`, `src/ts/storage/serverAuth.ts`, `server/src/routes/auth.ts`.
- Design: In `runAuthCheck()`, inspect raw `alertInput()` output before calling `digestPassword()`; when `status === "unset"` and raw input is `""`, reject with a localized error while leaving `authChecked` false so retry stays possible via `checking.finally`. In `/api/set_password` inside `writer.run(PASSWORD_KEY, ...)`, reject the trimmed lowercased SHA-256 digest of `""` (`e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`) with HTTP 400. Preserve `alertInput`'s global `""` return contract, `/api/crypto`, and `"incorrect"` login compatibility.
- Tests & V6: Extend `src/ts/storage/tests/serverAuth.test.ts` and `server/src/tests/app.test.ts`. Verify `alertInput -> ""` produces zero crypto/setup/login calls and retries cleanly; verify posting the empty digest returns 400 while keeping status unset.

### 2. C1 — Claude Caching, Proxy Content, Thinking, Cancellation & JSON (`TOK1-1/4/7`, `HS3-2/14/18`) (_hard_)

Wave 1. No dependencies.

- Files: `server/src/llm/request.ts`, `server/src/llm/transport.ts`, `server/src/llm/anthropic.ts`, `server/src/llm/claudeObserver.ts`.
- Design:
  - `TOK1-1`: Add an internal option to `reformater` preserving leading `system` boundaries for Claude Messages routes; serialize `system` as content blocks and place `cache_control` on the final block after multimodal assembly without merging later text into a marked block.
  - `HS3-2`: Remove unconditional text flattening on `reverse_proxy` so images, `cache_control`, and `tool_use`/`tool_result` blocks survive.
  - `HS3-14` (Claude): Omit `temperature`, `top_p`, and `top_k` for direct Claude and Bedrock whenever `thinking.type` is `"enabled"` or `"adaptive"`.
  - `TOK1-4`: Register the cache warmer only after a successful completed response (buffered or SSE completion) with a request cache marker and positive `cache_creation_input_tokens` or `cache_read_input_tokens`. Cap at 5 calls, 0 retries, TTL-aware schedule (4.5m / 55m), and skip thinking-enabled requests.
  - `TOK1-7`: Add a cleanup fetch mode in `transport.ts` with an independent signal, 10s deadline, and no budget charge; on batch Stop, send one `POST /batches/{id}/cancel` and halt polling.
  - `HS3-18`: Pass `arg.extractJson` instead of `db.jsonSchema` to `extractJSON` in both Bedrock and Messages buffered paths.
- Tests & V6: Update `server/src/tests/llmProviderAdapters.test.ts`, `llmServices.test.ts`, `llmRequests.test.ts`, `llmStreamParsing.test.ts`.

### 3. B3 — CSS `@import` Policy Refresh & Pretranslate Invalidation (`HS4-1`, `HS4-2`) (_small_)

Wave 1. No dependencies.

- Files: `src/lib/ChatScreens/BackgroundDom.svelte`, `src/lib/ChatScreens/Suggestion.svelte`, `src/lib/ChatScreens/ChatBody.svelte`.
- Design:
  - `HS4-1`: Read `cssImportTrust.cssImportPolicyVersion` synchronously in the render derivations of `BackgroundDom` and `Suggestion` so local approval and remote revocation immediately re-parse.
  - `HS4-2`: Include `cssImportPolicyVersion` in `ChatBody`'s synchronous `markParsingResult` dependencies and cache probe key; abort stale pretranslation runs and regenerate from `msgDisplay` while keeping `prepareShownBody`'s policy dependency.
- Tests & V6: Extend `Suggestion.svelte.test.ts`, `ChatBody.styles.svelte.test.ts`, `ChatBody.svelte.test.ts`; add `src/lib/ChatScreens/BackgroundDom.svelte.test.ts`.

### 4. D1-Core — Boot Cache, HTTP Range, Compression & Cold Inlays (`NET1-4`, `NET2-12..15`) (_medium_)

Wave 1. No dependencies.

- Files: `src/ts/storage/bootCache.ts`, `server/src/routes/storage.ts`, `server/src/routes/requestHistory.ts`, `server/src/routes/assetLifecycle.ts`, `server/src/http/compressedJson.ts`, `src/lib/Others/RequestLogs/ServerRequestHistory.svelte`, `src/ts/process/files/inlays.ts`.
- Design:
  - `NET1-4`: Replace all-or-nothing rejection in `prepareBootRequest` with deterministic bounded admission (complete records -> chat collections -> distinct item hashes) up to 5,000 claims and 2,097,152 UTF-8 bytes, returning only accepted maps.
  - `NET2-15`: Honor byte ranges when `If-Range` is absent or its trimmed value strictly equals strong `representation.etag` (do not reuse weak `matchesAssetEtag`).
  - `NET2-13/14`: Allow status `200 | 202` in `compressedJson` and apply it to Request History detail GET, Asset report GET, scan POST (202), and sweep POST (200). Add a terminal-record LRU (8 entries, 4 MiB, 60s TTL) to `ServerRequestHistory.svelte`.
  - `NET2-12`: Run `missingAssets([key])` even on a cold `blobCache` miss and upload only when absent; run `check?.()` after the presence await.
- Tests & V6: Update `bootCache*.test.ts`, `assetRoute.test.ts`, `requestHistoryRoutes.test.ts`, `resourceCompression.test.ts`, `ServerRequestHistory.test.ts`, `inlays.test.ts`.

### 5. D2 — Client Render, Subtitle Leaks & Subtitle Abort (`UI1-5/6`, `UI2-10`, `TOK2-12`) (_small_)

Wave 1. No dependencies.

- Files: `src/lib/Others/BookmarkList.svelte`, `shared/eligibleHistory.ts`, `src/lib/ChatScreens/MemoryThreadReminder.svelte`, `src/lib/Playground/PlaygroundSubtitle.svelte`.
- Design:
  - `UI1-5`: Return early when no bookmarks exist; index message references by ID without spreading every message or reading non-bookmarked bodies.
  - `UI1-6`: Replace `unshift` in `eligibleHistory` with `push` + single `reverse` (including the `allBefore` reset branch); scan backward in `MemoryThreadReminder` stopping at the first eligible row or reset.
  - `UI2-10` & `TOK2-12`: Track per-run ownership and an `AbortController` in `PlaygroundSubtitle`; wire the abort signal into transcription/fetch work, revoke video Blob URLs, close both `AudioContext` instances, and dispose the local Transformers pipeline in `finally` without concurrent disposal during active inference.
- Tests & V6: Extend `Chat.interactions.svelte.test.ts`, `shared/contextReport.test.ts`, `MemoryThreadReminder.svelte.test.ts`; add `src/lib/Playground/PlaygroundSubtitle.test.ts`.

### 6. D3 — SQLite Indexes & Snapshot Temp-File GC (`SRV1-8`, `SRV1-4` partial, `SRV2-3`) (_small_)

Wave 1. No dependencies.

- Files: `server/src/data/chatStore.ts`, `server/src/data/memoryStore.ts`, `server/src/data/snapshots.ts`.
- Design:
  - Move the legacy `trashedAt` column `ALTER TABLE` check in `openChatSchema` before `CHAT_OPEN_SCHEMA_SQL` inside `BEGIN IMMEDIATE`.
  - Add idempotent derived indexes without bumping `user_version`: `chats_active_character_seq ON chats (characterId, seq) WHERE trashedAt IS NULL`, `memory_pages_chat_seq ON memory_pages (chatSeq, seq)`, and `memory_events_chat_seq ON memory_events (chatSeq, seq)`.
  - Remove unary `+` from `+characterId = ?` in character-scoped message search (`SRV1-8`) and update query comments in `memoryStore.ts`.
  - In `snapshots.ts` startup, unlink regular files matching `^\.resources-\d{8}T\d{9}Z-[0-9a-f]{8}\.sqlite\.tmp$` after `lstat`, then `syncDirSync` (`SRV2-3`).
- Tests & V6: Update `messageSearch.test.ts`, `chatStore.test.ts`, `structuredMemoryRoutes.test.ts`, `backups.chats.test.ts` (drop `chats_active_character_seq` before test `DROP COLUMN trashedAt`), `snapshots.test.ts`.

### 7. A2 — Server-Owned Character Trash & Stale Confirmation Guard (`VDL-1`, P1; `VDL-2`, P2) (_hard_)

Wave 2. No dependencies.

- Files: `shared/characters.ts`, `server/src/data/resourceStore.ts`, new `server/src/routes/characterTrash.ts`, new `server/src/data/characterTrashPurge.ts`, `server/src/app.ts`, `src/ts/storage/{resourceClient,resourceSync.svelte,characterStore.svelte,journalRecovery}.ts`, `src/ts/{characters,bootstrap}.ts`, `src/lang/en.ts`.
- Design:
  - Add `POST /api/character-trash/{trash,restore,delete}` with `x-resource-epoch` and `{ characterId, revision }`, returning 409 (`stale`, `notTrashed`, `generating`) or 412 (epoch mismatch); register admission and purge lifecycle in `app.ts`.
  - Implement transactional `changeCharacterTrash` and `expiredTrashedCharacters` mirroring Chat Trash. Make `trashTime` server-owned across `put`/batch/patch writes; reject generic deletion of already-trashed characters per Q1.
  - In `replaceAll()`, refresh retained character `trashTime` to server restore time before commit, matching `copyStagedChats()`.
  - Remove browser-clock expiry deletion from `maintainCharacters()` and `journalRecovery.ts`. Capture `{ characterId, epoch, revision, trashTime }` before the first permanent-delete confirmation and submit only that captured revision to the dedicated delete endpoint.
- Tests & V6: Update `characters.test.ts`, `bootstrap.journalRecovery.test.ts`, `resourceClient.test.ts`, `resourceSync*.test.ts`, `fakeResourceServer.ts`, `resourceClientMock.ts`, `resourceStore.test.ts`, `backups.snapshots.test.ts`; add `server/src/tests/characterTrash.test.ts` and `characterTrashPurge.test.ts`.

### 8. A3 — Disabled Messages & Multi-Candidate Safety (`VDL-35`, `HS1-1`, `HS1-6` P1; `HS1-2..5` P2) (_hard_)

Wave 2. No dependencies.

- Files: `shared/rerollCandidates.ts`, `shared/lore/activation.ts`, `server/src/prompt/memory/{hypav2,hypav3,supaMemory}.ts`, `server/src/prompt/{scripts,assemble,runner}.ts`, `server/src/jobs/{jobScope,runSetup}.ts`, `server/src/lua/bindings.ts`.
- Design:
  - `VDL-35` & `HS1-3`: Separate durable `room.message` existence from prompt-eligible history in HypaV2/V3 orphan cleanup and SupaMemory cursor resumption (resume at the first eligible successor when a durable cursor is disabled; keep `cursorMissing` only when genuinely deleted).
  - `HS1-1`: Add optional `target?: { messageId: string }` to `scripts.process`; pass `msg.chatId` and unfiltered source index from `assemble.ts` so `@@inject` never resolves filtered ordinals against `liveChat().message[i]`.
  - `HS1-2`: Filter `lorechat.message` via `eligibleHistory()` inside `shared/lore/activation.ts` before `searchMatch()` per Q3.
  - `HS1-4`: Keep valid `target.translation` in `selectCandidateChange()` even when `sourceHash` is stale.
  - `HS1-5` & `HS1-6`: Evaluate buffered and completed streamed alternatives sequentially in cloned detached scopes with private script/variable/metadata accumulators (never sharing `chatMetadataFor(job)`), discarding side effects and saving text-only candidates. When a browser plugin `editoutput` hook is registered, process selected reply only and omit extra candidates with an explicit notice per Q2.
- Tests & V6: Update `memoryAlgorithms.test.ts`, `hypaV3Parts*.test.ts`, `assemble.hypaMemory.test.ts`, `promptRunner.{stages,replies}.test.ts`, `lore.test.ts`, `chatStore.messages.test.ts`, `jobMetadataScope.test.ts`, `luaBindingsFences.test.ts`, `shared/tests/rerollCandidates.test.ts`.

### 9. C2 — OpenAI Retries, Standalone Budgets, Continuity & Usage (`TOK1-5`, `HS3-1/3/5/11/13/14/16/17`) (_hard_)

Wave 2. Depends on 2 (`C1` cleanup transport mode).

- Files: `server/src/llm/{shared,outer,requests,context}.ts`, `server/src/llm/openAI/{requests,responses}.ts`.
- Design:
  - `TOK1-5`: Propagate `noRetry: true` for HTTP 400/401/403/404/405/413/422 and permanent provider codes including `insufficient_quota`. Return `noRetry: true` failure with diagnostic partial text on buffered and SSE Responses `incomplete` per Q8.
  - `HS3-17`: Allocate cumulative standalone counters (64 tool calls, 65 generation POSTs per Q9) once in `start`, enforced via `tools.attempt` and wrapped transport dispatches (excluding status GETs and cleanup calls), latching fatal abort on exhaustion.
  - `HS3-3`: Include `reasoning.encrypted_content` on supported Responses reasoning models and preserve ordered reasoning/output items across buffered and SSE tool continuations.
  - `HS3-11/13/14/5/1/16`: Join all live tool text blocks with `"\n"` (`HS3-11`); invoke `applyAdditionalParameters` unconditionally in Responses (`HS3-13`); strip `temperature`/`top_p`/`logprobs` on active GPT-5 reasoning (`minimal !== none`, `HS3-14`); emit root `reasoning_effort` for DeepSeek V4 (`HS3-5`); translate `cachePoint` to `cache_control` on OpenRouter Chat (`HS3-1`); request `stream_options: { include_usage: true }` where supported on OpenAI Chat streaming and capture usage-only terminal chunks (`HS3-16`).
- Tests & V6: Update `llmProviderAdapters.test.ts`, `llmResponsesApi.test.ts`, `llmProviderAdapters.retries.test.ts`, `llmRequests.test.ts`, `llmRequests.jobs.test.ts`, `llmCharsetRetries.test.ts`.

### 10. B4 — Shared Popup Sessions, Escape Ownership, Layering & Drafts (`HS5-4..7`, `HS4-3`, `VDL-26b`) (_hard_)

Wave 2. No dependencies.

- Files: new `src/ts/gui/editorDrafts.svelte.ts`, new `src/lib/Others/UnsavedEditorDrafts.svelte`, `src/ts/{popupEditorSession.svelte,alertQueue,hotkey}.ts`, `src/ts/gui/dialogLayers.ts`, `src/lib/UI/GUI/{TextAreaInput,TextAreaResizable}.svelte`, `src/lib/Others/{PopupEditor,AlertComp,MemoPanel}.svelte`, `src/lib/Others/StructuredMemory/{StructuredMemoryPanel,PagesTab,TimelineTab,ThreadsTab,SettingsTab}.svelte`, `src/lib/ChatScreens/Chat.svelte`, `src/App.svelte`, `src/lang/en.ts`.
- Design:
  - Build `editorDrafts.svelte.ts` and App-mounted `UnsavedEditorDrafts.svelte` for tab-session dirty preservation, Copy, and Discard, plus shared `LeaveChoice` (`"stay" | "keep" | "discard"`).
  - Replace popup polling with explicit `PopupResult` settlement (`"accept" | "invalidate" | "unmount" | "supersede"`); keep X/scrim/Escape as `"accept"` when valid and preserve centrally when invalid, read-only, superseded, or unmounted per Q7. Wire `TextAreaInput` default adapter so all 103 sites are protected without boilerplate.
  - Unify paint `z-index` and Escape ownership in `dialogLayers.ts` (panels <=50 < plugin fullscreen 1000 < alert/parent alert 1100 < `PopupEditor` 1101 < alert above popup 1102 < restore notice 1110); consume one Escape per layer without falling through to Settings.
  - Block modified navigation hotkeys (`Ctrl+]`, `Ctrl+[`, `Ctrl+H`) while an editor layer owns focus (`HS4-3`). Wire `MemoPanel` and all four Structured Memory tabs to the shared leave guard and keep `SettingsTab` mounted read-only during temporary fences (`HS5-6`).
- Tests & V6: Update `stores.popupEditorSession.test.ts`, `alertQueue.test.ts`, `hotkey.test.ts`, `hotkey.dialogs.test.ts`, `TextAreaInput.svelte.test.ts`, `TextAreaResizable.svelte.test.ts`, `popupRowContext.svelte.test.ts`, `CharConfig.popupEditor.test.ts`, `AlertComp.test.ts`, `MemoPanel.test.ts`, `StructuredMemoryPanel.{pages,timeline,threads}.test.ts`, `Chat.test.ts`, `storesMock.ts`; add `editorDrafts.svelte.test.ts`, `dialogLayers.test.ts`, and Playwright `e2e/popupEditorLayers.spec.ts`.

### 11. A4 — History Epoch, Durability, Retention, Import & Inherit Atomicity (`HS2-1`, `HS2-7`, `VDL-3/4/12/13`) (_medium_)

Wave 3. No strict Wave 2 file overlap (runs cleanly alongside Wave 3).

- Files: `shared/chatHistory.ts`, `server/src/data/{chatHistoryStore,chatHistoryCapture,chatHistoryPass,chatTrashPurge}.ts`, `server/src/data/chatHistoryFile/validate.ts`, `server/src/routes/{chatHistory,structuredMemory}.ts`, `src/ts/checkpoints/chatHistory.svelte.ts`, `src/lib/Setting/Pages/Storage/StorageChatHistory.svelte`, `src/lang/en.ts`.
- Design:
  - `HS2-1`: Capture `admissionEpoch` on restore route entry before async work, require it in `restoreCapture()`, recheck after assembly, and pass `{ epoch: admissionEpoch }` to `applyChanges()`; return typed 409 `{ error: "epochMismatch" }`.
  - `VDL-3`: Explicitly set `PRAGMA synchronous = FULL` on both normal and `mode: "examine"` writable Chat History connections.
  - `VDL-12`: Re-read UI settings after the final yield in `chatHistoryPass.work()` (skip cleanup on failure) and recompute retention/cutoff after every yield in `purgeExpiredChats()`.
  - `VDL-4`: Preserve imported `pinned` values and enforce `MAX_PINNED_CHAT_HISTORY_CAPTURES` (200) per Q4.
  - `VDL-13`: Store and transactionally rotate an opaque generation token in `historyMeta`; require `?replace=1&generation=<token>` and verify it inside `history.install()` before DELETE.
  - `HS2-7`: In `server/src/routes/structuredMemory.ts` `/inherit`, commit inherited memory rows and chapters in one atomic transaction (or roll back/surface failure without marking rows inherited with missing chapters) so retries remain idempotent.
- Tests & V6: Update `chatHistory{Store,Routes,File,Retention,Pass}.test.ts`, `chatTrashPurge.test.ts`, `sqliteSynchronous.test.ts` (add Chat History coverage), `structuredMemoryRoutes.test.ts`, `chatHistory.test.ts`, `chatHistoryMock.ts`, `StorageChatHistory.test.ts`.

### 12. B1 — Plugin v3 Two-Tier Safe Writes, Lua Views & Lore Safety (`VDL-20/21/27/28`, `HS2-2..6`) (_hard_)

Wave 3. Depends on 7 (`A2`) and 8 (`A3`).

- Files: `src/ts/plugins/apiV3/{v3.svelte.ts,risuai.d.ts}`, new `src/ts/plugins/apiV3/pluginReadBaselines.ts`, `shared/plugins.ts` (add optional `allowLegacyUnsafeWrites?: boolean`), `src/ts/storage/{characterStore,chatStore}.svelte.ts`, `server/src/lua/bindings.ts`, `server/src/jobs/runSetup.ts`, `server/src/prompt/triggers.ts`, `src/lang/en.ts`.
- Design (per Q5):
  - Tier 1 (unconditional): Remove `{ ...chat, id: chatId }` substitution in `setChatToIndex` (`VDL-21`) and reject mismatched `char.chaId` in `setCharacterToIndex` (`HS2-2`) with zero opt-in bypass.
  - Read baselines & 3-way merge: Issue RPC-safe enumerable `__risuReadToken` (stripped before save) backed by a byte-budgeted host registry (`pluginReadBaselines.ts`), applying 3-way `(B, N, C)` character field diffs and baseline-aware chat reconciliation (`VDL-20`, `HS2-3`).
  - Tier 2 (default blocked + per-plugin opt-in): When `plugin.allowLegacyUnsafeWrites !== true`, physically block `setDatabase`/`setDatabaseLite` implicit deletion of omitted characters and baseline-less overwrites of existing records, logging a warning and showing a clear user notice pointing to Plugin Settings. Preserve `allowLegacyUnsafeWrites` as host-owned so plugins cannot self-escalate it via `setDatabase`.
  - Lua invocation view (`VDL-27`, `VDL-28`, `HS2-5`): Wrap live Lua runs in `withChatReadView` in `runSetup.ts` so `setChat`, `setChatRole`, `removeChat`, `cutChat`, `insertChat`, and `setFullChat` address captured IDs/anchors/baselines.
  - Lore (`HS2-4`, `HS2-6`): In `applyGlobalLoreChange`, verify changed fields against `before` on `set` (preserving independent field merges) and whole-entry `before` on `remove`; in `upsertLocalLoreBook`, preserve existing `id`, `folder`, and `bookVersion` on updates.
- Tests & V6: Update `hostApiChats.test.ts`, `hostApi.test.ts`, `v3SetDatabase.test.ts`, `getDatabaseDetached.test.ts`, `pluginContext.test.ts`, `pluginWorkIdle.test.ts`, `characterStore.test.ts`, `chatStore.recovery.test.ts`, `luaBindings*.test.ts`, `triggerRuntime.hostEffects.test.ts`. Verify Tier 1 block, Tier 2 default block, opt-in allow for the opted-in plugin only, and self-escalation refusal.

### 13. B2 — Wrong-Target UI P1s, Destructive Dialogs & Plugin Opt-In Toggle (`HS5-1/2/8`, `VDL-23`, `HS4-4`) (_medium_)

Wave 3. Depends on 10 (`B4`), and coordinates the `allowLegacyUnsafeWrites` field from 12 (`B1`).

- Files: `src/lib/Setting/Pages/PluginSettings.svelte`, `src/lib/SideBars/Scripts/TriggerV2List.svelte`, `src/lib/ChatScreens/Chat.svelte`, `src/lib/Others/OocPanel.svelte`, `src/ts/ooc/oocSession.svelte.ts`, `src/lib/Setting/Pages/Module/ModuleSettings.svelte`, `src/ts/setting/languageSettingsData.svelte.ts`, `src/lang/en.ts`.
- Design:
  - `HS5-1` & Q5 UI: Key `PluginSettings` rows by `recordValueIdentity(plugin)`, refactor `writeInstanceLocalKeys({ name, row }, keys)`, pass `popupEditorContext` with B4 draft preservation, and render the per-plugin `allowLegacyUnsafeWrites` toggle requiring a data-loss `alertConfirm` once before enabling.
  - `HS5-2`: Capture `{ owner, trigger: symbol, effect?: symbol, mode, base }` on TriggerV2 effect form open and revalidate on Save, preserving stale drafts via B4.
  - `VDL-23`: Replace the second message-removal yes/no prompt with explicit 3-way selection (`"cancel" | "one" | "suffix"`; `""`/Escape = `"cancel"`) against pre-captured IDs.
  - `HS4-4`: Introduce `captureOocRemoval(ref)` before confirmation and remove only captured IDs in `clearOocLog(plan)`.
  - `HS5-8`: Strictly match `"0"`/`"1"` in module export and generated index strings in language export; use the setting's `setValue` hook so `"translang"` is never written before workflow completion.
- Tests & V6: Update `PluginSettings.instances.test.ts`, `TriggerV2List.test.ts`, `Chat.test.ts`, `OocPanel.test.ts`, `oocSession.test.ts`, `ModuleSettings.share.test.ts`; add `src/ts/setting/languageSettingsData.svelte.test.ts`.

### 14. C3 — Gemini/Vertex Tools & Sibling Provider Adapters (`HS3-4/6/7/8/9/10/12/15`) (_medium_)

Wave 3. Depends on 2 (`C1` cleanup transport mode).

- Files: `server/src/llm/google.ts`, `server/src/llm/request.ts`, `server/src/llm/toolSchemas.ts`.
- Design:
  - `HS3-4` & `HS3-12`: Retain original ordered Gemini `functionCall` Parts, IDs, and `thoughtSignature` across simplified/standard buffered and streamed continuations even when `saveSignatures` is off; emit one object `functionResponse` (`{ data }` / `{ error }`) per call with echoed call ID.
  - `HS3-6/7/8/9/10/15`: Emit `options.num_predict` (Ollama), `max_tokens` + `model` + safe `[system, user]`/`[user]` `preamble` (Cohere), `params.max_length` + Stop cleanup `DELETE` via C1 transport (Horde), and `max_new_tokens=arg.maxTokens` / `truncation_length=db.maxContext` (OobaLegacy/Mancer); enforce Q9 `arg.maxTokens` precedence (additional params may only lower); exclude dedicated `LLMFormat.Mistral` from tool schema reservation.
- Tests & V6: Update `llmProviderAdapters.test.ts`, `llmProviderAdapters.retries.test.ts`, `llmLegacyFormats.test.ts`, `llmRequests.test.ts`, `toolSchemas.test.ts`.

### 15. C4 — Embedding & Translation Savings (`TOK2-4..7/9/10`, `TOK1-13`) (_medium_)

Wave 3. Depends on 8 (`A3`).

- Files: `server/src/prompt/embeddings.ts`, `server/src/prompt/memory/{hypav2,hypav3,hanurai}.ts`, `server/src/translation/runner.ts`, `src/ts/translator/translator.ts`, `shared/translation/historySlots.ts`, `src/ts/tokenizer.ts`, `src/ts/process/inputHooks.ts`.
- Design:
  - `TOK2-4..7`: Skip embedding/correction work when eligible candidates are empty; wire standard retrieval into `getCachedQueries`; deduplicate non-contextual batch misses while keeping contextual positions distinct; exclude HypaV2 details matching selected main paragraphs verbatim.
  - `TOK2-9/10`: Revalidate source hash at translation stage boundaries and abort superseded stored runs immediately on newer input; abort shared non-LLM translation producers when the last subscriber leaves regardless of `started` and block late cache writes.
  - `TOK1-13`: Add abortable `countTokensBatchInScope` (256 texts / 1 MiB chunks) and wire Draft/BTW history counting through `buildTranslatorHistory` and `inputHooks.ts`.
- Tests & V6: Update `embeddings.test.ts`, `memoryAlgorithms.test.ts`, `translate.{runner,pipeline}.test.ts`, `translateHtml{Workers,Lifetime}.test.ts`, `translatorHistorySlots.test.ts`, `tokenizer.test.ts`, `inputHooks.test.ts`.

### 16. D1-Tail — Lazy Locale Loading & Plugin Chat Paging (`NET2-1`, `NET2-4`) (_medium_)

Wave 4. Depends on 7 (`A2`), 12 (`B1`), 13 (`B2`).

- Files: `src/lang/index.ts`, `src/ts/bootstrap.ts`, `src/ts/setting/languageSettingsData.svelte.ts`, `src/ts/storage/journalRecovery.ts`, `src/ts/plugins/apiV3/v3.svelte.ts`.
- Design:
  - `NET2-1`: Keep `en.ts` static; dynamically import `cn`, `de`, `es`, `ko`, `vi`, `zh-Hant` with per-locale promise coalescing, failure eviction, latest-generation race guard, and `loadData` boot barrier.
  - `NET2-4`: Route hooked `getChats` through `withHeldChatPage(..., true, about)` and replace the `>32` missing whole-character fallback with 4-chat batched loading.
- Tests & V6: Add `src/lang/index.test.ts`; await locale switches in the 16 affected test suites; extend `hostApiChats.test.ts`, `getDatabaseDetached.test.ts`, `bootstrap.safeBoot.test.ts`; verify production chunk graph with `pnpm build`.

### 17. D4 — Safe Dead Code, 17.48 MB Gemma Payload & 50 i18n Keys (`DC1-5..9/12`, `DC2-1..3/5/8/9/11/14..16`) (_medium_)

Wave 4. Depends on 6 (`D3`), 15 (`C4`), 16 (`D1-Tail`). Always runs last in Phase 1.

- Deletions (14 files): `server/assets/token/gemma/tokenizer.json` (17,477,917 bytes), 7 orphan Svelte components (`GithubStars`, `EmotionBox`, `Message`, `NewGUI/Button`, `LazyPortal`, `PlaygroundRegex`, `SyntaxHighlightedTextarea`), 2 3D files (`3DLoader.svelte`, `threeload.ts`), 3 TS modules (`patchNote.ts`, `mutex.ts`, `voice.ts`), and `src/ts/process/group.ts` after removing dormant group UI/Auto Mode callers.
- Cleanup: Remove verified unused exports/types/locals/imports, `SizeStore.h`, empty `case "pip"`, and the exact verified 50 top-level i18n keys (342 property removals across 7 locale files).
- Guardrails (do not remove): `src/ts/process/memory/hypav3.ts` live modal/preset exports (`DC2-6`), delayed group callbacks before explicit archive guards (`DC2-5`, `DC1-2`), `convertPdfToImages`, `SizeStore.w`, and compatibility-gated items (`DC1-13..15`, `isGroupChat`, `progress`, persisted `"pip"`).
- Docs & ownership in the same change: Remove the 5 now-empty rules and `mutex` brace entry from `docs/structure/ownership.json`, and update the 7 affected guides (`app-shell`, `media-aux`, `ui-theming`, `scripts-triggers`, `chat-pipeline`, `characters-modules`, `chat-store`).
- Verification: `pnpm check:docs`, `pnpm build`, `tokenParity.test.ts`, `triggerDescPlaceholders.test.ts`, `stores.importOrder.test.ts`, `filesystemclient.test.ts`, and `memoryOracle.test.ts`.

### 18. Close-out — Integrated Verification & Guide Sync (_small_)

Wave 4 final step. Depends on 1 to 17.

- Run full repository gates on the integrated tree: `pnpm format:check`, `pnpm check`, `pnpm check:docs`, `pnpm check:tests`, bare `pnpm --silent test:agent`, `pnpm build`, and Playwright `e2e/popupEditorLayers.spec.ts`.
- Refresh affected architecture guides and `docs/structure/verified.json` for changed contracts.
- Retire this plan to `docs/archived-plan/README.md` and proceed to [Phase 2](audit-remediation-phase2-2026-12-02.md).

## Manual Checks

- Attempt initial server password setup and press Escape: setup is rejected, `/api/set_password` does not store an empty password, and a subsequent valid password succeeds.
- Enable a legacy plugin attempting `setDatabase` character omission: verify default block + user notice, then enable `allowLegacyUnsafeWrites` in `PluginSettings` after confirming the data-loss dialog and confirm isolation to that plugin only.
- Open `PopupEditor` inside a HypaV2 alert dialog and from Settings: verify popup sits above its parent alert, one Escape closes only the popup (never Settings underneath), and invalidated edits appear in `UnsavedEditorDrafts`.
- Cold-boot the built app in English and verify via Network/chunk graph that non-English locale chunks are not fetched until switched.
