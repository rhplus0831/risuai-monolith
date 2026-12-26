## `server/src/routes/structuredMemory.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P1`
- **Necessity**: **65 / 100** | **Risk**: **51 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                          | Value                                                 | Tag           | Notes                                                                                                                                                         |
| ------------------------------- | ----------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Total lines                     | 3,075                                                 | `[M]`         | Baseline `433a985e0`; dossier matches `wc -l` (3,076 split lines with trailing newline)                                                                       |
| Code / Comment / Blank lines    | 2,615 / 384 / 76 (verified)                           | `[M]`         | **Dossier discrepancy**: dossier reports `3,067 / 3 / 5`; verified script counts 384 comment lines (L824–1131 alone is a 308L JSDoc block) and 76 blank lines |
| Bytes / Est. tokens (`bytes/4`) | 159,443 B / ~39,861 tokens                            | `[M]` / `[E]` | Dossier `estTokensChars4`                                                                                                                                     |
| Named fns / Callable total      | 55 / 185                                              | `[M]`         | Dossier AST; includes 34 route registrations (17 GET, 17 POST verified `[M]`)                                                                                 |
| Max function (lines)            | `registerStructuredMemoryRoutes` (1,944L, L1132–3075) | `[M]`         | Factory wrapper; inline `/edits` handler L2026–2269 is 244L                                                                                                   |
| Max cyclomatic                  | 34 (`findPageHits`, L567)                             | `[M]`         | Avg 5.02, sum 276 across top-level named fns; inline route handlers not separately scored by AST                                                              |
| Max cognitive / Max nesting     | 60 (`findPageHits`) / 4                               | `[M]`         | Dossier AST                                                                                                                                                   |
| Imports (value / type-only)     | 42 total (35 value / 7 type)                          | `[M]`         | `fanOutCount`: 39 internal files (33 value, 6 type) + external `hono`, `node:crypto`                                                                          |
| Exports (value / type-only)     | 2 / 0                                                 | `[M]`         | `STRUCTURED_MEMORY_PATH` (L151), `registerStructuredMemoryRoutes` (L1132)                                                                                     |
| Fan-in prod / direct test       | 1 / 0                                                 | `[M]`         | Prod: `server/src/app.ts:155,1356`. Direct test imports: 0; **9 indirect route test files verified via `rg`** (Section 8)                                     |
| Module mutable bindings         | 0                                                     | `[M]`         | Zero module-level mutable state                                                                                                                               |
| Async functions / `await` count | 24 / 20                                               | `[M]`         | Most `await`s are `readJsonBody(c)` and `auth.checkAuth(c)`; `savedSceneBudget` awaits retrieval + tokenization                                               |
| Duplicate 8-line windows        | 47 (dossier) / 51 distinct trimmed (verified)         | `[M]`         | Repeated param/epoch/fence/body-read preambles across POST & GET routes (Section 7)                                                                           |

### 2. Responsibilities & Code Locations

