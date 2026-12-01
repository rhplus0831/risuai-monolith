# Manual Checks

Checks that a finished plan left to a person, a device, a real provider, or a script nobody ran. They are grouped by what the check needs, so one sitting with a phone or a second browser can clear a whole section.

- The bold name is the plan; its text is `git show <commit>:<path>` from the archive's table. A slice id follows in parentheses where the plan named one.
- An item that names several environments appears once, under the first section that fits; the other environments are in the item.
- Delete an item when it passes. When it fails, move it to [found issues](found-issues.md) with what was seen.

## Phones: Android Chrome and the installed PWA

No open checks.

## iOS Safari and the Home Screen app

No open checks.

## Firefox, Safari, and other browsers than headless Chrome

No open checks.

## A real desktop browser, by hand

- **Structured Memory Log**. Expand a run that names characters, locations, knowledge, relationship shifts, threads, and existing-page candidates. Check that structured fields show names instead of raw page or thread UUIDs, section headings are localized, and live pages and threads (including ended threads) open in their tabs. A parse failure displays the unparsed answer as plain text.
- **Structured Memory Log**. Trash a page referenced by an older run, reopen the Log, then purge the page and check again. Trash keeps the title. A purged page shows its saved title or, for older runs without one, `삭제된 문서` with an id tooltip.
- **Structured Memory Log**. Defer page updates with `patchBatchEvents: 3`, then run Apply now (`memoryFlush`), Make chapters (`memoryChapters`), and Review threads (`memoryThreadReview`). Check each Log entry's kind, token breakdown, and outcome. Verify Timeline detects out-of-date chapters and Threads accepts a proposal immediately without a 409 `changed` error.
- **Structured Memory Log**. At a 375 px viewport, check that the summary ratio bar, filter chips, stage chips, and per-slot rows wrap without horizontal overflow.

## Real providers and external services

- **Structured Memory Log**. Record with a custom model (`xcustom:::`) and separate patch and compaction connections. Check that the Log shows readable model names, stage token counts, and coherent slot percentages.
- **Structured Memory Log**. Fail a chapter or thread review call with an invalid stage endpoint. Check that the Log shows the failure and error, while automatic window recording continues and the health badge stays free of writer-failure state.

## The server process, Docker, and a production deployment

No open checks.

## Scripts, specs, and measurements nobody ran

No open checks.
