## `src/ts/storage/journalRecovery.ts`

> [!IMPORTANT]
> **Cross-Validation Note**: Canonical proposed path reconciliation (main-agent final review): `src/ts/storage/chatNoticeLabels.ts` is the unified leaf module extracted from `src/ts/storage/chatStore.svelte.ts` (`firstWords`, `loreLabel`, `refusedTitles`).

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Structural redesign`
- **Priority**: `P0`
- **Necessity**: **75 / 100** | **Risk**: **64 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                                     |                        Value |  Tag  | Source / Notes                                                                                                                                                                              |
| ------------------------------------------ | ---------------------------: | :---: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Total lines                                |                        2,903 | `[M]` | dossier `metrics.totalLines`                                                                                                                                                                |
| Code / Comment / Blank                     |             2,705 / 153 / 45 | `[M]` | dossier `metrics`                                                                                                                                                                           |
| Bytes                                      |                      146,064 | `[M]` | dossier `metrics.bytes`                                                                                                                                                                     |
| Est. tokens (`bytes / 4`)                  |                       36,516 | `[E]` | dossier `metrics.estTokensChars4`                                                                                                                                                           |
| Named functions / All callables            |                    112 / 270 | `[M]` | dossier `metrics`                                                                                                                                                                           |
| Function lines (avg / p90 / max)           |              26.5 / 55 / 406 | `[M]` | max: `recoverJournal` (`L2494-2899`), wrapping `settle` (`L2531-2840`, 310L!)                                                                                                               |
| Functions >50 / >100 / >200 lines          |                   12 / 7 / 3 | `[M]` | 3 >200L: `recoverJournal` 406L, `settle` 310L, `writeRecoveryDraft` 270L                                                                                                                    |
| Max cyclomatic                             |                          101 | `[M]` | `settle` (`L2531-2840`); `recoverJournal` incl. 134, `writeRecoveryDraft` incl. 91 (TS AST)                                                                                                 |
| Avg / Sum cyclomatic                       |                10.72 / 1,201 | `[M]` | dossier `metrics` (highest density of the 3 audited files!)                                                                                                                                 |
| Max cognitive                              | 179 (dossier) / 186 (TS AST) | `[M]` | `settle` (`L2531-2840`); `recoverJournal` incl. 313, `writeRecoveryDraft` incl. 194 (TS AST)                                                                                                |
| Max nesting                                |                            6 | `[M]` | `decideChatOpsRecovery`, `applyChatOps`, `recoverJournal` incl., `writeRecoveryDraft` incl.                                                                                                 |
| Imports (value / type)                     |                  34 (31 / 3) | `[M]` | incl. 2 dynamic imports (`composerDrafts.svelte`, `searchIndex`) + `uuid`                                                                                                                   |
| Exports (value / type)                     |                  11 (10 / 1) | `[M]` | dossier `metrics`                                                                                                                                                                           |
| Fan-in (prod / direct tests)               |                       3 / 10 | `[M]` | 2 prod value (`bootstrap.ts`, `RecoveryDrafts.svelte`), 1 type (`recoveryDrafts.svelte.ts`); 12,851 test lines / 326 cases                                                                  |
| Module mutable bindings (actual / dossier) |                        1 / 5 | `[M]` | **Only `draftBefores` (`L1240`, WeakMap) is mutable**; `SHOWN_OPS`/`singletonKinds`/`objectKinds` are immutable Sets; **`ids` (`L265`) is a pure predicate arrow fn** (AST false positive!) |
| Async functions / `await` count            |                      15 / 49 | `[M]` | dossier `metrics` (`21` awaits inside `recoverJournal`, `15` inside `writeRecoveryDraft`)                                                                                                   |
| Duplicate 8-line windows                   |                            0 | `[M]` | dossier `internalDuplicates8Line`                                                                                                                                                           |

### 2. Responsibilities & Code Locations

| Responsibility                                                                            | Line Range(s)                            | Key Symbols                                                                                                                                                                                                                                                                                                                                         | Approx. Lines |  Tag  |
| ----------------------------------------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------: | :---: |
| Pure record recovery decision & intent validation                                         | `L173-249`                               | `validIntent`, `decideRecordRecovery`                                                                                                                                                                                                                                                                                                               |           ~77 | `[M]` |
| Pure chat/order recovery validation, op replay, holds predicates & HypaV3 projection walk | `L251-950`, `L1988-2046`                 | `recoveryId`, `validMessage`, `validChat`, `validRecoveryOp` (118L, cyc=82), `decideChatOpsRecovery` (175L, cyc=88, cog=169), `holdsChange`, `SHOWN_OPS`, `chatHolds` (107L, cyc=51, cog=95), `decideUnsentChatRecovery`, `decideChatRecovery` (94L, cyc=42), `replayedOp`, `decideOrderRecovery`, `orderHolds`, `replayedHypaV3Data` (46L, cyc=27) |          ~759 | `[M]` |
| Record validation, installation, draft base-patch reconstruction, merge & `recordHolds`   | `L955-1180`                              | `singletonKinds`, `objectKinds`, `checkedValue`, `recordAddress`, `prepare`, `install`, `draftRecord`, `draftBase`, `mergeDraft`, `recordHolds`                                                                                                                                                                                                     |          ~226 | `[M]` |
| Recovery draft inspection, UI labels, replacement names & details                         | `L1181-1410`, `L1778-1812`, `L1931-1986` | `FIELD_LABEL_KEYS`, `itemsOf`, `itemOf`, `entryName`, `recoveryDraftReplacements`, `draftBefores` (`L1240`), `draftChat`, `draftOrder`, `orderAfter`, `replacesNewerOrder`, `draftOwner`, `recoveryDraftDetails`, `replacedTitles`, `replacedName`, `chatFieldEntries`, `chatEntryLabel`, `chatReplacements`                                        |          ~321 | `[M]` |
| Chat list/lore/HypaV3 merge & explicit op Apply / outcome simulator                       | `L1413-1775`, `L1814-1925`, `L2048-2116` | `editsOtherReroll`, `applyChatOps` (185L, cyc=73, cog=149), `lorePairs`, `withoutLostFolders`, `chatListEntries`, `mergeChatLists`, `patchedLore`, `namesHypaV3Data`, `staleHypaV3Data`, `writtenFields`, `draftOutcome` (91L, cyc=56, cog=115), `onlyHypaV3Data`, `keepRecoveryMemory`                                                             |          ~544 | `[M]` |
| Apply orchestration, pinning, retry persistence & confirmation                            | `L2119-2475`                             | `loadChatForApply`, `assertCurrentChatForApply`, `ApplyResult`, `RecoveryApplyAttempt`, `applyRecoveryDraft`, `writeRecoveryDraft` (270L, own cyc=46/cog=110, incl cyc=91/cog=194)                                                                                                                                                                  |          ~357 | `[M]` |
| Boot recovery orchestrator, deadline, deferred whole-chat reads & retry loop              | `L2477-2903`                             | `RecoveryTimeout`, `READ_RETRY_MS`, `MAX_READ_RETRY_MS`, `recoverJournal` (406L, incl cyc=134/cog=313), `settle` (310L, own cyc=101/cog=186 [TS AST]), `settleRead`, `retryRead`, `rank`                                                                                                                                                            |          ~427 | `[M]` |

`[J]` Five orthogonal concerns (pure decision math, record merge/draft adapters, UI label formatting, chat Apply/retry execution, and boot recovery orchestration) are interleaved in one 2,903L file, inflating average cyclomatic complexity to `10.72` — more than double `records.svelte.ts` (`4.83`) and nearly triple `draftJournal.ts` (`3.75`).

### 3. Internal Call Structure & External Dependencies

- **Hidden internal side-channel (`draftBefores`, `L1240`)** `[M]`: `draftChat` (`L1261`) writes `draftBefores.set(op, before)` into a module-level `WeakMap<ChatOp, JournalBefore>`, which is then **silently read** by `applyChatOps` (`L1506, 1532, 1581`), `staleHypaV3Data` (`L1764`), and `draftOutcome` (`L1844`). Any extraction that calls those functions without passing `befores` explicitly (or passing `draftChat`'s returned map) will silently drop expectations, breaking `editsOtherReroll`, `mergeChatLists`, and `staleHypaV3Data` checks!
- **Notable `chatStore.svelte.ts` UI-helper coupling** `[M]`: Among 27 imports from `./chatStore.svelte` (`L43-89`), `journalRecovery.ts` imports **3 UI formatting/label helpers** directly from the 11,098L chat store:
  - `firstWords` (`L65`, used at `L1810, 1981`)
  - `loreLabel` (`L75`, used at `L1807`)
  - `refusedTitles` (`L83`, used at `L1791`)
  - _(Note: `refusedNotice` lives right beside them at `chatStore.svelte.ts:8180`, but is **not** imported by `journalRecovery.ts` — verified via `rg`.)_
- **Fan-out (`34` total: `31` value, `3` type; `2` dynamic)** `[M]`:
  - `shared/` (13): `characters`, `chatMemory`, `chats`, `database` (type), `readonly` (type), `recordPatch`, `resources`, `sections`, `structuredMemory`, `textHash`, `translation/hash`, `translation/messageTranslation`, `valueKinds`.
  - UI/i18n/setting (4): `src/lang`, `gui/displayApply`, `setting/searchIndex` (dynamic), `setting/utils`.
  - Process/util/diag (3): `composerDrafts.svelte` (dynamic), `diagnostics/collector`, `util`.
  - Storage (13): `archivedGroup`, `characterOrder`, `characterStore.svelte`, `chatExpectation`, `chatStore.svelte`, `draftJournal`, `journalEligibility`, `recordMerge`, `records.svelte`, `recoveryDrafts.svelte`, `resourceClient`, `resourceFlushWait`, `resourceSync.svelte`, `settingsViews.svelte` (14 incl. `uuid` external -> total 34 internal + 1 external `uuid`).
- **Fan-in (`3` prod callers)** `[M]`:
  - `src/ts/bootstrap.ts:25` (`recoverJournal`)
  - `src/lib/Others/RecoveryDrafts.svelte:10-13` (`applyRecoveryDraft`, `recoveryDraftDetails`, `recoveryDraftReplacements`)
  - `src/ts/storage/recoveryDrafts.svelte.ts:7` (`type RecoveryApplyAttempt`)
- **Cycles** `[M]`:
  - `inValueStaticSCC: []`, `inValueAllSCC: []`.
  - **`inAnyEdgeSCC`: 124-file SCC** (triggered via dynamic imports of `composerDrafts.svelte.ts` and `searchIndex.ts` plus its wide static fan-out into `chatStore`, `resourceSync`, `characterStore`, `settingsViews`, etc.).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module mutable state correction** `[M]`: Dossier lists 5 `moduleState` entries, but direct source verification shows:
  - **1 truly mutable binding**: `draftBefores` (`L1240`, `new WeakMap<ChatOp, JournalBefore>()`).
  - **3 immutable lookup Sets**: `SHOWN_OPS:637`, `singletonKinds:955`, `objectKinds:961`.
  - **1 AST false positive**: `ids:265` is a **pure predicate arrow function** `(value: unknown): value is string[] => strings(value) && value.every(recoveryId) && new Set(value).size === value.length;`.
  - Zero Svelte runes.
- **Side effects & cross-module mutations** `[M]`: Calls writers across `characterStore`, `chatStore`, `records.svelte`, `resourceSync.svelte`, `recoveryDrafts.svelte`, `settingsViews.svelte`, `changeLanguage` (`src/lang`), `applyDisplaySettings`, `recordClientEvent`, `console.warn` (`L2693`), `setTimeout`/`clearTimeout` (`L2880, 2894`), and `draftJournal`.
- **Prototype-pollution (`__proto__`) check** `[M]`:
  - `validRecoveryOp` (`L356`) explicitly rejects `fields.includes("__proto__")` for `meta` (`set`/`unset`) and `patchMessage` (`set`/`unset`).
  - **Latent gap**: `validRecoveryOp` does **not** explicitly check `Object.hasOwn(map, "__proto__")` inside `meta.merge` / `meta.mergeUnset` (`L380-387`) or `patchLore.set` (`L398-407`), and `recordHolds` (`L1149`) / `mergeDraft` (`L1117-1122`) mutate freshly `JSON.parse`d objects (`record[field] = ...`). Safe today where `JSON.parse` creates own `__proto__` properties and writers guard keys, though tightening `validRecoveryOp` for `merge`/`patchLore` is cheap defense-in-depth.

### 5. Async Processing, Execution Order & Data Consistency

- **15 `async` functions, 49 `await`s** `[M]`, orchestrating the highest-stakes boot & Apply workflows in the client:
  - **Boot recovery deadline (`recoverJournal`, `L2494-2899`)**: races `recover()` against a `5,000 ms` `setTimeout` (`RecoveryTimeout`). Calls `check()` after every `await` (`start`, `adoptOrphans`, `purgeExpired`, `readOwn`, `moveToDrafts`, `listDrafts`, `release`, `keepRecoveryMemory`) so late results never install after timeout. `finally` clears the timer, calls `journal.yieldReserved()`, and updates `recoveryDrafts.noteWaiting(journal)`.
  - **Strict install ordering (`settle`, `L2749-2840`)**: sorts record installations by `rank` (`characters` -> other records -> `characterOrder`), tracks `failedParents` so child chats/orders skip if their parent character failed, then installs chats, orders, `reconcileSelection()`, `changeLanguage(...)`, `recoveryDrafts.replace(...)`, and finally `journal.release(released)`. Note `decision` and `moveToDrafts` always run **before** any installation.
  - **Deferred whole-chat reads & background retry loop (`settleRead` / `retryRead`, `L2846-2874`)**: `pinChat` wraps `loadChat`/`ensureChatLoaded`, re-checks `hasChatJournal` and `heldChatRevision`, and retries at exponential intervals (`5 s` -> `60 s`) while `journal.enabled && unread.rows.some(k => journal.reserved.has(k))`. **Subtle observation**: if `assertSaveAdmission()` starts throwing permanently (e.g., after a restore halt) while `journal.enabled` remains `true`, `retryRead` swallows the error (`.catch(() => {})`, `L2872`) and continues waking every `60 s` for the page's lifetime!
  - **Apply confirmation & partial-retry fencing (`writeRecoveryDraft`, `L2206-2475`)**: checks `assertSaveAdmission()`, expiry, `pinChat`, `loadChatForApply`, `assertCurrentChatForApply`, `unasked(replacements)`, and `trashedAt` before fresh by-id writes. Uses `onAnswer` (`L2373`) and `recordAnswer` (`L2386`) callback barriers wired to `captureRecoveryChatWrites` so partial remainders persist via `saveChatDraftRetry` with monotonic `retryVersion` even if another key holds the flush open. Calls `recoveryDrafts.markApplied(entry.id, reason)` if filing skipped ops or removing the source fails after save, preventing double-Apply.
  - **Early UI side effects on record Apply** (`L2247-2254`): `checkCharOrder()`, `reconcileSelection()`, `changeLanguage()`, and `applyDisplaySettings()` run synchronously right after `replaceRecord(...)`, before `attempt.confirm()` confirms server save (intentional for reactive UI; `watchRecoverySave` checks the saved result).
  - **Minor observation on `keepRecoveryMemory`** (`L2096-2114`): pushes a dummy `{ size: 0 }` object into `existingDrafts` purely for in-loop deduplication (documented by comment).

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git stats** `[M]` (dossier `git`, last commit `2026-12-25T22:55:52+09:00` `908cb240c`):
  - **30d**: **`37` commits**, `+1,490 / -327` (**net `+1,163`**, churn `1,817`).
  - **90d**: **`59` commits**, `+3,411 / -508` (net `+2,903`, churn `3,919`).
  - **Last 100 repo commits**: **`7` commits**, `+630 / -96` (net `+534`, churn `726`) — **hottest file in this 3-file group!**
  - **Distinct co-changed files (90d)**: **`259`**.
- **Top co-changed files (90d)** `[M]`: `docs/structure/draft-recovery.md` (31), `src/lang/en.ts` (29), `src/lib/Others/RecoveryDrafts.test.ts` (28), `src/lang/ko.ts` (23), `src/ts/storage/chatStore.svelte.ts` (21), `bootstrap.journalRecovery.test.ts` (18), `src/ts/storage/draftJournal.ts` (16), `src/lib/Others/RecoveryDrafts.svelte` (14), `bootstrap.journalRecovery.chats.test.ts` (13), `resourceSync.svelte.ts` (13), `server/src/data/chatStore.ts` (13), `shared/chats.ts` (12).
- `[J]` Co-change with `src/lang/en.ts` (29x) and `src/lang/ko.ts` (23x) directly quantifies how heavily **UX copy / replacement-question formatting** churns inside the same file as crash-recovery classification math and boot transactions!

### 7. Duplication, Dead Code & Over-Abstraction

- **`unreferencedPrivateTopLevel`** `[M]`: `[]` (none).
- **`internalDuplicates8Line`** `[M]`: `0` repeated 8-line windows.
- **Conceptual duplication / drift risk** `[J]`:
  - `applyChatOps` (`L1440-1624`) and `draftOutcome` (`L1835-1925`) mirror each other's op-walking rules (`append`, `remove`, `setText`, `setMessage`, `patchMessage`, `setTranslation`, `patchLore`, `meta`, `editsOtherReroll`, `mergeChatLists`, `staleHypaV3Data`) — explicitly noted by comment at `L1438` ("`draftOutcome` follows these rules for the question before Apply"), making drift between the confirmation prompt and actual Apply a standing regression risk.
  - `replacedTitles` (`L1778-1788`) extends `refusedTitles` imported from `chatStore.svelte.ts:8221` — title lookup is split across two massive files.
  - `recordAddress` (`L990`) vs `recordKind` in `draftJournal.ts:535` perform parallel target-string parsing (different extra rules for singleton id checks, reasonable, or share a tiny helper).

### 8. Test Coverage & Regression Risks

- **Direct importing tests** `[M]`: **10 test files**, `12,851` total lines, `326` test cases (dossier `dependencies`). Verified counts via `rg`:
  - `src/lib/Others/RecoveryDrafts.test.ts`: 2,499L, 71 cases (43 matches on exported symbols)
  - `src/ts/bootstrap.journalRecovery.chats.test.ts`: 2,436L, 57 cases (61 matches)
  - `src/lib/ChatScreens/DefaultChatScreen.drafts.test.ts`: 2,337L, 61 cases
  - `src/ts/storage/tests/resourceSyncChats.conflicts.test.ts`: 1,741L, 55 cases
  - `src/ts/bootstrap.journalRecovery.test.ts`: 1,615L, 38 cases (14 matches)
  - `src/ts/storage/tests/journalRecovery.test.ts`: 875L, 13 `it/test` matches (6 matches on exports — **thin direct unit suite** relative to 2,903L!)
  - `src/ts/storage/tests/journalRecovery.replacements.test.ts`: 439L, 15 `it/test` matches
  - `src/lib/ChatScreens/DefaultChatScreen.unsentText.test.ts`: 455L, 11 cases
  - `src/ts/bootstrap.restoreSnapshot.test.ts`: 343L, 5 cases
  - `src/ts/tests/bootstrapJournalRecoveryHarness.ts`: 113L (harness)
  - Quick `rg` on `retryRead`/`60_000`/`__proto__`/`patchLore`/`mergeUnset`/`otherReroll`/`staleHypaV3Data`/`editsOtherReroll` found **28 line hits** across the 5 main recovery test files.
- **Runtime line/branch coverage**: **Not measured** (no coverage run in scope).
- **Regression risks** `[J]`:
  - Heavy reliance on end-to-end boot/UI integration tests rather than focused unit tests for `settle`'s branches (`cyc=101`), `chatHolds` (`cyc=51`), `decideChatOpsRecovery` (`cyc=88`), and `writeRecoveryDraft`'s `onAnswer`/`recordAnswer` interleavings.
  - Hidden `draftBefores` WeakMap coupling can silently drop expectations during refactors.
  - `retryRead` waking forever after restore halt is unchecked.
  - No explicit unit tests pinning `validRecoveryOp` rejection of `__proto__` in `merge`/`mergeUnset`/`patchLore`.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. tokens** `[E]`: `36,516` tokens (`bytes/4`), ~5 read windows; 34 imports, 124-file `inAnyEdgeSCC`, 7 functions >100L, and hidden WeakMap side-channel make localized edits risky without reading nearly the whole file.
- **Owning guide checked**: `docs/structure/draft-recovery.md` (35,456 bytes, read via `node util/docsRead.mjs draft-recovery ...`).
- **Concrete guide accuracy findings** `[M]`:
  - `draft-recovery.md` accurately describes boot recovery, `settle`, `recordHolds`/`chatHolds`/`orderHolds`, `applyChatOps`, `draftOutcome`, `replayedHypaV3Data`, `keepRecoveryMemory`, and Apply's partial-retry protocol.
  - Minor nuance: `draft-recovery.md` describes all recovery rules in one guide referencing `journalRecovery.ts` throughout, without warning about the hidden `draftBefores` WeakMap (`L1240`) or the `firstWords`/`loreLabel`/`refusedTitles` imports from `chatStore.svelte.ts`. Also `draft-recovery.md:174` states `retryRead` runs "at growing intervals while the page lives" without noting it keeps firing after a restore halt throws `assertSaveAdmission()`.
- **Navigation friction** `[J]`: **Very high** — because `src/lang` copy changes, pure decision rules, chat Apply ops, and the 310L `settle` closure all live together, every bug fix touches a 36.5k-token module with `avgCyclomatic=10.72` and `cochange=259`.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Structural redesign` (P0 — highest priority in this 3-file group)**. Extreme active churn (`30d=37c`, `100c=7c`, `net30d=+1,163`), `cochangeDistinct90d=259`, 7 functions >100L (peak `settle` `cyc=101`, `cog=186`), hidden `draftBefores` WeakMap side-channel, UI label coupling back into `chatStore.svelte.ts`, and 34 imports (in 124-file `inAnyEdgeSCC`) warrant a clean facade-preserving decomposition into focused modules along existing domain boundaries.
- **Extractable Units**:
  1. **`src/ts/storage/chatNoticeLabels.ts`** _(shared leaf helper with `chatStore.svelte.ts`!)_: move `firstWords`, `loreLabel` (taking `findCharacter` or staying in storage), and `refusedTitles` out of `chatStore.svelte.ts:8171-8235`, and unite with `replacedTitles` (`journalRecovery.ts:1778-1788`) — breaking `journalRecovery`'s UI-formatting import from the 11k-line chat store!
  2. **`src/ts/storage/recoveryDecisions.ts`** (~760L, pure TS, **zero `src/lang`, zero store imports, zero runes**): `decideRecordRecovery`, `validIntent`, `validRecoveryOp`, `decideChatOpsRecovery`, `holdsChange`, `SHOWN_OPS`, `chatHolds`, `decideUnsentChatRecovery`, `decideChatRecovery`, `replayedOp`, `decideOrderRecovery`, `orderHolds`, `replayedHypaV3Data`, `editsOtherReroll`. (Inject `patchedLore` or share it from a tiny pure `recoveryLoreMerge.ts`!)
  3. **`src/ts/storage/recoveryChatMerge.ts`** (~200L, pure TS): `lorePairs`, `withoutLostFolders`, `chatListEntries`, `mergeChatLists`, `patchedLore`, `namesHypaV3Data`, `staleHypaV3Data`, `onlyHypaV3Data`, `finalHypaV3Data`. Takes `befores: ReadonlyMap<ChatOp, JournalBefore>` explicitly — **eliminates `draftBefores` WeakMap!**
  4. **`src/ts/storage/recoveryDetails.ts`** (~340L, UI/i18n layer): `FIELD_LABEL_KEYS`, `draftOrder`, `orderAfter`, `replacesNewerOrder`, `draftOwner`, `recoveryDraftDetails`, `recoveryDraftReplacements`, `replacedName`, `chatFieldEntries`, `chatEntryLabel`, `chatReplacements`, `entryName` — isolates all `src/lang` and dynamic `searchIndex` coupling (where 29x/23x `en.ts`/`ko.ts` co-changes land!).
  5. **`src/ts/storage/recoveryApply.ts`** (~600L): `draftOutcome`, `writtenFields`, `applyChatOps`, `keepRecoveryMemory`, `loadChatForApply`, `assertCurrentChatForApply`, `writeRecoveryDraft`, `applyRecoveryDraft` — passing `befores` explicitly from `draftChat` (no WeakMap!), and decomposing `writeRecoveryDraft` (`270L`) into `stageRecordApply`, `stageOrderApply`, `stageChatApply`, and `confirmRecoverySave`.
  6. **`src/ts/storage/journalRecovery.ts`** (~450L, boot orchestrator + public facade): keeps `recoverJournal`, decomposed `settle` (extract `classifyRecords`, `classifyChats`, `classifyOrders`, `commitInstallations`), `settleRead`, `retryRead` (stopping on restore-halt admission error!), `prepare`/`install`/`recordHolds`, and re-exports all 11 existing public symbols.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `settle`'s classify -> `moveToDrafts` -> `listDrafts` -> synchronous `install` (`rank` order) -> `journal.release` sequence inside one orchestrator so nothing ever installs before its draft move commits or releases before adoption completes.
  - Keep `applyRecoveryDraft` -> `writeRecoveryDraft` -> `attempt.confirm` / `onAnswer` / `recordAnswer` retry-fencing contract intact in one module (`recoveryApply.ts`) so `retryVersion` and `partial` remain coherent.
  - Keep `draftOutcome` and `applyChatOps` colocated in `recoveryApply.ts` (or sharing a single typed op-plan helper) so confirmation-question rules never silently drift from actual writes.
