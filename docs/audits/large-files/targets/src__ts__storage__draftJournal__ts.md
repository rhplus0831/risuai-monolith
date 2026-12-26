## `src/ts/storage/draftJournal.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T2_2000to4999`
- **Verdict**: `Partial extraction`
- **Priority**: `P2`
- **Necessity**: **62 / 100** | **Risk**: **65 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                                    |                Value |  Tag  | Source / Notes                                                                                                                                                                |
| ----------------------------------------- | -------------------: | :---: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Total lines                               |                2,917 | `[M]` | dossier `metrics.totalLines`                                                                                                                                                  |
| Code / Comment / Blank                    |     2,741 / 146 / 30 | `[M]` | dossier `metrics`                                                                                                                                                             |
| Bytes                                     |              137,046 | `[M]` | dossier `metrics.bytes`                                                                                                                                                       |
| Est. tokens (`bytes / 4`)                 |               34,262 | `[E]` | dossier `metrics.estTokensChars4`                                                                                                                                             |
| Named functions / All callables           |            134 / 279 | `[M]` | dossier `metrics`                                                                                                                                                             |
| Function lines (avg / p90 / max)          |    31.4 / 45 / 1,965 | `[M]` | max: `createDraftJournal` (`L946-2910`, closure factory!)                                                                                                                     |
| Functions >50 / >100 / >200 lines         |           12 / 2 / 2 | `[M]` | top-level `DraftJournal` iface 137L + `createDraftJournal` 1,965L; inside closure: `writeBatch` 301L (`withDatabase` cb 179L)                                                 |
| Max cyclomatic (top-level / hidden inner) |  44 / 77 (106 incl.) | `[M]` | top-level: `checkJournalRow` (`L429-483`); **hidden inner**: `writeBatch`'s `withDatabase` cb (`L1469-1647`, own cyc=77) / `writeBatch` (`L1356-1656`, incl cyc=106) (TS AST) |
| Avg / Sum cyclomatic                      |           3.75 / 503 | `[M]` | dossier `metrics` (outer-scoped; `createDraftJournal` incl cyc=**518** per TS AST!)                                                                                           |
| Max cognitive (top-level / hidden inner)  | 23 / 175 (331 incl.) | `[M]` | top-level: `checkJournalRow`; **hidden inner**: `writeBatch` `withDatabase` cb own cog=**175**, `writeBatch` incl=**331**, `createDraftJournal` incl=**1,327** (TS AST)       |
| Max nesting (top-level / hidden inner)    |      3 / 6 (9 incl.) | `[M]` | `writeBatch` `withDatabase` cb nest=6; `createDraftJournal` incl=9 (TS AST)                                                                                                   |
| Imports (value / type)                    |            6 (3 / 3) | `[M]` | 3 value (`shared/ids`, `collector`, `journalEligibility`), 3 type                                                                                                             |
| Exports (value / type)                    |         62 (28 / 34) | `[M]` | dossier `metrics`                                                                                                                                                             |
| Fan-in (prod / direct tests)              |               9 / 32 | `[M]` | 8 prod value + 1 type; 32,931 test lines / 916 cases                                                                                                                          |
| Module mutable bindings                   |                    1 | `[M]` | `pageJournal` (`L2912`); ~20 mutable closure bindings inside `createDraftJournal`                                                                                             |
| Async functions / `await` count           |             65 / 104 | `[M]` | dossier `metrics` (`101` awaits inside `createDraftJournal`)                                                                                                                  |
| Duplicate 8-line windows                  |                    0 | `[M]` | dossier `internalDuplicates8Line`                                                                                                                                             |

### 2. Responsibilities & Code Locations

