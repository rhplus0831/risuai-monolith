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

Sources the entries name (drop a line when no entry names it any more):

- [Send preparation, 2026-11-26](../reports/measurements/server/send-preparation-2026-11-26.md): `util/sendProbe.mjs`
  on one long real chat.

## Contents

- [server-generation](#server-generation) (1)

## server-generation

Guide: [Server generation: jobs, channels, transforms, LLM and token routes](../structure/server-generation.md#known-hazards).

- Every send runs the history's scripts again for every history message: `assemblePrompt` awaits one
  `scripts.process(..., "editprocess")` per entry and keeps no result between sends. Each call is a script worker round
  trip when a script of that mode applies and the job's cache has no result for the text (`runScriptTail` in
  `server/src/prompt/scripts.ts`).
  On a long chat this is most of what a send prepares once its token counts are cached: 772 worker calls, 2.6 of 2.9 s.
  Measured on 2026-11-26 at `9a03c3133` with `util/sendProbe.mjs --tokenizer-caching on` (a preview of a
  384-message, 7.0 MB chat, warm median of four runs).
  [History loop](../../server/src/prompt/assemble.ts#L1816) ·
  [Measurement](../reports/measurements/server/send-preparation-2026-11-26.md#real-chat)
