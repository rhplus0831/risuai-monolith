# Plugins: v3 Sandbox, Host API, Hooks, Permissions

## Scope

- Install, update or reload API 3.0 plugins. Change iframe RPC, permissions, UI extensions, providers or hook context.
  See the [author guide](../plugin-api/README.md#contents),
  [metadata](../plugin-api/getting-started.md#metadata-comments) and starter `public/plugin_start.7z`.
- Start with [hook entry points](#hook-entry-points) for callback dispatch and
  [hook coverage](#where-plugin-hooks-apply) for request paths.
- Follow [chat instances](plugin-chat-instances.md) for per-chat sandboxes, job bindings and local keys,
  [plugin storage](plugin-storage.md) for `pluginStorage`, `getLocalPluginStorage()` and `safeLocalStorage`, and
  [data access](plugin-data-access.md) for database, character and chat reads and writes.
- Host operations span [remote sends](network-jobs.md#remote-send),
  [completion Web Push](server-generation.md#completion-holds) and
  [unattended Chrome](build-test-platforms.md#headless-host).

## Files

Start with the module headers and export comments under `src/ts/plugins/`.

### Plugin install and registries

- `src/ts/plugins/plugins.svelte.ts` handles `importPlugin`, `handlePluginInstallViaPlugin`, `allowedDbKeys`,
  `reportUnsupportedPlugins` and serialized reloads (`loadPlugins`, `loadPluginsForBoot`, `captureBootGuests`,
  `loadSignature`, `queueDeferredCheck`).
- `src/ts/plugins/devicePlugins.ts` owns [device exclusions](#off-on-this-device). Read `pluginOffHere`,
  `pluginLoadsHere`, `pluginWithheld`, `withheldPlugins`, `pluginsWithheldHere` and `withheldPluginNames`.
- `shared/plugins.ts` defines `RisuPlugin`, `pluginArgumentValue`, `preservePluginArguments`,
  `PLUGIN_COMPLETION_QUIET_SECONDS`, `pluginCompletionQuietMs` and
  [chat instance options](plugin-chat-instances.md#options) (`pluginInstanceLocalKeys`, `KNOWN_INSTANCE_LOCAL_KEYS`).
- `src/lib/Setting/Pages/PluginSettings.svelte` manages rows, unsupported-API badges, arguments and folders
  (`src/lib/Setting/Pages/pluginCatalog.ts`). `src/lib/Setting/Pages/PluginDataSettings.svelte` manages storage and
  orphan grants.
- `src/ts/plugins/apiV3/runtime.ts` exposes `loadV3Runtime`, `loadedV3Runtime`, `registerV3Runtime`,
  `hasRunningV3Plugins` and permission wrappers. See `apiV3/providerMeta.ts` for `customV3ProviderMetaStore`.
- `src/ts/plugins/apiV3/permissionIdentity.ts` defines `pluginPermissions`, `permissionTimeKeys`,
  `cleanPluginPermissionGrants` and `textInQuestion`, which a name that a plugin chose passes before a question shows it
  in quotes. Name the plugin itself there with `pluginInQuestion`: as the list of plugins does, and with its internal
  name where another plugin's name is like it. `src/ts/plugins/apiV3/permissionStore.ts` owns grants,
  `allowPluginPrivateNetwork`, `setAllowPluginPrivateNetwork` and `onPluginPrivateNetworkChange`.
- `src/ts/plugins/pluginHooks.ts` holds live `pluginHooks`, `clearPluginHooks`, `customProviderStore` and `jobHooks`.
  `src/ts/plugins/jobChatInstances.ts` connects `src/ts/process/serverCommands.ts` to
  [chat instances](plugin-chat-instances.md#files) without importing `v3.svelte.ts`.
- `src/ts/plugins/apiV3/pluginContext.ts` tracks each `contextOwner`'s `PluginCallContext` stack
  (`capturePluginContext`, `invokeHook`, `currentContext`, `hasReadOnlyContext`, `PluginTargetGoneError`).
- Storage and the parser share `src/ts/plugins/pluginArgumentRevision.ts` (`notePluginArgumentsChanged`,
  `notePluginArgumentListChange`, `pluginArgumentGeneration`).
- `src/ts/plugins/pluginQuiet.ts` implements `waitForPluginsQuiet` for [completion waits](#activity-by-plugin).
- See `src/lib/Others/PluginDefinedIcon.svelte` for icons, `src/ts/plugins/apiV3/developMode.ts` for
  `hotReloadPluginFiles` and `databaseAccessRecorderScript`, and `src/ts/plugins/apiV3/transpiler.ts` for
  `pluginCodeTranspiler`. Its `transpilePluginCode` transform lives in `shared/pluginCodeTranspiler.ts`.

### Sandbox host

- `src/ts/plugins/apiV3/factory.ts` implements `SandboxHost` RPC. Follow `run`, `runGuestCode`, `GuestStartup`,
  `startup`, `isIdle`, `onActivityChanged`, `terminate`, `deserializeArgs`, `reconstructStreamsFromPorts`,
  `UNREAD_PLUGIN_STREAM_TIMEOUT_MS` and `PLUGIN_STREAM_READ_TIMEOUT_MS`.
- `pluginFramePolicy.ts` limits the files a frame loads to the app's own and the servers allowed for the script, code
  included (`codeServerPolicy`). The policies are fixed when the frame is made, so `loadV3Plugins` hashes every script
  first. The guest reports a blocked file's server (`FILE_REFUSED`), `askForFileServer` asks, and `makeNewFrames`
  restarts plugins. A start that fails after refused code counts as started for boot (`excuseFailedStart`).

### Host API

- `src/ts/plugins/apiV3/v3.svelte.ts` implements the `risuai` global (`makeRisuaiAPIV3`) declared in `risuai.d.ts`
  (`RisuaiPluginAPI`). Trace `loadV3Plugins`, `executePluginV3`, `createPluginInstanceRecord`, `unloadV3Plugin` and
  `runInstanceUnloadCallbacks` for lifecycle.
- Host methods include `addProvider` (permission per invocation), `nativeFetch` (bridged response stream),
  `onStorageDiscarded`, `parseRisuChat` and `runLLMModel`. See [reload](#deferred-reload) and
  [activity](#activity-by-plugin) for `pluginWorkIdle`, `onPluginWorkChange`, `pluginBusy` and `onPluginActivity`.
- `src/ts/plugins/apiV3/pluginReadBaselines.ts` owns `PLUGIN_STORAGE_REVISION` and [read tokens](plugin-data-access.md).

## Flows

### Load and reset

- `checkPluginUpdate` caches up to 128 version headers by name, URL and installed version. Current versions expire after
  a minute. Failures retry on remount. Hot reload shares a poller across picks of one file.
- After confirmation `PluginSettings.svelte` checks the row by name and `recordValueIdentity`, then passes the captured
  name, script, URL and identity to `updatePlugin`. The update checks the row, position and source again after download
  and permission review.
- `importPlugin` requires `//@api` to include `3.0`. It compiles selected `.ts` files and imports marked `isTypescript`
  before review or save, stopping on compile error. URL updates pass the downloaded text as JavaScript. For a disabled
  installed row or plugins-off safe boot, TypeScript imports save `scriptLanguage: "typescript"` source for
  `executePluginV3` to compile at startup. [Upstream export](backup-sync-hub.md#upstream-database-export) uses the same
  transform.
- After review `importPlugin` preserves the installed enabled state and compatible argument values. A failed, discarded
  or timed-out save skips `loadPlugins`. A timeout with the script still in the mirror reports a pending save.
- A plugin's `installPlugin` calls `handlePluginInstallViaPlugin` to return confirmed new or changed API 3.0 entries.
  Saving requires a separate [database write](plugin-data-access.md#writes).
- `bootstrap.ts:loadData` captures main guest startup inside `loadPluginsForBoot`'s reload chain (`captureBootGuests`).
  `loadPlugins` alone waits only for installation. `safeBootOff("plugins")` skips loading, reporting and reload
  listeners while allowing edits. See [safe boot](app-shell.md#safe-boot).
- Each local load replaces all instances, superseding even a pending permission-reset reload. `applyPluginLoad` calls
  `clearPluginHooks` before `loadV3Plugins`. Replacers rely on per-instance unload. With no requested or running plugin
  it skips the hook reset and runtime import.
- A failed `executePluginV3` sandbox start drains only that attempt's registrations. `onUnload` ignores non-functions
  with a warning. `callInstanceUnloadCallbacks` logs throws and continues in order.
- Remote host sends, late listener replay and takeover hold generation plugin work while awaiting `pluginsStarted` (main
  instances), preventing deferred reload.

### Off on this device

- `preference.ts` stores `risu-plugins-off-here` as a JSON array string of internal names shared by same-origin tabs.
  Malformed values read as empty. Uninstalled names have no effect. The device list leaves the synced `enabled` flag
  alone. Import, deferred compilation and unsupported reports still use that flag. Installed plugins keep their grants
  and storage even when disabled.
- `pluginLoadsHere` selects enabled API 3.0 entries outside the list plus temporary loads (`asked`). `loadPluginForNow`
  lasts until page reload, `setPluginOffHere` or removal from the list elsewhere. Both local actions call `loadPlugins`
  immediately. Other tabs use [deferred reload](#deferred-reload) if `loadSignature` changed.
- `pluginWithheld` covers enabled API 3.0 entries off here without a temporary load **or** still `starting` after
  reactivation or temporary load. `pluginsStarted(name)` follows replacements and waits for all main guests, including
  siblings. Guest failure counts as settled. A rejected load leaves the name withheld.
- `onWithheldChange` compares names with each listener's last state, initially the subscription state. The list, startup
  and plugin record (`$effect.root` in `plugins.svelte.ts`) drive notifications. The withheld banner in
  `PluginSettings.svelte` also watches `onDeviceListChangedElsewhere`.
- Enabled API 3.0 rows offer "Off on this device" and the auxiliary switch. Withheld entries on the list offer "Load
  until reload". Plugins-off safe boot disables that button and leaves both switches usable.
- While any plugin is withheld, `localSendRefusal` blocks [local generation](chat-pipeline.md#send).
  [Remote sends](network-jobs.md#remote-send) cannot fall back, hosts refuse and handoff skips foreign jobs. Previews
  show `withheldPreviewNote`. See [job requests](#where-plugin-hooks-apply) for the narrower preview exception.
- `neededForAuxRequests` (default off, `pluginNeededForAuxRequests`) adds `auxRequestRefusal` while that plugin is
  withheld. It gates [`requestChatData`](llm-requests.md#request-routing), [OOC](ooc-session.md#ooc-question), Iris and
  tab [stored translation](translation.md#stored-request-and-refresh) including follow requests. `Suggestion.svelte`
  checks before reads and shows the refusal until the next request, chat change or end of refusal. A plugin's
  `runLLMModel` bypasses this gate.

### Uninstall

- `PluginSettings.svelte` asks once (`alertConfirmWithCheckbox`, `deleteOwnedStorage` off by default). For a unique,
  nonempty name without U+0000, `uninstallPluginWithStorage` removes the row and optionally its data
  [atomically](resource-sync.md#plugin-uninstall). A throw stops removal.
- Other names and a `false` result (no held `plugins` record) use a local splice after rechecking `recordValueIdentity`.
  Either path drops an unowned name from `pluginFolders`, the device list and every model profile's
  `currentPluginProvider`, calls `notePluginArgumentsChanged` and starts permission reset before reload
  (`setPluginOffHere` or `loadPlugins`). Failures report separately.
- The local path calls `deleteOwnedPluginStorage` only if the user requested deletion and no row owns the name
  immediately after removal or after successful reload. U+0000 names cannot own storage.

### Hook entry points

Chat-bound runners call `invokeHook` with the captured or supplied context.

- `editdisplay` and `editprocess` continuations run read-only (`purpose: "transform"`) before `/api/transform/continue`.
  In `src/ts/parser/transformClient.ts`, `runHandlers` applies the deadline per target. A timed-out handler keeps its
  context until settlement.
- `handlerSet` fingerprints ordered hooks for `handlers` using scripts, live arguments and per-mode ordinals
  (`recordHookOwner` in `src/ts/plugins/pluginHooks.ts`). `capturePluginIdentity` reuses the digest for the same name,
  script and language across reloads. Main and chat instances share it and a per-load lazy permission hash. Batches also
  key local callbacks to exclude old wrappers. See [cache exclusions](../plugin-api/hooks.md#script-handlers).
- Tab `requestChatData` invokes before-request replacers on the prompt and after-request replacers on a buffered
  success. `runLLMModel` enters the inner dispatcher directly, skipping both. Both paths apply
  [interception rules](llm-requests.md#request-interception) before model formatting.
- `registeredHooks` advertises main registrations. `jobHooks` substitutes bound
  [chat instances](plugin-chat-instances.md#routing) only for replacers, edit hooks and `chatOutput`, including late
  replay. Providers and MCP use live main registries.
- `runChatOutputListeners` in `server/src/prompt/runner.ts` sends `chatOutput` with job targets. Its tab counterpart
  resolves the speaker and chat anew per listener, including the pinned card and active indices. Late
  [replay](network-jobs.md#job-callbacks) captures the chat context without a live parent callback.
- Plugin MCP tools get the job's targets or, for tab requests, `pluginContext` from `request.ts` (`getTools`) and
  `transport.ts` (`callTool`). `mcp.ts` forwards it for lookup and dispatch. `pluginmcp.ts` invokes wrappers after
  registry awaits.
- Chat-bound HypaV3 summaries pass their context. The job's `imggen` passes targets to its image-view prompt request.
- `registerBodyIntercepter` adds to `bodyIntercepterStore` for opted-in `globalFetch` and `auxFetch` requests and the
  job's `bodyIntercepter` callback on a built provider body. Like TTS pre- and postprocessors in `ttsHooks.ts`, these
  receive no explicit hook context. Selection-dependent calls use the instance's ambient context or the tab selection.

### Where plugin hooks apply

`createGenerationJob` defaults to `registeredHooks` in `src/ts/network/jobChannel.ts`. This captures the creating tab's
replacers, script modes, body interceptors, `chatOutput`, providers and plugin MCP identifiers. `hasHook` in
`server/src/jobs/channel.ts` checks the manifest (`refused` with `unregistered` for unlisted plugin hooks). Check each
`job.hooks` consumer for actual coverage.

| Path                  | Plugin hooks                                      | Consumer                                                 |
| --------------------- | ------------------------------------------------- | -------------------------------------------------------- |
| Job request           | Listed replacers, body interceptor, provider, MCP | `runRequest` in `server/src/lua/bindings.ts`             |
| Script stage          | Listed `editinput`, `editprocess`, `editoutput`   | `pluginHook` in `server/src/prompt/scripts.ts`           |
| Detached memory       | None                                              | `DETACHED_MEMORY_CHANNEL` in `memoryTaskHost.ts`         |
| Stored translation    | None                                              | `DETACHED_CHANNEL` in `server/src/translation/runner.ts` |
| Direct server OOC     | None                                              | `NO_GENERATION_HOOKS` in `server/src/routes/ooc.ts`      |
| Tab `requestChatData` | MCP listing, replacers, Plugin provider           | `src/ts/process/request/request.ts`                      |

- `runRequest` serves replies, Lua, triggers and in-job memory. With `pluginsWithheld` it refuses before hooks except
  for `previewBody`. `preview` stops before the reply request. `previewPrompt` requests that body (`requestPlugin` in
  `server/src/llm/request.ts` returns a stub). Both can run script hooks and initiate model requests during assembly.
- The selected reply's `editoutput` uses the job channel. `captureAlternatives` toasts and omits extras with browser
  `editoutput` registered. Otherwise `createDetachedRunSetup` in `server/src/jobs/runSetup.ts` isolates candidates with
  no plugin scripts and a refusing channel.
- `createMemoryTaskHost` in `server/src/prompt/memory/memoryTaskHost.ts` serves background tasks, queued `memoryRecord`
  and rebuild (one controller per task), plus flush, chapters, test run, thread review and compaction preview inside
  command jobs. Both detached channels refuse callbacks, so Plugin models fail as unregistered.
- `jobMemoryBlockingReason` in `server/src/prompt/runner.ts` returns `pluginModel` for a Plugin memory model or checked
  Structured Memory stage, `requestTrigger` for an eligible character or module `request` trigger. Detached-only
  commands refuse either. [Record now](structured-memory/writer.md#record-now) uses `createJobMemoryHost` and job
  requests on either reason or without the task service.
- Direct OOC (`src/ts/ooc/oocSession.svelte.ts`) requires an epoch, a model outside Plugin and WebLLM and no listed
  replacers, interceptors, script hooks, providers or plugin MCP tools. The gate ignores `chatOutput`. Assembly refuses
  callbacks. Fallback runs job `preview` with assembly hooks then tab `requestChatData` with `tools: []`.
- With `tools` unset, tab `getTools` lists plugin MCP tools. `requestServer` in `src/ts/process/request/transport.ts`
  reaches a job's body interceptor in `server/src/llm/requests.ts` only through a live callback's `channelCall`.

### Deferred reload

- Remote `plugins` writes, patches and conflict reloads (`onRemoteRecordApplied`) and other tabs' device edits
  (`onDeviceListChangedElsewhere`) trigger `queueDeferredCheck` for a changed `loadSignature` or pending local load.
  Resetting a running plugin's permissions or requesting host reload forces replacement even for a matching signature.
- A Yes that a plugin can use only from a new start (`restartForMore`, `makeNewFrames`) restarts plugins once no plugin
  window is open, because a restart empties it. A No restarts them at once.
- `onPluginWorkChange` retries the `pluginWorkIdle` check, repeated inside the reload chain. It includes chat instances
  through termination, but no sandbox of a plugin that has left the list: a question it has open must not hold up its
  removal. Until the runtime loads, `plugins.svelte.ts` checks `anyLocalSend` and `generationPluginWorkActive`.
- Host plugin reload (`reloadPluginsWhenIdle`) and page reload (`bootPluginLoadOutcome`) report `applied`, `failed` or
  `pluginsOff` independently of guest startup. See [limitations](#limitations).

### Activity by plugin

- `pluginBusy(name)` and `onPluginActivity` count chat instances under the main name. `pluginWorkIdle` covers the tab.
- Before a local or relayed send in Host Mode, `src/ts/network/remoteHost.ts` captures enabled, loaded API 3.0 plugins
  with a configured quiet period when notifications are enabled. `waitForPluginsQuiet` starts clocks on entry and
  restarts a plugin's clock on its activity. It returns `quiet`, `cap` or `aborted`. The host rechecks across the save
  flush before [releasing Web Push](network-jobs.md#remote-host-commands).

### Permission list

- `reviewPluginPermissions` opens `alertConfirmWithChecklist` from settings or import (except hot reload or
  `skipPermissionReview`). The list includes the servers allowed or refused. Updates preselect prior grants. Declining
  changes nothing and allows import, but ends older answers about a script that was not installed: the dialog says that
  the plugin asks.
- `setStandingPermissionGrants` writes changes, ends the plugin's kept refusals and bumps the reset count.
  `PluginSettings.svelte` calls `loadPlugins` after a change or save error. Import reports save errors but can install
  on an unchanged target.
- `stillCurrent` checks replacement at confirmation. Each write attempt, including after conflict, rechecks target and
  reset count (`StalePermissionListError`). `importPlugin` rechecks the installed script after review.
- `executePluginV3` asks for `db` at the start of a script that names a hook registration and a database read
  (`hookCalls`, `databaseReads`). The question holds nothing.
- Live `pluginPermissions` changes queue `refreshPluginPermissions` with grant writes. Its 30 s read deadline begins
  after sign-in. Timeout retains grants and frees the queue. `bootstrap.ts` retries up to three times, 5 s apart. Boot
  migration and conflict reads are separate.
- `setChatPanel` asks for `globalStyle` only for sanitized HTML containing HTML or SVG `style` elements. Denial strips
  them before `DefaultChatScreen.svelte` mounts the panel. `chatPanelCalls` guards shared ids across consent or removal.
- `closeFiles` closes files of other servers in panels and menu icons with `closeRemoteMedia`
  (`src/ts/parser/remoteMedia.ts`), because an address can carry text. It asks beside (`askForFileServer`) and shows the
  panel or icon again after a Yes, without a restart.

### Job owner presence

- A worker can show another chat. Hooks keep job targets, while `getRootDocument` and device keys belong to the worker.
  MCP excludes silent owners.
- See [generation channels](server-generation.md#generation-channels) for ownership transfers and deadlines,
  [handoff limits](server-generation.md#limitations) for delivery and [job callbacks](network-jobs.md#job-callbacks) for
  `src/ts/network/jobChannel.ts` execution, viewer refusal and replay.

## State

- `db.plugins: RisuPlugin[]` persists as `plugins`. The [device list](#off-on-this-device) stays local.
  `db.pluginFolders` groups names ([folder records](characters-modules.md#state)). Folder switches set each row's
  `enabled` and call `loadPlugins` once.
- A missing `arguments` map hides controls. Missing `realArg` reads unset. `preservePluginArguments` keeps `"1"` and
  `"0"` for `int` checkboxes, converting them to numbers on replacement with a plain or radio input.
- `PluginSettings.svelte` owns API 3.0 row options. `upsertPlugin` strips incoming options and preserves installed
  values even for plugin-supplied `setDatabase` installs. [Chat instance options](plugin-chat-instances.md#options)
  (`chatInstances`, `instanceLocalKeys`) affect `loadSignature`. The following are live without reload.
  - `completionWait` and `completionQuietSeconds` persist raw. Settings and Remote Host read `pluginCompletionQuietMs`.
  - `allowLegacyUnsafeWrites` needs data-loss confirmation. `v3.svelte.ts` checks `pluginAllowsLegacyUnsafeWrites` for
    [data writes](plugin-data-access.md).
  - `neededForAuxRequests` gates [auxiliary requests](#off-on-this-device).
- The server-owned `pluginPermissions` record is separate from settings and
  [plugin storage](plugin-storage.md#plugin-storage). See `PluginPermissionGrants` in `shared/resources.ts` for
  persisted keys, `permissionStore.ts` for invalidation and `getPluginPermission` for script identity, per-page answers
  and pending checks.
- A No is kept in `PluginPermissionGrants.refused` until a new script, a reset or a saved permission list. Escape is not
  saved: `declinedQuestions` in `v3.svelte.ts` keeps it for the page load, across plugin reloads.
- An open question holds a hook for `HOOK_QUESTION_MS` at most, and the plugin's own code and providers until the answer
  (`checkPluginConsent`). `SandboxHost.countAsStarted` then lets boot, takeover and Remote Host go on. A grant due for
  reconfirmation counts while its question is open. `onPermissionAnswersAdded` applies answers from other devices.
- `PluginPermissionGrants.allowPrivateNetwork` defaults to false. Plugin Settings exposes its switch outside plugin
  database APIs. Plugin reset and `cleanPluginPermissionGrants` revoke per-host grants (`${scriptHash}_fetch_${host}`).
- `resetPluginPermissions` covers installed and loaded scripts. Settings reloads even on failure. Other tabs running
  that plugin force reload on a reset count change (`onPermissionGrantsRemoved`). Plugin Data calls
  `removeOrphanPluginPermissionGrants` for orphan grants.

## Coupling

- `modellist.ts` reads `customV3ProviderMetaStore` from `providerMeta.ts`. `pluginHooks.ts` also feeds the profile
  picker and [token counts](tokenizers.md#limitations).
- Follow [fetch](network-jobs.md#plugin-fetch-boundary), [MCP dispatch](mcp.md#callbacks-in-the-tab),
  [TTS](media-aux.md) and [projection reads](structured-memory/projection.md#a-plugins-read) for host API consumers.
- [Hook coverage](#where-plugin-hooks-apply) spans [Memory](memory.md#background-memory-task),
  [Structured Memory](structured-memory/writer.md#record-now), [generation](server-generation.md#generation-channels),
  [LLM requests](llm-requests.md), [translation](translation.md) and [OOC](ooc-session.md).

## Invariants

- Keep a plugin's internal `name` stable across updates. It keys storage, IPC allowlists, arguments, folders and grant
  timestamps. Grants use script hashes. `pluginChannels` scopes listeners by receiver then channel.
- After any `realArg` write call `notePluginArgumentsChanged`, or `notePluginArgumentListChange` for replacement
  (`collectionStore.svelte.ts`, remote apply in `resourceSync.svelte.ts`). `handlersAreCurrent` in `transformClient.ts`
  checks both generation and fingerprint. A change cancels pending texts and
  [retries with fresh handlers](cbs-rendering/transforms.md#coupling) under the same deadline.
- Legacy `getArg` and `setArg` in `makeRisuaiAPIV3` take `<plugin>::<key>`. `getOwnArg` and `setOwnArg` check
  `identity.name`. Cross-plugin reads return `undefined` and writes do nothing, with warnings.
- Import `v3.svelte.ts` dynamically or through `runtime.ts`. Permission review/reset, imports and
  `prepareHostCompletionHold` can load it on demand. Keep provider metadata and permission names in `providerMeta.ts`
  and `permissionIdentity.ts`. Module load calls `registerV3Runtime`.
- Run `pluginLoadsHere` entries in `SandboxHost` iframes. Only a main instance with `mainDom` can access
  `getRootDocument` (`SafeDocument`).
- Keep plugin code and the guest prelude (the developer-mode recorder) out of the srcdoc's markup. `SandboxHost.run`
  writes them as escaped string literals (`inlineScriptString`). `runGuestCode` runs them from script elements it
  creates with the CSP nonce. So `</script>` in the code or in a plugin name cannot end the script, and the policy needs
  no `'unsafe-eval'`.
- Every srcdoc script element gives up its nonce and leaves the document as it starts, before any plugin token runs. A
  browser throws nothing for a script it cannot parse, so `runGuestCode` checks that the runner exists and reports the
  failed start.
- The nonce is no secret: a policy violation event and the text of an `EvalError` quote it, and `import()` inherits it.
  Reading it lets a plugin run text as code, which `import()` of a `blob:` allows anyway. Code from other servers is
  kept out by the second policy, which knows no nonce. A script must pass both, so do not merge them.
- `SandboxHost.run` terminates when a second document has loaded in the frame, since that page would answer as the
  plugin. `onDocumentReplaced` then unloads the plugin's main and chat instances until the next plugin load, with a
  console warning. A page that never finishes loading, or its calls before that, are not noticed.
- See `factory.ts` for RPC boundaries, `RELEASE_INSTANCE`, `RELEASE_CALLBACK` and teardown. Preserve an own `__proto__`
  as data. Capture `hostCallSignal` on synchronous host entry as in `nativeFetch` for call and stream cleanup.
- `createInlay` returns `null` during read-only transforms, without periodic `inlay` consent (shared with `readInlay`),
  or on abort or unload before the write starts. It passes the signal and `unloading` check to
  [`createInlayFromData`](chat-pipeline.md#inlays), which throws without storing if interrupted before dispatch.
- `risuFetch` and `nativeFetch` require normalized host checks (`assertPluginUrlAllowed`), HTTP(S), per-host consent
  (silent for chat instances) and `allowPluginPrivateNetwork()` for `isRestrictedNetworkUrl` targets. `risuFetch` sets
  `pluginFetch: true` on `globalFetch` for `/proxy2` [proxy checks](self-host-server.md#proxy-routes).
- `risuFetch` and `nativeFetch` default to the host-call signal, so terminating the sandbox aborts them. Both call
  `assertFetchMayStart` on entry and after each await. It refuses once the sandbox is terminated or the instance is
  unloading, its own `onUnload` callbacks included. The guest sees only the error's message, because RPC answers carry
  no error name.
- Give new UI and hooks `addPluginUnloadCallback` cleanup. Check `refuseRegistration` at entry and after consent so
  unloaded instances cannot register. Sanitize external HTML and URLs. A hook into messages or speech goes through
  `permittedHook`, which asks for `replacer` and drops a hook removed meanwhile.
- `setDatabase`, `setDatabaseLite`, `setChar`, `setCharacter`, `setCharacterToIndex` and `setChatToIndex` require
  `dbWrite` (`periodically`). `refuseDbWrite` follows `refuseTransformWrite`, before validation, loading or install
  prompts. Refusal warns and writes nothing.
- Before awaiting consent capture context, settings write scope, target ids, owner tokens, read baselines and hook
  `chatPage` match. Route checks through `permission` for the
  [chat role](plugin-chat-instances.md#what-a-chat-instance-sees).
- During transform continuations refuse writes to character, chat, settings and asset data without throwing. **Plugin
  storage and the plugin's own arguments stay writable.** `hasReadOnlyContext` checks every active context of the
  instance before any await. An overlapping job callback inherits the refusal even when it supplies the innermost
  target. See [results and exclusions](../plugin-api/hooks.md#read-only-transform-continuations) and
  [rendering limits](cbs-rendering/transforms.md#limitations).
- Capture `targetContext` synchronously after any transform-write refusal. It adds a chat instance's fixed target to
  `currentContext`'s live hook lookup.
- `changeColorScheme` preserves the active scheme and stored name on unknown input.
- `SafeElement` listeners use element propagation. `SafeDocument` uses `document`. Removal by id and `loadV3Plugins`
  teardown use the saved target, type and options. See `SafeElement.addEventListener` for shared ids and `once`.
  `SafeMutationObserver` registers cleanup on observation and drops it on disconnect.
- Call a guest callback whose result the host ignores (DOM and plugin-channel listeners) through `callGuestCallback`. It
  logs a rejection that would otherwise open the app's error dialog.
- While `terminalNoticeShown` is latched, filter plugin key events during capture and bubble through the acknowledgement
  key release. The notice itself stops only bubbling. Plugins get key events after a short delay, so delivery checks the
  notice again. Waiting events (`pendingKeyDeliveries`) are cancelled when their listener is removed and when
  `loadV3Plugins` unloads the plugins.
- `sendChat` captures `targetContext()` or selection and owner before consent, pins through load and dispatch, rejects
  archived, deleted or replaced targets and returns a boolean on resolution.
- Check `isChatBusy` and `channelCallbacksRunning` before and after loading, before append. Either rejects with "A chat
  is already in progress". A nested send needs the callback's tab lane, still held after cancellation while the hook
  runs. Without a callback, idle B can send while A sends, subject to shared flush (`GenerationBlockedError`), binding
  and server refusals.
- `sendChat` rejects `pluginmodel:::` ids. `runLLMModel` requires `allowPlugins: true` for Plugin format.
- Files of a prompt go to a provider as data only. An address (`shared/openai.ts` `isFileAddress`) would be loaded by
  the provider, so `runLLMModel` rejects it and the server's `requestChatDataMain` leaves it out of every request.
- Before append, `sendChat` alerts and returns false on orphaned lore overrides, an incomplete binding
  (`checkServerJobBinding`) or `localSendRefusal`.

## Recipes

- Mark visible-text credential inputs `<TextInput secret>` or `alertInput(msg, undefined, undefined, { secret: true })`
  for `isSecretKeyEvent`. Password fields already qualify.
- Define host wrapper methods on the class or instance. `getInstanceMethod` in `factory.ts` rejects names inherited from
  `Object.prototype` or `Function.prototype`.
- To add a v3 API function, implement it in `v3.svelte.ts:makeRisuaiAPIV3`. Use flat methods plus `_getAliases` for
  nested objects and `_getPropertiesForInitialization` for constants. Follow the
  [chat instance rules](plugin-chat-instances.md#invariants), update `risuai.d.ts:RisuaiPluginAPI` and the
  [author guide](../plugin-api/README.md#contents), then verify callbacks and errors with a real plugin.
- Change [completion waits](#activity-by-plugin) in `shared/plugins.ts`, `PluginSettings.svelte` and `pluginQuiet.ts`.
- Add metadata in `importPlugin`, `RisuPlugin` (`shared/plugins.ts`), `PluginSettings.svelte`, `risuai.d.ts` comments
  and [Metadata Comments](../plugin-api/getting-started.md#metadata-comments).

## Tests

- `pnpm --silent test:agent src/ts/plugins shared/plugins.test.ts src/ts/storage/tests/collectionStore.test.ts src/ts/network/generationJobsPluginWork.test.ts`
- `pnpm --silent test:agent src/lib/Setting/Pages/PluginSettings.{permissions,radio,uninstall,devicePlugins,safeBoot}.test.ts src/lib/Setting/Pages/pluginCatalog.test.ts`
- See [plugin storage](plugin-storage.md#tests) and [MCP](mcp.md#tests). No `slow` tests.
- `e2e/transformGolden.spec.ts` covers edit hooks, `e2e/settingsPages.spec.ts` the page and `e2e/pluginSandbox.spec.ts`
  isolation, detached reads and panel consent (happy-dom drops SVG `style`).
- Most `apiV3/` tests drive the API through a `SandboxHost` stub (`vi.mock` of `./factory`). `v3.declarations.test.ts`
  checks `risuai.d.ts` against guest methods, aliases and remote wrappers.
- `guestBridge.test.ts` evaluates srcdoc over fake windows with stub logs and can connect both real RPC peers.
- `src/ts/plugins/apiV3/tests/guestDocument.ts` is the fake iframe document of the `guestBridge`, `sandboxActivity` and
  `databaseAccessRecorder` tests. An appended script runs there as in a browser under the CSP: only with the srcdoc's
  nonce, synchronously, and with its errors kept from the caller.
- `sandboxActivity.test.ts` simulates guest messages to a real `SandboxHost`.
- `databaseAccessRecorder.test.ts` runs the developer `getDatabase` recorder in the srcdoc guest with fake timers.
- `plugins.test.ts` covers imports and updates. `pluginDeferredReload.test.ts` and `pluginSafeBoot.test.ts` control
  loader, idle state and safe boot. The former also checks withheld notices through replacement and sibling startup.
- `devicePlugins.test.ts` mocks `plugins.svelte` and dispatches `storage` events. Callers use `createPluginLoaderMock`
  in `src/ts/plugins/tests/pluginsMock.ts`. `Suggestion.svelte.test.ts` covers the refusal line.
- `pluginWorkIdle.test.ts` controls sandbox idleness with a real job channel, including `pluginBusy` and
  `onPluginActivity`.
- `pluginQuiet.test.ts` times `waitForPluginsQuiet` with fake timers. `shared/plugins.test.ts` checks
  `pluginCompletionQuietMs`.
- `permissionStore.test.ts` uses `FakeResourceServer`. `pluginFetchSecurity.test.ts` covers host consent, restricted
  networks, silent denial, `pluginFetch` and the servers in saved styles. `hostApiRouting.test.ts` checks `getArg` and
  `setArg` isolation.
- [Browser probes](playwright-harness.md#check-and-measurement-scripts) outside the gate include
  `util/playwright/checkJobProtocol.mjs` (v3 provider) and `checkJobHandoff.mjs` (two tabs, newly hidden worker).
- Not tested end to end are the `hotReloadPluginFiles` picker and polling loop, and hooks waiting on timers after
  prolonged background throttling.

## Known Hazards

### Limitations

- Each [device list](#off-on-this-device) write replaces the whole list. Concurrent same-origin edits are
  last-write-wins. See `devicePlugins.ts:writeList`.
- Timers alone can read as quiet. An opted-in plugin's work in another chat can delay Web Push until quiet or timeout.
  See [archive](../archived-plan/README.md) at `41d8239df`.
- [Deferred reload](#deferred-reload) waits indefinitely for a stuck startup, unanswered hook or guest callback, flowing
  stream or unreleased job, until page reload or local `loadPlugins`. Unread host streams expire
  (`UNREAD_PLUGIN_STREAM_TIMEOUT_MS`). Jobs started during unload see the hooks registered at that instant. See RisuNest
  Small Wins D4 in the archive.
- A cancelled hook that never settles blocks `sendChat` (`channelCallbacksRunning`). After `CANCELLED_CALLBACK_DRAIN_MS`
  (60 s), later jobs' root callbacks are also refused here until reload to avoid overlapping writes. See Per-Chat Send
  D8 in the archive.
- Timers and UI callbacks can inherit an in-flight hook's `PluginCallContext`. Exact attribution needs an RPC
  correlation id. See [pluginContext.ts](../../src/ts/plugins/apiV3/pluginContext.ts).
- Aux calls (`runLLMModel`, `imggen` prompt requests) with `channelCall` end with the parent callback. The send guard
  accepts its job ids only during an uncancelled callback and checks stale context against the binding. Body
  interceptors receive no context, provider context ends at stream return and tab `internal:aiaccess` captures no
  `channelCall`. See Per-Chat Send D8 in the archive.
- Panel paint containment clips dropdowns and other overflow. `className` and id stay on the inner wrapper in
  `DefaultChatScreen.svelte`. Owner decision, 2026-11-15.
- `mainDom` consent allows whole-document reads and changes through `getRootDocument`. Plugin key listeners filter
  password and `data-plugin-secret` fields. `nativeFetch` allows custom headers for providers' own API keys. Owner
  decision, 2026-11-10, known-issues review.
- The permissions leave ways out open. A plugin can start a download from a web address, or send its own frame to one:
  the host ends that plugin, but the request has left. In Chrome `<link rel="prerender">` sends a request that no policy
  covers. Nor are name lookups and WebRTC covered. An allowed server receives whatever the plugin sends. A plugin with
  `replacer` writes the provider's request (`registerBodyIntercepter`), which can name an address for it to load.
  `language.pluginPermissionLimits` tells the person.
- A plugin with `dbWrite` can fill text into addresses of servers that Custom CSS or Chat HTML name already, and of the
  font servers that are [free there](plugin-data-access.md#writes).
- `nativeFetch` uses `fetchNative` (userscript when available, else direct fetch) with client URL checks and per-host
  grants. Server DNS and redirect checks apply on `/proxy2` for `risuFetch`. Owner decision, 2026-12-11.
- A document inside a plugin's frame, such as a preview in an `srcdoc` iframe, inherits the frame's policies. The
  browser reports what they block to that document alone, so nobody is asked for the server.

### Gotchas

- `PluginSettings.svelte` resolves every row write by name and `recordValueIdentity`. An outside row replacement drops
  an argument popup's or instance-key list's write-back and keeps the text as a preserved editor draft, even when names
  and text match.
- `SafeMutationObserver` wraps a non-element mutation target's parent element in `SafeElement`; parentless records are
  omitted without dropping the other records in the batch.
- `addProvider` accepts the legacy `tokenizerFunc` option. The guest bridge omits it before `postMessage` because nested
  functions cannot be cloned. For the `custom` fallback see [tokenizer limitations](tokenizers.md#limitations).
