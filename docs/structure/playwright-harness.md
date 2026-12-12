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

- `pnpm check` uses `e2e/tsconfig.json` for `@playwright/test` specs and helpers in `e2e/`. It skips
  `playwright.config.ts` and the `playwright-core` scripts in `util/playwright/`.
- `playwright.config.ts` uses one worker, system Chrome (`RISU_CHROME`, default `/usr/bin/google-chrome`) and
  `util/playwright/globalSetup.mjs`. Playwright retains traces on failure.
- `e2e/fixtures.ts` provides `test`, `expect` and `settle`. It installs `clearSafeBootAttempts` only on the injected
  context. Call it before the first load of any context you create.
- `e2e/multiClient.ts` provides `session` for one or more clients. It clears safe boot attempts and returns
  `isolateContext`'s blocked URLs in `Session.blocked`. See [Two-client checks](#two-client-checks) for `holdBatch` and
  `expectState`.
- `util/playwright/stack.mjs`: `startStack` and its `restartServer` and `deniedEgress` handles, `isolateContext`,
  `unexpectedEgress`, `openApp`, `openCharacterChat`, `clearSafeBootAttempts`, and `pluginFixtureOp`. See the comments
  on `startStack` and `egressGuard` before overriding `serverEnv.NODE_OPTIONS`.
- `util/playwright/offline.sh` uses Linux `unshare` and `ip` for loopback-only isolation of the stack, browser and
  mocks. `isolateContext` handles browser HTTP and `egressGuard` intercepts server `fetch`. Other transports can still
  reach the network without the namespace.
- `util/playwright/modelProfiles.mjs` and `util/playwright/modelProfiles.browser.mjs`: model and chat-binding fixtures
  for a mock provider ([Recipes](#recipes)).

### Check and measurement scripts

Run these `util/playwright/` scripts separately from the gate. Use disposable data when supplying `--base`.

- Against the dev stack: `checkLiveUpdates.mjs`, `checkCredentialTraffic.mjs`, `checkLlmTransport.mjs`,
  `checkStreamingModes.mjs`, `checkServerTransform.mjs`, `checkMcpFixes.mjs`, `checkDurableDrafts.mjs`,
  `checkAssetLifecycle.mjs` (asset sweep via the dev clock offset), `checkBootCache.mjs`, `checkServerRestartRaces.mjs`,
  and, with real v3 plugins under `offline.sh`, `checkJobProtocol.mjs`, `checkJobHandoff.mjs` (two tabs hand a job off)
  and `checkChatInstances.mjs` ([chat instances](../reports/measurements/client/chat-instances-2026-11-25.md)).
- `util/playwright/checkHeadlessHost.mjs` drives the [persistent host](build-test-platforms.md#headless-host) under
  `offline.sh`. The sender uses `?safe=plugins` so only the host runs the plugin.
- On failure, `checkJobProtocol.mjs` reports unexpected main-frame navigations during that attempt (`HARNESS`). It
  retries once if Vite logged a dependency reload during the failure (`RERUN`). `checkServerSend.mjs` prints open alerts
  before each chat open (`ALERT`).
- `measurePluginData.mjs`: dev-stack plugin database and write measurements. Seed the plugin's `dbWrite` grant and
  last-grant time for setter measurements and the handoff fixture. See
  [plugin permissions](plugin-sandbox.md#invariants).
- `checkRecordsSmoke.mjs`, `checkLazyChatsSmoke.mjs` and `checkTwoClientSmoke.mjs` require `--base` for a running
  server. The last also needs `--restart-cmd`. Use a fresh Docker volume.
- `checkServerSend.mjs`, `checkServerButton.mjs`, `checkServerTrigger.mjs`, `checkServerJobMatrix.mjs`, and
  `checkSidebarChatStatus.mjs` start a dev stack by default and accept `--base` and `--password` for a running server.
  Read each header for mock-provider options. `checkServerSend.mjs` skips the DevTool preview against a production
  build.
- Run `pnpm build` before measuring in headless Chrome with `measureRecords.mjs`, `measureCharacters.mjs`,
  `measureChats.mjs`, `measureHeap.mjs` (including duplicate large record strings), `measureBoot.mjs` (also the fixture
  builder `buildBootFixture`/`seedBootFixture`) and `measureFileSources.mjs`.
- `measureBoot.mjs` compares every record of `BOOT_CACHED_KINDS` to a plain read. Both it and `checkBootCache.mjs` use
  `BOOT_RESOURCE_KINDS` for that read, excluding `characterVersions`. See [boot cache](resource-sync.md#boot-cache) and
  [Gotchas](#gotchas).
- `measureTransformLua.mjs` runs the server in process. `probeDirectAssets.mjs` probes direct asset mechanics on its own
  server.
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

1. `e2eSpecArgs` in `util/agentTest.mjs` accepts named specs or `--all`. Either replaces automatic selection, even with
   `--e2e-since=<rev>`. With neither, it compares the working tree, including untracked files, to `HEAD` or the given
   revision. When nothing matches it lists the specs and exits 2.
2. `selectSpecs` follows relative imports through `e2e/` and `util/playwright/`. It also matches mentions in the spec
   itself, including a repository path in a comment, a unique file name or a fixture directory. For a script named only
   by page imports, `pageImportUses` and `touchedNames` can narrow the set to specs reading affected names.
3. Check unnamed files and skipped specs against the domain guide. Name paths exercised only by UI actions in the spec.
   `util/agentE2e.test.ts` checks these selections for suggestions, Structured Memory and its Log. Unresolved
   extensionless imports still select their importers when the changed helper was deleted.
4. On a cache miss, `acquireLock` waits for the e2e lock, then `waitForE2ePorts` checks stack ports before Playwright
   starts. `--no-lock` skips only the lock. Specs share a server store, so failed specs have no isolated rerun.

### Two-client checks

- `session` uses each context's real HTTP, socket, and IndexedDB state. `prepareSessions` rebuilds both clients when
  setup reloads one, including when the second client triggers Vite to reload the first. After arming, `guard` fails the
  case if navigation invalidates loaded state and observers.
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
- The stack's working directory is temporary, so its `save/` lives as long as the run.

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
| Uncommitted changes              | `pnpm --silent test:agent --e2e`                                 |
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

- `util/agentE2e.test.ts` exercises spec selection, including discovery and import matching for nested specs. It has no
  slow tag or e2e membership.
- Focused command: `pnpm --silent test:agent util/agentE2e.test.ts`.
- Not tested directly: the wrapper's actual Playwright subprocess integration and its machine-wide e2e lock. Verify
  those entrypoints manually when changing those contracts.

## Known Hazards

### Gotchas

- `checkBootCache.mjs` still expects a legacy `oaiTTSConfig.apiKey` in its fixture and can fail at `keyed.chaId`.
  Characters now cache whole with TTS credential IDs. See the [issue inbox](../backlog/found-issues.md#test-tooling).
- Run one browser dev stack per checkout, apart from Vitest. `startStack` stacks and `pnpm dev` share
  `node_modules/.vite` unless `RISU_VITE_CACHE_DIR` is set (`vite.config.ts`; `pnpm dev:agent` sets its own), and
  dependency re-optimization reloads open pages. Keep the checkout unchanged during browser runs, including Markdown.
  Reloads can lengthen a run or fail a case with `Target page, context or browser has been closed`.
