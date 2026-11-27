# Issues Found During Work

Bugs, latent defects, stale docs and comments, test gaps, and test flakes that agent sessions noticed while working on
something else. Each one was outside the scope of the change that found it, so it was recorded instead of fixed.
Sessions (worktree slice sessions included) first save a finding to the agents' project memory, which every worktree
shares; it is moved here from a checkout with nothing in flight (the plan-runner skill does this when a run finishes).
Findings of a review or an audit are filed here the same way.

These are notes, not verified reports: this file is the inbox, and [known issues](known-issues.md) and the focused
guides' Known Hazards are where verified entries live. An entry is a `###` heading under its area section, a paragraph
saying what and where (`file:line`) and how far it was checked (read, reproduced, run in the app), then a
**Why it matters:** line and a **Suggested handling:** line; the Contents list counts each area's entries. Line
numbers and identifiers were right when each entry was written; some entries may already be fixed by later work.
Re-check the code before acting on one (STRUCTURE.md protocol step 5), and delete the entry in the same commit that
fixes it or shows it is gone. An entry that is re-checked and has an owning guide under `docs/structure/` moves to
that guide's section of [known issues](known-issues.md) (or to the guide's Known Hazards `Limitations`, once the owner
accepts it; STRUCTURE.md Doc Maintenance) and leaves this file.

This file holds open entries only, written in the present tense: what the code does now and what is wrong with it. Do
not add history here. Which batch moved in when, who fixed what and how, and why an entry was closed belong in the
commit message of the commit that moves, fixes, or closes it (`git log -- docs/backlog/found-issues.md`), and a
review's method and counts belong in its report. When a fix closes part of an entry, rewrite the entry to what is
left; do not narrate the fixed part.

Words the entries use:

- "Latent": no current caller reaches the bad path. "Accepted": the owner chose to keep the behavior.
- A **Decision:** line is the owner's and stands until the owner changes it.

Sources the entries name (drop a line when no entry names it any more):

- Wide review of 2026-11-14: [report](../reports/audits/codebase/wide-review-2026-11-14.md).

## Contents

