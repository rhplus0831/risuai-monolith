# Transform Cache Stability and Compression (2026-12-03)

Status: planned; audited 2026-12-03
([report](../reports/audits/plan-runner/transform-cache-stability-2026-12-03.md)); landed: 1 (8e24db761), 2 (8040a2e08), 3 (0f895693f), 4 (bc04e900e), 5 (8d7fb7fd2).

Sources: owner's 2026-12-03 localhost observation (`POST /api/transform` returning `Content-Type: application/json`,
`Content-Length: 338318` uncompressed, `3.18 s` server wait, and `cached: false` on every message across
`open chat → home → reload → reopen`), [server-generation.md](../structure/server-generation.md),
[cbs-rendering.md](../structure/cbs-rendering.md), [scripts-triggers.md](../structure/scripts-triggers.md),
[plugin-sandbox.md](../structure/plugin-sandbox.md), and a direct read of the cited files on `dev` at `6e296b592`.

## Goal

Eliminate spurious `POST /api/transform` cache invalidation and uncompressed payload transfer so revisiting or
reloading an unchanged chat hits the server cache and avoids multi-second recomputation, while shortening
legitimate cache misses:

- **Response compression:** serve `/api/transform` and `/api/transform/continue` 200 JSON responses through
  `compressedJson` (`zstd` / `gzip` above `COMPRESS_MIN_BYTES`), matching `/api/resources/*` and
  `/api/structured-memory/*`.
- **Deterministic inputs and narrowed key scope:** stop page reloads, unrelated UI preferences, and edits to
  inactive modules/presets/personas from invalidating every cached transform entry (fallback `blob:` asset URLs
  stay as they are; see Limitations).
- **Runtime read-set guards:** decouple `viewport`, `browserLanguage`, `chatRevision`, and unread `scriptstate` /
  global variables from the primary cache key so only messages whose server stages actually read a changed input
  recompute (tab plugin handlers are keyed by D2's fingerprint; see Limitations).
- **Faster misses:** eliminate per-message `RegExp` recompilation and duplicate batch setup work on genuine misses.
- **Optional persistence (Wave 2):** persist confirmed client transform results in IndexedDB (`transformResults.ts`)
  so reloads retain `knownKey` for `same` confirmations, and tune server cache bounds.

Out-of-scope items are recorded under **D7** for [deferred-work.md](../backlog/deferred-work.md).

## Workflow

Slice sizes map to workflows as in today's plans: _small_ → `opus-lite`, _hard_ → `opus-workflow`.

One slice is one session and one commit. Identifiers are the anchors; re-verify each cited location before
editing (`STRUCTURE.md` protocol step 5). Audit decisions against the code before scheduling a `plan-runner`
run (`docs/plan/README.md`).

## Decisions

Defaults below apply unless the owner overrides them before the run starts.

- **D1. Compress 200 transform responses with `compressedJson`; leave error responses uncompressed.**
  - In `server/src/routes/transform.ts`, `answer` returns `compressedJson(c, await run(body, c.req.raw.signal))`
    instead of `c.json(...)`. Error status responses (400/404/409/412/503) remain plain `c.json(...)`.
  - Inherits `COMPRESS_MIN_BYTES` (32 KiB), `Vary: Accept-Encoding`, and `zstd` / `gzip` level-1 encoding from
    `server/src/http/compressedJson.ts` with no client protocol changes.
  - Also add `Cache-Control: no-store` on `TRANSFORM_PATHS` for consistency with other API routes (POST answers
    are not browser-cached, and `no-store` prevents intermediary caching of private chat content).

- **D2. Make `handlers` deterministic across reloads.**
  - In `src/ts/parser/transformClient.ts`, `handlerSet` (`:122`, `:128`) currently prefixes `handlers` with a
    per-tab random `documentNonce = uuidv4()`, guaranteeing a server cache miss on reload for every target of a
    mode whose `pluginHooks[mode]` list is non-empty (a plugin registered an `editdisplay` or `editprocess`
    script handler). The server key includes `handlers` (`server/src/prompt/transform.ts:529`) because a miss
    runs the tab's hooks through the continuation protocol (`transform.ts:805`,
    `transformClient.ts:658`) and caches their output.
  - Replace the random nonce for owned plugin hooks with a deterministic fingerprint over the ordered hooks of
    the requested mode: per hook, the owning plugin's name, a digest of its loaded script content (not only its
    declared version, which can stay the same when the script changes), a digest of that plugin's current
    argument values as read live (`src/ts/plugins/plugins.svelte.ts:541`, `v3.svelte.ts:3773`), and the hook's
    ordinal within the plugin. No session counter: a counter restarts at 0 on reload and would select a result
    computed under other arguments. Fall back to `documentNonce` only if a hook with no recorded owner is
    present in `pluginHooks[mode]`. Extend the existing `recordHookOwner` (`src/ts/plugins/pluginHooks.ts:94`,
    today an opaque instance owner registered at `v3.svelte.ts:3324`) with this metadata, without leaking
    private plugin internals to `shared/`. What the fingerprint does not cover is under Limitations. The
    fingerprint and the handlers' input text are all the cache knows about a handler: D3 and D4 do not track
    what a handler reads in the tab, and CBS a handler returns is evaluated by the server after the handlers
    (`server/src/prompt/transform.ts:188`), where D4 tracks it.
  - Fallback `blob:` asset URLs stay as they are. On a page without a controlling service worker,
    `ParseMarkdown` substitutes per-document `blob:` URLs into the pre-transform source
    (`src/ts/parser/parser.svelte.ts:764`, `:811`, sent at `:1153`), and display regex scripts can match on
    them (`shared/scripts/regex.ts:167`), so swapping them for logical tokens would change what imported
    scripts see. The controlled path already sends stable `/api/asset/...` URLs
    (`src/ts/globalApi.svelte.ts:201`), and a fallback `blob:` URL is stable within a tab per retained asset
    (`globalApi.svelte.ts:154`, `:587`), so only a reload or a blob eviction changes it (see Limitations).

