# Display Transforms, Retries, and Result Caches

## Scope

Owns the display transform on both sides: the server's transform service and routes, its result cache, keys and read
guards, and the tab client with its plugin continuations, failures and retries, settled refresh, tab cache and IndexedDB
mirror. [Server generation](../server-generation.md) owns the job runtime the transform's setup reuses,
[scripts and triggers](../scripts-triggers.md) the script stages, and [message rendering](display.md) the browser
display around the transform.

## Files

### Script transform client

- `src/ts/parser/transformClient.ts`: the tab client of `POST /api/transform` (module header; `captureTransform`,
  `CapturedTransform`, `serverProcessScript`, `rerenderMessage`, `resetTransformEffects`).
- `src/ts/parser/transformResults.ts`: the tab's bounded transform cache and its IndexedDB mirror (module header;
  `getTransformResult`, `replaceTransformResult`, `confirmTransformResult`, `clearTransformResults`,
  `setTransformResultsEpoch`, `stopTransformResultsPersistence`). See [Caches](#caches).
- `src/ts/parser/displayTransformRecovery.svelte.ts`: failed display transforms and their retry rounds (module header;
  `markDisplayTransformFailed`, `markDisplayTransformSucceeded`, `showDisplayTransformSource`,
  `displayTransformRetryRound`). See [Display transform failures](#display-transform-failures).
- `src/lib/ChatScreens/settledRender.svelte.ts`: [the mixed render refresh](#mixed-render-refresh).

### Server transform service

- `server/src/prompt/transform.ts` `createTransformService`, `partitionKnownResults`;
  `server/src/prompt/transformCache.ts` for result caching, `server/src/prompt/displayScope.ts`
  `createDisplayScopeLoader` for cached reads and the scoped key inputs (`cachedKeyInputs`), and
  `server/src/prompt/displayKinds.ts` `DISPLAY_KIND_CLASSIFICATION` for cache-key dependencies (`keep`, `drop`,
  `identity`, `scoped`, `dynamic`; [keys](#caches)). Wire shapes: `shared/transform.ts`.

### Transform routes

JWT + epoch, authenticated limiter; each route's contract is its registration's comment.

- `POST /api/transform` and `POST /api/transform/continue` (`server/src/routes/transform.ts` `registerTransformRoutes`;
  `TransformRequest`, `TransformContinueRequest`, `TransformResponse`): the script transform's two calls, with
  [confirmations](#transform-confirmations) and source elision on the first. `boundResponse` reuses measured entry JSON
  for `compressedJsonText`. Compression cuts a 30-message 200 answer to about a ninth of its bytes
  ([measured](../../reports/measurements/server/transform-response-2026-12-03.md)).
- A 30-message transform miss spends about 3% of its time in per-target setup and the rest in each target's Lua and
  script stages, so its targets share only the scope load
  ([profiled](../../reports/measurements/server/transform-miss-profile-2026-12-03.md)).

## Flows

### Display transform

- On a cache miss, the server's first call runs Lua `editDisplay` and the `display` trigger. If tab `editdisplay`
  handlers apply, the tab runs them between calls under the read-only transform context. The server then runs CBS, regex
  scripts and dynamic assets (`server/src/prompt/transform.ts` `runScriptTail`). The translator's browser `edittrans`
  pass is described under [Rendered translation](../translation.md#rendered-translation).
- `captureTransform` uses the chat's [display ids](../chat-metadata.md#chat-binding). It skips the server stage while
  the chat has no server revision. `Chat.svelte` uses `chatSaveVersion` from `src/ts/storage/chatStore.svelte.ts` to
  restart the render after the first save.
- See the `src/ts/parser/transformClient.ts` header for batching, subscriber cancellation, permit lifetime and the
  failure toast. See [server confirmations](#transform-confirmations) for the first-call answer.
- Two-call transform chunks share the transcript charge and must fit the snapshot and retained-scope budgets; both calls
  also bound aggregate serialized responses to 4 MiB and retain their render permit through JSON serialization and
  compression. Consult the [capacity measurement](../../reports/measurements/server/transform-snapshot-2026-11-09.md)
  before changing those budgets.
- `ChatBody` opts into provisional text on stored and plain display paths. `serverProcessScript` requires an exact
  cached `editdisplay` message result and a current capture with no unacknowledged work at capture time. Translation
  inputs and auto-translate probes wait for the answer.
- A message or background target that sends `knownKey` sends `sourceDigest` in place of its source, under its own kind.
  A `needSource` answer resends that target, while its capture is still current, with its source in a new first call
  under the original capture and deadline (the `transformClient.ts` header; the server side is under
  [confirmations](#transform-confirmations)); a capture no longer current settles `cancelled`. A `text` or `translation`
  target always sends its source.
- `Chat.svelte` holds a nonempty locked row until release if `isMessageStreamed` is false. `Chats.svelte` sends
  text-only changes and release to the same mounted `Chat`, so a continue keeps its existing body. See
  `ChatBody.svelte`'s `held` contract for abort, loading and `whenRendered` behavior.

### Transform confirmations

`partitionKnownResults` and the `createTransformService` header in `server/src/prompt/transform.ts` hold the first-call
rule. An exact successful hit on the target's `knownKey` answers `same`. A digest-only miss (`sourceDigest` in place of
`source`) answers `needSource` without a run, and without a load when the `cachedResults` probe sees only such misses.
`targetKey` hashes the digest as the source hash, so both forms share entries.

After a resize, a variant that read neither viewport nor browser language answers `same`; one that did answers in full.
`createTransformCache` in `server/src/prompt/transformCache.ts` holds the result LRU's entry, byte and per-entry limits.

### Transform read guards

The `createTransformService` header holds the stable key, the read guard, the confirmation key and the `cachedResults`
probe. `server/src/prompt/transformCache.ts` holds `DisplayReadTracker`, `buildReadGuard` and the digests that a probe's
or a load's targets share (`readDigests`).

- Each target run owns a `DisplayReadTracker`, created in `prepare` and kept in the snapshot, so a two-call target's
  tracker holds the reads before and after the tab's plugin handlers; the handlers themselves set no flag.
- Readers that record into the tracker: the CBS host's accessors and its views of the job chat and database
  (`createJobCbsHost`), Lua `messages()`, `lastMessageOf`, `setChatVarChanged` and the image getters
  (`createLuaBindings`, whose `classifiedDisplayBindings` list sends any other binding to `markDisplayFallback`), the
  Lua clock and random wrappers (`LUA_HARDENING`, reported as `LuaRunOutput.volatile`), CBS clock and random macros
  (`noteVolatile`), the native trigger `getVar` and `v2Random`, and `repeatBack` in `runScriptTail`.
- A new reader of the transcript, a variable, the viewport, the browser language, the clock or randomness in a display
  stage records into the run's tracker (`RunSetup.tracker`); otherwise a cached variant answers after that input
  changed.

### Display transform failures

- A failed `editdisplay` answer records a `transformFailed` diagnostics notice. A current capture with a message id
  registers transient failures with `displayTransformRecovery.svelte.ts`. See `sendChunk`, `ownChangeSaved` and the
  `transformClient.ts` header for splitting, permanent failures and the binding retry after a local save.
- A single CBS template's work or time limit and a target's trigger effect limit stop automatic retries. A user can
  still re-render the row. The request's shared CBS time and Lua budget remain retryable.
- When a continuation receives a splittable refusal, `sendChunk` releases its original snapshot and permit before
  sending both halves through the first call again, within the same deadline.
- A plugin argument or handler change before a continuation's dispatch cancels its texts and resends them with fresh
  handlers (`retryChangedHandlers`). After `MAX_HANDLER_RETRIES` resends or past the chunk deadline the target fails
  like any other failed answer (above); a capture that is no longer current settles `cancelled`.
- `Chat.svelte` reports display text and the bilingual source through `showDisplayTransformSource` and retries on
  `displayTransformRetryRound`. See the recovery module for source matching and backoff.
- Recovery registration requires `editdisplay` and a captured message id. Greetings have no captured id. Bookmark
  previews can capture one from the message index, while `Chat.svelte` only subscribes a row with the `messageId` prop
  to retry rounds. `BookmarkList.svelte` supplies `bookmarkMessageId` for editing.

### Mixed render refresh

- An `editdisplay` answer for a captured message marks its render mixed if it began with unacknowledged work or its
  chat's install version moved before the answer, including across the plugin continuation.
- A handed-off answer carries its originating capture's install version: the correction also marks itself mixed if it
  began with unacknowledged work, its install version moved during its asset wait, or the originating and correction
  captures have different install versions. A validated handoff still returns its text without another request; the
  mixed report schedules the settled refresh.
- `ChatBody` reports the newest live render once, after any provisional confirmation/replacement decision; `Chat.svelte`
  registers it with `settledRender.svelte.ts`.
- `Chat.svelte` disposes its `waitForSettledRender` registration on unmount or chat/message change and bumps
  `chatBodyRevision` when it drains. The [chat store](../chat-store.md#coupling) supplies the settle inputs.
  Quarantined, deferred and job-blocked writes keep the chat unsettled (`chatHasUnackedWork`), and so does a running
  generation (`isChatGenerating`).
- This refresh covers the server transform; the browser CBS pre-pass keeps its own reactivity, and rows rendered before
  this window receive no refresh (they update on remount).

## State

### Caches

- The server result LRU stores text and emotions (`server/src/prompt/transformCache.ts` `createTransformCache`) under a
  stable key without the chat revision, viewport, browser language, chat variables or global variables. Each entry
  carries a read guard of what its server stages read ([read guards](#transform-read-guards)), so a remount after a
  save, a resize or a new message misses only the rows that read the changed input.
  - The `createTransformService` header in `server/src/prompt/transform.ts` lists the key's inputs (`baseKey`,
    `targetKey`). `DISPLAY_KIND_CLASSIFICATION` and `isDisplayKeyKind` in `server/src/prompt/displayKinds.ts` pick the
    setting revisions it holds.
  - The result probe and scope loader use `DISPLAY_COLLECTIONS` to skip the `statics` usage counters. A send updates
    those counters without invalidating the cached configuration. Every loaded setting still contributes its revision to
    the raw configuration cache key.
  - A probe checks character revisions by id for the owner, stored speakers and requested sources. While the transcript
    is cached, it reuses the metadata digest and, for unchanged global variables and client environment, the read guard
    inputs. After transcript eviction it reads `chatMeta` without loading messages.
  - The loader caches raw characters and pinned versions by epoch, kind, id and revision (128 entries, 8 MiB). Each
    projection still gets fresh character shells and counts its card data toward the snapshot budget.
  - `createDisplayScopeLoader` (`cachedKeyInputs`) digests the `ui` settings and only the modules, preset, model preset,
    model profiles and persona the chat uses, plus whether each bound and sent id exists, so editing a record the chat
    does not use keeps the key.
  - A chat pinned to a character version snapshot renders with its
    [effective character](../server-generation.md#effective-character). The loader reads only that snapshot, by id, and
    never adds it to the scope's `revisions` (unknown kinds stay in `baseKey`, which the probe's revisions would never
    match). Instead `ownerIdentity` folds the snapshot id and its record revision into the owner's display identity, in
    the load and in `cachedResults` before the memo comparison, so head and snapshot renders never share an entry.
  - A message target's `chatIndex` is its absolute transcript index (the held window's `startIndex` plus the local
    offset), so loading an older page or the full hydration before a send keeps every row's key. The key hashes the
    source after the browser pre-pass, which answers index and seeded-pick macros from the same absolute coordinates
    ([Display](display.md#display)).
  - The tab's `handlers` value is a fingerprint of its owned display or process hooks
    ([plugin hook entry points](../plugin-sandbox.md#hook-entry-points)), so it repeats across reloads.
- The transform service: its result LRU (up to four guarded variants per stable key, each charged its estimated retained
  bytes), pending two-call snapshots and pins, plus `createDisplayScopeLoader` (raw configuration, transcript and card
  caches, shared read-only, with a fresh projection per request, bounded memos of scoped key inputs and record digests,
  and the current global-variable values). Maintenance aborts renders and empties these caches; shutdown aborts renders
  and clears the loader ([chat pipeline](../chat-pipeline.md)).
- Tab transform (`parser/transformResults.ts`): its header has the bounds and eviction, the `transformClient.ts` header
  `knownKey`, `same`, the emotions, and the generation fences.
  - `serverProcessScript` builds the tab identity and the separate batch and operation keys. See `getTransformResult`
    for the exact-source check after hashing. `entryDigests` keeps the wire SHA-256 in memory per entry version. A hit
    refreshes memory and mirror recency. A later `same` promotes the hit again in memory only.
  - The identity holds the captured message id and absolute transcript index, never the held-array offset.
    `Chats.svelte` captures both per row (`absoluteChatIndex`) and hands them through `Chat.svelte` and
    `ChatBody.svelte` to `captureTransform`; other callers derive the index from `chatWindow` when they capture.
  - Viewport and browser language stay out of the identity but in the batch key and the request, so after a resize the
    entry still matches and sends its `knownKey` when it is eligible (a simple character, or a key whose emotions the
    tab applied or confirmed empty), and the server's read guard decides. Provisional text shows only in the tab
    environment its entry version was last confirmed in (`entryEnvironments`, memory only); a hydrated entry adopts the
    environment of its first observation, and a handed-off correction (`provisionalOutcome`) applies only in its
    request's environment.
  - `resourceClient.ts` clears the entries on a changed epoch (`setResourceEpoch`) and at once on `epochMismatch`;
    [Script transform client](#script-transform-client) has the other resets (`rerenderMessage`,
    `resetTransformEffects`).
  - Message `editdisplay` results with a reload-stable `handlers` value are mirrored in the origin's
    `risu-transform-results` IndexedDB database, rows keyed by `[epoch, identity]`. The `transformResults.ts` header has
    its bounds, epoch retention, hydration and failure rules. `setResourceEpoch` starts persistence for the loaded epoch
    (`setTransformResultsEpoch`); `epochMismatch` or an empty epoch stops it (`stopTransformResultsPersistence`) and
    leaves the memory LRU.
  - After a reload the hydrated text shows provisionally and, for `simple` callers, sends `knownKey`; `same` still needs
    a retained [server cache](#transform-confirmations) hit, an unchanged source and absolute transcript index.
- `ChatBody`'s `finishedRows` admits a provisional row only after an unchanged, unmixed confirmation (its module header;
  [Display](display.md#display)).

## Coupling

- `stores.svelte.ts` imports `resetTransformEffects` from `transformClient.ts`, which imports the stores back. The
  `ReloadGUIPointer` subscriber in `stores.svelte.ts` skips its first, synchronous call so that loading either module
  first never calls into the other before its bindings exist (`stores.importOrder.test.ts`); keep the module-level reads
  lazy.
- Plugin argument writers bump the generation in `src/ts/plugins/pluginArgumentRevision.ts`
  ([plugin-sandbox invariants](../plugin-sandbox.md#invariants)). `handlersAreCurrent` in `transformClient.ts` compares
  it and the handler fingerprint with the batch's capture.

- [Scripts and triggers](../scripts-triggers.md) owns script execution.
  [Server generation](../server-generation.md#runtime-modules) owns the job runtime the server transform reuses
  (`createRunSetup`, `JobScope`). [Message rendering](display.md#display) owns the surrounding display, translation and
  sanitizing steps.

## Invariants

- Plugin continuations run with `PluginCallContext.purpose: "transform"`; the host's write boundary and API results are
  owned by [plugin-sandbox](../plugin-sandbox.md#invariants) and the
  [plugin author contract](../../plugin-api/hooks.md#read-only-transform-continuations).
- Transform batches key the captured plugin context as well as the server context so purposes, owner lifetimes and job
  parents cannot be borrowed from another call. Job-channel callbacks keep their normal write contract.

## Recipes

- For batching, retries or locking changes, follow [the transform client](#script-transform-client) and the
  [display transform flow](#display-transform) from context capture through the row update.
- A resource kind that `jobScopeKinds` loads (a section, a settings collection, presets, modules or characters) needs a
  `DISPLAY_KIND_CLASSIFICATION` entry. An unclassified kind enters every transform key by whole revision
  (`isDisplayKeyKind`), and the classification test in `transformService.test.ts` fails. See
  [adding a resource kind](../server-resources.md#recipes).

## Tests

Runner, slow-test, and timing rules belong to [test-harness](../test-harness.md).

- Server transform:
  `pnpm --silent test:agent server/src/tests/{transform,transformService*,transformBudget,dynamicAssets}.test.ts`.
- Tab client:
  `pnpm --silent test:agent src/ts/parser/tests/{transformClient*,transformResults,displayTransformRecovery.svelte}.test.ts`.
- `src/ts/parser/tests/transformClient.test.ts` fakes requests and time with the mocks and setup of
  `transformClientHarness.ts`, which `transformClient.reload.test.ts` (owned handler identities and the IndexedDB round
  trip across reloads) shares. It controls binding retry by changing the chat's unacknowledged-work state and render
  locking through `transformReactive.svelte.ts`. `transformClient.handlerFence.test.ts` changes plugin arguments between
  the two calls.
- `src/ts/parser/tests/transformResults.test.ts` runs the IndexedDB mirror on `fake-indexeddb`.
- `src/lib/ChatScreens/Chat.settledRender.svelte.test.ts` holds transform replies to drive cache confirmation, chat
  acknowledgement and whole-reply lock transitions.
- `e2e`: `pnpm --silent test:agent --e2e e2e/serverTransform.spec.ts e2e/transformGolden.spec.ts`. The golden spec
  compares final browser HTML against `server/src/tests/fixtures/baseline/markdown.json`.
- Not tested: direct cache-key variation for context preset/persona ids, greeting index and background target kind.
  Binding refusals and the greeting's retry after a save have separate coverage.

See [message rendering](display.md#tests) for the tab parser command and media coverage.

## Known Hazards

### Issues

- Unconfirmed: Re-render can visibly replace a row body twice. `e2e/serverTransform.spec.ts` allows up to two targets in
  one request, with a cache bypass only on the first. A browser measurement on 2026-11-14 observed one body replacement
  per click with plain, randomized and interactive content.

### Limitations

- Plugin-private writes and allowed indirect host effects can change opaque handler output without invalidating its
  transform cache entry. See the [host write boundary](../plugin-sandbox.md#invariants). Decision: the
  [plugin author contract](../../plugin-api/hooks.md#read-only-transform-continuations); a plugin-side "re-render me"
  call is to be part of the plugin API design (owner, 2026-11-10).
- On a chat switch, already-dispatched chunks can finish before row unmount cancels their last subscribers. See the
  permit rules in `transformClient.ts`. Decision: Found Issues Decisions (owner, 2026-11-08),
  [measurement](../../reports/measurements/client/render-work-budget-2026-11-05.md#acceptance-after-slices-14).
- A chat write the render does not read still moves the chat revision, which rows that read the transcript or a clock or
  random value are guarded on: with `useAutoSuggestions` on, a suggestion save (`Suggestion.svelte`, `setChatMeta`)
  re-renders those rows on the next visit, and a `{{random}}` row can change. Decision: Found Issues Decisions (owner,
  2026-11-08).
- When whole-chunk cancellation aborts a chunk's first `/api/transform` call (`postOnce`, `transformClient.ts`) before
  its headers arrive, `snapshotGone` stays `true` and the chunk releases its permit at once, though the server may have
  stored the snapshot: it lives until its 30 s TTL and counts toward `MAX_TRANSFORM_SNAPSHOTS_PER_CLIENT`, so the next
  chunk can evict a live one (`SnapshotExpired`, a raw row, one retry round). Decision: Implementation Audit Fixes R4
  (2026-11-06), to avoid holding a permit 30 s on every scroll-away abort.
- A Re-render's cache bypass (`noCacheNext`) is consumed when its operation is created. A `cancelled` settlement
  restores it, including departures in a surviving chunk (`transformClient.ts` `restoreBypass`, `departed`, `settle`).
  Before that settlement a same-input replacement can send `noCache: false` and read the old server cache. Decision:
  excluded as an edge (2026-11-05),
  [RW3](../../reports/audits/finished-plans/render-work-budget-2026-11-05.md#rw3--a-departed-forced-refresh-can-leave-its-replacement-using-the-old-server-cache).
- A permanent display failure is not remembered: when another target of the same row fails transiently (a legacy
  rendered translation's paragraph beside an oversized original), that row's retry round rerenders it whole, so the
  permanent target is requested and its toast shown again every round. A fix would remember terminal outcomes per
  target. Decision: owner, 2026-11-10 (known-issues review): per-target terminal outcomes are not worth their lifecycle
  state.
- A request of the old source still in flight when its message is edited can fail after the edited source renders. The
  failure is recorded against the source shown then, so its retry round rerenders the edited row once (typed form input
  included). The capture carries no shown source to fence it. Decision: owner, 2026-11-10 (known-issues review): one
  extra rerender is accepted.
- The transform's invalidation guarantee does not cover inlay records or file existence read by Lua
  `getCharacterImage`/`getPersonaImage`; those inputs are not keyed. Decision: owner, 2026-11-10 (known-issues review):
  a media revision in the key waits for a card that needs it.
- A `{{random}}` or clock row may change when it remounts after its chat changed. After eviction or Re-render elsewhere,
  a random/clock/plugin row can be refilled with different text under the same key, and `same` can still confirm the
  tab's older text: the key names inputs, not output. Decision: owner, 2026-11-10 (known-issues review): upstream
  re-evaluates these on every render too.
- The transform result mirror in IndexedDB keeps a deleted message's text until the budget evicts it or the epoch
  changes; only a Re-render deletes a message's rows. A full answer another tab received before this tab's Re-render can
  still be written after it and return on a later reload (the Re-render generation is per tab); another Re-render
  recovers. Decision: Transform Cache Stability plan, slice 5 (2026-12-03): a cross-tab generation would need a shared
  clock or tombstones for a rare stale display.
- Resize and rotation do not re-render rows; the new viewport takes effect on the next remount. Decision: owner,
  2026-11-10 (known-issues review): the next remount is enough.
- A transform entry hydrated from IndexedDB does not record the viewport or language it was rendered in: after a reload
  in another window size or language, a row whose server stages read them shows its stored text provisionally until the
  answer replaces it. Decision: runtime seam remediation plan, slice 4 (2026-12-03): the first observation adopts the
  tab's environment so reload provisional display keeps working; an in-tab change withholds it.
- A [permanent display failure](#display-transform-failures) is not retried when only the stored data shrinks: a
  transcript or character trimmed under the limit renders the row on its next mount or a Re-render, not on its own.
  Decision: owner, 2026-11-10 (known-issues review): a fix needs its own invalidation of the remembered failure when
  stored data shrinks (the per-target outcomes of the toast entry above would not clear it).
- For plugin-handler requests, `server/src/prompt/transform.ts` `createTransformService` checks the shared scope against
  the 8 MiB snapshot limit before preparing each cache miss; an oversized scope fails every uncached target, while
  cached hits still answer. Decision: Display Evaluation S3, [archive](../../archived-plan/README.md).
- A script whose output size varies (`{{random}}`, a clock) can fail the head limit once and fit on the next run; it is
  still marked permanent. Decision: owner, 2026-11-10 (known-issues review).
- A tab of a newer build left open while the server is downgraded sends digest-only `background` targets, which the
  older server refuses with 400 as a permanent failure: the render keeps its text from before the server transform,
  shows the failure toast and drops the cached result; a later render may succeed with the full source, and a reload
  loads the matching client. Decision: Transport Traffic Remediation (Limitations), 2026-12-09.
