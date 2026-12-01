# Plan post-verification — 2026-12-01

What was reviewed: the nine feature plans retired between 2026-11-23 and 2026-11-30, each read as a finished whole
against `dev` at `208992d1c`. Test File Budgets (`aa003d392`) was left out because it only split existing test files
under the line-budget rule without changing product behavior.

| ID  | Plan                          | Last text                                                       |
| --- | ----------------------------- | --------------------------------------------------------------- |
| WC  | Structured Memory Writer Cost | `git show 73fdbfdd7:docs/plan/structured-memory-writer-cost.md` |
| MT  | Memory Thread Reminders       | `git show 48ec40e7b:docs/plan/memory-thread-reminders.md`       |
| CH  | Chat History                  | `git show d94043203:docs/plan/chat-history.md`                  |
| CM  | Chat Memos                    | `git show 6115f4600:docs/plan/chat-memos.md`                    |
| PCI | Plugin Chat Instances         | `git show d97efead3:docs/plan/plugin-chat-instances.md`         |
| LPF | Lore Popup Through a Fence    | `git show d856ee1c1:docs/plan/lore-popup-through-a-fence.md`    |
| BRW | Bounded Resource Writes       | `git show c29f8e8ee:docs/plan/bounded-resource-writes.md`       |
| BCW | Bounded Client Waits          | `git show 489ab5cd2:docs/plan/bounded-client-waits.md`          |
| RMG | Retire `/multisend` and Group | `git show de3b7b080:docs/plan/retire-multisend-and-groups.md`   |

The briefs, cut files, verifier reports, probes, and fix patches are kept outside the repository in the session's
scratch folder.

## Method

The [2026-11-23 run](plan-post-verification-2026-11-23.md)'s method, with an explicit anti-edge-case filter added to
every verifier brief and enforced by the orchestrating session:

1. One read-only `gpt-6-astra` verifier (`xhigh`) per plan in its own detached worktree, with a common brief and a cut
   file. Nine `gpt-6.2-sol` sessions drafted the cut files from the plan text, pre-run audit, slice commits, and later
   commits touching the plan's files (split into intentional changes vs incidental edits); the orchestrating session
   reviewed each cut.
2. Each verifier checked the plan's base commit (parent of its first slice) before rating a finding, ran 5 targeted
   break-tests against the plan's test guards, and explicitly filtered out speculative or contrived edge cases
   (hand-edited DB payloads, impossible races, or intentional limitations already documented in the guides).
3. The orchestrating session independently reran every P1/P2 probe once; one `gpt-6.2-sol` refuter checked each P1/P2
   finding; and the orchestrating session triaged, narrowed, or trimmed findings before implementation.
4. Three waves of three plans (WC/MT/CH, CM/PCI/LPF, BRW/BCW/RMG) to avoid overloading the host.

## Result

| ID  | Verifier | Tokens (init / re-verify) | Break-tests | Filed (P1 / P2 / P3) | Refuter |
| --- | -------- | ------------------------- | ----------- | -------------------- | ------- |
| WC  | 13 min   | 5.0 M / -                 | 5 / 5       | 0 / 0 / 0            | -       |
| MT  | 13 min   | 5.4 M / 0.7 M             | 5 / 5       | 0 / 0 / 2            | -       |
| CH  | 14 min   | 8.0 M / 1.2 M             | 5 / 5       | 0 / 1 / 1            | 2 min   |
| CM  | 19 min   | 8.9 M / 1.4 M             | 5 / 5       | 0 / 0 / 2            | -       |
| PCI | 10 min   | 4.2 M / -                 | 5 / 5       | 0 / 0 / 0            | -       |
| LPF | 10 min   | 2.3 M / 0.7 M             | 5 / 5       | 0 / 0 / 1            | -       |
| BRW | 10 min   | 4.7 M / -                 | 5 / 5       | 0 / 0 / 0            | -       |
| BCW | 16 min   | 9.8 M / 2.4 M             | 5 / 5       | 0 / 1 / 1            | 2 min   |
| RMG | 13 min   | 4.5 M / 0.8 M             | 5 / 5       | 0 / 1 / 1            | 2 min   |

About 52.7 M tokens for initial verification, 7.2 M for re-verification, 21.3 M for the cut drafters, 1.7 M for the
refuters, and 1.4 M for the two parallel `gpt-6.2-sol` fix implementers (84.4 M total). Every plan carried out its
decisions, all 45 break-tests failed on the assertion they guard, and all three P2 probes reproduced cleanly.

- **RMG-1 (P2; refuter confirmed; session P2).** Chat History's `newChatFromCapture` and `ChatHistoryDialog` checked
  only whether the lineage's character still existed, not `isArchivedGroup(character)`. Restoring a capture belonging
  to an archived group created a new chat on that read-only archived group instead of restricting the user to "Save as
  file". Found along the seam between Retire `/multisend` and Group Chats and the later Chat History plan.
- **BCW-1 (P2; refuter confirmed, narrower; session P2).** `alertQueue.open()` cleared the active `wait` status slot
  whenever any dialog opened. During a silent server import (`.risum` / CharX / Realm after the last progress line), an
  intervening dialog (such as an unrelated error notice) cleared `withServerImportWait`'s wait overlay and left no
  Cancel button reachable while the request stayed in flight.
- **CH-1 (P2; refuter confirmed, narrower; session P3).** `saveCaptureFile` wrote `envelope.data.memos` directly into
  the downloaded `risuChat` v2 JSON without asking, bypassing the `confirmExportChatMemos` opt-in prompt used by normal
  JSON chat export. Kept at P3 because the user explicitly exports the backup file, and aligned with `exportChat`.
