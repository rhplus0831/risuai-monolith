# Deferred Work

Work that finished plans named and left: features put off, a plan's Later list, defects and gaps a slice saw and did not fix, code paths without a test, and stale wording. Each entry came from a plan's close-out notes in the [plan archive](../archived-plan/README.md), which held them until 2026-11-11. Device and browser checks are in [manual checks](manual-checks.md). What the slices decided or accepted is in the guides: that queue was emptied on 2026-11-11.

- A heading is the plan; its text is `git show <commit>:<path>` from the archive's table. Plans are in the order they were archived.
- Every entry was read against the code, the tests, and the guides on 2026-11-11. What was done, what named code that is gone, and what a guide or [known issues](known-issues.md) already states was removed; what is left was still true and recorded nowhere else. Nothing was run, so confirm an entry in the code before acting on it.
- Delete an entry when it is done or the owner drops it. A confirmed defect moves to [known issues](known-issues.md).

## Model Profiles

- Global provider toggles moving to profiles (O7: `reverseProxyOobaMode`, `vertexRegion`).

## Translation

- The optional phase 4: greeting translation.

## Per-Chat Toggles and Toggle Presets

- Drop the read-only legacy `globalChatVariables` collection with a one-time seed of each chat's map after a release has passed.
- Decide an explicit default in the toggle grammar (a cross-user `.risup` format change).
- Similarity sorting and partial apply; `.risutoggle` export and import; plugin, MCP, and chat-command exposure of presets; writing toggle values from CBS, Lua, or triggers.

## Large Asset Import and Export

- Deferred out of the plan: the Safari/WebKit streamSaver fallback that keeps whole exports, "Export All Chats" building a whole history, and unbounded persona and preset decoders.

## Sidebar Chat Status

- `SideChatList.svelte` rows have no badge.

## Settings UI Reorganization

- The fetched WaveSpeed model list resets when Image Generation is left.
- The subtitle tool's Whisper mode uses the OpenAI key with no status or link there.

## Open Bug Fixes

- C5: a `#share_module` whose save a conflict discarded still has its pending share cleared.
- C2, P1, and I1 added strings to `en.ts` (and `ko.ts` where translated); the other locales show them in English.

## Boot Resource Cache

- A browser's first boot still downloads the whole compressed read (6 s at 10 Mbps on the measured data); the client's work after the read is unchanged.

## Heap Memory Reduction

- Found by M0, not sliced: the settings prepare the description and first message for token counts on the main thread; the original tokenization measurement was 17–22 s for a 1.7 MB description.
- D3 candidate: a Svelte `Batch` kept alive by an `{#await}` block holds the previous `parserAssetInputs`, so a server-deleted module's assets stay reachable (+17.2 MB in the driver's `boot-module-delete` step).
- B1/B2: a same-record unproxied list or tuple assigned to a module's `assets` is frozen in place (later edits through its source wrapper throw); a same-id `replaceCharacterRecordAt` with the character's own frozen list re-stamps that field; in DEV `module.assets = module.assets` nests Svelte's inspectable proxies.
- C2: layers declared inside an imported file are not detected.
- D1: a throwing mutator's shrink, a local field replacement's cached node, other by-id lists, nested containers' Svelte targets, `defineProperty` length sets and deleted ids' per-character metas are not pruned (all bounded by installed data or small).
- Drivers: readiness and cleanup in `measureHeap.mjs` and `measureFileSources.mjs` check `exitCode` only (a signal-killed server child is missed); no server-side egress accounting.

## Search

- 2a: the matcher's case fold is `toLowerCase` plus a final-sigma fold, not full Unicode case folding (ſ/S, ϐ/Β).
- 2b: a row renamed under the filter hides once its name no longer matches.
- 3a: the navigation page and Model tab labels are repeated in `searchIndex.ts` (`PAGES`, `MODEL_TABS`) because `Settings.svelte`'s `navGroups` cannot be imported.
- 4b: the previous error line stays visible during the next debounce.
- Not in the plan: the persona list itself has no name filter.

## RisuNest Small Wins

- P1: a hash failure that recovers reports the plugin once more.
- S1: `bootstrap.safeBoot.test.ts` duplicates the service-worker test's mock preamble.

