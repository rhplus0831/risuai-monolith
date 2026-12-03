# Transform Cache Stability and Compression Plan audit, 2026-12-03

- Plan: `docs/plan/transform-cache-stability.md`
- Commit audited: `004e23d57`. The confirmation turn read the uncommitted corrections in the working tree.
- Mode: `full`, then two read-only confirmation turns over the changed sentences.
- Models: GPT-6-Astra (`xhigh`, read-only, 3 turns, about 17 minutes and 10.7 M tokens), at the owner's choice
  instead of Sol; `read_only_violation: false` after every turn. Fresh view (second attempt): a Claude Opus 5.5
  sub-agent with a fresh context, about 8 minutes, answered `RESHAPE OK`.

**No P1 is `open`.** The orchestrator's calls the owner can undo: **A1** and **A12** are one `limitation` (a tab
plugin display handler whose output depends on what it reads in the tab, beyond its script and arguments, may
show its earlier result after a reload until Re-render), **A3** is `narrowed` (no reload hits for messages
carrying a fallback `blob:` asset URL), and **A5** is a `limitation` of today's behavior (`same` confirms inputs,
not output).

## How it went

1. **Audit.** Astra confirmed D1 as written (one JSON body on both routes, `compressedJson` keeps prepared headers,
   no transform `no-store` today) and that the D3 `ui` narrowing and dynamic-asset gating hold against the server
   readers. It filed the D2 session counter (A1), the D4 attachment points (A2), the `blob:` substitution (A3),
   the probe across turns (A4), and the `same` contract (A5), and ranked the observed misses: the document nonce
   explains reloads when display hooks exist, nothing proven explains a plain reopen (A10).
2. **First attempt.** Corrected D2 (script and argument digests, no counter), D4 (closed reader inventory with a
   broad-flag fallback), slice 3's probe promise, D3 (whole selected records), D6 (own epoch), the anchors and
   file lists; removed the `blob:` part; added Limitations. The confirmation turn confirmed most and filed A12
   (tab-side plugin reads) and A13 (fallback persona); A13 and A10 were then corrected in its wording.
3. **Second attempt.** The fresh view judged A1's remainder and A12 edge cases (a handler that reads state in the
   tab beyond its arguments, plus a change to that state; nothing stored lost; Re-render recovers) and found that
   broad flags for handler entries would cost every hook user the post-turn reuse; it also found that a two-call
   target's tracker must live on its snapshot run (J1). Its reshape (one Limitation, a plugin-author paragraph in
   `docs/plugin-api/hooks.md`, D4 limited to server readers, the snapshot rule and test) was checked against
   `server/src/prompt/transform.ts:188`, `:810`, `:954` and `src/lib/ChatScreens/Chat.svelte:2306`, and Astra's
   last turn confirmed every changed sentence with no new finding; its notes (key finalized after the tail,
   generation fence kept, "may reuse" wording) went in as written.

## Counts

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------- | --------------------------- | -------- |
| P1         | 2           | 2                           | 0        |
| P2         | 3           | 0                           | 0        |
| P3         | 3           | 0                           | 0        |
| unverified | 3           | 0                           | 0        |

## Findings

### P1

- **A1 — D2: plugin identity plus a session counter cannot certify unchanged hook output.** Class `outcome`,
  introduced. Plan (D2): "a deterministic fingerprint derived from the ordered active hooks' owning plugins
  (plugin id, plugin version/revision, and handler ordinal within each plugin, plus a monotonic change counter
  ...)". Code: `src/ts/parser/transformClient.ts:128` builds `handlers` from `documentNonce`, mode, and the
  hook-list version; the server key includes it (`server/src/prompt/transform.ts:529`); a hit returns before the
  tab's hooks run (`transform.ts:805`, `transformClient.ts:658`) and the server caches their output. Arguments are
  read live (`src/ts/plugins/plugins.svelte.ts:541`, `v3.svelte.ts:3773`); storage and closure state also feed
  hook output (`v3.svelte.ts:3051`, `:4430`). Trigger: change a plugin argument (counter 1), reload (counter 0),
  the old result returns; or a hook that reads a preference from plugin storage, preference changed, reload.
  First attempt: the fingerprint became plugin name + loaded-script digest + live argument-value digest + hook
  ordinal, no counter (confirmed feasible in the tab without new loads: `v3.svelte.ts:5290`, `:3043`,
  `Sha256.digestSync` at `structuredMemory.svelte.ts:2458`); the storage/clock/closure remainder became a
  Limitation. Confirmation: **disputed** — the remainder is an introduced ordinary-use stale display (plugin
  storage preference changed, reload), not an `edge`; Re-render recovers it. Fresh view: the remainder needs a
  handler whose output depends on state beyond its arguments plus a change to that state; class changed to
  `edge` for that reason; the Limitation was widened and a plugin-author paragraph added (keep output-shaping
  preferences in arguments, which the fingerprint covers). Last turn: **confirmed** as an accurate, explicit
  exception that leaves users without such a plugin unaffected. Disposition: counter flaw **fixed in plan**;
  remainder **limitation** — the plan no longer promises fresh hook output across reloads for state a handler
  reads beyond its script and arguments.
