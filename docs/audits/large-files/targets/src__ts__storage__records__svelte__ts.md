## `src/ts/storage/records.svelte.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P3`
- **Necessity**: **52 / 100** | **Risk**: **52 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                               |           Value |  Tag  | Source / Notes                                                                                                                                                                                      |
| ------------------------------------ | --------------: | :---: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Total lines                          |           3,430 | `[M]` | dossier `metrics.totalLines`                                                                                                                                                                        |
| Code / Comment / Blank               | 3,339 / 81 / 10 | `[M]` | dossier `metrics`                                                                                                                                                                                   |
| Bytes                                |         146,091 | `[M]` | dossier `metrics.bytes`                                                                                                                                                                             |
| Est. tokens (`bytes / 4`)            |          36,523 | `[E]` | dossier `metrics.estTokensChars4`                                                                                                                                                                   |
| Named functions / All callables      |       166 / 239 | `[M]` | dossier `metrics`                                                                                                                                                                                   |
| Function lines (avg / p90 / max)     | 17.1 / 38 / 256 | `[M]` | max: `createNode` (`L2709-2964`, factory over Proxy traps)                                                                                                                                          |
| Functions >50 / >100 / >200 lines    |       9 / 1 / 1 | `[M]` | only `createNode` exceeds 100L; 0 leaf fns >100L                                                                                                                                                    |
| Max cyclomatic (outer / incl.)       |         41 / 69 | `[M]` | outer: `writeThrough` (`L2535-2628`); `createNode` outer 3, incl. 69 (TS AST)                                                                                                                       |
| Avg / Sum cyclomatic                 |      4.83 / 801 | `[M]` | dossier `metrics`                                                                                                                                                                                   |
| Max cognitive                        |              47 | `[M]` | `itemInertCopy` (`L2003-2062`); `createNode` incl. 105 (TS AST)                                                                                                                                     |
| Max nesting                          |               5 | `[M]` | `itemInertCopy` (`L2003-2062`); `createNode` incl. 6 (TS AST)                                                                                                                                       |
| Imports (value / type)               |       7 (7 / 0) | `[M]` | 5 internal modules + `svelte`, `uuid`                                                                                                                                                               |
| Exports (value / type)               |     48 (45 / 3) | `[M]` | dossier `metrics` (47 `topDecls` + `export { CredentialRefusedError }` at `L958`)                                                                                                                   |
| Fan-in (prod / direct tests)         |        35 / 103 | `[M]` | all 35 prod edges are value imports; 75,036 test lines / 2,093 cases                                                                                                                                |
| Module state entries (`moduleState`) |              34 | `[M]` | 4 top-level `$state` + 12 plain `let` + 13 mutable containers + 5 immutable lookup sets/maps (`metrics`: 15 `moduleMutableBindings`, 5 `svelteRunesTotal` incl. ephemeral probe `holder` at `L151`) |
| Async functions / `await` count      |           0 / 0 | `[M]` | synchronous module; uses `queueMicrotask` and `tick().then(...)`                                                                                                                                    |
| Duplicate 8-line windows             |              18 | `[M]` | 3 sample pairs verified in source (see Section 7)                                                                                                                                                   |

### 2. Responsibilities & Code Locations

