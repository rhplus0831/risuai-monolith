# Source comments that the guide audit of 2026-12-05 found out of date

The guide sessions of the [audit](../structure-audit-2026-12-05.md) compared source comments with the code at
`43c64555c` while checking the guides. A second reader re-read each comment and its code. This list holds the 20
comments that contradict the code (23 lines: `SECTION_FIELDS.secrets` and the `random` comment of `runSetup.ts` were
found by more than one guide) and the 28 places where a comment is true but omits a case the guide had to state, or
where no comment states the contract. Nothing was run, and no comment was edited. Headings name the guide whose audit
found the comment.

## Comments that contradict the code

### app-shell

- `src/ts/bootstrap.ts` `installBootRecords` doc comment: the comment says "The `llmSecrets` record is masked: its status
  goes to `llmSecretState`"; the code masks every write-only kind, `secrets` included (`isWriteOnlyKind(section)` →
  `mirrorFields`, then `setMaskedSecrets(..., kind)` per `WRITE_ONLY_KINDS` key) (`src/ts/bootstrap.ts:243`, `:258`).
- `src/ts/bootstrap.ts` inline comment in the section loop: the comment says "The write-only `llmSecrets` record arrives
  masked"; the same branch runs for any write-only section, so `secrets` too (`src/ts/bootstrap.ts:243`).

### build-test-platforms

- `.github/workflows/ci.yml` `ONNXRUNTIME_NODE_INSTALL_CUDA` comment: the comment says "onnxruntime-node's postinstall
  would download its CUDA providers on every job"; `pnpm.neverBuiltDependencies` lists `onnxruntime-node`, so the
  postinstall never runs and the variable guards nothing (`package.json:134-137`, `.github/workflows/ci.yml:25-28`).

### characters-modules

- `src/lib/SideBars/LoreBook/LoreOverrideList.svelte` component doc: the comment says "(the group's own lore for a group)";
  a group cannot be selected (`src/ts/storage/selection.svelte.ts:165`, `:192`), so the clause describes a removed path.

### chat-history

- `server/src/data/chatHistoryFile/validate.ts` `checkManifest`: the comment says "exactly the captured kinds"; the code
  also accepts a `dependencies` key (`server/src/data/chatHistoryFile/validate.ts:268-274`).

### chat-pipeline

- `src/ts/process/index.svelte.ts` `sendChat`: the comment says "(a group's speakers are chosen by the server)"; the server
  and tab refuse group owners (`server/src/jobs/generationJobs.ts:2494`, `src/ts/process/serverGeneration.ts:104`).
- `shared/lore/activation.ts` `LoreActivationInput.character`: the comment says "a group's own lore and settings for a
  group chat"; groups cannot be selected or sent (`src/ts/storage/selection.svelte.ts:165`, `generationJobs.ts:2494`).

### llm-requests

- `shared/sections.ts` `SECTION_FIELDS.secrets`: the comment says "Stay client-readable"; `secrets` is a write-only kind
  whose reads are masked (`shared/llmSecrets.ts:71`, `server/src/data/kinds.ts:126`).

### mcp

- `src/ts/process/mcp/googlesearchclient.ts` `initializeCredentials`: the comment says the values are "saved together";
  the engine id goes to `settings.secrets` and the key to `setSecret` as two writes
  (`src/ts/process/mcp/googlesearchclient.ts:79-80`).

### memory

- `shared/sections.ts` `SECTION_FIELDS.secrets`: the comment says "Auxiliary credentials (...). Stay client-readable."; the
  credential leaves are write-only (`WRITE_ONLY_KINDS.secrets`, `shared/llmSecrets.ts:71-83`, leaves `AUX_FLAT_SECRET_FIELDS`/`AUX_NESTED_SECRET_FIELDS` `:37-49`), and only their sibling fields stay readable (`shared/sections.ts:123`).

### self-host-server

- `server/src/logLevel.ts` module header: the comment says the debug lines include "failed logins"; the only such line is the
  failed JWT check on any authenticated request (`server/src/routes/auth.ts:212-214`), and a failed password login writes no
  line. Its "rate-limit waits" are `TaskRateLimiter` lines (`shared/taskRateLimiter.ts:118`), not the HTTP limiter.

### server-generation

- `server/src/prompt/transform.ts` `createTransformService` header: the comment says "the speaking member in a group" and
  "groups included (... skipped for a group)"; the source is looked up as one character by `sourceId`, and the server refuses group
  owners as archived (`server/src/prompt/transform.ts:717`, `server/src/prompt/runner.ts:391-392`).
- `server/src/jobs/commandRunner.ts` `createGenerationRunner`: the comment says "group sends ... use `runPromptJob`"; no group send exists, and groups are
  refused (`server/src/prompt/runner.ts:273`, `:391`).
- `server/src/jobs/runSetup.ts` `random`: the comment says "and the group order"; no group order exists (consumers listed under test-harness R1) (`server/src/jobs/runSetup.ts:73`).
- `server/src/jobs/runSetup.ts` run setup doc: the comment says "the speaker in a group send"; `runCharacterId` is the run's character, with no
  group send (`server/src/jobs/runSetup.ts:242`).
- `shared/jobs.ts` `GenerationClientEnv`: the comment says "or each member of its group"; the client sends no group (`shared/jobs.ts:93`).
- `server/src/routes/generations.ts` `MAX_CLIENT_EMOTION_CHARACTERS`: the comment says "A group's members at most (... each member of its group)"; the cap now has
  no group basis (`server/src/routes/generations.ts:33`).

### structured-memory/page-updates

- `server/src/prompt/memory/structured/writer.ts` header: the comment says compaction groups "at most `patchesPerCall` targets by body length";
  `compactionChunks` groups consecutive targets up to `LIMITS.sectionBodyChars` of bodies and has no count cap
  (`server/src/prompt/memory/structured/compact.ts:97-114`).

### structured-memory/read

- `server/src/prompt/memory/structured/retrieve.ts` module header: the comment says "named ... by lore's matching"; naming uses `pageNamedInTexts`
  (`namesKey` boundaries, CBS comments stripped) (`server/src/prompt/memory/structured/retrieve.ts:957`,
  `server/src/prompt/memory/structured/pages.ts:218`).

### test-harness

- `server/src/tests/testSupport.ts` `generationRandom`: the comment says "(`presetChain`, the group order)"; no group order exists. The source also feeds the
  emotion shuffle and HypaV3's summary shuffle (`server/src/prompt/runner.ts:885`, `:2628`; `server/src/prompt/postProcess.ts:167`;
  `server/src/prompt/memory/hypav3.ts:1902`) (`server/src/tests/testSupport.ts:45`).
- `server/src/app.ts` `generationRandom` option: the same "the group order" wording (`server/src/app.ts:278`).
- `server/src/jobs/runSetup.ts` `random`: the same "and the group order" wording (`server/src/jobs/runSetup.ts:73`).

### translation

- `shared/sections.ts` `SECTION_FIELDS.secrets`: the comment says "Stay client-readable."; the credential leaves are write-only
  (`WRITE_ONLY_KINDS.secrets`, `shared/llmSecrets.ts:71-83`), and only fields such as `deeplOptions.freeApi` stay readable (`shared/sections.ts:123`).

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
