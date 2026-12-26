## `src/lib/Others/PromptCacheInspectorModal.svelte`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Partial extraction`
- **Priority**: `P3`
- **Necessity**: **51 / 100** | **Risk**: **32 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

Baseline commit `433a985e0d7ed342f3b24d31fbf9d1e139870ec7` (dossier + direct file reads).

| Metric                            | Value                                                                                                               | Tag           |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------- |
| Total lines                       | 1,707 (`script`: 790 [767 code, 7 comment, 15 blank], `markup`: 917, `style`: 0)                                    | `[M]`         |
| Bytes / est. tokens (`bytes/4`)   | 95,297 bytes / ~23,825 tokens                                                                                       | `[M]` / `[E]` |
| Callables / named functions       | 62 callables / 30 named functions                                                                                   | `[M]`         |
| Max function length               | `formatCachePlacementDetails` — 68L (`L700–767`); avg 14.9L, p90 40L; >50L: 2, >100L: 0, >200L: 0                   | `[M]`         |
| Max cyclomatic complexity         | 25 (`formatCachePlacementDetails`, `L700`); avg 5.83, sum 175                                                       | `[M]`         |
| Max cognitive complexity          | 37 (`formatCachePlacementDetails`)                                                                                  | `[M]`         |
| Max nesting depth                 | 4                                                                                                                   | `[M]`         |
| Imports (value / type)            | 14 (13 value / 1 type) + dynamic `import("diff")` (`L70`)                                                           | `[M]`         |
| Exports (value / type)            | 0 / 0 (Svelte component default export only)                                                                        | `[M]`         |
| Fan-in (prod / test)              | 1 prod (`src/App.svelte`, dynamic `lazyComponent`) / 1 test (`PromptCacheInspectorModal.test.ts`, 1,372L, 15 cases) | `[M]`         |
| Module/component mutable bindings | 22 (`18 $state` + `diffModulePromise`, `recordCache`, `listRequest`, `destroyed`)                                   | `[M]`         |
| Svelte runes & control blocks     | 34 runes (`18 $state`, `12 $derived`, `3 $effect`, `1 $props`), 56 `{#if}`, 13 `{#each}`, 0 `{@html}`               | `[M]`         |
| Async functions / `await` count   | 4 async functions / 6 `await`s                                                                                      | `[M]`         |
| Side-effect indicators            | 6 `try/catch`, 1 DOM query (`document.querySelector` at `L424`), 0 `fetch`/timers/`fs`/`console`                    | `[M]`         |
| Duplicate 8-line windows          | 0                                                                                                                   | `[M]`         |
| Unreferenced private top-level    | 0                                                                                                                   | `[M]`         |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                                                                                 | Line Range(s) | Key Symbols                                                                                                                                                                                                                                                                          | Approx. Lines | Tag   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- | ----- |
| Imports, modal JSDoc, `Props`, lazy `diff` loader                                                                                                              | `L1–71`       | `Props`, `loadDiffModule`, `diffModulePromise`                                                                                                                                                                                                                                       | 71            | `[M]` |
| Component state & derived diff/token-breakdown/filter graph                                                                                                    | `L73–166`     | `tab`, `chatData`, `targetId`, `baselineId`, `recordCache`, `diffResult`, `baselinePrefixSplit`, `diffSplitKey`, `activeTokenizedSplit`, `tokenBreakdown`, `visibleRows`                                                                                                             | 94            | `[M]` |
| Formatting, selection heuristics                                                                                                                               | `L168–249`    | `fmtNum`, `fmtPct`, `fmtDuration`, `itemLabel`, `pickPreviousSnapshotId`, `pickLastCacheHitId`, `applyInitialSelection`                                                                                                                                                              | 82            | `[M]` |
| Async snapshot list/record loading, cache invalidation & RPC token counting                                                                                    | `L251–412`    | `listRequest`, `loadList`, `fetchRecord`, 3 `$effect` blocks                                                                                                                                                                                                                         | 162           | `[M]` |
| Navigation, DOM scroll, destroy fence & destructive clear action                                                                                               | `L414–467`    | `openTurnDiff`, `scrollToRow`, `jumpToFirstBreak`, `focusRow`, `destroyed`, `handleClearSnapshots`                                                                                                                                                                                   | 54            | `[M]` |
| Pure diagnosis, token summary, status/preservation badges, line diff & JSON formatters                                                                         | `L469–782`    | `formatCacheablePct`, `breakOutcomeText`, `diagnosisMessage`, `buildTokenSummaryParts`, `statusMeta`, `computeLineDiff`, `formatRawJson`, `unknownInputOf`, `cacheToneClass`, `preservationBadgeMeta`, `formatCachePlacementDetails`, `dynamicSectionSummary`, `preservationTooltip` | 314           | `[M]` |
| Escape handler & modal shell (backdrop, header, tabs, empty/error states)                                                                                      | `L784–901`    | `onKeyDown`, `<svelte:window>`, modal header/tab bar                                                                                                                                                                                                                                 | 118           | `[M]` |
| Overview tab markup (4 KPI cards, turn-by-turn cache bar timeline, breakdown table)                                                                            | `L902–1144`   | `[data-inspector-overview]`, timeline `<button>` list, reply table                                                                                                                                                                                                                   | 243           | `[M]` |
| Diff tab markup (selectors, preservation & `DynamicSectionDetails`, usage bar, diagnosis banner, toolbar, raw JSON, segment minimap, unified/split diff cards) | `L1145–1707`  | `[data-inspector-diff]`, `[data-inspector-baseline-select]`, `[data-inspector-target-select]`, `[data-cache-diagnosis]`, `[data-inspector-raw]`, `[data-inspector-segments]`, `[data-inspector-cards]`                                                                               | 563           | `[M]` |

