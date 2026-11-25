# Plugin Chat Instances Plan

Status: first draft, 2026-11-25, with the owner's answers of the same day (Owner decisions). Not yet audited. Landed:
none.

Sources: the [plugin sandbox](../structure/plugin-sandbox.md), [network jobs](../structure/network-jobs.md),
[server generation](../structure/server-generation.md) and [headless host](../structure/build-test-platforms.md#headless-host)
guides and the source, read at `f76bcaab2`; a nine-question read-only fan-out over the same commit (hook registries,
instance lifecycle, call context, plugin storage, UI methods, job callbacks, host sends, tests, the Asset Maid bundle);
the bundle `save/Asset Maid 0.9.91.orig.js` (not tracked), read by byte offset and started once under Node. Identifiers
are the anchors; re-verify each cited location before editing (STRUCTURE.md protocol step 5).

## Goal

A plugin that assumes "one page, one instance, one visible chat" works for every chat a tab generates, whatever chat
the tab shows and whichever device loaded the plugin last.

- An opted-in plugin gets one extra sandboxed instance per generating chat, a **chat instance**, beside its **main
  instance**. A job's hooks for that plugin run in the chat's instance only.
- A chat instance always answers "current character" and "current chat" with its own chat, has no root document and no
  UI, and never prompts.
- Storage keys the user names for a plugin are private to each loaded instance, so a guard key written at startup
  silences no other instance, tab or device.
- With both options off, nothing changes for any plugin.

Not goals: running plugin code outside a browser (the Node runtime, option B of the investigation); removing the
headless host's Chrome; changing the plugin; moving per-job plugin state between tabs on a handoff or a reload; the
plugin's own handling of repeated requests in one job.

"Worker" keeps the meaning the guides give it (the owner tab that answers a job's callbacks). This plan's new thing is
always "chat instance".

## Current State

Evidence labels: **read** (source read at `f76bcaab2` and the cited identifier confirmed), **traced** (source reading
by a fan-out worker, its citations spot-checked), **bundle** (the minified plugin read by byte offset; nothing here is
host source), **ran** (executed).

- **One instance per plugin name** (read). `v3PluginInstances` holds `{ name, script, host }`; `executePluginV3` skips
  a name that is already running, and `getV3PluginInstance`, `unloadV3Plugin`, `pluginBusy` and
  `pluginUnloadCallbacks` select by name (`src/ts/plugins/apiV3/v3.svelte.ts`). `pluginChannel` is keyed by name plus
  channel. Each `makeRisuaiAPIV3` call already has a private `contextOwner` and its own `hookWrappers`.
- **Hook registries carry no owner** (traced). `pluginHooks` is seven `Set`s of wrapped callbacks plus two provider
  `Map`s keyed by provider name (`src/ts/plugins/pluginHooks.ts`); the body interceptors are an array in
  `bodyIntercepterStore`, plugin MCP clients a `Map` by identifier. A caller holding an entry cannot find the instance
  that registered it. Dispatch sites: the job channel's `runHook` (`replacerbeforeRequest`, `replacerafterRequest`,
  the four `edit*` sets, `bodyIntercepter`, providers, MCP) and `runChatOutputListeners`, also used by
  `replaySkippedListeners` (`src/ts/network/jobChannel.ts`); the tab request loops in
  `src/ts/process/request/request.ts`; the render transform handlers (`src/ts/parser/transformClient.ts`); the fetch
  paths in `src/ts/globalApi.svelte.ts` and `src/ts/network/auxFetch.ts`. `registeredHooks` lists hook kinds for a
  job's manifest, tab-wide.
- **"Current" follows the hook, then the tab** (traced). Inside a hook, `currentContext(contextOwner)` answers with
  the hook's chat. Once the hook's returned promise settles, a timer or continuation has no context and
  `getCurrentCharacterIndex`, `getCurrentChatIndex`, `getCharacter` and the others answer from the tab's selection
  (`pluginContext.ts`, `withContext` in `v3.svelte.ts`). Overlapping hooks of one instance resolve to the innermost
  context (a recorded Limitation). Index answers are recomputed from ids on every call (`contextMember`).
- **Storage** (traced). `risuai.pluginStorage` is per plugin name, one synced resource shared by every tab and device;
  the guest's storage object is built per sandbox. `RisuPlugin` (`shared/plugins.ts`) holds `enabled`,
  `completionWait` and `completionQuietSeconds`; `upsertPlugin` (`src/ts/storage/collectionStore.svelte.ts`) carries
  only those two across an update, so any other new field is lost unless it is carried the same way.
- **UI methods and prompts** (traced). `getRootDocument` asks for `mainDom` and already returns `null` on a denial.
  Grants are stored by script hash plus permission, so a second instance of the same script shares them; an uncached
  check prompts. `registerSetting` and `registerButton` return `{ id }`. The iframe is appended hidden to
  `document.body`; `showContainer` makes it visible.
- **Jobs** (traced). `createGenerationJob` (`src/ts/network/generationJobs.ts`) lists the hooks and posts the job;
  every callback event carries the job's `targets`, whose chat never changes. `replacerbeforeRequest` can run more
  than once per job (a retried attempt, an in-job summary request). A takeover holds plugin work and awaits plugin
  startup (`src/ts/network/handoff.ts`); a reloaded tab follows its saved job ids (`resumeServerJobs`). Per-job memory
  on the old owner is not transferred. `releaseGenerationJob` ends the tab's job channel.
- **Host sends** (traced). A host tab accepts sends for different chats at the same time (`receiveHostCommand`,
  `src/ts/network/remoteHost.ts`); each selects its chat and none restores the selection, so the last one wins.
  Activity, `pluginBusy` and the completion wait's targets are plugin names; `pluginWorkIdle` is tab-wide and gates
  the deferred reload; `SandboxHost.isIdle` counts RPC calls, pending callbacks and bridged streams, not a guest
  waiting on its own timer.
- **Asset Maid 0.9.91** (bundle; ran where marked).
  - The guard: `Fxt` writes a random token to `asset_maid:v1:active-instance` in the shared `pluginStorage` once at
    startup and never again; the `beforeRequest` replacer and the response finalizer return without acting when the
    stored token is another instance's. A client that loads later silences a headless host until the host reloads.
  - The location gate: generation starts only when the reply's character and chat indexes equal `getCurrentLocation`.
  - The chat listener returns before generation ends: its target ends with an un-awaited `nr(...).catch(...)`, so the
    image requests, `saveAsset` and the final `setChatToIndex` run after the hook has settled, where "current" is the
    tab's selection. Two generating chats on one tab therefore cannot both pass the gate.
  - Generation needs the request its `beforeRequest` replacer captured for that chat, in the same instance.
  - Startup hard-requires `registerSetting`, `onUnload`, `log`, `pluginStorage` and `getLocalPluginStorage`;
    `getRootDocument` returning `null` only disables its screen work. Startup writes nothing but storage keys
    (schema, the guard, two idempotent migrations).
  - Ran: under Node with no DOM the bundle registers all three hooks, then stops at `document is not defined`. An
    iframe has a document, so a chat instance is expected to start fully; that is not yet run.

## Decisions

### Instances

- **D1. Opt-in per plugin.** `RisuPlugin` gains `chatInstances?: boolean` and `instanceLocalKeys?: string[]`, both
  written by settings only and carried by `upsertPlugin` like `completionWait`. Settings → Plugins shows a toggle and
  a one-key-per-line text field for each API 3.0 plugin. Only the user's list takes effect. `shared/plugins.ts` also
  exports `KNOWN_INSTANCE_LOCAL_KEYS`, a table from plugin name to keys known to be instance guards, with one row:
  `Asset Maid` → `asset_maid:v1:active-instance`. Under the field, settings offers each known key of that plugin that
  is not in its list yet as a suggestion, added to the list by one press.
- **D2. Identity.** A loaded instance records its role (`main` or `chat`), its chat reference when `chat`, and its
  `contextOwner` as the instance token. Lookups by plugin name keep answering with the main instance. Unload
  callbacks are grouped by token, so one instance can be disposed without running its siblings' callbacks.
- **D3. Hook owner.** The host records the owner token of every stored hook wrapper (a `WeakMap` beside the
  registries; the `Set`s keep their shape). `pluginHooks.ts` exports the two views every dispatch site uses instead of
  iterating a set directly:
  - the **main view**: entries of main instances, in set order. Every site outside a job callback uses it.
  - the **chat view** for a chat C: the main view, where a plugin that has a chat instance for C contributes that
    instance's entries in place of its main entries, at the position of its first main entry of that kind (at the end
    when the main instance registered none). Entries of other chats' instances never appear.
