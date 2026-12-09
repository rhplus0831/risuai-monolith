# Windowed Chat Completion and Warm Switch Budget Plan

Status: drafted 2026-12-09 at `a65c9f177` from the owner's scope choices of 2026-12-09 (full set 2-1 through 2-4:
progressive warm-switch row mounting and per-row slimming, bounded tail reads on older-window Send/Continue,
start-anchored and tail-anchored `chatWindows` refreshes with selective heavy-metadata omission, and negotiated
windowed chat snapshots across the generation job WebSocket and callback barrier). Audited before its run on 2026-12-09
([report](../reports/audits/plan-runner/windowed-chat-completion-2026-12-09.md); `narrowed`: A3 ordinary successful Draft
hooks stay detached while `readInputHistory`'s error/busy/exhausted-retry fallback to `ensureFullChatLoaded` remains
governed by `inputHooks.ts`; `narrowed`: A10 the disabled Continue menu button while `hasNewer` is true stays disabled,
keeping `2-2` focused on detached Send, `sendDraftMessage`, and lore-stop Continue repeats). Landed: 1 (`80e0df4ba`), 2 (`4e0136f2e`), 3 (`770b3dd63`), 4 (`b9acfbf79`, fix `607b30f74`), 5 (`88bd2b477`), 6 (`5350e3d47`).

Sources: `shared/resources.ts` (`ChatWindowRequest`, `ChatWindowReadResult`, `ResourceReadRefsResult`), `shared/jobs.ts`
(`GenerationEvent`, `ChatResyncRequest`, `HydrationReceipt`), `server/src/routes/resources.ts`
(`registerResourceRoutes`), `server/src/data/chatStore.ts` (`planWindow`), `server/src/data/resourceStore.ts`
(`readRefs`, `readRefsWithinBudget`), `server/src/jobs/generationJobs.ts` (`createGenerationJobs`, `socketChats`, `deliverJobChat`, `chatPatchEvent`,
`attachChat`, `hydrateAll`, `hydrateJobChat`, `receiptOf`, `handleUpgrade`, `switchOwner`), `server/src/jobs/channel.ts`
(`hasHook`, `createChannelHub`), `src/lib/ChatScreens/Chats.svelte` (`mountBatch`, `settleFirstStageRow`,
`armDeferredRows`, `heldRows`, `startReveal`, `finishReveal`, `whenRendered`, `updateChatBody`),
`src/lib/ChatScreens/Chat.svelte` (`StreamingPrePass`, `@lucide/svelte` action icons, `displayPrePass`),
`src/lib/ChatScreens/ChatBody.svelte` (`finishedRows`), `src/lib/ChatScreens/DefaultChatScreen.svelte`
(`observedTranscript`, `windowEnd`, `resolveSendTail`, `sendMain`, `sendDraftMessage`, `sendChatMain`),
`src/ts/storage/chatStore.svelte.ts` (`findChat`, `isChatPinned`, `projectChatTail`, `applyChatHydration`,
`applyChatPatch`, `localWindowPatch`, `applyRemoteChat`, `chatRefreshWindow`, `windowRefreshCopy`,
`finishIdleChatWindowRefresh`, `finishDeferredChatWindowReload`, `readDetachedChatRows`, `ensureChatWindowLoaded`,
`ensureFullChatLoaded`, `loadChatWindow`), `src/ts/storage/resourceSync.svelte.ts` (`readChatRefreshes`,
`readDeferredChat`, `readIdleChats`, `applyHydration`, `applyPatchHydration`),
`src/ts/network/generationJobs.ts` (`followGenerationJob`, `requestResync`, `resyncAfterLocalWork`,
`applyGenerationEvent`), `src/ts/network/jobChannel.ts` (`barrier`, `readChatForReceipt`, `rememberHydration`,
`rememberJobStreaming`), and `src/ts/process/serverCommands.ts` (`prepareServerJob`, `loadJobTarget`), read at
`a65c9f177`; [warm-chat-switch-profile-2026-12-04.md](../reports/measurements/client/warm-chat-switch-profile-2026-12-04.md),
[runtime-seam-phase2-2026-12-04.md](../reports/measurements/client/runtime-seam-phase2-2026-12-04.md),
[known-issues.md](../backlog/known-issues.md), [deferred-work.md](../backlog/deferred-work.md), and the
[chat transcript](../structure/chat-transcript.md), [chat screen](../structure/chat-screen.md),
[chat store](../structure/chat-store.md), [server resources](../structure/server-resources.md),
[server generation](../structure/server-generation.md), and [network and jobs](../structure/network-jobs.md) guides.
Identifiers are the anchors; re-verify each cited location before editing (`STRUCTURE.md` protocol step 5).

## Goal

Close the repository's remaining confirmed rendering Long Task in [known issues](../backlog/known-issues.md) and finish
the bounded chat-window architecture left open after `Runtime Seam & Cache Remediation — Phase 2`:

1. **Break the warm chat-switch Long Task (`2-1`):** eliminate the ~246.8 ms median (`274.95 ms` p95) renderer
   main-thread Long Task on warm `A → B → A` switches over 101 cached rows by replacing one-shot deferred-row arming in
   `Chats.svelte` with frame-yielded progressive chunk mounting, cancelling unmounted rows on rapid switch/teardown, and
   slimming eager per-row icon component and non-streaming prepass allocations in `Chat.svelte`.
2. **Keep older-window Send and re-entry Continue bounded (`2-2`):** inspect the authoritative tail non-destructively
   before pre-send dialogs, preserving the reader's historical view if a send is cancelled or diverted to a Draft hook,
   and transition to a bounded live-tail window (instead of `ensureFullChatLoaded`) only when a send proceeds and no
   local plugin consumer requires full history (keeping the ordinary Continue menu item disabled while `hasNewer` is
   true, while bounding `sendDraftMessage` and detached lore-stop Continue repeats).
3. **Keep detached-window and burst-append refreshes bounded (`2-3`):** add start-anchored (`fromMessageId`),
   tail-anchored (`tailFromMessageId`), and selective metadata-omission (`omitMeta`) support to `chatWindows` so
   detached older windows refresh in place without whole-chat fallback, >80-row remote append bursts keep the reader's
   held tail rows within the byte and 2,000-row bounds, and already-hydrated `memos` or `oocLog` survive window
   refreshes.
4. **Deliver bounded chat windows across the generation job WebSocket and callback barrier (`2-4`):** negotiate
   per-socket chat coverage (`chatView=tail|full`) on `/api/generations/:id/ws` and `resync`, emit a distinct
   `chatWindow` snapshot event to windowed sockets across mismatched attach, grace attach, `resync`, ownership
   promotion, per-socket callback barriers, and unrepresentable or out-of-window patches, and keep built-in callback
   receipt recovery (`readChatForReceipt`) windowed when the tab mirror is windowed.

## Current State

- **Warm switch mounting (`Chats.svelte`, `Chat.svelte`):** On an opening (`opening && !capturing && !suspendTrim`),
  `updateChatBody` estimates `firstStage` (`3..8` newest rows) and places the remaining older rows into
  `mountBatch.deferred` with `holdFrom = 1` (`src/lib/ChatScreens/Chats.svelte`). Once the last `firstStage` row
  settles in `settleFirstStageRow`, `armDeferredRows()` sets `row.armed = true` for every remaining row in one
  microtask continuation. Even when all 101 bodies hit `finishedRows` in `ChatBody.svelte` (0 Markdown/DOMPurify calls
  and 2.08 ms Blink style/layout), mounting ~93 `Chat.svelte` instances at once creates one ~247 ms median (`274.95 ms`
  p95) Long Task (`142.8 ms` incl. in `Chat.svelte`, `45.3 ms` incl. in `@lucide/svelte` icon components, `25.6 ms` in
  CBS display prepass). In addition, `if (!sameRows) armDeferredRows()` in `updateChatBody` and `armDeferredRows()` in
  `onDestroy` set `row.armed = true` right before replacement openings or teardown synchronously dispose the row effect
  (`row.dispose`, which does not mount `Chat`), and every `Chat.svelte` row eagerly allocates `new StreamingPrePass()` and
  mounts `@lucide/svelte` child components for its inline action buttons (`HamburgerIcon` and `MenuIcon` are also
  imported unused).