| Responsibility                                                            | Line range(s)                      | Key symbols / routes                                                                                                                                                                                                                                                                                             | Approx. lines | Tag   |
| ------------------------------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Imports & constants / refusal catalog                                     | L1–151, L193–211                   | `MAX_EDIT_BODY_BYTES`, `MAX_CHAPTER_REMOVE_IDS`, `MAX_REVISIONS_BODY_BYTES`, `REFUSAL_TEXT`                                                                                                                                                                                                                      | 170           | `[M]` |
| Pending-patch status & writer scope / scene budget helpers                | L154–191, L213–326                 | `pendingPatchStatus`, `boundMemoryScope`, `writerBlockingReason`, `savedSceneBudget`                                                                                                                                                                                                                             | 152           | `[M]` |
| Request validation, pagination & run-log projection helpers               | L329–475                           | `parseImportFiles`, `holdsRows`, `parseHeldAction`, `isRecordKind`, `isCostMode`, `parseChatRefs`, `parseCursor`, `requestedIds`, `windowOptions`, `withoutBytes`, `logRun`, `summarizeLogRun`, `roundOf`, `sourceIds`                                                                                           | 147           | `[M]` |
| Search, excerpt & page-mention engine                                     | L478–797                           | `firstSourceIndex`, `resolveSourceIndexes`, `lowerFindText`, `findTextWindow`, `findExcerpt`, `findPageHits`, `eventNamesPage`, `pageMention`, `findFactHits`, `findThreadHits`, `findEventHits`                                                                                                                 | 320           | `[M]` |
| Edit target ID helper, `RoundRead` type & route contract JSDoc            | L800–1131                          | `editedRecordId`, `RoundRead`, contract JSDoc for all endpoints                                                                                                                                                                                                                                                  | 332           | `[M]` |
| Route factory setup, auth & shared round middleware                       | L1132–1191, L1326–1397             | `registerStructuredMemoryRoutes`, `failureResponse`, `authenticated`, `listedRecord`, `resettable`, `answerRound`                                                                                                                                                                                                | 132           | `[M]` |
| Read, budget, health, projection & metadata routes (14 GET + 2 POST)      | L1193–1323, L1399–1932             | `/default-prompts`, `/:characterId/:chatId`, `/records/:kind/:id`, `/package`, `/coverage`, `/story`, `/relationships`, `/relationship-standings`, `/find`, `/runs`, `/runs/:runId`, `/threads`, `/facts`, `POST /revisions`, `POST /health`, `/projection`, `/chapters`, `/chapters/cost`, `/cost` (L2920–2953) | 705           | `[M]` |
| Mutation routes: chapters, trash, edits, events, revert, page tools, held | L1934–2417, L2545–2716             | `POST /chapters/remove`, `/trash/prune`, `/edits` (244L), `/events/remove`, `/revert`, `/page-tools`, `/held`                                                                                                                                                                                                    | 656           | `[M]` |
| Transfer, import, adoption, clear & rebuild routes                        | L2419–2543, L2718–2918, L2955–3075 | `POST /inherit`, `/restore`, `/import`, `/adopt`, `/decline`, `/reset-summaries`, `/clear`, `/rebuild/abandon`                                                                                                                                                                                                   | 447           | `[M]` |

Overall, **5–6 distinct concerns** share one 3,075L file and one 1,944L closure (`registerStructuredMemoryRoutes`), spanning `records.md`, `pages.md`, `lifecycle.md`, `rebuild.md`, `threads.md`, `read.md`, and `projection.md` `[J]`.

### 3. Internal Call Structure & External Dependencies

- **Internal call flow** `[M]`: Top-level helpers (`findPageHits`, `findFactHits`, `findEventHits`, `pageMention`, `eventNamesPage`) call `findTextWindow` / `findExcerpt` / `firstSourceIndex`. `savedSceneBudget` calls `boundMemoryScope`. `registerStructuredMemoryRoutes` calls all 25 top-level helpers and shares `failureResponse`, `authenticated`, `listedRecord`, `resettable`, and `answerRound` across its 34 inline route handlers.
- **Key fan-out (39 internal modules, 33 value)** `[M]`:
  - `server/src/prompt/memory/structured/*` (17 modules): `adopt`, `card`, `chapters`, `edits`, `facts`, `importPackage`, `inherit`, `lanes`, `pages`, `patches`, `prompts`, `rebuild`, `reconcile`, `restore`, `retrieve`, `window`, **`writer`** (L144: imports only `allowsAdoption` and `chatAdoptionHold`!).
  - `server/src/data/`: `memoryStore.ts` (value: `messageSourceHash`; types: `MemoryChatRef`, `MemoryContents`), `resourceStore.ts` (value: `isValidResourceId`, `ResourceConflictError`), `kinds.ts` (type), `snapshots.ts` (type).
  - `server/src/jobs/`: `effectiveCharacter.ts`, `jobScope.ts`; `server/src/prompt/`: `assemble.ts`, `runner.ts`, `tokens.ts` (type).
  - `server/src/http/`: `body.ts`, `compressedJson.ts`; `server/src/routes/`: `auth.ts` (type), `limitedBody.ts`, `resources.ts`.
  - `shared/`: `chatBinding.ts`, `database.ts` (type), `hypaV3Presets.ts`, `llm/validate.ts`, `resources.ts`, `structuredMemory.ts`, `valueKinds.ts`.