- **D4. A chat instance registers hooks only.** Its `addProvider`, `registerMCP`, `registerBodyIntercepter`, plugin
  channel listeners, `registerSetting`, `registerButton` and `setChatPanel` register nothing; the main instance keeps
  serving them. Registration methods that return `{ id }` still return one.

### What a chat instance sees

- **D5. Fixed target.** With no hook context on its stack, a chat instance's current context is a fresh
  `capturePluginContext` of its own chat, without `channelCall`. Inside a hook the hook's context wins, as today. A
  target that is gone refuses the call (`PluginTargetGoneError`), as inside a hook.
- **D6. No UI, no prompt.** `getRootDocument` returns `null` without asking. `showContainer` and `hideContainer` do
  nothing; the iframe stays hidden. `alert` and `alertError` go to the console with the plugin's name;
  `alertConfirm` answers `false` and input dialogs answer as cancelled. A permission check uses a saved or cached
  grant and otherwise answers `false`.
- **D7. Instance-local keys.** For a key listed in `instanceLocalKeys`, every loaded instance of that plugin, main
  instances included, reads and writes a value held in that instance's memory: it starts absent, `setItem` never
  reaches the synced resource, `getItem`, `removeItem`, `keys`, `key`, `length` and `clear` honour it, and the shared
  value of the same key is not visible. `onStorageDiscarded` never fires for it. The list applies with or without
  `chatInstances`.

