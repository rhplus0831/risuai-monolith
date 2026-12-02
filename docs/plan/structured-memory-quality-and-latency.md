# Structured Memory Quality and Latency (2026-12-03)

Status: every slice landed: 1 (350fa64c0), 2 (fc7f2b7a3), 3 (8c6de6ede), 4 (e157e147c), 5 (04b1bb26a), 6
(82fa49f7c), 7 (5d715088d). Audited before its run:
[report](../reports/audits/plan-runner/structured-memory-quality-and-latency-2026-12-03.md) (no P1 open; A1, A4,
A5, and A11 narrowed; A12 is a Limitation).

Sources: the owner's 2026-12-02 Structured Memory review (evaluating user-visible behavior and RP quality
apart from API billing), two read-only GPT-6-Astra adversarial reviews that pruned over-engineered or risky
proposals and checked claims against the code, the owner's 50-turn external-embedding send log (`+3.1s`
preparing / `1.5s` memory / `489 ms` tokens across 270 calls with no embedding meter), the two open
Structured Memory entries in [found-issues.md](../backlog/found-issues.md),
[send-preparation-2026-11-26.md](../reports/measurements/server/send-preparation-2026-11-26.md),
[ux-copy.md](../ux-copy.md), the [structured memory guides](../structure/structured-memory/README.md), and a
direct read of the files named under each slice on `dev` at `2dc6cb1cc`.

## Goal

Fix confirmed Structured Memory bugs, remove the search-versus-render mismatch on `auto` character pages with
honest per-send diagnostics, cut measured send-time memory latency without changing retrieval outcomes, and
add three narrowly scoped manual conveniences that never alter automatic memory behavior:

- **Confirmed defects:** stop short Latin page titles and aliases (`Eve`, `Al`) from matching inside ordinary
  words (`evening`, `also`); stop hiding the `Unsupported` recovery surface when a large chat's health scan
  returns `"unavailable"`; stop trashed or `allLocked` pending patch targets from defeating `patchBatchEvents`
  batching and committing empty `flush` runs; and localize the three English-only Structured Memory notices.
- **Auto character recall and transparency:** include the top similarity-matched slot outside `RELATED_SLOTS`
  when an `auto` character page matches on `identity`, `goals`, `inventory`, `openContinuity`, or `knowledge`,
  without adding new `contextMode` tiers or decision inboxes; show per-send included and omitted character
  slots and the `events` lane's exact open/closed reason in the manifest and Preview.
- **Measured send latency and observability:** parallelize candidate tokenization across lanes and `plain`
  variants in `buildMemoryCard`, and add an `embeddings` meter to job timing and the Job Timeline UI so external
  and local embedding time is visible.
- **Manual conveniences (independently droppable before the run):** inline thread title editing, two-step
  compare-and-apply single-section compaction preview, and Page Trash byte size readout with explicit
  user-triggered pruning.

Out of scope items are recorded under **D10** for [deferred-work.md](../backlog/deferred-work.md).

## Workflow

Slice sizes map to workflows as in today's plans: _small_ → `opus-lite`, _hard_ → `opus-workflow`.

One slice is one session and one commit. Identifiers are the anchors; re-verify each cited location before
editing (`STRUCTURE.md` protocol step 5).

## Decisions

Defaults below apply unless the owner overrides them before the run starts.

- **D1. Unify script-aware name boundary matching across page lookup and relationship filtering.** Extract
  `namesKey` (and its `WORD_CHAR`, `CJK_CHAR`, and `joinsWord` helpers from
  `server/src/prompt/memory/structured/retrieve.ts`) into a shared helper in
  `server/src/prompt/memory/structured/pages.ts`. Replace `pageNamedInTexts`'s
  `searchMatch(..., fullWordMatching: false)` call with whitespace-collapsed, lowercased `namesKey` matching
  over `title` and `aliases`, after removing `{{// ...}}` and `{{comment: ...}}` from the texts exactly as
  `searchMatch` does today (`shared/lore/activation.ts`), so a name inside a CBS comment still names no page.
  A name that contains a space also matches in its space-free form (`"MARY Ann"` names `"maryann"`,
  `"Blue Bird"` names `"BLUEBIRD"`, `"붉은 탑"` names `"붉은탑"`), each form at `namesKey` boundaries.
  Space-separated scripts require word boundaries (`"eve"` does not match `"evening"`), while Hangul, Kana,
  and Han characters remain allowed adjacent to particles and affixes (`"알이"`, `"엘레나를"`). Rejected
  alternative: turning on lorebook `fullWordMatching: true`, which breaks Korean particles and
  Japanese/Chinese affixes.
- **D2. Keep `"unavailable"` health distinct from zero issues, without bypassing byte budgets.** When
  `store.memory.readHealth` answers `"unavailable"` for a chat over `MEMORY_HEALTH_ROUND_BYTES` (16 MiB
  across live pages, events, and runs), `StructuredMemoryPanel.svelte` stores `null` counts (the banner
  reads `health === "unavailable"` itself) instead of coercing `unsupportedSections` and `pendingRepairs` to
  `0`. On
  `GET /api/memory/structured/:characterId/:chatId`, run `store.memory.readUnsupportedPages` whenever live
  non-trash `pages` alone stay within `MEMORY_HEALTH_ROUND_BYTES`, even if `events + runs` pushed `health`
  over the cap; only when live `pages` itself exceeds the cap keep `unsupportedPages: []` and set optional
  `unsupportedPagesUnavailable: true` on `StructuredMemoryContentsAnswer`. The panel surfaces an explicit
  unavailable notice and keeps an inspection/recovery path to Pages/Unsupported instead of silently hiding
  the tab; while the unsupported scan is unavailable, it offers the ordinary Pages list rather than an empty
  Unsupported filter that reads as "nothing unsupported".
