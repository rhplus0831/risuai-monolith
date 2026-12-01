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

## Plugin Storage (Recommended)

`pluginStorage` is **per plugin**, **save-file specific**, and **syncs between devices**. Two plugins can use the
same key without overwriting each other. The owner is the plugin's internal `name`; renaming it creates a new owner.
Values stored before per-plugin storage are still readable until claimed: writing one moves it into that plugin's
storage. `clear()` removes only this plugin's values and stops reading legacy values, leaving them for other plugins.
Plugin names containing U+0000 retain the shared legacy behavior. Once the plugin is removed from the plugin list,
`setItem` rejects, so an `onUnload` handler running after removal, in this or another tab, cannot write.

```javascript
// Every call returns a Promise (iframe message passing)
await Risuai.pluginStorage.setItem("user_preference", "dark_mode");
await Risuai.pluginStorage.setItem("last_sync", Date.now().toString());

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
  if (event.pluginStorage.includes("user_preference")) {
    const saved = await Risuai.pluginStorage.getItem("user_preference"); // the saved value
    applyPreference(saved);
  }
});
```

The event lists this plugin's own lost keys without an owner prefix, plus lost legacy keys. If a discarded `clear()`
makes legacy keys visible again, those keys are included too. The listener is removed when the plugin unloads.

## Safe Local Storage

`safeLocalStorage` is **device-specific** and **shared between plugins**:

```javascript
// Same API as pluginStorage
await Risuai.safeLocalStorage.setItem("device_id", "unique-id");
const deviceId = await Risuai.safeLocalStorage.getItem("device_id");
```

**Use `safeLocalStorage` when:**

- Data should stay on one device
- Storing device-specific settings
- Sharing data between plugins

## Local Plugin Storage

`getLocalPluginStorage()` returns a `SafeLocalPluginStorage` instance: storage shared between plugins that holds plain JSON values (unlike `safeLocalStorage` which is strings-only), with generic type support. It is saved on the self-host server, so it follows the user to every browser and device (it was device-local in older versions; their values are moved to the server on the first start). A value that is not plain JSON (a `Date`, `Blob`, `Map`, typed array, class instance, or a non-finite number) is rejected with a `TypeError`:

```javascript
const storage = await Risuai.getLocalPluginStorage();

// Store any JSON-serializable value
await storage.setItem("config", { theme: "dark", fontSize: 14 });

// Retrieve with type inference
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
if (db?.characters.length) {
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

`getDatabase(includeOnly = "all", options?)` and `getChats(chaId, options?)` require the same database access consent and return `null` when it is not granted. Archived group chats stay in storage. Plugin character lists and `characterOrder` omit them, and a group `chaId` is treated as missing.

With `{ chats: "summaries" }`, each returned character has `chatSummaries` instead of `chats` and `chatPage`. There is one `{ id, name, lastMessageAt? }` entry per active chat (a chat in the Trash is left out) in the character's chat order. Loaded chats supply their current name and final-message time; unloaded chats supply the summary already held by this tab. `lastMessageAt` is absent when no finite time is known. There is no message count. This mode reads, flushes, pins, and loads no chats, inside or outside a hook. All other fields keep their usual behavior, including derived `lastInteraction`, the hook's captured preset settings, and refusal when a required preset is gone. `options` must be an object when supplied; `options.chats` may be `undefined`, `"full"` (the default), or `"summaries"`. Invalid values reject with an `Error` naming the value.

`getChats(chaId, { offset, limit })` returns `{ chats, total }`, with active chats in character order and `total` equal to the character's active chat count. `offset` defaults to `0` and `limit` to all remaining chats. Both must be non-negative safe integers when supplied; invalid values reject with an `Error`. A zero limit or an offset at/past the end returns an empty page without reading chats. An unknown, archived, or deleted character returns `null`, including one archived or deleted during the call. Each chat has the same contents as in a full `getDatabase(["characters"])` result: loaded chats as this tab holds them and unloaded chats as detached server copies through the shared reuse cache. Normally only the page's unloaded chats are read. Inside a hook, the character's chats are loaded first; if a detached read cannot safely represent the held state, the page's chats are (a large page loads the character's).

Without the option (or with `{ chats: "full" }`), `getDatabase()` keeps its existing behavior. It builds a fresh copy each time. When you ask for `characters` (or every key), the copy holds every active chat of every visible character (a chat in the Trash is left out): loaded chats as this tab holds them, and the others as the server holds them after this tab's queued changes were saved. Inside a hook, missing chats are loaded first. Detached reads use a few large requests and share a cache with `getChats()` (up to 64 MiB, cleared after five minutes without a full-chat read). Unchanged copies can be reused according to this tab's live updates. Returning every chat can take a while and use a lot of memory. With Enable Dev Tools on, a full all-keys call returning more than 200 chats logs a hint once per loaded plugin instance recommending scoped reads.

`getCharacter()` and `getChar()` copy one character with all its active chats, loading them first. Every result is a snapshot: changing it changes nothing until you hand it back with a setter. Existing characters whose `chats` is absent or `undefined` keep their chats without loading them through `setDatabase`/`setDatabaseLite`; their other fields and any numeric `chatPage` still apply. `chatSummaries` is read-only metadata: character setters ignore it and never save it in a character record. `chats: null` or another non-array value is still invalid.

Full chat snapshots expose stored `memos` as read-only through the API. Setters preserve the stored memos of existing chats and omit plugin-supplied memos when creating chats.

In a [read-only transform continuation](hooks.md#read-only-transform-continuations), both setters warn and return `undefined` without applying any keys, including custom keys. Use `pluginStorage` for plugin-private state.

Before applying any keys, `setDatabase` and `setDatabaseLite` check that the prompt or model preset required by each forwarded key still exists. If a required preset is gone, the whole call rejects with `PluginTargetGoneError` in a hook or chat instance, or `MutationTargetGoneError` otherwise. A `getDatabase` call in a hook or chat instance also rejects in full with `PluginTargetGoneError` if a requested forwarded key needs a preset that is gone. Calls with no keys requiring the missing preset can proceed.

After this check, `setDatabase` and `setDatabaseLite` apply keys independently.

- A key whose value is not valid is refused with a console warning (`[Plugin] Refused ...` or `[Settings] Refused ...; the previous value was kept`) and keeps its old value. The other keys still apply. Invalid means, for example, data that is not plain JSON, a value of the wrong kind for a preset setting (a string for `temperature`), or `null` for a setting that cannot be cleared.
- `characters`: characters you changed are updated, new ones are added at the end, and visible characters you left out are removed (not while one is generating a reply). Both setters preserve archived groups. A list containing a group record or a group's `chaId` is refused. The list order you hand back does not reorder the characters; use `characterOrder` for the sidebar order.
- `plugins`: `setDatabase` asks the user to confirm each plugin that is new or changed and installs the confirmed ones; plugins you left out stay installed. `setDatabaseLite` ignores `plugins` and leaves the installed list as it is.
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

console.log(character.name);
console.log(character.description);

// Modify character
character.customField = "new value";

// Save changes
await Risuai.setCharacter(character);
```