| Responsibility                                                                  | Line Range(s) | Key Symbols                                                                                                                                                                                                                                                                                    | Approx. Lines |  Tag  |
| ------------------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------: | :---: |
| Kind registries, character chat facade hook & Svelte `STATE` symbol probe       | `L77-187`     | `RECORD_KINDS`, `CHARACTERS`, `setCharacterChatView`, `stripChatFields`, `isRecordKind`, `STATE`, `isRecordWrapper`, `recordValueIdentity`                                                                                                                                                     |          ~111 | `[M]` |
| Reactive store, `RecordMeta`, epoch/stamp/revision counters & plain-field memos | `L193-489`    | `records`, `metas`, `pluginStorageRevision`, `moduleMembershipRevision`, `moduleAssetsRevision`, `moduleFieldPlain`, `characterFieldPlain`, `characterFieldStamp`, `itemFieldStamp`, `wrapperFieldStamp`                                                                                       |          ~297 | `[M]` |
| Write-listener dispatch & batching                                              | `L492-598`    | `setRecordWriteListener`, `setCharacterWriteListener`, `setCharacterMembershipHook`, `queueNodeWrite`, `batchRecordWrites`                                                                                                                                                                     |          ~107 | `[M]` |
| Raw installation, server patches & local replacement APIs                       | `L601-860`    | `hasRecord`, `recordData`, `applyRaw`, `patchRawItems`, `installRaw`, `patchRawPluginStorage`, `initializeRecords`, `resetRecords`, `replaceRecord`, `writeRecordField`                                                                                                                        |          ~260 | `[M]` |
| Write-only credential routing & removed inline-secret refusal                   | `L862-1226`   | `assertNoCredential`, `CredentialRefusedError`, `removedEntrySecrets`, `routeSecret`, `credentialValue`, `credentialWrite`, `credentialDelete`, `prepareEntryCredentials`, `assertCredentialOwners`                                                                                            |          ~365 | `[M]` |
| Proxy node types, displacement tracking, resolution & `unwrap`                  | `L1228-1569`  | `DetachedWrapperError`, `DuplicateIdError`, `TrackedNode`, `MUTATORS`, `displace`, `adopt`, `resolve`, `assignedTarget`, `detachedCopy`, `containsRecordState`, `unwrap`, `unwrapPlain`, `unwrapInto`, `adoptPluginStorageValue`                                                               |          ~342 | `[M]` |
| Frozen immutable asset-list verification & provenance                           | `L1571-1865`  | `frozenLists`, `frozenTuples`, `frozenRecordLists`, `frozenRecords`, `CHARACTER_ASSET_FIELDS`, `denseDataElements`, `recordDataValues`, `isAssetEntry`, `freezeAssetList`, `frozenAssetOf`, `isFrozenAssetList`, `freshAssetList`, `adoptCharacterAssetField`, `refuseFrozen`, `freezeAdopted` |          ~295 | `[M]` |
| Module/preset/character inert-copy adoption & cache-taint rules                 | `L1867-2162`  | `itemPlace`, `unwrapNodeValue`, `adoptItemValue`, `adoptItemCopy`, `itemInertCopy`, `NOT_INERT`, `adoptCharacterValue`, `inertCopy`                                                                                                                                                            |          ~296 | `[M]` |
| Root pruning, original-target trim, `BY_ID_FIELDS` & child wrapper registry     | `L2164-2460`  | `pruneIndexTail`, `refreshRoot`, `pendingTrims`, `trimRootList`, `trimOriginal`, `unpinBelow`, `afterShrink`, `BY_ID_FIELDS`, `byIdField`, `assertUniqueIds`, `childWrapper`, `secretContainer`, `assignsInheritedName`                                                                        |          ~297 | `[M]` |
| Proxy trap engine, mutator planner & bulk list helpers                          | `L2462-3080`  | `install`, `standsFor`, `writeThrough`, `planMutator`, `createNode`, `trackedRecord`, `moveRecordListItem`, `replaceRecordList`                                                                                                                                                                |          ~619 | `[M]` |
| Character list store primitives & raw character patches                         | `L3081-3430`  | `characterData`, `lastCharacterIndex`, `characterIndex`, `trackedCharacters`, `storedCharacter`, `forgetCharacterNodes`, `changeMembership`, `insertCharacterRecords`, `replaceCharacterRecordAt`, `removeCharacterRecords`, `applyRawCharacter`, `patchRawCharacter`, `REMOVE_FIELD`          |          ~350 | `[M]` |

`[J]` Although six distinct sub-concerns live here, they share a tight internal contract (`RecordMeta`, `nodeOf`, `STATE`, `resolve`, `assignedTarget`). The cleanest boundaries are credentials (`L862-1226`), frozen asset verification (`L1571-1865`), and the duplicated plain-field / inert-copy helpers.

### 3. Internal Call Structure & External Dependencies