### Lifetime and routing

- **D8. Creation.** Before a tab posts a job, takes one over, or follows one again after a reload, it ensures a chat
  instance of each enabled opted-in plugin for the job's chat and waits for its startup, at most 15 s per instance.
  A startup that fails or times out disposes the instance; that plugin's main instance serves the job, as today.
- **D9. Routing.** Job callbacks (`runHook`, `runChatOutputListeners`, the late replay) use the chat view of the
  job's chat; `registeredHooks` builds a job's manifest from the same view. Everything else uses the main view.
- **D10. Reuse and disposal.** One chat instance serves every job of its chat. It is disposed when its plugin is
  reloaded, updated, disabled or removed, when its chat or character is gone, or when the chat has had no live job
  and the instance has been idle (`isIdle`) for 5 minutes. At most 4 chat instances per plugin are alive; a fifth
  chat first disposes the longest-idle one that has no live job, and falls back to the main instance if none is.
  Disposal runs the instance's unload callbacks and `terminate()`.
- **D11. Activity.** A chat instance reports activity and busy state under its plugin's name, and counts in
  `pluginWorkIdle`. The deferred reload therefore waits for chat instances; a reload disposes them and does not
  restart them (the next job does). Safe boot with plugins off starts none.

### Limitations

- A chat instance's in-memory state does not follow a job to another owner or across a reload. A plugin that needs
  the request its replacer saw (Asset Maid) produces nothing for a job that changed owner mid-reply, as today.
- A guest waiting on its own timer with no host call in flight reads as idle. After 5 idle minutes with no live job
  its instance is disposed even if a timer is pending.
- `getDatabase` and `getCharacterFromIndex` keep reporting the tab's selected chat in `chatPage`, as they do inside a
  hook today.
- A completion wait can be delayed by the same plugin's chat instance working for another chat (the existing
  Limitation, now also across instances).
- A plugin that registers a provider, an MCP client or a body interceptor only from a hook does not get it registered
  from a chat instance.