Five distinct concerns coexist here `[J]`: (1) modal shell & dismissal, (2) async snapshot/tokenizer orchestration, (3) pure diagnosis/placement view-model formatting (~396L combined across `L168–249` + `L469–782`), (4) Overview tab UI, and (5) Diff tab UI.

### 3. Internal Call Structure & External Dependencies

- **Internal call graph** `[M]`: Very flat. `applyInitialSelection` → `pickPreviousSnapshotId`; `diagnosisMessage` → `fmtNum`, `fmtDuration`, `breakOutcomeText`; `buildTokenSummaryParts` → `fmtNum`; `formatCachePlacementDetails` → `fmtNum`. Formatting helpers are pure except `diagnosisMessage` (`L498–537`, reads `targetSummary?.usage?.inputTokens` at `L532`!) and functions reading reactive `language.promptInspector` / `language.dynamicSectionReport`.
- **Fan-out (12 files; 11 value, 1 type-only)** `[M]`:
  - Shared pure modules: `shared/llm/pricing.ts` (`formatUsd`), `shared/llm/usage.ts` (`cacheHitRate`, `reportsCacheRead`), `shared/promptCacheDiff.ts` (`analyzePromptCacheDiff`, `chunkTokenTexts`, `computeCacheTokenBreakdown`, `extractBaselinePrefixSplit`, types — marked `targetInAudit: true`), `shared/promptSnapshots.ts` (type-only), `shared/tokenizerChoice.ts` (`selectTokenizer`, `TabTokenScope`).
  - Client modules: `src/lang/index.ts`, `src/ts/alert.ts` (`alertConfirm`, `alertError`), `src/ts/network/promptSnapshots.ts` (`listChatPromptSnapshots`, `readPromptSnapshot`, `clearChatPromptSnapshots`), `src/ts/promptInspector.svelte.ts` (`closePromptInspector`, types), `src/ts/tokenizer.ts` (`countTokensBatchInScope`, `jobTokenScope`).
  - Sibling UI/view helpers: `src/lib/Others/DynamicSectionDetails.svelte` and `src/lib/Others/dynamicSectionRows.ts`.
  - External deps: `@lucide/svelte`, `diff` (lazy dynamic import at `L70`), `svelte`.
