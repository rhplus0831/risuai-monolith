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

- A warm `A → B → A` chat switch over 101 cached rows still triggers one ~247 ms median (274.95 ms p95; worst sampled task 274.948 ms) main-thread Long Task on Vite dev even when every row hits `finishedRows` in `src/lib/ChatScreens/ChatBody.svelte` and style/layout is under 1% (2.075 ms total). 100 µs CDP CPU sampling (`ea831437b`, [measurement](../reports/measurements/client/warm-chat-switch-profile-2026-12-04.md)) attributes 44.61% (122.664 ms) to synchronous Svelte component/effect execution (`Chat.svelte` 142.805 ms incl., `ChatBody.svelte` 25.562 ms incl., `@lucide/svelte` icon nodes 45.288 ms incl.) and 9.33% (25.639 ms) to CBS display prepass, while the pre-cache `ParseMarkdown` entry/hashing path accounts for only 23.072 ms (8.39%, `ParseMarkdown` 2.68%). Fixing it requires chunking deferred mounts in `Chats.svelte` (`armDeferredRows`) or slimming per-row component work rather than cache relocation.