- **Detached older-window Send and Continue (`DefaultChatScreen.svelte`):** Live-tail sends stay windowed, but when
  `chatWindow(ref)?.hasNewer` is true, `sendMain` and `sendChatMain` call `resolveSendTail`, which invokes
  `ensureFullChatLoaded(ref)` (`src/lib/ChatScreens/DefaultChatScreen.svelte`). `sendDraftMessage` skips
  `resolveSendTail` and passes `serverInput` directly into `sendChatMain`, leaving the client holding a detached
  `hasNewer` window when a Draft send starts, while the ordinary Continue menu button stays disabled while `hasNewer` is
  true. Meanwhile `loadJobTarget` (`src/ts/process/serverCommands.ts`) already upgrades to `ensureChatLoaded` whenever
  local v3 plugins, `pluginHooks`, or job chat instances require full history.
- **Server `chatWindows` and client refreshes (`chatStore.ts`, `chatStore.svelte.ts`, `resourceSync.svelte.ts`):**
  `ChatWindowRequest` (`shared/resources.ts`) supports `startIndex`, `beforeIndex`, centered `messageId` (`target -
Math.floor(limit / 2)` with symmetric byte expansion in `server/src/data/chatStore.ts` `planWindow`), `limit`
  (`1..2000`), and boolean `omitHeavyMeta` (removing both `memos` and `oocLog`). Because no selector starts a slice at
  a message ID or anchors a variable-length suffix from a held first row to the live tail:
  - `chatRefreshWindow` (`src/ts/storage/chatStore.svelte.ts`) returns `undefined` whenever `state.hasNewer` is true,
    forcing `readChatRefreshes` (`src/ts/storage/resourceSync.svelte.ts`) to fetch the whole chat on idle/feed,
    preflight, and deferred reloads;
  - a live-tail refresh requests `Math.min(2000, chat.message.length + 80)`, dropping the oldest held rows when another
    tab appends more than 80 rows at once;
  - `windowRefreshCopy` and `applyRemoteChat` overwrite any previously hydrated `memos` or `oocLog` because
    `omitHeavyMeta: true` omits both fields unconditionally, and `applyRemoteChat` has no guard against an in-flight
    window refresh downgrading a mirror that `ensureFullChatLoaded` completed while the refresh was in flight.
- **Job WebSocket and callback barrier (`server/src/jobs/generationJobs.ts`, `src/ts/network/generationJobs.ts`,
  `src/ts/network/jobChannel.ts`):** Normal in-sync streaming sends `chatPatch` / `streamed` frames, which
  `localWindowPatch` (`src/ts/storage/chatStore.svelte.ts`) already applies by ID to a compatible tail window. However,
  every snapshot path over `/api/generations/:id/ws`—mismatched-revision `attachChat`, ended-job 60 s grace attach,
  client `{ type: "resync" }`, `switchOwner` promotion, `hydrateJobChat` when any open socket lacks `hydration=patch`
  or no socket is open, and `jobChatEvent` diff fallback—sends a whole `resource` (`kind: "chats"`), which the client
  truncates via `projectChatTail` while still transferring and retaining the whole payload in `rememberHydration`. And
  when a built-in non-plugin callback (`selectedChat`, `generateImage`, `inlayImage`, `imggen`, `internal:fs`,
  `internal:googlesearch`) hits a missing job-chat receipt on a windowed tab, `readChatForReceipt`
  (`src/ts/network/jobChannel.ts`) issues a whole-chat `readRefs([], { chats: [...] })` HTTP request.

## Decisions

### D1. Frame-Yielded Deferred Row Arming and Per-Row Slimming (`Chats.svelte`, `Chat.svelte`)

- **Progressive chunked arming vs force-arming (`Chats.svelte`):**
  - Keep `firstStage` (`3..8` viewport-estimated newest rows) and `holdFrom = 1` unchanged so initial opening scroll
    anchoring (`scrollToLatestMessage`), `protectedOpeningRow`, `startReveal` / `finishReveal` (the 1,200 ms reveal
    mask), and `heldRows` (`display: none` above the viewport until rendered and `!readerScrolling`) keep their exact
    layout invariants.
  - Split deferred mounting into three explicit operations on `mountBatch`:
    1. `startDeferredArming(batch)`: triggered when `batch.pending.size === 0` (after all `firstStage` rows settle or
       reject in `settleFirstStageRow`, or when `removeRow` deletes the last pending `firstStage` row) and by the
       3,000 ms fallback `mountTimer`. Instead of arming all `batch.deferred` rows in one loop, it schedules a
       `requestAnimationFrame` pump (`deferredFrame`) that arms at most `DEFERRED_MOUNT_CHUNK = 12` still-connected
       rows (`rowElements.has(row.element)`) per animation frame in newest-to-oldest order (`shown` index order,
       nearest-to-viewport first) until `batch.deferred` is empty, then clears `mountBatch` and `deferredFrame`. Using
       `requestAnimationFrame` yields a real browser paint boundary between chunks and stays deterministic under
       Vitest's faked `requestAnimationFrame` / `cancelAnimationFrame` timers without wall-clock `performance.now()`
       branching (`STRUCTURE.md` V3).
    2. `armDeferredRowsNow()`: cancels `mountTimer` and `deferredFrame`, clears `mountBatch`, and synchronously arms
       every remaining still-connected deferred row. Retained for callers that require immediate full layout or
       scroll-ready rows: `whenRendered` (`targetIndex` omitted or provided), scroller user input (`wheel`,
       `touchmove`, `pointerdown`), `capture` or `suspendTrim` turning on, and same-chat non-`sameRows` diffs where
       existing keys survive (`!opening && !sameRows`, arming only rows still in `shownKeys` before reconciliation).
    3. `cancelDeferredRows()`: cancels `mountTimer` and `deferredFrame` and clears `mountBatch` **without** setting
       `row.armed = true` on unmounted rows. Used when a replacement `opening` (`inputs.every(({ key }) => !rows.has(key))`)
       is about to remove every prior row and inside `onDestroy`, eliminating unnecessary `armed` reactive writes and
       cancelling any scheduled `requestAnimationFrame` chunk pump across rapid `A → B → C` chat switches and teardown.
  - On a `sameRows` update that reorders keys while `mountBatch` is active, re-order `mountBatch.deferred` to match the
    current `shown` order so chunking stays nearest-to-viewport first; `removeRow` deletes the removed row from
    `mountBatch.deferred` as well as `mountBatch.pending`, cancelling `mountBatch` cleanly if no pending or deferred
    rows remain.
- **Per-row slimming (`Chat.svelte`):**
  - Remove unused `HamburgerIcon` and `MenuIcon` imports. Replace the per-row `@lucide/svelte` child component mounts
    in `Chat.svelte` with a local static SVG renderer/snippet inside `Chat.svelte` (built from static SVG icon paths/
    attributes preserving the exact `lucide lucide-<kebab-name>` classes, default `24` and explicit `18`/`20`/`22`
    `size` `width`/`height`, `viewBox="0 0 24 24"`, stroke attributes, and `aria-hidden="true"`), preserving DOM structure
    and every `svg.lucide-*` selector used by unit and Playwright tests (`e2e/recordsCharacters.spec.ts`,
    `e2e/auxiliarySecrets.spec.ts`) while avoiding ~7–10 Svelte child component/props/effect instances per mounted row.
  - Allocate `StreamingPrePass` lazily per row (`let streamingPrePass: StreamingPrePass | undefined`) only when
    `streaming` is active instead of `new StreamingPrePass()` on every cold/warm historical row mount.

### D2. Server `chatWindows` Start-Anchored, Tail-Anchored, and Selective-Meta Reads (`shared/resources.ts`, `server/`)