## Upstream `.bin` Compatibility

- S2's 11 tests were written after Sol's review and not reviewed by Sol.

## Audit Findings and Performance Leftovers

- 3a: `loadRequestDb` re-reads every settings record per job and per `presetChain` pick; the Lua character setters (`patchCharacter`) parse the record about five times per call.
- 3g: still whole: patches no smaller than the record and server `enabledModules` writes; imports and other whole-write callers publish plain refs.
- 4e: VOICEVOX stays on raw `fetch`.
- 4f: no server fallback for a share POST without a worker; shares and other deep links before first setup; `window.innerWidth` read at mount only.

## Timing-Dependent Tests

- The slowest gated test, `importRealm` "refuses a card or asset chunk over MAX_PNG_TEXT_CHUNK_BYTES...", takes 2-4 s alone and about 27 s under the overload.
- Gated explicit 60 s timeouts now repeat the default and could go.
- Test copies of production constants: `SAVE_DEBOUNCE_MS` in `mutationStoresHarness.ts` copies the unexported production `DEBOUNCE_MS`.
- Coverage gaps: `mcpSse`'s scan bound has no slack; other partial `vi.mock(importOriginal)` mocks were not audited for Vitest 4 keeping the first registry across `resetModules`.

## Generation Stage Spinner

- An attach replays only the current stage, so a quick memory step can hide the first `preparing`.

## Upstream Integration

- UP3: the `current` harness target's migration step fails on a backup with a `_coldpluginIndex` pointer, because memory cold storage starts empty (documented).

## Combine Audit Fixes

- The audit's evidence stays outside the repository in `/home/codex/metatron-stage/combine-audit/evidence/`.

## Context Usage Meter

- The deferred Recalculate: it needs a preview job that writes nothing.
- The memory-mode "may run memory" hint was not built.

## Deep Audit Fixes

- The plan's **Deferred** table groups the remaining audit findings into the follow-up plans it names: dictionary ids, boot bytes, rendering.

## Chat Lore Override States

- Out of scope by the plan: a marker in the character tab for overridden entries; an off control for chat-local lore; refreshing an off copy from its original when it is turned back on.

## Mobile Resume Reliability

- Set aside by the plan, each needing its own design if the diagnostics ever show it: keeping the browser's diagnostics across an Android process kill; the completion push sent before the post-reply emotion/image work and final write; push on job errors (a product decision); the earlier Web Push locale and iOS/desktop leftovers.

## HypaV3 Token Budget

- Out of scope by the plan: a trigger independent of `C`; token mode for HypaV2 or SupaMemory.

## Boot Bytes

- Not planned: characters as a sidebar projection (Q3).

## Per-Event Server Work

- Not planned: retiring `patch` for `delta` once an older client can be refused (both sockets now send `proto=1` as that boundary, with no floor: Incremental Chat Transport D4); the chat's summary on the job socket for the owner's own list.

## Server Byte Budgets

