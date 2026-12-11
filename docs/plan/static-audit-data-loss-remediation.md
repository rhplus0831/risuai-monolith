# Static Audit Data-Loss Remediation Plan

Status: drafted 2026-12-11 at `a3f572f05` from [static-audit-2026-12-10.md](../reports/audits/codebase/static-audit-2026-12-10.md) and the owner's 2026-12-11 triage decisions. Landed: S1 (`dbd6e1c3d`), S2 (`95ef489a1`), S3 (`b0c5b5551`), S4 (`e0abdbfa7`), S5 (`6ce211e91`), S6 (`7f4fc2f5f`), S7 (`b3b6ea5de`), S8 (`820b20af6`), S9 (`ce7a1eea6`), S10 (`d8d4233a9`).

Sources: [static-audit-2026-12-10.md](../reports/audits/codebase/static-audit-2026-12-10.md), [defects-p1-p2.md](../reports/audits/codebase/static-audit-2026-12-10/defects-p1-p2.md), [defects-p3.md](../reports/audits/codebase/static-audit-2026-12-10/defects-p3.md), [self-host-server.md](../structure/self-host-server.md), [server-backups.md](../structure/server-backups.md), [server-resources.md](../structure/server-resources.md), [scripts-triggers.md](../structure/scripts-triggers.md), [llm-requests.md](../structure/llm-requests.md), [structured-memory/rebuild.md](../structure/structured-memory/rebuild.md), [structured-memory/pages.md](../structure/structured-memory/pages.md), [structured-memory/records.md](../structure/structured-memory/records.md), [lorebook-editor.md](../structure/lorebook-editor.md), [persistence.md](../structure/persistence.md), [ui-theming.md](../structure/ui-theming.md), [global-api.md](../structure/global-api.md), [chat-store.md](../structure/chat-store.md), [cbs-rendering/display.md](../structure/cbs-rendering/display.md), [mcp.md](../structure/mcp.md), [characters-modules.md](../structure/characters-modules.md), [settings-i18n.md](../structure/settings-i18n.md), and current sources (`server/src/data/dataHealth.ts`, `server/src/data/chatStore.ts`, `server/src/data/restore/stageValidatedSnapshot.ts`, `server/src/data/exportScrub/worker.ts`, `server/src/jobs/commandRunner.ts`, `server/src/jobs/runSetup.ts`, `server/src/lua/bindings.ts`, `server/src/llm/anthropic.ts`, `server/src/llm/openAI/responses.ts`, `server/src/llm/outer.ts`, `server/src/llm/util.ts`, `server/src/prompt/memory/structured/rebuild.ts`, `server/src/prompt/memory/structured/pages.ts`, `server/src/prompt/memory/structured/restore.ts`, `src/ts/storage/characterVersions.svelte.ts`, `src/lib/SideBars/LoreBook/LoreBookData.svelte`, `src/lib/SideBars/LoreBook/LoreBookList.svelte`, `src/lib/SideBars/LoreBook/LoreBookSetting.svelte`, `src/lib/SideBars/LoreBook/LoreOverrideList.svelte`, `src/ts/util.ts`, `src/lib/UI/GUI/MultiLangInput.svelte`, `src/ts/storage/chatStore.svelte.ts`, `src/ts/storage/messageEditorDrafts.svelte.ts`, `src/ts/parser/partialEdit.ts`, `src/ts/process/mcp/filesystemclient.ts`, `src/lib/SideBars/CharConfig.svelte`, `src/lib/SideBars/Scripts/RegexList.svelte`, `src/lib/SideBars/Scripts/TriggerV2List.svelte`, `src/lib/UI/PromptDataItem.svelte`) read at `a3f572f05`.

## Goal

Close all **19 Data-loss/corruption P1 defects** from the 2026-12-10 whole-source static audit together with the owner-approved **`SCRIPTS1-D1-2`** Lua read-view fix — **20 Phase 2 items total** — plus **4 directly coupled companion defects** discovered during investigation (`exportScrub/worker.ts` mid-reroll archive asset scan, buffered OpenAI Responses follow-up `noRetry` and iterative tool loop in `server/src/llm/openAI/responses.ts`, sibling Stage 3 cutoff bug `CBS2-D1-4` in `src/ts/parser/partialEdit.ts`, and `RegexList.svelte` cancel no-op):

- **Data health & mid-reroll restore (`HOST-D1-1`, `SRVBACKUP-DG-1` + `exportScrub` sibling):** stop `repair_chat_orders` from stripping trashed chat IDs out of `chatOrders`, and apply unfinished `chatRerollAttempts` journals during `walkChatSnapshot` and full-archive asset scanning.
- **Server Lua button/form concurrency isolation (`SCRIPTS1-D1-2`):** route `button` and `form` Lua interaction triggers through `setup.runLua` (`withChatReadView`) and fail closed in `setFullChatMain` when no read view is active.
- **Claude & buffered OpenAI Responses tool follow-ups (`LLM1-D2-2` + buffered Responses sibling):** keep follow-up retries after executed tool calls bounded inside `requestClaudeHTTP` and `requestHTTPResponsesAPI` with `noRetry: true` on exhaustion so outer retry loops never re-send the original prompt or re-run tools.
- **Structured Memory rebuild & page merge (`SM2-D2-4`, `SM2-D3-1`, `SM2-D3-2`):** drop the legacy `relationships` section when staged relationships exist at swap, seed retained relationship page targets during rebuild, and refuse page merges that collide on a locked legacy entry slot.
- **Lorebook concurrent delete & pinned snapshot integrity (`PERSIST2-DG-4`, `LOREOOC-D2-1`, `LOREOOC-D2-3`):** verify row `recordValueIdentity` across single/folder lore deletion dialogs, gate orphan resolution and auto-open on settled snapshot state, and skip head-lore delete cascades onto pinned chats.
- **Multi-language creator notes codec & editor (`UI2-D1-1`, `UI2-D1-2`, `UI2-D2-1`, `UI2-D2-2`):** eliminate unsolicited mount/tab writes in `MultiLangInput`, sync `xx` promotion and state resets across character switches, fix empty-section and `xx` handling in `parseMultilangString` / `encodeMultilangString`, and exclude existing languages from `+`.
- **Windowed chat editor draft lifetime (`CHATSTORE2-D1-1`):** preserve editor drafts when a partial chat window shifts or evicts while still pruning drafts on authoritative local, remote-patch, and full-transcript deletions.
- **Partial-edit anchor & fuzzy matching (`CBS2-D3-2` + sibling `CBS2-D1-4`):** constrain Stage 2 anchor pairing by span bound, paragraph breaks, content similarity, and overlap deduplication, and clamp Stage 3 fuzzy cutoff to `Math.min(CUTOFF, threshold)`.
- **MCP same-entry move & client editors (`MCP-D1-2`, `CHARS1-D1-1`, `SCRIPTS2-D1-2`, `SETTINGS2-D1-2` + `RegexList.svelte` sibling):** refuse same-entry `fs_move_file` / `fs_copy_file`, re-resolve `customscript` after regex import dialogs (no write on cancel), guard `v2EndIndent` / `v2Header` against keyboard delete/copy in `TriggerV2List`, and preserve valid `text` / `role` / `type2` when switching among `plain`, `jailbreak`, and `cot` in `PromptDataItem`.