- **Proposed File & Directory Structure**:
  ```text
  src/ts/storage/
    journalRecovery.ts       # Boot recovery orchestrator (decomposed settle) + public facade (~450L)
    recoveryDecisions.ts     # Pure classifiers, validators, holds predicates, HypaV3 walk (~760L)
    recoveryChatMerge.ts     # Pure lore/list/HypaV3 merge helpers, explicit befores (~200L)
    recoveryDetails.ts       # UI names, details, replacement questions (src/lang, searchIndex) (~340L)
    recoveryApply.ts         # Explicit Apply, draftOutcome, applyChatOps, retry confirmation (~600L)
    chatNoticeLabels.ts      # Optional small leaf extracted from chatStore.svelte.ts (firstWords, loreLabel, refusedTitles)
  ```
- **Dependencies Before vs After**:
  - Before: `3 callers -> journalRecovery.ts (34 imports, 124-file any-edge SCC) -> { shared/*, src/lang, chatStore, resourceSync, searchIndex (dyn), composerDrafts (dyn), ... }`
  - After:
    - `recoveryDecisions.ts -> { shared/*, chatExpectation }` (zero stores, zero `src/lang`, zero SCC!)
    - `recoveryChatMerge.ts -> { shared/*, draftJournal types, chatExpectation }` (pure leaf!)
    - `recoveryDetails.ts -> { recoveryDecisions, recoveryChatMerge, chatNoticeLabels, src/lang, searchIndex (dyn), ... }`
    - `recoveryApply.ts -> { recoveryDecisions, recoveryChatMerge, recoveryDetails, chatStore, resourceSync, composerDrafts (dyn), ... }`
    - `journalRecovery.ts -> { recoveryDecisions, recoveryChatMerge, recoveryDetails, recoveryApply, ... }` (re-exports all 11 public APIs)