- **Notable unnecessary value edge** `[M]`: L144 value-imports `writer.ts` solely for `allowsAdoption` (3L) and `chatAdoptionHold` (8L), coupling the HTTP route module to the entire 2,324L LLM writer graph.
- **Fan-in prod (1)** `[M]`: `server/src/app.ts:155,1356` mounts `registerStructuredMemoryRoutes` and uses `STRUCTURED_MEMORY_PATH` for `no-store` / shutdown guards (`app.ts:993,1173`).
- **Cycles / SCCs** `[M]`: `inValueStaticSCC: []`, `inValueAllSCC: []`, `inAnyEdgeSCC: []`. Completely acyclic.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable state**: None (`moduleMutableBindings: 0`) `[M]`.
- **Closure-captured dependencies** (`registerStructuredMemoryRoutes`, L1132–1177) `[M]`: `store`, `maintenance`, `kinds`, `auth`, `limiter`, `packageRoundBytes`, `restoreBodyBytes`, `fenced`, `chatHeld`, `cancelTask`, and `characterKinds`.
- **Dossier side-effect false positives verified** `[M]`: Dossier reports `fsCalls: 4, storageDom: 1`; actual source scan finds **0 direct `fs` calls**, **0 DOM/storage calls** (regex matched prose word `"rename"` at L976/1029 and import path `window.ts` at L4), and **0 `console.*` calls**.
- **Real side effects & boundaries** `[M]`:
  - Auth & rate-limiting middleware on every route (`limiter`, `authenticated`, L1185–1191).
  - Request body caps: `MAX_EDIT_BODY_BYTES` (64 KiB, L194), `MAX_REVISIONS_BODY_BYTES` (256 KiB, L198), `restoreBodyBytes` (injected).
  - Persistent writes delegated to `store.memory.write(...)`, `store.memory.pruneTrash(...)`, `store.memory.chapters.remove(...)`, `store.memory.rebuild.abandon(...)`, plus **one chat-store write**: `store.applyChanges(...)` on `POST /reset-summaries` (L2895–2907), and task cancellation `cancelTask(...)` on `POST /rebuild/abandon` (L3063).
  - Async read-only side effect: `savedSceneBudget` (L252–326) invokes `prepareRetrieval` and `countCardLanes` with the chat's bound tokenizer (and optional tab-supplied `pluginModel` descriptor checked via `isModelDescriptor`, L271–273).
  - Security/error handling: `failureResponse` (L1178–1181) maps `CharacterVersionGoneError` to 409 and delegates to `storeErrorResponse`; `writerBlockingReason` (L236–249) swallows optional binding errors so contents stay readable.

### 5. Async Processing, Execution Order & Data Consistency

