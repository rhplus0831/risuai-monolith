# Runtime Seam & Cache Remediation Plan — Phase 2 audit, 2026-12-04

- Plan: `docs/plan/runtime-seam-remediation-phase2.md`
- Commit audited: `d8bf5b303` (`dev` after all 12 Phase 1 slices landed and Phase 1 retired). The confirmation turn read the uncommitted corrections in the working tree.
- Earlier audit: [2026-12-03](runtime-seam-remediation-phase2-2026-12-03.md), against `59d06f3ae`, before Phase 1 landed. The plan text changed since then only in two links; this audit re-read the whole plan because Phase 1 changed many of the files it cites.
- Mode: `full`, then one read-only confirmation turn over the changed sentences.
- Models: GPT-6-Astra (`xhigh`, read-only, 2 turns, about 13 minutes and 6.06 M tokens), at the owner's choice instead of Sol; `read_only_violation: false` after both turns.

**No P1 is `open`.** The orchestrator's call the owner can undo: **C1** is `narrowed` — a Send or Continue issued while the screen holds a detached older window (`hasNewer`) keeps today's `resolveSendTail` full hydration, recorded in the plan's Limitations; `P2-1` no longer promises a bounded read on that path.

## How it went

1. **Audit.** Astra checked every anchor, identifier, and file list of the plan against `d8bf5b303`, the four re-check mechanisms, and what Phase 1 built under each slice. It filed one P1 (`C1`: Phase 1's `resolveSendTail` send gate, which `P2-1` did not list) and two P3s (`C2` incomplete `P2-1` inventory, `C3` two stale references). Phase 1 completed no Phase 2 slice; it supplied absolute transform coordinates (used by `P2-4`), the effective-URL embedding key (used by `P2-2`), and safe full hydration in Suggestions and input hooks (which `P2-1` replaces with detached reads).
2. **First attempt.** `C1` narrowed (see below), `C2` fixed for the guides and moot for the production file, `C3` fixed. Astra's confirmation turn confirmed all three and corrected the reason given in the new Limitation: today's full hydration also moves the view to the latest range (`src/ts/storage/chatStore.svelte.ts:7701` clears window state, `src/lib/ChatScreens/DefaultChatScreen.svelte:527` clears `windowEnd`, `src/lib/ChatScreens/Chats.svelte:1173` renders the latest range), so a tail window read would not be a new visible jump. The Limitation now gives the file-ownership cost as the reason instead.
3. No second attempt was needed.

## Counts

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------- | --------------------------- | -------- |
| P1         | 1           | 0                           | 0        |
| P2         | 0           | 0                           | 0        |
| P3         | 2           | 0                           | 0        |
| unverified | 0           | 0                           | 0        |

## Findings

### P1

- **C1 — P2-1: Phase 1's older-window send gate still hydrates the whole chat.** Class `method`, today's behavior left active. Trigger: open a large chat, jump back to an earlier message so the screen holds a window with `hasNewer`, press Send (or Continue). Plan (Goal): "keep large chats windowed across ordinary sends"; (`P2-1` Design) ordinary sends "do not call `ensureFullChatLoaded` unless a whole-history client hook/plugin consumer requires it". Code: `resolveSendTail` (`src/lib/ChatScreens/DefaultChatScreen.svelte:852`) calls `ensureFullChatLoaded`; `sendMain` calls it when `chatWindow(ref)?.hasNewer` (`:926`, `:929`), before the composer is consumed (`:990`), and `sendChatMain` repeats it for non-server input (`:1464`, `:1467`). A live-tail send skips both. Disposition: **`narrowed`**. The Goal now reads "ordinary sends from the live tail"; `P2-1` Design says the older-window gate keeps today's full hydration and that `DefaultChatScreen.svelte` is not in `P2-1`; a new Limitations bullet records it. What the plan no longer promises: a bounded read for a Send or Continue issued from a detached older window. Reason: bounding it (a `loadChatWindow` tail read, `src/ts/storage/chatStore.svelte.ts:9211`, as `scrollToBottom` already does at `DefaultChatScreen.svelte:422`) would move `DefaultChatScreen.svelte`, which `P2-3` edits in the same wave, into `P2-1` and serialize Wave 4, for a path only a reader who jumped back reaches; no data, API, default, or error surfacing changes. Confirmed by Astra.

### P2

None.

### P3

- **C2 — P2-1 inventory incomplete.** Plan (Execution Schedule): every wave has pairwise disjoint production files, test files, and edited guides. `P2-1` changes contracts documented in `docs/structure/network-jobs.md:135` (attach recovery, whole-chat delivery) and `docs/structure/server-generation.md:280` (callback-barrier reads) without listing them. Disposition: **`fixed in plan`** (both guides added to `P2-1`); the `DefaultChatScreen.svelte` / `DefaultChatScreen.controls.test.ts` part is **`moot`** after `C1`. `server-generation.md` is also edited by `P2-5` (Wave 5, depends on `P2-3`): the orchestrator keeps `P2-5`'s gate closed while `P2-1` runs.
- **C3 — two stale references.** `P2-2`: "keyed with `S9`'s effective-URL `spaceKey`" — no `spaceKey` identifier exists; the function is `embeddingSpaceKey` (`server/src/prompt/embeddings.ts:442`). `P2-5`: "`server/src/prompt/transform.ts:586`" — `targetKey` starts at `:577` and hashes the source at `:587`. Disposition: **`fixed in plan`**.

### Unverified

None. The historical byte and Long Task figures are baselines from the source audit (`docs/reports/audits/codebase/runtime-seam-audit-2026-12-03.md:89`, `:95`, `:103`), not current measurements; the plan labels them so.

## Noted, not recommended

- The tab-side display plugin mutable-state limitation stays as written (`docs/backlog/deferred-work.md:341`).
- `same` certifies cached input identity, not cross-tab output ordering (`shared/transform.ts:61`, `src/ts/parser/transformResults.ts:13`); the existing cross-tab forced-rerender limitation stands.

## Slice notes

Method notes from the audit, for each slice's brief (none is a finding against the plan text):

- **P2-1.** Client preflight, follow, and auxiliary requests still hydrate at `src/ts/process/serverCommands.ts:1262`, `:751`, and `src/ts/process/request/request.ts:300`; feed fallback and callback recovery read whole chats at `src/ts/storage/resourceSync.svelte.ts:5094` and `src/ts/network/jobChannel.ts:815`. Phase 1 made Suggestions and input hooks hydrate safely (`src/lib/ChatScreens/Suggestion.svelte:130`, `src/ts/process/inputHooks.ts:45`); keep their owner, abort, and pin checks. Reuse the `chatWindows` protocol (`shared/resources.ts:243`) for detached reads rather than a new route, but not `loadChatWindow` itself, which assigns `chat.message` (`src/ts/storage/chatStore.svelte.ts:9281`). `shared/translation/historySlots.ts:59` is the eligible-history rule.
- **P2-2.** `createEmbeddings` has no shared flight registry today (`server/src/prompt/embeddings.ts:86`); query misses call the provider before saving (`:659`). Provider calls use the job's abort signal (`:178`); sharing that unchanged would lose waiter isolation, hence the per-physical-batch controller. Extend the `vectorCache` generation fences (`server/src/data/vectorCache.ts:270`, `:340`) to flight admission. Leave Phase 1's writer prompt-cache markers (`server/src/prompt/memory/structured/writer.ts:1296`) intact.
- **P2-3.** `createdClaims` is a capped Set renewed on metadata persistence (`src/ts/process/files/inlays.ts:75`, `:357`); metadata success is not durable-reference proof. `sendDraft.ts:134` drops a draft on either `landed` or `ok`, and `DefaultChatScreen.svelte:1539` forwards that disposition: do not equate that settlement with the new proof requirement. IDB rows carry `epoch` but are keyed by `identity` alone (`src/ts/parser/transformResults.ts:264`); startup clears all entries on epoch mismatch (`:383`), and deletion and clear are global (`:523`). Keep the resource mismatch shutdown (`src/ts/storage/resourceClient.ts:152`).
- **P2-4.** Phase 1 already computes and carries absolute coordinates (`src/lib/ChatScreens/Chats.svelte:1178`, `src/ts/parser/transformClient.ts:284`); client CBS still receives the local `idx` (`src/lib/ChatScreens/Chat.svelte:1292`) and scalar macros use `chatID` and held length (`shared/cbs/registry.ts:445`, `:797`). The recognizer must be a positive proof of history-freeness, not only the plan's parenthetical macro list: further aliases and recursive fields exist at `shared/cbs/registry.ts:212`, `:398`, and transcript timestamps at `:527`. `displayPrePass` is synchronous today (`src/lib/ChatScreens/Chat.svelte:1284`): the slice adds an asynchronous admission boundary around it.
- **P2-5.** The route requires a `source` string today (`server/src/routes/transform.ts:130`) and the client sends it (`src/ts/parser/transformClient.ts:1049`). Reuse `POST /api/transform` for the source-bearing retry; `/api/transform/continue` carries plugin results tied to a snapshot (`shared/transform.ts:83`) and is not a substitute. Keep the generation and install checks (`src/ts/parser/transformClient.ts:978`).
- **P2-6.** Post-transform assets and inlays resolve before Markdown (`src/ts/parser/parser.svelte.ts:1186`); sanitizing happens at `src/lib/ChatScreens/ChatBody.svelte:664`, and `shownMemo` is component-local (`:672`). Reuse `ChatRowStyles.svelte:20`'s acquire/release and `DefaultChatScreen.svelte:276`'s registry; no new registry is needed. Policy changes restart all bodies today (`ChatBody.svelte:705`).

## Re-check list

| Mechanism                                            | Current code                                                                                                                                                                                            | Result                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `patchMessage` closes an open generation fence       | `server/src/data/chatStore.ts:3210` excludes it from generation admission and reaches `closeFence` at `:3226`                                                                                           | Holds; `P2-1` forbids synthesizing these writes. |
| Three feed forms, then id manifest / bodyless notice | sizes tracked at `server/src/data/chatStore.ts:2367`, chosen at `:2479`; the manifest is capped and can turn bodyless at `:2404`; 64 KiB cap and 8 KiB selection threshold at `shared/resources.ts:600` | Holds; `P2-1` covers all forms.                  |
| `STORE_TABLES_SQL` runs only on a fresh database     | `server/src/data/resourceStore.ts:4682` (`version === 0`) and the fresh staging store at `:888`                                                                                                         | Holds; Phase 2 adds no server migration.         |
| `sendText` counts a socket handoff as delivery       | `server/src/jobs/generationJobs.ts:1100`; `sendSocket` terminates an over-limit socket at `:1115`                                                                                                       | Holds; no plan sentence contradicts it.          |

## Slice verdicts

| Slice     | Verdict                              |
| --------- | ------------------------------------ |
| P2-1      | Holds after `C1` narrowing and `C2`. |
| P2-2      | Holds; reference corrected (`C3`).   |
| P2-3      | Holds with notes.                    |
| P2-4      | Holds with notes.                    |
| P2-5      | Holds; anchor corrected (`C3`).      |
| P2-6      | Holds.                               |
| Close-out | Holds.                               |