| Responsibility                                                                        | Line Range(s)                            | Key Symbols                                                                                                                                                                                                                                                                                                                                                                                                                                         | Approx. Lines |  Tag  |
| ------------------------------------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------: | :---: |
| Constants, wire formats, row/layer/composer types, key builders & UTF-8 sizing        | `L98-404`                                | `JOURNAL_DB_NAME`, `JOURNAL_FORMAT` (1), `COMPOSER_DRAFT_FORMAT` (2), `PARTIAL_CHAT_DRAFT_FORMAT` (3), `CHAT_LIST_FIELDS`, `replacesChatList`, `besideSent`, `fileTagsOf`, `mutationKey`, `draftKey`, `composerKey`, `composerSendKey`, `isExpired`, `journalValueSize`                                                                                                                                                                             |          ~307 | `[M]` |
| Row validation, eligibility gating & `RecordBefore` slimming                          | `L406-565`                               | `checkLayerValue`, `checkLayers`, `checkJournalRow`, `checkComposerValue`, `layersEligible`, `recordKind`, `sizeOf`, `fitBefores`                                                                                                                                                                                                                                                                                                                   |          ~160 | `[M]` |
| Public TypeScript API contracts (`DraftJournal` & input/result types)                 | `L567-777`                               | `DraftJournalDeps`, `JournalWrite`, `WriteOutcome`, `DraftInput`, `ConflictDraft`, `DraftJournal`                                                                                                                                                                                                                                                                                                                                                   |          ~211 | `[M]` |
| Low-level IDB helpers & schema migration/open                                         | `L779-943`                               | `JournalFailure`, `failureReason`, `requestValue`, `eachCursor`, `inTransaction`, `schemaComplete`, `createMissing`, `openOnce`, `openJournalDatabase`                                                                                                                                                                                                                                                                                              |          ~165 | `[M]` |
| `createDraftJournal` — Connection, Web Locks, `seed`, `start`, `close`, tracking      | `L946-1227`, `L2835-2868`                | `connection`, `tracked`, `afterStart`, `withDatabase`, `readTabId`, `claimOwner`, `seed`, `start`, `close`                                                                                                                                                                                                                                                                                                                                          |          ~316 | `[M]` |
| `createDraftJournal` — Mutation journal & budget/eviction engine                      | `L1230-1968`                             | `applyWrite`, `totalSize`, `evict`, `prepareEviction`, `writeBatch` (301L!), `trimThrough`, `fenceRemoval`, `prepareRemovals`, `removeRows`, `readOwn`, `draftOf`, `filedDraft`, `transfer`, `adoptOrphans`, `moveToDrafts`, `release`                                                                                                                                                                                                              |          ~739 | `[M]` |
| `createDraftJournal` — Recovery drafts & format-3 partial-chat retry store            | `L1970-2119`, `L2165-2229`               | `fitsNewDraft`, `putDraft`, `readChatDraftRetry`, `saveChatDraftRetry`, `editorIsOpen`, `listDrafts`, `removeDraft`                                                                                                                                                                                                                                                                                                                                 |          ~215 | `[M]` |
| `createDraftJournal` — Composer drafts, send hand-off, editor texts & memory fallback | `L2033-2051`, `L2121-2162`, `L2231-2833` | `handoffs`, `memoryDrafts`, `recoveryOf`, `listComposerValues`, `restoreComposerDraft`, `readComposerRow`, `readComposer`, `storedComposer`, `recheckComposer`, `readComposerSend`, `putComposer`, `fileDraft`, `fileComposer`, `putComposerSend`, `updateComposerRequest`, `putEditorText`, `settleComposerSend`, `composerTransaction`, `composerRow`, `putComposerRow`, `matchesComposer`, `removeComposer`, `removeComposersOf`, `purgeExpired` |          ~664 | `[M]` |
| Singleton factory wrapper                                                             | `L2912-2917`                             | `pageJournal`, `pageDraftJournal`                                                                                                                                                                                                                                                                                                                                                                                                                   |            ~6 | `[M]` |

`[J]` Notice the **AST blindspot**: the dossier reports `maxCyclomatic=44` / `maxCognitive=23`, completely hiding the true hot core inside `createDraftJournal` (`L946-2910`):

