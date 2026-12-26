## `server/src/prompt/dynamicSection.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Keep as is`
- **Priority**: `P4`
- **Necessity**: **30 / 100** | **Risk**: **26 / 100**
- **Overall Confidence**: `High`

Baseline commit: `433a985e0d7ed342f3b24d31fbf9d1e139870ec7` (2026-12-26T18:09:56+09:00).

### 1. Quantitative Profile

| Metric                                                                  | Value                                                                                      | Source                       |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------- |
| Total lines                                                             | 1,139                                                                                      | `[M]` dossier / `wc -l`      |
| Code / Comment / Blank lines                                            | 992 / 118 / 29                                                                             | `[M]` dossier                |
| Bytes / Est. tokens (`bytes/4`)                                         | 52,308 B / ~13,077 tokens                                                                  | `[M]` `wc -c`, `[E]` dossier |
| Callables (all) / Named functions                                       | 95 / 61                                                                                    | `[M]` dossier                |
| Max function (lines)                                                    | `createDynamicSectionStore` — 220L (`L920–L1139`, factory wrapper)                         | `[M]` dossier                |
| Function size avg / p90 / >50L / >100L / >200L                          | 14.7L / 27L / 2 / 1 / 1                                                                    | `[M]` dossier                |
| Max cyclomatic (flat AST)                                               | 30 — `planDynamicSection` (`L653–L750`, 98L)                                               | `[M]` dossier                |
| Max cognitive (flat AST)                                                | 30 — `planDynamicSection` (`L653–L750`, 98L)                                               | `[M]` dossier                |
| Sum / Avg cyclomatic                                                    | 206 / 3.38                                                                                 | `[M]` dossier                |
| Max nesting                                                             | 4                                                                                          | `[M]` dossier                |
| Closure-inclusive AST: `planDynamicSection` (`L653–L750`, 98L)          | cyc=32 / cog=36 / nest=3 / awaits=1                                                        | `[M]` TS AST script          |
| Closure-inclusive AST: `createDynamicSectionStore` (`L920–L1139`, 220L) | cyc=50 / cog=86 / nest=3 / awaits=0 (flat: cyc=3/cog=2)                                    | `[M]` TS AST script          |
| Largest inner store method (`createDynamicSectionStore`)                | `lease` (29L, cyc=10/cog=13), `commit` (28L, cyc=9/cog=7), `compactNow` (26L, cyc=6/cog=5) | `[M]` TS AST script          |
| Imports (value / type)                                                  | **2 (1 / 1)**                                                                              | `[M]` dossier                |
| Exports (value / type)                                                  | 21 / 23                                                                                    | `[M]` dossier                |
| Fan-in (prod / test)                                                    | 8 (5 val, 3 type) / 13                                                                     | `[M]` dossier                |
| Module mutable bindings                                                 | **0** (all mutable state is encapsulated inside `createDynamicSectionStore`)               | `[M]` dossier                |
| Async functions / `await` expressions                                   | 3 / 3                                                                                      | `[M]` dossier                |
| Repeated 8-line windows                                                 | 0                                                                                          | `[M]` dossier                |

### 2. Responsibilities & Code Locations

