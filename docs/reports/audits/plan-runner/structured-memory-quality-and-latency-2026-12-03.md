# Structured Memory Quality and Latency Plan audit, 2026-12-03

- Plan: `docs/plan/structured-memory-quality-and-latency.md`
- Commit audited: `5b793b27d`. The confirmation turns read the uncommitted corrections in the working tree; the
  revised plan is the one committed with this report.
- Mode: `full`, then two read-only confirmation turns over the changed sentences.
- Models: GPT-6-Astra (`xhigh`, read-only, 3 turns, about 20 minutes and 10.7 M tokens), at the owner's choice
  instead of Sol; `read_only_violation: false` after every turn. Fresh view: a Claude Opus 5.5 sub-agent with a
  fresh context (about 9 minutes), which answered `RESHAPE OK`.

**No P1 is `open`.** Four calls are the orchestrator's and the owner can undo them: **A1** is `narrowed` (an applied
manual compaction is undone by editing, not by Revert), **A4** and **A5** are `narrowed` (D6 no longer overlaps any
retrieval embedding; the plan no longer promises faster retrieval, only concurrent card counting and an Embeddings
meter), and **A12** is a `limitation` (an already-oversized imported section cannot be restored by editing after a
manual compaction).

## Counts

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------- | --------------------------- | -------- |
| P1         | 1           | 0                           | 0        |
| P2         | 5           | 1                           | 0        |
| P3         | 3           | 0                           | 0        |
| unverified | 2           | 0                           | 0        |

## How it went

1. **Audit.** Astra found the Decisions hold for D2, D3, D4, D7, D9 and D11. It confirmed that `best` already holds a
   score for every section with a vector, so D4's extra slot needs no new embedding call; that stored context
   reports tolerate unknown fields, so D5 needs no migration; that job timing already measures overlapping calls as
   a wall-clock union; and that wave 1 (slices 1 and 2) shares only `read.md`. D6 carried most findings.
2. **First attempt.** Every finding was sorted and corrected; A4 and A11 were narrowed by removing the speculative
   excerpt pre-warm and the selection-local count cache. The confirmation turn confirmed 8 of 11, disputed A1's
   narrowing (through the new A12), A3's unstated precedence and one A5 sentence.
3. **Second attempt.** The fresh view judged A1 rare (undo after the person compared and pressed Apply) and A12 not
   reachable from app-made data, found that the remaining query/record overlap saves nothing on warm sends and, as
   specified, could end the server with an unhandled rejection, and moved `eventsStatus` into `rankEvents`. Its code
   claims were checked against `server/src/main.ts:59`, `server/src/prompt/memory/structured/edits.ts:223` and
   `retrieve.ts:476`. The last Astra turn confirmed D6, A5 and A1, and corrected two phrases (what opens the events
   lane; where an oversized body comes from), applied in its own wording without a further turn.

## Findings

### P1

- **A1 — standalone compaction cannot use the existing Revert.** `outcome`, introduced. D8 promised "a
  `kind: "compact"` history entry so existing Revert undoes it cleanly". `revertChange` refuses an entry without
  `eventId` (`server/src/prompt/memory/structured/pages.ts:934`), `revertGroup` ties a `compact` to the patch
  before it with the same event (`pages.ts:870`), and the client hides Revert without `eventId`
  (`src/ts/process/structuredMemory.svelte.ts:2893`). Trigger: apply a preview, then try to undo it from history.
  **Narrowed:** Apply goes through `editBody` with `userCorrected` kept as it stood, so its `kind: "edit"` entry
  keeps the prior text in `before`; history shows it as a word diff, and the person restores it by editing. The
  plan no longer promises one-click Revert of a manual compaction (new Limitation). Confirmed. Class kept
  `outcome`; the fresh view rated it rare, since the compare step comes before Apply.

### P2

- **A2 — D1 dropped comment removal and space-free matching.** `outcome`, introduced. `searchMatch` removes
  `{{// }}` and `{{comment: }}` and all ASCII spaces (`shared/lore/activation.ts:267`, `:302`); `pages.test.ts:42`
  pins both. **Fixed in plan:** comments removed first; a spaced name also matches in its space-free form, each at
  `namesKey` boundaries. New Limitation: a one-word title no longer matches text that splits it with a space.
  Confirmed.
