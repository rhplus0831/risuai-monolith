# Plugins: Chat Instances, Job Hook Bindings, Instance-Local Keys

## Scope

- Owns the per-chat sandbox an opted-in API 3.0 plugin runs beside its main instance, including setup, lifecycle, job
  hook bindings, the host API profile and instance-local storage keys.
- For general sandbox, permissions and reload behavior, see [plugin sandbox](plugin-sandbox.md). For job creation and
  following, see [network jobs](network-jobs.md) and [chat pipeline](chat-pipeline.md). The server owns
  [callback dispatch](server-generation.md#generation-channels). Plugin authors use the
  [chat instances guide](../plugin-api/lifecycle.md#chat-instances).

## Files

- `src/ts/plugins/jobChatInstances.ts` connects `src/ts/process/serverCommands.ts` to the provider in `v3.svelte.ts`
  without an import cycle. See `jobChatInstancesWanted`, `ensureJobChatInstances`, `releaseJobChatInstances` and
  `provideJobChatInstances`.
- `src/ts/plugins/apiV3/v3.svelte.ts` owns lifecycle and the API profile. Start with `ensureChatInstances`,
  `bindChatInstances`, `unbindChatInstances`, `disposeChatInstance` and `PluginInstanceRole` for `makeRisuaiAPIV3`.
  `CHAT_INSTANCE_READY_MS` is 15 s, `CHAT_INSTANCE_IDLE_MS` is 5 min and `CHAT_INSTANCES_PER_PLUGIN` is 4.
- `src/ts/plugins/pluginHooks.ts` owns the bound walk in `jobHooks`, `setJobHookBindings` and `dropJobHookBindings`.
  `recordHookOwner`, `ownedHookCount` and `createPluginHookSets` connect instances to the walk and readiness check.
- `src/ts/plugins/apiV3/pluginContext.ts` supplies `FixedPluginTarget`, `captureFixedTarget` and `fixedTargetContext`.
- `src/ts/plugins/apiV3/factory.ts` supplies `SandboxHost.run` and its `modals` option.
- `shared/plugins.ts` defines `RisuPlugin.chatInstances`, `RisuPlugin.instanceLocalKeys`, `pluginInstanceLocalKeys` and
  `KNOWN_INSTANCE_LOCAL_KEYS`. `src/lib/Setting/Pages/PluginSettings.svelte` has the controls.

## Flows

### Options

- Settings → Plugins offers the toggle and a one-key-per-line list on API 3.0 rows. A suggestion adds a missing
  `KNOWN_INSTANCE_LOCAL_KEYS` key. Both controls request `reloadPluginsWhenIdle` on a change to the effective value.
  Both options enter `loadSignature`, so changes synced from another device also defer reload until idle.

### Creation and binding

- `runPinnedServerJob` asks for chat instances before `prepareServerJob` when instances are wanted, the signal is active
  and the binding is complete. It preserves an explicit `options.identity` or captures the binding ids before waiting.
  This includes command jobs and previews. A [relay](network-jobs.md#remote-send) leaves startup to the host.
- `ensureChatInstances` shares an in-flight start for that chat. Stop aborts the caller's wait and preflight. Startup
  and the deadline continue for other callers. `chatInstanceReady` requires successful startup and matching counts for
  each hook kind the main instance currently owns. A previously ready instance can fall behind.
- A wanted instance is one reason `jobNeedsFullHistory` requests whole chat data in `loadJobTarget` and `jobChatView`.
  See [job recovery](network-jobs.md#job-recovery) for socket views.
- `runPinnedServerJob` records the binding before `onStart` and the follow. It binds a newly created job or an owned,
  running replay returned by a create whose request entered without prior uncertainty. A foreign, ended or cancelled
  replay and a busy chat's followed job get no new binding. `bindChatInstances` rechecks that each candidate is alive
  and ready.
- `followLifecycle` releases the binding after late replay. Socket replacement reattaches inside the same follow and
  keeps it. A caller that binds without starting a follow releases it itself. The binding holds generation plugin work
  through the last callback so deferred reload waits.

### Routing

- `runHook` routes the server's replacer and script-handler callbacks through `jobHooks(kind, jobId)`.
  `runChatOutputListeners` also uses that walk, with the same job id during `replaySkippedListeners`. Providers,
  tab-local requests and render continuations outside jobs use the main registries. `registeredHooks` builds the server
  manifest from those registries.
- See `jobHooks` for live order and substitution at the first main entry of each bound owner. A new walk falls back to
  main entries when the chat instance is retiring or has no entries for that kind.

### Lifetime

- `startChatInstance` runs the loaded main instance's executable script with a new `ChatPluginInstance` record and hook
  sets. Reusing the script digest across reloads still creates fresh instances.
- `takeChatInstancePlace` counts starting instances and excludes retiring ones. It evicts the least recently used idle
  instance with no bindings or waiters, falling back to main if none qualifies. A binding also prevents idle expiry.
- On startup failure or readiness timeout, `failChatInstance` prevents new starts for this plugin until reload and
  disposes unbound siblings. Bound siblings serve their jobs through the last release. See `disposeChatInstance` for
  teardown.
- A plugin's first Yes for `replacer` disposes its chat instances (`decidePluginConsent`). They were refused silently
  and would never match the main instance's hook counts.
- Chat or character removal reaches the instance through `onChatRemoved`. A trash mark hides a chat from the active view
  and the next selection-dependent call checks that membership. Reload disposes chat instances with the main instance. A
  later send can start them again.
- Instances report activity under their plugin name for `pluginBusy(name)` and `pluginWorkIdle`. A binding by itself
  holds the reload gate without marking the plugin busy for completion wait. `pluginsStarted` waits for main instances.
  Safe boot with plugins off starts neither role.

### What a chat instance sees

- `targetContext` uses the active hook first. Outside a hook it checks active membership and owner lifetime before
  taking the chat's current display binding. A missing fixed target refuses that call and queues disposal. Explicit
  indexes still address their named entries. See `captureFixedTarget` and `fixedTargetContext`.
- The owner token is the character's. Replacing a chat in place under the same id within that lifetime escapes
  detection. `fixedTargetContext` uses the per-field fallback in `chatDisplayIds` and carries no job callback parent.
- `PluginInstanceRole` describes the no-UI and silent-permission profile. `SandboxHost.run` with `modals: false` omits
  `allow-modals`. See `silentPluginConsent` for answer precedence, reset handling and grants due for reconfirmation,
  per-host consent included.
- `declinePluginInstalls` handles `installPlugin` and plugin entries passed to the full database setter. See
  [data access](plugin-data-access.md#invariants) for the other keys. The chat role's `loadPlugins` is a no-op.
- Each instance owns its read tokens (`readOwner` in `makeRisuaiAPIV3`), so a token from the main instance cannot
  authorize a chat instance's write or the reverse. Disposal revokes them. The blocked-write toast is the host's and is
  shown once per plugin name for both roles. A change that needs an agreement of its own is left out of a chat
  instance's save, with another such toast. See [data access writes](plugin-data-access.md#writes).
- Chat instances register replacers, script handlers and chat listeners in private hook sets. See `PluginInstanceRole`
  for main registry restrictions. `onUnload` and `onStorageDiscarded` remain available in both roles and are cleaned up
  with their owning instance.

## State

- Settings owns the persisted options. See `pluginInstanceLocalKeys` for normalization and `upsertPlugin` for the
  carry-over on replacement. The storage API reads the resulting key list at instance start, even with the chat-instance
  toggle off.
- Listed `pluginStorage` keys start absent in each instance, including main, and hide any saved value of that name. See
  `instanceVisibleKeys` and `_setPluginStorage` for enumeration and writes. `getLocalPluginStorage` and
  `safeLocalStorage` keep their ordinary scopes.
- On a listed key, `getItemWithVersion` and write expectations use `localStorageEntry`. The version reflects one key.
  The revision (`instanceStorageRevision`) advances on set or removal of **any** listed key in this instance and on
  successful clear.
- `pluginStorage.clear(expectedRevision)` checks the **shared** revision first. Success clears this instance's private
  values and the plugin's persisted storage, including hidden values for listed keys. Other instances keep their private
  values. Plugin Data and uninstall act on persisted data.
- The page holds `chatPluginInstances`, `jobChatBindings` and `jobHookBindings` in memory. See `ChatInstanceLife` for
  state per instance. Bindings and instance-local values stay on their originating page.

## Coupling

- [Plugin sandbox](plugin-sandbox.md#state) owns grants and reload triggers,
  [plugin storage](plugin-storage.md#plugin-storage) the shared storage layer.
- [Network jobs](network-jobs.md#job-callbacks) owns callback dispatch and replay in `jobChannel.ts`. A change to create
  outcomes or follow cleanup reaches the binding code in `serverCommands.ts`.
- [Headless host startup](build-test-platforms.md#headless-host-startup) explains where to grant unattended plugins
  permission. Chat instances use those standing grants.
- [Where plugin hooks apply](plugin-sandbox.md#where-plugin-hooks-apply) lists the paths that reach plugin hooks at all.
  Of those, only job callbacks walked through `jobHooks` can run in a chat instance.
- [Plugin data access](plugin-data-access.md#reads) distinguishes fixed targets from hook-driven loading and
  tab-selected `chatPage` values.

## Invariants

- Chat instance creation requires both the toggle and a nonempty effective key list. With no job binding, `jobHooks`
  exposes the main set.
- A new job-callback walk of script handlers, replacers or chat listeners goes through `jobHooks` with the job id. Test
  emptiness on `pluginHooks[kind]`.
- The shared hook, provider, MCP, interceptor, TTS and UI registries hold main entries. A new registration or removal
  API needs a chat-role branch.
- A new selection-dependent API reads `targetContext` synchronously at entry, after any transform-write refusal. Use the
  instance's `permission` for new permission checks and give a new dialog a chat-role answer that opens nothing.
- Publish an instance before startup can yield. Recheck eligibility at binding time, after startup, preflight and job
  creation waits.

## Recipes

- Offer a known guard key by adding the plugin name and keys to `KNOWN_INSTANCE_LOCAL_KEYS`. The suggestion takes effect
  when the user adds it.
- Change the readiness, idle or capacity constants in `v3.svelte.ts` and the corresponding limits in the
  [chat instances author guide](../plugin-api/lifecycle.md#chat-instances).

## Tests

- `pnpm --silent test:agent src/ts/plugins src/ts/network/jobChannel*.test.ts src/ts/process/serverCommands*.test.ts src/ts/network/remoteSend.test.ts shared/plugins.test.ts src/ts/storage/tests/collectionStore.test.ts src/lib/Setting/Pages/PluginSettings.instances.test.ts`
- `jobChannel.callbacks.test.ts` exercises bound hook routing and late listener replay.
- `slow`: none. The browser probe is outside the e2e gate.
- `src/ts/plugins/apiV3/tests/controlledSandbox.ts` controls startup and idle state in `chatInstances.test.ts`.
- `src/ts/process/tests/jobChatInstanceSource.ts` records ensure, bind and release through the job seam for
  `serverCommands*.test.ts` and `remoteSend.test.ts`.
- `util/playwright/checkChatInstances.mjs` runs a fixture plugin in Chrome. See the
  [browser probe and measurements](../reports/measurements/client/chat-instances-2026-11-25.md).
- `src/ts/plugins/apiV3/pluginStorage.test.ts` checks private values and enumeration in main and chat instances. It
  checks `expectedValue`, `expectedVersion` and `expectedRevision` against listed keys and verifies that refusing a
  clear on a stale shared revision preserves the private values.
- Coverage gaps include an installed third-party bundle in a chat instance and hidden-instance timer throttling.

## Known Hazards

### Limitations

These follow the owner's Plugin Chat Instances decisions of 2026-11-25 in the [archive](../archived-plan/README.md).

- A job taken over by a different owner or resumed after reload uses that page's main instances. A plugin that needs
  request state captured on the previous owner can produce nothing for such a job.
- A callback that runs before the binding is recorded uses the main instance. A second send can meet
  `GenerationBusyError`, follow the first job and answer its first callback before the create returns.
- A job found again by a create that enters with `request.requestUncertain` keeps its main instances. A new job can
  still bind.
- A main instance may register a hook only in response to a user action. If a fresh chat instance cannot match the
  count, sends fall back to the main instance after one readiness wait per load.
- A hook kind registered only in a chat instance never runs for the job. The server manifest is captured at create time,
  so a detached initializer that has yet to register a kind in the main instance can only add it for later jobs.
- A guest waiting on its own timer with no host call in flight reads as idle. It can be disposed at the idle deadline or
  sooner at capacity.
- A chat instance uses a grant due for reconfirmation until the main instance reconfirms or loses it. Host code it calls
  can still show its own notices, for example when `sendChat` refuses orphaned lore overrides.
- Completion wait can be delayed by the same plugin's chat instance working for another chat.
- A provider, MCP client, body interceptor or TTS processor registered only from a hook is absent when that hook runs in
  a chat instance. Each chat instance runs a full copy of the plugin until teardown.
- A listed key can still be named in an `onStorageDiscarded` event for a write made before the list applied.
- A key list without the plugin's real startup guard key lets a new instance take the guard from the main instance and
  its siblings.
- A tab set to prefer a worker still creates chat instances for jobs it starts. They serve its callbacks until another
  tab owns the job and serve late replay if the server picks the creator. While another tab owns the job, that tab's
  main instances serve its callbacks.
