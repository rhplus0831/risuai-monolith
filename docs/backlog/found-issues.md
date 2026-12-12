# Issues Found During Work

Bugs, latent defects, stale docs and comments, test gaps, and test flakes that agent sessions noticed while working on
something else. Each one was outside the scope of the change that found it, so it was recorded instead of fixed.
Sessions (worktree slice sessions included) first save a finding to the agents' project memory, which every worktree
shares; it is moved here from a checkout with nothing in flight (the plan-runner skill does this when a run finishes).
Findings of a review or an audit are filed here the same way.

These are notes, not verified reports: this file is the inbox, and [known issues](known-issues.md) and the focused
guides' Known Hazards are where verified entries live. An entry is a `###` heading under its area section, a paragraph
saying what and where (`file:line`) and how far it was checked (read, reproduced, run in the app), then a **Why it
matters:** line and a **Suggested handling:** line; the Contents list counts each area's entries. Line numbers and
identifiers were right when each entry was written; some entries may already be fixed by later work. Re-check the code
before acting on one (STRUCTURE.md protocol step 5), and delete the entry in the same commit that fixes it or shows it
is gone. An entry that is re-checked and has an owning guide under `docs/structure/` moves to that guide's section of
[known issues](known-issues.md) (or to the guide's Known Hazards `Limitations`, once the owner accepts it; STRUCTURE.md
Doc Maintenance) and leaves this file.

This file holds open entries only, written in the present tense: what the code does now and what is wrong with it. Do
not add history here. Which batch moved in when, who fixed what and how, and why an entry was closed belong in the
commit message of the commit that moves, fixes, or closes it (`git log -- docs/backlog/found-issues.md`), and a review's
method and counts belong in its report. When a fix closes part of an entry, rewrite the entry to what is left; do not
narrate the fixed part.

Words the entries use:

- "Latent": no current caller reaches the bad path. "Accepted": the owner chose to keep the behavior.
- A **Decision:** line is the owner's and stands until the owner changes it.

## Contents

