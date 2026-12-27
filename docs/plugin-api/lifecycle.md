# Lifecycle, Chat Instances and Permissions

Part of the [Risuai Plugin Development Guide](README.md).

## Plugin Lifecycle

### Cleanup on Unload

Register a function to run when the plugin is unloaded (e.g., when the user disables it or reloads plugins):

```javascript
await Risuai.onUnload(async () => {
  // Clean up resources, remove event listeners, etc.
  console.log("Plugin unloading...");
});
```

The host starts unload callbacks in registration order and gives their promises up to one second in total
before teardown. Registrations made after unload begins are refused. From that moment `nativeFetch` and
`risuFetch` calls, including those in your own `onUnload` callbacks, reject with the message
`The plugin is unloading`. The host removes registered hooks, UI, and observers. Remove any main-document
elements you inserted yourself.

### Reload All Plugins

In a main instance, `loadPlugins()` queues a local reload of the enabled plugins. It destroys the calling sandbox
and starts new iframes. Put any required work before the call. New guest scripts can still be initializing when
the host finishes its reload.

```javascript
await Risuai.loadPlugins();
```

Reloads triggered by synced changes or by changing the chat-instance settings wait for active plugin work and jobs
in the tab to finish. An unfinished hook or stream can keep that reload waiting.

### Remote-host completion notifications

In Settings > Plugin, users can opt a plugin into delaying remote-host completion notifications until it is
quiet. The quiet period is 1–60 seconds (default 3). Work in the main instance and every chat instance of the
plugin counts, including work for other chats. A guest timer with no host work in flight can appear quiet.
The display settings cap the total wait.

## Chat Instances

A plugin written for "one page, one instance, one visible chat" can misbehave when one tab generates several chats at
once, or when a headless host generates for a chat it does not show. For such a plugin the user can enable the tab to
spawn **chat instances** in Settings > Plugin. A chat instance is an extra copy of the plugin for a chat the tab
generates, beside the plugin's usual **main instance**.

**What the user sets.** The user controls the switch "Run a separate instance of this plugin for each chat" and a
list of **instance-local storage keys**. Updates, re-imports and `setDatabase` keep both settings. Starting a chat
instance requires the switch to be on and the list to hold at least one key. Every loaded instance keeps its own
in-memory value for each listed key. The main instance uses these keys even with the switch off. Each value starts
absent, is never saved or synced, and hides the saved value of the same key. Enumeration lists the visible
persisted keys first, then the private keys set in that instance. `pluginStorage.clear()` clears the caller's private
values and the plugin's persisted storage, including hidden keys. Other instances keep their private values.
The list applies to `pluginStorage`. `getLocalPluginStorage()` and `safeLocalStorage` stay shared.
A plugin that writes a startup guard key to mark itself active needs that key listed, or each new instance takes
the guard from the others. The settings suggest known guard keys.

**When a chat instance runs your hooks.** When this tab sends a chat and creates its server job, it first starts (or
reuses) that chat's instance and waits until it is ready, at most 15 seconds. Ready means its top-level script has
returned and it matches the main instance's registration count for each kind the main instance registered
(script handlers, replacers, chat listeners). A bound job uses the chat instance's `beforeRequest` and
`afterRequest` replacers, `input`, `process`, `output`, and `display` script handlers, and `output` chat
listeners in place of the main instance's hooks. A previously registered kind with no live chat-instance handlers
falls back to the main instance. Tab-local requests and display rendering outside a job use the main instance.

**What a chat instance sees.**

- `getCurrentCharacterIndex`, `getCurrentChatIndex`, `getCharacter` and the other "current" calls answer with its
  fixed chat outside a hook, including from timers. Explicit indexes still address their named entries. Calls
  requiring the fixed target reject if it leaves the active chat list, and the instance is disposed.
- It has no UI: `getRootDocument()` returns `null`, `showContainer` and `hideContainer` do nothing, and native
  `alert`, `confirm` and `prompt` in its iframe open nothing. `Risuai.alert` and `alertError` go to the console, and
  `alertConfirm` answers `false`.
- Its consent checks use a cached page answer, else a saved grant for its script, else `false`.
  A saved grant remains usable when due for reconfirmation. The check opens no prompt and renews no grant.
  `installPlugin` and plugin entries in `setDatabase` are declined without a dialog, and `loadPlugins` does nothing.
- Chat instances register script handlers, replacers and chat listeners in their own hook sets. `onUnload` and
  `onStorageDiscarded` are available in both roles and cleaned up with the instance that registered them.
  `addProvider`, `registerMCP`, `registerBodyIntercepter`, `addTTSPreprocessor`, `addTTSPostprocessor`, plugin
  channel listeners, `registerSetting`, `registerButton` and `setChatPanel` leave the main registries alone.
  UI registration calls still return IDs. `registerBodyIntercepter` returns an ID if its silent permission
  check succeeds, or `null` on denial. The matching removal methods leave main registrations in place.
- `getRuntimeInfo()` does not say which kind of instance is running.

