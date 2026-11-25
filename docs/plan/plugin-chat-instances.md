# Plugin Chat Instances Plan

Status: third draft, 2026-11-25. Audited at `1c33c9211` and revised twice
([report](../reports/audits/plan-runner/plugin-chat-instances-2026-11-25.md)). No P1 or P2 is open. By the owner's
decisions, and without a further audit turn, A22 (a job whose create answer was lost and replayed got no binding), A23
(readiness compared hook kinds, not counts) and two Limitation wordings are corrected as the auditor wrote them, and
one rule the audit did not read was added: chat instances start only for a plugin with a non-empty key list (D1, D8).
Narrowed by the audit: only jobs the tab creates are bound (A4, A18), the manifest stays built from main entries (A5),
`clear` and discard events stay as today (A7), host notices can still show (A3). Limitations added: the cold start
(A1), one readiness mismatch turns chat instances off until a reload (A20), a hook kind only a chat instance registers
(A21), a grant due for reconfirmation, a wrong key listed for a guard, a tab that prefers a worker. Holds the owner's
answers of the same day (Owner decisions). Landed: 1 (`5fbb52ad1`), 2 (`a6bb1418c`), 3 (`6ab0a78cb`), 4 (`7718747b6`), 5 (`1e7e9dc60`), 6 (`fbb5bf473`).

