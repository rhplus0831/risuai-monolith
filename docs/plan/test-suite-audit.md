# Test Suite Audit

The owner approved the approach on 2026-12-13. The integration branch is `test-audit`, based on `dev` at
`09ca6429e`.

**Status** · Completed on `test-audit` on 2026-12-13. The integrated code tested was `c156e713a`. Transfer to `dev` remains with the owner.

- Baseline and inventory used `1cff4f398`. Pilot repairs landed in `15e106ddf`, `70b31788f`, `8eabab475` and `ffd0edbb2`.
- Execution and selection continued through `df0bdafd8`, `21ac8a1a9`, `18f2399f8`, `99a1446c2` and `247b836e3`.
- Domain integration checkpoints were `160b1d1ac`, `dac6523ab`, `a2e62b49f` and `7af268a98`. The capture download fix is `424da9635` and the shared fatal monitor is `f937c6ffb`.
- Cross-suite preparation included `59358e8c1`, `2c1d5a1b6`, `3c0d2f68b` and `6dd469dff`. Guide and backlog reconciliation included `816e3c2bf`, `ea34ee2e7`, `5c4cb2f96` and `f4fb2828b`.
- Order and follow-up checks reached `cc30d5b0f`, `be776d10e` and `23f4ae207`. The collection comparison removed ambiguous row names in `126966e92`.
- The prior cleanup review restored a missing reply refusal check in `5bbff097c`. The browser timeout repair is `44880b8c1`. The per-card heap check is `dbb73485b` and the wrapper and boot retention fixes are `f2e307874` and `59603ff39`.
- The final browser selection work covered common startup in `e1c9e36a3`, UI actions in `252c570b6`, `b38330c14` and `bbcdb1662`, and their reviewed descriptions in `c156e713a`.
- The [audit](../reports/audits/codebase/test-suite-2026-12-13.md) links individual review records and patches. The [measurements](../reports/measurements/toolchain/test-suite-2026-12-13.md) preserve the cost comparisons. CBS behavior is unchanged pending [owner decisions](../backlog/open-decisions.md#cbs-compatibility).

## Goal and scope

Make a passing run trustworthy, catch plausible regressions and keep tests stable through behavior-preserving
refactors. Reduce the cost of understanding, changing and running the suite. Judge a change by the behavior it
protects. There is no quota for tests added, lines removed, coverage or mutations killed.

Review every Vitest file and Playwright spec, including the recent cleanup. Include their mocks, fixtures, helpers,
setup, runner selection, reporting, caches, validation scripts and [CI](../structure/build-test-platforms.md#ci).
Follow each tested contract into the product and its consumers. Keep unrelated product review out of this project.

At `09ca6429e`, `pnpm check:tests --report` counts 899 Vitest files and 33 Playwright specs, with 513,741 test
lines. The Vitest files split across `src` (549), `server` (280), `shared` (46), `util` (19) and the root (5).
Track supporting files separately. Inventory checks alone establish neither execution nor regression detection.

## Roles and branches

- Use **Sol** for delegated file discovery, code search and caller tracing. Prefer `gpt-6.2-sol` within the Sol family.
  Give each reader the repository instructions, revision, paths, question and evidence to return. Readers work read-only.
- Run independent areas in parallel. Assign a different agent to verify a finding from the product contract and a
  reproducer. Keep the original reviewer, implementer and independent verification roles clear in the review record.
- There is no owner-imposed limit on elapsed time, usage or number of agents. Respect platform and machine limits.
  Coordinate full-suite runs and shared browser ports. Record the revision, evidence and next work at each handoff.
- Workers may use separate Git branches and worktrees based on the assigned `test-audit` commit. Use sibling paths
  outside the checkout and names such as `test-audit-work/chat-store`. Git reserves `test-audit` itself as a branch,
  so it cannot also be a branch directory. Give each shared helper or runner file one writer at a time.
- Local automatic commits are authorized. Commit focused, verified changes with conventional titles. Keep product
  fixes separate from cleanup. The coordinator reviews each worker diff and integrates the relevant commits onto
  `test-audit` in dependency order. Retest the combined result. Keep temporary mutations and raw logs out of commits.
  Leave the final merge into `dev` for owner approval.

## Review sequence

1. **Establish the baseline.** Record the revision, Node and pnpm versions, inventory and runner results. Use
   `pnpm check:tests` and `pnpm --silent test:agent --whole --force --no-rerun`. Record failures, skips and
   unhandled errors separately. Compare timings only under comparable load and cache conditions.
2. **Calibrate on the harness and storage.** Reproduce the pilot cases below in isolation. Check how many
   initial candidates survive independent review and adjust the search criteria before expanding.
3. **Check execution.** Trace selection through actual collection, reporting, exit status and replay. Exercise
   empty, skipped, failed and interrupted runs, mixed results, slow tags and changed-file selection. Compare selected
   browser specs with the UI paths they drive. Keep first-run failures visible even if a retry passes.
4. **Read the full suite by domain.** Start with chat storage, sync, draft recovery, server persistence, backups
   and restore. Continue through generation and streaming, Structured Memory, other server, shared and client areas,
   UI and browser flows. Map each file to its owner, revision, reviewer and result, including clean reviews.
   Reconcile the list against the inventory after moves, splits and new files.
5. **Cross-check shared code.** Review duplicate setup and existing abstractions across areas after the local
   reviews. Compare mock defaults, consumers, teardown and scope before choosing a common helper. For example, check
   the four client chat store suites against the [existing factory](../../src/ts/storage/tests/serverAuthMock.ts)
   and [shared setup](../../src/ts/storage/tests/chatStoreHarness.ts). Preserve file-local Vitest mock registration.
6. **Verify and triage.** Independently check candidates before remediation. Rank false passes and missed critical
   outcomes first, then isolation, timing and refactor sensitivity, then readability and measured cost. Record
   confirmed test defects, product defects, intentional checks, duplicates, disproved claims and unresolved evidence.
7. **Fix and re-audit.** Work in small batches by impact. Have a second reader check the combined diff, especially
   deleted assertions and shared defaults. Repeat the relevant fault probes and reconcile the final inventory.

### Pilot cases

| Case                                                                       | Evidence to obtain                                                                                                                                                                        |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Rerun results](../../util/agentTestResults.mjs)                           | Start with one failing file. Compare a missing result, all skipped, another failure and a genuine pass. Check wrapper exit, summary and cache replay.                                     |
| [Browser selection](../../util/agentE2e.mjs)                               | Compare selection for individual Suggestion and Pages changes with explicit runs of `perChatSends.spec.ts` and `structuredMemoryUi.spec.ts`.                                              |
| [Message positions](../../src/ts/storage/tests/chatStore.messages.test.ts) | Subscribe to a missing ID, insert in the middle and check the new position. Compare with tail insertion and repeat without the invalidation notification.                                 |
| [Mixed batches](../../src/ts/storage/tests/resourceSyncChats.test.ts)      | Vary UTF-8 byte accounting and repeated serialization separately. Check the title against the assertions. Preserve any justified performance requirement with an appropriate measurement. |

Recheck the Test tooling entries in the [issue inbox](../backlog/found-issues.md) at `1cff4f398`. Treat previous
reports and preliminary experiments as leads. Record what the current tests actually detect.

## Standards for changes

- For each material gap, name a plausible wrong result, the relevant input and the observable expected result.
  Compare the original suite and the proposed test on intact and deliberately broken code in a disposable copy.
  Require failure for the intended reason and success after restoration. Investigate equivalent mutations and setup
  failures separately. Use broader fault injection and repeat runs for writes, sync, loss recovery and restores.
- Check cancellation, retries, ordering, partial failures and boundaries where relevant. Prefer controlled clocks
  and explicit completion signals. Verify cross-layer promises through a real round trip. Keep meaningful I/O,
  failure-injection and performance checks. Document the replacement protection before removing a useful assertion.
- Separate duplicate **scenarios** from duplicated **preparation**. Consolidate cases only when they guard the same
  failure. Reuse or extract local helpers, typed mock factories, fixture builders, setup and teardown where they
  change together. Parameterize equivalent cases with distinct inputs and clear failure names. Keep decisive inputs,
  actions and expected values visible. Keep per-test state isolated and client and server helpers separate.
  Remove unused helpers, simplify overlapping or option-heavy helpers and test all consumers.
- Fix unambiguous product defects after reproducing them with a regression test. Refer unclear intent, changes to
  user experience, compatibility, data formats, major redesigns and correctness versus performance trade-offs to the
  owner. Continue independent work while the decision is pending.

## Evidence and transfer to dev

Record each finding's ID, severity, revision, test and consumer locations, protected behavior, reproduction, independent
verdict, disposition, fix commit and verification. Distinguish inspection from execution. Put the dated report in
[`docs/reports/audits/codebase/`](../reports/audits/codebase/) and index it in [Audits](../reports/audits/README.md).
Account for open issues, owner decisions and manual checks using the [backlog rules](../README.md#backlog).

Follow [repository verification](../../STRUCTURE.md#verification) on each change. Use the
[Vitest recipes](../structure/test-harness.md#recipes) and [browser recipes](../structure/playwright-harness.md#recipes).
On the integrated result run `pnpm check`, `pnpm format:check`, `pnpm check:tests`, `pnpm check:docs`, bare
`pnpm --silent test:agent`, `pnpm --silent test:agent --all --force --no-rerun` and
`pnpm --silent test:agent --e2e --all --force`. Run `pnpm build` for build changes. Report blocked or skipped checks
as unverified. Include coverage of the review, unresolved items and the tested commit in the handoff.

Before handoff, check the working tree, run `git diff --check dev...test-audit` and inspect
`git log --oneline dev..test-audit`. Verify `git merge-base --is-ancestor dev test-audit`. If `dev` advanced
independently, merge it into `test-audit`, review new or affected paths and rerun integration checks. Recheck
ancestry immediately before transfer. Only after owner approval, from a clean checkout of `dev`, run
`git merge --ff-only test-audit`. If it refuses, reconcile on `test-audit` and reverify. Never force-update `dev`.