- **D3. Replace whole-record/collection revisions in `baseKey` with display-relevant projections.**
  - `server/src/prompt/displayKinds.ts` currently includes whole revisions for 12 `keep` kinds, causing
    unrelated edits (e.g., theme/font/layout changes in `ui`, or editing an unused module/preset/persona) to
    invalidate all chats.
  - `ui`: hash only the fields actually read by display transforms (`language`, `jailbreakToggle`,
    `dynamicAssetsEditDisplay`) instead of the whole `ui` revision. Other `ui` fields that shape the tab's
    pre-transform source (image visibility, asset width; `src/ts/parser/parser.svelte.ts:734`) stay covered by
    the target's source hash (`transform.ts:550`).
  - `secrets`, `llmSecrets`, `memoryTranslateMedia`: include in the key only when `dynamicAssetsEditDisplay` is
    enabled (and relevant dynamic-asset embeddings can run); omit otherwise.
  - `modules`, `presets`, `personas`, `modelPresets`, `modelProfiles`: scope key inputs to the records actually
    selected for the target chat, hashing each selected record whole (no per-field projection in this plan).
    Selection follows the current resolution: modules from global enablement, chat links, character links,
    preset `moduleIntergration` (by id or namespace), and the bound persona's linked and embedded modules, in
    catalog order with stored-module precedence (`server/src/jobs/cbsHost.ts:326`, `:353`); the
    bound/effective preset and model preset; the whole effective display persona resolved from
    `request.context.personaId` (`displayScope.ts:318`, read by CBS through `scope.effectivePersona`,
    `cbsHost.ts:203`, `:263`), including the fallback used when the chat's binding is unset or gone
    (`server/src/jobs/chatBinding.ts:60`), and separately the bound persona where module resolution and
    admission use it; and both the main and the sub model profile the
    model preset selects (`shared/sections.ts:443`; `{{axmodel}}` reads `subModel`,
    `shared/cbs/registry.ts:708`). The key also keeps what decides binding admission
    (`displayScope.ts:293`), so a request that would now be refused does not hit.
  - Preserve the `cachedResults` zero-load fast path in `server/src/prompt/transform.ts`. These collections are
    singleton resource records with one revision per collection (`server/src/data/kinds.ts:159`, `:263`;
    `resourceStore.ts:3816`), so memoize per-member digests by `(kind, collection revision, member id)` in
    `displayScope.ts`, as `resolveIdentities` does for characters (`displayScope.ts:190`): an unchanged
    collection revision answers from the memo, and a changed one recomputes the selected members' digests once.

