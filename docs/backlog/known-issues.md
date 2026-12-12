# Known Issues

Confirmed defects and advertised but unwired behavior, kept as one queue across the focused guides. The guides keep
their `Unconfirmed:` claims (reproduction comes first for those), their Limitations, and their Gotchas; a claim that
is confirmed moves here, and so does a [found issues](found-issues.md) entry once it is reproduced. Each entry is one
bullet under its owning guide, with its links pointed back at the guide, and says how it was reproduced; the Contents
list counts each guide's entries. Line numbers and identifiers drift: re-check the code before acting on an entry
(STRUCTURE.md protocol step 5), and delete it in the same commit that fixes it or shows it is gone. A defect the owner
decides to keep moves back to the guide as a Limitation with the decision. A new confirmed defect goes here, not into
the guide.

This file holds open entries only, written in the present tense. Do not add history here: which entries moved in
when, who fixed what and how, and what the owner decided about an entry that has left belong in the commit message of
the commit that moves, fixes, or closes it (`git log -- docs/backlog/known-issues.md`), and in the guide's Limitation
when the owner keeps the behavior. When a fix closes part of an entry, rewrite the entry to what is left.

## Contents

- [backup-sync-hub](#backup-sync-hub) (1)
- [build-test-platforms](#build-test-platforms) (1)
- [chat-pipeline](#chat-pipeline) (1)
- [chat-screen](#chat-screen) (1)
- [chat-transcript](#chat-transcript) (1)
- [lorebook-editor](#lorebook-editor) (1)
- [media-aux](#media-aux) (2)
- [plugin-sandbox](#plugin-sandbox) (1)
- [settings-i18n](#settings-i18n) (1)
- [structured-memory/panel](#structured-memorypanel) (2)
- [ui-theming](#ui-theming) (1)

## backup-sync-hub

Guide: [backup-sync-hub](../structure/backup-sync-hub.md#known-hazards)

- [P3 · A second dialog removes Cancel during a stalled download](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f40-a-second-dialog-removes-cancel-during-a-stalled-download). Pause a backup or history stream between chunks and dismiss an unrelated error. The real alert queue closed the progress display with the stream still active. The next chunk restored Cancel.

## build-test-platforms

Guide: [build-test-platforms](../structure/build-test-platforms.md#known-hazards)

- [P3 · A Bash line continuation loses multi-guide usage counts](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f35-a-bash-line-continuation-loses-multi-guide-usage-counts). Split the command immediately after docs:read with a backslash and newline. The CLI printed identical output. Synthetic transcript counts fell from four to one, losing all three headings.

## chat-pipeline

Guide: [chat-pipeline](../structure/chat-pipeline.md#known-hazards)

- [P3 · Bulk inlay reads postpone renewal of an unsent attachment](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f41-bulk-inlay-reads-postpone-renewal-of-an-unsent-attachment). Hold an attachment and open Inlay Explorer at minutes 20 and 45. Targeted renewal occurred at minute 90 for a 60-minute lease. No deletion was observed.

## chat-screen

Guide: [chat-screen](../structure/chat-screen.md#known-hazards)

- [P3 · Dismissing fallback notes hides the main card’s notes](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f37-dismissing-fallback-notes-hides-the-main-cards-notes). Dismiss notes while a pinned snapshot is loading or after it fails. On an unpinned chat the same notes were hidden. With a loaded snapshot the control passed. The text remained intact.

## chat-transcript

Guide: [Chat transcript](../structure/chat-transcript.md#known-hazards).

- A warm `A → B → A` chat switch over 101 cached rows still sometimes runs one main-thread Long Task on Vite dev while `startDeferredArming` in `src/lib/ChatScreens/Chats.svelte` mounts deferred rows in `DEFERRED_MOUNT_CHUNK` chunks per animation frame. A CDP trace of 10 warm returns per fixture at `4503619cc` ([measurement](../reports/measurements/client/windowed-chat-completion-2026-12-09.md#warm-chat-switch)) keeps the longest task at 41.61 ms median (plain styled rows) and 39.87 ms (auto-translated), but 4 of 20 returns had one task of 51.56 to 64.22 ms, 68 to 220 ms after the click: one Svelte `run_micro_tasks` flush of 28.96 to 43.92 ms for the rows armed in that frame, 6.38 to 12.59 ms of garbage collection and up to 5.96 ms of `UpdateLayoutTree`. Markdown formatting and DOMPurify stay at 0 (all 101 bodies hit `finishedRows`). Bringing the worst frame under 50 ms means less work per frame: a smaller chunk, or less work per mounted `Chat.svelte` row.

## lorebook-editor

Guide: [lorebook-editor](../structure/lorebook-editor.md#known-hazards)

- [P3 · Bulk deactivation repeats the owner scan for new rows](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f42-bulk-deactivation-repeats-the-owner-scan-for-new-rows). Turn off a folder of newly authored rows without IDs. The mounted probe counted 2,460, 8,100 and 28,980 reads at 40, 80 and 160 rows respectively. All values were saved.

## media-aux

Guide: [media-aux](../structure/media-aux.md#known-hazards)

- [P3 · Clearing image translation JSON can leave old pixels visible](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f43-clearing-image-translation-json-can-leave-old-pixels-visible). After Auto translation, switch to Manual and erase the result. Firefox and WebKit kept the translated pixels when the field disappeared. Inline Chromium recovered. A font edit restored the source.

- [P3 · A Vibe picker selection can send a different encoding](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f45-a-vibe-picker-selection-can-send-a-different-encoding). Select zero where zero and one exist. Request assembly used one. An accepted numeric string such as 0.25 could instead omit the reference. A numeric 0.25 worked.

## plugin-sandbox

Guide: [plugin-sandbox](../structure/plugin-sandbox.md#known-hazards)

- [P3 · Temporary plugin loading can report success while plugins stay off](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f36-temporary-plugin-loading-can-report-success-while-plugins-stay-off). During a plugins-off recovery start, choose Load until reload on a plugin already disabled for this device. Settings simultaneously reported success and that plugins were off. No runtime started. The preference was unchanged.

## settings-i18n

Guide: [settings-i18n](../structure/settings-i18n.md#known-hazards)

- [P3 · The preset comparison misses two effective prompt settings](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f44-the-preset-comparison-misses-two-effective-prompt-settings). Copy a preset and change the Author Note default or the original-role toggle on a Chat card. Card and Raw both reported no differences in mounted probes. A plain role change was visible.

## structured-memory/panel

Guide: [structured-memory/panel](../structure/structured-memory/panel.md#known-hazards)

- [P3 · Show more can leave the page count unchanged](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f38-show-more-can-leave-the-page-count-unchanged). Select page 401 of 405 through a filter, return, clear the filter and press Show more. The list stayed at 401 rows. A second press recovered.

- [P3 · Manage can miss a required-page token warning after a greeting edit](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f47-manage-can-miss-a-required-page-token-warning-after-a-greeting-edit). In a short chat change a greeting to mention a relationship and reopen Manage. The server charge changed without a chat or memory revision. The mounted panel reused the prior count until Refresh.

## ui-theming

Guide: [ui-theming](../structure/ui-theming.md#known-hazards)

- [P3 · A touch ending just inside a dialog can dismiss it](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f46-a-touch-ending-just-inside-a-dialog-can-dismiss-it). A short mobile Chromium gesture began on the backdrop and ended inside the panel. The dialog still closed, potentially losing unfinished selections.
