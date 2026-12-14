# Start Here

- Use `pnpm`.
- For an edit, read the Agent Read Protocol and Repository-Wide Invariants in
  `STRUCTURE.md`, then the one focused guide from its Choose By Task table.
  Do not load every guide.
- Before describing what the code does in an answer, design discussion, or a
  plan's Current State, follow the Answer Protocol in `STRUCTURE.md`. Read a
  relevant guide section for each area you describe and verify behavior at the
  consumer.
- Read guides over 20,000 bytes section by section, even when the session's
  instructions say to read files through Bash. Locate terms across guides with
  `pnpm docs:find <term>` and open the named sections with
  `pnpm docs:read <guide> [heading...]` or `pnpm docs:read <guide>:<heading>...`.
  With no heading, `pnpm docs:read <guide>` prints the outline first, with the
  file's byte count and each section's size.
- You may use `Read` or `pnpm docs:read <guide> --all` on `STRUCTURE.md`, on
  guides at most 20,000 bytes, or while editing a guide. Never slice a guide by
  line range (`sed -n`, `head`, `tail`), which drops adjacent sections and
  exceptions. Never dump a large guide with `cat`.

# Search Hygiene

- The root `.ignore` file hides only tokenizer data and rarely used
  static/vendor payloads (listed under "Search-excluded payloads" in
  `STRUCTURE.md`) from broad file and text searches.
- Plain `rg` is enough for reference checks such as "is X still used
  anywhere?". Do not add a `git grep` pass just because `.ignore` hides some
  tracked files.
- For initial file-name searches, prefer `rg --files | rg "<name>"` or
  `fd <name>` so `.ignore` is honored. Use a targeted path, or the command
  below, only when intentionally inspecting ignored payloads (for example the
  vendored `src/ts/rpack/` code).
- To search the ignored payloads, use `--no-ignore-dot` and always exclude the
  tokenizers, which otherwise flood the results:
  `rg --no-ignore-dot -g '!server/assets/token/' <pattern>`.
  `--no-ignore-dot` drops `.ignore` but keeps `.gitignore`, so `node_modules/`
  and `dist/` stay out. Do not use plain `--no-ignore` for this.
- Avoid broad `rg --files -g "*<name>*"` searches because explicit include globs
  can re-include ignored payloads.

# Collaboration Guideline

- When writing commit titles, use conventional prefixes such as `feat(llm):`, `fix(cbs):`, and `refactor(server):`.
- Describe what you did in the commit message.
