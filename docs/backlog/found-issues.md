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
- Wide review of 2026-12-01: [report](../reports/audits/codebase/wide-review-2026-12-01.md).

## Contents

- [Backups](#backups): 2
- [Models and tools](#models-and-tools): 3
- [Rendering](#rendering): 2
- [Server](#server): 2
- [Structured Memory](#structured-memory): 3
- [Tests and tooling](#tests-and-tooling): 2
- [UI](#ui): 1

## Backups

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

### Single-character "Format Group in Single" still relies on hidden group role and template fields

`PromptSettings.svelte` (line 327) keeps the `promptSettings.sendName` ("Format Group in Single") checkbox after the
group-chat retirement removed `groupTemplate` and `groupOtherBotRole` from the preset editor. In
`server/src/prompt/assemble.ts` (lines 1889–1905), enabling `sendName` with a prompt template enters the group branch,
wrapping history messages with `groupTemplate` and reassigning every assistant message role to `groupOtherBotRole`
(whose preset default is `"user"` in `shared/presets.ts:183`). Found 2026-12-01 by the wide review (Track 4, P2).

**Why it matters:** A person enabling the visible checkbox in a single-character chat gets assistant history rewritten
to `user` without any UI control to inspect or change the role or template; meanwhile existing imported RisuAI presets
can deliberately rely on `sendName` + `groupTemplate`/`groupOtherBotRole` formatting.

**Suggested handling:** Owner decision — decide whether to retire/hide `sendName` for single-character presets, keep it
for imported presets only, or expose dedicated single-character speaker-prefix controls without changing existing
imported presets' emitted roles.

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

## Server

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

### Reading one large saved chat-history capture composes the entire payload synchronously without a byte budget

`POST /api/chat-history/read` (`server/src/routes/chatHistory.ts:389`) calls `history.read(body.id)`
(`server/src/data/chatHistoryStore.ts:1157`), which reads, hashes, and parses all pages of a capture synchronously and
serializes the full transcript and structured-memory rows in one JSON response. Found 2026-12-01 by the wide review
(Track 1, P2; source-traced against the 131.5 MB memory measurement fixture, latency/peak RSS not measured).

**Why it matters:** Opening a very large capture can hold the serving thread and allocate multiple copies of the capture
at once. Rejecting oversized captures with a hard `413` without a paginated read endpoint would lock users out of
inspecting or recovering their own saved large captures.

**Suggested handling:** Add a paginated or streamed capture-read protocol (or bounded preview + streaming recovery) so
large captures remain inspectable and recoverable without unbounded single-turn memory use.

## Structured Memory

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

## Tests and tooling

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

## UI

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