- `writeBatch` (`L1356-1656`, 301L): `items.map` callback (`L1396-1446`, 51L, cyc=17, cog=23), `tracked` callback (`L1465-1655`, 191L), **`withDatabase("readwrite", async (store) => ...)` callback (`L1469-1647`, 179L, own cyc=77, cog=175, nest=6, await=8)**.
- `putComposerSend` (`L2480-2558`, 79L, own cyc=21 / incl=35, cog=46, await=7; `composerTransaction` cb `L2503-2546`, cyc=15, cog=18).
- `putComposer` (`L2364-2448`, 85L, own cyc=5 / incl=33, cog=53, await=5; `composerTransaction` cb `L2377-2433`, incl cyc=22).
- `restoreComposerDraft` (`L2231-2283`, 53L, incl cyc=24, cog=35; `composerTransaction` cb `L2252-2280`, cyc=16).
- `updateComposerRequest` (`L2560-2593`, 34L, incl cyc=20, cog=31; inner `update` cyc=13).
- `moveToDrafts` (`L1881-1947`, 67L, incl cyc=20, cog=43; `withDatabase` cb `L1894-1938`, incl cyc=15).
- `applyWrite` (`L1230-1296`, 67L, own cyc=18, cog=23).
- `matchesComposer` (`L2760-2778`, 19L, own cyc=17, cog=16).
- `start` (`L1169-1227`, 59L, own cyc=17, cog=18).
- `putComposerRow` (`L2699-2741`, 43L, own cyc=14, cog=13).

### 3. Internal Call Structure & External Dependencies

- **Internal call flow** `[M]`: Both domains inside `createDraftJournal` share a narrow infrastructure core (`withDatabase`, `tracked`, `afterStart`, `totalSize`, `evict`/`prepareEviction`, `fitsNewDraft`, `report`/`reportFailure`, `tabId`, `now`, `mintId`, `locks`). Cross-talk between the mutation/draft domain and the composer domain happens in only **three** places: `listDrafts` merges `memoryDrafts` (`L2205-2209`), `removeDraft` deletes from `memoryDrafts` (`L2213, 2227`), and `listComposerValues` reads active + displaced composer rows plus `handoffs`/`memoryDrafts` (`L2121-2162`).
- **Fan-out (6 total: 3 value, 3 type)** `[M]`: `shared/ids.ts`, `src/ts/diagnostics/collector.ts`, `src/ts/storage/journalEligibility.ts` (values); `shared/chats.ts`, `shared/database.ts`, `shared/diagnostics.ts` (types). Zero external packages.
- **Fan-in (9 prod callers: 8 value, 1 type)** `[M]` — cleanly splits into two consumer clusters!
  - **Mutation / Recovery cluster**: `resourceSync.svelte.ts`, `chatStore.svelte.ts`, `journalRecovery.ts`, `recoveryDrafts.svelte.ts`, `chatExpectation.ts` (type-only).
  - **Composer / Editor cluster**: `composerDrafts.svelte.ts`, `editorDraftGuard.svelte.ts`, `DefaultChatScreen.svelte` (`pageDraftJournal`), `RecoveryDrafts.svelte` (`fileTagsOf`, `JOURNAL_ENTRY_TTL_MS`, types).
- **Cycles** `[M]`: **Completely acyclic** — `inValueStaticSCC: []`, `inValueAllSCC: []`, `inAnyEdgeSCC: []`.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level state**: Only 1 mutable binding — `pageJournal` (`L2912`) `[M]`.
- **Closure-captured mutable state inside `createDraftJournal`** (`~20` bindings) `[M]`:
  - Lifecycle/connection (12): `enabled:956`, `closed:958`, `ended:960`, `tabId:961`, `counter:962`, `db:963`, `opening:964`, `blocked:965`, `started:966`, `closing:967`, `releaseOwner:968`, `ownerHeld:969`.
  - Concurrency/fencing (5): `recoverAborts:970` (Set), `inFlight:971` (Set), `transactions:972` (Map), `fences:974` (Map), `reserved:976` (Set), `yielding:978` (`18` so far!).
  - Composer in-memory fallback (2): `handoffs:2034` (Map), `memoryDrafts:2035` (Map).
  - Total: **20 mutable closure bindings** (zero Svelte runes — pure TS).
- **Side effects** `[M]`: IndexedDB (`globalThis.indexedDB`, 11 DOM/storage indicators), Web Locks (`navigator.locks`), `sessionStorage` (`risu-journal-tab`), `setTimeout`/`clearTimeout` (4 timer calls), `AbortController`, `console.warn` (1 call, `L987`), 36 `try/catch` blocks, `structuredClone`, `recordClientEvent` diagnostics.
- **Ownership** `[M]`: Only `resourceSync.svelte.ts` writes mutation rows; `journalRecovery.ts` adopts, moves, releases, and yields reservations; `composerDrafts.svelte.ts` and `editorDraftGuard.svelte.ts` drive composer/editor rows.
- **Codepoint verification**: `removeComposersOf` (`L2802`) uses literal `U+FFFF` (matching the `\uffff` upper range bound used in `prepareEviction`, `listDrafts`, `listComposerValues`, and `purgeExpired` — verified via codepoint inspection; not a replacement-character bug).

