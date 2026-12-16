# Live-Update Feed: Socket, Hello, Frame Admission, Chat Entries, Publication Budget

## Scope

- Owns the server's change feed and live-update socket, including `hello`, frame admission, record patches, the chat
  writer's own change, feed summaries and bodies, coalescing, replay payloads and publication budgets.
- Not here: the socket's client and the save loop it feeds ([live updates](live-updates.md#feed-connection)); the
  store's commits, chat summaries, and the epoch ([server resources](server-resources.md)); jobs, the job socket and
  channel ([server generation](server-generation.md)); the memory tasks of `memoryTask` frames
  ([memory](memory.md#background-memory-task)); the translation runs of `translation` frames
  ([translation](translation.md#server-progress-and-cancel)).

## Files

- `server/src/data/changeFeed.ts`: the feed (`createChangeFeed`, `ChangeFeedEvent`): publish order and listener
  failures.
- `server/src/routes/events.ts`: `createEventSockets` owns `hello`, fan-out and [frame admission](#frame-admission).
  `attachWebSocket` in `server/src/app.ts` dispatches `/api/events/ws` (`EVENT_FEED_PATH`) outside the HTTP app and its
  limiter. See `createEventSockets` for JWT admission and `proto` logging.
- `shared/events.ts`: `EventFeedFrame`, `EventFeedClientMessage`, `ChatStreaming`, `ChatStreamingSnapshot`,
  `MemoryTaskEntry`, `GenerationProgressEntry`, `TranslationProgressEntry`, `TranslationRunOutcome`.
- `shared/resources.ts`: what a `change` frame carries (`ChangeSet`, `ChatDeltaBody`, `ChatRowDeltaBody`) and its sizes
  (`MAX_FEED_PATCH_BYTES`, `SMALL_FEED_PATCH_BYTES`, `MAX_FEED_PUBLICATION_PATCH_BYTES`).
- `server/src/data/chatStore.ts`, feed parts: a by-id group's [entry](#feed-chat-entries) and the writer's own change
  (`ChatWriteChange`).
- `server/src/data/resourceStore.ts`, feed parts: the publishing scope ([coalescing](#coalescing-and-publish-order),
  [budget](#publication-budget)), `applyChanges`' `changes` and `committed` options (`WrittenChanges`), and
  `publishStreaming`.

## Flows

### Live-update hello

`server/src/app.ts` wires the synchronous snapshots in the `createEventSockets` comment. `revisionDigest` over
`resources.listRevisions()` and `resources.cursor()` describe the same commit boundary for
[tab reconciliation](live-updates.md#feed-connection). `helloDigestMemo` in `server/src/app.ts` reuses only the digest,
while epoch and committed cursor match; every other hello field is sampled on each connection.

- `hello.rerollInPlace` advertises [in-place rerolls](server-generation.md#reroll-in-place) to the
  [tab's capability reader](live-updates.md#feed-connection).
- `hello.build` is the served client's build id, `formatBuildId(readServerBuildInfo(...))`, read again for every hello
  so a rebuild under a running server reaches tabs on their next hello ([build info](build-test-platforms.md#state)). An
  unknown build (`formatBuildId` gives null) or a throw omits it like `digest`. The tab compares it with its own bundle
  for the [server upgrade notice](network-jobs.md#server-upgrade-notice).

### Frame admission

The event feed retains the verified expiry from `authorizeFeed` in `server/src/routes/auth.ts`. An active socket can
advance its verified deadline before expiry with an `auth` client message checked by `authorizeFeed`; an unrefreshed
socket loses its presence and closes with 1000 at that deadline. Frame sends, registration, and presence lookups also
check the deadline if the timer is delayed. Only the loopback auth bypass has no deadline. When an unrefreshed socket
closes, the [tab reconnects](live-updates.md#feed-connection) with a fresh JWT and reconciles from the new hello.

See `send` and `MAX_BUFFERED_BYTES` in `server/src/routes/events.ts` for admission. `hello` is checked against queued
bytes alone. A socket that cannot take a frame is terminated, and its client [reconciles](#live-update-hello). The
[publication budget](#publication-budget) limits the optional payloads the store can add to a `change` frame before
socket admission.

### Presence

See `createEventSockets` for `register` validation, the published presence list, and the newest-registration rule for
`isHost`, `clientName` and `sendToClient`.

After updating presence, `onRegister` reissues pending
[remote-command notices](self-host-server.md#remote-command-routes) to a registered host. `remoteCommand` addresses the
target and `remoteCommandState` the sender. The addressed frames wake the [tab](live-updates.md#feed-connection) to read
over HTTP. Only a compatible host read delivers the command body.

### Feed record entries

For a record patch op, `writePatch` compares stored values after normalization with `feedPartsPatch` or `feedPatch`.
Projected and hidden hydration kinds get refs only. `copyFeedPatch` checks the byte cap and detaches values from the
store cache. `recordResource` publishes nested dictionary and name-keyed changes in `entryPatch` so older clients fall
back to a read. Other field and id-keyed changes use `patch`. See [tab admission](live-updates.md#live-updates).

### Own chat changes

- A server writer that passes `changes: true` with its `committed` hook to `applyChanges` gets
  `committed(applied, written)`: `written.chats` holds each by-id chat group's change as stored (`ChatWriteChange`),
  aligned with `applied.chats`, uncapped, `undefined` for a group without a by-id change.
- A generation job uses the change to advance its [delivery baseline](server-generation.md#job-chat-and-barriers) and
  refresh the job's chat through `refreshChatAfterWrite` (`jobs/jobScope.ts`). The HypaV3 memory task
  (`prompt/memory/memoryTasks.ts`) reads the stored `meta` to count a summary only when its `hypaV3Data` survived the
  write guard.
- The feed's capped body is taken from the same change; the [publication budget](#publication-budget) and the HTTP batch
  body leave `written` unchanged.

### Feed chat entries

For a by-id group, `applyGroup` keeps the summary and optional body in a feed-only `LiveChatChange`, separate from the
HTTP `ChatGroupResult` and the writer's `ChatWriteChange`. `chatFeedChange` in `server/src/data/chatStore.ts` selects at
most one fitting body. The wire contract in `shared/resources.ts` (`ChangeSet`, `ChatRowsManifest`) gives the preference
order for a whole-row patch, field/text diffs and a changed-row manifest. When `targetedMeta` in `applyGroup` changes
metadata, `selectChatBytes` compares the stored **metadata alone** to `SMALL_FEED_PATCH_BYTES`. Above that threshold,
only field deltas or a manifest can carry the change. See
[chat writes](server-resources.md#chat-writes-and-checkpoints).

The entry carries a `summary` when the group changed the stored projection or the last message's time or preview
(`headBefore` and `lastMessageHead` in `applyGroup`). A message op that changes the last message's `time` or its preview
(`formatChatMessagePreview`: collapsed whitespace, at most 120 characters) thus republishes `lastMessagePreview` without
a metadata change; an unchanged summary goes as `summaryBase` (`ChangeSet`).

`chatRowDiff` sizes a text diff with a placeholder. Only a selected `rowDelta` gets the old text's hash.
`stagedRowDiffs` in the [client chat store](chat-store.md#summaries-and-refresh) checks the retained prefix fits. When
`text.base` is present it also verifies the old length and hash. Older senders can omit it. Follow
[client patch handling](live-updates.md#chat-live-updates) when changing the body or manifest.

Live non-deletion entries and the full revision listing carry `trashedAt` beside the revision. `coalescedChat` keeps the
later mark even when its body is dropped. Cursor replay (`listChanges`) adds an entry's published payload only while the
store retains it ([process memory](server-resources.md#process-memory)): the whole entry for a key written once in the
interval, else, for a chat, only the last write's `summary` and `trashedAt`. Without it the replay carries a bare ref,
and the [tab reads back an unknown mark](live-updates.md#chat-live-updates).

Trash and restore publish the mark and summary without an order change. Permanent deletion, including retention purge,
publishes a tombstone (`revision: null`) plus an order ref when the store updated the order. See
[server chat trash](server-resources.md#chat-trash) for write admission.

A [character version change](server-resources.md#character-version-store-side) publishes in one frame the head's ref,
the new snapshot's ref or a deleted one's tombstone, and for each chat whose pin, `fmIndex`, or `loreOverrides` it
rewrote, trashed ones included, a ref with summary and trash mark and no body; a tab holding such a chat reads it back.

### Coalescing and publish order

- See `recordChat`, `mergeChanges` and `coalescedChat` for how repeated refs drop bodies and preserve provable
  summaries. `publishing` publishes independently committed nested writes even when their enclosing write fails.
- `createChangeFeed` keeps listener publications in order and isolates listener errors. `broadcast` in
  `server/src/routes/events.ts` fans out each event before the next, using one UTF-8 byte count for all sockets.
- Store invalidations reach `memoryTasks.invalidate` after publication. If trashing a chat cancels its memory task, the
  socket sends the committed trash mark before the resulting `memoryTask` status.
- `change.cursor` accompanies committed refs, including nested commits. A lock-only frame has no cursor, and older
  servers may omit it.

### Publication budget

- One outermost publishing scope with recorded changes produces one `change` frame. Empty scopes, such as a cold
  checkpoint write, produce no frame. `publishing` sets the scope boundary, including a feed listener's later write.
- `budgetedEntries` applies `MAX_FEED_PUBLICATION_PATCH_BYTES` once to the merged scope. See the constants and
  `ChangeSet` in `shared/resources.ts` for the per-entry cap, counted fields, and drop rule. Refs, including chat
  `trashedAt`, and `streaming` lists survive budget trimming.
- A job's `committed` hook returns lock lists before the scope publishes, so the socket sends them with their chat refs.
  `publishStreaming` can also publish a release without refs.

## State

- The feed and sockets retain no replay history. The store keeps the revision log and a bounded
  [in-memory payload cache](server-resources.md#process-memory). Even without a feed, `retainPayload` receives each
  budgeted record and chat entry. `listChanges` runs `budgetedEntries` again across the requested interval, so a
  [reconnecting tab](live-updates.md#feed-connection) can receive fewer payloads than a continuously connected one.

## Coupling

- [Server resources](server-resources.md): the store publishes each commit to the feed, and
  [chat summaries](server-resources.md#chat-summaries) are what an entry carries.
- [Job chat delivery](server-generation.md#job-chat-and-barriers) negotiates metadata separately. A job socket with
  `meta=fields` can receive `metaFields` in a `chatPatch`. Legacy sockets receive changed metadata as whole `meta`.
- The client, [live updates](live-updates.md#feed-connection), reconciles on reconnect and applies the entry forms.

## Invariants

- Resource, chat, and order refs in `change` frames describe only committed store writes
  ([Invariants](server-resources.md#invariants)); `publishStreaming` can publish locks without a write, and
  `memoryTask`, `handoff`, `generation`, and `translation` frames describe process-local transitions
  (`shared/events.ts`). Keep `generation` and `hello.generations` content-free as specified by
  `GenerationProgressEntry`, and `translation` and `hello.translations` as specified by `TranslationProgressEntry`: no
  message text and no failure text. A run's `ended` follows the `change` frame of its write.
- A frame is never split ([Publication budget](#publication-budget)); a frame a socket cannot take closes that socket
  ([Frame admission](#frame-admission)).
- Addressed remote-command notices use `sendToClient`, never `feed.publish`; reconnect registration repeats open
  commands from the process-local registry, not from a feed buffer.

## Recipes

- A new frame kind: add it to `shared/events.ts`, send it through `routes/events.ts` `send` so
  [frame admission](#frame-admission) measures it, and teach the client (`src/ts/network/eventFeed.ts`,
  [live updates](live-updates.md#feed-connection)) to apply it. A new optional payload of a `change` entry goes through
  `budgetedEntries`, so the [publication budget](#publication-budget) counts it.

## Tests

[Shell tests](self-host-server.md#tests) describe the in-process fixture.

- `chatMetadataCoalescingEvents.test.ts` identifies the job fixture's SQLite connection by its epoch and counts
  transactions on it, so background writes in other stores cannot alter the coalescing assertion.
- Feed:
  `pnpm --silent test:agent server/src/tests/{changeFeed,changeFeed.patches,chatFeedPatches,events,chatMetadataCoalescingEvents}.test.ts`.
  `slow`: none of its own.
- See [server resource tests](server-resources.md#tests) for the retention purge's tombstone,
  `resourcePatchParts.test.ts` for `entryPatch`, and `chatWindowEfficiency.test.ts` for targeted metadata deltas.
- For client reconnect and replay tests, see [live updates](live-updates.md#tests).

## Known Hazards

### Limitations

- The publication budget covers optional payloads only. Refs and lock lists are unbounded (512-character ids, a
  character deletion's every chat ref, no in-process op cap); refs alone past the socket budget close the socket, and
  its client [reconciles](#live-update-hello). See [tab feed locks](live-updates.md#feed-locks) for the revision used by
  the receiver. Decision: Per-Event Server Work D5, archive.
- Measuring every candidate payload serializes it once, including rejected payloads, before the final frame
  serialization. Decision: Per-Event Server Work D5, archive.
- Feed payload construction runs on the serving thread. A rename reads/parses the last row via `messages_position` for
  `lastMessageAt` and `lastMessagePreview` (`lastMessageHead`). A group that changes messages can read it before and
  after inside its transaction. See `chatFeedChange` for the bounded feed-only row walk and
  [Own chat changes](#own-chat-changes) for the uncapped writer path. Decision: Per-Event Server Work D6, archive; ST04
  in the [server migration audit](../reports/audits/codebase/server-migration-2026-10-26.md).
- Summary comparison uses stored projection text without parsing metadata, unless that projection is missing or stale
  (`freshSummaryText` rebuilds it from parsed metadata). Outside the targeted metadata path, a metadata change past
  `MAX_FEED_PATCH_BYTES` parses metadata before and after for the field diff; a targeted group diffs only its named
  fields. Decision: Server Byte Budgets D4 and Per-Event Server Work D7, archive.
- The server logs a socket's `proto` once on connection at `RISU_LOG_LEVEL=debug`. Diagnostics omits it
  ([diagnostics](diagnostics.md#limitations)). Decision: Found Issues Clearance Q8 (owner, 2026-11-09).
- A streaming checkpoint's `change` frame carries the row to every subscriber, the owner tab included, whose job socket
  already streams it. Decision: owner, 2026-12-09, transport-traffic audit (owner suppression deferred).