- **Fan-in (prod)** `[M]`: Single importer — `src/App.svelte:25,335`, mounted via `lazyComponent` when `promptInspectorState.active` is truthy.
- **SCC membership** `[M]`: Completely acyclic (`inValueStaticSCC: []`, `inValueAllSCC: []`, `inAnyEdgeSCC: []`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Component mutable/reactive state (22 bindings)** `[M]`:
  - Navigation & list: `tab`, `loadingList`, `listError`, `chatData`, `targetId`, `baselineId`, `targetUnmatched`, `listRequest` (`AbortController | undefined`), `destroyed`.
  - Record loading & cache: `loadingRecords`, `recordError`, `targetRecord`, `baselineRecord`, `recordCache` (`new Map<string, PromptSnapshotRecord | null>()` — unbounded for open modal lifetime; cleared on `request` change at `L287`, Refresh at `L826`, and Clear at `L461`).
  - Diff view controls & lazy RPC state: `filterMode`, `viewStyle`, `contentMode`, `selectedRowIndex`, `diffApi`, `diffModulePromise` (module-like singleton per mount), `tokenizedSplit`, `countingTokens`.
- **Derived graph (12 `$derived` / `$derived.by`)** `[M]`: `isTargetedRequest`, `items`, `maxTurnTokens`, `totals`, `targetSummary`, `baselineSummary`, `diffResult` (runs `analyzePromptCacheDiff` synchronously), `baselinePrefixSplit`, `diffSplitKey`, `activeTokenizedSplit`, `tokenBreakdown`, `visibleRows`.
- **Side effects & modal-layering gap** `[M]`/`[J]`:
  - `L424`: unscoped `document.querySelector(\`[data-diff-row-index="${index}"]\`)?.scrollIntoView(...)` (should be scoped to a bound modal container ref, though only one modal mounts at a time).
  - `L790`: `<svelte:window onkeydown={onKeyDown} />` calls `onClose()` unconditionally on `Escape` without checking `topEscapeOwner()` or `doingAlert()` (`src/ts/gui/dialogLayers.ts` does not register this modal in `BindingLayer` or `topEscapeOwner`). It relies on `initHotkey`'s window-capture handler (`app-shell.md:164`) to stop `Escape` when an alert (`handleClearSnapshots`'s `alertConfirm`), popup editor, or terminal notice is open.
  - `L795`: hardcoded `z-50` rather than `dialogLayerZ.panel` (`50`, `src/ts/gui/dialogLayers.ts:28`). In `App.svelte:330–336`, `AlertComp` (`z-1100`) renders immediately before this modal, so layering works today visually, but bypasses the shared constant.
  - `L797–799`: backdrop uses `onclick={(e) => { if (e.target === e.currentTarget) onClose(); }}` instead of `{@attach backdropDismiss(onClose)}` from `src/ts/gui/backdropDismiss.ts`, contradicting `docs/structure/ui-theming.md:72–75`. Dragging a text selection out of a diff card onto the backdrop can dismiss the modal `[J]`.
  - No `{@html}` or unsafe HTML sinks (`unsafeHtml: 0`).

### 5. Async Processing, Execution Order & Data Consistency

