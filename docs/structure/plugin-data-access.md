# Plugins: Database, Character and Chat Reads and Writes

## Scope

- Owns the v3 host API's database, character and chat getters and setters, detached chat reads, and reconciliation of
  the chats a plugin hands back.
- For RPC, permissions, hooks and `sendChat`, see [plugin sandbox](plugin-sandbox.md). For `pluginStorage`, see
  [plugin storage](plugin-storage.md). For applying saved changes, see [chat store](chat-store.md#whole-chat-writers).
  Plugin authors use the [data API guide](../plugin-api/data.md#database-access).

## Files

- `src/ts/plugins/apiV3/v3.svelte.ts` supplies the accessors in `makeRisuaiAPIV3`. Look up `getDatabase`, `getChats`,
  `getChar`, `getChatFromIndex`, `setPluginDatabase`, `setPluginDatabaseLite`, `applyPluginDatabaseWithChats`,
  `applyPluginKey`, `pluginKeyOrder` and `warnRefused`. Read tokens: `rememberCharacterReads`, `rememberChatRead`,
  `captureCharacterWrite`, `currentPluginRead` and `writeSafety`.
- `src/ts/plugins/apiV3/pluginReadBaselines.ts` retains the read baselines behind write tokens. See
  `rememberPluginRead`, `capturePluginRead`, `consumePluginRead`, `stripPluginReadTokens`, `takeDatabaseValue` and
  `PLUGIN_READ_TOKEN`. `pluginAllowsLegacyUnsafeWrites` in `shared/plugins.ts` reads the opt-in.
- `src/ts/plugins/apiV3/pluginGuardedWrites.ts` lists the values that need an agreement beyond `dbWrite` (`guards`) and
  finds the servers in Custom CSS and Chat HTML (`styleServers`).
- `src/ts/plugins/apiV3/detachedChatCache.ts` owns cache eligibility and invalidation. See `bodyCurrent` and
  `cachedDetachedChatsForRead`.
- `src/ts/storage/chatEdits.ts` supplies detached bodies through `readChatRefsDetached`.
- `src/ts/storage/snapshots.svelte.ts` supplies `buildDatabaseSubset`, `pluginCharacterList` and `pluginCharacterOrder`.
  Character indexes follow storage order with archived groups skipped. By-id reads such as `getChats` treat groups as
  missing. Known group ids are filtered out of `characterOrder` on read and write.
- The API uses the active chat view (`activeChatList`, `activeChatCount`, `isActiveChat`; see
  [chat store invariants](chat-store.md#invariants)) for pages and totals, indexes, database snapshots and job
  callbacks. `getChats` refreshes its page on a `chatMembershipVersion` change. The detached read installs an accepted
  server [trash mark](chat-checkpoints.md#chat-trash) before assembly or cache insertion. See `readSharedDetachedChats`.

## Flows

### Reads

- Character reads expose `oaiTTSConfig.credentialId`, never a TTS key. Character setters drop any incoming
  `oaiTTSConfig.apiKey` through `shared/characters.ts` `normalizeCharacter` in the tab and server.
- Reads of characters, chats, lore and cached translations capture their target, then ask for `db`. Denial gives `null`,
  `[]` for lists and the unchanged text for `parseRisuChat`. A full database read captures its character ids **after**
  consent. `buildDatabaseSubset` filters characters and `characterOrder` to surviving members. Inside hooks
  `withChatsLoaded` loads their active chats. Outside hooks `withDetachedDatabaseChats` flushes queued saves before
  reading unloaded bodies. Failed saves or detached reads fall back to loading while save admission still holds.
- `getChar`, `getCharacter` and `getCharacterFromIndex` capture one id before yielding and use the same loading paths.
  If all its active chats are held in full, they use `withChatsLoaded` without a flush. A chat instance's fixed target
  supplies context outside a hook without switching the loading path.
- `getChats` limits reads to the requested page at any size. Inside hooks and on fallback, `withHeldChatPage` pins the
  page and loads missing or partial members in batches. Outside hooks `withDetachedDatabaseChats` uses a page selector
  and skips the flush for a fully held, current page. Empty pages need no chat reads.
- A chat the tab holds only as a window (`chatWindow`) is loaded whole into the tab before any copy, inside and outside
  hooks (`chatsLoaded`, `ensureChatLoaded`). Assembly rechecks for windows opened during a detached read or projection
  refresh, including windows missing only metadata. A job's chat is loaded whole while a plugin could run during the
  job. See [selection](chat-store.md#selection) for windows and `loadJobTarget`.
- Full character and chat copies carry a `__risuReadToken` from `rememberCharacterReads` or `rememberChatRead`. This
  covers `getDatabase`, `getChats`, `getChar`, `getCharacter`, `getCharacterFromIndex` and `getChatFromIndex`. A
  character's baseline also maps its chats' tokens. Held copies receive tokens directly. Shared detached bodies get a
  private top level for the token before sandbox RPC copies the result. A summaries read gets a character token that
  authorizes no chat write.
- The server projects each detached body using only its saved `memoryMode` (no global fallback). The tab checks that
  classification again before returning the copy. See `withDetachedDatabaseChats` for the retry and fallback rules and
  [structured memory](structured-memory/projection.md#a-plugins-read) for projection refreshes.
- `hideOtherPluginSettings` empties the `realArg` of other plugins' rows and drops their entries of
  `_ownedPluginStorage` from a database read. On a write `mergeOwnPluginStorageEntries` takes those entries from the
  stored record, and a confirmed update of another plugin keeps its stored values (`applyPluginKey`). A key inside a
  tool server's address stays readable.
- `getDatabase(keys, { chats: "summaries" })` copies held metadata through `buildDatabaseSubset` without flushing,
  pinning or loading chats, even in hooks. Character setters strip `chatSummaries`. Full character copies from
  `getDatabase` and `getCharacterFromIndex` report the tab-selected `chatPage`. `getChar` and `getCharacter` use their
  hook or fixed chat when they have one.

### Writes

- Follow the [sandbox write gates](plugin-sandbox.md#invariants). Setters capture scope and targets before consent.
  Characters, plugins and the [storage snapshot](plugin-storage.md#flows) have separate checks.
- `settledDatabaseKeys` compares settings, collections and individual custom keys once, after the last wait of a
  database setter: with the `getDatabase` read the object came from, else with the values at the call. A newer value
  stays. A key handed back as it was read is left out, `personas` and `modules` merge by entry if they came from a read,
  and other keys are reported as conflicts. A changed persona list also blocks a newly chosen `selectedPersona` that
  came without its list.
- `selectedPersona` is read as the index of the persona in use, which can be the open chat's own, but selects one for
  the whole client. An index handed back as it was read, with its list, therefore means the persona this client had
  selected at the read (`persona` in `PluginDatabaseRead`).
- `factory.ts` carries the token of a database read (`PLUGIN_DATABASE_READ`) over RPC, and a spread copy keeps it.
  Preset keys go to the presets of the read. The plugin's own writes are no newer edits to its other reads
  (`ownDatabaseWrite`), except in the two merged lists.
- The full setter confirms plugin installs before loading chats. Both database setters then call `applyPluginDatabase`
  synchronously. A missing preset required by a forwarded key refuses the whole call. Ordinary validation refusals are
  per key. `pluginKeyOrder` applies the storage snapshot first, then ordinary keys, then `characterOrder` and finally
  `selectedPersona`, so the index uses the resulting list.
- Database setters skip loading and reconciling omitted chats and lists that match at entry, even if a live edit arrives
  during consent. See `applyPluginDatabaseWithChats` for the match recheck and loading fallback. Character fields still
  apply. For an unchanged list, `chatPage` names the supplied chat id. With no list, it names the current active
  position.
- Single-character setters skip omitted chats and unchanged lists with the same membership and valid read baselines,
  even after eviction. See `unchangedCharacterChats` for comparisons and the legacy fallback. A single-character getter
  retains the server revision of each detached chat so `chatWriteBaseline` can allow message reordering after loading
  only if the revision and body still match and there is no outstanding work. Detached `getDatabase` and `getChats`
  copies lack that revision and cannot authorize a message reorder.
- A save that lets a voice reach a new address, sends a key somewhere new, turns on Low Level Access, changes scripts
  that have it or adds a tool server needs an agreement of its own, with or without `allowLegacyUnsafeWrites`.
  `askGuardedChanges` asks before plugin installs and chat loading. Where nothing waits any more,
  `PluginWriteSafety.leaveOut` puts back what has no Yes, names it in `conflicts` and leaves the read token unused. One
  save uses up a Yes (`agreedChanges`), except for scripts, where it lasts until the page is loaded again.
- A No to such a question is kept like a [refused permission](plugin-sandbox.md#state), under the record and field. In
  modules and personas `withoutGuardedEntries` leaves the change out before the merge, so the rest of the entry can
  merge, and checks again after it.
- Every device requests the addresses in Custom CSS and Chat HTML, and an address can carry text. So `leaveOutStyles`
  asks for each server that a save adds to them. It is the permission that the plugin's own requests to the server need
  (`fetch_<host>`), so a later save asks nothing. Without a Yes, or with an address that the app cannot read, the
  setting keeps its text and `conflicts` names it.
- No question is needed for the servers in the stored text, those in a text that this script has saved over since the
  page was loaded, and the font servers of `shared/cssImportPolicy.ts`. Nor is one for an address in Chat HTML with CBS
  in it, which [never loads](cbs-rendering/display.md#invariants).
- Character setters refuse a payload whose `chaId` differs from the captured target, and `setChatToIndex` refuses a
  `chat.id` other than the captured member. No opt-in lifts this.
- Setters capture supplied tokens before consent and strip them before validation. A token authorizes a write only when
  it is retained at setter entry (`capturePluginRead`; a read made or evicted during consent changes nothing), and when
  it is still unused, issued by this API instance, and matches the target, epoch and owner (`currentPluginRead`).
  Character fields merge through `reconcileCharacterFields`. Consumption is per read. A chat applied cleanly can consume
  its token even when a sibling conflict leaves the character token usable.
- A chat with its own read reconciles under the strict `PluginChatConflictPolicy` of
  [whole-chat writers](chat-store.md#whole-chat-writers), with or without the opt-in. Without `allowLegacyUnsafeWrites`,
  a character's whole chat list and `setChatToIndex` are strict too (`strict: !legacy` and
  `strict: !!read || !legacyUnsafeWrites()` in `v3.svelte.ts`).
- Unless the plugin has `allowLegacyUnsafeWrites`, field writes and `setChatToIndex` without a valid token are blocked,
  existing chats without their own read are skipped (a new chat id is still created), and a character omitted from a
  `characters` list stays. With or without the opt-in, a character or chat that carried a token and is gone is not
  recreated. Each block warns in the console; the first per plugin name in a session shows a toast
  (`unsafeWriteNotices`).
- With `options`, setters return `PluginWriteResult` after the consent and identity checks. A token block in
  `setChatToIndex` returns `{ applied: false, conflicts: [warning] }`, matching character setters; without `options`, it
  returns `undefined`. The warning is `chat <id>: a valid, unused read token is required`.

## State

- Character records hold fields without chat bodies. `withChatsCopy` builds their legacy shape from the
  [chat store](chat-store.md#whole-chat-writers) and, for a detached read, copies supplied by the caller.
- `detachedChatCache.ts` holds reusable server copies for the tab. The body stays outside the installed chat store. See
  the module header for the revision checks and projection overlay.
- `pluginReadBaselines.ts` keeps a read keyed by token and owned by the API instance that read it (`readOwner` in
  `makeRisuaiAPIV3`), under one byte budget across instances that evicts the oldest reads. `rememberPluginRead` keeps
  nothing for an unopened or revoked instance or for a read larger than the whole budget; its token authorizes no write.
  An unload callback revokes that instance's reads (`revokePluginReads`). Database reads (`PluginDatabaseRead`) hold
  only hashes and ids, outside that budget: the newest 500 of each instance, where a save makes its read the newest one
  again.
- `capturePluginRead` shares an immutable identity and builds the frozen snapshot on first use. Unchanged chat lists can
  consume each supplied chat's read without parsing its body.

## Coupling

- [Plugin sandbox](plugin-sandbox.md#invariants) owns the `dbWrite` grant and call context. See
  [chat instances](plugin-chat-instances.md#what-a-chat-instance-sees) for fixed targets and silent consent. Its
  [State](plugin-sandbox.md#state) says how `allowLegacyUnsafeWrites` is set and kept out of `setDatabase` input.
- [Chat store](chat-store.md#whole-chat-writers) turns handed-back chats into changes. The
  [binding contract](chat-metadata.md#chat-binding) identifies the persisted fields plugins preserve.
- [Compatibility model-root writes](llm-requests.md#compatibility-model-root-writes) apply to database setters through
  `applyPluginKey` and `updateSettings`.
- [MCP](mcp.md#invariants) and the plugin API both route writes through mutation modules.
- [Live updates](live-updates.md#coupling) supplies the feed freshness signal used by `bodyCurrent`.

## Invariants

- Route new host setters through the owning mutation module. For chat writes, use `applyPluginCharacter`,
  `applyPluginCharacters` or `applyChatResult`.
- A key in `allowedDbKeys` (`plugins.svelte.ts`) whose text goes into the page as CSS or HTML belongs in
  `styleSettings`, unless the page closes its files (`closeRemoteMedia`).
- Index setters capture the visible `chaId` and owner before consent. `setChatToIndex` rechecks the captured chat's
  active membership before and after loading. Both character and chat setters refuse archived targets, and the character
  setter also refuses an archived payload. A group payload or id in a database setter refuses its `characters` key.
  `applyPluginCharacters` preserves archived groups.
- `reconcileCharacterChats` creates active chats for new ids. Supplied active chats can exchange slots and omitted or
  trashed chats keep theirs. Database setters can remove omitted characters only with the legacy unsafe-write opt-in;
  character setters preserve the captured identity. Handing back a chat list leaves omitted chats in place.
- `setDatabase({ plugins })` applies confirmed new or changed API 3.0 entries. `handlePluginInstallViaPlugin` and
  `applyPluginKey` recheck the installed script after confirmation and at apply. Omitted plugins stay installed.
  `setDatabaseLite` drops the key. A chat instance uses `declinePluginInstalls` and can still apply the other keys.
- `pluginPreservedChatKeys` keeps existing chat binding fields, `memos`, and the version pin `characterVersionId`
  through diffs and whole-chat replacement, and strips them from new chats. Full chat reads expose stored memos as
  read-only in `risuai.d.ts`. Plugin character reads and writes stay on the stored record (the head), whatever version a
  chat is pinned to; only the `chatOutput` listener's speaker copy is the
  [job chat's card](network-jobs.md#job-callbacks).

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
- `src/ts/plugins/apiV3/pluginReadBaselines.test.ts` drives the read store directly: capture, consumption, revocation,
  eviction order and oversized reads.
- `hostApiChats.test.ts` acknowledges fixture writes and checks that getter flushes succeed. Read assertions alone can
  pass via the held-state fallback.
- `v3SetDatabase.test.ts` holds consent prompts and chat loads open to test concurrent changes.

## Known Hazards

### Limitations

- Character indexes count visible characters, so a saved index can shift when a group is omitted. Resolve the character
  by `chaId`. Decision: owner, 2026-11-23 ([archived groups](characters-modules.md#archived-groups)).
- A chat copy without a read token, written back in a chat list, can recreate a permanently deleted or purged chat as
  active. A copy with a token, or an id in its character's read order, is refused. A chat still in the trash stays
  there. Decision: owner, 2026-11-22 (tracking every id a plugin read costs extra bookkeeping for a rare write).
- A plugin setter's non-null section value is not normalized on the writing tab: the server normalizes its copy, but the
  batch answer carries revisions only, so the tab keeps the value until reread or a live update. Decision: accepted
  mirror-normalization limit in [persistence](persistence.md#known-hazards).
- A plugin call that adds a character and also passes `characterOrder` without the new id: the order is written after
  the add and overwrites the add's repair, so the id is missing from the order until the next `checkCharOrder`.
  Decision: [`pluginKeyOrder`](../../src/ts/plugins/apiV3/v3.svelte.ts).

### Gotchas

- Detached cache reuse requires a current feed and the exact held body revision. See `bodyCurrent`. A restore halt
  rejects the detached path, including the fully held page fast path.
- `getChatFromIndex` and `setChatToIndex` use `chatMemberPage` to resolve one nonnegative integer index to a chat id
  before loading. See each accessor's JSDoc for its refusal behavior.
- `setChar` omits a round-tripped context `chatPage`. The match is captured before consent so a concurrent reorder
  cannot turn it into a selection change.
- A token whose read was evicted, or never retained because the read exceeded the budget, authorizes nothing. The write
  is blocked as if unread unless the plugin opted into unsafe writes.
