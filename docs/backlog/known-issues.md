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
- [characters-modules](#characters-modules) (2)
- [chat-pipeline](#chat-pipeline) (2)
- [chat-screen](#chat-screen) (2)
- [chat-store](#chat-store) (1)
- [chat-transcript](#chat-transcript) (1)
- [global-api](#global-api) (2)
- [llm-requests](#llm-requests) (2)
- [lorebook-editor](#lorebook-editor) (1)
- [media-aux](#media-aux) (4)
- [memory](#memory) (2)
- [network-jobs](#network-jobs) (1)
- [plugin-sandbox](#plugin-sandbox) (1)
- [scripts-triggers](#scripts-triggers) (1)
- [server-generation](#server-generation) (2)
- [settings-i18n](#settings-i18n) (1)
- [structured-memory/lifecycle](#structured-memorylifecycle) (5)
- [structured-memory/pages](#structured-memorypages) (3)
- [structured-memory/panel](#structured-memorypanel) (4)
- [structured-memory/read](#structured-memoryread) (1)
- [ui-theming](#ui-theming) (4)

## backup-sync-hub

Guide: [backup-sync-hub](../structure/backup-sync-hub.md#known-hazards)

- [P3 · A second dialog removes Cancel during a stalled download](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f40-a-second-dialog-removes-cancel-during-a-stalled-download). Pause a backup or history stream between chunks and dismiss an unrelated error. The real alert queue closed the progress display with the stream still active. The next chunk restored Cancel.

## build-test-platforms

Guide: [build-test-platforms](../structure/build-test-platforms.md#known-hazards)

- [P3 · A Bash line continuation loses multi-guide usage counts](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f35-a-bash-line-continuation-loses-multi-guide-usage-counts). Split the command immediately after docs:read with a backslash and newline. The CLI printed identical output. Synthetic transcript counts fell from four to one, losing all three headings.

## characters-modules

Guide: [characters-modules](../structure/characters-modules.md#known-hazards)

- [P2 · Deleting a main-card asset or greeting resets the pinned greeting](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f05-deleting-a-main-card-asset-or-greeting-resets-the-pinned-greeting). With an alternate greeting selected on a pinned version, delete a main-card asset or greeting. Both mounted paths persisted a change from index 0 to −1. The server resolved the snapshot’s first greeting.

- [P2 · A module lore round trip rewrites literal character text](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f30-a-module-lore-round-trip-rewrites-literal-character-text). Convert a character to a module, download its lore entries, then import into an empty module. Literal `<char>`, `<user>` and `@@end` in description, greeting and notes became macros or a depth directive. Direct conversion preserved them.

## chat-pipeline

Guide: [chat-pipeline](../structure/chat-pipeline.md#known-hazards)

- [P2 · A nested name macro inside a hidden comment can activate lore](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f34-a-nested-name-macro-inside-a-hidden-comment-can-activate-lore). In an edited reply, put {{user}} inside a multiline comment before the newline and a location name after it. The next assembled prompt included that location’s lore and the writer selected its page. Using a literal name instead suppressed both. Direct retrieval saw the already parsed text.

- [P3 · Bulk inlay reads postpone renewal of an unsent attachment](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f41-bulk-inlay-reads-postpone-renewal-of-an-unsent-attachment). Hold an attachment and open Inlay Explorer at minutes 20 and 45. Targeted renewal occurred at minute 90 for a 60-minute lease. No deletion was observed.

## chat-screen

Guide: [chat-screen](../structure/chat-screen.md#known-hazards)

- [P2 · Explicit sends can discard an unfinished reverse translation](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f21-explicit-sends-can-discard-an-unfinished-reverse-translation). With automatic input translation active, reopen chat from Settings after an interrupted translation and press Enter. The old main text was sent and the new original cleared. Picking a TXT file mid-request sent only its file tag. Continue during an edit sent the previous translation. An audio attachment control preserved the pending pair.

- [P3 · Dismissing fallback notes hides the main card’s notes](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f37-dismissing-fallback-notes-hides-the-main-cards-notes). Dismiss notes while a pinned snapshot is loading or after it fails. On an unpinned chat the same notes were hidden. With a loaded snapshot the control passed. The text remained intact.

## chat-store

Guide: [chat-store](../structure/chat-store.md#known-hazards)

- [P2 · A shorter history can leave the transcript empty at the latest revision](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f07-a-shorter-history-can-leave-the-transcript-empty-at-the-latest-revision). Cut a 300-row chat back to 90 rows from another tab while the observer holds a window starting at 100. The observer installed zero rows. Restoring a one-row checkpoint from a deep window did the same. A cached return showed a blank transcript and a wrong empty-send prompt. Stored rows survived.

## chat-transcript

Guide: [Chat transcript](../structure/chat-transcript.md#known-hazards).

- A warm `A → B → A` chat switch over 101 cached rows still sometimes runs one main-thread Long Task on Vite dev while `startDeferredArming` in `src/lib/ChatScreens/Chats.svelte` mounts deferred rows in `DEFERRED_MOUNT_CHUNK` chunks per animation frame. A CDP trace of 10 warm returns per fixture at `4503619cc` ([measurement](../reports/measurements/client/windowed-chat-completion-2026-12-09.md#warm-chat-switch)) keeps the longest task at 41.61 ms median (plain styled rows) and 39.87 ms (auto-translated), but 4 of 20 returns had one task of 51.56 to 64.22 ms, 68 to 220 ms after the click: one Svelte `run_micro_tasks` flush of 28.96 to 43.92 ms for the rows armed in that frame, 6.38 to 12.59 ms of garbage collection and up to 5.96 ms of `UpdateLayoutTree`. Markdown formatting and DOMPurify stay at 0 (all 101 bodies hit `finishedRows`). Bringing the worst frame under 50 ms means less work per frame: a smaller chunk, or less work per mounted `Chat.svelte` row.

## global-api

Guide: [global-api](../structure/global-api.md#known-hazards)

- [P2 · Iris drops prior dialogue on the second question at default context](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f25-iris-drops-prior-dialogue-on-the-second-question-at-default-context). A fresh 4,000-token profile sent the follow-up alone. The real prompt and 27 tools measured 4,675 tokens for GPT-4o and 4,554 with the local Gemini estimate before the question. At 8,192 tokens the previous exchange returned.

- [P2 · Iris strips distinguishing parts of names from replies and history](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f26-iris-strips-distinguishing-parts-of-names-from-replies-and-history). A simulated reply listing Iris (winter) and Iris (summer) became two copies of Iris on screen, in saved dialogue and in the subsequent request. The previous revision preserved both suffixes.

## llm-requests

Guide: [llm-requests](../structure/llm-requests.md#known-hazards)

- [P2 · An image sent under a rewritten role escapes the prompt budget](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f23-an-image-sent-under-a-rewritten-role-escapes-the-prompt-budget). Use Send Chat as System and a custom profile with image input and default conversion to User. A high-detail 512×512 image cost zero in the estimate and still reached the mock adapter. The estimate was 240 against 425 available. Including the image gave 495. Both earlier counters trimmed the greeting.

- [P2 · An end rule can mask a dropped audio-only turn](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f24-an-end-rule-can-mask-a-dropped-audio-only-turn). Send only audio through a GPT-4.1 profile with an End rule in User or Character role. Chat and Responses sent the earlier history and rule to a simulated provider and accepted the answer. An unchanged system role correctly refused the turn.

## lorebook-editor

Guide: [lorebook-editor](../structure/lorebook-editor.md#known-hazards)

- [P3 · Bulk deactivation repeats the owner scan for new rows](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f42-bulk-deactivation-repeats-the-owner-scan-for-new-rows). Turn off a folder of newly authored rows without IDs. The mounted probe counted 2,460, 8,100 and 28,980 reads at 40, 80 and 160 rows respectively. All values were saved.

## media-aux

Guide: [media-aux](../structure/media-aux.md#known-hazards)

- [P2 · Whisper Local stops when opening the browser cache fails](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f31-whisper-local-stops-when-opening-the-browser-cache-fails). In a fresh tab where Cache Storage exists but opening it fails, selecting a WAV triggered an alert before any model pipeline was created. The earlier library read continued uncached. A missing cache API still works.

- [P2 · A cancelled touch crop can submit a smaller region](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f32-a-cancelled-touch-crop-can-submit-a-smaller-region). On a tall image in mobile Chromium, a 140×100 gesture became a 14×10 source region when scrolling cancelled the pointer. The Translate button stayed active. Pressing it separately submitted the fragment. Keeping the gesture on the canvas produced the full selection.

- [P3 · Clearing image translation JSON can leave old pixels visible](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f43-clearing-image-translation-json-can-leave-old-pixels-visible). After Auto translation, switch to Manual and erase the result. Firefox and WebKit kept the translated pixels when the field disappeared. Inline Chromium recovered. A font edit restored the source.

- [P3 · A Vibe picker selection can send a different encoding](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f45-a-vibe-picker-selection-can-send-a-different-encoding). Select zero where zero and one exist. Request assembly used one. An accepted numeric string such as 0.25 could instead omit the reference. A numeric 0.25 worked.

## memory

Guide: [memory](../structure/memory.md#known-hazards)

- [P2 · A nonadjacent summary merge can repeat completed summary work](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f19-a-nonadjacent-summary-merge-can-repeat-completed-summary-work). With Preserve Orphaned Memory on, merge summaries 1 and 3, then delete the final message of summary 2. Both background modes requested and persisted messages 4–5 again. The ordered control started at 6.

- [P2 · HypaV2 advances coverage on a reasoning-only response](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f20-hypav2-advances-coverage-on-a-reasoning-only-response). At the default minimum of zero, a two-turn synthetic summary containing only a reasoning block became the next memory card and advanced to message three. Setting the minimum to one prevented that write.

## network-jobs

Guide: [network-jobs](../structure/network-jobs.md#known-hazards)

- [P2 · Reattaching can lose a completed plugin reply](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f22-reattaching-can-lose-a-completed-plugin-reply). With 20 seconds of simulated connection loss, both channel endpoints recovered the whole stream without detach. Detaching after 16 seconds replayed success alone, leaving the server waiting with just the prefix.

## plugin-sandbox

Guide: [plugin-sandbox](../structure/plugin-sandbox.md#known-hazards)

- [P3 · Temporary plugin loading can report success while plugins stay off](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f36-temporary-plugin-loading-can-report-success-while-plugins-stay-off). During a plugins-off recovery start, choose Load until reload on a plugin already disabled for this device. Settings simultaneously reported success and that plugins were off. No runtime started. The preference was unchanged.

## scripts-triggers

Guide: [scripts-triggers](../structure/scripts-triggers.md#known-hazards)

- [P2 · A delayed Lua helper can abort the next button handler](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f29-a-delayed-lua-helper-can-abort-the-next-button-handler). Start a token count, then encounter a handled dispatch error. When the count finished during the next handler, its variable update failed with an active job signal. Each condition alone allowed the write. Real local workers reproduced this without an artificial delay.

## server-generation

Guide: [server-generation](../structure/server-generation.md#known-hazards)

- [P2 · An empty piped name runs unrelated manual triggers](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f27-an-empty-piped-name-runs-unrelated-manual-triggers). With Setup and Reset defined, run a V2 start command containing /trigger Setup followed by /trigger {{pipe}}. Setup ran twice and Reset once, changing a stored score from 8 to 0. The earlier version stopped after one Setup. An explicit nonempty target ran only the chosen triggers.

- [P2 · A content-only lore edit overwrites order zero](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f28-a-content-only-lore-edit-overwrites-order-zero). Keep the default order placeholder when editing only a lore entry’s content via V2. A valid order of 0 became 100 and displaced an entry at 50 under a one-entry budget.

## settings-i18n

Guide: [settings-i18n](../structure/settings-i18n.md#known-hazards)

- [P3 · The preset comparison misses two effective prompt settings](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f44-the-preset-comparison-misses-two-effective-prompt-settings). Copy a preset and change the Author Note default or the original-role toggle on a Chat card. Card and Raw both reported no differences in mounted probes. A plain role change was visible.

## structured-memory/lifecycle

Guide: [structured-memory/lifecycle](../structure/structured-memory/lifecycle.md#known-hazards)

- [P2 · A branch before a revelation retains the later outcome](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f11-a-branch-before-a-revelation-retains-the-later-outcome). Record a private belief followed by public confirmation. Branch at the belief. SQLite retained the later quote, visibility and certainty. A required card asserted the outcome even though only the belief event crossed. The missing-evidence flag did not prevent this.

- [P2 · Deleting a revelation leaves its new holder informed](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f12-deleting-a-revelation-leaves-its-new-holder-informed). Ada already believes a fact, then Ben learns it in the last turn. Confirm deletion of that turn. The writer retained Ben and the next card showed him knowing it when present. No warning appeared.

- [P2 · Undoing a scene move retains the destination link](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f13-undoing-a-scene-move-retains-the-destination-link). Move between two linked places. Both reverting the move and deleting the turn restored Harbor as text while the writer and on-stage card still selected Tavern.

- [P2 · Branching after a merge can restore a relationship pointing to trash](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f15-branching-after-a-merge-can-restore-a-relationship-pointing-to-trash). Change a relationship to Robert, merge Robert into Bob, then branch before the change. The restored row pointed to absent Robert and disappeared from the card even with Bob present. A full copy retained the standing.

- [P2 · Rewinding a converted relationship can make a memory package unrestorable](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f16-rewinding-a-converted-relationship-can-make-a-memory-package-unrestorable). Convert a legacy relationship section after a writer change. Branch before that change or confirm its tail deletion. Both packages contained prose and structured relationships. Restore returned 400 with zero records. Unconverted and full-copy controls restored. The card also kept the later standing.

## structured-memory/pages

Guide: [structured-memory/pages](../structure/structured-memory/pages.md#known-hazards)

- [P2 · Merging a locked entry can join its text to the wrong owner](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f14-merging-a-locked-entry-can-join-its-text-to-the-wrong-owner). Merge a locked owner entry into an item with a different writer-created owner. The card rendered Ben’s protected text under Ada’s link. Two manually edited sides raised the expected dispute.

- [P2 · Re-merging a restored page can invalidate the exported memory package](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f17-re-merging-a-restored-page-can-invalidate-the-exported-memory-package). Merge Robert into Bob with a by-name relationship to Ada. Link it to Ada’s page, restore Robert and merge again. The row ID occurred twice. A route-level deletion using the second row’s ID removed the first. The mounted panel encountered a duplicate key before controls rendered. The restore parser rejected the package while the source chat remained available.

- [P3 · Reverting a deletion can reconnect a relationship to trash](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f39-reverting-a-deletion-can-reconnect-a-relationship-to-trash). After a writer deletes a link, merge the target into a different character. Reverting the deletion restored a disabled link to the trashed character beside the valid one. The surviving relationship remained intact.

## structured-memory/panel

Guide: [structured-memory/panel](../structure/structured-memory/panel.md#known-hazards)

- [P2 · The evidence shortcut hides the fact needing attention](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f09-the-evidence-shortcut-hides-the-fact-needing-attention). Give a common fact no remaining support. The status count was one, but its link showed nothing or just an unrelated secret. Selecting Missing evidence manually revealed the fact.

- [P2 · Creation forms open above the visible list](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f10-creation-forms-open-above-the-visible-list). Scroll to the bottom and press New page or Add fact. Mounted desktop and narrow tabs in Chromium and Firefox stayed among the previous rows with the entire form offscreen. Scrolling to the top recovered it.

- [P3 · Show more can leave the page count unchanged](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f38-show-more-can-leave-the-page-count-unchanged). Select page 401 of 405 through a filter, return, clear the filter and press Show more. The list stayed at 401 rows. A second press recovered.

- [P3 · Manage can miss a required-page token warning after a greeting edit](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f47-manage-can-miss-a-required-page-token-warning-after-a-greeting-edit). In a short chat change a greeting to mention a relationship and reopen Manage. The server charge changed without a chat or memory revision. The mounted panel reused the prior count until Refresh.

## structured-memory/read

Guide: [structured-memory/read](../structure/structured-memory/read.md#known-hazards)

- [P2 · Adding a holder can remove a common fact from its own required page](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f18-adding-a-holder-can-remove-a-common-fact-from-its-own-required-page). Put an offstage character on Always and add a common fact about that character. Adding the same character as a holder removed the fact while the page stayed required.

## ui-theming

Guide: [ui-theming](../structure/ui-theming.md#known-hazards)

- [P2 · A pending version switch can strand a chat on a deleted snapshot](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f06-a-pending-version-switch-can-strand-a-chat-on-a-deleted-snapshot). While the switch awaits lore confirmation, delete the last unused snapshot elsewhere and receive the update. Accepting the stale prompt wrote the deleted ID and pruned overrides. SQLite accepted the write. Resolution returned missingVersionId and the picker disappeared.

- [P2 · Previous-turn suggestions survive completion after the sender closes](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f08-previous-turn-suggestions-survive-completion-after-the-sender-closes). Start an ordinary send with saved suggestions. Simulate closing before settlement, append the new pair in SQLite and mount a fresh strip. The old buttons still sent their text and suppressed regeneration. The earlier strip cleared before dispatch.

- [P2 · Dragging the bottom portrait handle down shrinks its height](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f33-dragging-the-bottom-portrait-handle-down-shrinks-its-height). With a non-inlaid portrait in classic layout, drag down 30 px at constant X. Both mounted mouse and touch probes changed height from 100 to 70. The parent revision gave 130.

- [P3 · A touch ending just inside a dialog can dismiss it](../reports/audits/finished-plans/plan-post-verification-2026-12-12.md#f46-a-touch-ending-just-inside-a-dialog-can-dismiss-it). A short mobile Chromium gesture began on the backdrop and ended inside the panel. The dialog still closed, potentially losing unfinished selections.
