# Structure guide audit, 2026-11-27

The audit covered `STRUCTURE.md`, Doc Maintenance, the ownership rules and all 43 guides at `b87c3f84d`. The previous
full audit read `744d17cad`. [Previous report](structure-audit-2026-11-18.md)

It had two goals: make every claim match the source again, and remove text that does not earn its place. One session per
guide read the guide against the source and the commits since the last audit, and edited it. A second reader then
checked each edit against the source, including every fact that left a guide.

## Results

| Measure                                                 |    Before |     After |
| ------------------------------------------------------- | --------: | --------: |
| Index and guide Markdown, bytes                         | 1,103,298 | 1,013,370 |
| Guides                                                  |        43 |        44 |
| Repository-wide invariants, bytes including subsections |     8,074 |     7,403 |
| Files above the 36,000-byte target                      |         5 |         0 |
| Headings above the 7,000-byte target for their own text |         2 |         0 |
| Size warnings from `pnpm check:docs`                    |         8 |         0 |
| Ownership rules                                         |       360 |       401 |

The guide sessions made 987 changes. They corrected 252 claims the source contradicted, of which 63 would have sent an
editor to the wrong file or let them break a rule. They removed 2 references to things that no longer exist, added 339
facts, moved 95 within a guide, and made 299 trims. The table below has the count for each guide.

## What changed in the map