### 5. Async Processing, Execution Order & Data Consistency

- **65 `async` functions, 104 `await`s** `[M]`, implementing a crash-recovery & cross-tab durability protocol:
  - **IDB transaction commit barrier (`inTransaction`, `L821-857`)**: only IndexedDB requests may be awaited inside transactions so browsers do not auto-commit early; `Promise.all([work, done])` waits for `tx.oncomplete` before returning, and `tx.abort()` fires on error or `timeoutMs`.
  - **Cross-tab ownership (Web Locks, `L1099-1121`, `L1169-1227`, `L1817-1879`)**: `risu-journal-owner:<tabId>` held for the page's life (up to `MAX_CLAIM_ATTEMPTS = 3` mints on refusal for duplicated tabs); `adoptOrphans` acquires `JOURNAL_RECOVER_LOCK` (with `recoverTimeoutMs`, timer cleared once lock granted at `L1827`) and probes each other tab's owner lock with `ifAvailable: true` before transferring rows.
  - **Note on `start()` when `closed` flips mid-claim** (`L1208-1210`): releases owner lock cleanly without nulling `releaseOwner` (benign because `closed` stops admission), and `seed(tabId === savedId)` (`L1123-1167`) clears stale `tabId` from old sending composer rows when reclaiming a tab id.
  - **Per-layer monotonic version fences & reservation hand-off**: `fences` prevents late writes from resurrecting acknowledged layers; `reserved` protects recovery rows until `release` or `yieldReserved` (`L1545`: `takesOver = yielding && !unknown && reserved.has(key) && replacements.has(key)`), and `reserved.delete(key)` runs **only after transaction commit** (`L1635`).
  - **Atomic budget & rollback in `writeBatch` (`L1356-1656`)**: `preparedDrafts` and `prepared` are `structuredClone`d synchronously at call time (preventing caller mutation while IDB opens). Same-key removals paired with a replacement are deferred (`L1455`) and rolled back if the replacement hits `tooLarge`/`budget` (`L1596-1600`). Uncloneable drafts fail alone without blocking cleanup or other drafts (`L1372-1393`). `fitBefores` strips `RecordBefore` patches before rejecting a row for size.
  - **Read-outside-transaction locking**: `readComposerRow` (`L2285-2308`) probes another tab's owner lock _outside_ IndexedDB, then re-reads the row to prevent lock-vs-settle races. `listDrafts` (`L2195-2197`) calls `locks!.query()` rather than acquiring locks so it never hides a closed page's editor text from another concurrent listing.
  - **`close()` drain & abort (`L2835-2868`)**: synchronously sets `closed = true`, `enabled = false`, aborts `recoverAborts`, races `Promise.allSettled([started, ...inFlight])` against `openTimeoutMs`, then sets `ended = true`, aborts remaining transactions, closes `db`, releases the owner lock, and waits on `ownerHeld`.
  - **Subtle format note**: `moveToDrafts` (`L1928`) sets `kept.size = journalValueSize(kept)` rather than `sizeOf(kept)` (which zeros `size` first). Functionally identical (both count a number as 8 bytes), just inconsistent with the rest of the module.
  - **3 persisted formats**: `JOURNAL_FORMAT = 1`, `COMPOSER_DRAFT_FORMAT = 2` (adds `draft`/`sent`), `PARTIAL_CHAT_DRAFT_FORMAT = 3` (adds `retryVersion`/`retry`). Unknown formats/shapes are **preserved untouched** (never overwritten, moved, or evicted).

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git stats** `[M]` (dossier `git`, last commit `2026-12-25T23:16:54+09:00` `fb62a2e80`):
  - **30d**: `26` commits, `+987 / -483` (net `+504`, churn `1,470`).
  - **90d**: `40` commits, `+3,746 / -829` (net `+2,917`, churn `4,575`).
  - **Last 100 repo commits**: `5` commits, `+109 / -85` (net `+24`, churn `194`).
  - **Distinct co-changed files (90d)**: `80`.
