# Transform Cache Stability and Compression (2026-12-03)

Status: planned (not yet audited or started).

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
- **Deterministic inputs and narrowed key scope:** stop page reloads, SW-fallback `blob:` URLs, unrelated UI
  preferences, and edits to inactive modules/presets/personas from invalidating every cached transform entry.
- **Runtime read-set guards:** decouple `viewport`, `browserLanguage`, `chatRevision`, and unread `scriptstate` /
  global variables from the primary cache key so only messages that actually read a changed input recompute.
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

- **D2. Make `handlers` deterministic across reloads and keep `blob:` fallback URLs out of `target.source`.**
  - In `src/ts/parser/transformClient.ts`, `handlerSet` currently prefixes `handlers` with a per-tab random
    `documentNonce = uuidv4()`, guaranteeing a 100% server cache miss on reload whenever any plugin registers an
    `editdisplay` or `editprocess` script handler.
  - Replace the random nonce for owned plugin hooks with a deterministic fingerprint derived from the ordered
    active hooks' owning plugins (plugin id, plugin version/revision, and handler ordinal within each plugin,
    plus a monotonic change counter when a plugin reloads or mutates its own plugin-arg/config state during the
    session). Fall back to `documentNonce` only if an unowned/anonymous hook is present in `pluginHooks[mode]`.
    Expose hook-owner metadata through `src/ts/plugins/pluginHooks.ts` (`recordHookOwner`) without leaking
    private plugin internals to `shared/`.
  - In `src/ts/parser/parser.svelte.ts`, `ParseMarkdown` runs `parseAdditionalAssets` before `serverProcessScript`.
    When direct assets are unavailable (SW fallback), `getFileSrc` returns a per-session `blob:` URL, changing
    `sha256(target.source)` on every reload. Keep stable logical asset URLs/tokens in the pre-transform source
    passed to `serverProcessScript` (or defer `blob:` substitution to the post-transform pass) while preserving
    existing asset-macro and error-reporting semantics.

- **D3. Replace whole-record/collection revisions in `baseKey` with display-relevant projections.**
  - `server/src/prompt/displayKinds.ts` currently includes whole revisions for 12 `keep` kinds, causing
    unrelated edits (e.g., theme/font/layout changes in `ui`, or editing an unused module/preset/persona) to
    invalidate all chats.
  - `ui`: hash only the fields actually read by display transforms (`language`, `jailbreakToggle`,
    `dynamicAssetsEditDisplay`) instead of the whole `ui` revision.
  - `secrets`, `llmSecrets`, `memoryTranslateMedia`: include in the key only when `dynamicAssetsEditDisplay` is
    enabled (and relevant dynamic-asset embeddings can run); omit otherwise.
  - `modules`, `presets`, `personas`, `modelPresets`, `modelProfiles`: scope key inputs to the records actually
    bound or active for the target chat (active enabled + chat/persona-linked modules, bound/effective preset,
    modelPreset, persona, and referenced modelProfile), hashed over their display-relevant fields rather than
    every unrelated record in those collections.
  - Preserve the `cachedResults` zero-load fast path in `server/src/prompt/transform.ts`: memoize per-record
    display-projection digests by `(kind, id, revision)` in `displayScope.ts` (just as `resolveIdentities`
    already does for characters) so warm cache probes never parse unchanged records or load chat transcripts.

