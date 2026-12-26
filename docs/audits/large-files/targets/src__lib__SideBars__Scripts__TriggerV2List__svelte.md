## `src/lib/SideBars/Scripts/TriggerV2List.svelte`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P2`
- **Necessity**: **60 / 100** | **Risk**: **52 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                                      | Value                                                                                  | Tag         | Source / Note                                                                  |
| ------------------------------------------- | -------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------ |
| Total lines                                 | `4,334`                                                                                | `[M]`       | `wc -l` and dossier (`2,508` script / `1,826` markup / `0` style)              |
| Code / Comment / Blank lines                | `2,476` / `20` / `11`                                                                  | `[M]`       | Dossier script-level counts                                                    |
| Bytes / Est. tokens (`bytes/4`)             | `220,573` B / `~55,144` tok                                                            | `[M]`/`[E]` | Dossier `estTokensChars4`                                                      |
| Named / All callables                       | `69` / `111`                                                                           | `[M]`       | Dossier                                                                        |
| Max function                                | `makeDefaultEditType` (`939L`, L828–1766)                                              | `[M]`       | Flat 98-case `switch` constructing default effect literals                     |
| Avg / P90 fn lines; `>50` / `>100` / `>200` | `30` / `48`; `6` / `1` / `1`                                                           | `[M]`       | Dossier                                                                        |
| Max cyclomatic                              | `99` (`makeDefaultEditType`, L828)                                                     | `[M]`       | Sum `518`, avg `7.51`; flat switch has `cognitive=1`                           |
| Max cognitive                               | `79` (`handleKeydown`, L2340)                                                          | `[M]`       | Next: `canMoveEffect` (`48`, L2153), `saveEffectEdit` (`39`, L364)             |
| Max nesting                                 | `6` (`getBlockRange` L2104, `canMoveEffect` L2153)                                     | `[M]`       | Dossier                                                                        |
| Imports (value / type)                      | `21` (`21` / `0`)                                                                      | `[M]`       | Dossier (`fanOut`: `19` internal + `@lucide/svelte`, `svelte`)                 |
| Exports (value / type)                      | `0` / `0`                                                                              | `[M]`       | Svelte component props only (`value`, `lowLevelAble`, `popupEditorContext`)    |
| Fan-in (prod / test)                        | `1` / `1`                                                                              | `[M]`       | Prod: dynamic import from `TriggerList.svelte`; Test: `TriggerV2List.test.ts`  |
| Module mutable / Rune bindings              | `35` / `49`                                                                            | `[M]`       | `46` entries in dossier `moduleState`                                          |
| Async functions / `await` count             | `7` / `6`                                                                              | `[M]`       | `pasteEffect` (L1910) and `pasteTrigger` (L1973) are `async` with `0` `await`s |
| Svelte blocks (`#if` / `#each` / `{@html}`) | `111` / `7` / `1`                                                                      | `[M]`       | `{@html formatEffectDisplay(effect)}` at L3065                                 |
| Duplicate 8-line windows                    | `79`                                                                                   | `[M]`       | Dossier `internalDuplicates8Line` (drag handlers + repeated form input markup) |
| Side-effect indicators                      | `6` timers, `27` DOM/storage, `1` console, `3` try/catch, `1` unsafeHtml, `0` fetch/fs | `[M]`       | Dossier `sideEffectIndicators`                                                 |

### 2. Responsibilities & Code Locations

