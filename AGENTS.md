# Start Here

- Use `pnpm`.
- For an edit, read the Agent Read Protocol and Repository-Wide Invariants in
  `STRUCTURE.md`, then the relevant guide(s) for the touched areas from its
  Choose By Task table (or `pnpm docs:owner <path>`). Avoid loading unrelated
  guides.
- Before describing what the code does in an answer or design discussion, follow
  the Answer Protocol in `STRUCTURE.md`: read a relevant guide section for each
  area you describe and verify behavior at the consumer.
- To save context tokens on guides over 20,000 bytes, prefer reading them
  section by section: locate terms with `pnpm docs:find <term>` and open
  sections with `pnpm docs:read <guide> [heading...]` or
  `pnpm docs:read <guide>:<heading>...`. With no heading,
  `pnpm docs:read <guide>` prints the outline and section sizes.
- Whole-file `Read` or `pnpm docs:read <guide> --all` is fine on
  `STRUCTURE.md`, on guides up to 20,000 bytes, while editing a guide, or when a
  task spans most of that guide. Avoid blind `cat` dumps of large guides or
  narrow line slices (`sed -n`, `head`, `tail`) that drop adjacent sections and
  exceptions.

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
