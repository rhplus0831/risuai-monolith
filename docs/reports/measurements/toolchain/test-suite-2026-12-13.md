# Test suite costs and fault probes · 2026-12-13

The [suite audit](../../audits/codebase/test-suite-2026-12-13.md) distinguishes a passing behavior check from a cost
measurement. These observations were made on a shared Linux host with Node 24.21.0, pnpm 10.34.1 and Vitest 5.0.5. The
starting source was `1cff4f398`, with the same test and product files as `09ca6429e`. Commit references below point to
the corresponding changes on the integration branch. Most comparisons ran in isolated worktrees before integration.
Temporary counters and faults were removed after the probes.

## What changed in the suite

| Files                      | Initial | Final | Initial lines | Final lines | Change in lines |
| -------------------------- | ------: | ----: | ------------: | ----------: | --------------: |
| Vitest                     |     899 |   897 |       499,457 |     497,335 |          −2,122 |
| Playwright                 |      33 |    33 |        14,284 |      14,250 |             −34 |
| Test files combined        |     932 |   930 |       513,741 |     511,585 |          −2,156 |
| Support files in the audit |     199 |   228 |        57,086 |      58,794 |          +1,708 |

The final count is from `c156e713a`. Run `pnpm check:tests --report` for the first three rows. Support lines use the
same `countTestLines` function on the separately listed paths in
[files.tsv](../../audits/codebase/test-suite-2026-12-13/files.tsv). They include shared fixtures, browser drivers, the
test wrapper and selected build and CI tools. The net change over both sets was 448 fewer lines. The counts include
comments and helper bodies inside tests and exclude the audit documents.

## Large chat creation

The slow test in `src/ts/storage/tests/chatStore.test.ts` still compares creating 1,000 and 3,000 chats on one owner. It
requires a ratio below 5 and checks group order. The timed region covers the synchronous take from the queue. The
fixture now clears the created character, queued work and order entries between samples.

The previous elapsed-time ratio reached 7.38 under contention. Three isolated attempts gave 2.62, 2.65 and 2.78. A
deliberate 500 ms idle pause raised the old ratio to 10.06. This demonstrates sensitivity to scheduling. It does not
establish the cause of that first outlier.

At `98dffc7e9` both sizes warm up in both orders. Five alternating pairs are measured, comparing median CPU times for
the two sizes. The test uses the worker thread's CPU clock with a process-clock fallback. It retains the same strict
threshold and timeout.

| Controlled change                                            | Observed large / small ratio | Result             |
| ------------------------------------------------------------ | ---------------------------- | ------------------ |
| Another busy process pinned to the same core                 | 2.60, 3.56, 3.33             | Passed             |
| Inject 500 ms of idle time during each large take            | 2.56 CPU, 11.99 elapsed      | Passed on CPU time |
| Reintroduce the historical membership scan in the comparator | 8.69                         | Failed             |
| Reintroduce the historical prefix scan during placement      | 9.22                         | Failed             |

The two historical faults were applied independently using the behavior before `86704af03`. Four forced process-clock
fallback trials with two warm-up pairs gave ratios from 2.95 to 3.48. The ratios characterize the detector’s response to
known sources of extra work.

```sh
pnpm --silent test:agent --force --no-rerun --maxWorkers=1 --tags-filter=slow --slow-tests=1 src/ts/storage/tests/chatStore.test.ts
```

## Mixed record, chat and order saves

The permanent test at `8eabab475` calculates the expected deadline from the actual UTF-8 body and checks dispatch,
durable state, cancellation and recovery. Repeating a serialization can give exactly the same bytes and deadline. The
separate experiment below isolates the cost of that work.

In a disposable copy of `resourceSyncBatchDeadlines.test.ts`, change the theme, use a fresh Hangul note of roughly 2.25
MiB and flip the chat order on each flush. Record thread CPU immediately before `flushResources` and at the first
transport dispatch, before SQLite or response handling. Complete the flush, check that the single request committed all
three values, and clear the request log. Observed POST lengths ranged from 2,359,748 to 2,359,753 bytes.

Run each variant in a fresh process for three rounds, rotating the order. Omit four warm-ups and keep 12 saves per
round. The following are milliseconds per save, except for the total column.

| Variant                                            | Round means           | Total CPU for 36 saves (ms) |  Mean | Median |
| -------------------------------------------------- | --------------------- | --------------------------: | ----: | -----: |
| Reuse the prepared work                            | 5.33 / 8.06 / 6.33    |                     236.624 |  6.57 |   7.99 |
| Serialize chat groups and orders again at dispatch | 8.81 / 8.33 / 9.94    |                     325.000 |  9.03 |   8.01 |
| Count the assembled body's UTF-8 bytes again       | 10.65 / 11.00 / 10.71 |                     388.301 | 10.79 |  11.94 |

