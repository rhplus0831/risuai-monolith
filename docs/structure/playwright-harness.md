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

- `util/agentE2e.mjs` discovers specs recursively under `e2e/` in `loadSpecs`. See `defaultBase`, `selectSpecs`,
  `EVERY_SPEC_FILES`, `reachesBrowser`, `pageImportUses`, and `touchedNames` for baseline resolution and change
  matching.

### Browser stack

- `pnpm check` uses `e2e/tsconfig.json` for `@playwright/test` specs and helpers in `e2e/`. It skips
  `playwright.config.ts` and the `playwright-core` scripts in `util/playwright/`.
- `playwright.config.ts` uses one worker, system Chrome (`RISU_CHROME`, default `/usr/bin/google-chrome`) and
  `util/playwright/globalSetup.mjs`. Playwright retains traces on failure.
- `e2e/fixtures.ts` provides `test`, `expect` and `settle`. It installs `clearSafeBootAttempts` only on the injected
  context. Call it before the first load of any context you create.
- `e2e/tests/pageSession.ts` provides `pageSession` for direct JSON requests. Each page tracks its own errors and
  resource epoch, even in a shared context. Each `open` waits for `openApp` and a fresh request carrying `risu-auth`.
  The caller isolates the context and calls `settle` separately when it needs idle saves.