- **Index invariants.** D7 is new: a trashed chat is read-only until restored, and job starts, memory starts,
  checkpoints and search each enforce that separately. D6 no longer says the other chat routes rely on tab and plugin
  checks, because the server's MCP tools filter archived groups by id themselves. P1 says the Vite injection of
  `__NODE__` is a dev-server behavior. V1 no longer describes how the bare gate picks a side, and links to the wrapper's
  guide. Details that an owning guide or a source comment states were replaced by links.
  [Invariants](../../../../STRUCTURE.md#repository-wide-invariants)
- **Task index.** Twenty-two rows were reworded to name more of the tasks their guide owns: context reports, response
  checks, Timeline chapters and thread reminders, screenshots and message jumps, chat-file import and export, client
  chat trash and memos, the generation socket, job stage timing, durable file writes, server message search, generation
  receipts and the send timing probe. A routing test over 40 recent commit subjects had picked the owning guide for 25
  before the rewording. The glossary defines a chat binding. [Task index](../../../../STRUCTURE.md#choose-by-task)
- **A new guide.** The Playwright stack, spec selection, two-client checks and the browser scripts moved out of the test
  harness guide, which was 518 bytes under its hard limit. The test harness guide is now 26,780 bytes and the new guide
  10,345. [Playwright harness](../../../structure/playwright-harness.md) ·
  [Test harness](../../../structure/test-harness.md)
- **Ownership.** Sixty-seven tracked paths changed owner, besides the Playwright paths. Most were tests and helpers that
  fell to a directory fallback: the chat trash tests lead to server resources, the wrapper's scope module to the test
  harness, the archived-group filter to characters and modules. Shared files such as `chatStatus.svelte.ts` and the
  slash command grammar list each guide's part. [Ownership rules](../../../structure/ownership.json)
- **Moves between guides.** Sixteen facts moved to the guide that owns them, and two duplicates were removed. Examples:
  the archived-group rule of message search now sits with the server route, the memory task registry's runtime state
  with memory, and the snapshot wait's page lifetime with the backup flow.
- **Doc Maintenance.** The fact-ledger step states its base revision and what `--strict` excludes. The size limits name
  the files the checker measures. `docs:due --verified` is described as recording the current `HEAD`.
  [Doc Maintenance](../../../structure/README.md)

## Where the guides had drifted

- **Chat Trash.** It landed after the previous audit and reaches most areas. The notes of 34 guides mention it: which
  writes a trashed chat refuses, which lists and searches omit it, and what a restore brings back.
- **Chat memos** and **archived groups** had the same shape: one feature, many guides, each missing its own part.
- **A rule stated for one side that the other side implements separately**, such as which socket set allows a chat
  patch, where a plugin send checks the chat binding, and which path stores a reply's context report.
- **Recipes and test commands that named an old path**, and `Not tested` gaps a later test closed.
- **Text the source already states.** Most of the 299 trims replaced a field list, a call sequence or a test-case
  inventory with a pointer to the type, the function or the test file.

| Guide                        | Wrong | Gone | Added | Moved | Trimmed | Bytes before | Bytes after |
| ---------------------------- | ----: | ---: | ----: | ----: | ------: | -----------: | ----------: |
| app-shell                    |     5 |    0 |     9 |     2 |      12 |       27,988 |      23,149 |
| assets                       |     4 |    0 |     3 |     1 |       3 |        9,317 |       8,370 |
| backup-sync-hub              |     4 |    0 |     9 |     2 |       3 |       26,098 |      21,609 |
| build-test-platforms         |    11 |    0 |     7 |     3 |      13 |       35,201 |      30,210 |
| cbs-rendering                |     7 |    0 |     8 |     2 |       6 |       33,863 |      30,885 |
| characters-modules           |     7 |    0 |     8 |     4 |       5 |       35,608 |      34,034 |
| chat-pipeline                |     4 |    0 |    12 |     4 |       3 |       34,513 |      35,915 |
| chat-store                   |    12 |    0 |    13 |     5 |       9 |       32,194 |      31,951 |
| chat-transcript              |     3 |    0 |     5 |     2 |       4 |       11,823 |      11,453 |
| diagnostics                  |     5 |    0 |    11 |     2 |       4 |       21,529 |      21,224 |
| draft-recovery               |     9 |    0 |     8 |     0 |      13 |       26,656 |      25,043 |
| global-api                   |     0 |    0 |     8 |     2 |       4 |       10,573 |       9,830 |
| live-update-feed             |     2 |    0 |     5 |     2 |       8 |       11,351 |      10,877 |
| live-updates                 |     5 |    0 |     7 |     1 |       6 |       14,389 |      13,812 |
| llm-requests                 |     9 |    0 |     9 |     4 |       9 |       35,391 |      32,164 |
| mcp                          |     2 |    0 |     8 |     3 |       8 |       15,375 |      14,625 |
| media-aux                    |     1 |    0 |     6 |     2 |       7 |       11,962 |      11,815 |
| memory                       |     7 |    0 |     4 |     2 |       6 |       37,874 |      33,741 |
| network-jobs                 |     8 |    0 |     9 |     3 |       8 |       26,891 |      26,893 |
| persistence                  |     5 |    1 |     9 |     1 |       6 |       35,067 |      31,637 |
| plugin-chat-instances        |     7 |    0 |     4 |     2 |       1 |       17,238 |      12,881 |
| plugin-data-access           |     6 |    0 |     2 |     2 |       2 |        9,785 |       9,489 |
| plugin-sandbox               |     8 |    0 |     8 |     3 |      11 |       29,792 |      27,042 |
| resource-sync                |     9 |    0 |     8 |     2 |       7 |       33,185 |      30,641 |
| scripts-triggers             |     6 |    0 |    12 |     2 |       3 |       18,757 |      20,327 |
| self-host-server             |     9 |    0 |    12 |     4 |      11 |       30,152 |      28,166 |
| server-backups               |     4 |    0 |     9 |     3 |       7 |       15,286 |      16,213 |
| server-generation            |    12 |    1 |     9 |     1 |      17 |       35,905 |      32,237 |
| server-resources             |     7 |    0 |     8 |     3 |       5 |       25,893 |      24,964 |
| settings-i18n                |     6 |    0 |     9 |     7 |      13 |       33,483 |      26,532 |
| structured-memory (README)   |     0 |    0 |     8 |     0 |       0 |        3,641 |       4,293 |
| structured-memory/lifecycle  |     8 |    0 |     5 |     1 |       6 |       32,035 |      26,091 |
| structured-memory/pages      |     7 |    0 |     3 |     1 |       7 |       12,853 |      12,134 |
| structured-memory/projection |     4 |    0 |     4 |     1 |       8 |       16,673 |      14,420 |
| structured-memory/read       |     5 |    0 |    16 |     1 |       5 |       39,813 |      34,655 |
| structured-memory/rebuild    |     6 |    0 |     7 |     0 |      11 |       26,483 |      21,534 |
| structured-memory/records    |     7 |    0 |     6 |     2 |       6 |       37,931 |      33,247 |
| structured-memory/threads    |     1 |    0 |     3 |     2 |       6 |       18,268 |      15,711 |
| structured-memory/writer     |     7 |    0 |    13 |     1 |       9 |       37,060 |      30,768 |
| test-harness                 |     6 |    0 |     8 |     2 |       5 |       39,482 |      26,780 |
| tokenizers                   |     2 |    0 |     6 |     1 |       9 |       13,869 |      11,924 |
| translation                  |     6 |    0 |     6 |     2 |       9 |       24,359 |      22,878 |
| ui-theming                   |     9 |    0 |    15 |     5 |       4 |       30,578 |      31,298 |

The byte columns include the later moves between guides and the split.

## Verification

- `pnpm check:docs` passed for outlines, links, source paths, budgets, ownership and verification records, with no size
  warning. `pnpm check:tests` passed for the slow-test table. The stale scan found no identifier missing from the
  source.
- The second readers raised 36 objections across 43 edits: a sentence stated for all cases that holds for some, or a
  removed fact whose named destination lacked a detail. The editing sessions fixed 22 and restored 14 to the guide.
- The fact ledger compared the `Files` and `Flows` identifiers of every guide before and after. Twenty-two identifiers
  left 12 guides, and each has a destination in the session's note or the move record.
- The index had one reader for its proposal, so the orchestrating session checked each detail it dropped against the
  named destination. Six had none and stayed in the index: the default test environment, `satisfies` for mock defaults,
  theme opacity modifiers, the masked credential read, the server's type stripping, and Realm's HTML trim.
- An incoming-link check resolved the 37 references to guide headings from other documents and source comments. The one
  unresolved reference predates the audit: a line anchor in the October stabilization audit.
- All 44 guides record `b87c3f84d` as their verified revision. [Verification record](../../../structure/verified.json)

## Findings outside the guides

The sessions noted 49 places where the code looks wrong. A second reader traced each one in the source; none was run.
Forty-four hold as described, four hold in part, and one is behavior the owner already accepted. Four repeat an entry
already filed and two describe one defect from two sides. The other 43 went to the inbox as 39 entries: five were merged
into one about readers that fail on a sparse native memory row. [Found issues](../../../backlog/found-issues.md)

- The inbox also has one entry for source comments. Forty-five contradict the code and 32 omit a case.
  [Stale comments](structure-audit-2026-11-27/stale-comments.md)
- One entry covers the plugin author guide, whose chat-instance and data pages state behavior more broadly than the host
  implements.
- One entry covers the slow-test table, which is 6 bytes under its heading target and cannot be divided until
  `readSlowTable` reads more than one table.
- The known-issues entry about history scripts now says a worker round trip happens only when a script of that mode
  applies and the job's cache has no result. [Known issues](../../../backlog/known-issues.md)

Two inbox entries were retired: the test harness guide's size, by the split, and the Structured Memory read guide's
size, which is 34,655 bytes with the omitted source-reader sentence back in.

## Not done

- Two proposed splits were declined because neither guide is near a size target: a documentation-tools guide out of
  build and release (its section is 2,077 bytes), and a playground-tools guide out of media. The live-updates and
  live-update-feed sessions both recommended keeping the two guides apart.
- No source file was edited, so the stale comments stand, and guides that now point to a comment rely on it.
- `docs/reports/audits/codebase/server-client-stabilization-2026-10-26.md` cites the server resources guide for a
  restore measurement that the server backups guide now holds. Reports are not edited to follow the guides.

## Method

1. Baseline: `pnpm check:docs`, `pnpm docs:due`, and `pnpm docs:ledger --stale` at the base revision.
2. Thirty-four Sol sessions, one per guide or pair of small guides, each in one turn: read Doc Maintenance and the
   guide, list the commits to the guide's paths since `744d17cad`, check every heading against the source, edit the
   guide, and write a note with each change, each removed fact and its destination, and requests for anything outside
   the guide. A session edited only its own guide.
3. One Luna second reader per guide read the diff against the source and wrote objections with `path:line` evidence. The
   editing session answered them in a second turn.
4. One Sol session audited the index, Doc Maintenance and the ownership rules read-only. The orchestrating session
   applied its proposal after checking it.
5. After every guide session had finished: the split, by the session that proposed it; the ownership requests, by one
   session that compared the owner of every tracked path before and after; the moves between guides, by one session.
6. Luna second readers for the suspected defects and the stale comments.

## Cost

The Codex sessions used about 539 M tokens: 294 M for the 34 guide sessions and the index session (4.8 M to 14.7 M each
over their turns), 206 M for the second readers of the guides, 30 M for the second readers of the defects, and 9 M for
the comment readers, the ownership session and the moves. Wall time was about an hour and three quarters, with up to
twenty sessions at once and no heavy command running. The first audit used roughly 200 M.

## For the next audit

- The second readers cost 70% of what the editors did. They ran at the highest effort on a fast tier; a lower effort, or
  one reader per two small guides throughout, is worth trying first.

- Start the second readers only after a session's final message, not when its note appears. Sessions with two guides
  write the first note before they finish the second guide.
- Give the index proposal a second reader. Its table of trimmed details named destinations that did not state six of
  them.
- Ask the second reader for a verdict on every removed fact from the start. The first three reports listed none until
  asked, and the two measurements that had lost their figures were found only then.
- The briefs, notes, check reports and scripts are kept with the review material outside the repository, in the folder
  named after this audit.