## Current State

Verified on `dev` at `a3f572f05`:

- **Data health & mid-reroll restore (`server/src/data/dataHealth.ts`, `server/src/data/chatStore.ts`, `server/src/data/exportScrub/worker.ts`):**
  - `dataHealth.ts` filters `chats` with `trashedAt IS NULL` in `state()` ([dataHealth.ts:124](../../server/src/data/dataHealth.ts#L124)) and `scanSnapshot()` ([dataHealth.ts:274](../../server/src/data/dataHealth.ts#L274)), flagging trashed chats as `dangling_chat_order_entry` and stripping them in `repair_chat_orders` ([dataHealth.ts:411](../../server/src/data/dataHealth.ts#L411)). `walkChatSnapshot` ([chatStore.ts:4652-4658](../../server/src/data/chatStore.ts#L4652-L4658), [4776-4784](../../server/src/data/chatStore.ts#L4776-L4784)) requires `chatOrders.ids` to list every active and trashed chat, so subsequent snapshot restores and v2 archive imports fail 400 (`ids must list exactly the character's chats`). Contrast: `characterOrder` intentionally excludes trashed characters via `isValidCharacterTrashTime` ([dataHealth.ts:153](../../server/src/data/dataHealth.ts#L153)).
  - `walkChatSnapshot` ([chatStore.ts:4596-4796](../../server/src/data/chatStore.ts#L4596-L4796)), called by `stageValidatedSnapshot` ([stageValidatedSnapshot.ts:62](../../server/src/data/restore/stageValidatedSnapshot.ts#L62)) and upstream export `readSnapshotFile`, never reads or applies `chatRerollAttempts`. `replaceAll` ([resourceStore.ts:4539](../../server/src/data/resourceStore.ts#L4539), [4574](../../server/src/data/resourceStore.ts#L4574), [4602](../../server/src/data/resourceStore.ts#L4602)) installs unrecovered mid-reroll blank/partial messages (`generationFinal = 0`) and dirty `scriptstate` while dropping `chatRerollAttempts`. Sibling gap: `exportScrub/worker.ts:101-110` scans `resources`, `chats.meta`, and `messages.data` for full-archive assets but omits `chatRerollAttempts.payload`.
- **Server Lua command jobs (`server/src/jobs/commandRunner.ts`, `server/src/jobs/runSetup.ts`, `server/src/lua/bindings.ts`):**
  - `runLuaInteractionTrigger` ([commandRunner.ts:183](../../server/src/jobs/commandRunner.ts#L183)) calls `deps.scriptWorkers.runLua` directly instead of `setup.runLua` ([runSetup.ts:373-409](../../server/src/jobs/runSetup.ts#L373-L409)), leaving `chatReadView` `null`. After an `alertInput` wait plus any refreshing call (e.g., `setState`), `setFullChatMain` ([bindings.ts:1750-1755](../../server/src/lua/bindings.ts#L1750-L1755)) falls back to the refreshed live scope as its baseline and deletes/overwrites another client's intervening edits, while indexed setters ([bindings.ts:837](../../server/src/lua/bindings.ts#L837), [1594-1710](../../server/src/lua/bindings.ts#L1594-L1710)) target shifted live indexes.
- **Claude & buffered OpenAI Responses tool follow-ups (`server/src/llm/anthropic.ts`, `server/src/llm/openAI/responses.ts`, `server/src/llm/outer.ts`):**
  - `requestClaudeHTTP` ([anthropic.ts:1053-1176](../../server/src/llm/anthropic.ts#L1053-L1176)) omits `abortSignal` on `fetchBuffered`, returns `{ type: "fail" }` without `providerFailureOptions` or `noRetry`, and recurses at line `1176` with no inner retry loop or `noRetry: true` barrier. Any 529, 5xx, `res.data.error`, or empty `content` on a follow-up bubbles to `requestChatDataOuter` ([outer.ts:222](../../server/src/llm/outer.ts#L222)) or tab `requestChatData` ([request.ts:523](../../src/ts/process/request/request.ts#L523)), re-sending the original prompt and re-executing tools.
  - Sibling defect in `requestHTTPResponsesAPI` ([responses.ts:636-657](../../server/src/llm/openAI/responses.ts#L636-L657)): retries follow-ups via a recursive `do...while` loop but returns `resRec` at line `656` without `noRetry: true` on exhaustion, allowing outer retries and Round 1's retry loop to re-run tools.
- **Structured Memory rebuild & merge (`server/src/prompt/memory/structured/rebuild.ts`, `server/src/prompt/memory/structured/pages.ts`, `server/src/prompt/memory/structured/restore.ts`):**
  - `withMarkedSections` ([rebuild.ts:568](../../server/src/prompt/memory/structured/rebuild.ts#L568), [597-621](../../server/src/prompt/memory/structured/rebuild.ts#L597-L621)) deletes `"relationships"` from `marked` only when `markedRelationships.length > 0`, ignoring `staged.relationships !== undefined`. Converting an unlocked marked legacy `relationships` section during rebuild leaves both `sections[heading="relationships"]` and `relationships` on the swapped page, causing `parseRestoredRecords` ([restore.ts:259](../../server/src/prompt/memory/structured/restore.ts#L259)) to return `null` (HTTP 400 on restore).
  - `mergedPages` ([pages.ts:1969-1994](../../server/src/prompt/memory/structured/pages.ts#L1969-L1994), [2084](../../server/src/prompt/memory/structured/pages.ts#L2084)) skips or drops a locked legacy section in an entry slot in either merge direction whenever the other page holds structured entries in that slot, while appending an un-revertable `merge` history entry.
  - `rebuildSeed` ([rebuild.ts:464-493](../../server/src/prompt/memory/structured/rebuild.ts#L464-L493)) populates `namedPages` from retained entries, threads, and facts, omitting `target.pageId` of retained structured relationships; swap deletes the unmarked target page and leaves the retained relationship dangling beside a writer-created duplicate.
- **Lorebook concurrent delete & pinned snapshots (`src/lib/SideBars/LoreBook/LoreBookData.svelte`, `LoreBookList.svelte`, `LoreBookSetting.svelte`, `LoreOverrideList.svelte`, `src/ts/storage/characterVersions.svelte.ts`):**
  - `LoreBookData.svelte:237-295,307-313` and `LoreBookList.svelte:767-784` identify single/folder delete targets only by positional wrapper `book`, which retargets by array index after `patchRawCharacter` / `applyRawCharacter` / `applyRaw("modules", ...)` calls `unpinBelow` ([records.svelte.ts:1443-1454](../../src/ts/storage/records.svelte.ts#L1443-L1454), [2304-2330](../../src/ts/storage/records.svelte.ts#L2304-L2330)), deleting the shifted entry/folder while stripping the clicked entry's child links.
  - `LoreBookSetting.svelte:65` and `LoreOverrideList.svelte:64,178,322-353` read `effectiveCharacter()`, which falls back to `head` while a pinned snapshot is `loading`, `failed`, or `missing`, auto-opening the accordion and rendering valid snapshot overrides as `"Original deleted"` whose `resolveOrphan` Delete/Move skips `writableRef`'s settled-state guard.
  - `LoreBookData.svelte:248,281-291` and `LoreBookList.svelte:680,708-718` (`deleteSelected`) cascade head-lore deletions to `currentChatRef()` even when that chat is pinned via `characterVersionId`, stripping valid snapshot child links and spuriously blocking head deletes when the pinned chat is generating.
- **Multi-language creator notes (`src/ts/util.ts`, `src/lib/UI/GUI/MultiLangInput.svelte`):**
  - `MultiLangInput.svelte:35` calls `updateValue()` on mount (rewriting `""` to `"\n# \`en\`\n "`, which shows an empty `<CreatorQuote>`in [DefaultChatScreen.svelte:3210](../../src/lib/ChatScreens/DefaultChatScreen.svelte#L3210), and deleting`xx`preambles);`$effect.pre`([MultiLangInput.svelte:36-38](../../src/lib/UI/GUI/MultiLangInput.svelte#L36-L38)) omits`xx`re-promotion and`selectedLang`/`addingLang` resets on character switch (`UI2-D1-1`); top-row buttons (`:49`) write on click; `"+"` (`:64-75`) lists existing languages and resets `valueObject[lang] = ""` (`UI2-D2-2`); empty non-final sections write empty headers (`:22`).
  - `parseMultilangString` ([util.ts:385](../../src/ts/util.ts#L385)) uses `([\s\S]+?)` and leaves the leading `\n` outside the match, causing empty sections to swallow the next language (`UI2-D2-1`) and leaving separator newlines in `xx`; `encodeMultilangString` ([util.ts:371-380](../../src/ts/util.ts#L371-L380)) omits skipping `key === "xx"` in its loop.
- **Windowed chat editor drafts (`src/ts/storage/messageEditorDrafts.svelte.ts`, `src/ts/storage/chatStore.svelte.ts`):**
  - `messageEditorDrafts.svelte.ts:125` drops any draft whenever `findChat(ref) && !heldMessageById(ref, messageId)`, discarding unsaved message, stored-translation, cached-translation, and partial drafts whenever `loadChatWindow`, `ensureChatTailLoaded`, eviction + `ensureChatWindowLoaded`, or windowed hydration moves the held slice off `messageId`. Additionally, `readUnloaded` ([chatStore.svelte.ts:9485-9493](../../src/ts/storage/chatStore.svelte.ts#L9485-L9493)) calls `installRead` before `noteWindow`.
- **Partial-edit anchor & fuzzy matching (`src/ts/parser/partialEdit.ts`):**
  - Stage 2 ([partialEdit.ts:427-460](../../src/ts/parser/partialEdit.ts#L427-L460)) greedily pairs the earliest `head` with the next `tail`, skips inner `head` occurrences via `headPos = tailPos + N`, ignores paragraph breaks and interior content similarity, and scores confidence solely from `2*N / plN.length` — producing a single over-wide span that `PartialEditController.svelte:350-359,535` confirms straight into deleting every spanned paragraph.
  - Companion Stage 3 defect `CBS2-D1-4` ([partialEdit.ts:465-499](../../src/ts/parser/partialEdit.ts#L465-L499)): `CUTOFF = 20` is smaller than `threshold = Math.floor(plN.length * 0.15)` for `plN.length >= 140`, so `fastEditDistance` returns `21 <= threshold` for every non-matching window; fixing Stage 2 sends >=200-char fall-throughs straight into this bug.
- **MCP same-entry move & client editors (`src/ts/process/mcp/filesystemclient.ts`, `src/lib/SideBars/CharConfig.svelte`, `src/lib/SideBars/Scripts/RegexList.svelte`, `src/lib/SideBars/Scripts/TriggerV2List.svelte`, `src/lib/UI/PromptDataItem.svelte`):**
  - `FileSystemClient.moveFile` ([filesystemclient.ts:770-806](../../src/ts/process/mcp/filesystemclient.ts#L770-L806)) runs `copyFileUnconfirmed` then `deleteFileUnconfirmed` without same-entry detection, deleting the sole copy on identical/extra-slash paths or case-only renames on case-insensitive volumes (and prompting as an overwrite first).
  - `CharConfig.svelte:1213-1221` snapshots `character.customscript` before `await importRegex(...)` and unconditionally writes it back via `updateCharacter`, reverting concurrent edits even on Cancel; sibling `RegexList.svelte:129-135` assigns a cloned array on Cancel.
  - `TriggerV2List.svelte:2350-2362` (`handleKeydown`) dispatches `deleteEffect` (`:1737`) and `copyEffect` (`:1774`) without guarding `v2EndIndent` or `v2Header`, removing or duplicating closing `'...'` rows that the context menu (`:2538`) protects.
  - `PromptDataItem.svelte:346-349` unconditionally clears `promptItem.text = ""` and `promptItem.role = "system"` on every switch to `plain`, `jailbreak`, or `cot`, erasing existing content and role; `isPromptRole` (`:160`) also accepts `"assistant"` which is invalid for `PromptRole` (`"user" | "bot" | "system"`).

## Decisions

### D1 (S1 — Server data health & mid-reroll restore: `HOST-D1-1`, `SRVBACKUP-DG-1` + `exportScrub` sibling)

- **`server/src/data/dataHealth.ts`:**
  - Remove `trashedAt` from `ChatRow`, remove `trashedAt IS NULL` from `state()` (`:124`) and `scanSnapshot()` (`:274`), rename `active` → `members` in `chatOrder`, and pass `characterChats.get(id) ?? []` in `repair_chat_orders` (`:411`).
  - Keep `characterOrder` / `repair_character_order` trash exclusion (`isValidCharacterTrashTime`) untouched. Restoring `missing_chat_order_entry` for previously shortened `chatOrders` heals already-damaged stores automatically.
- **`server/src/data/chatStore.ts` (`walkChatSnapshot`) & `server/src/data/exportScrub/worker.ts`:**
  - In `walkChatSnapshot`, call `snapshotTableGroup(source, "reroll attempt", { chatRerollAttempts: [["chatSeq", "messageId", "generationId", "payload"]] })`. When present, stream metadata (`chatSeq`, `messageId`, `generationId`, `payloadType`, byte size) while enforcing `MAX_REROLL_ROLLBACK_BYTES` and `MAX_REROLL_ROLLBACK_TOTAL_BYTES`, retaining only `{ messageId, generationId }` in RAM.
  - Parse payloads row-by-row with a strict `parseDurableRerollAttempt` helper (permitting omitted `before` / `foreign.value` produced by `JSON.stringify`), verify every `chatSeq` exists in `chatIds`, during `chats` iteration apply `restoreAttemptVariables` before `normalizeChatMeta` and advance `revision = nextRevision(row.revision, 1)` when the target message matches `generationId` and `generationFinal !== 1`, and during `messages` iteration validate raw row and fence columns first before emitting `withCandidateRevision(serialize(restored).text, data)` with `generationFinal: 1`. Restored `chatRerollAttempts` remains empty, and upstream `.bin` export (`readSnapshotFile`) inherits the recovery automatically.
  - In `exportScrub/worker.ts:101-110`, include `["chatRerollAttempts", "payload"]` in the full-export asset reference scan when the table exists.

### D2 (S2 — Server Lua button/form read view: `SCRIPTS1-D1-2`)

- **`server/src/jobs/commandRunner.ts` (`runLuaInteractionTrigger`):**
  - Replace the direct `deps.scriptWorkers.runLua(...)`, manual `flushChatMetadata`, and `bindings.fatal()` block (`:183-218`) with `await setup.runLua(effect.code, ...)` so every button (`onButtonClick`) and form (`onFormSubmit`) trigger enters `bindings.withChatReadView`. Keep `if (job.signal.aborted) return;` after `await setup.runLua(...)`, preserve `failedAt !== "dispatch" || timedOut` (`GenerationRunnerError(500, ...)`) vs dispatch `console.error`, preserve `stopSending` loop break, and remove the unused `bindings` destructure.
- **`server/src/lua/bindings.ts` (`setFullChatMain`, `:1750-1755`):**
  - Fail closed with a warning when `!chatReadView` instead of falling back to the refreshed live scope.

### D3 (S3 — Claude & buffered OpenAI Responses tool follow-ups: `LLM1-D2-2` + Responses sibling)

- **`server/src/llm/anthropic.ts` (`requestClaudeHTTP`):**
  - Pass `abortSignal: arg.abortSignal` to `fetchBuffered` and extract `claudeBufferedFailure(res)` using `providerFailureOptions(res.data, res.status)` and overload detection.
  - Replace the recursive call at `:1176` with an iterative round loop tracking `toolsExecuted`: Round 0 returns failures to the outer loop unchanged; once tool execution starts (`toolsExecuted = true`), follow-up rounds retry only `limitCacheControls(body)` + `fetchBuffered` + `claudeBufferedFailure` up to `db.requestRetrys` using `sleep(toolRetryDelay(attempt), arg.abortSignal)` and `arg.ctx.reportRetry?.()`, returning `{ ...fail, noRetry: true }` on permanent error, abort, or exhaustion (never returning empty `{ type: "success" }`, which outer `minResponseLength` checks would turn into a retryable failure).
- **`server/src/llm/openAI/responses.ts` (`requestHTTPResponsesAPI`, `:631-657`) & `server/src/llm/util.ts`:**
  - Convert the buffered Responses tool loop to the same iterative pattern separating per-round fetch retries from tool execution, and return `{ ...fail, noRetry: true }` on follow-up failure, abort, or exhaustion so neither outer loops nor earlier rounds can re-run tools. Update the `toolRetryDelay` comment in `server/src/llm/util.ts:21`.

### D4 (S4 — Structured Memory rebuild & merge: `SM2-D2-4`, `SM2-D3-1`, `SM2-D3-2`)

- **`server/src/prompt/memory/structured/rebuild.ts` (`SM2-D2-4`, `SM2-D3-2`):**
  - In `withMarkedSections` (`:547-624`), import `PAGE_SLOT_SCHEMAS`, compute `supportsRelationships`, `lockedLegacyRelationships`, and `hasStructuredRelationships = supportsRelationships && !lockedLegacyRelationships && (staged.relationships !== undefined || markedRelationships.length > 0)`. Delete `"relationships"` from `marked` when `hasStructuredRelationships`, destructure `relationships` off `stagedBase` so `lockedLegacyRelationships` never leaks `staged.relationships`, and gate `sections`, `relationships`, and both `live.history` and `staged.history` filters uniformly on `hasStructuredRelationships` and `!lockedLegacyRelationships` (dropping stale seeded legacy `heading === "relationships" && relationshipId === undefined` rows when converted, while leaving `note` pages with `"relationships"` headings untouched).
  - In `rebuildSeed` (`:464-493`), collect `retainedRelationships = pages.flatMap((page) => page.reshaped ? (page.relationships ?? []) : (page.relationships?.filter(relationshipMarked) ?? []))` and include `target.kind === "page" ? [target.pageId] : []` in `namedPages` alongside entries, threads, and facts; rename `seededPage`'s parameter `namedByThread` → `named`.
- **`server/src/prompt/memory/structured/pages.ts` (`SM2-D3-1`):**
  - In `mergedPages` (`:1954-2000`), compute `entrySlots` right after the page-type check (before `convertLegacyRelationshipsSection` consumes IDs) and throw `new MemoryPageToolRefusal("invalid", ...)` if `[...target.sections, ...source.sections].find(({ heading, locked }) => locked && entrySlots.has(heading))` matches. Refuses cleanly in both merge directions across all 5 typed page types with zero partial writes, while permitting disjoint slots, `entries: []`, both-legacy merges, unlocked conversions, and `note` pages.

### D5 (S5 — Lorebook concurrent delete & pinned snapshots: `PERSIST2-DG-4`, `LOREOOC-D2-1`, `LOREOOC-D2-3`)

- **Delete identity verification (`PERSIST2-DG-4`):**
  - In `LoreBookData.svelte` (`:237`, `:307`), capture `recordValueIdentity(value)` (catching `DetachedWrapperError` → `null`) at click time before any `await alertConfirm` and pass `expectedIdentity` into `onRemove(expectedIdentity)`. In `LoreBookList.svelte:767-784` (`removeEntry`), require `recordValueIdentity(book) === expectedIdentity` before mutating (catching `DetachedWrapperError` → `false`), wiring all three template call sites (`:952`, `:988`, `:1025`). Returning `false` skips the child-link cascade too.
- **Settled snapshot orphan checks (`LOREOOC-D2-1`):**
  - In `LoreBookSetting.svelte:61-76`, replace `effectiveCharacter()` with `settledEffectiveCharacter()`, collapsing `overridesOpen` on chat change while unsettled and preserving `previousOrphans` until settled.
  - In `LoreOverrideList.svelte`, derive `ownerState = effectiveCharacterState()` and `ownerSettled = ownerState.state === "head" || ownerState.state === "ready"`, gate `ownerLore` and `orphans` on `ownerSettled` (never calling `mergeOwnerLore([], overrides)` while unsettled), use `settledEffectiveCharacter` in `hasEdits`, guard `resolveOrphan` before `alertConfirm` and after `ensureChatLoaded` (requiring settled state, unchanged `versionId`, `overrides.includes(target)`, and `mergeOwnerLore(...).orphans.includes(target)`), and render existing localized status text for `loading` (`language.loading`), `failed` (`language.characterVersions.loadFailed`), and `missing` (`language.characterVersions.pinnedGoneNotice`).
- **Pinned-chat delete cascade skip (`LOREOOC-D2-3`):**
  - Add synchronous, read-free `chatFollowsHead(ref: ChatRef): boolean` to `src/ts/storage/characterVersions.svelte.ts` (`!!head && (head.type === "group" || chatVersionPin(ref) === undefined)`). Guard head-lore delete cascades (both pre-dialog fence checks and post-`ensureChatLoaded` `setChatMeta` updates) in `LoreBookData.svelte:247-291` and `LoreBookList.svelte:680-718` (`deleteSelected`) with `chatFollowsHead`.

### D6 (S6 — Multi-language creator notes codec & editor: `UI2-D1-1`, `UI2-D1-2`, `UI2-D2-1`, `UI2-D2-2`)

- **`src/ts/util.ts` (`encodeMultilangString`, `parseMultilangString`):**
  - Update `encodeMultilangString` to prepend `data.xx || ""` once and skip `key === "xx"` in the section loop.
  - Update `parseMultilangString` to default `data ?? ""`, match `/(?:^|\n)# \`([^\n\`]+)\`\n([\s\S]*?)(?=\n# \`[^\n\`]+\`\n|$)/g`(preserving empty sections and consuming the separating`\n`so`xx` keeps exact preamble text), and ignore prototype-pollution keys (`**proto**`, `constructor`, `prototype`).
- **`src/lib/UI/GUI/MultiLangInput.svelte`:**
  - Remove the mount-time and button-click `updateValue()` calls; commit to `value` only inside user text `onInput`.
  - Track `lastSyncedValue` and `lastContext` (`popupEditorContext`) in `$effect.pre` so external updates and character switches (including `""` → `""`) re-run `syncFromExternal` — promoting plain `xx` to `{ en: parsed.xx }` in editor state without mutating `value`, preserving non-empty `xx` preambles alongside tagged sections (with its button visible), and resetting `addingLang`.
  - Serialize only non-empty sections (`encodeMultilangString` returning `""` when all sections are empty, never `"\n# \`en\`\n "`) while keeping the active empty draft tab selected locally until switching tabs (which prunes other empty draft tabs). Filter the `"+"`list with`!Object.hasOwn(valueObject, lang)`and guard`onclick`against overwriting existing keys. Pass`optimaizedInput={false}`and a language-scoped`popupEditorContext`to`TextAreaInput`.

### D7 (S7 — Windowed chat editor draft lifetime: `CHATSTORE2-D1-1`)

- **`src/ts/storage/chatStore.svelte.ts` & `src/ts/storage/tests/chatStoreMock.ts`:**
  - Export `ChatMessageRemoval` (`{ chaId: string; chatId: string } & ({ ids: readonly string[] } | { survivingIds: ReadonlySet<string> })`) and `onMessagesRemoved` (implement in `createChatStoreMock` as well to satisfy `ChatStoreModule`).
  - Emit `{ ids }` from `applyRemoval` (`:4904-4920`) and `installChatPatch` (`:3801-3878` when `patch.removed?.length`), and `{ survivingIds }` from `applyChatHydration` (`:3376-3384`) and `applyRemoteChat` (`:8044-8051`) when a full server copy (`!server.window`) projects to a partial window (`hasOlder || hasNewer`). Pass optional `WindowState` into `installRead` so `noteWindow(ref, window)` commits atomically with `holding.chats[slot(id)] = chat` before `changed(key)`.
- **`src/ts/storage/messageEditorDrafts.svelte.ts`:**
  - Import `chatCoordinates` and `onMessagesRemoved`. Gate line `125` on `coordinates && !coordinates.partial && !heldMessageById(ref, messageId)` so window shifts never discard drafts, and subscribe to `onMessagesRemoved` alongside `onChatRemoved` to drop drafts whose `messageId` is deleted or missing from an authoritative `survivingIds` set.

### D8 (S8 — Partial-edit anchor & fuzzy matching: `CBS2-D3-2` + companion `CBS2-D1-4`)

- **`src/ts/parser/partialEdit.ts`:**
  - Stage 2 (`:427-460`): collect bounded `head` and `tail` positions, scan valid pairs within `maxSpanLen = Math.max(Math.ceil(plN.length * 2.5), plN.length + 300)`, reject spans containing `/\n[ \t]*\n/` when `!plN.includes("\n")`, evaluate interior content similarity with linear-time `stripInlineMarkup` + `bigramSimilarity` + middle Dice / CBS-macro precision (`sim >= 0.65` and `middleDice >= 0.5` or CBS precision `>= 0.8`; `sim >= 0.7` when `plMiddle.length < 2`), score confidence in `[0.7, 0.94]` (`< 0.95` so multiple matches open the chooser), sort by confidence descending / length delta ascending / `headPos` ascending, and greedily accept non-overlapping spans up to `MAX_RESULTS`.
  - Stage 3 (`CBS2-D1-4`, `:465-499`): compute `const maxDist = Math.min(CUTOFF, threshold);`, pass `maxDist` to `fastEditDistance`, and accept only `d <= maxDist` with confidence computed against `threshold`/`maxDist`.

### D9 (S9 — MCP same-entry move & client editors: `MCP-D1-2`, `CHARS1-D1-1`, `SCRIPTS2-D1-2`, `SETTINGS2-D1-2` + `RegexList` sibling)

- **`src/ts/process/mcp/filesystemclient.ts` (`MCP-D1-2`):**
  - Extract `parsePathParts`, `getExistingFileHandle`, and three-tier `isSameFileEntry` (normalized segments equality, `sourceHandle.isSameEntry?.(destHandle)`, and canonical on-disk segment resolution via `dir.entries()` only when segment counts match and every segment matches NFC/case-folded). In both `moveFile` and `copyFile`, resolve `sourceHandle` and `destHandle` before prompting, refuse same-entry operations non-destructively before `confirmAccess`, and re-verify `isSameFileEntry` after `await confirmAccess` before mutating disk.
- **`src/lib/SideBars/CharConfig.svelte` & `src/lib/SideBars/Scripts/RegexList.svelte` (`CHARS1-D1-1`):**
  - In `CharConfig.svelte:1213-1221`, capture `chaId`, call `await importRegex([])`, return immediately when empty, re-resolve `findCharacter(chaId)` (aborting if missing, non-character, or trashed), and append to `target.customscript`. In `RegexList.svelte:129-135`, call `await importRegex([])` and return early if empty or if owner / `recordValueIdentity(value)` changed.
- **`src/lib/SideBars/Scripts/TriggerV2List.svelte` (`SCRIPTS2-D1-2`):**
  - Guard `deleteEffect` (`:1737`) and `copyEffect` (`:1774`) against `!type || type.type === "v2EndIndent" || type.type === "v2Header"` (and `v2Else` in `copyEffect`), clamp `selectedEffectIndex` to `-1` when `effects` empties, reject standalone structural markers at `clipboard.value[0]` in `pasteEffect` while still allowing valid copied effects to paste onto a selected `v2EndIndent` row (insert-at-end-of-block), and optional-chain `:2538` in the context menu.
- **`src/lib/UI/PromptDataItem.svelte` (`SETTINGS2-D1-2`):**
  - Add narrow `isPlainRole` (`"user" | "bot" | "system"`) and `isPlainSpecialType` (`"normal" | "main" | "globalNote"`) guards; when switching type to `plain`, `jailbreak`, or `cot`, preserve string `text`, valid `PromptRole`, and valid `type2`, defaulting missing `text` to `""`, mapping `"assistant"` → `"bot"` and invalid/cache `"all"` roles → `"system"`, and defaulting missing `type2` to `"normal"`.

## Slices and Waves

| Slice   | Wave | Size   | Items                                                                            | Summary                                                                                         |
| :------ | :--: | :----- | :------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------- |
| **S1**  |  1   | medium | `HOST-D1-1`, `SRVBACKUP-DG-1` (+ `exportScrub` sibling)                          | Preserve trashed chat IDs in `chatOrders`; replay `chatRerollAttempts` in `walkChatSnapshot`    |
| **S2**  |  1   | small  | `SCRIPTS1-D1-2`                                                                  | Enter `withChatReadView` in button/form Lua jobs; fail closed in `setFullChatMain`              |
| **S3**  |  1   | medium | `LLM1-D2-2` (+ buffered Responses sibling)                                       | Iterative follow-up retry + `noRetry: true` exhaustion in Claude and buffered OpenAI Responses  |
| **S4**  |  1   | small  | `SM2-D2-4`, `SM2-D3-1`, `SM2-D3-2`                                               | Fix rebuild relationship swap/seeding and refuse entry-slot merges against locked legacy text   |
| **S5**  |  1   | medium | `PERSIST2-DG-4`, `LOREOOC-D2-1`, `LOREOOC-D2-3`                                  | Capture lore delete identity, guard unsettled snapshots, skip head delete cascades onto pins    |
| **S6**  |  1   | medium | `UI2-D1-1`, `UI2-D1-2`, `UI2-D2-1`, `UI2-D2-2`                                   | Fix multilang codec empty/`xx` handling and `MultiLangInput` mount/switch/clear/`+` behavior    |
| **S7**  |  1   | medium | `CHATSTORE2-D1-1`                                                                | Keep editor drafts across partial window shifts/eviction; prune on authoritative deletions      |
| **S8**  |  1   | medium | `CBS2-D3-2` (+ sibling `CBS2-D1-4`)                                              | Constrain partial-edit anchor pairing/similarity and clamp fuzzy cutoff to `threshold`          |
| **S9**  |  1   | medium | `MCP-D1-2`, `CHARS1-D1-1`, `SCRIPTS2-D1-2`, `SETTINGS2-D1-2` (+ `RegexList` fix) | Guard same-entry `fs_move_file`, regex import race, `v2EndIndent` hotkeys, and prompt type swap |
| **S10** |  2   | small  | Guide & audit sync                                                               | Update structure guides + audit status, run full V1 + doc/test/format checks sequentially       |

Wave 1 slices (`S1`–`S9`) touch 100% disjoint product and test files and may be executed in any order or in parallel. `S10` runs last across the combined tree.

### 1. S1 — Server Data Health & Mid-Reroll Backup/Restore (_medium_)

Wave 1 (disjoint). Implements D1 (`HOST-D1-1`, `SRVBACKUP-DG-1` + `exportScrub` sibling).

- Files:
  - `server/src/data/dataHealth.ts`
  - `server/src/data/chatStore.ts`
  - `server/src/data/exportScrub/worker.ts`
- Implement:
  - D1: stop filtering out `trashedAt IS NOT NULL` in `dataHealth.ts` `state()`, `scanSnapshot()`, and `repair_chat_orders`; validate and apply unfinished `chatRerollAttempts` journals during `walkChatSnapshot` (covering snapshot restore, v2 archive import, and upstream `.bin` export); include `chatRerollAttempts.payload` in `exportScrub/worker.ts` full-export asset scanning.
- Tests & V6:
  - Add V6-failing-first cases to `server/src/tests/dataHealth.test.ts` (clean scan with trashed chat, `repair_chat_orders` + snapshot restore round-trip, recovery of previously stripped trashed chat ID) and across `server/src/tests/rerollRecovery.test.ts`, `server/src/tests/restoreStage.test.ts`, `server/src/tests/chatStore.snapshots.test.ts`, `server/src/tests/backups.snapshots.test.ts`, and `server/src/tests/backups.test.ts` (snapshot restore mid-reroll for blank and half-streamed replies with variable rollback + foreign writes kept, v2 export + import mid-reroll with asset only in journaled reply, legacy snapshot without `chatRerollAttempts`, stale row ignored, malformed/over-budget rows rejected).
- Focused run: `pnpm check:changed`, `pnpm --silent test:agent server/src/tests/dataHealth.test.ts server/src/tests/rerollRecovery.test.ts server/src/tests/restoreStage.test.ts server/src/tests/chatStore.snapshots.test.ts server/src/tests/backups.snapshots.test.ts server/src/tests/backups.test.ts`, plus slow `pnpm --silent test:agent server/src/tests/restoreWorker.test.ts`.

### 2. S2 — Server Lua Button/Form Read View (_small_)

Wave 1 (disjoint). Implements D2 (`SCRIPTS1-D1-2`).

- Files:
  - `server/src/jobs/commandRunner.ts`
  - `server/src/lua/bindings.ts`
- Implement:
  - D2: route `runLuaInteractionTrigger` through `setup.runLua` so `button` and `form` runs enter `bindings.withChatReadView`; fail closed with a warning in `setFullChatMain` when `!chatReadView`.
- Tests & V6:
  - Add V6-failing-first cases in `server/src/tests/commandRunner.test.ts` covering both `button` and `form` commands paused on `alertInput`: external append/edit during wait + `setState` flush causes `setFullChat(stale)` to refuse and preserves external messages and `$__flag`; indexed `setChat` / `removeChat` resolve captured IDs and refuse same-field conflicts; own-write happy path and multi-trigger sequential visibility continue working.
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent server/src/tests/commandRunner.test.ts server/src/tests/luaBindingsFences.test.ts server/src/tests/luaBindings.test.ts server/src/tests/chatMetadataCoalescingEvents.test.ts`.

### 3. S3 — Claude & Buffered OpenAI Responses Tool Follow-Up Retry (_medium_)

Wave 1 (disjoint). Implements D3 (`LLM1-D2-2` + buffered OpenAI Responses sibling).

- Files:
  - `server/src/llm/anthropic.ts`
  - `server/src/llm/openAI/responses.ts`
  - `server/src/llm/util.ts`
- Implement:
  - D3: convert `requestClaudeHTTP` and `requestHTTPResponsesAPI` buffered tool follow-ups to iterative loops that retry only the follow-up fetch via `toolRetryDelay` + `reportRetry` after tools run, returning `{ ...fail, noRetry: true }` on permanent error, abort, or retry exhaustion; propagate `abortSignal` and `providerFailureOptions` in `requestClaudeHTTP`.
- Tests & V6:
  - Add V6-failing-first fake-timer cases in `server/src/tests/llmProviderAdapters.retries.test.ts` driven through `requestChatDataOuter`: Anthropic 529/500/empty-content follow-up recovery without re-running side-effecting tools, exhaustion returning `{ type: "fail", noRetry: true }`, permanent 400/401 and abort stopping immediately, multi-round tool chains running each tool once, Round 0 transient failures still delegating to `requestChatDataOuter`, and buffered OpenAI Responses exhausted follow-up returning `noRetry: true` without outer re-send.
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent server/src/tests/llmProviderAdapters.retries.test.ts server/src/tests/llmProviderAdapters.test.ts server/src/tests/llmResponsesApi.test.ts server/src/tests/llmRequests.test.ts server/src/tests/llmCharsetRetries.test.ts`.

### 4. S4 — Structured Memory Rebuild & Page Merge (_small_)

Wave 1 (disjoint). Implements D4 (`SM2-D2-4`, `SM2-D3-1`, `SM2-D3-2`).

- Files:
  - `server/src/prompt/memory/structured/rebuild.ts`
  - `server/src/prompt/memory/structured/pages.ts`
- Implement:
  - D4: drop legacy `relationships` section and legacy `relationships` history rows in `withMarkedSections` whenever `hasStructuredRelationships` holds (guarding locked legacy sections against `staged.relationships` and leaving `note` pages untouched); include retained relationship `target.pageId` targets in `rebuildSeed` `namedPages`; refuse `mergedPages` in both directions when either page holds a locked legacy section in a slot where structured entries exist.
- Tests & V6:
  - Add V6-failing-first cases in `server/src/prompt/memory/structured/rebuild.test.ts` (converted `userCorrected`/`pinned`/`suppressed` legacy relationships including empty `staged.relationships: []` pass `parseRestoredRecords`, unconverted legacy section kept, locked legacy protected against synthetic `staged.relationships`, `note` page untouched; `rebuildSeed` and seed→patch→swap preserving unmarked target page IDs across marked/`reshaped`/chained targets without duplicates or dangling links), `server/src/prompt/memory/structured/entries.test.ts`, `server/src/prompt/memory/structured/pageSchemas.test.ts`, and `server/src/tests/structuredMemoryRoutes.pages.test.ts` (400 refusal in both merge directions across typed slots with zero writes, while disjoint slots and `entries: []` succeed).
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent server/src/prompt/memory/structured/rebuild.test.ts server/src/prompt/memory/structured/entries.test.ts server/src/prompt/memory/structured/pageSchemas.test.ts server/src/prompt/memory/structured/restore.test.ts server/src/tests/structuredMemoryRoutes.pages.test.ts server/src/tests/memoryTasks.rebuild.test.ts`.

### 5. S5 — Lorebook Concurrent Delete & Pinned Snapshot Integrity (_medium_)

Wave 1 (disjoint). Implements D5 (`PERSIST2-DG-4`, `LOREOOC-D2-1`, `LOREOOC-D2-3`).

- Files:
  - `src/ts/storage/characterVersions.svelte.ts`
  - `src/lib/SideBars/LoreBook/LoreBookData.svelte`
  - `src/lib/SideBars/LoreBook/LoreBookList.svelte`
  - `src/lib/SideBars/LoreBook/LoreBookSetting.svelte`
  - `src/lib/SideBars/LoreBook/LoreOverrideList.svelte`
- Implement:
  - D5: verify click-time `recordValueIdentity` inside `removeEntry` across character, folder, child-row, and module lore paths; settle-guard `LoreBookSetting` auto-open and `LoreOverrideList` orphan display, `hasEdits`, and pre/post-await `resolveOrphan` with localized status messages; add `chatFollowsHead` and skip head-lore delete cascades and fenced refusals when the selected chat is pinned.
- Tests & V6:
  - Add V6-failing-first cases in `src/lib/SideBars/LoreBook/LoreBookData.delete.test.ts`, `src/lib/SideBars/LoreBook/LoreBookList.test.ts` (concurrent `patchRawCharacter` / `applyRaw("modules", ...)` reordering during single and folder confirm keeps shifted entry/folder and child links intact; click-time capture deletes shifted row when clicked after shift; single, folder, and bulk head deletes preserve pinned chat child links even if pinned during dialog or fenced), and `src/lib/SideBars/LoreBook/LoreOverrideList.test.ts` (loading/failed/missing pinned snapshots stay collapsed with no false orphans, genuine orphans auto-open once settled, in-flight snapshot invalidation cancels `resolveOrphan`).
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent src/lib/SideBars/LoreBook`.

### 6. S6 — Multi-Language Creator Notes Codec & Editor (_medium_)

Wave 1 (disjoint). Implements D6 (`UI2-D1-1`, `UI2-D1-2`, `UI2-D2-1`, `UI2-D2-2`).

- Files:
  - `src/ts/util.ts`
  - `src/lib/UI/GUI/MultiLangInput.svelte`
- Implement:
  - D6: fix `encodeMultilangString` (`xx` loop skip) and `parseMultilangString` (empty sections, leading `\n`, prototype key guard); rework `MultiLangInput` to commit only on user edits, resync cleanly on `value` / `popupEditorContext` changes, preserve preambles, prune empty sections without saving blank headings, and filter existing languages out of `+`.
- Tests & V6:
  - Add V6-failing-first cases in `src/ts/util.test.ts` (`parseMultilangString` with empty `ko` before `ja` preserves `ja`, `encodeMultilangString` + `parseMultilangString` round-trips `{ xx: "Intro", en: "X" }`) and `src/lib/UI/GUI/MultiLangInput.test.ts` (new, already covered under `ui-theming` in `docs/structure/ownership.json`: zero writes on mount/tab switch/empty switch, character switch to plain notes preserves and displays notes, clearing non-final `ko` keeps `ja`, clearing single language writes `""`, `+` hides and refuses overwriting existing languages).
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent src/ts/util.test.ts src/lib/UI/GUI/MultiLangInput.test.ts src/lib/UI/GUI/guiRendering.test.ts src/lib/SideBars/CharConfig.popupEditor.test.ts`.

### 7. S7 — Windowed Chat Editor Draft Lifetime (_medium_)

Wave 1 (disjoint). Implements D7 (`CHATSTORE2-D1-1`).

- Files:
  - `src/ts/storage/chatStore.svelte.ts`
  - `src/ts/storage/messageEditorDrafts.svelte.ts`
  - `src/ts/storage/tests/chatStoreMock.ts`
- Implement:
  - D7: make `noteWindow` atomic inside `installRead`; add `ChatMessageRemoval` / `onMessagesRemoved` emissions on authoritative removals and full-to-tail projections; retain drafts across partial window shifts/evictions while pruning on `onMessagesRemoved`.
- Tests & V6:
  - Add V6-failing-first cases in `src/ts/storage/tests/chatWindowClient.test.ts` and `src/lib/ChatScreens/Chat.draft.test.ts`: message, stored-translation, cached-translation, and partial drafts survive `loadChatWindow` jump, `ensureChatTailLoaded` send, and `trimLoadedChats` eviction + `ensureChatWindowLoaded` reopen, while local `removeMessages`, remote patch `removed`, full-transcript projection deleting an entry, and `ensureFullChatLoaded` still drop drafts for deleted messages only.
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent src/ts/storage/tests/chatWindowClient.test.ts src/lib/ChatScreens/Chat.draft.test.ts src/ts/checkpoints/chatTrash.test.ts`.

### 8. S8 — Partial-Edit Anchor & Fuzzy Matcher (_medium_)

Wave 1 (disjoint). Implements D8 (`CBS2-D3-2` + companion `CBS2-D1-4`).

- Files:
  - `src/ts/parser/partialEdit.ts`
- Implement:
  - D8: bound Stage 2 anchor pairing by span limit, paragraph breaks (when single-line selection), interior bigram similarity, confidence `< 0.95`, and non-overlapping greedy deduplication; clamp Stage 3 `fastEditDistance` cutoff to `Math.min(CUTOFF, threshold)`.
- Tests & V6:
  - Add V6-failing-first cases in `src/ts/parser/tests/partialEdit.test.ts` and `src/lib/ChatScreens/PartialEditController.test.ts`: audit three-paragraph shared-opening trigger targets only paragraph 3 and block-delete preserves paragraphs 1–2; single-line shared opening resolves inner span; earlier `head` + masked `*She*` target falls through cleanly to Stage 3; unrelated `head`/`tail` returns `[]`; long Markdown link and `{{char}}` CBS spans still match via `anchor`; repeated `tail` selects full span; two identical emphasis paragraphs return both ranges; 220-char unmatched selection (`CBS2-D1-4`) returns `[]`.
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent src/ts/parser/tests/partialEdit.test.ts src/lib/ChatScreens/PartialEditController.test.ts`.

### 9. S9 — MCP Same-Entry Move & Character/Trigger/Prompt Editors (_medium_)

Wave 1 (disjoint). Implements D9 (`MCP-D1-2`, `CHARS1-D1-1`, `SCRIPTS2-D1-2`, `SETTINGS2-D1-2` + `RegexList` sibling).

- Files:
  - `src/ts/process/mcp/filesystemclient.ts`
  - `src/lib/SideBars/CharConfig.svelte`
  - `src/lib/SideBars/Scripts/RegexList.svelte`
  - `src/lib/SideBars/Scripts/TriggerV2List.svelte`
  - `src/lib/UI/PromptDataItem.svelte`
- Implement:
  - D9: detect and refuse same-entry `fs_move_file` / `fs_copy_file` pre- and post-confirm without deleting or prompting; re-resolve `findCharacter(chaId)` and append imported regexes in `CharConfig` (and make `RegexList` cancel a no-op); protect `v2EndIndent` / `v2Header` in `deleteEffect` / `copyEffect` / `pasteEffect` while keeping paste-onto-`v2EndIndent` insert-at-end working; preserve string `text`, valid `PromptRole`, and valid `type2` (normalizing `"assistant"` → `"bot"` and cache `"all"` → `"system"`) when changing prompt item types to `plain` / `jailbreak` / `cot`.
- Tests & V6:
  - Add V6-failing-first cases across `src/ts/process/mcp/tests/filesystemclient.test.ts` (identical/slash-variant move, case-only move on case-insensitive FS both with and without `isSameEntry`, case-sensitive distinct rename/overwrite still works, same-entry copy, TOCTOU check), `src/lib/SideBars/CharConfig.scripts.test.ts` (new, already covered under `characters-modules` in `docs/structure/ownership.json`: cancel and valid import during concurrent `applyRawCharacter` + trashed/removed character guard), `src/lib/SideBars/Scripts/RegexList.test.ts` (cancel no-op), `src/lib/SideBars/Scripts/TriggerV2List.test.ts` (keyboard `Delete` and `Ctrl+C`/`Ctrl+V` on `v2EndIndent`, pasting valid effect onto `v2EndIndent`, normal inner delete), and `src/lib/UI/PromptDataItem.test.ts` (`plain`/`jailbreak`/`cot` round-trip preserves `text`, `role`, `type2`; `chatML`/`cache`/`chat` transitions normalize safely).
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent src/ts/process/mcp/tests/filesystemclient.test.ts src/lib/SideBars/CharConfig.scripts.test.ts src/lib/SideBars/Scripts/RegexList.test.ts src/lib/SideBars/Scripts/TriggerV2List.test.ts src/lib/UI/PromptDataItem.test.ts`.

### 10. S10 — Guide Updates, Audit Status Sync & Full Verification (_small_)

Wave 2 (depends on S1–S9).

- Files:
  - Affected owning guides under `docs/structure/` (`self-host-server.md`, `server-backups.md`, `server-resources.md`, `scripts-triggers.md`, `llm-requests.md`, `structured-memory/rebuild.md`, `structured-memory/pages.md`, `lorebook-editor.md`, `persistence.md`, `ui-theming.md`, `global-api.md`, `chat-store.md`, `cbs-rendering/display.md`, `mcp.md`, `characters-modules.md`, `settings-i18n.md` — note `server-resources.md` has 183 B and `characters-modules.md` has 3,454 B under their soft limits, so keep additions tight and run `pnpm docs:ledger <guide>` on modified guides).
  - `docs/reports/audits/codebase/static-audit-2026-12-10.md` and `docs/reports/audits/README.md` (record Phase 2 remediation commits and companion P3 `CBS2-D1-4` closure).
- Implement:
  - Sync T5-clean behavioral contracts, test coverage notes, and new test file ownership verification (`pnpm docs:owner src/lib/UI/GUI/MultiLangInput.test.ts src/lib/SideBars/CharConfig.scripts.test.ts`); sync audit report status; run full verification sequentially (`pnpm check`, bare `pnpm --silent test:agent`, `pnpm check:tests`, `pnpm check:docs`, `pnpm format:check`).

## Limitations and Deferred Boundaries

- **Adjacent P2 defects left separate:** `LOREOOC-D1-1` (windowed override reload on first click), `LOREOOC-D2-2` (head lore activation link on pinned chat), `SM2-D2-1` / `SM2-D2-2` (Structured Memory history revert and relationship lock merge), `CHARS1-D2-1` / `SCRIPTS2-D1-4` (regex import validation/defaults), and outer `responseRejection` retry across all providers (`outer.ts:214-220`) stay out of scope unless scheduled in Phase 4.
- **Partial `windowRefreshCopy` refreshes in `chatStore.svelte.ts`:** refreshing a partial window from the server without a `ChatPatch` or full transcript cannot distinguish deletion from a shifted slice; dormant drafts clear on full hydration, chat deletion, or tab reload.
- **Case-only `fs_move_file` on case-insensitive volumes:** `MCP-D1-2` refuses same-entry moves non-destructively instead of performing a two-step temp-file rename (which cannot rename parent directories and risks stranding files under File System Access API locks).
- **Guide budget headroom:** `docs/structure/server-resources.md` sits 183 bytes under its `40,000`-byte soft limit (and `docs/structure/network-jobs.md` remains `near` at 36,265 bytes from prior work), so guide updates in `S10` must be kept concise without trimming unrelated sections.

## Not In This Plan

- Phase 3 wrong-result P1s (11 findings) and approved dead-code/UI removals (`GLOBALAPI-E2-2`, `LOREOOC-EG-1/2`, `CBS1-E1-7`, `LLM2-E1-6/E1-8/E2-4`, `PERSIST1-EG-1`, `GEN3-E1-5/E3-5`, `SRVBACKUP-E2-4`, `ASSETS-E1-7`, `SM4-E1-4/E3-1`).
- Phase 4 P2 (157 findings) and High efficiency (32 findings plus `SM3-E2-1`, `MEM1/2-E2-3`, `MEM1-D1-1/DG-1`).
- Phase 5 P3 (remaining after companion `CBS2-D1-4`), Med/Low efficiency, and test-only dead code.

## Manual Checks

- **MCP case-only `fs_move_file` (`MCP-D1-2`):** in Chrome or Edge on Windows or macOS with `internal:fs` enabled on a picked folder, call `fs_move_file` with `"Report.txt"` → `"report.txt"` and `"Sub/Report.txt"` → `"sub/report.txt"`; verify the app returns the same-file error without prompting and both files remain intact.
- **Windowed editor drafts (`CHATSTORE2-D1-1`):** in a real browser on a long windowed chat, type unsaved changes in both a message editor and a stored-translation editor, jump via search or bookmark outside the held window, then jump back; verify both drafts retain their unsaved text.
- **Partial-edit multi-paragraph delete (`CBS2-D3-2`):** in a real browser with block partial edit enabled on a three-paragraph message whose first and third paragraphs share an opening and whose third paragraph contains emphasis, hover and delete the third paragraph; verify only the third paragraph is removed.
