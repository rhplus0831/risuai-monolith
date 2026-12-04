# Issues Found During Work

Bugs, latent defects, stale docs and comments, test gaps, and test flakes that agent sessions noticed while working on
something else. Each one was outside the scope of the change that found it, so it was recorded instead of fixed.
Sessions (worktree slice sessions included) first save a finding to the agents' project memory, which every worktree
shares; it is moved here from a checkout with nothing in flight (the plan-runner skill does this when a run finishes).
Findings of a review or an audit are filed here the same way.

These are notes, not verified reports: this file is the inbox, and [known issues](known-issues.md) and the focused
guides' Known Hazards are where verified entries live. An entry is a `###` heading under its area section, a paragraph
saying what and where (`file:line`) and how far it was checked (read, reproduced, run in the app), then a **Why it
matters:** line and a **Suggested handling:** line; the Contents list counts each area's entries. Line numbers and
identifiers were right when each entry was written; some entries may already be fixed by later work. Re-check the code
before acting on one (STRUCTURE.md protocol step 5), and delete the entry in the same commit that fixes it or shows it
is gone. An entry that is re-checked and has an owning guide under `docs/structure/` moves to that guide's section of
[known issues](known-issues.md) (or to the guide's Known Hazards `Limitations`, once the owner accepts it; STRUCTURE.md
Doc Maintenance) and leaves this file.

This file holds open entries only, written in the present tense: what the code does now and what is wrong with it. Do
not add history here. Which batch moved in when, who fixed what and how, and why an entry was closed belong in the
commit message of the commit that moves, fixes, or closes it (`git log -- docs/backlog/found-issues.md`), and a review's
method and counts belong in its report. When a fix closes part of an entry, rewrite the entry to what is left; do not
narrate the fixed part.

Words the entries use:

- "Latent": no current caller reaches the bad path. "Accepted": the owner chose to keep the behavior.
- A **Decision:** line is the owner's and stands until the owner changes it.

Sources the entries name (drop a line when no entry names it any more):

- Wide review of 2026-12-01: [report](../reports/audits/codebase/wide-review-2026-12-01.md).
- Guide audit of 2026-12-02: [report](../reports/audits/guides/structure-audit-2026-12-02.md). Its defects were read
  and traced by the guide session that found them and again by a second reader at `af26a16c2`; nothing was run.

## Contents