- **A2 — D4: the named attachment points do not implement the soundness invariant.** Class `method`, introduced.
  Plan (D4): attach the tracker to `createJobCbsHost`, Lua display read bindings, and `runScriptTail`. Code:
  native display triggers read `chat.scriptstate` directly (`server/src/prompt/triggers.ts:560`, `:1547`); CBS
  macros read the chat object via `getDatabase()` (`shared/cbs/registry.ts:1252`, `:2248`, `:2313`); Lua readers
  outside the list (`server/src/lua/bindings.ts:1523`, `:1891`); `setChatVarChanged` reveals the previous value
  (`bindings.ts:1498`); volatility from `v2Random`, `randint`, `dice`, `unixtime`, Lua clock
  (`triggers.ts:1175`, `registry.ts:2016`, `:543`, `server/src/lua/runtime.ts:173`). First attempt: a closed
  reader inventory with propagation through `server/src/jobs/runSetup.ts:332` and a broad-flag fallback for any
  stage outside it; slice 3's file list extended. Confirmation: server readers **covered**; disputed only through
  A12 (tab-side readers). `math.random` in display Lua added from the confirmation's notes. Disposition: **fixed
  in plan** for the server side; the tab side is A12. The fresh view added J1 (the tracker lives on the
  target's snapshot run so a two-call target keeps its head reads), confirmed by Astra (`transform.ts:872`,
  `:954`) and written into D4 and slice 3 with a test.
- **A12 — D3/D4: tab plugin reads bypass the inventory and the narrowed inputs.** Filed by the confirmation
  turn. Class `outcome`, introduced. Plan (D4): "Its readers are a closed inventory, and a stage or binding
  outside it marks the broad flags whenever it runs"; D3 narrows `ui`. Code: a display hook can call
  `parseRisuChat` (`v3.svelte.ts:3892`), which evaluates CBS in the tab with `window.innerWidth/innerHeight` and
  `navigator.language` (`src/ts/parser/parser.svelte.ts:1644`); hooks can read `getColorScheme` / `getTextTheme`
  (`v3.svelte.ts:3716`, `:3757`); the continuation returns only text (`transformClient.ts:658`,
  `shared/transform.ts:83`). Today `baseKey` holds the whole retained revisions and client dimensions/language
  (`transform.ts:510`). Trigger: a display plugin appends `parseRisuChat("{{screenwidth}}")`; resize; reopen —
  old width returned. Or a hook keyed on the text theme; theme changed; reopen. Fresh view: CBS a handler
  returns is evaluated on the server after the handlers (`transform.ts:188-194`, `:954-961`) and stays tracked;
  only reads made inside the handler escape, which needs such a plugin; class changed to `edge`. D4 now names
  server readers only, tab handlers set no flag, and the case is in the widened plugin Limitation. Last turn:
  **confirmed**. Disposition: **limitation** — the plan no longer promises that a handler's own tab-side reads
  (theme, viewport, language, chat data) invalidate its entry.