- Extend `ChatWindowRequest` (`shared/resources.ts`) with three optional fields while preserving all existing fields:
  - `fromMessageId?: string`: start-anchored slice. `planWindow` (`server/src/data/chatStore.ts`) looks up
    `fromMessageId` in `messages` for `chatSeq`; if present at 0-based index `target`, the slice starts at `target`; if
    absent (deleted), it falls back to clamped `request.startIndex ?? Math.max(0, totalMessages - limit)`. Byte-budget
    admission (`MAX_READ_RESPONSE_BYTES`, keeping at least the first row even if oversized) expands **forward** from
    the slice start up to `Math.min(limit, (request.beforeIndex ?? totalMessages) - start)`.
  - `tailFromMessageId?: string`: tail-anchored live-suffix slice (`hasNewer: false`). Let `maxRows = Math.min(2000,
request.limit ?? 2000)` and `fallbackRows = Math.min(maxRows, request.limit ?? 80)`. If `tailFromMessageId` exists
    at 0-based index `target`, candidate rows span `start = Math.max(0, totalMessages - maxRows, Math.min(target,
totalMessages - 1))` through `totalMessages` (widened to `Math.max(0, totalMessages - fallbackRows)` if
    `tailFromMessageId` is missing). Byte-budget admission starts at the newest row (`hi = sizes.length - 1`, always
    admitted even if oversized) and walks `lo` backward toward `0` while `bytes + sizes[lo - 1].bytes <= budget`. Thus
    when `tailFromMessageId` survives and `target..totalMessages-1` fits within `maxRows` and `budget`, the returned
    slice starts at or before `target` and ends at the live tail (`hasNewer: false`); when an append burst exceeds
    `2,000` rows or `budget`, it cleanly returns the byte-bounded newest tail (`hasNewer: false`, `hasOlder: startIndex
    > 0`).
  - `omitMeta?: ("memos" | "oocLog")[]`: selective heavy-metadata omission. When `omitMeta` is supplied, omit exactly
    the deduplicated subset of `["memos", "oocLog"]` it names; otherwise `omitHeavyMeta: true` continues to omit both
    `["memos", "oocLog"]`, and omitting both flags omits neither (`[]`). `planWindow` builds its SQLite `json_remove`
    expression strictly from hardcoded allowlisted JSON paths (`'$.memos'`, `'$.oocLog'`) and reports the exact omitted
    list in `ChatWindowReadResult.omittedMeta` alongside `memoCount` and `oocCount`.
- **Route validation (`server/src/routes/resources.ts`):**
  - Validate `fromMessageId` and `tailFromMessageId` with `isValidResourceId`, and `omitMeta` as an array whose items
    are `"memos"` or `"oocLog"` (at most 2 unique entries).
  - Return `400` if more than one anchor mode among `messageId`, `fromMessageId`, and `tailFromMessageId` is set on the
    same entry, or if `tailFromMessageId` is combined with `startIndex` or `beforeIndex`. `fromMessageId` permits
    `startIndex` (its deleted-anchor fallback) and optional `beforeIndex`.

### D3. Bounded Client Window Refreshes and Complete-Mirror Protection (`chatStore.svelte.ts`, `resourceSync.svelte.ts`)

- **`chatRefreshWindow(ref)` (`src/ts/storage/chatStore.svelte.ts`):**
  - Returns `undefined` only when `!state || !chat` (unloaded or already-complete chats keep their existing summary or
    whole-chat refresh).
  - For a **live-tail window (`!state.hasNewer`)**: returns `{ characterId: ref.chaId, id: ref.chatId, ...(first ? {
tailFromMessageId: first, limit: 2000 } : { limit: Math.min(2000, chat.message.length + 80) }), omitMeta:
[...state.omittedMeta] }`. Because `tailFromMessageId` expands up to `2,000` rows within the server byte budget and
    `windowRefreshCopy` slices from `first` when the server returned extra leading rows (`offset > 0`), remote bursts
    of >80 appended rows keep the reader's previously loaded tail rows intact up to `2,000` rows / `MAX_READ_RESPONSE_BYTES`,
    and `omitMeta: [...state.omittedMeta]` keeps any already-hydrated `memos` or `oocLog` fresh at the new revision
    without re-omitting them or downloading still-omitted heavy maps.
  - For a **detached older window (`state.hasNewer === true`)**: returns `{ characterId: ref.chaId, id: ref.chatId,
...(first ? { fromMessageId: first } : {}), startIndex: state.startIndex, limit: Math.min(2000, Math.max(80,
chat.message.length)), omitMeta: [...state.omittedMeta] }`. `windowRefreshCopy` skips `projectChatTail`-style
    offset trimming when `state.hasNewer` was true and passes the refreshed detached window directly to
    `finishIdleChatRefresh` / `finishDeferredReload`.
  - Server compatibility note: `readChatRefreshes` (`src/ts/storage/resourceSync.svelte.ts`) keeps its existing HTTP
    `400` fallback only for older servers that do not recognize `chatWindows` at all; current window-capable servers ignore
    unknown properties (`server/src/routes/resources.ts`), so client and server deploy Slice 2 + Slice 3 together
    rather than relying on `400` to detect `fromMessageId`, `tailFromMessageId`, or `omitMeta`.
- **No downgrade of an in-flight completed mirror or hydrated heavy metadata:**
  - In `finishIdleChatWindowRefresh` and `finishDeferredChatWindowReload` (`src/ts/storage/chatStore.svelte.ts`), if
    `isLoaded(ref) && !chatWindow(ref)` at installation time while the incoming `ChatWindowReadResult` is incomplete
    (`answer.hasOlder || answer.hasNewer || answer.omittedMeta.length > 0`), refuse to overwrite the newly completed
    mirror with a partial window; mark the chat stale (`staleChats.add(key)`) so the next idle pass refreshes it as a
    complete `chats` read if its revision is still behind.
  - Likewise, if `state` is still windowed when a refresh answer arrives and `answer.omittedMeta` omits a field
    (`"memos"` or `"oocLog"`) that `state.omittedMeta` **no longer** omits (because `ensureChatMetaLoaded` hydrated that
    field while the refresh was in flight): if `answer.revision === chatReadRevision(ref)`, restore the already-hydrated
    field from the held chat onto `windowRefreshCopy`'s copy and remove it from `omittedMeta`; if `answer.revision !==
chatReadRevision(ref)`, mark `staleChats.add(key)` and refuse the regressed installation (`false` / `null`) so the
    next refresh pass re-reads the new revision with the updated `omitMeta` policy instead of dropping hydrated metadata.
- **Preserving `windowEnd` across detached-window refreshes (`DefaultChatScreen.svelte`):**
  - Update `observedTranscript` (`src/lib/ChatScreens/DefaultChatScreen.svelte`) so that when `previous.hasNewer` was
    true and the refreshed window STILL has `state?.hasNewer` (or transitions to `!state?.hasNewer` because newer rows
    were removed remotely, without a newly appended tail id), `windowEnd` remaps by `previous.endId` inside the new
    `messages` slice (falling back to clamping within `0..messages.length - 1`, or `null` when `!state?.hasNewer` and
    `endId` is at the end), keeping the reader's viewed historical position stable.

### D4. Bounded Tail Inspection and Tail-Window Transition on Older-Window Send/Continue (`DefaultChatScreen.svelte`, `chatStore.svelte.ts`)

- **Store helper `ensureChatTailLoaded(ref)` (`src/ts/storage/chatStore.svelte.ts`):**
  - A bounded live-tail counterpart to `ensureFullChatLoaded(ref)` for send admission: under `pinChat(ref)`, awaits any
    in-flight initial load, returns immediately if `isLoaded(ref) && !chatWindow(ref)?.hasNewer`, flushes pending local
    writes via `flushResources()` when `isBusy(key)` is true (throwing if the chat remains quarantined, deferred, or
    streamed here so composer input is preserved on refusal), and reads/installs the live-tail window (`limit:
Math.min(2000, Math.max(80, getInitialChatLoadPages(settings.ui)))`, `omitMeta: state ? [...state.omittedMeta] :
["memos", "oocLog"]`) with up to `MAX_LOAD_READS` revision-race retries. Never downgrades an already-complete chat
    (`!chatWindow(ref)`).
- **Two-phase pre-send check vs commit-time tail install (`DefaultChatScreen.svelte`):**
  - Keep the ordinary Continue menu item disabled while `hasNewer` is true (`DefaultChatScreen.svelte`); `2-2` covers
    detached-window Send, `sendDraftMessage`, and detached lore-stop / programmatic Continue re-entry.
  - Replace `resolveSendTail(ref)`'s eager `ensureFullChatLoaded(ref)` in `sendMain`:
    1. **Non-destructive tail peek before dialogs and confirmations:** While `chatWindow(ref)?.hasNewer` is true, after
       override-owner loading, binding check (`chatBindingDialog`), orphaned lore-override check
       (`refuseOrphanedOverrides`), and Draft input hook (`runDraftHook`—where ordinary successful Draft hooks read
       detached pages via `readDetachedChatRows` and return without consuming, while `readInputHistory`'s existing
       error/busy/exhausted-retry fallback to `ensureFullChatLoaded` in `src/ts/process/inputHooks.ts` keeps its tested
       behavior), inspect the authoritative last message **only when `input === ""`** (needed for `saysNothing` role
       check or `unanchoredEmptyContinue` empty-chat check) by flushing queued local writes (`flushResources`) and
       calling `readDetachedChatRows(ref, { limit: 1 })`. Never call `ensureChatTailLoaded(ref)` before confirmation:
       if `readDetachedChatRows` returns `"gone"`, `"cancelled"`, or `"unavailable"` (which also covers local work,
       streaming, or transient request errors), alert/abort cleanly without altering the held window. Cancelling
       `chatBindingDialog`, hitting `refuseOrphanedOverrides` or `composerSendRefusal`, running an ordinary Draft hook,
       or cancelling `sayNothingConfirm` therefore always leaves the reader's detached older window intact.
    2. **Bounded live-tail install at send commitment:** Right before consuming the composer / appending `*says
nothing*` in `sendMain`, in `sendDraftMessage` when `chatWindow(ref)?.hasNewer` is true, and in `sendChatMain`
       when `chatWindow(target)?.hasNewer` is true (including `!serverInput` lore-stop repeats), call
       `ensureChatTailLoaded(ref)` under `pinChat`, recheck owner/display/busy state, re-verify the `input === ""`
       tail-role / `unanchoredEmptyContinue` predicate against the installed live tail (aborting or re-asking if a
       concurrent write changed the tail role while `sayNothingConfirm` was open), and clear `windowEnd = null` and
       `navAnchor = null` so the transcript follows the newly sent turn at the live tail.
    3. **Plugin parity:** `prepareServerJob` → `loadJobTarget` (`src/ts/process/serverCommands.ts`) remains unchanged:
       when local plugins, hooks, or job chat instances require full history, `loadJobTarget` still upgrades the target
       chat via `ensureChatLoaded`; otherwise the send runs end-to-end on the bounded tail window.

### D5. Negotiated Windowed Job WebSocket Delivery and Callback Barrier (`shared/jobs.ts`, `server/src/jobs/generationJobs.ts`, `src/ts/network/`)

- **Wire contract (`shared/jobs.ts`):**
  - Socket query parameters on `GET /api/generations/:id/ws`:
    - `chatView=tail|full` (optional; omitted means `"legacy"` whole-`resource` behavior for older tabs).
    - `tailFromMessageId=<messageId>` (optional; validated with `isValidResourceId`, meaningful when `chatView=tail`).
    - `omitMeta=<csv>` (optional; comma-separated subset of `memos`, `oocLog`; defaults to `memos,oocLog` when
      `chatView=tail` and `omitMeta` param is omitted; empty `omitMeta=` means omit neither).
  - Extend `ChatResyncRequest`:
    ```ts
    export type ChatResyncRequest = {
      type: "resync";
      chatView?: "tail" | "full";
      tailFromMessageId?: string;
      omitMeta?: ("memos" | "oocLog")[];
    };
    ```
    When a `resync` carries `chatView`, the server updates that socket's negotiated view before building the recovery
    frame; a bare `{ type: "resync" }` reuses the socket's current negotiated view.
  - Add a distinct `GenerationChatWindowEvent` to `GenerationEvent`:
    ```ts
    export type GenerationChatWindowEvent = {
      type: "chatWindow";
      epoch: string;
      characterId: string;
      id: string;
      revision: string;
      data: Chat;
      startIndex: number;
      totalMessages: number;
      hasOlder: boolean;
      hasNewer: boolean;
      omittedMeta: ("memos" | "oocLog")[];
      memoCount: number;
      oocCount: number;
      streaming: StreamingMessage[];
    };
    ```
    Keeping `type: "chatWindow"` distinct from `type: "resource"` ensures no legacy or generic `resource` consumer ever
    treats a partial `data.message` array as a complete `Chat`.
- **Server baseline, coverage tracking, and snapshot/patch rules (`server/src/jobs/generationJobs.ts`):**
  - Track each socket's negotiated view in `socketViews` (`WeakMap<WebSocket, SocketChatView>`) and extend
    `socketChats` to `{ baseline: ChatBaseline | null; streaming: string; coverage?: SocketWindowCoverage }` where
    `SocketWindowCoverage` holds `{ startIndex: number; hasNewer: boolean; rowIds: Set<string>; firstRowId: string |
null; omittedMeta: ReadonlySet<"memos" | "oocLog"> }`. (`baseline` stays the full `ChatBaseline` on live jobs so
    `diffChat` and `streamedEvent` watermark proofs remain single-sourced; on an ended job during the 60 s grace
    period, a `chatView=tail` attach reads `chatWindows` directly without building a full `ChatBaseline`.)
  - **Matching-revision skip on `attachChat`:** When `revision && revision === stored && (job.ended ? streaming.length
=== 0 : job.generated.size === 0)`:
    - For `full` / `legacy` sockets, keep today's skip and seed `socketChats` with `baseline` and `coverage: undefined`.
    - For `chatView=tail` sockets, also seed `coverage` from `baseline` using `tailFromMessageId` (if found in
      `baseline`, `startIndex` is its index and `rowIds` are `baseline` IDs from `startIndex` on, with `hasNewer:
false`; if `tailFromMessageId` is omitted or not found in `baseline`, do **not** skip—deliver a `chatWindow`
      snapshot so the socket's actual row coverage is known).
  - **Patch-fits-coverage check (`patchFitsCoverage`) in `deliverJobChat`:**
    - Evaluated per `chatView=tail` socket **after** `streamedEvent` and `fieldMetadata` (`metaFields`) projection:
      1. `sent?.coverage` exists and `sent.coverage.hasNewer === false`.
      2. Every ID in `event.removed ?? []` is in `sent.coverage.rowIds`.
      3. Walking `event.messages ?? []` in order with a working copy of `rowIds` (removing `event.removed` first): each
         entry's `after` is either `(after === null && sent.coverage.startIndex === 0)` or present in the working
         `rowIds`, and if the entry is `{ id, streamed }`, `id` is already in `sent.coverage.rowIds`; each upsert adds
         its ID to the working `rowIds`.
      4. `event.meta === undefined` whenever `sent.coverage.omittedMeta.size > 0`, and no key in
         `event.metaFields?.set`, `event.metaFields?.remove`, `event.metaFields?.merge`, or
         `event.metaFields?.mergeUnset` is in `sent.coverage.omittedMeta` (because `ChatMetaFields` emits map additions,
         updates, and deletions via `merge` and `mergeUnset`, which the client rejects against an omitted map).
    - When `patchFitsCoverage` holds, send the `chatPatch` frame and advance `socketChats` with the updated `rowIds`
      and `firstRowId` (only after `sendSocket` returns `true`!).
    - When `patchFitsCoverage` fails—or whenever `mode === "whole"` (mismatched attach, `resync`, `switchOwner`
      promotion, ended grace attach, or unrepresentable `diffChat`)—build and send a `GenerationChatWindowEvent` via
      `store.readRefs([], { chatWindows: [{ characterId, id: chatId, ...(anchorId ? { tailFromMessageId: anchorId,
limit: 2000 } : { limit: 80 }), omitMeta: [...view.omitMeta] }] })` (where `anchorId` is
      `sent?.coverage?.firstRowId ?? view.tailFromMessageId`). If any active generated/streaming `messageId` of `job`
      lies outside the returned tail slice, re-read with `fromMessageId` at the earliest missing generated `messageId`
      (`limit: 2000`, `omitMeta`) so the active reply row is present in the delivered window with truthful `hasNewer`.
      Record the delivered window's `SocketWindowCoverage` in `socketChats` only after `sendSocket` returns `true`.
  - **Per-socket `hydrateJobChat` and `receiptOf` (`hydrateAll` callback barrier):**
    - Flush `job.pendingFlush?.()`, then read `revision = readChatRevision(job, characterId, chatId)` (returning `null`
      if the chat is gone).
    - With zero open sockets, return `{ kind: "chats", id: chatId, characterId, revision }` immediately without a
      whole-chat SQLite read.
    - With open sockets, evaluate each socket independently instead of falling back to whole-chat mode for all sockets
      when one viewer lacks `hydration=patch`: sockets with `patchHydration` whose `socketChats` baseline already
      matches `revision` (and `job.generated.size === 0`) get no frame; sockets with `patchHydration` that can take a
      patch get `chatPatch`; any socket lacking `patchHydration` or a fitting baseline/coverage gets its negotiated
      snapshot (`chatWindow` for `chatView=tail`, whole `resource` for `full`/`legacy`).
    - Update `receiptOf(event)` (`server/src/jobs/generationJobs.ts`) to normalize `event.type === "chatWindow"` (as
      well as `"chatPatch"`) to `{ kind: "chats", id: event.id, characterId: event.characterId, revision: event.revision
}` so both `hydrateJobChat` and target-chat `emitRecords` return a valid `HydrationReceipt` regardless of which
      wire form a mixed or tail-only socket received.
- **Client job follow, hydration, and callback barrier (`chatStore.svelte.ts`, `resourceSync.svelte.ts`,
  `generationJobs.ts`, `jobChannel.ts`, `serverCommands.ts`):**
  - **Store installer `hydrateChatWindow` & resource-sync adapter `applyWindowHydration` (`src/ts/storage/chatStore.svelte.ts`, `src/ts/storage/resourceSync.svelte.ts`):**
    - `hydrateChatWindow` takes a window snapshot payload typed with existing resource/streaming shapes (no dependency on
      Slice 4's `shared/jobs.ts` event union) and mirrors `applyChatHydration`'s membership, revision-ordering,
      retired-incarnation, and local-work (`busy`) fences, plus live `serverGenerations` buffer preservation for rows
      matching `job?.streaming` and `hypaV3Data` projection retention.
    - Export `applyWindowHydration` in `src/ts/storage/resourceSync.svelte.ts` (next to `applyPatchHydration`) to enforce
      `if (halted || parseRevisionToken(window.revision)?.epoch !== getResourceEpoch()) return "old"` before calling
      `hydrateChatWindow`, so both live `chatWindow` events and remembered barrier replays obey restore halts and loaded
      epoch boundaries.
    - Never downgrades a complete loaded mirror: if `findChat(ref)` is loaded and `!chatWindow(ref)` while the incoming
      `chatWindow` is incomplete (`hasOlder || hasNewer || omittedMeta.length > 0`), marks `staleChats.add(key)` and
      returns `"mismatch"` so the follower immediately sends `{ type: "resync", chatView: "full" }`.
    - Add an explicit chat-level pin predicate `hasChatPin(ref)` in `chatStore.svelte.ts` (checking `pins.get(key)` or
      `pins.get(ref.chaId)`). When `findChat(ref)` holds a window, or when unloaded and `hasChatPin(ref)` is true (a
      cold pinned job follower), `hydrateChatWindow` installs the window rows and `noteWindow` state atomically; when
      unloaded and `!hasChatPin(ref)`, updates only the summary metadata.
  - **Socket view selection (`src/ts/network/generationJobs.ts`, `src/ts/process/serverCommands.ts`):**
    - Compute the current job-chat view from public `chatStore.svelte.ts` APIs `(findChat(ref), chatWindow(ref),
fullRequired)`: `chatView: "full"` when `(findChat(ref) && !chatWindow(ref)) || fullRequired` (where
      `fullRequired` uses `serverCommands.ts`'s existing plugin/hook/instance rule), else `chatView: "tail"` with
      `tailFromMessageId` set to `held?.message[0]?.chatId` when `held && !windowState?.hasNewer`, and `omitMeta` from
      `windowState?.omittedMeta ?? ["memos", "oocLog"]`.
    - When `chatView === "tail"`, pass `chatRevision` on the WebSocket URL only when `findChat(ref) &&
