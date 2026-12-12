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
  `rememberPluginRead`, `capturePluginRead`, `consumePluginRead`, `stripPluginReadTokens` and `PLUGIN_READ_TOKEN`.
  `pluginAllowsLegacyUnsafeWrites` in `shared/plugins.ts` reads the opt-in.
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
- Full `getDatabase` character reads use `withChatsLoaded` inside hooks and `withDetachedDatabaseChats` outside hooks.
  `getChar`, `getCharacter` and `getCharacterFromIndex` use the same paths for one character. If the tab already holds
  every active chat in full, these three getters use `withChatsLoaded` without a flush.
- Nonempty `getChats` pages use `withHeldChatPage` in loading mode inside hooks and `withDetachedDatabaseChats` with a
  page selector outside. A chat instance's fixed target outside a hook supplies context without switching the loading
  path. A fully held, current page skips the flush. Otherwise the tab flushes queued saves before reading detached
  bodies. Failed saves or detached reads fall back to loading while save admission still holds.
- A chat the tab holds only as a window (`chatWindow`) is loaded whole into the tab before any copy, inside and outside
  hooks (`chatsLoaded`, `ensureChatLoaded`). Assembly rechecks for windows opened during a detached read or projection
  refresh, including windows missing only metadata. A job's chat is loaded whole while a plugin could run during the
  job. See [selection](chat-store.md#selection) for windows and `loadJobTarget`.
- A full `getDatabase` read captures character ids at entry. See `buildDatabaseSubset` for membership and
  `characterOrder` filtering.
- Full character and chat copies carry a `__risuReadToken` from `rememberCharacterReads` or `rememberChatRead`. This
  covers `getDatabase`, `getChats`, `getChar`, `getCharacter`, `getCharacterFromIndex` and `getChatFromIndex`. A
  character's baseline also maps its chats' tokens. Held copies receive tokens directly. Shared detached bodies get a
  private top level for the token before sandbox RPC copies the result. A summaries read gets a character token that
  authorizes no chat write.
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
- Single-character setters skip omitted chats and unchanged lists with the same membership and valid read baselines,
  even after eviction. See `unchangedCharacterChats` for comparisons and the legacy fallback. A single-character getter
  retains the server revision of each detached chat so `chatWriteBaseline` can allow message reordering after loading
  only if the revision and body still match and there is no outstanding work.
- Character setters refuse a payload whose `chaId` differs from the captured target, and `setChatToIndex` refuses a
  `chat.id` other than the captured member. No opt-in lifts this.
- Setters capture supplied tokens before consent and strip them before validation. A token authorizes a write only when
  it is retained at setter entry (`capturePluginRead`; a read made or evicted during consent changes nothing), and when
  it is still unused, issued by this API instance, and matches the target, epoch and owner (`currentPluginRead`).
  Character fields then merge against the read through `reconcileCharacterFields`. A clean apply consumes the token. A
  refusal or conflict leaves it usable.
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
  An unload callback revokes that instance's reads (`revokePluginReads`).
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
- Index setters capture the visible `chaId` and owner before consent. `setChatToIndex` rechecks the captured chat's
  active membership before and after loading. Both character and chat setters refuse archived targets, and the character
  setter also refuses an archived payload. A group payload or id in a database setter refuses its `characters` key.
  `applyPluginCharacters` preserves archived groups.
- `reconcileCharacterChats` creates active chats for new ids. Supplied active chats can exchange slots and omitted or
  trashed chats keep theirs. Database setters can remove omitted characters only with the legacy unsafe-write opt-in;
  character setters preserve the captured identity. Handing back a chat list leaves omitted chats in place.
- `setDatabase({ plugins })` applies confirmed new or changed API 3.0 entries. Omitted plugins stay installed.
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

- `withHeldChatPage` serves the hooked `getChats` page and the outside-hook page fallback. It loads only missing page
  members. See its JSDoc for batching and attempts. Held members stay pinned through the synchronous copy.
- Detached cache reuse requires a current feed and the exact held body revision. See `bodyCurrent`. A restore halt
  rejects the detached path, including the fully held page fast path.
- `getChatFromIndex` and `setChatToIndex` use `chatMemberPage` to resolve one nonnegative integer index to a chat id
  before loading. See each accessor's JSDoc for its refusal behavior.
- `setChar` omits a round-tripped context `chatPage`. The match is captured before consent so a concurrent reorder
  cannot turn it into a selection change.
- A token whose read was evicted, or never retained because the read exceeded the budget, authorizes nothing. The write
  is blocked as if unread unless the plugin opted into unsafe writes.
- A plugin saves whole-chat changes through [whole-chat writers](chat-store.md#whole-chat-writers). Keep the
  `pluginPreservedChatKeys` invariant when adding a write path.