- Each chat instance costs a full copy of the plugin in memory until it is disposed.

### Owner decisions (2026-11-25)

- Instance-local keys apply to main instances too (D7), so the order problem is solved for a plugin with only the key
  list set.
- The numbers stand: 15 s startup wait, 5 minutes idle, 4 chat instances per plugin (D8, D10).
- A key is entered by the user and nothing is applied by default; known keys are offered as suggestions (D1).
- A job no chat instance can serve (startup failure, the cap) falls back to the main instance (D8, D10).

## Rules For Every Slice

- Read `STRUCTURE.md`, then the guide of each file the slice touches (`pnpm docs:owner <path>`), with
  `pnpm docs:read`.
- With `chatInstances` off and `instanceLocalKeys` empty, behavior is unchanged: existing plugin and job-channel tests
  pass without edits to their expectations.
- Tests use fake timers and held promises; none waits in real time (V3). A new test is shown failing with its guarded
  line broken (V6).
- Never log RPC payloads or answers (`factory.ts` module header).
- Each slice runs its focused tests (`pnpm --silent test:agent src/ts/plugins src/ts/network/jobChannel.test.ts`
  plus the files its section names), `pnpm --silent check:changed`, and `pnpm --silent format:check`.
- User-visible strings go in `src/lang/en.ts` and `src/lang/ko.ts` (U2).

## Slices

Order: 1, then 2 and 3 one after the other (both edit `v3.svelte.ts`), then 4, 5, 6.

### 1. Instance identity and hook views (_hard_)

- `src/ts/plugins/apiV3/v3.svelte.ts` (the instance record, token-keyed unload callbacks, owner recording in
  `withContext` and the registration methods), `src/ts/plugins/pluginHooks.ts` (the two views),
  `src/ts/network/jobChannel.ts`, `src/ts/process/request/request.ts`, `src/ts/parser/transformClient.ts`,
  `src/ts/globalApi.svelte.ts`, `src/ts/network/auxFetch.ts` (every site reads a view): D2, D3. No chat instance is
  created yet, so both views equal today's sets.
- Tests: `src/ts/plugins/pluginLifecycle.test.ts` (unloading one of two instances runs only its callbacks),
  a new `src/ts/plugins/pluginHooks.test.ts` (view order; replacement at the first main entry; another chat's
  entries absent), `src/ts/network/jobChannel.test.ts` (dispatch order unchanged with main instances only).

### 2. The chat instance profile (_hard_)

Depends on 1.

- `src/ts/plugins/apiV3/v3.svelte.ts` (`makeRisuaiAPIV3` and `executePluginV3` take a role and a chat reference;
  starting and disposing one chat instance), `src/ts/plugins/apiV3/pluginContext.ts` (the fallback context): D4, D5,
  D6.
