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

- `src/ts/storage/pluginStorageStore.svelte.ts`: the only runtime writer of `pluginCustomStorage` (module header).
  `src/ts/plugins/pluginSafeClass.ts`: `isJsonValue`, `SafeLocalStorage`, `SafeLocalPluginStorage`.

## Flows

- A plugin's removal and its "Also delete its stored data" option follow [uninstall](plugin-sandbox.md#uninstall).

## State

### Plugin storage

- `db.pluginCustomStorage` is the shared `pluginStorage` record. The `pluginStorageStore.svelte.ts` header maps the
  owned, legacy and custom namespaces and their write rules. For keys held only in an instance's memory, see
  [instance state](plugin-chat-instances.md#state).
- Writes resolve when queued. The record store copies plain values (`adoptPluginStorageValue`) and the save adapter
  [merges concurrent writes by key](resource-sync.md#record-merge). `onStorageDiscarded` reports each listener's own
  lost keys and legacy keys.
- `setItem` and `removeItem` check only explicitly supplied expectation options; omitted options keep per-key
  last-writer-wins behavior, even after a read or write. `getItemWithVersion` returns the value, version and revision
  for an explicit expectation (`readOwnedPluginStorageItem`). Mismatches reject with `MutationValidationError`.
  `clear(expectedRevision)` checks the shared storage revision only when supplied; plain `clear()` is unconditional.
- `getDatabase` attaches the storage revision as non-enumerable `PLUGIN_STORAGE_REVISION`. `factory.ts` carries it
  outside the serialized value, on `getDatabase` results and the first argument of `setDatabase` and `setDatabaseLite`.
- `applyPluginDatabase` applies `pluginCustomStorage` before individual custom keys. Each successful storage write
  advances the call's observed revision to cover its own changes. A call without a revision stays unversioned. Creating,
  updating or deleting a reserved namespace requires the current revision, even through an individual custom key
  (`replacePluginCustomStorage`, `setPluginCustomValue`). Refused storage keys appear in the optional write result's
  conflicts.
- The Plugin data page lists a reserved name under Custom when it holds a scalar or `null`. `deletePluginCustomValues`
  checks the classification again after confirmation, preserving any reserved name that now holds a dictionary or list.
- `getLocalPluginStorage()` uses `SafeLocalPluginStorage`. The boot migration in `browserLocalImport.ts` brings its
  legacy browser-local values into the shared record.
- String-key rules and the owner key cache (`pluginStorageRevision`): `pluginStorageStore.svelte.ts` module header; the
  save adapter [preserves `__proto__`](resource-sync.md#invariants).
- `safeLocalStorage` (`SafeLocalStorage`) stays device-local (`localStorage` `safe_plugin_*`).

## Coupling

- The host functions behind these APIs, `onStorageDiscarded` and `PLUGIN_STORAGE_REVISION` are listed under
  [host API](plugin-sandbox.md#host-api). The plugin's `name` keys its owned namespace
  ([plugin sandbox invariants](plugin-sandbox.md#invariants)).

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