Samples often advanced in roughly 4 ms steps. These results support preserving reuse. No fixed latency threshold was
added. The separate packing case at `edaffd5a2` uses three 1.5 MiB multibyte descriptions to force a two-plus-one split
at the 4 MiB target.

## Stored summary replay

With `deferStored` in `prepareHypaV3`, restarting the memo search at zero can preserve the final coverage and token
count. At the initial revision a temporary getter counted memo reads for `makeChats(2 * pairs)`. Each stored summary
cited two consecutive messages. The preset allowed two chats per summary and query, recent share 1, similar share 0 and
memory share 0.05. Use a ten-token chat counter, 50 response tokens, a 1,000-token context, an initial total of
`20 * pairs + 50` and `responseCorrection: false`.

Compare normal replay with a disposable copy passing 0 in place of `durableStart` beside `durablePositions` in
`server/src/prompt/memory/hypav3.ts`. Both paths ended with 900 deferred tokens.

| Stored pairs | Memo reads | Reads restarting at zero | Tokenizer calls on either path | Applied summaries | Start index | Covered messages |
| -----------: | ---------: | -----------------------: | -----------------------------: | ----------------: | ----------: | ---------------: |
|          100 |      3,497 |                   33,197 |                            201 |                55 |         110 |              200 |
|          200 |      6,997 |                  126,397 |                            401 |               155 |         310 |              400 |

The suite keeps the result checks in `hypaV3Parts.planningSelection.test.ts`. The getter counts are diagnostic. A
different representation could avoid that getter entirely.

## Other observations

- **Compressed listings.** `beedc52a7` seeds 820 documents in a single authenticated batch and builds the expected
  listing from input IDs and receipt revisions. The listing case, including the server fixture and document creation,
  took 3.64 and 4.16 seconds before batching and 0.33 seconds in each revised run. Two paired trials reversed the
  execution order. With individual setup, the whole case took 2.68 and 5.47 seconds. With batched setup it took 0.26 and
  0.68 seconds in the corresponding trials. Omitting the last gzip row failed both versions. All 38 cases passed after
  restoration.
- **Memory task bindings.** At `8297795eb` the case checks the new persona name under the same ID. In a separate
  two-entry task, count the `presets`, `modelPresets` and `personas` reads through `readRefs`, `readKinds` and `get`
  from handoff to the first provider answer. Each list was read once. Removing reuse at either `loadTaskScope` or
  `jobScope.ts` changed all three counts to two, with a successful terminal in both variants.
- **Source hashing and lore.** Cumulative hash calls at construction, first read and repeat read were 0, 6, 6 versus 6,
  6, 6 with eager hashing. Normalizing the same lore message took one call versus nine without caching, with identical
  regex traces. The checks in `e8919641d` and `cc5f7e318` protect detached source data and regex work.
- **Runner overhead.** For 5,000 empty cases in one worker, the median child duration across four forced runs after
  warm-up rose from 1.491 s at `586cde6af` to 2.711 s at `21ac8a1a9` with declaration locations enabled. A single
  `--no-rerun` control took 1.624 s and omitted the location option. An independent Node polling-scope experiment used
  alternating groups of 200 empty tests and found a noisy median paired cost of 4.2 μs per case after warm-up. Neither
  experiment predicts the duration of the full suite.

## Work with identical results

These three comparisons at `247b836e3` used temporary counters and the existing test fixtures in a clean worktree. Each
version ran in a fresh process with `--force --no-rerun --maxWorkers=1`. The original behavior assertions passed with
and without the extra work. All instrumented files were restored and the focused tests rerun.

**Cache retention (`models-3`).** In `src/ts/tokenizer.test.ts`, send six unique strings through `countTokensInScope`
with the tab scope, caching on and an abort signal. Read them back through `countTokensBatchInScope` under the same
scope. Count UTF-16 units of the serialized pair of text and scope and of the actual key at insertion into `countCache`.
Make the first three ASCII texts fit the exact serialized lengths below. For the other three, append one of `\ud800`,
`\ud801` and `\ufffd` to 65,536 copies of `x`.

| Serialized pair       | 511 | 512 | 513 | 65,631 | 65,631 | 65,626 |
| --------------------- | --: | --: | --: | -----: | -----: | -----: |
| Units stored          | 511 | 512 |  64 |     64 |     64 |     64 |
| With hashing bypassed | 511 | 512 | 513 | 65,631 | 65,631 | 65,626 |