- Not planned (the plan's Later list): page-hash reuse across checkpoint saves; restore and import progress as NDJSON with a prepare/commit split for the version-2 import; a streaming validator that keeps no id sets.

## Guide Budgets

- Not planned (the plan's Later list): a per-plan docs budget compared through `--report`; a second reader pass over the smallest guides for the prose rules.

## Guides To Source

- Not planned (the plan's Later list): a `Files` generator from the owned modules' exports.

## Render Work Budget

- Not planned (the plan's Later list): F3 (the mount profile did not settle between single runs); reversing Q4 (let dispatched transform requests finish) or Q2 (selected-range export); the `measureChats.mjs` settling delay.

## Plugin Storage and Data API

- Not planned (the plan's Later list): a streamed `getDatabase` transfer into the iframe; device-local large storage spaces; changing `getDatabase()`'s default once the developer access recorder has run on the owner's plugins (Q5).

## Reroll Candidates

- The plan's Later list defers a single-candidate delete control and pruning older messages' candidates at the commit boundary.

## Implementation Audit Fixes

- Not planned: the 12 findings excluded as edge cases and the deferred media URL lifetimes (AL U1); the seven audit reports are in [reports/audits](../reports/audits/).

## Chat Store and Structured Memory Sweep

- Deferred group, in the archived plan's Deferred section: trim costs.

## Multi-Client Data Safety Checks

- Deferred (the archived plan's Deferred section): two server processes on one data directory; the `pnpm test:e2e` runtime budget.

## Module Headers

- Slice 6 (server-generation) did not run (Q1); its path list is in the archived file.
- The plan's D7 sweep session is for the owner to start; it was not run.
- Not planned (the plan's Later list): a `missing-header` rule in `pnpm check:docs`; the identifier check and `Files` generator Guides To Source left; the same measure over the remaining guides.

## Found Issues Decisions

- A crafted restore whose keys are unicode-escaped can slip past D2's SQL prefilter and keep its bytes; retries are unaffected.

## Structured Memory Section Growth

- Relationship projection, put off by the owner on 2026-11-05 as scope B of the section growth work (scope A landed in `72e509ce3` and `596ab8cb2`): `retrieve.ts` projects `event.relationshipShifts` into the newest record per directed (from, to) pair over the covering events, for the pages on stage, named, or linked in the send (as `pageKnowledge` does); `card.ts` renders the relation clause on the page line; `relationships` either leaves `RELATED_SLOTS` or stays as the fallback for a pair with no shift. About 350 to 450 lines in two slices, with tests, `read.md` and `records.md`.
- Not justified by the [2026-11-08 replays](../reports/measurements/server/relationship-shifts-2026-11-08.md): the projection would have repeated the `relationships` sections line for line. The case that would justify it is a long chat (30 or more windows) whose side characters relate to each other and whose `relationships` sections reach the slot budget; replay such a chat the same way first. A shift's `direction` is free text, so a projected clause needs a clamp or a fixed vocabulary before anything else.

## Memory Panel Readability

- Not planned (the plan's Not In This Plan list): deleting a section by hand, changing a page's type, and editing `links`; editing an event's key lines, state changes, knowledge, or participants; help text for 기록기, 억제, and 채택; a Korean rename of the shared memory surfaces (the settings page, the preset, the toggle, the meter); Markdown rendering of record text and a natural-language command terminal; an `e2e` spec for the panel.

## Structured Memory Recent Timeline

- Not planned (the plan's Not In This Plan list): a raw window measured in tokens, or one that keeps history until the context is full; chapter or arc summaries of what is older than the timeline; opening the events lane more often, or any change to its thresholds; a share per chat (shares as a preset setting landed on 2026-11-12); a change to `eventSummaryChars`, `keyLinesPerEvent`, or anything the writer stores; card text that stays byte-stable for a provider's prompt cache.

## Per-Chat Memory

- Not planned (the plan's Not In This Plan list): an embedding model per chat; a character-level default for new chats, or "apply to every chat of this character"; converting records to summaries or summaries to records on a mode change, beyond the existing adoption; removing `supaMemory` or `supaMemoryOnCount` from stored records; Hanurai, HypaV2, or SupaMemory as per-chat modes of their own; preset fields that only some chats override.
- Left by the run: writers inside a job check the chat's algorithm only when admitted (memory.md Limitations); a send's in-job HypaV3 checkpoint was a found-issues entry, fixed in `dc8f1e150`.

## Timeline Reading View

- Not planned (the plan's Not In This Plan list, `git show 821772f17^:docs/plan/timeline-reading.md`): searching the original messages from the memory panel (proposed as its own session on 2026-11-18); a filter by participant or by grade, and sorting options.

## Timeline Chapter Synopses

- Not planned (the plan's Not In This Plan list, `git show b217b9738^:docs/plan/timeline-chapters.md`): editing a chapter's title or synopsis by hand, and merging or splitting chapters (a chapter is remade or removed); a second level over chapters, and one "story so far" text (C6: one level until chapters have been used).

## Structured Memory Reply-Only Recording

- Not planned (the plan's Not In This Plan list): a source that records that its text was not read, so that an edit of an unread user message marks nothing for a re-record; filtering the chat that CBS reads in the writer's instructions and custom frames; citing the leftover user messages at adoption time; showing user messages to the writer as context only, or a per-chat override of the switch; leaving user messages out of the evidence lane or the projection; any change to HypaV3's `doNotSummarizeUserMessage`.
- Left by the run: a character's `request` trigger or a plugin's `beforeRequest` hook can still put user messages into a writer request (writer.md Limitations).

## Lore Budget Send Stop

- Not planned (the plan's Not In This Plan list): a place to turn a chat's warning back on while the context meter is off; a "send once anyway" button and a notice in the message bubble; stopping a later round, a later group speaker, or a plugin, auto mode, multisend, command, or DevTool send; checking the budget in the tab before the message is stored; a localized text for the alerts of a stop (a follow without a waiting caller, a draft that was put back, a reroll whose replies could not be put back); a limit the terminal's parser refuses, such as a negative one, which gets the alert and never the dialog; any change to how the budget pass picks entries or to the token limit's default. What a preview's activation stores and the 4096 `max` on both token limit inputs are in [found issues](found-issues.md).

## Generation Progress Window

- Not planned (the plan's Not In This Plan list): live reply text on a client that did not start the job (a read-only attach to the job socket); a per-profile or per-preset Half Streaming switch; final statistics on the reply (total time, tokens, average speed), provider-reported usage, and exact counts; a "waiting for the first token" label (`output.since` would allow it); replacing `foreignJobs` discovery (`GET /api/generations/current`) with the feed entry; a Stop button in the progress window, dragging it, and remembering its collapsed state across reloads; any change to the owner's ring, the job socket's events, or who may attach to it; checkpoints for a Half Streaming reply; the buffered reply steps at the end of a Half Streaming reply; Half Streaming for `OobaLegacy` (`mancer`) models (its string stream is read whole since 2026-11-15; the exclusion in `runner.ts` and the test that asserts it are still there); passing the streaming preference to a plugin provider.

## OOC Session

- Not planned (the plan's Not In This Plan list): an `ooc` job kind with server-side storage, so an answer survives a reload and shows on another device while it streams (`/api/ooc/answer` streams from the server but is no job and stores nothing); asking while the chat generates (a job outside the chat slot, or a prompt assembled without a job); reopening an earlier segment; a per-message "ask about this message" entry, a `/ooc` command, and a hotkey; group chats; sending an exchange back to the chat (one-shot steering of the next reply, or adding to the author's note); tools in an OOC answer, Structured Memory's page tools included; a summary of a segment made by an auxiliary model at refresh; excluding OOC-marked messages inside the chat from memory (RisuBard's separate feature). Plan: `git show 4699d470e:docs/plan/ooc-session.md`.
- Left by the run: a provider that appends a midway error to its stream text has it stored as the answer, and an OOC answer that was streaming when the page reloaded is neither resumed nor stored: only its partial text comes back, from this browser's `localStorage` (chat-pipeline.md, OOC Session limitations).

## Structured Memory Greeting Source

- Not planned (the plan's Not In This Plan list): a memory hook on character card writes or `fmIndex` changes, and any automatic reaction to a changed greeting (D5); a greeting citation in a page section (D7); recording an existing chat's greeting automatically as a window of its own (D2); the greeting in HypaV3, SupaMemory, or Hanurai beyond the projection's `null` memo; showing the greeting in Coverage with the processed text a send uses. Plan: `git show 036f3ffb6:docs/plan/structured-memory-greeting-source.md`.
- Left by the run: until a re-record or a rebuild, a changed greeting keeps the old greeting's facts in memory and leaves the new one out of the prompt (D5, shown as "changed").

## Upstream Intake 3

- Deferred (D1): upstream `66ab5e5f5`, which skips the call into a Lua engine whose script registered no edit listener. Metatron loads the script in a one-use engine for every hook, so one load's registrations cannot show that another load may be skipped. A later design has to decide from something other than one load's registrations, keep a script's own `callListenMain` dispatcher working, keep `editRequest`'s result identical between a run and a skip (`attributionExact` in `server/src/prompt/assemble.ts`), and account for what a top level can do by itself. Revisit on a report of slow chat rendering with Lua modules. The drafting session's rough timings are in the plan's D1. Plan: `git show 4d185ae5f:docs/plan/upstream-intake-3.md`.
- Not planned: the request options the NovelAI `nai-diffusion-5-full-medium` model lacks. The owner's test of 2026-11-21 found a request accepted with some options left out; which options was not recorded and has to be read from a request before the work starts. `src/ts/process/stableDiff.ts` sends the stored model name as it is and has no version 5 branch.

## Tokenizer Worker

- Later (Q3): stopping a job or a memory task does not end the token count it started. The counter gives up an outstanding count only for a caller that passes a signal (the count route, the runner's tool-schema count, and `jobChatTokenCounter`). These pass none, and each would need the job's or the task's signal: the output meter's `countLocal`, and `tokenizeNum` in `server/src/prompt/runner.ts`; `tokenizeNum` in `server/src/llm/requests.ts`; the translation runner; the memory task host's chat counter and `tokenize` (raced against the task's signal with `untilAborted`, which leaves the count running); the two uses in `server/src/lua/bindings.ts`; and the memory tasks' tracking adapters (`trackCall` in `server/src/prompt/memory/memoryTasks.ts`), which forward `encode` and `count` with the text and the scope only. Plan: `git show 7da28aa8a:docs/plan/tokenizer-worker.md` Q3.

## Dependency Upgrades

Not a plan: the upgrade rounds of 2026-10-30 left these behind on purpose. Versions were read from `package.json` on 2026-11-11.

- `pdfjs-dist` 6 (now `^4.10.38`): `RenderParameters` requires `canvas`, and the worker computes every document's fingerprint with `Uint8Array.prototype.toHex`, which `core-js/actual` covers on the main thread only, so PDF import would need Chrome 140, Firefox 133, or Safari 18.2. A Node smoke test of 6 imports `pdfjs-dist/legacy/build/pdf.mjs`.
- `three` (now `^0.154.0`): r172 removed `examples/jsm/loaders/MMDLoader` and `MMDAnimationHelper`, which `src/lib/UI/3DLoader.svelte` and `src/ts/3d/threeload.ts` use, so 0.171 is the last version a plain bump reaches.
- `typescript` 7 (now `^5.9.3`): `svelte-check` 4.7 refused it and asked for `typescript@~6` plus `@typescript/native@npm:typescript@7` and `--tsgo`; the server's `tsc` alone passed on 7.
- `@types/node` stays on the major that `engines`, the Dockerfile, and CI run.
- Not looked at: `@smithy/*` 3 to 5; `deepmerge` (through `vite-plugin-svelte`), which had no fixed release.

## Memory Thread Reminders

Not planned (the plan's Outside this plan list). Plan: `git show 48ec40e7b:docs/plan/memory-thread-reminders.md`.

- Add a writer rule to cancel moot threads, rotate older threads into the writer's 40-thread list, and put quiet threads on hold automatically.
- Let people edit thread titles and delete, add, or merge threads.
- Preserve a person's state edits and reminder answers when a rebuild replaces their threads.
- Allow multiple thread edits in one request and offer a way to accept every proposal in a review.
- Preview review cost and allow review to start through the remote host relay.
- Surface quiet threads on the sidebar's character and folder badges.

## Chat Memos

Not planned (the plan's Outside this plan list). Plan: `git show 6115f4600:docs/plan/chat-memos.md`.

- Dock the memo panel beside the transcript so people can read the chat while writing.
- Add tags, colors, search, manual ordering, and a view of memos across chats.
- Allow more than one source per card in the UI.
- Store an excerpt with the memo and keep it when the message changes.
- Keep memos from plugins.
- Show a memo count on the chat list or the button that opens the panel.
- Keep an unsaved card across a reload.

## Chat History

Not planned (the plan's Outside this plan list). Plan: `git show d94043203:docs/plan/chat-history.md`.

- Thinned retention: every capture for two days, one a day for a month, one a week after.
- Show what differs between a capture and the chat as it is now.
- A history entry in the trash view, a phone layout of its own, and history for plugins.
- Carry the history in a version-2 backup archive.
- Capture memory runs and event revisions: the restore route (`POST /api/chat-history/restore`) creates the new chat with the captured pages, events, facts and threads only.
- Merge an imported history file into an existing history instead of replacing it.
- Read one large chat for a before-loss capture over several turns: the timed pass examines in a worker, but the `beforeChatLoss` capture still examines the whole chat inside the resource store's open write transaction (`server/src/data/chatHistoryLoss.ts`).
- A chat history line in the storage usage report.

## Structured Memory Writer Cost

Not planned (the plan's Outside this plan list).

- A cost preview that counts patch and compaction calls, or prices a stage's model.
- Show each stage's model in the chat-message receipt.
- Enforcing `maxChars` in the patch parser.
- A connection of its own for the analysis call.
- Record now flushing pending events by itself, and rewriting a deferred window's receipt when its flush lands.
- Name the deleted stage connection in the refusal text.
- An answer length of its own for a stage or a batch.
- Putting a rewound batch's surviving events back to pending.
- A custom frame for compaction.

## Test File Budgets

- If the whole gate grows past about two minutes, evaluate the two-project `isolate: false` split left open in [Where the gate's time goes](../reports/measurements/toolchain/test-gate-cpu-profile-2026-11-12.md).

## Structured Memory Log

- Provider-reported billing counts for prompt, completion, and cached prompt tokens, plus monetary cost calculation.
- Retain raw prompts (`input` and `patchInput`) on settled runs or add a raw-prompt inspector in the Log.
- Delete, clear, or export filtered subsets of individual runs from the Log.
- Server-side filters for `/runs` pagination in long chats.
- Separate input buckets for preset `instructions` and character `ownerInstructions`.
- Per-run timeline charts and multi-chat analytics outside the open chat's memory panel.

## Audit Remediation — Phase 2 (2026-12-02)

- `NET1-7` disabled-plugin boot script/storage omission in `resourceBoot.ts`: deferred because `plugins` and `pluginStorage` remain synchronous write-through records editable in safe boot (`F3` already skips `v3.svelte.ts` runtime load and defers TypeScript transpilation for disabled plugins).
- `TOK1-14` CoT prose instruction trimming: skipped because golden prompt fixtures pin the exact instruction wording.
- `SRV1-14` full background pre-maintenance restore swap: `H1` added the bounded pre-maintenance validation check; a full background swap remains deferred.
- Q14 conservatively retained external/persistence compatibility contracts (verified in `H3`): `GET /proxy` and `POST /proxy` (`server/src/routes/proxy.ts`), `GET /api/remove` and `GET /api/list` (`server/src/routes/storage.ts`), `openai-completions` auxiliary proxy op (`server/src/llm/auxOps.ts`), `isGroupChat` strict LLM wire field (`server/src/routes/llm.ts`, `shared/llm/request.ts`), `generationReceipts.progress` nullable legacy SQLite column (`server/src/data/generationReceipts.ts`), `keepSessionAlive: "pip"` persisted UI value (`shared/database.ts`, `server/src/data/normalize/ui.ts`), and legacy backup/card/archived-group deserialization fields (`shared/sections.ts`, `server/src/data/upstream/importDatabase.ts`, `shared/database.ts`, `src/ts/characterCards.ts`, `server/src/data/normalize/characters.ts`).

## Auxiliary Secrets Write-Only

- MCP OAuth refresh tokens and client secrets (`authRefreshes`) stay readable: the OAuth flow runs in the tab (`src/ts/process/mcp/mcplib.ts`).
- Plugin argument values and plugin storage hold arbitrary strings and are not managed keys; plugin `setDatabase` with a credential name lands in plugin storage.
- Credentials typed into `additionalParams` or `customModels.params` header lines stay readable.

## Structured Memory Quality and Latency

- `auto` character Stage 2: adaptive on-stage slot expansion under spare memory budget, to re-evaluate after real-chat feedback on Stage 1 (matched extra slots).
- Keep a person's thread state and reminder overrides across a full rebuild of writer-opened threads. It needs an explicit user-edited marker on thread state and conservative source-based matching, not loose title matching.
- Change the `events` and `evidence` retrieval thresholds, or show near-miss candidate score lists.
- Overlap the query embedding with record misses in `retrieveLanes`. It pays only on sends with record misses, and the shared query promise needs a rejection handler from creation, because an unobserved rejection ends the server (`server/src/main.ts`).
- Feed display-only Timeline chapters into prompts; promote `pinned` into the `required` lane; split batched patch history per event for rewind; loosen Markdown package line-count validation; expire Page Trash automatically; manual section deletion, page type changes, link editing, and thread merging.

## Transform Cache Stability and Compression

- Persist the server transform cache across server restarts (SQLite); revisit only if cold-start latency after a restart stays noticeable.
- Narrow "is last message" checks (`chatIndex === totalMessages - 1`) apart from a full transcript read, if measurements show last-message bots still recompute every message on each turn.
- A plugin API contract for display handler cacheability or read reporting, so a handler whose output depends on plugin storage, the clock, or tab-side reads stops reusing a result made before that input changed (the plan's first Limitation).
- A display-script URL contract so messages carrying a fallback `blob:` asset URL can hit the cache after a reload.
- Moving server CBS evaluation off the main thread stays with the [server generation](../structure/server-generation.md#limitations) Limitations.

## Runtime Seam & Cache Remediation — Phase 2

Left by the run: one of the plan's Limitations.

- Client CBS outside the `Chat.svelte` display pre-pass and async `ParseMarkdown` still reads only the held rows: synchronous editor token estimates (`expandTokenCountText` in `src/ts/tokenizer.ts`, for `CharConfig` and `PromptPresetSettings`), `edittrans` with its `cbs` flag (`src/ts/translator/translator.ts`), GUI HTML, and `BackgroundDom`.

## Per-Device Plugin Off

Left by the run: two of the plan's Limitations, accepted by the owner on 2026-12-06, for which the plan named a fix.

- A plugin loaded for now counts as ready once its startup settles, whatever the outcome (`loadPluginForNow` in `src/ts/plugins/devicePlugins.ts`). One whose hooks did not register (it threw before registering, or registers from a timer or an unawaited call) leaves a job this device starts with a hook missing and no withheld flag, and nothing says so. A fix would compare a job's manifest with what each plugin is expected to register, which no plugin declares today.
- `pluginsWithheld` is taken when a job is created (`registeredHooks` in `src/ts/network/jobChannel.ts`). A job that outlives a load for now, or one running while a plugin is turned off here, goes on without that plugin's hooks; a callback for a category another loaded plugin registers then runs without the first plugin's hook and with no warning. A fix would freeze per-plugin membership in the job manifest.

## Structured Memory Panel Readability

Left by the run: the items of the plan's Not In This Plan that are still open work. The layout of the other tabs and changes to the edits and routes were scope limits, not wanted work, and are not listed.

- Ordering the Pages list by last change or by grade, and filtering it by alias. The contents answer's page rows carry `id`, `title`, `type` and `bytes` only (`listing` in `server/src/data/memoryStore.ts`), so each needs a new listing field before `memoryPageOrder` in `src/ts/process/structuredMemory.svelte.ts` can use it.
- Ordering a page's relationships by their latest change.
- Keeping the selected page, the Read/Manage view and the open folds across tab switches and panel openings. A tab component exists only while it is selected, so its local state ends with a tab switch.
- Splitting `PagesTab.svelte` (192 KB), or moving its snippets into components, waits for the owner (the plan's D11).

## Character Versions and Per-Chat Version Pinning

- `registerOocRoutes` (`server/src/routes/ooc.ts:101`) finds the `characterVersions` kind in `DEFAULT_RESOURCE_KINDS`, not in the kinds `app.ts` builds the app with, so a test app built with other kinds answers a pinned chat's OOC request with 500. `app.ts` (`:1315`) could pass its `resourceKinds`.
- The tab does not refuse a send from a chat pinned to a snapshot its owner's `versions` does not list (only a hand-made request or a race makes one); the server refuses the send with the same message after the user's message was appended.

## Windowed Chat Completion and Warm Switch Budget

- A detached older window reads its window again (`chatWindows` from its first row, 80 rows) on every remote change to the chat, inside the window or outside it, where a complete mirror applies the feed frame without a read (`chatRefreshWindow` in `src/ts/storage/chatStore.svelte.ts`; 8,367 W / 287,296 D per change on the 150-message fixture of [the close-out](../reports/measurements/client/windowed-chat-completion-2026-12-09.md#wire-bytes)). Applying a feed patch that fits the held rows in place, as `localWindowPatch` does for a job's patch, would avoid most of those reads.

## Browser-Server Transport Traffic Remediation

Left by the run: the owner's deferrals of 2026-12-09 and the plan's Not In This Plan. The guide Limitations linked below state today's behavior.

- Measure streaming traffic after the per-socket `emitRecords` revision dedupe, with its memory and CPU cost, before deciding on whole-record pushes past that dedupe, the streaming checkpoint `change` frame that also reaches the owner's tab (32,421 B per feed socket in [the close-out](../reports/measurements/client/transport-traffic-remediation-2026-12-10.md#not-measured-or-not-delivered); [live update feed](../structure/live-update-feed.md#limitations)), and WebSocket compression (none today).
- Boot claim priority past `MAX_BOOT_CLAIMS` ([resource sync](../structure/resource-sync.md#limitations)), a metadata projection that leaves Gemini thought signatures out of inlay reads ([LLM requests](../structure/llm-requests.md#limitations)), server-side OOC anchor checks so a question stops loading the whole chat ([OOC session](../structure/ooc-session.md#limitations)), and a Coverage count by message reference in place of the text upload to `/api/tokens/count` ([memory panel](../structure/structured-memory/panel.md#limitations)).
- Text-splice field patches, item ids on `loreBook` and `globalscript`, and compressed JSON uploads ([resource sync](../structure/resource-sync.md#limitations)); per-selection lazy previews in the checkpoint and capture dialogs; streaming compression of `/api/backups/export` archives ([server backups](../structure/server-backups.md#limitations)).

## Test Suite Audit

- [Polling cleanup](../structure/test-harness.md#timeouts). Vitest can reuse an aborted signal on a built-in retry after a timeout. A poll on that retry can continue through asynchronous teardown until the attempt finishes. Recheck cancellation at the timeout boundary when the runner exposes a fresh signal per attempt. The wrapper's separate-process retry already starts with a fresh signal.

## Lorebook Prompt Cache

Left by the run: what the [replay](../reports/measurements/server/lorebook-prompt-cache-2026-12-16.md) found against the plan's rebuild rules, and the items of its Not In This Plan that are still open work. Other template shapes and entry kinds were scope limits, not wanted work, and are not listed.

- `snapshot` costs more than `split` when the lore budget is full (37% to 50% on Anthropic, 15% to 17% on OpenAI in the replay). A rebuild for any reason but `entryChanged` alone takes the keyword entries the last send carried into the card; one of them is soon off and retained, so the card is over the budget again, and `overBudget` applied on 38 to 46 of 99 sends (`composeLoreSnapshot` and `loreSnapshotReasons` in `server/src/prompt/lorePlacement.ts`). Which entries a rebuild takes is open.
- A rebuild for the tail's cost alone (D6) paid only in a long session without Structured Memory and with long-lived entries: every 25th send saved 16% in English and 5% in Korean on Anthropic, while every 10th send cost 18% more in Korean, where the history a rebuild writes again is about twice the tokens. A rule would weigh that history against the tail tokens that stayed active, not count sends.
- In `snapshot`, an edit to only the comment of an always-active entry costs one `entryChanged` rebuild and leaves the entry in the tail at full price until a rebuild for another reason (7% to 9% over the session on Anthropic with two such edits).
- A per-connection `ttl` or 1-hour cache markers through OpenRouter, and learning the cache lifetime from reported cache reads.

## Static Audit Remediation Phase 2 (2026-12-20)

- A stored `customBackground` of `"-"`, which an earlier failed or interrupted upload left behind, still shows the custom background box checked (`src/lib/Setting/Pages/Display/CustomBackgroundToggle.svelte` compares with the empty string). Turning the box off clears it. Nothing migrates the value.
- Deleting confirmed messages at the end of a chat rewinds a page's relationships through `rewindPageHeadings` (`server/src/prompt/memory/structured/reconcile.ts`). Its duplicate and 64-row rules are tested only through a branch (`inheritedRecords`), not through that deletion.