- **Circular Dependency Prevention Strategy**: Pure layers (`recoveryDecisions`, `recoveryChatMerge`) import zero stores and zero `src/lang`. Only `recoveryApply.ts` and `recoveryDetails.ts` carry the dynamic imports (`composerDrafts.svelte`, `searchIndex`), keeping `recoveryDecisions`/`recoveryChatMerge`/`journalRecovery` free of static value cycles. `chatNoticeLabels.ts` breaks the UI-formatting tie to `chatStore.svelte.ts`.
- **Preserving Existing Public APIs**: `journalRecovery.ts` re-exports all 11 current exports (`decideRecordRecovery`, `decideChatOpsRecovery`, `decideUnsentChatRecovery`, `decideChatRecovery`, `decideOrderRecovery`, `recoveryDraftReplacements`, `recoveryDraftDetails`, `replayedHypaV3Data`, `type RecoveryApplyAttempt`, `applyRecoveryDraft`, `recoverJournal`). Zero changes needed in `bootstrap.ts`, `RecoveryDrafts.svelte`, or `recoveryDrafts.svelte.ts`.
- **Phased Extraction Sequence**:
  1. **Eliminate `draftBefores` WeakMap** inside `journalRecovery.ts`: have `draftChat` return `befores: Map<ChatOp, JournalBefore>` and thread it into `applyChatOps`, `draftOutcome`, `staleHypaV3Data`, and `chatReplacements`. Add unit guard for `retryRead` on permanent admission refusal + `__proto__` checks in `validRecoveryOp` (`merge`/`mergeUnset`/`patchLore`).
  2. **Extract `recoveryChatMerge.ts` & `recoveryDecisions.ts`** (pure, high-ROI, zero store/i18n risk; add direct unit tests for `decideChatOpsRecovery`, `chatHolds`, `validRecoveryOp`).
  3. **Extract `recoveryDetails.ts`** (separates 29x/23x `src/lang` churn away from recovery logic!) and optionally `chatNoticeLabels.ts` from `chatStore.svelte.ts` (note: coordinate with any active `chatStore.svelte.ts` work).
  4. **Extract `recoveryApply.ts`** and split `writeRecoveryDraft` into `stageRecordApply`/`stageOrderApply`/`stageChatApply`/`confirmRecoverySave`.
  5. **Decompose `settle` inside `journalRecovery.ts`** into `classifyRecords`, `classifyChats`, `classifyOrders`, `commitInstallations` (no behavior change, cutting max cyc from 101 to ~25–30 per function!).