- **D4. Split server result caching into a stable key plus a runtime read-set guard.**
  - Today `baseKey` includes `chatRevision`, `request.client.viewport`, `request.client.browserLanguage`, and the
    full chat `scriptstate` / `GLGlobalVariables` digest. Any new message, window resize (including opening
    DevTools), or unrelated variable update invalidates every message in the chat.
  - Move `viewport`, `browserLanguage`, `chatRevision`, `scriptstate`, and `globalChatVariables` out of the
    primary lookup key (`stableKey`) and into a per-entry **ReadGuard** recorded during execution:
    - Attach an optional lightweight `DisplayReadTracker` to the transform run, propagated through
      `server/src/jobs/runSetup.ts` (`:332`) into every reader stage. It records `readViewport`,
      `readBrowserLanguage`, `readTranscript`, `scriptStateKeys` (exact keys, or `"all"`), `globalVarKeys`
      (exact keys, or `"all"`), and `volatile`.
    - Its readers are a closed inventory, and a server stage or binding outside it marks the broad flags
      whenever it runs:
      - CBS host accessors (`server/src/jobs/cbsHost.ts`): `getViewport()` sets `readViewport`,
        `getBrowserLanguage()` sets `readBrowserLanguage` (`:315`); scalar variable and calculator reads
        (`:228`, `:283`) record their keys.
      - CBS registry macros that read the chat object handed through `getDatabase()`
        (`shared/cbs/evaluator.ts:746`): `{{previous_chat_log}}` (`shared/cbs/registry.ts:1252`),
        `{{lastmessage}}`, `{{lastmessageid}}` (`:791`), `{{pick}}` and `{{rollp}}` (seeded by transcript
        length, `:2248`, `:2313`), and `{{role}}` when the supplied conditions do not answer it (`:719`) set
        `readTranscript`. Clock and random macros (`{{random}}`, `{{roll}}`, `{{randint}}`, `{{dice}}`,
        `{{time}}`, `{{date}}`, `{{isotime}}`, `{{isodate}}`, `{{unixtime}}`; `:543`, `:2016`) set `volatile`.
        A registry macro that reads the chat object and is not inventoried sets `readTranscript`.
      - Lua (`server/src/lua/bindings.ts`, `server/src/lua/runtime.ts`): `getChatMain`, `getChatData`,
        `getChatRole`, `getChatLength`, `getFullChatMain`, `getRecentChatsMain`, `getCharacterLastMessage`,
        `getUserLastMessage` (`bindings.ts:1523`, `:1891`), and the `getChat` / `getFullChat` wrappers
        (`runtime.ts:230`) set `readTranscript`; `getChatVar`, `getState` (`runtime.ts:382`), and
        `setChatVarChanged` (its return value reveals the previous value, `bindings.ts:1498`, `:643`) record the
        chat-variable key; `getGlobalVar` records the global key; the clock and date functions and the
        standard `math.random` left available to display Lua (`runtime.ts:182`, `:563`)
        (`runtime.ts:173`) set `volatile`.
      - Native display triggers (`server/src/prompt/triggers.ts`): a direct `chat.scriptstate` read (`:560`,
        reached by a `v2SetDisplayState` variable operand at `:1547`) records its key, or sets
        `scriptStateKeys = "all"` where the key is not known; `v2Random` (`:1175`) sets `volatile`.
      - `runScriptTail` (`server/src/prompt/scripts.ts`): `@@repeat_back` (`:320`) sets `readTranscript`;
        regex replacement CBS re-enters the CBS host (`:262`) and is covered there.
      - A key that the target's own Lua writes and then reads is still recorded as a read of the stored value.
      - _(new)_ The tab's plugin handlers are not a reader in this inventory and set no flag: their entries are
        told apart by D2's `handlers` fingerprint (see Limitations). A two-call target's tracker belongs to its
        snapshot run (`server/src/prompt/transform.ts:954`), so its guard holds the reads of the stages before
        the handlers and of `runScriptTail` after them (`:961`), including CBS in a handler's returned text.
    - Preserve today's conservative contract for `volatile`: volatile results remain valid within the same
      `chatRevision` (or bypass cross-turn reuse) and still honor `noCache` / Re-render.
  - Store guarded entries in `server/src/prompt/transformCache.ts` under `stableKey` (supporting a small bounded
    variant list per `stableKey`, e.g. up to 4 guard snapshots, so two tabs at different viewports do not thrash
    each other when a bot reads `viewport`). On lookup, an entry matches iff every dependency recorded in its
    `ReadGuard` equals the current request/chat value (`chatRevision` checked only when `readTranscript` or
    `volatile` is set; `viewport` checked only when `readViewport` is set; only recorded `scriptStateKeys` /
    `globalVarKeys` compared).
  - **Key identity for `knownKey` / `same`:** compute `result.key = sha256(canonical([stableKey, guardDigest]))`
    so `partitionKnownResults` (`server/src/prompt/transform.ts:164`) keeps today's contract: the key
    identifies the inputs and the recorded dependencies, not one cached output (`shared/transform.ts:61`; see
    Limitations).
  - **Soundness invariant:** any untracked or fallback server reader path must mark the broadest conservative flag
    (`readTranscript = true`, `scriptStateKeys = "all"`, `globalVarKeys = "all"`) so a missing hook can never
    produce a false cache hit.
  - _(Refinement boundary)_ Narrowing "is last message" checks (`chatIndex === totalMessages - 1`) apart from
    full `readTranscript` is a good follow-up if measurements after Slice 3 show last-message bots still
    thrashing on every turn; keep Slice 3 focused on the core read-set tracker first.