- **Snapshot list loading (`loadList`, `L254–270`, triggered by `$effect` at `L285–290`)** `[M]`: Aborts any prior `listRequest` before starting a new `listChatPromptSnapshots` call; checks `signal.aborted` before mutating `chatData`, `listError`, or `loadingList`. Switching `request` clears `recordCache` and aborts on cleanup.
- **Wire record + `diff` module loading (`$effect` at `L293–324`)** `[M]`: Runs `Promise.all([fetchRecord(tId, ...), fetchRecord(bId, ...), diffApi ? ... : loadDiffModule()])` with a per-effect `AbortController`. `fetchRecord` (`L272–282`) skips caching when aborted. Minor edge case: on rejection (`L312–315`), `targetRecord`/`baselineRecord` are not cleared (they remain hidden behind `recordError` until the next change triggers `loadingRecords = true`, so no active display leak, just stale state retained in memory) `[J]`.
- **Token-split RPC (`$effect` at `L328–412`)** `[M]`: Uses `diffSplitKey` (`L135–139`) to fence `activeTokenizedSplit` (`L140–142`) against mismatched records/breakpoints. Skips RPC when baseline is single-call exact and 100% matched or 100% invalidated (`L345–352`). Chooses joined chunks for `googleCloud` vs per-segment chunks for local tokenizers (`L366–380`). On failure (`L401–405`), quietly clears `tokenizedSplit` only if its key matches, preserving synchronous fallback.
- **Clear snapshots (`handleClearSnapshots`, `L451–467`)** `[M]`: Captures `{ chaId, chatId }` before `await alertConfirm(...)` and checks `shown()` (`!destroyed && request.chatRef.chaId === chaId && request.chatRef.chatId === chatId`) both after confirmation and after `clearChatPromptSnapshots` before clearing cache and reloading.
- **Scroll timing (`scrollToRow`, `L422–426`)** `[M]`: Awaits `tick()` before querying the newly mounted row card.
- **Data consistency**: Read-only diagnostic viewer except explicit confirmed deletion of server-side prompt snapshot telemetry (never mutates primary chat/character records) `[M]`.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Stats** `[M]`: Created within the last 30 days (`commits30d: 8`, `added30d: 1,827`, `deleted30d: 120`, `net30d: +1,707`, `churn30d: 1,947`; identical for 90d; `commits100c: 0`, last commit `3e5af7994` on `2026-12-23T00:43:09+09:00`).
- **Commit trajectory** `[M]`: Rapid feature layering — initial modal (`63d81a605`), flex/card overflow fix (`04a241abd`), dynamic-slot cache decisions (`8e6ff2f88`), tokenized counts (`cf9be2f8b`), preservation badges (`34659c711`), await guard (`1130473e2`), cache points (`82231bc07`), dynamic section compaction history (`3e5af7994`).
- **Top co-changed files (90d; 87 distinct total)** `[M]`: `PromptCacheInspectorModal.test.ts` (7), `src/lang/en.ts` (6), `src/lang/ko.ts` (6), `shared/promptCacheDiff.ts` (4), `shared/tests/promptCacheDiff.test.ts` (4), `server/src/prompt/assemble.ts` (3), `server/src/routes/promptSnapshots.ts` (3), `server/src/tests/promptSnapshots.test.ts` (3), `shared/promptSnapshots.ts` (3), `src/lib/Others/AlertComp.svelte` (3), `docs/structure/diagnostics.md` (2), `e2e/promptCacheInspector.spec.ts` (2).
- **Conflict hotspot note** `[J]`: High multi-layer co-change (`shared/promptCacheDiff.ts`, `src/lang/{en,ko}.ts`, `AlertComp.svelte`) means any future extraction should avoid churning `src/lang/` keys or `shared/promptCacheDiff.ts` in the same PR.

### 7. Duplication, Dead Code & Over-Abstraction

- **Dossier anomalies verified** `[M]`: `internalDuplicates8Line.totalRepeatedWindows: 0`; `unreferencedPrivateTopLevel: []`.
- **Minor repeated markup patterns** `[J]`:
  - Baseline (`L1217–1242`) and target (`L1268–1294`) preservation badges + `DynamicSectionDetails` blocks are nearly identical ~26L JSX-like template pairs (good candidate for a tiny local helper snippet or shared sub-component when splitting the Diff tab).
  - Overview (`L1035–1071`) and Diff (`L1354–1386`) both render the cache-read/uncached/unknown/write/thinking token bar breakdown from `reportsCacheRead(u)` and `unknownInputOf(u)`.
- **No over-abstraction or dead compatibility code** `[J]`. One small coupling wart: `diagnosisMessage` (`L498–537`) closes over component `targetSummary` at `L532` instead of taking `targetInputTokens?: number` as a parameter, preventing pure extraction without adjusting its signature.

### 8. Test Coverage & Regression Risks

**Runtime line/branch coverage not measured (no coverage run in scope).**