- **Internal call flow** `[M]`: `createNode` (`L2709-2964`) delegates `set` and special `defineProperty` writes to `writeThrough` (`L2535-2628`), array mutators to `planMutator` (`L2637-2707`), reads to `resolve` (`L1344-1407`), `frozenAssetOf` (`L1730-1757`), and `childWrapper` (`L2386-2438`), and notifications to `queueNodeWrite` (`L551-585`). Inside `createNode`, TS AST measured `get` (`L2740-2809`, 70L, own cyc=15 / incl=19), `defineProperty`'s `untrack` callback (`L2864-2911`, 48L, own cyc=20), `getOwnPropertyDescriptor` (`L2919-2948`, 30L, own cyc=15), `deleteProperty`'s `untrack` callback (`L2834-2861`, 28L, own cyc=12), and `set` (`L2810-2832`, 23L, own cyc=2 / incl=5). Character mutations (`L3236-3430`) reuse `storedCharacter`, `unwrapInto`, `adoptCharacterAssetField`, `forgetCharacterNodes`, `unpinBelow`, `trimRootList`, and `changeMembership`.
- **Fan-out (5 internal + 2 external, all value)** `[M]`:
  - `shared/llmSecrets.ts`, `shared/pluginStorage.ts`, `shared/sections.ts`
  - `src/ts/storage/llmSecrets.svelte.ts` (`clearSecret`, `setSecret`)
  - `src/ts/storage/mutationValidation.ts` (`writeEntries`)
  - External: `svelte` (`tick`, `untrack`), `uuid` (`v4`).
- **Fan-in (35 prod callers, all value)** `[M]`: spans storage layer (`characterStore.svelte.ts`, `characterVersions.svelte.ts`, `chatBinding.svelte.ts`, `chatStore.svelte.ts`, `collectionStore.svelte.ts`, `journalRecovery.ts`, `pluginStorageStore.svelte.ts`, `resourceSync.svelte.ts`, `selection.svelte.ts`, `settingsViews.svelte.ts`, `snapshots.svelte.ts`), boot/runtime (`bootstrap.ts`, `assetList.ts`, `parser.svelte.ts`, `plugins.svelte.ts`, `apiV3/v3.svelte.ts`, `process/modules.ts`, `interactionSettingsData.ts`), and 17 Svelte UI components.
- **Cycles** `[M]`: **Completely acyclic** — `inValueStaticSCC: []`, `inValueAllSCC: []`, `inAnyEdgeSCC: []`.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level state audit (`34` dossier entries)** `[M]`:
  - **Reactive `$state` runes (4 top-level + 1 ephemeral probe)**: `records:194`, `modulesRevision:239`, `assetsRevision:240`, `pluginStorageRevisionCounter:241`; `holder:151` is local to the `STATE` IIFE and discarded.
  - **Plain mutable `let` vars (12)**: `characterChatView:109`, `epochCounter:233`, `stampCounter:235`, `moduleRevisionCounter:238`, `writeListener:492`, `characterListener:498`, `membershipHook:499`, `batchDepth:500`, `generation:1283`, `mutatorDepth:1294`, `mutatorWriteback:1298`, `lastCharacterIndex:3096`. Together with the 4 top-level `$state` bindings (dossier classifies 15 `let_var` + 1 `rune_state` `records`), that is **16 scalar/rune bindings** (`metrics.moduleMutableBindings: 15` omits `records` or counts the 15 `let_var` bindings).
  - **Mutable containers (13)**: `valueIdentities:172` (WeakMap), `metas:231` (Map), `modulePlainFields:284` (WeakMap), `characterPlainFields:285` (WeakMap), `batched:502` (Set), `nodeOf:1281` (WeakMap), `rootNodes:1284` (Map), `runningMutators:1296` (Map), `frozenLists:1576` (WeakSet), `frozenTuples:1577` (WeakSet), `frozenRecordLists:1578` (WeakSet), `frozenRecords:1579` (WeakSet), `pendingTrims:2194` (Set). Total truly mutable/reactive module bindings: **29** (16 + 13).
  - **Immutable lookup tables (5, classified `mutable_container` by AST)**: `recordKinds:92`, `CHARACTER_LOCAL_FIELDS:101`, `CHARACTER_CHAT_FIELDS:106`, `MUTATORS:1293`, `CHARACTER_ASSET_FIELDS:1589`.
- **Reactivity & Svelte internal coupling** `[M]`:
  - `STATE` (`L144-160`) observes Svelte's unexported `STATE_SYMBOL` (`prop.description === "$state"`) via a Proxy `has` trap. A Svelte 5 minor/major upgrade renaming the symbol description throws at module import time (`L154-156`).
  - All writes and replacements run inside `untrack(...)` (`L248`, `L295`, `L421`, `L561`, `L632`, `L660`, `L753`, `L802`, `L834`, `L2812`, `L2831`, `L2834`, `L2864`, `L3353`, `L3393`) so effects writing through wrappers do not self-subscribe.