Both variants returned counts 1 through 6 in order and made six transport calls total. The counter measures key length
at insertion. It cannot establish heap savings. The permanent test also switches scope and checks lone surrogate
identity.

**Pending chat creation (`STORE-8`).** Project the pending chat into the journal, then take the same unedited creation
in `chatStore.test.ts`. Record whether `projectChat` uses the prepared JSON, and when `canonicalChat` computes the
recovery value. The normal take reused the journal JSON and performed zero comparisons before access. Reading the
expected value computed it once. Omitting the JSON argument forced another serialization. Computing the canonical value
in `sentGroup` moved that work into the take. Both variations still returned the original draft after edits to the live
chat and journal.

**Unselected triggers (`generate3-3`).** In the detached-stage case of `promptRunner.stages.test.ts`, count copies on
the fallback path in `runTrigger` before and after reading the result chat. For character and module triggers at start,
input and output, each of the six calls went from zero to one. Eager copying changed all six to one before access and
one afterwards. The selected manual controls stayed off the fallback path. The count covers this single path, excluding
copies made by other parts of the job.

## Deleted character data

The production Chrome driver `util/playwright/measureHeap.mjs` opens a synthetic store. Two large characters are present
at boot. Three more are created, selected and deleted in succession after returning home. The driver then selects and
deletes the second booted card. Each large character has 300 long lore strings. The original checks allow up to 2 MiB
above home after the three cycles and require a reduction of at least 2 MiB after the booted card is deleted. Both
limits are unchanged.

On `247b836e3` the first full run was 3.18 MiB above home and the repeat was 3.64 MiB above. The second comparison
passed both times. The table shows V8 self-size totals in bytes after forced collection. Each change in MiB is relative
to the previous column within that run.

| Production build                               |       Home | After three cycles | Change (MiB) | After booted card deletion | Change (MiB) |
| ---------------------------------------------- | ---------: | -----------------: | -----------: | -------------------------: | -----------: |
| `247b836e3`, first run                         | 84,665,914 |         88,003,528 |        +3.18 |                 85,322,682 |        −2.56 |
| `247b836e3`, repeat                            | 84,581,346 |         88,393,904 |        +3.64 |                 85,708,270 |        −2.56 |
| Refresh the selected character only            | 84,745,121 |         88,442,671 |        +3.53 |                 85,598,098 |        −2.71 |
| Release the boot reference only                | 70,763,654 |         74,549,980 |        +3.61 |                 69,310,574 |        −5.00 |
| Release the boot reference and wrapper targets | 70,784,250 |         71,777,508 |        +0.95 |                 66,602,154 |        −4.94 |
| Both fixes with the detached entry check       | 70,771,532 |         71,779,354 |        +0.96 |                 66,539,828 |        −5.00 |
| `59603ff39`, integrated                        | 70,752,016 |         71,840,226 |        +1.04 |                 66,535,860 |        −5.06 |

Following strong paths in the retained repeat showed that the last recreated card still had all 300 lore strings.
Selecting the booted card released that previous card. After deletion, the booted card itself still had 300 lore strings
and a 2,553,888-byte serialized record. An extra five seconds idle and another capture after each deletion boundary left
the counts unchanged.

- A lazy selected-character value could keep a wrapper whose cached target still pointed to the deleted card. Refreshing
  that value alone still left all 300 lore strings of the last recreated card reachable. The fix releases targets when
  the canonical wrapper is forgotten, with the existing exceptions for an active array mutator and temporarily displaced
  elements.
- A stylesheet preload listener held an import callback that captured the settled boot promise. Its result still owned
  the initial records. Releasing that reference alone removed the extra serialized copy. It left the 300 lore strings of
  the deleted booted card reachable through the wrapper.

The two isolated experiments and the first combined comparison captured five steps each, omitting unrelated snapshots
while retaining the intervening actions. The original repeat and the last two combined runs captured all 11. Reproduce a
complete run from a fresh production build on Linux with system Chrome available.

```sh
pnpm build
HEAP_ANALYZE_MB=4096 util/playwright/offline.sh node util/playwright/measureHeap.mjs
```

