# Structured Memory Writer Cost Plan audit, 2026-11-30

- Plan: `docs/plan/structured-memory-writer-cost.md`
- Commit audited: `7a985a97f` (first draft). The two confirmation turns read the uncommitted corrections in the
  working tree; the revised plan is the one committed with this report.
- Mode: `full`, then one confirmation turn over the changed sentences, a fresh view, and one last turn over its
  reshape
- Models: GPT-6-Astra (`xhigh`), read-only, run before plan-runner (three turns, about 30 minutes, 11.8 M tokens);
  the fresh view and this report by the drafting session's model (Claude Fable 5.2; the fresh view a sub-agent with
  its own context, about 8 minutes).

**No P1 is `open`.** Five calls are the orchestrator's and the owner can undo them: A7, A10 and A19 are `narrowed`,
A2 is `fixed in plan` with one sentence `narrowed`, and A1 is a `limitation` whose class was changed from `outcome`
to `edge`. A19 stays `unverified` until the plan's manual checks.

Owner's answer, 2026-11-30: the five calls were put to the owner with the plan's other departures from its source
draft, and accepted as the plan has them. The plan records them under "Owner decisions (2026-11-30)".

## Counts

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------- | --------------------------- | -------- |
| P1         | 5           | 1 (A20)                     | 0        |
| P2         | 8           | 0                           | 0        |
| P3         | 5           | 0                           | 0        |
| unverified | 1           | 0                           | 1 (A19)  |

## How it went

1. **Audit of the first draft.** 5 P1, 8 P2, 5 P3, 1 unverified. Every cited path and identifier resolves; the only
   absent files are the two the plan marks new. The auditor named D26 to D33 (pending page updates) as the group
   that carries the most findings, and said the Goal survives without it. The README's re-check entries hold as
   written and the plan depends on none of them beyond the existing transport of a receipt.
2. **First attempt.** Two findings were answered by removing a mechanism: D5 (a key line that a quote repeats is not
   sent) was withdrawn (A7), and the flush with no window writes no run (A10). A19 was narrowed to a smaller batch
   with a fallback. The rest were corrected sentences. The auditor's per-Decision notes were folded in (D8's raw
   positions, D9's stored text, D21's scope, D22's absent property, D33's lease).
3. **Confirmation turn.** Of A1 to A19: 17 confirmed; A1 and A2 disputed; A19 confirmed as a mechanism and its
   promise left unverified. One new P1 was filed about A1's correction (A20). D21, D22 and D33 were confirmed. The
   two disputed corrections were dropped from the plan.
4. **Second attempt, a fresh view.** A sub-agent that had not read the plan's mechanisms as given judged "A failed
   patch call" (D1, D2) and D10's replay rule and answered `RESHAPE OK`: D1 hands the stored analysis on as stored
   and says why it is never read through the answer parser (A20 is then `moot`); a run row of an invalid shape needs
   a row changed outside the writer and recovers at the next start, so A1 is a Limitation; D10 drops its new
   containment check and corrects the existing greeting check to read the tagged entry. Its claims about the
   recovery path (`writer.ts` ~103-106 and ~570-576, `endFromError` in `memoryTasks.ts` ~1006) and the untagged
   `greetingEntry` (`prompts.ts` ~394) were read against the code before the text was applied. It probed one claim,
   A20, with the real `parseAnalysis`.
5. **Last turn.** A1, A2 and A20 confirmed, no new finding. The auditor traced A1's recovery: the reuse's pending
   row is newer than the bad failed row and is not `failed`, so the next admitted start asks the model, whether or
   not the interruption was stored first. It confirmed that every source hash version covers the text the tags are
   built from, so an accepted replay has the tag map the model saw.

## Findings

Each entry: severity, class, `today` or `introduced`; the plan sentence; the code; the disposition.

### P1

- **A1** (outcome as filed, introduced). D1: "that run is `failed` and it holds `analysis`, `openRun` hands the
  analysis on ... and the writer makes no analysis call." A stored run row is checked for its JSON, id, result and
  size only (`server/src/data/memoryStore.ts` ~407, `server/src/data/checkpointStore.ts` ~700), and the writer reads
  `analysis.event.openThreads.close` unguarded (`writer.ts` ~932). Trigger as filed: restore a snapshot whose
  replayable failed run holds an `analysis` of an invalid shape, then retry that window. **`limitation`** (confirmed),
  class changed to `edge`: an analysis the writer stored round-trips unchanged and its containers have been required
  since the type's first commit, so the trigger needs a run row edited by hand in a snapshot, a checkpoint or the
  database; captures, chat files and packages carry no runs. When it occurs the retry ends with the task's error and
  writes nothing from the row; the next admitted start asks the model again. A shape validator would cost about 50
  lines and its tests. The first attempt read the stored analysis back through `parseAnalysis`; the confirmation
  turn disputed that (A20) and it was dropped.
- **A2** (method, introduced). D10: "`openRun` replays a stored input only when it also contains the `messages` slot
  text built now." `replayedInput` already requires the stored input to contain
  `greetingEntry(...) + "\n\n" + messageEntryLabel(...)` (`writer.ts` ~403), built from the untagged greeting
  (`prompts.ts` ~394), so a tagged greeting fails that check and a window with a greeting never replays or reuses.
  Trigger: a window with a taggable greeting, a failed patch call, a retry. **`fixed in plan`** (confirmed), with
  one sentence `narrowed`: the existing greeting check compares the tagged entry, and D10 adds no containment check.
  The plan no longer promises that an input stored before the tags, or a greeting-only window whose saved greeting
  continues the new one, is rebuilt; the second is a Limitation (a reference can name a tag the new map lacks or a
  sentence the new greeting cuts short, never another sentence that still verifies). The first attempt's containment
  check was disputed, since it still accepts a saved slot that extends the current one, and was dropped.