- **D5. Speed up genuine cache misses without altering output parity.**
  - In `shared/scripts/regex.ts`, replace the uncached `new RegExp(input, flag)` in `runRegexScripts` (`:113`,
    compiled at `:172`; flags sanitized at `:139`) with a bounded module-level LRU `RegExp` compilation cache
    keyed by `(flag, input)`. A cached object is lent to one active use at a time: a nested call that needs
    the same pattern while an outer use is still running (an `applyEffect` or `repeatBackSource` call that
    re-enters before the outer match ends) compiles a fresh instance, so no `g`/`y` `lastIndex` state leaks
    between uses; `lastIndex` is reset to 0 when an object is lent.
  - In `server/src/prompt/transform.ts`, profile `prepare` / `head` / `tail` across a 30-message miss batch and
    hoist only what the profile shows to be costly among the immutable per-request structures (script and
    module preparation in `server/src/jobs/runSetup.ts:213`, `:477`), while keeping each target's own
    `scriptstate` copy, run state, `scriptCache`, and `assetMatches` isolated.

- **D6. Optional Wave 2: Epoch-fenced IndexedDB persistence for client `transformResults.ts` and tuned server cache bounds.**
  - Persist `src/ts/parser/transformResults.ts` confirmed entries in an IndexedDB database of their own. Borrow
    `bootCache.ts`'s atomic transactions, generation fences, format check, and failure fallback
    (`src/ts/storage/bootCache.ts:534`); `bootCache.ts` itself has no epoch and no stored-entry LRU, so the
    transform store records the epoch it was written under and takes its budget from the in-memory limits of
    `transformResults.ts` (2,048 entries / 8 MiB, `:11`). Clear it through the existing epoch path
    (`src/ts/storage/resourceClient.ts:120`, also reached from feed hello and epoch frames,
    `src/ts/network/eventFeed.ts:491`), and on hydration drop entries whose stored epoch differs from the boot
    epoch (`resourceSync.svelte.ts:1347`). Only replacing an established epoch clears the store; establishing
    the boot epoch on a reload does not. Never store emotions or pending/unconfirmed text.
  - On reload, `transformClient.ts` hydrates `knownKey` from persisted entries so stable server cache hits answer
    with compact `same` confirmations instead of re-downloading transformed HTML/text, and `ChatBody` can display
    provisional text immediately while confirmation is in flight.
  - Review and raise `server/src/prompt/transformCache.ts` default limits (currently 512 entries / 16 MiB) with
    explicit byte accounting if multi-chat switching still triggers avoidable evictions.

