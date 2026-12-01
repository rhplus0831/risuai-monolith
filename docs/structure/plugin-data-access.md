# Plugins: Database, Character and Chat Reads and Writes

## Scope

- Owns the v3 host API's database, character and chat getters and setters, detached chat reads, and reconciliation of
  the chats a plugin hands back.
- For RPC, permissions, storage, hooks and `sendChat`, see [plugin sandbox](plugin-sandbox.md). For applying saved
  changes, see [chat store](chat-store.md#whole-chat-writers). Plugin authors use the
  [data API guide](../plugin-api/data.md#database-access).

## Files

- `src/ts/plugins/apiV3/v3.svelte.ts` supplies the accessors in `makeRisuaiAPIV3`. Look up `getDatabase`, `getChats`,
  `getChar`, `getChatFromIndex`, `setPluginDatabase`, `setPluginDatabaseLite`, `applyPluginDatabaseWithChats`,
  `applyPluginKey`, `pluginKeyOrder` and `warnRefused`.
- `src/ts/plugins/apiV3/detachedChatCache.ts` owns cache eligibility and invalidation. See `bodyCurrent` and
  `cachedDetachedChatsForRead`.
- `src/ts/storage/chatEdits.ts` supplies detached bodies through `readChatRefsDetached`.
- `src/ts/storage/snapshots.svelte.ts` supplies `buildDatabaseSubset`, `pluginCharacterList` and `pluginCharacterOrder`.
  Character indexes follow storage order with archived groups skipped. By-id reads such as `getChats` treat groups as
  missing. Known group ids are filtered out of `characterOrder` on read and write.
- The API uses the [active chat view](chat-store.md#chat-trash) for pages and totals, indexes, database snapshots and
  job callbacks. `getChats` refreshes its page on a `chatMembershipVersion` change. The detached read installs an
  accepted server trash mark before assembly or cache insertion. See `readSharedDetachedChats`.

## Flows

### Reads

- Full `getDatabase` character reads and nonempty `getChats` pages use `withChatsLoaded` inside hooks and
  `withDetachedDatabaseChats` outside hooks. A chat instance's fixed target outside a hook supplies context without
  switching the loading path. A fully held, current page skips the flush. Otherwise the tab flushes queued saves before
  reading detached bodies. Failed saves or detached reads fall back to loading while save admission still holds.
- A full `getDatabase` read captures character ids at entry. `buildDatabaseSubset` returns the surviving members and
  filters `characterOrder` to those ids when both keys are requested. A character synced during the read appears on the
  next call, when its chats can be prepared.
- The server projects each detached body using its saved memory mode or the saved global fallback. The tab checks that
  classification again before returning the copy. See `withDetachedDatabaseChats` for the retry and fallback rules and
  [structured memory](structured-memory/projection.md#a-plugins-read) for projection refreshes.
- `getDatabase(keys, { chats: "summaries" })` copies held metadata through `buildDatabaseSubset` without flushing,
  pinning or loading chats, even in hooks. Character setters strip `chatSummaries`. Full character copies from
  `getDatabase` and `getCharacterFromIndex` report the tab-selected `chatPage`. `getChar` and `getCharacter` use their
  hook or fixed chat when they have one.

### Writes

- Follow the [sandbox write gates](plugin-sandbox.md#invariants). Setters capture their scope and targets before the
  consent wait. The full database setter confirms eligible plugin entries before loading chats. Both database setters
  then apply synchronously through `applyPluginDatabase`. Its preflight refuses the whole call if a preset required by a
  forwarded key is gone. Ordinary validation refusals are per key.
- Database setters skip loading and reconciling omitted chats and lists that match at entry, even if a live edit arrives
  during consent. See `applyPluginDatabaseWithChats` for the match recheck and loading fallback. Character fields still
  apply. For an unchanged list, `chatPage` names the supplied chat id. With no list, it names the current active
  position.

## State

- Character records hold fields without chat bodies. `withChatsCopy` builds their legacy shape from the
  [chat store](chat-store.md#whole-chat-writers) and, for a detached read, copies supplied by the caller.
- `detachedChatCache.ts` holds reusable server copies for the tab. The body stays outside the installed chat store. See
  the module header for the revision checks and projection overlay.
- `pluginChatBaselines` belongs to each loaded API instance. `getChar`, `getCharacterFromIndex` and `getChatFromIndex`
  retain reads for the character and indexed chat setters. `getDatabase` and `getChats` leave this cache alone, and
  database setters reconcile against current chats when they apply a list that needs reconciliation.

## Coupling

- [Plugin sandbox](plugin-sandbox.md#invariants) owns the `dbWrite` grant and call context. See
  [chat instances](plugin-chat-instances.md#what-a-chat-instance-sees) for fixed targets and silent consent.
- [Chat store](chat-store.md#whole-chat-writers) turns handed-back chats into changes. The
  [binding contract](persistence.md#chat-binding) identifies the persisted fields plugins preserve.
- [Compatibility model-root writes](llm-requests.md#compatibility-model-root-writes) apply to database setters through
  `applyPluginKey` and `updateSettings`.
- [MCP](mcp.md#invariants) and the plugin API both route writes through mutation modules.
- [Live updates](live-updates.md#coupling) supplies the feed freshness signal used by `bodyCurrent`.

## Invariants

- Route new host setters through the owning mutation module. For chat writes, use `applyPluginCharacter`,
  `applyPluginCharacters` or `applyChatResult`.
- Index setters capture the visible `chaId` and owner before consent. `setChatToIndex` rechecks the captured chat's
  active membership before and after loading. Both character and chat setters refuse archived targets, and the character
  setter also refuses an archived payload. A group payload or id in a database setter refuses its `characters` key.
  `applyPluginCharacters` preserves archived groups.
- `reconcileCharacterChats` creates active chats for new ids. Supplied active chats can exchange slots and omitted or
  trashed chats keep theirs. A plugin can remove or replace a character through the character setters, so keep that
  behavior distinct from handing back its chat list, which leaves omitted chats in place.
- `setDatabase({ plugins })` applies confirmed new or changed API 3.0 entries. Omitted plugins stay installed.
  `setDatabaseLite` drops the key. A chat instance uses `declinePluginInstalls` and can still apply the other keys.
- `pluginPreservedChatKeys` keeps existing chat binding fields and `memos` through diffs and whole-chat replacement, and
  strips them from new chats. Full chat reads expose stored memos as read-only in `risuai.d.ts`.

## Recipes

- Follow the [v3 API recipe](plugin-sandbox.md#recipes) to add a getter or setter. For chat writes, use the mutation
  entrypoints in [Invariants](#invariants) and cover the appropriate held or detached path.

## Tests

- Focused: `pnpm --silent test:agent src/ts/plugins/apiV3`.
- `slow`: none.
- `e2e/pluginSandbox.spec.ts` covers detached database reads in a real browser
  ([sandbox tests](plugin-sandbox.md#tests)).
- `src/ts/storage/tests/storeBackedServer.ts` runs the real save adapter over the server store, including for
  `getDatabaseDetached.test.ts`.
- `hostApiChats.test.ts` acknowledges fixture writes and checks that getter flushes succeed. Read assertions alone can
  pass via the held-state fallback.

## Known Hazards

### Limitations

- Character indexes count visible characters, so a saved index can shift when a group is omitted. Resolve the character
  by `chaId`. Decision: owner, 2026-11-23 ([archived groups](characters-modules.md#archived-groups)).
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

- For the outside-hook page fallback, see `withHeldChatPage`. It loads the whole character when over the
  `PAGE_SINGLE_LOAD_MAX` budget. Held members stay pinned through the synchronous copy.
- Detached cache reuse requires a current feed and the exact held body revision. See `bodyCurrent`. A restore halt
  rejects the detached path, including the fully held page fast path.
- `getChatFromIndex` and `setChatToIndex` use `chatMemberPage` to resolve one nonnegative integer index to a chat id
  before loading. See each accessor's JSDoc for its refusal behavior.
- `setChar` omits a round-tripped context `chatPage`. The match is captured before consent so a concurrent reorder
  cannot turn it into a selection change.
- `takeChatRead` consumes only the retained read captured at setter entry. A read made during the prompt cannot replace
  that captured baseline. See `PLUGIN_CHAT_BASELINES_MAX` and `captureCharacterChatReads`.
- A plugin saves whole-chat changes through [whole-chat writers](chat-store.md#whole-chat-writers). Keep the
  `pluginPreservedChatKeys` invariant when adding a write path.