- [Assets](#assets): 3
- [Chat display](#chat-display): 1
- [Chat history](#chat-history): 3
- [Diagnostics](#diagnostics): 1
- [Models and tools](#models-and-tools): 8
- [Plugins](#plugins): 2
- [Scripts and triggers](#scripts-and-triggers): 2
- [Server backups](#server-backups): 2
- [Structured Memory](#structured-memory): 3
- [Sync and live updates](#sync-and-live-updates): 1
- [Docs, comments and tests](#docs-comments-and-tests): 8

## Assets

### A thumbnail's fallback URL stays cached after the pinned-blob limit revokes it

On a page with no controlling worker, `getThumbSrc` (`src/ts/globalApi.svelte.ts:292-326`) fetches the signed `?w=`
variant of an `assets/` key. When that fetch throws, answers non-OK, or answers 200 with an empty body, it falls back to
`getFileSrc(loc)` (`:317`) and keeps that `blob:` URL as the resolved value of its `thumbnailSources` entry; only an
empty fallback deletes the entry (`:318-320`), and every later call returns `cached.src` (`:299-300`). The URL belongs
to a plain fallback read (`getFallbackFileSrc`, `:207-219`), which `retainPinnedBlob` puts in the pinned-blob LRU
(`:479-501`). Once 256 entries or 64 MiB of newer unheld plain reads are present, `trimPinnedBlobs` (`:472-477`) calls
`dropFileSource` (`:462-470`), which revokes it. `thumbnailSources` is cleared only by `invalidateWorkerFileSources`
(`:174-182`), which runs only when the controller is lost (`src/ts/bootstrap.ts:381`), so every later
`getCharImage(loc, thumb)` (`src/ts/characters.ts:92`) gets the revoked URL. `recoverDirectAssetElement` handles only
`/api/asset/<hex>` URLs, not `blob:`. Plain fallback reads were never revoked before `a82db4e20`. No test combines a
thumbnail fallback with eviction (`src/ts/globalApiThumbnails.test.ts`, the "pinned fallback blobs" block of
`src/ts/globalApiRetention.test.ts`). Read and traced by two readers, not run. Found 2026-12-02 by the guide audit
(assets D1).

**Why it matters:** in a long session on a page without the worker (registration unavailable, a hard reload, or after
controller loss), a character icon whose variant request failed once renders broken until the controller changes.
`thumbnailSources` also has no size cap on such pages.

**Suggested handling:** do not cache the `getFileSrc` fallback in `thumbnailSources` (delete the entry and return the
fallback), or hold it with `holdFileSrc`; consider a small cap for `thumbnailSources`.

### A plain fallback read of a blob over 64 MiB is revoked 100 ms after it resolves

`getFallbackFileSrc` (`src/ts/globalApi.svelte.ts:207-219`) calls `retainPinnedBlob` and `scheduleFileSourceRelease`
before the load resolves, and both return early. When the load resolves (`getFileSource`, `:443-454`),
`retainPinnedBlob` returns early because `source.bytes > PINNED_BLOB_BYTE_LIMIT` (`:479-483`; `bytes` is set at
`:588`). `scheduleFileSourceRelease` (`:503-519`) then finds the source outside `pinnedBlobs` with no holders and starts
a `FILE_SOURCE_RELEASE_GRACE_MS` (100 ms, `:167`) timer that calls `dropFileSource`, which revokes the URL and deletes
the `fileSources` entry. The parser does not hold it: `getFileSrcCached` (`src/ts/parser/parser.svelte.ts:563-577`)
skips its cache for `blob:` URLs (`:571`), and the `{{video::}}`, `{{audio::}}` and `{{video-img::}}` asset tags embed
it with `autoplay` (`:811-829`). The next render reads the whole asset again. Before `a82db4e20` such a read stayed
pinned. Read and traced by two readers, not run; it holds in part: untraced is whether the parsed HTML reaches the DOM
and the media element starts its fetch within 100 ms, and how a browser treats a media `blob:` URL revoked after it was
assigned but before or during loading. The "pinned fallback blobs" tests of `src/ts/globalApiRetention.test.ts` have no
oversize case. Found 2026-12-02 by the guide audit (assets D2).

**Why it matters:** a character asset over 64 MiB (a long video or lossless audio) shown through an asset tag on a page
without the direct-asset worker can fail to play, and every render downloads it whole again. Rare: inlay media take
other paths (`getDirectAssetSrc`, `getInlayObjectUrl`, `parser.svelte.ts:1005-1035`).

**Suggested handling:** keep an oversize plain read alive (pinned outside the LRU, or until the element releases it),
or confirm the trade-off and record it as a Limitation in the assets guide.

### A recovery draft's mirror-based auto-retire ends its inlay claim without a server read

`src/ts/storage/recoveryDrafts.svelte.ts:35-39` treats a composer recovery draft as landed when the held chat mirror
shows a user message under its `userMessageId` (`heldMessageById`), and `:48-49` then removes it from the draft journal
with the same `removeDraft` an explicit discard uses. The journal's unexpired composer rows own inlay claims
(`DraftJournal.listComposerValues`, polled before each renewal in `src/ts/process/files/inlays.ts`), so this removal
stops the attachment's claim renewal on mirror evidence, while a send in `src/ts/process/sendDraft.ts` stops only after a
server read of its user message. Read, not run; found by a review of the claim-ownership change.

**Why it matters:** it is the one path where an unsent attachment's claim can end on unconfirmed evidence. The risk is
low: the asset sweep still needs the inlay unreferenced past its grace period.

**Suggested handling:** confirm the user message through a `readRefs` `chatRows` read before retiring, or keep the
claim for one more lease after the removal.

## Chat display

### A warm return to a long chat still has one long main-thread task

On a warm A → B → A switch over 100 rows every row hits the finished-row cache in `src/lib/ChatScreens/ChatBody.svelte`
(no Markdown, DOMPurify or style restoration runs), yet the longest Long Task is still about 260–300 ms (295.34 ms with
plain styled rows, 262.39 ms with auto-translated rows, against 328.74 and 286.71 ms before the cache). `ParseMarkdown`
(`src/ts/parser/parser.svelte.ts`) still runs its entry path for each of the 101 rows before the cache lookup; the rest
is probably mounting 101 row components (`Chat.svelte`, `ChatBody.svelte`) in one task. Measured in a browser on the
Vite dev stack ([measurement](../reports/measurements/client/runtime-seam-phase2-2026-12-04.md), "Warm chat switch");
the cause is not attributed.

**Why it matters:** switching back to a long chat feels about as janky as before; the remount work the cache removed
was not the bulk of the task.

**Suggested handling:** profile one warm return with the sampling profiler to attribute the task before proposing a
fix (mounting rows in chunks, or a cache hit before the `ParseMarkdown` entry path).

## Chat history

### Chat History exports carry the optional retention indexes, so an older server refuses them

The history store creates `historyCaptures_retention_ordinary` and `historyCaptures_retention_beforeLoss` at every open
(`HISTORY_RETENTION_INDEXES_SQL` in `server/src/data/chatHistoryStore.ts`), and the export's compact copy (`VACUUM INTO`
in the history file worker, see `server/src/routes/chatHistory.ts:146`) keeps them. This server's validator accepts a
file with or without them (`server/src/data/chatHistoryFile/validate.ts` `layoutOf`), but a server from before these
indexes compares the layout exactly and refuses the file. Read, not run against an older server.

**Why it matters:** after rolling the server back, a history export made on the newer server cannot be imported.

**Suggested handling:** if downgrade compatibility matters, drop the two optional indexes from the staged export copy
in the worker before streaming it; the importing server recreates them on open.

### Chat activity summaries read the last held row of a detached older window

`characterLastChattedAt`, the chat summary list and the eviction summaries in `src/ts/storage/chatStore.svelte.ts`
(around `:1457`, `:1698`, `:1766`) take the held chat's last message as the chat's last message. For a detached older
window (`chatWindow(ref).hasNewer`, after jumping back to an earlier message) that is an older row, so the last-chatted
time and the list order can be stale until a whole read or a tail window replaces the rows. Read, not run.

**Why it matters:** a user who jumps back in a long chat can see the wrong last-chatted time or order in the lists.

**Suggested handling:** derive the activity from the window's `totalMessages` and the server's summary metadata
instead of the held tail.

### A slash-prefixed line and a few other paths still load a windowed chat whole

`processMultiCommand` (`src/ts/process/command.ts:45`) calls `ensureChatLoaded`, which loads the whole chat, before it
decides that a line starting with `/` is not a command; the screen then sends the line as ordinary text. `sendPofile`
(`src/ts/process/files/multisend.ts:45`) does the same. Rare recovery paths also read the whole chat: the binding
mismatch `loadChat` (`src/ts/process/serverCommands.ts`, `src/ts/process/request/transport.ts`), flush conflict
recovery (`src/ts/storage/resourceSync.svelte.ts`), `ensureChatMetaLoaded`'s moved-read fallback
(`src/ts/storage/chatStore.svelte.ts`), and chats that are not the job's in callback receipts
(`src/ts/network/jobChannel.ts`). Read, not run.

**Why it matters:** typing a line that starts with `/` in a large chat costs the whole-chat read that ordinary sends
no longer pay.

**Suggested handling:** check whether the line holds a known command before loading, and load only what the command
needs; leave the recovery paths unless a measurement shows them.

## Diagnostics

### The settings report includes the CSS import host allowlist

`allowedCssImportHosts` is a `ui` section field (`shared/sections.ts:264`). `buildSettingsReport`
(`src/ts/storage/snapshots.svelte.ts:189`) leaves out only the keys in `REPORT_REMOVED_KEYS` (`:134-178`), the secret
fields, and names containing `key`, `proxy` or `hypa`; the field is in none of them, so a bug report's settings report
carries the allowed host names, as it carries `customCSS`. Read, not run. Found 2026-12-02 by the guide audit
(persistence request R3).

**Why it matters:** probably harmless, but no guide says the allowlist leaves the device in a report, and the
persistence guide, which owns `snapshots.svelte.ts`, does not mention the setting.

**Suggested handling:** the persistence owner confirms it is intended and the guide says so; otherwise add the key to
`REPORT_REMOVED_KEYS`.

**Decision:** owner, 2026-12-04: add `allowedCssImportHosts` to `REPORT_REMOVED_KEYS` so bug reports omit user-approved external CSS import hosts.

## Models and tools

### Single-character "Format Group in Single" still relies on hidden group role and template fields

`PromptSettings.svelte` (line 327) keeps the `promptSettings.sendName` ("Format Group in Single") checkbox after the
group-chat retirement removed `groupTemplate` and `groupOtherBotRole` from the preset editor. In
`server/src/prompt/assemble.ts` (lines 1889–1905), enabling `sendName` with a prompt template enters the group branch,
wrapping history messages with `groupTemplate` and reassigning every assistant message role to `groupOtherBotRole`
(whose preset default is `"user"` in `shared/presets.ts:183`). Found 2026-12-01 by the wide review (Track 4, P2).

**Why it matters:** A person enabling the visible checkbox in a single-character chat gets assistant history rewritten
to `user` without any UI control to inspect or change the role or template; meanwhile existing imported RisuAI presets
can deliberately rely on `sendName` + `groupTemplate`/`groupOtherBotRole` formatting.

**Suggested handling:** Owner decision — decide whether to retire/hide `sendName` for single-character presets, keep it
for imported presets only, or expose dedicated single-character speaker-prefix controls without changing existing
imported presets' emitted roles.

**Decision:** owner, 2026-12-04: hide the `sendName` ("Format Group in Single") checkbox from the preset editor by default while keeping backend compatibility for existing/imported presets that already have `sendName: true` (showing only a legacy opt-out control when already enabled).

### The tool-schema estimate dedupes descriptors the adapters still send

`serializeToolSchemas` (`server/src/llm/toolSchemas.ts:38-45`) drops identical duplicate descriptors
(`dedupeToolDescriptors`, `:19-31`) before it serializes them for the assembly's final token recheck, its only
production caller (`server/src/prompt/runner.ts:1623`). The send path does not: `server/src/llm/requests.ts:1079` passes
`spec.tools.descriptors` unchanged, `offer` in `server/src/mcp/jobTools.ts:228-235` pushes every descriptor (only the
route map keeps the first per name), and the adapters map `arg.tools` unfiltered (`server/src/llm/openAI/requests.ts:597-605`,
`server/src/llm/anthropic.ts:498-505`, `server/src/llm/openAI/responses.ts:359-367`). Because `identifiers()`
(`jobTools.ts:214-223`) already collapses repeated identical URLs, the case needs two different MCP identifiers in one
job that offer a byte-identical tool, for example one server listed once as a URL and once as `stdio:{"url":...}`. The
recheck then reserves one copy and the body carries both. The llm-requests guide says the estimate mirrors each
adapter's tools assignment. Read and traced by two readers, not run; whether a given provider rejects duplicate
function names was not checked. Found 2026-12-02 by the guide audit (llm-requests D1).

**Why it matters:** the recheck under-reserves by one copy of each duplicated schema. A provider that rejects duplicate
names fails such a request either way (conflicting same-name declarations are kept on purpose); the dedupe only hides
identical copies from the estimate.

**Suggested handling:** dedupe once where the job's descriptor list is built (or in `requestChatDataMain` before
dispatch) so the payload and the estimate use the same list, or drop the dedupe from the estimate.

### OOC answers on the server path are not retried and, with streaming off, not checked

With a resource epoch, a model that is neither Plugin nor WebLLM, and no registered hooks, scripts, providers or MCP
tools, the OOC session calls `requestServerOoc` (`src/ts/ooc/oocSession.svelte.ts:352-385`, call at `:368`) and uses its
answer directly; only the fallback path calls `requestChatData`. `requestServerOoc`
(`src/ts/process/request/transport.ts:381`) posts once to `/api/ooc/answer` with no retry loop, and the route
(`server/src/routes/ooc.ts:76`, `:175`) starts the request through `requests.start`, which reaches `requestChatDataMain`
directly, not `requestChatDataOuter`. `responseRejection` runs only in the tab loop (`src/ts/process/request/request.ts:510`,
which also retries a non-`noRetry` failure up to `requestRetrys`, default 2, `server/src/data/normalize/providers.ts:16`),
`server/src/llm/outer.ts:216` and `server/src/prompt/runner.ts:2042`. So a transient provider failure is never retried,
whatever the streaming setting. With Response Streaming off (`db.useStreaming`, read at `server/src/llm/request.ts:575`), a
`banCharacterset` entry or a Chat minimum is also not applied, where the fallback path would reject the answer; with
streaming on, neither path checks it (an accepted Limitation). The llm-requests guide's Response Checks Limitation and
the OOC limitations do not name this path. Read and traced by two readers, not run. Found 2026-12-02 by the guide audit
(llm-requests D2).

**Why it matters:** the same OOC question gets different retry and rejection behavior depending on whether any plugin
hook is registered, and on the server path a transient provider error ends the answer.

**Suggested handling:** owner decision: run the server answer through `requestChatDataOuter` (or apply
`responseRejection` and the retry count in the route), or record the exclusion as a Limitation in the llm-requests
guide.

**Decision:** owner, 2026-12-04: apply `requestRetrys` retries and non-streaming `responseRejection` checks on `/api/ooc/answer` (for example through `requestChatDataOuter`) so the server path matches the fallback path.

### A very short stored auxiliary key makes `/proxy2` refuse harmless JSON answers

An auxiliary operation refuses a successful JSON answer with 502 when the redactor finds the stored key in the raw text
or in any decoded key or value (`carriesDecoded` in `server/src/routes/proxy.ts:286-300`, `carries` and `contains` in
`server/src/llm/redact.ts:119-135`). A user-chosen short key, such as `1` or `a` as the password of a local DeepLX or
custom embedding server, matches ordinary JSON (`0.1`, the property name `data`), so the request fails with "answer
carried the stored credential". Reproduced with a mocked upstream by the challenger of the Auxiliary Secrets
Write-Only slice 1; not run against a real server.

**Why it matters:** the `custom-embeddings` and `deeplx-translate` rows now carry every keyed request to a
user-configured server, so a short local password breaks translation or embeddings with a misleading error.

**Suggested handling:** skip the carried-key check (or require a whole-token match) for keys under a minimum length,
and say so where the stored-target rows are described.

### Keyed Hugging Face TTS refuses a model id with a trailing slash or query

The `huggingface-tts` row admits `/models/<segment>(/<segment>)?` only (`server/src/llm/auxOps.ts:310-316`), while
the character's `hfTTS.model` is free text (`src/lib/SideBars/CharConfig.svelte:1312`) put into the URL as typed
(`src/ts/process/tts.ts:704`). A value such as `facebook/mms-tts-eng/` or `facebook/mms-tts-eng?wait_for_model=true`
now gets a 400 from `/proxy2` when a key is set, where the old browser request forwarded it. Read, and probed by the
challenger of the Auxiliary Secrets Write-Only slice 2; whether the provider ever accepted such URLs is not known.

**Why it matters:** a character whose model id carries a stray slash stops speaking after the upgrade, with a
refusal that does not name the model id.

**Suggested handling:** trim the model id in the tab (or reject it in the input) rather than widening the row.

### A job's chat token counts take no abort signal

`jobChatTokenCounter` (`server/src/prompt/runner.ts:905`) calls `deps.tokens.count(text, tokenScopeFor(requestDb))`
with no abort signal, and `Promise.all` never cancels siblings, so a stopped or failed send leaves its submitted counts
queued: remote Google counts (`server/src/prompt/tokens.ts`) and local worker-lane counts
(`server/src/prompt/tokenizers/workerHost.ts`) run to completion. `buildMemoryCard` submits every lane's lines and plain
forms at once, which makes that leftover batch larger. Read only.

**Why it matters:** a stopped send still spends remote count requests and worker time that delay the next send's
counts.

**Suggested handling:** thread the job signal into `count` and drop queued, not yet dispatched entries on abort.

### A custom embedding URL with a query gets `/embeddings` appended into the query

`resolveCustomEmbeddingUrl` (`server/src/prompt/embeddings.ts:415-419`) appends `embeddings` to the raw URL text through
`appendLastPath` (`:144-149`) unless the text ends with `/embeddings`. A URL such as `https://host/v1?model=A` (or
`.../v1/embeddings?model=A`) is therefore requested as `...?model=A/embeddings`, and with a fragment or a trailing
credential parameter the suffix lands there instead. The `endpoint-v2` cache key hashes the same effective URL, so the
cache stays consistent with what is sent. Read, not run against a server.

**Why it matters:** a custom embedding server configured with a query string receives a corrupted last query value and
may reject the request or pick the wrong model.

**Suggested handling:** append to `URL.pathname` and keep `search` and `hash`.

### The tab keeps a server fallback token count after Google recovers

`src/ts/tokenizer.ts` caches every successful scalar `/api/tokens/count` answer while `useTokenizerCaching` is on
(`:152-153` for batched counts, `:209-213` for reads), including one the server computed with the local
`gemmaSentencePiece` fallback after a non-200 Google `countTokens` answer. The server no longer caches that fallback
(`server/src/prompt/tokens.ts`, Google bypasses the local caches), but a count the tab already holds does not recover
until the tab cache drops it. Read, not run.

**Why it matters:** low impact: a displayed token count can stay on the fallback estimate after the Google endpoint is
back.

**Suggested handling:** have the count answer say it was a fallback, and skip the tab cache for such answers.

## Plugins

### `setChatToIndex` reports nothing for a blocked write even when asked to

`setChatToIndex` (`src/ts/plugins/apiV3/v3.svelte.ts`) returns `undefined`, with or without `options`, when it blocks a
write for a missing, stale or consumed read token while `allowLegacyUnsafeWrites` is off (`:3964-3967`). Only the id
mismatch (`:3945-3949`) and the applied path (`:3979`) return a `PluginWriteResult`; the other early returns (unloading,
owner token, inactive chat, epoch, `:3951-3962`) and the catch (`:3980-3985`) also return `undefined`. The character
setters in the same state push the warning text into `result.conflicts` (`safety.blocked`, `:2397`, `:3119-3122`) and
return `options ? safety.result : undefined` (`:3238`), answering
`{ applied: false, conflicts: ["character <id>: a valid, unused read token is required"] }`. `risuai.d.ts:1492` allows
`void` for the options overload, so it is not a type error. Read by two readers, not run. Found 2026-12-02 by the guide
audit (plugin-data-access D1).

**Why it matters:** the options overload exists to report conflicts. A plugin cannot tell a blocked chat write from one
skipped for another reason, and the setters answer differently in the same state.

**Suggested handling:** at the token block return `options ? { applied: false, conflicts: [<the warning text>] } :
undefined`, in the character setters' format (the text, not a code such as `"readToken"`); decide whether the other
early returns report too; then drop the sentence that says a token block returns nothing from the plugin-data-access
guide's Writes bullet.

### The plugin typings and author guide omit the storage version check and the write-token contract

`interface PluginStorage` (`src/ts/plugins/apiV3/risuai.d.ts:1086-1133`) declares `getItem`, `setItem(key, value)`,
`removeItem(key)`, `clear()`, `key`, `keys` and `length`, and says `setItem` resolves when the write is queued. The
runtime also exposes `getItemWithVersion` (`src/ts/plugins/apiV3/v3.svelte.ts:4511`, `_getPluginStorageEntry` at
`:4437-4440`) and takes an expectation `options` (`expectedValue`, `expectedVersion`, `expectedRevision`) on `setItem`
and `removeItem` (`:4441-4471`). Without options it expects the version this instance last read or wrote
(`storageExpectation`, `:3178-3182`), and the store throws "Plugin storage changed since it was read"
(`src/ts/storage/pluginStorageStore.svelte.ts:209-219`), so the plugin's promise rejects. `clear` takes a positional
`expectedRevision` number and otherwise uses the revision of this instance's last read (`v3.svelte.ts:4473-4479`): the
global `pluginStorageRevision()` counter, which every plugin-storage write bumps (`src/ts/storage/records.svelte.ts:319-330`,
checked at `pluginStorageStore.svelte.ts:221-226`), so `clear()` after any read rejects once another plugin or device
has written anything. `docs/plugin-api/data.md` mentions neither the method nor the rejection, nor the setters'
write-token contract (`__risuReadToken`, `options.readToken`, `PluginWriteResult`, blocked writes, the Plugin Settings
legacy opt-in), which authors find only in the `risuai.d.ts` JSDoc (`:383-387`, `:1477`). Its line 299 still says that
when both change a field "your value wins" and that without a retained read stale fields can overwrite intervening
edits; the code refuses a write without a token unless the opt-in is on (`v3.svelte.ts:3964-3967`, `:2397`) and applies
a tokened write strictly, reporting such a field as a conflict (`:3972-3975`). Read by two readers (`rg
getItemWithVersion` outside tests matches only `v3.svelte.ts` and the plugin-sandbox guide), not run. Found 2026-12-02
by the guide audit (plugin-sandbox D1, plugin-data-access request).

**Why it matters:** a plugin that writes from memory sees rejections nothing explains, and an author following
`data.md` expects writes the code refuses. The plugin-sandbox recipe "Add a v3 API function" requires the declaration
and an author-page entry.

**Suggested handling:** fix the implicit check first ([known issues](known-issues.md#plugin-sandbox)). Then declare `getItemWithVersion` and the
expectation arguments in `PluginStorage`, document the rejection (and `clear`'s global revision) and the write-token
contract on `docs/plugin-api/data.md`, and correct its line 299.

## Scripts and triggers

### A Lua chat-variable setter makes a later `setFullChat` in the same run refuse

A live Lua run (a button, `editInput`, `editOutput`, `onOutput`; not a trigger working copy) enters `withChatReadView`
(`server/src/jobs/runSetup.ts:402`), which takes `chatReadView = { stored: structuredClone(stored), ..., revision }`
(`server/src/lua/bindings.ts:2139-2156`). `setChatVar` (`bindings.ts:643-661`), a lone note setter (`:549-560`) and CBS
`setvar` (through `cbsHost.setChatVar`, `:666`) call `metadata.queue`, which writes the pending `scriptstate` or note
into `scopeChat(scope)` at once and schedules a microtask flush (`server/src/jobs/jobScope.ts:754-767`).
`setFullChatMain` (`bindings.ts:1680-1708`) refuses when `baseline.revision !== scope.chatRevision ||
!isDeepStrictEqual(chat, baseline.stored)`. Before the flush the chat carries the queued `scriptstate`, so the deep
comparison fails; after it, the flush's `meta` op has advanced `scope.chatRevision`. `acceptReadView` (`:473-491`) runs
only from `writeChat` (`:564`, `:620`), never for the metadata flush. Either way the replacement is dropped with only a
`console.warn` ("A full chat replacement was refused: the chat changed since it was read"). No test in
`server/src/tests/luaBindings*.test.ts` combines a chat-variable setter with `setFullChat`. Read and traced by two
readers, not run. Found 2026-12-02 by the guide audit (scripts-triggers D1).

**Why it matters:** setting a variable and then rewriting the chat in one script is a common card pattern; the rewrite
is lost every time, with no other writer at fault and only a server console line.

**Suggested handling:** compare messages only (or leave out `scriptstate` and `note`) in the `setFullChat` freshness
check, or advance the read view's `stored` and `revision` when the job's own metadata queue and flush land. Add a
`luaBindingsFences.test.ts` case for `setChatVar` followed by `setFullChat`.

### The server transform cache under-counts the memory it retains

`server/src/prompt/transformCache.ts` `sizeOf` (`:122-130`) charges an entry's text, confirmation key and guard JSON as
UTF-8 bytes and its emotions by string `.length`, plus a flat 512 bytes. It leaves out the stable key and the variant
map key (`JSON.stringify([stableKey, guardDigest])`, `:204`) and the per-emotion object overhead, and a non-ASCII text
that is 100 KB in UTF-8 can take about 200 KB as a V8 string. So the 16 MiB bound (512 entries, 512 KiB per entry,
`:22`) under-counts the retained heap. Read, not measured. The tests in `server/src/tests/transformService.test.ts`
pin today's accounting (the "transform cache" byte tests assume one byte per ASCII character and a key-independent
overhead, and "answers an evicted knownKey in full" fills exactly 512 entries).

**Why it matters:** the tab now persists confirmed `knownKey`s across reloads, and a `same` answer needs the server
entry to still be retained; switching among many chats (about 17 chats of 30 visible messages fill 512 entries) evicts
entries and brings back full downloads, while the byte bound does not reflect real memory.

**Suggested handling:** charge strings at two bytes per UTF-16 unit, include both keys and a per-entry object
overhead, then weigh raising the defaults (for example 2,048 entries, 32 to 48 MiB, 1 MiB per entry) against a
measurement of multi-chat switching; update those tests in the same change.

## Server backups

### The upstream export's memory refusal reuses the "too many staged" text

The prepare route in `server/src/routes/backupsUpstreamExport.ts` refuses with `refuseStaging` (`:397-400`) both when
the staging set is full and, after its size read, when another prepare is running and this one's charge would pass
`preparationBudget` (`:426-436`). Both answer 409 with `UPSTREAM_EXPORT_TOO_MANY_STAGED`, "Other RisuAI-compatible
backups are waiting for their download" (`shared/upstreamExportReport.ts:130`), though in the second case fewer than
`MAX_UPSTREAM_EXPORTS_STAGED` exports may be staged and the obstacle is a running preparation. Read, not run. Found
2026-12-02 by the guide audit (server-backups request R2).

**Why it matters:** the person is told to download waiting backups that may not exist; message accuracy only, not a
data defect.

**Suggested handling:** answer the budget refusal with its own text (another backup is being prepared; try again when
it finishes), and name both 409 cases in the route's comment (`:258`).

### The upstream commit does not record failed asset publications

`registerUpstreamImportRoutes` gets no `trackUncommittedAssets` (`server/src/app.ts:1360-1372`), and its commit calls
`restoreValidated` without one (`server/src/routes/backupsUpstream.ts:502-512`), while the version-2 import
(`server/src/routes/backups.ts:574`) and the charx import (`server/src/routes/importCharx.ts:146`) pass it and call it
for published assets of an uncommitted import (`backups.ts:724`, `importCharx.ts:272`). Today this changes nothing: the
`failedImports` ledger it writes changes no outcome (see the dead-code entry below), and the next complete scan treats
the linked files as ordinary candidates. Read, not run. Found 2026-12-02 by the guide audit (server-backups request
R3).

**Why it matters:** the three restore-with-assets paths differ for no stated reason; if the ledger gains a reader, the
upstream commit's failed publications would be missing from it.

**Suggested handling:** decide together with the ledger: pass `trackUncommittedAssets` to the upstream routes too, or
remove the ledger and the option from all three paths.

## Structured Memory

### Held pending events ride in every patch prompt

`settlePendingTargets` (`server/src/prompt/memory/structured/writer.ts:428`) keeps a target whose page still exists and
was not shown, so an event whose targets are all on trashed or `allLocked` pages stays pending. When a window flushes,
`earlier` is the whole `pending` list (`writer.ts:1356`, kept so permanently deleted targets settle), and `patchSlots`
(`server/src/prompt/memory/structured/prompts.ts:563`) puts every `earlier` event's text into the patch prompt; the
manual flush does the same. Held events no longer count toward `patchBatchEvents`, but nothing caps them in the prompt.
Read only.

**Why it matters:** each flush pays input tokens for the whole held backlog, and a large one can push the patch call to
`inputTooLarge` and stall recording until the person restores or unlocks the pages.

**Suggested handling:** pass only events with a shown target as prompt `earlier` while still settling all of them, or
cap held events in the prompt.

### A multi-line CBS comment does not hide a name

`pageNamedInTexts` (`server/src/prompt/memory/structured/pages.ts:235`) removes CBS comments with the same regexes as
lore's `searchMatch` (`shared/lore/activation.ts:272`), `/\{\{\/\/(.+?)\}\}/g` and `/\{\{comment:(.+?)\}\}/g`. `.`
does not match a newline, so a comment spanning lines stays in the text and a name inside it still names a page (writer
cast, retrieval) and still activates lorebook entries. Read only.

**Why it matters:** an author who hides a name in a multi-line comment gets an extra cast row or lore activation.

**Suggested handling:** `[\s\S]+?` (or the `s` flag) in both places; it changes lore activation for existing cards, so
it is the owner's call.

**Decision:** owner, 2026-12-04: match across newlines (`[\s\S]+?` or the `s` flag) in both `pageNamedInTexts` and lore `searchMatch` so multi-line CBS comments hide names and keywords consistently.

### Restore accepts unknown and duplicate headings on character pages

`isSection` (`server/src/prompt/memory/structured/restore.ts:117`) checks `heading: isText` and `isPage` (`:136`) does
not reject duplicate headings, so a restored or imported character page can hold `["custom", "inventory",
"inventory"]` (an Astra probe). Retrieval, compaction, the writer's slot rules, and the send manifest's `slots` address
a character section by its `CHARACTER_SECTION_SLOTS` key. Reproduced by a probe, not in the app.

**Why it matters:** an unknown heading renders on `always` character pages but never in the pages lane, and duplicates
make "the" slot ambiguous for deltas and compaction; per-slot code has to defend against both.

**Suggested handling:** validate character headings against `CHARACTER_SECTION_SLOTS` and refuse duplicates in
`parseRestoredRecords`; refusing hand-edited packages is the owner's call.

**Decision:** owner, 2026-12-04: validate character page headings against `CHARACTER_SECTION_SLOTS` and refuse unknown or duplicate headings in `parseRestoredRecords`.

## Sync and live updates

### The boot seed tests drive a function production never calls

`seedEventFeedFromBoot` (`src/ts/network/eventFeed.ts:209-225`) has no production caller. Boot calls `seedResources`
(`src/ts/bootstrap.ts:98`), which keeps the listing for `takeBootEventFeedSeed` (`src/ts/storage/resourceSync.svelte.ts:1314-1322`),
and `startEventFeed` reads it (`eventFeed.ts:672-676`). Yet `src/ts/storage/tests/networkDeltaClient.test.ts:349` and
`src/ts/network/remoteSend.test.ts:684` seed the feed through `seedEventFeedFromBoot`, and `src/ts/tests/bootMocks.ts:87`
stubs `takeBootEventFeedSeed` to return null; `rg` finds no test that seeds through `takeBootEventFeedSeed` and
`startEventFeed`. The function's comment reads as the production boot hook. Read, not run. Found 2026-12-02 by the guide
audit (live-updates request R1).

**Why it matters:** the production boot-seed path has no direct test, and the tests that look like they cover it
exercise a second copy of the listing conversion that could drift from `seedResources`.

**Suggested handling:** move the two tests to `seedResources` plus `startEventFeed` and delete `seedEventFeedFromBoot`,
or keep it as a named test hook and say so in its comment.

## Docs, comments and tests

### `remoteHost.test.ts` send tests fail under load

`src/ts/network/remoteHost.test.ts:221` ("remote host sends > passes Continue and in-place reroll fields from a
command frame to the local send unchanged") failed in loaded whole-suite runs on 2026-12-02, 2026-12-03 and
2026-12-04 (`expected "vi.fn()" to be called once`, number of calls 0) and passed each time its file ran alone; the
runner logs it as flaky. On 2026-12-04 "refuses a command for an existing group chat before selecting or sending" in
the same `describe` failed beside it the same way (the frames it recorded differed) and also passed alone. The changes
under test touched nothing it imports.

**Why it matters:** a gate test that depends on scheduling under load makes whole-suite runs look red for unrelated
changes (STRUCTURE V3).

**Suggested handling:** reproduce it beside a whole-suite run, then look for an un-awaited microtask or a real-time
wait before the assertion.

### Four pieces of code have no reader

Each is code that nothing in production reaches (`rg` over `src`, `server` and `shared`). Read, not run. Found
2026-12-02 by the guide audit (ui-theming R2, draft-recovery R4, structured-memory--lifecycle R4, self-host-server R7).

- `ScrollToMessageStore` (`src/ts/stores.svelte.ts:170`) is never set to anything but -1. The bookmark-jump effect in
  `src/lib/ChatScreens/DefaultChatScreen.svelte:443-472` reads it and resets it, and `src/ts/tests/storesMock.ts:44`
  mocks it, so the effect never starts a jump and `pendingBookmark` is always null.
- `language.recoveryDrafts.trashExpired` (`src/lang/en.ts:1944`, `src/lang/ko.ts:2379`) has no reference since
  `3615017a3`, and nothing indexes `language.recoveryDrafts` by a computed key.
- `createInheritingChatAsync` (`src/ts/process/chatMemoryInherit.svelte.ts:155`) is called only by
  `chatMemoryInherit.test.ts`. `pendingChatMemoryTransfer` (`:69`) is exported, but its only caller is
  `waitForChatMemoryTransfer` in the same file (`:74`).
- The `failedImports` ledger table (`server/src/data/assetLifecycle.ts:422`) is written by `trackUncommittedAssets`
  (`:1699-1705`) and read only to empty it: a complete scan takes its `MAX(rowid)` (`:1041`) and deletes through it
  (`:1221-1222`). No outcome depends on its rows, so the doc's "a complete scan starts its ordinary grace" (`:1698`)
  describes nothing the table causes.

**Why it matters:** a reader looks for a writer or a consumer that does not exist, and the dead key still costs a
translation.

**Suggested handling:** remove each with its owning guide in step: the store, the effect and the mock entry (and the
ui-theming Gotcha that names them); the two language keys; the async variant and the export; the table and its writes
(with the backups entry above), or a comment that says why the table stays.

### Source comments contradict the code in 29 places

The sessions of the guide audit compared source comments with the code they describe, and a second reader re-read each
one with its code on 2026-12-02. Twenty-nine comments say something the code contradicts, and 41 more are true but omit
a case the guides had to state. The list, by the guide whose audit found it, with path, identifier and the contradicting
line, is in [stale comments](../reports/audits/guides/structure-audit-2026-12-02/stale-comments.md). Examples:
`server/src/data/requestHistory.ts` says a job row stays outside the byte cap (`pruneTo` deletes job rows by their own
byte budget), `src/ts/storage/chatStore.svelte.ts` says a chat loads whole through `ensureChatLoaded` (the selected chat
opens as a bounded window), and `server/src/prompt/memory/supaMemory.ts` says `asHyper` starts over from a SupaMemory
text (the code refuses that conversion too). Read, not run; no comment was edited.

**Why it matters:** the guides point to source comments for module contracts, so a stale comment misleads the next
editor where the guide sends them.

**Suggested handling:** correct the listed comments against the code in one comment-only commit, and delete this entry
in it.

### `structured-memory/lifecycle.md` Limitations is near its section target

`pnpm check:docs` reports the own text under `Limitations` in `docs/structure/structured-memory/lifecycle.md` (line 293) at 7,163 bytes: above the 7,000-byte target for one heading, 837 under the 8,000-byte limit. Measured on the
working tree at the end of the guide audit of 2026-12-02.

**Why it matters:** the next Limitation added there passes the limit (Doc Maintenance, Size limits).

**Suggested handling:** shorten the bullets, or move those that belong to another Structured Memory guide there.

### `structured-memory/read.md` is near its size target

`pnpm check:docs` reports `docs/structure/structured-memory/read.md` at 36,372 bytes: above the 36,000-byte file
target, 3,628 under the 40,000-byte limit. Measured on the working tree at the end of the guide audit of 2026-12-02.

**Why it matters:** growth past the limit forces a split before the next fact can land (Doc Maintenance, Size limits).

**Suggested handling:** trim it back under the target, or move a section to the Structured Memory guide that owns it.

### `structured-memory/writer.md` is near its size target

`pnpm check:docs` reports `docs/structure/structured-memory/writer.md` at 36,779 bytes: above the 36,000-byte file
target, 3,221 under the 40,000-byte limit. Measured on the working tree at the end of the guide audit of 2026-12-02.

**Why it matters:** growth past the limit forces a split before the next fact can land (Doc Maintenance, Size limits).

**Suggested handling:** trim it back under the target, or move a section to the Structured Memory guide that owns it.

### `chat-pipeline.md` does not name the inlay claim owners

`pnpm docs:owner src/ts/process/files/inlays.ts` names `docs/structure/chat-pipeline.md`, but the owner-based claim
renewal (`holdInlayClaims`, `releaseInlayClaims`, `setInlayClaimSource`, `inlayClaimIds` in `inlays.ts`; send owners in
`src/ts/process/sendDraft.ts`; `DraftJournal.listComposerValues` in `src/ts/storage/draftJournal.ts`) is described only
in `docs/structure/assets.md` (State). Read.

**Why it matters:** an agent routed to `chat-pipeline.md` for `inlays.ts` does not find the claim-ownership rules and
may bring back a write-time claim or a release on settlement.

**Suggested handling:** add a one-line pointer from `chat-pipeline.md`'s inlay entry to the assets guide's claim rule.

### `cbs-rendering.md` is 5 bytes under its size limit

`pnpm check:docs` reports `docs/structure/cbs-rendering.md` at 39,995 bytes: above the 36,000-byte file target, 5
under the 40,000-byte limit. The windowed-chat CBS contract and the finished-row cache contract were put in source
headers (`shared/cbs/historyProof.ts`, `Chat.svelte` `displayPrePass`, `ParseMarkdown`, `ChatBody.svelte`
`finishedRows`) to fit.

**Why it matters:** any further fact fails `pnpm check:docs`; above a limit the split lands first, in its own commit
(Doc Maintenance, Size limits).

**Suggested handling:** split the guide (for example Caches and Limitations into a folder guide) before its next edit.
