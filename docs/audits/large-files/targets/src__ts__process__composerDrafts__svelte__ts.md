## `src/ts/process/composerDrafts.svelte.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Partial extraction`
- **Priority**: `P2`
- **Necessity**: **62 / 100** | **Risk**: **61 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

Baseline commit `433a985e0d7ed342f3b24d31fbf9d1e139870ec7` (dossier + direct file reads).

| Metric                          | Value                                                                                                                                                                                               | Tag           |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Total lines                     | 1,147 (`code`: 1,052, `comment`: 85, `blank`: 10)                                                                                                                                                   | `[M]`         |
| Bytes / est. tokens (`bytes/4`) | 53,253 bytes / ~13,314 tokens                                                                                                                                                                       | `[M]` / `[E]` |
| Callables / named functions     | 117 callables / 82 named functions                                                                                                                                                                  | `[M]`         |
| Max function length             | `createComposer` — 812L factory wrapper (`L336–1147`); largest leaf inner fn: `restore` — 140L (`L778–917`); >50L: 4 (`createComposer`, `restore`, `view` 60L, `beginSend` 52L); >100L: 2; >200L: 1 | `[M]`         |
| Max cyclomatic complexity       | 54 (`restore`, `L778`); `createComposer` wrapper itself is 3; avg 4.33, sum 355                                                                                                                     | `[M]`         |
| Max cognitive complexity        | 83 (`restore`, `L778`)                                                                                                                                                                              | `[M]`         |
| Max nesting depth               | 4                                                                                                                                                                                                   | `[M]`         |
| Imports (value / type)          | 10 (7 value [incl. dynamic `import("../storage/recoveryDrafts.svelte")` at `L321`] / 3 type)                                                                                                        | `[M]`         |
| Exports (value / type)          | 4 value (`releaseRecoveredSend`, `hasEmptyBox`, `restoreComposerDraft`, `createComposer`) / 2 type (`ComposerDraft`, `ComposerView`)                                                                | `[M]`         |
| Fan-in (prod / test)            | 4 prod (3 val: `DefaultChatScreen.svelte`, dynamic `journalRecovery.ts`, dynamic `recoveryDrafts.svelte.ts`; 1 type: `sendDraft.ts`) / 6 test files (7,675L, 218 direct cases)                      | `[M]`         |
| Mutable / reactive bindings     | 12 module-level mutable bindings + 23 non-rune closure bindings + `live` (`ComposerState`, 4 `$state` fields) = 39 items                                                                            | `[M]`         |
| Async functions / `await` count | 14 async functions / 36 `await`s                                                                                                                                                                    | `[M]`         |
| Side-effect indicators          | 1 timer (`setTimeout` debounce), 4 `storageDom` (`visibilitychange`/`pagehide`/`document`/`window`), 2 `try/catch`, 0 `fetch`/`fs`/`console`                                                        | `[M]`         |
| Duplicate 8-line windows        | 0                                                                                                                                                                                                   | `[M]`         |
| Unreferenced private top-level  | 0                                                                                                                                                                                                   | `[M]`         |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                                                                                                                                                | Line Range(s) | Key Symbols                                                                                                                                                                                                                            | Approx. Lines | Tag   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Public/internal types, inlay existence checks, reactive `ComposerState`                                                                                                                                                       | `L92–127`     | `ComposerDraft`, `ComposerView`, `ComposerOptions`, `RestoreChecks`, `inlayExists`, `missingInlays`, `ComposerState`                                                                                                                   | 36            | `[M]` |
| Pure draft snapshot, landed-send remainder, box-linking & sent-message predicates                                                                                                                                             | `L129–196`    | `empty`, `snapshot`, `leftBySend`, `typedBoxes`, `goesOnWith`, `isSentText`, `refOf`, `heldMessages`, `messagesSince`                                                                                                                  | 68            | `[M]` |
| Module-level cross-remount lifecycle registry (live composers, in-flight/undurable sends, closed-screen `kept` drafts, translation `reverseDrafts`/`hookDrafts`, page visibility flush, inlay claim sources, `onChatRemoved`) | `L197–333`    | `composers`, `sending`, `sentHere`, `undurableSends`, `kept`, `updatePageHold`, `finishSendHold`, `dropKept`, `watchVisibility`, `watchJournalClaims`, `releaseRecoveredSend`, `noticeRecovery`, `hasEmptyBox`, `restoreComposerDraft` | 137           | `[M]` |
| Factory closure state, inlay claim ownership, writer stamping, unload holds, box pairs/hooks & send retry IDs                                                                                                                 | `L336–485`    | `ownDraft`, `releaseDraft`, `updateUnloadHold`, `contentText`, `remember`, `stamp`, `removed`, `rememberPutBack`, `pairOf`, `hookMark`, `linkBoxes`, `withIds`, `adoptSend`                                                            | 150           | `[M]` |
| Debounced edit tracking, journal writer & flush                                                                                                                                                                               | `L486–558`    | `cancelTimer`, `changed`, `schedule`, `write`, `persist`, `flush`                                                                                                                                                                      | 73            | `[M]` |
| Screen switching, closed-screen reclaim & reactive `ComposerView`                                                                                                                                                             | `L561–671`    | `reclaim`, `switchTo`, `view`, `at`                                                                                                                                                                                                    | 111           | `[M]` |
| Send hand-off lifecycle (`beginSend`, `settleSend`, `placeSend`)                                                                                                                                                              | `L673–776`    | `beginSend`, `settleSend`, `placeSend`                                                                                                                                                                                                 | 104           | `[M]` |
| Cross-window restore, conflict filing (`fileTyped`), `unsentText`, `replaceTaken`, `settleWaiting`                                                                                                                            | `L778–993`    | `restore`, `fileTyped`, `unsentText`, `replaceTaken`, `settleWaiting`                                                                                                                                                                  | 216           | `[M]` |
| Chat deletion fencing, explicit recovery Apply (`restoreRecovered`), `sentElsewhere` & `destroy`                                                                                                                              | `L995–1147`   | `forget`, `hasEmptyBox` (inner), `restoreRecovered`, `sentElsewhere`, `destroy`                                                                                                                                                        | 153           | `[M]` |

