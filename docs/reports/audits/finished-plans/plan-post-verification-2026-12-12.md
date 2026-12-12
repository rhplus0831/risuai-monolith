# Plan post-verification and integration review — 2026-12-12

Reviewed `dev` at `4f90b4852` after the [last post-verification](plan-post-verification-2026-12-04.md).
The comparison range is `2a49104bf..4f90b4852`. This report records 47 distinct findings in sampled workflows.
[Four P1s](#p1) affect saved work or what a user sends or receives. [Thirty P2s](#p2) affect correctness under specific conditions.
[Thirteen P3s](#p3) have narrower effects. The counts include older defects as well as regressions.
The [P1 recheck](#p1-recheck-on-2026-12-12) closed F01–F04. The [P2 recheck](#p2-recheck-on-2026-12-12)
closed F05–F34 and the related F39. The [P3 recheck](#p3-recheck-on-2026-12-12) closed the final twelve.
All 47 findings from this review are closed. The separate chat performance issue was measured in the
[warm switch follow-up](../../measurements/client/warm-chat-switch-2026-12-12.md).

| First repairs                      | Observed consequence                                                      | Acceptance check                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| F01 · Version merge and activation | A second chat loses a saved override the user never approved for removal. | Require a fresh preview after a concurrent edit. Test both operations.                      |
| F02 · Empty Send                   | Approving a placeholder sends newer typing instead.                       | Hold the last-row read, type, then accept or decline. Both choices preserve later edits.    |
| F03 · Send Draft                   | A cold version read changes the text sent and cleared.                    | Delay the first version read and check both the request and the saved draft.                |
| F04 · Continue after branching     | The model finishes but its answer is written to an invisible comment.     | Target the last eligible reply with either placeholder setting. Cover a user-only tail too. |

## P1 recheck on 2026-12-12

These results describe the working tree after the fixes based on `4f90b4852`. The findings and evidence
below still describe that earlier revision. F01–F04 were closed at this stage and 43 findings remained open.

| Finding | What changed                                                                                                                                                      | Regression check                                                                                                                                                                                 |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F01     | Both version operations compare the submitted `pruneToken` against the current removals inside the write transaction. The UI presents a fresh review on mismatch. | Adding another affected chat or editing just the text refused the old approval without a write. An unrelated note edit survived the confirmed retry. The older boolean request was rejected.     |
| F02     | The confirmation and changed-tail paths keep the original submission and recheck availability without executing later typing.                                     | Confirming sent the placeholder. Declining kept the composer. New text, a new attachment and a slash command stayed unsent.                                                                      |
| F03     | Send Draft captures all fields before a pinned card read.                                                                                                         | A delayed read followed by edits to all fields sent only the reviewed draft. The journal and visible composer held the expected values on both success and failure.                              |
| F04     | Empty Continue uses the last eligible reply. Both the generated text and an inlaid provider error go to the locked reply.                                         | Two browser contexts saw the reply grow before the branch link. The marker stayed unchanged. Separate tests covered a user tail, reset, withheld plugin, typed input and a failed model request. |

The [original patch](plan-post-verification-2026-12-12/cases.patch) is for the pre-fix checkout. For the recheck,
the F01 fixture passed the returned token and tested rejection before retrying. For F04 a direct request naming
the hidden marker must now stop before contacting the provider. The original server probe expected that invalid ID
in a successful completion. The updated check verifies no generation or mutation for that ID, and successful
continuation for the visible answer. The P2 pass below covers F21's separate translation case.

For a mixed client and server deployment, update the server and reload open tabs before attempting an override
removal. An older client sends a boolean that the new routes reject. A newer client cannot confirm an older
server's tokenless warning.

The post-fix default suite passed 17,482 tests and the slow suite passed 65. Three existing explicit skips
remain. The nine changed Vitest files passed 302 tests including slow cases, counted within those totals.
All 19 browser tests in the eight selected specs passed together on the final run, including the new two-tab
branch case. The four type checks, test inventory, guide checks and formatting passed. Local fixtures supplied
the model responses.

## P2 recheck on 2026-12-12

The fixes were tested together on top of `469ac4f7a`. All 30 P2 cases closed. The original findings, source
line references and archived reproduction cases below describe `4f90b4852`. The regression checks here exercise
the repaired behavior, including controls for actions that should still work.

| Finding | Behavior verified after repair                                                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F05     | Main-card asset and greeting deletions preserved the pinned greeting. Deleting a greeting still reset a chat following the main card.                                                |
| F06     | A deletion received during confirmation cancelled the switch and preserved overrides. A previously stranded chat could select Latest.                                                |
| F07     | Remote cuts and shorter checkpoint restores refetched up to 80 surviving rows. An intervening edit supplied its own metadata. An empty chat needed no retry.                         |
| F08     | Both typed and reply-only jobs cleared saved suggestions on append without an attached tab. An observing tab waited for generation and refresh before requesting replacements.       |
| F09     | The evidence shortcut cleared conflicting filters and focused the first unsupported fact, including a common fact. An unfinished draft retained its confirmation step.               |
| F10     | The page and fact creation controls scrolled the first field into view and focused it on narrow and wide screens.                                                                    |
| F11     | A branch before a revelation recovered the private belief, quote and stance. The checks included a merged holder and an acquisition older than the last 32 citations.                |
| F12     | Removing the revelation withdrew the new holder's knowledge. Locked facts and manual corrections survived. Fully unsupported facts stayed available for review.                      |
| F13     | Branch, deletion and Revert restored the prior location and page together, including after a page merge. A later manual link choice survived.                                        |
| F14     | A protected entry kept its own page and thread along with its text. An explicitly unlinked entry stayed unlinked.                                                                    |
| F15     | Branches restored the earlier relationship standing against the surviving target. Full copies retained the later standing.                                                           |
| F16     | Rewinding a converted relationship restored one structured representation. Branch and deletion exports both passed package restore.                                                  |
| F17     | A second merge after restoring a page gave colliding relationships distinct IDs. The package restored in a second store and each row remained independently editable.                |
| F18     | A common fact stayed on the required page of its offstage subject when the subject also held it. Unrelated and secret facts stayed out.                                              |
| F19     | Both HypaV3 task modes and the modal resumed after the furthest covered message in transcript order, including after a repeated nonadjacent merge.                                   |
| F20     | HypaV2 retried reasoning-only output without advancing coverage. Exhaustion wrote nothing. A mixed response stored only the visible story.                                           |
| F21     | Enter after a remount retried translation. Continue waited and rechecked eligibility. File and sticker markers survived editing and delayed sends.                                   |
| F22     | A detached client replayed the final provider text and sequence before success. Terminal release and a new callback cleared the old snapshot.                                        |
| F23     | Image estimates followed the role sent after conversion and trimming. The 425-token case trimmed the greeting and retained the image.                                                |
| F24     | Chat and Responses refused unsupported media-only turns before dispatch even with an end rule or Send Chat as System. Captioned and supported inputs still sent.                     |
| F25     | Iris retained the previous exchange and 27 tools at the default context in local estimates. Insufficient space produced a warning or stopped the send while preserving the question. |
| F26     | Parenthetical names stayed distinct in the displayed reply, saved log and follow-up request. Recognized leading actions still disappeared.                                           |
| F27     | Both slash command dispatchers skipped empty and whitespace-only resolved trigger names. Explicitly repeating a named command still ran it twice.                                    |
| F28     | A content-only edit kept lore order zero and its activation priority. A missing order still defaulted to 100.                                                                        |
| F29     | A late Lua helper from a failed handler left the next handler's write intact. Explicit job cancellation still prevented it.                                                          |
| F30     | Generated module lore retained literal character placeholders and end markers through export and import. Legacy rows still migrated.                                                 |
| F31     | A rejected browser cache open allowed uncached model loading. A model load failure still surfaced.                                                                                   |
| F32     | The completed touch selection encoded the full 140 × 100 region. An interrupted gesture cleared the selection and disabled submission.                                               |
| F33     | Dragging the bottom handle down by 30 pixels increased the portrait height from 100 to 130 with mouse and emulated touch.                                                            |
| F34     | Nested names inside complete CBS comments triggered neither plain lore nor writer cast selection. Regex keys continued to see the original text.                                     |

F15 also closed [F39](#f39-reverting-a-deletion-can-reconnect-a-relationship-to-trash). The merge now updates
historical relationship targets, including deleted rows. Reverting a deletion when the surviving relationship
already existed returned the superseded result and left the live relationship intact.

### P2 verification and limits

The default suite passed 17,601 tests and the separate slow run passed 65. Three existing explicit skips
remain. The 37 changed Vitest suites passed 1,317 tests including slow cases, counted within those totals.
Two overlapping browser runs passed 20 and 28 tests during integration. A final run repeated 15 tests
across five specs covering memory, per-chat sends, lore overrides and concurrent generation. All passed.
All four type checks passed. The guide ledgers and test inventory were clean.

The SQLite cross-check exercised a branch, a confirmed tail deletion and a manual revert, each with and without a
location merge. All six restored the expected location, knowledge and restorable package. Thirteen additional
checks replayed selected audit cases against the integrated changes.

The tests used local fixtures, mock provider responses and emulated touch. Iris and image token counts are
estimates. F06 can act on deletions the tab has observed. F21 keeps a pending translation through a component
remount within the same page lifetime. A full reload loses that pending state.

The repairs do not rewrite old packages in place. Earlier records can lack the fact IDs, merge redirects or
location links needed for an exact rewind. An unknown previous location link clears on rewind. An older merge
with no identifiable successor cannot supply a reliable redirect.

## P3 recheck on 2026-12-12

The remaining twelve findings were reproduced on `9a77d7cda` and checked again after the fixes. F39 had
already closed with F15 in the [P2 recheck](#p2-recheck-on-2026-12-12).

| Finding | Behavior verified after repair                                                                                                                                                                                                     |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F35     | Wrapped and single-line Bash commands produced identical guide reports with four reads and all three headings. A continuation inside single quotes stayed literal.                                                                 |
| F36     | During plugins-off recovery, Load until reload stayed disabled and the row retained its withheld status. The saved switches remained editable.                                                                                     |
| F37     | Dismissing fallback creator notes left the main card unchanged while a snapshot was loading, missing or unavailable. An unpinned dismissal still persisted across a remount.                                                       |
| F38     | After a filter exposed page 401, Show more advanced from 401 to 405 in the original case. A longer list advanced from 401 to 601 and then 605.                                                                                     |
| F40     | Cancel returned after an intervening dialog closed, including before the first chunk. A transfer that finished or failed behind a confirmation cleared its own wait and left the confirmation open.                                |
| F41     | With a 60-minute lease and Explorer listings at minutes 20 and 45, targeted reads ran at minutes 0, 30, 60 and 90. Unowned items received no renewals.                                                                             |
| F42     | Turning off folders with 40, 80 and 160 entries lacking IDs took 781, 1,541 and 3,061 owner reads respectively. The last case previously took 28,980. The checks also covered duplicate IDs and read-only snapshots.               |
| F43     | Clearing the translation JSON restored the original pixels in Chromium, Firefox and WebKit, including after switching to Manual. Nonempty edits still applied on change.                                                           |
| F44     | Card, Raw and Legacy showed changes to the Author's Note default and Chat original-role toggle. Missing values compared equal to empty text and false.                                                                             |
| F45     | The Vibe picker and request agreed on zero and finite numeric strings. An unmatched explicit value sent neither reference nor strength. The original imported encodings stayed intact.                                             |
| F46     | A captured touch starting on the backdrop and ending inside the panel left the dialog open. A genuine backdrop tap closed it once.                                                                                                 |
| F47     | Manage recounted after an effective greeting edit without a chat revision. Pinned chats ignored unrelated head edits. Superseded responses could not replace the newer warning, and missing snapshots showed an unavailable count. |

### P3 verification and limits

The final default run passed 17,635 tests across 897 files. All 65 tests in the slow tier passed separately.
Three existing explicit skips remain. The 13 changed suites passed 489 tests, included in those totals.
The first integration run needed an isolated retry of the pinned greeting test. The final run passed directly
and three further runs of its 38-test suite passed. All four type checks, the guide checks and the test
inventory passed.

All 22 browser tests across nine specs passed together on the final tree. During the first run the settings
page reloaded while the test was waiting for its Files panel and the assertion timed out. The rerun used
the same test and timeout with no concurrent source or guide edits.

Seven checks from the earlier audit passed in a separate copy, including the original 405-page case,
the SQLite scene-budget route and its mounted panel counterpart. The lore measurements count list accesses
in mounted fixtures. The inlay renewal checks used controlled clocks. The media checks used synthetic data
and emulated touch. No live model or physical touch device was used.

A greeting edit can cause an extra recount in a long chat whose recent messages already fill the server's
name-matching window. The panel keys counts on actual greeting text because a markup edit can change name
matching while leaving the citation hash unchanged.

## Scope and method

[The commit index](plan-post-verification-2026-12-12/commits.csv) assigns each of 939 commits once. Its sequence follows
`git log --reverse` over the comparison range. There are 143 plan commits, 121 other changes through the last plan,
and 675 subsequent commits. The range touched 1,496 paths in the endpoint diff. Assignment denotes review scope. Reviewers sampled code paths and
tests within each group. The counts measure assignments and record coverage. The review did not inspect every line.

For plans, readers compared archived decisions with the previous behavior, landed slices, later changes and
consumers at the reviewed revision. For work without plans, readers used the original finding, owner decision,
commit and the behavior the change promised to preserve. A historical behavior used as a control can itself
be wrong. The findings distinguish inherited defects from changes in reach or impact. The [December 6 wide
review](../codebase/wide-review-2026-12-06.md) informed the earlier samples.

Reviews ran in detached checkouts. Additional reviewers tried to disprove high-impact cases using independent
fixtures, previous versions, current callers and negative controls. The checks used synthetic data, local stores,
simulated services and browser fixtures. Reports of the same broken operation count once. For example, three
reviewers reproduced F21 after opening Settings. F07 covers both remote cuts and shorter checkpoints.
F11 was narrowed to P2 because the wrong context requires a particular sequence of belief changes.
The plugin startup discrepancy is rated on the settings result alone.

P1 denotes loss of saved work or a wrong send or completion on an ordinary path. P2 denotes a
reproducible correctness or availability problem with a narrower trigger. P3 includes recoverable display,
comparison, tooling or performance problems. These grades reflect observed impact. They do not estimate
frequency in production.

### Plans

The [archive](../../../archived-plan/README.md#completed-plans) supplies paths for the last-text commits.
The first column identifies the primary review in the commit index. The adjacent documentation and transport
reports are assigned to DWS and TTR with group `other`.

| Review                                       | Last text   | Sample at the reviewed revision                                                                                                                                                                                                                      |
| -------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DWS · Documentation Workflow and Soft Limits | `ee48fea5b` | Compared soft file and hard section limits. Search and reader agreed for 1,228 headings. Checked wrapped multi-guide reads.                                                                                                                          |
| DPO · Per-Device Plugin Off                  | `6ec2e8f8d` | Device preference, temporary loading, recovery startup, ordinary send and auxiliary availability. No phone run.                                                                                                                                      |
| SMR · Structured Memory Panel Readability    | `43c44c715` | Evidence navigation, form visibility and paging. Chromium and Firefox mounted the actual two-pane tabs at wide and narrow widths.                                                                                                                    |
| CV · Character Versions                      | `2045cec7d` | Merge, activation, greeting, overrides, snapshot selection and drafts. In-process routes and SQLite supplied the persistence checks.                                                                                                                 |
| WCC · Windowed Chat Completion               | `dd43961bc` | Detached reads, socket delivery, refresh, sends and a newly shortened history. The existing warm-switch Long Task remains in the queue.                                                                                                              |
| TTR · Transport Traffic Remediation          | `549e4d43f` | Storage and display of suggestions, preflight, capture delivery, deltas, metadata reuse, transform reuse and metering.                                                                                                                               |
| SSR · Static Audit Security Remediation      | `5462f6a6d` | Documentary only. Eleven distinct IDs matched their recorded dispositions. All seven slices were marked landed. The plan and commit subjects did not supply post-remediation results. Four manual checks remain. No independent security assessment. |
| DLR · Static Audit Data-Loss Remediation     | `6474bd5be` | Reviewed ten slice records, sampled creator-note resync, range matching, draft retention and memory history. Re-ran 24 affected test files. F16 distinguishes package rewind from direct revert.                                                     |

### Changes without a plan

X1 covers early cleanup through Stage 4. X2 covers Stages 5–6, their review follow-ups and empty Send.
X3 covers direct memory changes including typed facts and scene links. X4 covers the other direct fixes,
host and UI changes and the static review records. The later six groups use inclusive end revisions and
start immediately after the row above, beginning after `740127c4c`.

| Group | Last commit | Commits | Main source                                                                                                                    |
| ----- | ----------- | ------: | ------------------------------------------------------------------------------------------------------------------------------ |
| R1    | `fec3b333b` |      34 | [Remaining P1s and selected fixes](../codebase/static-audit-2026-12-10.md#phase-3-and-selected-phase-4-remediation-2026-12-12) |
| R2    | `d134cfa9d` |      42 | [54 P2 records](../codebase/static-audit-2026-12-10.md#additional-p2-remediation-2026-12-12)                                   |
| R3    | `aecfdfc42` |      73 | [91 P2 records and related work](../codebase/static-audit-2026-12-10.md#remaining-p2-remediation-2026-12-12)                   |
| R4    | `570af62fd` |     182 | [High and P3](../codebase/high-p3-remediation-2026-12-12.md)                                                                   |
| R5    | `d1fa9de88` |     257 | [Med, Low and deletion decisions](../codebase/performance-cleanup-2026-12-12.md)                                               |
| R6    | `4f90b4852` |      87 | [Test-only cleanup and second review](../codebase/test-only-review-2026-12-12.md)                                              |

[The issue index](plan-post-verification-2026-12-12/records.csv) reconciles all 1,182 retained IDs in the
[original lists](../codebase/static-audit-2026-12-10.md#the-lists). The original filenames are relative to
`../codebase/static-audit-2026-12-10/`, and the dispositions to `../codebase/`. The line references use this
report's revision. The 1,169 rows with cited commits include shared fixes. Ten explicit keep decisions and
three test-only retentions have no cited commit. Twelve records revisited in the last review appear only once
with both references. Five additional records outside the original retained set do not enter this count.
A disposition can retain behavior or only partially improve it. The original severity counts describe the
earlier inventory. They do not measure the remaining defects.

Of 675 later commits, 661 have a direct reference from a retained ID, and 668 appear somewhere in the four
review records. The seven missing hashes cover six documentation commits and the repair-event fixture
`e85efe9bf`. These are included in the commit index. A blank ID cell means no direct citation from these
retained records.

The review column groups these six batches by area. The group column identifies chronology.

| Review | Main area                                | Review | Main area                                             |
| ------ | ---------------------------------------- | ------ | ----------------------------------------------------- |
| R01    | Summaries, embeddings and models         | R11    | Model requests and provider formatting                |
| R02    | Memory presentation                      | R12    | Plugins and global API                                |
| R03    | Memory writer, history and rebuild       | R13    | Iris and tool results                                 |
| R04    | Chat store, drafts and checkpoints       | R14    | Scripts, commands and triggers                        |
| R05    | Composer, attachments and transcript     | R15    | Parser, display and transforms                        |
| R06    | Resource storage and synchronization     | R16    | Characters, modules and lore                          |
| R07    | Backups, chat history and imports        | R17    | Translation, media and speech                         |
| R08    | Assets, downloads and diagnostics        | R18    | Settings, presets and hotkeys                         |
| R09    | Generation, jobs and OOC                 | R19    | Shell, chat UI and navigation                         |
| R10    | Prompt assembly, models and token counts | R20    | Build tools, review records and remaining server work |

### Integration checks

| Review                         | Result                                                                                                                                                                                                                 |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1 · Migration and restore     | Three historical version 3 writers passed startup upgrade and worker restore. Sampled trash, metadata, checkpoints and interrupted rerolls survived.                                                                   |
| C2 · Version pins and drafting | Confirmed F03, F06 and the remount path of F21.                                                                                                                                                                        |
| C3 · Cross-tab state           | A shorter history reproduced F07. A combined metadata change, row edit and last-row deletion reattached correctly in the control.                                                                                      |
| C4 · Generation                | The completed branch operation reproduced F04. See also F22 for reply replay.                                                                                                                                          |
| C5 · Memory                    | Checked writer-created records after branch, merge, revert, page selection and restore.                                                                                                                                |
| C6 · Cache validity            | A greeting-only edit changed a required-page charge without changing the memory revision.                                                                                                                              |
| C7 · Compatibility             | Startup and restore preserved 205 chats across 203 owners. Compatible export and reimport retained 204 eligible chats. Mixed block saves and older formats matched the comparison reads.                               |
| C8 · Test sensitivity          | Eight sampled suites caught nine of ten isolated mutations. A missing insertion notification at `src/ts/storage/messagePositions.ts:27` survived. A temporary subscriber test caught it and passed on unmodified code. |

## Verification and limits

- The forced default run passed 17,454 tests in 896 files. The separate slow run passed 65. Three explicit skips
  remain at `src/ts/parser/tests/cbs/conditionals.test.ts:277` and `src/ts/parser/tests/chatML.test.ts:107,183`.
  DLR's focused run passed 527 and skipped one slow case. Focused totals overlap the complete runs.
- `pnpm --silent check --force` passed all four programs. The test inventory passed for 929 files.
  `check:docs` passed with 15 near-budget notices.
- The 12 named browser specs passed 38 tests on the temporary Chrome stack. They covered backup round trips,
  history and trash, job reattachment, multi-client edits and generation, per-chat sends, character records,
  reroll candidates, settings, Stage 5 features, memory UI and the transform/window boundary. This was a subset.
- A newer Facts panel paired with a response from before `897860deb` omitted an on-stage participant. The mixed
  build fixture reproduced the omission. Matching builds populated the field. This compatibility question and
  the C8 coverage gap are in the [inbox](../../../backlog/found-issues.md), outside the 47 findings.
- Remaining [manual checks](../../../backlog/manual-checks.md) are still open. The review did not include a physical-device
  run, live provider or upstream service exercise, full wire benchmark or fleet-scale performance measurement.
  Synthetic counters, browser emulation and local mock responses support only the stated scenarios.

### Repeat the highest-priority cases

Use a disposable checkout at `4f90b4852` with the repository's dependencies. Point `CASES` at the absolute path
of the [reproduction patch](plan-post-verification-2026-12-12/cases.patch) in the report checkout. The patch
adds synthetic fixtures and test assertions only. It is deliberately outside the normal test suite.

```sh
git apply --check "$CASES"
git apply "$CASES"
node version-confirms.mjs
pnpm --silent test:agent --force src/lib/ChatScreens/DefaultChatScreen.branchProbe.test.ts src/lib/ChatScreens/DefaultChatScreen.controls.test.ts src/lib/ChatScreens/sendAfterRead.test.ts server/src/tests/promptRunner.branchProbe.test.ts
```

For F01 the script printed only chat one in the warning, then an empty override list for chat two on both
operations. It also confirmed the missing pin in F06. The four test files produced six failing cases and 62 passes. The failed cases repeated in isolation. One covered F02, one F03, three F04
and one the remount in F21. The other reproductions below describe their fixtures and controls inline.

## Findings

File links point to the current checkout. The named revision and line numbers identify the code read.
Each entry gives an observed outcome followed by the relevant consumer and a proposed correction.

## P1

### F01 Merging or activating a character version can discard unreviewed lore overrides

In a two-chat SQLite fixture, choose to move existing chats. The warning lists A alone. Save a new override in B before approving. Both merge and activation removed B’s new text on retry. A fresh preview listed A and B. The saved version lacks that chat edit.

The boolean retry in [`CharacterVersionMergeDialog.svelte:298–323`](../../../../src/lib/Others/CharacterVersionMergeDialog.svelte#L298) and [`CharConfig.svelte:274–284`](../../../../src/lib/SideBars/CharConfig.svelte#L274) permits a fresh sweep in [`server/src/data/resourceStore.ts:4079–4131`](../../../../server/src/data/resourceStore.ts#L4079). Chat edits leave the card revision unchanged. Bind approval to the reviewed override set and re-prompt on a difference.

New with versions. The plan specifies a boolean retry. No decision accepts loss of unseen edits. Review CV.

### F02 Confirming an empty Send submits later keystrokes

With an older window open and a character reply last, enable the empty-send placeholder. Press Enter on an empty composer and type while the tail loads. Approving the placeholder sent “I was” in the captured job request and cleared the box. Declining preserved it.

[`DefaultChatScreen.svelte:1302–1308,1354–1359,1382–1385`](../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L1302) restarts `sendMain` after confirmation. Recheck eligibility against the same captured input and leave later edits alone.

`21c009bb9` protected the click snapshot. `00ba134fa` reintroduced substitution through confirmation. Review X2.

### F03 Send Draft submits text typed after the click

After reopening a pinned chat with a saved draft, click Send Draft while the card version is loading. Edit the draft during the read. The mounted screen sent and journaled the unfinished replacement and cleared it. No dialog or change of chat was required.

[`DefaultChatScreen.svelte:1463,1487,1517–1531`](../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L1463) captures the composer after the version read. Capture before waiting, recheck the screen and clear only unchanged values.

`df0954fe1` introduced the wait. The later screen identity check in `f73249525` covers closing the composer. Review CV, C2, R05.

### F04 Continue on a new branch writes the reply into the hidden branch marker

Branch from a character answer and immediately choose Continue with empty input. Both placeholder settings selected the disabled comment. The runner reported done and stored new words on the marker. The answer stayed unchanged. Sending its ID directly extended the answer.

[`Chat.svelte:2591–2605`](../../../../src/lib/ChatScreens/Chat.svelte#L2591) appends the marker. [`DefaultChatScreen.svelte:2009–2038,2467–2470`](../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L2009) and [`server/src/prompt/runner.ts:1478–1494,2347–2373`](../../../../server/src/prompt/runner.ts#L1478) accept it. Use the last eligible turn for availability and dispatch, and refuse comment targets.

Already affected the disabled setting at base. `6b5470779` made the enabled setting target the marker too. Review X4, C4.

## P2

### F05 Deleting a main-card asset or greeting resets the pinned greeting

With an alternate greeting selected on a pinned version, delete a main-card asset or greeting. Both mounted paths persisted a change from index 0 to −1. The server resolved the snapshot’s first greeting.

[`CharConfig.svelte:1131,1930`](../../../../src/lib/SideBars/CharConfig.svelte#L1131) resets the selected chat unconditionally. Remove the reset for assets and restrict greeting changes to chats following the main card.

The reset predates versions. Its cross-card effect is new. Review CV.

### F06 A pending version switch can strand a chat on a deleted snapshot

While the switch awaits lore confirmation, delete the last unused snapshot elsewhere and receive the update. Accepting the stale prompt wrote the deleted ID and pruned overrides. SQLite accepted the write. Resolution returned missingVersionId and the picker disappeared.

[`ChatBindingPanel.svelte:175–237,284`](../../../../src/lib/SideBars/ChatBindingPanel.svelte#L175) checks membership before the prompt. Check it again at write time and offer Latest for any pinned chat.

New with version selection. The second tab was simulated with a change feed. Review CV, C2.

### F07 A shorter history can leave the transcript empty at the latest revision

Cut a 300-row chat back to 90 rows from another tab while the observer holds a window starting at 100. The observer installed zero rows. Restoring a one-row checkpoint from a deep window did the same. A cached return showed a blank transcript and a wrong empty-send prompt. Stored rows survived.

[`server/src/data/chatStore.ts:2262–2266`](../../../../server/src/data/chatStore.ts#L2262) clamps to the end. [`chatStore.svelte.ts:8361–8367,8438–8458`](../../../../src/ts/storage/chatStore.svelte.ts#L8361) accepts the empty result as current. Fetch a bounded tail when the anchor disappears and the total is still positive.

`770b3dd63` changed detached refresh. The checkpoint control passed before `22dd2ed36`. These are two triggers of one empty-window defect. Review WCC, R04, C3.

### F08 Previous-turn suggestions survive completion after the sender closes

Start an ordinary send with saved suggestions. Simulate closing before settlement, append the new pair in SQLite and mount a fresh strip. The old buttons still sent their text and suppressed regeneration. The earlier strip cleared before dispatch.

[`Suggestion.svelte:118–133,230–238,410–434`](../../../../src/lib/ChatScreens/Suggestion.svelte#L118) defers the clear to an in-memory reservation. Invalidate suggestions on a committed turn change or bind them to the source reply.

`e15c0239b`. The existing edit and reroll backlog item has a different trigger. Closing and completion were simulated separately. Review TTR.

### F09 The evidence shortcut hides the fact needing attention

Give a common fact no remaining support. The status count was one, but its link showed nothing or just an unrelated secret. Selecting Missing evidence manually revealed the fact.

[`StructuredMemoryPanel.svelte:847–855`](../../../../src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte#L847) opens Facts without a filter. [`FactsTab.svelte:107,148–159,334–365`](../../../../src/lib/Others/StructuredMemory/FactsTab.svelte#L107) defaults to secrets and beliefs. Set the evidence filter explicitly and clear conflicting selections.

The default changed in `b1840ad55` after the plan. Review SMR, X3.

### F10 Creation forms open above the visible list

Scroll to the bottom and press New page or Add fact. Mounted desktop and narrow tabs in Chromium and Firefox stayed among the previous rows with the entire form offscreen. Scrolling to the top recovered it.

[`PagesTab.svelte:4145–4156,4285–4289`](../../../../src/lib/Others/StructuredMemory/PagesTab.svelte#L4145) and [`FactsTab.svelte:718,758–778`](../../../../src/lib/Others/StructuredMemory/FactsTab.svelte#L718) separate the button from the form. Reveal and focus the form after insertion.

Two-pane changes `9f143e9a8` and `26b580d27`. Scroll anchoring can change the offset. Review SMR.

### F11 A branch before a revelation retains the later outcome

Record a private belief followed by public confirmation. Branch at the belief. SQLite retained the later quote, visibility and certainty. A required card asserted the outcome even though only the belief event crossed. The missing-evidence flag did not prevent this.

[`facts.ts:71–73,117–121`](../../../../server/src/prompt/memory/structured/facts.ts#L71) preserves the earliest acquisition. [`inherit.ts:504–525`](../../../../server/src/prompt/memory/structured/inherit.ts#L504) copies later attributes. Rebuild unlocked fields from surviving evidence and test a real writer upgrade.

`7de7717a5`. Graded P2 after independent review because the wrong context depends on a particular fact history. Review X3, C5.

### F12 Deleting a revelation leaves its new holder informed

Ada already believes a fact, then Ben learns it in the last turn. Confirm deletion of that turn. The writer retained Ben and the next card showed him knowing it when present. No warning appeared.

[`reconcile.ts:150–166`](../../../../server/src/prompt/memory/structured/reconcile.ts#L150) and [`facts.ts:165–171`](../../../../server/src/prompt/memory/structured/facts.ts#L165) accept Ada’s surviving evidence for the whole fact. Reconcile individual holder acquisitions against surviving events.

`7de7717a5`. Unlike branching, deletion left even the evidence indicator clear. Review X3.

### F13 Undoing a scene move retains the destination link

Move between two linked places. Both reverting the move and deleting the turn restored Harbor as text while the writer and on-stage card still selected Tavern.

The scene rewind in [`pages.ts:1531–1550`](../../../../server/src/prompt/memory/structured/pages.ts#L1531) and [`reconcile.ts:673–677`](../../../../server/src/prompt/memory/structured/reconcile.ts#L673) restores text independently of the link. Restore the location and page identity together, including a transition to no page.

The location link arrived in `f8291e9f8`. Reproduced with a real local store and assembled cards. Review X3.

### F14 Merging a locked entry can join its text to the wrong owner

Merge a locked owner entry into an item with a different writer-created owner. The card rendered Ben’s protected text under Ada’s link. Two manually edited sides raised the expected dispute.

[`pages.ts:1913–1941`](../../../../server/src/prompt/memory/structured/pages.ts#L1913) takes the protected text while preferring the other link. Select the text and target as one value or ask for a choice.

`16066a7b3` and `65bfaee90`. Confirmed through typed entry parsing and retrieval. Review X3.

### F15 Branching after a merge can restore a relationship pointing to trash

Change a relationship to Robert, merge Robert into Bob, then branch before the change. The restored row pointed to absent Robert and disappeared from the card even with Bob present. A full copy retained the standing.

[`inherit.ts:188–192,296–321,373–376`](../../../../server/src/prompt/memory/structured/inherit.ts#L188) replays the old target without applying the merge redirect. Resolve historical links against the inherited pages.

Introduced with structured relationships in `442b53c06`. The later manual revert check in `877244739` does not cover inheritance. Review X3, R03.

### F16 Rewinding a converted relationship can make a memory package unrestorable

Convert a legacy relationship section after a writer change. Branch before that change or confirm its tail deletion. Both packages contained prose and structured relationships. Restore returned 400 with zero records. Unconverted and full-copy controls restored. The card also kept the later standing.

[`inherit.ts:185,245–247`](../../../../server/src/prompt/memory/structured/inherit.ts#L185) and [`reconcile.ts:649`](../../../../server/src/prompt/memory/structured/reconcile.ts#L649) bypass the direct revert guard. Normalize the historical representation before storing it. Check [`restore.ts:258–260`](../../../../server/src/prompt/memory/structured/restore.ts#L258) on the resulting package.

Residual near `SM2-D2-1` and `SM2-D2-4`, present before remediation. Direct revert correctly refused. Review DLR, R03.

### F17 Re-merging a restored page can invalidate the exported memory package

Merge Robert into Bob with a by-name relationship to Ada. Link it to Ada’s page, restore Robert and merge again. The row ID occurred twice. A route-level deletion using the second row’s ID removed the first. The mounted panel encountered a duplicate key before controls rendered. The restore parser rejected the package while the source chat remained available.

[`edits.ts:909–919`](../../../../server/src/prompt/memory/structured/edits.ts#L909) keeps the ID when linking. [`pages.ts:2073–2087,2157`](../../../../server/src/prompt/memory/structured/pages.ts#L2073) merges by target. Assign distinct stable IDs on a collision and test a complete restore.

`442b53c06`. Different from the mixed-format failure above. Review X3, C5.

### F18 Adding a holder can remove a common fact from its own required page

Put an offstage character on Always and add a common fact about that character. Adding the same character as a holder removed the fact while the page stayed required.

[`retrieve.ts:722–729,1208–1211`](../../../../server/src/prompt/memory/structured/retrieve.ts#L722) treats the holder condition as decisive. Check the subject rule separately when the same page has both roles.

Subject support in `7de7717a5`. The ordinary offstage-holder test lacks a subject. Review X3, C5.

### F19 A nonadjacent summary merge can repeat completed summary work

With Preserve Orphaned Memory on, merge summaries 1 and 3, then delete the final message of summary 2. Both background modes requested and persisted messages 4–5 again. The ordered control started at 6.

[`server/src/prompt/memory/hypav3.ts:464–479`](../../../../server/src/prompt/memory/hypav3.ts#L464) uses the last surviving memo by row order. Resume at the furthest surviving covered message in transcript order.

`7e55d00db` changed the deletion path from stale to duplicate. Nonadjacent ordering alone was already problematic. Review R01.

### F20 HypaV2 advances coverage on a reasoning-only response

At the default minimum of zero, a two-turn synthetic summary containing only a reasoning block became the next memory card and advanced to message three. Setting the minimum to one prevented that write.

[`hypav2.ts:81–90,460–502`](../../../../server/src/prompt/memory/hypav2.ts#L81) accepts the response. Require visible summary content before committing coverage.

Pre-existing beside `MEM2-DG-1`. The other summary mode’s correction is separate. Review R01.

### F21 Explicit sends can discard an unfinished reverse translation

With automatic input translation active, reopen chat from Settings after an interrupted translation and press Enter. The old main text was sent and the new original cleared. Picking a TXT file mid-request sent only its file tag. Continue during an edit sent the previous translation. An audio attachment control preserved the pending pair.

[`inputTranslation.svelte.ts:44,68–79,122–147`](../../../../src/ts/process/inputTranslation.svelte.ts#L44) relies on a mounted retry map and unchanged main text. [`DefaultChatScreen.svelte:2987`](../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L2987) changes that text for TXT. Retain translation state with the composer and validate all three explicit actions.

Residual `PIPE2-DG-2` after `f6b95580c`. Consolidated three reviewers’ remount reports. Review R04, R05, C2.

### F22 Reattaching can lose a completed plugin reply

With 20 seconds of simulated connection loss, both channel endpoints recovered the whole stream without detach. Detaching after 16 seconds replayed success alone, leaving the server waiting with just the prefix.

[`jobChannel.ts:1972–1981`](../../../../src/ts/network/jobChannel.ts#L1972) discards the text while retaining the answer. [`server/src/jobs/channel.ts:955–958`](../../../../server/src/jobs/channel.ts#L955) awaits the missing sequence. Retain the final snapshot as long as its answer can replay.

Present at base. The fixture drove both endpoints directly. Full reconnect timing was traced only. Review R09, C4.

### F23 An image sent under a rewritten role escapes the prompt budget

Use Send Chat as System and a custom profile with image input and default conversion to User. A high-detail 512×512 image cost zero in the estimate and still reached the mock adapter. The estimate was 240 against 425 available. Including the image gave 495. Both earlier counters trimmed the greeting.

[`shared/prompt/imageTokens.ts:146`](../../../../shared/prompt/imageTokens.ts#L146) runs before [`server/src/llm/request.ts:326`](../../../../server/src/llm/request.ts#L326) rewrites the role. Count the image with its effective role. Check a profile retaining the system role as control.

`0749ba9ef`, `TOKCRED-DG-1`. Deterministic text counts and local image estimate. Review R10.

### F24 An end rule can mask a dropped audio-only turn

Send only audio through a GPT-4.1 profile with an End rule in User or Character role. Chat and Responses sent the earlier history and rule to a simulated provider and accepted the answer. An unchanged system role correctly refused the turn.

[`server/src/llm/openAI/shared.ts:39`](../../../../server/src/llm/openAI/shared.ts#L39) checks after insertion and role conversion at [`server/src/llm/request.ts:576,655`](../../../../server/src/llm/request.ts#L576). Track the original turn through formatting and report unsupported media before dispatch.

Residual in `dac32c4f6`, `LLM1-DG-3`. Seven of twelve assembly cases reproduced. Review R11.

### F25 Iris drops prior dialogue on the second question at default context

A fresh 4,000-token profile sent the follow-up alone. The real prompt and 27 tools measured 4,675 tokens for GPT-4o and 4,554 with the local Gemini estimate before the question. At 8,192 tokens the previous exchange returned.

[`IrisModal.svelte:292–324,337–346`](../../../../src/lib/Others/IrisModal.svelte#L292) runs out of budget before any history. Reduce the fixed cost or signal insufficient context before sending.

`3bf0dd3b7`, `GLOBALAPI-DG-2`. Local tokenizers only. No provider rejection inferred. Review R13.

### F26 Iris strips distinguishing parts of names from replies and history

A simulated reply listing Iris (winter) and Iris (summer) became two copies of Iris on screen, in saved dialogue and in the subsequent request. The previous revision preserved both suffixes.

[`IrisModal.svelte:180–200,225–229`](../../../../src/lib/Others/IrisModal.svelte#L180) removes all parenthetical text. Restrict removal to unambiguous stage directions.

`3bf0dd3b7`, `GLOBALAPI-D1-1`. Reproduced even with ample context. Review R13.

### F27 An empty piped name runs unrelated manual triggers

With Setup and Reset defined, run a V2 start command containing /trigger Setup followed by /trigger {{pipe}}. Setup ran twice and Reset once, changing a stored score from 8 to 0. The earlier version stopped after one Setup. An explicit nonempty target ran only the chosen triggers.

[`server/src/prompt/commands.ts:255,291`](../../../../server/src/prompt/commands.ts#L255) passes an empty resolved name. [`server/src/prompt/triggers.ts:293–298`](../../../../server/src/prompt/triggers.ts#L293) selects all eligible manual triggers. Require a named target at the slash-command boundary.

`ecec93167` changed the pipe path. The separate blank input variant predates it. Review R14.

### F28 A content-only lore edit overwrites order zero

Keep the default order placeholder when editing only a lore entry’s content via V2. A valid order of 0 became 100 and displaced an entry at 50 under a one-entry budget.

[`server/src/prompt/triggers.ts:1900–1907`](../../../../server/src/prompt/triggers.ts#L1900) falls back on zero. Default only missing orders and retain a zero-order import control.

Predates `6b751ff37`. The original dollar-expansion case is distinct. Review R14.

### F29 A delayed Lua helper can abort the next button handler

Start a token count, then encounter a handled dispatch error. When the count finished during the next handler, its variable update failed with an active job signal. Each condition alone allowed the write. Real local workers reproduced this without an artificial delay.

[`server/src/scripts/workerPool.ts:421–422`](../../../../server/src/scripts/workerPool.ts#L421) limits local cancellation to successful returns. [`server/src/lua/bindings.ts:474–478,2206–2207`](../../../../server/src/lua/bindings.ts#L474) propagates the abort. Isolate cleanup of work from the completed handler.

Residual near `SCRIPTS1-D2-1`, predating `f74b8bd85`. Review R14.

### F30 A module lore round trip rewrites literal character text

Convert a character to a module, download its lore entries, then import into an empty module. Literal `<char>`, `<user>` and `@@end` in description, greeting and notes became macros or a depth directive. Direct conversion preserved them.

[`interchangeability.ts:82,101,114`](../../../../src/ts/interchangeability.ts#L82) omits the version marker. [`ModuleMenu.svelte:191–198`](../../../../src/lib/Setting/Pages/Module/ModuleMenu.svelte#L191) treats the rows as legacy. Mark newly generated entries at creation.

`8955ccd13` changed the lore picker. The separate module archive path already had the problem. Review R16.

### F31 Whisper Local stops when opening the browser cache fails

In a fresh tab where Cache Storage exists but opening it fails, selecting a WAV triggered an alert before any model pipeline was created. The earlier library read continued uncached. A missing cache API still works.

[`PlaygroundSubtitle.svelte:428`](../../../../src/lib/Playground/PlaygroundSubtitle.svelte#L428) awaits [`src/ts/process/transformers.ts:34`](../../../../src/ts/process/transformers.ts#L34). Continue uncached on this initialization failure and test both absence and rejection.

`3edae13fb`, `MEDIA-E2-3`. Simulated I/O failure and local library controls. Review R17.

### F32 A cancelled touch crop can submit a smaller region

On a tall image in mobile Chromium, a 140×100 gesture became a 14×10 source region when scrolling cancelled the pointer. The Translate button stayed active. Pressing it separately submitted the fragment. Keeping the gesture on the canvas produced the full selection.

[`PlaygroundImageTrans.svelte:366–401`](../../../../src/lib/Playground/PlaygroundImageTrans.svelte#L366) retains an unfinished rectangle. Cancel the selection or finish only on a valid release.

The source crop predates `3de003417`. The older code stretched the same fragment. No physical device or live model. Review X4, R17.

### F33 Dragging the bottom portrait handle down shrinks its height

With a non-inlaid portrait in classic layout, drag down 30 px at constant X. Both mounted mouse and touch probes changed height from 100 to 70. The parent revision gave 130.

[`ResizeBox.svelte:32–35`](../../../../src/lib/ChatScreens/ResizeBox.svelte#L32) reverses the Y delta despite the top anchor. Restore the earlier sign and correct [`ResizeBox.test.ts:24–36,`](../../../../src/lib/ChatScreens/ResizeBox.test.ts#L24) which asserts the reversal.

`08bedaf0e`, `UI1-E3-3`. Review R19.

### F34 A nested name macro inside a hidden comment can activate lore

In an edited reply, put {{user}} inside a multiline comment before the newline and a location name after it. The next assembled prompt included that location’s lore and the writer selected its page. Using a literal name instead suppressed both. Direct retrieval saw the already parsed text.

[`shared/lore/activation.ts:184`](../../../../shared/lore/activation.ts#L184) and [`server/src/prompt/memory/structured/pages.ts:232`](../../../../server/src/prompt/memory/structured/pages.ts#L232) stop at the inner closing braces. Match the comment boundaries used by the evaluator.

Residual at base and after `3b4450ea5` and `2bc68e500`. The observed effects were limited to lore and writer selection. Review X1.

## P3

### F35 A Bash line continuation loses multi-guide usage counts

Split the command immediately after docs:read with a backslash and newline. The CLI printed identical output. Synthetic transcript counts fell from four to one, losing all three headings.

[`util/guideReads.mjs:103–107,154–169`](../../../../util/guideReads.mjs#L103) interprets the continuation as an argument. Normalize it before parsing.

The parser issue predates the new multi-guide syntax in `d6dbb04c8`. Actual guide reads work. Review DWS.

### F36 Temporary plugin loading can report success while plugins stay off

During a plugins-off recovery start, choose Load until reload on a plugin already disabled for this device. Settings simultaneously reported success and that plugins were off. No runtime started. The preference was unchanged.

[`PluginSettings.svelte:705–717`](../../../../src/lib/Setting/Pages/PluginSettings.svelte#L705) and [`devicePlugins.ts:142–150`](../../../../src/ts/plugins/devicePlugins.ts#L142) treat the skipped load as completion. Disable the action for that startup or display its actual status.

Limited to the reproduced settings discrepancy. A skipped load differs from the accepted late registration case. Review DPO.

### F37 Dismissing fallback notes hides the main card’s notes

Dismiss notes while a pinned snapshot is loading or after it fails. On an unpinned chat the same notes were hidden. With a loaded snapshot the control passed. The text remained intact.

[`DefaultChatScreen.svelte:333–344,3288–3298`](../../../../src/lib/ChatScreens/DefaultChatScreen.svelte#L333) uses object equality while [`characterVersions.svelte.ts:505–515`](../../../../src/ts/storage/characterVersions.svelte.ts#L505) can return the head. Decide persistence by the pin.

`df0954fe1`. Reproduced with mounted controls. Review CV.

### F38 Show more can leave the page count unchanged

Select page 401 of 405 through a filter, return, clear the filter and press Show more. The list stayed at 401 rows. A second press recovered.

[`PagesTab.svelte:584–585,4353–4360`](../../../../src/lib/Others/StructuredMemory/PagesTab.svelte#L584) advances a 200-row counter below the displayed limit. Advance from the visible count.

`cd25eaf49`. Reproduced at selections 400 and 401. Review SMR.

### F39 Reverting a deletion can reconnect a relationship to trash

After a writer deletes a link, merge the target into a different character. Reverting the deletion restored a disabled link to the trashed character beside the valid one. The surviving relationship remained intact.

[`pages.ts:1483–1499,2165–2195`](../../../../server/src/prompt/memory/structured/pages.ts#L1483) records blockers for live rows. Check the target of a historical deletion before offering revert.

Pre-existing. The in-process route and the mounted panel both reproduced it. Review R03, C5.

### F40 A second dialog removes Cancel during a stalled download

Pause a backup or history stream between chunks and dismiss an unrelated error. The real alert queue closed the progress display with the stream still active. The next chunk restored Cancel.

[`streamToFile.ts:38–45`](../../../../src/ts/drive/streamToFile.ts#L38) and [`alertQueue.ts:185–189`](../../../../src/ts/alertQueue.ts#L185) lose the action while waiting. Restore it on dismissal until transfer completion.

Residual in `BACKUPHUB-DG-1`. Synthetic response and file writer. Review R08.

### F41 Bulk inlay reads postpone renewal of an unsent attachment

Hold an attachment and open Inlay Explorer at minutes 20 and 45. Targeted renewal occurred at minute 90 for a 60-minute lease. No deletion was observed.

[`inlays.ts:255–257,358,1021`](../../../../src/ts/process/files/inlays.ts#L255) records bulk reads as claims. Distinguish listing from renewal.

Pre-existing before `213af2ac4`. Local timer probe. Other references and grace periods still apply. Review R08.

### F42 Bulk deactivation repeats the owner scan for new rows

Turn off a folder of newly authored rows without IDs. The mounted probe counted 2,460, 8,100 and 28,980 reads at 40, 80 and 160 rows respectively. All values were saved.

[`LoreOverrideList.svelte:83–90,256,305–310`](../../../../src/lib/SideBars/LoreBook/LoreOverrideList.svelte#L83) invalidates its index on each new ID. Assign IDs before building the bulk lookup.

Residual cost in `LOREOOC-E1-1`. Counts measure reads, not elapsed user time. Review R16.

### F43 Clearing image translation JSON can leave old pixels visible

After Auto translation, switch to Manual and erase the result. Firefox and WebKit kept the translated pixels when the field disappeared. Inline Chromium recovered. A font edit restored the source.

[`PlaygroundImageTrans.svelte:254–257,375–378`](../../../../src/lib/Playground/PlaygroundImageTrans.svelte#L254) removes the editor before change can redraw. Clear the overlay as the bound result becomes empty.

The mode-switch path changed in `3de003417`. Subsequent manual requests used the original pixels. Review R17.

### F44 The preset comparison misses two effective prompt settings

Copy a preset and change the Author Note default or the original-role toggle on a Chat card. Card and Raw both reported no differences in mounted probes. A plain role change was visible.

[`PromptDiffModal.svelte:393–412`](../../../../src/lib/Others/PromptDiffModal.svelte#L393) omits fields editable at [`PromptDataItem.svelte:449–462`](../../../../src/lib/UI/PromptDataItem.svelte#L449). Include both in comparison and raw projection.

Present before `128288cb5`. Limited to comparison, so graded below a wrong write. Review R18.

### F45 A Vibe picker selection can send a different encoding

Select zero where zero and one exist. Request assembly used one. An accepted numeric string such as 0.25 could instead omit the reference. A numeric 0.25 worked.

[`stableDiff.ts:427–439`](../../../../src/ts/process/stableDiff.ts#L427) uses a truthiness fallback then strict equality. Normalize the value and preserve zero.

Pre-existing at `6bcf6d225`^ and current. Local request assembly only. Review R18.

### F46 A touch ending just inside a dialog can dismiss it

A short mobile Chromium gesture began on the backdrop and ended inside the panel. The dialog still closed, potentially losing unfinished selections.

[`backdropDismiss.ts:13–24`](../../../../src/ts/gui/backdropDismiss.ts#L13) checks the release event target, which can remain the backdrop during pointer capture. Verify the release location.

The `a6ab0ff8c` fix is incomplete for touch. Synthetic browser gesture. Review X4.

### F47 Manage can miss a required-page token warning after a greeting edit

In a short chat change a greeting to mention a relationship and reopen Manage. The server charge changed without a chat or memory revision. The mounted panel reused the prior count until Refresh.

[`PagesTab.svelte:1253–1284`](../../../../src/lib/Others/StructuredMemory/PagesTab.svelte#L1253) omits the greeting from cache validity. [`server/src/routes/structuredMemory.ts:284–315`](../../../../server/src/routes/structuredMemory.ts#L284) can use it when choosing relationship lines.

`6e9727c14`. Synthetic route and mounted fixtures. Review R03, C6.