- **Proxy key-order & `__proto__` safety (`$state.snapshot` caveat)** `[M]`:
  - `records.svelte.ts` itself makes **zero calls** to `$state.snapshot` (verified with `rg`). Instead it protects own `__proto__` and inherited-name keys via `writeEntries` (`assignsInheritedName`, `L2455-2457`; `install`, `L2460-2481`; `writeThrough`, `L2612-2614`), `Object.defineProperty` (`detachedCopy` `L1452-1457`, `unwrap` `L1519`, `inertCopy` `L2147`, `itemInertCopy` `L2052`, `storedCharacter` `L3174`, `writeRecordField` `L848`, `credentialWrite` `L1060`, `prepareEntryCredentials` `L1173`), and `{ ...data, chaId }` spread in `applyRawCharacter` (`L3364, 3369`, uses `CreateDataProperty`).
  - `recordDataValues` (`L1615-1627`) explicitly rejects own `__proto__` and `toJSON` keys before `freshAssetList` (`L1806`) calls `Object.keys` / `Object.fromEntries`.
  - **Latent edge note**: `patchRawCharacter` (`L3417`) performs `target[field] = value` directly (relying on server normalizer/caller to forbid `"__proto__"`). Meanwhile, downstream files (`resourceSync.svelte.ts:2230,2255,2506`, `chatStore.svelte.ts:3827,4830,5527,5657`) warn that Svelte's `$state.snapshot` drops own `__proto__` keys — a caveat missing from `docs/structure/persistence.md:182`.
- **Security boundary** `[M]`: Write-only credential routing (`L870-1226`) ensures credentials never enter reactive records and validates all values before mutating records or calling `setSecret`/`clearSecret`.
- **Side effects & ownership** `[M]`: No `fetch`, `fs`, DOM, `localStorage`, or `console` calls; only `queueMicrotask` (`L1314`) and `tick().then(...)` (`L2208`). `resourceSync.svelte.ts` owns `writeListener`/`characterListener` and raw installs; `selection.svelte.ts` owns `membershipHook`; `chatStore.svelte.ts` owns `characterChatView`.
- **Minor reset gap** `[M]`: `resetRecords()` (`L774-794`) clears `metas`, `rootNodes`, `batched`, `runningMutators`, `pendingTrims`, `mutatorWriteback`, and counters, but does **not** reset `lastCharacterIndex` (`L3096`). Benign because `characterIndex` checks `list[lastCharacterIndex]?.chaId === chaId` (`L3109`), though stale state survives resets.

### 5. Async Processing, Execution Order & Data Consistency

- **Purely synchronous API** (`0` `async`/`await`) `[M]`, relying on strict microtask and ordering invariants:
  - **Displacement window** (`displace`, `L1301-1320`): retains overwritten/deleted objects in `meta.displaced` / `meta.displacedById` until `queueMicrotask` clears them, enabling same-task indexed swaps (`assignedTarget`, `L1409-1436`).
  - **Original-array trimming** (`trimRootList`, `L2205-2211`): defers rewriting Svelte's backing original array via `void tick().then(trimPendingLists, trimPendingLists)` so effect teardowns still see the pre-shrink list; uses identical fulfill/reject handlers so `pendingTrims` always clears.
  - **Validate-before-mutate & route-after-store**: `writeThrough`, `planMutator`, `replaceRecord`, `writeRecordField`, and `prepareEntryCredentials` validate credential ownership (`assertCredentialOwners`) and unwrap/resolve wrappers before modifying `$state`, and invoke `route()` only after the store write succeeds (`L818`, `L857`, `L2621`, `L2790`, `L3071`).
  - **Mutator re-entrancy guards**: `mutatorDepth`, `runningMutators`, and `mutatorWriteback` (`L1294-1298`) prevent `unpinBelow` (`L2257`) from clearing targets mid-mutator and allow native array mutators to write back displaced elements by identity (including `pluginStorage`, `L2604-2611`).
  - **Transactional rollback on batch insert**: `insertCharacterRecords` (`L3236-3277`) splices out appended records, bumps epochs, calls `forgetCharacterNodes`, and schedules `trimRootList` if staging or notifications throw (`L3264-3273`).
  - **Documented caveat**: `module.assets` / character asset lists are frozen in place; `Reflect.defineProperty` truncating `length` on non-entry lists skips `afterShrink` (`L2251-2254`). Symbol-keyed `set` trap (`L2811-2828`) bumps `pluginStorageRevision` without queueing a save for `pluginStorage`, and queues writes for `modules`/`presets` — intentional asymmetry worth checking if symbol writes ever need saving.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git stats** `[M]` (dossier `git`, last commit `2026-12-13T05:10:12+09:00` `f2e307874`):
  - **30d**: `5` commits, `+170 / -213` (net `-43`, churn `383`) — **low recent churn, slight contraction**.
  - **90d**: `32` commits, `+3,955 / -523` (net `+3,432`, churn `4,478`) — initial buildout + hardening.
  - **Last 100 repo commits**: `0` commits (net `0`).
  - **Distinct co-changed files (90d)**: `228`.