- **Synchronous-step admission invariant** `[M]`: Every mutating POST route (after `await readJsonBody(c)`) executes epoch check -> `fenced(characterId, chatId)` -> `maintenance.assertOpen()` -> store read(s) -> pure transform -> `store.memory.write(...)` with **zero intervening `await`** (documented at L1125–1131). This prevents tasks, jobs, or other requests from interleaving between fence check and write.
- **Exception on GET** `[M]`: `GET /records/:kind/:id` (L1270–1323) calls `await savedSceneBudget(...)` after reading the stored record, propagating `c.req.raw.signal` abort to the tokenizer. The saved record itself stays readable if `savedSceneBudget` rejects (`.catch(() => undefined)`, L1305).
- **Revision-check inconsistency noticed** `[M]`: `POST /held` (L2655) explicitly checks `if (revision !== contents.revision) throw new ResourceConflictError(contents.revision);` before checking `chatAdoptionHold`, whereas `/edits`, `/revert`, `/events/remove`, `/page-tools`, `/clear`, and `/trash/prune` rely on `store.memory.write` / `pruneTrash` for revision checking (so e.g. `/page-tools` returns 400 adoption hold even on a stale revision before `store.memory.write` checks the revision).
- **`/inherit` ordering** `[M]`: Checks `holdsRows(contents)` (L2453) before reading `sourceChatId` so repeats return 200 `inherited: false` even if the source chat is deleted.
- **`/rebuild/abandon` fence** `[M]`: Uses `chatHeld(characterId, chatId) || store.chatTrashState(...)?.trashedAt != null` (L3048) rather than `fenced(...)` so a stopped/stuck rebuild can be abandoned even while holding the rebuild fence.
- **27 `try/catch` blocks** `[M]` (dossier): route-level error mapping (`MemoryEditRefusal`, `MemoryRevertRefusal`, `MemoryPageToolRefusal`, `failureResponse`).

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Churn** `[M]` (dossier `git`, last commit `ff93b726e` on `2026-12-25T05:34:41+09:00`):
  - 30d: **44 commits**, +1,323 / -404 (**net +919**, churn 1,727).
  - 90d: **87 commits**, +3,810 / -735 (**net +3,075**, churn 4,545 — file created and grew to full size inside 90d).
  - 100c window: 0 (repo/file history covered inside 90d window).
- **Co-changed files (376 distinct in 90d)** `[M]`:
  - `server/src/tests/structuredMemoryRoutes.test.ts` (56), `shared/structuredMemory.ts` (56), `src/ts/process/structuredMemory.svelte.ts` (53), `docs/structure/structured-memory/records.md` (49), `src/lang/en.ts` (39), `server/src/data/memoryStore.ts` (31), `src/ts/process/structuredMemory.test.ts` (31), `docs/structure/structured-memory/read.md` (30), `StructuredMemoryPanel.test.ts` (30), `src/lang/ko.ts` (25).
- **Parallel-dev conflict risk** `[J]`: High. Every new Structured Memory feature (facts, entries, relationships, page trash, chapters, health, selected reads) appends handlers into this single `registerStructuredMemoryRoutes` function, creating frequent merge conflicts with unrelated endpoints and `shared/structuredMemory.ts`.

### 7. Duplication, Dead Code & Over-Abstraction

- **Verified 47 repeated 8-line windows (dossier; 51 distinct trimmed windows via script)** `[M]`:
  - **Epoch check boilerplate (×7)**: L2299, L2516, L2646, L2745, L2842, L2880, L2968 (`const epoch = c.req.header(RESOURCE_EPOCH_HEADER); if (epoch !== store.epoch()) ...`).
  - **Param extraction & `isValidResourceId` check (×6 / ×5)**: L2027, L2351, L2420, L2503, L2551, L2724 (`characterId`, `chatId` + 400 error).
  - **Fence refusal (×4)**: L2521, L2750, L2847, L3049 (`return c.json({ error: REFUSAL_TEXT.fenced, reason: "fenced" }, 409);`).
  - **JSON body read preamble (×3)**: L2032, L2556, L2729 (`const read = await readJsonBody(c); if (!read.ok) return read.response;`).
  - **Repeated `gone()` closures (×4)** inside `/edits` (L2060), `/revert` (L2380), `/inherit` (L2441), `/page-tools` (L2578), `/adopt` (L2798).
