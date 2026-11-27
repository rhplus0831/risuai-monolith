# Plugins: Database, Character and Chat Reads and Writes

## Scope

- Owns what a v3 plugin reads and writes of the database, characters and chats through the host API: the database,
  character and chat getters and setters, detached chat reads, and the reconciliation of the chats a plugin hands back.
- Paths: `src/ts/plugins/apiV3/v3.svelte.ts` (the getters and setters) and `src/ts/plugins/apiV3/detachedChatCache.ts`.
- Not here:
  - The sandbox, RPC, permissions, plugin storage, hooks, and `sendChat` → `plugin-sandbox.md`.
  - How a handed-back chat is saved → `chat-store.md`.
  - The plugin author's contract → `docs/plugin-api/data.md`.

## Files

The module header and identifier JSDoc of `src/ts/plugins/apiV3/v3.svelte.ts` hold the contracts
([host API](plugin-sandbox.md#host-api)); the identifiers below are lookup entrypoints.

- Database setters: `setPluginDatabase`, `setPluginDatabaseLite`, `applyPluginDatabaseWithChats`, `applyPluginKey`,
  `pluginKeyOrder`, `warnRefused` (`[Plugin] Refused ...`). Model roots go to `writeModelRoot`
  ([compatibility model-root write rules](llm-requests.md#compatibility-model-root-writes)); a refusal warns
  `[Settings] Refused ...`. Preset fields go to the hook's ids, else `settingsWriteScope` taken at call start; a target
  gone by the apply refuses the whole call.
- Plugin v3 uses the [active chat view](chat-store.md#chat-trash) for pages and totals (`getChats`), indexes
  (`getChatFromIndex` and hooks), full and summary `getDatabase`, character copies, and job callbacks.
  `chatMembershipVersion` refreshes a page if membership changes across an await, and detached reads check the mark
  before returning or caching a chat.
- Full chat reads by plugins include stored `memos`. `risuai.d.ts` documents the field as read-only.
- `src/ts/storage/snapshots.svelte.ts`: `pluginCharacterList` skips groups for indexes, hook contexts and DB reads.
  `chatOutput` uses that order and skips archived owners and speakers. By-id reads like `getChats` treat groups as
  missing. `pluginCharacterOrder` filters known group ids on read and write.

## Flows

- A database or character setter: `refuseTransformWrite`, then the `dbWrite` grant, then validation, chat loading and
  the install prompt, then the apply ([write permission](plugin-sandbox.md#invariants)).
- A getter outside a hook flushes, then reads detached or shared unloaded chats ([Gotchas](#gotchas)).

## State

- Per loaded instance: the read baselines the setters consume ([Gotchas](#gotchas)).
- Records and chats belong to their stores ([persistence](persistence.md), [chat store](chat-store.md)).

## Coupling

- [Plugin sandbox](plugin-sandbox.md): the `dbWrite` grant, the call context, and the hook entry points.
- [Chat store](chat-store.md#whole-chat-writers): how a handed-back chat becomes changes.
- [Persistence](persistence.md#chat-binding): the chat fields a plugin write preserves.
- [MCP](mcp.md): RisuAccess write tools use the same mutation modules.

## Invariants

- A plugin or MCP write goes through a mutation module (`characterStore.svelte.ts`, `collectionStore.svelte.ts`,
  `pluginStorageStore.svelte.ts`, the chat module); a new host setter or tool never writes a record or a chat directly.
  A refused value warns (plugins) or answers an error (MCP) and changes nothing.
- A plugin character applied over the same `chaId` (`applyPluginCharacter`) keeps the stored `supaMemoryOnCount`
  whatever its copy says, and bumps it when it turns `supaMemory` on (`memory.md`).
- Index writes recheck the captured chat's active status. `reconcileCharacterChats` skips trashed members, keeps them
  and omitted chats in their slots, and resolves `chatPage` against the supplied list. New ids create active chats. The
  plugin chat APIs cannot delete chats.
- Index setters capture and revalidate the visible `chaId`. `applyPluginCharacters` preserves archived groups. A group
  payload or id refuses only the `characters` key of either database setter. Single-character setters refuse group
  targets and payloads.
- A plugin changes the installed plugin list only through `setDatabase({ plugins })`, which asks the user to confirm
  each new or changed plugin. `setDatabaseLite` drops `plugins` before it applies anything; the call's other keys still
  apply.
- `updateModule` validates a detached patched copy, then applies the patch to the live module in place, so a plugin's or
  editor's retained module reference stays current.

## Recipes

- Add a getter or setter: follow [Add a v3 API function](plugin-sandbox.md#recipes), write through a mutation module,
  and hand chats back through the apply functions named under [Gotchas](#gotchas).

## Tests

- Focused: `pnpm --silent test:agent src/ts/plugins/apiV3`.
- `slow`: none.
- `e2e/pluginSandbox.spec.ts` covers detached database reads in a real browser
  ([sandbox tests](plugin-sandbox.md#tests)).
- `storeBackedServer.ts`: the real save adapter over the real server store, for writes and detached reads.
- `getDatabaseDetached.test.ts`: database reads, cache reuse, setter load skipping, and scoped reads (summaries,
  `getChats`) over `StoreBackedServer`.

## Known Hazards

### Limitations

- A character index saved before archiving groups can now name a different character. Re-resolve it by `chaId`.
  Decision: owner, 2026-11-23 ([archived groups](characters-modules.md#archived-groups)).
- A plugin that writes back an earlier chat list can recreate a permanently deleted or purged chat as active. A chat
  still in the trash stays there. Decision: owner, 2026-11-22 (tracking every id a plugin read costs extra bookkeeping
  for a rare write).
- A plugin setter's non-null section value is not normalized on the writing tab: the server normalizes its copy, but the
  batch answer carries revisions only, so the tab keeps the value until reread or a live update. Decision: accepted
  mirror-normalization limit in [persistence](persistence.md#known-hazards).
- A plugin call that adds a character and also passes `characterOrder` without the new id: the order is written after
  the add and overwrites the add's repair, so the id is missing from the order until the next `checkCharOrder`.
  Decision: [`pluginKeyOrder`](../../src/ts/plugins/apiV3/v3.svelte.ts).

### Gotchas

- Full character reads use `withChatsCopy`; records hold no chats. Outside hooks, `getDatabase` and `getChats` use
  `withDetachedDatabaseChats`: flush, then shared unloaded reads or `src/ts/plugins/apiV3/detachedChatCache.ts`, never
  installed; held chats stay pinned until the synchronous copy. A fully held current page skips the flush. Unsafe copies
  and failed flushes or reads fall back to loading. Restore halts reject these outside-hook reads, fully held pages
  included.
- Full-chat reads inside hooks use `withChatsLoaded`, loading whole characters. Outside-hook page fallbacks use
  `withHeldChatPage` (JSDoc); more than 32 missing members use the whole-character loader.
- The server projects a detached read by each chat's saved memory algorithm (its stored mode, else the saved global
  selection), so every unloaded copy carries its chat's classification. A chat whose classification moves before the
  final assembly discards only its own copy, a change of the global fallback discards them all, and either reads once
  more after flushing; a second change loads. A body whose mode disagrees with its list entry loads that chat alone.
- `getDatabase(keys, { chats: "summaries" })` reads, flushes, pins, and loads no chat (`chatSummaryList` in
  `src/ts/storage/chatStore.svelte.ts`); every plugin character setter strips `chatSummaries`.
- `getChatFromIndex`, `setChatToIndex`, `parseRisuChat`, and `sendChat` capture their chat by id first and await
  `ensureChatLoaded`; the two index accessors take only a nonnegative integer index and read one member
  (`chatMemberPage`). Other character setters capture targets, pin and load, then apply synchronously.
- `setDatabase` and `setDatabaseLite` capture exact chat round trips at entry and preserve them across consent and
  installation prompts; omitted chats also skip loading and reconciliation. Other supplied chats follow
  `applyPluginDatabaseWithChats`'s match recheck or load before applying.
- Plugins hand back whole objects, but [chats are saved as changes](chat-store.md#whole-chat-writers).
  `applyPluginCharacter`/`applyPluginCharacters` JSDoc holds reconciliation rules (`reconcileCharacterChats`,
  `applyChatResult`); a chat left out keeps its slot, and an empty list changes nothing. New characters append in one
  batch after the updates (`addPreparedCharacters`). New setters use these functions, never assign `chats` or
  `chatPage`.
- A plugin's write never changes a [chat's binding](persistence.md#chat-binding) or its `memos`: the setters pass
  `pluginPreservedChatKeys` so the four binding fields and `memos` stay as held, and a chat a plugin creates starts
  unbound and without memos.
- The chat and character getters retain the read as a baseline (16 chats per instance, least recently read evicted,
  cleared on unload) and the setters consume it once, so a change another writer made after the read survives; a write
  without a retained read diffs against the chat at the call. A setter captures the baseline at entry, before the
  `dbWrite` prompt, so a read made during the prompt cannot replace it.
- When a whole-chat diff would change or remove a message being generated (`assertUnlocked`), that chat's update is
  skipped with a warning; a reorder of unchanged messages while it generates drops only the order change.
- Generating-character and duplicate-id refusals: `applyPluginCharacter`/`applyPluginCharacters`; `removeChar` also
  refuses permanent deletion during generation.
