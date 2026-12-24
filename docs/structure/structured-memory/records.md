# Structured Memory Records: Shapes, Routes, Client, Package

## Scope

- Owns record and chapter shapes and limits, read and edit routes, and the tab's client and Markdown package export.
- See [store](store.md) for the memory tables and their migrations, the `store.memory` write and chapter transactions,
  the run receipt cap and rollups, and native snapshot admission.
- For algorithm selection and enablement, see [Selection in assemblePrompt](../memory.md#selection-in-assembleprompt).
- Follow [the area index](README.md) for projection, writer jobs, prompt reads, threads, lifecycle, rebuild and page
  tools, or [server resources](../server-resources.md) for database transactions, snapshots and epochs.

## Files

- `shared/structuredMemory.ts` defines persisted record shapes (`MemoryEvent`, `MemoryPage`, `MemoryThread`,
  `MemoryFact`, `MemoryRun`), their limits (`STRUCTURED_MEMORY_LIMITS`), evidence (`MemorySource`,
  `MemoryGreetingSource`) and the tab/server routes under `STRUCTURED_MEMORY_PATH`.
- `server/src/data/memoryStore.ts` supplies the reads behind the routes: `readContents`, `readRecord`, `readKindPage`,
  `summarizeRuns` and `prepareRunSummary`. The tables, writes and chapters are [store](store.md#files)'s.
- `server/src/routes/structuredMemory.ts` owns `registerStructuredMemoryRoutes`, `roundOf`, and `savedSceneBudget`.
  `server/src/app.ts` supplies `chatHeld` and `fenced`.
- `server/src/prompt/memory/structured/edits.ts` owns `parseMemoryEdit` and the pure edit functions.
  `server/src/prompt/memory/structured/pages.ts` owns `revertChange`, `revertGroup`, and `laterEventCount`.
- `src/ts/process/structuredMemory.svelte.ts` supplies the route client, `buildStructuredMemoryPackage`,
  `buildStructuredMemoryLog`, and `memoryGreetingHash`.

## Flows

### The read routes

The tab reaches `server/src/routes/structuredMemory.ts` through `STRUCTURED_MEMORY_PATH`. Routes authenticate,
rate-limit and check the epoch (412 `EpochMismatch`). The epoch check and store reads share one synchronous step. See
the `registerStructuredMemoryRoutes` header for paths, limits and refusals. For paged routes including `/threads?ids=`,
search and deadlines, see [cursors, coverage and selected reads](#cursors-coverage-and-selected-reads). For run detail
and the badge, see [Log and health](#log-and-health).

- The contents route strips the per-row byte counts from `store.memory.readContents` and returns metadata without record
  bodies. It includes aggregate `trashBytes` and lists facts by ID and visibility with optional `believes` and
  `suppressed` flags. Read fact text through `/facts` or a single record through `store.memory.readRecord`. Chat files
  use the smaller [`view=export` summary](lifecycle.md#chat-files).
- `readStructuredMemoryContents` shares compatible in-flight requests in the same epoch until a non-GET settles. The
  meter and receipt line can join a full read or use `writer=omit` to skip `writerBlockingReason`. Each caller can leave
  independently. The last departure or `CHAT_MEMORY_WRITE_DEADLINE_MS` aborts the request.
- For a scene page, `sceneBudget=1` adds the saved scene and total required-lane charges against `requiredCap` when
  available. [Pages](panel.md#pages-timeline-and-threads) uses `sceneBudget=only` for just the revision and charges
  (null for a non-scene record or unavailable count). `savedSceneBudget` uses pages, facts and recent eligible texts for
  name matching and forwards cancellation to the tokenizer. A bound Plugin model needs the tab's descriptor.
- `/chapters` returns displayable rows at the current memory revision. The cap charges even malformed rows, which server
  and tab omit from display. See [chapter writes](store.md#chapter-writes) for changes without a revision.
- `/cost` serves [rebuild estimates](rebuild.md#the-cost-preview), `/default-prompts` supplies frames and slot text for
  [prompt fine-tuning](read.md#prompt-fine-tuning), and plugins use
  [`POST /revisions` and `GET .../projection`](projection.md).

### Cursors, coverage and selected reads

`answerRound` checks the opaque [memory revision](store.md#invariants). `readRounds` sends the caller's revision or
carries the first round's into later requests. `readAtOneRevision` restarts a whole read on `changed`, up to
`WHOLE_READ_ATTEMPTS` in all. Rounds list only the needed kinds. `roundOf` and `readKindPage` charge stored bytes before
body reads, serving the first row even over `RouteLimits.memoryPackageRoundBytes` (default `MAX_READ_RESPONSE_BYTES` in
`server/src/app.ts`).

- Cursors are positions except for `/runs`, `/threads`, `/facts` and windowed event reads, which use `seq`. Explicit
  `ids=` on `/story` (up to 200), `/threads` or `/facts` (20 each) resume by position in the deduplicated request list,
  skipping missing IDs.
- `/coverage` reads no transcript. The tab reconciles normalized citations against its held messages. `firstSourceIndex`
  supplies the recorded position. `/coverage` and `/story` accept `direction` and `limit` (1–500, `windowOptions`).
  Windowed coverage adds unrecorded writer runs to the first window under the same byte budget, with `runsNext` and
  `runsCursor` for overflow. Timeline sets `eventsOnly=1` to skip run reads and continuations, leaving an empty `runs`
  array. [Panel reads](panel.md#the-memory-panel)
- `/story` includes retracted events. [Timeline](panel.md#pages-timeline-and-threads) requests loaded IDs at the
  coverage revision with `readStructuredMemoryStoryByIds`. `parseStoryRound` keeps a valid date or ordinal even without
  time text and validates grades with `storedGrade`.
- `readStructuredMemoryFacts` collects all `/facts` rounds at the caller's revision. For chats with a scene, the Facts &
  secrets tab asks for `sceneParticipants=1`. The first round returns IDs from `readSceneParticipants` without the scene
  body or history.
- `/relationships` returns bounded shifts from non-retracted events in storage order with current source positions.
  `readStructuredMemoryRelationships` collects at one revision and sorts by descending position, unknown last and
  reverse storage order on ties. `readStructuredMemoryRelationshipStandings` collects `/relationship-standings` from
  live character pages in storage order, skipping suppressed entries. Page links, name-only targets and read-only legacy
  `relationships` lines can all appear. Legacy lines name live pages by title or alias.
- `/find` takes text or a page ID. See `findPageHits`, `findEventHits`, `findFactHits` and `pageMention`.
  `findStructuredMemory` restarts on revision change. Text search stops at its hit cap. Page lookup uses `view=recent`
  to scan one kind past the cap within a round's byte budget. Server and tab use `recentMemoryPageHits` to cap events by
  current transcript position and threads and facts separately by storage order. Only omitted events set `more` on page
  lookup. [Pages and Timeline](panel.md#pages-timeline-and-threads)

`readAnswer` starts a requested deadline after sign-in, covers the response body and forwards caller cancellation.
Timeline edits, removals and reads, chapter reads and checks, record-now estimates, relationship reads and the Coverage
tab use `CHAT_MEMORY_WRITE_DEADLINE_MS`. Chapter generation and remakes use a [server job](writer.md#the-chapter-call).
See [panel edits](panel.md#panel-edits).

### Log and health

- `GET /runs` lists all kinds newest first. At cursor 0, `summary` includes evicted receipts while `total` counts stored
  runs. `summarizeRuns` checks `MEMORY_HEALTH_ROUND_BYTES` before aggregating. Above the cap the summary is
  `"unavailable"` and pages still work. `prepareRunSummary` defines the SQLite totals and groups.
- `/runs?view=summary` drops details (`summarizeLogRun`). Expanding a row reads `GET .../runs/:runId` without `patches`
  and `patchInput`. Plain `/runs` retains those fields for export. Both views and detail return `logGeneration`, the
  chat's eviction count. A stale supplied value gets 409 `changed`, so the Log refreshes from cursor 0 and export
  restarts.
- `readStructuredMemoryHealth` calls `POST /health` for [the badge](read.md#the-health-badge). The route header defines
  the charge, the prefix the tab resumes and the `"unavailable"` result shared with contents.
  `StructuredMemoryHealthFacts.lastRunFailed` follows the same `writerFailing` rule as a send's `writerState`. Optional
  counters `pendingPatches` and `unsupportedFacts` omit zeros. The tab's `isHealthFacts` accepts each as absent or a
  nonnegative integer. The panel treats missing counters as zero. `parseContents` uses `NO_HEALTH` only when the whole
  `health` field is absent.

### The edit route

The panel sends its read revision and one `StructuredMemoryEdit` through `editStructuredMemory`. After the body read,
structured-memory mutations check the restore maintenance gate in the same synchronous step as the write. Active
maintenance returns 503 with `Retry-After`.

1. The route checks IDs, body and edit shape (`parseMemoryEdit`), then epoch and fence. In `server/src/app.ts`, `fenced`
   refuses a chat in the trash or held by a task, job or rebuild. This keeps a [writer retry](writer.md#a-writer-run) or
   rebuild swap from overwriting an edit. In-job [record now](writer.md#record-now) publishes `openJobStatus` when the
   service exists.
2. The route reads the stored record, applies the pure edit and calls `store.memory.write` without an intervening await.
   Even a no-op passes an empty change set through the revision check.
3. `StructuredMemoryEditAnswer` returns the updated record (null after `factDelete`) and the
   [revision](store.md#invariants) the next edit must name.

See `edits.ts` for bounds and [Limitations](#limitations) for rebuild and compaction behavior.

- `threadAdd` and `factAdd` create records through `addedThread` and `addedFact`. Both refuse while `chatAdoptionHold`
  waits. The first `factAdd` also stores [the facts of old events](#state), as an edit of the one that has its text.
  `applyThreadEdit` handles titles, duplicates, state and reminders. `parseMemoryEdit` in `edits.ts` and
  `isThreadReminder` in `restore.ts` accept a valid `from` ID even when its message is absent.
  [Threads tab and edits](threads.md#threads-tab-and-edits)
- Facts use `applyFactEdit` for `factEdit`, `factLock`, `factKeep`, `factRelease` and `factSuppress`. The route handles
  deletion directly. Subject and holder links supplied on add or edit must name live non-scene pages.
- [Event repairs](lifecycle.md#reconciliation-and-repairs) use `applyEventRepair`. All except retract read the stored
  chat. Retraction passes through `withRetractedEvidence`. For `keepGreeting` the server compares the effective
  character's current greeting to what the tab saw. Keeping it again is a revision-checked no-op. Timeline's `eventText`
  and `eventRelease` read only the event. `applyEventText` and `applyEventRelease` maintain the mark used by
  [re-records](lifecycle.md#reconciliation-and-repairs) and [rebuilds](rebuild.md#what-a-rebuild-keeps).
- `applyPageEdit` handles `placePageId` on the scene and explicit `links` on other live pages. `sectionAdd` allows
  missing prose slots on typed non-scene pages and free headings on notes. `sectionDelete` snapshots a removed non-scene
  section. `sectionKeep`, `relationshipKeep` and `entryKeep` read event statuses to drop retracted provenance when
  clearing `unsupported`.
- `sectionCompact` applies a [compaction preview](page-updates.md#compaction-preview) at its memory revision. It
  rechecks eligibility and `bodyHash` (409 `changed` on mismatch), preserves `userCorrected` and requires a shorter
  body. It skips the `sectionBodyChars` cap so oversized imported sections can shrink.
- Characters accept `relationshipAdd`, `relationshipEdit`, `relationshipDelete`, `relationshipLock`, `relationshipKeep`
  and `relationshipRelease`. Adding or patching converts a legacy `relationships` section once. A manual add reads live
  pages' aliases for that conversion.
- `applyEntryEdit` handles `entryAdd`, `entryEdit`, `entryDelete`, `entryLock`, `entryKeep` and `entryRelease`. A locked
  legacy section sharing the slot blocks adds and edits. Otherwise the edit snapshots the section and turns its lines
  into [entries](page-updates.md#structured-entries). Labels, those of the lines included, are unique per slot under
  `pageEntryKey`. Adds stop at 64 entries per page. User text may reach 4,000 characters. Edits preserve evidence, mark
  corrections and clear disputes. Links must name another live non-scene page or a listed thread. Passing null clears a
  link.

### The revert route

The tab's `revertStructuredMemoryChange` reads the page's current revision, then calls `POST .../revert`. The route uses
the edit route's admission order and fence. The route header owns `StructuredMemoryRevertAnswer`, the cap and refusals.

The route passes the stored page to `revertChange` in `server/src/prompt/memory/structured/pages.ts`, flags restored
evidence through `flagUnsupportedSections`, then commits through `store.memory.write`. See `revertChange` and
`revertGroup` for grouping, no-ops and the newest-first rule. `revertedSection` defines which marks come back, and
`laterEventCount` the notice's count. The new `revert` history entry is read by the writer's next input.

The route answers 409 `superseded` if restoring a relationship would duplicate another relationship's
`relationshipTargetKey`. Undo a writer's recreation first to free that target. The same refusal protects a
`relationships` array (even an empty one) and slots occupied by entries against restoring conflicting prose. Restoring
an entry with a duplicate slot and label instead returns 400.

### The remove route

`POST .../events/remove` `{ revision, ids, orphans? }` deletes retracted events for good, the tab's
`removeStructuredMemoryEvents` from [Timeline's Manage view](panel.md#pages-timeline-and-threads). With `orphans: true`
(the bulk orphan sweep; a boolean when present) the route skips each retracted event that still cites a stored message,
or the greeting while the chat has one, checked against the server's transcript in the write's step. It follows the edit
route's admission order and fence, and `removeRetractedEvents` in `server/src/prompt/memory/structured/reconcile.ts`
builds the change set: [what a removal takes away](lifecycle.md#retraction-and-edits) is the lifecycle guide's. The
route header owns the refusals, the count, and the adoption decline of a chat the removal empties, as
[the clear route](#the-clear-route) declines.

### Held candidates

`GET STRUCTURED_MEMORY_PATH/:characterId/:chatId` includes `heldCandidates` with the contents revision. The panel uses
`POST .../held` with that `revision`, an `action`, and the candidate `id` except when clearing all dismissed entries.
Promotion reuses a live page of the same type that shares a title or alias. Otherwise it creates a page with user naming
and keeps the proposal's reason as its first section when `useReason` is omitted or true. The section can cite the
latest event if it still exists. If that event was retracted, the section retains the citation and is flagged
`unsupported`. The same write removes the proposal. Dismiss, restore, remove, and `clearDismissed` only change the held
list. Every action follows the edit route's epoch, fence and maintenance checks and refuses 400 while `chatAdoptionHold`
waits.

### The clear route

`POST .../clear` `{ revision }` is a start over for a chat with no turn left to record, the tab's
`clearStructuredMemory` ([rebuild](rebuild.md#what-a-rebuild-keeps) owns when the press takes it). The route header owns
what the one write removes, the 409 `changed` while `rebuildCost` still finds a call, and the adoption decline. The
write passes `allowSceneRemoval` and `dropChapters`; runs remain in the Log.

### The restore route

`POST STRUCTURED_MEMORY_PATH/:characterId/:chatId/restore` gives an imported chat the records its file held, after the
whole shape check of `parseRestoredRecords`. `holdsRows` counts live records, trash and runs when deciding whether the
target is empty. Chapter rows and `memory_state` are outside that check. Its steps are in
[Chat files](lifecycle.md#chat-files).

### The Markdown package

`buildStructuredMemoryPackage` collects live pages and events via `/package`, then threads and facts at that revision.
Its private renderers and `memoryPagePath` define the ZIP layout (`timeline.md`, `threads.md`, `facts.md` at
`MEMORY_PACKAGE_VERSION` 3 plus live pages). Only tests call this builder. The panel offers import only.
[Chat file export](lifecycle.md#chat-files) also uses `/package` but requests `includeTrash=1`. See
`StructuredMemoryResult` and `refusalOf` for failures and epoch handling.

[Package import](pages.md#the-import-route) reads those files back on the server. Metadata is authoritative, and line
counts bound text that holds headings, fences or `---`.

## State

- A chat's records are events, pages, threads, facts and runs. An event can cite transcript messages, the chat's
  eligible greeting, or both. A recorded window has a receipt on its run. [Writer commits](writer.md#the-writer-task)
  also copy the receipt to eligible assistant messages. `MemoryFact` stores extracted or user-authored knowledge items
  with `visibility` (`"common"` or `"secret"`), optional `subjectPageId`, `holders`, `suppressed`, and evidence.
- Events recorded before facts were records hold who knows what in `knowledge` alone. While the chat has no fact,
  `factsFromEvents` reads them from active, unsuppressed events for a send, the writer and the scene budget, writing
  nothing, so the Facts tab stays empty. An item of a page gone for good still tells who else knew. The first write that
  stores a fact, or an event naming one, stores these too, at most half of `factsPerChat`, and names them in the events
  by `factId`. An item with `factId`, `visibility` or `subjectPageId` shows that the chat had facts, so deleted ones
  never return.
- `MemoryEventDraft` is what the writer returns; `MemoryEvent` adds what code owns (id, sources, status, grade, repeat
  count). `MemoryRun.analysis` keeps the bounded draft before evidence checks and deduplication, so the log shows what
  the model said even when `eventId` names something else. `MemoryRun.receipt` holds what the run listed; a message's
  `generationInfo.memory` is its copy, or what the send said ([Receipts](read.md#receipts)).
- `MemoryEvent.storyTime` and `MemoryStoryDate` define the story time. Admission validates a `date`'s calendar values;
  existing records can omit it. `parseStoryDate`, `formatStoryDate` and `isStoryDate` define the shared contract.
- `MemoryPage.entries` holds structured slot items across typed non-scene pages (`PAGE_SLOT_SCHEMAS`), with label, text,
  optional links, evidence, and trust flags. `entryId`/`entryBefore` track history; receipts carry `entryLabel`, search
  hits carry `entryId`, and Markdown frontmatter stores entries. Restore rejects duplicate ids or keys, entries on
  `note`/`scene`, invalid entry or `entryBefore` slots, and slot collisions with legacy sections, while keeping distinct
  legacy headings on non-character typed pages restorable.
- `MemoryPage.relationships` holds optional per-target relationship entries (`MemoryRelationship`) on character pages
  instead of a legacy `"relationships"` section; `MemoryPageHistoryEntry.relationshipId` and `relationshipBefore` track
  per-relationship changes independently in history and revert.
- `MemoryPage.placePageId` links a `scene` page to a location. A change to the place text or link stores the prior link
  in `MemoryPageHistoryEntry.placePageIdBefore`. Revert, branch and confirmed tail deletion restore both together. A
  null link or an older snapshot without a link clears it. Merging locations redirects these snapshots. A manual link
  edit blocks reverting an older writer move.
- `prunePageHistory` prioritizes the newest `pageHistoryMinPerTarget` (2) changes and the latest `merge` or `split`
  blocker per `historyTargetKey`. The final cap of `pageHistoryEntries` (80) can drop even prioritized entries. If the
  next change to a retained target is pruned, `afterText` saves its previous text (null for absence) for the diff.
  Without that field the panel uses the next snapshot for the target or its live text.
- `StructuredMemorySettings` carries `relationshipStandingSoftChars` and nullable `relationshipStandingHardChars` (auto
  buffer via `defaultRelationshipStandingHardCap`).
- The writer computes event and knowledge grades as the sum of their axes, omitting `grade` without axes. A page can
  hold a person's grade without axes. `applyPageEdit` sets `gradeByUser` with that choice and clears it with the grade.
- A send's report persists a character item's `slots` as keys and `MEMORY_SLOT_OMISSION_REASONS` codes without section
  text. `eventsStatus` uses `MEMORY_EVENTS_STATUSES`. `parseContextReport` accepts missing fields and legacy `knowledge`
  slots, and refuses malformed values.
- `MemoryThread.reminder` lives in the record JSON and is accepted by `isThread` on restore. See
  [the edit route](#the-edit-route) for how it changes.
- `MemoryChapter` stores the synopsis and its event IDs and marks in story order. `isMemoryChapter` defines its field
  bounds and accepted shape.
- The chapter mark reads the event's JSON body so title, summary and date agree with coverage and story. The tab,
  `memoryChapterMark` and grouping share `storedStoryDate`.
- `memoryChapterUnits` gathers whole `memoryEventGroups` of loose, placed, unretracted events in story order into units
  of `size` to `2 * size - 1`, setting the newest `chapterRecentEvents` aside. A shorter tail closes only when the next
  event, set aside or not, already belongs to a chapter. Invalid dates count as absent.

### Run fields

- [Page updates](page-updates.md#state) owns patch ops, delta bounds, `pendingPatch`, `patchDeferred` and flush results.
- The Log can fall back to legacy `MemoryRun.stageModels` when stage usage is missing.
- `MemoryRun`, `MemoryRunUsage` and `MemoryRunSubject` define the optional run fields, among them `kind`
  (`MEMORY_RUN_KINDS`), `trigger`, `usage.stages` and the auxiliary `subject`. `isWriterRun` accepts an absent kind or
  `record` for replay, prompt pruning, pause and health, coverage, recorded language, and rebuild progress. Listings
  attach a kind only for known auxiliary rows.

## Coupling

- `chatMemoryAlgorithm` in `shared/chatMemory.ts` resolves only a chat's explicit `memoryMode` (with no global
  fallback). Switching modes changes the send and projection readers while the stored records remain available through
  the panel routes. [Selection in assemblePrompt](../memory.md#selection-in-assembleprompt)

- Route answers are shared types since tab code never imports `server/`; each answers with `satisfies`, so a drifting
  store type fails `pnpm check`.
- `app.ts` admits the routes as resource handlers: tracked, refused during shutdown, and `no-store`. `ROUTE_TEMPLATES`
  in `shared/diagnostics.ts` lists each route.

## Invariants

- Only [restore](#the-restore-route) and [import](pages.md#the-import-route) accept whole records from the tab, after
  `parseRestoredRecords` and only for a chat with no rows. The server applies [edits](#the-edit-route),
  [removals](#the-remove-route) and [clear](#the-clear-route) to stored records.
  [Inheritance](lifecycle.md#copies-and-branches) reads the source chat.
  [Adoption](lifecycle.md#adopting-hypav3-summaries) reads the chat's own summaries.
- A page's ID alone makes its package path unique. Encode it with `encodeURIComponent` plus explicit `*` encoding
  because resource IDs can include `/`. The title is for display.
- Preserve `structuredMemory` and persisted discriminator values (D5). Append new values to the appropriate list.
- Tab and server hash anchors by the stored hash version. See `messageSourceHash` and `memorySourceHashFields`. The chat
  store's `rewritten` notice stays raw, and the [memory reaction](lifecycle.md#retraction-and-edits) applies
  stored-version and speaker-change rules.
- A `MemoryUnanchoredSource` forces its event `stale` until a person keeps it. See `MemorySource` for the distinction
  from a known anchor whose message disappears. A run's window holds only anchored sources.
- `MemoryEvent.greeting` and `MemoryRun.greeting` cite the greeting separately as `MemoryGreetingSource` (`fmIndex` from
  `greetingIndex`, and `hash`). Reverse source tables, message reconciliation, page sections and adoption's memo lookup
  use message sources only. Older records can omit the greeting.
- `memoryChatGreeting` selects the eligible greeting for writer, tab and memory task. A reset or `firstMessageDisabled`
  leaves none. Server `greetingSourceHash` and tab `memoryGreetingHash` use `memoryGreetingHashFields` on normalized,
  unexpanded text. Normalize citations and `greetingKept` with `storedMemoryGreeting`, including in raw runs.
  `parseRestoredRecords` refuses malformed citations.
- `coveredMessages` lets a readable, active, unsuppressed event cover a greeting even after it changes.
  `greetingTextMatches` compares just the hash, so moving identical text to another slot preserves a historical match.
  Both the panel's `memoryGreetingChanged` and evidence excerpts use this match. The latter use
  `MEMORY_GREETING_EVIDENCE_ID` (`.`, never a message ID) for a dropped greeting.
- `greetingCited` also requires the exact index. Use it for writer window checks, rebuild validation and `keepGreeting`.
  An exact `greetingKept` match hides the panel's changed label without changing the original citation used for
  evidence.
- A history entry's `before` pairs its body with its provenance and sources so a revert restores them together. See
  `MemoryPageHistoryEntry` for how history represents section and whole-page changes.
- `PAGE_SLOT_SCHEMAS` defines allowed prose and entry slots by type. Notes allow free headings. Retrieval checks eight
  `CHARACTER_SECTION_SLOTS` and skips fully suppressed slots in the report. New character prose uses
  `CHARACTER_PROSE_SLOTS`, lists use `CHARACTER_ENTRY_SLOTS` (including `abilities`), and relationships have a separate
  array. Restore also accepts older character headings, including `knowledge`. See `MemorySection` and `applyPageEdit`.
- `MemoryPage.namedByUser` marks a title or alias list a person chose with a [page tool](pages.md#rename-and-aliases);
  absent means the writer's naming.

## Recipes

- For a persisted field, extend `shared/structuredMemory.ts`, default missing values, add a
  [restore check](lifecycle.md#recipes) in `structured/restore.ts` and update this guide's contract.
- Append new closed values to their `const` list. For an entry slot, check `ALL_PAGE_ENTRY_SLOTS` (parser),
  `PAGE_SLOT_SCHEMAS` (owner), [patch rules](page-updates.md), [retrieval](read.md) and panel labels in `src/lang/`.

## Tests

- `shared/structuredMemory.test.ts` exercises shared contracts on plain records.
- `server/src/tests/structuredMemoryRoutesHarness.ts` seeds a real app through a second store on the same file. It
  freezes `Date` for rate limits. `observeMemoryRows` counts SQLite metadata and body reads.
- `structuredMemoryRoutes*.test.ts` covers fences, maintenance and route behavior. In particular,
  `structuredMemoryRoutes.selectedReads.test.ts` sends the tab client through the real app,
  `structuredMemoryRoutes.entries.test.ts` covers entry links and `structuredMemoryRoutes.facts.test.ts` covers fact
  reads, search, edits, clear and merge remapping.
- `src/ts/process/structuredMemory.test.ts` scripts `authFetch` in Node and imports `parseMemoryPackage` by computed
  path to keep the server graph outside the client type check. `src/ts/process/tests/structuredMemoryPackage.ts` scripts
  one round per route and unzips the builder's output for parser and formatting assertions.
- `server/src/prompt/memory/structured/edits.test.ts`, `entries.test.ts` and `pageSchemas.test.ts` exercise the edit and
  slot rules on plain records. `src/lib/Others/StructuredMemory/TimelineTab.test.ts` controls edit and reread timing
  with scripted replies and fake timers.
- Run `pnpm --silent test:agent structuredMemory edits entries pageSchemas TimelineTab`. No dedicated `slow` cases.
  `e2e/structuredMemoryUi.spec.ts` and `e2e/structuredMemoryLog.spec.ts` exercise the UI consumers. See
  [panel](panel.md#tests), [store](store.md#tests) and [lifecycle](lifecycle.md#tests) for related checks.

## Known Hazards

### Limitations

- Stage counts use the chat's main-model tokenizer. See [writer accounting](writer.md#run-accounting) for the measured
  quantities. Decision: Structured Memory Writer Cost D23.
- Chapters are local display data. A chat file and its restore, an import, the Markdown package, a checkpoint and a chat
  history capture do not carry them; a native snapshot or backup restore and an inherit do. Prompt construction and the
  HypaV3 projection read the underlying memory records. Decision: owner, 2026-11-18.
- The package holds no runs and no page history. Decision: Structured Memory slice 1d, archive.
- A round is bounded but the tab holds the whole package, and `zipSync` runs on the main thread. The table of contents
  has no budget of its own: it grows with the record count and the titles. Decision: Server Byte Budgets D2, archive.
- A `sectionKeep` without `preserve` adds no protection. A regular rebuild drops an unmarked section on a page that
  lacks `reshaped`. With `preserve` the section is `userCorrected`, so a regular rebuild keeps it and compaction skips
  it until the writer replaces the text or a person releases the mark. A fresh rebuild discards both kinds. A person's
  body edit still keeps `unsupported`. Decision: owner, 2026-11-10.
- A page's creation cannot be reverted: that would delete the page and everything citing it. Decision: Structured Memory
  slice 7b, archive.
- Two reverts newest first and then a branch cut between them keep the older entry's `revertedBy`, though the cut
  brought its text back: the badge is wrong and the entry cannot be undone, and the writer is told nothing, since its
  list comes from the `revert` entries the cut dropped. Decision: Structured Memory slice 7b, archive.

### Gotchas

- The limits are starting values. Only `keyLinesPerEvent`, `pageCandidates`, `consecutiveFailures`, `axisMax`,
  `gradeMax`, `importantEventGrade`, and `dedupeSimilarity` are design numbers.
- Native rows can lack `storyTime`, `keyLines`, or `participants` or carry an invalid date. Use the missing-field
  handling in `eventBody`, `eventVectorTexts` and `remappedEvent`, and `storedStoryDate` for dates.
  `memoryEventHasReadableFields` gates send-side coverage, retrieval, vector warming and recording. Panel coverage
  instead reads selected fields and normalizes citations without filtering whole events on that predicate.