Sources: the [plugin sandbox](../structure/plugin-sandbox.md), [network jobs](../structure/network-jobs.md),
[server generation](../structure/server-generation.md) and [headless host](../structure/build-test-platforms.md#headless-host)
guides and the source, read at `f76bcaab2`; a nine-question read-only fan-out over the same commit (hook registries,
instance lifecycle, call context, plugin storage, UI methods, job callbacks, host sends, tests, the Asset Maid bundle);
the bundle `save/Asset Maid 0.9.91.orig.js` (not tracked), read by byte offset and started once under Node during the
investigation. Identifiers are the anchors; re-verify each cited location before editing (STRUCTURE.md protocol step
5).

## Goal

A plugin that assumes "one page, one instance, one visible chat" works for every chat a tab generates, whatever chat
the tab shows and whichever device loaded the plugin last.

- An opted-in plugin gets one extra sandboxed instance per generating chat, a **chat instance**, beside its **main
  instance**. For a job the tab created, that plugin's hooks run in the chat's instance and not in its main instance
  too; the main instance serves only a hook kind the chat instance did not register, and a job that got no chat
  instance.
- A chat instance always answers "current character" and "current chat" with its own chat, has no root document and no
  UI, and opens no permission prompt, alert or installation dialog.
- Storage keys the user names for a plugin are private to each loaded instance, so a guard key written at startup
  silences no other instance, tab or device.
- With both options off, nothing changes for any plugin.

Not goals: running plugin code outside a browser (the Node runtime, option B of the investigation); removing the
headless host's Chrome; changing the plugin; serving a job the tab took over or resumed from a chat instance, or
moving per-job plugin state between tabs; the plugin's own handling of repeated requests in one job.

"Worker" keeps the meaning the guides give it (the owner tab that answers a job's callbacks). This plan's new thing is
always "chat instance".

## Current State

Evidence labels: **read** (source read and the cited identifier confirmed), **traced** (source reading by a fan-out
worker or the audit, its citations spot-checked), **bundle** (the minified plugin read by byte offset; nothing here is
host source), **ran** (executed during the investigation).

- **One instance per plugin name** (read). `v3PluginInstances` holds `{ name, script, host }`; `executePluginV3` skips
  a name that is already running, and `getV3PluginInstance`, `unloadV3Plugin` and `pluginUnloadCallbacks` select by
  name (`src/ts/plugins/apiV3/v3.svelte.ts`). `pluginBusy(name)` looks at the first host of that name;
  `pluginsStarted` awaits every listed host's startup. Each `makeRisuaiAPIV3` call already has a private
  `contextOwner` and its own `hookWrappers`.
- **Startup is the top-level script** (read). `host.startup` settles when the guest's top-level script returns
  (`SCRIPT_SETTLED`, `factory.ts`); hooks a plugin registers from a detached initializer come later.
- **Hook registries carry no owner** (traced). `pluginHooks` is seven `Set`s of wrapped callbacks plus two provider
  `Map`s keyed by provider name (`src/ts/plugins/pluginHooks.ts`). The body interceptors are an array in
  `bodyIntercepterStore`, plugin MCP clients a `Map` by identifier, TTS processors two arrays (`ttsHooks.ts`). The
  sites that walk the seven sets: the job channel's `runHook` and `runChatOutputListeners`, also used by
  `replaySkippedListeners` (`src/ts/network/jobChannel.ts`); the tab request loops in
  `src/ts/process/request/request.ts`; the render transform handlers (`src/ts/parser/transformClient.ts`). The output
  walk iterates the live `Set` (a listener added or removed during it is seen), the job and request loops test `.size`
  first, and the transform path versions its snapshot by ordered callback identity. `registeredHooks` lists hook kinds
  for a job's manifest, tab-wide; the server checks a callback name against that frozen list (`hasHook`).
- **Removal by id** (read). `unregisterUIPart(id)` removes that id from the four menu stores and the panel store
  whoever registered it; `unregisterMCP` and `unregisterBodyIntercepter` also remove by identifier.
- **"Current" follows the hook, then the tab** (traced). Inside a hook, `currentContext(contextOwner)` answers with
  the hook's chat. Once the hook's returned promise settles and no other hook of that instance is in flight, a timer
  or continuation has no context and `getCurrentCharacterIndex`, `getCurrentChatIndex`, `getCharacter` and the others
  answer from the tab's selection (`pluginContext.ts`, `withContext` in `v3.svelte.ts`). `contextMember` recomputes
  indexes from ids and checks the chat's lifetime token on every call; `capturePluginContext` needs no loaded chat.
- **Permissions** (traced). One path (`getPluginPermission`, `decidePluginPermission`) checks the page's answers,
  keyed by plugin name and permission, then a shared pending check, then the grant saved by script hash; a
  non-standing grant is reconfirmed after three days. Unloading a plugin clears its answers and invalidates a pending
  check. `handlePluginInstallViaPlugin` (`installPlugin`, and plugin entries in `setDatabase`) opens its own
  confirmation and returns only the entries the user confirmed. The iframe's sandbox includes `allow-modals`.
- **Storage and options** (traced). `risuai.pluginStorage` is per plugin name, one synced resource shared by every tab
  and device; the guest's storage object is built per sandbox over seven host methods (`_getPluginStorage`,
  `_setPluginStorage`, `_removePluginStorage`, `_clearPluginStorage`, `_keyPluginStorage`, `_keysPluginStorage`,
  `_lengthPluginStorage`). `RisuPlugin` (`shared/plugins.ts`) holds `enabled`, `completionWait` and
  `completionQuietSeconds`; on a replacement `upsertPlugin` (`src/ts/storage/collectionStore.svelte.ts`) strips the
  incoming values of those two and restores the predecessor's. The server keeps unknown fields of a plugin record.
  The plugin load signature (`loadSignature`, `plugins.svelte.ts`) is name, script and `allowedIPC`: only a change
  there reloads a running plugin.
- **Jobs** (traced). A send's preflight (`prepareServerJob`, `src/ts/process/serverCommands.ts`) flushes, captures the
  chat revision, then `createGenerationJob` freezes the request, manifest included, inside a 10-second bounded
  attempt. Every callback event carries the job's `targets`, whose chat never changes. `replacerbeforeRequest` can run
  more than once per job (a retried attempt, an in-job summary request). A takeover awaits plugin startup before
  claiming a 10-second ticket (`src/ts/network/handoff.ts`); a reloaded tab follows its saved job ids. Per-job memory
  on the old owner is not transferred. A terminal can release the job before the late replay of skipped listeners.
- **Host sends** (traced). A host tab accepts sends for different chats at the same time (`receiveHostCommand`,
  `src/ts/network/remoteHost.ts`); each selects its chat and none restores the selection, so the last one wins; each
  then runs the ordinary local send. Activity and the completion wait's targets are plugin names; `pluginWorkIdle` is
  tab-wide and gates the deferred reload; `SandboxHost.isIdle` is a point-in-time test of RPC calls, pending callbacks
  and bridged streams, not of a guest waiting on its own timer.
- **Where a job is created** (read). `runPinnedServerJob` is the only caller of `createGenerationJob`
  (`serverCommands.ts`); it calls `prepareServerJob` first. The device that relays a send to a host also runs
  `prepareServerJob` (`src/ts/network/remoteSend.ts`) and creates no job. A page follows a job in one lifecycle per job
  id: a replaced socket reattaches inside it, and its `finally` runs after the late replay.
- **Registration helpers** (read). Six module functions in `v3.svelte.ts` add to and delete from `pluginHooks`
  (`addRisuScriptHandler`, `addRisuReplacer`, `addRisuChatListener` and their removals); every API instance calls them.
- **Local option edits** (read). Settings assigns `settings.plugins[i]` directly; only the remote-record listener
  compares the load signature. `reloadPluginsWhenIdle` exists (`plugins.svelte.ts`).
- **Asset Maid 0.9.91** (bundle; ran where marked).
  - The guard: `Fxt` writes a random token to `asset_maid:v1:active-instance` in the shared `pluginStorage` once at
    startup and never again; the `beforeRequest` replacer and the response finalizer return without acting when the
    stored token is another instance's. A client that loads later silences a headless host until the host reloads.
  - The location gate: generation starts only when the reply's character and chat indexes equal `getCurrentLocation`.
  - The chat listener returns before generation ends: its target ends with an un-awaited `nr(...).catch(...)`, so the
    image requests, `saveAsset` and the final `setChatToIndex` run after the hook has settled, where "current" is the
    tab's selection. Two generating chats on one tab therefore cannot both pass the gate.
  - Generation needs the request its `beforeRequest` replacer captured for that chat, in the same instance.
  - The bundle ends with a detached `aSt()`: its hooks are registered after the top-level script has returned.
  - It registers its setting and buttons under fixed ids and unregisters those ids when it unloads.
  - Startup hard-requires `registerSetting`, `onUnload`, `log`, `pluginStorage` and `getLocalPluginStorage`;
    `getRootDocument` returning `null` only disables its screen work.
  - It calls no `onStorageDiscarded`, `installPlugin`, `setDatabase`, `sendChat` or `alertConfirm` and registers no
    provider, MCP client or interceptor; its storage facade uses `getItem`, `setItem`, `removeItem` and `keys`; the
    guard reads an absent key as active.
  - Ran: under Node with no DOM, and with `getRootDocument` answering `null`, the bundle registered all three hooks,
    then stopped at `document is not defined`. An iframe has a document, so a chat instance is expected to start
    fully; that is not yet run in a browser.

## Decisions

### Instances

- **D1. Opt-in per plugin.** `RisuPlugin` gains `chatInstances?: boolean` and `instanceLocalKeys?: string[]`, both
  written by settings only; a replacement strips incoming values and restores the predecessor's, as for
  `completionWait`. Both are part of the load signature, so a change made here or on another device reloads the plugin
  at its next idle moment, as a script change does. Settings → Plugins shows a toggle and a one-key-per-line text
  field for each API 3.0 plugin. Only the user's list takes effect. `shared/plugins.ts` also exports
  `KNOWN_INSTANCE_LOCAL_KEYS`, a table from plugin name to keys known to be instance guards, with one row:
  `Asset Maid` → `asset_maid:v1:active-instance`. Under the field, settings offers each known key of that plugin that
  is not in its list yet as a suggestion, added to the list by one press. The controls call `reloadPluginsWhenIdle`
  after a change (the toggle at once, the key field when it loses focus, a suggestion when pressed). Chat instances
  take effect only while the list holds at least one key: a plugin with the toggle on and an empty list keeps the main
  instance for every job, as today, and the toggle shows a line saying so. The field's help says that a plugin with a
  startup guard needs that key listed, and that a plugin without one can list any key it does not use.
- **D2. Identity.** Chat instances live in their own table, keyed by plugin name and chat. `v3PluginInstances` keeps
  main instances only, so lookups by name, `pluginsStarted` and safe boot's capture are unchanged. A chat instance's
  record holds its chat reference, the chat's lifetime token, its `contextOwner`, its host, its own hook sets (D3) and
  its own unload callbacks. It belongs to the main instance that was loaded when it started.
- **D3. Hook sets and the bound walk.** `pluginHooks` keeps main entries only; every existing reader is unchanged.
  `makeRisuaiAPIV3` takes the registry its six helpers write to: `pluginHooks` for a main instance, a private object
  of the same seven sets for a chat instance. `withContext` records each wrapped callback's `contextOwner` in a
  `WeakMap`; an entry with no record is walked as today. `pluginHooks.ts` exports one walk, `jobHooks(kind, jobId)`:
  the live walk of `pluginHooks[kind]`, where the first entry of a main instance that the job binds to a chat instance
  (D8) yields that instance's entries instead and the main instance's other entries of the kind are skipped. When the
  chat instance has no entry of the kind, or is disposed, the main entries run. A job with no binding walks the set
  as today; emptiness is tested on `pluginHooks[kind]`.
- **D4. A chat instance registers hooks only**: replacers, script handlers and chat listeners. Its `addProvider`,
  `registerMCP`, `registerBodyIntercepter`, `addTTSPreprocessor`, `addTTSPostprocessor`, plugin channel listeners,
  `registerSetting`, `registerButton` and `setChatPanel` register nothing and keep their return shapes (the supplied
  or generated id). The matching removals (`unregisterUIPart`, `unregisterMCP`, `unregisterBodyIntercepter`) remove
  nothing either, so a chat instance's cleanup cannot take away what the main instance registered. Those registries
  therefore hold main entries only, for every reader. An interceptor registration keeps answering `null` when its
  permission is denied.

### What a chat instance sees

- **D5. Fixed target.** A chat instance keeps its chat reference and the chat's lifetime token from its creation. At a
  host method's entry the live hook stack answers first, as today. With no hook in flight, the method checks that the
  chat is still a member under that lifetime and uses the chat's current binding for this call, with no
  `channelCall`. A chat that is gone or replaced refuses the call as a hook's missing target does, and the instance is
  disposed (D10). Methods that take explicit indexes keep addressing those indexes.
- **D6. No UI, no prompt.**
  - `getRootDocument` returns `null` before any permission lookup. `showContainer` and `hideContainer` do nothing; the
    iframe stays hidden and its sandbox omits `allow-modals`, so the guest's native dialogs do not open.
  - `alert` and `alertError` go to the console with the plugin's name; `alertConfirm` answers `false`.
  - A permission check answers from the page's existing answer, else from the saved grant, else `false`. It never
    opens or joins a prompt and writes nothing to the shared answers. A grant that is due for its periodic
    reconfirmation still counts and is not renewed.
  - `installPlugin`, and plugin entries inside `setDatabase`, are handled as if the user declined each installation,
    with no dialog (the chat profile passes its own declining handler); the setter's other keys apply as they do
    after a decline.
- **D7. Instance-local keys.** For a key listed in `instanceLocalKeys`, every loaded instance of that plugin, main
  instances included, reads and writes a value held in that instance's memory: it starts absent, `setItem` never
  reaches the synced resource, and the shared value of the same key is not visible. `keys`, `key(i)` and `length` list
  the shared visible keys without the listed ones, then the instance's local keys in insertion order. `clear` empties
  the local values and then clears the plugin's storage as today (the stored value of a listed key goes with it, as
  today). The plugin data page and uninstall keep working on stored data. The list applies with or without
  `chatInstances`.