Spans **three** `docs/structure/` guides simultaneously: `chat-pipeline` (send/retry identity), `chat-screen` (restoring fields & reconciling edits across windows), and `draft-recovery` (journal rows, hand-off ownership & recovery drafts) `[M]`.

### 3. Internal Call Structure & External Dependencies

- **Internal call graph** `[M]`: `createComposer` (`L336–1147`) encapsulates 41 inner functions/arrows sharing 24 closure bindings and delegating to 18 top-level pure helpers and module-level registries (`missingInlays`, `empty`, `snapshot`, `leftBySend`, `goesOnWith`, `isSentText`, `refOf`, `heldMessages`, `messagesSince`, `updatePageHold`, `finishSendHold`, `dropKept`, `watchVisibility`, `watchJournalClaims`, `noticeRecovery`, `hasEmptyBox`, `restoreComposerDraft`).
- **Fan-out (10 files; 7 value, 3 type-only)** `[M]`:
  - `shared/database.ts` (type, `targetInAudit: true`), `shared/readonly.ts` (type), `src/ts/process/inputTranslation.svelte.ts` (type).
  - Value imports: `src/ts/process/files/inlays.ts`, `src/ts/process/sendDraft.ts`, `src/ts/storage/chatStore.svelte.ts` (`targetInAudit: true`), `src/ts/storage/draftJournal.ts` (`targetInAudit: true`), `src/ts/storage/resourceSync.svelte.ts` (`targetInAudit: true`), `src/ts/storage/selection.svelte.ts`, and **dynamic** `import("../storage/recoveryDrafts.svelte")` (`L321`).
  - External dep: `uuid` (`v4`).