- `e2e/multiClient.ts` provides `session` for one or more clients. It clears safe boot attempts and returns
  `isolateContext`'s blocked URLs in `Session.blocked`. Its `open` already calls `settle` and checks document identity.
  See [Two-client checks](#two-client-checks) for `holdBatch` and `expectState`.
- `e2e/tests/provider.ts` starts a loopback HTTP server on a free port. `startProvider` returns its `origin` and
  shutdown controls. The spec controls replies and when to release a stream. Await `close()` for graceful shutdown or
  `close("force")` to stop accepting requests and drop held streams. Between cases, `closeAllConnections()` drops
  connections while keeping the listener on the same port.
- `e2e/tests/fixtureCleanup.ts` runs cleanup steps in order, reports every failure and preserves a prior test error.
  Allocate IDs before seeding so a lost response can still be followed by a check for a committed character.
- `util/playwright/stack.mjs` provides `startStack` for Vite and the self-host server, with `restartServer` and
  `deniedEgress` handles, plus `openApp`, `openCharacterChat`, `clearSafeBootAttempts` and `pluginFixtureOp`. `openApp`
  reads the dev page's stores. See `startStack` and `egressGuard` before overriding `serverEnv.NODE_OPTIONS`.
- `recordAppResponses(page, baseURL)` in `stack.mjs` records the body bytes of every `/api/…` and `/proxy2` response a
  page receives, for checks that search the traffic for credentials. The app aborts a request after each bounded read,
  which fails a copy read in the page, and the browser keeps no body of a response the app cuts off. `gaps` names each
  URL whose content the check cannot vouch for. Assert that it is empty.
- `startMeasurementServer(defaultPort)` in `stack.mjs` serves a production build on loopback. It waits for the child to
  report both its URL and temporary store before probing HTTP. Set `PORT` to override the port. Relative `RISU_DIST`
  paths resolve from the caller's working directory. Both launchers clean up on startup failure. Await `stop()` in
  `finally` after a successful start.
- `serverEnvironment` filters inherited server settings case-insensitively for dev servers, restarts and production
  measurements. Explicit fixture overrides take precedence.
- `util/playwright/offline.sh` uses Linux `unshare` and `ip` for loopback-only isolation of the stack, browser and
  mocks. `isolateContext` handles browser HTTP and the dev stack's `egressGuard` intercepts server `fetch`. Other
  transports can still reach the network without the namespace. Keep each context's live list of blocked URLs until the
  final `unexpectedEgress` check, as in `checkLiveUpdates.mjs`.
- `util/playwright/modelProfiles.mjs` and `util/playwright/modelProfiles.browser.mjs`: model and chat-binding fixtures
  for a mock provider ([Recipes](#recipes)).

### Check and measurement scripts

Run these `util/playwright/` scripts separately from the gate. Use disposable data when supplying `--base`.

- Against the dev stack: `checkLiveUpdates.mjs`, `checkCredentialTraffic.mjs`, `checkLlmTransport.mjs`,
  `checkStreamingModes.mjs`, `checkServerTransform.mjs`, `checkMcpFixes.mjs`, `checkDurableDrafts.mjs`,
  `checkAssetLifecycle.mjs` (asset sweep and a deleted chat's backup, via the dev clock offset), `checkBootCache.mjs`,
  `checkServerRestartRaces.mjs`, and, with real v3 plugins under `offline.sh`, `checkJobProtocol.mjs`,
  `checkJobHandoff.mjs` (two tabs hand a job off) and `checkChatInstances.mjs`
  ([chat instances](../reports/measurements/client/chat-instances-2026-11-25.md)).
- `util/playwright/checkHeadlessHost.mjs` drives the [persistent host](build-test-platforms.md#headless-host) under
  `offline.sh`. The sender uses `?safe=plugins` so only the host runs the plugin.
- Take the texts a check looks for from the app, as `checkAssetLifecycle.mjs` (`src/lang/en.ts`) and
  `checkJobHandoff.mjs` (the page's `language`) do. A copied text goes stale with the next rewording.
- `checkJobProtocol.mjs` reports unexpected main-frame document replacements (`HARNESS`). It retries once (`RERUN`) only
  for a destroyed execution context or detached frame when Vite logged a dependency reload between a participating
  client's last completed open and that client's unexpected navigation. Assertions and page errors remain fatal.
  `DISCARDED` retains the first error when retrying.
- `measurePluginData.mjs`: dev-stack plugin database and write measurements. Seed the plugin's `dbWrite` grant and
  last-grant time for setter measurements and the handoff fixture. See
  [plugin permissions](plugin-sandbox.md#invariants).
- `checkRecordsSmoke.mjs`, `checkLazyChatsSmoke.mjs` and `checkTwoClientSmoke.mjs` require `--base` for a running
  server. The last also needs `--restart-cmd`. Use a fresh Docker volume. The lazy-chat smoke requires summaries without
  chat bodies on either boot route and only the selected window on a cold open. A rename must reach the list through the
  feed without a new boot, summary read or chat read.
- `checkServerSend.mjs`, `checkServerButton.mjs`, `checkServerTrigger.mjs`, `checkServerJobMatrix.mjs`, and
  `checkSidebarChatStatus.mjs` start a dev stack by default and accept `--base` and `--password` for a running server.
  Read each header for mock-provider options. `checkServerSend.mjs` prints open alerts before opening chats (`ALERT`)
  and runs its DevTool preview only on the dev stack.
- `util/playwright/tests/smoke.mjs` provides `waitForApp` and `readInitialUi` for the records, send, button, trigger,
  transform and job matrix checks. Wait for the loaded UI and saved first-boot defaults before seeding: the first
  request with a token precedes the password prompt. The records and matrix checks use `watchDocument` to reject live
  updates observed only after a reload.
- Use `pausedReply` with `streamReply` in `smoke.mjs` to hold the provider after its first chunk. The send check waits
  for the new socket to receive the same job ID and partial text after reload. The matrix waits for the other tab to
  show the checkpoint and have its own send refused. Release the stream in teardown too.
- Run `pnpm build` before production measurements in headless Chrome. `measureRecords.mjs`, `measureCharacters.mjs`,
  `measureChats.mjs`, `measureHeap.mjs` (including duplicate large record strings) and `measureFileSources.mjs` use
  `startMeasurementServer`. `measureBoot.mjs` starts its own temporary server and also accepts `PORT` and `RISU_DIST`.
  Run these measurements under `offline.sh` for loopback-only networking. Their servers run without the dev fetch guard.
- `measureHeap.mjs` runs `util/playwright/tests/heapReport.mjs` in a separate process. Distinct lore text identifies
  which synthetic cards are still present in reachable heap strings. The check keeps one live control card and verifies
  that each deleted card disappears alongside the aggregate 2 MiB bounds.
- `measureRecords.mjs` starts the drag in the prompt preset picker so the timed drop carries the preset ID.
  `measureChats.mjs` caps the initial window at `LONG_MESSAGES` and waits for held and pending rows to clear before
  timing the next scroll. The bottom trim check requires more than `CHAT_ROW_CAP` mounted rows.
- `measureFileSources.mjs` opens the full character catalog for the thumbnail check. It verifies versioned 256-pixel
  requests from the service worker or, without one, the page. The latter displays blob URLs. The original-size
  comparison removes both the width and version parameters. When pointing `RISU_DIST` at a build with older catalog
  markup or a different thumbnail version, use `FILESRC_STEPS=files` to measure the gallery alone.
- `measureBoot.mjs` supplies `buildBootFixture` and `seedBootFixture` and compares every record of `BOOT_CACHED_KINDS`
  to a plain read. Both it and the dev check `checkBootCache.mjs` use `BOOT_RESOURCE_KINDS` for that read, excluding
  `characterVersions`. The [boot cache](resource-sync.md#boot-cache) stores whole characters. The dev check verifies
  warm claims at the previous revisions, a server response marking the TTS character cached and its credential ID in the
  installed snapshot.
- For `SCENARIOS=resume,resumeAway`, `measureBoot.mjs` waits for the current document's feed hello and registration. It
  counts revision requests as they start and checks completed reads. An unchanged resume needs none. After missing a
  change while hidden, the tab must make one replay or listing read on return and show the edit.
- `measureTransformLua.mjs` runs the server in process with inherited diagnostics overrides cleared.
  `probeDirectAssets.mjs` probes direct asset mechanics on its own server.
- `util/playwright/measureRenderWork.mjs`: render work, mount traces, a warm reopen (`return`, which exercises the
  finished-row cache), and screenshot peak memory on the dev stack under `offline.sh`. The screenshot probe opens
  selection before resetting peak memory and starts export with Capture All. See `coverageReader`, `processMemory`, and
  `resetPeak` and the results ([render work](../reports/measurements/client/render-work-budget-2026-11-05.md),
  [warm return](../reports/measurements/client/runtime-seam-phase2-2026-12-04.md)).
- `measureRenderWork.mjs` accepts `SERVER_PORT` and `VITE_PORT`. Both render and heap fixtures seed
  `ui.allowedCssImportHosts` and serve the approved stylesheet locally through browser routes. Heap measures face
  registration. Settled multi-message render scenarios also require the local webfont to load.
- For CDP call counts, use `detailed: true` so `await` resumptions do not count as calls. Time an uninstrumented run.
- See the [browser-check observations](../reports/measurements/toolchain/browser-check-observations-2026-11-11.md) for
  seeding, selectors, measuring, downloads, and heap snapshots.

## Flows

### Browser specs

1. `e2eSpecArgs` in `util/agentTest.mjs` accepts named specs or `--all`. Either replaces automatic selection, even with
   `--e2e-since=<rev>`. With neither, it compares the working tree, including untracked files, to `defaultBase`
   (`stage`/`origin/stage`, else `dev`/`origin/dev`, or `HEAD` at the base tip) or the given revision. When nothing
   matches it lists the specs and exits 2. Changes to the server entry or to the shared client startup (`src/main.ts`,
   `src/boot.ts` and `src/startApp.ts`) select every spec. The page must start the read and mount the app before the
   harness can observe readiness.
2. `selectSpecs` follows relative imports through `e2e/` and `util/playwright/`. It also matches mentions in the spec
   itself, including a repository path in a comment, a unique file name or a fixture directory. For a script named only
   by page imports, `pageImportUses` and `touchedNames` can narrow the set to specs reading affected names.
3. Check unnamed paths and skipped specs against the domain guide. In the spec, name the repository path beside each UI
   action under test. A page import used to inspect state can otherwise hide a change to the handler the UI calls.
   `util/agentE2e.test.ts` checks individual paths, including duplicate file names. Extensionless imports keep missing
   higher-priority paths and follow the first readable file. Deleting a preferred helper still selects its importers
   when a fallback takes over.
4. On a cache miss, `acquireLock` waits for the e2e lock, then `waitForE2ePorts` checks stack ports before Playwright
   starts. `--no-lock` skips only the lock. Specs share a server store, so failed specs have no isolated rerun.

### Two-client checks

- `session` uses each context's real HTTP, socket, and IndexedDB state. `prepareSessions` rebuilds both clients when
  setup reloads one, including when the second client triggers Vite to reload the first. After arming, `guard` fails the
  case if navigation invalidates loaded state and observers.
- When a raw batch could race the tab's save loop, navigate to `/manifest.json` after opening the app, as in
  `e2e/lazyChats.spec.ts`. Give teardown the fixture IDs and original shared records before writing. A batch can commit
  even when its response fails to reach the test.
- Use `holdBatch` to hold the first matching write before it reaches the server. Dispose it in `finally`. Disposal
  releases the write and retains the page route as a fallback to the context route. See the `dispose` comment for the
  in-flight routing race.
- Use `expectState` to check explicit content at the server before comparing the clients' mirrors and order. Close both
  contexts before `cleanupCharacter`, including on failure. Use `restoreRecords` for shared singleton values captured
  before seeding. See `e2e/multiClient.spec.ts`.
- `edits` makes mixed record/chat writes share a save cycle. Its trash branch awaits the trash route and the preceding
  save instead of queuing a batch op. For permanent deletion use `deleteChatForever` in `e2e/multiClient.spec.ts`.

## State

- Lock port 6199, held by listening, covers e2e runs.
- Specs use Vite on 5201. `util/playwright/globalSetup.mjs` exports the server URL on 6101 as `RISU_E2E_SERVER_URL` for
  direct checks such as `/health` in `e2e/stage5Features.spec.ts`. Standalone checks set their own ports.
- The dev stack's `save/` and the production measurement launcher's `measure-save/` live in temporary working
  directories. A dev `restartServer` keeps the same store and Vite process.

## Coupling

- `util/agentTest.mjs` shares the [Vitest wrapper](test-harness.md#test-wrapper)'s cache directory and stderr handling
  with separate entries for Playwright.
- `settle` waits for `resourceSyncIdle` on two consecutive polls. A halted or stopped adapter also counts as idle.
  Assert the stored value separately when testing persistence ([resource-sync](resource-sync.md#state)).
- `checkJobProtocol.mjs` rewrites `OWNER_ABSENT_MS` in `server/src/jobs/generationJobs.ts` by matching its exact
  declaration ([server-generation](server-generation.md#job-handoff)).

## Invariants

- `e2e/0-idleReload.spec.ts` must run first because it asserts the shared stack's first boot;
  `e2e/welcomeAndChatSettings.spec.ts` runs last because it changes the shared stack's settings.
- Use page `await import("/src/...")` to reach the app's own module instance on the dev stack. Give a second client its
  own browser context because tabs of one context share `localStorage`.

## Recipes

| Need                             | Agent command                                                    |
| -------------------------------- | ---------------------------------------------------------------- |
| Changes since base / uncommitted | `pnpm --silent test:agent --e2e`                                 |
| Uncommitted changes only         | `pnpm --silent test:agent --e2e --e2e-since=HEAD`                |
| Include changes since a revision | `pnpm --silent test:agent --e2e --e2e-since=<rev>`               |
| Named specs                      | `pnpm --silent test:agent --e2e e2e/<name>.spec.ts [more specs]` |
| Every spec                       | `pnpm --silent test:agent --e2e --all`                           |

Append `--list` to inspect selection without starting the stack, or `-g <grep>` to filter by title. See
[Browser specs](#browser-specs) for selection precedence.

- Point [profiles and slots](llm-requests.md#model-preset-slots) at a mock provider via `modelFixtureOps` in
  `util/playwright/modelProfiles.mjs` or `applyModelFixtureSettings` in `modelProfiles.browser.mjs`. Use `promptFixture`
  for prompt fields. The `presets` normalizer silently drops `aiModel`, `forceReplaceUrl` and `maxContext`.
- Sends require a [chat binding](chat-metadata.md#chat-binding). Spread `chatBindingFixture` from
  `util/playwright/modelProfiles.mjs` into the chat of the `create` op.
- To seed a non-credential field in `secrets`, copy only the readable fields with `llmSecretSiblings`, as
  `checkMcpFixes.mjs` and `checkServerJobMatrix.mjs` do. Replaying the masked read in a batch fails the
  [credential write rules](llm-credentials.md#invariants).

## Tests

- Run `pnpm --silent test:agent util/agentE2e.test.ts util/playwright/tests/stack.test.ts` for the harness. Both are
  Vitest suites in the default gate. The selector suite exercises discovery and import matching for nested specs. The
  stack suite uses fake children and HTTP with real temporary files to check Vite spawn failure cleanup and production
  listener and store readiness.
- For mounted controls, run `e2e/recordsCharacters.spec.ts` for character tabs, `e2e/settingsPages.spec.ts` for settings
  pages and named sections, and `e2e/welcomeAndChatSettings.spec.ts` for playground tools.
  `e2e/readersCharacters.spec.ts` exercises folder identity while the order changes.
- `e2e/lazyChats.spec.ts` checks the HypaV3 modal across a cold chat switch. `e2e/serverTransform.spec.ts` holds a real
  response across chats sharing a message ID and checks the mounted row and the next preview for stale results.
- `e2e/perChatSends.spec.ts` holds a stream through Stop and checks for one stored partial reply.
  `e2e/jobReattachAndScriptState.spec.ts` checks reattachment across a reload. `e2e/chatLoreOverrides.spec.ts` checks
  the prompt at the provider when a lore folder is disabled.
- Not tested directly: the wrapper's actual Playwright subprocess integration and its machine-wide e2e lock. Verify
  those entrypoints manually when changing those contracts.

## Known Hazards

### Gotchas

- Run one browser dev stack per checkout, apart from Vitest. `startStack` stacks and `pnpm dev` share
  `node_modules/.vite` unless `RISU_VITE_CACHE_DIR` is set (`vite.config.ts`; `pnpm dev:agent` sets its own), and
  dependency re-optimization reloads open pages. Keep the checkout unchanged during browser runs, including Markdown.
  Reloads can lengthen a run or fail a case with `Target page, context or browser has been closed`.