**How long it lives.** A chat instance can serve several jobs for its chat. It ends with the main instance (on disable,
reload, or a change to its script or either setting above), when its chat or character is deleted, or after 5
continuous minutes with no job bound and no sandbox work in flight. The cap of 4 chat instances per plugin counts
starting and ready instances. An instance stops counting as soon as disposal begins, so its teardown can overlap a
replacement. At capacity the tab disposes the least recently used idle, unbound instance with no send waiting for
it. If none is eligible, the new job uses the main instance. Your `onUnload` callbacks run in each instance when it
ends.

**Fallbacks and limits.**

- Its memory is its own: nothing moves between instances, to another tab that takes the job over, or across a reload.
  A job this tab did not create (taken over, resumed after a reload) runs in the main instance.
- A hook registered only later (for example after the user presses a button) can leave a fresh instance waiting for
  readiness until the deadline. Register your hooks at startup, even from a detached initializer.
- A hook kind that only a chat instance registers is never called. A hook kind the main instance has not registered yet
  when a job starts (the first seconds after a page load, with a detached initializer) is not called for that job.
- If a chat instance fails to start or misses the 15-second readiness deadline, new jobs use the main instance until
  the plugin reloads. Unbound chat instances are disposed. Bound instances finish their jobs and are disposed when
  their last binding ends.
- A timer your plugin waits on with no call in flight does not keep an idle instance alive.
- A callback that runs before the tab has recorded the job's chat instance (another send of the same chat that
  answers the job's first callback before the job's creation answered), and a job found again after an uncertain
  earlier attempt, run in the main instance.
- A provider, MCP client, body interceptor or TTS processor registered from a hook is not registered from a chat
  instance. `getDatabase()` and `getCharacterFromIndex()` copies report each character's `chatPage` as the tab
  selected it. Host code can still show its own notices.
- Each chat instance is a full copy of your plugin in memory.

## Permissions

Some APIs require explicit user consent. Use `requestPluginPermission` to prompt the user:

```javascript
// Request a specific permission
const granted = await Risuai.requestPluginPermission("fetchLogs");
if (granted) {
  const logs = await Risuai.getFetchLogs();
}
```

**Available permissions:** `'fetchLogs'`, `'db'`, `'dbWrite'`, `'mainDom'`, `'replacer'`, `'provider'`, `'sendChat'`,
`'inlay'`, `'globalStyle'`, `'embedding'`

The user can also allow permissions ahead of time: the permission list is shown when a plugin is imported or updated
and from Settings > Plugin > Permissions. It also holds the servers the user allowed or refused. A permission allowed there is not asked again, not even after three days,
until the plugin's script changes; an update shows the list again with the previous version's permissions checked. So
a call that needs consent may resolve without any prompt.

Reads of characters, chats, lore and cached translations request `db` automatically. If your script names a hook
registration and one of these reads, the user is asked at the plugin's start, so that the first send does not run
without what your hook reads.

Registering a script handler, replacer, chat listener, TTS hook or body interceptor requests `replacer`. Removing a
hook while the question is open withdraws it.

The database and character/chat setters request `dbWrite` automatically. The host captures their targets at API
entry, before consent. Denial logs a warning and resolves to `undefined` without writing.

A No is remembered on every device. The plugin does not ask again until its script changes, or until the user resets
its permissions or saves its permission list. A question closed with Escape counts as refused until the page is loaded
again. An answer given on another device closes the question here too. If this page had answered otherwise, plugins
restart once nothing runs, and after a Yes only once no plugin window is open.

A call from your own code or from a provider function waits until the user answers, also while your script starts. A
call inside a hook (a script handler, replacer, chat listener, TTS processor, body interceptor or MCP function) waits
20 seconds at most, so an unanswered question does not hold a send. Then the call is refused, the question stays open,
and a Yes counts from the next call. While any plugin's question has been open longer than that, a hook that needs an
answer is refused at once. In a hook, `installPlugin` and plugin entries in `setDatabase` are declined without a
dialog. A call from your window while one of your hooks runs counts as a call inside that hook. Request what your
hooks need at startup.

Permission answers are cached until unload, reset, or revocation. When there is no cached answer, the APIs that use
periodic reconfirmation can prompt again after three days for a non-standing grant. The call goes on meanwhile. Only a
No takes the permission back, and restarts the plugins. This applies to `getDatabase`, `getChats`, the database write
APIs, replacer and chat listener registration, provider invocation, `readInlay` and `createInlay`, and the embedding
APIs (`similaritySearchScored`, `createEmbeddingIndex`, and `EmbeddingIndex` methods). The other reads
and hook registrations ask once for each version of your script.
Both inlay APIs return `null` when the `inlay` permission is denied. See [creating an image inlay](assets-theming.md#creating-an-image-inlay).
`requestPluginPermission(name)` checks without requesting periodic reconfirmation. An unknown name resolves to
`false` without prompting.

A grant is not permanent: the user can reset a plugin's permissions or change its permission list in Settings >
Plugins, and removing a plugin revokes its grants. After a reset, `requestPluginPermission` and the APIs that need
consent ask again; a prompt that was open during the reset, or while the permission list was saved, answers `false`.
Saving the permission list restarts the plugin.
