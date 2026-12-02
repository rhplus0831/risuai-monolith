# Auxiliary Secrets Write-Only Plan audit, 2026-12-02

- Plan: `docs/plan/auxiliary-secrets-write-only.md`
- Commit audited: `f7e3db58b`. The confirmation turn read the uncommitted corrections in the working tree; the
  revised plan is the one committed with this report.
- Mode: `full`, then one read-only confirmation turn over the changed sentences.
- Models: GPT-6-Astra (`xhigh`, read-only, 2 turns, about 13 minutes and 5.9 M tokens), at the owner's choice
  instead of Sol; `read_only_violation: false` after both turns. No fresh-view sub-agent was needed.

**No P1 is `open`.** Two calls are the orchestrator's and the owner can undo them: **A4** is a `limitation` (a keyed
service the browser can reach but the server cannot stops working once its request goes through the server), and
**A7** is `narrowed` (D10 no longer promises a refusal for plugin `setDatabase`, which cannot write these fields
today).

## Counts

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------- | --------------------------- | -------- |
| P1         | 2           | 0                           | 0        |
| P2         | 7           | 0                           | 0        |
| P3         | 2           | 0                           | 0        |
| unverified | 3           | 0                           | 3        |

## How it went

1. **Audit.** Astra checked every Decision and slice against the code. It confirmed that D2's 13 credential leaves
   are the whole managed set of `SECTION_FIELDS.secrets`, that the `llmSecrets` masking machinery already keeps
   readable siblings next to credential leaves (`withStoredSecrets`), that a stale tab of an earlier build cannot
   overwrite stored keys once the kind is projected (patches to a projected kind are refused), that the startup
   transaction at `server/src/data/resourceStore.ts:1142` can hold D7's migration before `normalizeRecords`, and
   that multipart and query-key GET fit the existing `/proxy2` transport.
2. **First attempt.** Both P1s and five P2s were corrected in the plan, A7 was narrowed, and A4 became a
   Limitation. The confirmation turn confirmed 11 of 12 items and disputed A4's wording as too narrow (it left out
   Docker installs, other loopback spellings and character TTS). A4 was rewritten in the auditor's own wording
   without a further turn, as its recovery and "no stored key lost" were confirmed. Nothing new was filed.

## Findings

### P1

- **A1 — stored-target URLs did not keep today's endpoint building.** `outcome`, introduced. D5 said "that stored
  URL, plus the row's fixed path suffix". The callers build differently: DeepLX appends `/translate` only when
  absent (`src/ts/translator/translator.ts:561`), embeddings keep an existing `/embeddings`
  (`src/ts/process/memory/hypamemory.ts:159`, `server/src/prompt/embeddings.ts:415`), the NovelAI and
  OpenAI-compatible image URLs are complete endpoints (`src/ts/process/stableDiff.ts:547`, `:921`), and OpenAI TTS
  trims, falls back to the official URL and strips slashes (`src/ts/process/tts.ts:595`). Trigger: a keyed DeepLX
  URL that ends in `/translate`, used after slice 2, is refused with 400. **Fixed in plan:** D5 gives each row a
  resolver that keeps the caller's URL building, shared by the server row and the tab caller; slice 1 tests each
  resolver.
- **A2 — `auxFetch` did not wait for ordinary settings writes.** `method`, introduced. `auxFetch` flushes resources
  only with a `profileId` (`src/ts/network/auxFetch.ts:43`) and otherwise waits only for the LLM credential queue
  (`src/ts/storage/resourceSync.svelte.ts:3746`); settings saves are debounced (`:287`). Trigger: enter a key,
  change a URL or pick a character credential, then request at once; the server reads the old value. **Fixed in
  plan:** slice 2 owns `auxFetch.ts`, which runs `waitForResourceFlush(flushResources(), signal)` before every row
  this plan adds, with a test for a request right after a settings change.

### P2

- **A3 — Google origin.** `method`, introduced. The caller uses `https://customsearch.googleapis.com/customsearch/v1`
  (`src/ts/process/mcp/googlesearchclient.ts:219`), not `www.googleapis.com`; `planAuxOp` matches origins exactly
  (`server/src/llm/auxOps.ts:252`). **Fixed in plan.**
- **A4 — keyed services the server cannot reach.** Proposed `outcome`; the orchestrator classed it `edge`, because
  it needs a keyed service at an address only the browser reaches, and the user recovers by changing the URL with no
  stored key lost. Today keyed localhost requests go from the browser (`src/ts/globalApi.svelte.ts:863`; DeepLX
  forces it at `translator.ts:579`); a server-sent request resolves the URL from the server's network
  (`server/src/routes/proxy.ts:240`), and in a Docker install `localhost` is the container
  (`docs/structure/llm-requests.md:271`, `Dockerfile:36`). **Limitation:** written in the plan's Limitations, with
  Docker, loopback spellings and slice 4's character TTS. What the plan no longer promises: that every keyed setup
  that works today keeps working without a URL change after slice 2.
- **A5 — the credential write transport is hard-coded to `llmSecrets`.** `method`, introduced.
  `src/ts/storage/resourceClient.ts:608` sends every credential write to `/api/llm-secrets/` with the conflict id
  `llmSecrets/main`. **Fixed in plan:** added to slice 3.