!chatWindow(ref)?.hasNewer` (so a summary-only or `hasNewer` mirror never triggers an empty-skip attach at a
      matching revision without tail rows). Recompute and attach `{ chatView, tailFromMessageId, omitMeta }` on every
      `requestResync`.
    - Handle `case "chatWindow":` in `applyGenerationEvent` via `applyWindowHydration`: clear `resyncing`, remember the
      window snapshot and `jobStreaming` on `jobChannel` for post-flush barrier replay, trigger `requestResync` on
      `"mismatch"` (complete mirror upgrade race), and trigger `resyncAfterLocalWork` on `"busy"`.
  - **Windowed callback receipt recovery (`src/ts/network/jobChannel.ts`):**
    - Extend `rememberHydration` / `barrier` retry to replay remembered `chatWindow` job snapshots through
      `applyWindowHydration` as well as whole `resource` snapshots through `applyHydration`.
    - In `readChatForReceipt`, when `ref` is the job's target chat and `!(findChat(ref) && !chatWindow(ref))` (i.e.
      `loadJobTarget` kept the tab windowed because only built-in hooks such as `selectedChat`, `generateImage`,
      `inlayImage`, `imggen`, or `internal:*` MCP tools are active), read `readRefs([], { chatWindows: [...] })`
      (using `tailFromMessageId` when `held && !state?.hasNewer`, `omitMeta: state?.omittedMeta ?? ["memos", "oocLog"]`)
      instead of whole `chats`, and install via `applyWindowHydration` **with the job's remembered `streaming` list**
      (not the HTTP route's chat-wide `streaming` field) under all existing callback, epoch, incarnation, floor, and
      `unchanged()` fences. Secondary non-target chat receipts and complete mirrors keep `chats`.

### D6. Close-Out Measurements, Backlog Retirement, and Guide Sync

- Re-run the warm `A → B → A` 101-row CPU/Long Task trace and live-tail + detached-window Send / resync wire-byte
  probes on the dev stack (`util/playwright/offline.sh`), recording the dated report under
  `docs/reports/measurements/client/` and indexing it in `docs/reports/measurements/README.md`.
- Retire the resolved `chat-transcript` Long Task entry from `docs/backlog/known-issues.md` (once measured under the
  50 ms Long Task threshold), delete the four resolved Phase 2 items from `docs/backlog/deferred-work.md` (lines
  338–341), update `B8`, `RN19f`, and `P3.5` in `docs/backlog/fork-feature-ledger.md`, and update the six owning
  architecture guides (`chat-transcript.md`, `chat-screen.md`, `chat-store.md`, `server-resources.md`,
  `server-generation.md`, `network-jobs.md`).

## Slices

Wave layout (pairwise disjoint file sets within every parallel wave):

- **Wave 1:** Slice `1` ∥ Slice `2`
- **Wave 2:** Slice `3` ∥ Slice `4`
- **Wave 3:** Slice `5`
- **Wave 4:** Slice `6`

| Slice | Size     | Depends on    | Touches                                                                                                                                                                                                                                                                                                                                             |
| ----- | -------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `1`   | _medium_ | —             | `src/lib/ChatScreens/{Chats,Chat}.svelte`, `src/lib/ChatScreens/{Chats.rows.opening.svelte,Chat.controls}.test.ts`                                                                                                                                                                                                                                  |
| `2`   | _medium_ | —             | `shared/resources.ts`, `server/src/routes/resources.ts`, `server/src/data/chatStore.ts`, `server/src/tests/{chatWindowEfficiency,resources}.test.ts`                                                                                                                                                                                                |
| `3`   | _hard_   | `2`           | `src/ts/storage/{chatStore,resourceSync}.svelte.ts`, `src/lib/ChatScreens/DefaultChatScreen.svelte`, `src/ts/tests/bootMocks.ts`, `src/ts/storage/tests/{chatStoreMock.ts,chatWindowClient.test.ts,resourceSyncLive.test.ts}`, `src/lib/ChatScreens/DefaultChatScreen.{controls,drafts}.test.ts`                                                    |
| `4`   | _hard_   | `2`           | `shared/jobs.ts`, `server/src/jobs/generationJobs.ts`, `server/src/tests/{generationDeltaEfficiency,generationJobs.handoffs,generationBarrier}.test.ts`                                                                                                                                                                                             |
| `5`   | _hard_   | `3`, `4`      | `src/ts/network/{generationJobs,jobChannel}.ts`, `src/ts/process/serverCommands.ts`, `src/ts/network/tests/{generationJobsTransportMocks,generationJobsHarness}.ts`, `src/ts/network/{generationJobs.transport,generationJobs,jobChannelBarrier}.test.ts`, `src/ts/process/serverCommands.recovery.test.ts`, `e2e/transformAndWindowedSeam.spec.ts` |
| `6`   | _small_  | `1`, `3`, `5` | `docs/reports/measurements/{README.md,client/windowed-chat-completion-2026-12-09.md}`, `docs/backlog/{known-issues,deferred-work,fork-feature-ledger}.md`, `docs/structure/{chat-transcript,chat-screen,chat-store,server-resources,server-generation,network-jobs}.md`                                                                             |

### 1. Progressive deferred row mounting and per-row transcript slimming (_medium_)

Depends on none.

- Files:
  - `src/lib/ChatScreens/Chats.svelte`
  - `src/lib/ChatScreens/Chat.svelte`
  - `src/lib/ChatScreens/Chats.rows.opening.svelte.test.ts`
  - `src/lib/ChatScreens/Chat.controls.test.ts`
- Implement D1:
  - In `Chats.svelte`, split `armDeferredRows` into `startDeferredArming` (`requestAnimationFrame` chunks of
    `DEFERRED_MOUNT_CHUNK = 12` rows newest-to-oldest after `firstStage` settles or the 3,000 ms fallback timer fires),
    `armDeferredRowsNow` (`whenRendered`, scroller `wheel`/`touchmove`/`pointerdown`, `capture`/`suspendTrim`, and
    non-opening `!sameRows` diffs for keys in `shownKeys`), and `cancelDeferredRows` (replacement `opening` before old
    row removal, empty batch after `removeRow`, and `onDestroy`). Re-sync `mountBatch.deferred` order on `sameRows`
    reorders and prune removed rows in `removeRow`.
  - In `Chat.svelte`, drop unused `HamburgerIcon` and `MenuIcon` imports, replace per-row `@lucide/svelte` child
    component mounts with a local static `<svg class="lucide lucide-...">` snippet/table preserving exact sizes (`24`
    default and explicit `18`/`20`/`22`), classes, and attributes, and allocate `StreamingPrePass` lazily only when
    `streaming` is active.
- Tests & checks:
  - Update and extend `src/lib/ChatScreens/Chats.rows.opening.svelte.test.ts`: verify first-stage settlement arms
    deferred rows in 12-row animation-frame chunks rather than all in one microtask; verify `wheel`/`touchmove`/
    `pointerdown`, `whenRendered()`, and `capture`/`suspendTrim` force-arm remaining rows immediately; verify rapid
    replacement opening (`A → B`) and `unmount` cancel unmounted deferred rows without mounting them first and leave
    `vi.getTimerCount() === 0`; verify `removeRow` and `sameRows` reorder during active chunking.
  - Extend `src/lib/ChatScreens/Chat.controls.test.ts`: verify action buttons render expected `svg.lucide-*` icons and
    actions work without `@lucide/svelte` child component mounts, and verify non-streaming vs streaming render path with
    lazy `StreamingPrePass`.
  - Focused run: `pnpm check` and `pnpm --silent test:agent src/lib/ChatScreens/Chats.rows.opening.svelte.test.ts src/lib/ChatScreens/Chats.rows.scroll.svelte.test.ts src/lib/ChatScreens/Chats.rows.svelte.test.ts src/lib/ChatScreens/Chat.controls.test.ts src/lib/ChatScreens/DefaultChatScreen.screenshot.test.ts`.

### 2. Server start-anchored, tail-anchored, and selective-meta `chatWindows` reads (_medium_)

Depends on none.

- Files:
  - `shared/resources.ts`
  - `server/src/routes/resources.ts`
  - `server/src/data/chatStore.ts`
  - `server/src/tests/chatWindowEfficiency.test.ts`
  - `server/src/tests/resources.test.ts`
- Implement D2:
  - Add `fromMessageId?: string`, `tailFromMessageId?: string`, and `omitMeta?: ("memos" | "oocLog")[]` to
    `ChatWindowRequest` in `shared/resources.ts`.
  - Validate the new fields and reject conflicting anchor selector combinations with `400` in
    `server/src/routes/resources.ts`.
  - Extend `planWindow` in `server/src/data/chatStore.ts` for forward-budgeted `fromMessageId` (with `startIndex`
    fallback when missing), backward-budgeted live-tail `tailFromMessageId` (keeping up to `Math.min(2000, limit ??
2000)` rows within `budget` and one-oversized-row admission), and allowlisted selective `omitMeta` (`memos`,
    `oocLog`) with accurate `omittedMeta`, `memoCount`, and `oocCount`. Ensure `readRefsWithinBudget` byte charging
    remains consistent with `plan.bytes`.
- Tests & checks:
  - Extend `server/src/tests/chatWindowEfficiency.test.ts` and `server/src/tests/resources.test.ts`: `fromMessageId`
    hit, deleted `fromMessageId` falling back to `startIndex`, forward byte-budget cutoff and single oversized row;
    `tailFromMessageId` across >80 appended rows (`hasNewer: false`, preserving anchor through tail), >2,000 rows or
    byte-budget overflow returning newest bounded tail, and deleted `tailFromMessageId` fallback; `omitMeta` omitting
    only `["oocLog"]` vs `["memos"]` vs `[]` vs `omitHeavyMeta: true`; route `400` refusals on invalid IDs, bad
    `omitMeta` values, or conflicting selectors (`messageId` + `fromMessageId`, `tailFromMessageId` + `beforeIndex`).
  - Focused run: `pnpm check` and `pnpm --silent test:agent server/src/tests/chatWindowEfficiency.test.ts server/src/tests/resources.test.ts`.

### 3. Bounded client refreshes, `hydrateChatWindow`, and older-window Send/Continue (_hard_)

Depends on 2.

- Files:
  - `src/ts/storage/chatStore.svelte.ts`
  - `src/ts/storage/resourceSync.svelte.ts`
  - `src/lib/ChatScreens/DefaultChatScreen.svelte`
  - `src/ts/tests/bootMocks.ts`
  - `src/ts/storage/tests/chatStoreMock.ts`
  - `src/ts/storage/tests/chatWindowClient.test.ts`
  - `src/ts/storage/tests/resourceSyncLive.test.ts`
  - `src/lib/ChatScreens/DefaultChatScreen.controls.test.ts`
  - `src/lib/ChatScreens/DefaultChatScreen.drafts.test.ts`
- Implement D3, D4, and the store/sync installer of D5:
  - In `src/ts/storage/chatStore.svelte.ts`:
    - Update `chatRefreshWindow` and `windowRefreshCopy` to use `tailFromMessageId` (`limit: 2000`) on live-tail
      windows, `fromMessageId` + `startIndex` fallback on detached `hasNewer` windows, and `omitMeta:
[...state.omittedMeta]` on both.
    - Guard `finishIdleChatWindowRefresh` and `finishDeferredChatWindowReload` against downgrading an in-flight
      completed mirror (`isLoaded(ref) && !chatWindow(ref)`) and against regressing a metadata field hydrated while the
      refresh was in flight (retaining the field on equal revision or refusing with `staleChats.add(key)` on a newer
      revision).
    - Add and export `ensureChatTailLoaded(ref)` (for D4), `hasChatPin(ref)`, and `hydrateChatWindow` (for D5, typed
      with existing resource/streaming shapes and returning `"applied" | "busy" | "mismatch" | "old"`, refusing
      complete-mirror downgrades with `"mismatch"` + `staleChats`, preserving live `serverGenerations` streamed row text
      and `hypaV3Data`, and installing into cold pinned job followers).
  - In `src/ts/storage/resourceSync.svelte.ts`, keep `readChatRefreshes`'s `400` whole-`chats` fallback only for older
    servers lacking `chatWindows` (update comments so they do not assume `400` detects D2's new fields), and export
    `applyWindowHydration` enforcing `halted` and `getResourceEpoch()` before delegating to `hydrateChatWindow`.
  - Update exhaustive test doubles `src/ts/storage/tests/chatStoreMock.ts` (`satisfies ChatStoreModule`) and
    `src/ts/tests/bootMocks.ts` (`satisfies BootModules`) for the new `chatStore` and `resourceSync` exports.
  - In `src/lib/ChatScreens/DefaultChatScreen.svelte`:
    - Update `observedTranscript` to remap `windowEnd` by `previous.endId` when a detached `hasNewer` window refreshes
      into another `hasNewer` window.
    - Replace `resolveSendTail`'s `ensureFullChatLoaded` with D4's non-destructive `readDetachedChatRows(ref, { limit:
1 })` pre-check (for `input === ""` checks, aborting cleanly without mutating the window if `"unavailable"`) and
      commit-time `ensureChatTailLoaded` across `sendMain`, `sendDraftMessage`, and `sendChatMain`, resetting
      `windowEnd = null` and `navAnchor = null` once the send commits to the tail.
- Tests & checks:
  - Extend `src/ts/storage/tests/chatWindowClient.test.ts` and `src/ts/storage/tests/resourceSyncLive.test.ts`:
    detached `hasNewer` feed/idle/deferred refresh uses `chatWindows` (`fromMessageId`) with zero whole-`chats` reads;
    more-than-80-row remote append bursts on a tail window preserve held rows via `tailFromMessageId`; hydrated `memos`
    survives window refresh while `oocLog` stays omitted; gated metadata hydration during an in-flight refresh never
    regresses `memos` / `oocLog` (equal revision retains, newer revision retries); in-flight `ensureFullChatLoaded` is
    never downgraded by an older window refresh; `applyWindowHydration` / `hydrateChatWindow` covers windowed apply,
    post-`haltForRestore` / wrong-epoch rejection, cold pinned follower install, `busy` local hold, complete-mirror
    `"mismatch"`, and streamed buffer preservation.
  - Update and extend `src/lib/ChatScreens/DefaultChatScreen.controls.test.ts` and
    `src/lib/ChatScreens/DefaultChatScreen.drafts.test.ts`: Send, `useSayNothing` confirm + cancel (including a failed
    detached tail peek aborting without confirmation or window mutation, and a successful peek followed by a cancelled
    confirmation leaving the detached window intact), ordinary Draft hook, `sendDraftMessage`, and Continue lore-stop
    repeat from a detached `hasNewer` window issue zero `ensureFullChatLoaded` / whole-`chats` reads when no plugin
    requires full history, preserve the detached older window when cancelled or diverted to a Draft hook, and install the
    live-tail window (`windowEnd === null`) when committed.
  - Focused run: `pnpm check` and `pnpm --silent test:agent src/ts/storage/tests/chatWindowClient.test.ts src/ts/storage/tests/resourceSyncLive.test.ts src/ts/storage/tests/resourceSyncHydration.test.ts src/lib/ChatScreens/DefaultChatScreen.controls.test.ts src/lib/ChatScreens/DefaultChatScreen.drafts.test.ts`.

### 4. Server generation job WebSocket `chatWindow` delivery and per-socket callback barrier (_hard_)

Depends on 2.

- Files:
  - `shared/jobs.ts`
  - `server/src/jobs/generationJobs.ts`
  - `server/src/tests/generationDeltaEfficiency.test.ts`
  - `server/src/tests/generationJobs.handoffs.test.ts`
  - `server/src/tests/generationBarrier.test.ts`
- Implement the server and wire halves of D5:
  - Add `GenerationChatWindowEvent` (`type: "chatWindow"`) and the optional `chatView`, `tailFromMessageId`, and
    `omitMeta` fields on `ChatResyncRequest` in `shared/jobs.ts`.
  - Parse `chatView`, `tailFromMessageId`, and `omitMeta` in `handleUpgrade` and on `resync` frames in
    `server/src/jobs/generationJobs.ts`.
  - Track `socketViews` and `SocketWindowCoverage` in `socketChats`; implement `patchFitsCoverage` (after
    `streamedEvent` and `metaFields` projection, checking `set`, `remove`, `merge`, and `mergeUnset` against
    `omittedMeta`) and `chatWindowEvent` (using `tailFromMessageId` / active-generated `fromMessageId` fallback,
    updating `socketChats` only after `sendSocket` returns `true`, and serving ended-grace `chatView=tail` attaches
    directly from `chatWindows` without building a full `ChatBaseline`).
  - Route mismatched `attachChat`, ended-grace attach, `resync`, `switchOwner` promotion, `deliverJobChat` diff/coverage
    fallbacks, and per-socket `hydrateJobChat` (including zero-socket revision-only receipts and mixed legacy + tail
    viewer/owner sets) through the negotiated view, and normalize `receiptOf` (`server/src/jobs/generationJobs.ts`) so
    `chatWindow` deliveries return `{ kind: "chats", id, characterId, revision }` receipts for both `hydrateJobChat`
    and target-chat `emitRecords`.
- Tests & checks:
  - Extend `server/src/tests/generationDeltaEfficiency.test.ts`,
    `server/src/tests/generationJobs.handoffs.test.ts`, and `server/src/tests/generationBarrier.test.ts`:
    `chatView=tail` mismatched attach, omitted-revision cold attach, ended-grace attach, `resync` (including dynamic
    `chatView: "full"` upgrade and updated `tailFromMessageId`), `switchOwner` takeover promotion, fitting subsequent
    `chatPatch` + `streamed` frames vs out-of-window predecessor/removal/omitted-meta (`set`, `remove`, `merge`, and
    `mergeUnset` on `memos`/`oocLog`) fallback to `chatWindow`, zero-socket `hydrateAll` issuing no whole-chat read,
    and mixed legacy-viewer + `chatView=tail`-owner `hydrateAll` sending whole `resource` only to the legacy viewer and
    patch/`chatWindow` (with exact `{ kind: "chats", id, characterId, revision }` receipts) to the tail owner.
  - Focused run: `pnpm check` and `pnpm --silent test:agent server/src/tests/generationDeltaEfficiency.test.ts server/src/tests/generationChatBaseline.test.ts server/src/tests/generationJobs.handoffs.test.ts server/src/tests/generationBarrier.test.ts server/src/tests/generationJobs.test.ts`.

### 5. Client generation job WebSocket `chatView` negotiation and windowed callback barrier (_hard_)

Depends on 3, 4.

- Files:
  - `src/ts/network/generationJobs.ts`
  - `src/ts/network/jobChannel.ts`
  - `src/ts/process/serverCommands.ts`
  - `src/ts/network/tests/generationJobsTransportMocks.ts`
  - `src/ts/network/tests/generationJobsHarness.ts`
  - `src/ts/network/generationJobs.transport.test.ts`
  - `src/ts/network/generationJobs.test.ts`
  - `src/ts/network/jobChannelBarrier.test.ts`
  - `src/ts/process/serverCommands.recovery.test.ts`
  - `e2e/transformAndWindowedSeam.spec.ts`
- Implement the client half of D5:
  - In `src/ts/process/serverCommands.ts` and `src/ts/network/generationJobs.ts`, pass the negotiated view policy
    (`chatView=tail|full`, `tailFromMessageId`, `omitMeta`, and tail-gated `chatRevision`) on WebSocket attach and
    recompute it on `requestResync`; handle `GenerationChatWindowEvent` in `applyGenerationEvent` (`applyWindowHydration`,
    remembered window hydration on `jobChannel`, `"mismatch"` immediate full-upgrade `requestResync`, and `"busy"`
    `resyncAfterLocalWork`), updating `generationJobsTransportMocks.ts` / `generationJobsHarness.ts` if new stubs are
    needed.
  - In `src/ts/network/jobChannel.ts`, extend remembered hydration replay to `chatWindow` snapshots through
    `applyWindowHydration` and update `readChatForReceipt` to request `chatWindows` (installing via
    `applyWindowHydration` with the job's remembered `streaming` list) when the job's target chat is not a complete
    mirror, keeping whole `chats` for complete mirrors and secondary chat refs.
  - Extend `e2e/transformAndWindowedSeam.spec.ts` with a browser check covering detached older-window Send, mismatched
    job attach / resync over a 150-message chat with zero whole-chat HTTP or WebSocket `resource` frames, and warm
    `A → B → A` return.
- Tests & checks:
  - Extend `src/ts/network/generationJobs.transport.test.ts`, `src/ts/network/generationJobs.test.ts`,
    `src/ts/network/jobChannelBarrier.test.ts`, and `src/ts/process/serverCommands.recovery.test.ts`: query-string and
    `resync` view descriptors for windowed, detached, unloaded, complete, and plugin-required tabs; `chatWindow` apply,
    `busy` flush-and-resync, complete-mirror upgrade race (`"mismatch"` → `chatView: "full"` resync), remembered
    `chatWindow` barrier replay, and built-in callback `readChatForReceipt` using `chatWindows` + job `streaming`
    fences.
  - Focused run: `pnpm check`, `pnpm --silent test:agent src/ts/network/generationJobs.transport.test.ts src/ts/network/generationJobs.test.ts src/ts/network/jobChannelBarrier.test.ts src/ts/process/serverCommands.recovery.test.ts`, and `pnpm --silent test:agent --e2e e2e/transformAndWindowedSeam.spec.ts`.

### 6. Measurements, backlog retirement, and architecture guides (_small_)

Depends on 1, 3, 5.

- Files:
  - `docs/reports/measurements/client/windowed-chat-completion-2026-12-09.md`
  - `docs/reports/measurements/README.md`
  - `docs/backlog/known-issues.md`
  - `docs/backlog/deferred-work.md`
  - `docs/backlog/fork-feature-ledger.md`
  - `docs/structure/chat-transcript.md`
  - `docs/structure/chat-screen.md`
  - `docs/structure/chat-store.md`
  - `docs/structure/server-resources.md`
  - `docs/structure/server-generation.md`
  - `docs/structure/network-jobs.md`
- Implement D6:
  - Run headless Chrome CDP measurements under `util/playwright/offline.sh` for (a) warm `A → B → A` 101-row switch
    Longest `RunTask` and click-to-settled timings (confirming `ParseMarkdown` formatting stays `0` and Longest
    `RunTask` drops below the 50 ms Long Task threshold, or recording exact figures), and (b) 150-row detached-window
    Send, detached-window feed refresh, and mismatched-revision job attach/resync HTTP + WebSocket bytes; write the
    dated report and add its row to `docs/reports/measurements/README.md`.
  - Remove the `chat-transcript` entry from `docs/backlog/known-issues.md` once the Long Task target is verified, remove
    the four closed Phase 2 bullets from `docs/backlog/deferred-work.md`, and update `B8`, `RN19f`, and `P3.5` in
    `docs/backlog/fork-feature-ledger.md`.
  - Update the six owning architecture guides (`chat-transcript.md`, `chat-screen.md`, `chat-store.md`,
    `server-resources.md`, `server-generation.md`, `network-jobs.md`) to document progressive deferred chunk arming,
    `fromMessageId` / `tailFromMessageId` / `omitMeta`, detached-window Send/refresh rules, and negotiated `chatWindow`
    job-socket / barrier hydration.
  - Focused run: Prettier on touched Markdown, `pnpm docs:ledger` on each edited guide, `pnpm check:docs`, and
    `pnpm format:check`. (Plan archival into `docs/archived-plan/README.md` happens after the `plan-runner` run's final
    full verification.)

## Verification

- Per slice: `pnpm check:changed` (or `pnpm check`), the slice's focused Vitest files with V6 failure-first proof on
  each new regression test, `pnpm check:tests` when adding/tagging tests, and `pnpm format:check`.
- Full gate after all slices land:
  - `pnpm check`
  - `pnpm check:docs`
  - `pnpm check:tests`
  - `pnpm format:check`
  - `pnpm --silent test:agent`
  - `pnpm --silent test:agent --e2e e2e/transformAndWindowedSeam.spec.ts e2e/serverTransform.spec.ts e2e/lazyChats.spec.ts e2e/jobReattachAndScriptState.spec.ts`

## Limitations

- **Tabs with active whole-history plugin consumers (`loadJobTarget`):** When an enabled v3 plugin allowed on this
  device, a registered `pluginHooks` listener, or a job chat instance can run on the tab, `loadJobTarget` continues to
  hydrate the full chat before the job starts and negotiates `chatView=full`, because `chatOutput` and synchronous/whole
  plugin getters expect a complete transcript.
- **Secondary non-target chats on a job (`job.refs`):** `chatView=tail` governs the job's scoped target chat. Any
  secondary chat record emitted through `job.refs` or recovered in `jobChannel.ts` keeps whole-`chats` delivery because
  the socket carries no per-chat window anchor for arbitrary secondary chats.
- **Direct resource-write `409` conflict recovery (`recoverChatConflicts`):** Optimistic resource-batch `409` conflict
  capture and recovery (`src/ts/storage/resourceSync.svelte.ts` `recoverChatConflicts`) continues to read the conflicted
  chat whole so quarantined whole-chat ops and recovery drafts preserve complete state; bounded partial-window quarantine
  when no read can run remains governed by `chat-store.md`.
- **Whole-chat `reroll` / `unReroll`, slash commands, and Draft-hook fallback:** `reroll()`, `unReroll()`, and
  recognized `/` commands in `processMultiCommand` remain whole-chat writers (`ensureFullChatLoaded` /
  `ensureChatLoaded`), `readInputHistory` (`src/ts/process/inputHooks.ts`) retains its existing tested fallback to
  `ensureFullChatLoaded` when detached reads are unavailable or blocked by local work, the ordinary Continue menu item
  remains disabled while `hasNewer` is true, and client-side synchronous editor token estimates
  (`expandTokenCountText`), `edittrans` with `cbs`, GUI HTML, and `BackgroundDom` keep reading held rows
  (`docs/backlog/deferred-work.md`).
- **Tail append bursts beyond `2,000` rows or `MAX_READ_RESPONSE_BYTES`:** `tailFromMessageId` preserves previously held
  tail rows across remote append bursts up to the `2,000`-row `chatWindows` cap and `MAX_READ_RESPONSE_BYTES`; larger
  bursts cleanly install the byte-bounded newest tail (`hasNewer: false`, `hasOlder: true`) so the reader can page older
  rows on demand.

## Not In This Plan

- Changing `getDatabase()`'s default chat-copy behavior in the v3 plugin sandbox or streaming whole chats into plugin
  iframes (`docs/backlog/deferred-work.md`, Plugin Storage and Data API).
- Windowing `rerollHistory` bundle capture, slash-command processors, chat export, or `getChatBranches` (`branches.ts`).
- Dropping legacy whole-`resource` job-socket support or enforcing a `proto` floor that refuses older open tabs.

## Manual Checks

- On a ~150-message chat with styled rows and no whole-history tab plugins, jump to message #10 via message search
  (`hasNewer: true`), open and cancel the `useSayNothing` empty-Send confirmation (or run a Draft input hook), verify
  the view stays at message #10 with zero `/api/resources/read` whole-`chats` requests in DevTools Network, then send a
  real message and verify the view moves to the live tail via `chatWindows` and streams the reply cleanly.
- With two tabs open on the same ~150-message chat (tab A scrolled back to message #10, tab B at the live tail), edit a
  message or append replies in tab B: verify tab A refreshes its detached window via `chatWindows` (`fromMessageId`)
  without jumping away from message #10 or downloading whole `chats`.