| Responsibility                                            | Line Range(s) | Key Symbols                                                                                                                                                                                           | Approx. Lines | Tag   |
| --------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Header docs, constants & ledger/planner types             | `L1–L190`     | `DYNAMIC_SECTION_VERSION`, `DYNAMIC_UPDATE_GUIDANCE`, `DynamicItem`, `DynamicPatch`, `DynamicSection`, `DynamicRenderer`, `DynamicPatchLead`, `DynamicSectionPlan`                                    | 190           | `[M]` |
| Pure item/name/entry/fold/render primitives               | `L194–L336`   | `copyItem`, `distinctItems`, `bracketFree`, `itemNamer`, `sectionNames`, `sentEntries`, `foldItems`, `dynamicItemBlock`, `dynamicChangeBlock`, `renderDynamicPatch`, `composeDynamicSection`          | 143           | `[M]` |
| Read views, diffing, patch append, rebuild & verification | `L339–L520`   | `latestDynamicItems`, `sentDynamicItems`, `dynamicBaseShowsNames`, `diffDynamicItems`, `appendDynamicPatch`, `rebuildDynamicSection`, `verifyDynamicSection`, `dynamicSectionEntries`                 | 182           | `[M]` |
| Usage metrics, multi-owner merge, planner & freeze/commit | `L526–L779`   | `itemChanges`, `dynamicKeyOrder`, `mostChangedDynamicKeys`, `measureDynamicSection`, `mergeDynamicUpdates`, `planDynamicSection`, `freezeItem`, `freezeSection`, `commitDynamicSection`               | 254           | `[M]` |
| Store contracts & bounded LRU in-memory store factory     | `L785–L1139`  | `DynamicSectionScope`, `DynamicCompactionCandidate`, `DynamicSectionLease`, `DynamicSectionStatus`, `DynamicCompactionOutcome`, `DynamicSectionStore`, `scopeStorageKey`, `createDynamicSectionStore` | 355           | `[M]` |

Exemplary single-owner leaf module (`docs/structure/dynamic-prompt.md`): pure append-only ledger/planner + its matching bounded in-memory LRU store, completely agnostic of both Structured Memory and lorebook specifics `[J]`.

### 3. Internal Call Structure & External Dependencies

- **Internal call structure** `[M]`: Clean bottom-up layering: primitives -> `appendDynamicPatch`/`verifyDynamicSection` -> `measureDynamicSection`/`mergeDynamicUpdates`/`planDynamicSection` -> `commitDynamicSection` -> `createDynamicSectionStore` (11 tiny closure helpers/methods, largest 29L).
- **Fan-out (2 imports: 1 value, 1 type)** `[M]`:
  - `shared/dynamicCompaction.ts` (value)
  - `shared/openai.ts` (type-only `OpenAIChat`)
- **Fan-in prod (8 importers: 5 value, 3 type)** `[M]`:
  - Value: `server/src/app.ts` (`createDynamicSectionStore`), `server/src/prompt/assemble.ts`, `server/src/prompt/dynamicPlacement.ts`, `server/src/prompt/loreDynamicItems.ts`, `server/src/prompt/memory/structured/dynamicItems.ts`
  - Type-only: `server/src/jobs/runSetup.ts`, `server/src/prompt/memory/structured/lanes.ts`, `server/src/routes/dynamicSection.ts`
- **SCC membership** `[M]`: **`inValueStaticSCC: []`, `inValueAllSCC: []`, `inAnyEdgeSCC: []`** — completely acyclic across every edge type in the entire repository.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable bindings**: 0 (`moduleState: []`) `[M]`.
- **Closure-encapsulated mutable state** (inside `createDynamicSectionStore`, `L920–L1139`) `[M]`:
  - `entries: Map<string, Held>` (bounded LRU via `maxEntries`, default `DEFAULT_MAX_SECTIONS = 256` at `L903`)
  - `lives: Map<string, Life>` (bounded LRU to `Math.max(maxEntries, DEFAULT_MAX_SECTIONS)` at `L961`)
  - `stamps: number` monotonic CAS counter for manual compaction preview/confirm (`inspect`/`compactNow`/`scheduleCompaction`).
- **Side effects**: Zero fs, HTTP, DOM, timers, or console calls. Time (`now`) and token counting (`countTokens`) are both injected `[M]`.
- **Immutability**: `commitDynamicSection` (`L777–L779`) recursively `Object.freeze`s items, `sources`, entries, patches, and section, preventing accidental downstream mutation `[M]`.
- **Svelte reactivity**: N/A.

### 5. Async Processing, Execution Order & Data Consistency