- **A6 — character key import needs the import orchestrator.** `method`, introduced.
  `server/src/data/upstream/importDatabase.ts:209` owns the credential registry and emits `llmSecrets` (`:233`)
  before it converts characters (`:246`); the character converter normalizes before its check
  (`importCharacters.ts:295`). **Fixed in plan:** `importDatabase.ts` and `src/lang/*.ts` added to slice 4, with
  the order (read the key before normalizing, emit credentials after every character).
- **A7 — plugin `setDatabase` refusal.** `method`; the routing is today's. `allowedDbKeys`
  (`src/ts/plugins/plugins.svelte.ts:874`) leaves the credential fields out, and other names go to plugin storage
  (`src/ts/plugins/apiV3/v3.svelte.ts:2721`). **Narrowed:** D10 states this routing instead of promising a new
  refusal; D11 already leaves plugin storage out. What the plan no longer promises: an error for a plugin that calls
  `setDatabase` with a credential name (the value lands in plugin storage, as today).
- **A8 — the new settings item type has two exhaustive consumers.** `method`, introduced.
  `src/ts/setting/settingRegistry.ts:19` and `src/lib/Setting/SettingRenderer.svelte:34`. **Fixed in plan:** added
  to slice 3.
- **A9 — D1's rejected alternative was overstated.** `method`, none found. Moving only the credential leaves into
  `llmSecrets` would not move readable bindings or empty `secrets`. **Fixed in plan:** D1 names that alternative
  and its cost (a cross-resource migration and joins wherever a URL meets its key).

### P3

- **A10 — stale baseline statements.** Three existing injection forms, not six (`server/src/llm/auxOps.ts:55`); the
  ElevenLabs voice list is already GET (`tts.ts:885`); the 502 is for successful JSON only (`proxy.ts:284`,
  `:323`); the stored DeepLX default is `""`, not `http://localhost:1188` (`server/src/data/normalize/secrets.ts:10`).
  **Fixed in plan**, with `xi-api-key` added to the stripped caller headers (`auxOps.ts:282`).
- **A11 — overlap and completion checks.** Slice 4 shares files with slice 1, not 3; slice 3 leaves the character
  key for slice 4; slice 5's search must cover `src shared server` and aliases (`stableDiff.ts:917`). **Fixed in
  plan.** Also added on the auditor's note: `src/ts/storage/browserLocalImport.ts` (its legacy Google import writes
  the whole credentials object, `:234`) in slice 3.

### Unverified

- **A12 — WaveSpeed output downloads without the key.** The download sends the bearer key today
  (`stableDiff.ts:1076`); nothing in the repository settles whether output URLs need it. D6's gate stays: slice 2
  checks it or stops with `QUESTION`. Slice note (2).
- **A13 — providers that restrict keys by referrer or origin address.** Not tested; CORS alone is no evidence that
  server fetch fails. Slice note (1, 2).
- **A14 — largest body against the `/proxy2` cap.** The cap is 100 MiB by default and configurable
  (`server/src/app.ts:192`, `:995`); no maximum reference-image size is recorded. Slice note (1).

### Slice notes from the audit

- Slice 1: keep the custom-embedding URL whitespace trim in its resolver (`hypamemory.ts:98`).
- Slice 3: ordinary `secrets` saves send the readable-sibling body with credential properties omitted, not blanked
  (`src/ts/storage/llmSecrets.svelte.ts:200`; the server refuses carried credential paths, `kinds.ts:238`), since
  patches to a projected kind are refused (`resourceStore.ts:4018`). `projectSections` keeps stored auxiliary
  values for jobs and display scopes (`server/src/jobs/jobScope.ts:288`, `server/src/prompt/displayScope.ts:287`;
  server embeddings read them, `embeddings.ts:443`). Choose between suppressing `secrets` hydration
  (`HIDDEN_HYDRATION_KINDS`) and masking it (`generationJobs.ts:1741`) and align the tests. Keep the per-field merge
  of `secrets` (`recordMerge.ts:27`). In the legacy Google import, a synthesized blank mirror object must not count
  as a stored credential (`browserLocalImport.ts:234`, `llmSecrets.svelte.ts:192`).
- Slice 4: keep the global-key condition of `ttsCustomUrlNeedsKey` (`tts.ts:621`). The compatible export keeps
  Google search credentials excluded (`exportDatabase.ts:135`).
- Slice 5: the retained-reader search is about production code; fixtures such as
  `src/ts/storage/tests/fixtures/boot/boot-snapshot.json` still match.

## Noted, not recommended

- Supporting tabs of an earlier build kept open across the upgrade would need a compatibility protocol; the refusal
  plus a reload keeps stored keys safe.
- Successful binary answers stay unchecked for embedded key text, as today.

## Re-check list

`patchMessage` (`server/src/data/chatStore.ts:3210`) and the chat feed sizing (`chatStore.ts:2356`) are not touched.
`STORE_TABLES_SQL` runs only under `version === 0` (`resourceStore.ts:4590`), so D7 uses the every-open startup
transaction. `sendText` (`generationJobs.ts:1100`) counts a socket hand-off as delivery, so hydration is masked or
suppressed before it is sent.
