# Doc Maintenance

`STRUCTURE.md` routes tasks and states repository-wide invariants. Each guide in this folder owns the information an
agent needs to choose files, change a contract, and verify the result.

## Place the fact

- A rule belongs in [STRUCTURE.md](../../STRUCTURE.md#repository-wide-invariants) when an edit outside its owning guide
  can break it. Every add/change task reads that section. Keep area-specific invariants with their guide.
- Document a single module's invariant, order, or failure behavior in a header or on the governing export. See
  `shared/sections.ts` for an example. Put interactions across modules, processes, or tabs in the owning guide and link
  to that contract elsewhere.
- Once an answer or a plan's Current State establishes a fact across areas, such as which requests reach a hook or which
  paths persist output, record it as a compact table in the owning guide. Link to the table from the other guides'
  `Coupling` sections so the fact survives plan archival.
- Put measurements in `docs/reports/measurements/`, audit reports in `docs/reports/audits/`, and open work in
  `docs/backlog/`. Keep the consequence for editors and the report link in the guide. The
  [plan archive](../archived-plan/README.md) indexes completed plans. See the [docs index](../README.md) for other
  destinations.

Use paths and current identifiers as lookup anchors. A `db.<field>` name refers to the flat persisted `Database` field,
which settings views and server projections can expose. Describe present behavior and its reason (STRUCTURE T5). Source,
test files, and the current test run own implementation details, test-case inventories, and results.

## Guide outline

Use these `##` headings in order. Give a topic its own searchable `###` heading when a section needs subdivision.

- `Scope` names the tasks the guide owns and routes neighboring tasks.
- `Files` gives the source path, its role, and lookup identifiers. Leave the module contract at its source.
- `Flows` explains ordering across boundaries, such as a tab write, its acknowledgement, and the feed echo. For a
  sequence inside one module, point to the entrypoint's comment.
- `State` identifies authoritative records, derived state, and caches.
- `Coupling` identifies other owners a change can reach and when to follow the link.
- `Invariants` gives constraints that edits in this area must preserve.
- `Recipes` gives the edit path for recurring changes. Link back to contracts.
- `Tests` gives focused commands, slow and e2e membership, and coverage gaps (`Not tested`). Give each harness, fake, or
  fixture one bullet explaining what it controls.
- `Known Hazards` holds [current issues, limitations and gotchas](#known-hazards-and-the-issue-inbox).

An area with three or more guides sharing records and vocabulary gets a folder. Its `README.md` holds the area scope,
task table and shared identifiers. Route **Choose By Task** to this index. In `ownership.json`, route shared entrypoints
to the folder and focused files to their subguide. Keep flows in the focused guides. Smaller areas use a single guide or
a shared name prefix. Indexes and READMEs have a free outline.

## Update and verify a guide

1. Check the current source and tests behind each changed claim. Use `pnpm docs:contracts <file-or-dir>...` to list
   module headers, export doc comments, and undocumented exports, and so see which facts already have a source comment.
2. For a trim, pointer rewrite, or move, record each removed fact and its destination in the commit message. Name a
   source path and identifier, a guide heading, or `derivable:` plus the entrypoint. Keep the old heading anchor or
   update its inbound links.
3. Before committing a trim, split, move, or removal from `Files` or `Flows`, run `pnpm docs:ledger <guide>` to compare
   `HEAD` with the edit. Use `--base <ref>` for another revision. It checks code-span identifiers and paths from the
   base's `Files` and `Flows` against the guide, files it names and Markdown it links. Add `--strict` to exclude
   wildcard matches. Read the combined diff for lost conditions, exceptions and test commands. An identifier can survive
   while its explanation disappears.
4. For a new guide, add a route in [Choose By Task](../../STRUCTURE.md#choose-by-task) or the area index. Link its
   contract from the former owners. Search for inbound links to moved headings across `docs/` and `STRUCTURE.md`,
   including reports outside the guide tree.
5. Check new, moved or deleted paths with `pnpm docs:owner <path>...`. Include tests and fixtures. Inspect the selected
   guide even when the command succeeds. A broad fallback can match the wrong area and planned paths also resolve.
   Correct `ownership.json` if a path is missing or misrouted, or if a rule loses every match. Exact and shared rules
   precede directory fallbacks. Keep shared rules together with identical patterns and a distinct `part` for each guide.
6. Format changed files with Prettier and run `pnpm check:docs` for outlines, budgets, links, path spans, ownership and
   verification records. Check bare file names and identifiers in source. Run `pnpm check:tests` after a slow-test table
   edit. See the [checker](build-test-platforms.md#documentation-check) for brace expansion, git-ignored runtime paths
   and report mode.

### Verification passes

A rising `pnpm docs:ledger --stale [<guide>...]` count or a leading entry in `pnpm docs:due [<guide>...]` calls for a
focused pass. The first report finds identifiers absent from source. The second counts commits since verification. A
subguide without its own ownership rules counts the folder's paths. Once a rule names it, only its own paths and shared
matches count. Check [the tools](build-test-platforms.md#documentation-check) before interpreting a change in either
report. A stale match may be a browser keyword, wire value or example. Check the consumer before removing it.

- For a focused pass, read the guide section by section against the source in one session, fix drift and file
  outstanding findings. Only then run `pnpm docs:due --verified <guide>`. This records the current `HEAD` in
  `verified.json`.
- For an owner-requested full audit, read every guide, this README and `STRUCTURE.md` against the same source revision.
  Have a second reader check the findings. Before committing, run `pnpm docs:due --verified <guide>...` with all names
  listed by `pnpm docs:due` while `HEAD` is still the revision reviewed. Cover the two indexes outside that list in the
  report under `docs/reports/audits/guides/`. Link it from [Audits](../reports/audits/README.md#guides) and record the
  date, source revision and report link in [Last full audit](../../STRUCTURE.md#doc-maintenance).

## Size limits

These limits apply to `STRUCTURE.md` and the Markdown under `docs/structure/`, READMEs included. A trim or split should
reach the target.

| Unit                                                               |       Target |                               Limit |
| ------------------------------------------------------------------ | -----------: | ----------------------------------: |
| File                                                               | 36,000 bytes | 40,000 bytes (soft; report to user) |
| Own text under one heading                                         |  7,000 bytes |                         8,000 bytes |
| `Repository-Wide Invariants` in the index, with its subsections    |  8,000 bytes |                        10,000 bytes |
| List item or table row, including continuation text and code spans |              |                      600 characters |
| Nested parentheses in prose, outside code spans and link targets   |              |                            2 levels |

`pnpm check:docs` reports `near` above a target and `over-soft-limit` above the file limit, both without failing. It
fails above every other limit. Tree bytes track growth across the guides and index.

Add new facts to their owning guide. When an edit puts a file over the soft limit or adds a file `near` warning, report
the path, its bytes, the headroom or overage, and the options (split, trim, or leave as-is) to the owner in the change
report, and wait for the owner's decision before splitting or trimming. If an edit adds a `near` warning for a heading
or the index section, name it in the change report and file the trim or split in
[found issues](../backlog/found-issues.md) once per guide. Resolve a hard-limit failure before the commit, landing a
split first in its own commit. Schedule unrelated trims separately. Prioritize `near` warnings and large, seldom-read
guides. `pnpm docs:reads` samples local Claude Code transcripts and misses Codex reads. Re-run `pnpm check:docs` after
merging guide edits from another branch.

## Known hazards and the issue inbox

Under `Known Hazards`, use these `###` headings in order. Omit empty headings and give each distinct finding its own
bullet.

- `Issues` holds unreproduced claims, each prefixed `Unconfirmed:`. Move confirmed defects and advertised but unwired
  behavior to the owning guide's section in [known issues](../backlog/known-issues.md). Retire the entry when fixed.
- `Limitations` holds behavior the owner chose or a consequence of a recorded choice. End the bullet with a short
  decision reference. If the decision is reversed, move the outstanding defect to known issues.
- `Gotchas` holds facts that can mislead an editor, such as ordering requirements, test environment differences, or a
  plausible-looking file with no callers.

Use [found issues](../backlog/found-issues.md) for out-of-scope findings that need verification or an owner. Retire the
inbox entry once it is fixed, disproved by verification, or placed under known issues, Limitations or Gotchas.

Triage server security findings for internet-reachable deployments. Record the lowest-cost change that closes the worst
exposure and give any larger redesign its own entry (owner decision, 2026-11-10, known-issues review).