### Lifetime and routing

- **D8. Creation and binding.** `runPinnedServerJob`, before it calls `prepareServerJob`, ensures a chat instance for
  the job's chat of each enabled plugin with `chatInstances` on, a non-empty key list (D1) and a loaded main instance.
  A relaying device never reaches this. Missing instances start at the same time; the wait is at most 15 s in total
  and ends on the send's Stop, which is not a failure. An instance is **ready** when its startup answered `ready` and,
  for every hook kind its main instance has entries of at that moment, it has registered the same number of entries;
  this is checked at every ensure. An instance that fails or is not ready in time is disposed, and its main instance
  gets no chat instance again. When the create answers with a new job, the tab records the job's **binding** under its
  id: each main instance to its ready, still alive chat instance. The same holds when the first answer of that create
  exchange was lost and its automatic retry finds the owned, running job it started. A replay of an earlier job, a
  foreign job and a cancelled one are not bound. A send that ends before a job exists records nothing. The binding is
  dropped in the `finally` of the page's follow of the job, after any late replay; a replaced socket keeps it. A job
  with no binding on this page is served by main instances, as today. The manifest is built from main entries, as
  today.
- **D9. Routing.** `runHook`'s replacer and script-handler cases and `runChatOutputListeners` walk
  `jobHooks(kind, jobId)`; `replaySkippedListeners` gets the job id from the follow that calls it. Everything else
  reads `pluginHooks`.
