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
- [CBS rendering](#cbs-rendering): 5
- [Characters and modules](#characters-and-modules): 9
- [Chat pipeline](#chat-pipeline): 1
- [Chat screen](#chat-screen): 11
- [Client chat store](#client-chat-store): 2
- [Client job channel](#client-job-channel): 1
- [Diagnostics](#diagnostics): 3
- [Draft recovery](#draft-recovery): 3
- [Embeddings](#embeddings): 2
- [Guides and backlog docs](#guides-and-backlog-docs): 7
- [LLM credentials](#llm-credentials): 1
- [LLM requests](#llm-requests): 1
- [Lorebook editor](#lorebook-editor): 1
- [Media and playgrounds](#media-and-playgrounds): 4
- [Memory](#memory): 1
- [OOC session](#ooc-session): 1
- [Persistence](#persistence): 1
- [Plugin data access](#plugin-data-access): 2
- [Plugin sandbox](#plugin-sandbox): 4
- [Plugin storage](#plugin-storage): 1
- [Scripts and triggers](#scripts-and-triggers): 3
- [Self-host server](#self-host-server): 1
- [Server backups](#server-backups): 2
- [Server generation](#server-generation): 6
- [Server resources](#server-resources): 1
- [Settings and i18n](#settings-and-i18n): 4
- [Structured Memory](#structured-memory): 12
- [UI and theming](#ui-and-theming): 6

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

### The codeblock macro drops code before a double colon

The matcher splits the whole macro body on `::`, and the `codeblock` callback (`shared/cbs/registry.ts:2346`)
keeps only the last argument. `{{codeblock::cpp::std::cout << 1}}` gives the code `cout << 1`, and
`{{codeblock::Foo::bar()}}` gives the language `Foo` with the code `bar()`. Reproduced with the evaluator.

**Why it matters:** C++, Rust, Perl and PHP code loses text. A send stores the evaluated message
(`server/src/prompt/runner.ts:1527`), so the lost part cannot be recovered.

**Suggested handling:** join the arguments after the language with `::`. The form without a language stays
ambiguous. Compare with upstream first, since the behavior is old.

### A literal placeholder closing tag cuts the code of a fence with a language

The `highlight` option of `mdHighlight` (`src/ts/parser/parser.svelte.ts:120`) wraps raw fence code in a
`pre-hljs-placeholder` element without escaping it. In a fence that names a language, code containing
`</pre-hljs-placeholder>` ends the element early, and the rest of the code falls outside the block. Fences
without a language and inline code are correct. Reproduced in a test.

**Why it matters:** the rest of the code is rendered as the message's markup. The sanitizer still runs, and
only text that spells this internal tag is affected.

**Suggested handling:** carry the fence code the way `renderCarryingCode` carries the macro's code, or escape
the closing tag.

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

### A character trashed in another tab can stay open here

`setCharacterMembershipHook` (`src/ts/storage/selection.svelte.ts:206`) sends the selection home.
`src/ts/storage/records.svelte.ts` runs it on list changes and whole-record installs, but for a field change
only when the field is `type` (`:597`, `:3424`). A live update that carries `trashTime` as a field patch
(`src/ts/storage/resourceSync.svelte.ts:6106`) or a merge (`:4537`) leaves the trashed character selected with
its chat open until some later membership change. Traced by reading, without a two-tab run.

**Why it matters:** whether the trashed character closes depends on how its update was sent, and the open chat
refuses writes.

**Suggested handling:** run the hook for `trashTime` in both places. Check that `removeChar` still notifies the
selection listeners, since `adoptCharacterTrashRecord` also goes through `patchRawCharacter`.

### A Realm link that ends in a slash is sent whole as the character id

The “Import Character from URL or ID” handler (`src/lib/UI/Realm/RealmMain.svelte:261-279`) takes the id from
`input.split("/").at(-1)`. For a link ending in `/` that is empty, so the handler falls through and passes the
whole URL to `downloadRisuHub`. A path link with an unrelated query keeps `?foo=1` in the id, and leading
whitespace skips the URL branch. Read from code.

**Why it matters:** a link copied from the address bar fails with a download error that does not say the link
was misread.

**Suggested handling:** trim the input and take the last non-empty segment of the parsed URL's path.

### Stored null asset keys still break the V3 export

A character imported from a V3 card without a portrait before the `ccdefault:` fix keeps `null` keys in
`emotionImages`, `additionalAssets` or `ccAssets`. `createBaseV3` copies them into the card's assets, and
`exportCharacterCard` calls `isKnownUri(null)` (`src/ts/characterCards.ts:1948,1964`), which throws.
`normalizeCharacter` (`shared/characters.ts`) does not drop such entries. The same error was seen in a test of
the old import.

**Why it matters:** the character cannot be exported as a V3 card in any format, and the alert does not name
the asset.

**Suggested handling:** skip entries without a key in `createBaseV3`, or drop them in `normalizeCharacter`.

### Uppercase file extensions are refused or ignored by three imports

The file picker lowercases extensions (`selectFileByDom`, `src/ts/util.ts`), but three entry points test the
original name: `importModule` (`src/ts/process/modules.ts:606,638`), where `X.RISUM` ends as `noData`; the
chat import (`src/ts/characters.ts:707,748,806`), where no branch matches; and `importFile` inside
`characterURLImport` (`src/ts/characterCards.ts:942`), which ignores the file without a message. Card imports
accept any case. Read from code.

**Why it matters:** some programs write uppercase extensions, and the user sees “no data” or nothing at all.

**Suggested handling:** lowercase the name once at each dispatch, and alert when no branch matches.

## Chat pipeline

### Prompt preset switches under presetChain rebuild the snapshot card

With `presetChain`, the server picks a random prompt preset on each send (`server/src/prompt/runner.ts:418-430`), so
the template and `promptSettings.loreCacheMode` can change from send to send within one chat. The lore snapshot store is
keyed by character, chat, epoch, model and `fmIndex`, not by preset (`LoreSnapshotScope`,
`server/src/prompt/lorePlacement.ts:361`). Slots are checked against the scanned entries and their text hashes, and the
entries before the card against `prefixChanged`, so no wrong card is sent; but presets whose prompts before the card
differ rebuild the card on every switch and drop the other preset's snapshot. Read from code, not reproduced.

**Why it matters:** a user who combines `presetChain` with Snapshot pays a card rebuild on most switches, so Snapshot
saves little or costs more there.

**Suggested handling:** add the prompt preset id to `LoreSnapshotScope` if the owner wants Snapshot to work with
`presetChain`; otherwise state the limit in the setting's help.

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

### Autopilot accepts a JSON array whose items are not strings

The Autopilot import in `src/lib/SideBars/DevTool.svelte:292–293` takes any parsed array. Run then passes each
item to `appendMessage` as `data` (`:333`), so `[1, {"text": "hi"}]` puts a number and an object into the chat.
The server refuses such a message (`server/src/data/chats.ts:126`). JSON that is not an array is ignored without
a notice. Read from code, not run.

**Why it matters:** the tab shows rows that the server does not save.

**Suggested handling:** accept only an array of strings and show `language.errors.noData` otherwise, as the
malformed-file path does.

### Partial edit can open on an earlier passage of a repetitive message

The anchor stage of `findAllOriginalRangesFromText` (`src/ts/parser/partialEdit.ts:622–634`) collects only the
first 500 occurrences of the selection's first and last characters, from the start of the message. A 9.5 KB
message of “haha ” with a bold word every 30 words and a 2,399-character selection from offset 7,950 returns one
match, `[0, 2399]` at 0.94. `PartialEditController.svelte:343–345` opens the editor without the chooser when one
match returns. Reproduced with a Node copy of the parser.

**Why it matters:** saving changes the start of the message instead of the selected passage. It takes a phrase
repeated hundreds of times and a selection that is not an exact match.

**Suggested handling:** report that the search was cut short, so the controller always shows the chooser.
`ANCHOR_MAX_SPANS` and `ANCHOR_MAX_SPAN_CHARS` cut the search too and can use the same signal.

### The last partial edit matching stage can block the page for seconds

When the exact, anchor and fuzzy stages find nothing, the bigram stage of `src/ts/parser/partialEdit.ts:872–899`
scores every position around each candidate and builds a profile per position, inside the click handler.
Measured with a Node copy: a 1,900-character selection of ordinary prose changed at both ends took 0.34 s at 10
KB and 2.5 s at 60 KB.

**Why it matters:** a long message and a long selection are enough when the rendered text differs from the
source near both ends, as CBS output and display regexes make it.

**Suggested handling:** slide the bigram profile by one pair per step instead of rebuilding it, and keep the
results of fast inputs identical.

### Removing a bookmark from the transcript overwrites other bookmark names

`toggleBookmark` in `src/lib/ChatScreens/Chat.svelte:1964` removes a bookmark by sending the whole
`bookmarkNames` map, while its add path merges one key (`:2033`). After the name dialog, the add path checks the
owner token and the message but not `isActiveChat`, so a chat trashed meanwhile still gets a write the server
refuses. Read from code.

**Why it matters:** a bookmark name that another tab set meanwhile is lost.

**Suggested handling:** on removal, send `bookmarks` with `setChatMeta` and the removed name with
`mergeChatMeta`; after the dialog, stop unless the chat is active. `BookmarkList.svelte`'s `removeBookmark` and
`editName` are the model.

### A message row picks the playground sender icon from the selected character

The `senderIcon` snippet (`src/lib/ChatScreens/Chat.svelte:2801`) tests `currentCharacter`, the selected
character, while the other per-row reads use the row's `displayedChat`. A row of another character's chat
would show the wrong icon. Read from code. Latent: no current screen mounts such a row.

**Why it matters:** a new screen that shows rows of an unselected chat gets the wrong icon.

**Suggested handling:** test `displayedChat?.chaId` with the next change to that snippet.

### A confirmed suggestion reroll is dropped while the chat is behind the server

`requestSuggestions` (`src/lib/ChatScreens/Suggestion.svelte:244-261`) queues the chat in `pendingChatOwners`
while `isChatBehind` is true, without recording that the request was a reroll. Once the chat catches up,
`requestForSelectedChat` calls it without the flag, and it returns because the stored suggestions are not
empty. Read from code.

**Why it matters:** the user confirms a reroll and gets neither new suggestions nor a message.

**Suggested handling:** keep the reroll flag in the queue entry. Test a reroll confirmed while the chat is
behind, followed by a refresh that leaves the stored list unchanged.

### A writer run after a reply makes the compaction preview stale

The preview's stamp includes the chat's Structured Memory revision (`chatSourcesFingerprint`,
`server/src/prompt/dynamicSources.ts:41-51`), and `POST /api/dynamic-section` refuses a stamp whose sources moved
(`server/src/routes/dynamicSection.ts:181`). The memory writer that a send hands off to writes its run row after the reply,
which moves the revision although no item of the section changed. Reproduced in
`server/src/tests/promptRunner.dynamicSectionScenario.test.ts` with the preset's default cadence: the revision went from
`:2` to `:3` between the preview and the confirmation (a failed run, no records), and the `expiry` confirmation got 409
`stale`. The test now sets the cadence to `manual`.

**Why it matters:** a person who opens the meter right after a reply, while the writer runs, previews and confirms,
gets "changed since the preview" and must read the preview again, on every turn the writer records.

**Suggested handling:** compare the memory records the section is made from (pages, events, threads, facts, trash)
rather than the whole revision, or have the panel re-read the preview once on a `stale` refusal when the candidate's
figures are unchanged. Test a writer run that writes only its run between a preview and its confirmation.

## Client chat store

### A full chat load can return with metadata still missing

In `src/ts/storage/chatStore.svelte.ts:9801–9810,9835`, `readFullChat` returns the current chat when
`ensureChatMetaLoaded` exits after a chat object change. An idle refresh can replace a window holding all rows
while its metadata read is pending (`:8140–8147`), leaving `memos` or `oocLog` omitted. Traced in code only.

**Why it matters:** an OOC question can fail when `src/ts/ooc/oocSession.svelte.ts:391` tries to merge a still-omitted
log (`src/ts/storage/chatStore.svelte.ts:5486–5487`).

**Suggested handling:** recheck `isCompleteChat` after metadata hydration and retry or reject an incomplete result.
Test a delayed `chatRows` answer overtaken by a window refresh.

### A refused first chat is never sent again in the same session

Add a character whose only chat the server refuses (413): the character is saved and the chat is quarantined.
Retrying after the server accepts it, or creating a second chat, sends nothing. The character's create answer
carries no chat order, nothing queues a list read for it (`src/ts/storage/resourceSync.svelte.ts:3678–3680`),
and `isCharacterKnown` (`src/ts/storage/chatStore.svelte.ts:6957`) then holds every create of that character.
Reproduced with the `resourceSyncChatsHarness` server, which has no live feed; whether the feed's echo of the
new character repairs it in the app is unchecked. A reload reads the order.

**Why it matters:** new chats of that character are not saved until a reload, and every action that needs a
flush fails.

**Suggested handling:** queue a `listRefresh` when a character create is acknowledged without a chat order, and
test Retry with the feed on and off.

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

## Diagnostics

### Named secrets in nested JSON text are printed unmasked

`describeValue` prints a string property with `JSON.stringify` (`src/ts/diagnostics/consoleOutput.ts:127`),
which escapes the inner quotes, so the JSON-name pattern of `SECRET_PATTERNS` (`:53`) no longer matches.
`logText([{ body: '{"ticket":"fake","api_key":"fake"}' }])` prints both values; the same text at the top level
is masked. Reproduced. Values with a known shape (`Bearer …`, `sk-…`, `AIza…`) and URL query values are still
masked. No caller that logs such an object was looked for.

**Why it matters:** STRUCTURE.md S4 forbids printing credentials, and users download the browser log to share it.

**Suggested handling:** mask a nested string before `JSON.stringify` escapes it.

### The cache diff lists the break segment twice when the request is a prefix of the last one

When every target segment matches and the baseline is longer, `analyzePromptCacheDiff` emits
`baselineSegments[prefixCount]` as `first_break` and again as `trimmed`, because the last loop
(`shared/promptCacheDiff.ts:825`) starts at `restPair`, which equals `prefixCount`. A send repeated after
later messages were deleted does this. Reproduced with a script.

**Why it matters:** the inspector shows the segment twice, and `extractBaselinePrefixSplit` counts its text
twice as invalidated.

**Suggested handling:** start that loop at `Math.max(restPair, prefixCount + 1)` and test that each baseline
index appears in one row.

### Prompt snapshots cut message ids at 256 bytes

`begin` stores `message_id` through `boundShort(entry.messageId, 256)`
(`server/src/data/promptSnapshots.ts:315`), while a valid id has up to 512 UTF-16 code units.
`server/src/routes/promptSnapshots.ts:96,182` match the stored value with full message ids, so a snapshot of a
message with a longer id is listed as detached. Read from code.

**Why it matters:** only imported chats with very long message ids are affected, since generated ids are
short.

**Suggested handling:** store the id unchanged when `isValidResourceId` accepts it, else null, as the
character and chat ids are.

## Draft recovery

### Composer scans miss valid IDs starting with U+FFFF

The inclusive prefix bounds in `src/ts/storage/draftJournal.ts:1148,1908,2426,2462` omit some valid IDs
(`shared/resources.ts:92–101`). With `createDraftJournal` and fake IndexedDB, a draft under character
`\uFFFFclient` read back but escaped listing and expiry. Removing a character left its `\uFFFFchat` draft.

**Why it matters:** attachment claims use that list (`src/ts/process/composerDrafts.svelte.ts:138,150`).
Attachment loss was not tested.

**Suggested handling:** use the exclusive successor of each NUL-terminated prefix as at `draftJournal.ts:1910–1911`.
Test listing, expiry and character removal.

### Apply is offered for a composer draft in the trash and always fails

`recoveryDraftDetails` (`src/ts/storage/journalRecovery.ts:840–851`) allows Apply for a composer draft whenever
its chat row exists and its character is no archived group. It checks neither `character.trashTime` nor
`chat.trashedAt`. `restoreRecovered` (`src/ts/process/composerDrafts.svelte.ts:640–662`) needs the chat to be
open and the character to pass `canSelectCharacter`, so the press fails with the generic
`recoveryDrafts.unavailable`. The draft stays. Read from code, not reproduced.

**Why it matters:** nothing tells the user that a restore would make Apply work before the draft expires. A chat
draft already says so (`recoveryDrafts.chatTrashed`).

**Suggested handling:** give the composer branch the same reason for a trashed chat and a new one for a trashed
character, and update “Apply” in `docs/structure/draft-recovery.md`.

### Boot recovery drafts a trashed character whose create landed

`decideRecordRecovery` (`src/ts/storage/journalRecovery.ts:170,177`) compares the journaled create with the
server record through `sameJson`. The server stamps a trashed create with its own clock
(`ownCharacterTrashTime`, `server/src/data/resourceStore.ts:1844`), so the two never match. A create with a
valid `trashTime` whose answer is lost before a page reload should therefore become a recovery draft. Read
from code.

**Why it matters:** the user sees a draft of a character they already have. No stored data is lost.

**Suggested handling:** share the comparison of the live path, `isRestampedTrashCreate` in
`src/ts/storage/resourceSync.svelte.ts`.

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

### Some image provider failures reject instead of alerting

In `src/ts/process/stableDiff.ts`, DALL-E (`:588`) and Imagen (`:902`) call `auxFetchJson` without the
`fetchAuxiliaryImageJson` wrapper, so a response body that breaks off rejects. WebUI (`:238`) and ComfyUI
(`:689`) parse the address setting before their `try`, so an empty or malformed address rejects.
`src/lib/Playground/PlaygroundImageGen.svelte:25–32` has no `catch`. Read from code, not run against a provider.

**Why it matters:** the user gets an unhandled rejection instead of the provider's alert.

**Suggested handling:** use `fetchAuxiliaryImageJson` for both keyed providers and parse the addresses inside
the `try`. `imageDelivery.test.ts:159` uses Imagen's rejection and then needs another rejecting source.

### The MCP playground mixes tools that share a name

`src/lib/Playground/PlaygroundMCP.svelte` lists every server's tools but keys their inputs by name (`:17,61`)
and runs `callMCPTool(name)` (`:39`), which calls the first server that has the name
(`src/ts/process/mcp/mcp.ts:374-383`). With two servers exposing `search`, the second row runs the first
server's tool, and both rows share one input. Read from code.

**Why it matters:** the page exists to try a server's tools, and it shows another server's result.

**Suggested handling:** key the inputs by `mcpURL` and name, and let the call name its server.

### The SRT download keeps timing forms that only WebVTT allows

`webVttToSrt` (`src/lib/Playground/PlaygroundSubtitle.svelte:539-551`) only replaces the first `.` of each
timestamp. Timestamps without hours and cue settings after the end time pass through, for example `00:01,000
--> 00:02,000 align:start`. Whisper mode shows the translating model's WebVTT as written, so both forms can
occur. Read from code.

**Why it matters:** strict SRT players reject or misread the file.

**Suggested handling:** parse both timestamps, pad the hours and drop what follows the end time.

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

### Rejected plugin menu and observer callbacks show the host's error dialog

`callGuestCallback` (`src/ts/plugins/apiV3/v3.svelte.ts:327`) logs the rejection of a DOM listener or a plugin
channel. `SafeMutationObserver` (`:809`) and the `registerSetting` and `registerButton` entries still drop the
promise: `Sidebar.svelte:575,653,1164`, `Settings.svelte:385` and `DefaultChatScreen.svelte:3189,3605`. Each
rejection reaches the `unhandledrejection` handler in `src/ts/bootstrap.ts:457`. Read from code.

**Why it matters:** a plugin's own bug, or a click while the plugin reloads, opens a raw error dialog.

**Suggested handling:** wrap the callback once where it is registered, with `callGuestCallback`.

### A plugin can read its iframe's script nonce from a violation event

`SandboxHost` allows scripts by nonce (`src/ts/plugins/apiV3/factory.ts:617–618`) and removes the nonce from the
DOM and from reachable function sources. A plugin that listens for `securitypolicyviolation` and appends a
script without a nonce receives the whole policy, nonce included, in `event.originalPolicy`. Confirmed in
Chromium with an iframe of the same policy, not with a loaded plugin.

**Why it matters:** the plugin can then add its own inline and remote scripts. It gains little today: `img-src`,
`font-src` and `media-src` already let it send data out, and the opaque origin and sandbox tokens still hold.

**Suggested handling:** decide whether to accept it as a limitation. Real secrecy needs hash sources or a policy
without a reusable nonce, and `e2e/pluginSandbox.spec.ts` pins the policy text.

### Removing a plugin keeps a provider it registered under another name

Removal clears `currentPluginProvider` only where it equals the plugin's name
(`src/lib/Setting/Pages/PluginSettings.svelte:670`), but the field holds a provider name, and `addProvider`
(`src/ts/plugins/apiV3/v3.svelte.ts:3862`) accepts any name. A plugin “My Plugin” that registers “my-provider”
leaves that provider in every model profile. Read from code.

**Why it matters:** the profile points at a provider that no longer exists.

**Suggested handling:** record which plugin registered each provider first. `pluginHooks.providers` is keyed
by provider name only.

## Plugin storage

### Device storage hides an empty key during indexed enumeration

`SafeLocalStorage.key` uses `safeKeys[index] || null` (`src/ts/plugins/pluginSafeClass.ts:63–65`).
The plugin API exposes it as `safeLocalStorage.key` (`src/ts/plugins/apiV3/v3.svelte.ts:4909,4934`). With the
isolated class and in-memory storage, `setItem("", "test")` made `keys()` return `[""]` and `getItem("")` return
`"test"`, but `key(0)` returned `null`.

**Why it matters:** a plugin that stops at the first missing index can miss stored values.

**Suggested handling:** use `?? null` and test the empty key and an out-of-range index in `pluginSafeClass.test.ts`.

## Scripts and triggers

### A stored null effect interrupts trigger execution

`normalizeCharacterRecord` preserves a manual trigger with `effect: [null]`
(`server/src/data/normalize/characters.ts:27`). Passing that record's triggers to `triggerRuntimeHarness.ts` and
running `manual` throws a `TypeError` at `server/src/prompt/triggers.ts:738` on `effect.type`. A `v2Comment` control
passes. The editor tests cover removing a null row (`src/lib/SideBars/Scripts/TriggerV2List.test.ts:112`).

**Why it matters:** a damaged row can prevent later effects from running until someone repairs the card.

**Suggested handling:** keep the row editable and skip or clearly flag malformed effects at runtime. Cover the
request and display checks at `:329,470` as well as manual execution.

### Deleting an unclosed trigger block changes the indent of every later row

`deleteEffect` in `src/lib/SideBars/Scripts/TriggerV2List.svelte:1689` removes a block's opener and outdents
rows until the block's closing row. An imported or damaged list can lack that row, and then every later row
loses a level and rows at 0 become -1. `affectedBlockEnd` (`:247`) returns null for this shape and the edit form
refuses it. Read from code.

**Why it matters:** indent decides which rows run inside a block, so one deletion can change what the rest of
the trigger does.

**Suggested handling:** outdent only when `affectedBlockEnd` finds the end, and otherwise remove the row alone.

### A script list changed during a drag can lose or repeat a regex script

`onEnd` in `src/lib/SideBars/Scripts/RegexList.svelte:36–45` rebuilds the list from the row indexes on screen.
When another tab adds or removes a script during the drag, an index past the end stores `undefined`, a stale
index repeats a script, and a script without a row is dropped. Read from code.

**Why it matters:** the list is the stored regex of a character, module or preset.

**Suggested handling:** resolve rows by `rowIdentity` and keep scripts that have no row, as the folder drop in
`SideChatList.svelte` does.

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

### A file import that fills the disk reports a general failure

The disk checks of the module, CharX and Realm imports need a declared size. `serveFileImport` calls `spool`
without a space check (`server/src/http/fileImport.ts:202`), so an upload of unknown length is written until
the disk is full and answers 500. An `ENOSPC` while assets are written ends as “Import failed”. The chat
history import maps `ENOSPC` to 507 (`server/src/routes/chatHistory.ts:272`). Read from code.

**Why it matters:** the user cannot tell that freeing space would help.

**Suggested handling:** decide for all file imports together: map `ENOSPC` beside `InsufficientStorageError`,
or pass a space check to `spool` when the length is unknown. A test in `server/src/tests/backups.test.ts`
expects 500 for the archive import.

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

### Continue counts the existing text toward the token target only without streaming

A manual Continue starts with `usedContinueTokens: 0` (`server/src/prompt/runner.ts:641`). Without streaming,
`result` is the whole message, so its earlier text counts toward `autoContinueMinTokens`; with streaming it is
only the new text (`:2502,2593`). Read from code.

**Why it matters:** the same Continue on the same message can go on with streaming and stop without it.

**Suggested handling:** let the owner choose whether the target means the reply's length or the tokens this
press added, then count the same way in both modes.

### Emotion mode throws for a pinned version without emotion images

`runEmotionMode` (`server/src/prompt/postProcess.ts:111`) calls `map` on `emotionImages` without a default.
`normalizeCharacterVersionRecord` adds none, and `overlayCharacterVersion` deletes card fields that the snapshot
lacks. Only imported or API-written versions can lack the field. Read from code.

**Why it matters:** the reply is stored, but the send ends with an error and skips the rest of its tail.

**Suggested handling:** default to an empty list, as `server/src/prompt/assemble.ts:1750` does.

### An image command loses its text when the character has no image prompt

`runInlayScreen` (`server/src/prompt/postProcess.ts:44–46`) puts the model's command into the `{{slot}}` of
`newGenData.prompt`. With that field missing (a pinned version without `newGenData`, or a head with an empty
object) the result is an empty prompt. Prompt assembly falls back to `inlayScreenGenData` for the same
characters (`assemble.ts:1744`). Read from code.

**Why it matters:** the prompt tells the model to write image commands, and the provider is then asked with no prompt.

**Suggested handling:** fall back per field to `inlayScreenGenData(char.viewScreen, char.inlayViewScreen)`.

### Two snapshots over 4 MiB in one attach end the job socket

`sendSocket` (`server/src/jobs/generationJobs.ts:1375–1397`) lets one oversized snapshot through on an empty
queue and counts what follows against 4 MiB until that write completes. An attach sends the job chat and then
every tracked record (`:3482–3491`), so a second frame over 4 MiB terminates the socket. The tab has already
received a frame, so it reconnects and the attach repeats until the job ends. Read from code, not reproduced.

**Why it matters:** the tab gets no stream, callback or terminal event while this repeats. It needs a chat over
4 MiB and another record over 4 MiB in one job.

**Suggested handling:** reproduce it with `recoverySocket` in `generationJobs.handoffs.test.ts`. One option
holds the next oversized frame until the first write completes.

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

### Five locales omit most slots from the translation prompt help

`help.translatorPrompt` in `src/lang/{cn,de,es,vi,zh-Hant}.ts` names only `{{slot}}`, `{{slot::content}}` and
`{{slot::tnote}}`. The English (`src/lang/en.ts:475`) and Korean texts also document the `from`, `prev`,
`out`, `history` and `historytrans` slots, that CBS is not evaluated, and the ChatML rule. Compared token by
token.

**Why it matters:** users of those languages cannot learn that the history and multi-step slots exist.

**Suggested handling:** translate the current English text in the five files.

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

### Purge rechecks nothing after its confirmation

`purgePage` in `src/lib/Others/StructuredMemory/PagesTab.svelte:2185–2194` captures the chat and page ID, asks,
and calls `runTool`. `runTool` takes the copy and the revision held at that moment (`:1852`), so a page reread
during the question is purged at a revision nobody confirmed. After a page change, page A's purge is applied
over page B's copy. After an unmount on the same chat it still runs. A still-trashed page can be removed at that
revision (`server/src/prompt/memory/structured/pages.ts:2520–2524`). `mergePage` and `splitPage` check all of
this after theirs. Traced by reading, without a two-tab run.

**Why it matters:** Delete forever cannot be undone, and a page restored, edited and trashed again elsewhere
could be deleted under an earlier confirmation.

**Suggested handling:** capture the revision and page before the question and use the merge and split condition
after it. Extend the refresh test at `StructuredMemoryPanel.pageTools.test.ts:836` to purge. A chat switch must
still send to the confirmed chat, which the test at `:719` pins.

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

### The cache replay undercounts Anthropic history reads and ignores cache expiry

`runCacheReplay` (`server/src/tests/fixtures/memory/structured/cacheReplay.ts:768`, comparisons at `:862` and `:876`)
compares each send only with the send before it, and `comparePromptRequests` without `anthropicLookbackBlocks` counts an
Anthropic read only at a breakpoint both requests hold at the same block (`cacheDiagnostics.ts`,
`leading.sharedBreakpointTokens`). The automatic history markers move forward every turn, so the `cache` section of
`node util/memoryEval.mjs` never reads history on Anthropic, and a `turnIntervalMs` longer than the cache lifetime still
counts reads. The lore replay (`loreReplay.ts`) models both with its opt-in lookback and `createPromptCachePool`; the
`cache` section does not. Read from code.

**Why it matters:** Anthropic figures taken from `--section cache` understate cache reads and overstate cost.

**Suggested handling:** route `runCacheReplay` through `createPromptCachePool` with the Anthropic lookback, and update
the `cacheDiagnostics.test.ts` expectations and any report that quotes the old figures.

### Removing orphaned events can run after Timeline closed

`removeOrphaned` in `src/lib/Others/StructuredMemory/TimelineTab.svelte:827–847` checks `mounted` before its
question but not after it. When Timeline unmounts on the same chat meanwhile, a confirmed answer still sends the
removal. `retract`, `releaseText` and `removeRetracted` check it after theirs. Read from code.

**Why it matters:** the removal cannot be undone, and the tab that asked is gone.

**Suggested handling:** add `mounted` to the condition after the question, with a test beside the other Timeline
confirmation tests.

### Adding a relationship by hand converts a locked legacy section

`relationshipAdd` (`server/src/prompt/memory/structured/edits.ts:882-884`) calls
`convertLegacyRelationshipsSection` without checking the section's lock, which the writer and a page merge
both respect. The conversion drops `(was: ...)` lines and targets past 64, and the edit records no history of
the removed text. Read from code.

**Why it matters:** an ordinary panel edit can lose lines of text a person locked, and it cannot be reverted.

**Suggested handling:** refuse the edit while the section is locked, or record the section's text as the
history row's `before`.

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

### An avatar drag moves whatever is at its old position

`src/lib/SideBars/Sidebar.svelte` stores an index and a folder at drag start (`:435–439`), and the drop applies
them to the current `settings.characterOrder` (`:239,388`). When another tab's order arrives during the drag,
the index can hold another character. Drops whose position is gone are ignored; a shifted one is not detected.
Read from code.

**Why it matters:** the wrong character moves, or lands in a new folder, without a notice.

**Suggested handling:** carry the dragged character or folder ID and find its position at the drop.

### A chat rename or drag can follow the row to another chat

The two chat lists in `src/lib/SideBars/SideChatList.svelte:646,764` have no key. When another tab creates,
trashes or reorders a chat above a row, the same element is bound to the neighboring chat. A rename box in use
then writes that chat's name, and a drop reads its ID from the row. Read from code, not reproduced.

**Why it matters:** the wrong chat is renamed or moved without a notice.

**Suggested handling:** key both lists by `chat.id`, then check drag and drop in a real browser, since
SortableJS moves the same elements.

### Clearing a number variable in the developer pane destroys it

The number row in `src/lib/SideBars/DevTool.svelte:202–203` writes whatever the box holds. An empty box is
`null`, the row type comes from `typeof` (`:198`), and so the box turns into the text “Object” while the user is
typing. Read from code.

**Why it matters:** clearing the box is the usual way to enter a new number, and the variable can no longer be
edited there.

**Suggested handling:** ignore a value that is not a finite number, which `NumberInput.svelte` supports, and
test clearing and retyping in `DevTool.test.ts`.

### Three copy actions fail silently without the clipboard API

Copying the version (`src/lib/UI/MainMenu.svelte:65`), the HTML chat export to the clipboard
(`src/ts/characters.ts:544`) and the Realm copy-link button (`src/lib/UI/Realm/RealmPopUp.svelte:144`) call
`navigator.clipboard` without handling a failure. The API is missing on a plain HTTP origin, which self-hosted
servers often use, and it rejects when permission is denied. Read from code.

**Why it matters:** nothing is copied and the user sees no message.

**Suggested handling:** use the copy helper in `src/lib/Others/RequestLogs/requestLogView.ts` for text, and
alert on failure in all three.