- **A3 — the listed inputs cannot give an exact events-lane reason.** `method`, introduced. Similarity, failure and
  deferred counts are send-wide (`server/src/prompt/memory/structured/retrieve.ts:346`, `:366`); `rankEvents`
  returns only `open` and `ranked` (`retrieve.ts:473`); targets floor to zero (`shared/structuredMemory.ts:2563`);
  Flow removes events from the lane (`lanes.ts:152`, `step.ts:425`). **Fixed in plan:** `rankEvents` returns
  `eventsStatus` itself and its early returns are the precedence (`retrieve.ts:476`): `"off"` for a zero target,
  `"open"` by similarity or a past-reading cue, then for a closed lane `"embedding-failed"`, `"closed"`,
  `"embedding-cold"`, `"no-match"`; the lane-level `"budget"` value is dropped, since budget drops already show per
  event. Confirmed, with the opening condition worded as Astra corrected it (participants never open the lane).
- **A4 — speculative evidence vectors could change event ranking.** `outcome`, introduced. A warmed excerpt
  published through `HypaProcesser.addText` (`server/src/prompt/embeddings.ts:676`) can equal a deferred event key
  line (`retrieve.ts:264`, `:358`). **Narrowed:** the pre-warm is removed; only the query embedding overlaps record
  misses. The plan no longer promises single-round-trip retrieval on closed-event turns. Confirmed.
- **A5 — the latency Limitation understated sources and sequential work.** `method`, today. Up to 48 event
  candidates and 96 sources reach `used` (`retrieve.ts:119`, `:124`, `:588`); record misses go in chunks of 50 one
  after another (`embeddings.ts:521`). **Narrowed:** the query/record overlap is removed too (on warm sends
  `records()` makes no provider call, `embeddings.ts:659`, and a query promise left unawaited would end the
  server, `server/src/main.ts:59`); the Limitation now says retrieval embeddings stay sequential, and D10 records
  the overlap. The plan no longer promises faster retrieval embeddings. Confirmed.
- **A6 — wrapping `fetchImpl` left the body read out of the meter.** `method`, introduced. `embeddings.ts:174`
  awaits `fetchImpl`, then `response.text()` at `:180`. **Fixed in plan:** remote requests are metered through the
  body read. Confirmed.
- **A12 — some compacted sections cannot be restored by editing.** `outcome`, introduced, filed about A1's
  correction. Imports accept section bodies over the 4,000-character editor limit
  (`server/src/prompt/memory/structured/restore.ts:103`, `shared/structuredMemory.ts:251`); after compacting one,
  the editor (`src/lib/Others/StructuredMemory/PagesTab.svelte:444`, `:1557`) and the edit API
  (`server/src/prompt/memory/structured/edits.ts:185`) refuse the original text. The text stays in history.
  Reclassed `edge`: no writer, merge, inherit, editor or app export path makes a body over the limit from in-limit
  data (`patches.ts:481`, `:545`, `pages.ts:1279`, `inherit.ts:134`); only already-oversized imported or restored
  data holds one. **Limitation:** such a section cannot be restored by editing after a manual compaction.

### P3

- **A7 — `isContextReport` does not exist.** The parser is `parseContextReport` (`shared/contextReport.ts:347`).
  Fixed in plan.
- **A8 — slice inventory and sharing claims.** Prune coverage lives in `server/src/tests/storageGc.test.ts:539`;
  run-kind coverage in `memoryStore.test.ts:1213` and `memoryStore.history.test.ts:1041`; slice 4 needs no
  `assemble.ts` edit; slice 5 needs no `structuredMemory.svelte.ts` edit. Fixed in plan.
- **A9 — adding a run kind leaves old partial-index predicates in place.** `memoryStore.ts:603` interpolates
  `MEMORY_RUN_KINDS` into three `writer_*` indexes created `IF NOT EXISTS` under fixed names (`:614`). Fixed in
  plan: slice 6 gives them a lifecycle and tests reopening an existing database.

### Unverified

- **A10 — bit-for-bit vector parity after rebatching.** Moot after A4: no record or excerpt batch changes.
- **A11 — tokenization concurrency speedup.** The local tokenizer worker runs counts one at a time
  (`server/src/prompt/tokenizers/workerHost.ts:149`) and `assemble.ts:1577` already memoizes counts per send. **Narrowed:** the
  selection-local line-count cache is removed; card counting is concurrent submission, its gain measured, not
  promised.

## Noted, not recommended

- Preview results can disappear from retained terminal receipts (`server/src/jobs/generationJobs.ts:621`); the
  existing lost-result handling covers it, with no durable proposal storage.