- **D10. Reuse and disposal.** One chat instance serves every job of its chat. Its record is stored before any await
  with its start as a promise, so another job of the chat shares a start in flight and a starting instance counts
  toward the cap; that promise is not one `pluginsStarted` awaits. An instance named in a recorded binding is not
  disposed by the idle timer or the cap. An instance is disposed with its main instance (`unloadV3Plugin` disposes
  them first); when its chat or character is removed, or a call finds the chat replaced (D5); or after 5 continuous
  minutes with no binding and `isIdle` true, checked again when the timer fires. At most 4 chat instances per plugin
  are alive; a fifth chat first disposes the unbound, idle instance used longest ago, and is served by the main
  instance if there is none. Disposal runs that instance's unload callbacks, drops its hook sets, fences its later
  registrations and terminates its sandbox; a failed start is cleaned up the same way; an ensure re-checks that its
  instance is alive after waiting. Disposal leaves the plugin's permission answers and the main instance as they are.
- **D11. Activity.** A chat instance reports activity under its plugin's name; `pluginBusy(name)` is true while any
  instance of that name is busy, and `pluginWorkIdle` counts every instance. The deferred reload therefore waits for
  chat instances; a reload disposes them with their main instances and does not restart them (the next send does).
  Safe boot with plugins off starts none, since no main instance is loaded.

