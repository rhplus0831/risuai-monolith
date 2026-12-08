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
- **Structured Memory Panel Readability**. On a chat with at least thirty character pages, a character page with more than eight relationships and more than eight facts, and at least one secret, on a phone: in Pages the list fills the tab; choosing a page shows the page alone; Back returns to the list at the place it was left. Back is there while a page is still loading.
- **Structured Memory Panel Readability**. On a chat with at least thirty character pages, a character page with more than eight relationships and more than eight facts, and at least one secret, on a phone: in Facts the page select replaces the people list and narrows the facts the same way.
- **Structured Memory Panel Readability**. On a desktop browser and on a phone, with several flagged pages in Evidence missing: Keep on the last flagged section moves to the next page, and on the phone the detail stays shown.
- **Structured Memory Panel Readability**. On a chat with at least thirty character pages, a character page with more than eight relationships and more than eight facts, and at least one secret, in a short window (a phone held sideways): Pages still lets every row of the list and the end of a page be reached.
- **Character Versions and Per-Chat Version Pinning**. On a phone, open the merge dialog from a catalog row's menu ("다른 캐릭터에 새 버전으로 병합...") and the Chat Binding panel's version picker on a character with versions: both fit the screen, and the target list, the label field, the two existing-chat choices and every button can be reached.

## iOS Safari and the Home Screen app

No open checks.

## Firefox, Safari, and other browsers than headless Chrome

No open checks.

## A real desktop browser, by hand

- **Transform Cache Stability and Compression** (5). On localhost, with a bot chat of about 30 visible messages that runs display scripts, do open chat → home → reload → reopen and check in DevTools Network that the reopened `/api/transform` server wait stays under the 100 ms target (compression, `same`/`cached: true` confirmation, and immediate stored-text paint are covered by `e2e/transformAndWindowedSeam.spec.ts`).
- **Runtime Seam & Cache Remediation Phase 2** (P2-3). In two tabs, attach an inlay image to a message and send it in one tab, and leave a second attachment unsent in the other tab's composer. Over more than one claim lease (about an hour), the sent attachment stops being renewed once its message is on the server, and the unsent attachment and a recovery draft holding one keep being renewed.
- **Structured Memory Panel Readability**. On a chat with at least thirty character pages, a character page with more than eight relationships and more than eight facts, and at least one secret: in Pages scroll a long page to its end, then choose another person in the list without scrolling back. The new page shows from its top, and the title and the Read/Manage switch never leave the screen.
- **Structured Memory Panel Readability**. On a chat with at least thirty character pages, a character page with more than eight relationships and more than eight facts, and at least one secret: a character page in Read has section headings that stand out from the body, lists that look alike, and no editing control. What is left to press are links, show-all and fold toggles, the past-lines toggle, the shift filters and the jump bar. The same page in Manage has every control it had.
- **Structured Memory Panel Readability**. On a chat with at least thirty character pages, a character page with more than eight relationships and more than eight facts, and at least one secret: each jump bar button brings its part's heading below the pinned header; Records opens from its line and from the bar, and the shift filters keep their choice after Records is closed and opened again.
- **Structured Memory Panel Readability**. On a chat with at least thirty character pages, a character page with more than eight relationships and more than eight facts, and at least one secret: fold the Concept group in the Pages list, switch to Facts and back, and reopen the panel; the group is still folded. Choose "By name" and "Used in last send first" and compare with a page that the last send used.
- **Structured Memory Panel Readability**. On a chat with at least thirty character pages, a character page with more than eight relationships and more than eight facts, and at least one secret: in Facts choose a person; the counts on the filter follow; secrets come first with a lock and a coloured edge; a long fact shows whole; pressing a row shows its quote and its buttons, and each button does what it did. Start an edit, choose another person, come back and press Edit: the typed text is there. Follow "Open in Facts" from a page: the fact's row opens under All.
- **Structured Memory Panel Readability**. In a chat with pending page updates and a custom prompt, the panel's top shows one row with Apply now and "1 more". With a rebuild running and the connection cut, the failure row and the run's row both show.
- **Structured Memory Panel Readability**. In Settings the three rebuild buttons ask and price as before. Change the memory language, then choose another tab: a row at the top says so and opens Settings (behind the count when another row comes first).
- **Structured Memory Panel Readability**. On a chat with at least thirty character pages, a character page with more than eight relationships and more than eight facts, and at least one secret, with the keyboard only and with a screen reader: the folded groups, the Records fold, the status count and a fact row announce whether they are open, and every new control is reachable with Tab. After Back, after a row is hidden, and after a status row's button removes that row, focus is not lost to the page's start.
- **Structured Memory Panel Readability**. On a chat with at least thirty character pages, a character page with more than eight relationships and more than eight facts, and at least one secret: use the browser's own text search on a long page in Read and note whether it finds text inside the closed Records fold.
- **Character Versions and Per-Chat Version Pinning**. Import v1 of a card, chat for several turns with Structured Memory and a chat lore override enabled, then import v2 (where a greeting changed and an overridden lore entry was removed) and merge v2 into v1 choosing "기존 채팅을 이전 버전으로 고정 (권장)": the existing chat continues on v1 with its greeting, lore override, and memory intact, a newly created chat uses v2, and v2's imported character stays in the catalog until the dialog's Character Trash offer moves it there, from where it restores cleanly.
- **Character Versions and Per-Chat Version Pinning**. Switch the v1-pinned chat to "최신 버전" in the Chat Binding panel: after the orphan lore override prompt, the chat screen's greeting, background, and assets follow v2 at once, and a send succeeds.
- **Character Versions and Per-Chat Version Pinning**. In `CharConfig` › Version History, click "별도 캐릭터로 복제" on the v1 snapshot: the new character is in the catalog, edits to it in `CharConfig` leave the v1-pinned chat unchanged, and it exports cleanly as `.charx` and `.png`.
- **Character Versions and Per-Chat Version Pinning**. With two tabs open on the same character, merge v2 into v1 in tab A: tab B shows the updated head character and the pinned chat summaries without a reload, and the source character stays visible.
- **Character Versions and Per-Chat Version Pinning**. Read the Korean text of the merge dialog, the Chat Binding version row and picker, and `CharConfig`'s version notice and Version History in the app (`src/lang/ko.ts`, `characterVersions`).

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
- **Structured Memory Panel Readability** (3). The step of `e2e/structuredMemoryUi.spec.ts` "Preview, the context meter and Pages show selected and omitted sections from real memory reads" that opens a page's slot-diagnostics fold (`data-memory-page-slots`) has not run in a browser: the test fails at an earlier step (it expects "Goals: embedding unavailable" and gets "Goals: empty", failing since `372274dcb`). Run it once that step passes.
