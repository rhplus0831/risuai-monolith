# Manual Checks

Checks that a finished plan left to a person, a device, a real provider, or a script nobody ran. They are grouped by what the check needs, so one sitting with a phone or a second browser can clear a whole section.

- The bold name is the plan; its text is `git show <commit>:<path>` from the archive's table. A slice id follows in parentheses where the plan named one.
- An item that names several environments appears once, under the first section that fits; the other environments are in the item.
- Delete an item when it passes. When it fails, move it to [found issues](found-issues.md) with what was seen.

## Phones: Android Chrome and the installed PWA

- **Per-Device Plugin Off**. On a phone that sends through a remote host, with a plugin that registers a before-request replacer and its own settings entry installed on both, turn the plugin off on the phone. The host still lists and runs it; the phone's settings no longer show the plugin's own entry, and the phone's next page load starts without the plugin's iframe.
- **Per-Device Plugin Off**. With a replacer plugin off on a phone that sends through a remote host, a Send with text from the phone is generated on the host with the replacer applied.
- **Per-Device Plugin Off**. With a plugin off on a phone that sends through a remote host, an empty Send and a reroll of a two-reply tail are refused with the message and leave the chat unchanged; a one-reply reroll goes through the host.
- **Per-Device Plugin Off**. With a plugin off on a phone that sends through a remote host, stop the host: a Send from the phone shows the relay's reason and the extra line, and creates no reply.
- **Per-Device Plugin Off**. With a plugin off on a phone, a prompt preview there shows the note with the plugin's name.
- **Per-Device Plugin Off**. With a plugin off on a phone, a Lua button that only sets a variable works there; one that calls `LLM` reports the failure message.
- **Per-Device Plugin Off**. With a plugin off on a phone, "Load until reload" brings the plugin's settings entry back; a page reload removes it again and the list still has the plugin off.
- **Per-Device Plugin Off**. On the desktop, mark a plugin that is off on a phone "Also needed for auxiliary requests". On the phone, an Iris question and an OOC question are each refused with the message, and after a reply the suggestion area shows the one-line note in place of suggestions. Clear the switch: they run again.
- **Per-Device Plugin Off**. Turn "accept handoffs" on at a phone that has a plugin off: the phone does not appear as a handoff target on the desktop.
- **Per-Device Plugin Off**. Turn a plugin off in one tab of the phone's browser: a second tab of the same browser follows the list change without a manual reload once its plugin work is idle.

## iOS Safari and the Home Screen app

No open checks.

## Firefox, Safari, and other browsers than headless Chrome

No open checks.

## A real desktop browser, by hand

- **Structured Memory Log**. Expand a run that names characters, locations, knowledge, relationship shifts, threads, and existing-page candidates. Check that structured fields show names instead of raw page or thread UUIDs, section headings are localized, and live pages and threads (including ended threads) open in their tabs. A parse failure displays the unparsed answer as plain text.
- **Structured Memory Log**. Trash a page referenced by an older run, reopen the Log, then purge the page and check again. Trash keeps the title. A purged page shows its saved title or, for older runs without one, `삭제된 문서` with an id tooltip.
- **Structured Memory Log**. Defer page updates with `patchBatchEvents: 3`, then run Apply now (`memoryFlush`), Make chapters (`memoryChapters`), and Review threads (`memoryThreadReview`). Check each Log entry's kind, token breakdown, and outcome. Verify Timeline detects out-of-date chapters and Threads accepts a proposal immediately without a 409 `changed` error.
- **Structured Memory Log**. At a 375 px viewport, check that the summary ratio bar, filter chips, stage chips, and per-slot rows wrap without horizontal overflow.
- **Auxiliary Secrets Write-Only** (3). On the voice, image generation and memory settings pages, the embedding playground, the translation page (DeepL, DeepLX) and the NovelAI credential link, each auxiliary key shows its masked status; replacing and clearing a key works and survives a reload.
- **Auxiliary Secrets Write-Only** (4). In a character's TTS settings, the OpenAI credential select offers the global key option and shows a missing binding as disabled; deleting a bound credential on the API Keys page lists the character under "character TTS".
- **Structured Memory Quality and Latency** (2). Open the Memory panel on a chat too large for the health check. The panel says the health check is unavailable instead of showing a clean result, and "View pages" opens the Pages tab.
- **Structured Memory Quality and Latency** (2). With only held events pending (their pages trashed or every section locked), the pending-patch line counts them as held and explains why; Apply now stays clickable and reports that nothing was applied.
- **Structured Memory Quality and Latency** (2). With the Korean UI, export a chat as HTML and check that the notice that Structured Memory records are left out is in Korean.
- **Structured Memory Quality and Latency** (3). On an `auto` character chat, the Preview and the context meter show the section breakdown with each omitted slot's reason (not selected by similarity, empty, filtered for this cast, embedding unavailable) and the earlier-events status.
- **Structured Memory Quality and Latency** (3). The Pages tab shows the latest send's stored-section breakdown for a character page, including a matched extra slot.
- **Structured Memory Quality and Latency** (5). Rename a thread in the Threads tab: the input saves on confirm, and a refused rename (a title another open thread holds) rolls the input back with the error shown.
- **Structured Memory Quality and Latency** (7). With pages in the trash, the Pages tab shows the trash page count and size; "Empty trash" and "Prune older than 30 days" each ask for confirmation, delete only what they name, and leave the trash as it was when cancelled.
- **Transform Cache Stability and Compression** (5). On localhost, with a bot chat of about 30 visible messages that runs display scripts, do open chat → home → reload → reopen. In DevTools Network, `/api/transform` answers carry `Content-Encoding: zstd` (or `gzip`), the reopened messages answer `same` or `cached: true`, and the server wait is under the 100 ms target. After the reload the stored text shows at once, before the confirmation arrives.
- **Transform Cache Stability and Compression** (2). With a plugin that registers a display script handler enabled, reload an unchanged chat: its messages answer `cached: true` or `same` instead of being rendered again; after changing one of that plugin's arguments, they render again.
- **Runtime Seam & Cache Remediation Phase 1**. Open a 100-message chat with a 30-row window, open Structured Memory → Timeline → Manage, and check that retracted events citing `m10` are not offered as orphaned. Jump to `m20`: the historical rows hide the tail Reroll, and `Remove subsequent` deletes `m20..m99`.
- **Runtime Seam & Cache Remediation Phase 1**. In a styled chat without client index/history CBS or viewport-reading server scripts, scroll up to load 15 older messages, then resize the window before revisiting. DevTools Network shows no coordinate-only `/api/transform` misses for the first 30 rows on prepend, compact `same` confirmations on the post-resize revisit for rows that do not read the viewport, and fresh renders for rows whose server scripts read viewport dimensions.
- **Runtime Seam & Cache Remediation Phase 1** (8). Open a chat whose content-named assets are read through `readAsset` (`src/ts/storage/assetClient.ts`, the path used when no worker serves them), then reload: DevTools Network shows those reads as `GET /api/asset/<hex>`, and after the reload they revalidate with `304` and reuse the cached bytes instead of downloading them again.