- **Top co-changed files (90d)** `[M]`: `docs/structure/persistence.md` (18), `src/ts/storage/resourceSync.svelte.ts` (7), `src/ts/storage/characterStore.svelte.ts` (6), `src/ts/storage/tests/records.test.ts` (5), `shared/database.ts` (5), `server/src/data/kinds.ts` (5), `src/ts/parser/parser.svelte.ts` (5), `docs/structure/characters-modules.md` (5), `characterFieldStamps.test.ts` (4), `resourceSyncModuleCache.test.ts` (4), `docs/structure/plugin-sandbox.md` (4), `src/ts/plugins/apiV3/v3.svelte.ts` (4).
- `[J]` Because `30d=5c` and `100c=0c`, this file is currently **stable**, not a hot merge-conflict bottleneck. Changes correlate with schema/sync/cache evolution rather than day-to-day churn.

### 7. Duplication, Dead Code & Over-Abstraction

- **`unreferencedPrivateTopLevel`** `[M]`: `[]` (none).
- **`internalDuplicates8Line`** `[M]`: **18 repeated 8-line windows** — all 3 dossier sample groups verified directly in source:
  1. `moduleFieldPlain` (`L313-325`) vs `characterFieldPlain` (`L434-446`): identical frozen-check + `JSON.parse(JSON.stringify(value))` + `detachedCopy` + memo cache block. Note a subtle inconsistency: `moduleFieldPlain` uses `element[STATE]?.[field]` (`L309`) whereas `characterFieldPlain` uses `Reflect.get(element, STATE)?.[field]` (`L430`).
  2. `adoptItemCopy` (`L1963-1968`) vs `adoptCharacterValue` (`L2081-2086`): near-identical function/primitive/owned-state/foreign-state/inertCopy dispatch.
  3. `itemInertCopy` (`L2010-2060`) vs `inertCopy` (`L2120-2155`): near-identical prototype check, cycle `path` Set, `Reflect.ownKeys` loop, `toJSON`/symbol/accessor/function rejection, `Object.defineProperty`, and trailing `out.length = ...`.
- **Minor dead/shadowed/hardcoded spots** `[M]`:
  - `credentialWrite` (`L1030, 1033, 1081`) hardcodes `"OaiCompAPIKeys"` in error strings despite parameterizing `maps` from `secretSpec(kind)` (latent bug if another `WriteOnlyKind` gains a map field).
  - `assertNoCredential` (`L874`), `credentialWrite` (`L1008`), and `credentialDelete` (`L1089`) destructure `entries: entryLeaf`, shadowing module-level `entryLeaf` (`L960`).
  - No over-abstraction in the core Proxy design: comments cite concrete prototype measurements (`projectionBindings.test.ts`).

### 8. Test Coverage & Regression Risks

- **Direct importing tests** `[M]`: **103 test files**, `75,036` total lines, `2,093` test cases (dossier `dependencies`). Key dedicated files verified directly:
  - `src/ts/storage/tests/records.test.ts`: 770L, 35 `it/test` matches
  - `src/ts/storage/tests/projectionBindings.writeBoundaries.test.ts`: 674L, 28 `it/test` matches (explicitly checks own `__proto__` vs `$state.snapshot`)
  - `src/ts/storage/tests/recordNodePruning.svelte.test.ts`: 500L, 25 `it/test` matches
  - `src/ts/storage/tests/characterFieldStamps.test.ts`: 472L, 18 `it/test` matches
  - `src/ts/storage/tests/moduleFieldStamps.test.ts`: 314L, 8 `it/test` matches
  - Plus `characterAssetLists.test.ts`, `characterRecords.test.ts`, `moduleCache.test.ts`, `pluginStorageStore.test.ts`, `resourceSyncFeedPatches.test.ts`, `resourceSyncFieldCache.test.ts`, `resourceSyncMerge.test.ts` (confirmed via `rg`).
  - Quick `rg` across the 5 primary test files found **169 line hits** on edge-path symbols (`CredentialRefusedError`, `DetachedWrapperError`, `DuplicateIdError`, `isFrozenAssetList`, `moduleFieldPlain`, `characterFieldPlain`, `patchRawPluginStorage`, `patchRawItems`, `moveRecordListItem`, `replaceRecordList`, `insertCharacterRecords`, `__proto__`).
