# Browser-Server Transport Traffic Remediation Plan

Status: drafted 2026-12-09 at `04bd17562` from [transport-traffic-audit-2026-12-09.md](../reports/audits/codebase/transport-traffic-audit-2026-12-09.md) and the owner's 12 trade-off dispositions of 2026-12-09. Audited 2026-12-09 before its run ([transport-traffic-remediation-2026-12-09.md](../reports/audits/plan-runner/transport-traffic-remediation-2026-12-09.md)). Landed: 1 (`752ac39ad`), 2 (`9c8433d48`), 3 (`e78fc0982`), 4 (`c87bc93d7`), 5 (`137776287`), 6 (`e15c0239b`), 7 (`84710db49`), 8 (`361e65f92`), 9 (`3b69ac5e6`).

Sources: [transport-traffic-audit-2026-12-09.md](../reports/audits/codebase/transport-traffic-audit-2026-12-09.md), [found-issues.md](../backlog/found-issues.md), [deferred-work.md](../backlog/deferred-work.md), [archived-plan/README.md](../archived-plan/README.md), [self-host-server.md](../structure/self-host-server.md), [server-resources.md](../structure/server-resources.md), [server-generation.md](../structure/server-generation.md), [chat-store.md](../structure/chat-store.md), [chat-history.md](../structure/chat-history.md), [transforms.md](../structure/cbs-rendering/transforms.md), [assets.md](../structure/assets.md), [panel.md](../structure/structured-memory/panel.md), [diagnostics.md](../structure/diagnostics.md), and current sources (`compressedJson.ts`, `proxy.ts`, `chatCheckpoints.ts`, `chatHistory.ts`, `messageSearch.ts`, `translate.ts`, `characterTrash.ts`, `dataHealth.ts`, `diagnostics.ts`, `requestHistory.ts`, `storage.ts`, `tokens.ts`, `remoteCommands.ts`, `generations.ts`, `runner.ts`, `generationJobs.ts`, `shared/resources.ts`, `server/src/routes/resources.ts`, `server/src/data/chatStore.ts`, `chatStore.svelte.ts`, `resourceSync.svelte.ts`, `shared/transform.ts`, `server/src/routes/transform.ts`, `server/src/prompt/transform.ts`, `transformClient.ts`, `globalApi.svelte.ts`, `LazyFileSrc.svelte`, `AssetInput.svelte`, `CharConfig.svelte`, `ModuleMenu.svelte`, `ImageGenerationSettings.svelte`, `inlays.ts`, `bootstrap.ts`, `PlaygroundInlayExplorer.svelte`, `server/src/routes/structuredMemory.ts`, `structuredMemory.svelte.ts`, `StructuredMemoryPanel.svelte`, `PagesTab.svelte`, `Suggestion.svelte`, `ChatCheckpointsDialog.svelte`, `ChatHistoryDialog.svelte`, `assetLifecycle.ts`, `assetLifecycleClient.ts`, `storageController.svelte.ts`, `requestHistory.ts`, `ServerRequestHistory.svelte`, `eventFeed.ts`, `collector.ts`, `trafficMeter.ts`) read at `04bd17562`.

## Goal

Eliminate verified high-ROI wire-traffic waste across **Browser ↔ Self-Host Server** and repair the browser Traffic Meter diagnostics without disturbing deferred protocol boundaries:

- **Compress remaining HTTP JSON routes, stream-compress capture downloads, and restore `/hub-proxy/*` conditional caching (`T1-3`, `T1-4`, `T2-6`, `T2-9b`, `T2-9e` partial, Tier 3 routes):** apply `compressedJson` to omitted JSON routes while hardening `pickEncoding` `identity`/`q` negotiation, stream-compress `POST /api/chat-history/download` while keeping WAL-snapshot cleanup intact, and forward `If-None-Match` / `If-Modified-Since` in `/hub-proxy/*` so the browser's own revalidations of hub responses can get `304` instead of full bodies (no app code sends a validator itself; the saving depends on the hub's validators and was not measured against the live hub).
- **Suppress empty generation chunks and redundant `emitRecords` pushes (`T1-1`, `T2-9d`):** suppress unchanged complete display text in `readReply` _before_ incrementing `seq`, and skip re-sending unchanged `records.refs` and secondary `records.chats` revisions per open job socket.
- **Elide unchanged memory metadata on chat window paging and trim sync/meta escalation (`T2-1`, `T2-7c`, `found-issues.md`):** add revision-guarded `metaIfNotRevision` and explicit `omitAllMeta` support across `planWindow` / `loadChatWindow` / `ensureChatTailLoaded` / `readDetachedChatRows` (also fixing `loadChatWindow`'s body-vs-trash revision fence), omit character cards on `readCharacter(..., "listRefresh")`, and forward owned non-mirrored `applyHydration` revisions (`inlays`).
- **Enable warm `BackgroundDom` `/api/transform` confirmation and digest elision (`T1-5`):** record zero-emotion confirmed keys in `appliedEmotions` and allow `kind: "background"` targets to send `sourceDigest` instead of full sources.
- **Cut cold asset/preview bloat, global inlay wipeouts, hidden token counts, and auxiliary panel/dialog rereads (`T1-2`, `T2-2`, `T2-8a`, `T2-8c`, `T2-10`, Tier 3 dialogs & `N16`/`N17`/`N19`/`N20`):** pass `?w=256` thumbnail hints on small preview surfaces, replace global cross-tab `invalidateInlayCaches()` with missing-marker clearing, gate `CharConfig` field token counts on `shownTab === 0`, defer audio/video blob reads in `PlaygroundInlayExplorer`, query `?sceneBudget=only` for Structured Memory scene budget lines, avoid spurious `Suggestion` clears/reruns after unchanged reservations, trim cancel/no-op dialog reloads and `POST /api/assets/scan` echoes, add an oversized `no-store` preview cutoff, and skip empty `since === until` boot delta queries.
- **Make `trafficMeter.ts` match Chrome CDP attribution (`S8`):** classify `chatWindows`, `chatSummaries`, and `/api/ooc/answer` under `Chat`, drop local `/sw/*` and pre-aborted phantom uploads, weight mixed feed `change` frames by UTF-8 bytes, align SW zero-transfer cache-hit suppression with intercepted destinations, and drain pending timing entries on flush/teardown.

## Workflow

Slice sizes map to workflows as in prior plans: _small_ → `opus-lite`, _medium_ / _hard_ → `opus-workflow`.

- One slice is one session and one commit.
- Within each wave, slices own pairwise disjoint production and test file lists and can run concurrently in isolated worktrees under `/home/codex/worktrees/`:
  - **Wave 1 (parallel):** Slices 1, 2, 3, and 4 (`S1`–`S4`).
  - **Wave 2 (parallel, after Wave 1):** Slices 5, 6, 7, and 8 (`S5`–`S8`). (`S5` uses `S3`'s `applyHydration` `remoteOwners` forwarding cleanly.)
  - **Wave 3 (final, after Waves 1–2):** Slice 9 (`Close-out`).
- Identifiers below are lookup anchors; re-verify each cited location before editing (`STRUCTURE.md` protocol step 5). Audit decisions against the code before scheduling a `plan-runner` run ([docs/plan/README.md](README.md)).

## Current State

Verified against `04bd17562` (after `Windowed Chat Completion` landed):

1. **HTTP compression, capture stream download & `/hub-proxy/*` (`S1`):**
   - Twelve `200`-status JSON route families still call `c.json(...)` instead of [compressedJson](../../server/src/http/compressedJson.ts#L65): [chatCheckpoints.ts:47](../../server/src/routes/chatCheckpoints.ts#L47), [chatHistory.ts:416](../../server/src/routes/chatHistory.ts#L416), [messageSearch.ts:248](../../server/src/routes/messageSearch.ts#L248), [translate.ts:86](../../server/src/routes/translate.ts#L86), [characterTrash.ts:56](../../server/src/routes/characterTrash.ts#L56), [dataHealth.ts:28](../../server/src/routes/dataHealth.ts#L28), [diagnostics.ts:46](../../server/src/routes/diagnostics.ts#L46), [requestHistory.ts:165](../../server/src/routes/requestHistory.ts#L165), [storage.ts:1171](../../server/src/routes/storage.ts#L1171), [tokens.ts:167](../../server/src/routes/tokens.ts#L167), [remoteCommands.ts:181](../../server/src/routes/remoteCommands.ts#L181), [:216](../../server/src/routes/remoteCommands.ts#L216), and [generations.ts:564](../../server/src/routes/generations.ts#L564).
   - [`pickEncoding`](../../server/src/http/compressedJson.ts#L30) compares only `zstd`, `gzip`, and `*`, ignoring `identity` quality, accepting out-of-range numeric `q` values, and letting malformed bare `;q` keep `q = 1`.
   - `POST /api/chat-history/download` ([chatHistory.ts:508](../../server/src/routes/chatHistory.ts#L508)) emits an uncompressed `captureStream(...)` while holding a history WAL snapshot until `finish()`.
   - `/hub-proxy/*` ([proxy.ts:42](../../server/src/routes/proxy.ts#L42), [:604](../../server/src/routes/proxy.ts#L604), [:643](../../server/src/routes/proxy.ts#L643)) drops conditional headers `If-None-Match` and `If-Modified-Since`.
2. **Generation WS chunks & `emitRecords` (`S2`):**
   - `readReply` ([runner.ts:2773](../../server/src/prompt/runner.ts#L2773)) advances `seq` and calls `emitChunk` even when trimmed display `text` did not change, emitting `text: ""` chunks, while the client ([chatStore.svelte.ts:2627](../../src/ts/storage/chatStore.svelte.ts#L2627)) requires contiguous `held.seq === chunk.base`.
   - `emitRecords` ([generationJobs.ts:2780](../../server/src/jobs/generationJobs.ts#L2780)) calls `send(job, event)` unconditionally for `records.refs` and non-target `records.chats` even though `sendResource` ([generationJobs.ts:1268](../../server/src/jobs/generationJobs.ts#L1268)) already maintains per-socket `job.sentRecords` upon successful `sendSocket` admission.
3. **Windowed chat metadata, meta race & `listRefresh` (`S3`):**
   - `planWindow` ([server/src/data/chatStore.ts:2115](../../server/src/data/chatStore.ts#L2115)) omits only `memos` and `oocLog` (`OMISSIBLE_WINDOW_META`), still reading and billing all other `chats.meta` fields (`supaMemoryData`, `hypaV3Data`, etc.) against `budget` on every page read.
   - `readDetachedChatRows` ([chatStore.svelte.ts:9361](../../src/ts/storage/chatStore.svelte.ts#L9361)) discards metadata; `loadChatWindow` ([:9812](../../src/ts/storage/chatStore.svelte.ts#L9812), [:9891](../../src/ts/storage/chatStore.svelte.ts#L9891)) and `ensureChatTailLoaded` ([:9960](../../src/ts/storage/chatStore.svelte.ts#L9960), [:10000](../../src/ts/storage/chatStore.svelte.ts#L10000)) discard metadata when body revision is unchanged — and `loadChatWindow` currently compares against `issued = chatReadRevision(ref)` (which includes `trashRevisions`, see [found-issues.md:37](../backlog/found-issues.md#L37)) instead of `chatRevisions.get(key)`.
   - `ensureChatMetaLoaded` ([chatStore.svelte.ts:9687](../../src/ts/storage/chatStore.svelte.ts#L9687)) falls back to whole `loadChat(ref)` on `moved`, `readCharacter(id, "listRefresh")` ([resourceSync.svelte.ts:4894](../../src/ts/storage/resourceSync.svelte.ts#L4894)) requests full character bodies whose branch ignores them (`:4928`), and `applyHydration` ([resourceSync.svelte.ts:6260](../../src/ts/storage/resourceSync.svelte.ts#L6260)) ignores `remoteOwners` kinds.
4. **Background `/api/transform` confirmation & source elision (`S4`):**
   - `transformClient.ts` only attaches `knownKey` ([`:1267`](../../src/ts/parser/transformClient.ts#L1267)) for `simple` characters or `appliedEmotions` keys (never recording zero-emotion background results at [`:1416`](../../src/ts/parser/transformClient.ts#L1416)), while `elidesSource`/`wireTarget` ([:795](../../src/ts/parser/transformClient.ts#L795)), [shared/transform.ts](../../shared/transform.ts), and `parseTransformRequest` ([server/src/routes/transform.ts:166](../../server/src/routes/transform.ts#L166)) restrict `sourceDigest` elision to `kind === "message"`.
5. **Previews, global inlay invalidation, hidden `CharConfig` token counts & Inlay Explorer (`S5`):**
   - `LazyFileSrc.svelte:55` calls [`holdFileSrc`](../../src/ts/globalApi.svelte.ts#L297) with no thumbnail option, and `ImageGenerationSettings.svelte` ([:662](../../src/lib/Setting/Pages/ImageGenerationSettings.svelte#L662), [:742](../../src/lib/Setting/Pages/ImageGenerationSettings.svelte#L742), [:1141](../../src/lib/Setting/Pages/ImageGenerationSettings.svelte#L1141)) omits the `thumb` argument to `getCharImage`, while [`getThumbSrc`](../../src/ts/globalApi.svelte.ts#L317) already provides cached `256 | 512` variants with fallback.
   - `CharConfig.svelte:457` computes all three `/api/tokens/count` inputs regardless of `shownTab === 0` ([:655](../../src/lib/SideBars/CharConfig.svelte#L655)); `watchRemoteRecords` ([bootstrap.ts:344](../../src/ts/bootstrap.ts#L344)) calls `invalidateInlayCaches()` on every remote apply despite `setRemoteResourceOwner(RESOURCE_KIND.inlays, ...)` at `:169`; `PlaygroundInlayExplorer.svelte:37,195` eagerly reads unplayed audio/video blobs and remounts cards on selection toggles.
6. **Structured Memory session `contents` cache, `sceneBudget` & `Suggestion` reservations (`S6`):**
   - `startContentsRead` ([structuredMemory.svelte.ts:1430](../../src/ts/process/structuredMemory.svelte.ts#L1430)) deletes the settled flight immediately, causing tab switches (`PagesTab` / `FactsTab` / `CoverageTab`) to reread unchanged `/contents`; `PagesTab.svelte:1248` re-fetches the full Scene record with `?sceneBudget=1` ([server/src/routes/structuredMemory.ts:1221](../../server/src/routes/structuredMemory.ts#L1221)) just for budget lines.
   - `Suggestion.svelte:280,307` clears stored `suggestMessages` and regenerates suggestions whenever any `localSends` reservation completes, including OOC (`oocSession.svelte.ts:384`) and non-mutating prompt previews (`process/index.svelte.ts:75`).
7. **Dialogs, compact scan `202`, preview size cutoff & `eventFeed` shortcut (`S7`):**
   - `ChatCheckpointsDialog.svelte:140` refreshes in `finally` on cancelled prompts; `ChatHistoryDialog.svelte:153,195` reloads captures on `saveFile()`, cancelled `remove()`, and local pin/delete updates; `assetLifecycle.ts:165` echoes the prior report in `202` and `:95` serves oversized `no-store` PNG originals; `storageController.svelte.ts:236,244` discards the row returned by `updateSnapshot` ([resourceClient.ts:837](../../src/ts/storage/resourceClient.ts#L837)); `ServerRequestHistory.svelte:201,308` reloads shares and clears `detailCache` on filter changes without aborting collapsed GETs (`requestHistory.ts:108`); `eventFeed.ts:401` issues an empty `listChanges` when `since === helloCursor`.
8. **Traffic Meter discrepancies (`S8`):**
   - `readDetail` ([trafficMeter.ts:240](../../src/ts/diagnostics/trafficMeter.ts#L240)) ignores `chatWindows`/`chatSummaries`; `CHAT_PREFIXES` (`:132`) omits `/api/ooc/`; worker-local `/sw/*` (`:324`) and pre-aborted fetches (`collector.ts:382`) count phantom uploads; `meterFetch` (`:283`) reads only `init?.body` and drops `Request` bodies; `meterFeedFrame` (`:439`) uses `.length` rather than UTF-8 bytes; `workerAnswers` (`:388`) suppresses page `/api/asset/*` cache-hit counts regardless of `sw.js:58` destination gating; and `flushTraffic` / `endMetering` (`:615, :591`) omit `observer?.takeRecords()`.

## Decisions

### D1 (`S1` — HTTP `compressedJson`, `pickEncoding`, streamed capture export & `/hub-proxy/*` validators)

- **Harden `pickEncoding` (`server/src/http/compressedJson.ts`):**
  - Reject bare `;q` without `=value` and non-finite or out-of-range (`q < 0 || q > 1`) quality numbers by treating that entry's quality as `0`.
  - Resolve `identity = quality.get("identity") ?? wildcard` (defaulting to `1` when neither `identity` nor `*` appears, while still returning `null` instead of `406` when `identity === 0` and neither `zstd` nor `gzip` is positive per RFC 9110 §12.1 comment). Return `null` when `identity > Math.max(zstd, gzip)`; otherwise pick `"zstd"` when `zstd > 0 && zstd >= gzip`, else `"gzip"` when `gzip > 0`, else `null`.
- **Switch omitted `200 | 202` JSON routes to `compressedJson(c, ...)`:**
  - Update `c.json(...)` on `200 | 202` payloads in `chatCheckpoints.ts` (list), `chatHistory.ts` (`captures` listing), `messageSearch.ts`, `translate.ts` (HTTP body only — keep `4xx/5xx` error replies on `c.json(...)`), `characterTrash.ts` (preserving full-card adoption payload per owner Disposition #4), `dataHealth.ts` (scan report), `diagnostics.ts` (report GET), `requestHistory.ts` (summaries & shares), `storage.ts` (`/api/assets/missing`), `tokens.ts` (`/api/tokens/encode`), `remoteCommands.ts` (pickup & terminal status), and `generations.ts` (status).
- **Stream-compress `POST /api/chat-history/download` (`server/src/routes/chatHistory.ts`):**
  - Set `Vary: Accept-Encoding` on capture downloads and negotiate `encoding = pickEncoding(c.req.header("accept-encoding"))`.
  - When `encoding` is `"zstd"` or `"gzip"`, stream chunks from `capture.json(...)` through `zlib.createZstdCompress({ params: { [zlib.constants.ZSTD_c_compressionLevel]: 1 } })` or `zlib.createGzip({ level: 1 })` wrapped in a backpressure-respecting `ReadableStream<Uint8Array>` with `Content-Type: application/json; charset=utf-8` and `Content-Encoding: <encoding>`. Keep the existing idempotent finalizer ([chatHistory.ts:466](../../server/src/routes/chatHistory.ts#L466)) and connect compressor completion, error, and cancellation to it, destroying the compressor cleanly on stream completion, cancel, compressor error, abort, or timer expiry so the WAL history snapshot and active-transfer slot never leak. Leave `/api/backups/export` uncompressed (Disposition #8).
- **Forward `/hub-proxy/*` conditional headers (`server/src/routes/proxy.ts`):**
  - Add `"if-none-match"` and `"if-modified-since"` to `hubRequestHeaders`, keeping existing redirect bounds, stripped hub response headers, representation headers (`Content-Type`, `ETag`, `Last-Modified`, `Cache-Control`), and `nullBodyStatuses` (`304` null body).
  - This forwards the browser's own revalidations: no app caller sets a validator (`characterCards.ts` and `RealmHubIcon.svelte` use default-cache fetches and images, and `public/sw.js` does not intercept hub URLs), so it saves bytes only when the hub sends `ETag` / `Last-Modified` and the browser revalidates.

### D2 (`S2` — Unchanged display `chunk` suppression & per-socket `emitRecords` dedupe)

- **Suppress unchanged complete display chunks (`server/src/prompt/runner.ts`):**
  - In `readReply` (`runner.ts:2762`), track `let lastEmittedText: string | undefined` (initially `undefined`). Keep `lastChunk`, `options.onRaw?.(result)`, `trimUntilPunctuation`, `chunkResult`, and `text = (options.prefix + result).trim()` running on every update so raw token stats and final values stay exact.
  - Only when `!options.quiet && text !== lastEmittedText` increment `seq += 1`, set `lastEmittedText = text`, and call `options.emitChunk(text, seq)`. Legitimate truncations that alter `text` (including trimming back down to `""` when non-empty text was previously emitted) still allocate a contiguous `seq` and emit, preserving `held.seq === chunk.base` at `chatStore.svelte.ts:2627`.
- **Per-socket revision dedupe in `emitRecords` (`server/src/jobs/generationJobs.ts`):**
  - In `emitRecords` (`generationJobs.ts:2780`):
    - For each `ref` in `records.refs`: call `recordEvent` and `track(...)` as today; when `event` is produced, serialize once (`JSON.stringify(event)` / byte length) and send only to open sockets in `allSockets(job)` where `job.sentRecords.get(ws)?.get(key) !== event.revision` via `sendResource(job, ws, event, text, bytes)` (which records `job.sentRecords` only when `sendSocket` returns `true`), still appending `receiptOf(event)` to `receipts` once.
    - For each non-target secondary `ref` in `records.chats` (`ref.characterId !== job.context.characterId || ref.id !== job.context.chatId`): maintain a `WeakMap<WebSocket, Map<string, string>>` (`sentChatStreaming`) recording `JSON.stringify(event.streaming ?? null)` when `sendResource` returns `true`. Skip delivery to a socket `ws` only when both `job.sentRecords.get(ws)?.get(key) === event.revision` and `sentChatStreaming.get(ws)?.get(key) === JSON.stringify(event.streaming ?? null)` match. Reconnected sockets allocate a new `WebSocket` object so state resets automatically. Defer `T2-9c` (owner 3 s feed-body suppression) and `permessage-deflate` (Disposition #7).

### D3 (`S3` — Revision-guarded `chatWindows` metadata omission & `listRefresh`)

- **Extend `ChatWindowRequest` / `ChatWindowReadResult` (`shared/resources.ts`, `server/src/routes/resources.ts`, `server/src/data/chatStore.ts`):**
  - Add optional `omitAllMeta?: boolean` and `metaIfNotRevision?: string` to `ChatWindowRequest`, and optional `metaOmitted?: boolean` to the non-null `ChatWindowReadResult` variant. Validate both request fields in `server/src/routes/resources.ts` (`typeof ... === "boolean"`, `typeof ... === "string" && ...length <= 256` and non-empty).
  - In `planWindow` (`server/src/data/chatStore.ts:2115`), compute `const revision = tokens.token(row.seq, row.revision)` and `const skipAllMeta = request.omitAllMeta === true || (request.metaIfNotRevision !== undefined && request.metaIfNotRevision === revision)`. When `skipAllMeta` holds, set `bytes = 0` before admitting message rows (reading and billing **no** `chats.meta` fields such as `supaMemoryData` or `hypaV3Data`), select only `trashedAt`, `memoCount`, and `oocCount`, and return `data: { message: messages } as Chat`, `omittedMeta: []`, and `metaOmitted: true`. When `skipAllMeta` is false, keep today's `OMISSIBLE_WINDOW_META` behavior unchanged.
- **Client `chatStore.svelte.ts` adoption & bug fix:**
  - `readDetachedChatRows` (`:9361`): send `omitAllMeta: true`.
  - `loadChatWindow` (`:9803`): capture `issued = chatReadRevision(ref)` (to fence concurrent notices/stale answers at `:9830`) and `issuedBody = chatRevisions.get(key) ?? null`; include `...(issuedBody !== null ? { metaIfNotRevision: issuedBody } : {})` alongside `omitMeta` / `omitHeavyMeta`; call `installChatTrashState(ref, answer.revision, answer.trashedAt)`; fence metadata installation on `const sameBody = answer.revision === issuedBody`: if `!sameBody`, reject `return false` if `answer.metaOmitted` were ever true, otherwise replace held metadata fields (omitting `answer.omittedMeta`) and call `recordChatInstall(key)`. When `sameBody` is true, keep held metadata and `state?.omittedMeta ?? []`. (This closes the open `found-issues.md:37` trash-revision metadata-staleness bug.)
  - `ensureChatTailLoaded` (`:9930`): capture `issuedBody = chatRevisions.get(key) ?? null` alongside `latest`, pass `...(issuedBody !== null ? { metaIfNotRevision: issuedBody } : {})`, and retry if `!sameRevision && answer.metaOmitted`.
  - `chatRefreshWindow` (`:8258`) and `readDeferredChat` do **not** pass `metaIfNotRevision` (deferred reloads discard dirty local metadata at the same server revision).
  - `ensureChatMetaLoaded` (`:9661`) is unchanged: on `"moved"` or revision/work drift it keeps today's whole `loadChat(ref)` fallback (see Not In This Plan).
- **`resourceSync.svelte.ts` `listRefresh` & owned hydrations:**
  - In `readCharacter(id, purpose)` (`:4894`), request `[]` in `readRefs` refs when `purpose === "listRefresh"` (`purpose === "hydrate"` stays unchanged), retaining all generation, write-serial, `writingCharacters`, `chatOwnerToken`, `parkedListRefresh`, and `keepPendingOrder: true` guards.
  - In `applyHydration` (`:6260`), forward `remoteOwners.has(record.kind)` records via `runOwner(record.kind, (owner) => owner.apply(record.id, record.revision))` and return `true`.

### D4 (`S4` — `BackgroundDom` `knownKey` & `sourceDigest` elision)

- Record zero-emotion confirmed results in the existing `appliedEmotions` set in `src/ts/parser/transformClient.ts` (same `MAX_APPLIED` cap and the same reset): beside today's `answered.emotions.length > 0` branch (`:1416`), add `answered.key` when `char.type !== "simple" && current && answered.emotions.length === 0`, so the unchanged `:1267` check (`char.type === "simple" || appliedEmotions.has(entry.key)`) attaches `knownKey` for them too. Update the set's comment to say it holds the keys whose emotions this tab applied or confirmed empty.
- Enable `kind: "background"` in `elidesSource` and `wireTarget` (`transformClient.ts:790-810`), `shared/transform.ts`, and `parseTransformRequest` (`server/src/routes/transform.ts:166-188`), preserving `target.kind` instead of rewriting `"background"` to `"message"`. In `server/src/prompt/transform.ts`, verify digest-only `background` targets probe cache keys identically and reply `needSource: true` on miss without running without source.
- No legacy-server fallback: the client is served by the server it talks to, and an open tab of a newer build meets an older server only after a downgrade (see Limitations).

### D5 (`S5` — Preview `?w=256` thumbnails, targeted inlay invalidation, `CharConfig` tab-0 token gate & lazy Explorer media)

- Add optional `{ thumbnailSize?: 256 | 512 }` to `holdFileSrc` (`src/ts/globalApi.svelte.ts:297`): when `canUseDirectAssets()` holds, return the direct `?w=<size>` URL `getThumbSrc` builds (no release needed, as for direct originals today); otherwise keep today's original hold. A held preview is then never a workerless variant from `getThumbSrc`'s 256-entry blob cache, which revokes evicted URLs regardless of mounted holders (`globalApi.svelte.ts:173`, `:345`). Add `thumbnailSize?: 256 | 512` to `LazyFileSrc.svelte` and pass `thumbnailSize={256}` at small preview call sites (`AssetInput.svelte:118`, `CharConfig.svelte:857`, `CharConfig.svelte:1083`, `ModuleMenu.svelte:459`). Pass `256` as the 3rd argument to `getCharImage(..., "plain", 256)` for the three small image tiles in `ImageGenerationSettings.svelte` (`:662, :742, :1141`), keeping full-size viewers and generation inputs on full originals.
- Gate `CharConfig.svelte:457` token-count effect on `shownTab === 0` so opening Character Settings onto Display/Lore/Scripts triggers `0` `/api/tokens/count` uploads until tab `0` is displayed.
- Export `clearMissingInlayCache()` from `src/ts/process/files/inlays.ts` (clearing `missingIds` only without discarding `metaCache` or `mediaObjectUrls`) and call it in `watchRemoteRecords` (`src/ts/bootstrap.ts:344-356`) instead of `invalidateInlayCaches()`, keeping `noteRemoteInlay`, `reconcileInlays`, and full reset `invalidateInlayCaches()` intact.
- In `PlaygroundInlayExplorer.svelte`, defer `audio` and `video` `getPreviewURL(id)` blob reads until an explicit card action (`loadedMediaIds` `SvelteSet`), remove `{#key selection.has(id)}`, and keep `image` preview loading behavior unchanged (retaining URL revocation on delete/destroy).

### D6 (`S6` — Structured Memory `?sceneBudget=only` & `Suggestion` input check)

- Add `?sceneBudget=only` on `GET .../records/pages/:recordId` in `server/src/routes/structuredMemory.ts:1221` for scene records, returning `c.json({ revision: record.revision, sceneBudget: sceneBudget ?? null })` without re-transmitting the page body; keep `?sceneBudget=1` unchanged.
- In `src/ts/process/structuredMemory.svelte.ts`, add `readStructuredMemorySceneBudget(ref, id, options)` calling `?sceneBudget=only` and use it in `PagesTab.svelte:1248`. Settled `/contents` results are not cached across tab switches (see Not In This Plan); the existing in-flight coalescing in `startContentsRead` stays as it is.
- In `src/lib/ChatScreens/Suggestion.svelte`, keep a per-chat in-memory snapshot (`preSendKey`) owned by each reservation the component saw start: on `sendStarted(ref)`, record the inputs the suggestion prompt is built from (`:204`: the last ten messages with their ids and content, the character, persona, model, and prompt settings) and the prior `suggestMessages`, and hide that chat's suggestions in component state instead of clearing them. Both places that clear today, the `sendStarted` handler (`:280-320`) and the background-send effect (`:358`), skip the stored clear for a chat whose active reservation owns such a snapshot, whichever chat is selected; the effect keeps clearing every reserved chat without one (a chat loaded after its reservation began, for one). On `sendEnded(ref)`, if the inputs still match `preSendKey` and the prior suggestions are non-empty, show them again with zero LLM calls and zero chat writes; otherwise clear the stored suggestions and fetch fresh ones, as today.

### D7 (`S7` — Dialog/controller refresh trimming, compact scan `202`, oversized preview cutoff & `eventFeed` shortcut)

- `ChatCheckpointsDialog.svelte:140`: return `null` from cancelled prompt callbacks so `act` runs `refresh()` in `finally` only when a checkpoint action actually dispatched (or threw after dispatch).
- `ChatHistoryDialog.svelte:153,195`: pass `{ reload?: boolean }` in `act` so `saveFile()`, cancelled `remove()` confirms, and clean local `togglePin()` / `remove()` row updates skip full 2-page capture reloads while keeping reloads after `newChat`, `restore`, or non-`ok` refusals.
- `server/src/routes/assetLifecycle.ts`, `src/ts/storage/assetLifecycleClient.ts`, `src/lib/Setting/Pages/Storage/storageController.svelte.ts`:
  - Support `POST /api/assets/scan?compact=1` returning `202` `{ running, version }` (`startStorageScanCompact()`), leaving default `POST /api/assets/scan` unchanged; in `storageController.svelte.ts`, update `report.running` in place and fetch `readStorageReport()` only if `version` changed or `!running`.
  - Apply the returned `BackupSnapshotInfo` directly into `this.snapshots` inside `pin()` and `saveLabel()` (`storageController.svelte.ts:236,244`).
  - Cap unthumbnailed fallback streams in `GET /api/assets/preview/:hex` (`assetLifecycle.ts:95`) at `256 KiB` (`413` JSON refusal when `thumbnail.kind !== "webp" && stat.size > 256n * 1024n`), letting `StorageAssetPreview.svelte` show its icon fallback without downloading multi-MB `no-store` originals or leasing the asset.
- `src/ts/network/requestHistory.ts:108` & `src/lib/Others/RequestLogs/ServerRequestHistory.svelte:201,308`: accept `{ signal?: AbortSignal }` in `readRequestHistory`, stop reloading global shares and clearing `detailCache` on `thisChat`/`jobId` filter toggles (keep share reloads on mount, explicit refresh, share/unshare, and `deleteAll`), and abort collapsed/unmounted in-flight detail GETs.
- `src/ts/network/eventFeed.ts:401`: skip `listChanges` when `since === helloCursor`, proceeding straight to `listRevisions`.

### D8 (`S8` — Traffic Meter & `collector.ts` accuracy)

- In `src/ts/diagnostics/collector.ts` `wrapFetch`: before invoking `window.fetch`, resolve the signal the request will use the way `describeFetch` already does (`collector.ts:325`: the `Request`'s signal, replaced by `init.signal` whenever that is not `undefined`, an explicit `null` included), set `preAborted` from its `aborted`, and suppress `meterFetch` when `preAborted` is true. A failure in this preparation never prevents the dispatch.
- In `src/ts/diagnostics/trafficMeter.ts`:
  - Add `chatWindows` and `chatSummaries` checks to `readDetail` (`:240`).
  - Add `"/api/ooc/"` to `CHAT_PREFIXES` (`:132`).
  - Ignore `/sw/register/`, `/sw/check/`, `/sw/init` in `meterFetch` (`0` network bytes).
  - Use `utf8ByteLength(...)` in `meterFeedFrame` (`:439-441`) for mixed `change` frames.
  - In `meterEntry`, tell page fetches of `/api/asset/*` from worker-answered element loads by the Resource Timing entry's `initiatorType`: `fetch` and `xmlhttprequest` requests have an empty destination, which `public/sw.js:58` never intercepts, so their zero-transfer entries are real cache hits and count under `cached`; the `workerAnswers` suppression applies only to the other initiator types. No URL/time correlation state is added.
  - Drain pending `observer?.takeRecords()` entries in `flushTraffic()` and before `observer?.disconnect()` in `endMetering()`.

## Slices

### 1. S1 — Harden `pickEncoding`, Compress Omitted HTTP Routes, Stream Capture Downloads & Forward `/hub-proxy/*` Validators (_medium_)

Wave 1. Implements D1.

- Files:
  - `server/src/http/compressedJson.ts`
  - `server/src/routes/chatCheckpoints.ts`
  - `server/src/routes/chatHistory.ts`
  - `server/src/routes/messageSearch.ts`
  - `server/src/routes/translate.ts`
  - `server/src/routes/characterTrash.ts`
  - `server/src/routes/dataHealth.ts`
  - `server/src/routes/diagnostics.ts`
  - `server/src/routes/requestHistory.ts`
  - `server/src/routes/storage.ts`
  - `server/src/routes/tokens.ts`
  - `server/src/routes/remoteCommands.ts`
  - `server/src/routes/generations.ts`
  - `server/src/routes/proxy.ts`
- Implement:
  - D1: `pickEncoding` `identity` and `[0, 1]`/`q` validation; `compressedJson` on all listed `200 | 202` JSON responses preserving error statuses and headers; bounded `zstd`/`gzip` streaming adapter with idempotent `finish()` / WAL-snapshot release on `POST /api/chat-history/download`; `"if-none-match"` and `"if-modified-since"` allowlist forwarding in `/hub-proxy/*`.
- Tests & V6:
  - Add V6-failing-first cases in `server/src/tests/resourceCompression.test.ts` (`pickEncoding` `identity;q=1, gzip;q=0.1` & bare `gzip;q`, plus >32 KiB `compressedJson` coverage on `/api/assets/missing`), `server/src/tests/chatHistoryRoutes.test.ts` (`captures` compressed + `download` `zstd`/`gzip` decoded parity + abort WAL snapshot release), `server/src/tests/proxy.test.ts` (`If-None-Match` / `If-Modified-Since` forwarding & `304` null body), and route compression assertions across `chatCheckpoints.test.ts`, `messageSearch.test.ts`, `translate.test.ts`, `characterTrash.test.ts`, `dataHealth.test.ts`, `diagnostics.test.ts`, `requestHistoryRoutes.test.ts`, `tokens.test.ts`, `remoteCommands.test.ts`, and `generations.test.ts`.
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent server/src/tests/resourceCompression.test.ts server/src/tests/chatHistoryRoutes.test.ts server/src/tests/proxy.test.ts server/src/tests/chatCheckpoints.test.ts server/src/tests/messageSearch.test.ts server/src/tests/translate.test.ts server/src/tests/characterTrash.test.ts server/src/tests/dataHealth.test.ts server/src/tests/diagnostics.test.ts server/src/tests/requestHistoryRoutes.test.ts server/src/tests/tokens.test.ts server/src/tests/remoteCommands.test.ts server/src/tests/generations.test.ts`.

### 2. S2 — Suppress Unchanged Streaming `chunk`s & Deduplicate `emitRecords` Per Socket (_medium_)

Wave 1. Implements D2.

- Files:
  - `server/src/prompt/runner.ts`
  - `server/src/jobs/generationJobs.ts`
- Implement:
  - D2: suppress unchanged complete trimmed `text` in `readReply` before advancing `seq` (preserving legitimate shrinking/truncations, raw token callbacks, and final metadata); track delivered `job.sentRecords` (and `sentChatStreaming` for secondary chats) in `emitRecords` per open `WebSocket`, updating tracking only when `sendSocket` accepts the frame and keeping callback `receipts` intact.
- Tests & V6:
  - Add V6-failing-first cases in `server/src/tests/promptRunner.replies.test.ts` (punctuation-trimmed repeat values allocate no `seq` or `text: ""` emitChunk, while truncation shrinking back down emits normally with contiguous `seq`) and `server/src/tests/generationJobs.events.test.ts` (same-revision explicit `records.refs` and secondary `records.chats` pushes skipped on sockets that already received that revision/streaming state, resent after reconnect, and receipts preserved).
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent server/src/tests/promptRunner.replies.test.ts server/src/tests/generationJobs.events.test.ts`.

### 3. S3 — Revision-Guarded Window Metadata Omission & `listRefresh` Cleanup (_hard_)

Wave 1. Implements D3 (and closes `found-issues.md:37`).

- Files:
  - `shared/resources.ts`
  - `server/src/routes/resources.ts`
  - `server/src/data/chatStore.ts`
  - `src/ts/storage/chatStore.svelte.ts`
  - `src/ts/storage/resourceSync.svelte.ts`
- Implement:
  - D3: `omitAllMeta` and `metaIfNotRevision` validation and `planWindow` budget/SQL omission (`metaOmitted: true`); `readDetachedChatRows` `omitAllMeta: true`; `loadChatWindow` & `ensureChatTailLoaded` `metaIfNotRevision` backed by `chatRevisions.get(key)` (fixing `found-issues.md:37`); `readCharacter(..., "listRefresh")` omitting full character reads; `applyHydration` forwarding `remoteOwners` updates.
- Tests & V6:
  - Add V6-failing-first cases in `server/src/tests/chatWindowEfficiency.test.ts` (`metaIfNotRevision` matching vs mismatched revisions with 2 MiB `supaMemoryData`/`hypaV3Data`, and `omitAllMeta: true`), `src/ts/storage/tests/chatWindowClient.test.ts` (`loadChatWindow` same-revision paging omits metadata, trash-revision bump alone does not block body metadata install, `ensureChatTailLoaded` retry on `metaOmitted`, and `readDetachedChatRows` `omitAllMeta`), `src/ts/storage/tests/resourceSyncRefresh.test.ts` (`listRefresh` requests `[]` item refs while retaining fences), and `src/ts/storage/tests/resourceSyncHydration.test.ts` (`applyHydration` notifies `remoteOwners`).
- Focused run: `pnpm check` and `pnpm --silent test:agent server/src/tests/chatWindowEfficiency.test.ts src/ts/storage/tests/chatWindowClient.test.ts src/ts/storage/tests/resourceSyncRefresh.test.ts src/ts/storage/tests/resourceSyncHydration.test.ts`.

### 4. S4 — Enable `BackgroundDom` `knownKey` Confirmation & `sourceDigest` Elision (_medium_)

Wave 1. Implements D4.

- Files:
  - `shared/transform.ts`
  - `server/src/routes/transform.ts`
  - `server/src/prompt/transform.ts`
  - `src/ts/parser/transformClient.ts`
- Implement:
  - D4: record settled `emotions.length === 0` results in `appliedEmotions` in `transformClient.ts`; extend `sourceDigest` elision and server validation/cache probes to `kind === "background"` preserving target `kind`, emotion application, `ReadGuard`, and `needSource` full-source retry.
- Tests & V6:
  - Add V6-failing-first cases in `server/src/tests/transform.test.ts`, `server/src/tests/transformService.sourceDigest.test.ts` (background `sourceDigest` hit returning `same` and miss returning `needSource` without executing), and `src/ts/parser/tests/transformClient.test.ts` (warm `A → B → A` `background` transform sends `knownKey` + `sourceDigest`, and retries on `needSource`).
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent server/src/tests/transform.test.ts server/src/tests/transformService.sourceDigest.test.ts src/ts/parser/tests/transformClient.test.ts`.

### 5. S5 — Preview Thumbnails, Targeted Inlay Invalidation, `CharConfig` Tab-0 Gate & Lazy Explorer Media (_medium_)

Wave 2 (depends on S3 for `applyHydration` `remoteOwners` forwarding). Implements D5.

- Files:
  - `src/ts/globalApi.svelte.ts`
  - `src/lib/UI/GUI/LazyFileSrc.svelte`
  - `src/lib/ChatScreens/AssetInput.svelte`
  - `src/lib/SideBars/CharConfig.svelte`
  - `src/lib/Setting/Pages/Module/ModuleMenu.svelte`
  - `src/lib/Setting/Pages/ImageGenerationSettings.svelte`
  - `src/ts/process/files/inlays.ts`
  - `src/ts/bootstrap.ts`
  - `src/lib/Playground/PlaygroundInlayExplorer.svelte`
  - `src/ts/tests/bootMocks.ts` (its inlay double types the whole module, so the new export must be added there)
- Implement:
  - D5: `holdFileSrc` `{ thumbnailSize }` (direct `?w=` URL only when `canUseDirectAssets()`, today's original hold otherwise); `LazyFileSrc` `thumbnailSize={256}` at `AssetInput`, `CharConfig`, `ModuleMenu`; `getCharImage(..., "plain", 256)` in `ImageGenerationSettings`; `shownTab === 0` token-count gate in `CharConfig`; `clearMissingInlayCache()` in `bootstrap.ts` `watchRemoteRecords`; explicit click-to-load `audio`/`video` cards without `{#key selection.has(id)}` in `PlaygroundInlayExplorer`.
- Tests & V6:
  - Add V6-failing-first cases across `src/ts/globalApiThumbnails.test.ts`, `src/lib/UI/GUI/LazyFileSrc.test.ts` / `LazyFileSrcHold.test.ts`, `src/lib/SideBars/CharConfig.emotions.test.ts` (emotion thumbnails use `?w=256` and non-0 initial tab performs 0 token counts until tab 0 opens), `src/lib/Setting/Pages/Module/ModuleMenu.assets.test.ts`, `src/lib/Setting/Pages/ImageGenerationSettings.test.ts`, `src/ts/process/files/tests/inlays.test.ts` (`clearMissingInlayCache` keeps `metaCache` warm while clearing `missingIds`), and `src/lib/Playground/PlaygroundInlayExplorer.test.ts` (mounted unplayed audio/video performs 0 blob reads until requested; selection toggle preserves loaded URLs).
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent src/ts/globalApiThumbnails.test.ts src/lib/UI/GUI/LazyFileSrc.test.ts src/lib/UI/GUI/LazyFileSrcHold.test.ts src/lib/SideBars/CharConfig.emotions.test.ts src/lib/Setting/Pages/Module/ModuleMenu.assets.test.ts src/lib/Setting/Pages/ImageGenerationSettings.test.ts src/ts/process/files/tests/inlays.test.ts src/lib/Playground/PlaygroundInlayExplorer.test.ts`.

### 6. S6 — Structured Memory `?sceneBudget=only` & `Suggestion` Input Guard (_medium_)

Wave 2 (disjoint from Wave 1 and Wave 2 siblings). Implements D6.

- Files:
  - `server/src/routes/structuredMemory.ts`
  - `src/ts/process/structuredMemory.svelte.ts`
  - `src/lib/Others/StructuredMemory/PagesTab.svelte`
  - `src/lib/ChatScreens/Suggestion.svelte`
- Implement:
  - D6: `?sceneBudget=only` route mode and `readStructuredMemorySceneBudget`; `Suggestion.svelte` `preSendKey` check across `localSends` reservations (both the `sendStarted` handler and the background-send effect at `:358`, exempting a chat by the snapshot its reservation owns, not by selection) so non-mutating OOC/previews restore prior suggestions locally without `setChatMeta` writes or LLM calls.
- Tests & V6:
  - Add V6-failing-first cases in `server/src/tests/structuredMemoryRoutes.pages.test.ts` (`?sceneBudget=only` omits page content bytes), `src/ts/process/structuredMemory.test.ts` (`readStructuredMemorySceneBudget` calls `?sceneBudget=only`), `src/lib/Others/StructuredMemory/StructuredMemoryPanel.pages.test.ts` (the scene page's budget lines come from `?sceneBudget=only`), and `src/lib/ChatScreens/Suggestion.svelte.test.ts` (OOC / non-mutating preview reservation triggers zero `/api/llm/request` and zero `setChatMeta` clears, also when the user switches to another chat and back while it runs, whereas real sends/model changes regenerate and a background chat whose reservation began before it loaded is still cleared).
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent server/src/tests/structuredMemoryRoutes.pages.test.ts src/ts/process/structuredMemory.test.ts src/lib/Others/StructuredMemory/StructuredMemoryPanel.pages.test.ts src/lib/ChatScreens/Suggestion.svelte.test.ts`.

### 7. S7 — Dialog/Controller Refresh Trimming, Compact Scan `202`, Preview Size Cutoff & `eventFeed` Shortcut (_medium_)

Wave 2 (disjoint from Wave 1 and Wave 2 siblings). Implements D7.

- Files:
  - `src/lib/Others/ChatCheckpointsDialog.svelte`
  - `src/lib/Others/ChatHistoryDialog.svelte`
  - `server/src/routes/assetLifecycle.ts`
  - `src/ts/storage/assetLifecycleClient.ts`
  - `src/lib/Setting/Pages/Storage/storageController.svelte.ts`
  - `src/ts/network/requestHistory.ts`
  - `src/lib/Others/RequestLogs/ServerRequestHistory.svelte`
  - `src/ts/network/eventFeed.ts`
- Implement:
  - D7: dispatch-guarded dialog refreshes in `ChatCheckpointsDialog` & `ChatHistoryDialog`; `POST /api/assets/scan?compact=1` + `startStorageScanCompact()` + in-place snapshot pin/label update; `256 KiB` unthumbnailed `/api/assets/preview/:hex` cap (`413`); filter-independent shares/`detailCache` and `AbortSignal` cancellation in `ServerRequestHistory`/`requestHistory.ts`; `since !== helloCursor` shortcut in `eventFeed.ts`.
- Tests & V6:
  - Add V6-failing-first cases in `src/lib/Others/ChatCheckpointsDialog.test.ts`, `src/lib/Others/ChatHistoryDialog.test.ts`, `server/src/tests/assetLifecycle.test.ts`, `server/src/tests/assetPreview.test.ts` (`>256 KiB` unthumbnailed preview returns `413`; `compact=1` scan start returns status-only `202`), `src/ts/storage/tests/assetLifecycleClient.test.ts`, `src/lib/Setting/Pages/Storage/storageController.test.ts` (`scan` / `pin` / `saveLabel` call counts), `src/ts/network/requestHistory.test.ts`, `src/lib/Others/RequestLogs/ServerRequestHistory.test.ts`, and `src/ts/network/eventFeed.test.ts` (`since === helloCursor` skips `listChanges`).
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent src/lib/Others/ChatCheckpointsDialog.test.ts src/lib/Others/ChatHistoryDialog.test.ts server/src/tests/assetLifecycle.test.ts server/src/tests/assetPreview.test.ts src/ts/storage/tests/assetLifecycleClient.test.ts src/lib/Setting/Pages/Storage/storageController.test.ts src/ts/network/requestHistory.test.ts src/lib/Others/RequestLogs/ServerRequestHistory.test.ts src/ts/network/eventFeed.test.ts`.

### 8. S8 — Fix Traffic Meter Classification, Phantom Uploads & Cache-Hit Accounting (_medium_)

Wave 2 (disjoint from Wave 1 and Wave 2 siblings). Implements D8.

- Files:
  - `src/ts/diagnostics/collector.ts`
  - `src/ts/diagnostics/trafficMeter.ts`
- Implement:
  - D8: `preAborted` suppression before dispatch; `chatWindows` & `chatSummaries` in `readDetail`; `/api/ooc/` in `CHAT_PREFIXES`; `/sw/{register,check,init}` exclusion; UTF-8 byte weights in `meterFeedFrame`; `initiatorType`-based cache-hit preservation on non-SW-intercepted `/api/asset/*` fetches; `observer?.takeRecords()` drain in `flushTraffic` and `endMetering`.
- Tests & V6:
  - Add V6-failing-first cases in `src/ts/diagnostics/collector.test.ts` (pre-aborted fetch does not call/count `meterFetch`, whereas mid-flight abort still records dispatched bytes) and `src/ts/diagnostics/trafficMeter.test.ts` (each of the 6 `trafficMeter.ts` fixes in D8).
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent src/ts/diagnostics/collector.test.ts src/ts/diagnostics/trafficMeter.test.ts`.

### 9. Close-out — Wire Re-Measurement, Architecture Guides & Backlog Sync (_medium_)

Wave 3. Depends on 1–8.

- Run post-fix wire-traffic probes comparing against the `26060918d` baselines in [transport-traffic-audit-2026-12-09.md](../reports/audits/codebase/transport-traffic-audit-2026-12-09.md) (compressed routes, `/api/chat-history/download` streaming zstd/gzip, `/hub-proxy/*` `304`, empty-chunk elimination, `emitRecords` per-socket dedupe, `metaIfNotRevision`/`omitAllMeta` paging, `BackgroundDom` `knownKey`+`sourceDigest`, `CharConfig` hidden tabs, Structured Memory `sceneBudget=only`, and `trafficMeter` group accuracy) and write a dated measurement report under `docs/reports/measurements/` indexed in [docs/reports/measurements/README.md](../reports/measurements/README.md).
- Remove the resolved `loadChatWindow fences metadata on a revision that includes the trash state` entry from [found-issues.md](../backlog/found-issues.md) and update its `## Contents` count.
- Update the owning architecture guides ([self-host-server.md](../structure/self-host-server.md), [server-resources.md](../structure/server-resources.md), [server-generation.md](../structure/server-generation.md), [chat-store.md](../structure/chat-store.md), [chat-history.md](../structure/chat-history.md), [transforms.md](../structure/cbs-rendering/transforms.md), [assets.md](../structure/assets.md), [panel.md](../structure/structured-memory/panel.md), [diagnostics.md](../structure/diagnostics.md)), documenting the updated behavior and any newly accepted owner decisions (`Decision: owner, 2026-12-09, transport-traffic audit`), verifying `pnpm docs:ledger` and guide byte budgets via `pnpm check:docs`.
- Run the full V1 gate (`pnpm format:check`, `pnpm check`, `pnpm check:docs`, `pnpm check:tests`, bare `pnpm --silent test:agent`, and Playwright specs listed under Verification), then retire this plan to [docs/archived-plan/README.md](../archived-plan/README.md).

## Verification

- **Per slice:** `pnpm check:changed` (or `pnpm check` for shared/cross-boundary slices `S1`–`S4`), each slice's focused Vitest files with V6 failure-first proof on every new regression check, and `pnpm format:check`.
- **Integrated full gate (Slice 9):**
  - `pnpm format:check`
  - `pnpm check`
  - `pnpm check:docs`
  - `pnpm check:tests`
  - `pnpm --silent test:agent`
  - `pnpm --silent test:agent --e2e e2e/transformAndWindowedSeam.spec.ts e2e/serverTransform.spec.ts e2e/lazyChats.spec.ts e2e/structuredMemoryUi.spec.ts`

## Limitations

Accepted or intentionally retained behaviors per the owner's 2026-12-09 trade-off decisions:

- **Standalone `/api/llm/request` SSE `log` events (`T2-5` / `N7`):** always streamed regardless of durable Request History capture state so `"This tab"` Request Logs and plugins can inspect auxiliary request/response bodies (`Decision: owner, 2026-12-09`).
- **Structured Memory panel entry full-chat gate (`T2-7a` / `N9`):** `StructuredMemoryPanel` and `HypaV3Modal` keep `ensureFullChatLoaded` via `memoryTranscriptGate` on mount to preserve citation, coverage, position, and writer invariants (`Decision: owner, 2026-12-09`).
- **Stored Translation dual delivery (`T2-6` / `N8`) and `/api/character-trash/*` full-card mutation replies (`T2-9b`):** mitigated via `compressedJson` HTTP response compression while keeping the existing message body / older-base adoption contracts intact (`Decision: owner, 2026-12-09`).
- **`emitRecords` whole-record pushes beyond per-socket revision dedupe (`E2`), streaming checkpoint owner feed-body overlap (`T2-9c` / `N5`), and uncompressed WebSockets (`E1`):** deferred pending measurement of post-dedupe streaming traffic and concurrent memory/CPU cost (`Decision: owner, 2026-12-09`).
- **`bootCache` 5,000-claim cap eviction order (`T2-4`), `signature` inlay metadata projection (`T2-3` / `N15`), OOC full-chat pre-load (`T2-7b` / `N10`), and Coverage `/api/tokens/count` upload (`T2-8b` / `N12`):** deferred (`Decision: owner, 2026-12-09`).
- **A newer client tab against an older server (S4):** a digest-only `background` target is refused with HTTP `400` and handled as today's permanent refusal, with no full-source fallback: the affected render keeps its text before the server transform, shows the failure toast, and drops the cached transform result, and stored background data is unchanged. It occurs only when a tab of a newer build stays open while the server is downgraded. A later render may succeed by sending the full source after that cache removal, and a reload loads the client that matches the server. A fallback would cost a session flag and a resend path for a downgrade nobody has observed (narrowed by the 2026-12-09 plan audit).
- **Batch writer self-echo (`N18`) & Traffic Meter estimation bounds:** `events.ts` writer self-echo stays intact for [`adoptInDoubt`](../../src/ts/storage/resourceSync.svelte.ts#L5580); `public/sw.js` continues reporting batches to `windows[0]` for shared IndexedDB accounting; and `trafficMeter` retains Resource Timing's 300 B HTTP header estimate rather than estimating cached payloads from `decodedBodySize`.

## Not In This Plan

- Redesigning checkpoint or capture dialogs around per-selection lazy preview APIs (`compressedJson` leaves 50-row pages at ~2–5.5 KB).
- Implementing text-diff/splice field patches (`T2-9a`), stable item IDs on `loreBook`/`globalscript`, or `CompressionStream` compressed JSON uploads (`T2-9f`).
- Recovering `ensureChatMetaLoaded`'s `"moved"` race through a bounded window read: the race (another writer advances the chat between the held revision and the named `chatRows` read, measured at ~46 KB per whole `loadChat`) keeps today's whole `loadChat` fallback. `finishIdleChatWindowRefresh` refuses a chat with no stale mark and `chatRefreshWindow` keeps the omitted fields omitted, so a window read would not deliver the metadata the caller waits for.
- Reusing settled Structured Memory `/contents` answers across tab switches (`T2-8a`, first half): memory page and fact writes advance the memory revision but no chat revision or chat feed change, so a client cache would show another device's edits only after an explicit refresh; tab switches keep rereading `/contents` (~23 KB per Pages revisit in the audit's measurement).
- Counting `fetch(Request)` upload bodies in the Traffic Meter: no app path sends a body that way (`fetchFileSrcWith` re-wraps only GET/HEAD), and native fetch locks the body before the wrapper could measure it.
- Adding streaming compression to `/api/backups/export` archives (`T2-9e` media-heavy exports saved 5.8%; upstream-format exports already compress internal members) or lowering `COMPRESS_MIN_BYTES` (32 KiB) globally.

## Manual Checks

- On a long chat with ≥512 KiB of stored `supaMemoryData`/`hypaV3Data`, scroll three older pages and verify DevTools Network shows `metaOmitted` responses shrinking each repeat page and `BackgroundDom` warm character switches sending `sourceDigest` + `knownKey` (`same`).
- Export a dated chat history JSON capture from `ChatHistoryDialog` (`Save as file`) verifying `Content-Encoding: zstd` on the streamed download and no follow-up capture list reload, and open `CharConfig` on a non-0 subtab confirming `?w=256` emotion/asset thumbnails (with a controlling service worker, `canUseDirectAssets()`; without one, held previews keep loading originals) and zero `/api/tokens/count` calls until switching back to the main tab.
- Enable Diagnostics → Traffic meter, page an open windowed chat, toggle OOC, and save/abort a batch to verify `chatWindows`/`chatSummaries` and `/api/ooc/answer` appear under `Chat` with zero phantom `/sw/register/*` or pre-aborted upload bytes.
