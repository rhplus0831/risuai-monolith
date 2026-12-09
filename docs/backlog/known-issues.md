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

- [chat-transcript](#chat-transcript) (1)

## chat-transcript

Guide: [Chat transcript](../structure/chat-transcript.md#known-hazards).

- A warm `A → B → A` chat switch over 101 cached rows still sometimes runs one main-thread Long Task on Vite dev while `startDeferredArming` in `src/lib/ChatScreens/Chats.svelte` mounts deferred rows in `DEFERRED_MOUNT_CHUNK` chunks per animation frame. A CDP trace of 10 warm returns per fixture at `4503619cc` ([measurement](../reports/measurements/client/windowed-chat-completion-2026-12-09.md#warm-chat-switch)) keeps the longest task at 41.61 ms median (plain styled rows) and 39.87 ms (auto-translated), but 4 of 20 returns had one task of 51.56 to 64.22 ms, 68 to 220 ms after the click: one Svelte `run_micro_tasks` flush of 28.96 to 43.92 ms for the rows armed in that frame, 6.38 to 12.59 ms of garbage collection and up to 5.96 ms of `UpdateLayoutTree`. Markdown formatting and DOMPurify stay at 0 (all 101 bodies hit `finishedRows`). Bringing the worst frame under 50 ms means less work per frame: a smaller chunk, or less work per mounted `Chat.svelte` row.