- **Top co-changed files (90d)** `[M]`: `docs/structure/draft-recovery.md` (22), `src/ts/storage/tests/draftJournal.test.ts` (20), `src/ts/storage/journalRecovery.ts` (16), `src/ts/process/composerDrafts.svelte.ts` (15), `src/ts/process/composerDrafts.test.ts` (15), `src/ts/storage/resourceSync.svelte.ts` (12), `src/lib/Others/RecoveryDrafts.test.ts` (12), `src/ts/bootstrap.journalRecovery.test.ts` (10), `resourceSyncJournal.test.ts` (9), `recoveryDrafts.svelte.ts` (9), `chatStore.svelte.ts` (9), `docs/structure/persistence.md` (9).
- `[J]` Co-change counts prove the **two-domain contention**: the top recent commits (`fb62a2e80`, `094d1a84f`, `6ea6a3ddc`) are composer UX fixes sharing the exact same file with mutation recovery (`journalRecovery.ts` 16x, `resourceSync.svelte.ts` 12x).

### 7. Duplication, Dead Code & Over-Abstraction

- **`unreferencedPrivateTopLevel`** `[M]`: `[]` (none).
- **`internalDuplicates8Line`** `[M]`: `0` repeated 8-line windows.
- **Minor inconsistencies / duplication** `[M]`:
  - `moveToDrafts` (`L1928`) uses `journalValueSize(kept)` instead of `sizeOf(kept)`.
  - `composerRow` / `draftOf` / `applyWrite` all repeat row-base construction + `row.size = sizeOf(row)`.
  - `draftKey(id)` + `checkJournalRow` checks are duplicated across `readChatDraftRetry`, `saveChatDraftRetry`, `removeDraft`, `writeBatch`, `moveToDrafts`, `release`, `restoreComposerDraft` — understandable inside raw IDB callbacks, though `readValidComposerRow` / `readValidDraftRow` helpers would tighten `writeBatch` and `composer` code.
  - `createDraftJournal` is not over-abstracted; rather it is **under-decomposed** (a 1,965L closure mixing two consumer domains + low-level DB/lock plumbing).

### 8. Test Coverage & Regression Risks

- **Direct importing tests** `[M]`: **32 test files**, `32,931` total lines, `916` test cases (dossier `dependencies`). Key dedicated files verified directly:
  - `src/ts/storage/tests/draftJournal.test.ts`: 2,198L, 56 `it/test` matches (uses `fake-indexeddb`, `fakeLockManager`, injected clock, fake timers)
  - `src/ts/storage/tests/draftJournal.durability.test.ts`: 505L, 19 `it/test` matches
  - `src/ts/storage/tests/resourceSyncJournal.test.ts`: 1,990L, 45 cases
  - `src/ts/process/composerDrafts.test.ts`: 1,903L, 62 cases + `composerDrafts.closedScreen.test.ts`: 1,037L, 32 cases
  - `src/ts/bootstrap.journalRecovery.chats.test.ts`: 2,436L, 57 cases (type-only import) + `bootstrap.journalRecovery.test.ts`: 1,615L, 38 cases
  - `src/lib/Others/RecoveryDrafts.test.ts`: 2,499L, 71 cases
  - Quick `rg` across `draftJournal.test.ts` and `draftJournal.durability.test.ts` found **42 hits** across `removeComposersOf`, `yieldReserved`, `saveChatDraftRetry`, `putEditorText`, `listComposerValues`, `uncloneable`, `VersionError`, `budget`.
- **Runtime line/branch coverage**: **Not measured** (no coverage run in scope).
- **Known untested/risky gaps** `[M]` (confirmed in `docs/structure/draft-recovery.md:353-355` & `Limitations`):
  - Pending writes across a real browser back/forward cache return (`bfcache`) are not tested automatically (`runBfcache` navigates after flush).
  - Unload loss of IDB writes started in `pagehide` is a known browser limitation.
  - `writeBatch`'s 179L `withDatabase` callback combines draft retries, eviction, takeover-displacement, rollback on `budgetSkipped`, uncloneable trimming, and `reserved` release in one monolithic loop — hard to reason about edge intersections (e.g. mixed `uncloneable` + deferred removal + `takesOver` + `displaced` on the same key).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. tokens** `[E]`: `34,262` tokens (`bytes/4`), ~4 read windows. Because `createDraftJournal` spans `L946-2910` (1,965L), locating any inner method forces jumping across the whole closure, and both composer and mutation agents must inspect shared state (`handoffs`, `memoryDrafts`, `fences`, `reserved`, `evict`).