- **Tests to Reinforce Beforehand**:
  - Expand `src/ts/storage/tests/journalRecovery.test.ts` (currently only 13 cases) with direct table-driven unit tests for `validRecoveryOp` (incl. `__proto__` in `merge`/`mergeUnset`/`patchLore`), `decideChatOpsRecovery`, `chatHolds`, `decideOrderRecovery`, and `mergeChatLists` with explicit `befores`.
  - Add a test pinning `retryRead` stopping (or backing off cleanly) when `assertSaveAdmission` permanently fails after restore halt.
  - Add a focused test for `writeRecoveryDraft` partial `onAnswer` firing before `flushResources` resolves while another key holds the flush.
- **Phase-by-Phase Verification Methods**:
  - `pnpm check:changed`
  - `pnpm --silent test:agent journalRecovery bootstrap.journalRecovery bootstrap.restoreSnapshot RecoveryDrafts resourceSyncChats.conflicts DefaultChatScreen.drafts DefaultChatScreen.unsentText`
  - `pnpm --silent test:agent --changed`
  - `pnpm check:tests` (if adding test files) & `pnpm check:docs` (update `draft-recovery.md` Files section with new paths).
- **Anticipated Side Effects & Rollback Procedures**: Coordinate Phase 1–2 with `draftJournal.ts` extraction (16x co-change!) by keeping `draftJournal.ts` facade exports stable. `draftBefores` removal touches ~6 internal signatures; a single missed parameter would break compilation under strict TypeScript (`pnpm check:changed`), eliminating silent runtime loss. Each phase is an independently revertible PR.
- **Tradeoffs / Drawbacks of Separation**: Splits 1 file into 5 (+ optional `chatNoticeLabels.ts`), adding module hops when tracing a recovery draft from boot -> details -> Apply. Threading `befores` explicitly adds one parameter to ~5 internal functions — strictly better than hidden WeakMap state.
- **Expected Agent Efficiency Gains** `[E]`: Pure decision/validator tasks drop from 36.5k tokens to ~9–10k (**~73% reduction**); UI/copy/replacement-question tasks (`29x`/`23x` with `en.ts`/`ko.ts`) drop to ~4–5k (**~86% reduction**); boot orchestration drops to ~6k (**~84% reduction**).

