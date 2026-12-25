# Data Storage

Part of the [Risuai Plugin Development Guide](README.md).

## Plugin Arguments

Use arguments for user-configurable settings:

```javascript
// Define in metadata
//@arg api_key string Your API key
//@arg max_retries int Maximum retry attempts

// Access in code (remember: async!)
const apiKey = await Risuai.getArgument("api_key");
const maxRetries = await Risuai.getArgument("max_retries");

// Update values
await Risuai.setArgument("max_retries", 5);
```

`getArgument(key)` reads this plugin's value and returns `undefined` when the key has no value.
`setArgument(key, value)` accepts a string or finite number. The legacy `getArg` and `setArg` take a
qualified key for this plugin such as `"my_plugin::max_retries"`; cross-plugin keys warn and are refused.

## Plugin Storage (Recommended)

`pluginStorage` is **per plugin**, **save-file specific**, and **syncs between devices**. Two plugins can use the
same key without overwriting each other. The owner is the plugin's internal `name`; renaming it creates a new owner.
Values stored before per-plugin storage are still readable until claimed: writing one moves it into that plugin's
storage. `clear()` removes only this plugin's values and stops reading legacy values, leaving them for other plugins.
Plugin names containing U+0000 retain the shared legacy behavior. Once a tab sees the plugin removed from its list,
`setItem` rejects for persisted keys, including during `onUnload`.

