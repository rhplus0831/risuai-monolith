# MCP: Client Registry, Remote and Internal Clients, RisuAccess, Tool Dispatch

## Scope

- Owns the tab's MCP client registry and tool dispatch, the remote JSON-RPC client with its OAuth and sessions, the
  internal clients (`internal:fs`, `internal:googlesearch`, `internal:dice`, `internal:graphmem`, `internal:aiaccess`,
  `internal:risuai`), the RisuAccess tools over the tab's host, a plugin's MCP client, remembered tool calls, and how a
  server job's and a tab request's tool calls reach them.
- Paths: `src/ts/process/mcp/*` (including `risuaccess/`), `shared/mcp/*`, `server/src/mcp/*`,
  `src/ts/process/dynamicutils/pdf.ts` (PDF rendering used by the filesystem MCP tool), and
  `src/lib/Playground/PlaygroundMCP.svelte`.
- Related guides:
  - The plugin sandbox, the host API, hook contexts, and the plugin reload → [plugins](plugin-sandbox.md).
  - The provider request loop that calls tools, and the adapters' tool formats → [LLM requests](llm-requests.md).
  - A server job's channel, its callbacks, and owner presence →
    [server generation](server-generation.md#generation-channels).

## Files

### MCP registry

- `src/ts/process/mcp/mcp.ts`: the tab's client registry and tool dispatch, and the remembered calls. Look up
  `initializeMCPs` (identifier rules), `getTools`/`callTool` (over `getMCPTools`/`callMCPTool`), `readyTabClient`,
  `importMCPModule`, `encodeToolCall`/`decodeToolCall`, `MCPs`, `callOnlyMCPs`.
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
- `src/ts/process/mcp/risuaccess/`: the tab's side. `tabRisuAccessHostFor(chatRef, signal?)` (which character and
  history a request's call names), `tabRisuAccessHost` (no request: the Playground), `RisuAccessClient`.

### Server job tools

- `server/src/mcp/jobTools.ts` `createJobTools`: a job's tool set and where each identifier runs; `createJobToolState`.
- `server/src/mcp/internal.ts` `createInternalMcps`: `internal:aiaccess`, `internal:risuai`, `internal:graphmem` over
  the job's data. Read `createInternalMcps` for detached-scope write refusals and nested AI access.
  `server/src/mcp/dice.ts` `callDiceTool`. `server/src/mcp/registry.ts` `McpRegistry`: the process's remote clients.
- The services those tools run on (the `createJobTools` call, the job chat's `getChatVar`/`setChatVar`, a request's tool
  calls) are built in `server/src/lua/bindings.ts` ([scripts and triggers](scripts-triggers.md)).

## Flows

### Tool dispatch

A server job does not use the tab's registry (`createJobTools` has the rules; channel in
[server generation](server-generation.md#generation-channels)):

- Remote servers and `internal:dice` run on the server.
- `internal:fs`, `internal:googlesearch`, and a `plugin:` MCP registered when the job was created run in the job's tab
  through the `mcpList` and `mcpTool` callbacks (`src/ts/network/jobChannel.ts`).
- `internal:aiaccess`, `internal:risuai`, and `internal:graphmem` run on the server over the job's data (`shared/mcp/`).
- See `createJobTools` for which servers are skipped. A failed listing after a remote handshake or a failed tab listing
  fails the request without retrying. A reply job other than `preview` lists first in prompt assembly
  (`toolSchemaTokens` in `server/src/prompt/runner.ts`), and `server/src/lua/bindings.ts` reuses that set. A
  detached-scope memory request passes `toolSet: null` and lists nothing; other requests list in the bindings.

Standalone tab requests sent to `/api/llm/request` run their tool loops on the server:

- `requestPinnedChatData` in `src/ts/process/request/request.ts` lists tools for the explicit chat or plugin context's
  chat, defaulting to the selection at discovery. For `mcpTool` callbacks, `requestServer` captures the request chat or
  the selection at transport entry and passes that target to `callTool` even if the selection changes before the reply.
- A remembered call (`rememberToolUsage`) is stored in the tab by `encodeToolCall` from the request's `toolRecord`
  event. After saves flush, the server resolves prompt markers with one `chatMeta` read for that chat
  (`readStoredToolRecords`). Earlier tabs can supply their own records.
- A job stores remembered calls on the server through `runInJob` in `server/src/llm/requests.ts`. Both paths resolve
  markers from the chat's own record. See `encodeToolCall` and `decodeToolCall` in `mcp.ts`. Chatless requests remember
  nothing.
- For tab and job calls, `shared/llm/validate.ts` `readToolContent` accepts `resource_link` blocks, skips unfamiliar
  block types, and rejects the answer if a known block is malformed. Each provider still chooses the blocks it uses.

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

- Keep the request's [offered-tool check](llm-requests.md#provider-responses-and-tools) separate from registry lookup.
  See `mcp.ts` and `createJobTools` for call-only `internal:risuai` and the first-match routing rule.
- Both hosts consider each exact MCP identifier once per discovery in first-seen order, even when several enabled
  modules name a server whose handshake fails.
- A job's tool set and a tab request's tools offer identical descriptors once (`dedupeToolDescriptors`,
  [LLM requests](llm-requests.md#server-request-layer)). A same-name descriptor that differs stays offered; its calls
  still route to the first match.
- Both remote clients allow at most four outstanding ping replies per client, dropping excess pings without closing the
  session; success or failure releases a slot, and each admitted reply keeps its deadline.
- Both remote clients try legacy SSE on a 404 or 405 from the streamable initialize POST and attempt at most one OAuth
  login per handshake. Concurrent callers of a remote client's `checkHandshake` share the handshake. In the tab,
  cancellation stops it only when the last caller leaves. On the server, a cancelled leader lets another job retry.
- Every `tools/list` page must have a successful HTTP status, no RPC error, and a `tools` array, which may be empty. A
  failed page or a discovery limit below rejects the listing without caching a partial list; recovery fetches every page
  again.
- Both remote clients cache empty tool lists. A session reset or `notifications/tools/list_changed` clears the cache.
  Earlier listings cannot refill it. The server shares pending listings until the last caller leaves (`getToolList` in
  `client.ts`).
- Keep the discovery limits aligned across clients: 32 pages, 512 entries, 1 MiB of JSON-encoded entries, and no
  repeated cursor. `mcplib.ts` `listTools` measures raw tool entries. The server's `getToolList` measures normalized
  tool descriptors after dropping invalid entries.
- Tab RisuAccess writes use the mutation modules shared with [plugin writes](plugin-data-access.md#invariants). Job
  writes use the shared validation and a revision-checked resource batch in `createInternalMcps`. Both hosts return
  `Error:` for a refused value and leave the record untouched.
- On both hosts, `risu-list-characters` filters [archived groups](characters-modules.md#archived-groups) before
  pagination. Character and chat tools take the first stored match by id or name, even when an earlier name matches a
  later id, and refuse groups. `risu-get-chat-history` requests an oldest-first page from `currentMessages` and returns
  it newest first. The server reads the page from message rows and checks the pin through the chat summary. The tab uses
  held rows or detached windows at a single revision. Unavailable pages or changed revisions use a full load.
- While the job's chat is pinned to a character version snapshot, `internal:risuai` answers a lookup that resolves (by
  id or name) to the job's character with its [effective character](server-generation.md#effective-character). The
  catalog listing stays the stored records. `updateCharacter` refuses card fields of that character, reading the stored
  chat's pin right before the write.
- The tab host does the same for a request's chat: `RisuAccessClient.callToolForChat` loads the pinned snapshot before
  the synchronous host is built, `tabRisuAccessHostFor` reads the request chat's character through
  `resolvedEffectiveCharacterNow` (a gone or unloaded snapshot answers no character, never the stored card), and its
  `updateCharacter` refuses card fields with the server's message while the chat's pin is set at the write. The
  Playground host (no request) reads the stored records.
- Preserve the chat target through `callMCPTool` for graph memory, the implicit character's history, and nested LLM
  requests. AI access gets the captured prompt and model preset ids when the context names that same chat. For `null`
  and omitted targets see `MCPClientLike` and the entrypoint comments in `mcp.ts`.
- Each tab OAuth exchange (discovery, registration, code helper, token exchange, refresh) gets 30 s after app sign-in,
  including its response body. The authorization page and code prompt are outside that clock. A deadline fails the
  handshake. Follow `oauthLogin` and `destroy` in `mcplib.ts` for the attempt fence around credential writes.
- `mcplib.ts` disables the tab request log for the OAuth code helper. The handshake's trace lines and the SSE event
  lines print only through `debugLog` ([diagnostics](diagnostics.md#browser)); the SSE fallback and unsupported-protocol
  warnings stay on `console.warn`. The handshake trace masks URL credentials with `redactUrlCredentials`, and legacy SSE
  logs the `endpoint` event name alone.
- Pass caller signals from `getTools`/`callTool` and from job callbacks to tab-client readiness, listings and calls.
  Aborting `readyTabClient` ends that caller's wait for the shared import or first-use prompt and lets discovery release
  its leases. Other callers can finish the same handshake. Remote MCP and Google Search forward signals to network work
  and throw on abort. `request.ts` converts aborted discovery to an `Aborted` failure. `transport.ts` and
  `jobChannel.ts` report callback errors to the server.
- `fs_read_file` returns PDF pages and images as raw base64 with the output MIME type. JPEG, PNG, GIF and WebP pass
  through by signature. PDF conversion releases its loading task on success or failure. SVG uses the text reader. Other
  raster formats use [browser conversion](media-aux.md#media). A failed conversion or a raster file over 5 MiB before or
  after conversion returns a text error.
- `fs_search_files` and `fs_find_duplicates` report paths relative to the picked directory even when the search starts
  in a subdirectory. Content hashing reopens those same paths. Search tests the glob before scanning content in 64 KiB
  slices. Case-insensitive queries containing Greek sigma use whole-file lowercase for contextual final sigma. Copy and
  move pass the source File directly to the destination writer.
- In a tab, `internal:aiaccess` passes the caller's signal to `runLLM`. Child requests share `McpRequestState` with
  their parent. They refuse a second `runLLM` while the first is active. Separate requests can run concurrently.
  Aborting a tab request closes its RisuAccess confirmation and stops any pending character or module write.
- GraphMem keys entries by exact name. `writeMemory` replaces the summary and connections (empty if omitted). Both hosts
  read the last entry for a repeated name in older graphs, in the first occurrence's position. Reads leave storage
  alone. The next write saves one entry per name. `readMemory` returns up to 20 ranked entries per term across all
  connection depths. A limited result sets `truncated: true` and includes any exact name match within those 20.
- `FileSystemClient` (`internal:fs`) gates destructive operations behind app confirmation (`alertConfirm` via
  `language.mcpAccessPrompt`, injectable via constructor `confirm`): `fs_delete_file`, `fs_move_file` (one confirmation
  at entry via unconfirmed internal copy/delete), and overwriting existing targets in `fs_write_file`/`fs_copy_file`.
  Declining returns `"Access denied by user."` untouched; `directoryHandle` is re-checked after `await`.
- `FileSystemClient.moveFile` and `copyFile` refuse same-entry operations non-destructively via three-tier
  `isSameFileEntry` (normalized path segments, handle `isSameEntry`, and canonical on-disk segment resolution) both
  before confirmation and after `confirmAccess`.
- `ModuleHandler` (`shared/mcp/risuaccess/modules.ts`) keeps `lowLevelAccess` readable via `risu-get-module-info`, omits
  it from `risu-set-module-info`'s schema, and rejects payloads with an own `lowLevelAccess` property before
  `writeConfirmed`.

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

- Focused:
  `pnpm --silent test:agent src/ts/process/mcp src/ts/process/request/tests/transport.test.ts src/ts/network/jobChannel.test.ts`
  for the tab; `pnpm --silent test:agent server/src/tests/mcp*.test.ts` for the server. Provider adapter tool loops:
  [LLM requests](llm-requests.md).
- `slow`: none. `e2e`: `e2e/lazyChats.spec.ts` (RisuAccess history).
- `mcplib.test.ts`: a fake `fetchNative`. `mcpLeases.test.ts`: a fake `MCPClient` with gated calls.
- `server/src/tests/mcp.test.ts` covers client transports and OAuth with injected `fetch`. `mcp.jobTools.test.ts` covers
  the registry, job tool set, and owner callbacks. `mcpInternal.test.ts` covers internal tools over a real store.
  `mcpSse.test.ts` covers the shared framing in `shared/mcp/sse.ts` alone.
- `server/src/tests/mcpTestHarness.ts`: the scripted remote server of `mcp.test.ts` and `mcp.jobTools.test.ts`. Look up
  `recorder` (a recording `fetch`), `streamable`, `legacy`, and `ioOf` (a stub `McpIo`).
- `util/playwright/checkMcpFixes.mjs`: a manual browser check with a local MCP server that can refuse a token and rotate
  the refresh grant.
- `googlesearchclient.test.ts` mocks `auxFetch` and `auxSecretSet` for the keyed search and the first-use key prompt.
- `filesystemclient.test.ts` covers tool advertisement, no-directory errors, destructive-operation confirmation
  (`fs_delete_file`, `fs_move_file`, and overwriting `fs_write_file`/`fs_copy_file`), and same-entry
  `fs_move_file`/`fs_copy_file` refusals over a mock `FileSystemDirectoryHandle`. Subdirectory tests cover duplicate
  names and contents, files with the same name at the root, and reading a search result. Image tests cover raw base64, a
  1 MiB read, the 5 MiB limit, SVG text, file signatures and mocked PDF and raster conversion.
- `shared/mcp/risuaccess/index.test.ts` uses a local host to test read defaults, history limits and duplicate names,
  including a duplicate added during confirmation.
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
