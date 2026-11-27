# Plugins: Chat Instances, Job Hook Bindings, Instance-Local Keys

## Scope

- Owns a plugin's chat instances: the per-chat sandbox an opted-in API 3.0 plugin runs beside its main instance, so a
  plugin that assumes one page, one instance and one visible chat works for every chat a tab generates. Covers the two
  options, starting and disposing instances, the job hook bindings that route a job's callbacks to them, what a chat
  instance sees, and instance-local storage keys.
- Paths: `src/ts/plugins/jobChatInstances.ts`, the chat instance part of `src/ts/plugins/apiV3/v3.svelte.ts`, and the
  bound walk in `src/ts/plugins/pluginHooks.ts` (`jobHooks`).
- Not here: the sandbox, host API, permissions and reload in general ([plugin sandbox](plugin-sandbox.md)); job creation
  and following ([network jobs](network-jobs.md), [chat pipeline](chat-pipeline.md)); the server's callback dispatch
  ([generation channels](server-generation.md#generation-channels)). Plugin authors read the
  [plugin author guide](../plugin-api/lifecycle.md#chat-instances).

## Files

- `src/ts/plugins/jobChatInstances.ts`: the seam `src/ts/process/serverCommands.ts` uses to reach the chat instances of
  `v3.svelte.ts` without an import cycle (module header): `jobChatInstancesWanted`, `ensureJobChatInstances`,
  `releaseJobChatInstances`, `provideJobChatInstances`. Without a provider every function answers at once.
- `v3.svelte.ts` (module header and `PluginInstanceRole`): `makeRisuaiAPIV3`'s `role`, `targetContext`,
  `declinePluginInstalls`, `silentPluginPermission`; the lifecycle `startChatInstance`, `ensureChatInstances`,
  `chatInstanceReady`, `bindChatInstances`, `unbindChatInstances`, `disposeChatInstance`, `failChatInstance`,
  `takeChatInstancePlace`, `watchChatInstanceIdle`; the limits `CHAT_INSTANCE_READY_MS` (15 s), `CHAT_INSTANCE_IDLE_MS`
  (5 min), `CHAT_INSTANCES_PER_PLUGIN` (4).
- `pluginHooks.ts` (module header): `jobHooks`, `setJobHookBindings`, `dropJobHookBindings`, `recordHookOwner`,
  `ownedHookCount`, `createPluginHookSets`.
- `src/ts/plugins/apiV3/pluginContext.ts`: `FixedPluginTarget`, `captureFixedTarget`, `fixedTargetContext`.
- `src/ts/plugins/apiV3/factory.ts`: `SandboxHost.run`'s `modals: false` leaves `allow-modals` out of the sandbox.
- `shared/plugins.ts`: `RisuPlugin.chatInstances`, `RisuPlugin.instanceLocalKeys`, `pluginInstanceLocalKeys`,
  `KNOWN_INSTANCE_LOCAL_KEYS`. `src/lib/Setting/Pages/PluginSettings.svelte` has the controls.

## Flows

### Options

- Settings → Plugins shows, for each API 3.0 plugin, the chat instance toggle and a one-key-per-line field of
  instance-local keys. Under the field each `KNOWN_INSTANCE_LOCAL_KEYS` key of that plugin not yet listed is offered as
  a suggestion that adds it. With the toggle on and no key listed, a line says chat instances stay off.
- Each control calls `reloadPluginsWhenIdle` after a change (the toggle at once, the field when it loses focus, a
  suggestion when pressed). Both options are part of `loadSignature`, so a change on another device reloads the plugin
  at its next idle moment too.

### Creation and binding

- `runPinnedServerJob` asks `ensureJobChatInstances` for the chat before `prepareServerJob`, only when
  `jobChatInstancesWanted()` is true and the chat's binding is complete. A device that relays a send to a host runs the
  preflight alone and starts no instance.
- `ensureChatInstances` handles each loaded main instance whose entry has `chatInstances` on and a non-empty key list,
  and that has not failed (`chatInstancesRefused`). It reuses the chat's instance or starts one; missing instances start
  together, and the row is stored before anything yields, so a second send of the chat shares the start. Nothing is
  asked for while `loadV3Plugins` runs.
- The send waits while an instance is not ready: at most `CHAT_INSTANCE_READY_MS` in total, and Stop ends the wait (the
  preflight then meets the aborted signal, which is no failure). **Ready** (`chatInstanceReady`): the start answered
  `ready` and, for every hook kind its main instance has entries of at that moment, the instance registered the same
  number. It is asked again at every ensure.
- When the create answers with a new job, `bind(jobId)` records the job's binding: each main instance to its ready,
  alive chat instance (`bindChatInstances`, `setJobHookBindings`). So does a create whose first answer was lost and
  whose retry finds the owned, running job it started. A replay of an earlier job, a foreign or cancelled job, and a
  busy chat's followed job are not bound; a send that ends before a job exists records nothing.
- The binding is released in the `finally` of the page's follow of the job (`followLifecycle`), after the late replay; a
  replaced socket reattaches inside that follow and keeps it. A call that bound but never started a follow releases it
  itself. A bound job holds plugin work (`holdGenerationPluginWork`), so a deferred reload waits for its last callback.

### Routing

- `runHook`'s replacer and script-handler cases and `runChatOutputListeners` walk `jobHooks(kind, jobId)`;
  `replaySkippedListeners` gets the job id from the follow. Everything else, the tab's own request loops and render
  transforms included, reads `pluginHooks`. Whether a kind is registered is still `pluginHooks[kind].size`, and the
  job's manifest (`registeredHooks`) is built from main entries.
- The walk is live over `pluginHooks[kind]`. The first entry of a main instance that the job binds yields the chat
  instance's entries of the kind instead, and that main instance's later entries are skipped, so the plugin runs once
  and in one instance. A chat instance with no entry of the kind, or one whose disposal began, leaves the main entries
  to run. Entries without a recorded owner (`recordHookOwner`) and jobs without a binding walk as stored.

### Lifetime

- One chat instance serves every job of its chat. It runs what its main instance was loaded with, belongs to it, and is
  not disposed for idleness or the cap while a recorded binding names it.
- Disposal (`disposeChatInstance`) runs its unload callbacks, the first of which fences later registrations, empties its
  hook sets, terminates its sandbox and removes its iframe. It leaves the plugin's permission answers and the main
  instance as they are. A job bound to it is served by its main instance from the moment disposal begins.
- An instance is disposed with its main instance (`unloadV3Plugin` disposes them first; a reload does not restart them,
  the next send does), when its chat or character is removed (`onChatRemoved`), when a call finds its chat gone (the
  fixed target below), and after `CHAT_INSTANCE_IDLE_MS` with no binding and an idle sandbox, checked again when the
  timer fires.
- The idle window restarts on every ensure or use (`useChatInstance`) and whenever its sandbox goes idle, so it counts
  from the last ensure or use of the instance, not only from when its last binding was dropped.
- At most `CHAT_INSTANCES_PER_PLUGIN` instances of a plugin are alive, starting ones included. A further chat first
  disposes the unbound, idle instance used longest ago that no ensure waits for (`takeChatInstancePlace`); with none,
  the main instance serves that chat.
- A start that fails, or an instance not ready in `CHAT_INSTANCE_READY_MS`, is disposed and its main instance gets no
  chat instance again until the plugin reloads (`failChatInstance`, with a console warning). Its other unbound instances
  go too; bound ones serve their job to its end.
- Activity: a chat instance reports under its plugin's name (`onPluginActivity`); `pluginBusy(name)` and
  `pluginWorkIdle` count it. `pluginsStarted` and boot wait for main instances only; safe boot with plugins off starts
  none.

### What a chat instance sees

- Fixed target: with no hook in flight, `targetContext` checks that the chat is still a member under the owner token
  taken at the instance's start (`captureFixedTarget`) and uses the chat's binding as it is at that call
  (`fixedTargetContext`, no `channelCall`). A chat that is gone refuses the call as a hook's missing target does and
  disposes the instance. Methods that take explicit indexes keep addressing them.
- The owner token is the character's, so a chat replaced under the same chat id within the same character lifetime is
  not detected. A bound preset removed since falls back to the tab's ids, as a hook's does.
- No UI and no prompt: `getRootDocument` answers `null` before any permission lookup, `showContainer` and
  `hideContainer` do nothing, and the hidden iframe has no `allow-modals`, so native `alert`, `confirm` and `prompt`
  open nothing. `alert` and `alertError` go to the console with the plugin's name; `alertConfirm` answers `false`.
- Permission checks are silent (`silentPluginPermission`): the page's answer, else the script's saved grant (one due for
  its periodic reconfirmation counts and is not renewed), else `false`. They open, join and write nothing.
- `installPlugin` and plugin entries in `setDatabase` are declined without a dialog (`declinePluginInstalls`); the
  setter's other keys apply as after a decline. Its `loadPlugins` does nothing.
- Registrations: replacers, script handlers and chat listeners go to its own hook sets. Providers, MCP clients, body
  interceptors, TTS processors, plugin channel listeners, settings, buttons and chat panels register nothing and keep
  their return shapes; `unregisterUIPart`, `unregisterMCP` and `unregisterBodyIntercepter` remove nothing.

## State

- `RisuPlugin.chatInstances` and `RisuPlugin.instanceLocalKeys` (read through `pluginInstanceLocalKeys`: strings
  trimmed, blanks and duplicates dropped) are written by `PluginSettings.svelte` only. `upsertPlugin` strips supplied
  values and gives a replacing entry its predecessor's, as for the completion wait.
- Instance-local keys: for a listed key, every loaded instance of the plugin, main instances included, holds the value
  in its own memory. It starts absent, `setItem` never reaches the synced `pluginStorage` record, and the shared value
  of the key is hidden. `keys`, `key(i)` and `length` list the shared keys without the listed ones, then the instance's
  local keys in insertion order.
- `clear` empties the local values and then clears the plugin's storage as before; a stored value of a listed key goes
  with it. The plugin data page and uninstall work on stored data. The list applies with or without `chatInstances`, is
  read once at an instance's start, and covers `pluginStorage` only (`getLocalPluginStorage` and `safeLocalStorage` stay
  shared).
- Memory only, per page: the chat instance table (`chatPluginInstances`, by plugin name and chat; `v3PluginInstances`
  keeps main instances), each instance's life record, the job bindings (`jobChatBindings` here, `jobHookBindings` in
  `pluginHooks.ts`) and the hook owner map. Nothing follows a job to another owner or across a reload.

## Coupling

- [Plugin sandbox](plugin-sandbox.md): the API object, permissions, the deferred reload and plugin activity, which all
  count chat instances.
- [Network jobs](network-jobs.md#job-callbacks): the callback walks in `jobChannel.ts`. `serverCommands.ts` owns when a
  binding is recorded and released; a change to the create's outcomes or the follow lifecycle reaches it.
- [Headless host](build-test-platforms.md#headless-host): chat instances use the standing grants a person gives.

## Invariants

- With `chatInstances` off and the key list empty, nothing changes for a plugin: no instance starts, a job has no
  binding, and every walk is `pluginHooks` as stored. Chat instances need both the toggle and a key.
- A new job-callback walk of script handlers, replacers or chat listeners goes through `jobHooks` with the job id, and
  tests emptiness on `pluginHooks`.
- The shared registries (`pluginHooks`, providers, MCP, interceptors, TTS, UI stores) hold main entries only. A new
  registration or removal API needs its chat-role branch.
- A new selection-dependent API reads `targetContext` on its first line; a new permission check goes through the API's
  own `permission`; a new dialog has a chat-role answer that opens nothing.
- A chat instance's record is stored before its start yields; an ensure re-checks that its instance is alive after
  waiting.

## Recipes

- Offer a known guard key for another plugin: add a row to `KNOWN_INSTANCE_LOCAL_KEYS` (plugin name to keys). It is only
  a suggestion; nothing applies until the user adds it.
- Change a limit: `CHAT_INSTANCE_READY_MS`, `CHAT_INSTANCE_IDLE_MS` or `CHAT_INSTANCES_PER_PLUGIN`, and the
  [plugin author guide](../plugin-api/lifecycle.md#chat-instances) that states them.

## Tests

- Focused:
  `pnpm --silent test:agent src/ts/plugins src/ts/network/jobChannel.test.ts src/ts/process/serverCommands.test.ts src/ts/network/remoteSend.test.ts shared/plugins.test.ts src/ts/storage/tests/collectionStore.test.ts src/lib/Setting/Pages/PluginSettings.instances.test.ts`.
- `src/ts/plugins/apiV3/chatInstances.test.ts`: readiness, the wait, failure, the cap, idle and removal disposal.
  `src/ts/plugins/apiV3/tests/controlledSandbox.ts` stands in for the iframe and drives each guest's startup and idle
  flag.
- `pluginHooks.test.ts`: the bound walk. `jobChannel.test.ts`: two bound jobs reach only their chat's instance, and the
  late replay. `pluginContext.test.ts`, `permissions.test.ts`, `pluginLifecycle.test.ts`, `sandboxStartup.test.ts`: the
  chat profile. `pluginStorage.test.ts`: instance-local keys.
- `serverCommands.test.ts`: the ensure before the flush, Stop, which creates are bound, release after the late replay.
  `src/ts/process/tests/jobChatInstanceSource.ts` installs a recording source behind the seam.
- Browser check, not in the gate: `util/playwright/checkChatInstances.mjs` (two chats at once, a later client, a third
  chat shown, UI after disposal, no native dialog), with readiness time and memory in the
  [report](../reports/measurements/client/chat-instances-2026-11-25.md).
- Not tested: a real plugin bundle in a chat instance, and timer throttling of a hidden chat instance (manual checks).

## Known Hazards

### Limitations

Decision for each: Plugin Chat Instances (owner, 2026-11-25), [archive](../archived-plan/README.md), unless named.

- A chat instance's memory does not follow a job to another owner or across a reload, and a job the tab did not create
  (taken over, resumed) is served by main instances. A plugin that needs request state captured on the previous owner
  can produce nothing for such a job, as before.
- A callback that runs before the binding is recorded runs in the main instance: another send of the same chat that met
  `GenerationBusyError` follows the job and can answer its first callback before the job's create answered.
- A job found again by its create's retry after an earlier uncertain attempt (`request.requestUncertain`) is not bound
  and keeps its main instances.
- A main instance that holds a hook, or a number of hooks of one kind, that a fresh instance does not register by itself
  (for example only after a user action) never gets a ready instance: its sends keep the main instance, after one 15 s
  wait per load of the plugin.
- A hook kind only a chat instance registers is never called. A hook kind no main instance has registered when a job's
  manifest is captured cannot be added later; with a detached initializer that is a send in the first seconds after a
  page load, and a later send recovers.
- A guest waiting on its own timer with no host call in flight reads as idle: after 5 idle minutes with no binding its
  instance is disposed even with the timer pending, and the cap can dispose it sooner.
- A chat instance uses a grant due for reconfirmation until the main instance reconfirms or loses it. Host code it calls
  can still show its own notices (for example a `sendChat` refused for orphaned lore overrides).
- Full character copies from `getDatabase` and `getCharacterFromIndex` report each character's tab-selected chat in
  `chatPage`, whatever the hook's or the instance's chat.
- A completion wait can be delayed by the same plugin's chat instance working for another chat.
- A provider, MCP client, body interceptor or TTS processor a plugin registers only from a hook is not registered from a
  chat instance. Each chat instance costs a full copy of the plugin in memory until it is disposed.
- A listed key can still be named in an `onStorageDiscarded` event for a write made before the list applied.
- A key list without the plugin's real startup guard key (a typo, or a placeholder for a plugin that has a guard) lets
  each new chat instance take the guard from the main instance and from its siblings. The suggestion avoids the typing.
- A tab set to prefer a worker for new jobs still starts chat instances for the jobs it creates. They serve the job's
  callbacks until another tab becomes its owner, and its late replay when the server picks the creator; while the other
  tab owns the job, that tab's main instances serve.
- One chat instance that fails or is not ready in time turns chat instances off for that plugin until it reloads.