- **Async**: Only 3 async functions / 3 awaits (`measureDynamicSection`, `planDynamicSection`), awaiting only the injected `countTokens` callback `[M]`.
- **Lease / invalidation fencing** `[M]`:
  - `lease(scope)` (`L1040–L1068`) captures the chat's `life` object and any pending `compaction` symbol. `settles()` (`L1045–L1049`) checks `lives.get(chatKey) === life` so replies finishing after `invalidateChat` or `clear()` cannot resurrect replaced chat state.
  - `compactNow` (`L1076–L1101`) and `scheduleCompaction` (`L1102–L1112`) enforce optimistic `stamp` checks (`outcome: "stale"`).
- **Subtle latent assumption verified in source** `[M]`:
  - `lease.discard()` (`L1061–L1066`) calls `entries.delete(key)` unconditionally without verifying `entries.get(key)?.section === committed` (and deletes `life.schedule` if `life.schedule?.key === key`). Safe today while generation jobs for a chat are serialized/fenced, but would clobber a newer commit if two overlapping leases ever shared a scope key in the same `life`.
  - `touch(lives, key, life, Math.max(maxEntries, DEFAULT_MAX_SECTIONS))` (`L961`) retains up to 256 `lives` entries even when `maxEntries` is set to 0 (intentional per comment: "A send in flight needs its chat's life even where nothing is stored").

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git metrics** `[M]`:
  - 30d: **8 commits**, +1,311 / −172 (`net30d=+1,139`, `churn30d=1,483`)
  - 90d: **8 commits**, +1,311 / −172 (`net90d=+1,139`, `churn90d=1,483`)
  - Last 100 repo commits (`100c`): 0
  - Context: **Brand-new module** built on 2026-12-22–23 (`413069e83` -> `916a6a615`, 7 feature commits + 1 gap-closing fix commit), **already settled** `[M]`.
- **Top co-changed files (90d; `cochangeDistinct90d=95`)** `[M]`:
  1. `docs/structure/chat-pipeline.md` (7)
  2. `docs/structure/ownership.json` (6)
  3. `server/src/prompt/dynamicSection.test.ts` (5)
  4. `server/src/prompt/assemble.ts` (4)
  5. `server/src/prompt/dynamicPlacement.ts` (4)
  6. `server/src/prompt/memory/structured/dynamicItems.ts` (4)
  7. `docs/structure/structured-memory/read.md` (4)
- **Conflict signal** `[J]`: High `cochangeDistinct90d` reflects the initial cross-layer feature rollout (routes, UI, docs, tests, memory/lore owners), not ongoing structural friction.

### 7. Duplication, Dead Code & Over-Abstraction

- **Internal 8-line duplicates**: 0 `[M]`.
- **Unreferenced private top-level declarations**: 0 `[M]`.
- **Test-only public store method verified via `rg`** `[M]`:
  - `DynamicSectionStore.requestCompaction` (`L886`, `L1069–L1071`) has **zero production callers** — only called in `dynamicSection.test.ts` (`L755, L763, L768`) and `promptRunner.dynamicSection.test.ts` (`L276`), superseded in production by `compactNow` + `scheduleCompaction` (commit `1d4320349`). Note that `lease.compact` -> `assemble.ts:1804` -> `dynamicPlacement.ts:204` -> `planDynamicSection:727` **is** still wired, so removing it would be a deliberate cleanup rather than dead-branch deletion.
- **AST blind spot note**: Dossier `innerFactoryDecls: []` omitted the 11 inner helpers/methods inside `createDynamicSectionStore`; closure-inclusive AST confirms modest, well-factored complexity (total cyc=50/cog=86, max method 29L cyc=10/cog=13) `[M]`.
- **Over-abstraction**: None; every exported primitive matches a real caller in `dynamicPlacement.ts`, `loreDynamicItems.ts`, `dynamicItems.ts`, `assemble.ts`, `app.ts`, or `routes/dynamicSection.ts` `[M]`.

### 8. Test Coverage & Regression Risks