- **Direct test file** `[M]`: `src/lib/Others/PromptCacheInspectorModal.test.ts` (1,372L, 15 `it` cases):
  - `PromptCacheInspectorModal` (6): overview KPIs + switch to Gemini prefix-break diff; actual cached ratio / partial-hit tone / tokenized invalidated counts; skip tokenizer RPC on 100% hit & 0% model change + quiet refusal fallback; `targetRequestId` priority across rerolls & missing target; dynamic-slot preservation badges in overview & diff; prefix-matched-as-hit only when provider reported cache read.
  - `dynamic section` (3): compaction marks in overview (auto/manual); per-request figures beside baseline + totals; older request without usage.
  - `unknown usage` (3): overview unknown usage & coverage; cache read omitted vs reported 0; pre-mark 0 read as unknown & write-only parts drawn once.
  - `snapshot list` (3 `it` blocks, 4 cases): `it.each(["shows another chat", "was closed"])` clears nothing when inspector changes/closes before confirmation (`L1343`); cleared snapshots stay gone when stale Refresh answers last (`L1354`); new chat's list wins when previous chat's Refresh answers last (`L1364`).
- **Indirect & E2E tests verified via `rg`** `[M]`:
  - `e2e/promptCacheInspector.spec.ts` (4 tests): wide window independent column scroll; jump to first break leaves raw view & scrolls; wide-short window min-height & body scroll; narrow window stacked card flow.
  - `e2e/dynamicSectionCompaction.spec.ts` (1 test): end-to-end compaction preview/schedule/cancel/apply/send/inspect.
  - `src/lib/Others/dynamicSectionRows.test.ts` (8 tests): covers the extracted `dynamicSectionRows.ts` view helper.
  - `src/lib/Others/AlertComp.test.ts` and `src/lib/ChatScreens/ContextMeter.svelte.test.ts`: verify shared `language.promptInspector.*` strings/summaries.
- **Untested risky paths** `[M]`/`[J]`:
  - `handleClearSnapshots` (`L451–467`): server error alert path (`alertError`) and post-`clearChatPromptSnapshots` chat switch/close guard (pre-confirm `shown()` fence IS covered at `L1343`).
  - `viewStyle === "split"` (`L1649–1657`), `contentMode === "raw"` formatting/invalid-JSON fallback (`L642–649`, `L1519–1545`), `filterMode === "first_break"` (`L160–163`), `focusRow` filter-widening (`L436–444`), and `pickLastCacheHitId` preset button (`L209–219`, `L1189`).
  - `computeLineDiff` >120,000-char truncation (`L635–638`).
  - Modal Escape interaction with `alertConfirm` and backdrop drag-out dismissal (`L790, L797–799`).
  - Token-split chunking path for `choice.kind === "googleCloud"` (`L374–380`).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost** `[E]`/`[M]`: ~23,825 est. tokens (95,297 bytes), which **exceeds** `read_file`'s 46,080-byte single-call limit (`L801–1600` alone was 52,840 bytes and truncated mid-attribute during this audit). Agents must perform 3+ reads and mentally join 790L of script to 917L of markup without CSS/section separation.
- **Owning structure docs checked** `[M]`:
  - `docs/structure/ui-theming.md` (`docsOwner` in dossier) — `### Dialogs, popovers, and portals` (`L108–110`) contains only a single 3-line bullet mentioning `App` mount, `openPromptInspector`, `lg` independent scrolling, and `shrink-0`. `### Tests` (`L383–384`) mentions `e2e/promptCacheInspector.spec.ts` and happy-dom.
  - `docs/structure/diagnostics.md` (`L40–43`, co-changed 2×) covers `extractPromptSnapshotCachePlacement`, `DynamicSectionDetails`, totals/unknown usage, and `shared/promptCacheDiff.ts` — accurate, but split away from `ui-theming.md`.