- **D7. Measurements and explicit deferrals (out of scope).**
  - Record before/after measurements (TTFB, transfer bytes, `cached`/`same` rates across reload reopen,
    resize/UI change, and post-turn reopen) in `docs/reports/measurements/server/`.
  - Explicitly deferred to [deferred-work.md](../backlog/deferred-work.md):
    1. Two-step `knownKey` upload elision (omitting `targets[].source` on `POST /api/transform` when the server
       can verify by `messageId` + `knownKey`).
    2. SQLite-backed server transform cache persistence across server process restarts (revisit only if post-Slice-4
       cold-start latency remains noticeable).
    3. Moving server CBS evaluation off the main thread into workers (already tracked as a separate design in
       [server-generation.md](../structure/server-generation.md#limitations)).
  - The owner's observation does not show which key component changed: the reload misses are best explained by
    the document nonce when display hooks exist (D2), and a plain home → reopen does not regenerate the nonce.
    Candidates for the reopen misses are a write to `ui`, a collection, or the chat's revision or metadata (D3,
    D4), a changed viewport or pre-transform source (`src/ts/parser/transformClient.ts:975`,
    `src/lib/ChatScreens/Chat.svelte:1272`), and eviction; none is established. Slice 1's synthetic measurement
    identifies only its own changing input; the owner's own reproduction is a manual check.
    Sub-100 ms server wait on a warm reopen is an acceptance target, not a measured result.

## Limitations

- **Plugin handler output outside the fingerprint (D2, D3, D4).** The cache knows a tab `editdisplay` /
  `editprocess` handler only through its input text and D2's fingerprint (owning plugin, script digest, own
  argument values, order). A handler whose output also depends on what it reads in the tab (plugin storage,
  `src/ts/plugins/apiV3/v3.svelte.ts:3051`; the clock or closure state; another plugin's arguments; the color
  scheme or text theme, `:3716`, `:3757`; chat data, variables, viewport or language read through `getChar`,
  `getDatabase` or an in-handler `parseRisuChat`, `src/ts/parser/parser.svelte.ts:1644`) may have its
  cached result reused after that input changes, across reloads, new messages, tabs and devices, while the
  other key components and guards match and the entry stays cached: until the message is re-rendered, the
  plugin's script or arguments change, another input changes, or the entry is evicted (a hook with no recorded
  owner keeps today's per-document isolation). Today the same holds within one document, but a reload, a new
  message, a resize or any `ui` write made the next transform request miss. It occurs only with such a plugin; nothing
  stored is lost. The user recovers with Re-render, which is per message (`src/lib/ChatScreens/Chat.svelte:2306`);
  a plugin author avoids it by keeping an output-shaping preference in an argument, which stays writable during a
  transform (`docs/plugin-api/hooks.md:51`). A full fix needs a cacheability or read-reporting contract in the
  plugin API.
- **Fallback `blob:` URLs (D2).** On a page where direct asset URLs are unavailable
  (`src/ts/globalApi.svelte.ts:191`; for example no controlling service worker on a plain-http LAN address),
  messages whose source carries a fallback `blob:` asset URL still miss after a reload, as today; other messages
  hit. A fix needs a URL contract that display scripts keep.
- **`same` confirms inputs, not output (D4).** As today (`shared/transform.ts:61`), a volatile result (clock or
  random macros) that another tab refilled with Re-render, or that was recomputed after eviction, can be
  confirmed as `same` to a tab holding the earlier text. The user sees an older clock or random value and
  recovers with Re-render. A fix needs an output digest or a cache-fill id in the confirmation.