- **Runtime line/branch coverage**: **Not measured** (no coverage run in scope).
- **Remaining regression risks** `[J]`:
  - `STATE` symbol probe (`L144-160`) depends on Svelte internal `symbol.description === "$state"`.
  - `patchRawCharacter` (`L3417`) does not guard `field === "__proto__"` inside `records.svelte.ts` (relies on server/caller).
  - Non-entry `Reflect.defineProperty` `length` truncation skips `afterShrink` (documented at `L2251-2254`).
  - Hardcoded `"OaiCompAPIKeys"` error message for any future map field on non-`llmSecrets` write-only kinds.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. tokens** `[E]`: `36,523` tokens (`bytes/4`), exceeding targeted single-read windows (`read_file` caps at 800L / 46 KB -> ~5 calls to read whole file).
- **Owning guide checked**: `docs/structure/persistence.md` (35,892 bytes, read via `node util/docsRead.mjs persistence ...`: `Scope`, `Mutation modules`, `Record wrappers`, `Resources`, `Invariants`, `Tests`, `Known Hazards`).
- **Concrete guide accuracy findings** `[M]`:
  1. `persistence.md:104` lists `BY_ID_FIELDS` alongside exported wrapper symbols (`trackedRecord`, `moveRecordListItem`, etc.), but `BY_ID_FIELDS` (`records.svelte.ts:2327`) is **private** (not exported).
  2. `persistence.md:109` lists `adoptCharacterValue`, `adoptItemValue`, `adoptPluginStorageValue` alongside exported save/raw functions (`characterFieldStamp`, `applyRawCharacter`, `patchRawCharacter`), but all three `adopt*` functions (`records.svelte.ts:2077, 1932, 1553`) are **private** (not exported).
  3. `persistence.md:182` advises using "`$state.snapshot` or `safeStructuredClone`" for serialization/sync without noting the own-`__proto__` drop caveat enforced by `records.svelte.ts`, `resourceSync.svelte.ts:2230,2255,2506`, and `chatStore.svelte.ts:3827,4830,5527,5657`.
  4. `persistence.md:107` (`forgetCharacterNodes` uses `unpinBelow` and `recordNodePruning.svelte.test.ts`) is **accurate** (`records.svelte.ts:3199-3210`).
