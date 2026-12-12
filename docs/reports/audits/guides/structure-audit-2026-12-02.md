# Structure guide audit, 2026-12-02

The audit covered `STRUCTURE.md`, Doc Maintenance, the ownership rules and all 46 guides at `af26a16c2`. The previous
full audit read `b87c3f84d`. [Previous report](structure-audit-2026-11-27.md)

Between the two audits 231 commits landed, most of them the second audit remediation plan. The guides were edited along
with those commits, so this audit looked for claims a later commit of the same plan had made untrue, facts the plan
added that no guide stated, and text the source already owns. One session per guide, or per group of small guides, read
the guide against the source and the commits since the last audit, and edited it. A second reader then checked each
edit against the source.

## Results

| Measure                                                  |    Before |     After |
| -------------------------------------------------------- | --------: | --------: |
| Index and guide Markdown, bytes                          | 1,096,770 | 1,171,456 |
| Guides                                                   |        46 |        47 |
| Repository-wide invariants, bytes including subsections  |     7,612 |     7,815 |
| Files above the 36,000-byte target                       |         0 |         2 |
| Headings above the 7,000-byte target for their own text  |         0 |         1 |
| Stale identifiers reported by `pnpm docs:ledger --stale` |         7 |         0 |
| Ownership rules                                          |       406 |       414 |

The guide sessions made 415 changes. They corrected 148 claims the source contradicted, of which 70 would have sent an
editor to the wrong file or let them break a rule. They removed 15 references to things that no longer exist, added 208
facts, moved 5 within a guide, and made 39 trims. The table below has the count for each guide.

The guides grew by about 7%. The previous audit, five days earlier, had already replaced what the source states with
pointers, so this one found few trims; most of its work was the remediation plan's new contracts.

## What changed in the map

