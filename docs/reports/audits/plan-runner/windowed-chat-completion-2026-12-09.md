# Windowed Chat Completion and Warm Switch Budget Plan audit, 2026-12-09

- Plan: `docs/plan/windowed-chat-completion.md`
- Commit audited: `43979bb8a`. The confirmation turn read the uncommitted corrections in the working tree.
- Mode: `full`, then one read-only confirmation turn over the changed sentences. The two remaining P3 editorial items
  from the confirmation turn were fixed after turn 2: `A12` in Slice 3's test wording, and `A13` by writing this report.
- Model: GPT-6-Astra (`gpt-6-astra`, `xhigh`, read-only, 2 turns, 1,069 seconds / ~18 minutes and 11.1 M tokens), Astra
  at the owner's pick because the plan crosses `shared/`, `server/`, and the client; `read_only_violation: false`
  after both turns. The auditor ran no tests and no application process.

**No P1 or P2 is open.** Zero P1 findings were filed in either turn; all seven P2 findings (`A1`–`A7`), the three P3
findings (`A8`–`A10`), and the single `unverified` item (`A11`) from the first turn were confirmed resolved by turn 2,
and the two P3 items filed in turn 2 (`A12`, `A13`) are resolved here.

Calls of this session that the owner can undo, recorded in the plan's `Status:` line:

- **A3 (`narrowed`)**: ordinary successful Draft hooks read detached pages via `readDetachedChatRows` and leave the
  reader's detached window intact, while `readInputHistory`'s existing error, busy-chat, and exhausted-retry fallback to
  `ensureFullChatLoaded` (`src/ts/process/inputHooks.ts:123`, `:146`) stays governed by its existing tested contract
  (`src/ts/process/inputHooks.test.ts:526`, `:573`).
- **A10 (`narrowed`)**: the Continue menu item stays disabled while `hasNewer` is true (`DefaultChatScreen.svelte:2212`,
  `:2572`, `DefaultChatScreen.controls.test.ts:1238`); `2-2` bounds detached Send, `sendDraftMessage`, and detached
  lore-stop / programmatic Continue re-entry (`DefaultChatScreen.svelte:1750`).

## Counts

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------: | --------------------------: | -------: |
| P1         |           0 |                           0 |        0 |
| P2         |           7 |                           0 |        0 |
| P3         |           3 |                           2 |        0 |
| unverified |           1 |                           0 |        0 |

## How it went

1. **Audit.** Astra verified every declared parallel wave (`1 ∥ 2` and `3 ∥ 4`) is pairwise disjoint, confirmed the
   `Chats.svelte` / `Chat.svelte` staging and Lucide harness mechanics (`D1`), confirmed `planWindow` byte budgets and
   `readRefsWithinBudget` integration (`D2`), and confirmed the server/client job-socket baseline, `streamedEvent`,
   `metaFields`, grace-attach, `loadJobTarget`, and `jobChannel` receipt fences (`D4`, `D5`). Its findings focused on
   missed protocol/contract details: `ChatMetaFields` carrying `merge` and `mergeUnset` alongside `set`/`remove` (`A1`),
   pre-confirmation tail-peek fallback changing the window before cancellation (`A2`), `inputHooks.ts`'s existing
   fallback (`A3`), current `resources.ts` silently ignoring unknown request properties rather than returning `400`
   (`A4`), in-flight metadata hydration colliding with a concurrent refresh (`A5`), `resourceSync.svelte.ts` owning the
   `halted`/epoch guard (`A6`), missing exhaustive mocks in Slice 3 (`A7`), identifier naming (`A8`–`A10`), and
   `receiptOf` handling `chatWindow` (`A11`).
2. **Confirmation turn.** Astra re-checked the edited working tree against the source contracts and confirmed `A1`–`A11`
   resolved (`0` P1/P2 open) and Wave 1 and Wave 2 still strictly disjoint with the added Slice 3 mocks (`chatStoreMock.ts`,
   `bootMocks.ts`). It noted two minor P3 editorial items (`A12`, `A13`).
3. **After the last turn.** Fixed `A12` in Slice 3's test specification (`docs/plan/windowed-chat-completion.md`) and
   resolved `A13` by creating this report before Commit 2.

## Findings

### P2

