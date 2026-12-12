# Structured Memory HypaV3 Projection

## Scope

- Owns the `hypaV3Data` view of `structuredMemory` records, the tab's sealed copy, plugin refresh, upstream export and
  the reset that returns an adopted chat's field to the projection.
- See [store](store.md) for storage, [records](records.md) for other routes, [memory](../memory.md) for HypaV3's own
  field, and [lifecycle](lifecycle.md#adopting-hypav3-summaries) for adoption.

## Files

- `shared/structuredMemory.ts`: compatibility shapes and seals; `projectHypaV3Data`, `sealHypaV3Data`,
  `isSealedHypaV3Data`, `sealedHypaV3DataIntact`, `sealedHypaV3DataRevision`, `SealedHypaV3Data`,
  `hypaV3DataHoldsSummaries`, `MEMORY_REVISION_CHATS_MAX`, `StructuredMemoryRevisionsAnswer`,
  `StructuredMemoryProjectionAnswer`, `MEMORY_PROJECTIONS_PER_READ`, `MEMORY_RECHECK_WINDOW_MS`,
  `MEMORY_REFRESH_DEADLINE_MS`.
- `server/src/data/memoryStore.ts`: stored-record projection; `projectChatMemory`, `lastMemoryManifest`,
  `readProjectionRevisions`, `revisionToken`.
- `server/src/data/resourceStore.ts`: read overlays and projection reads; `sealedMemoryProjection`,
  `overlayMemoryProjection`, `overlaysMemoryProjection`, `store.memory.readProjection`,
  `store.memory.readProjectionRevisions`.
- `server/src/data/chatStore.ts`: write-time projection rules; `withoutProjection`, `refusesHypaV3Data`,
  `prepareWholeChat`, `prepareOp`.
- `server/src/routes/structuredMemory.ts`: projection and reset routes; the header's `revisions`, `projection`,
  `reset-summaries`, and `resettable`. The reset response is `StructuredMemoryResetAnswer` in
  `shared/structuredMemory.ts`.
- `src/ts/storage/chatStore.svelte.ts`: the held field and its write guard; `keepsHeldHypaV3Data`, `keepsProjection`,
  `sendChat`, `noticeRefusedProjection`, `ChatProjectionState`, `chatProjectionState`, `installChatProjection`.
- `src/ts/plugins/apiV3/v3.svelte.ts`: plugin-read refresh; `refreshChatProjections`, `rotatingWindow`, `chatsOfRead`.
- `src/ts/plugins/apiV3/detachedChatCache.ts`: unloaded plugin reads; `cachedDetachedChatsForRead` checks the cached
  body and its separate projection before reuse.
- `src/ts/process/structuredMemory.svelte.ts`: the tab's route client; `readStructuredMemoryRevisions`,
  `readStructuredMemoryProjection`, `resetStructuredMemorySummaries`.
- `server/src/data/upstream/exportDatabase.ts`: upstream compatibility projection; `projectUpstreamMemory`.
- `src/lang/en.ts` and `src/lang/ko.ts`: the refusal notice; `structuredMemory.projectionWriteRefused`.

## Flows

### The HypaV3 projection

The projection gives HypaV3 readers one summary per active event. `projectChatMemory` reconciles stored messages and
orders events by earliest current source. `orderMemoryEvents` puts greeting citations first. HypaV3 reads a leading
`null` memo as a greeting citation. Projection skips non-object sources, which native snapshots can admit through
`checkMemoryRow`.

`projectHypaV3Data` uses event status for inclusion, even for a suppressed active event. See
[prompt selection](read.md#flows) for separate retrieval rules. `lastMemoryManifest` reads the newest context report
with an items list. Only verified event items contribute to metrics, and the metrics are absent without a manifest.

### A tab's read

`server/src/routes/resources.ts` opts GET and POST whole reads into `memoryProjection`. The stored chat mode and global
Legacy fallback select the algorithm even when the memory switch is off. Budgeted reads charge Structured Memory chats'
stored `memory_events` bytes even if real summaries already own the field.

- `chats` and `chatCollections` use `overlayMemoryProjection`. For Structured Memory with event rows and no stored
  summaries, `sealedMemoryProjection` supplies a sealed value. Even all-retracted events yield a sealed empty list. A
  failure leaves the stored value in place and logs once per chat incarnation.
- `chatWindows` and `chatRows` charge no event bytes. When requested, metadata comes from storage. A bounded open can
  therefore lack a projection until a whole read or plugin refresh. [Chat-file export](lifecycle.md#chat-files) strips
  the seal and its value. [Upstream export](#the-upstream-export) builds an unsealed copy.

### The tab's mirror

`keepsHeldHypaV3Data` drops the refused field and the rest of the tab's write applies. Its comment defines seal, notice
and ownership behavior. Its plugin path includes `setChatToIndex`, `applyChatResult`, and `settleHypaV3Data`. On both
client and server the resulting algorithm comes from the operation that applies, while summary ownership comes from the
held or stored value before the write. In `setChatMeta` an equal mode set can drop out and leave an unset. In
`applyChatResult` an unchanged plugin baseline mode leaves the current mode in place.

`sendChat` omits seals from mirror-built writes and journal snapshots. The server's `withoutProjection` also strips them
from stale writes and exact recovered resends through `prepareWholeChat` and `prepareOp`. For unsealed writes see
`refusesHypaV3Data` and [Invariants](#invariants). [Chat recovery](../draft-recovery.md#chat-recovery) drafts eligible
replayed values; [Apply](../draft-recovery.md#apply) passes the recovery source to `setChatMeta` and preserves refused
unsealed intent without a plugin notice.

`keepsProjection` defines how a stored job copy or feed patch can retain a held projection while a whole read replaces
the field as answered.

### A plugin's read

Full chat reads through `getChar`, `getCharacter`, `getCharacterFromIndex`, `getChatFromIndex`, paged `getChats`, and
`getDatabase` with `characters` refresh the chats they return. Loaded targets go through `refreshChatProjections`.
Summary-only reads use list metadata. Writes and reads excluding characters skip the refresh. Plugin reads exclude
[archived groups](../characters-modules.md#archived-groups). Under the refresh caps, `chatsOfRead` prioritizes the hook
or chat instance's target when present and otherwise the selected chat. See
[chat instances](../plugin-chat-instances.md#what-a-chat-instance-sees) for fixed targets.

1. `refreshChatProjections` calls the tab client's `readStructuredMemoryRevisions`, then the revisions route calls
   `store.memory.readProjectionRevisions`. One request checks due chats within `MEMORY_REVISION_CHATS_MAX`, without
   reading messages. Unchanged tokens need no projection fetch. A log-only auxiliary append leaves an existing memory
   revision intact. [Run storage](store.md#receipts-and-rollups)
2. A null token removes a held seal. For up to `MEMORY_PROJECTIONS_PER_READ` changed non-null tokens,
   `readStructuredMemoryProjection` calls `store.memory.readProjection` through the projection route. This checks event
   bytes before loading stored messages for `sealedMemoryProjection`. Both routes authenticate, rate-limit and check the
   epoch.
3. The tab passes answers and the captured `chatProjectionState` to `installChatProjection`. Its comment defines the
   owner, object, field and revision checks. A memory token must belong to the same epoch and chat incarnation.

Concurrent reads join checks in flight. `rotatingWindow` shares turns across caps. `MEMORY_REFRESH_DEADLINE_MS` bounds
the check (`readWithDeadline`) because a hook's read holds a send. Loaded chats keep their value on failure, refusal or
deadline. The recheck window (`MEMORY_RECHECK_WINDOW_MS`) starts at settlement even on failure. Switching algorithms
drops a held seal locally before any request.

For unloaded chats, `cachedDetachedChatsForRead` keeps the projection apart from the body. It checks revisions on every
reuse of a Structured Memory body without an owning HypaV3 value. A failed check or a disappearing seal with unknown
underlying metadata needs a whole read. `withDetachedDatabaseChats` rechecks the mode and the Legacy fallback captured
at flush. `detachedPluginChat` applies the detached body's mode before returning a sealed value.

### The upstream export

`readSnapshotFile` in `server/src/data/resourceStore.ts` walks the memory tables and keeps event rows for
`projectUpstreamMemory` in `server/src/data/upstream/exportDatabase.ts`. Export resolves the algorithm from the chat's
stored mode before stripping metadata and uses snapshot settings for the Legacy fallback. Conversion uses intact stored
messages so source hashes and the last manifest can still be read. Chats with stored summaries bypass projection and its
failure report. For a Structured Memory chat without stored summaries, a failed memory walk or projection leaves the
stored field in place and reports `memory-unreadable`. A successful projection is unsealed (`memory-projected`) for
upstream restore and re-import as plain HypaV3 data.

### The reset

An adopted chat's stored summaries stay through adoption and [a rebuild](rebuild.md#what-a-rebuild-keeps); this separate
step hands the field to the projection. Contents and `POST .../reset-summaries` share `resettable`. The route checks the
fence, including the chat's trash mark, and eligibility in the synchronous write step. Its `meta` `unset` goes through
`applyChanges` so the feed publishes it to other tabs.

The tab calls `resetStructuredMemorySummaries` and marks the chat stale through `readResetChat` in
`StructuredMemoryPanel.svelte`. Its comment defines readback on every `ok` answer and when a read waits for local work.
A whole read that sees the summaries cleared removes the HypaV3 ownership block on plugin refresh. Echoing the `unset`
would move the revision and could delete a newer value because a `meta` op can apply on a stale revision.

## State

- The [records](records.md#state) are authoritative for the projection. A sealed value can live in the mirror or
  detached plugin cache. `sealHypaV3Data` includes the memory revision in the digest. Presence of the seal identifies a
  projection even if the digest no longer matches.
- `hypaV3Owned` describes the held field. A nonempty, unsealed summaries array owns it for HypaV3.

## Coupling

- The projection returns the `SerializableHypaV3Data` shape in `shared/memory.ts`. `remapHypaV3Metrics` handles each
  metric array independently, so one summary index can appear in more than one array.
- [Snapshot validation](../server-backups.md#validation) shares the walk with upstream export. The upstream
  `readSnapshotFile` can tolerate a memory-walk failure, while native restore refuses it.
- The field's writes go through [the chat store](../chat-store.md). See
  [plugin data access](../plugin-data-access.md#invariants) for the read and setter boundaries.

## Invariants

- Whole-chat reads overlay projections only through `/api/resources`. `readChatSource`, a plain `readRefs`, a job's
  scope, a memory task, the HypaV3 baseline, `chatBaseline`, and a checkpoint's capture read stored data.
- A chat write strips sealed values. A seal authorizes nothing. Plugin refresh installs into the mirror only through
  `installChatProjection`, fenced on pre-await state and without queuing a write.
- The server refuses an unsealed `hypaV3Data` set on a Structured Memory chat with events and no stored summaries,
  except during a checkpoint load. An existing chat with no event rows can still receive summaries on the server. The
  tab guard has no event count: an existing held Structured Memory chat with no real summaries retains its held field.
- Metric indices are positions in the projected `summaries`, never in `events`.

## Recipes

- A new write path of a chat's `hypaV3Data` goes through `keepsHeldHypaV3Data`, so a held projection survives it and a
  sealed value from outside is refused. Follow [Invariants](#invariants) for server readers.
- A targeted server `meta` op reads only the fields it needs (`readMetaFields` in `server/src/data/chatStore.ts`). A
  `hypaV3Data` set adds `hypaV3Data` and `memoryMode` to that set for `refusesHypaV3Data`. A new input to the refusal
  must join the same set.
- When changing a projected field, check `sealHypaV3Data`, `projectUpstreamMemory`'s unsealed output and the
  `HypaV3Modal` reader.
- A new path that copies a whole chat drops a sealed `hypaV3Data` (`isSealedHypaV3Data`) and keeps an unsealed one,
  because the seal names the source chat's memory revision. `duplicateCharacter` in `src/ts/characters.ts` does this
  ([character duplicate](../characters-modules.md#character-duplicate)).

## Tests

- `shared/structuredMemory.test.ts` drives `projectHypaV3Data` and the seal with plain records; it needs no fakes.
- `server/src/tests/structuredMemoryRoutes*.test.ts` uses a real app and feed for projection reads and reset.
- `server/src/tests/memoryStore.test.ts` covers writes and the resource-read budget. `memoryStore.history.test.ts`
  checks greeting citation order.
- `server/src/tests/upstreamExport.test.ts` covers the unsealed export.
- `projectionHistory` in `server/src/tests/memoryFixtures.ts` supplies stored evidence and expected chronological
  projection to route and export tests.
- The tab: `src/ts/storage/tests/chatStore*.test.ts`, `hostApi.test.ts`, `chatMemoryInherit.test.ts`, and
  `HypaV3Modal.fence.test.ts`; `hostApiMemory.test.ts` for a plugin read's refresh, on a scripted `authFetch`, and for a
  read after the reset; `getDatabaseDetached.test.ts` for full, summary-only, paged and cached reads across mode
  changes; `StructuredMemoryPanel*.test.ts` for the reset control.
- Focused command:
  `pnpm --silent test:agent structuredMemory memoryStore hostApiMemory getDatabaseDetached upstreamExport.test.ts src/ts/storage/tests/chatStore*.test.ts hostApi.test.ts chatMemoryInherit HypaV3Modal.fence`.
  No named projection cases run under `slow` or `e2e`. The chat-store group also holds a `slow` chat-create benchmark.
- Not tested: the resource whole-read overlay returning the stored chat and warning once when projection throws;
  `duplicateCharacter` dropping a sealed value (`src/ts/characters.test.ts` covers unsealed summaries only).

## Known Hazards

### Limitations

- A held projection follows the memory revision, not the messages. A message edit or a send's manifest that changes
  reconciliation, the order, or `metrics` without moving the revision shows at the next whole read or the next move of
  the revision. Decision: Structured Memory slice 5g, archive.
- A sustained `getChatFromIndex` loop can exhaust the default per-IP bucket of 2,000 requests per minute. The loopback
  measurement hit it with 70 chats. The calculated threshold is 67 checks every two seconds. Other routes sharing the
  bucket can be refused until it resets. Coalescing adjacent refreshes into one revisions batch would lower the cost.
  Decision: Found Issues Decisions (owner, 2026-11-08),
  [audit](../../reports/measurements/server/structured-memory-2026-11-03.md#getchatfromindex-and-the-rate-limit).

### Gotchas

- A `chatOutput` listener gets the tab's held `hypaV3Data` without a refresh. Unloaded speaker chats that use
  [detached reads](#a-plugins-read) check cached projections on reuse. A listener that needs the newest held projection
  calls `getChatFromIndex`.
- The revisions and projection routes behind `refreshChatProjections` share `authenticatedRouteLimiter`. Within a tab it
  batches due `getChar` targets, while a walk through `getChatFromIndex` checks one target at a time.
- `HypaV3Modal` takes a sealed value as no data: the Structured Memory chat normally opens its own panel. After a mode
  change the HypaV3 modal can still encounter a held seal and displays an empty editor.