| Responsibility                                               | Line Range(s)                                | Key Symbols / Elements                                                                                                                                                                                                                                                                                             | Approx. Lines | Tag   |
| ------------------------------------------------------------ | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- | ----- |
| Component contract, palette categories & allowlist filtering | L49–168, L693–718, L821–827                  | `Props`, `effectCategories` (`98` effect types across 12 categories), `getFilteredTriggers`, `getAvailableCategories`, `checkSupported`                                                                                                                                                                            | ~155          | `[M]` |
| Row identity, selection state & popup-context reset          | L170–204, L632–641, L725–741, L795–819       | `rowId`, `selectedEffects`, `selectedEffectIndex`, `canDeleteEffect`, `canMoveRows`, `selectedTriggerIndices`, `selectionContext`, `selectTriggerRange`, `handleTriggerClick`                                                                                                                                      | ~90           | `[M]` |
| Draft-fenced effect edit/create/delete lifecycle             | L210–257, L296–457, L3275–3292, L4320–4331   | `EffectEditTarget`, `effectDraft` (`useEditorDraft`), `effectOwner`, `leaveEffectForm`, `captureEffectTarget`, `startEffectEdit`, `resolveEffectTarget`, `effectInsertIndex`, `saveEffectEdit`, `deleteEditedEffect`                                                                                               | ~240          | `[M]` |
| Block structure, indentation, guide lines & clipboard        | L258–294, L654–691, L1768–1985, L2104–2267   | `opensBlock`, `isIf`, `isStructural`, `isLeftoverClose`, `affectedBlockEnd`, `countEffects`, `guideBlocks`, `guideLines`, `deleteEffect`, `confirmEffectRemoval`, `askDeleteEffect`, `copyEffect`, `getInsertIndent`, `pasteEffect`, `copyTrigger`, `pasteTrigger`, `getBlockRange`, `canMoveEffect`, `moveEffect` | ~470          | `[M]` |
| Mode restore timers, scroll capture & drag auto-scroll       | L459–630, L2061–2102, L2269–2310, L2470–2507 | `listScroll`, `leaveEffectList`, `followMenuMode`, `scrollManager`, `handleTriggerAutoScroll`/`DragOver`/`Drop`, `handleEffectAutoScroll`/`DragOver`/`Drop`, `onMount`/`onDestroy`                                                                                                                                 | ~285          | `[M]` |
| Trigger CRUD, rename target cascade & JSON import/export     | L743–793, L1987–2059, L2808–2938             | `importTriggers`, `deleteTrigger`, `moveTrigger`, `moveMultipleTriggers`, inline JSON export blob download, `v2RunTrigger.target` rename cascade                                                                                                                                                                   | ~245          | `[M]` |
| Keyboard shortcuts & context menu positioning                | L2313–2468, L2550–2652                       | `isEditableTarget`, `closeOnEscape`, `handleKeydown`, `handleContextMenu`, `formatEffectDisplay`, `updateGuideLines`, context menu portal                                                                                                                                                                          | ~260          | `[M]` |
| **Default effect factory data table**                        | L828–1766                                    | `makeDefaultEditType` (`98` `case` branches assigning literal defaults to `editTrigger`)                                                                                                                                                                                                                           | **939**       | `[M]` |
| Trigger & effect list UI (`menuMode === 0`) + drag-drop      | L2667–3172                                   | Trigger list sidebar, drag image DOM creation, effect rows, indent guides, inline drag handlers                                                                                                                                                                                                                    | ~506          | `[M]` |
| Effect category palette UI (`menuMode === 1`)                | L3173–3274                                   | Desktop sidebar & mobile `<SelectInput>`, deprecated toggle                                                                                                                                                                                                                                                        | ~102          | `[M]` |
| **Effect parameter form switch (`menuMode === 2 \|\| 3`)**   | L3275–4331 (branches L3293–4318)             | `90` top-level `{#if editTrigger.type === ...}` branches (`92` named types + `6` falling through to `language.noConfig`)                                                                                                                                                                                           | **1,057**     | `[M]` |

`[J]` Nearly **46%** of the entire file (`939 + 1,026 = 1,965` lines) is two repetitive per-effect tables (`makeDefaultEditType` and the effect form `{#if}` chain), not algorithmic complexity.

### 3. Internal Call Structure & External Dependencies

- **Internal call clusters** (`[M]`, dossier `internalCallGraphTopLevel` + source read):
  - _Edit target & save cluster_: `captureEffectTarget` → `effectOwner`, `affectedBlockEnd`; `resolveEffectTarget` → `effectOwner`, `affectedBlockEnd`, `checkSupported`; `saveEffectEdit` → `selectEffect`, `opensBlock`, `isIf`, `countEffects`, `resolveEffectTarget`, `effectInsertIndex`, `updateGuideLines`; `deleteEditedEffect` → `selectEffect`, `resolveEffectTarget`, `deleteEffect`, `confirmEffectRemoval`.
  - _Block/clipboard/move cluster_: `copyEffect` → `getBlockRange`; `pasteEffect` → `selectEffect`, `effectInsertIndex`, `getInsertIndent`, `updateGuideLines`; `canMoveEffect` → `getInsertIndent`, `getBlockRange`; `moveEffect` → `getInsertIndent`, `getBlockRange`, `canMoveEffect`, `updateGuideLines`; `deleteEffect` → `selectEffect`, `opensBlock`, `isIf`, `updateGuideLines`.
  - _Input/trigger cluster_: `handleKeydown` → `selectEffect`, `isStructural`, `askDeleteEffect`, `copyEffect`, `pasteEffect`, `copyTrigger`, `pasteTrigger`, `isEditableTarget`; `handleContextMenu` → `selectEffect`, `isTriggerSelected`, `selectOnlyTrigger`; `moveTrigger` → `isMultipleSelected`, `isTriggerSelected`, `moveMultipleTriggers` → `rowId`.