- **Direct tests & helpers (13 files, 8,940 lines, 248 cases)** `[M]`: `assemble.dynamicSection.test.ts` (59), `dynamicItems.test.ts` (50), `promptRunner.dynamicSection.test.ts` (28), `dynamicSection.test.ts` (27), `loreDynamicItems.test.ts` (24), `dynamicSectionRoutes.test.ts` (14), `assemble.dynamicSectionScenario.test.ts` (13), `dynamicSection.manualCompaction.test.ts` (12), `llmDynamicSectionCache.test.ts` (12), `promptRunner.dynamicSectionScenario.test.ts` (8), `placementHarness.ts` (1), plus `dynamicSectionScenario.ts` & `dynamicSectionCacheSends.ts`.
- **Indirect seeded property tests verified via `rg`** `[M]`: Full `server/src/tests/dynamicDevice/` harness + `promptRunner.dynamicCases.test.ts` (299L), `promptRunner.dynamicDriver.test.ts` (695L), `promptRunner.dynamicShipped.test.ts` (267L), `promptRunner.dynamicSweep.test.ts` (65L), plus 9 `promptRunner.dynamicControls*.test.ts` files.
- **Untested / latent edge paths** `[J]`:
  - `lease.discard()` overlapping-lease race (currently prevented by caller job fencing; unguarded inside the store itself).