- **A1 — The proposed coverage check misses metadata map deltas.** `method`, introduces. Trigger: a tail-negotiated
  follower omits `memos` or `oocLog`, an existing map entry changes or is deleted, and `deliverJobChat` projects
  metadata into field deltas. `ChatMetaFields` has four forms (`set`, `remove`, `merge`, `mergeUnset`:
  `shared/resources.ts:559`; `shared/chats.ts:20`), emitted at `server/src/data/chatStore.ts:815` and rejected against
  omitted maps at `src/ts/storage/chatStore.svelte.ts:3493`. **Fixed in plan** (confirmed): `patchFitsCoverage` checks
  `set`, `remove`, `merge`, and `mergeUnset` against `sent.coverage.omittedMeta`, with tests in Slice 4.
- **A2 — The tail-peek fallback can change the view before cancellation.** `outcome`, introduces. Trigger: from a
  detached window, click empty Send with `useSayNothing` enabled, the one-row peek returns `"unavailable"`, the fallback
  tail load succeeds, and the user cancels confirmation. `"unavailable"` also covers local work, streaming, changed
  `workSeq`, and ordinary request failures (`src/ts/storage/chatStore.svelte.ts:9072`, `:9092`, `:9101`), so falling
  back to `ensureChatTailLoaded` before confirmation would replace the detached window before cancellation. **Fixed in
  plan** (confirmed): pre-confirmation tail peek runs only when `input === ""`, never calls `ensureChatTailLoaded` before
  confirmation, and aborts cleanly on `"unavailable"`.
- **A3 — Draft hooks already have a whole-history fallback outside the listed files.** `method`, today. Trigger: run a
  Draft hook containing a history slot from a detached window while local work is queued, a detached read fails, or
  revisions keep moving. `readInputHistory` falls back to `ensureFullChatLoaded` (`src/ts/process/inputHooks.ts:123`,
  `:146`; `src/ts/process/inputHooks.test.ts:526`, `:573`). **Narrowed** (confirmed): ordinary successful Draft hooks
  stay detached; `inputHooks.ts`'s existing error/busy/exhausted-retry fallback stays governed by its tested contract.
- **A4 — Older window-capable servers do not produce the claimed `400`.** `method`, introduces. Trigger: send new
  `ChatWindowRequest` fields to an older window-capable server. `server/src/routes/resources.ts:286` accepts unknown
  properties and `server/src/data/chatStore.ts:2052`, `:2065`, `:2083` ignore them, bypassing `readChatRefreshes`'s `400`
  catch (`src/ts/storage/resourceSync.svelte.ts:5058`). **Fixed in plan** (confirmed): removed the false `400`
  capability-detection claim; Slice 2 and Slice 3 deploy together, while the `400` catch remains for servers lacking
  `chatWindows` altogether.
- **A5 — Selective omission alone does not protect metadata hydrated during a refresh.** `edge`, today. Trigger: a
  window refresh starts with `memos` omitted, the user opens the memo panel and `ensureChatMetaLoaded` hydrates `memos`
  (`src/ts/storage/chatStore.svelte.ts:9412`), then the refresh arrives while `hasOlder` is still true and overwrites
  the chat (`:7851`). **Fixed in plan** (confirmed): Slice 3 checks for regressed `omittedMeta` fields at installation,
  retaining held fields on equal revision and marking `staleChats` + refusing the regressed partial installation on a
  newer revision so the next refresh uses the updated `omitMeta` policy.
- **A6 — Direct window hydration needs the resource-sync halt guard.** `method`, introduces. Trigger: a restore/epoch
  mismatch sets `halted` (`src/ts/storage/resourceSync.svelte.ts:3926`; `resourceClient.ts:168`) while an old-epoch
  `chatWindow` frame is queued. `applyHydration` and `applyPatchHydration` in `resourceSync.svelte.ts:6209`, `:6279`
  enforce `halted` and `getResourceEpoch()`, whereas `chatStore.svelte.ts:3240` does not. **Fixed in plan** (confirmed):
  Slice 3 exports `applyWindowHydration` in `src/ts/storage/resourceSync.svelte.ts` (and updates `src/ts/tests/bootMocks.ts`)
  for live events, barrier replay, and `readChatForReceipt`; `hydrateChatWindow` uses existing resource/streaming types
  so Wave 2 (`3 ∥ 4`) remains disjoint.