**Legacy names** (still work, but prefer new names):

- `Risuai.getChar()` : Use `Risuai.getCharacter()`
- `Risuai.setChar()` : Use `Risuai.setCharacter()`

**Inside a hook** (a chat output listener, a script handler, a text replacer, or a custom provider), "the current character" means the character and chat the hook runs for. If the user switches character or preset while waiting for a reply, your listener still edits the chat that produced the reply. This applies to `getCharacter`/`setCharacter`, `getCurrentCharacterIndex`, `getCurrentChatIndex`, `getCurrentLorebookEntries`, `parseRisuChat`, `sendChat`, `runLLMModel`, and the preset settings of `getDatabase`, `setDatabase`, and `setDatabaseLite`. Inside a hook, `getCharacter()` reports the hook's chat as its `chatPage`, and handing it back to `setCharacter` does not move the user's chat selection. If the character or chat a call needs was deleted meanwhile, the call rejects with a `PluginTargetGoneError`. The same error rejects an entire database call when it needs a deleted preset, as described in [Database Access](#database-access). `runLLMModel` uses the hook's chat for prompt parsing and for the provider hooks it triggers, with model settings resolved when called. Body interceptors and TTS hooks are not called with a chat, so there these functions use the tab's selection.

Each chat output listener receives the chat owner's current index among visible characters. Archived owners and speakers are skipped.

Outside a hook (your own buttons, timers, and startup code), these functions use what is selected in the tab, with one exception: the host tells hooks apart per loaded plugin, not per call. While one of your hooks is still running, your own timers and UI callbacks see that hook's chat and preset too, and two of your hooks running at once both see the one that started last. Keep hook work inside the hook's own `await` chain. When your plugin is unloaded, its hooks still waiting for an answer reject with "The plugin was unloaded".

## Character & Chat by Index

Character indexes count only visible characters, in storage order. An index saved before group chats were archived may now name another character. Re-resolve it by `chaId` before use.

```javascript
// Get the index of the currently selected character and chat
const charIndex = await Risuai.getCurrentCharacterIndex();
const chatIndex = await Risuai.getCurrentChatIndex();

// Read a character by index
const character = await Risuai.getCharacterFromIndex(0);
if (character) {
  console.log(character.name);
}

// Save a modified character back by index
character.description = "Updated description";
await Risuai.setCharacterToIndex(0, character);

// Read a specific chat for a character
const chat = await Risuai.getChatFromIndex(charIndex, chatIndex);

// Save a modified chat back
await Risuai.setChatToIndex(charIndex, chatIndex, chat);
```

`getCharacter` (`getChar`), `getCharacterFromIndex`, and `getChatFromIndex` retain the last read of up to 16 chats per loaded plugin instance. `setCharacter` (`setChar`), `setCharacterToIndex`, and `setChatToIndex` use a retained read once to save the differences. Chats match by `id` and messages by `chatId`. If the user edits message B after your read and you hand back a copy with only message A changed, the user's edit to B is kept. If you both change the same field, your value wins. Without a retained read, these setters compare your copy against the current chat, so stale fields can overwrite intervening edits.

`getDatabase` and `getChats` leave retained reads untouched. `setDatabase` and `setDatabaseLite` skip omitted or unchanged chat lists. When a list needs reconciliation, they compare your copy against the current chats, so stale fields can overwrite intervening edits.

When a character or database setter applies a `chats` list, it creates chats with a new or missing `id`, keeps the
slots of chats you left out, and orders supplied active chats by your list. Plugins see active chats only
and cannot delete chats. `chatPage` selects a chat from your list in the current tab only. While a reply is being generated, a change that touches the
message being generated skips that whole chat (a warning is logged; changes to other chats still
apply), and a character that is generating a reply is not removed and not replaced by a character with
another `chaId` (its own fields still update); try again after the reply finishes. A `characters`
list with two entries of the same `chaId` is refused as a whole, and `setCharacter`/
`setCharacterToIndex` skip a character whose `chaId` another character already has.