- **Documentation gaps / discrepancies** `[M]`:
  - Neither guide documents the modal's `recordCache`, `diffSplitKey` tokenizer RPC gating, `handleClearSnapshots` `shown()` fence, `filterMode`/`viewStyle`/`contentMode` state, or `formatCachePlacementDetails` rules.
  - `ui-theming.md:72–75` mandates `{@attach backdropDismiss(close)}` on containing backdrops and `ui-theming.md:76–77` says `dialogLayerZ` holds layer values, yet `PromptCacheInspectorModal.svelte:795–799` uses neither `backdropDismiss` nor `dialogLayerZ.panel`, and is absent from `topEscapeOwner` (`app-shell.md:164`).

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction` (P3 — perform opportunistically on next feature change, not urgently). The component already grew to 1,707L in its first 30 days and crossed two `read_file` byte windows, yet its logic is already cleanly typed and acyclic. Extracting pure view-model formatters and the two tab UIs mirrors the repository's existing `dynamicSectionRows.ts` + `DynamicSectionDetails.svelte` sibling pattern inside `src/lib/Others/` with zero new abstractions.
- **Extractable Units**:
  1. `src/lib/Others/promptCacheInspectorView.ts` — pure formatting & selection helpers (`fmtNum`, `fmtPct`, `fmtDuration`, `itemLabel`, `pickPreviousSnapshotId`, `pickLastCacheHitId`, `formatCacheablePct`, `breakOutcomeText`, `diagnosisMessage` [pass `targetInputTokens?: number` explicitly], `buildTokenSummaryParts`, `statusMeta`, `computeLineDiff`, `formatRawJson`, `unknownInputOf`, `cacheToneClass`, `preservationBadgeMeta`, `formatCachePlacementDetails`, `dynamicSectionSummary`, `preservationTooltip`, `TokenSummaryPart`, `PlacementPart`, `LineDiffChunk`). Moves `L168–219` + `L469–782` (~366L).
  2. `src/lib/Others/PromptCacheOverviewTab.svelte` — props: `{ items, totals, maxTurnTokens, onOpenTurnDiff }`. Moves `L902–1144` (~243L).
  3. `src/lib/Others/PromptCacheDiffTab.svelte` — props: `{ items, baselineId, targetId, targetUnmatched, loadingRecords, recordError, targetRecord, baselineRecord, diffResult, tokenBreakdown, countingTokens, diffApi, ... }` + callbacks (`onSelectBaseline`, `onSelectTarget`, `onClearTargetUnmatched`). Owns diff-local UI state (`filterMode`, `viewStyle`, `contentMode`, `selectedRowIndex`, `scrollToRow` scoped to its own container ref, `jumpToFirstBreak`, `focusRow`, `visibleRows`) and moves `L1145–1707` (~563L) + `L90–93, L156–166, L422–444`. Also adds a small Svelte 5 `{#snippet preservationSummary(...)}` inside the Diff tab to remove the baseline/target duplication (`L1217–1242` vs `L1268–1294`).
  4. Separate small follow-up PR (do NOT mix with structural move): switch backdrop `onclick` (`L797–799`) to `{@attach backdropDismiss(onClose)}`, use `dialogLayerZ.panel` (`L795`), and check `topEscapeOwner()` (or register `promptInspector` in `dialogLayers.ts` if appropriate per `app-shell.md#escape-order`).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `loadList`, `fetchRecord`, `recordCache`, `listRequest`, `destroyed`, `handleClearSnapshots`, and the three async `$effect` lifecycles together in `PromptCacheInspectorModal.svelte` (or wait — `diffSplitKey` + `activeTokenizedSplit` + token-counting `$effect` stay coupled to `targetRecord`/`baselineRecord`/`diffResult` there so switching tabs/requests aborts cleanly without splitting abort ownership across sibling components).
  - Keep all `data-*` attributes unchanged (`data-prompt-inspector-modal`, `data-inspector-*`, `data-overview-*`, `data-diff-row-index`, `data-cache-diagnosis`, `data-token-summary-kind`) because both `PromptCacheInspectorModal.test.ts` and `e2e/promptCacheInspector.spec.ts` / `e2e/dynamicSectionCompaction.spec.ts` query them.
- **Proposed File & Directory Structure**:
  ```text
  src/lib/Others/
    PromptCacheInspectorModal.svelte   # ~450–520L shell + async snapshot/tokenizer loader
    PromptCacheOverviewTab.svelte      # ~250L Overview tab
    PromptCacheDiffTab.svelte          # ~600L Diff tab + local filter/view/scroll state
    promptCacheInspectorView.ts        # ~360L pure formatting/selection/diagnosis helpers
    DynamicSectionDetails.svelte       # existing
    dynamicSectionRows.ts              # existing
    PromptCacheInspectorModal.test.ts  # existing integration tests
    promptCacheInspectorView.test.ts   # new focused unit tests (optional in phase 1)
  ```
- **Dependencies Before vs After**:
  - Before: `App.svelte` → `PromptCacheInspectorModal.svelte` (1,707L) → 12 modules.
  - After: `App.svelte` → `PromptCacheInspectorModal.svelte` → `{ PromptCacheOverviewTab.svelte, PromptCacheDiffTab.svelte, promptCacheInspectorView.ts }` → existing `shared/*` and `src/ts/*` leaves. Zero new external dependencies or upward edges.
- **Circular Dependency Prevention Strategy**: `promptCacheInspectorView.ts` imports only `shared/*`, `src/lang`, `dynamicSectionRows.ts`, and `import type` from `diff`/`shared/promptSnapshots.ts`. Both tab components are strict leaf children receiving props/callbacks (never importing `PromptCacheInspectorModal.svelte`).
- **Preserving Existing Public APIs**: Zero exports exist today; `PromptCacheInspectorModal.svelte` keeps identical `{ request, onClose? }` props and identical DOM `data-*` contracts.
- **Phased Extraction Sequence**:
  1. Add missing characterization tests for `handleClearSnapshots` error alert / post-clear close guard, `viewStyle="split"`, `contentMode="raw"`, `filterMode="first_break"`, `presetLastHit`, and `computeLineDiff` truncation.
  2. Extract `promptCacheInspectorView.ts` (pure functions only, zero template edits).
  3. Extract `PromptCacheOverviewTab.svelte`.
  4. Extract `PromptCacheDiffTab.svelte` (with container-scoped `scrollToRow`).
  5. _(Optional separate fix PR)_: adopt `backdropDismiss`, `dialogLayerZ.panel`, and Escape-owner guard; document in `docs/structure/ui-theming.md` / `diagnostics.md`.
- **Tests to Reinforce Beforehand**: `handleClearSnapshots` (error alert / post-clear chat switch), `split`/`raw`/`first_break` view transitions, `presetLastHit`, `formatRawJson` invalid JSON fallback, `computeLineDiff` >120k truncation, and `googleCloud` joined chunking branch.
- **Phase-by-Phase Verification Methods**:
  - `pnpm check:changed`
  - `pnpm --silent test:agent src/lib/Others/PromptCacheInspectorModal.test.ts src/lib/Others/dynamicSectionRows.test.ts` (plus new `promptCacheInspectorView.test.ts`)
  - `pnpm --silent test:agent --e2e e2e/promptCacheInspector.spec.ts e2e/dynamicSectionCompaction.spec.ts`
  - `pnpm check:tests` and `pnpm check:docs` (if structure guides are updated in phase 5).
- **Anticipated Side Effects & Rollback Procedures**: Passing `baselineId`/`targetId` via props + callbacks (avoiding accidental `$bindable` loops) keeps reactivity explicit; flex height (`lg:min-h-96 lg:grow lg:basis-0` and `*:shrink-0` on `[data-inspector-body]`) is layout-sensitive, so verify via `e2e/promptCacheInspector.spec.ts`. Each phase is one revertible PR (`git revert`).
- **Tradeoffs / Drawbacks of Separation**: +3 files in `src/lib/Others/`, prop drilling (~12 props into `PromptCacheDiffTab.svelte`), and slight extra jump when tracing a diagnosis message from template to `promptCacheInspectorView.ts`.
- **Expected Agent Efficiency Gains** `[E]`: Opening just the overview tab drops from ~23.8k tokens (3 reads) to ~3.5k tokens (1 read); opening just formatting/diagnosis helpers drops to ~5k tokens; editing the diff UI drops to ~8–9k tokens (~62–85% reduction per targeted edit).

### 11. Scoring Breakdown

| Dimension     | Category                       | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                                                                                                                                           |
| ------------- | ------------------------------ | ------- | ------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity     | Responsibility entanglement    | 25      | 16     | High       | 5 distinct concerns (modal shell, async loader/cache/token RPC, Overview tab, Diff tab, pure view-model formatters) across `ui-theming` + `diagnostics` (`L1–1707`). `[M]`/`[J]`                                                                                                   |
| Necessity     | Change frequency & growth rate | 20      | 13     | High       | `net30d=+1,707` (>= 1,000 -> 12–15 band), 8 commits in 30d, brand-new file rapidly layering features. `[M]`                                                                                                                                                                        |
| Necessity     | Function complexity            | 15      | 5      | High       | `maxCyclomatic=25`, `maxCognitive=37`, `maxFn=68L` (`formatCachePlacementDetails`, `L700`); 0 fns >100L, offset upward slightly for 56 `{#if}` / 13 `{#each}` template blocks. `[M]`                                                                                               |
| Necessity     | Dependencies & coupling        | 15      | 6      | High       | `fanOut=12` (11 val), `fanInProd=1` (dynamic), acyclic, `cochangeDistinct90d=87` (>= 40). `[M]`                                                                                                                                                                                    |
| Necessity     | Agent navigation cost          | 15      | 8      | High       | ~23,825 est. tokens (`95 KB`), truncated twice by 46 KB `read_file` limit; sparse guide coverage in `ui-theming.md:108`. `[M]`/`[E]`                                                                                                                                               |
| Necessity     | File size                      | 10      | 3      | High       | 1,707 lines (1,500–1,999 band). `[M]`                                                                                                                                                                                                                                              |
| **Necessity** | **Total**                      | **100** | **51** | **High**   | **P3 threshold (38–64; Risk < 55, Lack-of-tests < 12).**                                                                                                                                                                                                                           |
| Risk          | Data consistency & loss risk   | 25      | 5      | High       | Read-only diagnostics UI except `handleClearSnapshots` (`L451–467`) deleting server prompt snapshots behind `alertConfirm` + `shown()`. `[M]`                                                                                                                                      |
| Risk          | Shared state & side effects    | 20      | 12     | High       | 22 mutable/reactive bindings, 3 `$effect` async cascades, `document.querySelector` (`L424`), global `window` Escape (`L790`), dynamic `import("diff")`, server RPCs. `[M]`                                                                                                         |
| Risk          | Lack of tests                  | 20      | 7      | High       | 1,372L direct test (15 `it` blocks, incl. `shown()` fence on clear at `L1343`) + 2 E2E specs (5 tests) + indirect shared-helper tests; gaps on clear error alert/post-clear fence, `split`/`raw`/`first_break`, `>120k` truncation, Escape/backdrop, `googleCloud` chunking. `[M]` |
| Risk          | Async & order dependencies     | 15      | 7      | High       | 4 async fns, 6 awaits, 3 `AbortController`-guarded effects, `diffSplitKey` staleness guard, `tick()` before scroll, `destroyed` fence. `[M]`                                                                                                                                       |
| Risk          | Impact on external APIs        | 10      | 1      | High       | 0 exports, 1 dynamic importer (`src/App.svelte:25,335`); only internal `data-*` test hooks. `[M]`                                                                                                                                                                                  |
| Risk          | Circular dependency risk       | 10      | 0      | High       | Completely acyclic in static, dynamic, and all-edge graphs. `[M]`                                                                                                                                                                                                                  |
| **Risk**      | **Total**                      | **100** | **32** | **High**   | **Manageable risk; safe incremental partial extraction.**                                                                                                                                                                                                                          |