- **A13 — D3: explicit persona selection omits the display fallback persona.** Filed by the confirmation turn.
  Class `outcome`, introduced. Code: the rendered persona comes from `context.personaId`
  (`server/src/prompt/displayScope.ts:318`; `cbsHost.ts:203`, `:263`), including the fallback when an imported
  chat's binding is gone (`src/ts/storage/chatBinding.svelte.ts:58`, `:204`; `server/src/jobs/chatBinding.ts:60`).
  Correction (the auditor's wording, applied without a further turn): hash the whole effective display persona
  resolved from `request.context.personaId`, fallback included, and separately the bound persona where module
  resolution and admission use it; slice 2 test added. Disposition: **fixed in plan**.

### P2

- **A3 — D2: post-transform `blob:` substitution is not equivalent for arbitrary scripts.** Class `outcome`,
  introduced. Code: the first asset pass puts the URLs into the pre-transform source
  (`parser.svelte.ts:764`, `:811`, `:1153`) and display regex can match on them (`shared/scripts/regex.ts:167`).
  First attempt: the blob part of D2 removed. Confirmation: **confirmed**. Disposition: **narrowed** — the plan no
  longer promises reload hits for messages carrying a fallback `blob:` URL on pages where direct asset URLs are
  unavailable (Limitation).
- **A4 — slice 3: removing `chatRevision` does not keep the probe transcript-free across turns.** Class `method`.
  Code: the probe needs the revision-keyed `chatCharacters` memo (`transform.ts:468`, `:587`), rebuilt by a
  speaker scan (`:471`); `chatMeta` has no messages (`server/src/data/chatStore.ts:3842`). First attempt: the
  promise holds while the memo is valid, one scope load after a new revision. Confirmation: **confirmed**.
  Disposition: **fixed in plan**.
- **A5 — D4: an input digest cannot promise "no false `same`".** Class proposed `outcome`, today's behavior.
  Code: `partitionKnownResults` compares keys (`transform.ts:164`); `shared/transform.ts:61` already says output
  may differ under one key after eviction or a forced rerender. First attempt: the sentence now keeps today's
  contract; the volatile/Re-render case is a Limitation, reclassed `edge`. Confirmation: the wording
  **confirmed**; the `edge` class **disputed** (two tabs plus Re-render is ordinary use). Orchestrator's call:
  kept as a Limitation of today's behavior, which the plan neither introduces nor worsens. Disposition:
  **limitation**.

### P3

- **A6 — anchors.** `recordHookOwner` exists (`src/ts/plugins/pluginHooks.ts:94`); the regex function is
  `runRegexScripts` (`shared/scripts/regex.ts:113`, compiled at `:172`); no `{{message_count}}` exists; nonce
  misses are per mode with a non-empty hook list. **Fixed in plan**, confirmed.
- **A7 — file lists and overlaps.** Slice 3 now lists `runSetup.ts`, `lua/runtime.ts`, `prompt/triggers.ts`,
  `shared/cbs/registry.ts`, `displayScope.ts`; slices 1 and 2 share the server-generation guide; slices 3 and 4
  share `transformService.test.ts`; e2e coverage named. **Fixed in plan**, confirmed.
- **A8 — `bootCache.ts` is not an epoch-cleared stored LRU.** D6 and slice 5 now borrow its transactions,
  generation fences, format check and fallback, keep their own epoch and the `transformResults.ts` limits, and
  clear only when an established epoch is replaced. **Fixed in plan**, confirmed.

### unverified

- **A9 — D3 projections not defined field by field.** Closed by subtraction: whole selected records, selection
  spelled out, collection-revision memo. Confirmed except the persona selector (A13, fixed). **Fixed in plan**.
- **A10 — the owner's miss cause is not established.** The plan now lists candidates without concluding.
  **Fixed in plan** (auditor's wording).
- **A11 — latency target and optimization benefit unmeasured.** Sub-100 ms is an acceptance target; D5 profiles
  before hoisting; the RegExp cache lends one object per active use. **Fixed in plan**, confirmed.

## Noted, not recommended

- Lua image/inlay/file-existence reads sit outside today's transform key (`server/src/lua/bindings.ts:1980`); no
  affected card demonstrated.
- No intermediary-cache subsystem beyond the transform-family `no-store` header.
- No server-restart persistence or CBS worker move needed for unchanged-chat reuse (D7's deferrals stand).

## Re-check list

The plan touches job setup (CBS/Lua), resource revisions (D3/D4) and the resource epoch (D6), not the feed or
durable chat writes. `patchMessage` closes the fence (`server/src/data/chatStore.ts:3191`, `:3226`; the transform
job refuses writes, `transform.ts:438`); feed sizing (`chatStore.ts:2356`, `:2479`, 64 KiB cap at
`shared/resources.ts:600`); `STORE_TABLES_SQL` on a fresh database only (`server/src/data/resourceStore.ts:4679`);
`sendText` delivery (`server/src/jobs/generationJobs.ts:1100`, `:1115`). The plan depends on none of them.
