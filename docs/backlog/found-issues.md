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

Sources the entries name (drop a line when no entry names it any more):

- Wide review of 2026-11-14: [report](../reports/audits/codebase/wide-review-2026-11-14.md).
- Guide audit of 2026-11-27: [report](../reports/audits/guides/structure-audit-2026-11-27.md).

## Contents

- [Backups](#backups): 3
- [Characters and modules](#characters-and-modules): 2
- [Chat pipeline](#chat-pipeline): 2
- [Docs](#docs): 4
- [Memory](#memory): 2
- [Models and tools](#models-and-tools): 5
- [Network and diagnostics](#network-and-diagnostics): 1
- [Plugins](#plugins): 2
- [Rendering](#rendering): 2
- [Scripts and triggers](#scripts-and-triggers): 1
- [Server](#server): 5
- [Settings](#settings): 2
- [Structured Memory](#structured-memory): 13
- [Sync and recovery](#sync-and-recovery): 1
- [Tests and tooling](#tests-and-tooling): 7
- [Translation and media](#translation-and-media): 2
- [UI](#ui): 5

## Backups

### A native backup restore whose successful answer cannot be read shows the read error

Read on 2026-11-27, not run: `importBackup` and `sendJson` (`src/ts/storage/resourceClient.ts`) pass a successful
response's JSON read error to the caller, and `restoreErrorText` (`src/ts/drive/backuplocal.ts`) shows it as the
restore's error text. The upstream `.bin` commit handles the same answer as a lost one since the found-issues round of
2026-11-27 (`commitUpstreamImport`); the native restore was outside that fix.

**Why it matters:** the server answers 200 only after it has replaced the database, so the user is told the restore
failed with a parser message when it has probably happened.

**Suggested handling:** reproduce it with a truncated 200 on the native restore route, then show the "may have been
restored; reload to check" notice as the upstream commit does.

### A cancelled uncertain import applies its stale selection on a later restore

`restoreUpstreamBackup` (`src/ts/drive/upstreamBackupClient.ts`) keeps its `beforeRestoreReload` hook after a commit
`TypeError`, then attempts to cancel the prepared stage. If the commit never reaches the server and cancellation removes
the stage, a later epoch change from another tab's native restore still runs the hook through `haltForRestore`
(`src/ts/storage/resourceSync.svelte.ts`), and `persistSelection` writes the abandoned import's preset and persona IDs.
Read on 2026-11-27 by two readers, not run.

**Why it matters:** The initiating tab and new tabs can start with selections from data that was never installed.

**Suggested handling:** Unregister the hook when the client establishes that no commit was sent or the server confirms
the stage was cancelled; retain it while the commit outcome remains unresolved.

### Full native backup reports success when the manifest marks an unlabelled asset missing

On full export, `registerBackupRoutes` (`server/src/routes/backups.ts`) puts unarchivable keys in `manifest.missing`,
while `SaveLocalBackup` (`src/ts/drive/backuplocal.ts`) compares only its `referencedAssets(buildBackupInventory())`
keys with `manifest.assets`. That inventory omits module and plugin references, and `reportMissing` shows plain success
when its local comparison is empty, even when the server manifest lists missing keys. Read on 2026-11-27 by two readers,
not run.

**Why it matters:** The user can rely on a full backup that cannot restore an asset it silently omitted.

**Suggested handling:** Include server-reported manifest misses in the warning list and use the existing fallback label
for keys outside the tab inventory.

## Characters and modules

### Local lore import can replace entries written by a feed-only job

`importLoreBook` (`src/ts/process/lorebook.svelte.ts`) checks `localLoreWriteFenced` after its file picker returns, but
that predicate sees local sends and `generatingChatKeys`, not feed-only jobs in `runningGenerations`. For an
already-held chat, `ensureChatLoaded` does not refresh its stale body, and `setChatMeta` sends the entire held
`localLore` array. The server applies a stale metadata set over its current array, so it can remove a Lua
`upsertLocalLoreBook` entry. Read on 2026-11-27 by two readers, not run.

**Why it matters:** A local lore import can erase a generated entry while the editor is visibly fenced against the same
job.

**Suggested handling:** Use the shared `loreWriteFenced` predicate at the import's final write, with a cycle-safe import
if needed.

### Image decode failure can leave exports pending

`doLossyCompression` (`src/ts/media/compressImage/lossyCompression.ts`) classifies input with `getImageType`, creates an
`Image`, and settles its promise only from `image.onload`. A GIF signature passes `compressImage` when
`settings.memoryTranslateMedia.imageCompression` is enabled, even when the browser cannot decode its data. With no error
handler, `exportModuleLegacy` and card export stay at their compression `await`, before their writer cleanup can run.
Read on 2026-11-27 by two readers, not run.

**Why it matters:** A damaged stored image can stall card or module export and leave its download writer open without an
error report.

**Suggested handling:** Reject the compression promise on decode or drawing failure so the existing exporter catch and
abort paths can run.

## Chat pipeline

### A singular PO note marker is sent to the translator as part of the note

`sendPofile` in `src/ts/process/files/multisend.ts` recognizes a line beginning `#. Note =` but removes only
`#. Notes =`. The singular marker therefore remains in `note`; when the entry closes, `sendPofile` prefixes it as
`Note: #. Note = …`, appends that text, and calls `sendChat`. A valid bound chat sends the catalog marker to the model
and leaves it in the transcript. Read on 2026-11-27 by two readers, not run.

**Why it matters:** The translator receives a PO catalog marker instead of only the author's instruction, and the same
unwanted text appears in the transcript.

**Suggested handling:** Match and slice the same singular prefix. Add a singular-note PO fixture if this code is fixed.

### A plugin send leaves its input in a chat when binding admission refuses the job

The plugin `sendChat` in `src/ts/plugins/apiV3/v3.svelte.ts` checks its target and busy state, then calls
`appendMessage` before `processSendChat`. `sendChatOnServer` reaches `prepareServerJob`, where `checkServerJobBinding`
refuses a chat with an incomplete binding, so no generation job starts and the plugin call returns false. The append has
already queued a normal chat edit. The accepted pre-append limitation in `chat-pipeline.md` names PO translation and
DevTool autopilot, not this plugin path. Read on 2026-11-27 by two readers, not run.

**Why it matters:** A plugin reports that sending failed while leaving the submitted text in the transcript; a retry
after fixing the binding can append it a second time.

**Suggested handling:** Call `checkServerJobBinding` after the plugin resolves its final target and busy checks, before
`appendMessage`.

## Docs

### The slow-test table is 6 bytes under its heading target

Measured on 2026-11-27: the `Slow-test table` heading of `docs/structure/test-harness.md` holds 6,994 bytes (target
7,000, limit 8,000). The guide itself is 26,780 bytes since the Playwright material moved to
`docs/structure/playwright-harness.md`, so the file has room and this one heading does not. Prettier pads every row to
the widest cell, so one more row costs about 170 bytes.

**Why it matters:** the next slow test makes `pnpm check:docs` report the heading `near`, and about six more rows fail
it. `readSlowTable` in `util/testInventory.mjs` reads only the first table with the `Test (file in ...)` header, so the
table cannot be divided under two headings as it stands.

**Suggested handling:** let `readSlowTable` read every table with that header, then divide the rows by test directory
under two headings; or shorten the widest `Run after changing` cells.

### Two comments in `server/src/app.ts` leave the chat trash routes out

Read on 2026-11-27, not run. The comment above `ownLimit` lists the routes that cap their own request body, with the
caps in the same order, and does not name the chat trash POSTs, which `ownLimit` exempts
(`route.startsWith(CHAT_TRASH_PATH)`) and `server/src/routes/chatTrash.ts` caps at 16 KiB. The shutdown comment above
`if (shuttingDown)` lists the route families whose every answer is `no-store` and names neither chat trash nor the
remote commands, which the module header lists.

**Why it matters:** the two lists are positional (routes, then caps), so a reader adding a route copies a list that is
already one short.

**Suggested handling:** add the missing routes and the cap to both comments in a comment-only change.

### The plugin author guide states chat-instance and data behavior more broadly than the code

Two sessions of the guide audit compared `docs/plugin-api/` with the host on 2026-11-27 (one reader, not run).
`docs/plugin-api/lifecycle.md` (Chat instances): "Nothing changes for your plugin unless the user turns" the toggle on
reads as if the toggle gated instance-local storage keys, but the storage API reads the key list at instance start with
the toggle off too; the fallback after a failed instance is described for every chat at once, while bound instances
finish their jobs and dispose when their last binding drops; idle disposal needs an idle and unbound guest, and a
retiring guest is outside the cap during teardown (`watchChatInstanceIdle`, `takeChatInstancePlace`); it does not say
that `onUnload` and `onStorageDiscarded` stay available in both roles. `docs/plugin-api/data.md`: full chat reads expose
stored memos read-only and a setter keeps the stored value, which the page omits; "`setDatabase` works the same way"
suggests retained baselines although database setters reconcile against the current chats of a loaded instance; and a
forwarded key whose preset is gone refuses the whole call in preflight, not only that key.

**Why it matters:** plugin authors rely on this guide as the contract, and the split of 2026-11-27 moved it without
re-checking it against the host.

**Suggested handling:** check each sentence against `docs/structure/plugin-chat-instances.md` and
`docs/structure/plugin-data-access.md`, which the audit verified, and correct the two pages.

### Two source comments of the Structured Memory writer are behind the code

The header of `server/src/prompt/memory/structured/prompts.ts` says the default patch prompt needs no size check, but
`createStructuredWriter` checks a default frame that holds pending events. `MemoryRun.input` in
`shared/structuredMemory.ts` says the input is absent when no model call was made, but a retry that reuses a stored
analysis keeps the replayed input. Read on 2026-11-30.

**Why it matters:** an editor who trusts the first could drop or misplace the check.

**Suggested handling:** reword both when next editing those files.

## Memory

### A trashed-chat Start refusal leaves the tab's memory fence uncertain

`registerMemoryTaskRoutes` in `server/src/routes/memoryTasks.ts` returns 409 `chatTrashed` before `tasks.start`. The
tab's `refusalOf` in `src/ts/process/memoryTasks.svelte.ts` does not recognize that response, so `startMemoryTask`
treats it as a request failure and changes its start fence to `uncertain`. The ordinary trash and restore changes travel
as chat-change frames, not memory-task frames, and leave that fence in place. This is the same defect as
`server-generation.md` D2. Read on 2026-11-27 by two readers, not run.

**Why it matters:** A stale tab gets a generic failure for a request the server definitively refused, and the restored
chat's memory editor can remain read-only while the tab awaits task evidence.

**Suggested handling:** Classify `chatTrashed` as a definitive refusal and restore the prior fence, as the client does
for `groupArchived`. Preserve any older or newer observed task fence.

### The manual-start badge survives trash and restore after the server drops the start

When a manual Start has no retained input, `createMemoryTasks.start` in `server/src/prompt/memory/memoryTasks.ts` stores
`pendingManual` and returns it. The tab mirrors that answer in `pendingManualChats` in
`src/ts/process/memoryTasks.svelte.ts`. Trashing the chat invalidates the server entry and clears `pendingManual`
without publishing a task status for this waiting-only case. The tab handles the ordinary chat-change frame without
clearing its mirror, so `HypaV3Modal.svelte` still shows the waiting label and Cancel after restore. A later input
enqueue sees no server-side manual mark. Read on 2026-11-27 by two readers, not run.

**Why it matters:** The modal advertises a manual summary that the server discarded, and the next send does not
prioritize that manual start.

**Suggested handling:** Clear the matching tab-side pending-manual flag when a trash change arrives. Account for a trash
observation that races the Start response.

## Models and tools

### An invalid banned-script name throws while checking a buffered answer

`normalizeProviders` accepts `banCharacterset` as any array and `normalizeSection` clones its entries without validating
Unicode script names. `responseRejection` constructs a Unicode script `RegExp` from each entry, so an entry such as
`"NotAScript"` throws on a buffered success in `requestChatData` or `requestChatDataOuter` instead of becoming an
ordinary failed attempt. `previewBody`, tab-returned streams, and multiline answers bypass that check; the server job's
streaming check catches the exception after storing text and fails the send. Read on 2026-11-27 by two readers, not run.

**Why it matters:** A stale or imported malformed provider setting can prevent buffered answers from completing across
affected request paths, and the normal retry handling does not get a rejection result.

**Suggested handling:** Validate script entries at provider normalization and guard the shared checker for legacy or
directly supplied values.

### An in-flight OOC answer reports success after its bound chat is trashed

`sameChat` in `src/ts/ooc/oocSession.svelte.ts` accepts a matching `chatOwnerToken` while `chatEntry` remains present.
`installChatTrashState` leaves the trashed chat as a member with `trashedAt` and does not abort the OOC flight. After
the provider answers, `answerQuestion` queues `mergeChatMeta` and immediately returns `done`; the server rejects the
metadata group as `chatTrashed`, so conflict recovery restores its stored copy after OOC reports success. Read on
2026-11-27 by two readers, not run.

**Why it matters:** OOC can report a saved answer that the restored chat does not contain.

**Suggested handling:** Check active chat state before accepting the answer and handle a refused or lost metadata
acknowledgement before reporting it as saved.

### A chatless MCP request can offer a tool from one selection and invoke it against another

`requestChatData` awaits `getTools` with an undefined target when the caller supplies neither `chatRef` nor `tools`.
`getModuleMcps` resolves that target from the selected chat, so discovery can list chat A's module tools. After
discovery, `requestServer` captures the then-selected chat as `parseChatRef`; for a callback, `readEvents` passes
`options.toolChatRef ?? options.parseChatRef` to `callTool`. A selection change therefore sends A's offered schema to
the server but resolves its call against B, whose registry can return `Tool <name> not found on any MCP`. Read on
2026-11-27 by two readers, not run.

**Why it matters:** A standalone request such as translation can offer a tool from chat A and then receive an
unknown-tool result from chat B instead of executing the advertised tool.

**Suggested handling:** Capture the fallback MCP target before discovery and pass it to callback dispatch separately
from the optional request chat.

### Superseded playground encodes keep running on the server

`PlaygroundTokenizer.svelte` gives `createTokenCountField` a callback that drops its `signal` and calls
`encodeWithTokenizer` without one. The field aborts its controller when the input changes or the component is disposed,
but `encodeWithTokenizer` does not forward a signal to `requestTokenJson`; the browser request therefore stays connected
and the server's encode route keeps the worker request alive. The guide's cancellation limitation concerns job and
memory-task counts, not this playground field path. Read on 2026-11-27 by two readers, not run.

**Why it matters:** A long encode for obsolete input can delay the count for the current input.

**Suggested handling:** Accept and forward the field's signal through `encodeWithTokenizer` to `requestTokenJson`.

### A missing Google count can be reported as zero

When Google answers HTTP 200, `requestGoogleCount` in `server/src/prompt/tokens.ts` casts the parsed body to a shape
with `totalTokens` but does not validate that field before caching it and constructing a `Uint32Array`. For an empty
object, the missing value produces an empty array; `createTokenCounter.count` returns zero and `/api/tokens/count`
reports that successful count. With caching enabled, `encode` also stores the empty result. Read on 2026-11-27 by two
readers, not run.

**Why it matters:** A malformed provider response can make a nonempty prompt appear to use no tokens in counts shown to
the user or downstream context checks.

**Suggested handling:** Validate `totalTokens` as a nonnegative safe integer before allocation or caching, and reject an
invalid provider response.

## Network and diagnostics

### A late job lookup can replace the current timeline for the same filter

`ServerRequestHistory.svelte` starts `readRequestHistoryJob(id)` in an effect and accepts its result when
`jobId === id`. Clearing the filter and selecting that same job starts another lookup, but the older promise still
passes the same ID check. If the newer finished snapshot arrives first, the late running snapshot can replace it.
`JobTimeline.svelte` renders that stale snapshot's null timing as the no-timing notice. Read on 2026-11-27 by two
readers, not run.

**Why it matters:** The viewer can hide completion timing it already received until the user reloads the filter or
remounts the tab.

**Suggested handling:** Guard each lookup with a generation token or effect cleanup so only the latest request for the
selected filter can update the timeline.

## Plugins

### A full database read can fail when a synced character appears during detached chat loading

`getDatabase` captures `characterIds` before awaiting `withDetachedDatabaseChats`, while `buildDatabaseSubset`
enumerates the current `pluginCharacterList()` during assembly. If the resource feed appends a visible character with an
active, unloaded chat during that wait, the detached map has no body for the new chat and `withChatsCopy` throws
`The chats of ... are not loaded`. The captured owner check does not retry for the new character. Read on 2026-11-27 by
two readers, not run.

**Why it matters:** A normal sync update can make a full plugin snapshot fail. Plugins that read all characters may need
to retry an otherwise valid database read.

**Suggested handling:** Use the same visible-character snapshot for preparation and assembly, or detect membership
changes, prepare added ids, and retry within a bounded budget.

### A queued permission review can save grants for a replaced script

`PluginSettings.svelte` passes `stillCurrent` to `reviewPluginPermissions`, which checks it after confirmation in
`v3.svelte.ts`; after that check, the function hashes running scripts and queues `setStandingPermissionGrants`. The
permission store rereads queued writes and retries conflicts, but checks only the plugin reset count, so replacing
script A with script B while the write waits does not stop A's selected grant list from being saved. `plugins.svelte.ts`
then reloads the latest remote plugin list without another permission review. Read on 2026-11-27 by two readers, not
run.

**Why it matters:** A user can be told the reviewed list was saved even though the currently installed replacement has a
different script hash and does not receive those grants.

**Suggested handling:** Pass the reviewed script validity check into the queued permission write and repeat it before
the initial write and after each conflict read; treat a replaced script as a stale review.

## Rendering

### An `@import` in card or message CSS is installed without scoping

`scopeCss` rewrites the rules of its own tree and blanks an `import` rule only when its target starts with `data:`
(`src/ts/parser/parser.svelte.ts`, the `rule.type === "import"` branch). The CSS parser keeps the quotes or the
`url(...)` wrapper, so `@import "data:text/css,…"` and `@import url(https://…)` pass the check, and `restoreStyles`
installs them through both trim functions; the imported sheet is never parsed or scoped. Found 2026-11-14 by the wide
review (cut I6, P1) and confirmed by a second reader: a greeting with
`<style>@import "data:text/css,.outside%7Bcolor%3Ared%7D";</style>` kept the import in the returned stylesheet, where
every other rule is rewritten under `.chattext`.

**Why it matters:** a card, a model reply, a module's display content, or a hub page's extra HTML can style the whole
app, not only its own message, and an `https:` import makes a request to a host of the author's choice when the chat
opens. No plugin and no low-level grant is needed.

**Suggested handling:** the owner's decision, since it costs compatibility: dropping every import closes it and also
stops cards that load web fonts this way; allowing only known font hosts (whose sheets hold `@font-face` rules) keeps
most of those; loading and scoping the imported sheet is a larger change.

**Decision:** owner, 2026-11-15: left as it is; the owner will deal with it separately. Do not fix it in passing.

### A binding retry can release its tab permit before the resent server snapshot expires

`sendChunk` in `src/ts/parser/transformClient.ts` sets `chunk.snapshotExpires` before the first `/api/transform` request
and reuses that chunk for a binding retry after `ownChangeSaved`. If the resent call receives HTTP 200 but
`response.json()` fails in `postOnce`, `snapshotGone` remains false and no snapshot ID is recorded;
`releaseChunkSnapshot` then waits only for the original expiry estimate plus its one-second margin. The server starts
the resent snapshot's 30-second lifetime at its own admission, so the tab can release its permit while that snapshot
remains retained and eligible for per-client eviction. Read on 2026-11-27 by two readers, not run.

**Why it matters:** A later render can start while the old snapshot still occupies one of the client's server slots,
allowing the server to evict a live hook continuation under load.

**Suggested handling:** Re-anchor the snapshot cleanup estimate when retrying the first call while preserving the
chunk's original transform deadline.

## Scripts and triggers

### Comma-separated CBS actions can reuse a stale regex result

`parseScripts` in `shared/scripts/regex.ts` splits `<...>` action metadata on commas, so `g<cbs,no_end_nl>` activates
`cbs`; `executeScript` then evaluates `script.in` with `parse`. `regexScriptCacheKey` expands the pattern only when the
flag contains exact `<cbs>`, leaving this comma form's variable expression raw. `runScriptTail` in
`server/src/prompt/scripts.ts` stores the result under that unchanged key and returns the cached truthy output before
running scripts again. When `pattern` changes from `a` to `b` for identical `ab` input in one job, the second call can
return `Xb` instead of `aX`. Read on 2026-11-27 by two readers, not run.

**Why it matters:** A chat variable change within a send can be ignored by later regex processing, so the message no
longer reflects the current pattern.

**Suggested handling:** Use the same action recognition for cache-key expansion and execution while retaining the
`ableFlag` guard.

## Server

### A matching password with an omitted public key makes login return 500

An object body without `publicKey` passes `readJsonBody` in `server/src/http/body.ts`; after `isStoredPassword` accepts
the configured digest, `/api/login` in `server/src/routes/auth.ts` calls `hashJSON(body.publicKey)` without checking the
field. `hashJSON` passes `JSON.stringify(undefined)` to `Hash.update`, which throws before `writer.run` registers a key,
and `app.onError` in `server/src/app.ts` returns 500 for that exception. The normal tab caller includes the key, but the
route accepts direct requests without it. Read on 2026-11-27 by two readers, not run.

**Why it matters:** A registration with the correct password is reported as an internal failure instead of a client
error, and the browser key is not registered.

**Suggested handling:** Validate the public key before hashing and return a stable 400 response when registration data
is missing or malformed.

### The generation create error lists the rejected group kind

`parseCreateBody` in `server/src/routes/generations.ts` rejects literal `group` separately, but its generic
unsupported-kind error joins `GENERATION_KINDS` from `shared/jobs.ts`, which includes `group`. An authenticated create
with `kind: "unknown"` therefore receives a 400 error listing a kind that the same parser rejects, and the route returns
that message directly. Read on 2026-11-27 by two readers, not run.

**Why it matters:** API callers correcting a malformed request are offered a generation kind that the create route also
refuses.

**Suggested handling:** Use a create-only list for validation and its error message. Keep `group` in the broader
variants used for stored statuses and historical records.

### Capturing a large chat for the chat history holds the server for 0.6 to 2.7 s

`examine` in `server/src/data/chatHistoryStore.ts` (`createChatHistoryStore`, line 1291) reads the whole chat, cuts and
hashes every page, and writes the capture in one synchronous call, also when only the last page changed. Run on
2026-11-29 at `dee4c62b4` on a real server ([measurement](../reports/measurements/server/chat-history-2026-11-29.md)):
the turn was 715 to 763 ms for a chat of 20,000 messages (49 MB of rows) and 2,221 to 2,294 ms for a chat with 131.5 MB
of structured memory records, and a read sent every 50 ms waited up to 878 ms and 2,674 ms during the first pass. A
second capture after one appended message or one edited thread still took 81 to 82% of a first one. Before a loss the
turn runs inside the resource store's write transaction (`chatStore.ts` `applyGroup`, `deleteChat`,
`deleteCharacter`): a two-id `remove` answered in 589 ms and 1,908 ms against 0.3 ms without the capture, and a
character's delete pays it once per chat (not measured).

**Why it matters:** while one runs the server answers no other request, feed frames and streaming replies included,
and the write a capture precedes holds the store for that long; every timed pass repeats it for each changed large chat.

**Suggested handling:** reuse the newest capture's pages for the message rows that did not change (compare row texts by
position against the stored page hashes before re-hashing), and decide whether a pass may read a large chat over
several turns; today one turn per chat keeps every read one committed state with no read transaction left open.

### The chat history's first pass asks for less free space than a memory-heavy capture writes

While a chat has no lineage, the pass in `server/src/data/chatHistoryPass.ts` asks `ensureFreeSpace`
(`server/src/http/diskSpace.ts`) for the live database's size (`liveDatabaseBytes`). The history file's WAL holds one
whole capture and keeps that size until the server closes: `server/src/data/chatHistoryStore.ts` sets no
`journal_size_limit` and runs no `wal_checkpoint(TRUNCATE)`. Measured on 2026-11-29 at `dee4c62b4`
([measurement](../reports/measurements/server/chat-history-2026-11-29.md)): on a store with one chat of 131.5 MB of
structured memory, the pass asked for 218.8 MiB, and the history file with its WAL reached 290.1 MiB.

**Why it matters:** a first pass on a nearly full disk can run out of space during a capture although the check passed,
and the WAL keeps up to the largest capture's size on disk for the whole server run.

**Suggested handling:** count the largest chat's size (or the WAL it will need) into the estimate, and truncate the WAL
after a large capture or set a `journal_size_limit`.

### A sweep re-mark that finds a candidate referenced keeps its grace stamp

In `server/src/data/assetLifecycle.ts` `sweep`, a full or narrowed re-mark that finds a candidate referenced only skips
it (`reason = "referenced"`). The ledger's `unreferenced.since` stays: only a complete scan removes it, and
`insertUnreferenced` keeps `since` on conflict. So an asset already past its grace, given a reference after the scan
(a chat message, or a chat history capture) that is then removed (the message edited, the capture deleted), is deleted
by the next scan and sweep with no fresh grace. The same holds for orphan inlay records. Reproduced on 2026-11-29 by a
challenger with a temporary adapter during the chat history work; not run in the app.

**Why it matters:** the grace period is meant to protect an asset for a while after its last reference goes; here it
counts only references a scan observed, for live roots and chat history roots alike.

**Suggested handling:** in the sweep's synchronous turn, clear (or restart) the stamp of a candidate a re-mark finds
referenced.

## Settings

### A same-list remote removal can leave a drag source index outside the row array

`PromptSettings.svelte` and `RequestInterceptionSettings.svelte` keep `draggedIndex` while their current list changes
remotely. Their preview builders and drop handlers splice at that stale index without verifying a source row remains;
dragging index 2 from three rows and removing the middle row leaves two rows, so `splice(2, 1)` returns no item and the
preview creates an invalid row. `PromptSettings` then supplies an undefined prompt, while Request Rules resolves
`liveRule(undefined)!.prompt`. The accepted same-list limitation describes a different existing row sliding into the old
index. Read on 2026-11-27 by two readers, not run.

**Why it matters:** A remote deletion during a drag can break either settings page or turn the drop into a malformed
prompt or rule list.

**Suggested handling:** Clear the drag when its source no longer resolves, and validate the source against the current
list in both preview and drop handling.

### The model profile delete confirm names no memory use

`remove` in `src/lib/Setting/Pages/ModelProfilesSettings.svelte` asks for the model presets and translator presets that use
a profile. A chat's memory connection (`memoryProfileId`) and a memory preset's `structured.stageProfiles` are not listed.
After the deletion a patch connection fails each recording run `patchFailed`, and a compaction, chapter or review
connection fails its own calls. Read on 2026-11-30, not run in the app.

**Why it matters:** a person can break memory recording without being told the profile was in use.

**Suggested handling:** add both uses to the confirm text.

## Structured Memory

### Branch inheritance can restore a retracted event's thread closure

`withReconciledThreads` in `server/src/prompt/memory/structured/reconcile.ts` reopens a thread when its closing event
becomes retracted, and `admitAnalysis` can let a later event close it again. When a branch cuts between those events,
`sortEvents` in `server/src/prompt/memory/structured/inherit.ts` puts the retracted closer in `crossing` and the later
closer in `behind`. `inheritedRecords` excludes retracted IDs from `standing` for page evidence but gives every crossing
event to `replayedThreads`, which replays the old close; the behind event marks the thread for replay. The target
receives `state: "done"` and `closedBy` the retracted event. Read on 2026-11-27 by two readers, not run.

**Why it matters:** The branch marks the thread ended and points its closure at a retracted event, hiding it from
unresolved-thread reminders and prompt selection.

**Suggested handling:** Keep retracted rows for source accounting, but exclude their thread effects from branch replay.

### Projecting malformed source members creates a false greeting citation or drops the projection

For an active event with a valid message anchor but no greeting citation, `projectHypaV3Data` in
`shared/structuredMemory.ts` copies `messageId` from every plain object in `sources`; `{}` therefore adds `undefined`,
which JSON serializes as `null` and `toHypaV3Data` decodes as the HypaV3 greeting sentinel. If `sources` is absent,
reconciliation treats it as empty but projection's raw `flatMap` throws; `overlayMemoryProjection` catches the error and
leaves stored `hypaV3Data` in the whole read. Read on 2026-11-27 by two readers, not run.

**Why it matters:** A restored event can appear to cite a greeting it never saw, while a sparse event can leave the
compatibility view without otherwise usable projected summaries.

**Suggested handling:** Build projection memos from `storedMemorySources`, and add the `null` greeting memo only for a
valid `storedMemoryGreeting` citation.

### A failed contents refresh hides a stopped rebuild from the panel

When the contents refresh is not `ok`, `readContents` in `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte`
clears `contentsFacts`; the derived `rebuild` and panel `readOnly` then clear after the task fence settles. The
persisted run still makes `fenced` in `server/src/app.ts` refuse mutations, so the panel loses Resume and Abandon and
offers writes the server rejects. Read on 2026-11-27 by two readers, not run.

**Why it matters:** A transient read failure hides the controls needed to resume or abandon the run and presents refused
writes as available.

**Suggested handling:** Retain the last accepted same-chat run on read failure and show the read error or retry
separately. Release the cached run fence only after an accepted read reports no run.

### Rebuild validation refusals omit the valid fresh mode

For `memoryRebuild`, `parseCommand` in `server/src/routes/generations.ts` accepts `fresh` from
`STRUCTURED_MEMORY_REBUILD_MODES`, but an invalid turn count returns the static `invalidShape` text that omits it. The
cost route in `server/src/routes/structuredMemory.ts` also accepts `fresh` through `isCostMode`, while its invalid-turn
response omits `fresh`. Read on 2026-11-27 by two readers, not run.

**Why it matters:** A caller can be directed away from Start over while correcting a request whose mode is already
valid.

**Suggested handling:** Build the listed modes from the shared constant, or name the invalid argument separately.

### Start over fails when a saved scene is present

`registerStructuredMemoryRoutes` in `server/src/routes/structuredMemory.ts` puts every live and trashed page ID into
`/clear`'s `remove.pages`. `createRecordSet` in `server/src/data/memoryStore.ts` validates the change through
`assertOneScene`, which refuses removal of an existing scene without a replacement, and `storeErrorResponse`
returns 400. The route therefore leaves pages, events, threads, and chapters intact when a zero-call start-over meets a
saved scene. Read on 2026-11-27 by two readers, not run.

**Why it matters:** A user with no recordable transcript turns cannot clear memory while a saved scene remains. The 400
response leaves the existing records and chapters in place.

**Suggested handling:** Allow the explicit whole-memory clear to remove the scene while keeping the one-scene rule for
ordinary writes and page tools.

### A stopped rebuild leaves composer reminder actions enabled

`MemoryThreadReminder` reads the standing thread records and sets `controlsOff` from the client-side `memoryTaskFenced`
and other local states; it has no durable rebuild status. Once that task fence is settled, Done, Cancel, and On hold
remain enabled, while `app.ts` keeps the chat fenced for any non-null rebuild status and the `/edits` route returns 409
`fenced`. Read on 2026-11-27 by two readers, not run.

**Why it matters:** Users can press reminder actions that cannot succeed while a stopped rebuild still holds the chat.

**Suggested handling:** Expose the durable rebuild fence to the popover and disable its write actions while the run
remains. Keep thread reading and memory-panel navigation available.

### Readers fail on sparse or malformed fields of an admitted native memory row

`checkMemoryRow` in `server/src/data/memoryStore.ts` checks the JSON and columns of a native snapshot, checkpoint or
replacement row and keeps the event body as stored, so an event can lack `sources`, `summary` or `stateChanges`, or hold
`knowledge: [null]` or `keyLines: [null]`. Five readers assume the full shape. `knownFacts` in
`server/src/prompt/memory/structured/retrieve.ts` reads `item.fact`, and `eventVectorTexts` there and `eventBody` in
`card.ts` destructure each key line: a send or a preview of the chat throws while it assembles the prompt.
`firstSourceIndex` and `renderMemoryTimeline` in `src/ts/process/structuredMemory.svelte.ts` iterate `event.sources` and
split `event.summary`: the Markdown package export fails. `remappedEvent` in
`server/src/prompt/memory/structured/pages.ts` maps `stateChanges`: a merge of any two pages of the chat fails. Read on
2026-11-27 by two readers each, not run.

**Why it matters:** one such row blocks sends, the package export, or every page merge for the whole chat, while the
readers of `sources` already skip a malformed element.

**Suggested handling:** make each reader tolerate an absent list and a non-object member, as `storedMemorySources` does
for sources. Leave admission as it is: the owner decided on 2026-11-27 that a native row with such a field is admitted,
because one refused row refuses the whole snapshot or checkpoint.

### Compaction gives a non-character page's `knowledge` or `relationships` section the character slot's rules

`compactRules` in `server/src/prompt/memory/structured/prompts.ts` picks the knowledge and relationships rules by heading
alone, and `batchCompactSlots` does the same from its set of headings. A location, item, faction or concept page can hold
a free section of that name, and when it passes its type's budget the call tells the model to keep one line per other
character, or only facts a character will act on. `memorySectionBudget` already checks the page type. Read and probed on
2026-11-30 (the patch is admitted), not seen in a real chat.

**Why it matters:** such a section can lose true facts to rules meant for a character slot.

**Suggested handling:** pass the page type and use the slot rules for a character page only, in both frames.

### An upsert keeps the tail lines of a multi-line `(was: ...)` record as current text

`withoutWasLines` in `server/src/prompt/memory/structured/patches.ts` drops only the line that begins `(was:`, while
`upsertOver` writes `(was: ${was})` with newlines as answered, and a model often answers the whole old list as `was`. An
upsert body that repeats such a record keeps its tail lines as current facts. The delta path strips the whole record
(`currentSectionLines`). Read on 2026-11-30, not reproduced with a model.

**Why it matters:** a superseded fact can come back as a current one.

**Suggested handling:** use `currentSectionLines` in `withoutWasLines`, or collapse newlines in the value `upsertOver`
writes.

### The health count of pending re-records throws on event text SQLite's JSON rejects

`countPendingRepairs` in `server/src/data/memoryStore.ts` calls `json_extract(data, '$.rerecord')` without the
`json_valid` guard the pending-patch mark uses. A native snapshot or checkpoint keeps the original text, and one with a
duplicate key whose first value nests past SQLite's 1,000 levels passes admission, so the contents and health routes fail
for that chat. Reproduced by a probe on 2026-11-30.

**Why it matters:** one crafted row takes down its chat's memory panel and badge. Only a hand-crafted file reaches it.

**Suggested handling:** use the same `CASE WHEN json_valid` guard.

### The quote tags' inlay regex is quadratic on repeated unclosed inlay openers

`INLAY_TOKEN_REGEX` in `server/src/prompt/memory/structured/quoteTags.ts`, a copy of `inlayTokenRegex` in
`src/ts/util/inlayTokens.ts`, uses `(.+?)}}`. A one-line message of N repeated `{{inlay::` with no `}}` costs O(N²):
measured on 2026-11-30 at 47, 189 and 757 ms for 4,000, 8,000 and 16,000 repetitions, on the server's thread for each
window and context message.

**Why it matters:** an imported chat can hold such text, though it is unlikely and under a second at 160 KB.

**Suggested handling:** stop once an opener finds no `}}` in its line.

### A page-update flush or a chapter command can end with 409 after its write

`runMemoryFlush` in `server/src/prompt/memory/structured/flushJob.ts` runs `guard()` after `flushPendingPatches`, whose
committed write is followed by warming; `runMemoryChapters` in `chapters.ts` has the same last `guard()`. A change of the
chat between the commit and that check ends the job with 409 `The chat changed while ...`, though the pages were written.
Read on 2026-11-30, not run.

**Why it matters:** the person is told the action failed and loses its result. The records are correct, and a repeated
press applies to nothing that is left.

**Suggested handling:** answer `done` with the result once the write has committed, and refuse only before it.

### A memory press that followed another job says to wait for it after it ended

`runServerJob` in `src/ts/process/serverCommands.ts` waits for the followed job to end before it answers `followed`. Every
press in `src/lib/Others/StructuredMemory/memoryRecordPress.ts` then shows `structuredMemory.receipt.busy` (“Try again
when the running job ends.”), when that job is over. Read on 2026-11-30.

**Why it matters:** the text is false when shown. The press did not run and can be repeated at once.

**Suggested handling:** reword the shared string in `en.ts` and `ko.ts`.

## Sync and recovery

### Apply is enabled for a chat in Trash

`recoveryDraftDetails` (`src/ts/storage/journalRecovery.ts`) enables a chat draft when its source remains a member and
is idle; it does not check `chatEntry(...).trashedAt`. `applyRecoveryDraft` pins and loads that member, then
`assertCurrentChatForApply` rechecks owner, membership, epoch, save admission, generation, and freshness without
checking whether the chat is active. It can queue `setMessageText`, which the server refuses with `chatTrashed`, leaving
the source draft in place. Read on 2026-11-27 by two readers, not run.

**Why it matters:** Apply appears available for an edit the server will reject, so the user gets a failed save and must
restore the chat before trying again.

**Suggested handling:** Check that the source chat is active before fresh Apply writes and recheck after the pinned
read. Explain that the chat must be restored, keep Export and Discard available, and preserve the flush-only path for a
previous Apply destination.

## Tests and tooling

### A send probe can populate the live model cache

`util/sendProbe.mjs` symlinks the source save's `models` directory into its temporary save. When
`server/src/prompt/embeddings.ts` calls `runEmbedding`, `server/src/app.ts` gives `createTransformers` a cache path
under that symlink, and `transformersWorker.ts` sets it as Transformers.js `env.cacheDir`. The forked worker has its own
`fetch`, so the probe's `globalThis.fetch` patch and `--network none` restriction do not apply; a cold local model
download writes through `FileCache.put` into the source save. Read on 2026-11-27 by two readers, not run.

**Why it matters:** Probe users can have model files added to the source save and unexpected external traffic while
expecting the save to stay untouched.

**Suggested handling:** Give the worker a separate writable cache, seeded from the source cache if needed, and enforce
the selected network mode inside the child process.

### The contract CLI accepts TypeScript files with parse diagnostics

`scriptContracts` in `util/docsContracts.mjs` calls `ts.createSourceFile` but never reads its `parseDiagnostics`;
`fileContracts` returns that recovered tree directly for `.ts` and `.js` files. The CLI catches thrown errors only, so
malformed TypeScript such as `export const answer = ;` can still produce a contract report and exit 0, although the
command header promises exit 1 when a file does not parse. Read on 2026-11-27 by two readers, not run.

**Why it matters:** An editor using the CLI to locate exports can mistake a report from malformed source for a reliable
contract.

**Suggested handling:** Check parser diagnostics for JavaScript and TypeScript before formatting a report, using the
same per-file error and exit behavior as the Svelte parse path.

### The agent wrapper cannot select nested Playwright specs

`loadSpecs` in `util/agentE2e.mjs` reads only immediate entries from `e2e/`, while `playwright.config.ts` matches
`**/*.spec.ts` recursively and `util/testInventory.mjs` accepts any matching file under `testDir`. `e2eSpecArgs` in
`util/agentTest.mjs` derives both its named-spec allowlist and automatic selection from `loadSpecs`, so a nested spec
accepted by Playwright and the inventory is omitted, rejected by name with exit 2, and missed during automatic
selection. Current checked-in specs are all top-level. Read on 2026-11-27 by two readers, not run.

**Why it matters:** A nested spec can be runnable by Playwright yet disappear from change-based agent verification, and
naming it cannot recover that coverage.

**Suggested handling:** Make wrapper discovery recursive to match Playwright, or consistently constrain runner
configuration and inventory to top-level specs.

### The default chat screen's screenshot test failed once in a whole-suite run

`DefaultChatScreen.screenshot.test.ts` failed in one `pnpm --silent test:agent --all` run on 2026-11-29 (at
`2663e8f8e`, the chat history's export and import work, which does not touch the chat screen) and passed when run
alone. It failed again in a `--whole` run on 2026-11-30 (at `fa88ae5e7`; "captures only the selected rows in a bounded
capture window", `expected false to be true`) and passed when run alone. It was not reproduced.

**Why it matters:** a whole-suite run that fails on an unrelated test sends a session looking for a cause in its own
change.

**Suggested handling:** run the file repeatedly under whole-suite load to see whether it times out or races, then widen
its wait or isolate it.

### `check:tests` does not see a test file outside its root directories

`findTestFiles` in `util/testInventory.mjs` walks `TEST_ROOTS` (`src`, `server`, `shared`, `util`, `e2e`) and the
repository root's own files, while Vitest collects by pattern in any directory its config does not exclude. A test file
in a new top-level directory would run in the gate but get no runner, slow-tag, or line-budget check. Read on
2026-11-30; no such file exists today.

**Why it matters:** A new test directory would be outside the size budget without any sign.

**Suggested handling:** Compare the files Vitest collects with `findTestFiles` and fail on the difference.

### The Structured Memory Reset test depends on an earlier test in its file

`src/lib/Others/StructuredMemory/StructuredMemoryPanel.records.test.ts` ("shows Reset only on the server's offer...")
fails at `hasChatWork()` (line 412, `true`) when the adoption tests run before it but the test "rereads contents and the
active tab when the open chat is installed..." does not; it passes alone and in the whole file. Reproduced on 2026-11-30
with `pnpm --silent test:agent <that file> -t "adoption|shows Reset only"`, and the same failure was seen on the file
before it was split. Chat work and seeded revisions in `chatStore.svelte` outlive a test, and the panel `afterEach` resets
no chat-store state; the exact state was not traced.

**Why it matters:** A filtered run, a move, or a reorder of these tests fails for an unrelated reason.

**Suggested handling:** Reset or drain the chat-store work in the panel `afterEach`, or in the Reset test itself.

### A wiring test's header says the memory task routes are closed in production

The header comment of `server/src/tests/memoryTasks.wiring.test.ts` (lines 47 to 48) says the start and cancel routes are
"open through `memoryTaskOptions`, closed in production". The test at line 857 ("production opens both routes on the
runner's own service...") asserts the opposite. Read on 2026-11-30.

**Why it matters:** The comment misleads a reader who looks for how the routes are gated.

**Suggested handling:** Say that the routes are open with the runner's own service and closed with it disabled.

## Translation and media

### A JSON media-type parameter makes a usable Hugging Face estimate look unusable

`sayTTS` retries a Hugging Face 503 only when `response.headers["content-type"]` equals exactly `"application/json"`.
Both `fetchWithPlainFetch` and the `/proxy2` raw-response bridge return the header value as received, and
`server/src/routes/proxy.ts` preserves upstream headers for this JSON error response. Thus
`application/json; charset=utf-8` skips `estimated_time`, shows the response body through `alertError`, and ends speech
without waiting or retrying. `ttsPlayback.test.ts` creates only the bare JSON media type for estimate cases. Read on
2026-11-27 by two readers, not run.

**Why it matters:** A valid loading estimate no longer produces the intended cancellable wait and retry when a charset
parameter is present.

**Suggested handling:** Compare the normalized media type without its parameters, preserving the existing estimate
bounds and cancellation checks.

### Cached-only automatic display can request a provider after its cache entry disappears

On the raw-before-formatting LLM path, `markParsing` in `src/lib/ChatScreens/ChatBody.svelte` checks
`autoTranslateCachedOnly` and probes again after the automatic flip, then sets `translated` and calls `translate(data)`
after a 100 ms wait. If another tab clears `LLMCacheStorage` after that probe, the earlier decision survives and the
call carries no cache-only flag. Outside the local-send guard, `translateHTML` in `src/ts/translator/translator.ts`
reaches `translateRenderedLLM`; `translateLLM` misses the cache again and calls `requestChatData`. Read on 2026-11-27 by
two readers, not run.

**Why it matters:** A user who selects cached-only automatic display can have message text sent to the LLM provider
after another tab clears the browser cache.

**Suggested handling:** Carry the cached-only requirement into the delayed translation call and return the original text
if its final lookup misses. Keep cache misses available to explicit translation requests.

## UI

### A retained memo panel can take Escape in Remote Host Mode

When `hostMode` changes from another same-origin tab, `App.svelte` sets `locked` while keeping loaded overlays mounted
under `inert`. `MemoPanel` registers `closeOnEscape` on window capture and checks alerts, terminal notices, binding
layers, and IME, but not `hostMode`; a dirty draft therefore opens its discard confirmation. The alert renders above
`RemoteHostScreen`, and confirming it can discard the memo from the inert panel. Read on 2026-11-27 by two readers, not
run.

**Why it matters:** A page reserved for host work can still show an ordinary panel prompt and discard that panel's
unsaved memo.

**Suggested handling:** Make retained panel capture handlers yield while host mode locks the app, and check the
dirty-memo case after a same-origin preference change.

### A branch can take selected memo text from its source chat

`createMessageSelectionTracker` in `src/lib/ChatScreens/messageSelection.ts` stores only a message ID, text, and time; a
collapsed selection leaves the record intact, and `take` matches only the ID. `Chat.svelte` gives rows that ID, retains
valid message IDs when creating a branch, and calls `takeMessageSelection(target.id)` after checking that the target
chat is currently selected. `openMemoPanelWithSource` and `MemoPanel.startEdit` then seed the selected chat's draft with
the text. A branch and its source therefore share the selection identity even when their row text differs. Read on
2026-11-27 by two readers, not run.

**Why it matters:** A memo in the branch can attach an unrelated quotation from the source chat to the branch's message.

**Suggested handling:** Include the owning chat ref in selection identity and require it at consumption, while retaining
collapsed-selection behavior within the same chat.

### A failed Iris request leaves a saved turn that blocks input when reopened

`submitUserInput` in `src/lib/Others/IrisModal.svelte` calls `pushDialogue` before `requestLLM`, and `pushDialogue`
saves the whole dialogue in `settings.ui.irisDialogue`. On a non-success reply, `requestLLM` alerts and pops only the
mounted `dialogue` copy without saving the rollback. Closing and reopening remounts `IrisModal`; `onMount` reloads the
saved user line and types it, after which `waitingForReply` disables input and Send because the final speaker is `You`.
Read on 2026-11-27 by two readers, not run.

**Why it matters:** A provider refusal can leave the user unable to send in reopened Iris, while the unfinished prompt
remains in the saved UI record.

**Suggested handling:** Track the in-flight request separately from the last saved speaker, and persist or otherwise
reconcile the failed-turn rollback.

### Removing an alternate greeting leaves other chats with stale greeting indexes

`CharConfig.svelte` calls `setCurrentChatMeta({ fmIndex: -1 })` before removing an alternate, so it resets the selected
chat; `setCurrentChatMeta` writes only through `currentChatRef()`. Other chats of that character retain the removed
index. For one of those chats, `getChatBranches` passes an undefined greeting to `simpleHasher` and fails, and HTML
`exportChat` passes it through `parseMarkdownSafe` to `renderMarkdown`, which dereferences it. `getFirstMessage` returns
null, so the HypaV3 footer previews the first stored message. The transcript and prompt use `greetingText`'s
main-greeting fallback. Read on 2026-11-27 by two readers, not run.

**Why it matters:** Users with multiple chats for one character can lose branch browsing and HTML export for a chat
whose greeting was removed, while its memory preview summarizes the wrong first message.

**Suggested handling:** Route the branch, export, and HypaV3 greeting reads through `shared/greetings.ts`
`greetingText`, preserving the modal's unloaded-chat return.

### The render measurement script stops at screenshot selection mode

`measureRenderWork.mjs` clicks the Screenshot menu item and waits for an export alert. `DefaultChatScreen.svelte`
handles that item with `startScreenshotSelection`; the separate Capture all button calls `captureScreenshot`. The screen
tests confirm that opening selection does not compose and that Capture all starts the capture. With no second click, the
script receives no success/error alert, records `outcome: "timeout"`, and collects no download. Read on 2026-11-27 by
two readers, not run.

**Why it matters:** The render measurement recipe returns no export or capture peak measurement, even though it
completes with a timeout record.

**Suggested handling:** Have the scenario open selection mode and then press Capture all through
`data-screenshot-selection-bar`. Start export timing and reset the memory peak for the capture action.