- Tests: `src/ts/plugins/apiV3/pluginContext.test.ts` (after its hook settled, and from a timer, a chat instance
  still answers with its chat while the tab shows another; two chat instances with overlapping hooks each answer
  their own; a deleted chat refuses), `src/ts/plugins/apiV3/permissions.test.ts` (`getRootDocument` is `null` with
  `mainDom` granted and no prompt opens; an ungranted permission answers `false`),
  `src/ts/plugins/pluginLifecycle.test.ts` (UI, provider, MCP and interceptor registrations leave the stores
  untouched; disposal leaves the main instance's hooks registered).

### 3. Options and instance-local keys (_small_)

Depends on 2.

- `shared/plugins.ts`, `src/ts/storage/collectionStore.svelte.ts` (`upsertPlugin`),
  `src/lib/Setting/Pages/PluginSettings.svelte`, `src/lang/en.ts`, `src/lang/ko.ts`,
  `src/ts/plugins/apiV3/v3.svelte.ts` (the storage methods): D1, D7.
- Tests: `shared/plugins.test.ts`, `src/ts/storage/tests/collectionStore.test.ts` (both fields survive an update),
  `src/ts/plugins/apiV3/pluginStorage.test.ts` (a listed key written by one instance is absent in another and in the
  synced resource; `keys`, `removeItem` and `clear`; an unlisted key is shared as before; a known key that is not in the
  list is shared as before), a new `src/lib/Setting/Pages/PluginSettings.instances.test.ts`, beside the page's other
  tests (a plugin named `Asset Maid` shows the suggestion, pressing it adds the key and removes the suggestion; another
  plugin shows none).

### 4. Lifecycle and job routing (_hard_)

Depends on 2 and 3.

- `src/ts/network/generationJobs.ts` (`createGenerationJob`, release), `src/ts/network/handoff.ts`,
  `src/ts/process/serverCommands.ts` (resume), `src/ts/network/jobChannel.ts` (the chat view, `registeredHooks`),
  `src/ts/plugins/plugins.svelte.ts` (reload, disable, removal), `src/ts/plugins/apiV3/v3.svelte.ts` (the idle timer,
  the cap, activity and `pluginWorkIdle`): D8 to D11.
- Tests: `src/ts/network/jobChannel.test.ts` (two jobs for two chats: each `replacerbeforeRequest`, `editoutput` and
  `chatOutput` reaches only its chat's instance, and the main instance's hooks do not run for them; a chat without an
  instance uses the main instance; the late replay uses the chat view),
  `src/ts/network/generationJobsPluginWork.test.ts` (a startup held past 15 s falls back; a held chat instance keeps
  `pluginWorkIdle` false and defers a reload), `src/ts/plugins/apiV3/pluginWorkIdle.test.ts` (idle disposal after
  5 minutes of fake time, not while a job is live; the cap disposes the longest-idle instance),
  `src/ts/plugins/pluginQuiet.test.ts` (a chat instance's activity resets its plugin's quiet clock).

### 5. Browser check (_small_)

Depends on 4.

- A new `util/playwright/checkChatInstances.mjs`, on the pattern of `checkJobHandoff.mjs`, with a fixture plugin that
  copies the three assumptions: it writes a startup token to a listed key and acts only while the stored token is its
  own; it acts only when the reply's chat equals the current location; its chat listener returns at once and commits
  a marker with `setChatToIndex` later, from a timer.
- Cases: two chats generating at the same time on one tab each get their own marker; a second tab that loads the
  plugin afterwards does not stop the first tab's next reply; the marker is written while the tab shows a third chat.
- Record one chat instance's startup time and the tab's memory with one and with four instances in a report under
  `docs/reports/measurements/client/`.

### 6. Close-out (_small_)

Depends on 1 to 5.

- Run the whole suite once on the integrated tree (V1), with the type check and the format check.
- Guides: [plugin sandbox](../structure/plugin-sandbox.md) (Files, Flows, State, Invariants, Tests, and the
  Limitations above), the job-callback sections of [network jobs](../structure/network-jobs.md) and
  [server generation](../structure/server-generation.md), the headless host's permission paragraph, and the
  [plugin author guide](../../plugins.md) (what a chat instance is and what it cannot do).
- Move the Manual Checks below to [manual checks](../backlog/manual-checks.md).

## Outside this plan

- Running plugins in a Node process; a headless host without Chrome.
- A page-wide signal that tells a plugin which kind of instance it is (`getRuntimeInfo`).
- Carrying a chat instance's memory across a handoff or a reload.
- `save/asset-maid-0.9.91-multichat-patch.py`: the checks below use the unpatched bundle.

## Manual Checks

- Asset Maid 0.9.91, unpatched, with `chatInstances` on and `asset_maid:v1:active-instance` added from its suggestion, on a
  headless
  host: a remote send produces its illustrations; so do two sends to two chats at the same time.
- With that host running, open a normal client that loads the plugin, then send through the host again: the host
  still generates.
- The prompt a chat instance's replacer returns contains no illustration markup from earlier replies.
- On the tab that shows the chat, the main instance does not write the illustration blocks a second time.
- A chat instance waiting between image requests in a hidden iframe is not slowed by timer throttling on a foreground
  tab and on the headless host.