- **D4. Split server result caching into a stable key plus a runtime read-set guard.**
  - Today `baseKey` includes `chatRevision`, `request.client.viewport`, `request.client.browserLanguage`, and the
    full chat `scriptstate` / `GLGlobalVariables` digest. Any new message, window resize (including opening
    DevTools), or unrelated variable update invalidates every message in the chat.
  - Move `viewport`, `browserLanguage`, `chatRevision`, `scriptstate`, and `globalChatVariables` out of the
    primary lookup key (`stableKey`) and into a per-entry **ReadGuard** recorded during execution:
    - Attach an optional lightweight `DisplayReadTracker` to `createJobCbsHost` (`server/src/jobs/cbsHost.ts`),
      Lua display read bindings (`server/src/lua/bindings.ts`), and `runScriptTail`
      (`server/src/prompt/scripts.ts`).
    - Track:
      - `readViewport`: set by `getViewport()` (`{{screenwidth}}`, `{{screenheight}}`).
      - `readBrowserLanguage`: set by `getBrowserLanguage()`.
      - `readTranscript`: set by Lua transcript readers (`getChatMain`, `getChatData`, `getChatRole`,
        `getChatLength`, `getFullChatMain`), CBS transcript/count macros (`{{lastmessage}}`, `{{lastmessageid}}`,
        `{{message_count}}`, `{{previous_chat_log}}`, etc.), and `@@repeat_back`.
      - `scriptStateKeys`: exact keys read via `getChatVar` / `calcString` / Lua `getChatVar` (or `"all"` if
        enumerated).
      - `globalVarKeys`: exact keys read via `getGlobalChatVar` / `calcString` / Lua `getGlobalVar` (or `"all"`
        if enumerated).
      - `volatile`: set when a non-deterministic macro runs (`{{random}}`, `{{roll}}`, `{{time}}`, `{{date}}`,
        `{{isotime}}`, `{{isodate}}`). Preserve today's conservative contract: volatile results remain valid
        within the same `chatRevision` (or bypass cross-turn reuse) and still honor `noCache` / Re-render.
  - Store guarded entries in `server/src/prompt/transformCache.ts` under `stableKey` (supporting a small bounded
    variant list per `stableKey`, e.g. up to 4 guard snapshots, so two tabs at different viewports do not thrash
    each other when a bot reads `viewport`). On lookup, an entry matches iff every dependency recorded in its
    `ReadGuard` equals the current request/chat value (`chatRevision` checked only when `readTranscript` or
    `volatile` is set; `viewport` checked only when `readViewport` is set; only recorded `scriptStateKeys` /
    `globalVarKeys` compared).
  - **Key identity for `knownKey` / `same`:** compute `result.key = sha256(canonical([stableKey, guardDigest]))`
    so `partitionKnownResults` continues to verify exact match without false `same` confirmations.
  - **Soundness invariant:** any untracked or fallback reader path must mark the broadest conservative flag
    (`readTranscript = true`, `scriptStateKeys = "all"`, `globalVarKeys = "all"`) so a missing hook can never
    produce a false cache hit.
  - _(Refinement boundary)_ Narrowing "is last message" checks (`chatIndex === totalMessages - 1`) apart from
    full `readTranscript` is a good follow-up if measurements after Slice 3 show last-message bots still
    thrashing on every turn; keep Slice 3 focused on the core read-set tracker first.

- **D5. Speed up genuine cache misses without altering output parity.**
  - In `shared/scripts/regex.ts`, replace uncached `new RegExp(input, flag)` calls inside `processScriptFull`
    with a bounded module-level LRU `RegExp` compilation cache keyed by `(flag, input)` (resetting `lastIndex = 0`
    before use or cloning/avoiding stateful `exec` hazards; verify no `g`/`y` state leaks across nested CBS
    callbacks).
  - In `server/src/prompt/transform.ts`, profile `prepare` / `head` / `tail` across a 30-message miss batch and
    hoist immutable per-request setup structures shared across targets (while keeping each target's own
    `scriptstate` copy, `scriptCache`, and `assetMatches` isolated).

- **D6. Optional Wave 2: Epoch-fenced IndexedDB persistence for client `transformResults.ts` and tuned server cache bounds.**
  - Persist `src/ts/parser/transformResults.ts` confirmed entries in an IndexedDB database (same bounded budget
    and format-version / `epoch` fence style as `bootCache.ts`; cleared on epoch change or format mismatch;
    never stores emotions or pending/unconfirmed text).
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
- Tests:
  - Add route tests in `server/src/tests/transform.test.ts` verifying `Accept-Encoding: zstd` and `gzip`
    compress responses ≥ `COMPRESS_MIN_BYTES` (with `Content-Encoding`, `Vary: Accept-Encoding`, and
    `Cache-Control: no-store`), small responses stay identity, and 4xx/5xx errors stay uncompressed.
- Guides: [server-generation.md](../structure/server-generation.md) (note `compressedJson` and `no-store` on
  transform routes).

### 2. Deterministic handler fingerprint, `blob:`-free sources, and field-scoped key projections (_hard_)

Depends on 1 (minimal overlap, can also run independently). Implements D2 and D3.

- Files: `src/ts/plugins/pluginHooks.ts`, `src/ts/plugins/apiV3/v3.svelte.ts`,
  `src/ts/parser/transformClient.ts`, `src/ts/parser/parser.svelte.ts`,
  `server/src/prompt/displayKinds.ts`, `server/src/prompt/displayScope.ts`,
  `server/src/prompt/transform.ts`, `src/ts/parser/tests/transformClient.test.ts`,
  `server/src/tests/transformService.test.ts`.
- Design:
  - Implement D2:
    - Track owning plugin identity/version on registered script hooks in `pluginHooks.ts` and compute a
      deterministic `handlers` fingerprint in `transformClient.ts` (`handlerSet`), falling back to
      `documentNonce` only for unowned hooks. Ensure plugin reload / argument change bumps the fingerprint.
    - Keep `blob:` fallback asset URLs out of `target.source` sent to `serverProcessScript` in `ParseMarkdown`,
      substituting fallback `blob:` URLs only after the server transform returns.
  - Implement D3:
    - Add memoized per-record display-projection digests in `displayScope.ts` keyed by `(kind, id, revision)`.
    - Narrow `ui` to `{ language, jailbreakToggle, dynamicAssetsEditDisplay }`, gate
      `secrets`/`llmSecrets`/`memoryTranslateMedia` on `dynamicAssetsEditDisplay`, and scope
      `modules`/`presets`/`personas`/`modelPresets`/`modelProfiles` in `baseKey` and `cachedResults` to the
      records active/bound for the chat.