## Slices

### 1. Transform response compression and baseline measurement (_small_)

No dependencies. Independently shippable Wave 1 win (D1, D7).

- Files: `server/src/routes/transform.ts`, `server/src/tests/transform.test.ts`,
  `docs/reports/measurements/server/` (new baseline/after note once measured).
- Design:
  - Route 200 responses in `registerTransformRoutes` (`answer`) through `compressedJson(c, ...)` for both
    `/api/transform` and `/api/transform/continue`, and set `Cache-Control: no-store` on `TRANSFORM_PATHS`.
  - Keep error responses as plain `c.json(...)` and preserve all existing status codes and headers
    (`Retry-After`, etc.).
  - The measurement note uses a synthetic multi-script chat (server wait, response bytes before and after
    compression, `cached` across a repeated request) and records which key component changes between two
    requests for an unchanged chat, with local diagnostics that are not committed.
- Tests:
  - Add route tests in `server/src/tests/transform.test.ts` verifying `Accept-Encoding: zstd` and `gzip`
    compress responses ≥ `COMPRESS_MIN_BYTES` (with `Content-Encoding`, `Vary: Accept-Encoding`, and
    `Cache-Control: no-store`), small responses stay identity, and 4xx/5xx errors stay uncompressed.
- Guides: [server-generation.md](../structure/server-generation.md) (note `compressedJson` and `no-store` on
  transform routes).

### 2. Deterministic handler fingerprint and scoped key inputs (_hard_)

Depends on 1 (both edit the [server-generation.md](../structure/server-generation.md) guide; their source and
test files are disjoint). Implements D2 and D3.

- Files: `src/ts/plugins/pluginHooks.ts`, `src/ts/plugins/apiV3/v3.svelte.ts`,
  `src/ts/parser/transformClient.ts`, `server/src/prompt/displayKinds.ts`, `server/src/prompt/displayScope.ts`,
  `server/src/prompt/transform.ts`, `src/ts/parser/tests/transformClient.test.ts`,
  `server/src/tests/transformService.test.ts`.
- Design:
  - Implement D2:
    - Extend `recordHookOwner` in `pluginHooks.ts` with the owning plugin's name, loaded-script digest, and
      the hook's ordinal, and compute the `handlers` fingerprint in `transformClient.ts` (`handlerSet`) from
      those plus a digest of the plugin's current argument values, falling back to `documentNonce` only for a
      hook with no recorded owner. A changed script or argument value changes the fingerprint; no session
      counter.
  - Implement D3:
    - Add per-member digests in `displayScope.ts`, memoized by `(kind, collection revision, member id)`.
    - Narrow `ui` to `{ language, jailbreakToggle, dynamicAssetsEditDisplay }`, gate
      `secrets`/`llmSecrets`/`memoryTranslateMedia` on `dynamicAssetsEditDisplay`, and scope
      `modules`/`presets`/`personas`/`modelPresets`/`modelProfiles` in `baseKey` and `cachedResults` to the
      records D3 selects for the chat (whole records, main and sub model profiles, admission kept).
- Tests:
  - V6 regressions in `transformClient.test.ts`: deterministic `handlers` id across simulated reload (same
    registered plugins, same script and arguments) and changed id on script, order, or argument-value change;
    `documentNonce` kept when a hook has no owner.
  - V6 regressions in `transformService.test.ts`: unrelated `ui` field change, unrelated module/preset/persona
    edit, and `secrets` edit with `dynamicAssetsEditDisplay: false` all preserve cache hits; edits to
    `language`/`jailbreakToggle`/`dynamicAssetsEditDisplay`, an active module (global, chat-, character-,
    preset-, or persona-linked), the bound preset, the sub model profile, or the effective fallback persona of
    a chat whose persona binding is gone still invalidate.
  - The slice e2e run reaches `e2e/serverTransform.spec.ts` (`knownKey` / `same`, `:501`).
