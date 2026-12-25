# Display Transforms, Retries, and Result Caches

## Scope

Owns tab-requested `editdisplay` and `editprocess` transforms, plugin continuations, retries, settled refresh and result
caching on both sides. See [message rendering](display.md) for the surrounding browser stages and
[scripts and triggers](../scripts-triggers.md) for script execution.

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

- `server/src/routes/transform.ts` registers `POST /api/transform` and `POST /api/transform/continue`. See
  `registerTransformRoutes` for authentication, limiter, body cap and epoch checks. Both `TransformRequest` and
  `TransformContinueRequest` return `TransformResponse`.
- `boundResponse` reuses measured entry JSON for `compressedJsonText`. Keep serialization and compression inside the
  server permit. See the [response measurement](../../reports/measurements/server/transform-response-2026-12-03.md).

## Flows

### Display transform

- `captureTransform` needs a saved chat and all three [display IDs](../chat-metadata.md#chat-binding). Without them
  callers skip the server stage. `Chat.svelte` watches `chatSaveVersion` in `src/ts/storage/chatStore.svelte.ts` to
  render again after the first save. A plugin hook's chat supplies the display IDs even when the hook's own CBS parse
  uses a different [captured preset](runtime.md#evaluation).
- On a miss, `server/src/prompt/transform.ts` runs the stages below. With handlers, the tab runs them between calls
  under the read-only transform context. Each target has its own variable overlay. Writes there are visible to that
  target's later stages only. See `runScriptTail` in `server/src/prompt/scripts.ts` for the final server stage.

| Mode          | Tab callers                                                                                             | Server before handlers                                              | Server after handlers               |
| ------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------- |
| `editdisplay` | `ParseMarkdown` (message or background), [rendered translation](../translation.md#rendered-translation) | Lua `editDisplay` on the source, then the owner's `display` trigger | CBS, regex, eligible dynamic assets |
| `editprocess` | HypaV3 modal `processRegexScript`, plugin `parseRisuChat` with `processRegex`                           | No script stage                                                     | CBS and regex                       |

- Targets share the scope load, Lua budget and cumulative CBS time. Two-call chunks also share the transcript charge and
  must fit the snapshot and retained-scope budgets. Both calls cap serialized responses at 4 MiB. See
  [capacity](../../reports/measurements/server/transform-snapshot-2026-11-09.md) and the
  [miss profile](../../reports/measurements/server/transform-miss-profile-2026-12-03.md).
- See the `src/ts/parser/transformClient.ts` header for batching, subscriber cancellation, permit lifetime and the
  failure toast.
- `ChatBody` opts into provisional text on stored and plain display paths. `serverProcessScript` requires an exact
  cached `editdisplay` message result and a current capture with no unacknowledged work at capture time. Translation
  inputs and auto-translate probes wait for the answer.
- `Chat.svelte` holds a nonempty locked row until release if `isMessageStreamed` is false. `Chats.svelte` sends
  text-only changes and release to the same mounted `Chat`, so a continue keeps its existing body. See
  `ChatBody.svelte`'s `held` contract for abort, loading and `whenRendered` behavior. A streamed row is mounted anew
  with its final text, which can come after its lock's end, and shows the streamed text (`previousBody`) until that is
  transformed.

### Transform confirmations

The tab sends `sourceDigest` in place of `source` for a `message` or `background` with `knownKey`. A `text` target
(including a greeting without a message ID) or `translation` always sends its source. Both source forms share a
`targetKey`. The first call answers each target once (`partitionKnownResults`, `createTransformService`).

| Answer       | Meaning and next step                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------ |
| `same`       | A successful cache hit matches `knownKey`. Reuse tab text without replaying emotions.            |
| `results`    | Full answer, including a different cached variant, a fresh run or a failure.                     |
| `pending`    | Use the snapshot for a continuation with handler outputs, errors or cancellations.               |
| `needSource` | Digest miss. Resend the source once in a new first call under the original capture and deadline. |

`cachedResults` can answer digest misses without loading a projection when its admission checks pass and every
source-bearing target hits. The tab starts the upload without waiting for sibling handlers. A stale capture or last
subscriber departure settles `cancelled`. Continuations return full results for surviving targets.

### Transform read guards

The server pairs a stable key with a digest of what the target read. `buildReadGuard` in
`server/src/prompt/transformCache.ts` uses loaded values even when the target wrote a variable. Only transcript or
volatile reads depend on the chat revision. Viewport and browser language are checked independently when read. Targets
in a load or probe share `readDigests`.

- `prepare` creates a `DisplayReadTracker` per target. The snapshot retains it across both calls. Tab handlers set no
  flags, but CBS in their returned text runs under the tracker.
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

The tab and server both key a message by ID and absolute `chatIndex`. `Chats.svelte` passes `absoluteChatIndex` through
`Chat.svelte` and `ChatBody.svelte` to `captureTransform`. Other callers add the local offset to `chatWindow`'s
`startIndex`. Paging keeps the key stable. For a row the source hash covers the text after the
[CBS pre-pass and first asset pass](display.md#display). See [server scope](#server-results-and-scope) for invalidation
and [tab results](#tab-results-and-indexeddb) for provisional text and epoch changes.

### Server results and scope

- `createTransformCache` bounds text and emotions by count and retained bytes, with up to four
  [guarded variants](#transform-read-guards) per stable key. The `createTransformService` header lists the `baseKey` and
  `targetKey` inputs. `noCache` invalidates all variants and prevents older runs from refilling them.
- The probe and `createDisplayScopeLoader` use `DISPLAY_COLLECTIONS` to skip `statics` usage counters. The raw
  configuration cache keys every loaded setting by revision. For results, `isDisplayKeyKind` selects whole revisions
  from `DISPLAY_KIND_CLASSIFICATION`, with global variables checked by the read guard.
- `keyInputsOf` digests the relevant UI fields, resolved modules, prompt and model presets, main and sub profiles,
  persona and existence of bound and sent IDs. A scoped revision change can miss `cachedKeyInputs` but still hit the
  same result after loading.
- `cachedResults` checks character revisions by ID for the owner, stored speakers and requested sources. A retained
  transcript allows reuse of its metadata digest and, for unchanged globals and client environment, guard inputs. After
  eviction the probe reads `chatMeta` without loading messages.
- For a [pinned card](../server-generation.md#effective-character), both load and probe include the version ID and
  revision in `ownerIdentity`. Keep the snapshot out of the scope's `revisions` so its key matches the probe.
- The loader caches raw cards and versions by epoch, kind, ID and revision (128 entries, 8 MiB). Projections use fresh
  character shells and charge card data toward the snapshot budget. Maintenance aborts renders, drops pending snapshots
  and clears results and scope caches. Shutdown aborts renders and clears the loader.

### Tab results and IndexedDB

- `serverProcessScript` builds separate identity, batch and operation keys. `getTransformResult` requires an exact
  source after hashing. `entryDigests` memoizes the wire SHA-256 per entry version. A hit promotes memory and mirror
  recency. A later `same` promotes it again in memory only.
- Viewport and browser language enter the batch and request but stay out of the identity. After a resize the server
  [read guard](#transform-read-guards) decides. The tab sends `knownKey` for `simple` characters or keys whose emotions
  it applied or confirmed empty. Only full answers apply emotions, and only for non-simple characters.
- Provisional text requires the last confirmed environment (`entryEnvironments`, memory only). Hydrated text adopts its
  first observed environment. A handed-off `provisionalOutcome` applies only in its request's environment.
  [`finishedRows`](display.md#caches) waits for unchanged, unmixed confirmation before storing a provisional row.
- The origin's `risu-transform-results` mirror stores confirmed message `editdisplay` rows by `[epoch, identity]` with
  no hooks or reload-stable `handlers`. `handlerSet` fingerprints owned [hooks](../plugin-sandbox.md#hook-entry-points)
  using script, arguments and order. An unowned handler makes the set document-local.
- In `src/ts/storage/resourceClient.ts`, changing the epoch calls `setTransformResultsEpoch`, which clears memory and
  starts asynchronous hydration for a nonempty epoch. Disk can retain four epochs. `epochMismatch` stops persistence
  before clearing memory. See `transformResults.ts` for eviction, hydration races and memory-only fallback.
- `rerenderMessage` drops this message's entries, including unhydrated rows in the active epoch. `resetTransformEffects`
  keeps confirmed text on GUI reset but clears emotion tracking. Both fence pending answers.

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
- `server/src/tests/transformServiceHarness.ts` uses a temporary resource store, counts Lua calls and holds regex
  workers until release. See `transformService.identity.test.ts` for probes and `transformService.sourceDigest.test.ts`
  for message and background confirmations, response budgets and compression.
- `src/ts/parser/tests/transformClientHarness.ts` fakes requests and time for `transformClient.test.ts` and
  `transformClient.reload.test.ts`. It controls binding retry through unacknowledged work and locking through
  `transformReactive.svelte.ts`. `transformClient.handlerFence.test.ts` changes plugin arguments between calls.
- `src/ts/parser/tests/{transformClient.reload,transformResults}.test.ts` use `setupTransformIndexedDB` from
  `src/ts/parser/tests/transformIndexedDb.ts` to share a `fake-indexeddb` mirror across simulated pages in one test. Its
  `drain` waits for database opens and transactions without advancing the app clock. Teardown stops the registered
  writers.
- `src/lib/ChatScreens/Chat.settledRender.svelte.test.ts` holds transform replies to drive cache confirmation, chat
  acknowledgement and whole-reply lock transitions.
- `e2e`: `pnpm --silent test:agent --e2e e2e/serverTransform.spec.ts e2e/transformGolden.spec.ts`. The golden spec
  compares final browser HTML against `server/src/tests/fixtures/baseline/markdown.json`.
- Not tested: changing only the context preset/persona IDs or greeting index in a cache key. Binding refusals and the
  greeting's retry after a save have separate coverage.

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
- The IndexedDB mirror can retain deleted text across epoch changes until eviction. Re-render removes a message's rows
  in the active epoch, but another tab can still write an older answer after it. Re-render again to recover. A cross-tab
  generation would require a shared clock or tombstones. Decision: Transform Cache Stability plan, slice 5 (2026-12-03).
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
