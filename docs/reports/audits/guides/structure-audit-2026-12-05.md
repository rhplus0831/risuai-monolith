# Structure guide audit, 2026-12-05

The audit covered `STRUCTURE.md`, Doc Maintenance, the ownership rules and all 50 guides at `43c64555c`. The previous
full audit read `af26a16c2`. [Previous report](structure-audit-2026-12-02.md)

Between the two audits 167 commits landed, 81 of them source changes. Five plans edited the guides as they went. The
stage 3 to 5 commits did not: stage 5a touched one guide, and stages 5b and 5c, which added nine features, touched
none. One session per guide, or per group of small guides, read the guide against the source and the commits
since the last audit, and edited it. A second reader then checked each edit against the source, and the session fixed
what the reader found. The owner then approved ten of the sessions' split proposals, four on 2026-12-05 and the other
six on 2026-12-06, which the same sessions carried out.

## Results

| Measure                                                  |    Before |     After |
| -------------------------------------------------------- | --------: | --------: |
| Index and guide Markdown, bytes                          | 1,237,670 | 1,291,602 |
| Guides                                                   |        50 |        58 |
| Repository-wide invariants, bytes including subsections  |     7,885 |     7,993 |
| Files above the 36,000-byte target                       |         9 |         3 |
| Files above the 40,000-byte soft limit                   |         1 |         0 |
| Headings above the 7,000-byte target for their own text  |         1 |         1 |
| Stale identifiers reported by `pnpm docs:ledger --stale` |         2 |         0 |
| Ownership rules                                          |       415 |       438 |

The guide sessions made 370 changes. They corrected 74 claims the source contradicted, removed 5 references to things
that no longer exist, added 189 facts, moved 9 within a guide, and made 93 trims. The table further down has the count
for each guide.

The tree grew by 4.4%. The audit accounts for 2.6%: half of its changes are added facts, most of them for the stage 5
features, and its trims replaced text a source comment already states with a pointer. The ten moves account for the
rest (21,414 bytes): each new guide brings an outline, a `Scope` with routes, and pointers in the guide it left.

## What changed in the map