- **Navigation friction** `[J]`: An agent editing credential rules or asset-list freezing currently scrolls past 1,500–2,000 lines of proxy resolution and character list code in one file, while `persistence.md` does not distinguish private vs exported symbols.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Partial extraction` (P3 — opportunistic, not urgent)**. The file is stable (`30d=5c`, `100c=0c`), acyclic, and backed by 103 direct tests. Do **not** split the core Proxy engine just to shrink line count. Only extract genuinely separable leaf/sub-domain units (frozen asset verification, credential routing, and the duplicated `inertCopy`/plain-field helpers) when next modifying those areas.
- **Extractable Units**:
  1. `src/ts/storage/recordCredentials.ts` (~365L): `CredentialRefusedError`, `removedEntrySecrets`, `assertNoCredential`, `credentialWrite`, `credentialDelete`, `prepareEntryCredentials`, `assertCredentialOwners`, `routeSecret`, `credentialValue`. Parameterize `unwrapPlain`/`detachedCopy` + `isRecordWrapper`/`nodeOf` lookup via narrow callback arg so it has **zero** dependency on `records.svelte.ts`! (Also fix hardcoded `"OaiCompAPIKeys"` -> `field` and remove `entryLeaf` shadowing.)
  2. `src/ts/storage/recordFrozenAssets.ts` (~295L): `frozenLists`, `frozenTuples`, `frozenRecordLists`, `frozenRecords`, `CHARACTER_ASSET_FIELDS`, `denseDataElements`, `recordDataValues`, `isAssetEntry`, `verifyList`, `freezeAssetList`, `freezeModuleAssets`, `freezeCharacterAssets`, `frozenAssetOf`, `isFrozenAssetList`, `freshAssetList`. Takes `STATE: symbol`, `isWrapper`, `resolveSource` (or stays pure once `STATE` moves to a 20L `svelteStateSymbol.ts` or passed into a helper). Actually, passing `stateSymbol` + `resolveSource` keeps `STATE` private to `records.svelte.ts` or a tiny `recordInternals.svelte.ts`.
  3. Deduplicate `moduleFieldPlain` (`L294-333`) & `characterFieldPlain` (`L420-450`) into a shared internal `readPlainField(...)` helper inside `records.svelte.ts` (unifying `Reflect.get(element, STATE)`), and consider unifying `itemInertCopy` (`L2003-2062`) & `inertCopy` (`L2119-2155`) via a small destination-hook callback (only if benchmarks show zero regression on hot adoption paths).
- **Parts That Must NOT Be Separated (& Why)**:
  - `RecordMeta`, `records`, `nodeOf`, `rootNodes`, `resolve`, `assignedTarget`, `displace`, `unpinBelow`, `writeThrough`, `planMutator`, `createNode`, `childWrapper`, `trimRootList`, and `characterStore` raw/membership primitives (`L3081-3430`). They share mutable `WeakMap`/`Map` state, `untrack` discipline, `mutatorDepth`/`batchDepth` flags, and `STATE` symbol access; splitting them would multiply cross-module mutable state and risk TDZ/reactivity bugs.
- **Proposed File & Directory Structure**:
  ```text
  src/ts/storage/
    records.svelte.ts          # Core reactive store, RecordMeta, Proxy engine, character primitives (~2,650L; facade re-exports all public symbols)
    recordCredentials.ts       # Pure write-only & entry-credential validation/routing helpers (~370L, no runes)
    recordFrozenAssets.ts      # Frozen asset-list provenance, verification & fresh-copy helpers (~300L, no runes)
  ```
- **Dependencies Before vs After**:
  - Before: `35 prod callers -> records.svelte.ts -> { shared/llmSecrets, shared/pluginStorage, shared/sections, llmSecrets.svelte, mutationValidation }`
  - After: `35 prod callers -> records.svelte.ts (unchanged public API) -> { recordCredentials.ts, recordFrozenAssets.ts, shared/*, llmSecrets.svelte, mutationValidation }`; `recordCredentials.ts -> { shared/llmSecrets, llmSecrets.svelte }`; `recordFrozenAssets.ts -> {}` (leaf, injected `stateSymbol` / `resolveSource`).
- **Circular Dependency Prevention Strategy**: Both extracted files sit strictly **below** `records.svelte.ts` and accept callbacks (`isWrapper`, `detachedCopy`, `resolveSource`, `adoptFallback`) instead of importing `records.svelte.ts` back. Keep `.svelte.ts` only on `records.svelte.ts` (zero runes needed in the two extracted `.ts` files).
- **Preserving Existing Public APIs**: Re-export `CredentialRefusedError` and `isFrozenAssetList` from `records.svelte.ts`. Zero changes to any of the 48 exports or 35 production callers.
- **Phased Extraction Sequence**:
  1. Fix `docs/structure/persistence.md` (mark private vs exported symbols; add `$state.snapshot` own-`__proto__` caveat) and add `lastCharacterIndex = -1` in `resetRecords()` (optional tidy).
  2. Deduplicate `readPlainField` inside `records.svelte.ts` (`moduleFieldPlain` / `characterFieldPlain`).
  3. Extract `recordCredentials.ts` and re-export `CredentialRefusedError`.
  4. Extract `recordFrozenAssets.ts` and re-export `isFrozenAssetList`.
  5. Only if justified by future edits, unify `itemInertCopy` / `inertCopy`.
- **Tests to Reinforce Beforehand**:
  - Add a test pinning `credentialWrite` error message on a synthetic/future map or checking `resetRecords` + `characterIndex`.
  - Add a direct test confirming `patchRawCharacter` behavior with `"__proto__"` (or explicitly document server normalizer precondition) and Svelte `$state` symbol probe failure diagnostic.
- **Phase-by-Phase Verification Methods**:
  - `pnpm check:changed`
  - `pnpm --silent test:agent records settingsViews presetViews characterStore collectionStore recordNodePruning characterFieldStamps moduleFieldStamps characterAssetLists projectionBindings.writeBoundaries`
  - `pnpm --silent test:agent --changed`
  - `pnpm check:docs` (for `persistence.md` updates)
- **Anticipated Side Effects & Rollback Procedures**: Passing callbacks (`resolveSource`, `unwrapPlain`) adds negligible call overhead on writes (hot read path for frozen assets stays O(1) WeakSet check). Each step is a pure single-PR move with facade re-exports, trivially reverted via `git revert`.
- **Tradeoffs / Drawbacks of Separation**: Extra indirection (2 more files + callback parameters to avoid cycles); `adoptCharacterAssetField` still bridges `recordFrozenAssets` and `adoptCharacterValue`; potential minor perf impact on `itemInertCopy`/`inertCopy` if unified carelessly (keep separate unless benchmarked with `projectionBindings.test.ts` `slow` suite).
- **Expected Agent Efficiency Gains** `[E]`: ~18–22% token reduction when reading only `records.svelte.ts` (~28–30k est. tokens vs 36.5k) and ~85% reduction (~3–4k tokens) for isolated credential or frozen-asset tasks.

### 11. Scoring Breakdown

| Dimension           | Category                       |     Max |  Score | Confidence | Evidence-based Rationale                                                                                                                                      |
| ------------------- | ------------------------------ | ------: | -----: | :--------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | Responsibility entanglement    |      25 |     17 |    High    | `[M]` 6 sub-concerns (store/meta, credentials, frozen assets, adoption/stamps, Proxy engine, character primitives) sharing `RecordMeta`/`STATE` (`L77-3430`). |
| Necessity           | Change frequency & growth rate |      20 |      6 |    High    | `[M]` Moderate 90d (`32c`, net `+3,432`), low recent churn (`30d=5c`, net `-43`, `100c=0c`, last `2026-12-13`).                                               |
| Necessity           | Function complexity            |      15 |      6 |    High    | `[M]` `maxCyclomatic=41` (`writeThrough`), `maxCognitive=47` (`itemInertCopy`), 0 leaf fns >100L; `createNode` outer cyc=3 / incl=69, cog=105.                |
| Necessity           | Dependencies & coupling        |      15 |      9 |    High    | `[M]` `fanOut=5`, `fanInProd=35`, acyclic, `cochangeDistinct90d=228`.                                                                                         |
| Necessity           | Agent navigation cost          |      15 |      8 |    High    | `[E]` `36,523` tokens; 5 read windows; interleaved concerns + `persistence.md` lists 4 private fns alongside exports.                                         |
| Necessity           | File size                      |      10 |      6 |    High    | `[M]` `3,430` lines (band 3,000–3,999).                                                                                                                       |
| **Necessity Total** |                                | **100** | **52** |  **High**  | `17 + 6 + 6 + 9 + 8 + 6`                                                                                                                                      |
| Risk                | Data consistency & loss risk   |      25 |     22 |    High    | `[M]` Primary client source-of-truth store; stamp/identity/`__proto__`/credential bugs corrupt records or leak secrets.                                       |
| Risk                | Shared state & side effects    |      20 |     15 |    High    | `[M]` 29 truly mutable/reactive bindings (4 `$state` + 12 `let` + 13 containers) + 5 immutable tables + Svelte internal `STATE` probe; no I/O/DOM/fs.         |
| Risk                | Lack of tests                  |      20 |      3 |    High    | `[M]` 103 direct test files (75,036L, 2,093 cases); minor gaps (no runtime coverage run, `patchRawCharacter` `__proto__` guard implicit).                     |
| Risk                | Async & order dependencies     |      15 |      4 |    High    | `[M]` 0 `async`/`await`; `queueMicrotask` displacement & `tick()` array trim + strict validate-before-mutate / route-after-store order.                       |
| Risk                | Impact on external APIs        |      10 |      7 |    High    | `[M]` `fanInProd=35`, 48 exports, governs persisted records, plugin reads, and credential security boundary.                                                  |
| Risk                | Circular dependency risk       |      10 |      1 |    High    | `[M]` Acyclic (`inValueStaticSCC=[]`, `inValueAllSCC=[]`, `inAnyEdgeSCC=[]`).                                                                                 |
| **Risk Total**      |                                | **100** | **52** |  **High**  | `22 + 15 + 3 + 4 + 7 + 1` -> **P3** (Risk < 55, low recent churn, strong tests).                                                                              |