- **A3** (outcome, introduced). D28: "one that is no longer active and pending refuses the commit." A source edit
  sets `rerecord` and leaves the stored status `active` (`reconcile.ts` ~582); staleness is derived at read
  (`shared/structuredMemory.ts` ~2210). Trigger: defer an event, edit one of its messages, flush. **`fixed in plan`**
  (confirmed): an event takes part only when the reconciled read gives it active and not stale and it carries no
  `rerecord` mark, and each closing attempt compares its stored record with the one the call was built from. Slice
  note: the writer's store needs `readChatSource` for that read (`reconcileEvents`, `reconcile.ts` ~54).
- **A4** (method, introduced). D28's closing write. `retireRerecorded` takes the first changed event as the
  replacement and appends the retired one (`reconcile.ts` ~363, ~419); a pending event being re-recorded would be in
  the change set twice, which the store refuses (`memoryStore.ts` ~569). **`fixed in plan`** (confirmed): events of
  `window.rerecords` and events marked `rerecord` take no part; this window's event is first in the write.
- **A5** (method, introduced). D31, D32: a flush with no row cleared only events "whose targets are all gone", and the
  rebuild flushed "while" a staged event was pending. `showTargets` also returns no row for `allLocked` and
  `overBudget` targets (`patches.ts` ~132, ~169). **`fixed in plan`** (confirmed): a flush settles every event that
  takes part whatever became of its targets, and the rebuild flushes once.
- **A20** (outcome, introduced by A1's correction). The parser turns `storyTime.date` from a string into an object
  (`analysis.ts` ~160, `parseStoryDate` in `shared/structuredMemory.ts` ~456), and the stored analysis holds the
  object; reading it back as an answer drops the date without a warning. Trigger: an answer with a story date, a
  failed patch call, a retry. **`moot`** (confirmed): the correction it is about was dropped, and D1 now says the
  stored analysis is not read through the answer parser.

### P2

- **A6** (method). D4's "the default analysis system message then depends on ... only": the preset's `instructions`
  are in the system frame and CBS in them expands per call (`prompts.ts` ~251, `memoryTaskHost.ts` ~260).
  **`fixed in plan`** (confirmed): only the code-owned part is promised stable.
- **A7** (outcome, introduced). D5 dropped a key line equal to a quote; a key line carries a speaker that a quote
  does not (`shared/structuredMemory.ts` ~673). **`narrowed`** (confirmed): D5 is withdrawn. The plan no longer saves
  those tokens.
- **A8** (method). D19 and a manual check promised a refusal "with a text that names the connection". The message
  names none (`server/src/llm/messages.ts` ~21), and each stage treats a failed request differently (`writer.ts`
  ~985, ~1040; `chapters.ts` ~160; `threadReview.ts` ~131). **`fixed in plan`** (confirmed): D19 states each stage's
  outcome as the code has it, with a Limitation.
- **A9** (method, introduced). D23: `run.model` is the last answer's model (`writer.ts` ~878), so two fields could not
  show the analysis and the patch model. **`fixed in plan`** (confirmed): `stageModels.analysis`, and the Log shows
  the field.
- **A10** (outcome, introduced). D31's `recorded` run with an empty window: the test run picks the newest run
  (`testRun.ts` ~114) and the count of failed runs stops at any recorded run (`shared/structuredMemory.ts` ~1844).
  **`narrowed`** (confirmed): the flush with no window writes no run. The plan no longer promises it in the Log; its
  result is the command's, and the page history holds the changes.
- **A11** (outcome, introduced). Slice 11 and a manual check promised no pending event after a rebuild; a live event
  the staged sources do not cover survives the swap (`rebuild.ts` ~578). **`fixed in plan`** (confirmed): the promise
  is about the events the rebuild recorded.
- **A12** (method, introduced). D29's per-page stamp has no target for the scene or a created page (`pages.ts` ~453,
  ~414; `patches.ts` ~486). **`fixed in plan`** (confirmed): they keep the window's stamp.
- **A13** (method). The slices named one changed expectation where the existing tests hold several
  (`server/src/tests/memoryTasks.test.ts` ~5795, ~6653, ~6776, ~6817, ~4974, ~5126; `prompts.test.ts` ~621).
  **`fixed in plan`** (confirmed): slices 1, 3 and 5 name the kinds of case.

### P3

- **A14** to **A18**: the shared-file sentence (slice 8), the client projections missing from slices 8 and 12
  (`memoryRunView`, `memoryReceiptView`), a staged health count that does not exist, the cost preview's basis, and
  D8's "always `quoteNotFound`". **`fixed in plan`** (confirmed).

### Unverified

- **A19**. The Goal's "same records" and D13's batch: the request's answer length is the prompt preset's
  `maxResponse` for every memory call (`server/src/llm/request.ts` ~547), so nothing in the checkout shows that a
  batch answer comes back whole. **`narrowed`** (the mechanism confirmed, the promise unverified): a chunk holds at
  most `sectionBodyChars` of bodies, and an answer that cannot be read falls back to single calls. Left to the
  Manual Checks.

## Noted, not recommended

- A rewind of a batch's history entry removes the surviving events' contribution to that section
  (`reconcile.ts` ~501); the plan lists it as a Limitation.
- A tab kept open across the upgrade drops a new setting on its next edit; the standing limitation.
- The health count and compaction measure length differently for astral characters (`memoryStore.ts` ~914), today.
- A split leaves event references on the original page (`pages.ts` ~1330); D30 now says so for pending targets.
- A stored run's fields are opaque to an earlier build, which keeps a `delta` patch without acting on it.