Values can be strings, numbers, booleans, arrays, or objects. `setItem` normalizes through JSON before validating
the result. Top-level `undefined` becomes `null`. Store plain JSON values to avoid conversions such as `Date`
to a string or `Map` to an empty object. The validated value can have up to 256 levels of nesting. Reads return
copies, with `null` for an absent key. Any string is a valid key. `key(index)` returns the key at a zero-based
position or `null`. See [chat instances](lifecycle.md#chat-instances) for keys held only in memory.

```javascript
// Every call returns a Promise (iframe message passing)
await Risuai.pluginStorage.setItem("user_preference", "dark_mode");
await Risuai.pluginStorage.setItem("last_sync", Date.now());

const preference = await Risuai.pluginStorage.getItem("user_preference");
const allKeys = await Risuai.pluginStorage.keys();
const count = await Risuai.pluginStorage.length();

await Risuai.pluginStorage.removeItem("last_sync");
await Risuai.pluginStorage.clear(); // Remove this plugin's items and hide legacy values
```

**Use `pluginStorage` when:**

- You want data to sync across devices
- Data is specific to a save file
- Storing user preferences or plugin state

### Explicit write expectations

Without an expectation argument, `setItem(key, value)`, `removeItem(key)`, and `clear()` act on the tab's current
storage. Earlier reads or writes do not add implicit checks. This keeps per-key last-writer-wins behavior for
plugins saving state from memory across devices, subject to the background-save conflicts described below.

`getItemWithVersion(key)` returns `{ value, version, revision }`. The value is a detached copy, or `null` if absent.
The opaque `version` describes that key's value and whether it is missing, inherited from legacy storage, or owned
by this plugin. The `revision` covers the shared storage record, including other plugins' keys and custom keys.

Pass explicit expectations as the last argument of `setItem` or `removeItem`:

```javascript
const entry = await Risuai.pluginStorage.getItemWithVersion("user_preference");
await Risuai.pluginStorage.setItem("user_preference", "light_mode", {
  expectedVersion: entry.version,
});

const latest = await Risuai.pluginStorage.getItemWithVersion("user_preference");
await Risuai.pluginStorage.removeItem("user_preference", { expectedValue: latest.value });
```

The optional `options` object accepts `expectedValue`, `expectedVersion`, and `expectedRevision`. Every supplied
expectation must match the tab's current storage before the mutation is queued. `expectedValue` compares JSON
representations; `expectedVersion` also distinguishes an absent key from stored `null` and legacy from owned values.
`expectedRevision` checks the entire shared record, so even a change to an unrelated plugin's key can reject it.
Omitting options, or passing `{}`, performs no expectation check.

`clear(expectedRevision)` accepts a revision number directly. Use a `revision` from `getItemWithVersion` on a
persisted key (the key can be absent). It checks the global shared record revision before clearing this plugin's
values. Plain `clear()` does not reuse any revision from earlier reads, key enumeration, or writes. For an
instance-local key, `getItemWithVersion` and write expectations use that instance's in-memory values and revision;
that revision is **not** the shared revision accepted by `clear(expectedRevision)`.

A mismatch rejects without changing storage: the host raises `MutationValidationError`, and the sandbox receives an
`Error` whose message includes `Plugin storage changed since it was read`. Read again and reconcile before retrying.
These checks use the tab's current view; they do not reserve a value on the server or guarantee that background
saving succeeds. Use `onStorageDiscarded` for later save conflicts.

### When a write is saved

`setItem`, `removeItem`, and `clear` (and the same calls of `getLocalPluginStorage()`, and the custom keys
`setDatabase` stores) resolve as soon as the change is queued for background saving, not when it is saved.
All plugins share one storage record: when two tabs or devices write different keys at the same time,
both writes are kept. When another tab or device saved a different value under the **same** key first,
this browser's unsaved value is replaced by the saved one and the user sees the reload notice. Register
`onStorageDiscarded` (before writing) to hear of it:

```javascript
await Risuai.onStorageDiscarded(async (event) => {
  // event.type === "storageDiscarded"
  // event.pluginStorage: keys of pluginStorage whose unsaved value was lost
  // event.localPluginStorage: the same for getLocalPluginStorage()
  // event.customStorage: true when other values were lost too (custom keys written through setDatabase)
  if (!event.pluginStorage.includes("user_preference")) return;
  const saved = await Risuai.pluginStorage.getItem("user_preference");
  console.log("Preference after sync:", saved);
});
```

The event lists this plugin's own lost keys without an owner prefix, plus lost legacy keys. If a discarded `clear()`
makes legacy keys visible again, those keys are included too. The save continues without waiting for the listener.
The listener is removed when the plugin unloads.

## Safe Local Storage

`safeLocalStorage` uses browser-local string storage shared by plugins on the same app origin. It exposes
`getItem`, `setItem`, `removeItem`, `clear`, `key(index)`, and `keys()`. Its `clear()` affects all plugins
using this storage. Use `(await Risuai.safeLocalStorage.keys()).length` to count keys.

```javascript
await Risuai.safeLocalStorage.setItem("device_id", "unique-id");
const deviceId = await Risuai.safeLocalStorage.getItem("device_id");
```

**Use `safeLocalStorage` when:**

- Data should stay on one device
- Storing device-specific settings
- Sharing data between plugins

## Local Plugin Storage

`getLocalPluginStorage()` returns a `SafeLocalPluginStorage` instance shared by plugins and synced from the
self-host server. Older browser-local values are migrated at startup. Its `setItem` validates values before
JSON normalization. It rejects values such as `Date`, `Blob`, `Map`, typed arrays, class instances, non-finite
numbers, and objects nested beyond 256 levels. Top-level `undefined` is saved as `null`. The methods are
`getItem`, `setItem`, `keys`, `removeItem`, and `clear`. Clearing it removes the shared values for all plugins.

```javascript
const storage = await Risuai.getLocalPluginStorage();

// Store a plain JSON value
await storage.setItem("config", { theme: "dark", fontSize: 14 });

// Read a copy (or null if absent)
const config = await storage.getItem("config");

// List all keys
const keys = await storage.keys();

// Remove an item or clear all
await storage.removeItem("config");
await storage.clear();
```

**Use `getLocalPluginStorage()` when:**

- You need to store structured objects (not just strings)
- The data is shared between plugins

Use `safeLocalStorage` for data that must stay on one device.

## Database Access

Request only the data you need. Prefer summaries for character/chat lists, `getChats()` for a page of full chats, and `getCharacter()` for the current character:

```javascript
const db = await Risuai.getDatabase(["characters", "personas"], { chats: "summaries" });
if (db?.characters?.length) {
  const character = db.characters[0];
  console.log(character.chatSummaries); // [{ id, name, lastMessageAt? }, ...]
  const page = await Risuai.getChats(character.chaId, { offset: 0, limit: 10 });
  console.log(page?.chats, page?.total);

  character.name = "Updated name";
  await Risuai.setDatabaseLite(db); // Keeps these characters' chats without loading them
}

const currentCharacter = await Risuai.getCharacter();

// Full chats remain available when needed
const full = await Risuai.getDatabase(["characters"]);
// Risuai.getDatabase() requests all allowed keys and every active chat in full
```

`getDatabase(includeOnly = "all", options?)` accepts an array of keys or `"all"`. Archived groups stay in storage.
Plugin character lists and `characterOrder` omit them, and a group `chaId` is treated as missing.

Every read of characters, chats, lore or cached translations requires the `db` permission. On denial
`getCurrentLorebookEntries()` and `searchTranslationCache()` return an empty array, `parseRisuChat()` returns the text
unchanged, and the other calls return `null`.

The settings of other plugins stay private to them. In `plugins`, the rows of other plugins have an empty `realArg`, and
`pluginCustomStorage._ownedPluginStorage` holds only your own entries. You can hand both back: the values of the others
stay as they are stored. Their names, scripts and argument names, and the storage that all plugins share, stay readable.
So do the addresses of tool servers in `modules`, including a key inside such an address.

With `{ chats: "summaries" }`, each returned character has `chatSummaries` instead of `chats` and `chatPage`. There is one `{ id, name, lastMessageAt? }` entry per active chat (a chat in the Trash is left out) in the character's chat order. Loaded chats supply their current name and final-message time; unloaded chats supply the summary already held by this tab. `lastMessageAt` is absent when no finite time is known. There is no message count. This mode uses data the tab already holds. It avoids flushing writes, pinning, and loading chats, inside or outside a hook. All other fields keep their usual behavior, including derived `lastInteraction`, the hook's captured preset settings, and refusal when a required preset is gone. `options` must be an object when supplied; `options.chats` may be `undefined`, `"full"` (the default), or `"summaries"`. Invalid values reject with an `Error` naming the value.

`getChats(chaId, { offset, limit })` returns `{ chats, total }`, with active chats in character order and `total` equal to the character's active chat count. `offset` defaults to `0` and `limit` to all remaining chats. Both must be non-negative safe integers when supplied; invalid values reject with an `Error`. A zero limit or an offset at/past the end returns an empty page without reading chats. An unknown, archived, or deleted character returns `null`, including one archived or deleted during the call. Each chat has the same contents as in a full `getDatabase(["characters"])` result: loaded chats as this tab holds them and unloaded chats as detached server copies through the shared reuse cache. Normally only the page's unloaded chats are read. Inside a hook, the host loads the character's chats first. Outside a hook, if a detached read is unavailable, the host loads the page into the tab (or loads the character's chats for pages with more than 32 unloaded chats).