- [App startup](#app-startup): 1
- [Backup sync](#backup-sync): 1
- [Chat screen](#chat-screen): 2
- [Chat store](#chat-store): 2
- [Docs](#docs): 4
- [Plugins](#plugins): 1
- [Rendering](#rendering): 1
- [Server generation](#server-generation): 1
- [Structured Memory](#structured-memory): 4
- [Tests](#tests): 5

## App startup

### The window error handler throws on an error event without an error

Seen on 2026-11-22 in a headed-Chrome probe and read again at `7cb004284`. `updateErrorHandling`
(`src/ts/bootstrap.ts:445`) reads `event.error.target`. Chrome dispatches the "ResizeObserver loop completed with
undelivered notifications" error with `error` set to null, and a cross-origin script error has no error object either,
so the handler throws its own `TypeError` for each such event. The probe that showed it (21 secondary errors in one
batch) ran a prototype that caused ResizeObserver loops; no current code path was shown to cause one.

**Why it matters:** low. Each such event adds a second page error to the console, and the alert the handler meant to
decide on never runs.

**Suggested handling:** read `event.error?.target`, and decide whether an error event without an error should alert
at all.

## Backup sync

### An upstream backup commit whose 200 body is unreadable is treated as failed

Read only (2026-11-24, from the Bounded Client Waits audit's B08, not reproduced). `commitUpstreamImport`
(`src/ts/drive/upstreamBackupClient.ts:128`) reads the commit answer with `res.json()` inside a `catch {}`, so a 200
whose body is cut off becomes an empty answer, which the caller turns into a `ServerImportAnswerError`.
`commitAnswerLost` (`:183`) treats only a `TypeError` and a gateway status as a lost answer, so that error takes the
failure path, which unregisters the restore-selection hook (`:247`) although the server answers 200 only after it has
replaced the database.

**Why it matters:** after a restore that did land, the tab may not keep the restored prompt preset, model preset and
persona selection, and the user is told the restore failed.

**Suggested handling:** reproduce with a held or cut 200 body; then treat a 200 whose body cannot be read as a lost
answer (keep the hook and ask the user to reload), as the gateway case does.

## Chat screen

### Saving through the automatic popup editor can move the view by the row's height change

Measured on 2026-11-22 at `efba3bf17` in headed Chrome (2 of 2 runs), read again at `7cb004284`. With the automatic
popup editor on (the default), `startOriginalEdit` (`src/lib/ChatScreens/Chat.svelte:835`) calls
`onOpenInlineEditor` only when the popup is off, so `Chats.svelte` records no `editorPlace` for the row
(`openInlineEditor`, `src/lib/ChatScreens/Chats.svelte:813`) and `closeInlineEditor` (`:833`) has nothing to restore.
While the popup is open the row takes its shorter editor layout; when the view's top is inside the row, the browser's
scroll anchoring picks a node of an earlier row, and on save the reader stays at that node. In the run, a 1,457 px row
became 439 px and the reader ended 1,018 px higher. With the view's top near the row's start the save returns to the
pre-edit place.

**Why it matters:** after editing a long message in the popup, the reader lands on an earlier message and has to
scroll back.

**Suggested handling:** record the editor place on the popup path too (without the inline reveal), so the close
restores it.

### Escape on the bookmark list also closes a wide-screen OOC panel

Read on 2026-11-27 at `6115f4600`, with a happy-dom propagation probe; not run in a browser. `BookmarkList.svelte`
(`closeOnEscape`, `src/lib/Others/BookmarkList.svelte:71`, bound at `:138`) and `OocPanel.svelte` (`closeOnEscape`,
`src/lib/Others/OocPanel.svelte:151`, bound at `:182`) are both `document` capture listeners. The bookmark list's
`stopPropagation()` does not stop another listener on the same node, and the OOC panel yields only to the message
search panel and to dialogs (`:153`), not to `bookmarkListOpen`. On a wide screen the OOC panel stays open beside the
transcript, so opening the bookmark list from the chat list toolbar and pressing Escape closes both, against the
Escape order in `docs/structure/app-shell.md`. The memo panel avoids this by listening on `window` in the capture
phase.

**Why it matters:** the OOC panel closes without the person asking for it.

**Suggested handling:** make the OOC panel yield while `bookmarkListOpen` is true, or move the bookmark list's handler
to a `window` capture listener as `MemoPanel.svelte` does.

## Chat store

### A chat whose stored `memos` is malformed refuses every later metadata write

Read on 2026-11-27 at `6115f4600`, not reproduced. `normalizeChatMeta` (`server/src/data/chats.ts:70`) validates a
present `memos` with `chatMemosError` on every whole-chat write and after every `meta` op is applied. A chat whose
stored metadata already holds a field named `memos` in another shape (written by a plugin before the validator
existed) then has every metadata write refused: retry fails the same way, and discard reloads the same stored value.
Only an explicit unset of `memos` clears it, and no UI offers one. No code in the repository, vendored upstream
included, wrote a `memos` field before the validator, so it takes a plugin that invented one.

**Why it matters:** low likelihood, but the chat then sits behind the refusal banner with no way out from the UI.

**Suggested handling:** drop a malformed stored `memos` when the server reads the chat, or let the refusal banner
unset it.

### Ordering a save cycle's chat creates scans the member list per comparison

Measured on 2026-11-25 by a CPU profile under Vitest (happy-dom), not in a browser; read again at `9b8254403`.
`takeChatWork` (`src/ts/storage/chatStore.svelte.ts:5975`, called from `collectOperations` in every save cycle of
`resourceSync.svelte.ts`) sorts the queued creates with a comparator that calls `memberIndex` (`:5958`) twice per
comparison, and each call is an `indexOf` over the character's member list through Svelte proxies. In the
`hostApiChats.test.ts` case "getChats builds only the requested page entries with cold chats", a 1,000-chat character
with its chats queued spent 1.8 s of self time in `memberIndex` and about 2.7 s in the proxy getters under it across
the roughly six cycles of one flush wait, about 0.7 s per cycle; with 300 chats the whole case takes 0.5 s.

**Why it matters:** a save cycle blocks the main thread; a character with many queued chats pays this on every cycle
with chat work, and a failing save repeats it on each retry.

**Suggested handling:** build an id-to-index map once per character before the sort instead of calling `memberIndex`
in the comparator; measure in the app with a large character before and after.

## Docs

### The server resources guide is near its size limit

Measured on 2026-11-27 at `6115f4600`: `docs/structure/server-resources.md` is 39,304 bytes (target 36,000, limit
40,000), and `pnpm check:docs` reports it `near`. The Chat Trash sections (`### Chat Trash`, `### Chat Trash
retention`, the column bullet under `### Store tables`, the snapshot layout paragraph under `### Install`, and a
Limitation) and the chat memo validator took it there from 35,539.

**Why it matters:** with 696 bytes left, the next server-side change that adds to this guide has to split it first.

**Suggested handling:** trim or split it in its own commit. Candidates: the long `### Limitations` (about 5.3 KB) and the
route lists under `## Files`.

### The plugin sandbox guide is near its size limit

Measured on 2026-11-27 at `6115f4600`: `docs/structure/plugin-sandbox.md` is 37,117 bytes (target 36,000, limit
40,000), and `pnpm check:docs` reports it `near`. The chat instance pointers (Files, State, the idle predicate and a
Limitations link) and the read-only chat memos took it there from 35,938; the chat instance facts themselves live in
`docs/structure/plugin-chat-instances.md`.

**Why it matters:** the next plugin fact added to this guide moves it toward the hard limit, which then forces a split
commit first.

**Suggested handling:** trim or split it in its own commit. Candidates: the long Limitations and Gotchas lists, or the
host API and database setter facts.

### The UI and theming guide is 11 bytes under its hard limit

Measured on 2026-11-27 at `6115f4600`: `docs/structure/ui-theming.md` is 39,989 bytes (target 36,000, limit 40,000).
It was 39,633 before the chat memo panel, its message button and the selection tracker were added; the panel's other
facts went to the app shell and chat store guides for lack of room.

**Why it matters:** any further UI fact fails `pnpm check:docs`, and `docs/structure/README.md` (Size limits) asks
for the split to land first in its own commit.

**Suggested handling:** trim or split it toward the 36,000-byte target in its own commit.

### The plugin sandbox guide says a chat a plugin leaves out is deleted

Read on 2026-11-27 at `6115f4600`. `docs/structure/plugin-sandbox.md:430` (Gotchas, "Plugins hand back whole
objects") says "a chat left out is deleted, never the last one". The code keeps it: the JSDoc of
`applyPluginCharacter` (`src/ts/plugins/apiV3/v3.svelte.ts:2280`) says omitted chats are kept, and `risuai.d.ts`
tells plugin authors "Omitted chats keep their slots. Plugins cannot delete chats."

**Why it matters:** an agent reading the guide expects a plugin's omission to delete a chat, on a data-safety
contract.

**Suggested handling:** confirm in `reconcileCharacterChats` (`src/ts/storage/chatStore.svelte.ts`) that omitted chats
are kept, then fix the guide sentence.

## Plugins

### `parseRisuChat` loads its chat without pinning it

Read on 2026-11-25 at `fbb5bf473`, not reproduced. The plugin API's `parseRisuChat` (`makeRisuaiAPIV3` in
`src/ts/plugins/apiV3/v3.svelte.ts:3505`) checks the chat, awaits `ensureChatLoaded(ref)`, then reads it through
`contextTarget` and `pluginCharacter`, and never calls `pinChat` around the load, against STRUCTURE.md D1 (pin before
loading and hold the pin). `getCurrentLorebookEntries` in the same file does pin. Whether an eviction can land between
the load and the synchronous read is not checked.

**Why it matters:** a plugin chat instance targets a chat the tab usually does not show, so an unpinned load of an
off-screen chat is now the common path for an opted-in plugin.

**Suggested handling:** reproduce with an eviction during the load, then pin the chat for the call as
`getCurrentLorebookEntries` does.

## Rendering

### An `@import` in card or message CSS is installed without scoping

`scopeCss` rewrites the rules of its own tree and blanks an `import` rule only when its target starts with `data:`
(`src/ts/parser/parser.svelte.ts`, the `rule.type === "import"` branch). The CSS parser keeps the quotes or the
`url(...)` wrapper, so `@import "data:text/css,…"` and `@import url(https://…)` pass the check, and `restoreStyles`
installs them through both trim functions; the imported sheet is never parsed or scoped. Found 2026-11-14 by the wide
review (cut I6, P1) and confirmed by a second reader: a greeting with `<style>@import
"data:text/css,.outside%7Bcolor%3Ared%7D";</style>` kept the import in the returned stylesheet, where every other rule
is rewritten under `.chattext`.

**Why it matters:** a card, a model reply, a module's display content, or a hub page's extra HTML can style the whole
app, not only its own message, and an `https:` import makes a request to a host of the author's choice when the chat
opens. No plugin and no low-level grant is needed.

**Suggested handling:** the owner's decision, since it costs compatibility: dropping every import closes it and also
stops cards that load web fonts this way; allowing only known font hosts (whose sheets hold `@font-face` rules) keeps
most of those; loading and scoping the imported sheet is a larger change.

**Decision:** owner, 2026-11-15: left as it is; the owner will deal with it separately. Do not fix it in passing.

## Server generation

### A streaming Continue of a message with no generation info stores no context report

Read on 2026-11-25 by an audit and again at `9b8254403`, not reproduced. `writeReplyGenerationInfo`
(`server/src/prompt/runner.ts:2310`) writes the final generation info only when the stored reply already has
`generationInfo` (`reply?.generationInfo && generationInfo && ...`). A streaming Continue whose target is a typed input
message or an imported reply has none, so the report the send assembled is not stored; the audit says the buffered
path does supply it. The client keeps reading the previous reply's report.

**Why it matters:** the context meter, the "used in the last send" badges, and the memory thread reminder chip's list
stay as of the earlier reply.

**Suggested handling:** reproduce with a streaming Continue on a message without generation info and check the stored
`generationInfo.context`; if confirmed, attach the report through the generation-owned write and test the kept message
id and its stored `context`.

## Structured Memory

### A stored event whose sources hold a null element makes a send throw

Reproduced on 2026-11-25 with an in-memory store, not by a repository test; read again at `48ec40e7b`.
`memoryEventHasReadableFields` (`shared/structuredMemory.ts:1893`) only checks that `sources` is an array, so an event
with `sources: [null, { messageId: "m" }]` reaches `selectMemory`. `prepareRetrieval` destructures each element
(`server/src/prompt/memory/structured/retrieve.ts:1020`) before it checks `retracted`, and `coveredMessages` in
`shared/structuredMemory.ts` does the same for active events, so the send throws. `recordedMessages` and
`quietThreads` already read sources through `storedMemorySources` and tolerate it. The malformed-event test in
`retrieve.test.ts` varies only the whole `sources` field.

**Why it matters:** one malformed stored row breaks every send of its chat. It needs a malformed stored body (an old
restore or a hand edit), so it is likely rare.

**Suggested handling:** check whether restore or import can admit such an element, then normalize sources with
`storedMemorySources` in the read guard or at both readers.

### The quiet-thread read on chat open skips a playground chat

Traced on 2026-11-26 by a challenger, not reproduced. The effect in `watchChatVisibility`
(`src/ts/process/chatStatus.svelte.ts:631`) starts `readMemoryQuietThreads` only while `selection.chatOpen` is true,
and the playground transcript can be shown with `chatOpen` false (`DefaultChatScreen.svelte` ~253,
`router.svelte.ts` ~291). There the standing list stays the report's list until the chip's popover runs its own read,
so the chip can count a thread already answered on another device.

**Why it matters:** low. A stale count on the chip beside the meter, and only when Structured Memory is used in the
playground.

**Suggested handling:** key the open read on the displayed chat rather than on `selection.chatOpen`.

### The reminder popover keeps "Ask for suggestions" on while the chat is busy

Read on 2026-11-26 by a challenger with a probe, not fixed. In `src/lib/ChatScreens/MemoryThreadReminder.svelte`,
`suggestionsOff` (`:98`) is true only while loading, after a failed read, or with no row left. During a local send, a
running job, a memory-task fence, or an outstanding popover edit, the row buttons are off but this one stays on. The
press opens the panel at `{ tab: "threads", view: "quiet", review: true }`, and the Threads tab, finding the panel
read-only, can only consume the target with a busy notice.

**Why it matters:** the press looks as if it did nothing useful.

**Suggested handling:** turn the button off under the popover's `controlsOff` conditions as well.

### The `GenerationCommand` comment says group chats run the memory commands

Read on 2026-11-26, not fixed. The doc comment above `GenerationCommand` (`shared/jobs.ts:124`) ends with "The memory
commands are the only ones a group chat runs." STRUCTURE.md D6 archives group chats, and job admission refuses
generation and manual memory starts for them with `groupArchived` (`server/src/tests/generations.test.ts` lists the
memory commands it refuses).

**Why it matters:** a stale comment on a shared contract type invites group branches in memory commands.

**Suggested handling:** drop or correct the sentence.

## Tests

### The server transform e2e spec's locked-row case fails

Run on 2026-11-27 at `9057d7154` (a clean worktree) and on two branches built from it. `e2e/serverTransform.spec.ts:376`
("a locked message that is not the last row renders raw while locked and transformed once when the lock ends") fails
at its assertion on line 402: `row(page, "m-u2")` never contains "Hello u2" within 10 s and shows only " User ". Any
change to `shared/sections.ts` selects this spec under `test:agent --e2e --e2e-since`, so every such change reports a
red e2e run.

**Why it matters:** a standing red spec hides a real failure in the same selection.

**Suggested handling:** check whether a message row renders its text while another message is locked, or whether
the spec's expectation is stale.

### A screenshot test fails under whole-suite load

Seen on 2026-11-27 in two whole-suite runs, each while other test runs shared the machine:
`src/lib/ChatScreens/DefaultChatScreen.screenshot.test.ts:272` ("captures only the selected rows in a bounded capture
window, then restores the window") failed and passed when its file ran again alone; the wrapper logged it as flaky.
The cause is not looked at.

**Why it matters:** a load-sensitive test (V3) turns a whole-suite gate red at random.

**Suggested handling:** reproduce under load and look for a real-time wait or an unawaited render in the test.

### The side chat list's copy test saw two memory inheritance requests once

Seen on 2026-11-27 in one whole-suite run with other slices' runs on the machine:
`src/lib/SideBars/SideChatList.test.ts:719` ("choosing Copy keeps the chat's memos and requests memory inheritance from
its source") failed with two requests where it expects one, and passed when its file ran again alone.

**Why it matters:** a load-sensitive test (V3); a second inheritance request or a duplicate write can arrive before
the assertion.

**Suggested handling:** reproduce under load, or read the file's timers, before changing the test or the copy path.

### The chat lore overrides e2e spec's off-folder case timed out in a long run

Seen on 2026-11-27 at `6115f4600`: in a 14-spec `test:agent --e2e --e2e-since` run (11.6 minutes),
`e2e/chatLoreOverrides.spec.ts:232` ("an off folder drops its members from the prompt, entries added later included,
and on brings them back") hit its 240 s test timeout, and its `finally` cleanup at `:444` then failed on a closed page.
Run alone on the same tree right after, the spec passed both tests in 26 s. The cause is not looked at.

**Why it matters:** a run-wide e2e gate can turn red without a defect; the timed-out run also skips the spec's cleanup,
which later specs that share the store rely on.

**Suggested handling:** read the run's trace for the step that stalled, and check whether an earlier spec in the same
run leaves state that slows this one.

### The plugin chat getter tests reach the getters only through the failed-save fallback

Reproduced on 2026-11-25; read again at `9b8254403`. `src/ts/plugins/apiV3/hostApiChats.test.ts:34` mocks
`src/ts/storage/resourceClient` with `createResourceClientMock` but does not mock `serverAuth`, and in that file
`resourceSync.svelte.ts` holds the real client: the mock's `applyBatchText` has 0 calls while a flush fails with
`ResourceRequestError: indexedDB is not defined` from `resourceClient.ts` `send`, and adding a `serverAuth` mock makes
the sync module call the mock. So every save in the file fails as a network error, and the nine cases whose getter
waits on `flushResources` (`getChats` on cold chats, `getDatabase(["characters"])`, `getCharacterFromIndex` on an
unloaded character) pass through the `loaded()` fallback in the catch of `withDetachedDatabaseChats`
(`src/ts/plugins/apiV3/v3.svelte.ts:1798`), never through the detached read after a successful save. Not checked:
whether the other files that use `createResourceClientMock` without a `serverAuth` mock hold the real client too
(`StorageSettings.test.ts`, `UserSettings.test.ts`, `inlayAssets.test.ts`, the `stores.*.test.ts` files,
`hostApiMemory.test.ts`, `characterOrderRepair.test.ts`, the `process/request/tests` files).

**Why it matters:** the file's header says the getters answer "detached", but the success path of those nine cases is
covered only where `getDatabaseDetached.test.ts` covers it, and a mock that is silently not used hides more.

**Suggested handling:** mock `serverAuth` in the file and answer batch writes and reads from one consistent fake
(`StoreBackedServer`), then keep one explicit failed-save case; a stateless acknowledging mock is not enough (it
failed three cases with "the server kept answering an older copy"). Consider making the factory fail loudly when the
sync module was evaluated before the mock.
