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

- [cbs-rendering/runtime](#cbs-renderingruntime) (1)

## cbs-rendering/runtime

- The Playground lists `:` as an alias for `displayescapedcolon` in `shared/cbs/registry.ts`. Running the
  [CBS evaluator](../structure/cbs-rendering/runtime.md) on `{{:}}` returned the literal input. A leading colon goes
  through block handling. Both `{{displayescapedcolon}}` and `{{dec}}` produce a colon in
  `src/ts/parser/tests/cbs/escapes.test.ts`. See the [compatibility question](open-decisions.md#cbs-compatibility).