- **D3. Count only actionable live non-scene writable targets toward patch batching, and skip empty flushes.**
  Resolves the `found-issues.md` entry "Retained pending targets defeat patch batching". In
  `server/src/prompt/memory/structured/writer.ts`:
  - Deferral (`patchBatchEvents` and `LIMITS.pendingPatchPages`) counts only pending events that have at
    least one target naming a live non-scene writable page (`page.trashedAt === undefined`,
    `page.type !== "scene"`, and `writablePage(page)` from `patches.ts`), and `namedPages` counts only those
    actionable target ids plus the current window's targets. When a batch does flush (`!deferred`), `earlier`
    still passes all active `pending` events so `settlePendingTargets` clears permanently deleted page targets
    in the same commit.
  - `flushPendingPatches` checks (both before committing and inside `commitFresh` on `fresh`) whether
    `shown.rows.length === 0` and `settlePendingTargets(events, fresh, shown.seen)` changes no event. When
    nothing was shown and nothing settles, it skips `store.memory.write` and commits no empty `flush` run,
    returning `{ outcome: "flushed", result }` with `result.refused = shown.refused` and empty
    `events`/`pages`.
  - On `GET /api/memory/structured/:characterId/:chatId`, when `health !== "unavailable"`, include optional
    `pendingPatchStatus?: { actionable: number; held: number }` computed from active stored pending events
    and their target live pages (`writablePage`, zero chat message scans) so the panel distinguishes
    actionable updates from updates held on trashed or `allLocked` pages. It is a stored-target status, not
    `pendingBatch`'s freshness check: a target whose page no longer exists counts as neither (it settles on
    the next flush), and the panel never disables the flush that settles it. Keep `readHealth` free of chat
    message scans and JS record parsing.
  - Also clear the second open Structured Memory entry in `found-issues.md` ("Three Structured Memory
    messages reach Korean users in English"): localize the HTML export notice (`src/ts/characters.ts`),
    add `repairGap` and `usageLogFailed` to `language.memoryTasks.reasons` (with optional `count?: number`
    on `MemoryTaskStatus` in `shared/jobs.ts`), and let `taskStatusLine.ts` render localized reason text for
    those reasons instead of shadowing them with server-built English `status.error`.
- **D4. Keep the three `contextMode` values (`always` / `auto` / `never`); fix `auto` character slot omission
  by including the top matched extra slot (Stage 1 only).** No 4th `major` tier, no repeat-appearance
  composer chip, no undecided badge, and no bulk "mark reviewed = keep minor" action (all rejected in the
  second Astra review and 50k-token budget reassessment: they add a new decision inbox, mix inclusion timing
  with detail level, and risk polluting rebuild preservation).
  - In `server/src/prompt/memory/structured/retrieve.ts`, `relatedPages` reuses the already-computed section
    similarity map `best` (zero new embedding calls). For each `auto` character page, find the highest-scoring
    section in `shownSections(page)` outside `RELATED_SLOTS` (`identity`, `goals`, `inventory`,
    `openContinuity`, `knowledge`) whose score is `>= RETRIEVAL_LIMITS.pageSimilarity` (0.5), breaking ties
    deterministically by `shownSections` order.
  - `relatedSections(page, matchedHeading?)` returns `RELATED_SLOTS` plus that single `matchedHeading` (if
    any), preserving `shownSections` order and without filtering out a directly matched `knowledge` slot.
    A matched character whose three base slots are empty (or whose `relationships` were completely filtered
    by `relationshipBody`) stays a valid candidate as long as the matched extra slot or on-stage knowledge
    renders a non-empty line.
  - Stage 2 (adaptive on-stage slot expansion under spare memory budget) is explicitly held until after
    Stage 1 real-chat feedback (D10).
- **D5. Add bounded, text-free per-send slot transparency and `events`-lane diagnostics, backward-compatible
  with stored reports.**
  - Extend `MemoryManifestItem` (`shared/structuredMemory.ts`) with optional
    `slots?: { included: CharacterSectionSlot[]; omitted?: Partial<Record<CharacterSectionSlot, MemorySlotOmissionReason>> }`
    (populated only on character page items that reach the card; keys from `CHARACTER_SECTION_SLOTS`;
    closed reason set `"not-matched"`, `"empty"`, `"filtered"`, `"cold"`; a suppressed section is in neither
    list). The card drops whole items, never single sections, so a page excluded for budget shows in the
    existing exclusions and carries no `slots`. **Never store section body text in `slots`.**
  - Extend `MemorySendManifest` (`step.ts`) and `ContextReport["memory"]` (`shared/contextReport.ts`) with optional
    `eventsStatus`, the closed union `"off"`, `"open"`, `"closed"`, `"no-match"`, `"embedding-cold"`,
    `"embedding-failed"`. `rankEvents` returns it beside `open` and `ranked`, and its own control flow is the
    precedence: `"off"` for a target of 0 (configured off, or an events target that floors to zero); `"open"` whenever
    the lane opens, by similarity or by a past-tense reading; after opening on a past-reading cue, an embedding
    failure selects candidates by participant overlap (its items' `reason` says which; an open lane with no candidate
    leaves the applicable placed events `not-relevant`, while stale and suppressed events keep their own exclusions);
    for a closed lane, `"embedding-failed"` when `embeddings.state.similarity` is `"failed"` at ranking, `"closed"`
    when nothing could be scored otherwise (embeddings off for the send, no query text, or no eligible event),
    `"embedding-cold"` when an eligible event text had no vector, else `"no-match"`. It states the lane's decision
    only: what reached the card stays in `items`, and an open-lane event the card or the 48-candidate bound dropped
    stays in `excluded` as `budget`. A later evidence pass that fails does not change it. Keep
    `CONTEXT_MEMORY_EXCLUSIONS` unchanged, do not change retrieval thresholds, and do not include near-miss candidate
    score lists.
  - `parseContextReport` / `isMemoryItems` (`shared/contextReport.ts`) accept stored reports without `slots` or
    `eventsStatus`, and reject malformed values when present. UI shows nothing / unknown for pre-plan reports
    rather than guessing from current pages. `verified` keeps its exact meaning (prompt tag survival).
- **D6. Parallelize card tokenization without changing the card, and add an `embeddings` job meter.**
  - Note on current code: `assemble.ts` already memoizes `tokenizeChat` per send in `chatTokenCache` and
    passes `{ tokenizeChat }` into `structuredMemoryStep`, so `window.dropped` already reuses `stage1`
    message token counts. Never add cross-send token reuse by message id.
  - Retrieval embeddings in `retrieve.ts` keep their order (see Limitations): on a send whose record texts the
    writer already warmed, `embeddings.records` makes no provider call, so overlapping the query embedding with
    it saves nothing there.
  - In `server/src/prompt/memory/structured/card.ts`: submit all lanes' candidate items and `plain` forms
    concurrently with `Promise.all` instead of awaiting lanes and `plain` lines serially. `assemble.ts`'s
    per-send `tokenizeChat` memo already removes duplicate counts on sends, so no second line-count cache is
    added. Local tokenizer counts still run one at a time in the tokenizer worker, so the gain is measured
    per tokenizer, not promised. Keep prompt text (`turnsAgo` etc.) unchanged.
  - Job timing meter: add `"embeddings"` to `REQUEST_HISTORY_JOB_METERS` (`shared/requestHistory.ts`), add
    `embeddingsMs: count` to `shared/diagnostics.ts`, wrap `deps.embeddings.forJob` in `meteredDeps`
    (`server/src/jobs/jobTiming.ts`) so the returned `EmbeddingEnv` meters remote requests and
    `transformers.runEmbedding` under `"embeddings"` (the only two provider I/O boundaries in
    `server/src/prompt/embeddings.ts`). A remote request is metered through reading its body, not only until
    `fetchImpl` settles (`embeddings.ts` awaits `response.text()` after it), for example by reading the body
    inside the metered span and returning an equivalent response, keeping abort and redaction; cache hits
    stay unmetered. Add an Embeddings column to `JobTimeline.svelte` (showing `"-"` for stored rows without
    the meter).
- **D7. Thread title editing uses the existing `/edits` route and `threadAdd` uniqueness rule.** Add optional
  `title?: string` to `{ kind: "thread" }` in `StructuredMemoryEdit` (`shared/structuredMemory.ts`) and
  `parseMemoryEdit` (`server/src/prompt/memory/structured/edits.ts`), trimmed, non-blank, and bounded by
  `STRUCTURED_MEMORY_LIMITS.threadTitleChars`. In `applyThreadEdit`, accept `threads` to reject renaming an
  unresolved thread (or reopening a thread) onto the normalized `threadTitleKey` of another unresolved thread,
  matching `addedThread`. Preserve no-op detection when the trimmed title is unchanged.
- **D8. Manual single-section compaction uses a read-only `GenerationCommand` preview followed by an explicit
  `sectionCompact` edit.** Because `routes/structuredMemory.ts` holds no LLM runner or job scope, model-backed
  compaction preview follows the `memoryThreadReview` pattern (`GenerationCommand`
  `{ type: "memoryCompactPreview", pageId: string, heading: string, allowUserCorrected?: boolean }` in
  `shared/jobs.ts`, validated in `server/src/routes/generations.ts`, executed in
  `server/src/jobs/commandRunner.ts`).
  - Refuses `scene` pages, trashed pages, `locked` sections, `disputed` sections, and missing sections; does
    not require the section to be strictly over budget (a person may compact any eligible non-empty section).
    Refuses `userCorrected` sections by default unless the command carries `allowUserCorrected: true` (the UI
    confirms explicitly before setting it).
  - Reuses `compactSlots`, `assembleCompactPrompt`, and `readCompaction` (`compact.ts`, `prompts.ts`), logs a
    settled auxiliary run (`kind: "compact"` in `MEMORY_RUN_KINDS`, stage `"compact"`), writes no page record,
    and returns a `kind: "memoryCompactPreview"` payload carrying `pageId`, `heading`, `revision`, `fromHash`,
    `fromChars`, `body`, and `bodyChars` (or `outcome: "notSmaller"` when the answer did not shorten the body).
  - Applying the preview uses a new `sectionCompact` edit on
    `POST /api/memory/structured/:characterId/:chatId/edits` (`kind: "sectionCompact"`, `pageId`, `heading`,
    `expectedBodyHash`, `body`, optional `allowUserCorrected`), verifying the section is still eligible and its
    body hash still matches `expectedBodyHash` (409 `changed` if stale). It applies through a person's body edit
    (`editBody` in `edits.ts`: `provenance`/`sources`/`unsupported` stay, and a `kind: "edit"` history entry
    keeps the prior text in `before`), except that `userCorrected` stays as it stood instead of being set, so
    applying changes no automatic behavior. Like a person's other section edits, it has no one-click Revert:
    section history shows the change as a word diff, and the person restores the prior text by editing the
    section, which marks it `userCorrected` until released. An earlier writer change of that section can no
    longer be reverted past it (`superseded`), as for any person's edit.
- **D9. Page Trash exposes byte size and explicit user-triggered pruning, with no default auto-expiry.** Keep
  `trashStats` and `pruneTrashedPages` strictly manual (never auto-deleting trash on a timer).
  - `GET /api/memory/structured/:characterId/:chatId` includes optional `trashBytes?: number` (0 when
    `contents.trash.length === 0`, else `store.memory.trashStats(characterId, chatId)?.trashBytes ?? 0`).
  - Add `POST /api/memory/structured/:characterId/:chatId/trash/prune` (registered in `shared/diagnostics.ts`),
    guarded by `epoch`, `fenced(characterId, chatId)`, `maintenance.assertOpen()`, and `baseRevision`. Body
    accepts `revision`, `mode` (`"all"` or `"olderThan"`), and optional `maxAgeDays` (positive integer
    `1..3650` for `"olderThan"`). Wrap `pruneTrashedPages` in `resourceStore.ts` / `memoryStore.ts` with
    `epoch`, `baseRevision` (`checkedBase`), rebuild-lock refusal (`selectRun`), and `purgeAll?: boolean`
    (keeping existing low-level store tests compatible or updated cleanly), returning
    `{ revision, removed, trashBytes }`.
- **D10. Out of this plan** (to record in [deferred-work.md](../backlog/deferred-work.md) when this plan
  retires):
  - `auto` character Stage 2 adaptive on-stage slot expansion under spare memory budget (re-evaluate after
    Stage 1 real-chat feedback).
  - Preserving user thread state and reminder overrides across full rebuilds on writer-opened threads (needs
    an explicit user-edited marker on thread state and conservative source-based matching, not loose title
    matching).
  - Changing `events` / `evidence` retrieval thresholds or adding near-miss candidate score lists.
  - Overlapping the query embedding with record misses in `retrieveLanes`: it pays only on sends with record
    misses, and its shared query promise needs a rejection handler from creation, because an unobserved
    rejection ends the server (`server/src/main.ts`).
  - Feeding display-only Timeline chapters into prompts, promoting `pinned` into the `required` lane,
    per-event splitting of batched patch history for rewind, loosening Markdown package line-count validation,
    automatic Page Trash expiry, and manual section deletion / page type changes / link editing / thread
    merging.
  - Investigating pre-memory `preparing` stage latency (`+3.1s` in the 50-turn log, outside Structured Memory)
    and any further SQLite page-history projection work (`readMemoryRecords` already uses `promptOnly: true`).
- **D11. Korean UX copy conventions.** Every user-visible string added in `src/lang/en.ts` gets its Korean
  counterpart in `src/lang/ko.ts` in the same slice, following [ux-copy.md](../ux-copy.md): `구조화 메모리`,
  `문서` (page), `사건` (event), `스레드` (thread), `항목` (section), `휴지통` (trash), `임베딩` (embeddings),
  and polite `~합니다` / `~해 주세요` register.

## Limitations

- **Single extra matched slot per `auto` character (Stage 1).** If an `auto` character has two non-base slots
  (for example both `inventory` and `goals`) that score above `0.5` on the same turn, only the highest-scoring
  extra slot is added to `RELATED_SLOTS`. Users who always need every slot of a core character still use
  `always`.
- **Cold or failed embeddings still limit extra-slot matching.** Extra non-base character slots rely on cached
  or foreground-embedded section vectors (`best`). When embeddings are off, failed, or deferred past the
  foreground `recordTexts` allowance, non-base slots do not match and report `"cold"` in `slots.omitted`.
- **Retrieval embeddings stay sequential.** The query embedding still waits for the send's record misses (up to the
  100-text foreground allowance, sent in chunks of 50 one after another), and evidence excerpts are embedded after
  `rankEvents`. Record misses are expected to be rare once the writer has warmed what it wrote (warming can fail and
  leave them cold): they come on the first sends after embeddings are enabled or their model changes, after a rebuild
  (which warms no section text), or after a person's page or event edit. The Embeddings meter shows that time.