Without the option (or with `{ chats: "full" }`), `getDatabase()` keeps its existing behavior. It builds a fresh copy each time. When you ask for `characters` (or every key), the copy holds every active chat of every visible character (a chat in the Trash is left out): loaded chats as this tab holds them, and the others as the server holds them after this tab's queued changes were saved. Inside a hook, missing chats are loaded first. Detached reads use a few large requests and share a cache with `getChats()` (up to 64 MiB, cleared after five minutes without a full-chat read). Unchanged copies can be reused according to this tab's live updates. Returning every chat can take a while and use a lot of memory. With Enable Dev Tools on, a full all-keys call returning more than 200 chats logs a hint once per loaded plugin instance recommending scoped reads.

`getCharacter()`, `getChar()` and `getCharacterFromIndex()` copy one character with all its active chats. Outside hooks,
they share the detached chat cache with `getDatabase()`. Inside hooks, the host loads missing chats first. Each
result is a snapshot. Changes take effect when you hand it back to a setter.

Database and character setters keep an existing character's chats without loading them when `chats` is absent or
`undefined`. Other fields and any numeric `chatPage` still apply. Character setters ignore the read-only
`chatSummaries` field. Passing `null` or another non-array value for `chats` is invalid.

Full chat snapshots expose stored `memos`. Setters preserve the stored memos and preset/persona bindings of
existing chats and ignore plugin-supplied values for those fields when creating chats.

