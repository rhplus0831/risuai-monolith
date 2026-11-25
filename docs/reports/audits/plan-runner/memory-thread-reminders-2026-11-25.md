# Memory Thread Reminders Plan audit, 2026-11-25

- Plan: `docs/plan/memory-thread-reminders.md`
- Commit audited: `6579f0990` (first draft). The two confirmation turns read the uncommitted second and third drafts
  as diffs; the third draft is the one committed with this report.
- Mode: `full`, then two confirmation turns over the changed sentences
- Models: GPT-6.2-Astra (`xhigh`), read-only, run before plan-runner (three turns, about 29 minutes, 14.4 M tokens);
  the second attempt's fresh view and this report by the drafting session's model (Claude Fable 5.2)

**No P1 is `open`.** Two P2 corrections were written after the last turn in the auditor's own wording and were not
read again (A23, A25). Three calls are the orchestrator's and the owner can undo them: A3, A7 and A9 are `narrowed`;
A20, A21 and A24 are `limitation`.

## Counts

| Severity   | First draft | Filed about the corrections | Open now                  |
| ---------- | ----------- | --------------------------- | ------------------------- |
| P1         | 3           | 0                           | 0                         |
| P2         | 10          | 6 (A20 to A25)              | 2 (A23, A25: unconfirmed) |
| P3         | 4           | 0                           | 0                         |
| unverified | 2           | 0                           | 2                         |

## How it went

1. **Audit of the first draft.** 3 P1, 10 P2, 4 P3, 2 unverified. The drafting session confirmed A1, A2, A3, A5 and
   A13 in the code before changing a sentence.
2. **First attempt.** The second draft answered every finding: two narrowed (A3, A7), one removed ("accept all",
   A9), the rest corrected sentences or slice notes. The confirmation turn confirmed sixteen, disputed three (A2,
   A6, A7) and filed A20 to A22 about the corrections. A7's remaining objection was one sentence, replaced with the
   auditor's wording.
3. **Second attempt.** A fresh sub-agent of the session's model, given the plan, this report's draft and the owner's
   two problems, answered `RESHAPE OK`: what the tab learns about a chat's threads is kept by the message that
   carries the report instead of by a report identity (D8); the chip's popover opens with the thread read and reads
   no contents, which removes the case of A22 (D13); A20 and A21 become Limitations; the Goal's wording follows A3.
   It also proposed turning the popover's buttons off while the tab knows the chat is fenced; that new rule was left
   out, since the edit route's refusal already covers the case. The drafting session checked its code claims (the
   `/threads` route answering whole records with the revision, `newestMemoryReport` in `chatStatus.svelte.ts`, the
   reroll keeping its message id and hiding the reply from the send) before applying it.
4. **Last confirmation turn.** Confirmed D12, A20 (for a reroll in place), A21, A22 and the thread walk; disputed D8
   (A23), D13 (A25) and the Current State sentence on rerolls and continues (A24). The three were corrected as the
   auditor wrote them, with no further turn.

## Findings

Each entry: severity, class, `today` or `introduced`; the plan sentence; the code; the disposition.

### P1

- **A1** (outcome, introduced). D12, first draft: the chip is drawn "next to the health badge under the same
  conditions". The badge needs one of seven health states (`src/lib/ChatScreens/DefaultChatScreen.svelte` ~1632,
  `src/ts/process/chatStatus.svelte.ts` ~320); a quiet thread is none of them, so a healthy chat would show no chip.
  **`fixed in plan`** (confirmed): the chip has a condition of its own.
- **A2** (outcome, introduced). D4, first draft: "The client names `from`: the newest message of the chat it holds."
  A branch appends a disabled comment as its newest message (`src/lib/ChatScreens/Chat.svelte` ~2225) and a send
  skips disabled messages (`shared/eligibleHistory.ts` ~14), so D5 found no position for the answer and "Still going"
  did nothing. Second draft: `from` is the newest message of the eligible history, and with none "Still going" is
  not offered. **`fixed in plan`** (both cases confirmed); what remained is A20.
