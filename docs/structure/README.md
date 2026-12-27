# Doc Maintenance

`STRUCTURE.md` routes tasks and states repository-wide invariants. Each guide in this folder owns the information an
agent needs to choose files, change a contract, and verify the result.

## Place the fact

- A rule belongs in [STRUCTURE.md](../../STRUCTURE.md#repository-wide-invariants) when an edit outside its owning guide
  can break it. Every add/change task reads that section. Keep area-specific invariants with their guide.
- Document a single module's invariant, order, or failure behavior in a header or on the governing export. See
  `shared/sections.ts` for an example. Put interactions across modules, processes, or tabs in the owning guide and link
  to that contract elsewhere.
- Once an answer or investigation establishes a fact across areas, such as which requests reach a hook or which paths
  persist output, record it as a compact table in the owning guide. Link to the table from the other guides' `Coupling`
  sections so the fact stays discoverable.
- Put measurements in `docs/reports/measurements/`, audit reports in `docs/reports/audits/`, and open work in
  `docs/backlog/`. Keep the consequence for editors and the report link in the guide. The
  [plan archive](../archived-plan/README.md) indexes historical plans. See the [docs index](../README.md) for other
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

1. Check the current source and tests behind each changed claim. Use `pnpm docs:contracts <file-or-dir>...` when useful
   to inspect module headers and export doc comments.
2. When trimming or moving material across guides, keep old heading anchors or update inbound links so references keep
   resolving. You do not need to list every trimmed identifier in the commit message.
3. For a dedicated trim, split, or removal from `Files` or `Flows`, run `pnpm docs:ledger <guide>` (or `--base <ref>`)
   to check whether code-span identifiers and paths from the base's `Files` and `Flows` still appear in the guide, files
   it names, or Markdown it links. Read the diff for lost conditions or exceptions.
4. For a new guide, add a route in [Choose By Task](../../STRUCTURE.md#choose-by-task) or the area index. Link its
   contract from the former owners. Search for inbound links to moved headings across `docs/` and `STRUCTURE.md`.
5. Check new, moved or deleted paths with `pnpm docs:owner <path>...`. Include tests and fixtures. Inspect the selected
   guide even when the command succeeds. A broad fallback can match the wrong area and planned paths also resolve.
   Correct `ownership.json` if a path is missing or misrouted, or if a rule loses every match. Exact and shared rules
   precede directory fallbacks. Keep shared rules together with identical patterns and a distinct `part` for each guide.
6. Format changed files with Prettier and run `pnpm check:docs` for outlines, links, path spans, ownership and
   verification records. Run `pnpm check:tests` after a slow-test table edit. See the
   [checker](build-test-platforms.md#documentation-check) for brace expansion, git-ignored runtime paths and report
   mode.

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

These soft budgets apply to `STRUCTURE.md` and the Markdown under `docs/structure/`, READMEs included, to surface silent
document bloat and keep section reads compact without blocking implementation work.

| Unit                                                               |       Target | Soft limit (advisory) |
| ------------------------------------------------------------------ | -----------: | --------------------: |
| File                                                               | 36,000 bytes |          40,000 bytes |
| Own text under one heading                                         |  7,000 bytes |           8,000 bytes |
| `Repository-Wide Invariants` in the index, with its subsections    |  8,000 bytes |          10,000 bytes |
| List item or table row, including continuation text and code spans |              |        600 characters |
| Nested parentheses in prose, outside code spans and link targets   |              |              2 levels |

`pnpm check:docs` reports `near` above a target and `over-soft-limit` above any soft limit, both without failing. Only
broken links, missing paths, outline/label errors, and ownership or verification-record mismatches fail the gate. Tree
bytes track growth across the guides and index.

Add new facts to their owning guide without artificially compressing necessary details to dodge warnings. Do not derail
an implementation task to trim or split unrelated guide sections, and do not halt waiting for owner approval on a size
warning. If a guide or section grows substantially past its soft limit, either note it briefly or file a trim/split
candidate in [found issues](../backlog/found-issues.md) for a separate doc-maintenance pass. `pnpm docs:reads` samples
local Claude Code transcripts and misses Codex reads.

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
