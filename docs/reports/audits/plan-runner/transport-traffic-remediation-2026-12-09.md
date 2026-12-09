# Browser-Server Transport Traffic Remediation Plan audit, 2026-12-09

- Plan: `docs/plan/transport-traffic-remediation.md`
- Commit audited: `9aedc01b4`. The confirmation turn read the uncommitted corrections in the working tree.
- Mode: `full`, then one read-only confirmation turn over the changed sentences. The two items the confirmation turn
  disputed (`A3`, `R2`) were rewritten in the auditor's own corrections without a further turn.
- Model: GPT-6-Astra (`gpt-6-astra`, `xhigh`, read-only, 2 turns, 1,649 seconds / ~27 minutes and 16.4 M tokens), Astra
  at the owner's pick inside the plan-runner run because the plan crosses `shared/`, `server/`, and the client;
  `read_only_violation: false` after both turns. The auditor ran no repository tests; it ran in-memory probes of the
  installed Hono compression helper and of Node's native `fetch(Request)` body handling.

**No P1 or P2 is open.** The first turn filed 4 P1, 1 P2, 2 P3, and 1 `unverified`; the confirmation turn confirmed 10
of the 12 corrections and filed no new `outcome` finding.

Calls of this session that the owner can undo (listed in the run's confirmation):

- **A1 (`narrowed`)**: `ensureChatMetaLoaded` keeps today's whole `loadChat` fallback on a `"moved"` race. The plan no
  longer promises a bounded window recovery for that race (~46 KB per race in the source audit's measurement).
- **A2 (`narrowed`)**: no settled `/contents` cache in Structured Memory. The plan no longer promises that a tab switch
  reuses the last `/contents` answer (~23 KB per Pages revisit); `?sceneBudget=only` stays.
- **A4 (`narrowed`)**: the Traffic Meter does not count `fetch(Request)` upload bodies. No app path sends one.
- **A5 (`narrowed`)**: held previews (`LazyFileSrc`) use `?w=256` only when `canUseDirectAssets()` holds; without a
  controlling capable service worker they keep loading originals as today.
- **R2 (`limitation`)**: no HTTP `400` legacy-server fallback for digest-only `background` transform targets; a newer
  tab against a downgraded server gets today's permanent-refusal handling (Limitations).

## Counts

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------: | --------------------------: | -------: |
| P1         |           4 |                           0 |        0 |
| P2         |           1 |                           0 |        0 |
| P3         |           2 |                           0 |        0 |
| unverified |           1 |                           0 |        1 |

## How it went

1. **Audit.** Astra confirmed most of Current State against the code: the twelve uncompressed JSON route families and
   their fetch-based readers (none relies on `Content-Length` or reads outside `fetch`), `compressedJson`'s 32 KiB
   threshold and header preservation, the capture download's snapshot and slot lifecycle and Node 24's
   `createZstdCompress`, `readReply`'s unconditional `seq` and the client's contiguous-`base` check, `emitRecords`'
   unconditional sends against `sendResource`'s per-socket `sentRecords`, that every `chats.meta` write advances the
   chat revision (so `metaIfNotRevision` cannot keep stale metadata), the found-issues trash-revision fence,
   `listRefresh`'s unused character item, the background transform cache keys, the preview call sites, the dialog
   reload paths, the compact scan and preview cutoff consumers, and the `since === helloCursor` replay bounds. The
   four re-check list entries were cited and none is broken by a Decision. Its findings were about four new
   mechanisms: a bounded metadata recovery that could not install its answer (`A1`), a contents cache with no
   invalidation for memory writes from another device (`A2`), a second persistent Suggestion clear the plan missed
   (`A3`), and a `Request` body clone placed after native fetch has locked the body (`A4`).
2. **First attempt.** Three P1 mechanisms were removed (`A1`, `A2`, `A4`'s body clone), one P2 was narrowed (`A5`), and
   the rest were corrected sentences. From the auditor's answers about paths the code already has, three mechanisms
   were replaced or removed: `confirmedNoEmotionKeys` became entries in the existing `appliedEmotions` set (`R1`), the
   HTTP `400` legacy-server fallback was dropped to a Limitation (`R2`), and `pageFetchHints` became a check of the
   Resource Timing entry's `initiatorType` (`R3`).
3. **Confirmation.** Confirmed: `A1`, `A2`, `A4` to `A8`, `R1`, `R3`, and the slice note `N1`. Disputed: `A3` (the
   exemption was tied to the selected chat, so switching chats during an unchanged reservation would still clear
   it) and `R2`'s Limitation wording (too broad). Both were rewritten in the auditor's own corrections. No fresh-view
   attempt was needed.

## Findings

### P1

- **A1 — the bounded metadata recovery can fail to install its answer.** `method`, introduced. D3: "run a single
  bounded `chatRefreshWindow(ref)` read through `finishIdleChatWindowRefresh`, falling back to whole `loadChat(ref)`
  only for complete chats or if `finishIdleChatWindowRefresh` marks the chat stale." Trigger: open Memos or OOC on a
  windowed chat after another writer advanced its revision (`MemoPanel.svelte:63`, `OocPanel.svelte:68`). Code:
  `finishIdleChatRefresh` returns `false` without creating a stale mark (`chatStore.svelte.ts:8354`, `:8467`), and
  `chatRefreshWindow` keeps `state.omittedMeta` (`:8264`), so the window read does not deliver the metadata.
  **`narrowed`**: the mechanism is removed; `ensureChatMetaLoaded` keeps today's whole `loadChat` fallback; Not In
  This Plan says why. Confirmed.
- **A2 — the settled contents cache has no invalidation for memory writes from another device.** `outcome`,
  introduced. D6: cache contents keyed by "`(chatPath(ref), epoch, settledMemoryWrites, chatReadRevision(ref),
memoryTaskSummary)`". Trigger: keep the panel open on device A, edit a page or fact on device B, switch tabs on A.
  Code: memory writes advance the memory revision but no chat revision or feed change (`resourceStore.ts:2961`,
  `:3016`); `settledMemoryWrites` counts only this client's writes (`structuredMemory.svelte.ts:408`);
  `memoryTaskSummary` does not exist. **`narrowed`**: the cache is removed; `?sceneBudget=only` stays. Confirmed.
- **A3 — a second persistent Suggestion clear stays active.** `method`, today. D6 named only `Suggestion.svelte:280-320`.
  Code: the background-send effect at `Suggestion.svelte:358` clears every reserved loaded chat with `setChatMeta`.
  First correction (exempt "the chat this component shows") was disputed: switching to another chat during an
  unchanged reservation would still clear it. **`fixed in plan`** in the auditor's correction: both clears skip a
  chat whose active reservation owns a valid snapshot, whatever chat is selected; chats without one are still
  cleared; the snapshot covers the inputs `:204` builds the prompt from (the last ten messages, character, persona,
  model, prompt settings). S6's tests add the switch-away-and-back and late-loaded-chat cases. Also quoted in S6's
  brief.
- **A4 — the `Request` body clone runs after native fetch locked the body.** `method`, today. D8: "read
  `input.clone()` bounded". Code: `wrapFetch` calls native fetch before `meterFetch` (`collector.ts:382`); a Node 24
  probe saw the body locked and `clone()` throw. The plan's pre-abort expression also mishandled an explicit
  `signal: null` (`collector.ts:325`). **`narrowed`** (the body attribution is removed: no app path passes a
  body-carrying `Request`, `fetchFileSrcWith` re-wraps only GET/HEAD at `globalApi.svelte.ts:406`) and **`fixed in
plan`** (the pre-abort check resolves the signal as `describeFetch` does and never blocks dispatch). Confirmed.

### P2

- **A5 — delegating holds to `getThumbSrc` breaks the hold lifetime.** `method`, introduced. D5: "delegating to
  `getThumbSrc(loc, options.thumbnailSize)`". Code: `getThumbSrc`'s 256-entry workerless blob cache revokes evicted
  URLs after 100 ms regardless of mounted holders (`globalApi.svelte.ts:173`, `:345`). **`narrowed`**: the thumbnail
  branch returns the direct `?w=` URL only when `canUseDirectAssets()` holds (`globalApi.svelte.ts:377`), today's
  original hold otherwise. The auditor confirmed localhost HTTP and remote HTTPS self-hosting keep the saving once a
  capable worker controls the page; uncontrolled pages and non-local insecure origins keep originals.

### P3

- **A6 — S5 omits `src/ts/tests/bootMocks.ts`.** Its inlay double types the whole module (`bootMocks.ts:33`, `:300`).
  **`fixed in plan`**: added to S5's files.
- **A7 — two stale anchors and a finalizer the plan would recreate.** `chatStore.svelte.ts:2595` is now `:2627`;
  `trafficMeter.ts:565` is now `:615`; capture finalization already has an idempotent guard (`chatHistory.ts:466`).
  **`fixed in plan`**.

### Unverified

- **A8 — live-hub conditional-cache savings.** No app caller sets a validator; the browser can revalidate hub
  responses that carry validators, and the proxy already passes `304` with a null body (`proxy.ts:42`, `:54`, `:643`).
  Whether the live hub sends validators and how often a browser revalidates was not measured. The Goal and D1 now
  promise forwarding the browser's own revalidations and say the saving depends on the hub (**`fixed in plan`** as
  wording); the measurement stays open for Slice 9.

### From the auditor's existing-path answers

- **R1 (D4)**: zero-emotion confirmed keys go into `appliedEmotions`, whose only readers are the `knownKey` check
  (`transformClient.ts:1267`) and duplicate-application prevention (`:1416`). Confirmed.
- **R2 (D4) — `limitation`**: the HTTP `400` fallback is removed. A downgrade-only case: the affected render keeps
  its text before the server transform, shows the failure toast (`transformClient.ts:712`, `:721`, `:1379`), a later
  render may succeed with the full source, and a reload restores matching builds. Wording rewritten in the auditor's
  correction.
- **R3 (D8)**: `initiatorType` replaces `pageFetchHints`; `meterEntry` gets the real entry (`trafficMeter.ts:535`),
  worker reports bypass suppression through `fromWorker` (`:382`). Confirmed from source and the Resource Timing
  specification, not in a browser. Slice note: `TimingEntry` (`trafficMeter.ts:352`) needs `initiatorType`.

### Slice notes

- **N1 (S2)**: the secondary-chat streaming fingerprint may live in `job.sentRecords`' bounded per-socket map
  (`generationJobs.ts:1268`) instead of a separate `WeakMap`, provided the hydration receipt reader
  (`generationJobs.ts:2225`) keeps comparing the revision and both fields update together on successful sends.
  Confirmed.
- **S6**: `A3`'s correction, quoted above.
- **S8**: `R3`'s `TimingEntry` type change.

## Noted, not recommended

- A mixed-build client and server can meet only with a tab open across a deployment; ordinary upgrades give an older
  client against a newer server, which the existing build notice covers (`eventFeed.ts:485`).
- A second device can change unrelated capture or snapshot rows while a local pin, delete, or rename completes;
  keeping whole-list reloads for that coincidence would undo S7.
