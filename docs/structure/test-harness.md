# Test Harness

## Scope

- Owns the `test:agent` wrapper, its reporter, the human gate, the overload runner, the Vitest config and setup, the
  test inventory (`check:tests`), test rules, mock factories, the network guard, timeouts, and the slow-test tables.
- Not here:
  - Build scripts, Vite, TypeScript, CI, the `dev:agent` runner, and the service worker's harness →
    [build-test-platforms](build-test-platforms.md).
  - Playwright spec selection, the browser stack, and scripts such as `util/playwright/offline.sh` and
    `util/playwright/measureRenderWork.mjs` → [playwright-harness](playwright-harness.md).
  - A domain's focused tests and browser gaps → the guide for the code under test.

## Files

See the script headers for usage and exit codes.

### Test wrapper and reporter

- `util/agentTest.mjs`: the `test:agent` wrapper, cache, stderr, reruns, and locks (`GATE_LOCK_PORT`, `E2E_LOCK_PORT`).
- `util/agentTestReporter.ts` `AgentTestReporter`: the wrapper's Vitest reporter. See its header for output and caps.
- `util/agentTestResults.mjs`: reporter results (`RESULTS_FILE_ENV`), verdict (`summaryLine`), reruns (`planRerun`,
  `MAX_RERUN_FILES`, `withoutFilters`, `mergeRerun`), and timing thresholds (`DEFAULT_SLOW_TESTS_MS`, `slowerLine`).
- `util/agentTestScope.mjs`: which side's tests the gate leaves out (`gateScope`, `changedSide`, `sideTests`, `SIDES`).
- `util/overloadTest.mjs`: `test:overload`, the gate under the reference CPU load.

### Human gate

- Vitest calls `requireHuman` from `util/requireHuman.mjs` when loading `vitest.config.ts`. `package.json` calls it
  before `test:e2e`. The gate accepts `CI`, `HUMAN`, or `AGENT_TEST`. Set `HUMAN` in the environment of an editor's
  Vitest extension.
