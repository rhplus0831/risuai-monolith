# Build, Service Worker, Release

## Scope

- Owns package and build config, the dev runners, the unattended system Chrome host (`pnpm host:headless`),
  documentation and analysis tools, the PWA worker and manifest, the userscript bridge, release identifiers, and repo
  dotfiles.
- Not here:
  - Shared test commands and Vitest → [test-harness](test-harness.md).
  - Playwright and browser checks → [playwright-harness](playwright-harness.md).
  - Remote Host behavior, handoff and `fetchNative` → [network-jobs](network-jobs.md).
  - Server process, routes, and Docker → [self-host-server](self-host-server.md).

## Files

### Relevant `package.json` scripts

See `package.json` for commands and [test-harness](test-harness.md#recipes) for tests and `check:tests`.

- `dev` starts Vite alone. Pair it with `server` (Node runs `server/src/main.ts` with type stripping) or
  `server:local-only` (loopback). [Dev runner](#dev-runner) starts both with `dev:agent` or `dev:human`.
- [`host:headless`](#headless-host) runs system Chrome as an unattended Remote Host.
- `build` runs Vite with source maps, then `util/compressDist.mjs`.
- [Changed-file checks](#changed-file-checks) explains `check`, `check:changed` and `format:changed`. `format` and
  `format:check` run repository-wide Prettier. The check caches in `node_modules/.cache/prettier/`.
- See [Documentation check](#documentation-check) for `check:docs` and `docs:*`.

### Changed-file checks

- `util/changedChecks.mjs` implements `format` and `types`. See its header and `resolveBase` (`stage`/`origin/stage`,
  else `dev`/`origin/dev`, or `--base <ref>`), `isInert` and `typeCheckTargets`, `ownersLine`, and `typeCheckVerdict`.
- `pnpm check` selects all four programs (`svelte-check`, `tsc server`, `tsc e2e`, and `tsc util`). It uses Git for
  result-cache keys and omits the changed-path lookup and owner line. `pnpm check:changed` selects `tsc util` for
  tooling, server, shared, dependency, and other non-inert changes outside `src/`, `e2e/`, and `public/`. Run
  `pnpm check --force` to run all four without replay, as `util/ci/check.sh` does.
- `util/typeCheckCache.mjs` owns result replay across worktrees, including failures. See its header and `programKey`,
  `checkSettings`, `workingTreeFiles` and `cachedRun` for key inputs, retention and bypass. The caller in
  `util/changedChecks.mjs` computes the complete input key again after a run, including git-ignored source inputs.
  `tsc util` also hashes its `--listFilesOnly` inputs (`compilerInputsDigest`), so edits to installed declarations
  invalidate its result. [Type-check measurements](../reports/measurements/toolchain/type-check-time-2026-11-12.md).
- `util/agentTest.mjs` shares its cache in `<git common dir>/agent-test-cache/` via `workingTreeFiles` and `programKey`,
  and `util/workingTree.mjs` `workingTreeId` serves both caches ([test wrapper](test-harness.md#test-wrapper)).

### Documentation check

- `util/docsBudget.mjs` implements `pnpm check:docs` over `STRUCTURE.md` and the guides. `checkDocs` fails only on
  structural and reference integrity rules (`sections`, `hazards`, `unresolved-link`, `missing-path`, `self-link`,
  `label`, `ownership`, `verified`); `nearTarget` emits non-failing `near` and `over-soft-limit` warnings for all size,
  item-length, and parenthesis-depth soft limits ([README](README.md#size-limits)). Run plain `pnpm check:docs` as the
  gate. `--report` exits 0 on findings, omits `verified`, and adds stale-identifier counts from `util/docsLedger.mjs`.
- For code spans naming repository paths, see `pathChecker` and `pathProblem` in `util/docsBudget.mjs` for brace
  expansion, glob matching, and git-ignored runtime paths. Check identifiers and bare file names with targeted `rg`. The
  link check covers relative `.md` links and local heading anchors.
  [Doc Maintenance](README.md#update-and-verify-a-guide) gives the workflow. Use these entrypoints when changing the
  tools.

- `util/docsRead.mjs` implements `pnpm docs:read`. See its header for heading matching, `--all`, and multi-guide syntax.
  `readCommand` switches to multi-guide mode if the first argument names no guide and has text on both sides of `:`. In
  `multiSectionReport`, misses warn on stderr and set exit status 2 while other sections still print. The outline prints
  the whole-guide hint for `STRUCTURE.md` and guides within `SMALL_GUIDE_BYTES`.
- `util/docsFind.mjs` implements `pnpm docs:find [--guide <name>] [--] <term>...`. `searchFiles` requires every term
  within one heading's own text, including its title. Exact then partial heading matches outrank body hits.
  `findCommand` prints up to `MAX_RESULTS` sections with read commands, exits 1 for no match and 2 for bad arguments.
- `util/docsOwner.mjs` resolves `pnpm docs:owner` from `docs/structure/ownership.json`. Its header defines the globs,
  precedence and shared groups. `checkOwnership` detects wholly shadowed rules, not individually misrouted paths.
- `util/docsContracts.mjs` lists module headers, documented and undocumented exports and re-exports for
  `pnpm docs:contracts <file-or-dir>...`. Parse errors go to stderr and set exit status 1 while valid files still print.
  See its header for file types and directory exclusions.
- `util/docsLedger.mjs` implements `pnpm docs:ledger`. The base comparison checks `Files` and `Flows` against the
  working guide and its named targets. `--stale` compares identifiers in all sections with the source vocabulary. See
  the header for exclusions and exit statuses.
- `util/docsDue.mjs` counts non-merge commits on owned paths for `pnpm docs:due` using today's rules. `ownershipName`
  falls back to an area only when no rule names its subguide. `--verified` records `HEAD` in
  `docs/structure/verified.json`. Only `docs:due` checks that a recorded commit exists.
- `util/guideReads.mjs` implements `pnpm docs:reads [--out <file>] [<dir>...]`. Its header gives the scope of local
  Claude Code transcript counts. `shellArguments` joins Bash line continuations outside single quotes. Save measurements
  under `docs/reports/measurements/toolchain/`.

### Config files

- `vite.config.ts`: the client build and dev server. See `server` for port and proxy settings, `cacheDir` for
  `RISU_VITE_CACHE_DIR`, `risu-node-flag` for dev HTML injection, `risu-build-info` for build-only
  `dist/build-info.json`, and `define` for `__RISU_BUILD__`, read through `src/ts/buildInfo.ts`. Builds use
  `clientDiagnostics` to route client warnings, errors, status and the explicit `logSites` through
  [masked console output](diagnostics.md#browser). `@rollup/plugin-strip` then removes other static console calls,
  including those in dependencies. Builds minify with `oxc`.
- `vite.config.ts` `boundedImageResources` redirects html-to-image's `dataurl` module to
  `src/ts/process/files/htmlToImageDataUrl.ts`, a bounded resource cache that `globalApi.withFileSrcFetch` clears. Its
  `optimizeDeps` excludes `html-to-image` so dev prebundling keeps the redirect. `vitest.config.ts` repeats the plugin
  ([test side](test-harness.md#coupling)); change both together.
- `optimizeDeps.include` prebundles the lazy subtitle encoder `@breezystack/lamejs` on dev server startup. Discovering
  it after opening the playground can trigger a page reload and discard the current modal.
- `server/src/buildInfo.ts` `resolveBuildInfo`: `RISU_BUILD_COMMIT`, `RISU_BUILD_DATE`, `RISU_BUILD_DIRTY` give the
  build id without git, as the `Dockerfile` build arguments do; otherwise git. The id's shape is in [State](#state).
- `util/compressDist.mjs`: after Vite, writes the smaller `.br` and `.gz` siblings into `dist/`; its extensions are
  `STATIC_COMPRESSIBLE_EXTENSIONS` from `server/src/http/staticCache.ts`, which serves them, and its header holds the
  size and quality rules.
- These are JSON, so their facts stay here:
  - `tsconfig.json` includes TypeScript, JavaScript and Svelte files under `src/`, `shared/**/*.ts`, and `public/sw.js`.
    Its `exclude` omits TypeScript files directly under a client web directory. It enables `noEmit` and
    `allowImportingTsExtensions` and leaves JavaScript diagnostics off.
  - `server/tsconfig.json`: strict, `erasableSyntaxOnly`, `lib: es2023` without DOM; includes `src/**/*.ts` and
    `../shared/**/*.ts`, so `pnpm check` strict-checks the shared persisted types.
  - `e2e/tsconfig.json`: extends the root config and includes `**/*.ts` relative to `e2e/`, plus the existing client
    ambient declarations and Node, Playwright, and File System Access types. Type-only `/src/*`, `/shared/*`, and
    `/util/*` mappings resolve browser imports. `pnpm check` type-checks the specs and harness.
  - `util/tsconfig.json`: checks `util/**/*.ts` non-strict with NodeNext resolution, `erasableSyntaxOnly`, and no emit.
    It resolves imports from `.mjs` without checking JavaScript and uses the ES2023 library plus `es2024.promise` for
    Node's `Promise.withResolvers`. `util/headlessHostConfig.mjs` brings in `server/src/listenConfig.ts` and
    `shared/events.ts` with its transitive imports.
  - `tsconfig.node.json` checks the Vite config and its build-info imports with ESNext/bundler resolution; declarations
    and build metadata stay in `node_modules/.cache/tsc/`. It is outside `pnpm check`; run
    `pnpm exec tsc -p tsconfig.node.json --noEmit` directly.
  - `.prettierrc.json`: 4-space indent, double quotes, semicolons, width 120, 2-space for JSON/YAML/Markdown,
    `prettier-plugin-svelte`, `proseWrap: "always"` for `STRUCTURE.md` and `docs/structure/`.
- `.prettierignore` owns formatting exclusions, including `public/sw.js`.
- `.npmrc` owns the pnpm settings, including `minimum-release-age` for dependency resolution. See its comments before
  changing the pnpm major or resolving an urgent upgrade.

### Dev runner

- `util/agentDev.mjs` runs `pnpm dev:agent` and `pnpm dev:human`. Its header gives mode defaults and overrides. Look up
  `spawnManaged` and `stopGroup` for process groups, `assertPortFree` and `waitForListener` for port checks, and
  `acquireSandboxLock` for `save-agent.lock`.
- `util/agentDevHost.mjs` `resolveAgentDevHost` owns `RISU_AGENT_DEV_HOST`, including Tailscale lookup and the loopback
  default. Its header explains the secure-context requirement for login and the service worker.
- `util/agentDataSandbox.mjs` `prepareAgentDataSandbox` owns `RISU_AGENT_DATA_MODE` and what gets cloned from `save/` to
  `save-agent/`. See `replaceSandbox` for the staging swap.
- Test command environment and agent restrictions: [human gate](test-harness.md#human-gate).

### Headless host

- `util/headlessHost.mjs` runs `pnpm host:headless` against a running local server. It uses system Chrome and the
  `playwright-core` development dependency. See `launchBrowser`, `watchAuth`, `handleDialog`, `scheduleRestart` and
  `shutdown` for the process contract, and [Headless host startup](#headless-host-startup) for the app handoff.
- `util/headlessHostConfig.mjs` owns host settings, restart timing and log redaction. See `readHeadlessHostConfig` and
  `chromeCandidates` for environment variables, defaults and the Linux, Windows and macOS Chrome paths. On Windows
  `envValue` prefers the exact key, including a blank value, then checks case-insensitively.
- A profile holds the app's login. `RISU_HEADLESS_HOST_PROFILE` accepts an absolute path or one relative to the repo
  root. The default `host-profile/` stays out of Git, Docker and Prettier. Profile creation uses mode `0700` on systems
  that honor it.
- Set `RISU_HEADLESS_HOST_PORT` to Vite's port for a dev stack. See `resolveHeadlessHostAddress` for the numeric
  loopback requirement.

### Analysis scripts

- `util/heap/snapshot.mjs` (`summarize`, `diffSnapshots`, `retainers`, `dominators`, `heapReport`): reads a
  `.heapsnapshot` larger than V8's maximum string; `util/heap/analyze.mjs` is its command line. Neither prints string
  content or a property key unless asked, so user snapshots stay local data.
- `util/upstream/checkBinCompat.mjs` (manual, not in `pnpm test`): runs upstream RisuAI's own `.bin` decoder and boot
  defaults on this server's output, `--target legacy` (the default) or `--target current`, and `--bin <file>` on an
  existing export. Its header holds the usage, the environment, the checks, and the exit codes. Metatron's export is the
  legacy format, which both targets read. Use trusted local files: upstream's decoder runs in this process.
- `util/upstream/upstreamHarness.mjs` (`UPSTREAM_TARGETS`, the `REAL`, `EXTRACT`, and `OVERRIDES` tiers) loads one
  target per process, lists what neither target runs, and holds each target's approved stub uses.
- Structured Memory fixture measurements and `util/memoryEval.mjs` are in
  [the read guide](structured-memory/read.md#tests).
- `util/sendProbe.mjs` times one chat's `preview` or `send` job with the server in process on a temporary save. See its
  header and `prepareCopy` for the SQLite copies, asset symlink, private copy of the Transformers model cache, and
  content-free reports. Use the server's own checkout so the probe loads the same code as the running server.
- The send probe aborts a `send` at the first provider request. Its default network mode permits embedding and remote
  token-count calls. `--network none` restricts probe fetches and model-worker downloads to loopback. See `probeFetch`
  for admission in the probe process.
- The send probe starts with an empty persistent local token count cache. `--tokenizer-caching off` disables the
  in-memory id cache. Warm runs still read persistent counts. See [tokenizer state](tokenizers.md#state).

### Service worker and PWA

- There is no mobile (Capacitor) build. Installation is only through the PWA manifest.
- `public/manifest.json`: `file_handlers` for `.charx`, `.risup`, `.risum` go through `launchQueue` to
  `characterURLImport`; `share_target` posts multipart form data to the worker's `/sw/share` with the `character`
  (`.charx`), `preset` (`.risup`), and `module` (`.risum`) file entries.
- `public/sw.js`: the hand-written, unbundled worker. Its header holds the routes, cache and update contract. Look up
  `fetchAsset`, `getAssetAuth`, `signAssetAuth`, `readAssetKeyPair` (signed asset loads), `getSource`, `registerCache`,
  `checkCache` (the cache fallback), and `showPushNow`, `windowState`, `appendPushRecords`, `openFromNotification` (Web
  Push). `pendingDownloads` holds the one-use paths for [local downloads](global-api.md#streamed-downloads). Each path
  expires after 30 seconds if the browser does not claim it.
- `util/risuUserscript.user.js`: exposes `GM_fetch` as `unsafeWindow.userScriptFetch`, which `globalFetch` uses when
  present, after its local-network and plain-fetch routes.

## Flows

### Production

`pnpm build` runs Vite, then `util/compressDist.mjs` writes smaller `.br` and `.gz` siblings into `dist/`. The Hono
self-host server (`pnpm run server`, `server/src/`) negotiates those siblings for app files while keeping HTML and Range
requests as identity ([static routes](self-host-server.md#routes)). Docker runs the same build and copies `dist/` with
its siblings into the runtime image. Served any other way (static hosting), the client shows the `NodeServerRequired`
notice. There is no desktop build.

### Development

`pnpm run server` plus `pnpm dev`, or `pnpm dev:agent` for both. Vite proxies `/api`, `/proxy`, `/proxy2`, and
`/hub-proxy` (with WebSockets) to the server (`RISU_DEV_SERVER`, default `http://localhost:6001`); the dev caveats are
in [self-host-server](self-host-server.md).

- The combined runner calls the server's `readListenConfig` before preparing storage or spawning either child. Its
  automatic agent sandbox takes a lock and is prepared once per run, so server watch restarts reuse it. An explicit
  `RISU_SAVE_DIR` serves that path directly and bypasses the sandbox and lock.
- The runner waits for the first server listener before starting Vite, since a failed server can leave `node --watch`
  alive. It chooses the Vite proxy's HTTP or HTTPS target from the certificate pair the server uses.
- Vite's `risu-node-flag` injects `__NODE__` and the shell-derived `__RISU_AI_DISCLOSURE__` for dev HTML. Production
  HTML gets both flags in the server's `serveCachedIndex`, so the built index stays reusable.

### Headless host startup

- The startup probe in `listenerScheme` chooses HTTP or HTTPS. If Node cannot verify the loopback certificate,
  `launchBrowser` gives Chrome an exception for that public key. Chrome applies it to any origin presenting the same
  key. Restart the script after replacing the certificate to probe again.
- `hostLocalStorageValues` seeds host mode and name before each document starts so the tab boots as a Remote Host.
  `handleDialog` waits for that document's `/api/test_auth` answer before touching a secret input. Set an unset server
  password from a person's browser. `RISU_HEADLESS_HOST_PASSWORD` is entered once per run when login requires it. A
  subsequent run can reuse the profile's login.
- The host presses Escape on ordinary app dialogs, which refuses plugin permission prompts until the page reloads. An
  answer given on another device counts on the host at once. Use Settings → Plugin in a signed-in browser to give
  unattended plugins [standing grants](plugin-sandbox.md#permission-list). Plugin
  [chat instances](plugin-chat-instances.md#what-a-chat-instance-sees) use the same grants.
- `scheduleRestart` and `tick` use the app's visible Remote Host screen to measure ready time. Only a full minute of
  live, ready time resets backoff. A live plugins-off page can accrue ready time while waiting for safe boot to settle.
- Once settled and idle (`data-busy="false"`, plugins enabled), `tick` clicks `[data-server-update-reload] button` on
  `[data-server-update-notice]`. Queued writes and page-close holds keep the page busy. `lastUpdateReloadBuild` prevents
  a loop if the same build notice survives reload. A connected feed without a notice clears it. Dismissing an unload
  warning also lets the host retry when idle. See the [reload limits](#limitations).

### CI

- `.github/workflows/ci.yml` runs `check` on pushes to `main` and PRs targeting it. It enables Corepack and passes the
  cached store via `PNPM_STORE_DIR` to `util/ci/check.sh`. See the workflow for setup and cancellation and the script's
  header for the gate sequence, which includes `CI=1 pnpm test` and excludes slow and e2e tests.
- The job uses no secrets or `save/` data. A person can run the same script locally. Agents use
  `pnpm --silent test:agent` (V1).
- `dev`, the branch work lands on, is left out of the triggers on purpose (owner, 2026-11-20): it mainly carries data
  between the owner's test server and the agents' sandbox server, and every agent session already runs the equivalent
  checks before it finishes.

### Direct assets

The page, the worker, and the server's asset route together ([assets](assets.md) for `getFileSrc`'s side,
[self-host-server](self-host-server.md) for the route):

- `src/ts/bootstrap.ts` `registerSw` registers `public/sw.js` and `probeSw` reads `/sw/init` immediately on controlled
  pages. Uncontrolled pages give a fresh installation 100 ms to claim them and send `risu-claim` to an active worker to
  repeat `clients.claim()` after a hard reload. Direct URLs require a ready, controlling worker and a successful JSON
  response with `directAssets === true`. See the [asset flow](assets.md#flows) for re-probes and controller-loss
  recovery and `registerSw` for the bounded reload.
- In direct mode, `globalApi.getFileSrc` hands out `/api/asset/<hex>` URLs. The worker signs eligible subresource loads
  with the page's key in `fetchAsset`.
- With it off, a page using the worker checks `risuCache` itself, registers a miss through `/sw/register/<hex>`, and
  loads `/sw/img/<hex>`; `/sw/check` serves only when page-side Cache Storage lookup is unavailable or fails. Without a
  usable worker cache path, `getFileSrc` uses an object URL for bytes it can read. Activation drops `/sw/img/` entries.
  `getSource` can recover an eligible subresource miss from the signed route, preserving an issued URL.
- The page's opt-in [traffic meter](diagnostics.md#browser) sends its switch to the controller as `risu-traffic-meter`.
  The worker posts fetch timing sizes as `risu-traffic` to one controlled window until told to stop. After a worker
  restart the page repeats the off signal on receipt of a report. The worker stores no entries.

### Share target

The worker caches the first supported file posted to `/sw/share` at `/sw/share/<kind>` and redirects to
`/#share_<kind>`. Without a supported file the redirect goes home. `bootstrap.ts` starts resource sync before calling
`characterURLImport` so imports can wait for a save. It invokes the importer before the router rewrites the URL.

`importPendingShare` reads Cache Storage even on an uncontrolled page. A missing API or cache entry skips the import.
Card, preset and module importers take a Blob. Only a truthy result deletes the entry. A module counts as consumed once
added locally, even if the save goes unacknowledged, to avoid duplicate imports. See
[save acknowledgement](characters-modules.md#saving-imported-records).

### Worker Web Push

[Web Push](network-jobs.md) from the server to the worker and on to the page:

- The server's chat tag comes from `shared/notifications.ts` `COMPLETION_NOTIFICATION_TAG`. In `public/sw.js`,
  `showPushNow` owns the display, sound and close rules, including the page's `playMessage` interaction.
- Before display the worker posts `risu-push-completion` with the checked chat route and optional revision to the app's
  windows. `src/ts/network/pushNotifications.ts` checks both for `onCompletionPush`. See
  [push delivery](network-jobs.md#push-delivery) for when `refreshChatAfterPush` rereads the chat.
- `notificationclick` uses `openFromNotification` to focus an app window and, for a chat route, post `risu-open-route`.
  The page answers through a `MessageChannel`. Without a positive answer within 2 s, the worker navigates that window or
  opens one.
- `appendPushRecords` writes content-free push and click records to IndexedDB `risu-sw-diagnostics`.
  [Browser diagnostics](diagnostics.md#browser) reads them into the report.
- The worker has no `pushsubscriptionchange` handler. The signed-in page owns subscription reconciliation. See
  [Web Push](network-jobs.md#web-push).

## State

- Compatibility version: `version.json` and `src/ts/storage/database.svelte.ts` `appVer` (marked `APP_VERSION_POINT`),
  the upstream RisuAI release the [upstream ledger](../backlog/upstream-ledger.md) has triaged through. CBS
  `{{metadata::version}}` and `{{metadata::majorver}}`, the boot cache, and the server's `serverAppVersion` read it.
  `getVersionString` appends `appSubVer` when set.
- Fork version: `version.json` `metatron` (kept from the fork's former name, Metatron), raised by hand before a release
  to `main` and independent of the upstream release. `MainMenu.svelte` shows it after the compatibility version
  (`v<version>/Monolith-<metatron>`).
- Build id: `shared/buildInfo.ts` `formatBuildId` formats the date, short commit and dirty flag. `MainMenu.svelte` does
  not show it; its confirmed version copy carries the client id and the recorded commit. The client diagnostics report
  and the server's `state.json` carry build ids.
- For server diagnostics, `readServerBuildInfo` prefers the served client's `dist/build-info.json`. It falls back to the
  checkout on a read error. Resource normalization uses `resolveNormalizationIdentity`, which prefers the running server
  checkout so a stale `dist/` does not mislabel the normalization stamp. It uses the served build only when the checkout
  has no commit.

## Coupling

- Service worker paths and cache keys are shared with `bootstrap.ts`, `globalApi.getFileSrc`, and
  `characterCards.characterURLImport`. See [Direct assets](#direct-assets) and [Share target](#share-target) before
  changing the worker routes or `risuCache`.
- The unbundled worker's `signAssetAuth` must match `src/ts/storage/serverAuth.ts` `createAuth`, and `readAssetKeyPair`
  must read the same key location as `src/ts/util/keypair.ts` `getKeypairStore("node")`. See the worker's comments for
  the duplicated formats and [Tests](#tests) for the server parity check.

## Invariants

- Change the compatibility version in both places, only when the upstream ledger's triaged release moves. `package.json`
  `version` is not the app version.
- For Docker builds, pass the build metadata arguments in `Dockerfile`. See `resolveBuildInfo` for the inputs and
  fallback if a build has no git checkout.
- A pending share file must survive a worker update. Keep activation cleanup limited to `/sw/img/` entries.
- A result the type check replays must be one the programs would produce now. A new input to a program (a file kind
  `typeCheckTargets` calls inert, a tool, an environment variable that changes the output) goes into the key in
  `util/typeCheckCache.mjs` in the same change.
- Preserve the worker's read-only key and connection cleanup rules in `readAssetKeyPair`, token-only caching in
  `getAssetAuth`, the direct request gate in the `public/sw.js` header, and the single 401 retry in `fetchAsset`.

## Recipes

- Change the build: `vite.config.ts`, plus consumers of its defines and HTML flags such as `src/ts/buildInfo.ts` and
  `src/ts/platform.ts`. Verify with `pnpm check`, `pnpm --silent test:agent`, `pnpm build`.
- Change the service worker: edit the hand-written `public/sw.js` and check its contracts with
  `bootstrap.ts:registerSw`, `globalApi.getFileSrc`, `characterURLImport`, and `manifest.json`. For direct assets,
  preserve the `/sw/init` capability response, interception allowlist, and signer/key-location parity with
  `serverAuth.ts` and `src/ts/util/keypair.ts`; verify worker tokens with the server's `createAuthStore().checkAuth`.
- Check asset sources after changing the worker, asset route, or `getFileSrc`: run headless Chromium on the isolated
  stack under `util/playwright/offline.sh`; avoid `isolateContext` here because Playwright request routing disables the
  HTTP cache.
  - Avatars, emotions, the custom background, a module asset, and image/audio/video inlays load from `/api/asset/` with
    no `/api/read` or object URL; a video seek beyond the buffered part gets signed 206 responses.
  - Replace the worker with a chat open by registering the script under another URL for the same scope (Playwright does
    not route the worker's update check). Shown images keep loading, `/sw/img/` entries are deleted, and direct mode
    returns.
  - An SVG asset opened as a page runs no script under the CSP sandbox; an asset `<img>` in a frame with the plugin
    sandbox (no `allow-same-origin`) fails.
  - A screenshot and copy-to-HTML inline the images without a 401.
- Upgrade a dependency: move the CDN pins that name its version in the same change. The pinned one is the `source-map`
  `lib/mappings.wasm` URL in `src/ts/sourcemap.ts`. The pdf.js `cMapUrl` in `src/ts/process/dynamicutils/pdf.ts` follows
  `pdfjs.version`.
  - After an `html-to-image` bump, compare its `dataurl` module's exports with `htmlToImageDataUrl.ts`, which replaces
    it (see [Config files](#config-files)).
  - `pnpm.overrides` in `package.json` holds `dompurify` (monaco-editor pins an exact older version), `source-map-js`,
    and `@tailwindcss/typography>postcss-selector-parser` (typography pins an unpatched 6.0); drop one when its reason
    is gone.
  - `sharp` is in `neverBuiltDependencies`: after a bump, import it in the Docker image to prove the prebuilt libvips
    loads.
  - `onnxruntime-node` is in `neverBuiltDependencies` too: its skipped postinstall only fetches optional CUDA providers,
    and the bundled CPU binaries serve `server/src/prompt/transformersWorker.ts`. After a bump, check that a CPU
    inference session still loads (upstream ledger, `a1520ddf7`).
  - For a test-environment bump (happy-dom, Vitest), compare the wrapper's held-stderr line count before and after. See
    [deferred upgrades](../backlog/deferred-work.md#dependency-upgrades).
- After an upstream intake, set `version.json` `version` and `appVer` to the triaged upstream release.
- Raise `version.json` `metatron` only when the owner asks: they do it by hand before `dev` goes to `main`.

## Tests

See [test-harness](test-harness.md) for test rules and slow cases. For the documentation tools run
`pnpm --silent test:agent util/docs*.test.ts util/guideReads.test.ts`. For both sides of worker registration run
`pnpm --silent test:agent src/ts/bootstrap.serviceWorker.test.ts src/ts/sw.*.test.ts server/src/tests/swAuth.test.ts`.

- `src/ts/sw.share.test.ts` (node) runs `public/sw.js` under `node:vm` with a fake `self`, an in-memory `caches`, and
  Node's `Request`/`Response`/`FormData`. It reads `share_target` from `public/manifest.json`. Fake `clients` drive
  `notificationclick` with real `MessageChannel` replies and a controlled fallback deadline. `WorkerMessageChannel`
  registers both ports for cleanup. A fake `registration` drives `push`. Push records use a `fake-indexeddb` factory,
  `IDBKeyRange`, a test `Date` and controlled timers.
- `src/ts/sw.asset.test.ts` (node) runs `public/sw.js` the same way with a `fake-indexeddb` factory holding a real
  WebCrypto key, a recording `fetch`, its own `Date`, and a fake `caches` for the `/sw/img/` route.
- `src/ts/sw.download.test.ts` checks one-use download responses, cancellation and the 30-second expiry.
- `src/ts/sw.traffic.test.ts` (node) runs it with a fake `PerformanceObserver` and `clients` for the worker's traffic
  report, which the [traffic meter](diagnostics.md#browser) counts.
- `server/src/tests/swAuth.test.ts` is the signer parity check: it signs with the worker's code and checks the token
  against the real auth store through `GET /api/asset/<hex>`.
- `src/ts/diagnostics/productionConsole.test.ts` builds a tiny client entry in memory with the real Vite config and
  checks the console and browser recorder together.
- Build identity and the standalone Vite project:
  `pnpm --silent test:agent shared/tests/buildInfo.test.ts server/src/tests/buildInfo.test.ts` (node, no slow tags). The
  server suite uses temporary git repositories and build files and captures compiler output paths in memory. Its Git
  fixture gives the committer's local date, the author's date and the UTC date distinct values.
- `util/agentDevHost.test.ts` and `util/agentDataSandbox.test.ts` (node) cover the `dev:agent` runner's host resolution
  and preservation of the old sandbox when a database backup or directory replacement fails.
- `util/headlessHostConfig.test.ts` covers host settings, platform paths, redaction and retry timing.
- `util/headlessHost.test.ts` runs the CLI under `node:vm` with a fake clock, browser and sockets, including update
  handling while plugins are off.
- For the real host, run `util/playwright/offline.sh node util/playwright/checkHeadlessHost.mjs` on Linux. The
  [browser check](playwright-harness.md#check-and-measurement-scripts) is outside the test gate. Windows and macOS
  process behavior requires manual verification.
- `util/changedChecks.test.ts` (node) covers `typeCheckTargets`, `ownersLine`, `typeCheckVerdict`, and the default base
  (`resolveBase`) over temporary git repositories.
- `util/typeCheckCache.test.ts` (node) exercises the changed-file CLI in temporary git repositories. It runs the real
  `tsc` for untracked inputs and edited installed declarations. A compiler stub changes an ignored input mid-run to
  check cache admission. To exercise real compiler output, run `pnpm check` twice and check that a type error in each of
  a `.svelte`, a `server/`, an `e2e/`, and a `util/` file is reported.
- Documentation and test inventory suites use `createTempTree` in `util/tests/tempTree.ts`. It registers cleanup for the
  temporary directory before writing any fixture files.
- `util/{docsBudget,docsFind,docsRead,docsOwner,docsContracts,docsLedger,docsDue,guideReads}.test.ts` (node) run the
  documentation scripts through exported functions over temporary fixtures; `docsDue` uses temporary git repositories to
  check ownership, commit counts, and verification records. `docsContracts.test.ts` also checks CLI output and exit
  status when malformed and valid scripts share a directory. `docsBudget.test.ts` checks `check:docs` and report mode
  through the CLI, including output streams and exit status.
- `docsFind.test.ts` and `docsRead.test.ts` check the output, stderr, and exit status of `findCommand` and
  `readCommand`, which the CLIs only print.
- See the [assets guide](assets.md#tests) for the focused command for `e2e/storedFileSrc.spec.ts` and the related
  browser probes.
- Not tested: the worker's default `/sw/*` response, default push title and body, and the userscript. Verify those
  manually.
- Not tested: CLI exit codes and output streams of the documentation scripts other than `check:docs`, `docs:contracts`,
  `docs:find`, and `docs:read`.
- Not tested: the dev runner's process handling (process groups, the lock, the readiness wait); verify it manually when
  changing that code.
- Not tested: `util/heap/snapshot.mjs` `loadSnapshot`/`parseSnapshot` and `dominators` in isolation; heap measurements
  consume their results, but no unit suite checks the loader or retained-size analysis.

## Known Hazards

### Limitations

- When the live-update `hello` reports a new `build` (`data-server-update-notice`), the headless host reloads once for a
  pending notice after safe-boot settling while idle. Rebuilds without a new `hello.build` (same-commit `-dirty`
  rebuilds or replacing `dist/` without a reconnect) still need a script restart or a remote “Reload page”. The script
  logs feed state changes and the app owns reconnection. See the [decision in the archive](../archived-plan/README.md)
  at `f545e0fb8`.
- `vite.config.ts`'s `server.proxy` forwards uploads, but Vite's HTTP listener keeps Node's 300 s `requestTimeout`; the
  backend's four-hour upload allowance does not extend the dev listener's deadline. Decision: Large Asset Import and
  Export, kept limits, [archive](../archived-plan/README.md).
- In `public/sw.js`, `registerCache` labels fallback `/sw/img/` entries `image/png`, and `getSource` returns cached
  responses whole without processing `Range`; fallback media therefore keep the legacy MIME and range behavior.
  Decision: Audit Findings and Performance Leftovers 5, [archive](../archived-plan/README.md).
- `.github/workflows/ci.yml` pins its actions by tag (`actions/checkout@v6`, `actions/setup-node@v6`,
  `actions/cache@v5`), not by commit hash, so a publisher can move a tag to other code. Decision: owner, 2026-11-24: the
  workflow is not in use, since agent sessions run the checks, so the tags stay.

### Gotchas

- A PWA can keep a cached share action until the browser refreshes its manifest. An installed app still posting
  `/receive-files/` needs a manifest refresh for the current `/sw/share` action.
- The measured Playwright Firefox build lost worker control after an unanswered navigation and used the blob fallback.
  Chrome and the standalone Firefox build kept control. See the
  [browser observation](../reports/measurements/client/direct-assets-browser-control-2026-10-24.md).
- `RISU_HEADLESS_HOST_CONSOLE=all` can carry app content despite redaction. See `consoleLocationText` and
  `redactCredentials` for URL handling and `redactStackFrame` for page error positions.
- `pnpm docs:reads` filters unknown guide names for `docs:read` and scoped `docs:find` events. Other Bash events count
  recognized guide paths. A read of the title counts under the title in `countEvent`.
- The compression step in `pnpm build` costs build time and image size. Quality 9 above 16 MiB exists because quality 11
  on the ONNX Runtime `.wasm` took too long
  ([numbers](../reports/measurements/toolchain/build-compression-2026-10-29.md)).