- **A7 — Slice 3 omits the exhaustive chat-store mock.** `method`, introduces. Trigger: add exported helpers to
  `chatStore.svelte.ts` and run `pnpm check`. `src/ts/storage/tests/chatStoreMock.ts:7`, `:230` validates defaults with
  `satisfies ChatStoreModule`. **Fixed in plan** (confirmed): added `src/ts/storage/tests/chatStoreMock.ts` (and
  `src/ts/tests/bootMocks.ts`) to Slice 3, and `generationJobsTransportMocks.ts` / `generationJobsHarness.ts` to Slice 5,
  preserving Wave 2 disjointness.

### P3

- **A8 — Several implementation anchors need precise names or visibility.** `method`, today. The screen handler is
  `sendDraftMessage` (`DefaultChatScreen.svelte:1227`), not `sendDraft`; `isPinned(ref)` does not exist (`pinChat` /
  `isChatPinned` / `pins` at `chatStore.svelte.ts:9693`, `:9713`); and `heldChat` / `isLoaded` are private (`:1364`,
  `:1417`) while external code uses `findChat` (`:1627`). **Fixed in plan** (confirmed): updated names, specified
  explicit `hasChatPin(ref)`, and framed Slice 5 view selection via public `findChat` / `chatWindow`.
- **A9 — Replacement/teardown does not currently mount deferred rows first.** `method`, today. `armDeferredRows` sets
  reactive flags (`Chats.svelte:165`, `:1072`, `:1111`), and `removeRow` disposes the effect synchronously (`:1231`)
  without mounting `Chat` (`Chats.rows.opening.svelte.test.ts:903`). **Fixed in plan** (confirmed): `cancelDeferredRows`
  describes avoiding unnecessary reactive writes and cancelling the new `requestAnimationFrame` pump.
- **A10 — Clarify what "older-window Continue" covers.** `method`, today. Ordinary Continue is disabled while
  `hasNewer` is true (`DefaultChatScreen.svelte:2212`, `:2572`; `DefaultChatScreen.controls.test.ts:1238`); the reachable
  detached path is lore-stop Continue re-entry (`DefaultChatScreen.svelte:1750`, `:1395`). **Narrowed** (confirmed):
  disabled Continue menu button remains disabled; Goal and D4 name detached Send, `sendDraftMessage`, and detached
  lore-stop / programmatic Continue re-entry.
- **A12 — Slice 3 test wording paired failed peek with cancelled confirmation.** `method`, introduces (confirmation turn).
  Slice 3 still wrote "a failed detached tail peek followed by a cancelled confirmation" while D4 aborts immediately on a
  failed peek. **Fixed in plan** after turn 2: split into failed peek aborting without confirmation/mutation and
  successful peek followed by cancelled confirmation leaving the detached window intact.
- **A13 — `[report]` link pointed to this report before it existed.** `method`, introduces (confirmation turn).
  **Fixed** by writing this file before Commit 2.

### Unverified

- **A11 — Define the receipt returned after window delivery.** `method`, introduces. `receiptOf`
  (`server/src/jobs/generationJobs.ts:1775`) handles `chatPatch` specially and casts other events to `resource` to read
  `.kind`, which `GenerationChatWindowEvent` lacks; both `hydrateJobChat` (`:1863`) and target-chat `emitRecords`
  (`:2369`) read it, and the client dispatches by `kind` (`src/ts/network/jobChannel.ts:634`). **Fixed in plan**
  (confirmed): `receiptOf` in Slice 4 explicitly normalizes `chatWindow` to `{ kind: "chats", id, characterId, revision
}` with tests for tail-only and mixed-socket deliveries.

## Noted, not recommended

None.

## Re-check list

Astra verified all four items against the current source:

- `patchMessage` closes an open generation fence: `server/src/data/chatStore.ts:3263`, `:3294`, calling `closeFence` at
  `:2346`.
- `chatFeedChange` sizes three forms against `MAX_FEED_PATCH_BYTES` (`64 KiB`, `shared/resources.ts:622`) at
  `server/src/data/chatStore.ts:2438`, `:2473`, `:2479`, `:2548`.
- `STORE_TABLES_SQL` runs only on a fresh database (`user_version === 0` or new validated store export):
  `server/src/data/resourceStore.ts:5215`, `:912`, `:918`.
- `sendText` counts each open socket's successful handoff and terminates open sockets exceeding the `4 MiB` buffer cap
  without counting them: `server/src/jobs/generationJobs.ts:119`, `:1101`, `:1116`.