- Use `test:agent` for runs under [V1](../../STRUCTURE.md#verification). For runner commands outside the wrapper's
  interface, use `HUMAN=1`, as in `HUMAN=1 pnpm exec vitest list`.

### Vitest config and setup

- `vitest.config.ts`: Vitest's environment, plugins, setup file, excludes, timeouts, and `slow` tag. See the comments on
  `enableIframePageLoading` and `configFile` before changing those options.
- `vitest.lucideImports.ts` `lucideImports`: the test-only rewrite of `@lucide/svelte` barrel imports.
- `vitest.setup.ts`: test globals, the `Node.prototype.nodeName` shim for DOMPurify, and the
  [network guard](#network-guard) from `vitest.testNetwork.ts` (`allowTestLoopbackOrigin`, `classifyTestRequest`). Read
  the shim's header before adding imports to setup.
- `vitest.resetModules.ts` `installSelectiveModuleReset`, `keepsModule`: the setup file's selective `vi.resetModules()`
  ([Gotchas](#gotchas)).

### Test inventory

- `pnpm check:tests` runs `util/testInventory.mjs` in plain Node, outside the human gate. `checkRunners` and
  `testRunner` require one runner per test and restrict Vitest collection to `TEST_ROOTS` and root files. Update the
  static parser before changing runner config shapes.
- `readSlowTable` and `compareSlowTable` check [slow-test tables](#slow-tests) against tags. `checkProductImports`
  checks for test imports under `src/`, `server/src/` and `shared/`.
- Write test options inline with literal tag names. A spread or computed key that can override `tags` prevents the
  scanner from determining which tier will run the test. Put the explicit `tags` property last.
- `util/testFileBudgets.json` maps repository-relative POSIX paths to positive integer ceilings for oversized Vitest
  files. Delete a ceiling when the file disappears or fits the [standard budget](#test-file-size).
- `pnpm check:tests --report` only prints runner totals, Vitest size bands and budget findings (`formatReport`).

### Fixtures

- `server/src/tests/testSupport.ts` provides `createTestServer` for in-process `app.request` and
  `createResourceTestClient` for authenticated requests carrying the last read resource epoch. Call `readEpoch` after a
  restore. See `TestServerOptions` for overrides such as `generationRandom` and `chatHistoryPass`
  (`ChatHistoryPassTestOptions` in `server/src/data/chatHistoryPass.ts`). Use a disposable `rootDir`. `close()` removes
  it.
- `server/src/tests/unhurriedLimits.ts` extends worker, CBS and HypaV3 separator deadlines when the limit itself is
  outside the test's scope. See `server/src/tests/memoryJobsHarness.ts` for the three overrides.
- `src/ts/storage/tests/projectionHarness.svelte.ts` compares prototype accessors and tracked proxies in
  `projectionBindings.test.ts`. Test production behavior against `src/ts/storage/records.svelte.ts` and the real save
  loop.
- `server/src/tests/plainNode.ts` runs a direct Node child with the test context. It drains stdout and stderr before
  resolving, and kills the child on cancellation. Use it for plain Node imports and exit checks.
- Boot fixtures (`src/ts/storage/tests/fixtures/boot/`) are maintained by hand; no capture driver exists. Follow its
  `README.md` for fixture provenance and deliberate default updates.
- Preserve the independent browser expectations in `server/src/tests/fixtures/tokens/browser-ids.json` and
  `server/src/tests/fixtures/baseline/`. Their READMEs describe the frozen captures and why the capture harness is
  retired.

## Flows

### Test wrapper

See [Recipes](#recipes) for commands, `util/agentTest.mjs` for flags and
[Browser specs](playwright-harness.md#browser-specs) for `--e2e`.

The Vitest wrapper calls `gateScope` when there are no Vitest arguments and neither `--all` nor `--whole`. Wrapper flags
such as `--force` and `--no-rerun` still allow narrowing. A change confined to `src/` or `server/` can skip tests on the
other side. Tests that read the changed side, including through test helpers, stay. See `util/agentTestScope.mjs` for
what counts since the merge base with `stage` (`origin/stage`, else `dev` or `origin/dev`). On the active base branch,
in CI, or when Git cannot read the change, the gate runs whole. The wrapper prints the scope and keys the cache by it.
`--whole` forces every gate test and rejects Vitest arguments and `--all`.

1. The wrapper uses `workingTreeFiles` and `programKey` from `util/typeCheckCache.mjs`. Inert docs and Markdown outside
   code/fixture roots do not invalidate the key (`docs/structure/ownership.json` stays in the key). `--changed` runs
   also key by resolved `HEAD` (and `<rev>` when given). A hit replays before either lock, and the key must still match
   to cache a new run.
2. Vitest runs without a file filter, `--changed`, or `--related` (including a narrowed gate) wait up to 15 minutes for
   the machine-wide lock (`acquireLock`), then proceed without it. `--no-lock` skips the wait. See the
   [parallel run timings](../reports/measurements/toolchain/test-suite-lock-2026-10-30.md).
3. The Vitest child gets `AGENT_TEST=1`. The wrapper holds its output, and the reporter writes per-file results to
   `RISU_REPORT_RESULTS_FILE` for `planRerun` and `mergeRerun`. The wrapper waits for the child exit code to print the
   verdict so a failed global teardown stays visible on cache replay. `EMPTY` means Vitest allowed the selection and no
   test ran, as with a title filter that matches nothing. A missing file filter target still fails unless Vitest allows
   it, for example with `--passWithNoTests`.
4. `rerunFailedFiles` retries up to `MAX_RERUN_FILES` (five) files individually. Unhandled errors or Vitest's
   `error during close` on stderr prevent retries. Each retry keeps title and line filters under the Vitest root, uses
   one shard and must match the original test count if any were collected. Each failure needs a pass with the same
   Vitest ID, title and available declaration location. A suite or module needs a passing descendant. Recoveries emit
   `FLAKY`. Inconclusive retries keep the original failures.
5. `SLOW` lists passing tests over `DEFAULT_SLOW_TESTS_MS` (10 s) or `--slow-tests[=<ms>]` (1 s without a value). Plain
   `--no-lock` omits it. `slowerLine` compares passing runs against the last cached result for the same arguments if it
   passed. `SLOW` and `SLOWER` are warnings. Run the file alone before blaming machine load.

### Overload runner

`util/overloadTest.mjs` documents the CPU affinity, wrapper arguments, and supervisor cleanup for `test:overload`. Keep
the gate's timeout when checking whether a change removed a dependency on real time. An explicit `--testTimeout`
overrides it. The runner needs Linux `taskset` from util-linux.

## State

- `<git common dir>/agent-test-cache/<key>.json` shares cached run results (including failures) across worktrees with a
  14-day retention window, and `last-<args hash>.json` keeps the last duration baseline for `slowerLine`. Cache writes
  are atomic and non-fatal when the cache directory is read-only.
- `node_modules/.cache/agent-test/flaky.jsonl` (`FLAKY_LOG`) holds one JSON line per reported failure from a file that
  passed on rerun. Its tree is `null` when the wrapper cannot compute cache inputs.
- The wrapper listens on port 6198 (`GATE_LOCK_PORT`) while it holds the machine-wide lock for a run without a file
  filter, `--changed`, or `--related`.

## Coupling

- `util/testInventory.mjs` `SLOW_TABLE_DOC` names this file and `readSlowTable` reads the
  [slow-test tables](#slow-tests).
- `vitest.config.ts` repeats Vite's `boundedImageResources` [redirect](build-test-platforms.md#config-files) and inlines
  `html-to-image` (`server.deps.inline`) so tests load `src/ts/process/files/htmlToImageDataUrl.ts` too. Change both
  configs together, or tests and the app use different caches.
- `pnpm check` type-checks `util/**/*.ts`, the reporter and the `util/` tests included, under `util/tsconfig.json`
  ([Config files](build-test-platforms.md#config-files)). A type the reporter takes from `vitest/node` must exist in the
  installed Vitest, or `pnpm check` fails while the tests pass.
- Domain guides hold their focused test paths and browser gaps: use
  [STRUCTURE's task router](../../STRUCTURE.md#choose-by-task).

## Invariants

- [STRUCTURE](../../STRUCTURE.md#repository-wide-invariants) V1, V2, V3, V6, V7, V8, and V9 apply to every test; this
  guide holds their detail.
- Keep each slow-test table contiguous with its ``Test (file in `...`)`` header. `readSlowTable` takes the directory
  from that header and reads rows while they start with `|`. Each first cell names a file in backticks, followed by
  `(the whole file)` for a module tag or double-quoted test titles. In titles, `...` matches any intervening text.

## Recipes

| Need                  | Agent command                                         |
| --------------------- | ----------------------------------------------------- |
| Default gate          | `pnpm --silent test:agent`                            |
| Focused gate tests    | `pnpm --silent test:agent <files or directories>`     |
| Uncommitted / changed | `pnpm --silent test:agent --changed`                  |
| Expected failure      | `pnpm --silent test:agent --force --no-rerun <file>`  |
| Entire gate           | `pnpm --silent test:agent --whole`                    |
| Affected slow tests   | `pnpm --silent test:agent --tags-filter=slow <files>` |
| Fast and slow tests   | `pnpm --silent test:agent --all [files]`              |
| Browser specs         | [Browser commands](playwright-harness.md#recipes)     |
| CPU load on Linux     | `pnpm --silent test:overload <files>`                 |
| Test inventory        | `pnpm check:tests`                                    |
| Test file sizes       | `pnpm check:tests --report`                           |

- [V1](../../STRUCTURE.md#verification) pairs the area's focused tests with `--changed` (static imports, no whole-suite
  lock) and `pnpm check:changed` for single-area edits. Run `pnpm check` when TypeScript config or dependencies change,
  and bare `pnpm --silent test:agent` for cross-layer changes (`shared/`, persistence/sync, boot/routing, test tooling)
  or before advancing `stage`/`main`. `--force` bypasses replay. `--verbose` includes held stderr. See
  [Human gate](#human-gate) for direct access.
- In a fresh worktree with a populated pnpm store, `pnpm install --frozen-lockfile --offline --ignore-scripts` suffices
  for `test:agent`.
- Before tagging a [slow test](#slow-tests), try a test-specific limit such as `createScriptWorkerPool`'s
  `syncHostTimeoutMs` or `sleepCaps`. Use `{ tags: ["slow"] }` on a test or suite (timeout in that object) or
  `/** @module-tag slow */` for a file. Use literal titles and tags. Define tags in `vitest.config.ts`.
- Keep the [slow-test table](#slow-tests) in sync. Run `pnpm check:tests` after adding, moving or tagging a test.

## Tests

A `FLAKY` warning records failures from files that passed on the isolated rerun. Report it with the verdict. Investigate
recurring failures under the [overload runner](#overload-runner). Domain guides list the focused tests for their code.

- Setup, module reset, icon rewriting, and the network guard: `vitest.setup.test.ts`, `vitest.resetModules.test.ts`,
  `vitest.lucideImports.test.ts`, `vitest.testNetwork.test.ts` (happy-dom), and `vitest.testNetwork.node.test.ts`
  (Node). The guard suites use registered loopback listeners and controlled global stubs.
- Wrapper CLI: `util/agentTest.test.ts` spawns the wrapper in a temporary Git repository with a stub Vitest child.
- Wrapper helpers and inventory: `util/{agentTestResults,agentTestScope,testInventory}.test.ts` exercise result and
  selection logic and static test inventory.
- Focused command:
  `pnpm --silent test:agent vitest.setup.test.ts vitest.resetModules.test.ts vitest.lucideImports.test.ts vitest.testNetwork util/agentTest util/testInventory.test.ts`.
  These files have no slow tags or e2e membership.
- Not tested directly: the wrapper's actual Vitest subprocess integration, its machine-wide gate lock, the reporter
  `util/agentTestReporter.ts`, the human gate `util/requireHuman.mjs`, and the `util/overloadTest.mjs` supervisor.
  Verify those entrypoints manually when changing those contracts.

### Test rules

The root [verification rules](../../STRUCTURE.md#verification) apply. Keep tests that reject plausible wrong behavior
and survive behavior-preserving refactors; add them only for code the task changes. Under V6, verify failure with the
guarded path broken only when a new test (such as a timing, race, cache-reuse, or fallback check) could pass vacuously.

- Give parameterized rows distinct titles and stable inputs. Duplicate titles at one location prevent a retry from
  identifying the failed row. A single row can silently change inputs while keeping its test identity.
- Determinism: no elapsed-time/throughput assertions, sleeps for synchronization, bounded real-time polls over I/O, or
  real production deadlines raced by test work. Cold workers, child processes, tokenizers, and module graphs cannot race
  those deadlines either. The Vitest timeout is only a [hang guard](#timeouts).
- Control time with fake timers (include `"Date"` when code reads `Date.now`), an injected `now`, a deferred/latch, a
  call-through timer spy, or a test-only limit option. Boot shared module graphs in `beforeAll`, as
  `characterCardsPngImport.test.ts` does. Warm worker pools before a timed region; tests of real limits belong in the
  slow tier.
- Assert observable outcomes against explicit expected data: stored strings/records, responses, emitted operations,
  rendered text, or return values. Avoid internal call order, private state, and assertions that only repeat a mock's
  return value. For example, `server/src/tests/chats.test.ts` checks serialized key order because the diff consumes that
  string.
- Browser hub tests that replace a module to avoid loading DOM, runes, or server dependencies use the
  [shared typed factories](#mock-factories) under V7.
- Test cross-layer changes in one round trip: persisted shapes, normalizers, acknowledgement rules, revisions, and cache
  keys need the client/server pair or real `app.request`/e2e stack. Separate unit tests that mock the opposite side can
  both pass while the integration is wrong.
- Add a regression case to an existing related file where [file size](#test-file-size) allows.
- If a behavior-preserving refactor breaks a test, delete it or rewrite it against the outcome. An intended behavior
  change updates the expectation and explains the change in the commit message.

### Test file size

Aim for about 300–1,500 lines per Vitest file. `pnpm check:tests` prints a `near` line for a file over
`TEST_LINES_TARGET` (1,800) that fits its limit. It fails when a Vitest file exceeds its limit. The default is
`TEST_LINES_BUDGET` (2,500), and a configured [per-file ceiling](#test-inventory) sets that file's limit. Playwright
specs contribute to the aggregate line count in `--report`.

- Extend an existing related file before creating one under `TEST_LINES_SMALL` (80) lines. A separate small file fits
  when its `vi.mock()` setup, environment (`node` or `happy-dom`), or one-sided gate scope (`util/agentTestScope.mjs`)
  has to differ. `--report` lists the files under 80 lines as advice; their count never fails the check.
- Split a file near the target by cohesive topic, before it reaches the budget: keep the core and every `slow` case in
  `<base>.test.ts` and move topics to `<base>.<topic>.test.ts`. A part repeats its environment directive, its hoisted
  mocks, and the enclosing `describe` titles.
- Put setup and fakes the parts share in a helper in a sibling `tests/` directory (STRUCTURE V7 and V8), such as
  `<base>Harness.ts`. Never import one `*.test.ts` from another. Keep browser and server helpers apart, so that no part
  widens its gate scope.
- A Vitest filter is a substring match. To run every part after a split, pass a directory-qualified prefix, as in
  `pnpm --silent test:agent server/src/tests/memoryTasks`, or let the shell expand `server/src/tests/backups*.test.ts`.

### Mock factories

A module mocked in more than one test file gets one shared, typed factory in a `tests/` directory (STRUCTURE V7). Most
factories' doc comments say what their defaults answer. Load a factory inside the hoisted `vi.mock` factory and pass the
file's own handles as `overrides`. A partial mock over `importOriginal` needs no factory.

- Find the factories with `rg --files | rg '/tests/[^/]*Mocks?\.ts$'`. The single-module factories (`createAlertMock`,
  `createStoresMock`, `createCollectorMock`, ...) replace the module their file is named after;
  `src/ts/tests/bootMocks.ts` `createBootMock` covers the bootstrap services and whole `resourceSync` mocks.
  `server/src/tests/exportRunnerMock.ts` overrides the real module's exports, and `jobChannelMocks.ts` and
  `generationJobsTransportMocks.ts` under `src/ts/network/tests/` return one test file's handles plus hoisted factories.
- `src/ts/tests/characterCatalogMock.ts` `createCharacterCatalogMock` replaces `src/ts/characters.ts` with only the
  catalog actions the character grids call.
- `src/ts/tests/moduleParserMocks.ts` provides `createModulesMock` for empty module readers and `createParserMock` for
  unchanged chat text. Keep each `vi.mock` registration in its test file.
- `src/ts/plugins/tests/pluginsMock.ts` pairs `pluginFixture` for installed v3 plugins with `createPluginLoaderMock` for
  tests that need `loadPlugins` and `pluginsStarted` to resolve without starting sandboxes.
- `src/ts/storage/tests/serverAuthMock.ts` `createServerAuthMock` controls auth and its fetch boundary.
  `createServerAuthMockForFetch` calls the dispatch hook before forwarding to an in-memory server.
- `src/ts/storage/tests/resourceClientMock.ts` `createResourceClientMock(overrides)`,
  `src/ts/storage/tests/chatStoreMock.ts` `createChatStoreMock(overrides)`, and `src/ts/tests/globalApiMock.ts`
  `createGlobalApiMock(overrides)` cover whole-module replacements.
- `createResourceClientMock` keeps the real exports its header names, so it loads the real `serverAuth` graph. Mock
  `serverAuth` too when that graph would bind sync to the real client: without real auth every save fails as a network
  error. Stub the transport when the request or its deadline is what the test drives.
- `ModuleMockOverrides<Module>` (`src/ts/tests/mockOverrides.ts`) checks export names while allowing partial stub
  signatures. Keep test-only handles beside the result. Factories using `Partial` check the full signature.
- `src/ts/network/tests/generationJobsMock.ts` `createGenerationJobsMock(overrides)` covers the job transport (with
  `createFollowStub(jobId)` for a controllable follow, and the error classes in the real shape); new tests that mock
  `network/generationJobs` use it.

### Network guard

Vitest guard routing is in `vitest.setup.ts` and `vitest.testNetwork.ts`. For browser checks see the
[Browser stack](playwright-harness.md#browser-stack).

- See `classifyTestRequest` for allowed URLs and `vitest.setup.ts` for how refusals fail a test even if it catches them.
- `vi.stubGlobal("fetch", ...)` replaces the guard and `vi.unstubAllGlobals()` restores it. The file-wide
  `safeStructuredClone` default survives that cleanup. It preserves `undefined` and otherwise copies JSON data. Use the
  real clone in `src/ts/polyfill.ts` for function-valued locale entries.
- A test that needs the network stubs `fetch` (or the module that fetches) or starts a loopback server and registers it:
  `allowTestLoopbackOrigin(origin)` returns the unregister function.
- Server tests use `server/src/tests/testSupport.ts` `allowListenerOrigin` with a listening server. `startUpstream`
  registers its listener itself.
- A registration outlives `afterEach`, so a `beforeAll` upstream serves the whole file; the setup's `afterAll` fails the
  file when an origin is still registered or a refusal came after the last `afterEach`.
- A test that wants a refused connection registers the dead port
  (`onTestFinished(allowTestLoopbackOrigin("http://127.0.0.1:1"))`).
- Not guarded: `node:http`/`https`/`net`/`tls` sockets opened directly (the Lua egress transport
  `server/src/lua/egress.ts`, `ws` package clients), and worker threads and child processes, which have their own
  globals.

### Timeouts

- See `testTimeout` and `hookTimeout` in `vitest.config.ts` for the hang guards and [Test wrapper](#test-wrapper) for
  timing warnings. A `slow` test can supply its own timeout.
- Verify a gate timing fix under CPU load with `pnpm --silent test:overload <files>`
  ([Overload runner](#overload-runner)). That command uses the default tag filter and skips the slow tier.
- Prefer awaiting the event. See `server/src/tests/testSupport.ts` `waitFor` for polling a condition under the Vitest
  hang guard and for the slow-tier deadline option.
- `server/src/tests/waitFor.ts` gets the current Node test's cancellation signal from `vitest.setup.ts`. An `aroundEach`
  scope keeps concurrent attempts separate across module resets and stops pending polls at teardown. A predicate's I/O
  can finish later. Its late result cannot schedule another tick. The helper also loads in plain Node without Vitest.
  See `server/src/tests/waitFor.test.ts`.
- Vitest's built-in `--retry` can reuse a signal already aborted by a timed-out attempt. In that case polling can
  continue through asynchronous teardown and stops when cleanup finishes. The wrapper retries in a fresh process.

### Slow tests

Slow tests cover real wall-clock or production limits, performance measurements, cold tokenizers, or fresh Node
processes. Select them when touching paths in the last column of the [server](#slow-test-table) or
[client](#client-slow-test-table) table. Discover current tags with
`rg -n 'module-tag slow|tags:.*slow' server/src shared src` rather than relying on a count or timing estimate. To tag a
test, follow [Recipes](#recipes). `readSlowTable` in `util/testInventory.mjs` has the row format. The fast effect-limit
case stays in `triggerRuntime.test.ts` ("ends an endless loop with the limit").

### Slow-test table

| Test (file in `server/src/tests/`)                                   | Why slow           | Run after changing                                                   |
| -------------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------- |
| `generationReceipts.test.ts` "measures receipt admission..."         | timed SQLite       | `server/src/data/generationReceipts.ts`                              |
| `tokenPlainNode.test.ts` (the whole file)                            | cold tokenizers    | `server/{src/prompt/tokenizers,assets/token}/`                       |
| `tokenParity.test.ts` "counts the smoke strings..."                  | cold tokenizers    | `server/{src/prompt/tokenizers,assets/token}/`                       |
| `importPngCaps.test.ts` (the whole file)                             | production cap     | `server/src/routes/importPng.ts`, `shared/charxImport.ts`            |
| `restoreWorker.test.ts` (the whole file)                             | real worker boot   | `server/src/{data/restore/,routes/backups.ts}`                       |
| `upstreamImportWorker.test.ts` (the whole file)                      | cold worker boot   | `server/src/{data/upstream/import*,routes/backupsUpstream}.ts`       |
| `upstreamExportWorker.test.ts` (the whole file)                      | cold worker boot   | `server/src/{data/upstream/export*,routes/backupsUpstreamExport}.ts` |
| `diagnosticsCrash.test.ts` (the whole file)                          | fresh Node process | `server/src/diagnostics/{journal,log}.ts`                            |
| `scriptWorker.test.ts` "caps sleep at 2 s..."                        | production caps    | `server/src/{lua/runtime.ts,scripts/}`                               |
| `scriptWorker.test.ts` "...10 s give-up", "...shortened give-up..."  | 10 s / 1 s limits  | `server/src/scripts/`                                                |
| `luaRuntime.test.ts` "pins the address..."                           | real 10 s deadline | `server/src/lua/egress.ts`                                           |
| `manualTriggers.test.ts` "ends the job with an error past..."        | production limit   | `server/src/{prompt/triggers.ts,jobs/}`                              |
| `cbsLimits.test.ts` "the stuck...", "a non-adv...", "an ordinary..." | fresh Node process | `shared/cbs/`, `server/src/jobs/cbsHost.ts`                          |
| `shutdown.test.ts` (the whole file)                                  | fresh Node process | `server/src/main.ts`, `server/src/app.ts` (`beginShutdown`)          |
| `v8Flags.test.ts` "has set the V8 options..."                        | fresh Node process | `server/src/{main,v8Flags}.ts`                                       |
| `sharedImports.test.ts` "imports every shared/..."                   | fresh Node process | `shared/`                                                            |
| `hypaV3Limits.test.ts` "the %s loop..."                              | fresh Node process | `server/src/prompt/memory/hypav3.ts`                                 |
| `hypaV3Limits.test.ts` "ends a catastrophic pattern..."              | real 100 ms limit  | `server/src/{prompt/memory/hypav3.ts,scripts/}`                      |
| `lore.test.ts` "a worker timeout during activation..."               | real 200 ms limit  | `server/src/scripts/`, `shared/lore/`                                |
| `lore.test.ts` "keeps the matches of a single search..."             | production limit   | `shared/lore/activation.ts`                                          |
| `scriptWorker.test.ts` "terminates a ReDoS regex..."                 | real 1 s deadline  | `server/src/scripts/`                                                |
| `scriptWorker.test.ts` "lets a plain Node process..."                | fresh Node process | `server/src/scripts/workerPool.ts`                                   |
| `scriptWorker.test.ts` "does not charge an asynchronous..."          | real 1 s wait      | `server/src/{lua/runtime.ts,scripts/}`                               |
| `scriptWorker.test.ts` "charges a coroutine..."                      | real 350 ms wait   | `server/src/lua/runtime.ts`                                          |
| `scriptWorker.test.ts` "does not charge a synchronous wait,..."      | real 1.5 s wait    | `server/src/{lua/runtime,scripts/workerPool}.ts`                     |
| `scriptWorker.test.ts` "runs every task the full queue..."           | 1,000 round trips  | `server/src/scripts/workerPool.ts`                                   |
| `llmCharsetRetries.test.ts` "ends with...", "observes a stop..."     | fresh Node process | `server/src/{llm/outer.ts,jobs/}`                                    |
| `luaRuntime.test.ts` "keeps the wasm function table..."              | fresh Node process | `server/src/lua/runtime.ts`                                          |
| `transformers.test.ts` "forks transformersWorker.ts..."              | real fork          | `server/src/prompt/transformers{,Worker}.ts`                         |
| `upstreamImportCharacters.test.ts` "reports every repair..."         | 150,000 messages   | `server/src/data/upstream/import{Characters,Records}.ts`             |
| `assets.test.ts` "rejects record 2001..."                            | production cap     | `server/src/routes/storage.ts`, `shared/assetBatch.ts`               |
| `backups.test.ts` "refuses an archive with more records..."          | production cap     | `server/src/{data/archive,routes/backups}.ts`                        |
| `importCharx.test.ts` "excludes...entries in file..."                | production cap     | `server/src/routes/importCharx.ts`, `shared/charxImport.ts`          |
| `resourcePatchParts.test.ts` "charges four...text: evicts..."        | production budget  | `server/src/data/resourceStore.ts`                                   |
| `assetLifecycle.test.ts` "rejects 20,000 unterminated..."            | elapsed bound      | `server/src/data/assetLifecycle.ts` (`recognize`)                    |

### Client slow-test table

| Test (file in `src/ts/storage/tests/`)           | Why slow         | Run after changing                                  |
| ------------------------------------------------ | ---------------- | --------------------------------------------------- |
| `projectionBindings.test.ts` "1,000...$state..." | timed comparison | `src/ts/storage/tests/projectionHarness.svelte.ts`  |
| `projectionBindings.test.ts` "bulk...$state"     | timed comparison | `src/ts/storage/tests/projectionHarness.svelte.ts`  |
| `resourceSyncHydration.test.ts` "applies the..." | 150,000 messages | `src/ts/storage/{resourceSync,chatStore}.svelte.ts` |
| `chatStore.test.ts` "keeps chat-create work..."  | timed comparison | `src/ts/storage/chatStore.svelte.ts`                |

## Known Hazards

### Gotchas

- Use value-only named imports for `@lucide/svelte`. See `vitest.lucideImports.ts` `rewriteLucideImports` and
  `vitest.lucideImports.test.ts` for the import forms that keep the package barrel in the test graph.
- Package and `shared/` product state can survive `vi.resetModules()`. Read the `vitest.resetModules.ts` header for the
  mock and test-helper exceptions and the dependency on Vitest's worker state before changing reset behavior.
- Compare large buffers with `Buffer.equals` or as strings. Build large tokenizer fixtures from spaced words. See
  `server/src/tests/snapshots.test.ts` and `server/src/tests/promptRunner*.test.ts` for the costs those choices avoid.
- Use happy-dom for settings views and records, which rely on Svelte client `$state`. Pure schema tests can use
  `@vitest-environment node`. Install a flat fixture with `src/ts/storage/tests/installFlatDatabase.ts`.
- `vi.waitFor` and `expect.poll` keep their own real 1 s deadline whatever `testTimeout` is, under fake timers too.
  Await a deferred or the operation's own promise, or pass an explicit timeout in a slow test.
- `vi.dynamicImportSettled()` does not wait for import-id resolution or an async `vi.mock` factory. Await the work under
  test; to observe a phase a test holds open, poll with `interval: 0` and the hang guard as `timeout`, as `until` in
  `src/ts/network/remoteHost.test.ts` does.
- Write cross-side paths as one literal so `sideTests` can see them. To audit the gate scope, move one side's directory
  away in a scratch worktree and run the tests that scope would skip when that side changes. They must pass.
- Drive `flushResources` retries on fake timers with `settleFlush` or `advanceUntil`
  (`src/ts/storage/tests/flushRetry.ts`). Otherwise an unanswered save can cost the caller the full 30 s deadline in
  `waitForResourceFlush`.
- A timed-out test's body keeps running and can break later cases of the file through module-level mocks, so the
  failures after a timeout in one file are not independent findings.
- happy-dom ignores `<fieldset disabled>`: a handler behind one guards itself, and a test cannot rely on the fieldset to
  block input.
- Call `flushSync()` between a store write and unmount so `onDestroy` sees the new `$state` values for cleanup.
- In `src/` tests import `server/src/tests/testSupport.ts` dynamically through a specifier held in a constant with
  `/* @vite-ignore */`, as in `src/ts/storage/tests/resourceSyncAuxiliarySecrets.test.ts`. A static import compiles
  routes under the non-strict root `tsconfig.json`, breaking union narrowing in `pnpm check`.
- For a chat large enough to exceed V8's argument limit, keep a small gated case and run the full-size case in the slow
  tier. See `src/ts/storage/tests/resourceSyncHydration.test.ts`.
- Read the assertions in `docs/reports/audits/*/*/probes/`. Some probes pass when the bug is present. Others only record
  measurements.
- The wrapper keeps shared results in `<git common dir>/agent-test-cache/`, `flaky.jsonl` in
  `node_modules/.cache/agent-test/`, and `workingTreeId` uses a temporary index outside the checkout. A read-only review
  brief can allow those writes (cache store failures are non-fatal).
- Stop a background run by its PID. Matching the command text can also stop the calling shell or another worktree's run.
