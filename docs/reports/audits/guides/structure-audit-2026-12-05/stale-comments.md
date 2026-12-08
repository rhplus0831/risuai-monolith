# Source comments that the guide audit of 2026-12-05 found out of date

The guide sessions of the [audit](../structure-audit-2026-12-05.md) compared source comments with the code at
`43c64555c` while checking the guides. A second reader re-read each comment and its code. The 20 comments that
contradicted the code have been corrected; what remains below are the 28 places where a comment is true but omits a case
the guide had to state, or where no comment states the contract. Headings name the guide whose audit found the comment.

## Comments that omit a case

### app-shell

- `src/lib/UI/MainMenu.svelte` component doc comment: the comment lists pinned chats, recent characters and More, but omits
  the Recent Chats section (`collectRecentChats` over `chatSummaryList`, shared `statusSets`, `HOME_RECENT_CHATS_COLLAPSED_LIMIT`)
  (`src/lib/UI/MainMenu.svelte:98`, `:261`).

### backup-sync-hub

- `server/src/data/upstream/risuSave.ts` module header: omits that `decodeBlocks` rebuilds split characters from chat
  blocks and refuses malformed, missing, conflicting or ownerless chat blocks
  (`server/src/data/upstream/risuSave.ts:265-395`, `:523`).

### cbs-rendering/transforms

- `src/ts/parser/transformClient.ts` module header: omits that after `MAX_HANDLER_RETRIES` or the deadline the target
  fails, while a non-current capture settles `cancelled` (`retryChangedHandlers`, `src/ts/parser/transformClient.ts:872-890`).

### characters-modules

- `src/ts/characters.ts` `duplicateCharacter`: the comment says only "Snapshot all active conversations..."; omits the
  silent `null` for an in-flight duplicate, trashed or group source, the `duplicateFailed` alert on an incomplete
  snapshot or a changed owner, and what the copy drops (`src/ts/characters.ts:868-902`).

### chat-history

- `server/src/data/chatHistoryStore.ts` module header: "inlay records referenced by messages or metadata" omits metadata
  field names and captured memory chunk rows, which `examineChat` also scans (`server/src/data/chatHistoryStore.ts:1404-1416`).
- `server/src/data/chatHistoryFile/validate.ts` module header: "The memory manifest lists exactly the captured kinds'
  chunks" omits the optional `dependencies` key checked by `validHistoryDependencies`
  (`server/src/data/chatHistoryFile/validate.ts:273-274`).

### chat-store

- `src/ts/storage/chatStore.svelte.ts` `chatSummaryList`: the comment says loaded chats "supply their name and final message
  time"; omits `lastMessagePreview` from the same sources (`src/ts/storage/chatStore.svelte.ts:1834`).

### diagnostics

- `src/lib/Others/RequestLogs/ServerRequestHistory.svelte` `detailCache`: the comment says "Terminal details eligible for
  reuse..."; omits when entries are dropped (changed summary, Delete all, reload, unmount, share; `clearDetailCache`,
  `ServerRequestHistory.svelte:128-132`).

### draft-recovery

- `src/ts/storage/recoveryDrafts.svelte.ts` header and `retireConfirmedComposerDraft`: omit the 15 s abort, the single retry
  on a moved revision, and the rerun on the 60 s expiry tick (`src/ts/storage/recoveryDrafts.svelte.ts:51-69`, `:95`, `:111`).

### live-update-feed

- `server/src/data/chatStore.ts` feed summary comment: "the last message's time" omits the `preview` the condition also
  compares (`server/src/data/chatStore.ts:3663-3666`).
- `server/src/data/chatStore.ts` `chatSummary`: "the memoized time of its last message" omits the preview the memoized
  `lastMessageHead` also supplies (`server/src/data/chatStore.ts:2218-2222`).
- `shared/chats.ts` `ChatSummary`: "the memoized time of its last message" omits `lastMessagePreview` (`shared/chats.ts:281`).
- `server/src/routes/events.ts` `createEventSockets` header: the hello list omits `rerollInPlace: true` entirely (`cursor`
  and `build` are named later in the header) (`server/src/routes/events.ts:228`).

### mcp