- **Fan-in (prod)** `[M]`: `src/lib/ChatScreens/DefaultChatScreen.svelte` (static value, `sourceInAudit: true`), `src/ts/storage/journalRecovery.ts` (dynamic, `sourceInAudit: true`), `src/ts/storage/recoveryDrafts.svelte.ts` (dynamic), `src/ts/process/sendDraft.ts` (type-only).
- **SCC membership** `[M]`: Not in `inValueStaticSCC` (`[]`), **but embedded in a 106-file `inValueAllSCC`** (and 124-file `inAnyEdgeSCC`) due to the dynamic cycle with `recoveryDrafts.svelte.ts` (`L321` ↔ `recoveryDrafts` dynamically importing `composerDrafts.svelte.ts`) and `journalRecovery.ts`.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable bindings (12)** `[M]`: `composers` (`Set`), `sending` (`Map<string, Set<string>>`), `sentHere` (`Set<string | undefined>`), `undurableSends` (`Map<string, Set<string>>`), `kept` (`Map<string, KeptDraft>`), `releasePageHold`, `reverseDrafts` (`Map<string | null, ReverseDraft>`), `hookDrafts` (`Map<string, string>`), `watchingVisibility`, `journalClaimSources` (`WeakMap`), `nextJournalOwner`, `nextComposerOwner`.
- **Closure-level mutable bindings inside `createComposer` (23 + `live` with 4 `$state` fields)** `[M]`: `claimedKeys`, `live` (`ComposerState`: `$state` `input`, `draft`, `translate`, `files`), `drafts`, `dirty`, `edits`, `textRevisions`, `timers`, `lastWritten`, `observed`, `heldThen`, `writerVersions`, `untouched`, `theirs`, `unshown`, `putBack`, `reclaimed`, `writerId`, `releaseUnload`, `removedKeys`, `removedCharacters`, `reopened`, `shown`, `generation`, `destroyed`.
- **Global side effects & resource ownership** `[M]`:
  - `setInlayClaimSource("composer-journal", ..., { afterSeed: true })` registered at module evaluation (`L283–291`) without opening IndexedDB eagerly.
  - `onChatRemoved` subscription (`L293–312`) clears `kept`/`sending`/`undurableSends`/`reverseDrafts`, calls `composer.forget(removal)`, deletes journal rows, and refreshes inlay claims even with no mounted screen.
  - `watchVisibility()` (`L255–265`) installs persistent `document` `visibilitychange` and `window` `pagehide` listeners once to flush all live composers.
  - Unload warning held independently at two tiers: module `releasePageHold` (`undurableSends` or unsaved `kept` drafts across remounts) and instance `releaseUnload` (dirty unwritten edits in active composer).
  - Debounce `setTimeout` timers per chat key (`debounceMs = 500`, `L504–507`).

### 5. Async Processing, Execution Order & Data Consistency

This is one of the highest-invariant async state machines in the client `[J]`:

