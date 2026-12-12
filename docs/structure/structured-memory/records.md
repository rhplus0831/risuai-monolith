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

The tab's reads reach `server/src/routes/structuredMemory.ts` through `STRUCTURED_MEMORY_PATH`. Routes authenticate,
rate-limit and check the epoch (412 `EpochMismatch`). The route header owns paths, answers, round ordering, limits and
refusals. Epoch check and store reads share one synchronous step. The opaque `revision` ([a token](store.md#invariants))
ties rounds together.

- Contents and record reads use `store.memory.readContents` and `store.memory.readRecord`. See
  `registerStructuredMemoryRoutes` and `writerBlockingReason` for the contents fields. Title readers use `writer=omit`
  to skip the writer check or join a full read. In one epoch callers share compatible `readStructuredMemoryContents`
  requests until a non-GET settles. Each caller can leave independently. The last departure or
  `CHAT_MEMORY_WRITE_DEADLINE_MS` aborts the request.
- The store keeps each row's byte count for server budgets. The contents answer sends only the aggregate `trashBytes`.
  It lists facts by id and visibility with optional `believes` and `suppressed` flags. Read the text through `/facts`.
- A scene read with `sceneBudget=1` adds the saved scene and total required-page charges against `requiredCap`.
  `sceneBudget=only` answers just `revision` and that charge, without the record: `null` for a page that is not a scene
  or when no count can be made. `savedSceneBudget` uses pages, facts and recent eligible texts for name matching. It
  passes request cancellation to the tokenizer. [Pages in the panel](panel.md#pages-timeline-and-threads)
- `/coverage` reads no chat: the tab reconciles its normalized citations against the transcript it holds. The route
  header and `firstSourceIndex` own the fields and ordering. [The memory panel](panel.md#the-memory-panel)
- `/story` sends stored display fields, including for retracted events. Without IDs or window parameters it uses a
  positional cursor. [Timeline](panel.md#pages-timeline-and-threads) calls `readStructuredMemoryStoryByIds` with the
  loaded event IDs and coverage revision. `parseStoryRound` preserves a valid date or ordinal independently of missing
  time text and validates grades through `storedGrade`.
- `/relationships` pages non-retracted events with valid relationship shifts in storage order, charging stored bytes
  before body reads. It bounds display fields and resolves source positions against the current chat. The client
  `readStructuredMemoryRelationships` collects at one revision with cancellation and the memory-write deadline, then
  orders by descending source position (unknown last, reverse storage order on ties).
- `/relationship-standings` pages live character pages' current relationship standings in storage order (including
  read-only parsed lines from legacy `relationships` sections and both page-linked and name-only targets). The client
  `readStructuredMemoryRelationshipStandings` collects all rounds at one revision.
- `/facts` pages stored `MemoryFact` records in storage order by `seq` cursor (or up to 20 explicit `ids=`), charging
  stored bytes. The client `readStructuredMemoryFacts` reads all facts at the caller's required revision. The Facts tab
  requests `sceneParticipants=1` when a scene is listed. The first round then includes the participant IDs from
  `readSceneParticipants`, keeping the scene body and history off the wire.
- Windowed reads keep a long chat's panel bounded: `/coverage` and `/story` take `direction` and `limit` (1 to 500,
  `windowOptions`) and page events by `seq` through `readKindPage`; windowed `/coverage` charges initial-window writer
  runs against the same stored-byte budget as events and pages overflow runs with `runsNext`/`runsCursor`. Timeline sets
  `eventsOnly=1` to skip run metadata, bodies and continuations while retaining the empty `runs` array.
- `/story?ids=` (up to 200), `/threads?ids=` (up to 20), and `/facts?ids=` (up to 20) charge stored bytes before reads
  and continue by position in the deduplicated ID list. `/runs?view=summary` drops details (`summarizeLogRun`).
  `GET .../runs/:runId` returns the Log detail without `patches` and `patchInput`. The plain `/runs` export retains
  those fields when stored.
- `/chapters` returns displayable rows at the current memory revision. Its byte cap, in the route header with the cost
  and remove contracts, charges even malformed rows, which server and tab omit from display.
  [Chapter writes](store.md#chapter-writes) say what changes without a revision.
- `/find` takes text or a page id. See `findPageHits`, `findEventHits`, `findFactHits` and `pageMention`.
  `findStructuredMemory` restarts on revision change. Text search stops at its hit cap. Page lookup uses `view=recent`
  to scan one kind past the cap within a round's byte budget. Server and tab use `recentMemoryPageHits` to cap events by
  current transcript position and threads and facts separately by storage order. Only omitted events set `more` in page
  lookup. [Pages and Timeline](panel.md#pages-timeline-and-threads)

- A round reads the revision alone and lists only its kinds: `/runs`, `/threads`, `/facts` and windowed event reads by
  `seq` cursor (`readKindPage`), the others by position. The byte budget is `RouteLimits.memoryPackageRoundBytes` in
  `server/src/app.ts`, default `MAX_READ_RESPONSE_BYTES`; `roundOf` defines charging before body reads and the soft
  first-record rule. `/cost` is [rebuild's cost preview](rebuild.md#the-cost-preview), with no record sent.
- `GET /default-prompts` returns the server's prompt frames and slot text for the settings editor.
  [Prompt fine-tuning](read.md#prompt-fine-tuning) owns that flow. The plugin's batched `POST /revisions` and per-chat
  `GET .../projection` are in [projection](projection.md).
- `GET /runs` feeds the Log: all kinds newest first, with a chat-wide `summary` at cursor 0. `total` counts stored runs,
  while the summary includes evicted receipts. `summarizeRuns` checks `MEMORY_HEALTH_ROUND_BYTES` before aggregating.
  Above the cap the summary is `"unavailable"` and pages still work. `prepareRunSummary` defines the SQLite totals and
  groups.
- Both `/runs` views and run detail return `logGeneration`, the chat's eviction count, and refuse a stale supplied value
  with 409 `changed` (route header), so the Log refreshes from cursor 0 and export restarts.
- `readStructuredMemoryHealth` calls `POST /health` for [the badge](read.md#the-health-badge). The route header owns the
  charge, the prefix the tab resumes, and `"unavailable"`, which contents also answers over the round budget.
  `StructuredMemoryHealthFacts` owns the fields: `lastRunFailed` is `writerFailing`, the rule a send's `writerState`
  reports `failed` by, and the store omits zero optional counters such as `pendingPatches` and `unsupportedFacts`. The
  tab's `isHealthFacts` accepts them absent or nonnegative integers, and the panel reads absent counts as 0, the value
  `NO_HEALTH` holds.
- Timeline's edits, removals and reads, chapter reads and checks, and record-now estimates use
  `CHAT_MEMORY_WRITE_DEADLINE_MS`; panel callers opt into it for coverage rounds. Chapter generation and remakes use a
  [server job](writer.md#the-chapter-call). `readAnswer` starts the deadline after sign-in, covers the response body and
  forwards caller cancellation. [Panel edits](panel.md#panel-edits)

### The edit route

The panel calls `editStructuredMemory` with the revision of its read and one `StructuredMemoryEdit`. The route header
defines the request, body cap and refusals; `parseMemoryEdit`, `applyPageEdit`, `applyThreadEdit`, `applyFactEdit`,
`applyEventText`, and `applyEventRelease` own admission and the changes to stored records.

Every structured-memory mutation checks the restore maintenance gate after body reads, in the same synchronous step as
the mutation, and refuses with the resource routes' 503 and `Retry-After` while maintenance is active.

1. The route checks ids, body and edit shape, then the epoch, then the fence. From the epoch check through
   `store.memory.write` there is no await. `fenced` in `server/src/app.ts` refuses while the chat's task, a job or a
   rebuild holds the chat, or the chat is trashed. Its comment says why, [a writer's retry](writer.md#a-writer-run) of
   an old answer and a rebuild's swap among them. In-job [record now](writer.md#record-now) publishes `openJobStatus`
   when the service exists.
2. The route reads the stored record, applies the pure edit and calls `store.memory.write` at the client's revision. A
   no-op still sends an empty change set through the revision check, so a stale edit is refused too.
3. `StructuredMemoryEditAnswer` gives the current record and the [revision](store.md#invariants) the next edit must
   name.

A `thread` edit goes through `applyThreadEdit`, whose comment and the route header own the title, duplicate-title, state
and reminder rules. `parseMemoryEdit` (`edits.ts`) and `isThreadReminder` (`restore.ts`) accept a `from` that is a
resource id even when the message is absent. [Threads tab and edits](threads.md#threads-tab-and-edits)

A `threadAdd` names no stored record. The route reads contents, refuses while `chatAdoptionHold` waits, and writes what
`addedThread` makes at the client's revision.

[Event repairs](lifecycle.md#reconciliation-and-repairs) call `applyEventRepair`, reading the stored chat in the same
step except for retract. Retraction also passes through `withRetractedEvidence` before the write. For `keepGreeting`,
the route supplies the owner's current stored greeting to `applyEventRepair` for comparison with what the tab saw.
Keeping the same greeting again is a revision-checked no-op.

Timeline sends `eventText` or `eventRelease`, both of which read only the event. See `applyEventText` and
`applyEventRelease` for the stored fields they change. [Re-records](lifecycle.md#reconciliation-and-repairs) and
[rebuilds](rebuild.md#what-a-rebuild-keeps) consult the mark when replacing an event.

`sectionCompact` applies a [compaction preview](page-updates.md#compaction) as a person's body edit that leaves
`userCorrected` as it stood. It rechecks eligibility, refuses 409 `changed` when `bodyHash` of the stored body is not
the preview's, and needs a strictly shorter body, which skips the `sectionBodyChars` cap so an oversized imported
section can shrink. The panel sends the preview's memory revision.

`sectionKeep` also reads event statuses so it can drop retracted provenance when clearing `unsupported`. `sectionAdd`
allows missing `allowedProseSlots(page.type)` from `PAGE_SLOT_SCHEMAS` on typed pages and free headings on `note` pages;
`sectionDelete` removes a non-scene section with an `edit` entry holding its snapshot, and `page` edits also allow
`placePageId` on `scene` and explicit `links` on live non-scene pages. Character relationship entries accept
`relationshipAdd`, `relationshipEdit`, `relationshipDelete`, `relationshipLock`, `relationshipKeep`, and
`relationshipRelease`; adding or patching converts any legacy `relationships` section once so a character page holds
only structured `MemoryPage.relationships`. Structured knowledge entries accept `factAdd` (held while `chatAdoptionHold`
waits), `factEdit`, `factDelete`, `factLock`, `factKeep`, `factRelease`, and `factSuppress`. Typed non-scene pages with
entry slots (`PAGE_SLOT_SCHEMAS`) use `entryAdd`, `entryEdit`, `entryDelete`, `entryLock`, `entryKeep`, and
`entryRelease`; locked legacy sections sharing an entry slot block `entryAdd` and `entryEdit`, while unlocked legacy
sections are removed with a revert snapshot. Labels are unique per slot under `pageEntryKey`; a page holds at most 64
entries. User text may reach 4,000 characters. Entry edits preserve evidence, mark corrections, and clear disputes;
keeps drop retracted evidence. Page links must name another live non-scene page, and thread links must name a live
thread; null clears either link on an edit.

See `parseMemoryEdit`, `applyPageEdit`, and `applyFactEdit` for rule bounds, and [Limitations](#limitations) for what a
rebuild or compaction keeps.

### The revert route

The tab's `revertStructuredMemoryChange` reads the page's current revision, then calls `POST .../revert`. The route uses
the edit route's admission order and fence. The route header owns `StructuredMemoryRevertAnswer`, the cap and refusals.

The route passes the stored page to `revertChange` in `server/src/prompt/memory/structured/pages.ts`, flags restored
evidence through `flagUnsupportedSections`, then commits through `store.memory.write`. See `revertChange` and
`revertGroup` for grouping, no-ops and the newest-first rule. `revertedSection` defines which marks come back, and
`laterEventCount` the notice's count. The new `revert` history entry is read by the writer's next input.

The route answers 409 `superseded` if restoring a relationship would duplicate another relationship's
`relationshipTargetKey`. Undo a writer's recreation first to free that target. Once a character has a `relationships`
array, even an empty one, the same refusal prevents restoring the old prose section alongside it.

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

`buildStructuredMemoryPackage` collects pages, events, threads and facts at one revision, then renders and zips
`timeline.md`, `threads.md`, `facts.md` at `MEMORY_PACKAGE_VERSION` 3 plus live pages. The panel offers import only. The
builder's private renderers and `memoryPagePath` define the format and ordering. Its comment defines retries. See
`StructuredMemoryResult` and `refusalOf` for failures and epoch handling.

[Package import](pages.md#the-import-route) reads those files back on the server. Metadata is authoritative, and line
counts bound text that holds headings, fences or `---`.

## State

- A chat's records are events, pages, threads, facts and runs. An event can cite transcript messages, the chat's
  eligible greeting, or both. A recorded window has a receipt on its run. [Writer commits](writer.md#the-writer-task)
  also copy the receipt to eligible assistant messages. `MemoryFact` stores extracted or user-authored knowledge items
  with `visibility` (`"common"` or `"secret"`), optional `subjectPageId`, `holders`, `suppressed`, and evidence.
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
- `prunePageHistory` retains up to `pageHistoryEntries` (80) entries while protecting `pageHistoryMinPerTarget` (2)
  newest entries plus `merge`/`split` blockers per target. When pruning removes the next change for a retained blocker,
  `afterText` saves that change's previous text (or `null` for absence) for the diff. Without this field, the panel
  still uses the next snapshot for the target or its live text.
- `StructuredMemorySettings` carries `relationshipStandingSoftChars` and nullable `relationshipStandingHardChars` (auto
  buffer via `defaultRelationshipStandingHardCap`).
- The writer computes event and knowledge grades as the sum of their axes, omitting `grade` without axes. A page can
  hold a person's grade without axes. `applyPageEdit` sets `gradeByUser` with that choice and clears it with the grade.
- A send's report is no record, but its codes are persisted: a character item's `slots` keep slot keys and
  `MEMORY_SLOT_OMISSION_REASONS` codes, never section text, and `eventsStatus` is one of `MEMORY_EVENTS_STATUSES`.
  `parseContextReport` reads reports without them and refuses malformed ones.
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

- `chatMemoryAlgorithm` in `shared/chatMemory.ts` resolves a chat's explicit mode or the global legacy settings.
  Switching modes changes the send and projection readers while the stored records remain available through the panel
  routes. [Selection in assemblePrompt](../memory.md#selection-in-assembleprompt)

- Route answers are shared types since tab code never imports `server/`; each answers with `satisfies`, so a drifting
  store type fails `pnpm check`.
- `app.ts` admits the routes as resource handlers: tracked, refused during shutdown, and `no-store`. `ROUTE_TEMPLATES`
  in `shared/diagnostics.ts` lists each route.

## Invariants

- A route writes a closed edit applied to the record as stored ([the edit route](#the-edit-route)), or on
  [the inherit route](lifecycle.md#copies-and-branches) the records it builds from the source chat, or on
  [the adopt route](lifecycle.md#adopting-hypav3-summaries) the events it builds from the chat's summaries, or on the
  decline route a held chat's decline. [The restore route](#the-restore-route) and
  [the import route](pages.md#the-import-route) alone write records the tab sent: for a chat with no rows, after
  `parseRestoredRecords`.
- [The remove](#the-remove-route) and [clear](#the-clear-route) routes take ids or nothing and write a removal the route
  works out from the stored records.
- A package path never holds a raw id: a resource id may hold `/`, so the id part is `encodeURIComponent` with `*` also
  encoded. It alone makes a path unique; the title part is display.
- `structuredMemory` and every value in the module's `const` lists are persisted: never rename one (repository invariant
  D5). A new value is added to its list.
- Tab and server hash anchors by the stored hash version. See `messageSourceHash` and `memorySourceHashFields`. The chat
  store's `rewritten` notice stays raw, and the [memory reaction](lifecycle.md#retraction-and-edits) applies
  stored-version and speaker-change rules.
- A `MemoryUnanchoredSource` forces its event `stale` until a person keeps it. See `MemorySource` for the distinction
  from a known anchor whose message disappears. A run's window holds only anchored sources.
- A chat's greeting is cited apart from the message sources: `MemoryEvent.greeting` and `MemoryRun.greeting`, a
  `MemoryGreetingSource` (`fmIndex`, the effective index `greetingIndex` reads, and `hash`). It is no `MemorySource`, so
  the reverse source tables, reconciliation, page sections, and adoption's memo lookup stay message-only, and a record
  without it reads as before.
- Server `greetingSourceHash` and tab `memoryGreetingHash` share `memoryGreetingHashFields` on the stored, unexpanded
  text, so markup and a changing CBS value leave the hash stable. `memoryChatGreeting` selects the eligible greeting for
  the writer, the tab and the memory task, and `greetingCited` checks its identity. A chat with `firstMessageDisabled`
  set has none, like a reset chat, so no new citation reads it and a stored one no longer matches.
- Normalize stored greeting citations with `storedMemoryGreeting`, including in raw runs. The same shape applies to
  `greetingKept`. `parseRestoredRecords` refuses malformed values for either field.
- A greeting citation covers whether or not it still matches: `coveredMessages` lets the greeting leave the prompt once
  an active, unsuppressed event cites one. `greetingCited` decides only the panel's changed label (where a matching
  `greetingKept` also hides it) and the evidence lane, which excerpts a dropped greeting under
  `MEMORY_GREETING_EVIDENCE_ID` (`.`, never a message id) only for a matching recorded citation.
- A history entry's `before` pairs its body with its provenance and sources so a revert restores them together. See
  `MemoryPageHistoryEntry` for how history represents section and whole-page changes.
- `PAGE_SLOT_SCHEMAS` defines allowed prose and entry slots per page type (`note` keeps free headings). On characters, a
  section's `heading` holds a `CHARACTER_SECTION_SLOTS` key and a stored page can lack a slot until a patch adds it; the
  eight manifest slots remain stable, new character prose uses `CHARACTER_PROSE_SLOTS`, and character list items use
  `CHARACTER_ENTRY_SLOTS`. See `MemorySection` and `applyPageEdit` for heading rules.
- `MemoryPage.namedByUser` marks a title or alias list a person chose with a [page tool](pages.md#rename-and-aliases);
  absent means the writer's naming.

## Recipes

- A new persisted record field: add it to the shape in `shared/structuredMemory.ts`, optional unless every stored record
  will have it, give it [a check](lifecycle.md#recipes) in `structured/restore.ts`, and extend this guide's contract.
- A new closed value: append to its `const` list; a validator reads the list, so it follows.

## Tests

- `shared/structuredMemory.test.ts` exercises the shared contract on plain records.
- `structuredMemoryRoutesHarness.ts` drives `structuredMemoryRoutes*.test.ts` on a real app, seeded through a second
  store on the same file, since the app does not export its own. A frozen `Date` holds the rate limit window.
- `src/ts/process/structuredMemory.test.ts` runs in Node with `authFetch` scripted. It dynamically imports
  `parseMemoryPackage` by computed path, keeping the server module graph out of the client type check, and round-trips
  the tab's rendered files through that parser. It cannot use `testSupport.ts`: a `src/` test puts its imports under the
  root `tsconfig.json`, where the server routes do not type-check.
- `server/src/prompt/memory/structured/edits.test.ts` drives the edit rules with plain records. See
  `structuredMemoryRoutes*.test.ts` (`structuredMemoryRoutes.facts.test.ts` for `/facts`, `/find`, `/edits` `fact*`,
  `/clear` and merge fact remapping) for the real fence and restore maintenance harnesses.
- `src/lib/Others/StructuredMemory/TimelineTab.test.ts` controls edit and reread timing with scripted route replies and
  fake timers. See [panel](panel.md#tests) for the panel and [lifecycle](lifecycle.md#tests) for the adoption flow.
- Focused command: `pnpm --silent test:agent structuredMemory edits TimelineTab`. No dedicated `slow` or `e2e` cases.
  See [store](store.md#tests) for the store, staging and backup tests.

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