- Guides: [server-generation.md](../structure/server-generation.md),
  [cbs-rendering.md](../structure/cbs-rendering.md), [plugin-sandbox.md](../structure/plugin-sandbox.md), and
  _(new)_ [plugin-api/hooks.md](../plugin-api/hooks.md): one paragraph under Script Handlers saying `display`
  and `process` handler results are cached by the server under the input text, the plugin's script and its
  arguments, are kept as first rendered across reloads, tabs and devices, and refresh on Re-render or a script
  or argument change, so a preference that shapes output belongs in an argument.

### 3. Runtime read-set dependency tracking and guarded cache lookup (_hard_)

Depends on 2 (shares `server/src/prompt/transform.ts`, `displayScope.ts`, and `transformService.test.ts`).
Implements D4.

- Files: `server/src/jobs/cbsHost.ts`, `server/src/jobs/runSetup.ts`, `server/src/lua/bindings.ts`,
  `server/src/lua/runtime.ts`, `server/src/prompt/triggers.ts`, `server/src/prompt/scripts.ts`,
  `shared/cbs/registry.ts`, `server/src/prompt/transformCache.ts`, `server/src/prompt/transform.ts`,
  `server/src/prompt/displayScope.ts`, `server/src/tests/transformService.test.ts`,
  `server/src/tests/transformBudget.test.ts`.
- Design:
  - Introduce `DisplayReadTracker`, propagated through `runSetup.ts` into the CBS host, the CBS registry's
    chat-object macros, Lua bindings and runtime wrappers, native display triggers, and `runScriptTail`
    during transform runs (`prepare` / `head` / `tail`). The tracker lives on the target's run, so a two-call
    target carries it in its snapshot to `/api/transform/continue` (D4); the tab's handlers set no flag. The
    guard-derived `result.key` is finalized after the tail finishes, from the run's accumulated tracker (today
    `finish` stores the key `prepare` assigned before execution, `transform.ts:655`, `:735`); the cache keeps its
    stable lookup identity apart from that confirmation key and keeps the Re-render generation fence
    (`run.generation`, `:737`).
  - Record `readViewport`, `readBrowserLanguage`, `readTranscript`, `scriptStateKeys`, `globalVarKeys`, and
    `volatile` at the readers in D4's closed inventory; a stage or binding outside it marks the broad flags.
  - Refactor `transformCache.ts` to index bounded variant entries under `stableKey` (without `viewport`,
    `browserLanguage`, `chatRevision`, `scriptstate`, `GLGlobalVariables`) and validate each candidate entry's
    `ReadGuard` against current request/chat state before returning a hit.
  - Keep the `cachedResults` fast path transcript-free while the revision-keyed character-set memo
    (`chatCharacters`, `transform.ts:468`, checked at `:587`) is valid, checking `chatMeta` for `chatRevision`
    and `scriptstate`. After a new chat revision the first probe loads the scope once (the speaker scan at
    `transform.ts:471`) to rebuild the memo, and guarded entries then hit per target without recomputation;
    an old memo is never reused across revisions, since a new message can add a speaker. A guard on a global
    variable's value reads the value from that scope load or from a value memo keyed by the global
    variables' revision (today's probe reads only revisions).
  - Ensure `result.key` reflects `(stableKey, guardDigest)`, keeping today's `knownKey` / `same` contract.
- Tests:
  - Exhaustive false-hit and false-miss regressions in `transformService.test.ts`:
    - Viewport resize hits when no `{{screenwidth}}`/`{{screenheight}}` ran, and misses when it did.
    - Adding a new message (bumping `chatRevision`) hits for prior messages that did not read transcript/counts,
      and misses for messages whose Lua/CBS read `getChat*`/`getChatLength`/`{{lastmessage}}`/`{{lastmessageid}}`/
      `{{pick}}`/`@@repeat_back`.
    - A native display trigger whose `v2SetDisplayState` uses a variable operand misses after that variable
      changes.
    - _(new)_ A mode with plugin handlers: a chat variable read by Lua `editDisplay` before the handlers and
      `{{screenwidth}}` in the handler's returned text both land in the two-call target's guard (changing
      either misses); with no transcript reader, that entry still hits after a new message.
    - Mutating an unread `scriptstate` or global variable hits; mutating a read key misses.
    - `knownKey` / `same` confirms matching guarded hits and answers full on guard mismatch; `noCache` /
      Re-render still invalidates cleanly.