- **P3, code & UX:**
  - **CM-1 (trimmed by orchestrator):** `MemoPanel.svelte` rendered `role="dialog" aria-modal="true"` with no focus
    management. Accepted moving focus into the dialog on mount and restoring the opener on close when focus remained
    inside; rejected adding a custom Tab focus trap and app-wide `inert` layer because no other modal in the app uses
    one and it adds disproportionate focus-race risk.
  - **CM-2:** The chat composer menu rendered the Memos action as a clickable `<div>` instead of a `<button>`.
  - **RMG-2:** `StorageChatHistory.svelte` labeled active and trashed captures of archived groups as "In chat list" /
    "In trash", obscuring why they are read-only compared to normal characters.
- **P3, tests:**
  - **LPF-1:** `LoreBookSetting.generationLock.test.ts` covered local sends, message locks, and followed jobs in its
    popup matrix, but did not include a generation-feed (`noteGenerationFrame`) fence.
- **P3, wording (`en.ts` / `ko.ts`):**
  - **MT-1:** `structuredMemory.threads.reminder.unlisted` promised unlisted quiet threads would appear "after you
    handle these" rather than on a later reply once reminder capacity opens.
  - **MT-2:** `structuredMemory.rebuild.offer` and `confirmRebuild` implied all edited threads survive Rebuild, whereas
    only user-added threads (plus locked/pinned/edited pages) are kept and auto-created threads are rewritten.
  - **CH-2:** `help.chatHistoryEnabled` implied turning chat history off keeps all existing backups untouched, whereas
    cleanup still prunes backups by age and size limits.
  - **BCW-2:** `chatCheckpoints.refreshPending` and `loadUnknown` stated that a refresh would happen or had succeeded
    even when the refresh attempt itself could not be confirmed.

## Fixes

All 11 accepted findings (with CM-1 trimmed to focus entry and opener restore) were fixed on `dev`:

- `src/ts/characters.ts`, `src/ts/checkpoints/chatHistory.svelte.ts`: exported `confirmExportChatMemos`; gated
  non-empty capture `memos` in `saveCaptureFile` behind `confirmExportChatMemos` (stripping `memos` unless opted in);
  made `newChatFromCapture` return `{ outcome: "groupArchived" }` without writing for archived groups.
- `src/lib/Others/ChatHistoryDialog.svelte`, `src/lib/Setting/Pages/Storage/StorageChatHistory.svelte`: hid "New chat
  from backup" and showed an explanation for archived groups while keeping "Save as file"; displayed distinct labels
  for active and trashed lineages of archived groups without altering server state, filters, or bulk deletion.
- `src/ts/alert.ts`, `src/ts/alertQueue.ts`, `src/ts/storage/serverImportClient.ts`: added opt-in
  `keepAcrossDialogs?: boolean` on `alertData` / `alertWait` and passed it from `withServerImportWait`; preserved
  `keepAcrossDialogs` wait statuses across `alertQueue.open()` and transient `toast` updates (so Escape's `"Alert
Closed"` toast does not displace Cancel).
- `src/lib/Others/MemoPanel.svelte`, `src/lib/ChatScreens/DefaultChatScreen.svelte`: focused the memo dialog on mount
  and restored opener focus on destroy if focus had not moved elsewhere; switched the composer menu Memos item to
  `<button type="button">`.
- `src/lang/en.ts`, `src/lang/ko.ts`, `docs/structure/chat-history.md`, `docs/structure/global-api.md`: updated copy
  and guide contracts for `MT-1`, `MT-2`, `CH-1`, `CH-2`, `BCW-1`, `BCW-2`, `RMG-1`, and `RMG-2`.
- Regression tests: added 12 new test cases and strengthened 1 existing test across `chatHistory.test.ts`,
  `ChatHistoryDialog.test.ts`, `StorageChatHistory.test.ts`, `alertQueue.test.ts`, `serverImportWait.test.ts`,
  `MemoPanel.test.ts`, `DefaultChatScreen.screenshot.test.ts`, and `LoreBookSetting.generationLock.test.ts`, plus
  updated the `alertWait` argument expectations in `characterCardsCharxImport.test.ts`,
  `characterCardsRealmImport.test.ts`, and `modulesImport.test.ts`. Every behavioral guard was verified to fail with an
  assertion error when its product fix was reverted.

All six verifiers with findings re-verified the final diff in their original threads. On the first re-verify turn,
`BCW` caught a real residual: pressing Escape to dismiss an intervening dialog runs `hotkey.ts`'s
`alertToast("Alert Closed")`, which overwrote the preserved `keepAcrossDialogs` wait in `alertQueue.set()`. Ignoring
transient toasts while a `keepAcrossDialogs` wait is active closed the gap, and the second re-verify turn passed.

The whole suite (13 076 passed, 69 skipped across 735 files), `pnpm check`, `pnpm check:docs`, `pnpm check:tests`, and
`pnpm format:changed` (all 26 changed files; repo-wide `pnpm format:check` flagged only the local git-excluded
`skills/system/run-workflow/SKILL.md`) passed on the result. Manual browser/device/provider checks remain outside
automated verification.

## Notes for the next run of this kind

- Adding explicit anti-edge-case calibration to the verifier brief and mediating P2/P3 scope kept signal high: 0 P1, 3
  P2, and 8 P3 across nine plans, with zero contrived hand-edited-DB trivia and roughly half the verifier token cost
  per plan compared to 2026-11-23.
- Cross-plan seam checks paid off again: `RMG-1` lived in Chat History, built six days after Retire `/multisend` and
  Group Chats, and surfaced immediately from the later-commits section of RMG's cut.
- Re-verification in the original verifier thread caught a genuine interaction bug (`BCW-1`'s Escape-triggered
  `"Alert Closed"` toast) that unit tests against `alertQueue.open()` alone had not exercised.