### Limitations

- A chat instance's in-memory state does not follow a job to another owner or across a reload, and a job the tab did
  not create is served by main instances. A plugin that needs request state captured on the previous owner (Asset
  Maid) can produce nothing for such a job, as today.
- A plugin whose main instance holds a hook, or a number of hooks of one kind, that a fresh instance does not register
  by itself (for example only after a user action) never becomes ready: its sends, for every chat, keep using the main
  instance, after one 15 s wait per load of the plugin.
- A guest waiting on its own timer with no host call in flight reads as idle. After 5 idle minutes with no binding its
  instance is disposed even if a timer is pending; the cap can dispose it sooner.
- A chat instance uses a grant that is due for reconfirmation until the main instance reconfirms or loses it.
- Host code a chat instance calls can still show its own notices, for example a `sendChat` refused for orphaned lore
  overrides.
- Full character copies from `getDatabase` and `getCharacterFromIndex` report each character's tab-selected chat in
  `chatPage`, whatever the hook's or the instance's chat.
- A completion wait can be delayed by the same plugin's chat instance working for another chat (the existing
  Limitation, now also across instances).
- A plugin that registers a provider, an MCP client, a body interceptor or a TTS processor only from a hook does not
  get it registered from a chat instance.
- Each chat instance costs a full copy of the plugin in memory until it is disposed.
- A hook kind that no main instance has registered when a job's manifest is captured cannot be added to that job
  later, as today; for a plugin with a detached initializer that is a send in the first seconds after a page load. A
  later send recovers.