- **Writer-version stamping before `await`** (`persist`, `L536–554`): `stamp(key)` + `remember(key, stamped)` **must** execute synchronously _before_ `await journal.putComposer(...)` (`L540–544`) so a clear/send queued behind the write consumes the new version rather than racing with an older one. `stamp` rotates `writerId` at `Number.MAX_SAFE_INTEGER` (`L412–415`).
- **Stale-callback & remount fencing** (`restore`, `L778–917`; `restoreRecovered`, `L1030–1076`): Captures `edit = version(key)` and `switched = generation`, rechecking `current()` after **every** `await` (`11 awaits` in `restore`, `5` in `restoreRecovered`). `forget()` increments `version`, `textRevision`, removes key from `reopened`, and deletes all 11 per-key maps/sets (`L995–1027`).
- **Unshown/conflict preservation invariant** (`L358–360, L539, L783–816, L925–947`): `unshown` prevents the app's own writes (closed-screen reclaim, failed send put-back, remainder beside a landed send) from clobbering another tab's unseen edit — `journal.putComposer` moves the displaced row to recovery drafts and triggers `noticeRecovery()`. Conversely, `fileTyped()` preserves local edits in recovery before adopting another window's row unless `left.theirs`, `goesOnWith`, already listed in `journal.listDrafts()`, or `isSentText` matches.
- **Landed-send & waiting-draft reconciliation** (`L827–860, L980–993`): Keeps only `leftBySend(value)` when a failed send landed after all; drops `sharedId` legacy collision safely (`L862–868`); `settleWaiting` cleans up orphaned hand-offs only after verifying `journal.readComposer(key)` still matches or is undurable.
- **Async `destroy()` barrier** (`L1087–1128`): Flushes synchronously triggered writes and snapshots `kept` + `release` closures before marking `destroyed = true`, then _after_ `flushed` verifies `journal.storedComposer(key, draft.match)`, drops `kept` if `sentElsewhere`, updates page hold, and refreshes journal inlay claims before releasing non-kept composer claims (`afterSources: refreshed === false`).
- **Active send tracking across remounts** (`beginSend`/`settleSend`, `L673–746`): `sending` outlives `destroy()`; `beginSend` checks `!sameComposerSnapshot(snapshot(read(key)), send.snapshot)` at `L723` to reschedule edits typed during history hydration.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Stats** `[M]`: **Extreme active churn hotspot.**
  - 30d: `19 commits`, `+791 / -196`, `net30d: +595`, `churn30d: 987`.
  - 90d: `28 commits`, `+1,440 / -293`, `net90d: +1,147`, `churn90d: 1,733`.
  - **Last 100 repo commits**: **`10 commits`** (`+263 / -57`, `net100c: +206`, `churn100c: 320`) — verified directly via `git log -n 100` (10% of the repo's most recent 100 commits!). Last commit `fb62a2e80` (`2026-12-25T23:16:54+09:00`).
- **Recent commit theme** `[M]`: Almost every recent commit is a targeted multi-window/recovery edge-case fix: `fb62a2e80` (untouched Draft after reload), `77baf4a4b` (sent elsewhere), `908cb240c` (Apply refusal), `4bbcea690` (put-back vs other window), `094d1a84f` (translate after reload), `36287fd41` (keep local typed text), `93b079c7a` (keep emptied box empty), `6ea6a3ddc` (replaceTaken), `71f20cb63` (translation on failed send), `2f94ac34a` (waiting message not sent).
- **Top co-changed files (90d; 107 distinct total)** `[M]`: `composerDrafts.test.ts` (17), `src/ts/storage/draftJournal.ts` (15), `docs/structure/draft-recovery.md` (13), `src/lib/ChatScreens/DefaultChatScreen.svelte` (13), `docs/structure/chat-pipeline.md` (9), `src/ts/process/sendDraft.ts` (9), `DefaultChatScreen.drafts.test.ts` (7), `DefaultChatScreen.unsentText.test.ts` (7), `inputTranslation.svelte.ts` (5), `draftJournal.test.ts` (5), `RecoveryDrafts.svelte` (4), `RecoveryDrafts.test.ts` (4).
- **Conflict risk** `[J]`: **Very high** parallel-dev conflict hotspot with `draftJournal.ts`, `DefaultChatScreen.svelte`, and `sendDraft.ts`. Do NOT refactor this file mid-flight alongside draft-recovery bug-fix branches.

### 7. Duplication, Dead Code & Over-Abstraction

- **Dossier anomalies verified** `[M]`: `internalDuplicates8Line.totalRepeatedWindows: 0`; `unreferencedPrivateTopLevel: []`.
- **Minor shadowing note** `[M]`: `hasEmptyBox` is declared both as an exported module function (`L325`) and as a closure arrow inside `createComposer` (`L1029`). The inner arrow cleanly shadows the outer export and is passed into `registration` (`L1084`), so it is harmless, though renaming the inner one (e.g. `hasEmptyBoxHere`) improves readability.
- **No dead code or over-abstraction** `[J]`: Every helper maps directly to a documented cross-window or crash-recovery edge case. Note also `hookDrafts` is missing from the `onChatRemoved` deletion loop at `L298` (`[sending, undurableSends, reverseDrafts, kept]`) — minor memory retention on deleted characters/chats (worth verifying whether intentional or an omission; do not alter silently during extraction).

### 8. Test Coverage & Regression Risks

**Runtime line/branch coverage not measured (no coverage run in scope).**

- **Direct tests (6 files, 7,675L, 218 cases!)** `[M]`:
  - `src/ts/process/composerDrafts.test.ts` (1,903L, 62 cases): `createComposer`, `durable composers`, typing before saved message is back, text beside landed failed send, translation box restore, composer & send inlay claims.
  - `src/ts/process/composerDrafts.closedScreen.test.ts` (1,037L, 32 cases): unsent text after screen close, beside another window, window sending while box still displays text.
  - `src/lib/Others/RecoveryDrafts.test.ts` (2,499L, 71 cases): explicit recovery Apply/discard flows.
  - `src/ts/bootstrap.journalRecovery.test.ts` (1,615L, 38 cases): boot recovery & durable rows across reloads.
  - `src/ts/checkpoints/chatTrash.test.ts` (488L, 15 cases): trash vs permanent delete draft retention.
  - `src/ts/process/tests/composerDraftsHarness.ts` (133L): shared test harness.
- **Indirect mounted-screen tests verified via `rg`** `[M]`:
  - `DefaultChatScreen.drafts.test.ts` (33), `DefaultChatScreen.unsentText.test.ts` (5), `DefaultChatScreen.controls.test.ts` (54), `DefaultChatScreen.generation.test.ts` (16), `DefaultChatScreen.attachments.test.ts` (9), `DefaultChatScreen.btw.test.ts` (6), `DefaultChatScreen.servers.test.ts` (4).
- **Remaining regression risks / edge gaps** `[J]`:
  - The 10 commits in the last 100c show subtle multi-window edge cases continue to be discovered despite 218 direct tests!
  - Hard-to-exhaust edge paths: `writerVersions === Number.MAX_SAFE_INTEGER` rollover (`L412–415`), `destroy()` post-flush `refreshJournalClaims() === false` combined with concurrent reopen (`L1118–1121`), and `hookDrafts` cleanup on `onChatRemoved` (`L298`).

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost** `[E]`/`[M]`: ~13,314 est. tokens (53,253 bytes — slightly over `read_file`'s 46 KB byte limit, so 2 reads). Raw size is moderate, **but** cognitive load is high because 41 inner functions share 24 closure bindings across 812L, and invariants are distributed across **three** structure guides (`chat-pipeline`, `chat-screen`, `draft-recovery`) plus `draftJournal.ts`!
- **Owning structure guides checked** `[M]`:
  - `docs/structure/chat-pipeline.md` (`### Composer and drafts`, `L64–75`; `### Create refusal and request identity`, `L211–220`) — accurate, concise pointers to `createComposer`, `beginSend`, `settleSend`, `placeSend`, `restore`.
  - `docs/structure/chat-screen.md` (`### Composer restoration`, `L174–192`) — accurately documents `unseen`, `fileTyped`, `theirs`, `isSentText`, `sentElsewhere`, `besideSent`, and `state`.
  - `docs/structure/draft-recovery.md` (`### Composer API`, `L45–68`; `### Tests`, `L331–359`) — accurately documents `ComposerMatch`, `linkBoxes`, `putComposerSend`, `takeOver`, `retireConfirmedComposerDraft`, `onChatRemoved`.
- **Guide accuracy** `[M]`: Very accurate and actively co-updated (13× with `draft-recovery.md`, 9× with `chat-pipeline.md`), though having three owning guides increases cross-reading cost for any edit.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction` (`P2` — **requires upfront design & settling of the active 10/100c bug-fix streak before extracting!**). Do **not** rip `createComposer` apart into classes or micro-services; its closure-shared mutable invariants (`remember`-before-`await`, `unshown`, `observed`, `generation`/`edit` fencing) are tightly coupled and actively moving. Instead, extract only the **clean, zero-closure-coupling** pieces once the current `fix(composer):` wave cools down.
- **Extractable Units**:
  1. `src/ts/process/composerText.ts` — pure text/message/box-linking predicates with zero module state and zero journal imports: `ComposerDraft`, `empty`, `snapshot`, `leftBySend`, `typedBoxes`, `goesOnWith`, `isSentText`, `refOf`, `heldMessages`, `messagesSince`, `inlayExists`, `missingInlays` (`L92, L109–120, L129–196`, ~85L).
  2. `src/ts/process/composerPageState.ts` _(optional Phase 2)_ — module-level cross-remount page-memory registries (`kept`, `sending`, `sentHere`, `undurableSends`, `reverseDrafts`, `hookDrafts`, `updatePageHold`, `finishSendHold`, `dropKept`, `watchVisibility`, `watchJournalClaims`, `releaseRecoveredSend`) — **only** after verifying zero circular edge back to `composerDrafts.svelte.ts` (`composers` registry stays passed or co-located with `createComposer`!).
  3. **In-file clarity inside `restore` (`L778–917`, `cyc=54`, `cog=83`)**: split the landed-send branch (`L827–860`) and the post-`missingInlays` commit/handoff step (`L872–916`) into small named inner helpers _inside_ `createComposer` (keeping `current()` closure access intact) so `restore` reads as a 40–50L orchestrator without inventing cross-file context-bag structs.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `persist`, `write`, `schedule`, `beginSend`, `settleSend`, `placeSend`, `restore`, `fileTyped`, `replaceTaken`, `settleWaiting`, `restoreRecovered`, `forget`, and `destroy` together inside `createComposer`'s closure! Splitting them across files would require passing 15–20 mutable `Map`/`Set` refs around in a god-context object, obscuring `remember()`-before-`await` and `current()` fencing guarantees and risking silent draft loss.
- **Proposed File & Directory Structure**:
  ```text
  src/ts/process/
    composerDrafts.svelte.ts   # ~900L facade + createComposer (with cohesive inner restore steps)
    composerText.ts            # ~90–100L pure snapshot/sent-text/box-link/inlay predicates
    sendDraft.ts               # existing sibling
  ```
- **Dependencies Before vs After**:
  - Before: `composerDrafts.svelte.ts` (1,147L) → 10 files (in 106-file dynamic `inValueAllSCC`).
  - After: `composerDrafts.svelte.ts` → `composerText.ts` (pure leaf importing only `import type` from `shared/*`, `chatStore.svelte` read helpers, `draftJournal` pure `besideSent`/`fileTagsOf`, `sendDraft.ts`, `files/inlays.ts` — wait: keep `heldMessages`/`messagesSince` in `composerDrafts` if keeping `composerText.ts` strictly out of `chatStore`/`inlays`!). Actually, keeping `composerText.ts` strictly pure (`empty`, `snapshot`, `leftBySend`, `typedBoxes`, `goesOnWith`) + `sendDraft`/`draftJournal` helpers avoids dragging it into the 106-file SCC at all!
- **Circular Dependency Prevention Strategy**: Keep the dynamic `import("../storage/recoveryDrafts.svelte")` (`L321`) untouched — never replace it with a static import. Keep `composerText.ts` strictly acyclic with `import type` only for `Message`/`DeepReadonly`. Do NOT move `composers` into another file that imports `createComposer`.
- **Preserving Existing Public APIs**: Re-export `type ComposerDraft` from `composerDrafts.svelte.ts`; keep `ComposerView`, `releaseRecoveredSend`, `hasEmptyBox`, `restoreComposerDraft`, and `createComposer` signatures and behavior identical.
- **Phased Extraction Sequence**:
  1. Wait for current `fix(composer):` churn streak to stabilize (do NOT refactor concurrently with `draftJournal.ts` or `DefaultChatScreen.svelte` PRs).
  2. Document an explicit `restore()` state-transition table (comment or `draft-recovery.md` note) and add a targeted test for `onChatRemoved` vs `hookDrafts` (deciding explicitly whether clearing `hookDrafts` is intended) and `writerVersions` rollover if desired.
  3. Extract pure `composerText.ts` with zero behavior change.
  4. Decompose `restore` (`L778–917`) internally into `applyLandedSend(...)` and `commitRestoredDraft(...)` inside `createComposer`; rename inner `hasEmptyBox` (`L1029`) to `hasEmptyBoxHere`.
  5. _(Optional, only if module state keeps growing)_: isolate `kept`/`undurableSends`/`updatePageHold` in a leaf helper module without moving `composers`.
- **Tests to Reinforce Beforehand**: Existing 218 direct tests are already exceptionally strong; add only focused cases for `composerText.ts` edge cases (empty `pair`, `language === ""`, `hookDraft` + `draft` in `isSentText`) and verify `hookDrafts` behavior on chat deletion.
- **Phase-by-Phase Verification Methods**:
  - `pnpm check:changed`
  - `pnpm --silent test:agent src/ts/process/composerDrafts src/lib/Others/RecoveryDrafts.test.ts src/ts/bootstrap.journalRecovery.test.ts src/ts/checkpoints/chatTrash.test.ts src/lib/ChatScreens/DefaultChatScreen.drafts.test.ts src/lib/ChatScreens/DefaultChatScreen.unsentText.test.ts`
  - `pnpm check:tests` and `pnpm check:docs` (if `draft-recovery.md` updated).
- **Anticipated Side Effects & Rollback Procedures**: Low mechanical risk if limited to `composerText.ts` + in-file `restore` cleanup; high _merge-conflict_ risk if executed while feature/fix commits continue landing on this file (10/100c). Each step is one clean `git revert`-able PR.
- **Tradeoffs / Drawbacks of Separation**: Extra file hop between `composerDrafts.svelte.ts` and `composerText.ts` reduces total lines by only ~85–100L; over-splitting `createComposer` beyond pure helpers would actively _harm_ correctness and agent comprehension.
- **Expected Agent Efficiency Gains** `[E]`: Modest (~1.5–2.5k tokens saved when inspecting pure text predicates alone; main benefit is lowering `restore`'s cognitive complexity from 83 to ~25–35 so agents can verify cross-window branches reliably).

### 11. Scoring Breakdown

| Dimension     | Category                       | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                                                                     |
| ------------- | ------------------------------ | ------- | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Necessity     | Responsibility entanglement    | 25      | 17     | High       | Interleaves 5 concerns (pure predicates, module-level remount registries, reactive debounced writer, send hand-off, cross-window reconciliation/recovery) across 3 `docs/structure/` guides. `[M]`/`[J]`     |
| Necessity     | Change frequency & growth rate | 20      | 19     | High       | Extreme churn: `commits100c=10` (threshold >= 6), `commits30d=19`, `commits90d=28`, `net30d=+595`. `[M]`                                                                                                     |
| Necessity     | Function complexity            | 15      | 8      | High       | Scored on inner functions per rubric: `restore` (`L778–917`, 140L, `cyc=54`, `cog=83`, `11 awaits`), `createComposer` closure spans 812L (< 2,000L). Elevated band (6–9). `[M]`                              |
| Necessity     | Dependencies & coupling        | 15      | 8      | High       | `fanOut=10` (7 val), `fanInProd=4` (3 val), 106-file dynamic `inValueAllSCC`, `cochangeDistinct90d=107` (>= 40). `[M]`                                                                                       |
| Necessity     | Agent navigation cost          | 15      | 8      | High       | ~13,314 est. tokens (53 KB > 1 byte window), 812L closure sharing 24 bindings, invariants split across 3 guides. `[M]`/`[E]`                                                                                 |
| Necessity     | File size                      | 10      | 2      | High       | 1,147 lines (1,000–1,499 band). `[M]`                                                                                                                                                                        |
| **Necessity** | **Total**                      | **100** | **62** | **High**   | **P2 (Necessity 50–64 AND Risk >= 55 -> upfront design required).**                                                                                                                                          |
| Risk          | Data consistency & loss risk   | 25      | 20     | High       | Core unsent-draft, send hand-off, cross-window reconciliation & crash-recovery engine; extraction bugs can drop, overwrite, or resurrect user drafts or lose inlay ownership. `[M]`/`[J]`                    |
| Risk          | Shared state & side effects    | 20      | 15     | High       | 12 module-level mutable bindings + 23 closure mutable bindings + 4 `$state` fields (39 total), timers, global `visibilitychange`/`pagehide`, `onChatRemoved`, inlay claims, unload holds, journal I/O. `[M]` |
| Risk          | Lack of tests                  | 20      | 3      | High       | 6 direct test/harness files (7,675L, 218 cases) + 7 indirect `DefaultChatScreen.*.test.ts` files; minor edge/race gaps reflected in ongoing fixes. `[M]`                                                     |
| Risk          | Async & order dependencies     | 15      | 13     | High       | 14 async fns, 36 awaits, WebLock journal ordering, `remember()`-before-await invariant, `generation`/`edit`/`unshown`/`reclaimed` fencing, async `destroy()` barrier. `[M]`                                  |
| Risk          | Impact on external APIs        | 10      | 5      | High       | Only 4 prod importers, but tightly coupled to persisted `ComposerValue`/`ComposerRecovery` journal schema and cross-window hand-off contract. `[M]`                                                          |
| Risk          | Circular dependency risk       | 10      | 5      | High       | Dynamic-import 106-file `inValueAllSCC` (`recoveryDrafts.svelte.ts`, `journalRecovery.ts`); naive static import pulls it into static value SCC. `[M]`                                                        |
| **Risk**      | **Total**                      | **100** | **61** | **High**   | **High risk; extract strictly pure leaves first after churn cools.**                                                                                                                                         |