- Guides: [server-generation.md](../structure/server-generation.md),
  [scripts-triggers.md](../structure/scripts-triggers.md).

### 4. Cache-miss execution speedup: RegExp compilation cache and batch setup reuse (_small_)

Depends on 3 (shares `server/src/prompt/transform.ts` and `transformService.test.ts`; the `regex.ts` portion has no
conflict with Slices 1–3).
Implements D5.

- Files: `shared/scripts/regex.ts`, `server/src/prompt/transform.ts`, `server/src/tests/regex.test.ts`,
  `server/src/tests/transformService.test.ts`.
- Design:
  - Add a bounded LRU compiled-`RegExp` cache in `runRegexScripts` (`shared/scripts/regex.ts`) keyed by
    `(flag, input)`, lending a cached object to one active use at a time (a nested use compiles a fresh
    instance).
  - Profile first, then share across targets in a batch only the immutable per-request setup the profile
    shows to be costly, inside `server/src/prompt/transform.ts`, while keeping per-target `scriptstate`
    copies, run state, `scriptCache`, and `assetMatches` isolated. If the shared setup lives in
    `server/src/jobs/runSetup.ts`, that file joins this slice (slice 3 has landed by then).
- Tests:
  - Unit tests in `server/src/tests/regex.test.ts` covering identical output parity, invalid-pattern handling,
    cache eviction bound, and nested/global flag re-entrancy.
  - Regression test in `server/src/tests/transformService.test.ts` confirming per-target `scriptstate` and
    emotion isolation remain intact across batched targets.
- Guides: [scripts-triggers.md](../structure/scripts-triggers.md),
  [server-generation.md](../structure/server-generation.md).

### 5. Persistent client transform cache (IndexedDB) and tuned server cache bounds (_hard_, optional Wave 2)

Depends on 3 (requires stable keys across reloads so persisted `knownKey` entries actually hit). Implements D6.

- Files: `src/ts/parser/transformResults.ts`, `src/ts/parser/transformClient.ts`,
  `src/ts/storage/resourceClient.ts`, `server/src/prompt/transformCache.ts`,
  `src/ts/parser/tests/transformResults.test.ts`, `src/ts/parser/tests/transformClient.test.ts`,
  `server/src/tests/transformBudget.test.ts`.
- Design:
  - Add an IndexedDB backing store to `transformResults.ts` as D6 describes: its own database, `bootCache.ts`'s
    transactions, generation fences, format check, and failure fallback, a stored epoch checked on hydration,
    the existing in-memory entry and byte limits, the clear wired into the existing epoch path in
    `resourceClient.ts`, async hydration on boot/open, and no emotions.
  - Ensure `transformClient.ts` safely handles cold/hydrating IndexedDB without delaying first render, and
    sends hydrated `knownKey` once available so unchanged chats confirm via `same` with provisional rendering.
  - Tune `server/src/prompt/transformCache.ts` default limits based on Wave 1 measurements while keeping
    retained memory explicitly bounded.
- Tests:
  - Unit tests in `transformResults.test.ts` and `transformClient.test.ts` covering IndexedDB round-trip across
    simulated reload, epoch-change clear, format-version reset, quota/IndexedDB failure fallback to memory-only,
    and provisional display + `same` confirmation.
  - Memory-bound regression test in `transformBudget.test.ts`.
- Guides: [cbs-rendering.md](../structure/cbs-rendering.md),
  [server-generation.md](../structure/server-generation.md),
  [resource-sync.md](../structure/resource-sync.md) (if epoch-clear wiring is listed there).
- Manual checks: On localhost with a multi-script bot chat (~30 visible messages), perform
  `open chat → home → reload → reopen` and verify DevTools Network shows compressed `/api/transform` responses,
  `same` confirmations (or `cached: true`), and check the server wait against the sub-100 ms acceptance target.