In a [read-only transform continuation](hooks.md#read-only-transform-continuations), both setters warn and return `undefined` without applying any keys, including custom keys. Use `pluginStorage` for plugin-private state.

Before applying any keys, `setDatabase` and `setDatabaseLite` check that the prompt or model preset required by
each forwarded key still exists. A required preset going away rejects the whole call. The same holds for
`getDatabase` when a hook or chat instance asks for a forwarded key whose preset is gone. The sandbox bridge
passes the error message to the plugin in a JavaScript `Error`.

After this check, `setDatabase` and `setDatabaseLite` apply keys independently.

- Settings and lists are compared with your `getDatabase()` read, so you can hand back the whole object to change one
  key. A key you did not change keeps the value the app holds now, even if somebody edited it after your read. If both
  of you changed `personas` or `modules`, they merge by `id`: entries you did not add, change or remove stay as they
  are now. Any other key, and an entry or an order you both changed, keeps the current value and appears in
  `conflicts`. Read again before you retry.
- This comparison needs the object that `getDatabase()` returned, or a copy made by spreading it. An object you build
  yourself or restore from storage replaces every key it names. The host remembers your newest 500 reads. An object you
  go on saving stays among them.
- A setting that only your plugin changed after the read is not a newer edit. Hand in the unchanged read to put it
  back. In `personas` and `modules`, entries your other saves added stay.
- Prompt and model settings go back to the presets you read them from, even if other presets are selected by then.
- A key whose value is not valid is refused with a console warning (`[Plugin] Refused ...` or `[Settings] Refused ...; the previous value was kept`) and keeps its old value. The other keys still apply. Invalid means, for example, data that is not plain JSON, a value of the wrong kind for a preset setting (a string for `temperature`), or `null` for a setting that cannot be cleared.
- `characters`: existing characters are merged using their [read tokens](#write-tokens-and-conflicts), and new ones
  are added at the end. Omitted characters stay unless the user enables legacy unsafe writes for the plugin; even
  then, a character generating a reply is not removed. Both setters preserve archived groups. A list containing a
  group record or a group's `chaId` is refused. The list order you hand back does not reorder the characters; use
  `characterOrder` for the sidebar order.
- Four kinds of change need the user's own agreement: where a character's voice sends the text it speaks (the address
  and key in `oaiTTSConfig`, `gptSoVitsConfig.url`), turning on `lowLevelAccess`, changing the scripts (`triggerscript`,
  a module's `trigger`) of a character or module that has it on, and a new address in the `mcp` of a module. The last
  three also count in a persona's `embeddedModule`. The setter asks one question for all such changes in a call. Without
  a Yes it leaves them out, saves the rest, and lists them in `conflicts`, for example
  `character <id>.oaiTTSConfig: needs the user's agreement`. A No is kept for that field of the record until your script
  changes. A Yes counts for one save, and for scripts until the page is loaded again. In a hook the setter waits at most
  20 seconds and then saves without the change; a later Yes counts for your next save. A chat instance asks nobody and
  leaves the change out.
- `customCSS` and `guiHTML`: every device loads the files that their styles name. If you add a server that the stored
  text does not name, the setter asks the user for it, once for each server. The answer is the one that
  [your requests](network.md#network-requests) to this server need, so later saves do not ask. Without a Yes the setting
  keeps its text, the rest is saved, and `conflicts` lists `customCSS: needs the user's agreement`. Hooks and chat
  instances behave as described above. The app's own files, `data:` addresses and a few well-known font servers such as
  `fonts.googleapis.com` need no answer. An address that the app cannot read, for example in
  `image-set(var(--picture) 1x)` or in a `data:` style sheet, is refused without a question.
- `plugins`: `setDatabase` asks the user to confirm new or changed API 3.0 entries and saves the confirmed ones.
  Omitted plugins stay installed. `setDatabaseLite` ignores the key. Chat instances skip installing any entries. A
  confirmed update of another plugin keeps the values the user typed into it.
- Keys outside the allowed list are stored under `pluginCustomStorage`. Read them with
  `getDatabase(["pluginCustomStorage"])`. Pass `undefined` for a custom key to remove it.
- `pluginCustomStorage` replaces the shared custom keys. Omitted custom keys are removed. Individual keys passed to
  the same setter apply afterward and override the snapshot regardless of property order.
- Omitted reserved namespaces (`_pluginStorage`, `_ownedPluginStorage`, `_safeLocalPluginStorage`) stay intact.
  To create or change one, edit the object returned by `getDatabase(["pluginCustomStorage"])` and pass that same
  object back to the setter. Spreading it into a new object loses its non-enumerable `__risuPluginStorageRevision`.
  If you change a namespace without that revision, the setter refuses the containing key. If the revision is stale,
  the setter refuses all storage keys. Each refusal warns and lists the key in `conflicts` when you request a write result.
- In `_ownedPluginStorage` only your own entries are applied. If you hand in a new or changed entry of another plugin,
  it is left out and `conflicts` lists `_ownedPluginStorage`.
- `characterOrder` and `selectedPersona` are applied after the other keys, whatever order they have in your object.
- `selectedPersona` is the index of the persona in use, which can be the open chat's own. An index you hand back
  unchanged selects no other persona, even if it names another one by then. A new index selects a persona for all chats
  that do not have their own.
- Prompt settings (`temperature`, `maxResponse`, `frequencyPenalty`, `PresensePenalty`, ...) belong to the selected prompt preset. Model roots use the selected model preset and its profiles (the `modelProfiles` records, shown in the app as connections under Model > Connections) as described below. Inside a hook both use the presets captured when the hook's run started (see Character Operations).

`maxContext` reads the main slot's profile's context limit, or the schema default when that profile is missing. Writing it changes that profile, including for every other preset using it. The same value is a no-op; a changed value is refused when the main profile is missing. `seperateModelsForAxModels` reads and sets the model preset's auxiliary-model toggle.

`seperateModels.memory`, `.emotion`, `.translate`, and `.otherAx` read model ids derived from their slots, never profile ids. A bare slot reads its model id; an unset slot or missing profile reads `""`. Each supplied mode is written with these rules, in order:

1. The value currently read for that slot: no change. A read-modify-write round trip preserves the slot even if several profiles share its model id or its profile is missing.
2. `""`: clear the slot.
3. Exactly one profile with that model id: select that profile.
4. No matching profile: use a bare model-id slot, unless the definition needs a profile, which is refused.
5. Several matching profiles: refuse the write.

Definitions that need a profile are `reverse_proxy`, `openrouter`, `nanogpt`, `ollama-hosted`, `ollama-cloud`, `ooba`, `mancer`, `kobold`, `custom`, and any `xcustom:::` id. A refused mode keeps its old value with a console warning while other modes and keys still apply.

**Allowed database keys:**

- `characters`
- `modules`
- `enabledModules`
- `moduleIntergration`
- `personas`
- `plugins`
- `pluginCustomStorage`
- `temperature`
- `askRemoval`
- `maxContext`
- `maxResponse`
- `frequencyPenalty`
- `PresensePenalty`
- `theme`
- `textTheme`
- `lineHeight`
- `seperateModelsForAxModels`
- `seperateModels`
- `customCSS`
- `guiHTML`
- `colorSchemeName`
- `characterOrder`
- `selectedPersona`

## Character Operations

Convenient methods for working with the current character:

```javascript
// Get current character (async!)
const character = await Risuai.getCharacter();
if (character) {
  character.description = "Updated description";
  await Risuai.setCharacter(character);
}
```

`getCharacter()` resolves to `undefined` when no visible character is selected outside a hook or chat instance, and to
`null` without the `db` permission.
Its legacy alias is `getChar()`. The legacy alias for `setCharacter(character)` is `setChar(character)`.

**Inside a chat-bound hook**, the current character and chat are the hook's targets. The hook retains them if the
user switches character or presets. This applies to `getCharacter`/`setCharacter`, `getCurrentCharacterIndex`,
`getCurrentChatIndex`, `getCurrentLorebookEntries`, `parseRisuChat`, `sendChat`, `runLLMModel`, and the preset
settings of `getDatabase`, `setDatabase`, and `setDatabaseLite`. `getCharacter()` reports the hook's chat as its
`chatPage`. Handing that value back to `setCharacter` leaves the user's chat selection in place. Calls reject if
their required hook target is gone. `runLLMModel` uses the hook's chat for prompt parsing and provider callbacks,
with model settings resolved when called.

Chat-bound callbacks include chat output listeners, script handlers, text replacers, providers, and MCP callbacks
called for a chat. Body interceptors and TTS hooks use the tab selection or the instance's ambient hook context.

Each chat output listener receives the chat owner's current index among visible characters. Archived owners and speakers are skipped.

Outside an active hook, the main instance follows the tab selection, and a chat instance follows its fixed chat. Context is tracked per loaded instance. Timers and UI callbacks can inherit an in-flight hook's chat and presets. With overlapping hooks, calls see the innermost active hook. Keep hook work inside the hook's own `await` chain. When your plugin is unloaded, the host stops waiting for its hooks.

### Lorebook and CBS parsing

`getCurrentLorebookEntries()` returns raw lore from the character (with chat overrides), chat, and active modules.
The result includes entries before lore activation and token budget filtering.

`parseRisuChat(text, options?)` resolves CBS macros for the target chat. Set `messageIndex` to an existing
message index or use the default `-1`. Options also include `role`, `runVar`, `rmVar`, `tokenizeAccurate`,
and `cbsConditions` (`firstmsg` and `chatRole`). With `processRegex: true`, the parsed text goes through
the server's process pipeline and the tab's read-only process handlers. A chat not yet saved on the server
skips that pipeline. `runVar: true` enables CBS variable writes except in a read-only transform. It requires the
`dbWrite` permission too.

```javascript
const greeting = await Risuai.parseRisuChat("Hello, {{user}}", { processRegex: true });
```

## Character & Chat by Index

Character indexes count only visible characters, in storage order. An index saved before group chats were archived may now name another character. Re-resolve it by `chaId` before use.

```javascript
// Read and update a character by index
const character = await Risuai.getCharacterFromIndex(0);
if (character) {
  character.description = "Updated description";
  await Risuai.setCharacterToIndex(0, character);
}

// Read and update the character's first active chat
const chat = await Risuai.getChatFromIndex(0, 0);
if (chat) {
  chat.name = "Updated chat name";
  await Risuai.setChatToIndex(0, 0, chat);
}
```

Indexed getters return `null` for missing entries and without the `db` permission. In the main instance outside a hook,
`getCurrentCharacterIndex()` returns `-1` if no visible character is selected, and
`getCurrentChatIndex()` rejects if there is no visible character.

### Write tokens and conflicts

Character and chat snapshots from `getCharacter` (`getChar`), `getCharacterFromIndex`, `getChatFromIndex`,
`getDatabase`, and `getChats` carry `__risuReadToken`. Keep this property when editing a snapshot. It identifies an
immutable read retained by the host for this loaded plugin instance and survives ordinary object spreading and
sandbox RPC. A character's token also tracks its chats' reads. A summaries read authorizes character field edits,
not chat edits; read full chats before changing them.

`setCharacter` (`setChar`), `setCharacterToIndex`, `setChatToIndex`, `setDatabase`, and `setDatabaseLite` use these
tokens to merge changes against the corresponding reads. You can pass `{ readToken: snapshot.__risuReadToken }`
as the setter's final `options` argument to override the payload's token. For database writes containing several
characters, keep each character's own token instead of overriding them all with one token. Chats match by `id`
and messages by `chatId`. If the user edits message B while you edit message A, both changes are kept. If both
change the same field differently, the current value is kept and that field is reported as a conflict; independent
changes can still apply.

A token must be unused, belong to this API instance, and match the target, its owner, and the current data epoch.
A clean apply consumes it; a refusal or conflict does not. Read again before another successful write. Tokens are
retained under a shared byte budget: old reads can be evicted, and an oversized read may receive a token without a
retained baseline. Unloading the instance revokes its tokens. Missing, consumed, evicted, foreign, or otherwise
stale tokens cannot authorize existing-record writes. A read made during a permission prompt does not replace
the token captured when the setter was called.

By default, character field writes and `setChatToIndex` are blocked without a valid token. Existing chats without
their own valid read are skipped, and characters omitted from a database write stay in place. Database and character
setters skip omitted or unchanged chat lists. New characters and new chat ids can still be added. Each token block logs
a warning; the first for a plugin in a session also shows a toast.

Pass an `options` object, including `{}`, to request a `PluginWriteResult`: `{ applied: boolean, conflicts: string[] }`.
`applied` reports whether changes applied, and `conflicts` lists blocked writes or conflicting fields; a partial
write can have both `applied: true` and conflicts. A token-blocked `setChatToIndex` returns
`{ applied: false, conflicts: ["chat <id>: a valid, unused read token is required"] }`, matching character setters'
warning format. Without `options`, setters return `undefined`. Early refusals such as denied `dbWrite` permission
or a read-only transform also return `undefined`, even with options.

`conflicts` covers only what this tab already knows. Another device can have changed the same text, such as a message
or the author's note, without this tab having received it. The server then refuses the write when the tab saves it,
after the setter has returned. The newer text stays, and the user finds the plugin's unsaved changes to that chat
under **Recovered changes**.

```javascript
const chat = await Risuai.getChatFromIndex(0, 0);
if (chat) {
  chat.note = "Updated note";
  const result = await Risuai.setChatToIndex(0, 0, chat, {});
  if (result?.conflicts.length) console.warn(result.conflicts);
}
```

The user can enable `allowLegacyUnsafeWrites` in Plugin Settings after a data-loss confirmation. Plugins cannot
grant themselves this setting through `setDatabase`. It permits legacy fallback writes without valid reads,
which can overwrite intervening edits, and permits removal of omitted characters. Valid reads still use conflict
checks. The opt-in never permits a mismatched `chaId` or `chat.id`, and a deleted target identified by a token is
not recreated. Prefer fresh reads and explicit conflict handling.

When a character or database setter applies a `chats` list, it creates chats with a new or missing `id`, keeps the
slots of chats you left out, and orders supplied active chats by your list. Plugins see active chats only
and cannot delete chats by omitting them from the list. `chatPage` selects a chat from your list in the current tab only. While a reply is being generated, a change that touches the
message being generated skips that whole chat (a warning is logged; changes to other chats still
apply), and a character that is generating a reply is not removed even with the legacy opt-in
(its own fields still update); try again after the reply finishes. A `characters` list with two entries of the
same `chaId` is refused as a whole. `setCharacter`/`setCharacterToIndex` always require the captured character's
`chaId`, and `setChatToIndex` always requires the captured chat's `id`.
