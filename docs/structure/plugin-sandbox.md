# Plugins: v3 Sandbox, Host API, Hooks, Permissions

## Scope

- Install, update, or reload an API 3.0 plugin. The starter is `public/plugin_start.7z`. See the
  [metadata comments](../plugin-api/getting-started.md#metadata-comments) and the
  [plugin author guide](../plugin-api/README.md#contents) for the public API.
- Change iframe RPC, permissions, UI extensions, providers, or a hook's chat context. The
  [hook entry points](#hook-entry-points) identify which process invokes each callback.
  [Where plugin hooks apply](#where-plugin-hooks-apply) lists the request paths that reach them.
- For `pluginStorage`, `getLocalPluginStorage()` and `safeLocalStorage`, see [plugin storage](plugin-storage.md).
- For a plugin's per-chat sandboxes, job hook bindings and instance-local storage keys, see
  [plugin chat instances](plugin-chat-instances.md).
- For what the host API's database, character and chat getters and setters read and write, see
  [plugin data access](plugin-data-access.md).
- For the host's remote command or completion Web Push, see [remote sends](network-jobs.md#remote-send) and
  [completion holds](server-generation.md#completion-holds). For unattended Chrome, see
  [headless host](build-test-platforms.md#headless-host).
- For neighboring dispatch paths see [MCP tools](mcp.md), [LLM requests and interception rules](llm-requests.md#flows),
  [TTS](media-aux.md), and [a plugin's projection reads](structured-memory/projection.md#a-plugins-read).

## Files

A module header, component contract, or identifier JSDoc named below holds the contract; other identifiers are lookup
entrypoints.

### Plugin install and registries

- `src/ts/plugins/plugins.svelte.ts`: import and the serialized reload (module header): `importPlugin`, `loadPlugins`,
  `loadPluginsForBoot`, `captureBootGuests`, `reportUnsupportedPlugins`, `loadSignature`, `queueDeferredCheck`,
  `allowedDbKeys`, `handlePluginInstallViaPlugin`.
- `src/ts/plugins/devicePlugins.ts`: the plugins this device does not load (module header): `pluginOffHere`,
  `setPluginOffHere`, `loadPluginForNow`, `pluginLoadsHere`, `pluginWithheld`, `withheldPlugins`, `pluginsWithheldHere`,
  `withheldPluginNames`, `onWithheldChange`, `onDeviceListChangedElsewhere` ([off here](#off-on-this-device)).
- `src/ts/plugins/apiV3/runtime.ts`: the lazy entry to `v3.svelte.ts`: `loadV3Runtime`, `loadedV3Runtime`,
  `registerV3Runtime`, `hasRunningV3Plugins`, and the permission wrappers the settings pages call.
  `apiV3/providerMeta.ts` holds `customV3ProviderMetaStore`. `apiV3/permissionIdentity.ts` holds `pluginPermissions`,
  `permissionTimeKeys` and `cleanPluginPermissionGrants`.
- `shared/plugins.ts`: `RisuPlugin`, `pluginArgumentValue`, `preservePluginArguments`,
  `PLUGIN_COMPLETION_QUIET_SECONDS`, `pluginCompletionQuietMs`. See
  [chat instance options](plugin-chat-instances.md#options) for `pluginInstanceLocalKeys` and
  `KNOWN_INSTANCE_LOCAL_KEYS`.
- `src/lib/Setting/Pages/PluginSettings.svelte`: the installed list and arguments, including the unsupported-API badge
  (component contract). `src/lib/Setting/Pages/PluginDataSettings.svelte`: storage inventory and administrative
  mutations (component contract).
- `src/ts/plugins/pluginQuiet.ts`: `waitForPluginsQuiet` ([Activity by plugin](#activity-by-plugin)).
- `src/ts/plugins/pluginArgumentRevision.ts`: a leaf module that storage and the parser both import.
  `notePluginArgumentsChanged`, `notePluginArgumentListChange`, `pluginArgumentGeneration`.
- `src/ts/plugins/pluginHooks.ts`: the live hook registries (module header): `pluginHooks`, `clearPluginHooks`,
  `customProviderStore`, and a job's bound walk `jobHooks`.
- The [chat instance seam](plugin-chat-instances.md#files) connects `src/ts/process/serverCommands.ts` to
  `src/ts/plugins/jobChatInstances.ts` without importing `v3.svelte.ts`.
- `src/ts/plugins/apiV3/pluginContext.ts`: a hook's call context, a stack keyed by the loaded instance's `contextOwner`
  (module header): `PluginCallContext`, `capturePluginContext`, `invokeHook`, `currentContext`, `hasReadOnlyContext`,
  `PluginTargetGoneError`.
- `src/ts/plugins/apiV3/permissionStore.ts`: the `pluginPermissions` grants, `allowPluginPrivateNetwork`,
  `setAllowPluginPrivateNetwork`, and `onPluginPrivateNetworkChange` (module header; [State](#state)).
- `src/lib/Others/PluginDefinedIcon.svelte`: plugin icons (component contract). `src/ts/plugins/apiV3/developMode.ts`:
  `hotReloadPluginFiles`, `databaseAccessRecorderScript`. `src/ts/plugins/apiV3/transpiler.ts`: `pluginCodeTranspiler`.

### Sandbox host

- `src/ts/plugins/apiV3/factory.ts`: sandbox RPC (`SandboxHost`, module header); `run`, `GuestStartup`, `startup`,
  `isIdle`, `onActivityChanged`, `terminate`, `UNREAD_PLUGIN_STREAM_TIMEOUT_MS`, `PLUGIN_STREAM_READ_TIMEOUT_MS`,
  `deserializeArgs`, `reconstructStreamsFromPorts`.

### Host API

- `src/ts/plugins/apiV3/v3.svelte.ts`: host API (`makeRisuaiAPIV3`; module header). `risuai.d.ts` declares the `risuai`
  global (`RisuaiPluginAPI`).
- Instance lifecycle: `createPluginInstanceRecord`, `runInstanceUnloadCallbacks`, `executePluginV3` and
  `unloadV3Plugin`.
- Lookup in `v3.svelte.ts`: `addProvider` (permission per call), `nativeFetch` (its response body is bridged:
  [Sandbox host](#sandbox-host)), `onStorageDiscarded`, `parseRisuChat`, `runLLMModel`, `loadV3Plugins`,
  `pluginWorkIdle`, `onPluginWorkChange`, `pluginBusy`, `onPluginActivity`.
- `src/ts/plugins/apiV3/pluginReadBaselines.ts`: `PLUGIN_STORAGE_REVISION`; its read tokens belong to
  [plugin data access](plugin-data-access.md).

## Flows

### Load and reset

- `PluginSettings.svelte` resolves the row by name and `recordValueIdentity` after update confirmation, then passes a
  detached copy to `updatePlugin`. Removing or replacing the row while the dialog is open cancels the update.
- `checkPluginUpdate` caches up to 128 version headers by name, URL and installed version. Current versions expire after
  one minute. Failed checks retry on remount. Hot reload shares one poller per file across repeated picks.
- `importPlugin` stops before review or persistence if TypeScript compilation fails. An update to a disabled installed
  plugin, or an import while safe boot turns plugins off, skips compilation and stores the source with
  `scriptLanguage: "typescript"`. `executePluginV3` compiles that source at start. `importPlugin` takes the enabled
  state and same-name, same-type argument values from the installed row after review. A failed or timed-out save skips
  `loadPlugins`; a timeout reports a pending save while the mirror still holds the script.
- `bootstrap.ts:loadData` uses `loadPluginsForBoot` to capture main guest startup inside the reload chain. See
  `captureBootGuests` and [safe boot](app-shell.md#safe-boot). `loadPlugins` documents the local load contract and
  `safeBootOff("plugins")` behavior.
- `applyPluginLoad` calls `clearPluginHooks` before `loadV3Plugins`. See `loadV3Plugins` for the order of unload,
  provider and DOM resets, and new starts. Each local load replaces every instance because it also supersedes a pending
  permission reset reload. A failed `executePluginV3` start drains only that attempt's registrations. With no plugin to
  load and none running, it neither imports `v3.svelte.ts` nor clears hooks.
- `onUnload` warns and ignores non-functions. `callInstanceUnloadCallbacks` logs synchronous failures and continues with
  the remaining callbacks in order.
- Remote host sends, late listener replay and takeover hold generation plugin work while awaiting `pluginsStarted` so a
  deferred reload cannot replace their hooks. Startup waits cover main instances.

### Off on this device

- The `risu-plugins-off-here` preference (`preference.ts`, a JSON array of internal names in a string) lists the plugins
  this device does not load. It is not synced; the tabs of one origin share it. A malformed value reads as empty, and a
  name with no installed entry has no effect.
- `loadPluginForNow` loads a plugin that is off here until the page reloads. Two page-memory sets mark it asked and,
  once `pluginsStarted` settled after its load, ready, whatever the startup's outcome. `setPluginOffHere` for that name,
  or the name leaving the list in another tab, ends it.
- Withheld (`pluginWithheld`): an enabled API `3.0` entry that is off here and not loaded for now and ready. A plugin
  still starting is withheld. Callers read this only through `devicePlugins.ts`; the synced `enabled` flag keeps its
  meaning for import, the deferred compile, the unsupported report, grants and storage.
- The loader runs the entries for which `pluginLoadsHere` holds, so a list change changes `loadSignature`.
  `setPluginOffHere` and `loadPluginForNow` call `loadPlugins` at once; another tab's list change requests the
  [deferred reload](#deferred-reload).
- `onWithheldChange` follows the list, the page sets and the plugin record; record changes reach it through the
  `$effect.root` in `plugins.svelte.ts`. A listener hears a state that differs from its last one, first the one it
  subscribed in.
- While any plugin is withheld, `localSendRefusal` refuses a send that would generate on this tab
  ([send](chat-pipeline.md#send)); relays do not fall back, a host refuses sends, and handoff takes no foreign job
  ([remote send](network-jobs.md#remote-send)). Previews run and show `withheldPreviewNote`.
- The synced `neededForAuxRequests` (off by default; `pluginNeededForAuxRequests`, kept by `upsertPlugin`, outside
  `loadSignature`) marks a plugin the tab's auxiliary LLM requests need. While one is withheld, `auxRequestRefusal`
  refuses [`requestChatData`](llm-requests.md#request-routing), the [OOC question](ooc-session.md#ooc-question) and Iris
  before they consume anything. A plugin's own `runLLMModel` is not refused.
- `PluginSettings.svelte` gives each enabled API `3.0` row "Off on this device", "Load until reload" while it is
  withheld, and the auxiliary switch, and shows a banner while a plugin is withheld; it follows `onWithheldChange` and
  `onDeviceListChangedElsewhere`. `Suggestion.svelte` asks `auxRequestRefusal` before it reads or requests anything and
  shows the message as one line until its next request, a chat change, or the refusal's end.

### Uninstall

- `PluginSettings.svelte` asks once with `alertConfirmWithCheckbox`. "Also delete its stored data" sets
  `deleteOwnedStorage`, so removal alone keeps stored data.
- A nonempty name held by one row and free of U+0000 goes to `uninstallPluginWithStorage`, which removes the row and,
  when asked, the owned storage in one server request ([plugin uninstall](resource-sync.md#plugin-uninstall)). A thrown
  refusal reaches the page's `catch` and removes nothing.
- A `false` return (no held `plugins` record), or a duplicated or U+0000 name, splices the row locally. Either way the
  page then drops the name from `pluginFolders` and from this device's list once no row has it, as an ordinary save,
  calls `notePluginArgumentsChanged`, revokes grants and runs `loadPlugins` once (through `setPluginOffHere` when the
  name was off here). When checked, `deleteOwnedPluginStorage` runs after that load.

### Hook entry points

Chat-bound hook runners hand off their captured or supplied context through `invokeHook`.

- `editdisplay` and `editprocess` continuations run with read-only `purpose: "transform"` before
  `/api/transform/continue`. See `src/ts/parser/transformClient.ts` (`handlerSet`, `runHandlers`) for the handler
  identity, per-target results and errors, and the deadline. A timeout leaves a running handler in its context until it
  settles.
- The `handlers` value sent to the server is a reload-stable fingerprint over the mode's ordered hooks (`handlerSet`).
  `capturePluginIdentity` digests the script and language once per load. The main and chat instances share that
  fingerprint and a separate lazy script hash for permission checks. `recordHookOwner` in
  `src/ts/plugins/pluginHooks.ts` records the per-mode ordinal.
- Batches also key the document-local callback list, so a render after a plugin reload never joins work holding the old
  wrappers. What the fingerprint leaves out is in [author hooks](../plugin-api/hooks.md#script-handlers).
- Tab `requestChatData` runs the before-request replacers on the prompt and the after-request replacers on a buffered
  success. The inner dispatcher inserts [request interception rules](llm-requests.md#request-interception) before
  model-specific formatting. A plugin's own `runLLMModel` enters that dispatcher directly, skipping the outer replacers.
- `registeredHooks` advertises main registrations at job creation. `jobHooks` uses the job's bound instance only for
  replacers, edit hooks and `chatOutput`, including late listener replay. Providers and MCP use the live main
  registries. See [routing](plugin-chat-instances.md#routing) and [job callbacks](network-jobs.md#job-callbacks).
- A server send's `runChatOutputListeners` (`server/src/prompt/runner.ts`) reaches tab listeners through `chatOutput`
  with the job's targets. Late replay captures the chat's context without a live parent callback.
- The job channel gives its targets to plugin MCP listings and tools. For tab requests, `request.ts` passes
  `pluginContext` through `getTools`, and `transport.ts` passes it through `callTool`. `mcp.ts` supplies it for both the
  ownership lookup and the tool call, and `pluginmcp.ts` invokes each wrapper with it after registry awaits.

Chat-bound HypaV3 summaries capture and pass their context. The job's `imggen` callback passes its targets to the
image-view prompt request.

Body interceptors (`registerBodyIntercepter`, `bodyIntercepterStore`) run on opted-in fetches in `globalFetch`,
`fetchNative` or `auxFetch`, or through a job's `bodyIntercepter` callback on the built provider body. They receive no
explicit hook context. The TTS pre- and postprocessors in `ttsHooks.ts` also use the tab selection or the same
instance's ambient context.

### Where plugin hooks apply

`createGenerationJob` defaults to `registeredHooks` in `src/ts/network/jobChannel.ts`, the creating tab's active
replacers, script modes, body interceptors, `chatOutput`, providers and plugin MCP identifiers. `hasHook` in
`server/src/jobs/channel.ts` gates owner-tab callbacks, with `refused` and `unregistered` for unlisted hooks. See
[hook entry points](#hook-entry-points) for callbacks outside model requests and script stages.

| Path                       | Plugin hooks                                      | Anchor                                                   |
| -------------------------- | ------------------------------------------------- | -------------------------------------------------------- |
| Job request service        | Listed replacers, body interceptor, provider, MCP | `runRequest` in `server/src/lua/bindings.ts`             |
| Script stage               | Listed `editinput`, `editprocess`, `editoutput`   | `pluginHook` in `server/src/prompt/scripts.ts`           |
| Detached memory work       | None                                              | `DETACHED_MEMORY_CHANNEL` in `memoryTaskHost.ts`         |
| Stored-message translation | None (server without a tab)                       | `DETACHED_CHANNEL` in `server/src/translation/runner.ts` |
| Direct server OOC          | None                                              | `NO_GENERATION_HOOKS` in `server/src/routes/ooc.ts`      |
| Tab `requestChatData`      | MCP listing, replacers, tab Plugin provider       | `requestChatData` in `src/ts/process/request/request.ts` |

- The memory task service runs background tasks, queued `memoryRecord` and rebuild with a controller per task. Flush,
  chapters, test run, thread review and compaction preview request models inside command jobs. `createMemoryTaskHost` in
  `server/src/prompt/memory/memoryTaskHost.ts` uses the detached channel. Both detached channels refuse callbacks, so
  Plugin provider models fail as unregistered.
- Direct OOC in `src/ts/ooc/oocSession.svelte.ts` needs a resource epoch, a chat model outside Plugin and WebLLM, and no
  replacers, body interceptors, script hooks, providers or plugin MCP tools in the tab's `registeredHooks`. The gate
  ignores `chatOutput`. Assembly refuses callbacks. The answer has no job callback. The fallback uses job `preview` with
  assembly hooks, then tab `requestChatData` with its prompt.
- With `tools` unset, tab `getTools` lists plugin MCP tools. Replacers run as in
  [hook entry points](#hook-entry-points). `requestServer` in `src/ts/process/request/transport.ts` can reach the job's
  body interceptor in `server/src/llm/requests.ts` only via a live job callback's `channelCall`.
- The selected reply's `editoutput` uses the job channel. `captureAlternatives` omits extras with a toast when browser
  `editoutput` is registered. Otherwise `createDetachedRunSetup` in `server/src/jobs/runSetup.ts` isolates candidates
  with an empty plugin script list and a refusing channel.
- The job's request service handles replies, Lua and trigger calls, and in-job memory. `preview` stops before the reply
  request. `previewPrompt` calls the service with `previewBody`. `requestPlugin` in `server/src/llm/request.ts` returns
  a stub without calling the provider. Both previews can run script hooks and trigger or Lua model calls during
  assembly.
- `jobMemoryBlockingReason` in `server/src/prompt/runner.ts` returns `pluginModel` when the memory model or a checked
  Structured Memory stage uses Plugin, or `requestTrigger` for an eligible character or module `request` trigger.
  Commands that only use the detached host refuse on either reason. [Record now](structured-memory/writer.md#record-now)
  uses `createJobMemoryHost` and the job's request service on either reason or without the task service.
- Check the `job.hooks` consumer before describing hook coverage on unlisted paths.

### Deferred reload

- A remote `plugins` record, patch or conflict reload triggers `onRemoteRecordApplied`, and another tab's change of the
  [device list](#off-on-this-device) triggers `onDeviceListChangedElsewhere`. A changed `loadSignature`, a permission
  reset of a running plugin, or an explicit host reload queues `queueDeferredCheck`.
- `onPluginWorkChange` retries `queueDeferredCheck` when `pluginWorkIdle` may have changed. The check repeats inside the
  reload chain and includes chat instances until their sandboxes terminate. See `pluginWorkIdle` and
  [Limitations](#limitations). Before the runtime loads, `plugins.svelte.ts` reads idleness from `anyLocalSend` and
  `generationPluginWorkActive` instead.
- Host plugin reload uses `reloadPluginsWhenIdle`, and host page reload reads `bootPluginLoadOutcome`. Both report
  `applied`, `failed` or `pluginsOff` independently of guest startup.

### Activity by plugin

- The host's completion wait uses `pluginBusy(name)` and `onPluginActivity`. Chat instances count under their main
  plugin's name. `pluginWorkIdle` covers the whole tab for reload.
- At remote-send admission, `src/ts/network/remoteHost.ts` captures only enabled API 3.0 entries with a loaded instance
  and a configured quiet period. With notifications enabled, that set can hold the send's completion Web Push.
  `waitForPluginsQuiet` starts each target's clock at wait entry and restarts it on that plugin's reports. Its outcomes
  are `quiet`, `cap` and `aborted`. The host rechecks activity across the save flush before release
  ([remote host commands](network-jobs.md#remote-host-commands)).

### Permission list

- A settings row or a regular import opens `reviewPluginPermissions` in a single `alertConfirmWithChecklist`. Imports
  skip it for hot reload or `skipPermissionReview`. Updates preselect the replaced script's grants. Declining writes
  nothing and the import continues.
- A changed list calls `setStandingPermissionGrants` and bumps the reset count. See `reviewPluginPermissions` for the
  standing grants, revocations and unchanged-list check. `PluginSettings.svelte` calls `loadPlugins` after a change or a
  save error. During import, a permission-save error is reported and an unchanged target can still install.
- `stillCurrent` checks for script replacement at confirmation. Before each write attempt, including after a conflict
  read, `setStandingPermissionGrants` also checks the target and reset count. Either stale value throws
  `StalePermissionListError`. `importPlugin` rechecks the installed script after review.
- A live `pluginPermissions` change calls `refreshPluginPermissions` in the grant-write queue. Its 30 s read deadline
  starts after sign-in; a timeout leaves the held grants in place and frees the queue. `bootstrap.ts` retries a failed
  refresh up to three times, 5 s apart. Boot migration and conflict rereads use separate paths.

- `setChatPanel` asks for `globalStyle` only when the sanitized HTML contains an HTML or SVG `style` element. Denial
  removes those elements before `DefaultChatScreen.svelte` mounts the panel in the main document. See `chatPanelCalls`
  for the shared id namespace and the fence across consent or removal.

### Job owner presence

[Generation channels](server-generation.md#generation-channels) owns presence, deadlines and safe-boundary transfers;
`src/ts/network/jobChannel.ts` documents callback execution and viewer refusal.

- Hooks may run on a worker showing another chat. Hook targets remain the job's and `getRootDocument` sees only the
  worker's document. Device-local keys are the worker's.
- MCP excludes silent owners. For delivered callbacks and missed or late listeners, see the server's
  [handoff limitations](server-generation.md#limitations) and [tab callback replay](network-jobs.md#job-callbacks).

## State

- `db.plugins: RisuPlugin[]`, saved as the `plugins` resource. The device list is browser-local
  ([off here](#off-on-this-device)).
- `PluginSettings.svelte` shows no argument controls for a missing `arguments` map. A missing `realArg` reads as unset
  until the first edit. `preservePluginArguments` keeps the strings `"1"` and `"0"` for `int` checkboxes and converts
  them to numbers when a replacement switches that argument to a plain or radio input.
- `PluginSettings.svelte` edits `completionWait` and `completionQuietSeconds` on API `3.0` rows. The UI and remote host
  read them through `pluginCompletionQuietMs`. The server stores their raw values. `upsertPlugin` preserves the
  installed values across replacement. These fields are outside `loadSignature`, so changing them leaves guests running.
- `allowLegacyUnsafeWrites` is host-owned. `PluginSettings.svelte` sets it on an API 3.0 row only after a data-loss
  confirmation. `upsertPlugin` keeps the installed value, and the `plugins` key of `setDatabase` strips it from plugin
  input. `v3.svelte.ts` reads it live through `pluginAllowsLegacyUnsafeWrites`, outside `loadSignature`. For the writes
  it unlocks, see [plugin data access](plugin-data-access.md).
- `db.pluginFolders` lists plugin names per folder ([folder records](characters-modules.md#state)).
  `PluginSettings.svelte` groups rows through `pluginCatalog.ts`. A folder's switch sets each row's `enabled`, then
  calls `loadPlugins` once.
- See [chat instance options](plugin-chat-instances.md#options) for the reload after `chatInstances` or
  `instanceLocalKeys` changes and [instance state](plugin-chat-instances.md#state) for their replacement rule.
- Plugin storage: see [plugin storage](plugin-storage.md#plugin-storage).
- The server-owned `pluginPermissions` record is separate from settings. `permissionStore.ts` owns its write and
  invalidation contract. See `PluginPermissionGrants` in `shared/resources.ts` for persisted keys, and
  `getPluginPermission` in `v3.svelte.ts` for the loaded script identity, per-page answers and in-flight checks.
- `PluginPermissionGrants.allowPrivateNetwork` is an optional server-owned boolean toggled in `PluginSettings.svelte`
  (default `false`), unreachable from plugin database APIs. Per-host fetch grants use `${scriptHash}_fetch_${host}` keys
  so `resetPluginPermissions` and `cleanPluginPermissionGrants` revoke them with the plugin.
- `PluginSettings.svelte` resets permissions for the installed and loaded script via `resetPluginPermissions`, then
  calls `loadPlugins` even if revocation failed. Other tabs running that plugin learn the reset count through
  `onPermissionGrantsRemoved` and queue a forced reload. `PluginDataSettings.svelte` can remove orphan grants via
  `removeOrphanPluginPermissionGrants`.

## Coupling

- `modellist.ts` imports `customV3ProviderMetaStore` from `providerMeta.ts` as the model list's plugin metadata.
  Provider names and options also reach the model profile picker and [token counts](tokenizers.md#limitations) through
  `pluginHooks.ts`.
- [Global API](global-api.md) owns the fetch transports. [MCP](mcp.md#callbacks-in-the-tab) owns registry lookup and
  tool dispatch. See [Hook entry points](#hook-entry-points) for plugin context at those boundaries.
- [Where plugin hooks apply](#where-plugin-hooks-apply) traces the request paths shared by
  [Memory](memory.md#background-memory-task), [Structured Memory writer](structured-memory/writer.md#record-now),
  [Server generation](server-generation.md#generation-channels), [LLM requests](llm-requests.md),
  [Translation](translation.md) and [OOC](ooc-session.md).

## Invariants

- The plugin's internal `name` is its identity: storage, IPC allowlists, arguments, folders and grant timestamps use it;
  grants use script hashes. Updates must keep the name. `pluginChannels` scopes listeners by receiver name, then by
  channel name.
- A write to any plugin's `realArg` calls `notePluginArgumentsChanged`, or `notePluginArgumentListChange` for a list
  replacement, as `collectionStore.svelte.ts` and the remote apply in `resourceSync.svelte.ts` do. `handlersAreCurrent`
  in `transformClient.ts` drops a transform batch whose argument generation changed.
- Load `v3.svelte.ts` only through a dynamic import or `runtime.ts`. The plugin load (`applyPluginLoad`) skips it while
  no plugin loads here or runs; the permission review and reset wrappers, a plugin import, and Remote Host Mode's
  `prepareHostCompletionHold` still load it on demand. A module that needs provider metadata or permission names imports
  `providerMeta.ts` or `permissionIdentity.ts`. `v3.svelte.ts` calls `registerV3Runtime` at module load.
- The loader runs the enabled API 3.0 scripts that load here (`pluginLoadsHere`) in `SandboxHost` iframes. See
  `getRootDocument` for the main instance's `mainDom` gate and `SafeDocument` wrapper. Chat instances have no root
  document.
- Check the `factory.ts` header for its RPC boundary rules and `SandboxHost` for `RELEASE_INSTANCE`, `RELEASE_CALLBACK`
  and teardown. Plain objects retain an own `__proto__` as data. Read `hostCallSignal` on synchronous host API entry, as
  `nativeFetch` does, so stream and call cleanup stay tied to the sandbox lifetime.
- `createInlay` returns `null` in a read-only transform continuation (`refuseTransformWrite`), without periodic `inlay`
  consent (shared with `readInlay`), or when aborted or unloading before the write starts. It passes that signal and an
  `unloading` check to `createInlayFromData` ([inlays](chat-pipeline.md#inlays)), so a call aborted, or whose plugin
  starts unloading, before its writes are dispatched throws and stores no inlay.
- `risuFetch` and `nativeFetch` reject disallowed hosts (`assertPluginUrlAllowed` on normalized hostnames) and
  non-`http:`/`https:` URLs, refuse `isRestrictedNetworkUrl` targets unless `allowPluginPrivateNetwork()` is on, and
  require per-host `${scriptHash}_fetch_${host}` consent (silent on chat instances). `risuFetch` sets
  `pluginFetch: true` on `globalFetch` so `/proxy2` runs server DNS/redirect checks
  ([Proxy routes](self-host-server.md#proxy-routes)).
- Legacy `getArg` and `setArg` in `createPluginV3HostApi` are restricted to `identity.name` (`<plugin>::<key>`);
  cross-plugin reads return `undefined` and cross-plugin writes are ignored with a warning.
- New v3 UI and hooks use the instance's `addPluginUnloadCallback` and `refuseRegistration` checks. Sanitize external
  HTML and URLs. See `makeRisuaiAPIV3` for the instance record and its registration fence.
- `setDatabase`, `setDatabaseLite`, `setChar`, `setCharacter`, `setCharacterToIndex` and `setChatToIndex` need the
  `dbWrite` grant with `periodically` reconfirmation. `refuseDbWrite` checks it after `refuseTransformWrite` and before
  validation, chat loading or the install prompt. A refusal warns and writes nothing.
- Capture the setter's context, settings write scope, target ids, owner tokens, read baselines and hook `chatPage` match
  before the `dbWrite` await so a change during the prompt cannot retarget the write. Route new permission checks
  through `permission` for the [chat instance policy](plugin-chat-instances.md#what-a-chat-instance-sees).
- Transform continuations refuse durable-data writes at host entry without throwing. `hasReadOnlyContext` checks every
  active context of the calling instance before any await. An overlapping job callback in the same instance inherits the
  refusal even if it supplies the innermost target. See the
  [author API results and exclusions](../plugin-api/hooks.md#read-only-transform-continuations) and
  [rendering limitations](cbs-rendering/transforms.md#limitations).
- A new selection-dependent host function reads `targetContext` synchronously after any transform-write refusal.
  `currentContext` is for the live hook stack. `targetContext` also handles the fixed chat of a
  [chat instance](plugin-chat-instances.md#what-a-chat-instance-sees).
- `changeColorScheme` with an unknown name changes neither the active scheme nor its stored name.
- `SafeElement` listeners use their element's DOM propagation. `SafeDocument` uses `document`. Both id-based removal and
  `loadV3Plugins` teardown use the stored target, type and options. See `SafeElement.addEventListener` for shared ids
  and `once` handling. `SafeMutationObserver` registers unload cleanup on observation and removes it on disconnect.
- Recheck `refuseRegistration` after consent so an unloaded instance cannot register while its replacement is running.
- Plugin key listeners filter key events at capture or bubble time while `terminalNoticeShown` is latched, including the
  acknowledgement key release. The notice itself stops only bubbling.
- `sendChat` captures `targetContext()` or the tab selection and its owner before consent. It pins through loading and
  dispatch and rejects an archived, deleted or replaced target. A resolved call returns the send's boolean result.
- `sendChat` checks `isChatBusy` and `channelCallbacksRunning` before and after loading, before appending. Either guard
  rejects with "A chat is already in progress". A running callback would hold the tab lane its nested send needs, even
  after cancellation while the hook still runs.
- `sendChat` rejects `pluginmodel:::` model ids before appending. `runLLMModel` gates Plugin-format models on
  `allowPlugins: true`.
- After those checks, orphaned lore overrides and an incomplete chat binding both refuse before appending, with an alert
  and false. The binding check is shared with job preflight through `checkServerJobBinding`.
- With no job channel callback running, idle chat B can send while A sends here; shared flush
  (`GenerationBlockedError`), binding, and server refusals still apply.

## Recipes

- Add a field where a password or credential is typed as visible text: `<TextInput secret>` or
  `alertInput(msg, undefined, undefined, { secret: true })`, so `isSecretKeyEvent` (`v3.svelte.ts`) keeps its keys from
  plugin listeners. A password input needs nothing.
- Add a method to a host wrapper class: define it on the class or the instance. `getInstanceMethod` (`factory.ts`)
  refuses a name that comes from `Object.prototype` or `Function.prototype`.
- Add a v3 API function:
  1. Implement it in `v3.svelte.ts:makeRisuaiAPIV3`. Nested objects need flat host functions plus `_getAliases`.
     Constants go in `_getPropertiesForInitialization`. Apply the
     [chat instance invariants](plugin-chat-instances.md#invariants) for targeting, permissions and registrations.
  2. Declare it in `risuai.d.ts:RisuaiPluginAPI`.
  3. Document it on the matching [author guide page](../plugin-api/README.md#contents).
  4. Verify with a real v3 plugin, including the callback and error paths.
- Change a per-plugin completion wait in `shared/plugins.ts`, `PluginSettings.svelte` and `pluginQuiet.ts`. For host
  selection and release of the notification follow [Activity by plugin](#activity-by-plugin).
- Add plugin metadata in `importPlugin`, `RisuPlugin` (`shared/plugins.ts`), `PluginSettings.svelte`, `risuai.d.ts`
  comments, and the author guide's [Metadata Comments](../plugin-api/getting-started.md#metadata-comments).

## Tests

- Focused:
  `pnpm --silent test:agent src/ts/plugins shared/plugins.test.ts src/ts/storage/tests/collectionStore.test.ts src/ts/network/generationJobsPluginWork.test.ts`.
  The storage store's tests are in [plugin storage](plugin-storage.md#tests).
- Settings controls:
  `pnpm --silent test:agent src/lib/Setting/Pages/PluginSettings.{permissions,radio,uninstall,devicePlugins}.test.ts`.
  `Suggestion.svelte.test.ts` covers the suggestion area's refusal line.
- See [MCP tests](mcp.md#tests) for clients and tool dispatch.
- `slow`: none.
- `e2e/transformGolden.spec.ts`: edit hooks.
- `e2e/settingsPages.spec.ts`: the page.
- `e2e/pluginSandbox.spec.ts`: real-browser sandbox isolation, detached database reads, and panel style consent (an SVG
  `style` element is tested only here: happy-dom's parser drops it).
- `SandboxHost` stub (`vi.mock` of `./factory`, most of `apiV3/`): the real API object is driven directly.
- `guestBridge.test.ts`: evaluates the srcdoc over fake windows, can connect both real RPC peers and stubs console logs.
- `sandboxActivity.test.ts`: a real `SandboxHost`, the guest simulated by window messages.
- `databaseAccessRecorder.test.ts`: the developer `getDatabase` recorder in the real srcdoc guest, fake timers.
- `pluginDeferredReload.test.ts`, `pluginSafeBoot.test.ts`: a mocked v3 loader, the idle predicate and safe-boot flag
  controlled. The first also covers the device list's reloads and withheld notices.
- `devicePlugins.test.ts`: the device list, loads for now and the auxiliary refusal, with `plugins.svelte` mocked and
  `storage` events dispatched by hand. Callers' tests mock the loader through `createPluginLoaderMock` in
  `src/ts/plugins/tests/pluginsMock.ts`.
- `pluginWorkIdle.test.ts`: a controllable sandbox idle flag, the job channel real; it also covers `pluginBusy` and
  `onPluginActivity`.
- `pluginQuiet.test.ts`: `waitForPluginsQuiet` under fake timers. `shared/plugins.test.ts`: `pluginCompletionQuietMs`.
- `permissionStore.test.ts`: grants over `FakeResourceServer`.
- `pluginFetchSecurity.test.ts` covers per-host fetch consent, restricted-network blocks, chat-instance silent denials,
  and `pluginFetch` forwarding; `hostApiRouting.test.ts` covers self-only `getArg`/`setArg` isolation.
- Browser probes outside the gate: `util/playwright/checkJobProtocol.mjs` runs a v3 provider and `checkJobHandoff.mjs`
  exercises hooks on two tabs, including a newly hidden worker. See [test-harness](test-harness.md).
- Import and update coverage: `plugins.test.ts`.
- Not tested end to end: `hotReloadPluginFiles`'s file picker and polling loop, and hooks waiting on timers after
  prolonged background throttling.

## Known Hazards

### Limitations

- Removing a plugin clears its provider setting only on `activeMainProfile`, which follows the open chat's model preset
  binding when it resolves. Other profiles keep their provider setting. See the
  [decision in the archive](../archived-plan/README.md) at `a8f624aff`.
- Chat instances have [their own limitations](plugin-chat-instances.md#limitations).
- Each write of the [device list](#off-on-this-device) replaces the whole stored list, so of two edits made at the same
  moment in two tabs of one origin the later one wins.
- The completion wait estimates quiet from in-flight plugin work, so a plugin waiting on its own timer can read as
  quiet. Busy work in another chat by an opted-in plugin delays the notification until it goes quiet or the time limit
  passes. See the [decision in the archive](../archived-plan/README.md) at `41d8239df`.
- The [deferred reload](#deferred-reload) never interrupts, so work that never ends defers it until this tab reloads or
  a local `loadPlugins` runs: a top-level script that never settles, a hook or guest callback that never answers, a
  stream bridged either way that keeps flowing (host stream expiry: `UNREAD_PLUGIN_STREAM_TIMEOUT_MS`), or a job this
  tab never releases. Work that starts while a reload unloads the old sandboxes is not fenced: a job created then lists
  the hooks registered at that time. Decision: RisuNest Small Wins D4, archive.
- A cancelled hook that never settles keeps plugin `sendChat` refused (`channelCallbacksRunning`), and after the
  server's `CANCELLED_CALLBACK_DRAIN_MS` (60 s) a later job's root callbacks are refused on this tab, both until the
  page reloads; admitting another root while the cancelled hook can still write would let it overlap later work.
  Decision: Per-Chat Send D8, archive.
- A plugin's timers and UI callbacks share the instance's ambient `PluginCallContext`, so they may inherit an in-flight
  hook's context. Exact per-call attribution needs an RPC correlation id. Decision:
  [`pluginContext.ts`](../../src/ts/plugins/apiV3/pluginContext.ts).
- Aux calls (`runLLMModel`, `imggen` prompt requests) made through `channelCall` end with their hook callback; calls
  without that context do not. The send guard accepts its job ids only while the callback runs uncancelled and checks a
  stale context against the chat binding. Decision: Per-Chat Send D8, archive.
- A plugin's ambient context carries its hook callback, but body interceptors have no context, a provider's context ends
  when it returns its stream, and tab `internal:aiaccess` captures chat context without `channelCall`; requests from
  those paths are not ended with the callback. Decision: Per-Chat Send D8, archive.
- The paint containment around a chat panel clips overflow such as a dropdown. The plugin's `className` and panel id
  stay on its inner wrapper in `DefaultChatScreen.svelte`. Decision: owner, 2026-11-15.
- With `mainDom` consent a plugin can query and change the whole document (`getRootDocument`) and receives the keys
  typed into every field that is not a password input or marked `data-plugin-secret`; `nativeFetch` lets a plugin choose
  its request headers. Decision: owner, 2026-11-10 (known-issues review): the consent is the boundary, and plugin
  providers send their own API keys.
- `nativeFetch` executes directly in the browser (`fetchNative`): client-side URL classification and per-host grants
  apply, while DNS-rebinding and redirect-hop enforcement runs on `/proxy2` for `risuFetch`. Decision: owner,
  2026-12-11.

### Gotchas

- `PluginSettings.svelte` resolves every row write by name and `recordValueIdentity`. An outside row replacement drops
  an argument popup's or instance-key list's write-back and keeps the text as a preserved editor draft, even when names
  and text match.
- `SafeMutationObserver` wraps a non-element mutation target's parent element in `SafeElement`; parentless records are
  omitted without dropping the other records in the batch.
- `addProvider` accepts the legacy `tokenizerFunc` option. The guest bridge omits it before `postMessage` because nested
  functions cannot be cloned. For the `custom` fallback see [tokenizer limitations](tokenizers.md#limitations).