- Tests:
  - V6 regressions in `transformClient.test.ts`: deterministic `handlers` id across simulated reload (same
    registered plugins) and changed id on plugin version/order/arg change; `blob:` URL excluded from
    `target.source` on SW-fallback path.
  - V6 regressions in `transformService.test.ts`: unrelated `ui` field change, unrelated module/preset/persona
    edit, and `secrets` edit with `dynamicAssetsEditDisplay: false` all preserve cache hits; edits to
    `language`/`jailbreakToggle`/`dynamicAssetsEditDisplay` or an active module/bound preset still invalidate.
- Guides: [server-generation.md](../structure/server-generation.md),
  [cbs-rendering.md](../structure/cbs-rendering.md), [plugin-sandbox.md](../structure/plugin-sandbox.md).

### 3. Runtime read-set dependency tracking and guarded cache lookup (_hard_)

Depends on 2 (shares `server/src/prompt/transform.ts`, `displayScope.ts`, and `transformService.test.ts`).
Implements D4.

- Files: `server/src/jobs/cbsHost.ts`, `server/src/lua/bindings.ts`, `server/src/prompt/scripts.ts`,
  `server/src/prompt/transformCache.ts`, `server/src/prompt/transform.ts`,
  `server/src/tests/transformService.test.ts`, `server/src/tests/transformBudget.test.ts`.
- Design:
  - Introduce `DisplayReadTracker` passed into `createJobCbsHost`, Lua display bindings, and `runScriptTail`
    during transform runs (`prepare` / `head` / `tail`).
  - Record `readViewport`, `readBrowserLanguage`, `readTranscript`, `scriptStateKeys`, `globalVarKeys`, and
    `volatile` on actual reads; default any untracked or enumeration path conservatively.
  - Refactor `transformCache.ts` to index bounded variant entries under `stableKey` (without `viewport`,
    `browserLanguage`, `chatRevision`, `scriptstate`, `GLGlobalVariables`) and validate each candidate entry's
    `ReadGuard` against current request/chat state before returning a hit.
  - Keep `cachedResults` fast-path working without loading the chat transcript (checking `chatMeta` for
    `chatRevision` and `scriptstate`, and `globalChatVariables` only when a candidate's `ReadGuard` requires
    them).
  - Ensure `result.key` reflects `(stableKey, guardDigest)` so `knownKey` / `same` confirmations remain exact.
- Tests:
  - Exhaustive false-hit and false-miss regressions in `transformService.test.ts`:
    - Viewport resize hits when no `{{screenwidth}}`/`{{screenheight}}` ran, and misses when it did.
    - Adding a new message (bumping `chatRevision`) hits for prior messages that did not read transcript/counts,
      and misses for messages whose Lua/CBS read `getChat*`/`getChatLength`/`{{lastmessage}}`/`{{message_count}}`/
      `@@repeat_back`.
    - Mutating an unread `scriptstate` or global variable hits; mutating a read key misses.
    - `knownKey` / `same` confirms matching guarded hits and answers full on guard mismatch; `noCache` /
      Re-render still invalidates cleanly.
- Guides: [server-generation.md](../structure/server-generation.md),
  [scripts-triggers.md](../structure/scripts-triggers.md).

### 4. Cache-miss execution speedup: RegExp compilation cache and batch setup reuse (_small_)

Depends on 3 (shares `server/src/prompt/transform.ts`; the `regex.ts` portion has no conflict with Slices 1–3).
Implements D5.

- Files: `shared/scripts/regex.ts`, `server/src/prompt/transform.ts`, `server/src/tests/regex.test.ts`,
  `server/src/tests/transformService.test.ts`.
- Design:
  - Add a bounded LRU compiled-`RegExp` cache in `shared/scripts/regex.ts` keyed by `(flag, input)` with safe
    re-entrancy (no shared mutable `lastIndex` corruption across nested CBS evaluations).
  - Share immutable per-request setup structures across targets in a batch inside `server/src/prompt/transform.ts`
    while keeping per-target `scriptstate` copies, `scriptCache`, and `assetMatches` isolated.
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
  - Add an epoch- and format-version-fenced IndexedDB backing store to `transformResults.ts` (modeled on
    `bootCache.ts`: async hydration on boot/open, bounded entries/bytes LRU, immediate clear on epoch change or
    corrupt/mismatched format, never storing emotions).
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
  `same` confirmations (or `cached: true`), and sub-100 ms server wait.