- **Owning guide checked**: `docs/structure/draft-recovery.md` (35,456 bytes, read via `node util/docsRead.mjs draft-recovery ...`).
- **Concrete guide accuracy findings** `[M]`:
  1. `draft-recovery.md:13` lists `draftJournal.ts` symbols as "`createDraftJournal`, `pageDraftJournal`, `DraftJournal`, `JournalBefore`, `JournalChatOp`, `checkComposerValue`" — **`checkComposerValue` (`L489`) is private (not exported)**.
  2. Otherwise, `draft-recovery.md` is remarkably thorough and accurate on format numbers (1/2/3), `writeBatch` rollback/budget semantics, `yieldReserved`, `editorIsOpen`, `listComposerValues`, and `bfcache` caveats.
- **Navigation friction** `[J]`: High — mutation-sync edits and composer-UX edits share one 1,965L closure with hidden inner complexity (`writeBatch` cyc=106 incl / cog=331 incl), while `draft-recovery.md` splits Flow prose accurately across `Journal store`, `Journal writes`, `Composer API`, and `Split confirmation`.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: **`Partial extraction` (P2 — upfront design before active edits compound)**. High active churn (`30d=26c`, `100c=5c`), high risk (`65/100`), 3 persisted formats, and extreme hidden inner complexity inside `writeBatch` justify decomposing `createDraftJournal` into cohesive internal modules sharing a tiny private journal core — while keeping `draftJournal.ts` as the single stable facade and keeping `inTransaction` commit barriers intact.
- **Extractable Units**:
  1. `src/ts/storage/draftJournalSchema.ts` (~470L, pure, zero IDB/locks): constants, formats 1/2/3, types (`JournalWrite`, `DraftEntry`, `ComposerValue`, etc.), key builders, `besideSent`, `fileTagsOf`, `replacesChatList`, `journalValueSize`, `checkJournalRow`, `checkComposerValue`, `layersEligible`, `fitBefores`, `sizeOf`.
  2. `src/ts/storage/draftJournalDb.ts` (~350L): `JournalFailure`, `failureReason`, `requestValue`, `eachCursor`, `inTransaction`, `openJournalDatabase`, `schemaComplete`, `createMissing`, plus `createJournalCore(deps)` holding `connection`, `tracked`, `afterStart`, `withDatabase`, `claimOwner`, `totalSize`, `prepareEviction`, `evict`, `fitsNewDraft`, `report`/`reportFailure`, `close`, and shared `tabId`/`counter`/`reserved`/`fences`/`memoryDrafts` accessors.
  3. `src/ts/storage/draftJournalComposer.ts` (~650L): `createComposerJournal(core)` owning `handoffs`, `memoryDrafts` (injected into `core` hooks for `listDrafts`/`removeDraft` or kept on `core`), `listComposerValues`, `restoreComposerDraft`, `readComposerRow`, `readComposer`, `storedComposer`, `recheckComposer`, `readComposerSend`, `putComposer`, `fileDraft`, `fileComposer`, `putComposerSend`, `updateComposerRequest`, `putEditorText`, `settleComposerSend`, `composerTransaction`, `composerRow`, `putComposerRow`, `matchesComposer`, `removeComposer`, `removeComposersOf`.
  4. Decompose `writeBatch` (`L1356-1656`) **inside** `draftJournal.ts` (or `draftJournalMutations.ts`) into 3 cohesive stages: `prepareWriteBatch` (sync clone/eligibility/fencing), `stageConflictDrafts` (inside tx), and `applyMutationGroup` (inside tx — per-key staging, rollback on `budgetSkipped`, `takesOver`/`displaced`).
