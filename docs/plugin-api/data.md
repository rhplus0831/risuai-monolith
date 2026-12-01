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
qualified key such as `"my_plugin::max_retries"`.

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

`getDatabase(includeOnly = "all", options?)` accepts an array of keys or `"all"`. Both it and
`getChats(chaId, options?)` require `db` permission and return `null` on denial. Archived groups stay in storage.
Plugin character lists and `characterOrder` omit them, and a group `chaId` is treated as missing.

With `{ chats: "summaries" }`, each returned character has `chatSummaries` instead of `chats` and `chatPage`. There is one `{ id, name, lastMessageAt? }` entry per active chat (a chat in the Trash is left out) in the character's chat order. Loaded chats supply their current name and final-message time; unloaded chats supply the summary already held by this tab. `lastMessageAt` is absent when no finite time is known. There is no message count. This mode uses data the tab already holds. It avoids flushing writes, pinning, and loading chats, inside or outside a hook. All other fields keep their usual behavior, including derived `lastInteraction`, the hook's captured preset settings, and refusal when a required preset is gone. `options` must be an object when supplied; `options.chats` may be `undefined`, `"full"` (the default), or `"summaries"`. Invalid values reject with an `Error` naming the value.

`getChats(chaId, { offset, limit })` returns `{ chats, total }`, with active chats in character order and `total` equal to the character's active chat count. `offset` defaults to `0` and `limit` to all remaining chats. Both must be non-negative safe integers when supplied; invalid values reject with an `Error`. A zero limit or an offset at/past the end returns an empty page without reading chats. An unknown, archived, or deleted character returns `null`, including one archived or deleted during the call. Each chat has the same contents as in a full `getDatabase(["characters"])` result: loaded chats as this tab holds them and unloaded chats as detached server copies through the shared reuse cache. Normally only the page's unloaded chats are read. Inside a hook, the host loads the character's chats first. Outside a hook, if a detached read is unavailable, the host loads the page into the tab (or loads the character's chats for pages with more than 32 unloaded chats).

Without the option (or with `{ chats: "full" }`), `getDatabase()` keeps its existing behavior. It builds a fresh copy each time. When you ask for `characters` (or every key), the copy holds every active chat of every visible character (a chat in the Trash is left out): loaded chats as this tab holds them, and the others as the server holds them after this tab's queued changes were saved. Inside a hook, missing chats are loaded first. Detached reads use a few large requests and share a cache with `getChats()` (up to 64 MiB, cleared after five minutes without a full-chat read). Unchanged copies can be reused according to this tab's live updates. Returning every chat can take a while and use a lot of memory. With Enable Dev Tools on, a full all-keys call returning more than 200 chats logs a hint once per loaded plugin instance recommending scoped reads.

`getCharacter()` and `getChar()` copy one character with all its active chats, loading them first. Every result is a snapshot: changing it changes nothing until you hand it back with a setter. Existing characters whose `chats` is absent or `undefined` keep their chats without loading them through `setDatabase`/`setDatabaseLite`; their other fields and any numeric `chatPage` still apply. `chatSummaries` is read-only metadata: character setters ignore it and never save it in a character record. `chats: null` or another non-array value is still invalid.

Full chat snapshots expose stored `memos`. Setters preserve the stored memos and preset/persona bindings of
existing chats and ignore plugin-supplied values for those fields when creating chats.

In a [read-only transform continuation](hooks.md#read-only-transform-continuations), both setters warn and return `undefined` without applying any keys, including custom keys. Use `pluginStorage` for plugin-private state.

Before applying any keys, `setDatabase` and `setDatabaseLite` check that the prompt or model preset required by
each forwarded key still exists. A required preset going away rejects the whole call. The same holds for
`getDatabase` when a hook or chat instance asks for a forwarded key whose preset is gone. The sandbox bridge
passes the error message to the plugin in a JavaScript `Error`.

After this check, `setDatabase` and `setDatabaseLite` apply keys independently.

- A key whose value is not valid is refused with a console warning (`[Plugin] Refused ...` or `[Settings] Refused ...; the previous value was kept`) and keeps its old value. The other keys still apply. Invalid means, for example, data that is not plain JSON, a value of the wrong kind for a preset setting (a string for `temperature`), or `null` for a setting that cannot be cleared.
- `characters`: characters you changed are updated, new ones are added at the end, and visible characters you left out are removed (not while one is generating a reply). Both setters preserve archived groups. A list containing a group record or a group's `chaId` is refused. The list order you hand back does not reorder the characters; use `characterOrder` for the sidebar order.
- `plugins`: `setDatabase` asks the user to confirm new or changed API 3.0 entries and saves the confirmed ones.
  Omitted plugins stay installed. `setDatabaseLite` ignores the key. Chat instances skip installing any entries.
- Keys outside the allowed list are stored under `pluginCustomStorage`. Read them by requesting that key. Pass
  `undefined` for a custom key to remove it.
- `pluginCustomStorage`: replaces the shared custom keys; a custom key you left out is removed. The `pluginStorage` and `getLocalPluginStorage()` values (the `_pluginStorage`, `_ownedPluginStorage`, and `_safeLocalPluginStorage` keys) are kept when your object leaves those keys out, so a fresh object does not erase them; a key your object has replaces the stored values with yours.
- `characterOrder` and `selectedPersona` are applied after the other keys, whatever order they have in your object.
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

`getCharacter()` resolves to `undefined` when no visible character is selected outside a hook or chat instance.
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
skips that pipeline. `runVar: true` enables CBS variable writes except in a read-only transform.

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

Indexed getters return `null` for missing entries. In the main instance outside a hook,
`getCurrentCharacterIndex()` returns `-1` if no visible character is selected, and
`getCurrentChatIndex()` rejects if there is no visible character.

`getCharacter` (`getChar`), `getCharacterFromIndex`, and `getChatFromIndex` retain the last read of up to 16 chats per loaded plugin instance. `setCharacter` (`setChar`), `setCharacterToIndex`, and `setChatToIndex` use a retained read once to save the differences. Chats match by `id` and messages by `chatId`. If the user edits message B after your read and you hand back a copy with only message A changed, the user's edit to B is kept. If you both change the same field, your value wins. Without a retained read, these setters compare your copy against the current chat, so stale fields can overwrite intervening edits.

`getDatabase` and `getChats` leave retained reads untouched. `setDatabase` and `setDatabaseLite` skip omitted or unchanged chat lists. When a list needs reconciliation, they compare your copy against the current chats, so stale fields can overwrite intervening edits.

When a character or database setter applies a `chats` list, it creates chats with a new or missing `id`, keeps the
slots of chats you left out, and orders supplied active chats by your list. Plugins see active chats only
and cannot delete chats by omitting them from the list. `chatPage` selects a chat from your list in the current tab only. While a reply is being generated, a change that touches the
message being generated skips that whole chat (a warning is logged; changes to other chats still
apply), and a character that is generating a reply is not removed and not replaced by a character with
another `chaId` (its own fields still update); try again after the reply finishes. A `characters`
list with two entries of the same `chaId` is refused as a whole, and `setCharacter`/
`setCharacterToIndex` skip a character whose `chaId` another character already has.