The analyzer in `util/playwright/tests/heapReport.mjs` runs in a separate process. It counts reachable flat V8 strings
with at least 1,024 bytes of self size whose exported text contains a card's synthetic marker. One live card must remain
detectable. Against the earlier application the new check failed after recreation, after deleting the booted card and
after deleting a module, even though the total decrease on booted card deletion passed. With both fixes the deleted
markers were absent at each boundary and the control stayed visible. V8 truncates exported string names. Small,
concatenated and sliced string nodes are outside this count. These checks cover the generated cards in this browser and
cannot rule out every retained reference.

## Production builds

The standalone browser measurements ran on a fresh build of `59603ff39`. Final CI built `c156e713a` from a different
clean checkout. The two builds had the same 704 uncompressed outputs by logical asset name, totaling 151,295,380 bytes
each.

Of those files, 307 were byte-identical. Another 394 matched after accounting for the embedded commit ID and references
to 198 renamed JavaScript assets. Each rename paired uniquely by retaining the full asset path except for its generated
eight-character hash. In three source maps the remaining difference was a permutation of three generated
`ROLLDOWN_FILE_URL_` identifiers in `sourcesContent`. No other differences remained. Each build also had 282 gzip and
282 Brotli files. Every compressed file expanded to the corresponding uncompressed bytes in its own build.

This comparison accounts for the difference between the measured build and the final artifacts. The
[standalone browser results](../../audits/codebase/test-suite-2026-12-13.md#browser-drivers) refer to the revision on
which they ran.

## Integrated runs

The table records runner-reported durations. A machine-wide lock can add time before the command starts its child. The
initial gate and isolated slow selection used the same revision. After the display-name pass, two new Vitest cases
covered a missing reply and a detached record entry. One browser test split into four and the heap driver gained
per-card checks. The final selector work added 60 Vitest cases, comprising 57 UI paths and three startup entries. The
combined Vitest run includes all fast cases. The separate browser checks and integration tests also used the machine, so
these samples serve as execution receipts.

| Revision    | Selection                                                                   | Passed | Skipped or filtered | Duration |
| ----------- | --------------------------------------------------------------------------- | -----: | ------------------: | -------: |
| `1cff4f398` | Whole gate, forced, no rerun                                                | 17,577 |                  68 |  199.1 s |
| `1cff4f398` | Slow only, two workers, forced, no rerun                                    |     65 |              17,580 |  794.2 s |
| `1cff4f398` | All 33 browser specs, forced                                                |     92 |                   0 | 20.9 min |
| `247b836e3` | Bare gate, 897 files                                                        | 17,708 |                  65 |  207.8 s |
| `247b836e3` | Fast and slow, 897 files, forced, no rerun                                  | 17,772 |                   1 |  238.6 s |
| `247b836e3` | Test order shuffled, seed 1213, locations recorded, 12 workers              | 17,772 |                   1 |  297.7 s |
| `126966e92` | File and test order shuffled, seed 20261213, locations recorded, 12 workers | 17,772 |                   1 |  371.8 s |
| `59603ff39` | Bare gate, 897 files                                                        | 17,710 |                  65 |  221.3 s |
| `59603ff39` | Fast and slow, forced, no rerun                                             | 17,774 |                   1 |  252.3 s |
| `59603ff39` | File and test order shuffled, seed 1213, locations recorded, 12 workers     | 17,774 |                   1 |  305.0 s |
| `59603ff39` | All 33 browser specs, forced                                                |     95 |                   0 | 20.6 min |
| `bbcdb1662` | Fast and slow after selector changes, forced, no rerun                      | 17,834 |                   1 |  210.5 s |
| `bbcdb1662` | All 33 browser specs, forced                                                |     95 |                   0 | 21.3 min |
| `c156e713a` | Bare gate, 897 files                                                        | 17,770 |                  65 |  195.6 s |
| `c156e713a` | Fast and slow, forced, no rerun                                             | 17,834 |                   1 |  205.6 s |
| `c156e713a` | File and test order shuffled, seed 1213, locations recorded, 12 workers     | 17,834 |                   1 |  286.0 s |
| `c156e713a` | All 33 browser specs, forced                                                |     95 |                   0 | 16.6 min |

The 65 omissions from the final bare gate are 64 slow cases plus one skipped CBS proposal. Initially there were 65 slow
cases and three skips. Two ChatML cases were enabled and the controlled checkpoint boundary moved into the gate. The
total of fast and slow passes increased by 192 despite several consolidations. Discovery and line counts alone cannot
tell how many faults these checks can distinguish.

The [suite audit](../../audits/codebase/test-suite-2026-12-13.md#verification) gives the full-run commands and results.
Machine load, cache state, process counts and the selected tests varied across runs, so no suite-wide speedup is
inferred from these wall-clock samples.