- **Parts That Must NOT Be Separated (& Why)**:
  - Never split a single IndexedDB transaction body across async service calls that could `await` a non-IDB promise (breaks IDB auto-commit barrier!).
  - Keep `writeBatch` drafts + removals + mutation writes + `takesOver` displacement inside **one** `withDatabase("readwrite", ...)` transaction.
  - Keep `putComposerSend` (displace previous hand-off + delete consumed draft + write new hand-off + fallback draft) and `putComposer` (`unseen` move + `takeOver` delete) atomic in **one** transaction each.
  - Keep `close()` drain/abort/lock-release lifecycle together in `draftJournalDb.ts`.
  - Keep format 1/2/3 constants, `JOURNAL_DB_NAME`, store/index names, lock names, and `JOURNAL_TAB_KEY` unchanged.
- **Proposed File & Directory Structure**:
  ```text
  src/ts/storage/
    draftJournal.ts          # Facade re-exporting schema/types + createDraftJournal & pageDraftJournal (~100L + mutation/draft engine ~700L, OR pure facade ~120L)
    draftJournalSchema.ts    # Pure constants, types, key builders, UTF-8 sizing, row validators (~470L)
    draftJournalDb.ts        # IDB open/migrate, inTransaction, Web Locks, eviction/budget core (~350L)
    draftJournalComposer.ts  # Composer drafts, send hand-offs, editor texts, memory fallback (~650L)
  ```
- **Dependencies Before vs After**:
  - Before: `9 prod callers -> draftJournal.ts -> { shared/ids, collector, journalEligibility }`
  - After: `9 prod callers -> draftJournal.ts (unchanged public API) -> { draftJournalSchema, draftJournalDb, draftJournalComposer }`; `draftJournalDb -> draftJournalSchema`; `draftJournalComposer -> { draftJournalSchema, draftJournalDb }`. Strictly layered DAG.
- **Circular Dependency Prevention Strategy**: `draftJournalSchema` is a pure leaf; `draftJournalDb` imports only `draftJournalSchema` (+ `shared/ids`, `collector`); `draftJournalComposer` imports types/helpers from `Schema` and receives `JournalCore` by parameter. Zero `.svelte.ts` / rune files needed.
- **Preserving Existing Public APIs**: `draftJournal.ts` re-exports all 62 public value/type exports unchanged; `pageDraftJournal()` keeps singleton semantics. Zero caller edits required initially (later optional: `composerDrafts.svelte.ts` can import types from `draftJournalSchema.ts` if desired).
- **Phased Extraction Sequence**:
  1. Fix `draft-recovery.md:13` (`checkComposerValue` is private) and normalize `moveToDrafts:1928` (`sizeOf(kept)`).
  2. Extract `draftJournalSchema.ts` (pure, zero behavioral change; re-export everything from `draftJournal.ts`).
  3. Extract `draftJournalDb.ts` (IDB open/migrate + `inTransaction` + eviction/budget helpers).
  4. Decompose `writeBatch` (`L1356-1656`) into `prepareWriteBatch`, `stageConflictDrafts`, and `applyMutationGroup` without changing transaction boundaries (no extra non-IDB `await`s!).
  5. Extract `draftJournalComposer.ts` (`createComposerJournal(core)`), separating composer UX churn from mutation-journal churn.
- **Tests to Reinforce Beforehand**:
  - Add a focused test in `draftJournal.durability.test.ts` covering combined `uncloneable` + deferred removal + `takesOver` + `displaced` on one key inside a single `writeBatch` call, confirming rollback leaves the reserved row intact.
  - Add a test confirming `start()` when `close()` fires mid-`claimOwner` releases the Web Lock cleanly.
  - Keep `draftJournal.test.ts` and `draftJournal.durability.test.ts` green across every step.
- **Phase-by-Phase Verification Methods**:
  - `pnpm check:changed`
  - `pnpm --silent test:agent draftJournal editorDraftGuard journalEligibility journalRecovery resourceSyncJournal RecoveryDrafts bootstrap.journalRecovery composerDrafts`
  - `pnpm --silent test:agent --changed`
  - `pnpm check:docs` (for `draft-recovery.md` updates)