- **Unreferenced private top-level declarations**: None (`unreferencedPrivateTopLevel: []`) `[M]`.
- **Cross-file logic duplication** `[M]`: `pendingPatchStatus` (L154–191) duplicates the active-event + `pendingPatch.targets` shape scan in `server/src/prompt/memory/structured/writer.ts:487-519` (`pendingBatch`), though `pendingPatchStatus` intentionally skips message reconciliation.
- **Over-abstraction**: None; the issue is the opposite — missing small route-admission helpers (`admitChatMutation` / `checkEpochAndIds`) leaving 34 handlers repeating identical preambles `[J]`.

### 8. Test Coverage & Regression Risks

- **Direct importing tests**: 0 (`fanInTests: []`, dossier `[M]`).
- **Indirect integration tests verified via `rg`** `[M]`: **9 test files** (`server/src/tests/structuredMemoryRoutes*.test.ts`, 8,067 lines + 282L harness = **8,349L**, **157 `it`/`test` cases** via `rg -c`) mount the real app via `structuredMemoryRoutesHarness.ts`:
  - `structuredMemoryRoutes.test.ts` (2,311L, 47 cases), `.lifecycle.test.ts` (1,388L, 26), `.pages.test.ts` (1,368L, 26), `.edits.test.ts` (1,140L, 19), `.rebuild.test.ts` (916L, 20), `.facts.test.ts` (365L, 6), `.entries.test.ts` (252L, 2), `.reads.test.ts` (192L, 7), `.selectedReads.test.ts` (135L, 4).
  - Endpoint string-probe hit **33/33 route suffixes** across those 9 files `[M]`.
  - Plus 2 Playwright E2E specs hit `/api/memory/structured`: `e2e/structuredMemoryLog.spec.ts`, `e2e/structuredMemoryUi.spec.ts` `[M]`.
- **Untested / thin risky paths** `[J]`:
  - No direct unit tests for `findPageHits` / `findTextWindow` / `lowerFindText` (Unicode expansion + surrogate-pair boundary slicing), `pendingPatchStatus`, or `parseHeldAction`.
  - `savedSceneBudget` plugin-model descriptor rejection & abort signal propagation.
  - Revision-check vs adoption-hold precedence across `/held` vs `/page-tools` vs `/edits`.
  - **Runtime line/branch coverage not measured** (no coverage run in scope).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost** `[E]`/`[J]`: ~39,861 est. tokens (`bytes/4`), 3,075L. Single-read windows exceed the 800-line/46KB `read_file` cap — reading the whole file takes 4–5 reads. The 308L JSDoc contract header (L824–1131) sits separated from the handlers at L1193–3075, so editing one route requires jumping between header docs, top-level helpers, and deeply nested handlers.
- **Owning docs checked via `node util/docsRead.mjs`** `[M]`:
  - `docs/structure/structured-memory/README.md`, `records.md` (`The read routes`, `Log and health`, `The edit route`, `Coupling`, `Known Hazards`), `pages.md` (`The page tools route`), `store.md`.