- A hook kind only a chat instance registers is never called.
- A listed key can still be named in an `onStorageDiscarded` event for a write made before the list applied.
- With a key list that does not hold a plugin's real startup guard key (a mistyped key, or a placeholder for a plugin
  that has a guard), each new chat instance takes the guard from the main instance and from its siblings. An empty
  list cannot do this (D1); the suggestion avoids the typing.
- A tab set to prefer a worker for new jobs still starts chat instances for the jobs it creates. They serve the job's
  callbacks until another tab becomes its owner, and its late replay when the server picks the creator; while the
  other tab is the owner, that tab's main instances serve.

### Owner decisions (2026-11-25)

- Instance-local keys apply to main instances too (D7), so the order problem is solved for a plugin with only the key
  list set.
- The numbers stand: 15 s startup wait, 5 minutes idle, 4 chat instances per plugin (D8, D10).
- A key is entered by the user and nothing is applied by default; known keys are offered as suggestions (D1).
- A job no chat instance can serve (startup failure, the cap) falls back to the main instance (D8, D10).
- The audit's A22, A23 and two Limitation wordings are corrected as the auditor wrote them, with no further audit
  turn.
- Chat instances start only for a plugin whose key list is not empty; otherwise the main instance serves, as today
  (D1, D8).

## Rules For Every Slice

- Read `STRUCTURE.md`, then the guide of each file the slice touches (`pnpm docs:owner <path>`), with
  `pnpm docs:read`.
- With `chatInstances` off and `instanceLocalKeys` empty, behavior is unchanged: existing plugin and job-channel tests
  pass without edits to their expectations, including the ones that put a plain function straight into a hook set.
- Tests use fake timers and held promises; none waits in real time (V3). A new test is shown failing with its guarded
  line broken (V6). After adding a test file, run `pnpm check:tests` (V8).
- Never log RPC payloads or answers (`factory.ts` module header).
- Each slice runs its focused tests (`pnpm --silent test:agent src/ts/plugins src/ts/network/jobChannel.test.ts` plus
  the files its section names), `pnpm --silent check:changed`, and `pnpm --silent format:check`.
- User-visible strings go in `src/lang/en.ts` and `src/lang/ko.ts` (U2).

## Slices

Order: 1, 2, 3, 4, 5, 6, one after the other (1 to 4 all edit `v3.svelte.ts`).

### 1. Instance records and the bound walk (_hard_)