- **Anticipated Side Effects & Rollback Procedures**: If any helper mistakenly introduces an extra `await` wrapping a non-IDB promise inside `inTransaction`, browsers will throw `TransactionInactiveError` or commit prematurely — caught immediately by `draftJournal.durability.test.ts` and `fake-indexeddb`. Roll back any individual phase via `git revert` with zero schema/data migration needed.
- **Tradeoffs / Drawbacks of Separation**: Extra internal `JournalCore` interface (~25–40L of type plumbing) and cross-file hops for `listDrafts`/`removeDraft`/`listComposerValues` interacting with `memoryDrafts`; slightly more imports inside `src/ts/storage/`.
- **Expected Agent Efficiency Gains** `[E]`: Composer UX tasks (`15` co-changes with `composerDrafts.svelte.ts`) only read `draftJournalComposer.ts` (~8–9k tokens vs 34.3k, **~74% reduction**); mutation/sync tasks read `draftJournal.ts` (~10–12k tokens, **~65% reduction**); pure type/schema lookups read `draftJournalSchema.ts` (~5k tokens, **~85% reduction**).

### 11. Scoring Breakdown

| Dimension           | Category                       |     Max |  Score | Confidence | Evidence-based Rationale                                                                                                                                                                                                                          |
| ------------------- | ------------------------------ | ------: | -----: | :--------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity           | Responsibility entanglement    |      25 |     16 |    High    | `[M]` 5 concerns (schema/validation, IDB/Web Locks lifecycle, mutation journal, format-3 drafts, composer/editor hand-off) in one 1,965L closure.                                                                                                 |
| Necessity           | Change frequency & growth rate |      20 |     14 |    High    | `[M]` High churn (`90d=40c`, `30d=26c`, `100c=5c`, `net30d=+504`, last `2026-12-25`).                                                                                                                                                             |
| Necessity           | Function complexity            |      15 |     12 |    High    | `[M]` Hidden inner complexity in `createDraftJournal` (1,965L closure): `writeBatch` `withDatabase` cb `179L` cyc=77/cog=175 (`writeBatch` incl cyc=106/cog=331), `putComposerSend` incl=35, `putComposer` incl=33 (+1 for >1,900L closure span). |
| Necessity           | Dependencies & coupling        |      15 |      6 |    High    | `[M]` Low fan-out (6) and fan-in (9), acyclic, **but `cochangeDistinct90d=80`** (>=40 -> band 6–9).                                                                                                                                               |
| Necessity           | Agent navigation cost          |      15 |      9 |    High    | `[E]` `34,262` tokens; 1,965L single closure interleaving mutation & composer concerns; AST/top-level metrics mask `writeBatch`.                                                                                                                  |
| Necessity           | File size                      |      10 |      5 |    High    | `[M]` `2,917` lines (band 2,500–2,999).                                                                                                                                                                                                           |
| **Necessity Total** |                                | **100** | **62** |  **High**  | `16 + 14 + 12 + 6 + 9 + 5`                                                                                                                                                                                                                        |
| Risk                | Data consistency & loss risk   |      25 |     24 |    High    | `[M]` Primary durable crash-recovery journal & send hand-off store; fence/eviction/tx bugs lose or resurrect user edits.                                                                                                                          |
| Risk                | Shared state & side effects    |      20 |     14 |    High    | `[M]` 1 module `let` + **20 closure mutable bindings** + IndexedDB, Web Locks, `sessionStorage`, 4 timers, `AbortController`, 36 `try/catch`.                                                                                                     |
| Risk                | Lack of tests                  |      20 |      4 |    High    | `[M]` 32 direct test files (32,931L, 916 cases, `fake-indexeddb` + `fakeLockManager`); minor gaps (bfcache live writes, runtime coverage unmeasured).                                                                                             |
| Risk                | Async & order dependencies     |      15 |     14 |    High    | `[M]` 65 `async` / 104 `await`, cross-tab Web Locks, IDB commit barriers, monotonic fences, `reserved`/`yieldReserved`, `close()` drain race.                                                                                                     |
| Risk                | Impact on external APIs        |      10 |      8 |    High    | `[M]` 62 exports, 3 persisted IDB row formats (`1`, `2`, `3`), cross-tab lock/`sessionStorage`/DB schema contract.                                                                                                                                |
| Risk                | Circular dependency risk       |      10 |      1 |    High    | `[M]` Acyclic (`inValueStaticSCC=[]`, `inValueAllSCC=[]`, `inAnyEdgeSCC=[]`).                                                                                                                                                                     |
| **Risk Total**      |                                | **100** | **65** |  **High**  | `24 + 14 + 4 + 14 + 8 + 1` -> **P2** (Necessity 50–64 AND Risk >= 55).                                                                                                                                                                            |