- **A one-word title does not match text that splits it with a space.** `"MaryAnn"` no longer names
  `"Mary Ann"` (today's lore matcher removes spaces on both sides). Adding the spaced form as an alias
  restores it.
- **An applied manual compaction is undone by editing, not by Revert.** Its history entry keeps the prior text, shown
  as a word diff against the compacted text, until the page's 60-entry history drops it. Restoring it by editing marks
  the section `userCorrected` until the person releases it. A section over the 4,000-character editor limit, which
  only already-oversized imported or restored data holds, cannot be restored by editing.
- **Chats whose live `pages` alone exceed `MEMORY_HEALTH_ROUND_BYTES` (16 MiB).** Even with the pages-only
  check in D2, an extreme chat whose live pages alone exceed 16 MiB cannot run the single-pass SQLite
  `unsupportedPages` scan synchronously on contents load; the panel states this honestly instead of showing
  zero and points the user to inspect pages directly.
- **Manual compaction preview is model-dependent.** Like automatic compaction, a preview that fails to
  shorten the body is reported as `notSmaller` and never clamped or forced.

## Order

Wave structure and file overlaps:

- **Wave 1 (`1` ∥ `2`):** `1` and `2` share only `docs/structure/structured-memory/read.md` (distinct
  sections: name matching vs. unavailable health); they share no source or test file. If strictly zero file
  overlap is preferred, run `1 → 2`.
- **Wave 2 (`3 → 4`):** `3` depends on `1` and `2` (shares `retrieve.ts` with `1`; shares
  `shared/structuredMemory.ts`, `src/ts/process/structuredMemory.svelte.ts`, `src/lang/{en,ko}.ts`, and
  `read.md` with `2`). `4` depends on `3` (shares `card.ts`, `card.test.ts`,
  `src/lang/{en,ko}.ts`, and `read.md` with `3`).
- **Wave 3 (`5 → 6 → 7`, optional manual conveniences):** Each depends on `4` (or on `2` if running without
  Wave 2) and is serialized because `5`, `6`, and `7` share `shared/structuredMemory.ts`,
  `server/src/routes/structuredMemory.ts`, and `src/lang/{en,ko}.ts`; `6` and `7` also share
  `src/ts/process/structuredMemory.svelte.ts`, `PagesTab.svelte`, `memoryStore.ts`, and
  `memoryStore.test.ts`, and `4` and `7` share `shared/diagnostics.ts`. Any subset of `5`, `6`, `7` may be
  dropped before execution without affecting `1`–`4` or each other (dropping `5` makes `6` depend on `4`).

## Checks

Each slice follows `STRUCTURE.md` V1–V9:

- Reproduce bugs with a failing regression test before fixing them (V6).
- Control clocks and promise resolution directly; no elapsed-time sleeps or timing races (V3).
- Focused run during iteration:
  `pnpm --silent test:agent structuredMemory StructuredMemory memory/structured memoryStore memoryTasks memoryJobs contextReport jobTiming requestHistoryJobs ServerJobHistory diagnostics`
- After the last source edit of each slice: `pnpm check` (or `pnpm check:changed`), bare
  `pnpm --silent test:agent`, `pnpm check:tests` whenever tests are added/moved, `pnpm check:docs` and
  `pnpm format:check` after guide edits.
- Guide byte-budget watch: `docs/structure/structured-memory/read.md` (36,511 B), `writer.md` (36,779 B),
  and `lifecycle.md` Limitations (7,163 B) are near their `pnpm check:docs` targets (40,000 B file / 8,000 B
  section ceiling). Keep guide updates terse and remove superseded gotchas when updating them.
- Unrun live-provider or browser checks move to [manual-checks.md](../backlog/manual-checks.md) when the plan
  retires.

## Slices

### 1. Script-aware page name boundary matching (_small_)

Depends on nothing.

- Files: `server/src/prompt/memory/structured/pages.ts`, `server/src/prompt/memory/structured/retrieve.ts`,
  `server/src/prompt/memory/structured/pages.test.ts`,
  `server/src/prompt/memory/structured/retrieve.test.ts`, `docs/structure/structured-memory/read.md`.
- Design:
  - Implement D1: move `namesKey` (with `WORD_CHAR`, `CJK_CHAR`, `joinsWord`) into `pages.ts` and export it
    for `retrieve.ts` (`relationshipBody`), so both paths share one boundary rule.
  - Rewrite `pageNamedInTexts` in `pages.ts` to remove CBS comments (`{{// ...}}`, `{{comment: ...}}`) from
    `texts` as `searchMatch` does today, normalize whitespace and case on `texts` and `[title, ...aliases]`
    (skipping blank/non-string aliases defensively), and match via `namesKey`, trying a spaced name also in
    its space-free form; remove the `searchMatch(..., fullWordMatching: false)` dependency from `pages.ts` if
    nothing else in `pages.ts` uses it.
  - Preserve matching for multi-word titles (`"Red Tower"`), punctuation-adjacent names (`"Eve,"`, `"(Al)"`),
    Korean particles (`"알이"`, `"이브에게"`), and Japanese/Han affixes; reject Latin interior substrings
    (`"Eve"` in `"The evening ended."`, `"Al"` in `"also"`).
- Tests: V6 regressions in `pages.test.ts` and `retrieve.test.ts` covering Latin false-positive rejection,
  punctuation boundaries, multi-word titles and their space-free spelling, mixed case, Korean particles, and
  CJK adjacent text; confirm existing `pages.test.ts` and `retrieve.test.ts` pass unchanged (they pin
  space-free spellings and comment exclusion).
- Guides: [read.md](../structure/structured-memory/read.md) (update the `pageNamedInTexts` note/gotcha; keep
  under the byte ceiling).

### 2. Honest unavailable health, actionable pending patch batching, and Korean copy gaps (_hard_)

Depends on nothing (shares only `docs/structure/structured-memory/read.md` in a separate section with slice 1).

- Files: `shared/structuredMemory.ts`, `shared/jobs.ts`, `server/src/data/memoryStore.ts`,
  `server/src/prompt/memory/structured/writer.ts`, `server/src/prompt/memory/structured/patches.ts`,
  `server/src/prompt/memory/memoryTasks.ts`, `server/src/routes/structuredMemory.ts`,
  `src/ts/process/structuredMemory.svelte.ts`, `src/ts/characters.ts`,
  `src/lib/Others/HypaV3Modal/taskStatusLine.ts`,
  `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte`, `src/lang/en.ts`, `src/lang/ko.ts`,
  `server/src/tests/memoryTasks.batch.test.ts`, `server/src/tests/memoryStore.test.ts`,
  `server/src/tests/structuredMemoryRoutes.test.ts`, `server/src/tests/memoryTasks.test.ts`,
  `src/lib/Others/StructuredMemory/StructuredMemoryPanel.test.ts`,
  `src/lib/Others/StructuredMemory/tests/panelHarness.ts`, `src/lib/Others/HypaV3Modal/taskStatusLine.test.ts`
  (new), `src/ts/charactersImportChat.test.ts` (pins the HTML export notice); `docs/backlog/found-issues.md`.
- Design:
  - Unavailable health (D2):
    - In `memoryStore.ts`, expose a cheap live-pages byte sum (or bounded `readUnsupportedPages` taking
      `budgetBytes`) so `GET /api/memory/structured/:characterId/:chatId` runs `readUnsupportedPages` whenever
      live pages alone fit `MEMORY_HEALTH_ROUND_BYTES`, and otherwise returns `unsupportedPages: []` with
      `unsupportedPagesUnavailable: true`.
    - In `StructuredMemoryPanel.svelte`, replace the `health === "unavailable" ? 0 : ...` coercion in
      `keepContents` with nullable counts and `healthUnavailable: boolean`. Show an honest unavailable banner
      and keep a direct way to inspect Unsupported/Pages instead of claiming 0 issues.
  - Actionable pending patch batching (D3):
    - Export `writablePage` from `patches.ts` (or a helper `actionablePendingEvents` filtering `pendingBatch`
      events to those targeting at least one live non-scene writable page).
    - In `writer.ts` deferral (`patchBatchEvents` and `LIMITS.pendingPatchPages`), count only actionable
      pending events and their live non-scene writable target ids alongside `first.plan.targets`. When
      flushing (`!deferred`), still pass full `pending` to `earlier` so permanently purged targets settle.
    - In `flushPendingPatches`, when `shown.rows.length === 0` and
      `settlePendingTargets(events, fresh, shown.seen)` changes no event, skip `store.memory.write` and
      commit no empty `flush` run. `settlePendingTargets` returns an event for every input, so "changes no
      event" is compared by value, not by array length or identity. `commitFresh` knows only committed and
      skipped, and `flushJob.ts` turns skipped into an error: the no-op is its own outcome, not a skip, and
      keeps the `refused` list (an `overBudget` refusal included) visible.
    - On `GET /api/memory/structured/:characterId/:chatId`, when `health !== "unavailable"`, compute optional
      `pendingPatchStatus: { actionable: number; held: number }` from stored active pending events and their
      target live pages (zero chat message reads); surface actionable vs. held counts in
      `StructuredMemoryPanel.svelte` and explain (never disable) "Apply now" when only held targets remain.
  - Three English-only notices (D3):
    - Replace the hardcoded English literal at `src/ts/characters.ts` HTML export with `language` keys in
      `en.ts` and `ko.ts`.
    - Add optional `count?: number` to `MemoryTaskStatus` (`shared/jobs.ts`), populate it on `repairGap` and
      `usageLogFailed` in `memoryTasks.ts` (through both `TerminalDetails` and `terminalStatus`, which copies
      only reason and error today), add both reasons to `language.memoryTasks.reasons` (with count
      interpolation or parameterized helper), and update `taskStatusLine.ts` so localized reason strings are
      preferred over server-built English `status.error` for those reasons.
- Tests: V6 regressions proving (a) two stuck trashed/`allLocked` pending events do not break
  `patchBatchEvents: 3` on subsequent windows, (b) `flushPendingPatches` commits no `flush` run when nothing
  is shown and nothing settles, while still settling a permanently purged target, (c) `health: "unavailable"`
  with pages under cap still returns `unsupportedPages` and with pages over cap sets
  `unsupportedPagesUnavailable: true` and renders the unavailable notice rather than `0`, and (d) the three
  notices render in Korean under `ko`.
- Guides: [page-updates.md](../structure/structured-memory/page-updates.md),
  [read.md](../structure/structured-memory/read.md),
  [lifecycle.md](../structure/structured-memory/lifecycle.md) (keep Limitations under 8,000 B); remove the
  two resolved entries from [found-issues.md](../backlog/found-issues.md).

### 3. Auto character matched-slot inclusion, per-send slot transparency, and events-lane diagnostics (_hard_)

Depends on 1 and 2. Shares `retrieve.ts` with slice 1, and `shared/structuredMemory.ts`,
`src/ts/process/structuredMemory.svelte.ts`, `src/lang/{en,ko}.ts`, and `read.md` with slice 2.

- Files: `shared/structuredMemory.ts`, `shared/contextReport.ts`,
  `server/src/prompt/memory/structured/retrieve.ts`, `server/src/prompt/memory/structured/lanes.ts`,
  `server/src/prompt/memory/structured/card.ts`, `server/src/prompt/memory/structured/step.ts`,
  `server/src/prompt/assemble.ts`, `src/ts/process/structuredMemory.svelte.ts`,
  `src/lib/Others/StructuredMemory/MemoryManifest.svelte`,
  `src/lib/Others/StructuredMemory/PreviewTab.svelte`, `src/lib/Others/StructuredMemory/PagesTab.svelte`,
  `src/lang/en.ts`, `src/lang/ko.ts`, `server/src/prompt/memory/structured/retrieve.test.ts`,
  `server/src/prompt/memory/structured/card.test.ts`, `shared/contextReport.test.ts`,
  `server/src/tests/assemble.structuredMemory.test.ts`,
  `src/lib/Others/StructuredMemory/StructuredMemoryPanel.test.ts`,
  `src/lib/Others/StructuredMemory/StructuredMemoryPanel.pages.test.ts`.
- Design:
  - Auto character matched extra slot (D4):
    - In `relatedPages` (`retrieve.ts`), compute `matchedExtraHeading` for each `auto` character page from
      the already-fetched `best` map: the highest-scoring section outside `RELATED_SLOTS` with score
      `>= RETRIEVAL_LIMITS.pageSimilarity` (tie-break by `shownSections` order).
    - Pass `matchedExtraHeading` into `relatedSections(page, matchedExtraHeading)` so `RELATED_SLOTS` plus
      that matched slot render in canonical section order without dropping directly matched `knowledge`.
    - Ensure a character page with empty base slots but a matched extra slot renders a non-empty `shownLine`
      instead of being excluded as `not-relevant`. Leave `contextMode` unchanged.
  - Per-send slot transparency & events-lane diagnostics (D5):
    - Carry bounded `slots` metadata (`included` + `omitted` keys from `CHARACTER_SECTION_SLOTS` and closed
      reason codes only, never body text) on character `LaneCandidate` items through `card.ts` into
      `MemoryManifestItem.slots`, populated both in `requiredPages` (`always` characters) and `relatedPages`
      (`auto` characters, distinguishing `"empty"`, `"filtered"` when `relationshipBody` drops every line,
      `"cold"` when embeddings were off, failed, or lacked that section's vector (`best.has` of its text), and
      `"not-matched"` when scored below threshold or outranked by another extra slot). No slot is omitted
      for budget: the card drops whole items.
    - Return `eventsStatus` from `rankEvents` (`retrieve.ts`) as D5 states it, expose it on `RetrievedLanes`
      beside `eventsOpen`, and forward it unchanged through `MemorySelected`, `MemorySendManifest`, and
      `memoryManifestFields` (`assemble.ts`) into `ContextReport["memory"]`. `selectMemory` derives nothing from
      `card.items`, `excluded`, Flow, or the send-wide `similarity`.
    - Validate `slots` and `eventsStatus` in `shared/contextReport.ts` while accepting pre-plan reports that
      omit both fields.
    - Render per-item character slot breakdown and `eventsStatus` cleanly in `MemoryManifest.svelte` (used
      by both `PreviewTab.svelte` and `ContextMeter.svelte`), and surface the latest send's slot breakdown on
      the selected character page in `PagesTab.svelte` via a helper next to `memoryItemsUsed` in
      `src/ts/process/structuredMemory.svelte.ts` (showing nothing for pre-plan reports).
- Tests: V6 regressions in `retrieve.test.ts` verifying (a) an `auto` character with only `inventory` is included on a
  key query instead of dropped as `not-relevant`, (b) an `auto` character with `currentState` + `inventory` includes
  both on a matching query and omits `inventory` below threshold, (c) a directly matched `knowledge` slot is included,
  (d) cold/disabled embeddings report `"cold"` without false positives, and (e) each `eventsStatus` from its
  `rankEvents` branch: target 0, open by similarity, open on a past-reading cue with candidates chosen by participants
  after an embedding failure, closed after a failure without that cue (participants on stage), closed with embeddings
  off, closed with a cold event text, closed with every text below `0.6`, and a failure only the later evidence pass
  hits leaving it unchanged; `shared/contextReport.test.ts` backward-compatibility and invalid-shape rejection tests;
  UI rendering tests in `StructuredMemoryPanel.test.ts` and `StructuredMemoryPanel.pages.test.ts`.
- Guides: [read.md](../structure/structured-memory/read.md),
  [records.md](../structure/structured-memory/records.md).

### 4. Concurrent card tokenization and job embeddings meter (_hard_)

Depends on 3. Shares `card.ts`, `card.test.ts`, `src/lang/{en,ko}.ts`, and `read.md` with slice 3.

- Files: `shared/requestHistory.ts`, `shared/diagnostics.ts`, `server/src/jobs/jobTiming.ts`,
  `server/src/prompt/memory/structured/card.ts`, `src/lib/Others/RequestLogs/JobTimeline.svelte`,
  `src/lang/en.ts`, `src/lang/ko.ts`, `server/src/prompt/memory/structured/card.test.ts`,
  `server/src/tests/jobTiming.test.ts`, `server/src/tests/requestHistoryJobs.test.ts`,
  `shared/tests/diagnostics.test.ts`, `src/lib/Others/RequestLogs/ServerJobHistory.test.ts`.
- Design:
  - Concurrent card tokenization (D6):
    - In `buildMemoryCard` (`card.ts`), replace the sequential `for (const lane of lanes)` loop and sequential
      `item.line` / `plain.line` awaits in `countItems` with concurrent `Promise.all` (preserving input order
      and deterministic output). No extra line-count cache: `assemble.ts`'s per-send memo covers sends.
  - Job embeddings meter (D6):
    - Add `"embeddings"` to `REQUEST_HISTORY_JOB_METERS` (`shared/requestHistory.ts`) and `embeddingsMs: count`
      to `shared/diagnostics.ts`.
    - In `meteredDeps` (`server/src/jobs/jobTiming.ts`), wrap `deps.embeddings.forJob` so each job's
      `EmbeddingEnv` meters remote requests through their body read (see D6) and `transformers.runEmbedding`
      with `metered("embeddings", ...)`, preserving return promises, abort behavior, and `redact`/`carries`.
    - Add an Embeddings column to `JobTimeline.svelte` with `language.requestHistoryJobs.embeddings` in
      `en.ts` and `ko.ts`, showing `"-"` when absent in older stored job timings.
- Tests:
  - A concurrency test in `card.test.ts` verifying identical card output and order.
  - `jobTiming.test.ts`, `requestHistoryJobs.test.ts`, `shared/tests/diagnostics.test.ts`, and
    `ServerJobHistory.test.ts` verifying remote (`fetchImpl`) and local (`transformers.runEmbedding`)
    embedding calls (a remote one through its body read) report overlapping wall-clock `ms` and `calls`
    under `meters.embeddings`, `embeddingsMs` projects cleanly, and legacy rows without `embeddings` render
    `"-"`.
- Guides: [read.md](../structure/structured-memory/read.md),
  [diagnostics.md](../structure/diagnostics.md),
  [server-generation.md](../structure/server-generation.md) (if job meters are listed there).
- Manual checks: Send a turn on a ~50-turn chat with an external embedding API and confirm the Job Timeline
  shows the new Embeddings column, and compare the memory stage duration with a send before the slice.

### 5. Thread title editing (_small_)

Depends on 4 (or on 2 if Wave 2 is skipped). Optional Wave 3 manual convenience (D7).

- Files: `shared/structuredMemory.ts`, `server/src/prompt/memory/structured/edits.ts`,
  `server/src/routes/structuredMemory.ts`, `src/lib/Others/StructuredMemory/ThreadsTab.svelte`,
  `src/lang/en.ts`, `src/lang/ko.ts`, `server/src/prompt/memory/structured/edits.test.ts`,
  `server/src/tests/structuredMemoryRoutes.edits.test.ts`,
  `src/lib/Others/StructuredMemory/StructuredMemoryPanel.threads.test.ts`.
- Design:
  - Implement D7: extend `StructuredMemoryEdit` (`kind: "thread"`) with optional `title?: string`.
  - Update `parseMemoryEdit` (`edits.ts`) to validate `title` as trimmed, non-blank, and within
    `LIMITS.threadTitleChars`, allowing an edit that sets `title` alone or alongside `state`/`reminder`.
  - Update `applyThreadEdit` to take `threads` (passed from `routes/structuredMemory.ts` via
    `store.memory.readContents(characterId, chatId)?.threads ?? []`) and throw a `MemoryEditRefusal` with
    reason `"invalid"` when the edit changes the title or reopens the thread, the resulting state is
    unresolved, and another unresolved thread (`other.id !== thread.id`) shares `threadTitleKey(nextTitle)`.
    A state- or reminder-only edit of an unresolved thread is never refused for a duplicate title that
    already exists. Return `null` on no-op.
  - Add inline title editing in `ThreadsTab.svelte` (updating `ThreadEdit` local pick type, preserving drafts
    while editing, surfacing validation and revision conflicts cleanly).
- Tests: `edits.test.ts`, `structuredMemoryRoutes.edits.test.ts`, and
  `StructuredMemoryPanel.threads.test.ts` covering title-only edit, combined state+title edit, duplicate
  unresolved title refusal (rename and reopen), a reminder-only edit beside an existing duplicate title
  still applying, allowing reuse of an ended thread's title, blank/over-limit refusal, and no-op unchanged
  title.
- Guides: [threads.md](../structure/structured-memory/threads.md).

### 6. Manual single-section compaction preview and compare-apply (_hard_)

Depends on 5 (shares `shared/structuredMemory.ts`, `server/src/prompt/memory/structured/edits.ts`,
`server/src/routes/structuredMemory.ts`, `src/ts/process/structuredMemory.svelte.ts`, and `src/lang/{en,ko}.ts`
with slice 5). Optional Wave 3 manual convenience (D8).

- Files: `shared/jobs.ts`, `shared/structuredMemory.ts`, `server/src/routes/generations.ts`,
  `server/src/jobs/commandRunner.ts`, `server/src/prompt/memory/structured/compactPreview.ts` (new, mirroring
  `threadReview.ts`), `server/src/prompt/memory/structured/compact.ts`,
  `server/src/prompt/memory/structured/edits.ts`, `server/src/routes/structuredMemory.ts`,
  `server/src/data/memoryStore.ts` (verify `MEMORY_RUN_KINDS` summary rollup),
  `src/ts/process/serverCommands.ts`, `src/ts/process/structuredMemory.svelte.ts`,
  `src/lib/Others/StructuredMemory/memoryRecordPress.ts`,
  `src/lib/Others/StructuredMemory/PagesTab.svelte`, `src/lib/Others/StructuredMemory/LogTab.svelte`,
  `src/lang/en.ts`, `src/lang/ko.ts`,
  `server/src/prompt/memory/structured/compact.test.ts`, `server/src/tests/memoryStore.test.ts`,
  `server/src/tests/memoryStore.history.test.ts`,
  `server/src/prompt/memory/structured/edits.test.ts`, `server/src/tests/generations.test.ts`,
  `server/src/tests/memoryJobs.structuredCommands.test.ts`,
  `server/src/tests/structuredMemoryRoutes.edits.test.ts`,
  `src/lib/Others/StructuredMemory/StructuredMemoryPanel.pages.test.ts`,
  `src/lib/Others/StructuredMemory/LogTab.test.ts`.
- Design:
  - Implement D8:
    - Add `{ type: "memoryCompactPreview"; pageId: string; heading: string; allowUserCorrected?: boolean }`
      to `GenerationCommand` (`shared/jobs.ts`), validate it in `server/src/routes/generations.ts`, and
      dispatch it in `server/src/jobs/commandRunner.ts` to `runMemoryCompactPreview`.
    - `runMemoryCompactPreview` mirrors `runMemoryThreadReview`: `admitRecord`,
      `jobMemoryBlockingReason(scope, ["compact"])`, refuse while a memory task is queued/running, validate
      target eligibility (refuse `scene`, trashed, `locked`, `disputed`, missing section, or `userCorrected`
      without `allowUserCorrected`), run `compactSlots` + `assembleCompactPrompt` + `requestMemoryStage`
      using the `compact` stage profile, parse via `readCompaction`, append a settled auxiliary run
      (`kind: "compact"`, stage `"compact"`) via `appendAuxiliaryRun`, and return a
      `kind: "memoryCompactPreview"` result carrying `pageId`, `heading`, `revision`, `fromHash`, `fromChars`,
      `body`, and `bodyChars` (or `outcome: "notSmaller"`).
    - Add `"compact"` to `MEMORY_RUN_KINDS` and a corresponding `MemoryRunSubject` variant in
      `shared/structuredMemory.ts`, and render it in `LogTab.svelte` and
      `src/ts/process/structuredMemory.svelte.ts`. `memoryStore.ts` interpolates `MEMORY_RUN_KINDS` into
      the predicate of three partial `writer_*` indexes created `IF NOT EXISTS` under fixed names, so an
      existing database keeps the old definition: give the derived indexes a lifecycle (for example renamed
      or dropped and recreated on open) and cover reopening an existing database.
    - The preview result's `kind` discriminator is new (thread review returns `{ reviews }` without one):
      extend `ServerJobLabel` and its localized labels in `serverCommands.ts`, and keep the existing
      lost-result handling; Apply needs a received preview.
    - Add a `sectionCompact` variant (`kind: "sectionCompact"`, `pageId`, `heading`, `expectedBodyHash`,
      `body`, optional `allowUserCorrected`) to `StructuredMemoryEdit`, `parseMemoryEdit`, and `applyPageEdit`
      (`edits.ts`): verify eligibility and `expectedBodyHash` match (409 `changed` if body changed since
      preview; `pages.ts`'s private `bodyHash` is the hash, exported or extracted for this), then apply it
      through `editBody` with `userCorrected` kept as it stood instead of set, so
      `provenance`/`sources`/`unsupported` stay and a `kind: "edit"` history entry keeps the prior text (D8).
    - In `PagesTab.svelte`, add a "Compact preview" action on eligible sections (with explicit confirmation
      prompt if `userCorrected`), displaying before-and-after character counts and text with Apply and Discard
      buttons.
- Tests: unit and route/job tests covering command validation, eligibility refusals (`scene`, trashed,
  `locked`, `disputed`, `userCorrected` without flag), `notSmaller` result, auxiliary run logging in LogTab,
  `sectionCompact` hash-mismatch 409 refusal, `userCorrected` preservation (not added on writer-owned text),
  the applied compaction's history entry keeping the prior text, the `compact` run kind in the run listing
  and rollups, and the `writer_*` indexes after reopening a database created before the new kind; UI tests in
  `StructuredMemoryPanel.pages.test.ts` and `LogTab.test.ts`.
- Guides: [pages.md](../structure/structured-memory/pages.md),
  [page-updates.md](../structure/structured-memory/page-updates.md),
  [records.md](../structure/structured-memory/records.md).
- Manual checks: Run manual compaction preview on a long character section against a live model, verify
  before/after comparison, apply it, and restore the prior text from section history.

### 7. Page Trash size readout and explicit user-triggered prune (_small_)

Depends on 6 (shares `shared/structuredMemory.ts`, `server/src/routes/structuredMemory.ts`,
`src/ts/process/structuredMemory.svelte.ts`, `PagesTab.svelte`, and `src/lang/{en,ko}.ts` with slice 6, and
`shared/diagnostics.ts` with slice 4). Optional Wave 3 manual convenience (D9).

- Files: `shared/structuredMemory.ts`, `shared/diagnostics.ts`, `server/src/data/memoryStore.ts`,
  `server/src/data/resourceStore.ts`, `server/src/routes/structuredMemory.ts`,
  `src/ts/process/structuredMemory.svelte.ts`, `src/lib/Others/StructuredMemory/PagesTab.svelte`,
  `src/lang/en.ts`, `src/lang/ko.ts`, `server/src/tests/memoryStore.test.ts`,
  `server/src/tests/storageGc.test.ts` (holds today's `pruneTrashedPages` coverage),
  `server/src/tests/structuredMemoryRoutes.pages.test.ts`, `shared/tests/diagnostics.test.ts`,
  `src/lib/Others/StructuredMemory/StructuredMemoryPanel.pageTools.test.ts`.
- Design:
  - Implement D9:
    - Include optional `trashBytes?: number` in `StructuredMemoryContentsAnswer` from
      `GET /api/memory/structured/:characterId/:chatId`, populated via
      `store.memory.trashStats(characterId, chatId)?.trashBytes ?? 0` when `contents.trash.length > 0` (and
      `0` when empty).
    - Add a revision- and epoch-checked prune path on `store.memory` (supporting both `maxAgeMs` and
      `purgeAll: true`, checking `assertWritable`, `assertEpoch`, `checkedBase`, refusing during an active
      rebuild `selectRun`, bumping revision and `countWrite()` only when `removed > 0`, and returning
      `{ revision, removed, trashBytes }`), keeping the existing `pruneTrashedPages` coverage in
      `storageGc.test.ts` intact.
    - Add `POST /api/memory/structured/:characterId/:chatId/trash/prune` in `routes/structuredMemory.ts`
      (and add the route template to `shared/diagnostics.ts`), validating `revision`, `mode` (`"all"` or
      `"olderThan"`), and `maxAgeDays` (integer `1..3650` when `"olderThan"`), enforcing `epoch`,
      `fenced(characterId, chatId)`, and `maintenance.assertOpen()`.
    - In `PagesTab.svelte` trash view, show trashed page count and formatted byte size, with explicit
      "Empty trash" and "Prune older than 30 days" actions behind confirmation prompts that say the pages
      and their history are deleted permanently (zero automatic deletion).
- Tests: store and route tests verifying `trashBytes`, epoch/revision/fence/rebuild refusals, `olderThan`
  boundary accuracy (with deterministic `now`), `all` purge, no-op when 0 rows qualify (no spurious revision
  bump), diagnostics route template coverage, and `PagesTab.svelte` trash controls in
  `StructuredMemoryPanel.pageTools.test.ts`.
- Guides: [pages.md](../structure/structured-memory/pages.md),
  [records.md](../structure/structured-memory/records.md) (remove the gotcha stating `trashStats` and
  `pruneTrashedPages` have no production callers).