- **External fan-out (`19` internal modules, all value imports, `0` type-only edges)** (`[M]`):
  - Shared contract: `shared/triggers.ts` (`displayAllowList`, `requestAllowList`, `isRunTriggerTarget`, types — imported without `import type` keyword).
  - Sibling display helper: `src/lib/SideBars/Scripts/triggerEffectDisplay.ts` (`effectDisplayIndent`, `effectDisplayText`, `formatEffectDisplay`, `hasEffectType`).
  - Core client helpers: `src/ts/storage/records.svelte.ts` (`recordValueIdentity`), `src/ts/storage/settingsViews.svelte.ts`, `src/ts/gui/editorDrafts.svelte.ts` (`draftSnapshot`, `sameDraft`, `useEditorDraft`), `src/ts/gui/backdropDismiss.ts`, `src/ts/gui/dialogLayers.ts` (`topEscapeOwner`), `src/ts/dragTypes.ts`, `src/ts/ime.ts`, `src/ts/alert.ts`, `src/lang/index.ts`.
  - GUI components: `Help.svelte`, `Button.svelte`, `CheckInput.svelte`, `OptionInput.svelte`, `Portal.svelte`, `SelectInput.svelte`, `TextInput.svelte`, `TextAreaInput.svelte`.
  - External packages: `@lucide/svelte`, `svelte`.