- `server/src/mcp/jobTools.ts` `createJobTools` redactor: the comment says "never carry a stored LLM credential out"; it
  omits the auxiliary `secrets` values that the same redactor also covers (`secretValues(scope.db, "secrets")`, `server/src/mcp/jobTools.ts:157`).

### network-jobs

- `src/ts/network/serverUpdateNotice.ts` module header: no comment states the baseline rule (with no client build, the
  first server build seen is the baseline) or the dismissal rule (hidden per server build; cleared only by a matching
  known client build) (`src/ts/network/serverUpdateNotice.ts:12-30`).

### persistence

- `shared/dataHealth.ts` module header: no comment states the wire contract (paths, report and repair shapes) (`shared/dataHealth.ts:1-48`).
- `shared/pluginUninstall.ts` module header: no comment states the route or its body (`shared/pluginUninstall.ts:1-10`).
- `src/ts/storage/dataHealthClient.ts` `request`: no comment states the epoch rule (sends `RESOURCE_EPOCH_HEADER`, 412 →
  `epochMismatch`, a reply epoch different from the expected one also → `epochMismatch`, repair takes an explicit
  `expectedEpoch`) (`src/ts/storage/dataHealthClient.ts:12-43`).

### scripts-triggers

- `shared/scripts/regex.ts` `regexScriptCacheKey`: the comment says "every script of the mode"; it omits the per-script tuple
  (effective pattern, `out`, `flag`, `ableFlag`, literally-empty `in`) (`shared/scripts/regex.ts:327`).

### self-host-server

- `server/src/app.ts` module header: the tracked-handler, shutdown-refusal and `no-store` lists omit plugin uninstall and data
  health (`server/src/app.ts:932-937`, `:1032-1033`); the limiter paragraph omits that data health uses the storage bucket too
  (`server/src/app.ts:181` vs `:1352`).
- `server/src/app.ts` `ownLimit` comment: omits `PLUGIN_UNINSTALL_PATH` and `DATA_HEALTH_REPAIR_PATH`, which the list exempts
  and which cap at 16 KiB after auth (`server/src/app.ts:1070-1071`, `server/src/routes/pluginUninstall.ts:34`,
  `server/src/routes/dataHealth.ts:33`).
- `server/src/data/dataHealth.ts` `createDataHealth`: no comment states the contract (admission and epoch check, snapshot
  before repair, re-admission, no await before the transaction, which only an inline comment covers) (`server/src/data/dataHealth.ts:362`, `:387`).
- `server/src/routes/dataHealth.ts` `registerDataHealthRoutes`: no module header (`server/src/routes/dataHealth.ts:12`).
- `server/src/routes/pluginUninstall.ts` `registerPluginUninstallRoutes`: no module header (`server/src/routes/pluginUninstall.ts:12`).

### server-resources

- `server/src/data/chatStore.ts` `chatSummary`: the comment says "the memoized time of its last message"; it omits the preview,
  which `summaryWithHead` adds from `lastMessageHead` (`server/src/data/chatStore.ts:2208`, `:766`).
- `server/src/data/chatStore.ts` `LastMessageHead` comment: the comment says "with the time of the chat's last message"; it omits `lastMessagePreview` (`server/src/data/chatStore.ts:760-767`).
- `server/src/data/chatStore.ts` `summaryChanged` comment: the comment names "the last message's time"; it omits the preview, which the code also compares
  (`server/src/data/chatStore.ts:3661-3666`).

### structured-memory/pages

- `server/src/routes/structuredMemory.ts` `fenced` option: omits the trash prune (`server/src/routes/structuredMemory.ts:1629`).
  The held route also checks `fenced` and is missing from the list too (`server/src/routes/structuredMemory.ts:2177`).

### structured-memory/records

- `server/src/routes/structuredMemory.ts` `registerStructuredMemoryRoutes` header `/held` entry: omits the epoch, `fenced`, maintenance,
  revision and `chatAdoptionHold` (400) refusals, the 404 `recordGone` for an unknown id, and promotion reusing a same-named
  live page (`samePageNames`) before creating one (`server/src/routes/structuredMemory.ts:2173-2222`).