### 11. Scoring Breakdown

| Dimension           | Category                       |     Max |  Score | Confidence | Evidence-based Rationale                                                                                                                                                                                                   |
| ------------------- | ------------------------------ | ------: | -----: | :--------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | Responsibility entanglement    |      25 |     18 |    High    | `[M]` 5 distinct concerns (pure decisions, record merge, UI labels/`src/lang`, Apply engine, boot orchestrator) interleaved (`L173-2903`).                                                                                 |
| Necessity           | Change frequency & growth rate |      20 |     18 |    High    | `[M]` Extreme churn: `90d=59c`, `30d=37c`, **`100c=7c`**, `net30d=+1,163`, last `2026-12-25`.                                                                                                                              |
| Necessity           | Function complexity            |      15 |     12 |    High    | `[M]` `settle` `310L` cyc=101/cog=179(dossier)/186(TS AST), **7 fns >100L**, `avgCyclomatic=10.72` (`decideChatOpsRecovery` cyc=88/cog=169, `applyChatOps` cyc=73/cog=149, `writeRecoveryDraft` 270L incl cyc=91/cog=194). |
| Necessity           | Dependencies & coupling        |      15 |     12 |    High    | `[M]` `fanOut=34` (31 value), `cochangeDistinct90d=259`, 124-file `inAnyEdgeSCC`, hidden `draftBefores` WeakMap, UI helpers imported from `chatStore.svelte.ts`.                                                           |
| Necessity           | Agent navigation cost          |      15 |     10 |    High    | `[E]` `36,516` tokens; 5 interleaved concerns + hidden WeakMap + `settle` 310L closure + `src/lang` copy churn sharing the file.                                                                                           |
| Necessity           | File size                      |      10 |      5 |    High    | `[M]` `2,903` lines (band 2,500–2,999).                                                                                                                                                                                    |
| **Necessity Total** |                                | **100** | **75** |  **High**  | `18 + 18 + 12 + 12 + 10 + 5`                                                                                                                                                                                               |
| Risk                | Data consistency & loss risk   |      25 |     24 |    High    | `[M]` Boot crash recovery & explicit Apply engine; bugs permanently settle unsaved edits, lose `hypaV3Data`, or overwrite newer server edits.                                                                              |
| Risk                | Shared state & side effects    |      20 |     10 |    High    | `[M]` Only 1 mutable module binding (`draftBefores:1240` WeakMap; `ids:265` is a pure predicate, 3 Sets immutable), but orchestrates broad store/i18n/journal/timer side effects.                                          |
| Risk                | Lack of tests                  |      20 |      6 |    High    | `[M]` 10 direct test files (12,851L, 326 cases), mostly integration harnesses; `journalRecovery.test.ts` has only 13 unit cases; `retryRead`/restore-halt & `merge` `__proto__` gaps; runtime coverage unmeasured.         |
| Risk                | Async & order dependencies     |      15 |     14 |    High    | `[M]` 15 `async`/49 `await`, 5 s deadline + `active` guards, `pinChat`, deferred `settleRead` + exponential `retryRead`, `onAnswer`/`recordAnswer` retry-version barriers, strict `rank` install order.                    |
| Risk                | Impact on external APIs        |      10 |      6 |    High    | `[M]` 3 prod callers, 11 exports; governs Apply UX & format-3 retry draft transitions.                                                                                                                                     |
| Risk                | Circular dependency risk       |      10 |      4 |    High    | `[M]` Acyclic for static/all value edges, **but in 124-file `inAnyEdgeSCC`** via 2 dynamic imports + `chatStore.svelte.ts` UI helper imports.                                                                              |
| **Risk Total**      |                                | **100** | **64** |  **High**  | `24 + 10 + 6 + 14 + 6 + 4` -> **P0** (Necessity `>= 75` with active extreme churn `30d=37c`, `100c=7c`).                                                                                                                   |