- **Fan-in**: `1` prod caller — `src/lib/SideBars/Scripts/TriggerList.svelte` (dynamic import via `lazyComponent`) (`[M]`). `1` direct test file (`TriggerV2List.test.ts`).
- **SCC / Circular dependency status**: Acyclic (`inValueStaticSCC: []`, `inValueAllSCC: []`, `inAnyEdgeSCC: []`) (`[M]`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Component contract & ownership** (`[M]`): Mutates the bound `value = $bindable([])` array in place (`push`, `splice`, field writes at L398, L784, L1775, L1942, L1979, L1999, L2813, L2902, L2915) and re-assigns it on trigger reorder (`moveTrigger` L2029, `moveMultipleTriggers` L2056) and empty initialization (`$effect` L540–550).
- **Reactive state & effects** (`[M]`): `35` mutable bindings, `49` runes across 8 `$effect`/`$effect.pre` blocks:
  - L540–550: ensures header element at index `0` when `!effectEditTarget`.
  - L552–563: clamps `selectedIndex`/`selectedTriggerIndex` into `value.length`.
  - L610–617: `menuMode` transition watcher calling `untrack(followMenuMode)` with `restoreTimer` cleanup.
  - L619–630: syncs `selectedTriggerIndex` and clears effect selection when `selectedIndex` changes in mode `0`.
  - L634–641 (`$effect.pre`): clears trigger and effect selection when `popupEditorContext` changes.
  - L643–652: resets `menu0Container.scrollTop = 0` when `selectedTriggerIndex` changes outside restore window.
  - L674–691: measures DOM bounding rects into `$state.raw` `guideLines` on `guideLineKey`/`guideBlocks` changes.
  - L713–718: resets `selectedCategory` if current category becomes unsupported.
- **Timers & global listeners** (`[M]`): `restoreTimer` (`setTimeout` 10/15/25 ms at L576–594), `scrollManager.autoScrollInterval` (`window.setInterval(..., 16)` at L499), drag-image cleanup `setTimeout(() => document.body.removeChild(dragElement), 0)` (L2740–2742, L3097–3099 — lacks `.isConnected`/`contains` guard). `onMount` registers `window` `resize`/`keydown`, `document` capture `click`/`contextmenu`; `onDestroy` cleans up `keydown`, `resize`, `scrollManager` (note `checkMobileScreen` and `document` listeners are cleaned by `onMount`'s return callback).
- **Security (`S1`, `S2`)** (`[M]`):
  - `S1`: `{@html formatEffectDisplay(effect)}` at L3065 passes through `src/lib/SideBars/Scripts/triggerEffectDisplay.ts:24-86`, which HTML-escapes stored values and unknown type names and coerces `indent` to finite numbers while preserving trusted `language.triggerDesc` markup.
  - `S2`: `lowLevelAble` gates the `"Low Level"` category in `checkSupported` (L826) and requires `alertConfirm(language.triggerImportLowLevelWarning)` before importing non-empty JSON into a low-level owner (L779–782).
- **UI invariants (`U1`, `U2`)** (`[M]`): Minor drift — literal `"Unnamed Trigger"` (L1994, L2735, L2795), `"selected"` / `"triggers selected"` (L2563, L2733), `"Close"` (L2872), `"Save"` (L4323), `"Delete"` (L4327), `"(Deprecated)"` (L3205, L3258); raw Tailwind colors `text-purple-500` (L3037), `bg-blue-500` (L2703/L2782/L2984/L3132), `bg-gray-600` (L2959/L2972).
- **Global settings mutation**: Directly binds `settings.ui.showDeprecatedTriggerV2` (L3225, L3267).

### 5. Async Processing, Execution Order & Data Consistency

- **Identity & baseline fencing** (`[M]`): `captureEffectTarget` (L296–316) snapshots `effectOwner()`, `recordValueIdentity(trigger)`, `recordValueIdentity(effect)`, and the full affected block via `draftSnapshot` before detaching into the form. `resolveEffectTarget` (L338–357) re-checks `!destroyed`, owner equality, trigger/effect identity, block end validity, `sameDraft(block, target.base)`, and `checkSupported(editTrigger.type, trigger)`. `useEditorDraft` preserves unsaved drafts if stale.
- **Await fences** (`[M]`):
  - `saveEffectEdit(elseConfirmed)` (L364–431): awaits `alertConfirm(language.triggerElseRemoveConfirm(lost))`, checks `effectEditTarget !== target`, and recursively re-runs all checks (`saveEffectEdit(true)`) before a single `trigger.effect.splice(...)` mutation.
  - `deleteEditedEffect` (L433–457): awaits `confirmEffectRemoval`, re-checks `effectEditTarget === target`, and re-resolves target before deleting.
  - `askDeleteEffect` (L1817–1828): captures `rowId` of trigger and `selectedEffectId`, awaits confirm, re-finds trigger index.
  - `deleteTrigger` (L1987–2004): captures `selectedTriggerIds` reference (`picked`) and re-checks `!destroyed && selectedTriggerIds === picked && canDelete()` (preserving header index `0`).
  - `importTriggers` (L743–793): captures `popupEditorContext` and `recordValueIdentity(value)`, checks `isGone()` after `file.text()` and after `alertConfirm`. Note: validates `hasEffectType(effect)` and finite `indent`, and does not guard against corrupt block nesting on import.
- **Timing fragility** (`[M]`/`[J]`): `followMenuMode` (L565–607) uses nested `15ms` + `10ms` / `25ms` `setTimeout`s to re-apply `selectedIndex` and release `isRestoringMode` when returning to `menuMode === 0`, instead of awaiting `tick()` or a deterministic state transition.
- **Spurious `async`** (`[M]`): `pasteEffect` (L1910) and `pasteTrigger` (L1973) are declared `async` with zero `await`s, making `handleKeydown` invoke them fire-and-forget.
- **Rename cascade** (`[M]`): Editing `value[selectedIndex].comment` (L2899–2918) mutates every `v2RunTrigger.target` matching `prev` across all triggers (`i = 1..n-1`) when both `prev` and `comment` pass `isRunTriggerTarget`.
- **Duplicate `globalThis` safe clone reliance**: Uses `safeStructuredClone` (L1844, L1854, L1938, L1946, L1963, L1968, L1979) without local import (ambient global).

### 6. Git Change Frequency, Churn & Co-Changed Files

- `30d`: `17` commits, `+707 / -737` (net `-30`, churn `1,444`) `[M]`.
- `90d`: `23` commits, `+737 / -795` (net `-58`, churn `1,532`) `[M]`.
- `100c`: `0` commits `[M]`. Last commit: `8715de47e` (`2026-12-25T09:46:50+09:00`) `[M]`.
- Distinct co-changed files in `90d`: `75` `[M]`.
- Top co-changes (`90d`, `[M]`): `TriggerV2List.test.ts` (`16`), `docs/structure/scripts-triggers.md` (`11`), `src/lang/en.ts` (`4`), `src/lang/ko.ts` (`3`), `TriggerList.svelte` (`3`), `ui-theming.md` (`2`), `MemoPanel.svelte`/`.test.ts` (`2`), `TriggerList.test.ts` (`2`), `triggerEffectDisplay.ts`/`.test.ts` (`2`), `shared/triggers.ts` (`2`).
- `[J]` Co-changes show moderate, targeted maintenance centered on correctness fixes (block safety, identity tracking, draft fencing) rather than rapid feature churn. Conflict risk with `DefaultChatScreen`/`Chat`/`CharConfig` is low outside shared `src/lang/en.ts`/`ko.ts` keys.

### 7. Duplication, Dead Code & Over-Abstraction

- **Verified internal duplicates (`79` repeated 8-line windows)** (`[M]`):
  1. _Drag `ondragleave` bounding-box check (4×)_: L2673–2689 (trigger container), L2765–2781 (trigger item), L2948–2964 (effect container), L3013–3029 (effect item) — matches dossier sample `[2675, 2767, 2950, 3015]`.
  2. _Drag-ghost DOM creation + `setTimeout` removal (2×)_: L2730–2743 (trigger drag) and L3089–3100 (effect drag) — matches dossier `[2737, 3091]`.
  3. _Repeated form input blocks_: `value`/`var` `<SelectInput>` + `<TextInput>`/`<TextAreaInput>` and `outputVar` blocks repeated across 90 branches (matches dossier samples `[3503, 3540, 3757, 4034]`, `[4169, 4184, 4203, 4216]`, `[3601, 3627, 3636]`, `[4234, 4243, 4252]`, `[3425, 3657]`, `[3480, 3651]`, `[3549, 4106]`).
  4. _Duplicate block-opener checks_: `opensBlock` (L258) includes `"v2Else"`, while `copyEffect` (L1837–1840), `getInsertIndent` (L1885–1888), `pasteEffect` (L1929–1932), `getBlockRange` (L2115–2118), `canMoveEffect` (L2167–2170, L2190), and `moveEffect` (L2227–2230) each re-inline the 4-type check excluding `v2Else` (missing a shared `isBlockOpener(type)` helper).
  5. _Parallel block-end scanners_: `affectedBlockEnd` (L277–290, recursive, returns `null` when malformed) vs `getBlockRange` (L2104–2151, imperative double `while` loop, returns `{ start, end: start }` when malformed); `saveEffectEdit` (L380–383) and `startEffectEdit` (L324–327) also inline the `v2EndIndent` scan.
  6. _Desktop/mobile duplicate deprecated toggle_: L3223–3229 and L3265–3271 (matches dossier `[3220, 3265]`).
- **Dead / commented-out / minor defects** (`[M]`):
  - Commented-out placeholder toolbar `TBD` block at L2935–2942.
  - `unreferencedPrivateTopLevel: []` in dossier — verified no dead top-level functions.
  - `v2SetVar`–`v2DeclareLocalVar` palette parity verified cleanly: all `98` `effectCategories` entries have matching `case`s in `makeDefaultEditType`; `92` have form branches (2 pairs merged: `v2If`/`v2IfAdvanced` and `v2GetLorebookCount`/`v2GetLorebookCountNew` -> `90` top-level branches) and `6` no-config effects (`v2Loop`, `v2BreakLoop`, `v2StopTrigger`, `v2SendAIprompt`, `v2UpdateGUI`, `v2StopPromptSending`) fall through to `language.noConfig`.
  - `pasteEffect` (L1910) and `pasteTrigger` (L1973) carry unnecessary `async`.

### 8. Test Coverage & Regression Risks

- **Direct tests** (`[M]`): `src/lib/SideBars/Scripts/TriggerV2List.test.ts` — `1,491L` (dossier; `1,492` split lines), `46` cases.
- **Indirect / sibling tests (verified via `rg`)** (`[M]`):
  - `src/lib/SideBars/Scripts/TriggerList.test.ts` — `143L`, `~3` cases (mode switching / lazy load).
  - `src/lib/SideBars/Scripts/triggerEffectDisplay.test.ts` — `140L`, `~8` cases (`formatEffectDisplay` escaping, indent coercion, drag preview text).
  - `src/lang/triggerDescPlaceholders.test.ts` — `37L`, `~1` case.
  - `e2e/terminalNotice.spec.ts:348` mentions `TriggerV2List` in a comment only (does not exercise nested v2 editing).
  - Total related suite: `~1,812L`, `~58` cases.
- **Runtime line/branch coverage**: Not measured (no coverage run in scope).
- **Notable untested / under-tested risky paths** (`[M]`/`[J]`):
  - Explicitly listed in `docs/structure/scripts-triggers.md` (`Tests`): **v2 drag-and-drop between nested blocks** (`getBlockRange`, `canMoveEffect`, `moveEffect`, `getInsertIndent`, drag handlers).
  - Round-trip schema fidelity of all `98` `makeDefaultEditType` entries × `90` form branches (e.g., field types, `valueType`/`varType` toggles, `v2IfAdvanced` `≡` coercion).
  - `handleKeydown` Alt+Arrow swaps, repeat suppression, `isEditableTarget` guards.
  - `v2RunTrigger.target` rename cascade (L2902–2918) and `scrollManager` auto-scroll interval cleanup.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost**: `~55,144` est. tokens `[E]` (`4,334L`), exceeding typical targeted single-read windows (especially when tracing a single effect across `effectCategories`, `makeDefaultEditType`, and the form markup ~2,500 lines apart!). Any agent adding or auditing one effect field must jump between L55–168, L828–1766, and L3293–4318.
- **Guide accuracy (`docs/structure/scripts-triggers.md`)** (`[M]`/`[J]`):
  - Checked sections: `Scope`, `Files`, `State`, `Invariants` (`Trigger selection and access`, `Editor identity and block structure`), `Tests`, `Known Hazards`.
  - Accurate: `Files` correctly identifies `effectCategories`, `checkSupported`, `makeDefaultEditType`, `deleteEffect`, `copyEffect`, `getInsertIndent`, `getBlockRange`, and `triggerEffectDisplay.ts`; `Invariants` matches `effectOwner`, `captureEffectTarget`, `resolveEffectTarget`, `saveEffectEdit`, `isLeftoverClose`, `isRunTriggerTarget`, `formatEffectDisplay` `{@html}` escaping, and `pasteEffect` structural guards line-for-line; `Tests` honestly flags nested-block DnD as untested.
  - Gaps: `Files` omits `captureEffectTarget`/`resolveEffectTarget`/`useEditorDraft`, `guideBlocks`/`guideLines`, and `importTriggers` (covered later in `Invariants`); no pointer clarifies that `makeDefaultEditType` + the form switch represent 1,965L of flat per-effect boilerplate.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction`. Nearly half the file is declarative per-effect metadata disguised as imperative `switch` + `{#if}` boilerplate, and the pure block-tree/indent algorithms sit intertwined with timers, DOM drag handlers, and reactive modal state. Extracting those cohesive units cuts navigation cost dramatically and makes effect schemas and block operations independently testable without changing runtime behavior.
- **Extractable Units**:
  1. `src/lib/SideBars/Scripts/triggerV2Schemas.ts` — Move `effectCategories` (L55–168), `createDefaultEffect(type)` / `EFFECT_DEFAULTS` (`makeDefaultEditType`, L828–1766), and a declarative `EFFECT_FORM_FIELDS: Record<string, FieldSpec[]>` descriptor table replacing the `90` repeating `{#if}` branches (plus `isBlockOpener`, `opensBlock`, `isIf`, `isStructural`).
  2. `src/lib/SideBars/Scripts/triggerV2Blocks.ts` — Pure block-structure helpers parameterized by `effects: triggerEffect[]`: `isLeftoverClose` (L264–274), `affectedBlockEnd` (L277–290), `countEffects` (L293–294), `effectInsertIndex` (L360–362), `getBlockRange` (L2104–2151, unified with `affectedBlockEnd` via strict vs clamping wrapper), `getInsertIndent` (L1858–1908), `canMoveEffect` (L2153–2219), `applyMoveEffect` (logic from L2221–2267), `applyDeleteEffect` (logic from L1768–1807), and `computeGuideBlocks` (L655–669).
  3. `src/lib/SideBars/Scripts/TriggerV2EffectForm.svelte` — Schema-driven form UI replacing L3275–4331 (`menuMode === 2 || 3`) using small inline field primitives (`typedValue`, `text`, `outputVar`, `select`, `check`, `Help`) plus the bespoke `v2If`/`v2IfAdvanced` (`≡` coercion, `addElse`) and `v2RunTrigger` target select.
  4. `src/lib/SideBars/Scripts/triggerV2Drag.ts` (optional, phase 4) — Shared `isPointerOutsideRect(e)` helper, drag-image helper (with `dragElement.isConnected` guard before removal), and `createAutoScroller()` wrapping `scrollManager` (L484–527) to eliminate the 4× `ondragleave` and 2× drag-ghost duplicates.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `useEditorDraft`, `effectEditTarget`, `captureEffectTarget`, `resolveEffectTarget`, `saveEffectEdit`, `deleteEditedEffect`, `importTriggers`, and `deleteTrigger` ownership inside `TriggerV2List.svelte` so owner/identity/`popupEditorContext` fencing and single-splice live mutations stay co-located with `$bindable value` and `destroyed`.
  - Keep `formatEffectDisplay`'s escaping in `triggerEffectDisplay.ts` (`S1`) and `lowLevelAble` checks (`S2`) unchanged.
- **Proposed File & Directory Structure** (matching `src/lib/SideBars/Scripts/` conventions):
  ```text
  src/lib/SideBars/Scripts/
  ├── TriggerList.svelte                 (unchanged lazy host)
  ├── TriggerV2List.svelte               (~1,000–1,200L editor coordinator, list/palette/menu UI)
  ├── TriggerV2EffectForm.svelte         (~220L schema-driven effect editor)
  ├── triggerV2Schemas.ts                (~650L categories, defaults, field specs, type guards)
  ├── triggerV2Blocks.ts                 (~220L pure block/indent/move/delete/guide logic)
  ├── triggerV2Drag.ts                   (~80L optional drag-leave/ghost/auto-scroll helper)
  ├── triggerEffectDisplay.ts            (unchanged)
  ├── triggerV2Blocks.test.ts            (new focused pure unit tests for nested blocks & DnD)
  ├── triggerV2Schemas.test.ts           (new parity test: categories == defaults == forms)
  └── TriggerV2List.test.ts              (existing 46 cases preserved)
  ```
- **Dependencies Before vs After**:
  - Before: `TriggerList.svelte` → `TriggerV2List.svelte` (all 5 concerns + 19 fan-out imports).
  - After: `TriggerList.svelte` → `TriggerV2List.svelte` → `{TriggerV2EffectForm.svelte, triggerV2Schemas.ts, triggerV2Blocks.ts, triggerV2Drag.ts, triggerEffectDisplay.ts}` → `shared/triggers.ts` (strict DAG).
- **Circular Dependency Prevention Strategy**: `triggerV2Schemas.ts` and `triggerV2Blocks.ts` import only `import type` / allowlists from `../../../../shared/triggers.ts` (zero imports back into `.svelte` or store files). `TriggerV2EffectForm.svelte` receives `editTrigger` (bound or callback-updated), `addElse`, `triggers` (for `v2RunTrigger`), `missingRunTarget`, `missingIndex`, `onSave`, `onDelete`, `onBack`.
- **Preserving Existing Public APIs**: Zero breaking changes — `TriggerV2List.svelte` preserves its exact 3 props (`value = $bindable([])`, `lowLevelAble`, `popupEditorContext`) and `TriggerList.svelte` needs no edits. Serialized `triggerEffectV2` JSON shapes stay bit-for-bit identical.
- **Phased Extraction Sequence**:
  1. Add characterization tests: `triggerV2Schemas` parity (all 98 effects instantiate cleanly) and nested-block `canMoveEffect`/`moveEffect`/`getInsertIndent`/`deleteEffect` cases.
  2. Extract `triggerV2Blocks.ts` (pure functions, keep identical `affectedBlockEnd` vs `getBlockRange` semantics initially).
  3. Extract `triggerV2Schemas.ts` (`effectCategories` + `createDefaultEffect` replacing `makeDefaultEditType`; remove spurious `async` from `pasteEffect`/`pasteTrigger`).
  4. Introduce `EFFECT_FORM_FIELDS` + `TriggerV2EffectForm.svelte`, verifying field labels, `Help` keys, and `v2If`/`v2RunTrigger` edge cases (and optionally replace `restoreTimer` 10/15/25 ms cascade later in a separate behavior PR).
  5. Optional: extract `triggerV2Drag.ts` to remove the 4× `ondragleave` and 2× drag-ghost clones (and guard `removeChild`).
- **Tests to Reinforce Beforehand**:
  - Nested `v2If`/`v2Else`/`v2Loop`/`v2LoopNTimes` drag-move matrix (`canMoveEffect`, `moveEffect`, `getInsertIndent`) — currently flagged untested in `scripts-triggers.md`.
  - Parity test covering all `98` effect types: default object keys match form field bindings and `triggerDesc` placeholders.
  - `v2RunTrigger` rename cascade across triggers and `isRunTriggerTarget` edge cases.
  - `scrollManager` unmount cleanup and drag-image removal guard.
- **Phase-by-Phase Verification Methods**: Per `STRUCTURE.md` V1: `pnpm check:changed`, `pnpm --silent test:agent src/lib/SideBars/Scripts src/lang/triggerDescPlaceholders.test.ts`, `pnpm --silent test:agent --changed`, `pnpm check:tests` (after adding new test files), and `pnpm check:docs` after updating `docs/structure/scripts-triggers.md` (`Files`/`Tests`).
- **Anticipated Side Effects & Rollback Procedures**: Schema-driven form migration risks subtle ordering, CSS class (`block text-textcolor` vs plain `<span>`), or `Help` key mismatches; verify against snapshot/DOM assertions in `TriggerV2List.test.ts`. Each phase is an independent PR cleanly revertible with `git revert` without data migration.
- **Tradeoffs / Drawbacks of Separation**: Introduces 3–4 new sibling files and a level of indirection between a field spec and rendered DOM; bespoke effect branches (`v2If`/`v2IfAdvanced`, `v2RunTrigger`, `v2SetVar`, `v2RunLLM`) still need explicit overrides so the schema doesn't become over-abstracted.
- **Expected Agent Efficiency Gains** (`[E]`): Cuts `TriggerV2List.svelte` from `~55k` est. tokens to `~15–18k` est. tokens (`~65–70%` smaller coordinator); editing block logic touches only `~2.5k` tokens (`triggerV2Blocks.ts`), and adding/fixing one effect field touches only `triggerV2Schemas.ts` (~8–10k tokens).

### 11. Scoring Breakdown

| Dimension | Category                     | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                                              |
| --------- | ---------------------------- | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity | Responsibility entanglement  | 25      | **17** | High       | `[J]` 5 distinct concerns (trigger list/IO, block tree/clipboard, draft-fenced edit flow, 939L defaults table, 1,057L form switch); band 15–19.                                       |
| Necessity | Change frequency & growth    | 20      | **8**  | High       | `[M]` `30d=17`, `90d=23`, `100c=0`, `net30d=-30`, `net90d=-58`; Active 30d band 8–11, low end due to low 90d/100c and negative net.                                                   |
| Necessity | Function complexity          | 15      | **10** | High       | `[M]` `maxCyc=99` (`makeDefaultEditType`, though flat `cog=1`), `handleKeydown` `cog=79`/`cyc=42`, `canMoveEffect` `cyc=38`/`cog=48`/`nest=6`, `fnOver100=1`. Bottom of High (10–12). |
| Necessity | Dependencies & coupling      | 15      | **6**  | High       | `[M]` `fanOut=19` (16–30), `fanInProd=1`, `cochangeDistinct90d=75` (`>=40`), acyclic. Low end of 6–9.                                                                                 |
| Necessity | Agent navigation cost        | 15      | **12** | High       | `[E]` `~55,144` est. tokens (40k–60k Very high band 10–12), 4,334L, 79 duplicate 8-line windows, effect defs split across 3 distant sections.                                         |
| Necessity | File size                    | 10      | **7**  | High       | `[M]` `4,334` lines (`4,000–4,999: 7`).                                                                                                                                               |
| **Total** | **Necessity**                | **100** | **60** | **High**   | `17+8+10+6+12+7 = 60`.                                                                                                                                                                |
| Risk      | Data consistency & loss risk | 25      | **16** | High       | `[J]` Mutates persisted `triggerscript[]` & block pairings (`v2If`/`v2Else`/`v2EndIndent`) + rename cascade, fenced by identity/baseline checks. Band 15–19.                          |
| Risk      | Shared state & side effects  | 20      | **14** | High       | `[M]` `35` mutable / `49` rune bindings, `6` timers, `27` DOM ops, `{@html}` (escaped), `lowLevelAble` `S2` boundary. Band 12–15.                                                     |
| Risk      | Lack of tests                | 20      | **12** | High       | `[M]` 46 direct cases (`1,491L`) + 3 small sibling tests, but nested-block DnD explicitly untested and 98-effect form/defaults matrix largely unverified. Band 12–15.                 |
| Risk      | Async & order dependencies   | 15      | **6**  | High       | `[M]` `7` async (`2` spurious), `6` awaits, confirm/recheck flows, `10/15/25ms` `restoreTimer` dance, `16ms` auto-scroll interval. Band 6–9.                                          |
| Risk      | Impact on external APIs      | 10      | **3**  | High       | `[M]` `fanInProd=1`, `0` exports; writes shared `triggerscript` JSON format owned by `shared/triggers.ts`. Band 3–4.                                                                  |
| Risk      | Circular dependency risk     | 10      | **1**  | High       | `[M]` Acyclic (`inAnyEdgeSCC=[]`).                                                                                                                                                    |
| **Total** | **Risk**                     | **100** | **52** | **High**   | `16+14+12+6+3+1 = 52`. Priority **P2** (`Necessity 50–64` & `Lack-of-tests >= 12`).                                                                                                   |
