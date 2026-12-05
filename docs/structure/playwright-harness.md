# Playwright Harness

## Scope

- Owns Playwright spec selection, the isolated browser stack and its fixtures, two-client checks, and the browser checks
  and measurement drivers in `util/playwright/`.
- Not here:
  - Vitest, the shared wrapper, and the slow tier → [test-harness](test-harness.md).
  - Boot fixtures and frozen browser parity captures → [test fixtures](test-harness.md#fixtures).
  - Build configuration and the persistent headless host → [build-test-platforms](build-test-platforms.md).
  - A domain's focused tests and browser gaps → the guide for the code under test.
  - Browser checks a finished plan left unrun → [manual checks](../backlog/manual-checks.md).

## Files

- `util/agentE2e.mjs` discovers specs recursively under `e2e/` in `loadSpecs`. See `selectSpecs`, `EVERY_SPEC_FILES`,
  `reachesBrowser`, `pageImportUses`, and `touchedNames` for change matching.

### Browser stack

- Plain `playwright-core` scripts in `util/playwright/` for captures and one-off observations, `@playwright/test` specs
  in `e2e/` for repeatable checks. `pnpm check` type-checks the specs and harness through `e2e/tsconfig.json`;
  `playwright.config.ts` and `util/playwright/` are outside its type-checking scope.
- `playwright.config.ts`: worker, Chrome (`RISU_CHROME`), and stack setup in `util/playwright/globalSetup.mjs`.
- `e2e/fixtures.ts`: the specs' `test`, `expect`, and `settle`. Call `clearSafeBootAttempts` before the first load in a
  separately created context. The fixture installs it only on the injected context.
- `e2e/multiClient.ts`: the reusable two-client harness (`session`, `holdBatch`, `expectState`). `session` also isolates
  its context and clears safe boot attempts.
- `util/playwright/stack.mjs`: `startStack` and its `restartServer` and `deniedEgress` handles, `isolateContext`,
  `unexpectedEgress`, `openApp`, `openCharacterChat`, `clearSafeBootAttempts`, and `pluginFixtureOp`. See the comments
  on `startStack` and `egressGuard` before overriding `serverEnv.NODE_OPTIONS`.
- `util/playwright/offline.sh`: prefix a check's command for loopback-only isolation of the stack, browser, and mocks.
- `util/playwright/modelProfiles.mjs` and `util/playwright/modelProfiles.browser.mjs`: model and chat-binding fixtures
  for a mock provider ([Recipes](#recipes)).
- The server `fetch` tripwire is `egressGuard` in `util/playwright/stack.mjs`.

### Check and measurement scripts

None is in the gate; all are in `util/playwright/`.

- Against the dev stack: `checkLiveUpdates.mjs`, `checkCredentialTraffic.mjs`, `checkLlmTransport.mjs`,
  `checkStreamingModes.mjs`, `checkServerTransform.mjs`, `checkMcpFixes.mjs`, `checkDurableDrafts.mjs`,
  `checkAssetLifecycle.mjs` (asset sweep via the dev clock offset), `checkBootCache.mjs`, `checkServerRestartRaces.mjs`,
  and, with real v3 plugins under `offline.sh`, `checkJobProtocol.mjs`, `checkJobHandoff.mjs` (two tabs hand a job off)
  and `checkChatInstances.mjs` ([chat instances](../reports/measurements/client/chat-instances-2026-11-25.md)).
- `util/playwright/checkHeadlessHost.mjs` drives the [persistent host](build-test-platforms.md#headless-host) under
  `offline.sh`. The sender uses `?safe=plugins` so only the host runs the plugin.
- Harness noise in two drivers: `checkJobProtocol.mjs` names a page reload the driver did not start as a failed case's
  cause (`HARNESS`) and reruns the case once when Vite logged its dependency reload (`RERUN`); `checkServerSend.mjs`
  prints any open alert's text before each chat open (`ALERT`).
- `measurePluginData.mjs`: dev-stack plugin database and write measurements. Seed the plugin's `dbWrite` grant and
  last-grant time for setter measurements and the handoff fixture. See
  [plugin permissions](plugin-sandbox.md#invariants).
- `checkRecordsSmoke.mjs`, `checkLazyChatsSmoke.mjs`, and `checkTwoClientSmoke.mjs` require `--base` for a running
  server. `checkTwoClientSmoke.mjs` also needs `--restart-cmd`. Use a fresh volume for a Docker smoke.
- `checkServerSend.mjs`, `checkServerButton.mjs`, `checkServerTrigger.mjs`, `checkServerJobMatrix.mjs`, and
  `checkSidebarChatStatus.mjs` start a dev stack by default and accept `--base` and `--password` for a running server.
  Read each header for mock-provider options. `checkServerSend.mjs` skips the DevTool preview against a production
  build.
- Measurements of a production build in headless Chrome: `measureRecords.mjs`, `measureCharacters.mjs`,
  `measureChats.mjs`, `measureHeap.mjs` (including duplicate large record strings), `measureBoot.mjs` (also the fixture
  builder `buildBootFixture`/`seedBootFixture`), and `measureFileSources.mjs`. Boot cache checks include every
  cached-kind record; characters are cached whole. `measureTransformLua.mjs` runs the server in process;
  `probeDirectAssets.mjs` probes the direct asset mechanics on its own server, not the app.
- `util/playwright/measureRenderWork.mjs`: render work, mount traces, a warm reopen (`return`, which exercises the
  finished-row cache), and screenshot peak memory on the dev stack under `offline.sh`. The screenshot probe opens
  selection before resetting peak memory and starts export with Capture All. See `coverageReader`, `processMemory`, and
  `resetPeak` and the results ([render work](../reports/measurements/client/render-work-budget-2026-11-05.md),
  [warm return](../reports/measurements/client/runtime-seam-phase2-2026-12-04.md)).
- For CDP call counts, use `detailed: true` so `await` resumptions do not count as calls. Time an uninstrumented run.
- See the [browser-check observations](../reports/measurements/toolchain/browser-check-observations-2026-11-11.md) for
  seeding, selectors, measuring, downloads, and heap snapshots.

## Flows

### Browser specs

Use `pnpm --silent test:agent --e2e [<spec>...]` for the affected specs. `e2eSpecArgs` in `util/agentTest.mjs` handles
named specs, `--all`, `--e2e-since=<rev>`, and the exit-2 list when nothing matches. Playwright flags such as
`-g <grep>` pass through. The wrapper uses the same cache directory and stderr handling as Vitest, with separate cache
entries. A failed spec has no isolated rerun because specs share one server store.

- Automatic selection compares the working tree, including untracked files, to `HEAD` or `--e2e-since=<rev>`.
  `selectSpecs` follows harness imports and file mentions. A script named only in a page import can narrow by the
  top-level names the spec reads. Name the covering specs when automatic selection misses behavior driven by the UI.
- The wrapper takes the e2e lock, then waits for the stack ports before Playwright calls `globalSetup`. See
  `acquireLock` and `waitForE2ePorts` for their separate failure paths. `--no-lock` skips the lock only.

### Two-client checks

- `session` uses each context's real HTTP, socket, and IndexedDB state. `prepareSessions` rebuilds both clients when
  setup reloads one, including when the second client triggers Vite to reload the first. After arming, `guard` fails the
  case if navigation invalidates loaded state and observers.
- Use `holdBatch` to hold the first matching write before it reaches the server. Dispose it in `finally`. Disposal
  releases the write and retains the page route as a fallback to the context route. See the `dispose` comment for the
  in-flight routing race.
- Use `expectState` to check explicit content at the server before comparing the clients' mirrors and order. Close both
  contexts before `cleanupCharacter`, including on failure, because the server store is shared by all specs in the run.
- `edits` makes mixed record/chat writes share a save cycle. Its trash branch awaits the trash route and the preceding
  save instead of queuing a batch op. For permanent deletion use `deleteChatForever` in `e2e/multiClient.spec.ts`.

## State

- Lock port 6199, held by listening, covers e2e runs.
- Stack ports: the e2e stack is fixed at server 6101, Vite 5201 (`util/playwright/globalSetup.mjs`). A check's default
  ports are in the script.
- The stack's working directory is temporary, so its `save/` lives as long as the run.

## Coupling

- `util/agentTest.mjs` supplies the wrapper. See [Test wrapper](test-harness.md#test-wrapper) for the shared cache and
  output handling.
- `settle` reads `resourceSyncIdle` ([resource-sync](resource-sync.md#state)). `checkJobProtocol.mjs` rewrites
  `OWNER_ABSENT_MS` in `server/src/jobs/generationJobs.ts` by matching its exact declaration
  ([server-generation](server-generation.md#job-handoff)).

## Invariants

- `e2e/0-idleReload.spec.ts` must run first because it asserts the shared stack's first boot;
  `e2e/welcomeAndChatSettings.spec.ts` runs last because it changes the shared stack's settings.
- Use page `await import("/src/...")` to reach the app's own module instance on the dev stack. Give a second client its
  own browser context because tabs of one context share `localStorage`.

## Recipes

| Need          | Agent command                                                                                            |
| ------------- | -------------------------------------------------------------------------------------------------------- |
| Browser specs | `pnpm --silent test:agent --e2e [e2e/<name>.spec.ts]`; selection rules: [Browser specs](#browser-specs). |

- Point a check at a mock provider: write a model profile and the model preset's slots
  ([model profiles and slots](llm-requests.md#model-preset-slots)), never `aiModel`, `forceReplaceUrl`, or `maxContext`
  on a `presets` record, whose normalizer drops them without an error. Use `util/playwright/modelProfiles.mjs`
  (`modelFixtureOps` for the batch, `promptFixture` for the prompt half) or, in the page, `modelProfiles.browser.mjs`
  (`applyModelFixtureSettings`).
- Send from a check: bind its chat ([chat bindings](chat-metadata.md#chat-binding): a chat without a complete binding is
  not sent). Spread `chatBindingFixture` (`util/playwright/modelProfiles.mjs`) into the seeded chat's `create` op.

## Tests

- `util/agentE2e.test.ts` exercises spec selection, including discovery and import matching for nested specs. It has no
  slow tag or e2e membership.
- Focused command: `pnpm --silent test:agent util/agentE2e.test.ts`.
- Not tested directly: the wrapper's actual Playwright subprocess integration and its machine-wide e2e lock. Verify
  those entrypoints manually when changing those contracts.

## Known Hazards

### Gotchas

- Run one browser dev stack per checkout, apart from Vitest. `startStack` stacks and `pnpm dev` share
  `node_modules/.vite` unless `RISU_VITE_CACHE_DIR` is set (`vite.config.ts`; `pnpm dev:agent` sets its own), and
  dependency re-optimization reloads open pages. Keep the checkout unchanged during browser runs, including Markdown.
  Reloads can lengthen a run or fail a case with `Target page, context or browser has been closed`.