- `src/ts/plugins/apiV3/v3.svelte.ts` (the registry parameter of the six helpers, owner recording in `withContext`,
  per-instance unload callbacks), `src/ts/plugins/pluginHooks.ts` (the binding map and `jobHooks`),
  `src/ts/network/jobChannel.ts` (the replacer, script-handler and chat-listener walks, the late replay's walk): D2,
  D3. No binding exists yet, so every walk equals today's set.
- Tests: a new `src/ts/plugins/pluginHooks.test.ts` (substitution at the first main entry; that instance's other
  entries skipped; the main entries stay for a kind the chat sets lack and after disposal; an entry added or removed
  during a walk; another chat instance's entries absent; with no binding the walk is the set),
  `src/ts/network/jobChannel.test.ts` (the existing live-walk and order cases pass unchanged),
  `src/ts/plugins/pluginLifecycle.test.ts` (running one instance's unload callbacks leaves another's registered).

### 2. The chat instance profile (_hard_)

Depends on 1.

- `src/ts/plugins/apiV3/v3.svelte.ts` (`makeRisuaiAPIV3` and `executePluginV3` take a role and a chat reference; the
  chat instance table; starting and disposing one chat instance; the permission path's silent mode; the registration
  and removal no-ops; the declining install handler), `src/ts/plugins/apiV3/pluginContext.ts` (the fixed target),
  `src/ts/plugins/apiV3/factory.ts` (the sandbox without `allow-modals`): D4, D5, D6.
- Tests: `src/ts/plugins/apiV3/pluginContext.test.ts` (after its hook settled, and from a timer, a chat instance still
  answers with its chat while the tab shows another; two chat instances with overlapping hooks each answer their own;
  a deleted chat and a chat replaced under the same ids both refuse; a rebound preset is used on the next call),
  `src/ts/plugins/apiV3/permissions.test.ts` (`getRootDocument` is `null` with `mainDom` granted and no prompt opens;
  an ungranted permission answers `false`, writes no answer and leaves a pending main prompt alone; a page answer of
  `false` wins over a saved grant; a grant due for reconfirmation counts; `installPlugin` and a `setDatabase` with a
  plugin entry open no dialog and the setter's other keys apply), `src/ts/plugins/pluginLifecycle.test.ts` (a chat
  instance that registers and then unregisters a setting, a button, a panel, an MCP client, an interceptor and TTS
  processors under the main instance's ids leaves the main instance's working; disposing it runs only its callbacks
  and keeps the plugin's permission answers), `src/ts/plugins/apiV3/sandboxStartup.test.ts` (the chat role's sandbox
  attributes).
- Gate: with a browser probe that is not committed, start the unpatched bundle from the main checkout's `save/` once
  as a chat instance; it must register the three hook kinds its main instance has. If it does not, or the session
  cannot reach the bundle, stop and report before slice 3 (V5).

### 3. Options and instance-local keys (_small_)

Depends on 2.

- `shared/plugins.ts`, `src/ts/storage/collectionStore.svelte.ts` (`upsertPlugin`), `src/ts/plugins/plugins.svelte.ts`
  (`loadSignature`), `src/lib/Setting/Pages/PluginSettings.svelte`, `src/lang/en.ts`, `src/lang/ko.ts`,
  `src/ts/plugins/apiV3/v3.svelte.ts` (the seven storage methods): D1, D7.
- Tests: `shared/plugins.test.ts`, `src/ts/storage/tests/collectionStore.test.ts` (both fields survive an update; an
  incoming value is stripped), `src/ts/plugins/pluginDeferredReload.test.ts` (a change of either option reloads the
  plugin at idle), `src/ts/plugins/apiV3/pluginStorage.test.ts` (a listed key written by one instance is absent in
  another and in the synced resource; the order of `keys`, `key(i)` and `length`; `removeItem` and `clear`; an
  unlisted key is shared as before; a known key that is not in the list is shared as before), a new
  `src/lib/Setting/Pages/PluginSettings.instances.test.ts`, beside the page's other tests (a plugin named `Asset Maid`
  shows the suggestion, pressing it adds the key and removes the suggestion; another plugin shows none; the toggle on
  with an empty list shows its line; a change of either control requests an idle reload).

### 4. Lifecycle and job routing (_hard_)

Depends on 2 and 3.

- `src/ts/process/serverCommands.ts` (`runPinnedServerJob`: the ensure before `prepareServerJob`, the binding recorded
  when the create answers with a new job and dropped in the follow's `finally`, the job id passed to
  `replaySkippedListeners`), `src/ts/network/jobChannel.ts` (the job id in the walks),
  `src/ts/plugins/apiV3/v3.svelte.ts` (the ensure, readiness, the idle timer, the cap, disposal in `unloadV3Plugin`,
  `pluginBusy`, `pluginWorkIdle`): D8 to D11.
- Tests: a new `src/ts/plugins/apiV3/chatInstances.test.ts` (an instance whose top-level script settled before it
  registered its hooks is not ready until they exist; one not ready after 15 s of fake time is disposed, the main
  instance serves, and the next send does not wait again; two main entries of one kind and one in the chat instance is
  not ready; a plugin with the toggle on and an empty key list starts none; a Stop during the wait is not a failure;
  two sends of one chat share one start; a fifth chat disposes the unbound idle instance used longest ago and no bound
  one; idle disposal after 5 minutes, not while bound; a removed chat disposes its instance; a failed start leaves
  nothing registered), `src/ts/process/serverCommands.test.ts` (the ensure precedes the flush; Stop ends the wait; a
  send stopped or refused before creation records no binding; a create whose first answer was lost and whose retry
  answers an owned running replay records it, while a replay of an earlier job, a foreign job and a cancelled one do
  not; the binding survives a reattach and is dropped after the late replay; a job taken over or resumed has none),
  `src/ts/network/remoteSend.test.ts` (a relayed send starts no chat instance), `src/ts/network/jobChannel.test.ts`
  (two bound jobs for two chats: each `replacerbeforeRequest`, `editoutput` and `chatOutput` reaches only its chat's
  instance, and the main instance's hooks do not run for them; a job with no binding uses the main instance; the late
  replay uses the binding while the instance lives), `src/ts/plugins/pluginDeferredReload.test.ts` (a bound or busy
  chat instance defers a reload; the reload disposes it; an ensure during a reload starts nothing),
  `src/ts/plugins/apiV3/pluginWorkIdle.test.ts` (`pluginBusy` is true for a sibling instance's pending call;
  `pluginsStarted` is not delayed by a starting chat instance), `src/ts/plugins/pluginQuiet.test.ts` (a chat
  instance's activity resets its plugin's quiet clock).

### 5. Browser check (_small_)

Depends on 4.

- A new `util/playwright/checkChatInstances.mjs`, on the pattern of `checkJobHandoff.mjs`, with a fixture plugin that
  copies the plugin's assumptions: it starts its initializer without awaiting it, so its hooks are registered after
  the top-level script returned; it registers a setting and a button under fixed ids and unregisters them when it
  unloads; it writes a startup token to a listed key and acts only while the stored token is its own; it acts only
  when the reply's chat equals the current location; its chat listener returns at once and commits a marker with
  `setChatToIndex` later, from a timer, after the reply's lock is released.
- Cases: two chats generating at the same time on one tab each get their own marker; a second tab that loads the
  plugin afterwards does not stop the first tab's next reply; the marker is written while the tab shows a third chat;
  after a chat instance is disposed the plugin's setting and button still work; a native `confirm()` in a chat
  instance opens no dialog.
- Record the time from a chat instance's start to its readiness (not only to `SCRIPT_SETTLED`) and the tab's memory
  with one and with four instances in a report under `docs/reports/measurements/client/`.

### 6. Close-out (_small_)

Depends on 1 to 5.

- Run the whole suite once on the integrated tree (V1), with the type check, `pnpm check:tests` and the format check.
- Guides: [plugin sandbox](../structure/plugin-sandbox.md) (Files, Flows, State, Invariants, Tests, and the
  Limitations above), the job-callback sections of [network jobs](../structure/network-jobs.md) and
  [server generation](../structure/server-generation.md), the headless host's permission paragraph, and the
  [plugin author guide](../../plugins.md) (what a chat instance is and what it cannot do); then `pnpm check:docs`.
- Move the Manual Checks below to [manual checks](../backlog/manual-checks.md).

## Outside this plan

- Running plugins in a Node process; a headless host without Chrome.
- A page-wide signal that tells a plugin which kind of instance it is (`getRuntimeInfo`).
- Binding a job the tab took over or resumed; carrying a chat instance's memory across a handoff or a reload.
- `save/asset-maid-0.9.91-multichat-patch.py`: the checks below use the unpatched bundle.

## Manual Checks

- Asset Maid 0.9.91, unpatched, with `chatInstances` on and `asset_maid:v1:active-instance` added from its suggestion,
  on a headless host: a remote send produces its illustrations, on the first reply of a chat and on a later one; so do
  two sends to two chats at the same time.
- With that host running, open a normal client that loads the plugin, then send through the host again: the host still
  generates.
- The prompt a chat instance's replacer returns contains no illustration markup from earlier replies.
- On the tab that shows the chat, the main instance does not write the illustration blocks a second time.
- After a chat instance was disposed, Asset Maid's settings entry and buttons still open.
- On a tab that sent locally through a chat instance, the plugin's retry control on that reply still generates.
- A chat instance waiting between image requests in a hidden iframe is not slowed by timer throttling on a foreground
  tab and on the headless host.