- **Accuracy findings** `[M]`:
  - `records.md` matches the implementation accurately (`savedSceneBudget`, `writer=omit`, `logGeneration`, `sceneBudget=only`, `sectionCompact`, `factAdd` migration, `fenced` ordering, `maintenance.assertOpen()`).
  - Minor gap: `records.md` defers exact endpoint catalog to `registerStructuredMemoryRoutes`'s header JSDoc, so agents searching for `/relationship-standings` or `pendingPatchStatus` bounce across `records.md`, `panel.md`, and the 308L JSDoc in `structuredMemory.ts`.
  - Note: `server/src/app.ts:1356` documents `fenced` accurately; `records.md:275` correctly notes `ROUTE_TEMPLATES` coupling in `shared/diagnostics.ts`.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction` (`P1`). Do not split into tiny one-route-per-file wrappers; extract the cohesive pure search engine, the optional scope/budget helpers, and the 3–4 route families + shared synchronous admission helpers while keeping `server/src/routes/structuredMemory.ts` as the clean facade exporting `STRUCTURED_MEMORY_PATH` and `registerStructuredMemoryRoutes`. This eliminates the 47+ duplicate preambles, cuts merge conflicts across active feature areas, and breaks the unnecessary value import of `writer.ts` `[J]`.
- **Extractable Units (Functions, Types, Responsibilities)**:
  1. `server/src/routes/structuredMemory/find.ts` (~330L): `firstSourceIndex`, `resolveSourceIndexes`, `lowerFindText`, `findTextWindow`, `findExcerpt`, `findPageHits`, `eventNamesPage`, `pageMention`, `findFactHits`, `findThreadHits`, `findEventHits`, `PositionRequest`. Pure search/excerpt/mention logic (reused by `/find`, `/relationships`).
  2. `server/src/routes/structuredMemory/shared.ts` (~180L): `MAX_EDIT_BODY_BYTES`, `MAX_CHAPTER_REMOVE_IDS`, `MAX_REVISIONS_BODY_BYTES`, `REFUSAL_TEXT`, `StructuredMemoryRouteDeps` (shared typed context), `withoutBytes`, `roundOf`, `parseCursor`, `requestedIds`, `windowOptions`, `holdsRows`, `parseChatRefs`, `isRecordKind`, `isCostMode`, `sourceIds`, plus small admission helpers: `checkChatIds`, `checkEpoch`, `checkEpochAndFence`, `readCheckedJson` (removes the 47 duplicate windows while keeping the exact synchronous post-`await` write order!).
  3. `server/src/routes/structuredMemory/readRoutes.ts` (~520L): `pendingPatchStatus`, `boundMemoryScope`, `writerBlockingReason`, `savedSceneBudget`, `logRun`, `summarizeLogRun`, `answerRound`, `listedRecord`, `resettable` + read/budget/health/projection/chapters-read routes (16 GETs + `POST /revisions`, `POST /health`).
  4. `server/src/routes/structuredMemory/editRoutes.ts` (~500L): `editedRecordId`, `parseHeldAction`, `POST /edits` (with extracted `handleFactEdit` / `handlePageEdit` / `handleEventEdit` helpers), `/events/remove`, `/revert`, `/page-tools`, `/held`, `/trash/prune`, `/chapters/remove`.
  5. `server/src/routes/structuredMemory/lifecycleRoutes.ts` (~320L): `parseImportFiles`, `POST /inherit`, `/restore`, `/import`, `/adopt`, `/decline`, `/reset-summaries`, `/clear`, `/rebuild/abandon`.
  6. _(Cross-file prerequisite/follow-up)_ Import `allowsAdoption` and `chatAdoptionHold` from a tiny leaf module (e.g., `server/src/prompt/memory/structured/adoption.ts` extracted from `writer.ts`) so routes stop value-importing `writer.ts`.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep **the post-`await` synchronous admission sequence** (epoch check -> `fenced` -> `maintenance.assertOpen()` -> store read -> pure edit -> `store.memory.write`) unbroken inside each route handler (no async Hono middleware wrapping the write step!).
  - Keep `registerStructuredMemoryRoutes` signature, `STRUCTURED_MEMORY_PATH` export, and route registration order (`/default-prompts`, `/revisions`, `/health` before parameterized `/:characterId/:chatId` — note Hono handles static vs param priority, preserving order avoids surprises).
  - Keep `failureResponse` mapping `CharacterVersionGoneError` -> 409 consistently on every route.
- **Proposed File & Directory Structure** (matches `server/src/data/chatHistoryFile/`, `server/src/data/restore/`):
  ```text
  server/src/routes/
    structuredMemory.ts              # facade: STRUCTURED_MEMORY_PATH + registerStructuredMemoryRoutes (L~80)
    structuredMemory/
      shared.ts                      # constants, deps type, parse/round helpers, sync admission guards
      find.ts                        # search, excerpt, mention, source-index resolution
      readRoutes.ts                  # GET routes + /revisions + /health + savedSceneBudget
      editRoutes.ts                  # /edits, /events/remove, /revert, /page-tools, /held, /trash/prune, /chapters/remove
      lifecycleRoutes.ts             # /inherit, /restore, /import, /adopt, /decline, /reset-summaries, /clear, /rebuild/abandon
  ```
- **Dependencies Before vs After**:
  - Before: `app.ts` -> `routes/structuredMemory.ts` -> 39 internal modules (including `writer.ts`).
  - After: `app.ts` -> `routes/structuredMemory.ts` -> `{readRoutes, editRoutes, lifecycleRoutes}` -> `{shared, find}` -> only the domain modules each group actually needs (and `adoption.ts` instead of `writer.ts`).
- **Circular Dependency Prevention Strategy**: Strict DAG (`structuredMemory.ts` -> `*Routes.ts` -> `shared.ts` / `find.ts`). Use `import type`, relative `.ts` extensions, and erasable TS syntax (`server/tsconfig.json` has `allowImportingTsExtensions`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `strict: true` for Node `>=24` type stripping).
- **Preserving Existing Public APIs**: Exact exports `STRUCTURED_MEMORY_PATH` and `registerStructuredMemoryRoutes(app, arg)` remain in `server/src/routes/structuredMemory.ts`. Zero changes to HTTP paths, status codes, JSON shapes, `ROUTE_TEMPLATES`, or `app.ts`.
- **Phased Extraction Sequence**:
  1. Add focused unit tests for `findPageHits` (surrogate pairs, expanding lowercase, entry/relationship hits) and `pendingPatchStatus`, plus verify `/held` vs `/page-tools` stale-revision precedence expectation.
  2. Extract `find.ts` and `shared.ts` (move constants/parsers/helpers; **do not** alter behavior or revision-check order yet).
  3. Replace repeated param/epoch/fence blocks with synchronous helpers from `shared.ts` (behavior-preserving).
  4. Extract `lifecycleRoutes.ts` -> `editRoutes.ts` -> `readRoutes.ts` in separate small PRs.
  5. Separate `adoption.ts` out of `writer.ts` so routes drop their value edge to `writer.ts`.
- **Tests to Reinforce Beforehand**:
  - Unit tests for `find.ts` (surrogate pairs, Turkish dotted `İ` / `ß` lowercase expansion, `MEMORY_FIND_HITS_MAX` cap, `pageMention` bounds).
  - Unit/route test for `savedSceneBudget` invalid `pluginModel` descriptor and aborted request signal.
  - Lock down `POST /held` vs `POST /page-tools` stale-revision vs adoption-hold response contract before unifying admission helpers.
- **Phase-by-Phase Verification Methods**:
  - `pnpm check:changed`
  - `pnpm --silent test:agent server/src/tests/structuredMemoryRoutes*.test.ts` (all 9 files, 157 cases)
  - `pnpm --silent test:agent --changed`
  - `pnpm --silent test:agent --e2e e2e/structuredMemoryLog.spec.ts e2e/structuredMemoryUi.spec.ts`
  - `pnpm check:tests` (after adding `find.test.ts`), `pnpm check:docs` (after updating `ownership.json` / `records.md` / `pages.md`).
- **Anticipated Side Effects & Rollback Procedures**:
  - Main risk: accidentally inserting an `await` inside a helper called between `fenced` and `store.memory.write`, or changing route precedence / 400-vs-412-vs-409 validation order. Mitigation: helpers are strictly synchronous (`void` / `Response | null`). Rollback: revert the individual PR (purely internal split behind unchanged `registerStructuredMemoryRoutes`).
- **Tradeoffs / Drawbacks of Separation**:
  - Adds 5 files in a new subdirectory and slight indirection for `deps` passing (`StructuredMemoryRouteDeps`).
  - Route contract JSDoc (currently 308L in one place) splits across 3 route files unless kept summarized in `structuredMemory.ts` / `records.md`.
- **Expected Agent Efficiency Gains** `[E]`:
  - Editing one endpoint group reads ~6k–9k tokens (`readRoutes`/`editRoutes`/`lifecycleRoutes` + `shared`) instead of ~40k tokens — an estimated **~70–80% reduction** in navigation tokens per targeted route edit `[E]`.

### 11. Scoring Breakdown

| Dimension     | Category                    | Max     | Score  | Confidence | Evidence-based Rationale                                                                                                                                                                         |
| ------------- | --------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Necessity     | Responsibility entanglement | 25      | 18     | High       | 34 routes across read/health/budget/search, edits/page-tools/trash/chapters, and lifecycle/import/inherit/adopt/rebuild in one 1,944L factory (`L1132–3075`) spanning 5+ sub-guides `[M]`/`[J]`. |
| Necessity     | Change frequency & growth   | 20      | 14     | High       | 87 commits/90d, 44 commits/30d, net +919L/30d, net +3,075L/90d (`git` dossier) `[M]`.                                                                                                            |
| Necessity     | Function complexity         | 15      | 7      | Medium     | Factory wrapper 1,944L (closure < 2kL); max leaf `findPageHits` cyclomatic 34 / cognitive 60 / nesting 4; inline `/edits` handler 244L not isolated by AST `[M]`.                                |
| Necessity     | Dependencies & coupling     | 15      | 11     | High       | `fanOutCount: 39` (33 value), `cochangeDistinct90d: 376`, unnecessary value import of `writer.ts:L144`; moderated by `fanInProd: 1` and acyclic `[M]`.                                           |
| Necessity     | Agent navigation cost       | 15      | 9      | High       | ~39,861 est. tokens `[E]`, 3,075L, 308L JSDoc separated from handlers, spans multiple `structured-memory/` sub-guides `[M]`/`[J]`.                                                               |
| Necessity     | File size                   | 10      | 6      | High       | 3,075 lines (`3,000–3,999` band) `[M]`.                                                                                                                                                          |
| **Necessity** | **Total**                   | **100** | **65** | **High**   | **P1 band (`65–79`, unblocked)**                                                                                                                                                                 |
| Risk          | Data consistency & loss     | 25      | 18     | High       | Mutation gateway enforcing epoch, `fenced`, `maintenance`, `chatAdoptionHold`, `clear`, `purge`, `restore`, `import`, `inherit`; delegates transactions to `memoryStore.ts` `[M]`.               |
| Risk          | Shared state & side effects | 20      | 10     | High       | 0 module mutable bindings, 0 fs/DOM/console; auth/rate-limit boundary + closure deps + writes via `store.memory`/`applyChanges`/`cancelTask` + tokenizer I/O `[M]`.                              |
| Risk          | Lack of tests               | 20      | 6      | Medium     | 0 direct test imports, **but** 9 indirect integration test files (8,349L, 157 cases) cover 33/33 route suffixes + 2 E2E specs; pure helpers lack direct unit tests; coverage unmeasured `[M]`.   |
| Risk          | Async & order dependencies  | 15      | 8      | High       | 24 async fns / 20 `await`s; strict zero-await sync invariant between `fenced` and `store.memory.write` (`L1125–1131`) `[M]`.                                                                     |
| Risk          | Impact on external APIs     | 10      | 8      | High       | Defines all 34 HTTP REST routes under `/api/memory/structured` consumed by tab client, plugins, and `ROUTE_TEMPLATES` `[M]`.                                                                     |
| Risk          | Circular dependency risk    | 10      | 1      | High       | `inAnyEdgeSCC: []`, `fanInProd: 1` (`app.ts`); clean DAG split `[M]`.                                                                                                                            |
| **Risk**      | **Total**                   | **100** | **51** | **High**   | **Manageable with existing integration suite**                                                                                                                                                   |
