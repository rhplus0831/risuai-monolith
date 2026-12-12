# Test Suite Audit · 2026-12-13

The review started from `1cff4f398`, the approved plan on top of `dev` at `09ca6429e`. The product and test files were
identical at those two revisions. The integrated code under test is `c156e713a` on `test-audit`. The report, indexes and
plan close-out follow it.

A green baseline concealed two ways to miss failures. A file could turn green without rerunning the failed test, and
changing a UI control could select no browser spec even though a spec drove it. Both were reproduced. The review also
found tests that checked the wrong outcome, shared state between cases, a chat-history download that cleared another
operation's progress and Cancel button, and two paths that kept deleted character data in memory.

## Review coverage

| Kind             | Initial | Unchanged | Edited | Retired | Added | Final |
| ---------------- | ------: | --------: | -----: | ------: | ----: | ----: |
| Vitest           |     899 |       451 |    444 |       4 |     2 |   897 |
| Playwright       |      33 |         5 |     28 |       0 |     0 |    33 |
| Supporting files |     199 |       124 |     71 |       4 |    33 |   228 |
| Total            |   1,131 |       580 |    543 |       8 |    35 | 1,158 |

Every inventoried Vitest file and Playwright spec received a recorded review. The inventory spans 57 owning guides. The
support set includes fixtures and helpers under test directories, browser drivers, test setup, selection, reporters,
validation and related CI and build tools. Product code was traced where a tested behavior depended on it. This was a
bounded review of tests and their consumers. It did not assign a coverage percentage to production code.

### Reading the evidence

