# Generation job chat hydration

## Scope

Follow this guide for streamed text, window updates and callback reads during generation.
[Server generation](server-generation.md#generation-channels) owns job lifetime and sockets.
[Network jobs](network-jobs.md#job-recovery) owns following, reconnect and handoff. Ordinary feed reads use
[chat refresh](chat-store.md#summaries-and-refresh).

## Files

- `shared/jobs.ts` defines the socket capabilities, `GenerationChatPatchEvent`, `ChatResyncRequest`,
  `ReplyResyncRequest` and `HydrationReceipt`.
- `server/src/jobs/generationJobs.ts` selects each follower's baseline and view, delivers copies and patches, and
  prepares receipts before callbacks.
- `src/ts/process/serverCommands.ts` loads and follows the job target. `src/ts/network/generationJobs.ts` applies events
  and requests resyncs. `src/ts/storage/chatStore.svelte.ts` decides which rows and revisions the mirror can adopt.
- `src/ts/network/jobChannel.ts` owns the callback barrier and retained state (`rememberHydration`,
  `rememberJobStreaming`, `endJobChannel`).

## Flows

### Attach and delivery

- `runServerJob` calls `prepareServerJob` to flush and call `refreshStaleChat` up to twice while `isChatBehind`. The
  server can still refuse an old revision ([send](chat-pipeline.md#send)).
- `loadJobTarget` loads in full if plugins could run. In `followOnce`, sample `jobChatView` and `attachChatRevision`
  together. Complete mirrors and plugin-capable jobs ask for full copies. A tail view names omitted metadata. Only a
  live tail supplies its first row and revision. Detached and unloaded chats need a fresh window.
- Admission seeds `sentChat` and `workingChat` with checked metadata and row JSON from `readChatSource`. `committed`
  advances `workingChat`. `jobChatEvent` rereads as needed.
- `parseChatView` and `socketViews` select whole snapshots (legacy or `chatView=full`) or `chatWindow` events
  (`chatView=tail`). A `resync` can replace the view. Unknown views mean legacy on upgrade, unchanged on resync. Invalid
  `tailFromMessageId` and unknown `omitMeta` fields are ignored.
- `deliverJobChat` tracks copies in `socketChats`. A broadcast diffs each distinct baseline once, reads each distinct
  window once and skips a matching revision and streaming list with no generated rows pending. Attach, takeover and
  resync target one socket. Delivery advances `sentChat` and retires finished generated ids unless another open follower
  missed a targeted delivery.
- A running job tracks a whole baseline even for tail sockets. `SocketWindowCoverage` tells `patchFitsCoverage` whether
  the projected `chatPatch` fits. Otherwise `chatWindowEvent` reads from the first held row or the tail and can reread
  from a missing generating row. A bounded reread may have newer rows outside it.
- For a running job, `attachChat` skips a matching `chatRevision` without generated rows (tail requires a known anchor).
  It can patch from `sentChat` when revisions match or a whole-chat follower omitted its revision. Otherwise it sends a
  snapshot. After end, a tail attach reads just a window and skips the frame only for a matching revision, matching
  first row and no streaming. See
  [wire measurements](../reports/measurements/client/windowed-chat-completion-2026-12-09.md#wire-bytes).
- For `rows=streamed`, `chatPatchEvent` can send `streamed: { generationId, seq }` for a raw checkpoint matching the
  `streaming` watermark and text, with all other fields unchanged. Owners qualify immediately, viewers after
  `replySeeded`. `meta=fields` enables `metaFields` for representable deltas, reusing a stored delta at its exact base
  revision and comparing metadata for older copies.

### Job hydration

- In `network/generationJobs.ts`, `applyGenerationEvent` routes `resource` through `applyHydration` to `hydrateChat`,
  `chatWindow` through `applyWindowHydration` to `hydrateChatWindow`, and `chatPatch` through `applyPatchHydration` to
  `hydrateChatPatch`. See `resolveJobChatPatch` for `streamed` rows.
- A partial copy cannot replace a complete chat. Only a pinned unloaded member (`hasChatPin`) installs rows from a
  `chatWindow` event. Other unloaded members take revision and summary. A whole job copy over a tail preserves its
  surviving anchor and omitted fields.

### Resync

| Failure                       | Recovery               | What changes                                                                                     |
| ----------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------ |
| Missing reply chunk base      | `resyncReply`          | An active job with a current reply resends it as a full `accepted`.                              |
| Chat patch or window mismatch | `resync`               | The server sends the job chat in the follower's current view, then the current reply if present. |
| Local work blocks adoption    | `resyncAfterLocalWork` | Wait for local work and request the chat only if still stale and unblocked.                      |

- A `chunk` names a `base` sequence, a UTF-16 prefix length to `keep` and replacement text. `requestReplyResync` holds
  one request until `accepted` or follow end. Generation events and hydration share the
  [by-id index](chat-store.md#by-id-ops).
- `requestResync` sends the current view only while the chat is stale and unblocked. It waits for a job chat copy before
  asking again. With no view in the frame, the server keeps the attached view.
- On `busy`, `resyncAfterLocalWork` runs one recovery per follow. Failed `flushResources` or new work retries with
  exponential backoff. `MAX_RESYNC_WAIT_MS` caps each delay, so retries can continue throughout the follow. When
  `chatHydrationHold` returns `held`, leave recovery to idle refresh or the next send.

### Callback hydration

- `hydrateAll` flushes pending writes even on replay. `hydrateJobChat` needs only a revision without open sockets. With
  `hydration=patch`, a matching revision and streaming list need no delivery if the window covers all generating rows.
  Otherwise send a patch or snapshot. Older sockets always get snapshots. `receiptOf` treats a window like a patch.
- Other tracked records need only receipts when every open socket advertised `records=receipt` and received that
  revision (`sentRecords`). Otherwise the barrier sends fresh records. `emitRecords` skips current copies and uses
  `deliverJobChat` for the job chat.
- The tab flushes, replays remembered copies and batches missing non-job records and chats. Each receipt requires the
  stated revision or newer. `readChatForReceipt` uses `prepareChatHydrationRefresh` to fence the job-chat read with the
  held `streaming` list.
- Only the job chat with a window or no held body requests a bounded window. Retry a missing streaming row with a window
  anchored there. A still-missing row or window mismatch can require a whole read.

## State

Keep the running job's `workingChat` separate from the last delivery and each socket's coverage. In the tab, the barrier
can replay whole copies and windows. A patch depends on its original base, so the barrier retains only its streaming
list.

## Coupling

- Check [job callbacks](network-jobs.md#job-callbacks) for dispatch and flush failures, and
  [streaming locks](chat-store.md#locks-and-streaming) for reads blocked by streamed text.
- [Feed publication](live-update-feed.md) and the job socket negotiate their own patches. Follow
  [resource reads](server-resources.md#read-budget) for fallback windows.

## Invariants

- A mismatched patch advances neither revision nor watermark. A resync targets only the requesting socket. A reply-only
  resync leaves the chat view alone.
- Preserve full copies over partial ones. Hold a [chat pin](chat-store.md#pins-and-eviction) across awaits and recheck
  the owner and slice before relying on specific rows.

## Recipes

- For a new patch field, trace it from `chatPatchEvent` through `applyGenerationEvent` and the chat store. Test a stale
  base, a live tail, a completed mirror and replay before a callback.
- For a stuck follow, distinguish a missing chunk base from a stale revision. Inspect `chatHydrationHold` before
  requesting another copy.

## Tests

- `pnpm --silent test:agent generationDeltaEfficiency generationJobsDelta src/ts/network/generationJobs.test.ts jobChannelBarrier networkDeltaClient resourceSyncHydration`.
  See [sync tests](resource-sync.md#focused-checks) for the slow long-chat case.
- `server/src/tests/generationDeltaEfficiency.test.ts` checks targeted resyncs, tail reanchoring and upgrades to full
  copies. See [socket harnesses](server-generation.md#tests).
- `src/ts/network/jobChannelBarrier.test.ts` exercises window receipts and streamed row references over real stores.
  [Tab harnesses](network-jobs.md#tests) control sockets and saved jobs.
- `pnpm --silent test:agent --e2e e2e/transformAndWindowedSeam.spec.ts` covers windowed sends and job sockets.

## Known Hazards

### Gotchas

- A window may omit newer rows after reanchoring around a generating row. A matching revision alone does not prove that
  the whole transcript is held.
