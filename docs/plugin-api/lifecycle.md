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

### Reload All Plugins

Force a reload of all plugins (use sparingly):

```javascript
await Risuai.loadPlugins();
```

## Chat Instances

A plugin written for "one page, one instance, one visible chat" can misbehave when one tab generates several chats at
once, or when a headless host generates for a chat it does not show. For such a plugin the user can turn on
**chat instances** in Settings > Plugins: the tab then runs one extra copy of the plugin, a chat instance, for each
chat it generates, beside the plugin's usual **main instance**. Nothing changes for your plugin unless the user turns
this on.

**What the user sets.** Two settings per plugin, which only the user can change (an update, a re-import or
`setDatabase` keeps them): the switch "Run a separate instance of this plugin for each chat", and a list of
**instance-local storage keys**. Chat instances start only while the list holds at least one key. For a listed key,
every loaded instance of the plugin, the main instance included, keeps its own value in memory: it starts empty, is
never saved or synced, and hides the saved value of the same key. `keys()`, `key(i)` and `length()` list the saved
keys without the listed ones, then the instance's own keys. This applies to `pluginStorage` only;
`getLocalPluginStorage()` and `safeLocalStorage` stay shared. A plugin that writes a "this instance is the active one"
guard key at startup needs that key listed, or each new instance takes the guard from the others. A plugin known to
have such a key gets it offered as a suggestion.

**When a chat instance runs your hooks.** When this tab sends a chat and creates its server job, it first starts (or
reuses) that chat's instance and waits until it is ready, at most 15 seconds. Ready means its top-level script has
returned and it has registered as many hooks of each kind (script handlers, replacers, chat listeners) as the main
instance has. For that job, the `beforeRequest` and `afterRequest` replacers, the `input`, `process`, `output` and
`display` script handlers and the `output` chat listeners (`addRisuChatListener`) then run in the chat instance, and
the main instance's hooks of those kinds do not run. A kind the chat instance did not register still runs in the main
instance. The tab's own requests and display rendering outside a job keep using the main instance.

**What a chat instance sees.**

- `getCurrentCharacterIndex`, `getCurrentChatIndex`, `getCharacter` and the other "current" calls answer with its
  chat, also from a timer after the hook returned, whatever chat the tab shows. Once the chat is deleted, those calls
  fail and the instance is ended.
- It has no UI: `getRootDocument()` returns `null`, `showContainer` and `hideContainer` do nothing, and native
  `alert`, `confirm` and `prompt` in its iframe open nothing. `Risuai.alert` and `alertError` go to the console, and
  `alertConfirm` answers `false`.
- It asks the user nothing. `requestPluginPermission` and every API that needs consent answer from an answer the user
  already gave on this page, else from a saved grant, else `false`. Give the plugin standing grants (Settings >
  Plugins > Permissions) for the work it does in hooks. `installPlugin` and plugin entries in `setDatabase` are
  declined without a dialog, and `loadPlugins` does nothing.
- Only script handlers, replacers and chat listeners are registered. `addProvider`, `registerMCP`,
  `registerBodyIntercepter`, `addTTSPreprocessor`, `addTTSPostprocessor`, plugin channel listeners, `registerSetting`,
  `registerButton` and `setChatPanel` register nothing but return what they normally return, and
  `unregisterUIPart`, `unregisterMCP` and `unregisterBodyIntercepter` remove nothing, so a chat instance's cleanup
  never removes the main instance's UI.
- `getRuntimeInfo()` does not say which kind of instance is running.

**How long it lives.** One chat instance serves every job of its chat. It is ended with the main instance (a disable, a
reload of plugins, a change of its script or of the two settings above), when its chat or character is deleted, and after 5 minutes in which
no job uses it and its iframe has no call in flight, counted from the last time a send asked for it or used it. At
most 4 chat instances of a plugin are alive; another chat first ends the unused one used longest ago, and is served by
the main instance if none is unused. Your `onUnload` callbacks run in each instance when it ends.

**What it cannot do.**

- Its memory is its own: nothing moves between instances, to another tab that takes the job over, or across a reload.
  A job this tab did not create (taken over, resumed after a reload) runs in the main instance.
- A hook registered only later (for example after the user presses a button) means a fresh instance is never ready:
  that plugin's sends keep the main instance, after one 15-second wait per load. Register your hooks at startup, even
  from a detached initializer.
- A hook kind that only a chat instance registers is never called. A hook kind the main instance has not registered yet
  when a job starts (the first seconds after a page load, with a detached initializer) is not called for that job.
- If one chat instance fails to start or is not ready in 15 seconds, the main instance serves every chat until the
  plugin reloads.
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
`'inlay'`, `'globalStyle'`

The user can also allow permissions ahead of time: the permission list is shown when a plugin is imported or updated
and from Settings > Plugins > Permissions. A permission allowed there is not asked again, not even after three days,
until the plugin's script changes; an update shows the list again with the previous version's permissions checked. So
a call that needs consent may resolve without any prompt.

`'dbWrite'` is requested automatically by `setDatabase`, `setDatabaseLite`, `setCharacter`, `setChar`,
`setCharacterToIndex` and `setChatToIndex`, separately from `'db'`: a plugin that may read the database is still asked
before its first write. Like `'db'`, the answer holds for the page load and is asked again when the last grant is older
than three days. If the user declines, the call writes nothing, logs a warning and resolves `undefined`. The call's
target (the selected character and presets, or the character and chat at the given indexes) is the one when the call
was made, even if the user changes the selection while the prompt is open. A name that is not a permission answers
`false` without a prompt.

A grant is not permanent: the user can reset a plugin's permissions or change its permission list in Settings >
Plugins, and removing a plugin revokes its grants. After a reset, `requestPluginPermission` and the APIs that need
consent ask again; a prompt that was open during the reset, or while the permission list was saved, answers `false`.
Saving the permission list restarts the plugin.