- [Assets](#assets): 1
- [CBS rendering](#cbs-rendering): 3
- [Characters and modules](#characters-and-modules): 5
- [Chat history](#chat-history): 1
- [Chat screen](#chat-screen): 4
- [Client chat store](#client-chat-store): 2
- [Client job channel](#client-job-channel): 1
- [Draft recovery](#draft-recovery): 1
- [Embeddings](#embeddings): 2
- [Guides and backlog docs](#guides-and-backlog-docs): 8
- [LLM credentials](#llm-credentials): 1
- [LLM requests](#llm-requests): 1
- [Lorebook editor](#lorebook-editor): 1
- [Media and playgrounds](#media-and-playgrounds): 1
- [Memory](#memory): 1
- [OOC session](#ooc-session): 1
- [Persistence](#persistence): 2
- [Plugin data access](#plugin-data-access): 2
- [Plugin sandbox](#plugin-sandbox): 1
- [Plugin storage](#plugin-storage): 2
- [Scripts and triggers](#scripts-and-triggers): 1
- [Self-host server](#self-host-server): 1
- [Server backups](#server-backups): 1
- [Server generation](#server-generation): 2
- [Server resources](#server-resources): 1
- [Settings and i18n](#settings-and-i18n): 4
- [Structured Memory](#structured-memory): 9
- [Test tooling](#test-tooling): 5
- [UI and theming](#ui-and-theming): 2

## Assets

### Deleting the visible orphan inlays can hide the remainder

`server/src/data/assetLifecycle.ts:1104–1108,1414–1420` lists at most 2,000 orphan inlays and filters deleted
rows without refilling the list. The client rereads that report
(`src/lib/Setting/Pages/Storage/storageController.svelte.ts:231–237`). With 2,001 eligible inlays, deleting the
first 2,000 can show both “No orphan inlay records.” and “Showing 0 of 1.” (`StorageCleanup.svelte:239–251`).
Traced in code only.

**Why it matters:** the remaining inlay stays hidden until another scan.

**Suggested handling:** test above `ASSET_LIST_CAP` and refill the list or offer a rescan when the total exceeds
the visible count.

## CBS rendering

### The Playground gives misleading date and comment examples

`src/lib/Playground/PlaygroundDocs.svelte:18–23` displays descriptions from `shared/cbs/registry.ts:1714,2322,2453`.
In UTC the Node CBS evaluator returns `23:49:55` for the published `{{date::HH:mm:ss::1640995200000}}` and
`00:00:00` for `1640995200000000`. The callback divides by 1,000 before constructing a date
(`registry.ts:1704`, `shared/cbs/evaluator.ts:220`). The same probe returns `{{// 3}}` for `{{// {{? 1+2}}}}`.
The UI was not run.

**Why it matters:** authors can get wrong dates or execute calls they believe they commented out.

**Suggested handling:** show microseconds as the `time` entry does, explain that `//` stays literal during evaluation,
and test the examples without changing evaluator compatibility.

### The transform client comment promises disk cleanup on epoch changes

`src/ts/parser/transformClient.ts:126` says replacing an epoch clears the IndexedDB mirror.
`src/ts/parser/transformResults.ts:226–247,400–435` clears memory and keeps up to four disk epochs.
Read the coexistence and eviction assertions in `src/ts/parser/tests/transformResults.test.ts:168–194,260–277`.
The first test's title also suggests the old epoch is cleared.

**Why it matters:** a reader may assume that a restore erases older rendered text from disk.

**Suggested handling:** link the client comment to the mirror's retention rules and distinguish epoch isolation
from format invalidation in the test title.

### The plugin parser comment assigns hook IDs to the server transform

`src/ts/plugins/apiV3/v3.svelte.ts:4313–4331` uses the hook's presets and persona for scoped CBS parsing and says
the server transform does too. The request uses the chat's display IDs. Plugin handlers retain the hook context
(`src/ts/parser/transformClient.ts:293–325,761–768,1000–1006`). Read alongside `transformClient.test.ts:102–125`.

**Why it matters:** a job's `presetChain` selection can differ from the chat's display preset.

**Suggested handling:** correct the comment to distinguish the scoped parse, server request and plugin handlers.

## Characters and modules

### A final line ending prevents Tavern chat import

`importChat` splits a Tavern `.jsonl` file on LF and parses every part, including a final empty string
(`src/ts/characters.ts:706–719`). In Node, the transpiled importer with picker, store and alert stubs accepts a
header and one message. Adding LF or CRLF raises `Unexpected end of JSON input` before `addChats`. The fixture at
`src/ts/charactersImportChat.test.ts:70–79` has no final line ending.

**Why it matters:** a file can fail to import solely because the last record ends with a newline.

**Suggested handling:** skip the terminal empty part, test both endings and keep rejecting malformed records.

### The target name in the merge result depends on refresh timing

A successful merge can resolve with the target refresh queued (`src/ts/storage/resourceSync.svelte.ts:7199–7209`),
despite the guarantee at `src/ts/storage/characterVersions.svelte.ts:693–695`.
`src/lib/Others/CharacterVersionMergeDialog.svelte:113–119,338` copies the current name once. A mounted happy-dom
probe with a mocked success retained the old name after the target was updated. No network failure was simulated.

**Why it matters:** a successful merge can display the old card name even after the new one loads.

**Suggested handling:** choose a consistent label, test delayed adoption and qualify the readback guarantee.

### CharX reimport can skip a referenced JSON asset

V3 export renames only VITS JSON entries to `.bin` (`src/ts/characterCards.ts:2045–2050`).
`shared/charxImport.ts:437–444` classifies every other non-card `.json` entry as ignored.
`server/src/routes/importCharx.ts:202` skips it. An isolated export and import probe with stub storage reported
zero missing assets for an additional JSON file, then failed at `src/ts/characterCards.ts:1312–1314`.

**Why it matters:** an apparently complete card export can be unusable.

**Suggested handling:** give all such assets a readable archive extension while preserving the original extension
in card metadata. Cover a JSON asset in `characterCardsRoundTrip.test.ts`.

### Tavern chat import interprets dollar sequences in names

`formatTavernChat` uses names as replacement strings during JSONL import (`src/ts/characters.ts:724,872–875`).
Running the extracted helper in Node with names `Alice$&` and `Bob$1` turned `Hi {{user}}, I am {{char}}.`
into `Hi Alice{{user}}, I am Bob{{.`. No browser run.

**Why it matters:** imported message text can contain unintended template markers or fragments.

**Suggested handling:** use replacement callbacks as in `src/ts/util.ts:90–96` and cover both names in
`src/ts/charactersImportChat.test.ts:284`.

### The pending share comment describes obsolete import inputs

`src/ts/characterCards.ts:748–753` describes card and preset bytes and says failed imports retain the share.
All three callers pass a Blob. The module caller returns true after a local add even if the save is unconfirmed,
so the helper consumes that share (`:763–765,887–918`). Read only.

**Why it matters:** retrying a locally added module can create a duplicate.

**Suggested handling:** describe the truthy return rule and point to `characterURLImport` for each caller's decision.

## Chat history

### A capture download can clear another operation's status

`saveCaptureFile` calls `alertClear()` in `finally` even when the request fails before streaming
(`src/ts/checkpoints/chatHistory.svelte.ts:553–574`). `streamToFile` already clears its own status by identity
(`src/ts/drive/streamToFile.ts:73`). Without that identity, `src/ts/alertQueue.ts:268–273` clears any current status.
Traced in code only.

**Why it matters:** a newer wait message and its Cancel button can disappear.

**Suggested handling:** remove the extra clear. Replace the mock expectations in `src/ts/checkpoints/chatHistory.test.ts:162,198`
with a check that a status installed during the pending download survives its failure.

## Chat screen

### Suggestions stay after a reroll candidate switch or a last-message edit

`switchCandidate` (`src/ts/process/rerollCandidates.ts:43`) selects another candidate of the last reply through
`selectCandidate` without taking a `localSends` reservation (`beginLocalSend`, `src/ts/process/localSends.ts:43`).
`src/lib/ChatScreens/Suggestion.svelte` clears or compares the stored `suggestMessages` only around reservations (its
`localSends` subscription and the input snapshots a reservation owns), and no effect watches the transcript, so the
strip keeps the replies written for the previous candidate. An edit of the last message does the same. Traced in code,
not reproduced in a test.

**Why it matters:** the suggestion strip offers replies to a message the chat no longer shows, until the next send or a
manual reroll of the suggestions.

**Suggested handling:** clear the selected chat's stored suggestions when its prompt inputs (`suggestionInputs` in
`Suggestion.svelte`) change outside a reservation.

### Autopilot appends at the end of a historical window

DevTool Autopilot calls `appendMessage` before sending (`src/lib/SideBars/DevTool.svelte:308–321`). With `hasNewer`,
the tab inserts after the last held row (`src/ts/storage/chatStore.svelte.ts:4588–4612`). The server inserts after the
last stored row (`server/src/data/chatStore.ts:3454–3460`). Traced in code only.

**Why it matters:** if the save succeeds and job creation fails without a refresh, paging forward can skip a row.
`src/lib/ChatScreens/DefaultChatScreen.svelte:686–695` adds the extra line to the next offset.

**Suggested handling:** pin the target, load the live tail before each append and recheck ownership and busy state.
Test a refused job followed by paging against stored order.

### Chat backgrounds retain old styling after a remote settings change

`src/lib/ChatScreens/ChatScreen.svelte:39–47,82,99` computes `externalStyles` once for the waifu theme and custom
backgrounds. A remote UI update calls `applyDisplaySettings` (`src/ts/bootstrap.ts:326–329`), which leaves this
string unchanged. `src/lib/ChatScreens/DefaultChatScreen.svelte:2376` still renders it. Read only, no two-tab run.

**Why it matters:** a mounted screen can keep the previous background color, text shadow, corner radius and border
until remount.

**Suggested handling:** derive `externalStyles` reactively. Test updating those settings while the chat stays mounted.

### Reopening a partial edit can promise an overwrite that fails

When a paragraph changes between mounts, `src/lib/ChatScreens/PartialEditController.svelte:380–382,928–933`
can reuse the draft's old `textExpectation` while promising an overwrite (`src/lang/en.ts:2925`).
Save sends that expectation and closes the editor (`:478–485`, `Chat.svelte:1250–1253`). The server rejects
a mismatched base (`server/src/data/chatStore.ts:3604–3615`). Traced for original messages only.

**Why it matters:** a user can close the editor expecting a change that never reaches storage.

**Suggested handling:** test reopening a changed paragraph. Preserve the draft on conflict and require review
before using a fresh expectation.

## Client chat store

### `chatWindowFixture` answers anchored window requests with the wrong rows

`src/ts/storage/tests/chatWindowFixture.ts:24-28` slices a `chatWindows` answer from `request.startIndex` or
`request.beforeIndex` and `request.limit!`. `chatRefreshWindow` sends a live-tail refresh as `{ tailFromMessageId,
omitMeta }` with no `limit`, and a detached refresh with `fromMessageId`, so a refresh driven through this fixture gets an
empty or wrong slice instead of the server's anchored answer. Read only: no current test sends a refresh through it (its
users are `Chat.controls.test.ts`, `ContextMeter.svelte.test.ts`, `DevTool.test.ts`, and `hostParity.test.ts`).

**Why it matters:** a future test of refresh behavior on this fixture fails for the fixture's reason, or passes while
asserting the wrong rows.

**Suggested handling:** teach the fixture `tailFromMessageId` and `fromMessageId` as `planWindow`
(`server/src/data/chatStore.ts`) answers them, when a test first needs it.

### A full chat load can return with metadata still missing

In `src/ts/storage/chatStore.svelte.ts:9801–9810,9835`, `readFullChat` returns the current chat when
`ensureChatMetaLoaded` exits after a chat object change. An idle refresh can replace a window holding all rows
while its metadata read is pending (`:8140–8147`), leaving `memos` or `oocLog` omitted. Traced in code only.

**Why it matters:** an OOC question can fail when `src/ts/ooc/oocSession.svelte.ts:391` tries to merge a still-omitted
log (`src/ts/storage/chatStore.svelte.ts:5486–5487`).

**Suggested handling:** recheck `isCompleteChat` after metadata hydration and retry or reject an incomplete result.
Test a delayed `chatRows` answer overtaken by a window refresh.

## Client job channel

### A callback can reject an inlay revision written after boot

A Lua inlay write registers the record for subsequent callbacks (`server/src/lua/bindings.ts:1063`,
`server/src/jobs/generationJobs.ts:2865–2870,2306–2333`). In `src/ts/storage/resourceSync.svelte.ts:1411–1423,6487–6489`,
`heldRecordRevision` sees only the boot revision for inlays. Feed and hydration notify the owner without updating
that revision (`:5647,6527–6529`). Traced in code only.

**Why it matters:** even after rereading the record, the callback can fail its barrier for a new or updated inlay
(`src/ts/network/jobChannel.ts:694–764`).

**Suggested handling:** track the revision the owner has accepted. Test receipts for boot, new and updated inlays
through the callback barrier.

## Draft recovery

### Composer scans miss valid IDs starting with U+FFFF

The inclusive prefix bounds in `src/ts/storage/draftJournal.ts:1148,1908,2426,2462` omit some valid IDs
(`shared/resources.ts:92–101`). With `createDraftJournal` and fake IndexedDB, a draft under character
`\uFFFFclient` read back but escaped listing and expiry. Removing a character left its `\uFFFFchat` draft.

**Why it matters:** attachment claims use that list (`src/ts/process/composerDrafts.svelte.ts:138,150`).
Attachment loss was not tested.

**Suggested handling:** use the exclusive successor of each NUL-terminated prefix as at `draftJournal.ts:1910–1911`.
Test listing, expiry and character removal.

## Embeddings

### Changing the custom request model can cache a vector under the previous model

`HypaProcesser.addText` builds its cache key before awaiting LocalForage, then `getEmbeds` reads the model again
for the request (`src/ts/process/memory/hypamemory.ts:155–162,212–241`). Switching models during a cache read
made a later lookup for the first model reuse the second model's vector. Reproduced with the tab processor,
a fake provider and in-memory storage.

**Why it matters:** later searches can compare vectors from different models and rank the wrong text.

**Suggested handling:** capture the custom model with the endpoint for each processor. Use it for all keys,
document batches and queries. Test a switch during a delayed cache read.

### A short embedding response shifts vectors onto unrelated texts

`src/ts/process/memory/hypamemory.ts:105–118,193–204,238–243` concatenates provider batches without checking
their lengths, then pairs vectors with missing texts by position. In a 51-text probe with a fake custom provider
and in-memory LocalForage, returning 49 vectors for the first 50 inputs put the last input's vector under text
50 and left text 51 missing.

**Why it matters:** a single incomplete response can silently distort current and cached search results.

**Suggested handling:** require one vector per input before appending each batch. Test a short first batch
and verify that no mismatched pair reaches the cache.

## Guides and backlog docs

### The fork ledger's Baseline row counts do not match its table

`docs/backlog/fork-feature-ledger.md:22` (`## Baseline`, row `Rows`) gives "129: 28 `landed`, 4 `covered`, 41 `partial`,
4 `not planned`, 4 `undecided`, 46 `open`, 2 `n/a`" next to the 2026-11-20 check, while the table's statuses have moved
since (a count of the table gives about 45 `landed`, 31 `partial`, 39 `open`). Read and counted, not recounted by a
script.

**Why it matters:** a reader takes the Baseline counts as the ledger's current state.

**Suggested handling:** ask the owner whether `Rows` is a snapshot of the 2026-11-20 check (then label it so) or a live
count (then recount it and keep it current on every status change).

### The measurements index misses five reports

`docs/reports/measurements/README.md` indexes each report in its `client`, `server` or `toolchain` table, but
`client/chat-instances-2026-11-25.md`, `client/warm-chat-switch-profile-2026-12-04.md`,
`server/preparing-and-card-counting-2026-12-04.md`, `server/transform-cache-memory-2026-12-04.md` and
`server/transform-miss-profile-2026-12-03.md` have no row. `pnpm check:docs` does not measure that folder, so nothing
flags a missing row. Checked by listing every report against the README's links.

**Why it matters:** the README is the folder's only index; a reader or agent looking for those figures by scope does
not find them.

**Suggested handling:** add one row per file to the matching table, written from each report's own header.

### Chat refresh comments promise whole reads for windows

`src/ts/storage/chatStore.svelte.ts:2770,7493,8924–8925,9130,9244` and `shared/resources.ts:679` promise whole
reads after a stale mark or missed manifest. Idle refresh can preserve the held window
(`src/ts/storage/resourceSync.svelte.ts:5208–5220,5395–5419`). The patch and load comments at
`chatStore.svelte.ts:3093–3094,9748–9749` and `src/ts/process/serverCommands.ts:632–633` also overlook windowed
reads. Traced through `jobChatView` at `:796`, `loadUnloaded` and `src/ts/network/generationJobs.ts:1252`.

**Why it matters:** a caller could assume the next idle refresh loads the complete transcript.

**Suggested handling:** describe window refreshes and the summary path for unloaded members. Point whole-history
consumers to `ensureFullChatLoaded`.

### The window planner comment overlooks metadata counts

`server/src/data/chatStore.ts:2224–2225` says omitted metadata is never read. With `omitAllMeta` or a matching
`metaIfNotRevision`, SQLite still reads `chatMetadata.meta` to count memos and OOC entries
(`:2196–2199,2312–2316`). An in-memory store probe observed both SQL count expressions and the two counts
in each response, as expected by `server/src/tests/chatWindowEfficiency.test.ts:53–70`. No timing measurement.

**Why it matters:** a reader estimating window costs can miss synchronous SQL work on large metadata fields.

**Suggested handling:** clarify that the response omits the metadata body and the byte budget excludes it.
Keep the count behavior explicit.

### The plugin API overstates how many chats a page loads

`docs/plugin-api/data.md:202` and `src/ts/plugins/apiV3/risuai.d.ts:1676–1677` describe whole-character loads
for `getChats` hooks or fallback reads. The Markdown also claims a 32-chat cutoff. Both paths use
`withHeldChatPage` for the selected members (`src/ts/plugins/apiV3/v3.svelte.ts:1833–1860,2043–2053,4112–4113`).
Read the implementation and both 35-chat cases in `getDatabaseDetached.test.ts:637–688`.

**Why it matters:** plugin authors may avoid paging or split requests unnecessarily.

**Suggested handling:** update both references to describe loading only missing or partial chats on the requested page.

### Chat history restore documentation and tests overlook facts

`docs/backlog/deferred-work.md:271` lists only pages, events and threads. Captures include facts
(`server/src/data/chatHistoryStore.ts:110`), which `restoreCapture` restores with the other records
(`server/src/data/chatHistoryCapture.ts:242–258,515`). By inspection the history tests lack a restore with
nonempty facts (`server/src/tests/chatHistoryRoutes.test.ts:1592–1610`, `memoryFixtures.ts:13–52`).
The assertion against redundant reads omits `memory_facts` (`server/src/tests/chatHistoryStore.test.ts:459`).

**Why it matters:** readers may expect facts to disappear, and tests can miss lost facts or redundant reads.

**Suggested handling:** list facts, keep runs and original event revisions deferred, round-trip a nonempty
fact and include `memory_facts` in the read check.

### Nineteen links still point to the former CBS guide

A scan with `util/docsBudget.mjs` link helpers found 19 relative links to the missing
`docs/structure/cbs-rendering.md` in tracked Markdown outside the guides. Fourteen are in
`docs/archived-plan/README.md:48–145`. The others are in the runtime seam, display evaluation and November 18
guide audits and the November 9 transform snapshot measurement.

**Why it matters:** readers following completed work cannot reach the current rendering contracts.

**Suggested handling:** target `docs/structure/cbs-rendering/README.md` for general links and resolve the old
section and line references to the matching guide or archived revision.

### Historical audit links lead to retired inbox entries

Four links target absent headings in `found-issues.md`. Under `docs/reports/audits/`, see
`codebase/durable-data-loss-2026-11-18.md:74` and the `finished-plans/` reports
`incremental-chat-transport-2026-11-05.md:115`, `job-handoff-2026-11-05.md:116` and
`remote-host-2026-11-16.md:109`. Checked the links against the current heading list.

**Why it matters:** the inbox drops closed entries, so the historical reports lose the evidence they cite.

**Suggested handling:** cite the inbox at the reviewed revision in new reports. For older reports, supply a
revision and path for readers using `git show` without reopening the issues.

## LLM credentials

### A whitespace-only named API key appears bound but requests refuse it

`src/lib/UI/GUI/SecretInput.svelte:37–45` accepts spaces. In a local probe with three spaces, the mask
reported `set: true` (`shared/llmSecrets.ts:67,134–138`) and the tab predicate at `src/ts/model/credentials.ts:34`
produced a binding.
The server rejected it after trimming (`server/src/llm/credentials.ts:52`). The UI was traced only.

**Why it matters:** settings can show a usable key after a blank replacement.

**Suggested handling:** align presence checks for pending and saved named keys with the server. Test both paths
and preserve nonblank values.

## LLM requests

### Retrying a short reply can run the same tool twice

`requestChatDataOuter` retries a rejected buffered success (`server/src/llm/outer.ts:196,217–237`).
`runInJob` checks `attemptedTool` on exceptions and drops it on success (`server/src/llm/requests.ts:1096,1122–1134`).
With one retry and a five-character minimum, a mock Claude provider requesting `rollDice` before answering
`ok` produced four POSTs and two tool calls before failure. A longer answer produced two POSTs and one call.
Reproduced in memory with `llmProviderAdaptersHarness.ts`.

**Why it matters:** a second request for a tool with side effects can repeat an external action.

**Suggested handling:** preserve tool-use state through response checks and prevent whole-request retries after
tool use. Test the rejected success alongside follow-up failures.

## Lorebook editor

### Deleting a parent folder can leave hidden lore active

`src/lib/SideBars/LoreBook/LoreBookData.svelte:285–291` collects only direct members for link cleanup.
`LoreBookList.svelte:794–799` removes only those members and the folder. In the nested fixture at
`src/lib/SideBars/LoreBook/LoreBookList.test.ts:567–573`, deleting Outer leaves both entries pointing to the
removed Inner folder. Traced by reading.

**Why it matters:** the list hides them (`LoreBookList.svelte:994–995`) while activation still considers them
(`shared/lore/activation.ts:317–330`).

**Suggested handling:** collect descendants with a cycle guard, reuse the set for deletion and link cleanup,
and test the nested fixture.

## Media and playgrounds

### Editing bulk translation inputs can mix records or leave the tool busy

`src/lib/Playground/PlaygroundTranslation.svelte:30–55,62–89,117–138` reads languages per chunk and applies answers
to the latest JSON by position. In an isolated click handler with a stub translator, replacing two entries and
changing language during the first request paired old translations in different languages with the new IDs.
Clearing the input made the final parse throw with `loading` still true. Unchanged inputs passed.

**Why it matters:** output can mislabel translations, and subsequent clicks can be ignored.

**Suggested handling:** capture the parsed source, languages and context option per run. Reset `loading` in
`finally` and test input changes during a pending request.

## Memory

### HypaV3 can name a disabled message as its next summary target

`src/lib/Others/HypaV3Modal/modal-footer.svelte:32–53` takes the next raw row or greeting. An isolated run of this
function with stub chat access selected a disabled row, an `allBefore` marker and a disabled greeting in separate
cases. Prompt assembly excludes them (`server/src/prompt/assemble.ts:1806–1819`, `shared/eligibleHistory.ts:14–30`).

**Why it matters:** the footer says HypaV3 will summarize text that the next send omits.

**Suggested handling:** show the first eligible source after the covered boundary, retaining its original script
index. Cover all three exclusions in `HypaV3Modal.fence.test.ts`.

## OOC session

### A refused retry can erase a partial answer

`src/lib/Others/OocPanel.svelte:404–415` offers Retry on a current unanswered exchange. The retry clears
the displayed text and local storage before loading and rechecking the binding, version, lore and anchor
(`src/ts/ooc/oocSession.svelte.ts:131–151,299–306,337–366`). Traced in code.

**Why it matters:** a missing anchor or failed load can discard a stopped answer before a replacement request starts.

**Suggested handling:** retain the previous partial through admission and test a retry after removing the anchor.

## Persistence

### Dataset exports use the current card for chats pinned to older versions

`exportAsDataset` reads the character's name, description and global lore once and pairs them with every saved
active chat, ignoring `record.data.characterVersionId` (`src/ts/storage/exportAsDataset.ts:19–45`). All three
fields can differ on the pinned card (`shared/characterVersions.ts:29–49`). Traced from the export button at
`src/lib/Setting/Pages/UserSettings.svelte:63` by reading the code.

**Why it matters:** a transcript can appear under a different name or lorebook from the one used in the chat.

**Suggested handling:** compare pinned and unpinned chats on one character. Decide whether to resolve each pin
or document that datasets always use the current card.

### Storage test comments misstate the collection count and setup order

`src/ts/storage/tests/presetSchema.test.ts:645` says fifteen collections. Its assertion at `:1085–1088` and
`shared/sections.ts:330–353` give 22. `src/ts/storage/tests/installFlatDatabase.ts:106–110` describes chat assembly
before installation. Lines 117–132 capture chats and order first, install the records, then call `assembleChats`.
Read only.

**Why it matters:** fixture authors can misunderstand which fields are still available during setup.

**Suggested handling:** reference `COLLECTION_KIND` without repeating its size and distinguish capturing chat data
from installing it.

## Plugin data access

### A setting changed during plugin confirmation or chat loading can be overwritten

`setDatabaseWithPermission` compares supplied fields with their initial values just after `dbWrite` consent
(`src/ts/plugins/apiV3/v3.svelte.ts:3677–3701`). A plugin installation prompt or chat load can still intervene
(`:3359,3241`). The final write at `:3105–3109,3072` passes a setting such as `lineHeight` to `updateSettings`
without comparing it again (`src/ts/storage/collectionStore.svelte.ts:190–196`). Traced in code only.

**Why it matters:** a newer local or remote edit can disappear without a conflict.

**Suggested handling:** recheck the captured values before any synchronous writes. Exercise both waits using the
fixture at `src/ts/plugins/apiV3/v3SetDatabase.test.ts:564`.

### A declined plugin install can count as an applied write

After database write permission, declining every install leaves an empty list
(`src/ts/plugins/plugins.svelte.ts:999–1015`). `setDatabase` retains the `plugins` key
(`src/ts/plugins/apiV3/v3.svelte.ts:3359`). The loop at `:3020–3053` performs no upserts, but `:3109,3727` can return
`{ applied: true, conflicts: [] }` for a plugins-only call with `{}` options. Traced in code only.

**Why it matters:** plugin authors relying on `docs/plugin-api/data.md:382–385` can report success for an installation
that never happened.

**Suggested handling:** count this key only when an upsert succeeds. Test a declined plugins-only call and a mixed call
that also applies a setting.

## Plugin sandbox

### A TypeScript update can replace a working plugin with uncompiled code

`updatePlugin` passes downloaded source to `importPlugin` without `isTypescript`, even for a `.ts` URL
(`src/ts/plugins/plugins.svelte.ts:157–169,204–218`). The import saves the script without transpiling it
or marking it for deferred compilation (`:398–417,478–481`). By inspection, `executePluginV3` passes the
unmarked script directly to the sandbox (`src/ts/plugins/apiV3/v3.svelte.ts:5703–5706,5724–5727`).

**Why it matters:** a downloaded script with type annotations can fail at startup after replacing the installed copy.

**Suggested handling:** detect TypeScript updates and use the file import path, or refuse unsupported updates
before replacement. Test a `.ts` update containing type annotations.

## Plugin storage

### Device storage hides an empty key during indexed enumeration

`SafeLocalStorage.key` uses `safeKeys[index] || null` (`src/ts/plugins/pluginSafeClass.ts:63–65`).
The plugin API exposes it as `safeLocalStorage.key` (`src/ts/plugins/apiV3/v3.svelte.ts:4909,4934`). With the
isolated class and in-memory storage, `setItem("", "test")` made `keys()` return `[""]` and `getItem("")` return
`"test"`, but `key(0)` returned `null`.

**Why it matters:** a plugin that stops at the first missing index can miss stored values.

**Suggested handling:** use `?? null` and test the empty key and an out-of-range index in `pluginSafeClass.test.ts`.

### Tests skip write guards for instance-local keys

`src/ts/plugins/apiV3/v3.svelte.ts:3565–3584,4857–4891` checks local values, versions and instance revisions.
Clear checks the shared revision first. `pluginStorage.test.ts:80–138,373–454` exercises guards on persisted
keys and unguarded operations on private keys. A reference search found no guarded private-key test.

**Why it matters:** stale private writes or shared and private revision mix-ups can escape coverage.

**Suggested handling:** test stale sets and removals, independent main and chat revisions, and a refused shared
clear preserving private values.

## Scripts and triggers

### A stored null effect interrupts trigger execution

`normalizeCharacterRecord` preserves a manual trigger with `effect: [null]`
(`server/src/data/normalize/characters.ts:27`). Passing that record's triggers to `triggerRuntimeHarness.ts` and
running `manual` throws a `TypeError` at `server/src/prompt/triggers.ts:738` on `effect.type`. A `v2Comment` control
passes. The editor tests cover removing a null row (`src/lib/SideBars/Scripts/TriggerV2List.test.ts:112`).

**Why it matters:** a damaged row can prevent later effects from running until someone repairs the card.

**Suggested handling:** keep the row editable and skip or clearly flag malformed effects at runtime. Cover the
request and display checks at `:329,470` as well as manual execution.

## Self-host server

### The startup comment omits shutdown on SIGHUP

`server/src/main.ts:19–20` lists SIGINT and SIGTERM. SIGHUP reaches the same shutdown
handler, which drains HTTP and disposes the server context before exit (`:120–144`). Read the implementation
and the SIGHUP case in `server/src/tests/shutdown.test.ts:207–225`.

**Why it matters:** a maintainer reading the entrypoint could miss that sending SIGHUP stops the server.

**Suggested handling:** name all three signals in the header or refer readers to the registrations next to
the shutdown handler.

## Server backups

### A native export can exceed the importer's manifest limit

`server/src/routes/backups.ts:376,438–450` bounds the record count and writes the manifest.
`planImport` rejects manifests over 16 MiB as absent (`:50,836–837`). A Node probe with 100,000 distinct
171-byte keys accepted by `isAssetStorageKey` produced a 17,400,092-byte manifest. The header encoded successfully.
The 100,002 records fit under the 200,000 limit. No files were restored.

**Why it matters:** a large library with long asset keys can download a backup the same server refuses.

**Suggested handling:** check serialized bytes before streaming, explain the refusal and test round trips at the limit.

## Server generation

### The job context comment gives the wrong source for persona fields

`shared/jobs.ts:70–74` attributes `db.username` and `db.personaPrompt` to `selectedPersonaId`. The route accepts the
field (`server/src/routes/generations.ts:265–269,305–306`), but `loadJobScope` uses `context.personaId` for both
persona projections (`server/src/jobs/jobScope.ts:386,438–439`). The differing-selection case in
`server/src/tests/chatBinding.test.ts:245–254` checks the bound persona. Read only.

**Why it matters:** following the type comment could make a bound job depend on the current tab selection.

**Suggested handling:** describe `selectedPersonaId` as accepted but ignored for chat job persona resolution and retain
the binding test.

### The rebuild lock comment promises that a preview writes nothing

`server/src/jobs/generationJobs.ts:401` describes the preview exemption too broadly. An ordinary preview can apply
start-trigger edits (`server/src/prompt/runner.ts:1690–1701`, `server/src/jobs/runSetup.ts:468–475`).
`server/src/tests/memoryJobs.test.ts:302–313` expects HypaV3 summaries to persist without background tasks.
Read the code and test only.

**Why it matters:** callers could treat previews as safe against changes to chat data.

**Suggested handling:** narrow the comment to the Structured Memory writer work that the rebuild lock protects.
Keep the exemption for both preview kinds.

## Server resources

### A resource kind named revisions collides with the fixed route

`createKindRegistry` accepts `revisions` (`server/src/data/kinds.ts:89–100`). A Hono probe with an in-memory
store returned 200 and revision lists without `items` from `GET /api/resources/revisions`
(`server/src/routes/resources.ts:524–546`). `GET /api/resources?kinds=revisions` returned the stored test record.

**Why it matters:** a future kind with this name would break full-kind reads. No current kind uses it.

**Suggested handling:** reserve `revisions` and test it alongside `boot` in `server/src/tests/kinds.test.ts:83–87`.

## Settings and i18n

### Malformed prompt presets reach the global rejection handler

The import button starts `importPreset()` without handling a rejection (`src/lib/Setting/botpreset.svelte:686–688`).
Running the transpiled importer in Node with conversion dependencies stubbed rejects malformed JSON at
`src/ts/storage/presets.svelte.ts:207` and `{"presetVersion":3}` without parameters at `:215`. The global handler
logs and alerts the rejection reason (`src/ts/bootstrap.ts:452–457`). The UI path was traced only.

**Why it matters:** choosing the wrong file can produce a raw parser or property error.

**Suggested handling:** check the JSON and NovelAI shape at import, show one localized error, return `undefined` and
test both cases in `src/ts/storage/tests/presetIds.test.ts`.

### An unfinished relationship limit can apply to another preset

`src/lib/Setting/Pages/MemorySettings.svelte:1112–1171` leaves a below-minimum value in the input until
`change` clamps it on the current preset. In a mounted happy-dom probe with two automatic limits, typing
`8`, switching the selected preset programmatically and committing the reused field changed the limits from
`[null, null]` to `[null, 150]`. No two-tab run.

**Why it matters:** a selection change can replace another preset's automatic limit.

**Suggested handling:** key the input and verify the preset ID on commit as at `:334–343,675–687`. Extend
`MemorySettings.structuredMemory.test.ts:1032–1046` with this case.

### The prompt toolbar offers a type its row selector can omit

`src/lib/Setting/Pages/PromptSettings.svelte:33–47,268–271` offers `cot` even when `customChainOfThought`
is off by default (`shared/presets.ts:164`). `src/lib/UI/PromptDataItem.svelte:88–89,352–385` then excludes
it from the row selector. Read the separate expectations in `PromptSettings.test.ts:105–113` and
`PromptDataItem.test.ts:101–105`. The intended difference is unclear.

**Why it matters:** users can add a type they cannot reselect after switching away.

**Suggested handling:** decide whether both selectors should gate creation alike. Test adding and reopening
the row with the switch off.

### A Parameters test comment names the wrong model profile

`src/ts/setting/botSettingsParamsData.test.ts:39–42` describes a chat-bound profile for the context override.
`src/lib/Setting/Pages/PromptPresetSettings.svelte:159` passes no profile. `SettingRenderer.svelte:50`
uses `src/ts/setting/utils.ts:40–45`, which defaults to the tab's `editedMainProfile`
(`src/ts/storage/settingsViews.svelte.ts:892–895`). Traced through `botSettingsParamsData.ts:33–34`.

**Why it matters:** test authors may expect a chat's model to seed the override when the tab edits another model.

**Suggested handling:** correct the comment and test a chat and tab with different main profiles.

## Structured Memory

### A newer Facts panel can lose scene participants after a server rollback

The mounted panel treats a facts response without `sceneParticipants` as an empty set
(`src/lib/Others/StructuredMemory/FactsTab.svelte:247–260`). Substituting the response shape from `a8cd798b5`
hid an on-stage non-holder. The same-build control passes. An actual rollback while a tab stays open is unverified.

**Why it matters:** the Relevant matrix and the unaware indicator can omit a person during mixed-version use.

**Suggested handling:** decide whether a tab must work across this rollback. If supported, read the matching
scene revision when the optional field is absent. Otherwise make the required refresh explicit.

### Keep all on page also accepts entries omitted from its confirmation

The confirmation and preserve help mention sections and relationships (`src/lang/en.ts:3942–3947`,
`src/lang/ko.ts:3805–3808`). `src/lib/Others/StructuredMemory/PagesTab.svelte:1703–1744` first submits
`entryKeep` for flagged entries using the panel's preserve setting. `server/src/prompt/memory/structured/edits.ts:589–597`
clears their warnings, drops retracted provenance and can mark them user-corrected. Read only.

**Why it matters:** users can unknowingly accept entries with missing evidence and keep them through rebuilds.

**Suggested handling:** name entries in both languages, clarify which preserve setting applies and test a page with
only flagged entries.

### Purge can use a newer page revision than the one confirmed

`src/lib/Others/StructuredMemory/PagesTab.svelte:2103–2110` captures the chat and page ID before confirmation.
A refresh can replace the selected copy while the dialog is open (`:1298–1319`), and `runTool` then uses its
latest revision (`:1494–1499,1786`). A still-trashed page can be removed at that revision
(`server/src/prompt/memory/structured/pages.ts:2520–2524`). Traced by reading, without a two-tab run.

**Why it matters:** a page restored, edited and trashed again elsewhere could be permanently deleted under
an earlier confirmation.

**Suggested handling:** capture the revision and page before awaiting. Extend the merge and split refresh test at
`StructuredMemoryPanel.pageTools.test.ts:843` to purge.

### Targeted reads split IDs containing commas

`shared/resources.ts:92–101` accepts commas. `src/ts/process/structuredMemory.svelte.ts:2047,2182` joins IDs with
commas, then `server/src/routes/structuredMemory.ts:390–395` splits the decoded value. An in-memory Hono and
SQLite probe restored event `e,1`, thread `t,1` and fact `f,1`. Full reads included them. Targeted reads returned
HTTP 200 without them.

**Why it matters:** Timeline marks skipped summaries as requested
(`src/lib/Others/StructuredMemory/TimelineTab.svelte:482–491`). Quiet-thread checks can also miss records.

**Suggested handling:** use repeated `id` parameters, keep legacy `ids` support and test both forms on
`/story`, `/threads` and `/facts`.

### The writer can still embed a suppressed fact

A Node probe repeating an unlocked suppressed fact matched it by normalized text and returned it as changed
(`server/src/prompt/memory/structured/facts.ts:106–107,159`). `promptFacts` excluded it. With the pages lane on,
`writer.ts:1654,1713,1120–1127` warms all changed facts. `server/src/prompt/embeddings.ts:967–973` embeds cache
misses. No provider call was made in the probe.

**Why it matters:** a cold cache can send hidden fact text to the configured embedding service even though
retrieval ignores it.

**Suggested handling:** exclude suppressed facts before building writer vector text. Test repeated hidden and
visible facts with a cold cache.

### Entry patches can link to threads omitted from the prompt

`server/src/prompt/memory/structured/prompts.ts:211,630` asks for a listed thread ID and omits ended threads.
`writer.ts:1579,1885` passes all stored threads to admission. `patches.ts:857–860,1170` checks only membership.
In a Node probe, `patchSlots` omitted a completed thread but `applyPatches` accepted a new link to it.
A missing thread was rejected.

**Why it matters:** an entry can acquire a link to a completed or unlisted thread without a warning.

**Suggested handling:** decide whether listing limits new model links. If so, check supplied IDs against the
prompt list while preserving existing omitted links. Otherwise document the distinction in the prompt.

### Store comments omit facts from checkpoint replacement and indexes

`server/src/data/memoryStore.ts:73,2117` lists four kinds. Replacement clears all five, including facts even
when older input omits them (`:2131–2141`, `shared/structuredMemory.ts:1474`). The index comment at
`server/src/data/chatStore.ts:438–446` also omits the facts index. Read only.

**Why it matters:** an editor may assume a legacy checkpoint leaves current facts intact.

**Suggested handling:** reference `MEMORY_RECORD_KINDS` in the comments and clarify replacement of missing facts.
Keep native snapshot compatibility separate.

### The Rebuild confirmation overstates which thread edits are lost

The ordinary Rebuild prompt (`src/lang/en.ts:4307–4308`, `src/lang/ko.ts:4160–4161`) says automatic threads
lose status and reminder edits. `rebuildSeed` preserves automatic threads linked from retained entries
(`server/src/prompt/memory/structured/rebuild.ts:477–481`). A probe through `rebuildChanges` (`:917–925`)
kept a locked entry's target with state `done` and reminder `never` while removing an unlinked automatic thread.

**Why it matters:** users may avoid rebuilding or expect a linked reminder choice to reset.

**Suggested handling:** qualify both confirmations to explain the retained links and keep Start over separate.

### An open thread rename can overwrite a newer title after refresh

`src/lib/Others/StructuredMemory/ThreadsTab.svelte:271–288,325–346` updates the contents revision on refresh
while retaining the rename draft. Save sends the draft with that newer revision (`:433–463,746–747`).
The server applies the title to the current thread (`server/src/routes/structuredMemory.ts:2095–2105`).
Traced in code without a two-tab run.

**Why it matters:** a title changed in another tab can be overwritten without a revision conflict.

**Suggested handling:** compare the current title with the one at rename start. Preserve the draft and ask
before overwriting a changed title. Test two renames separated by a panel refresh.

## Test tooling

### Message position tests miss a reactive insertion

Removing `notifyMissing` at `src/ts/storage/messagePositions.ts:27` leaves 38 tests passing. The fixture at
`src/ts/storage/tests/chatStore.messages.test.ts:755` covers the tail path. A temporary subscriber test observed
only `[-1]` with the notification removed and `[-1, 1]` with the unmodified implementation.

**Why it matters:** a regression in a middle insertion could leave consumers using a stale missing index.

**Suggested handling:** subscribe to a missing ID, insert it after the first row of a longer chat and assert
the subscriber receives the new index. Check that the test fails without the notification.

### `--e2e-since` selects no spec for Suggestion and Structured Memory Pages changes

`util/agentE2e.mjs` selects a spec when its text names a changed file. `e2e/perChatSends.spec.ts` turns on
`useAutoSuggestions` (`:262`) and asserts the per-chat suggestion requests and stored `suggestMessages`, and
`e2e/structuredMemoryUi.spec.ts` drives the Pages tab, but neither names `src/lib/ChatScreens/Suggestion.svelte`,
`src/lib/Others/StructuredMemory/PagesTab.svelte`, `src/ts/process/structuredMemory.svelte.ts` or
`server/src/routes/structuredMemory.ts`, so `pnpm --silent test:agent --e2e --e2e-since=<rev>` answers "no spec is
selected" for a change to them. Run: `perChatSends.spec.ts`, named by hand, failed on a Suggestion regression that the
`--e2e-since` selection skipped.

**Why it matters:** a session that runs only `--e2e-since` skips the browser specs that cover its change.

**Suggested handling:** name the covered files where the selector reads them (the specs' text), then check that
`--e2e-since` selects those specs.

### A skipped-only rerun can clear a failed file

`mergeRerun` rejects a rerun with no passing tests as unclean, then replaces the failed counts anyway
(`util/agentTestResults.mjs:113–119,135–144,161–170`). In a temporary repository, one Vitest test writes an ignored
`node_modules/run-once` marker before failing and skips when the marker exists.
`node util/agentTest.mjs fixture.test.ts --all --force` and its cache replay both exit 0 and show “failed again”
and “OK 0 passed, 1 skipped” without a `FLAKY` warning (`util/agentTest.mjs:491–531`).

**Why it matters:** a rerun can turn the gate green without exercising the failed test again.

**Suggested handling:** preserve the failure when a rerun fails `isClean` without reporting another failure. Add the
single-file case to `util/agentTestResults.test.ts`.

### The boot cache check expects a removed TTS key

`util/playwright/checkBootCache.mjs:130–132,200` looks for a character with `oaiTTSConfig.apiKey`.
In Node, `buildBootFixture("check", { cacheCheck: true })` (`util/playwright/measureBoot.mjs:128–161`) yielded six characters
without that field. The first claim check threw reading `keyed.chaId`. Chrome was not run.

**Why it matters:** the script can stop before checking warm boots and fallback.

**Suggested handling:** update the header and assert claims for previously cached characters, including one with
a TTS credential ID. Whole characters are cacheable (`shared/resources.ts:385`).

### The HTTP diagnostics test overlooks slow successful responses

`server/src/tests/diagnostics.wiring.test.ts:527–548` says successes never produce HTTP events and checks fast
200s. The middleware records a success when the rounded duration exceeds 5,000 ms
(`server/src/app.ts:207,908–919`). No test of that threshold surfaced in a source search.

**Why it matters:** removing slow-success reporting can leave the test passing.

**Suggested handling:** narrow the title to fast successes and use a controlled clock to check 200 responses at
5,000 and 5,001 ms.

## UI and theming

### Greeting nodes in the branch tree have blank previews

`src/ts/gui/branches.ts:108–119` starts each path with its greeting at depth zero.
`src/lib/Others/AlertComp.svelte:283–286,1077,1086` reads `message[y - 1]` on hover or click. In a mounted
happy-dom probe using the `AlertComp.test.ts` fixture, hovering the greeting omitted “Greeting a” while hovering
a reply displayed “Branch a-other”.

**Why it matters:** users cannot distinguish branches by reading their different greetings.

**Suggested handling:** at depth zero, resolve the effective card's greeting as the tree does. Test main,
alternate and pinned greetings alongside replies.

### Keyboard users cannot reach CheckInput

`src/lib/UI/GUI/CheckInput.svelte:27–60` hides the native checkbox with `hidden`. The label and decorative span
cannot receive Tab focus. In isolated Chromium with Tailwind, Tab skipped the control between two buttons and
Space did not toggle it. A control using `sr-only` received focus and toggled.

**Why it matters:** keyboard users cannot toggle Monaco in `src/lib/Others/PopupEditor.svelte:131` or Markdown
in `src/lib/Others/MemoPanel.svelte:360` through these checkboxes.

**Suggested handling:** keep the native input focusable, show focus on its visible control and test Tab and Space.
