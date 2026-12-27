# MCP: Client Registry, Remote and Internal Clients, RisuAccess, Tool Dispatch

## Scope

This guide covers MCP discovery, dispatch and remembered calls in tabs and server jobs. It owns remote JSON-RPC clients
and their OAuth sessions, plugin and internal clients, and RisuAccess on both hosts. For provider tool formats and loops
see [LLM requests](llm-requests.md), for plugin contexts and reload see [plugins](plugin-sandbox.md), and for owner
presence see [generation channels](server-generation.md#generation-channels).

## Files

### MCP registry

- `src/ts/process/mcp/mcp.ts`: the tab's client registry and tool dispatch, and the remembered calls. Look up
  `initializeMCPs` (identifier rules), `getTools`/`callTool` (over `getMCPTools`/`callMCPTool`), `readyTabClient`,
  `importMCPModule`, `encodeToolCall`/`decodeToolCall`, `MCPs`, `callOnlyMCPs`.
- `src/ts/process/mcp/waitWithSignal.ts` lets a caller stop waiting for shared work in the registry or remote client.
- `src/lib/Playground/PlaygroundMCP.svelte` owns manual listing and invocation. Look up `refresh` and `callMCPTool`.

### Remote MCP client

- `src/ts/process/mcp/mcplib.ts` `MCPClient`: remote JSON-RPC over streamable HTTP or SSE, OAuth, sessions, pagination.
  Look up `oauthLogin` (refresh), `destroy` and `closed` (retirement), `reset`, `waitFor`, `connectSSE`,
  `connectLegacy`, `request`.
- `shared/mcp/sse.ts`: `SseFramer` and `parseSseEvent` frame events. Both clients use `resolveSseEndpoint` for absolute
  or relative legacy POST addresses on the configured origin. Relative addresses use the final GET URL after a
  same-origin redirect, otherwise the configured URL. Leading slashes always start a path.
- `server/src/mcp/client.ts` `McpClient`: the server's port; its header lists what differs from the tab's.

### Local MCP clients

- `src/ts/process/mcp/internalmcp.ts` `MCPClientLike`: the base of internal and plugin clients, and the
  `callToolForChat(chatRef, name, args, scope?, signal?, state?)` contract of the chat clients (`internal:graphmem`,
  `internal:risuai`, `internal:aiaccess`).
- `src/ts/process/mcp/graphmem.ts` `GraphMemClient`, `src/ts/process/mcp/aiaccess.ts` `AIAccessClient`: the tab's hosts
  of `shared/mcp/graphmem.ts` and `shared/mcp/aiaccess.ts`, whose tools the server shares.
- `src/ts/process/mcp/filesystemclient.ts` `FileSystemClient` (`internal:fs`; PDFs through
  `src/ts/process/dynamicutils/pdf.ts`), `src/ts/process/mcp/googlesearchclient.ts` `GoogleSearchClient`
  (`internal:googlesearch`, `initializeCredentials`), `src/ts/process/mcp/dice.ts` `DiceClient`.
- `src/ts/process/mcp/pluginmcp.ts`: `CustomPluginMCPClient`, `registerMCPModule`, `unregisterMCPModule`,
  `registeredCustomPluginMCPs`. The plugin API's `registerMCP` (`src/ts/plugins/apiV3/v3.svelte.ts`) accepts
  main-instance registrations. See `withContext` and the unload callback there.

### RisuAccess

- `shared/mcp/risuaccess/` holds the shared `CharacterHandler`, `ChatHandler`, `ModuleHandler`, and `createRisuAccess`.
  See `RisuAccessHost` in `shared/mcp/risuaccess/host.ts` and the handlers' `writeConfirmed` for the write contract.
  Character and module writers use `namedEntryIndex` in `shared/mcp/risuaccess/entries.ts` to refuse ambiguous display
  names before asking for consent. They check the current list again before writing a lorebook entry, regex script or
  character asset.
- In `src/ts/process/mcp/risuaccess/`, `client.ts` defines `RisuAccessClient`. In `host.ts`,
  `tabRisuAccessHostFor(chatRef, signal?)` resolves request targets and `historyPage` reads message windows.
  `tabRisuAccessHost` serves the Playground without a request.

### Server job tools

- `server/src/mcp/jobTools.ts` `createJobTools`: a job's tool set and where each identifier runs; `createJobToolState`.
- `server/src/mcp/internal.ts` `createInternalMcps`: `internal:aiaccess`, `internal:risuai`, `internal:graphmem` over
  the job's data. Read `createInternalMcps` for detached-scope write refusals and nested AI access.
  `server/src/mcp/dice.ts` `callDiceTool`. `server/src/mcp/registry.ts` `McpRegistry`: the process's remote clients.
- The services those tools run on (the `createJobTools` call, the job chat's `getChatVar`/`setChatVar`, a request's tool
  calls) are built in `server/src/lua/bindings.ts` ([scripts and triggers](scripts-triggers.md)).

## Flows

### Tool dispatch

- `createJobTools` routes remote servers and `internal:dice` to the server. The server runs `internal:aiaccess`,
  `internal:risuai` and `internal:graphmem` over job data through `shared/mcp/`. For `internal:fs`,
  `internal:googlesearch` and `plugin:` clients registered at job creation it calls the owner's tab through `mcpList`
  and `mcpTool` in `src/ts/network/jobChannel.ts`.
- See `createJobTools` for skipped servers. A failed listing after a remote handshake or a failed tab listing fails the
  request without retrying. A reply job other than `preview` lists first in prompt assembly (`toolSchemaTokens` in
  `server/src/prompt/runner.ts`). `server/src/lua/bindings.ts` reuses that set, skips listing on `toolSet: null`
  (detached-scope memory) and otherwise lists before the retry loop.
- Standalone `/api/llm/request` loops run on the server and dispatch MCP calls in the tab. Unless given `tools`,
  `requestPinnedChatData` in `src/ts/process/request/request.ts` lists for the request, plugin or displayed chat. For a
  chatless request with discovered tools, it captures the selection at discovery as `toolChatRef`.
- `requestServer` in `src/ts/process/request/transport.ts` pins the target and passes it to `callTool` on `mcpTool`.
  With no request or display target, an explicit `null` tool target stays chatless. Only an omitted `toolChatRef` falls
  back to the selection at transport entry. See
  [provider responses and tools](llm-requests.md#provider-responses-and-tools).
- For tab and job calls, `shared/llm/validate.ts` `readToolContent` accepts `resource_link` blocks, skips unfamiliar
  block types, and rejects the answer if a known block is malformed. Each provider still chooses the blocks it uses.

### Remembered calls

- A remembered call (`rememberToolUsage`) is stored in the tab by `encodeToolCall` from the request's `toolRecord`
  event. After saves flush, the server resolves prompt markers with one `chatMeta` read for that chat
  (`readStoredToolRecords`). Earlier tabs can supply their own records. The
  [OOC answer route](ooc-session.md#answer-route-flow) supplies its own snapshot.
- A job stores remembered calls on the server through `runInJob` in `server/src/llm/requests.ts`. Both paths resolve
  markers from the chat's own record. See `encodeToolCall` and `decodeToolCall` in `mcp.ts`. Chatless requests remember
  nothing.

### Callbacks in the tab

- A server job's `mcpList` and `mcpTool` callbacks take their clients directly from `readyTabClient` or the current
  `registeredCustomPluginMCPs` registration. `readyTabClient` shares `internal:fs` and `internal:googlesearch` instances
  with the tab registry. The registry publishes each client only after its handshake succeeds, so a cancelled picker or
  prompt can be retried. See `runHook` in `src/ts/network/jobChannel.ts` and the plugin's
  [hook context](plugin-sandbox.md#hook-entry-points).
- See [generation channels](server-generation.md#generation-channels) and
  [job owner presence](plugin-sandbox.md#job-owner-presence) for which tab can answer a tool callback and its deadline.

## State

- The tab's registries `MCPs` and `callOnlyMCPs`, built by `initializeMCPs`; `syncMCPs` resolves each `plugin:` client
  from the current registration on every call.
- Tab callers lease clients through connection and use. `syncMCPs` shares a connecting remote by identifier. A failed
  connection is retried on the next request. Listings and calls lease all ready remotes they need before waiting for the
  first module, keeping dispatch in module order. Pruned remotes can be used again while leased. `releaseLeases` retires
  clients still pruned when the last lease ends.
- Remembered tool calls live in `chat.toolCalls` of the request's chat. The tab writes with `mergeChatMeta`.
- `createJobTools` keeps the discovered descriptors and routes in `JobToolState`, keyed by the ordered module MCP
  identifiers. The first request starts the build under the job signal; its own cancellation only stops its wait. See
  `list` for failed-build recovery and `createMcpRegistry` for the separate process cache of remote sessions.
  Overlapping jobs share a pending handshake. A failure skips the server for that tool set so the next job can retry.
- Retiring an initialized streamable HTTP client with a session id starts one best-effort DELETE with a five-second
  deadline. Both hosts retire immediately without waiting for it. Legacy SSE closes by ending its stream.
- A full OAuth login in the tab or a server job uses the code helper at `account.sionyw.com`. The
  [RisuRealm terms notice](backup-sync-hub.md#risurealm-terms) applies to Realm browsing and downloads only. Both
  clients send an empty `client_secret` form value when registration or the refresh record omits it.
- Remote servers' refresh tokens are the `authRefreshes` collection, which the tab and a server job both write (a kept
  [limitation](#limitations)).
- The Google search key is the write-only `googleSearchCredentials.apiKey` leaf of the `secrets` record; the engine id
  stays readable beside it. `GoogleSearchClient` tests the key with `auxSecretSet`, queues a first-use key with
  `setSecret`, and searches through `auxFetch("google-search")`, where the server adds the key
  ([auxiliary credentials](network-jobs.md#auxiliary-credentials)).
- See `server/src/mcp/client.ts` `McpIo.writeRotatedRefresh` for the rotated grant that can outlive a job caller. The
  tab's `oauthLogin` instead fences both tokens on cancellation or retirement.

## Coupling

- MCP consumers in the tab: `request.ts` and `transport.ts`, `jobChannel.ts`, `PlaygroundMCP.svelte`,
  `ModuleSettings.svelte` (`importMCPModule`), and `IrisModal.svelte`/`iris.ts` (`RisuAccessClient`). On the server, the
  provider adapters reach job tools through the tool loop in `server/src/llm/requests.ts`.
- Changes to plugin MCP registration or callbacks reach the plugin host's
  [load and reset](plugin-sandbox.md#load-and-reset) and [hook entry points](plugin-sandbox.md#hook-entry-points).
- MCP discovery reads the enabled modules' `mcp.url` through `getModuleMcps` in the tab and `jobModules` on the server.
  Follow [the module import rule](characters-modules.md#card-formats) when changing import or discovery.

## Invariants

### Discovery, routing and cancellation

- Discover exact identifiers once in first-seen order, including failed handshakes. `dedupeToolDescriptors` keeps the
  first declaration with a given name, description and simplified schema, ignoring object key order. `mcp.ts` and
  `createJobTools` route a name to its first match and keep `internal:risuai` callable when absent from the list.
- `requestChatDataMain` separately [checks offered names](llm-requests.md#provider-responses-and-tools). Count all
  attempts, including malformed and unknown calls, toward 64 per job (`MAX_JOB_TOOL_CALLS`) or standalone server request
  (`MAX_STANDALONE_TOOL_CALLS`).
- Pass signals from `getTools`/`callTool` and job callbacks through readiness, listings and calls. Cancelling
  `readyTabClient` releases the caller's wait and lets discovery release its leases. Other callers can finish the import
  or first-use prompt. Remote MCP and Google Search forward signals to network work and throw on abort. `request.ts`
  maps aborted discovery to `Aborted`. `transport.ts` and `jobChannel.ts` report callback errors.
- Preserve the chat target through `callMCPTool` for graph memory, RisuAccess and nested LLM requests. AI access
  inherits the captured prompt and model preset ids for a matching chat. See `MCPClientLike` for null and omitted
  targets.
- `internal:aiaccess` permits one active `runLLM` per job or tab request. In the tab, children inherit the caller's
  signal and `McpRequestState`. Separate requests can run concurrently, even for the same chat.

### Remote sessions and listings

- Both clients try legacy SSE on a 404 or 405 from the streamable initialize POST and allow one OAuth login per
  handshake. Concurrent `checkHandshake` callers share the handshake. In the tab it stops when the last caller leaves. A
  cancelled server leader lets another job retry.
- Both clients drop excess pings above four outstanding replies per client without closing the session. Each admitted
  reply keeps its deadline and releases a slot on success or failure.
- Each `tools/list` page needs HTTP success, no RPC error and a `tools` array, even if empty. Reject the entire listing
  on any failed page, repeated cursor, or overflow beyond 32 pages, 512 entries or 1 MiB of JSON-encoded entries.
  `mcplib.ts` `listTools` measures raw entries. The server's `getToolList` counts normalized descriptors after dropping
  invalid entries. Retry from the first page.
- Both clients cache complete lists, including empty ones. A session reset or `notifications/tools/list_changed` clears
  the cache and prevents older listings from refilling it. Only the server shares pending listings until the last caller
  leaves (`getToolList` in `client.ts`).
- After app sign-in, each tab OAuth exchange has 30 s including the body. Discovery, registration, code helper, token
  exchange and refresh timeouts fail the handshake. The authorization page and code prompt have no such deadline. See
  `oauthLogin` and `destroy` in `mcplib.ts` for credential write checks.
- `mcplib.ts` disables request logging for OAuth refresh, dynamic registration, code helper, and token exchange calls.
  Both clients verify the helper payload's `state` matches the issued state UUID before exchanging the code. Handshake
  and SSE traces use [`debugLog`](diagnostics.md#browser), with `redactUrlCredentials` for the handshake URL and only
  the event name for legacy `endpoint`. SSE fallback and unsupported protocol warnings stay on `console.warn`.

### RisuAccess and graph memory

- `risu-list-characters` filters [archived groups](characters-modules.md#archived-groups) and characters in the Trash
  before paging. Character and chat tools refuse groups, do not find a character in the Trash, and take an exact id
  before a name. A name that several active characters share answers an error (`onlyCharacterNamed`).
- `risu-get-chat-history` asks `currentMessages` for an oldest-first page and returns it newest first (default 20,
  maximum 100). For another character, a job asks the owner's tab for `selectedChat` before reading rows through
  `readRecentMessages`. The tab reads held rows or detached windows at one revision. A changed revision or incomplete
  page can require a full load. A caller abort throws before the page status check. Otherwise `gone` and `cancelled`
  return no rows.
- `readRecentMessages` returns null for a trashed chat. The job's own chat then reads as empty, and a call for another
  character fails with "no selected chat".
- A pinned request or job reads its character under the [effective card](server-generation.md#effective-character) after
  id or name lookup. The server checks the chat summary. `RisuAccessClient.callToolForChat` loads the snapshot before
  `tabRisuAccessHostFor` reads `resolvedEffectiveCharacterNow` synchronously. A missing or unloaded snapshot in the tab
  answers no character. Catalog listings and the Playground use stored records.
- After consent, resolve by id and write synchronously. `updateCharacter` rechecks the chat pin and refuses the owner's
  card fields while pinned. Aborting a tab request closes its confirmation and stops pending character or module writes.
- The tab shares mutation modules with [plugin writes](plugin-data-access.md#invariants). Jobs use shared validation and
  a revision-checked resource batch in `createInternalMcps`. Both return `Error:` for a refused value without writing.
  `ModuleHandler` (`shared/mcp/risuaccess/modules.ts`) shows `lowLevelAccess` in `risu-get-module-info`, excludes it
  from the `risu-set-module-info` schema and rejects an own `lowLevelAccess` property before `writeConfirmed`.
- Nothing before a handler checks a call's arguments. The lorebook, regex and Lua setters check theirs against the
  tool's own schema before they ask (`argumentError` in `shared/mcp/risuaccess/host.ts`). The info setters check each
  field before they ask too, for characters strings, and an array of strings for `alternateGreetings`. One wrong type
  refuses the whole call with `Error:`. `undefined` passes in `risu-set-character-info` because the shared writers
  remove a field patched with it.
- A write over a field that was edited after the chat's model last read or wrote it answers an error that tells the
  model to read it again. `ReadMemory` in `shared/mcp/risuaccess/reads.ts` keeps hashes of those fields per chat, for as
  long as the tab or the server process runs. The set tools and the lorebook and regex delete tools compare before they
  ask and again after consent. A field without an earlier read is written as it is. Read tools call `remember` for what
  they show, and a write does for what it set.
- A lorebook or regex set call by a name the model knew and no entry has any more is refused once
  (`ReadMemory.missing`), since it would add a second entry. The entry was renamed or deleted, or has no name and goes
  by its text (`lorebookName`, `scriptName`). A name the model never read, or whose entry it deleted itself, adds one.
- GraphMem keys by exact name. `writeMemory` replaces summary and connections (empty if omitted). Reads use the last
  duplicate in the first occurrence's position without changing storage. The next write saves one entry per name.
  `readMemory` returns up to 20 ranked entries per term across connection depths. A limited result sets
  `truncated: true` and includes any exact name match within those 20.

### Filesystem tools

- `fs_read_file` reads up to 100,000 bytes of text, including SVG, and reports truncation in bytes. Images and PDF pages
  return raw base64 with the output MIME type. PDF conversion releases its loading task on success or failure. JPEG,
  PNG, GIF and WebP pass through by signature. Other rasters use [browser conversion](media-aux.md#media). A conversion
  failure or a raster over 5 MiB before or after conversion returns a text error.
- `fs_search_files` and `fs_find_duplicates` return paths relative to the picked directory even for a subdirectory
  search. Hashing reopens those paths. Search tests the glob before scanning 64 KiB slices. Case-insensitive Greek sigma
  queries use whole-file lowercase for contextual final sigma.
- `FileSystemClient` asks once for `fs_delete_file` or `fs_move_file` and before overwriting a target in `fs_write_file`
  or `fs_copy_file`. Use `alertConfirm` with `language.mcpAccessPrompt` (constructor option `confirm`). Declining
  returns `"Access denied by user."` without changes. Recheck `directoryHandle` after confirmation.
- `moveFile` and `copyFile` refuse same-entry operations before and after `confirmAccess`. `isSameFileEntry` checks
  normalized paths, handle `isSameEntry` and canonical on-disk segments. Both operations pass the source File directly
  to the destination writer.

## Recipes

- Add an internal MCP server: subclass `MCPClientLike` (`getToolList`, `callTool`), register it in `mcp.ts:syncMCPs`,
  and optionally expose it in `importMCPModule`. Also route server jobs in `server/src/mcp/internal.ts`/`jobTools.ts`,
  or use `TAB_MCP_IDENTIFIERS` (`shared/jobs.ts`), `readyTabClient`, and `jobChannel.ts` for a tab client. Chat clients
  implement `callToolForChat(chatRef, name, args, scope?, signal?, state?)` by stable id; their chat stays pinned and
  loaded during the request, and `callTool` remains the no-request path.
- Change graph-memory reads or writes in `shared/mcp/graphmem.ts` (`callGraphMemTool`). The tab and job hosts supply the
  chat's `graphmem_graph` variable and the embedding search. Check both with `graphmemHost.test.ts` and
  `mcpInternal.test.ts`.
- Change the tool loop: `mcp.ts` `getTools`/`callTool` plus every server adapter (`server/src/llm/openAI/requests.ts`,
  `openAI/responses.ts`, `google.ts`, `anthropic.ts`) and the callback leg (`server/src/llm/requests.ts`,
  `src/ts/process/request/transport.ts`). Keep the prompt-cache markers of a tool loop
  ([LLM requests invariants](llm-requests.md#invariants)).

## Tests

- For tab dispatch, discovery and cancellation run
  `pnpm --silent test:agent src/ts/process/mcp src/ts/process/request/tests/transport.test.ts src/ts/network/jobChannel.callbacks.test.ts`.
  For server and shared handlers run `pnpm --silent test:agent server/src/tests/mcp*.test.ts shared/mcp`. See
  [LLM requests](llm-requests.md#tests) for provider loops.
- `src/ts/storage/tests/{chatWindowClient,characterVersions}.test.ts` cover paged RisuAccess reads and pin checks.
  `e2e/lazyChats.spec.ts` calls the host directly without a page size. No MCP tests are tagged `slow`.
- `src/ts/process/mcp/tests/mcpTransport.ts` gives `mcplib.test.ts` and `mcplibStreams.test.ts` separate fake
  `fetchNative` request logs. Use `streamOf` to supply SSE chunks and observe cancellation.
- `mcpLeases.test.ts` gates calls to a fake `MCPClient`. `toolCallStore.test.ts` checks remembered markers against chat
  metadata.
- `src/ts/process/mcp/risuaccess/tests/writerHarness.ts` controls confirmation dialogs for `characters.test.ts` and
  `moduleWriters.test.ts`. Its `unchangedEach` helper flushes the real save adapter after each refused action and checks
  the tab state, server records and batch count for changes.
- `server/src/tests/mcp.test.ts` covers client transports and OAuth with injected `fetch`. `mcp.jobTools.test.ts` covers
  the registry, job tool set, and owner callbacks. `mcpInternal.test.ts` covers internal tools over a real store.
  `mcpSse.test.ts` covers the shared framing in `shared/mcp/sse.ts` alone.
- `server/src/tests/mcpTestHarness.ts`: the scripted remote server of `mcp.test.ts` and `mcp.jobTools.test.ts`. Look up
  `recorder` (a recording `fetch`), `streamable`, `legacy`, and `ioOf` (a stub `McpIo`).
- `util/playwright/checkMcpFixes.mjs`: a manual browser check with a local MCP server that can refuse a token and rotate
  the refresh grant.
- `googlesearchclient.test.ts` mocks `auxFetch` and `auxSecretSet` for the keyed search and the first-use key prompt.
- `filesystemclient.test.ts` uses a mock `FileSystemDirectoryHandle` and mocked PDF and raster conversion for
  [filesystem tool](#filesystem-tools) checks, including confirmations, same-entry refusals and subdirectory searches.
- `shared/mcp/risuaccess/index.test.ts` uses a local host to test read defaults, history limits, duplicate names,
  including a duplicate added during confirmation, and edits made between a model's read and its write.
- `risuaccess/tests/{modules,moduleWriters}.test.ts` cover `lowLevelAccess` read-only enforcement. Not tested: real OS
  directory pickers and user-granted folders, PDF rendering, and cancellation while the job channel's dynamic MCP
  registry import is pending.

## Known Hazards

### Limitations

- A server job's remote MCP requests leave from the server host, so a browser-only URL or session is unavailable and the
  module URL reaches addresses visible to that host, including loopback and private networks. See
  [STRUCTURE platform/network invariant](../../STRUCTURE.md#platform-and-network). Decision: STRUCTURE P2.
- `internal:fs` for a server job asks for the directory inside a callback, after the send's click: the browser may
  refuse the picker without a user gesture. Decision: owner-tab work in
  [`jobTools.ts`](../../server/src/mcp/jobTools.ts).
- A remote server's OAuth page opens through an `openURL` notice, which a popup blocker may stop. Decision: owner-tab
  work in [`jobTools.ts`](../../server/src/mcp/jobTools.ts).
- A rotated refresh token is a whole-collection `authRefreshes` edit from the tab (and the server job's write to the
  same collection is not hydrated into the tab): another writer of the collection can make the tab's write conflict and
  be discarded, and the next refresh then sends a token the server may have spent. See `runOAuthLogin` for when the tab
  falls back. Decision: owner, 2026-11-10 (known-issues review): the failed refresh falls back to a full login.

### Gotchas

- A streamable HTTP session or token refusal can fail the current call and leave the next one to handshake. See the
  reset and retry contract in `server/src/mcp/client.ts`.
- Legacy SSE: a POST answered above 299 settles its pending answer with that status as the RPC error code.
- A server MCP OAuth code question is tied to the MCP client's closing signal, while the caller's abort only rejects
  that caller. It can stay open until the client closes, the job channel ends, or it times out; a queued question has no
  timeout until dispatch.
