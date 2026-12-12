# Plugin Storage: pluginStorage, Local Plugin Storage, Expectations

## Scope

- Change a plugin's `pluginStorage`, `getLocalPluginStorage()` or `safeLocalStorage`: the namespaces inside
  `pluginCustomStorage`, write expectations, value validation and administrative deletion in
  `pluginStorageStore.svelte.ts`. See [plugin storage](#plugin-storage).
- Install, the host API, hooks, permissions, the settings pages and uninstall belong to
  [plugin sandbox](plugin-sandbox.md). Instance-local storage keys belong to
  [plugin chat instances](plugin-chat-instances.md). The database getters and setters belong to
  [plugin data access](plugin-data-access.md).

## Files

- `src/ts/storage/pluginStorageStore.svelte.ts` owns the `pluginCustomStorage` mutations. Its header maps namespaces,
  arbitrary string keys and the key cache. `src/ts/plugins/pluginSafeClass.ts` defines `isJsonValue`, `SafeLocalStorage`
  and `SafeLocalPluginStorage`.
- `src/ts/plugins/apiV3/v3.svelte.ts` routes calls in `makeRisuaiAPIV3`. See `_getPluginStorageEntry`,
  `_setPluginStorage`, `_clearPluginStorage` and `applyPluginKey`.
- `src/lib/Setting/Pages/PluginDataSettings.svelte` uses `pluginStorageInventory` for inspection, deletion and
  assignment of legacy keys.

## Flows

- Writes resolve when queued. The record store copies plain values (`adoptPluginStorageValue`) and the save adapter
  [merges concurrent writes by key](resource-sync.md#record-merge). `onStorageDiscarded` reports the listener's own lost
  keys, legacy and shared local plugin keys. Custom losses set a flag without exposing names.
- `getDatabase` attaches the non-enumerable `PLUGIN_STORAGE_REVISION` to results that include `pluginCustomStorage`.
  `src/ts/plugins/apiV3/factory.ts` carries it separately over RPC on the result and on the first argument to
  `setDatabase` or `setDatabaseLite`. Spreading the result into a new object loses the revision.
- `applyPluginDatabase` replaces custom keys before applying individual keys. A replacement removes omitted custom keys
  and retains omitted reserved namespaces. `replacePluginCustomStorage` and `setPluginCustomValue` require the current
  revision to create, change or delete a namespace. Each successful write updates the call's observed revision.
  Unversioned calls stay unversioned. Refused storage keys appear in the optional write result's conflicts.
- The Plugin data page lists a reserved name under Custom when it holds a scalar or `null`. `deletePluginCustomValues`
  rechecks after confirmation, preserving any name that now holds a dictionary or list. For "Also delete its stored
  data", see [uninstall](plugin-sandbox.md#uninstall).

## State

### Plugin storage

- `db.pluginCustomStorage` is the shared `pluginStorage` record. A plugin normally reads its own keys, falling back to
  unclaimed legacy values until it clears storage. For keys held only in memory, see
  [instance state](plugin-chat-instances.md#state).
- `getItemWithVersion` returns a value, key version and revision (`readOwnedPluginStorageItem`). `setItem` and
  `removeItem` check each supplied expectation. `expectedValue` compares JSON, `expectedVersion` also distinguishes
  missing, legacy and owned values, and `expectedRevision` covers the whole record in this tab
  (`pluginStorageRevision`). Mismatches reject with `MutationValidationError`.
- Instance-local keys have a separate revision. `clear(expectedRevision)` always checks the shared revision if supplied,
  then clears the plugin's persisted storage and this instance's local values. Plain `clear()` is unconditional.
- `getLocalPluginStorage()` uses `SafeLocalPluginStorage`. The boot migration in `browserLocalImport.ts` brings its
  legacy browser-local values into the shared record.
- `safeLocalStorage` (`SafeLocalStorage`) stays device-local (`localStorage` `safe_plugin_*`).

## Coupling

- The [host API](plugin-sandbox.md#host-api) uses the plugin's `name` for its owned namespace
  ([plugin sandbox invariants](plugin-sandbox.md#invariants)). See [database writes](plugin-data-access.md#writes) for
  the consent and validation order.
- `shared/pluginStorage.ts` defines `PLUGIN_STORAGE_DICTIONARIES`. Both `resourceSync.svelte.ts` and
  `server/src/data/kinds.ts` use this list for per-entry patches. The save adapter
  [preserves `__proto__`](resource-sync.md#invariants).

## Invariants

- `requireJsonData` limits stored plugin values to JSON data at most 256 levels deep. See [Limitations](#limitations)
  for normalization before validation.

## Recipes

- Add a host storage function in `v3.svelte.ts:makeRisuaiAPIV3` through
  [add a v3 API function](plugin-sandbox.md#recipes), and its mutation in `pluginStorageStore.svelte.ts`.

## Tests

- Focused:
  `pnpm --silent test:agent src/ts/storage/tests/pluginStorageStore.test.ts src/ts/plugins/apiV3/pluginStorage.test.ts src/ts/plugins/apiV3/v3SavedWrites.test.ts src/ts/plugins/pluginSafeClass.test.ts`.
- `slow`: none.

## Known Hazards

### Limitations

- An owned `setItem` that reaches the server between a plugin's removal (with its data deleted) and another tab's
  receipt of the plugin list change can still restore a key; delete it again from the plugin data page. A removed
  plugin's `onUnload` writes are refused in the removing tab too, so with "Also delete its stored data" unchecked its
  last `onUnload` write is not kept. Decision: Found Issues Decisions B1 (owner, 2026-11-08).
- `_setPluginStorage` JSON-normalizes input before validation, so supported RPC values can change shape, such as a `Map`
  becoming `{}`. `getLocalPluginStorage().setItem` validates before that round trip (`isJsonValue`). Both map a
  top-level `undefined` to `null`. Decision: upstream parity, Found Issues Decisions (owner, 2026-11-08).
- A `pluginStorage` write without explicit expectations overwrites the tab's current value, including after a read or
  write by the instance. Different writes to the same key against an older base conflict at save and trigger
  `onStorageDiscarded` when the local value is dropped; a host merge cannot see inside string values. Decision: owner,
  2026-11-17: refusing stale writes would fail a plugin that writes from memory on every save.