- **A3** (outcome, introduced). D5 and Limitations, first draft: "'Changed' means a state change." `admitAnalysis`
  records a transition to the state a thread already has (`analysis.ts` ~651 to ~675), and a re-record keeps only the
  ended moves of the event it replaces (`reconcile.ts` ~380 to ~389), so stored transitions do not say when a state
  last changed. **`narrowed`** (confirmed): the count starts at the newest surviving event that opened or names the
  thread, or at a person's edit. The plan no longer promises a count from the last actual change of state.

### P2

- **A4** (method, today). D5/D7: `prepareRetrieval`'s placed events leave out stale and suppressed ones and its
  position map is local (`retrieve.ts` ~995 to ~1095); an old event body need not have a well-formed `openThreads`
  (`shared/structuredMemory.ts` ~1869). **`fixed in plan`** (confirmed): the function places events itself, reads
  move lists defensively, and uses the final selection after a gap recording.
- **A5** (outcome, introduced). D6: a new settings field changes the writer's fingerprint
  (`server/src/jobs/jobScope.ts` ~476), so changing it made a queued recording stale. **`fixed in plan`**
  (confirmed): the field is left out of the fingerprint, with the existing test extended.
- **A6** (method, introduced). D8, first draft: the three read triggers need not run when the first report with a
  list arrives, a failed read was not told from an empty one, and a late answer could undo a local edit.
  Second draft: five rules (the report is the base, own edits, a successful read subtracts, a failed one changes
  nothing, answers are matched to the chat and the report's message). **`fixed in plan`** (the rules confirmed);
  what remained is A21.
- **A7** (outcome, introduced). D7/D13: with more than 20 due the client cannot name the rest. **`narrowed`**: the
  chip and the filter count the named rows; the total feeds one line. The auditor disputed the sentence "the next
  reply lists them" (the same 20 can be listed again); it now reads "later replies list them as places open", the
  auditor's wording, which the last turn found accurate. The plan no longer promises access to unlisted quiet
  threads before a later reply.
- **A8** (method, introduced). D11: `PagesTab.svelte` reads `id` from any focus (~485, ~734), and the panel's kept
  contents hold no thread count. **`fixed in plan`** (confirmed).
- **A9** (outcome, introduced). D17: "accept all" could apply a proposal over a person's newer choice and kept
  running after the tab was left. **`narrowed`** (confirmed): "accept all" is removed, and a proposal is dropped
  when its thread is edited, gone or no longer unresolved. The plan no longer promises accepting several proposals
  in one press.
- **A10** (method, introduced). D15: "the newest 20 events" was not an order the code has, and restored records can
  exceed the writer's limits (`restore.ts` ~54). **`fixed in plan`** (confirmed): the last 20 of the chapter call's
  order, with texts cut to the limits.
- **A11** (method, today). D16: `answerJson` extracts from the first `{` to the last `}` (`analysis.ts` ~420), so
  the outer shape of the answer cannot be required. **`fixed in plan`** (confirmed).
- **A12** (method, today). D17: the test run's toast is for a `done` with a bad payload only, and says "test run"
  (`memoryRecordPress.ts` ~91 to ~146). **`fixed in plan`** (confirmed): the chapter press's branches with strings
  of the review's own.
- **A13** (outcome, today). D3: `MemoryEventFacts.svelte` (~70) prints the stored state code, so Timeline and Log
  would still say `paused`. **`fixed in plan`** (confirmed).
- **A20** (outcome, introduced; filed about A2's correction). D4/D5, second draft: a `from` that is not among the
  send's entries gives no position. An in-place reroll hides its target (`server/src/prompt/runner.ts` ~1548,
  `step.ts` ~215); when the target is the message `from` names, the rerolled reply's report counts from the old
  event and lists the thread again. Trigger: press "Still going" after a reply, then reroll that reply.
  **`limitation`** (confirmed for a reroll in place), class set to `edge` by the orchestrator: it needs an answer
  followed by a reroll of that same reply, nothing is lost, D8 keeps the thread out of the list (the tab's own edit
  is kept across the reroll, and a read finds `from` at the report's message), and the next reply counts from the
  answer again. The plan does not promise that the reroll's stored report is right. After a reroll that removes the
  reply, the answer names a message that is gone: the Limitation for a missing message applies.
- **A21** (outcome, introduced; filed about A6's correction). D8, second draft: a thread leaves the list when its
  `reminder.from` is "at or after the report's message". Trigger: disable the newest reply while its report lists a
  quiet thread, press "Still going" (which names the message before it), reload before the next send: the thread is
  back until the next reply. **`limitation`** (confirmed), class `edge`: it needs the newest reply disabled before
  the answer.
- **A22** (outcome, introduced; filed about D13). The popover offers Done, Cancel and On hold for every thread of
  the standing list, but the list is refreshed only on D8's three triggers, and a recording that follows the reply
  can close a listed thread (`writer.ts` ~1057). Opening the chip then offers "On hold" for an ended thread, which
  reopens it (`edits.ts` ~333). **`fixed in plan`** by the reshape (confirmed): the popover opens with the thread
  read and lists only what the standing list holds after it.
- **A23** (outcome, introduced; filed about the reshaped D8). "A report in another message starts with nothing
  learned." Switching to a saved candidate restores metadata with no report (`shared/rerollCandidates.ts` ~137 to
  ~175), so the newest valid report becomes an earlier message's and an answered thread came back until a read.
  **Corrected, not confirmed:** what the tab learned is kept until a report arrives in a later message, since an
  answer that held for a later message holds for an earlier one.
- **A24** (outcome, today). Current State, third draft: "A continue writes its report into the message it extends."
  A streaming continue writes generation info only onto a reply that already has some (`writeReplyGenerationInfo`,
  `server/src/prompt/runner.ts` ~2310), so a continue of a typed or imported message stores no report and the
  screen keeps the older one. **`limitation`**: today's behavior, outside this plan; the sentence now says only that
  a continue keeps the message id. Filed in the found-issues inbox.
- **A25** (outcome, introduced; filed about the reshaped D13). With no quiet thread left, "Ask for suggestions"
  opened the quiet filter, which no longer exists, and a review of the fallback filter's threads would start.
  **Corrected, not confirmed:** the button is off while no row is left, and a `review` target sends the quiet
  threads only and nothing when none is left.

### P3

- **A14** D7 wording ("nothing is stored") and the validator's bounds: **`fixed in plan`** (confirmed).
- **A15** D14 wording (admission, retries, the empty result): **`fixed in plan`** (confirmed).
- **A16** The existing panel tests against the new default filter: **`slice note`** in slice 5 (confirmed).
- **A17** What a new guide needs: **`fixed in plan`** (confirmed).

### unverified

- **A18** The filter on a narrow screen and the popover with a phone keyboard: the plan now names the scroller, the
  fallback selection and the portal (confirmed as far as reading goes); the device checks stay in Manual Checks.
- **A19** The review's language and quality with a real model: the prompt names `writerLanguage` (confirmed); the
  model's answer stays in Manual Checks.

### Noted, not recommended

- A tab of an earlier build kept open across the update drops a whole report that lists an `on-hold` exclusion:
  a Limitation.
- A copy that could not keep message ids keeps a `reminder.from` that names nothing there: a Limitation.
- From the confirmation turn: the shared report scan should live in `structuredMemory.svelte.ts` and identify a
  report by more than its row position, since a reroll or a continue replaces a report in place; the Goal and the
  owner decision still say "state change"; a busy job of another device surfaces through the transport's own
  `chatGenerating` alert.
