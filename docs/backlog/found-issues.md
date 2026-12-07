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

- [Backup and sync](#backup-and-sync): 4
- [Build, test, and platforms](#build-test-and-platforms): 2
- [CBS and transforms](#cbs-and-transforms): 1
- [Characters and modules](#characters-and-modules): 1
- [OOC session](#ooc-session): 1
- [Playground](#playground): 1
- [Plugins](#plugins): 2
- [Server storage and health](#server-storage-and-health): 2
- [Settings](#settings): 2
- [Structured Memory](#structured-memory): 4
- [Test tooling](#test-tooling): 3

## Backup and sync

### The upstream export keeps `firstMessageDisabled`

`METATRON_CHAT_FIELDS` in `server/src/data/upstream/exportDatabase.ts:226-258` lists the chat fields upstream's `Chat`
lacks, and `upstreamChat` (`:1225-1231`) strips only those and reports them as `chat-fields`. `firstMessageDisabled`
(`shared/database.ts:1500`) is not in the list, and upstream's `Chat` has no such field and no reader of it; it is the
only top-level `Chat` field missing from both. A chat with the greeting disabled is exported with the field kept, and the
export report does not name it. Read and compared with upstream's `Chat`, not run.

**Why it matters:** upstream sends the greeting the chat disabled, and the report gives the user no sign that the
setting did not carry over; `backup-sync-hub.md` › Recipes says metatron-only chat fields go in the list.

**Suggested handling:** add `firstMessageDisabled` to `METATRON_CHAT_FIELDS`, with a case in the upstream export test.

### RisuAI-compatible exports copy uncompiled TypeScript plugins

`exportDatabase.ts:437` copies an enabled plugin whose `scriptLanguage` is `"typescript"` (deferred from safe boot) without compiling `plugin.script` to JavaScript. Upstream's v3 plugin loader runs `plugin.script` directly as JavaScript, so TypeScript type annotations fail to parse and the exporter adds no entry to the omitted-items report. Reproduced with an in-memory export (`wr3-inv-formats` F5).

**Why it matters:** importing a Metatron RisuAI-compatible backup into upstream silently ships a broken plugin instead of either compiling it or reporting it as incompatible.

**Suggested handling:** compile deferred TypeScript plugins to JavaScript during `exportDatabase` (matching `pluginCodeTranspiler`) and report any unconvertible plugin under the compatibility report.

### Chat-history downloads and restores lack a concurrency slot and deadline

`server/src/routes/chatHistory.ts:454` lets overlapping download or restore requests for the same capture each open a private SQLite read transaction and run full capture preflight without a concurrency limit or route deadline. A stalled download retains its WAL snapshot while concurrent restores materialize duplicate full transcripts and memory rows. Traced in source (`wr3-routes` R8).

**Why it matters:** concurrent or slow capture transfers hold open WAL read snapshots and multiply memory overhead on large captures.

**Suggested handling:** acquire a bounded transfer slot before opening SQLite and enforce an explicit preflight/stream deadline releasing the slot in the reader finalizer.

### Version-2 backup exports can overlap free-space checks and outlive disconnects

`server/src/routes/backups.ts:338` runs free-space checks on `POST /api/backups/export` without reserving staging capacity or wiring the request abort/shutdown signal into the scrub worker. Concurrent exports can each pass the free-space check and keep scrubbing staged database copies after clients disconnect. Traced in source (`wr3-routes` R9).

**Why it matters:** overlapping exports can contend for disk space and continue worker CPU/disk activity after disconnect on large saves.

**Suggested handling:** reserve export staging capacity before copying, pass request/shutdown abort signals to the scrub worker, and await worker exit before removing staging files.

## Build, test, and platforms

### `docs:find` ranks the section a heading names no higher than a passing mention

`searchFiles` in `util/docsFind.mjs` ranks sections by total term hits, then guide name, then heading line, and counts a
hit in the heading line like one in the body. `pnpm docs:find --guide structured-memory "Record now"` returns 8 sections
with 1 hit each, and `structured-memory/writer › Record now`, the section that heading names, comes last, after the area
README's `Guides` row and six passing mentions. Run on dev after the Documentation Workflow and Soft Limits plan landed;
that plan's manual check expected the section among the top results.

**Why it matters:** a search for a concept by its section name buries the section that defines it under mentions, and
past 20 matches the result cap can drop it from the output.

**Suggested handling:** rank a match in the section heading above body hits (or list heading matches first), with a case
in `util/docsFind.test.ts`.

### Source comments contradict the code in 20 places

The sessions of a guide audit compared source comments with the code they describe at `43c64555c`, and a second reader
re-read each one with its code. Twenty comments say something the code contradicts, and 28 more places are true but omit
a case the guides had to state, or have no comment for a contract the guide carries. The list, by the guide whose audit
found it, with path, identifier and the contradicting line, is in
[stale comments](../reports/audits/guides/structure-audit-2026-12-05/stale-comments.md). Examples:
`src/ts/bootstrap.ts` `installBootRecords` says only the `llmSecrets` record arrives masked (every write-only kind does,
`secrets` included), `shared/sections.ts` `SECTION_FIELDS.secrets` says the auxiliary keys stay client-readable (they
are write-only), and `shared/lore/activation.ts` and `sendChat` in `src/ts/process/index.svelte.ts` still describe a
group chat's lore and speakers (a group owner is refused). Read, not run; no comment was edited.

**Why it matters:** the guides point to source comments for module contracts, so a stale comment misleads the next
editor where the guide sends them.

**Suggested handling:** correct the listed comments against the code in one comment-only commit, and delete this entry
and the list's fixed lines with it.

## CBS and transforms

### Transform digest probes bypass the aggregate response serialization budget

`server/src/routes/transform.ts:310` counts digest-only probe targets as 0 bytes against the 4 MiB request source budget, while cache hits for stale `knownKey` hashes return the full rendered output and distinct correlation IDs can reference the same cached message. Serialization and compression occur after releasing the transform render slot. Traced in source (`wr3-routes` R5).

**Why it matters:** a batch of cache-hit probes with large rendered bodies can amplify response serialization memory concurrently outside the render cap.

**Suggested handling:** account full cache-hit and continuation payloads against an aggregate response budget under a bounded serialization pool.

## Characters and modules

### A duplicated character's chats carry no Structured Memory records

`duplicateCharacter` (`src/ts/characters.ts:867-1003`) copies every active chat's messages, memos, OOC log and legacy
memory fields with remapped message ids, deletes sealed `hypaV3Data` (`:983-984`), and calls no memory route, so each
copied chat starts without records, chapters or a decline. `characters-modules.md` › Character duplicate and
`structured-memory/lifecycle.md` describe this, but no decision records it, and the feature is presented as a full-chat
duplicate. Read, not run. Needs an owner decision.

**Why it matters:** a user who duplicates a character to branch a long roleplay loses the memory the original chats
built, and the copied chats then record from the start again at the model's cost.

**Suggested handling:** the owner decides. Either copy the records through the memory transfer chat-file import uses
(`restoreChatMemory`), or keep the behavior and record it as a Limitation with the decision.

## OOC session

### The OOC Limitations bullet states two facts no decision covers

`docs/structure/ooc-session.md` › Limitations has one bullet: the reload loss cites OOC Session D5, and `tools: []`
follows from D16 (the answer "is made without tools", `git show 4699d470e:docs/plan/ooc-session.md`). The same bullet
also says that providers can add tools of their own and that an error a provider appends to the stream as reply text is
stored as part of the answer; the archived plan records no decision for either. Read against the plan. Needs an owner
decision.

**Why it matters:** a Limitation without a decision reads as accepted behavior; these two may be defects (a provider's
error text kept as the answer) that nobody chose.

**Suggested handling:** cite D16 for `tools: []`; the owner either accepts the other two (a decision reference) or they
move to Gotchas, and the stored error text becomes a defect entry if it is not accepted.

## Playground

### Image translation parses a failed request as JSON after alerting it

`src/lib/Playground/PlaygroundImageTrans.svelte:215` alerts `d.result` when `d.type !== "success"` but does not
return. The manual branch then runs `JSON.parse(jsonOutputTrimmer(d.result))` on the failure text, and the automatic
branch (`:244`) first sets `output = d.result`, then parses it. Any failed or refused request (a provider failure, or
the auxiliary-request refusal of a plugin withheld on this device) therefore shows the alert, in automatic mode replaces
the output with the failure text, and then raises a second error from the parse. Read, not run.

**Why it matters:** one failed request shows two errors and, in automatic mode, loses the previous output.

**Suggested handling:** return after the alert, with `loading = false`.

## Plugins

### A plugin removal failure is reported as a permission reset failure

The trash button's handler in `src/lib/Setting/Pages/PluginSettings.svelte:496-545` wraps the confirmation,
`uninstallPluginWithStorage`, the local splice, `resetPluginPermissions` and `loadPlugins` in one `try`, and its `catch`
(`:542-543`) always alerts `pluginPermissionResetError` ("Could not reset plugin permissions: {error}"). When
`uninstallPluginWithStorage` refuses (`pluginRemovalSaving`, `pluginRemovalChanged`,
`src/ts/storage/resourceSync.svelte.ts:6400-6441`) or the uninstall request fails, nothing was removed and no reset
ran, yet the alert names the reset. `PluginSettings.uninstall.test.ts:172` checks only that the message contains the
removal text. Traced by reading, not run.

**Why it matters:** the user is told the wrong step failed; the inner text is right, so this is wording only.

**Suggested handling:** alert removal failures with a removal message (or the error text alone), keeping
`pluginPermissionResetError` for a failed `resetPluginPermissions`, and pin the full text in the test.

### Plugin uninstall responses serialize full singleton records without a response budget

`server/src/routes/pluginUninstall.ts:52` returns complete `plugins` and `pluginStorage` singleton records synchronously in the HTTP response (even when `deleteOwnedStorage` is false), unbounded by the 16 KiB request limit. Traced in source (`wr3-routes` R16).

**Why it matters:** profiles with large `pluginStorage` payloads pay full singleton serialization cost even for an unrelated or storage-preserving uninstall.

**Suggested handling:** return committed revisions and modified key summaries and let the client reconcile via normal resource reads when needed.

## Server storage and health

### Data-health scans run synchronously on the Node serving thread

`server/src/data/dataHealth.ts:164` runs `integrity_check`, materializes relevant rows, and performs synchronous filesystem stats on the Node serving thread during `POST /api/storage/health/scan` (and a repair re-runs the same scan). Traced in source (`wr3-routes` R6).

**Why it matters:** on very large saves, a scan delays unrelated HTTP handlers (including `/health`) until the pass finishes.

**Suggested handling:** move scan work onto a worker with a read snapshot, bound concurrent scans, and check cancellation between database and asset chunks.

### Single-file `/api/write` asset staging lacks a free-space check and aggregate staging budget

`server/src/routes/storage.ts:879` spools `/api/write` asset uploads directly to disk without passing an incremental free-space check or sharing an aggregate staging cap across concurrent uploads. Traced in source (`wr3-routes` R10).

**Why it matters:** on a nearly full save volume, concurrent unbudgeted staging can exhaust free disk space needed by other saves before cleanup runs.

**Suggested handling:** pass the incremental free-space check into `spool` and enforce a shared staging byte cap across `/api/write` and batch asset writes.

## Settings

### Choosing a desktop send key changes the mobile send key

The desktop select's setter (`src/ts/setting/interactionSettingsData.ts:36-40`) writes `sendWithEnter = value ===
"enter"`, and `resolveSendKeyMode` (`shared/database.ts:162-167`) resolves an absent `sendKeyMobile` from
`sendWithEnter`. For a user who never set the mobile key, choosing Ctrl+Enter or Send button only on desktop makes the
mobile composer send on Shift+Enter (`DefaultChatScreen.svelte:2229`), and the mobile select shows that value. The
guide records it as a Gotcha only. Traced by reading. Needs an owner decision: the coupling is a remnant of the single
`sendWithEnter` setting, not a recorded choice.

**Why it matters:** a desktop-only choice changes another platform, and many soft keyboards cannot type Shift+Enter.

**Suggested handling:** the owner decides. Either materialize `sendKeyMobile` from the old resolved value on the first
desktop write, or stop the mobile fallback reading `sendWithEnter` once `sendKeyDesktop` is set; or keep it and record
the decision.

### The settings guide's `Pages` section is over the heading target

`docs/structure/settings-i18n.md` › Files › `Pages` is 7,297 bytes (`pnpm docs:read settings-i18n` outline), above the
7,000-byte heading target and under the 8,000-byte limit.

**Why it matters:** one more page bullet pushes it toward the limit, and a long section is read whole for any one page.

**Suggested handling:** trim it below 7,000 bytes or split it into `####` subsections by settings area.

## Structured Memory

### `exportChat` copies the chat without re-checking that it is still whole

`exportChat` (`src/ts/characters.ts:276-292`) pins the chat, loads it in full, awaits `readStructuredMemoryFile` (JSON
and HTML-file exports, up to the 60 s file deadline), then copies `findChat(ref)` without checking `chatWindow(ref)`.
`loadChatWindow` without `merge` replaces a pinned chat's transcript with the answered window
(`src/ts/storage/chatStore.svelte.ts:9456-9548`). For a full chat the view's calls are gated on `hasOlder`/`hasNewer`
or a missing message id, so the path left is a jump to a message id the transcript lacks, which the server answers with
the last 80 messages (`server/src/data/chatStore.ts:1992-2010`). `duplicateCharacter` checks `hasOlder`, `hasNewer` and
`omittedMeta` after its load (`characters.ts:878-882`). Traced by reading; whether the UI lets such a jump run during the
read is not settled.

**Why it matters:** an export is a backup; a file that silently holds only a window loses messages, and its records
then cite messages it lacks.

**Suggested handling:** after the memory read, check `chatWindow(ref)` as `duplicateCharacter` does; on a partial chat,
load in full and read again, or refuse with a notice.

### Structured Memory `/coverage`, `/story?ids=`, and `/threads?ids=` leave records outside the round byte budget

`server/src/routes/structuredMemory.ts:1217` applies the row and byte budget to events on `/coverage`, then appends all retained non-recorded writer runs and reads their bodies outside that budget; `/story?ids=` and `/threads?ids=` similarly cap ID counts without applying an aggregate record-byte budget. Traced in source (`wr3-routes` R12).

**Why it matters:** a chat with many retained non-recorded writer runs or large selected story/thread records can exceed the intended per-round read budget.

**Suggested handling:** charge writer runs and by-ID reads against the round byte budget and return continuations for overflow records.

### Rebuild Abandon confirmation identifies only the chat, not the rebuild run ID

`src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte:608` cancels the chat's active rebuild without naming a specific run ID, so if one rebuild finishes and another tab starts a replacement while the Abandon confirmation dialog is open, confirming the stale dialog cancels the replacement run and discards its staged data. Traced in source (`wr3-inv-awaits` W4).

**Why it matters:** a multi-tab user confirming an outdated Abandon prompt can discard a newly started rebuild's staged progress.

**Suggested handling:** include a stable rebuild run ID in status responses and require it to match on abandon.

### Retained chapters with only retracted members become unreachable in Timeline UI

`src/ts/process/structuredMemory.svelte.ts:2953` preserves chapters whose member events are all retracted (`makeChapters` / `reconcileChapters`), while Timeline filters out retracted events before layout, leaving those retained chapters with no rendered entry or Remove button in UI/Manage. Verified with an in-memory probe (`wr3-seam-memory` M2).

**Why it matters:** synopses preserved across retractions become invisible in Timeline and cannot be inspected or deleted once coverage is complete.

**Suggested handling:** expose retained chapters with no live members in Timeline Manage with their synopsis and Remove action without requiring deleted/retracted events to render inline.

## Test tooling

### Two browser checks seed `secrets` with its masked credential leaves

`util/playwright/checkMcpFixes.mjs:318`, `:356-366` and `util/playwright/checkServerJobMatrix.mjs:238`, `:335-345` read
`GET /api/resources/secrets/main`, which answers the masked projection (`maskSecrets`, `shared/llmSecrets.ts:332-353`;
`hypaCustomSettings.key` always exists after `server/src/data/normalize/secrets.ts:28-32`), and write it back spread in
their `/api/resources/batch` seed. The batch route prepares the op (`server/src/routes/resources.ts:454-458`), and
`prepareWrite` refuses any record that carries a credential path, masked or not (`server/src/data/kinds.ts:131-134`), so
the seed fails and `check("seeded", ...)` (`checkMcpFixes.mjs:443`, `checkServerJobMatrix.mjs:389`) stops both checks
before any case. Traced by reading, not run.

**Why it matters:** both are the named manual checks for MCP OAuth rotation and the server job matrix; the next run fails
for a reason unrelated to the code under test.

**Suggested handling:** seed only the readable siblings (build `hypaCustomSettings` or `openaiCompatImage` from `url` and
`model`, with no flat credential field), set any key through `PUT /api/secrets/...`, and re-run both checks.

### The context-meter browser test expects an omitted Goals slot the send report calls empty

`e2e/structuredMemoryUi.spec.ts:773` ("Preview, the context meter and Pages show selected and omitted sections from real
memory reads") fails at `:858`: the meter's `[data-memory-slot-omitted="goals"]` reads "Goals: empty", and the test
expects "Goals: embedding unavailable" on the first send. Either the fixture's goals section no longer reaches the send
report as non-empty, or the omission reason order now puts `empty` ahead of an unavailable embedding. Run: it fails at
`372274dcb` in a clean worktree and on dev at `842592622`. Everything after `:858` has not run in a browser since,
including the step that opens a page's slot-diagnostics fold (`data-memory-page-slots`).

**Why it matters:** the spec is selected for every change to the memory panel, so each such change reports a red e2e
run it did not cause, and the later steps of the test check nothing.

**Suggested handling:** find which of the two holds (the fixture's goals text or the reason order in the send report),
fix the fixture or the expectation, and run the whole test once.

### The Log browser test expects the flush run to touch two pages and gets none

`e2e/structuredMemoryLog.spec.ts:248` ("Structured Memory Log summarizes and filters runs, opens linked records, and
fits on mobile") fails at `:399`: the `flush` run's `subject` is `{ events: 2, pages: 0 }`, and the spec expects
`pages: 2`. Apply now itself succeeds. Run: it fails at `372274dcb` in a clean worktree and at `5f71d6b97`. Cause not
traced: either the server's flush run no longer counts the pages it updated, or the spec's expectation is stale. The
wrapper's selection skips this spec for panel changes, so it only runs when named.

**Why it matters:** it is the only browser check of the deferred page-update flush, and it fails for everyone who runs
it.

**Suggested handling:** check what the flush run records as its subject in the server's run log, then fix the run's page
count or the expectation.