- **Stage features have an owner per side.** The brief named, for each feature that reaches several guides, the files
  that anchor each side and the guide that owns them. A session wrote its own side and asked the owner of the other
  side for a heading to link. The 58 link requests were settled in a second turn of the same sessions. Data health,
  plugin uninstall, item folders, chat summary format 4 with `lastMessagePreview`, the recent chats list, chat
  navigation, the per-platform send key, per-chat `firstMessageDisabled`, the upgrade reload notice, character
  duplicate, and the split-chat RisuSave import are documented this way.
  [Plugin uninstall, store side](../../../structure/server-resources.md#plugin-uninstall-store-side) ·
  [tab side](../../../structure/resource-sync.md#plugin-uninstall) ·
  [settings page](../../../structure/plugin-sandbox.md#uninstall)
- **Two new guides and two moves.** The chat screen left the UI guide for its own guide, and named keys, write-only
  secrets, the `/proxy2` operations and redaction left the LLM requests guide for an LLM credentials guide. The
  server's transform service joined the tab's transform client in the CBS transforms guide, and the server's asset
  storage, thumbnails and mark and sweep joined the browser side in the assets guide. Sizes are under
  [Splits and size warnings](#splits-and-size-warnings). [Chat screen](../../../structure/chat-screen.md) ·
  [LLM credentials](../../../structure/llm-credentials.md) ·
  [transforms](../../../structure/cbs-rendering/transforms.md) · [assets](../../../structure/assets.md)
- **Six more guides.** Checkpoints, the trash requests and the restore floor left the chat store guide; the stored chat
  fields, chat binding, chat toggles and message fields left persistence; the lorebook editor left the characters
  guide; the embedding processors, the vector cache and the local models left the memory guide; plugin storage left
  the plugin sandbox guide; and the Structured Memory tables, writes and chapters left the records guide for a store
  guide in the same folder. [Chat checkpoints](../../../structure/chat-checkpoints.md) ·
  [chat metadata](../../../structure/chat-metadata.md) · [lorebook editor](../../../structure/lorebook-editor.md) ·
  [embeddings](../../../structure/embeddings.md) · [plugin storage](../../../structure/plugin-storage.md) ·
  [Structured Memory store](../../../structure/structured-memory/store.md)
- **Agent Read Protocol.** Step 3 no longer repeats the reading rules of the root `AGENTS.md` and `CLAUDE.md`, which
  every session loads before the index. It names the two commands and points there for when a whole read is allowed
  (owner, 2026-12-06). The `pnpm docs:reads` report points there too.
  [Agent Read Protocol](../../../../STRUCTURE.md#agent-read-protocol)
- **Index invariants.** D1 says a held chat can be a window and names `ensureFullChatLoaded`; five fix commits of the
  period repaired code outside the chat store that had assumed a whole chat. D6 says groups exist only as archived
  records, in place of the dormant branches that were removed. S4 is new: client traces of prompts, replies and
  request bodies go through `debugLog`, and no credential is printed. D4 names the merge groups an added field must
  join. Details an owning guide or the source states were shortened in V1, V2, S1, U2 and R1, and U4 links the flow
  instead of a file list. [Invariants](../../../../STRUCTURE.md#repository-wide-invariants)
- **Task index.** Fourteen rows were reworded in the audit; the ten moves added seven rows and reworded twelve. A routing test over 40 commit subjects of the period picked the owning
  guide for 34 before the rewording; three of the six misses have a row that names them now (chat loading and
  windows, the docs scripts, the server's asset sweep). The glossary separates a generation receipt from a Structured
  Memory receipt. [Task index](../../../../STRUCTURE.md#choose-by-task)
- **Ownership.** 105 tracked paths changed owner in the audit, and 133 more followed the ten moves. Seventy-five of them are the CBS rendering folder, whose paths lead
  to the focused guide that describes them, as the Structured Memory folder's do. The Caddy deployment files and
  `pnpm-lock.yaml` have an owner. The NovelAI prompt builder leads to the media guide, the store
  migration to server resources, and the data health and plugin uninstall wire shapes to the server guide.
  [Ownership rules](../../../structure/ownership.json)
- **Decision references.** Three `Limitations` bullets regained the reference an earlier rewrite had dropped: the
  stalled-disk bullet of the server guide, the automatic-chapter bullet of the writer guide (Timeline Chapter Synopses
  C12) and the stop-request bullet of the tokenizers guide (Tokenizer Worker Q3). The CSS import bullet of the display
  guide cites the commit that introduced the policy. Two bullets with no decision behind them left `Limitations` for
  `Gotchas` or the section that states the rule. No reference was lost: 447 bullets before, 444 after, and the three
  removals are a limitation that no longer holds and the two moves.

## Where the guides had drifted

- **Stage 5 features** were absent from every guide but the server's: 189 of the 370 changes are additions.
- **Write-only auxiliary secrets.** The memory guide still listed two keys as readable by the tab. The recipe of the
  LLM requests guide sent a new credential field to `collectSecrets`; it belongs in `WRITE_ONLY_KINDS`, which drives
  masking, the write routes, the archive scrub and redaction. The MCP and translation guides described keyed requests
  that go through the server's auxiliary operations as direct fetches.
- **Windowed chats.** The chat store, transcript, plugin data and transform guides each had a sentence that assumed a
  whole chat or the wrong load order.
- **Group chat.** The CBS runtime and OOC guides and D6 of the index described branches that were removed.
- **Transform cache.** The server guide gave limits of 512 entries and 16 MiB; the code has 2,048 entries and 40 MiB,
  and charges each entry its whole size.
- **Recipes and test commands** that named a moved function (`examineChat`, `HypaModel`, `CHARACTER_FIXED_FIELDS`) or
  missed test files added since.

| Guide                          | Wrong | Gone | Added | Moved | Trimmed | Bytes before | Bytes after |
| ------------------------------ | ----: | ---: | ----: | ----: | ------: | -----------: | ----------: |
| app-shell                      |     0 |    0 |     1 |     0 |       2 |       25,141 |      25,269 |
| assets                         |     1 |    0 |     2 |     1 |       1 |       12,184 |      12,448 |
| backup-sync-hub                |     1 |    0 |     3 |     0 |       0 |       24,108 |      25,239 |
| build-test-platforms           |     0 |    0 |     6 |     0 |       1 |       34,222 |      34,135 |
| cbs-rendering (README)         |     0 |    0 |     0 |     0 |       0 |        1,762 |       1,762 |
| cbs-rendering/display          |     2 |    0 |     5 |     0 |       1 |       16,130 |      16,636 |
| cbs-rendering/runtime          |     3 |    0 |     4 |     0 |       0 |        7,028 |       8,395 |
| cbs-rendering/transforms       |     1 |    1 |     6 |     0 |       2 |       18,428 |      19,017 |
| characters-modules             |     2 |    0 |     7 |     0 |       2 |       36,246 |      37,677 |
| chat-history                   |     3 |    0 |     3 |     0 |       6 |       38,590 |      34,716 |
| chat-pipeline                  |     2 |    1 |     4 |     0 |       1 |       36,301 |      36,510 |
| chat-store                     |     1 |    0 |     3 |     0 |       9 |       39,038 |      39,459 |
| chat-transcript                |     1 |    0 |     7 |     0 |       0 |       13,410 |      14,533 |
| diagnostics                    |     1 |    1 |     3 |     0 |       3 |       26,010 |      26,076 |
| draft-recovery                 |     1 |    0 |     1 |     0 |       2 |       26,677 |      26,949 |
| global-api                     |     1 |    0 |     4 |     0 |       0 |       11,036 |      11,594 |
| live-update-feed               |     3 |    0 |     2 |     0 |       1 |       12,287 |      13,034 |
| live-updates                   |     0 |    0 |     3 |     1 |       0 |       15,599 |      16,209 |
| llm-requests                   |     4 |    0 |     9 |     0 |       5 |       37,540 |      39,055 |
| mcp                            |     2 |    0 |     3 |     0 |       1 |       16,072 |      16,966 |
| media-aux                      |     3 |    0 |     2 |     0 |       2 |       14,041 |      14,191 |
| memory                         |     3 |    0 |     1 |     0 |       5 |       38,353 |      37,605 |
| network-jobs                   |     0 |    0 |     2 |     0 |       2 |       33,043 |      32,614 |
| ooc-session                    |     2 |    0 |     0 |     0 |       1 |       13,318 |      13,217 |
| persistence                    |     2 |    0 |    15 |     1 |       3 |       34,254 |      38,038 |
| playwright-harness             |     0 |    0 |     2 |     0 |       0 |       10,615 |      10,874 |
| plugin-chat-instances          |     0 |    0 |     2 |     0 |       1 |       13,166 |      13,333 |
| plugin-data-access             |     2 |    0 |     0 |     0 |       2 |       13,187 |      13,674 |
| plugin-sandbox                 |     0 |    0 |     5 |     0 |       4 |       35,229 |      36,702 |
| resource-sync                  |     0 |    0 |     8 |     0 |       1 |       33,741 |      35,991 |
| scripts-triggers               |     2 |    0 |     3 |     0 |       1 |       23,778 |      24,642 |
| self-host-server               |     3 |    0 |     5 |     0 |       6 |       35,606 |      36,592 |
| server-backups                 |     1 |    0 |     3 |     0 |       1 |       19,164 |      19,697 |
| server-generation              |     4 |    0 |     6 |     1 |       3 |       40,413 |      40,195 |
| server-resources               |     2 |    1 |     8 |     0 |       1 |       31,522 |      34,608 |
| settings-i18n                  |     0 |    0 |     8 |     0 |       1 |       30,066 |      32,385 |
| structured-memory (README)     |     0 |    0 |     3 |     0 |       0 |        4,799 |       4,820 |
| structured-memory/lifecycle    |     0 |    0 |     3 |     0 |       2 |       29,414 |      30,021 |
| structured-memory/page-updates |     1 |    0 |     3 |     1 |       0 |       17,360 |      18,550 |
| structured-memory/pages        |     1 |    0 |     2 |     1 |       1 |       14,885 |      14,616 |
| structured-memory/projection   |     0 |    0 |     2 |     1 |       1 |       14,973 |      15,301 |
| structured-memory/read         |     5 |    1 |     3 |     1 |       3 |       35,679 |      36,150 |
| structured-memory/rebuild      |     2 |    0 |     3 |     0 |       0 |       23,699 |      24,260 |
| structured-memory/records      |     2 |    0 |     4 |     0 |       4 |       37,843 |      36,575 |
| structured-memory/threads      |     0 |    0 |     1 |     0 |       0 |       17,670 |      18,045 |
| structured-memory/writer       |     3 |    0 |     4 |     0 |       5 |       36,374 |      36,184 |
| test-harness                   |     2 |    0 |     4 |     0 |       1 |       30,471 |      31,377 |
| tokenizers                     |     1 |    0 |     0 |     0 |       4 |       13,368 |      13,265 |
| translation                    |     2 |    0 |     4 |     0 |       0 |       24,713 |      25,875 |
| ui-theming                     |     2 |    0 |     7 |     1 |       1 |       34,998 |      39,010 |

The byte columns stand before the ten moves. The folder guides of CBS rendering were split from one guide on 2026-12-04 and had not been verified; both sessions
compared them with the guide before the split and found no fact lost.

## Verification

- `pnpm check:docs` passed for outlines, links, source paths, budgets, ownership and verification records, with the
  size warnings below. `pnpm check:tests` passed for the slow-test table.
- The second readers raised 67 objections on 33 of the 49 edits: 26 sentences stated for all cases that hold for
  some, 17 facts about another guide's files told in full, 14 removed facts whose destination lacked a detail, and 10
  untrue. The editing session fixed or restored each one in its second turn; none was rejected.
- That second turn was read again. Five readers raised 10 objections (5 links, 3 too broad, 2 untrue), all fixed in a
  third turn.
- The index session applied its own report after the guides were stable. The orchestrating session checked the
  changed invariants (D1, D4, D6, S4) against the source and the `Limitations` bullets of every guide against the
  base.
- `pnpm docs:ledger` over each guide reports three identifiers that left: `summaryWithTime` and `lastMessageTimes`,
  renamed in the source, and `lastDate`, whose bullet the server backups guide replaced with a link to the backup
  guide.
- Each of the first four moves was read by a second reader that compared both guides before and after, block by block. No
  fact was lost or changed and every decision reference moved word for word. The 15 objections were on inbound links
  the mover had not listed (5), ownership rules (4), two test labels, two outline points, one link and one new sentence
  that the source did not support; all were fixed.
- The six later moves were read the same way, after the movers had been given the first round's objections as a list.
  No fact was lost or invented and every decision reference moved word for word; one moved test bullet named the wrong
  fixture and was corrected. One move had no objection. The 16 objections on the other five were seven outline points
  (a title, a `Scope` route, a test command, two e2e notes, an invariant and a `Files` bullet on the wrong side of the
  split), five inbound links without an anchor that the mover had not listed, two ownership rules, one link and the
  fixture; all were fixed.
- The 50 audited guides record `43c64555c` as their verified revision, the first two new guides the audit's commit,
  and the six later ones `dafa28b6a`, the commit that added this report. No source file changed between the three.
  [Verification record](../../../structure/verified.json)

## Splits and size warnings

The file limit is a soft warning that the owner decides ([Doc Maintenance](../../../structure/README.md#size-limits)),
so the sessions proposed seams and the owner chose. Ten were carried out, the first four on 2026-12-05 and the other
six on 2026-12-06, each by the session that had audited the source guide, with the anchors of the moved headings kept.
Sizes are those at the end of each round:

| Source guide              | Before |  After | Destination                     | Before |  After |
| ------------------------- | -----: | -----: | ------------------------------- | -----: | -----: |
| ui-theming                | 39,010 | 26,793 | `chat-screen` (new)             |        | 14,639 |
| llm-requests              | 39,055 | 33,385 | `llm-credentials` (new)         |        |  8,411 |
| server-generation         | 40,195 | 35,430 | `cbs-rendering/transforms`      | 19,017 | 24,028 |
| self-host-server          | 36,592 | 30,149 | `assets`                        | 12,448 | 20,149 |
| chat-store                | 39,481 | 34,468 | `chat-checkpoints` (new)        |        |  7,162 |
| persistence               | 38,063 | 31,343 | `chat-metadata` (new)           |        |  9,766 |
| characters-modules        | 37,677 | 31,815 | `lorebook-editor` (new)         |        |  7,318 |
| memory                    | 37,595 | 29,894 | `embeddings` (new)              |        | 10,115 |
| plugin-sandbox            | 36,702 | 33,512 | `plugin-storage` (new)          |        |  4,905 |
| structured-memory/records | 36,575 | 25,151 | `structured-memory/store` (new) |        | 12,958 |

Inbound links follow the moved text: in 15 guides, four measurement reports and the plan archive for the first round,
and in 28 guides, the index and the plan archive for the second. Five headings or titles changed with their content.
The server generation guide's "Transform, translation, and memory routes" heading is "Translation and memory routes".
The chat store title drops "Checkpoints", the memory title "and Embeddings", the plugins title "Storage", and the
records title names shapes, routes, client and package.

Three files stay above the target. None has a proposal with a clean seam.

| Guide                    | Before audit |    Now | To the soft limit | Proposal of the guide's session                   |
| ------------------------ | -----------: | -----: | ----------------: | ------------------------------------------------- |
| chat-pipeline            |       36,301 | 36,531 |             3,469 | Leave. A lore guide is the seam if one is wanted. |
| structured-memory/read   |       35,679 | 36,201 |             3,799 |                                                   |
| structured-memory/writer |       36,374 | 36,182 |             3,818 |                                                   |

The warning on structured-memory/read is new. The chat history guide went from 38,590 to 34,716 bytes by pointing to
source headers, and its warning is gone, as is the one on the `Limitations` heading of the memory guide. The `Pages`
heading of the settings guide (7,176 bytes) is new above the heading target and has an inbox entry.

One move between guides was asked and declined because both guides were above the target: the assembly cache-point
invariants from chat pipeline to server generation. It can be asked again now that server generation is under it.

## Findings outside the guides

The sessions noted five places where the code looks wrong and two leads they had not traced. A second reader tried to
refute each one in the source; none was run. Five hold, one holds in part, and one was refuted (a streamed reply does
not publish a feed summary per chunk: the reply is saved at most every 3 s). [Found issues](../../../backlog/found-issues.md)

- The atomic plugin uninstall request has no deadline while it holds every save of the tab.
- Two browser checks (`checkMcpFixes.mjs`, `checkServerJobMatrix.mjs`) write the masked `secrets` record back in their
  seed, which the server refuses, so both stop before their first case.
- The upstream export keeps `firstMessageDisabled`, which upstream does not have, and its report does not name it.
- `exportChat` copies the chat after a long read without checking that it is still whole.
- A plugin removal failure is reported as a permission reset failure.
- Three entries need an owner decision: a desktop send key choice changes the mobile send key, a duplicated character's
  chats carry no Structured Memory records, and the OOC `Limitations` bullet states two facts no decision covers.
- One entry covers source comments: 20 contradict the code and 28 omit a case.
  [Stale comments](structure-audit-2026-12-05/stale-comments.md)
- The Tokenizer Worker Q3 line of deferred work no longer lists `jobChatTokenCounter` among the callers without a
  signal. [Deferred work](../../../backlog/deferred-work.md)

## Not done

- No guide was trimmed for size.
- No source file was edited, so the stale comments stand, and guides that point to a comment rely on it.
- `pluginCatalog.ts` and its test stay with the settings guide although their only user is the plugin settings page,
  which the plugin sandbox guide owns. The bullet that documents them would have to move with the rule.
- `Limitations` bullets that never had a decision reference of their own remain in chat-history (14 of 15),
  structured-memory/rebuild (8 of 12) and structured-memory/read (6 of 26). The pages and plugin chat instances guides
  cover theirs with one line for the section.

## Method

1. Baseline: `pnpm check:docs`, `pnpm docs:due`, `pnpm docs:ledger --stale`, and the owner of every path changed since
   `af26a16c2`.
2. Thirty-nine Opus sub-agents, one per guide or group of two or three small guides, each in one turn: read Doc
   Maintenance and the guide, list the commits to the guide's paths, check every heading against the source, edit the
   guide, and write a note with each change, each removed fact and its destination, and requests for anything outside
   the guide. A session edited only its own guides. At most twenty sub-agents ran at once.
3. Twenty-five Opus second readers, one per one to three guides, read each diff against the source and wrote
   objections with `path:line` evidence and a verdict per removed fact.
4. One Opus sub-agent audited the index, Doc Maintenance and the ownership rules read-only, and applied its report
   after the guides were stable.
5. Each guide session was resumed with an inbox: the objections on its edit, the requests of other sessions that
   named its guide, and its own links to settle. Five readers checked that turn, and eleven sessions took a third turn
   for what they found and for two decision references.
6. One Opus sub-agent tried to refute the suspected defects and filed the ones that held; two read the reported
   source comments against the code.
7. For each move the owner chose, the source guide's session moved the text and wrote an anchor map and the ownership
   rules; the destination guide's session, where one existed, made the guide read whole; a second reader compared
   before and after; the orchestrating session retargeted the inbound links from the maps, and the index session
   applied the rules and rows. The ten moves ran in two rounds of four and six.

## For the next audit

- Give a mover the earlier movers' objections as a list. In the second round of moves no sentence was invented and no
  test label reworded. Links to the guide's file with no anchor stayed the most missed item, so search for the file
  name itself, in the plan archive too.
- Resuming the session that edited a guide worked better than a separate fix pass: it had read the source, a second
  turn took under a minute, and no objection was rejected or misread. Give each session its objections and the
  requests that name its guide in one message.
- Naming the owner per side of a feature in the brief kept six guides from writing up the same feature. Seventeen
  objections were still a fact about another guide's files told in full, so keep the second reader's check for it.
- Keep a copy of the tree after the first turn. The second turn's readers had no diff to read and worked from the
  sentences each note quoted.
- Matching requests to guides by name over-includes for `memory` and the folder names; the sessions sorted it out,
  at the cost of a few lines each.
- A feature commit that lands without guide text is the main source of drift: most of this audit's work was writing
  up stage 5.
- The briefs, notes, check reports and scripts are kept with the review material outside the repository, in the folder
  named after this audit.