Start with the [verification results](#verification) for the final selections or
[remaining decisions](#remaining-decisions-and-limits) for open questions. The four tab-separated tables have a header
row. Use the recorded revision with `git show <revision>:<path>` for an anchor, and `git show <commit>` for the
integrated patch. Locations describe the named snapshot, so rows remain usable after moves or deletion.

- [File inventory](test-suite-2026-12-13/files.tsv) includes all 1,131 starting paths plus 35 additions. `F` rows record
  the first inspection and `A` rows describe additions. The first inspection flagged 384 files as candidates. The other
  747 also have a review note. The last columns track final ownership, lines and the last integrated edit. A later
  cleanup or shuffled failure can affect a file whose first review found no issue.
- [Initial findings](test-suite-2026-12-13/findings.tsv) follows 352 leads from the original review through a separate
  verifier, the affected consumer, the check or fault, the result, its limits and the integrated commits. Both location
  columns refer to `1cff4f398`. An inspection describes a read of the caller or comparison of fixtures. A fault
  describes a temporary change to a disposable copy. Permanent checks live in the patches. A successful temporary
  experiment does not imply that the suite enforces its counters.
- [Supplementary checks](test-suite-2026-12-13/follow-ups.tsv) records 123 pilot, shared-fixture, order, integration and
  follow-up checks with individual anchor revisions. A repeated issue may appear here with another way to exercise it.
  Several rows can share a patch, and a patch may address more than one failure mode. The two tables cannot be added to
  obtain a defect count.
- [Browser selection](test-suite-2026-12-13/browser-selection.tsv) compares 88 isolated changes before and after the
  final selector repairs. The [selection review](#rechecking-browser-selection) explains the inputs and the control.

Sol readers split the initial inventory into 76 review groups. There were 24 reader aliases and 26 work agents plus the
coordinator in the verifier and implementer column. Each initial lead has a different reader and verifier. Verifiers
checked the contract before making changes. The evidence-review alias identifies who reconciled the record and can
overlap the initial reader. Other readers checked the integrated changes, especially discarded assertions, cleanup order
and shared defaults. A final comparison with Git checked 2,289 file line counts across the two revisions, all 950 test
and consumer locations, each last edit and the ancestry of every listed patch. Together the two tables reference all 373
commits that changed code between the review baseline and the tested revision, plus a documentation commit updating
fixture instructions (`4d46ecded`).

### Rechecking the preceding cleanup

The preceding cleanup (`09ca6429e`, parent `5cc8fd03c`) touched 174 paths. Its 168 surviving Vitest files, including the
six new split files and the renamed Claude request suite, are all in the inventory. Reviewers flagged 92 of the 168
files on first inspection. There were 102 leads anchored in this subset. File overlap alone cannot tell when a defect
was introduced.

The other six paths were two documents and four retired suites. The local-network cases moved to
`shared/tests/localNetwork.test.ts`. The compressed preset limits moved to `src/ts/storage/tests/presetIds.test.ts`,
including exact and one-byte-over checks for three codecs and a multi-chunk case. The two server chat store files
transferred chained metadata edits to `chatStore.meta.test.ts` and upgrade, restore and rollback cases to
`chatStore.test.ts`. SQL statement counts, planner choices and private serialization calls were left out of the behavior
checks.

One externally visible result had been lost along with a query-count assertion.
`server/src/tests/chatStore.work.test.ts` at `5cc8fd03c` required a refusal when a candidate selection targeted an
absent message. The surviving cases exercised a missing candidate on an existing row or a row no longer eligible for a
switch. Returning early for an absent row passed all 397 tests across the nine related suites. The new case in
`chatStore.messages.test.ts` removes a real reply first, uses the current chat revision and checks the separate
`selections` receipt, the unchanged revision and the stored chat. It rejects an omitted result, a false success, a
version bump and an incorrect missing-text target. All 398 related tests passed after restoration (`5bbff097c`).

### Triage

The initial priorities were 132 P2 and 220 P3. Reviewers put missed failures and significant protection or isolation
gaps ahead of lower-impact accuracy, readability and cost concerns. Priority records the initial concern. The verdict
describes what survived independent checking.

| Verdict     | Leads | Interpretation                                                                    |
| ----------- | ----: | --------------------------------------------------------------------------------- |
| Confirmed   |   332 | The specific gap or maintenance problem was present.                              |
| Narrower    |    14 | Only part of the concern held, or a more precise check was appropriate.           |
| Intentional |     3 | The behavior was deliberate. A title, comparison or measurement could still help. |
| Covered     |     2 | Another test or repair already protected the behavior.                            |
| Disproved   |     1 | The proposed fault already failed. A different fault revealed a gap.              |

The action is separate from the verdict. There were 348 `changed` rows, three `limited` rows and one `overlap`. For
instance, `structured5-2` initially suspected a skipped second jump. Closing the chat already exposed that fault. Always
selecting the first citation passed 55 tests, so the new check verifies the second citation. The three limited rows
cover the historical comparison in `projectionBindings.writeBoundaries.test.ts`, the cost of summary replay and tab
token cache retention. Their behavior checks stay in the suite. See
[measurements and controlled comparisons](../../measurements/toolchain/test-suite-2026-12-13.md) for the cost evidence.

## What changed

### Execution, selection and replay

- In the retry pilot, one failing file was run again with the target skipped. The old command and its replay returned
  success. Recovery now requires an unambiguous passing task, including the declaration location when available, the
  original selection and a clean process exit. A skipped original beside a passing sibling, swapped duplicate titles, a
  missing result, an interrupted child or a retry with a different collected count cannot silently replace the failure.
  Genuine recoveries print a `FLAKY` summary and write one JSONL entry per recovered failure with its original message
  line. The wrapper keeps name and line selection under a custom root and retries one already-selected shard file in
  isolation.
- At `247b836e3` the full collection contained five pairs of rows with the same title and declaration within a file, one
  pair in each of five files. Examples included two nested message objects displayed alike and two card scenarios
  truncated to the same prefix. The five `NAME-` rows record the repairs. Independent comparison of syntax trees and
  Vitest output confirmed that the 147 cases in those files kept their inputs, callback bodies, order and IDs. Twelve
  row labels changed.
- An allowed selection that executes no test prints `EMPTY`. A missing file normally still fails. A global teardown can
  throw after Vitest hands its reporter a passing result. The wrapper waits for exit before printing and caching the
  verdict. With both an assertion and a shutdown failure, the original exit remains 1 even when a file would pass in
  isolation. Tests exercise real Vitest children, partial output lines, the first invocation and cache replay. See
  [the wrapper](../../../structure/test-harness.md#test-wrapper).
- The browser pilot mapped Suggestion controls to `perChatSends.spec.ts` and Structured Memory Pages to
  `structuredMemoryUi.spec.ts`. Undoing the three new coverage declarations broke all 20 added selection cases.
  Additional probes covered deleted extensionless imports, fallback resolution and the server entry point. The latter
  selects all 33 specs. A separate check found that a measurement driver could write into a supplied save directory. The
  [browser harness](../../../structure/playwright-harness.md) now isolates the store and diagnostics paths and checks
  that its own server has actually bound the port before using it (`browser5-1`).
- Five entries under Test tooling in the original issue inbox were resolved. Three involved reactive message positions,
  retry results and browser selection. The remaining two concerned a removed TTS key in the boot cache driver and a slow
  successful HTTP response. The latter now has checks on either side of the 5,000 ms reporting boundary. Six other
  entries closed across the inbox, including the misleading storage setup comments in `QA-FIXTURE-NOTES`.

### Rechecking browser selection

A broad change masked another gap. The diff from `dev` selected every spec. The single commit that fixed boot memory
retention (`f2e307874` to `59603ff39`) changed just `src/main.ts` and a guide. That comparison selected nothing and the
wrapper exited 2. The HTML entry launches the snapshot read and app mount on the Playwright stack. `e1c9e36a3` includes
all three startup files in the same rule as the server entry. Each file by itself now selects all 33 specs.

Reviewers traced the primary actions in all 33 specs back to their controls. For 25 specs, at least one relevant source
change could omit the test. For example, Storage could open the capture dialog and recover a deleted chat, yet a change
to `newChatFromCapture` did not select the recovery case. In another spec the page read the notice state, while a real
OK button called `acknowledgeTerminalNotice`. The selector used the names imported by the page and excluded the spec for
an edit to the button handler.

The repairs (`252c570b6`, `b38330c14` and `bbcdb1662`) name the relevant source paths beside the actions in the specs.
The selector already understands these comments. The group of tests in `util/agentE2e.test.ts` grew from 20 to 77 UI
paths. It checks that each required spec is included and that the change selects fewer than all specs, even with a
second file of the same name and an unrelated changed export. Three more tests cover startup. The revised descriptions
in `c156e713a` make the inclusion rule explicit. All 77 cases kept their task IDs and results after the title change. A
comparison of the parsed TypeScript with comments omitted found identical executable statements in all 33 specs from
`59603ff39` to `c156e713a`.

The first check passed each path to `selectSpecs` without file versions. Of 114 expected path and spec pairs, 111 were
missing. Two more gaps surfaced when the wrapper could read a diff. In B72 and B76 the change touched no declaration, so
the selector discarded the page imports for `alert.ts` and `globalApi.svelte.ts`. Edits to the actual notice handlers
and image reader reproduced the omissions in B83–B85. The remaining pair, the notice component itself, served as a
control.

The [browser selection table](test-suite-2026-12-13/browser-selection.tsv) compares the actual wrapper and Playwright
collection at `59603ff39` and `c156e713a`. Each row isolates one change, with paths to specs relative to `e2e/`. A dash
denotes an empty set or no function filter. Each side used a temporary Git tree as the comparison revision, leaving the
checkout intact. Rows B01–B82 add only a comment in the comparison tree. B83–B88 insert `void 1;` in the named function
there. The command in each worktree was `pnpm --silent test:agent --e2e --e2e-since=<tree> --list --force` inside a
loopback-only network namespace. These list commands do not execute the browser scenarios.

| Isolated comparisons | No selection, exit 2 before | Incomplete selection, exit 0 before | Complete before | Complete after |
| -------------------- | --------------------------: | ----------------------------------: | --------------: | -------------: |
| 79 UI paths          |                          72 |                                   6 |               1 |             79 |
| 3 startup paths      |                           3 |                                   0 |               0 |              3 |
| 6 function changes   |                           3 |                                   3 |               0 |              6 |
| Total                |                          78 |                                   9 |               1 |             88 |

Across those 88 pairs, Playwright retained every previously collected test and included every required spec. Individual
UI paths selected between one and eleven specs. The sample deliberately targets suspected omissions and includes a
positive control. It cannot estimate how often omissions occur in ordinary work. Automatic selection still relies on
named behavior. Review unmatched files when adding a new action.

### Protected outcomes

- **Chat storage.** Subscribe to a missing message ID, insert it into the middle or tail, and require the observed
  position to change from −1 to 1 or 3. Omitting either invalidation leaves the subscriber at −1. For a mixed record,
  chat and order save, the check derives its deadline from the actual UTF-8 body, then verifies stored values and
  recovery. A separate multibyte case requires the 4 MiB packing target to produce a two-plus-one split. Equivalent
  extra serialization affects cost without changing those results.
- **Persistence and recovery.** Checks exercise restore rollback across the chat, order and memory tables, a facts-only
  history round trip, missing revisions, conflict recovery, active drafts, and partial backup and restore failures.
  Examples include `history-1`, `history-2`, `STORE-4`, `STORE-6` and `CROSS-SERVER-6`. The history export contention
  case establishes a commit during preparation before the copy worker reads it. It makes no claim of a collision inside
  a SQLite statement.
- **Generation and cancellation.** The stalled-provider test holds a real stream and controls the checkpoint clock.
  There is no checkpoint at 2,999 ms and one at 3,000 ms. Both 2,750 ms and 3,250 ms variants failed. This case moved
  into the fast gate. Other cases verify the current owner after a wait, one saved partial reply after Stop, draining
  callbacks when an observer fails and settlement before teardown.
- **Browser and tooling.** A reload must reattach to the live job while the provider still holds the reply. The observer
  in records and checkpoint tests must remain the same document. Drivers now verify their data, including the current
  character cache, thumbnail responses and the live-update observations collected after setup. Startup and failure tests
  use temporary stores, handle collisions with another listener, and close acquired resources on setup errors.

### Product changes

Before `424da9635`, the capture download wrapper cleared the global alert on every exit. The stream writer already
clears its own wait by identity. Tests with the real alert queue and stream writer reproduced disappearance of a
different operation's wait and Cancel button after failed fetches and writes. Removing the unconditional clear in
`src/ts/checkpoints/chatHistory.svelte.ts` preserves the newer wait. Success, cancellation and failure paths still clean
up the download's own wait.

Commit `f937c6ffb` moves the existing fatal monitor into `installFatalDiagnostics` in `server/src/diagnostics/log.ts`.
The server entry and isolated child tests use the same registration. The journal change is a comment. The permanent
tests cover an exception, a rejection and stalled asynchronous writes. In a separate check at `247b836e3`, a fresh local
`server/src/main.ts` process received a synthetic throw or rejection after it announced its isolated store. Both exited
1 with one matching runtime event, no message text in the event and a matching state byte count. Removing the startup
call in a temporary entry still gave exit 1 and lost both events in their respective runs.

Two changes release deleted character data in a running tab. After three large characters had been created and deleted,
the last one's lore was still reachable through a cached record wrapper. `f2e307874` releases its targets before
dropping the canonical node. A new case checks that reading or writing an old list entry still fails after replacing a
character and adding its ID back with an undefined slot. A separate path kept the initial records alive through a
stylesheet listener and the boot promise. `59603ff39` clears the entry's reference once the app has taken the read or
the import chain fails. The app still mounts without waiting for the snapshot.

The original check for the booted card passed while that card was still retained. Selecting it had released a different
card. `dbb73485b` keeps both size limits and checks each generated payload against a surviving control in the same
document. The [heap comparison](../../measurements/toolchain/test-suite-2026-12-13.md#deleted-character-data) includes
the old build, isolated changes, the final run and the limits of the detector.

### Shared preparation and removals

- Typed factories now supply matching empty module readers, parser doubles and import adapters. A syntax-tree comparison
  accounted for 224 registrations across 122 client suites. The affected run passed 2,877 tests. Vitest registration
  remains file-local, and suites with different behavior retain their overrides. The storage adapters and common parser
  defaults have separate owners.
- The chat store suites share setup and serialized save submission, while the binding harness keeps its own callers. The
  native select helper replaced 21 further copies of the happy-dom workaround. Removing its selected-option lookup broke
  three mounted consumers. Page setup and loopback provider lifecycle are shared, with 14 specs using the provider.
  Seven tool suites share a temporary-tree builder. Before and after manifests matched for 117 trees containing 722
  files.
- Four Vitest files were retired. The distinct chat row scenarios moved into `Chats.rows.svelte.test.ts` (`e602931e2`).
  The source-hold cases joined `LazyFileSrc.test.ts` (`5a4f158e1`). Remaining MCP cases went to their tool-call store
  and library suites (`04faa303c`). The forwarding experiment and its four support files were removed after mapping all
  12 cases (`94668e033`). See the [forwarding comparison](#forwarding-comparison) below. The two new suites are
  `server/src/tests/waitFor.test.ts` and `util/playwright/tests/stack.test.ts`.

### Forwarding comparison

The forwarding experiment used prototype components and a root proxy. Reviewers mapped the following live checks before
retirement. Storage suite names refer to `src/ts/storage/tests/`.

| Former cases                                                   | Protection retained                                                                                                                                                                                          |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1–3 · Temperature, nested text, missing parents and aliases    | `settingWrappers`, `settingsViews`, `presetViews` and `personaViews` edit the live selected records.                                                                                                         |
| 4 · Snapshot fields and enumeration                            | `presetViews` and `personaViews` check the selected plain data. Enumeration of the removed prototype proxy has no live consumer.                                                                             |
| 5–7 · Number edits before a switch and native select behavior  | `settingWrappers` drives the mounted controls, changes selection within a flush and checks values and notifications. Deferring a numeric write broke the live case.                                          |
| 8–9 · Replacing a collection and reading a fallback            | `presetViews`, `personaViews` and `settingsViews` check same-ID replacement and reads from derived state.                                                                                                    |
| 10–11 · Framework negative control and writes without a target | The framework-only example was retired. `settingsViews` checks live fallback and untracked writes. All three view suites cover absent targets.                                                               |
| 12 · Edit, switch, serialize and reload                        | `e2e/presetSelection.spec.ts` checks the saved Max Response Size after a hotkey switches presets while the field has focus. Another case verifies that each tab and client keeps its selection after reload. |

## Verification

The comparison used Linux, Node 24.21.0, pnpm 10.34.1, Vitest 5.0.5, Playwright 1.63.0 and system Chrome 159.0.8154.58.
The initial normal run already passed. The audit recorded failures from separate fault and order probes, then reran
restored code. Timings and the scope of each selection are in the
[measurement report](../../measurements/toolchain/test-suite-2026-12-13.md#integrated-runs).

| Selection     | Baseline `1cff4f398`                                                         | Integrated `c156e713a`                                 |
| ------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------ |
| Fast gate     | 17,577 passed, 68 skipped or filtered across 899 files                       | 17,770 passed, 65 skipped or filtered across 897 files |
| Fast and slow | 17,642 passed across the gate and a separate 65-pass slow run, three skipped | 17,834 passed, one skipped across 897 files            |
| Browser       | 92 passed across 33 specs                                                    | 95 passed across 33 specs                              |

The initial and final runs in this table reported no failures or unhandled errors. Passing diagnostics on stderr were
counted separately by the wrapper. The integrated bare gate selected both sides and showed no recovery warning. The fast
and slow run disabled wrapper retries. The initial browser pilot also ran the two named specs directly, with all nine
tests passing. On the integrated tree, changed-file selection since `dev` listed all 95 tests, including both pilot
paths. The forced browser run independently requested all specs.

```sh
# Initial selections
pnpm --silent test:agent --whole --force --no-rerun
pnpm --silent test:agent --tags-filter=slow --maxWorkers=2 --force --no-rerun
pnpm --silent test:agent --e2e --all --force

# Integrated selections
pnpm check
pnpm format:check
pnpm check:tests
pnpm check:docs
pnpm --silent test:agent
pnpm --silent test:agent --all --force --no-rerun
pnpm --silent test:agent --e2e --e2e-since=dev --list --force
pnpm --silent test:agent --e2e --all --force
pnpm build
```

The local CI script (`CI=1 npm_config_offline=true ONNXRUNTIME_NODE_INSTALL_CUDA=skip bash util/ci/check.sh`) passed all
seven steps on `247b836e3`, `59603ff39` and `c156e713a`. It used the frozen lockfile, forced all four type-checking
programs, checked formatting, inventory and docs, ran Vitest directly, and built the application. The final direct
Vitest run reported 17,770 passes and 65 filtered or skipped tests. The build compressed 282 files. Vite reported
non-blocking warnings about browser compatibility, dynamic imports and chunk size.

### Order and load

The first fast run with test order shuffled at seed `1213` exposed 48 failed tests and a module or suite error across 22
of 896 files. Examples were a held cancellation callback, timers and state surviving a fixture, a stale selection and a
cold worker. Rerunning those 22 files after repairs passed 626 with nine filtered. A different seed exposed plugin
permission state left in a prior chat. In the slow tier a regex timeout could leave a worker slot cold. The repaired
test warms both slots for the reservation case and starts the refusal cases cold, where each unintended spawn is
visible.

The complete fast gate passed at seed `20261213` (`cc30d5b0f`). The full fast and slow selection passed at seeds `1213`
(`23f4ae207`) and `78121` (`f4fb2828b`) with 17,768 passes and the CBS skip. Recording all task names on `247b836e3`
reproduced those successful order checks with seed `1213` and 17,772 passes plus the CBS skip. After the row edits,
shuffling both files and tests with seed `20261213` on `126966e92` gave the same counts. The final file and test shuffle
at seed `1213` passed 17,834 tests with one skip. An additional reporter collected locations and IDs across all 897
expected files. No two tests within one file shared a full title. This also held for suites, counted separately. All
17,835 tests and 2,353 suites had locations and distinct IDs within each group.

Two focused overload runs at `ba74441a1` each passed all seven selected tests with 36 filtered. They used the usual
timeouts, three workers and eight busy processes on the same CPU. The selection covered queuing, maintenance refusal, an
admitted removal, a provider deadline and held output delivery.

```sh
pnpm --silent test:agent --all --force --no-rerun --sequence.shuffle.tests --sequence.seed=1213 --maxWorkers=12
pnpm --silent test:agent --all --force --no-rerun --sequence.shuffle.tests --sequence.shuffle.files \
  --sequence.seed=1213 --maxWorkers=12 --includeTaskLocation
pnpm --silent test:overload --runs 2 server/src/tests/{backups.snapshots,providerFetch,promptTail.delivery}.test.ts \
  -t 'queued behind another|answers 503 with Retry-After|asset removal admitted|allows thirty minutes|holds and sends nothing|held completion delivery'
```

### Rechecking display names

Vitest formats the case name at collection time. Reviewing the source title alone missed a truncated substitution and
nested objects with the same displayed value. The following check of the five affected files returned five groups at
`1cff4f398` and none at `126966e92`. All 147 tests passed in both selections. Omit the paths to check the current full
suite. The JSON reporter is an additional observer. Force the run because replaying the wrapper cache does not
regenerate the JSON file.

```sh
(
  set -eu
  results=$(mktemp)
  trap 'rm -- "$results"' EXIT
  pnpm --silent test:agent --all --force --no-rerun --includeTaskLocation \
    --reporter=json --outputFile="$results" \
    src/ts/charactersImportChat.test.ts \
    server/src/tests/chatHistoryStore.test.ts \
    server/src/tests/triggerRuntime.valueLimits.test.ts \
    src/lib/Setting/Pages/MemorySettings.hypaV3Export.test.ts \
    server/src/prompt/memory/structured/card.test.ts
  jq -c '.testResults[] | .name as $file | .assertionResults |
    group_by(.fullName)[] | select(length > 1) |
    {file: $file, title: .[0].fullName, lines: map(.location.line)}' "$results"
)
```

A repeated title warrants inspection. A distinct source location can still disambiguate two tests on retry. This check
also cannot detect a single row that silently changes its inputs between runs.

### Browser timeouts

At `247b836e3` and `126966e92`, full browser runs passed 91 of 92 tests. The same 300-second case ran out of time in
Translation on the first run and while reopening the embedding playground on the second. The latter trace showed a
redundant navigation starting 297.45 seconds after the first browser action.

Commit `44880b8c1` split Voice, Image, Memory and Translation into separate sessions with the usual 120 seconds each.
Each exercise still checks replacement and clearing in separate reloaded documents. The embedding playground reselects
the model on the loaded page. A source comparison accounted for all 16 field exercises, the links to their owners,
cleanup and the separate character TTS case. All five tests passed in 2.5 minutes, then in 2.8 minutes on four CPU
cores. The longest in the latter run took 54.4 seconds. The split accounts for the three additional browser tests in the
final count.

### Browser drivers

A separate pass at `59603ff39` used local mock providers, synthetic records and the Linux loopback-only network from
`util/playwright/offline.sh`. The production checks shared a fresh build from that revision. For each production run,
`startMeasurementServer(6490)` created a new temporary store. The driver received that server’s URL through `--base` and
the launcher called `stop()` on exit. The dev checks used the drivers' isolated development stack. No application,
server or standalone driver code changed between this build and `c156e713a`. Later edits were confined to the selector,
its Vitest cases, spec comments and the browser guide. The
[build comparison](../../measurements/toolchain/test-suite-2026-12-13.md#production-builds) accounts for generated asset
names and metadata.

| Driver                 | Development                  | Production build |
| ---------------------- | ---------------------------- | ---------------- |
| `checkLiveUpdates`     | 50/50                        | —                |
| `checkBootCache`       | 43/43                        | —                |
| `checkJobProtocol`     | 4/4 cases and outbound check | —                |
| `checkServerSend`      | 18/18                        | 17/17            |
| `checkServerTrigger`   | 9/9                          | 9/9              |
| `checkServerButton`    | 8/8                          | 8/8              |
| `checkServerJobMatrix` | 34/34                        | 34/34            |
| `checkLazyChatsSmoke`  | —                            | 26/26            |
| `checkRecordsSmoke`    | —                            | 12/12            |

A dash means this pass did not run that driver against that target. The two send modes make different checks. The
production case verifies reattachment to the live stream. In the earlier records smoke, first-boot setup could leave a
pending local draft. Reusing that context after seeding a newer value could block the first editor with a recovery
prompt. The test now separates the setup document from the two observing editors. The browser suite also completed the
previously unrun slot-diagnostics step in `structuredMemoryUi.spec.ts` through the Manage view.

All eight changed measurement drivers ran with the same network isolation. `measureBoot` passed 64 checks with `RUNS=1`
and the default scenarios. `measureCharacters` passed 5, `measureRecords` 6, `measureChats` 9, `measureFileSources` 40
and `measureTransformLua` 4. `measureRenderWork` completed all six scenarios with `ROWS=30`. The default `measureHeap`
comparison ran all 11 steps and passed 26 checks with `HEAP_ANALYZE_MB=4096`.

The long-chat check observed 2,000 loaded rows reduced to 150 during streaming at the bottom, and 600 retained while
scrolled up. The file-source check covered both service-worker modes and 100 fixture avatars among 121 catalog rows. Its
thumbnail step requires a build with the current catalog groups and thumbnail version. See
[the driver guide](../../../structure/playwright-harness.md) for prerequisites and scope.

## Remaining decisions and limits

- The one skipped case in the all-tests run proposes different grouping for mixed `tis` and `or` in CBS. The other
  [CBS compatibility question](../../../backlog/open-decisions.md#cbs-compatibility) concerns the
  [advertised colon alias](../../../backlog/known-issues.md#cbs-renderingruntime). `{{:}}` currently stays literal.
  `{{dec}}` and `{{displayescapedcolon}}` produce a colon. Changing either behavior could alter existing cards. Two
  earlier ChatML skips now run against the matching server behavior.
- Vitest cannot distinguish a single parameter row whose input changes behind an identical ID, location and display
  name. Keep rows stable and use distinct titles. A native Vitest retry after a timeout can inherit an aborted signal,
  so a poll can continue through that retry's asynchronous teardown. The wrapper uses a fresh process for a file retry.
  See the [test rules](../../../structure/test-harness.md#test-rules) and
  [polling limit](../../../backlog/deferred-work.md#test-suite-audit).
- The combined-failure safeguard uses the pinned Vitest 5 shutdown diagnostic on stderr. Unrelated output containing
  that same phrase can conservatively suppress a retry. An ordinary warning did not. A reporter used alone only sees
  run-end status. An explicit Vitest override such as `--dangerouslyIgnoreUnhandledErrors` can allow exit 0 with error
  diagnostics. The normal gates used no such override.
- Checks used Linux, local services, synthetic inputs and Chrome. Case-insensitive environment lookup was simulated.
  [Native Windows verification](../../../backlog/manual-checks.md#the-server-process-docker-and-a-production-deployment)
  remains open. No Docker deployment, real external provider or physical mobile device was exercised. The experiments
  have the limits described in the [measurement report](../../measurements/toolchain/test-suite-2026-12-13.md).
