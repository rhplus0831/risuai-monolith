# Structure guide audit, 2026-12-12

The review covered [STRUCTURE.md](../../../../STRUCTURE.md), [Doc Maintenance](../../../structure/README.md)
and all 59 guides at `eada9df93`. The count includes the CBS and Structured Memory indexes. The previous
[audit](structure-audit-2026-12-05.md) preceded the split of the Structured Memory panel guide.

## Results

| Measure                                        |    Before |     After |
| ---------------------------------------------- | --------: | --------: |
| Guide and index bytes                          | 1,482,961 | 1,440,983 |
| Root index bytes                               |    28,065 |    23,830 |
| Files above 36,000 bytes                       |        11 |         0 |
| Headings above 7,000 bytes of their own text   |         4 |         0 |
| Identifiers missing from the source vocabulary |         2 |         0 |

The index and guides shed 41,978 bytes. All eleven large guides fit the target after consolidation, so the
file layout stayed intact. The triggers and MCP guides divide their invariants by topic. Structured Memory
separates selected reads and health from the route overview and groups related lifecycle limitations.
The obsolete `codearea` exception and `createPluginV3HostApi` reference are gone.

## Where to look

| Editing question                          | Current starting point                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| What does a version pin change?           | [Chat binding](../../../structure/chat-metadata.md#chat-binding) distinguishes generation, chained memory tasks and display. [Card changes](../../../structure/server-resources.md#character-version-store-side) include the exception for unpinned chats in trash.                                                                                                |
| Does a refresh hydrate the transcript?    | [Summaries and refresh](../../../structure/chat-store.md#summaries-and-refresh) owns held coverage. [Composer controls](../../../structure/chat-screen.md#composer-controls) covers sending from an older window.                                                                                                                                                  |
| Which retries share a history record?     | [Request capture and job timing](../../../structure/diagnostics.md#request-capture-and-job-timing) compares ordinary tab requests, jobs and direct OOC. The named-key provider recipe lives in [LLM credentials](../../../structure/llm-credentials.md#recipes).                                                                                                   |
| Where do page entries and facts appear?   | [Page selection and slot reports](../../../structure/structured-memory/read.md#page-selection-and-slot-reports), [panel](../../../structure/structured-memory/panel.md), [record reads](../../../structure/structured-memory/records.md#cursors-coverage-and-selected-reads) and [rebuild](../../../structure/structured-memory/rebuild.md) cover separate stages. |
| What crosses a plugin boundary?           | [Hook coverage](../../../structure/plugin-sandbox.md#where-plugin-hooks-apply), [paged reads and writes](../../../structure/plugin-data-access.md) and [storage expectations](../../../structure/plugin-storage.md) own the respective contracts.                                                                                                                  |
| Which downloads and restores share state? | [Streamed downloads](../../../structure/global-api.md#streamed-downloads), [backup dialogs](../../../structure/backup-sync-hub.md#file-backups-and-snapshots) and [server backups](../../../structure/server-backups.md) separate worker, tab and server responsibilities.                                                                                         |

The [ownership rules](../../../structure/ownership.json) changed the selected guide or shared parts for 87 tracked
paths. Examples include server script runtimes, chat binding controls, the CBS Playground reference, Monaco,
Structured Memory writer and lifecycle files, and fixtures that previously matched directory defaults. The plugin
catalogue and transpiler each have two consumers with different responsibilities.

## Findings outside the guides

The [issue inbox](../../../backlog/found-issues.md) gained 59 entries, including test gaps, stale references and
questions about intended behavior. The existing [inlay receipt entry](../../../backlog/found-issues.md#client-job-channel)
now distinguishes the boot revision from later writes. The obsolete guide entry about whole reads left the inbox.
Misleading source comments about those reads remain listed separately.

Three findings merit early attention.

- A [mock provider](../../../backlog/found-issues.md#retrying-a-short-reply-can-run-the-same-tool-twice) requested the
  same tool twice after the first answer failed a length check. The longer-answer control called it once.
- A [manifest size probe](../../../backlog/found-issues.md#a-native-export-can-exceed-the-importers-manifest-limit)
  exceeded the 16 MiB import limit with valid keys below the export record limit. It did not restore a real archive.
- A [wrapper reproduction](../../../backlog/found-issues.md#a-skipped-only-rerun-can-clear-a-failed-file) in a temporary
  project returned success after a failed test skipped on rerun. The cached result also passed.

## Verification

Area reviewers read the guides section by section against the same checkout. Second readers checked the edits and
challenged potential findings. The inbox distinguishes inspection, isolated reproductions and outstanding questions.
No application code, tests or historical reports changed.

- `pnpm check:docs` checked the combined guide tree, including links, ownership and verification records.
  A separate scan compared inbound Markdown links to the old and new headings. No new missing targets appeared.
- Strict `pnpm docs:ledger` comparisons covered 9,073 base identifiers and paths in Files and Flows. The stale scan
  checked 11,779 identifiers against 2,185 source files. These checks cannot verify that a description is true.
- `pnpm docs:due --verified` recorded the source revision for all 59 guides. The two other documents are covered here.
- `pnpm check:tests` checked 930 test files. The documentation and service worker checks ran 157 tests in 14 files.
  The harness review ran 117 focused tests and listed 92 Playwright cases in 33 specs. The full application and
  browser suites were outside this documentation pass.