- **Runtime line/branch coverage not measured** (no coverage run in scope).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost**: ~13,077 est. tokens (`[E]`, 52.3 KB). Low! Crisp architecture docstrings, linear top-to-bottom progression, zero external coupling noise (`fanOut=2`), zero SCCs `[J]`.
- **Owning guide check** (`docs/structure/dynamic-prompt.md`, 15,294 B, read in full via `node util/docsRead.mjs dynamic-prompt --all`) `[M]`:
  - **Accurate**: `Files`, `Dynamic section placement`, `Dynamic section compaction`, `Cache markers`, `State`, and `Invariants` align precisely with `dynamicSection.ts` (`planDynamicSection`, `measureDynamicSection`, `DynamicRequiredRebuild`, `createDynamicSectionStore`, manual `stamp` checks).
  - **Minor omission**: `dynamic-prompt.md` does not mention `requestCompaction` (consistent with it having no prod UI/route callers).

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Keep as is`**. This is the cleanest module of the 5 audited files: 1,139L (~13.1k tokens), `fanOut=2`, zero SCCs of any kind, zero module globals, max leaf complexity 30/30, recursively frozen commits, and 248 direct test cases + seeded sweep `[J]`. Splitting `createDynamicSectionStore` (220L) into a second file today would add indirection and an extra import hop with zero real payoff.
- **Extractable Units (Future Trigger Only — Do Not Extract Now)**:
  - None recommended today. If `createDynamicSectionStore` ever gains disk persistence, multi-process sync, or exceeds ~500L, extract `server/src/prompt/dynamicSectionStore.ts` (`L785–L1139`).
- **Minor Optional Hygiene (Non-Splitting)**:
  1. Decide whether to keep `requestCompaction` (`L886`, `L1069`) or remove the unused-in-prod seam (`requestCompaction`, `lease.compact`, `arg.compact`) in a dedicated cleanup PR.
  2. Guard or document `lease.discard()` (`L1061–L1066`) against deleting a newer committed entry under the same scope key if concurrent non-fenced leases are ever introduced.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep pure ledger operations (`composeDynamicSection`, `appendDynamicPatch`, `verifyDynamicSection`, `planDynamicSection`, `commitDynamicSection`) together in one file so render/verify/diff invariants remain co-located and impossible to desync.
- **Proposed File & Directory Structure**: Unchanged (`server/src/prompt/dynamicSection.ts`).
- **Dependencies Before vs After**: Unchanged (`fanOut=2`, `inAnyEdgeSCC=[]`).
- **Circular Dependency Prevention Strategy**: Keep `dynamicSection.ts` strictly unaware of `lore*`, `memory*`, `assemble.ts`, and `routes/*` (Node type-stripping `.ts` rules, `import type`).
- **Preserving Existing Public APIs**: Unchanged.
- **Phased Extraction Sequence**: None required.
- **Tests to Reinforce Beforehand**: None required for structure. If cleaning up `requestCompaction`, update `dynamicSection.test.ts` and `promptRunner.dynamicSection.test.ts`.
- **Phase-by-Phase Verification Methods**: N/A (no refactor proposed). For any future edit: `pnpm check:changed`, `pnpm --silent test:agent dynamicSection dynamicItems loreDynamicItems promptRunner.dynamic`, `pnpm --silent test:agent --changed`.
- **Anticipated Side Effects & Rollback Procedures**: N/A.
- **Tradeoffs / Drawbacks of Separation**: Prematurely splitting the 220L store from the ledger adds cross-file jumps for every consumer (`app.ts`, `runSetup.ts`, `routes/dynamicSection.ts`) and splits closely paired types (`DynamicSection`, `DynamicCompactionCandidate`, `DynamicSectionStore`) without reducing complexity `[J]`.
- **Expected Agent Efficiency Gains** `[E]`: 0 today (already ~13.1k tokens and maximally cohesive).

### 11. Scoring Breakdown

| Dimension           | Category                    |     Max |  Score | Confidence | Evidence-based Rationale                                                                                                                                                                     |
| ------------------- | --------------------------- | ------: | -----: | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | Responsibility entanglement |      25 |      7 | High       | Pure append-only ledger/planner + its matching bounded LRU store under one `dynamic-prompt` owner (band 5–9).                                                                                |
| Necessity           | Change frequency & growth   |      20 |     12 | High       | `net30d=+1,139` (>=1,000 triggers rubric High band 12–15), though brand-new 2-day rollout with 8 commits total and already settled `[M]`.                                                    |
| Necessity           | Function complexity         |      15 |      4 | High       | `planDynamicSection` cyc=30/cog=30 (Moderate band 3–5); `createDynamicSectionStore` is a 220L factory wrapper whose largest method is 29L cyc=10/cog=13 (closure total cyc=50/cog=86) `[M]`. |
| Necessity           | Dependencies & coupling     |      15 |      3 | High       | Leaf-clean (`fanOut=2`, `fanInProd=8`, zero SCCs of any kind); bumped from 0–2 to 3 solely for `cochangeDistinct90d=95` from initial multi-layer rollout `[M]`.                              |
| Necessity           | Agent navigation cost       |      15 |      2 | High       | ~13.1k est. tokens (`[E]`, <15k Low band 0–3), exemplary comments, accurate 15.3 KB guide.                                                                                                   |
| Necessity           | File size                   |      10 |      2 | High       | 1,139L (1,000–1,499 band = 2) `[M]`.                                                                                                                                                         |
| **Necessity Total** |                             | **100** | **30** | **High**   | **Priority P4 (Necessity < 38 AND Verdict = `Keep as is`)**                                                                                                                                  |
| Risk                | Data consistency & loss     |      25 |      8 | High       | Ephemeral process-local cache (restart safe); bugs in `verifyDynamicSection`/`freezeSection`/lease fencing could retain stale prompt text (band 5–9).                                        |
| Risk                | Shared state & side effects |      20 |      6 | High       | Zero module globals; 3 closure-scoped bindings (`entries`, `lives`, `stamps`) in bounded LRU store, zero external I/O (band 4–7).                                                            |
| Risk                | Lack of tests               |      20 |      2 | High       | 13 direct test/helper files (248 cases, 8,940L) + full `dynamicDevice/` sweep (band 0–3). Runtime coverage not measured.                                                                     |
| Risk                | Async & order dependencies  |      15 |      5 | High       | 3 awaits (injected tokenizer only), lease/life epoch fencing + optimistic `stamp` checks; minor note on `lease.discard()` (band 3–5).                                                        |
| Risk                | External API impact         |      10 |      5 | High       | `fanInProd=8` + 21 value / 23 type exports shaping internal `routes/dynamicSection.ts` status/outcome contracts (band 5–6).                                                                  |
| Risk                | Circular dependency risk    |      10 |      0 | High       | Completely acyclic (`inAnyEdgeSCC=[]`, `fanOut=2`) (band 0–1).                                                                                                                               |
| **Risk Total**      |                             | **100** | **26** | **High**   |                                                                                                                                                                                              |