- **Runtime Seam & Cache Remediation Phase 2** (P2-3). In two tabs, attach an inlay image to a message and send it in one tab, and leave a second attachment unsent in the other tab's composer. Over more than one claim lease (about an hour), the sent attachment stops being renewed once its message is on the server, and the unsent attachment and a recovery draft holding one keep being renewed.
- **Runtime Seam & Cache Remediation Phase 2** (P2-4). Open a chat of a few hundred messages and jump back to an early message so only an older window is loaded. A row that uses `{{lastmessageid}}`, `{{chatindex}}` or `{{previouschatlog}}` in a display script shows whole-chat values; an OOC segment whose anchor is outside the window says the anchor is not loaded instead of gone; the context meter shows "Context report not loaded" when newer rows are unloaded; DevTool labels the count "Loaded Messages".

## Real providers and external services

- **Structured Memory Log**. Record with a custom model (`xcustom:::`) and separate patch and compaction connections. Check that the Log shows readable model names, stage token counts, and coherent slot percentages.
- **Structured Memory Log**. Fail a chapter or thread review call with an invalid stage endpoint. Check that the Log shows the failure and error, while automatic window recording continues and the health badge stays free of writer-failure state.
- **Auxiliary Secrets Write-Only** (2). With real keys, ElevenLabs, NovelAI (TTS and image), DeepL, Voyage, Stability and Google Custom Search requests succeed through the server. A Google key restricted by HTTP referrer is expected to be refused now; note what the provider answers.
- **Auxiliary Secrets Write-Only** (2). A keyless local DeepLX keeps working from the browser after the upgrade.
- **Structured Memory Quality and Latency** (4). Send a turn on a ~50-turn chat with an external embedding API. The Request Logs Job Timeline shows the Embeddings column with a time for the memory stage; compare the memory stage duration with a send on a build before `e157e147c`.
- **Structured Memory Quality and Latency** (6). Run a compaction preview on a long character section against a live model: the before and after texts and their character counts are shown, Apply replaces the section, Discard leaves it, and the prior text can be restored by editing from the section's history.
- **Runtime Seam & Cache Remediation Phase 1** (5). With a real Claude model, directly and through OpenRouter, send several turns on a long chat with Structured Memory on, including a tool-calling turn. Provider usage (`cache_read_input_tokens`, or OpenRouter's cached tokens) shows cache reads on each later turn and tool-loop round, and no request is refused for more than four `cache_control` breakpoints.
- **Runtime Seam & Cache Remediation Phase 1** (9). Record Structured Memory with a writer stage on a mapped Claude model whose writer prefix meets its cacheable floor (Sonnet 4.x, for example): a second analysis or patch call within the cache lifetime reports cache reads in provider usage. A custom or unmapped route sends no cache marker.

## The server process, Docker, and a production deployment

- **Auxiliary Secrets Write-Only** (2). In a Docker install, a keyed DeepLX or embedding endpoint at `localhost` on the host fails with the provider error (the plan's Limitation) and works again once its URL names the host's address.

## Scripts, specs, and measurements nobody ran

- **Documentation Workflow and Soft Limits**. Re-run the cross-area replay suite from `/home/codex/metatron-stage/claude/replay.md` against the updated repository and compare `sed -n` line-range guide reads (baseline: 8 of 23 runs), unverified factual assertions on the cross-area hook, memory and preview questions (baseline: 2 of 3 in `HA1`–`HA3`), and correct answers reached through `docs:find` and `docs:read` rather than around the guides.
- **Documentation Workflow and Soft Limits**. After a week of normal Claude Code sessions from 2026-12-05, run `pnpm docs:reads` and check `docs:find` adoption alongside the `sed -n` share of Bash guide reads.
- **Runtime Seam & Cache Remediation Phase 2** (close-out). The close-out measured live-tail sends, Automatic Suggestions, warm transform probes and the warm chat switch ([measurement](../reports/measurements/client/runtime-seam-phase2-2026-12-04.md)); it did not measure job attach or resync after a revision mismatch, a send from a detached older window, paging older rows, or a revisit after a resize.