- **Lost decision references restored.** The commit that refreshed the Structured Memory guides on 2026-12-01
  (`99c78494c`) had removed the decision reference from every `Limitations` bullet of nine of the ten guides. The audit
  put 105 of them back word for word from that commit's parent. Ten bullets never had one, and three restored
  references sit on bullets whose behavior changed since the decision: the Timeline chapters bullets of lifecycle
  (`C9`) and records (`owner, 2026-11-18`), and lifecycle's flush bullet (`D30`). The owner should confirm those.
  [Lifecycle](../../../structure/structured-memory/lifecycle.md#limitations)
- **A new guide.** The OOC session moved out of the chat pipeline guide, which had grown past its size target. The new
  guide also describes the direct answer route on the server, which no guide stated. The chat pipeline guide is 33,662
  bytes and the new guide about 12,300. [OOC session](../../../structure/ooc-session.md) ·
  [Chat pipeline](../../../structure/chat-pipeline.md)
- **Index invariants.** S3 is new: `scopeCss` drops unapproved CSS `@import` hosts, and a component that renders chat
  CSS re-renders when the import policy changes. R1 names the file that holds `appVer`. D2 points sends at
  `resolveChatBinding` and model-root writes at `writeModelRoot`. V9 gives the module graph as its reason, since no
  coverage run exists. Three details an owning guide states were shortened in D2, P2 and S1.
  [Invariants](../../../../STRUCTURE.md#repository-wide-invariants)
- **Task index.** Ten rows were reworded and one added. A routing test over 40 recent commit subjects had picked the
  owning guide for 27 before the rewording; the new wording covers 7 of the 13 misses. The glossary defines a
  generation job, its owner tab and a handoff. [Task index](../../../../STRUCTURE.md#choose-by-task)
- **Ownership.** Forty-nine tracked paths changed owner: the server's character trash and two store tests lead to
  server resources, chat history's capture module to chat history, the CSS import policy to CBS rendering, the server
  translation tests to translation, the OOC paths to the new guide, and tests that had fallen to a directory fallback
  to the guide of the code they exercise. `pluginReadBaselines.ts` is shared between the two plugin guides.
  [Ownership rules](../../../structure/ownership.json)
- **One owner for facts told twice.** Several sessions had documented the same new feature. Server-owned character
  trash now has its store side in server resources, the tab's request path in resource sync, and the screen and callers
  in characters and modules; persistence, the server guide and draft recovery link to them. The same was done for the
  html-to-image redirect, the dialog layers and popup editor sessions, plugin write safety, text-expectation writes, and
  five Structured Memory topics. Eight facts moved to the guide that owns them, among them the patch and flush fields,
  from records to page updates.

## Where the guides had drifted

- **Text-expectation writes.** A message or translation save now carries the text it was edited from and conflicts on
  a mismatch. Limitations in the chat store, translation and draft recovery guides still said the later save wins.
- **Reroll.** The server job now deletes the replaced turn after admission and keeps the in-place reroll in a durable
  journal. The chat pipeline and server generation guides described the earlier tab-side deletion and a loss on
  process death.
- **Character trash, chat windows, plugin read tokens, the OOC answer route.** Each landed after the previous audit and
  reaches several areas; each guide was missing its own part.
- **Structured Memory.** A rebuild remaps chapters where the guides said it deletes them, a closing write settles only
  the page updates it showed, and JSON chat files carry Page Trash.
- **Recipes and test commands** that named an old function or a test file that has since been split.

| Guide                          | Wrong | Gone | Added | Moved | Trimmed | Bytes before | Bytes after |
| ------------------------------ | ----: | ---: | ----: | ----: | ------: | -----------: | ----------: |
| app-shell                      |     6 |    1 |     7 |     0 |       1 |       23,201 |      25,141 |
| assets                         |     0 |    2 |     4 |     1 |       0 |        8,704 |       9,720 |
| backup-sync-hub                |     6 |    0 |     6 |     0 |       1 |       22,091 |      23,552 |
| build-test-platforms           |     1 |    1 |     2 |     0 |       0 |       31,295 |      31,873 |
| cbs-rendering                  |     1 |    1 |     6 |     0 |       0 |       32,455 |      34,615 |
| characters-modules             |     1 |    0 |     5 |     0 |       3 |       34,593 |      35,775 |
| chat-history                   |     8 |    0 |     7 |     0 |       1 |       32,776 |      35,985 |
| chat-pipeline                  |     8 |    1 |     7 |     0 |       0 |       35,831 |      33,662 |
| chat-store                     |     4 |    0 |     9 |     1 |       2 |       33,719 |      35,987 |
| chat-transcript                |     3 |    0 |     5 |     0 |       0 |       11,754 |      13,354 |
| diagnostics                    |     1 |    1 |     6 |     0 |       1 |       23,851 |      24,722 |
| draft-recovery                 |     3 |    1 |     4 |     0 |       0 |       25,278 |      25,975 |
| global-api                     |     2 |    0 |     2 |     0 |       0 |       10,314 |      11,036 |
| live-update-feed               |     3 |    1 |     2 |     0 |       1 |       10,877 |      11,908 |
| live-updates                   |     0 |    0 |     5 |     0 |       0 |       13,997 |      15,144 |
| llm-requests                   |     5 |    0 |     8 |     0 |       1 |       32,594 |      34,227 |
| mcp                            |     1 |    0 |     2 |     0 |       1 |       14,930 |      15,638 |
| media-aux                      |     4 |    0 |     2 |     0 |       1 |       11,587 |      12,511 |
| memory                         |     1 |    0 |     3 |     1 |       0 |       34,291 |      35,037 |
| network-jobs                   |     1 |    1 |     3 |     0 |       1 |       27,585 |      28,329 |
| persistence                    |     1 |    0 |     6 |     0 |       1 |       32,100 |      33,549 |
| playwright-harness             |     0 |    0 |     1 |     0 |       2 |       10,545 |      10,532 |
| plugin-chat-instances          |     0 |    0 |     1 |     0 |       0 |       12,831 |      13,166 |
| plugin-data-access             |     2 |    3 |     8 |     0 |       1 |        9,771 |      12,666 |
| plugin-sandbox                 |     6 |    0 |     6 |     0 |       1 |       27,236 |      29,818 |
| resource-sync                  |     1 |    0 |     3 |     0 |       2 |       31,278 |      33,290 |
| scripts-triggers               |     5 |    0 |     8 |     0 |       1 |       20,610 |      22,297 |
| self-host-server               |     5 |    0 |     6 |     1 |       0 |       30,469 |      33,038 |
| server-backups                 |     3 |    0 |     6 |     0 |       0 |       17,427 |      18,795 |
| server-generation              |     8 |    1 |     5 |     0 |       1 |       34,504 |      35,990 |
| server-resources               |     3 |    0 |    11 |     0 |       0 |       25,549 |      30,325 |
| settings-i18n                  |     4 |    0 |     3 |     1 |       0 |       29,258 |      29,872 |
| structured-memory/lifecycle    |     9 |    1 |     5 |     0 |       0 |       26,518 |      29,067 |
| structured-memory/page-updates |     5 |    0 |     2 |     0 |       2 |       13,505 |      15,362 |
| structured-memory/pages        |     2 |    0 |     3 |     0 |       2 |       12,858 |      13,567 |
| structured-memory/projection   |     2 |    0 |     2 |     0 |       0 |       14,274 |      14,973 |
| structured-memory/read         |     1 |    0 |     2 |     0 |       1 |       35,038 |      36,511 |
| structured-memory/rebuild      |     3 |    0 |     5 |     0 |       0 |       22,854 |      23,699 |
| structured-memory/records      |     5 |    0 |     8 |     0 |       2 |       34,858 |      35,999 |
| structured-memory/threads      |     2 |    0 |     1 |     0 |       0 |       16,152 |      17,357 |
| structured-memory/writer       |     6 |    0 |     3 |     0 |       3 |       35,532 |      36,779 |
| structured-memory (README)     |     2 |    0 |     1 |     0 |       0 |        4,204 |       4,799 |
| test-harness                   |     2 |    0 |     3 |     0 |       3 |       30,609 |      30,471 |
| tokenizers                     |     2 |    0 |     2 |     0 |       1 |       12,219 |      12,634 |
| translation                    |     2 |    0 |     5 |     0 |       0 |       23,024 |      24,215 |
| ui-theming                     |     8 |    0 |     7 |     0 |       2 |       31,820 |      34,816 |

The byte columns include the later moves between guides and the split. The new OOC session guide is not in the table.

## Verification

- `pnpm check:docs` passed for outlines, links, source paths, budgets, ownership and verification records, with three
  size warnings (below). `pnpm check:tests` passed for the slow-test table.
- The second readers raised 30 objections across the 46 edits: 21 sentences stated for all cases that hold for some, 3 untrue, 5 removed facts whose named destination lacked a detail, and 1 link. All were fixed or restored. One guide
  pair was read twice, by a second reader on each of two models; the stronger one found one objection the other had
  missed, so the remaining reads were given a stricter instruction to read each function.
- The pass that fixed the objections and moved facts between guides was itself second-read. That raised 8 more
  objections, 5 of them fixed. The other 3 are field and constant lists that left the records guide; the shared type
  and `STRUCTURED_MEMORY_LIMITS` state them (`shared/structuredMemory.ts`).
- The new OOC session guide was read whole against the source. Its 6 objections were fixed, among them a decision
  reference that had gained a commit hash.
- The index proposal was checked by the orchestrating session against the source for the changed invariants (R1, D2,
  S3) and the linked headings.
- All 47 guides record `af26a16c2` as their verified revision.
  [Verification record](../../../structure/verified.json)

## Size warnings left

`structured-memory/read.md` (36,511 bytes) and `structured-memory/writer.md` (36,779 bytes) are above the 36,000-byte
file target, and the `Limitations` heading of `structured-memory/lifecycle.md` (7,163 bytes) is above the 7,000-byte
heading target. All three are under their limits. The restored decision references caused them, and no trim with a
destination was found. Each has an inbox entry.

## Findings outside the guides

The sessions noted 10 places where the code looks wrong. A second reader tried to refute each one in the source; none
was run. Eight hold as described, one holds in part, and one repeats a deferred-work entry, which gained the one new
fact. The nine went to the inbox with 10 more entries for requests the sessions had filed, and one request went to known issues.
[Found issues](../../../backlog/found-issues.md)

- A Lua run that sets a chat variable and then calls `setFullChat` loses the rewrite every time. It is the finding most
  likely to reach users.
- Plugin storage refuses a write after another device changed the key. An owner decision of 2026-11-17 had chosen not
  to refuse such writes; the remediation plan added the check. The owner confirmed it as a defect. The
  [known issues queue](../../../backlog/known-issues.md) recorded it at `afd2f8489` and removed it at `68030c603`.
- The plugin typings and the author guide do not declare the storage version check or the write-token contract.
- The inbox also has one entry for source comments. Twenty-nine contradict the code and 41 omit a case.
  [Stale comments](structure-audit-2026-12-02/stale-comments.md)
- Six deferred-work lines were corrected or retired: the test file budgets and a vitest note are done, the sidebar
  badge from the feed exists, and the OOC and chat history lines say what is left.
  [Deferred work](../../../backlog/deferred-work.md)

## Not done

- No source file was edited, so the stale comments stand, and guides that point to a comment rely on it.
- A merge of the two live-update guides was considered by the session that held both and declined: they cover different
  processes, files and test suites.
- `src/etc/send.mp3` stays with the media guide although the translator and the chat screen also import it.
- Ten `Limitations` bullets of the Structured Memory guides have no decision reference, and never had one: seven in
  read, one each in writer and projection, and the story-date bullet of read, which links a design review.

## Method

1. Baseline: `pnpm check:docs`, `pnpm docs:due`, and `pnpm docs:ledger --stale` at the base revision.
2. Thirty-seven Opus sub-agents, one per guide or group of two or three small guides, each in one turn: read Doc
   Maintenance and the guide, list the commits to the guide's paths since `b87c3f84d`, check every heading against the
   source, edit the guide, and write a note with each change, each removed fact and its destination, and requests for
   anything outside the guide. A session edited only its own guides. At most twenty sub-agents ran at once.
3. Sonnet second readers, one per two to four guides, read each diff against the source and wrote objections with
   `path:line` evidence and a verdict per removed fact.
4. One Opus sub-agent audited the index, Doc Maintenance and the ownership rules read-only. The orchestrating session
   applied its proposal.
5. After every guide session had finished: two Opus sub-agents, one for the Structured Memory folder and one for the
   other guides, fixed the objections, carried out the moves between guides and gave each duplicated fact one owner;
   one more performed the split. Each of the three had a second reader.
6. One Opus second reader for the suspected defects, two Sonnet readers for the reported source comments, and one Opus
   sub-agent that re-opened the code and wrote the inbox entries.

## For the next audit

- A guide refresh that lands with a feature should be checked with `rg -c "Decision" <guide>` before and after. The
  loss of the decision references went unnoticed for a day because `pnpm check:docs` does not look for them.
- When several guides will document one new feature, name its owner per side in the brief. Six guides wrote up
  character trash independently, and a later pass had to reduce them.
- The cheaper second reader was fast and mostly right, and it reported little until told to read each function. Give
  it that instruction from the start, and read one pair twice to calibrate.
- The briefs, notes, check reports and scripts are kept with the review material outside the repository, in the folder
  named after this audit.
