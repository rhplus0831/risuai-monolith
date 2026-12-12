# LLM Requests, Model Catalogue

## Scope

- Resolve a catalogue or discovery model, a preset slot, or a named profile. See
  [catalogue and model resolution](#catalogue-and-model-resolution) and [model preset slots](#model-preset-slots). The
  model selectors are in [settings pages](#settings-pages).
- The credential a model sends, named API keys, write-only credential leaves, the auxiliary `/proxy2` operations, the
  API Keys tab and the secret projection of request output belong to [LLM credentials](llm-credentials.md).
- Change a provider request, wire format, streaming, retries, tool-call loop, or model parameter. For mode-specific
  prompt insertion follow [request interception](#request-interception), for the banned-script and minimum-length checks
  of an answer [response checks](#response-checks). For tab plugin callbacks see
  [hook entry points](plugin-sandbox.md#hook-entry-points).
- For token counts and playgrounds start at [tokenizers](tokenizers.md). Tab requests of format `WebLLM` use
  `requestWebLLM` and `src/ts/process/transformers.ts` `runTransformers`. Horde model discovery uses
  `src/ts/horde/getModels.ts`.
- Neighboring owners cover [prompt assembly](chat-pipeline.md), [MCP tool definitions](mcp.md),
  [network transport](network-jobs.md), [credential storage](persistence.md) and
  [credential writes](resource-sync.md#credential-writes).

## Files

Each module's rules are in its doc comments (module header, then the named exports); an entry names the path, its role,
and what to look up.

### Catalogue and model resolution

- `shared/llm.ts`: the persisted descriptor codes (`LLMFlags`, `LLMProvider`, `LLMFormat`, `LLMTokenizer`), `LLMModel`,
  and `LLMParameter`. `shared/llm/types.ts` re-exports the four code objects and `LLMModel` with `ProviderNames` and the
  parameter presets (`OpenAIParameters`, `ClaudeParameters`); static entries are in `shared/llm/providers/`.
- `shared/llm/models.ts`: the catalogue and resolver both runtimes share: `BASE_LLM_MODELS`, `resolveModelInfo`,
  `dynamicModelOf`, and `isUnresolvedModelId` (true when resolution reaches the final as-is OpenAI-compatible fallback;
  `ModelProfileEditor.svelte` then shows `modelProfiles.unresolvedModelNotice` beside the model field).
- `shared/llm/thinkingResolver.ts` resolves Claude thinking mode with `resolveClaudeThinkingType`. Server adapters use
  `resolveReasoningEffort` to apply the model's minimum without writing back to the saved preset.
- `shared/llm/interception.ts`: rule shape and admission (`RequestInterception`, `MAX_REQUEST_INTERCEPTIONS`,
  `normalizeRequestInterceptions`) and insertion (`interceptionMessages`, `applyRequestInterceptions`).
- `shared/llm/responseChecks.ts`: `responseRejection`, the per-kind `MIN_RESPONSE_LENGTH_FIELDS`, and the contracts for
  `normalizeBannedScripts`, `normalizeMinResponseLength` and `measureResponseLength`.
- `src/ts/model/modellist.ts`: the tab's registry and lookups: `LLMModels`, `registerModelDynamic` (with a `profileId`,
  as the profile editor's `ModelList.svelte` passes on open, it discovers that profile's provider with the profile's
  credential), `getModelInfo`, `getModelInfoForMode`, `getModelList`. The server's lookup is `server/src/llm/request.ts`
  `requestModelLookup`.
- `src/ts/model/openrouter.ts`, `src/ts/model/nanogpt.ts`, `src/ts/model/ollama.ts`: provider model discovery and
  account fetches for the profile editor; their credentials are in [LLM credentials](llm-credentials.md#credentials).

### Model preset slots

A slot here is a model preset's routing position (`mainSlot`, `subSlot`, `auxSlots`); a credential slot, under
[credentials](llm-credentials.md#credentials), is the kind of key a model accepts.

- `shared/llm/modelSlots.ts`: the slot routing both runtimes call: `resolveSlotProfile` (the answer kinds, the refusal
  reasons, the routing order) and `definitionNeedsProfile` (the definitions a bare slot cannot run). The tab calls it
  through `src/ts/storage/settingsViews.svelte.ts` `resolveModelSlot` ([persistence](persistence.md) owns that file).

### Tab request layer

- `src/ts/process/request/request.ts`: `requestChatData`, `requestChatDataMain`, `reformater`, and
  `requestDataArgument.requestIds`; their comments define the tab loop, chat pinning, and dispatch boundary.
- `src/ts/process/request/transport.ts` `requestServer`: the tab half of `POST /api/llm/request`; the server half is
  `server/src/routes/llm.ts`. A plugin callback's `channelCall` parentage: [plugins](plugin-sandbox.md).
  `requestServerOoc` posts an OOC answer to `POST /api/ooc/answer` and reads the same events
  ([answer route](ooc-session.md#answer-route-flow)). The SSE reader uses `SseFramer` and times out after 45 seconds
  without bytes, counting idle comments as activity. Admission errors (400, 409, 429, 503) and buffered failures after
  MCP dispatch return `noRetry` to prevent replay.
- `src/ts/process/request/shared.ts` applies Plugin sampling fields and WebLLM temperature with `applyParameters`.
  WebLLM also uses `applyAdditionalParameters` and `src/ts/process/stringlize.ts` `unstringlizeChat`.

### Server request layer

- `server/src/llm/request.ts`: `requestChatDataMain` (named key, `reformater`, dispatch by `LLMFormat`),
  `resolveRequestModel` (the request-local `db` every mode, an auxiliary one included, runs on),
  `resolveJobRequestModel`, and the per-format functions; the other adapters are `server/src/llm/anthropic.ts`,
  `server/src/llm/google.ts`, and `server/src/llm/openAI/` (helpers `server/src/llm/nai.ts`,
  `server/src/llm/openrouter.ts`). `server/src/llm/outer.ts` `requestChatDataOuter` is a job's outer loop.
- `server/src/llm/claudeObserver.ts` `createClaudeObserver`: the server-wide Claude cache warmer. It sends extra
  provider calls outside generation logs; its header owns the warm-call limits. A warm call ends at the last marked
  block when that shape can still end in a valid request (`truncateWarmPayload`). The same file holds the marker readers
  every Claude-shaped body uses: `cacheSlots` (prefix order), `getClaudeCacheControls`, `limitCacheControls`.
- `server/src/llm/transport.ts` `createTransport`: provider HTTP, body interception, and exchange capture. Buffered
  calls format the request once for the tab log and history together, skipping that work for summary-only jobs.
  `server/src/llm/providerFetch.ts` `providerFetch` is the default fetch and the local Ollama client's fetch. See
  `PROVIDER_RESPONSE_TIMEOUT_MS` for header and body idle deadlines on long generations.
- `server/src/llm/openAI/shared.ts`: `getOpenAIRequestKey` and `getLocalNetworkRequestOptions`.
- `server/src/llm/shared.ts` `applyParameters` handles provider parameters. `applyAdditionalParameters` mirrors the
  trusted custom-parameter syntax in `src/ts/process/request/shared.ts`.
- `server/src/llm/jsonSchema.ts` converts the interface subset described in `language.help.jsonSchema`. Every property
  is required. `convertInterfaceToSchema` rejects optional properties (`?`) and accepts raw JSON Schema for other
  shapes. `server/src/llm/messages.ts` supplies schema errors, `customModelUrlMissing`/`customModelUrlInvalid`, and
  Gemini body errors.
- `server/src/llm/sseLines.ts` `SseLines`, and the stream parsers in `server/src/llm/openAI/requests.ts`,
  `server/src/llm/google.ts`, and `server/src/llm/anthropic.ts` (comments on each parser), under the snapshot contract
  in `Flows`.
- `server/src/llm/settings.ts` `loadRequestDb`, `RequestTargetGoneError`, `tokenScopeFor`: the request database. Tab
  requests reuse admission's chat summary and binding lists. `readCharacterName` projects names and checks pins. Jobs
  and display transforms supply their own records to `buildRequestDb`. `loadAuxiliarySecrets` and `loadStoredSecrets`
  read redaction inputs that stay out of it ([redaction](llm-credentials.md#redaction)).
- `server/src/llm/toolSchemas.ts` `serializeToolSchemas`: a job send's MCP descriptors in its resolved adapter's tools
  form, counted for assembly's recheck. `jobTools` and tab request admission deduplicate identical descriptors once;
  estimation and adapters consume that list. Conflicting declarations remain, with first-match call routing.
- `server/src/llm/requests.ts` `createLlmRequests`: admission, `runInJob`, the `strongBan` cache, and the tab SSE
  lifecycle. See `IDLE_COMMENT_MS` for the keepalive shared with the tab's SSE reader. Request history and observer
  details are in [diagnostics](diagnostics.md) and [server](self-host-server.md).

### Settings pages

Each component's contract is the JSDoc block at the top of its `<script>`.

- `src/lib/Setting/Pages/Advanced/CustomModelsSettings.svelte`: the `db.customModels` definitions (`CustomModel`), which
  hold no key.
- `src/lib/Setting/Pages/ModelProfilesSettings.svelte` (`MODEL_PROFILES_SETTINGS_MENU`, Connections): profile selection
  and deletion. `src/lib/Setting/Pages/Model/ModelProfileEditor.svelte` edits the selected profile by id.
- `src/lib/Setting/Pages/ModelSettings.svelte` and `Model/ModelProfileEditor.svelte`: Response Streaming and Half
  Streaming controls for the shared provider settings.
- `src/lib/UI/ModelList.svelte`, `src/lib/UI/ModelGrid.svelte`, `src/lib/UI/OpenrouterProviderList.svelte`,
  `src/lib/UI/NanoGPTProviderPicker.svelte`: pickers that write only their bindable `value`; slot writes are
  `src/lib/Setting/Pages/Model/ProfileSlotSelect.svelte`'s (see `Coupling`).
- `src/lib/UI/NanoGPTDashboard.svelte`: the edited profile's account panel. See its header for the stale-answer guard.
  Active or grace subscriptions enable opting in. `ModelProfileEditor.svelte` fetches only the list selected by the
  endpoint toggle and allows opting out even after an inactive or failed account read.

## Flows

### Request routing

- A tab request enters `requestChatData` for retries and replacers, then `requestChatDataMain`. Plugin and WebLLM
  dispatch locally; other formats go through `requestServer`. A job enters `requestChatDataOuter` on the server,
  including its character's `request` trigger. Jobs run WebLLM through `ctx.localGeneration` and plugin providers
  through a callback to their owning tab. Both dispatchers use `applyReverseProxyOverride` in
  `shared/llm/reverseProxy.ts`.
- In client `requestChatDataMain`, an unloaded `pluginmodel:::` id fails closed locally (`noRetry: true`, or blocked
  when `blockPlugins` is set) rather than delegating to `requestServer`.
- An OOC answer on a server format with no registered plugin hooks goes through `requestServerOoc`, which skips the tab
  loop and uses the server outer loop's retries and buffered checks ([OOC](ooc-session.md#ooc-question)).
- A plugin's `runLLMModel` calls `requestChatDataMain` directly. It skips the outer retry and replacer loop, still
  checks the chat binding and requires `allowPlugins` for any descriptor resolving to the Plugin format.
- `requestChatData` first asks `auxRequestRefusal`: while a withheld plugin is marked as needed for auxiliary requests
  ([off on this device](plugin-sandbox.md#off-on-this-device)), every caller's request fails with `noRetry` before its
  chat is pinned and before tools or hooks run. `requestChatDataMain` does not ask.
- A chat request uses the chat's binding or its active job callback's captured IDs. See `chatRequestRefusal` in
  `src/ts/process/request/request.ts` for the binding recheck across hook awaits. A server binding mismatch makes
  `requestServer` refuse the attempt without retry and reload the chat for the next request.
- `requestServer` serializes the request once, then waits for pending saves with `waitForResourceFlush` before it
  rechecks chat ownership. The server reads remembered calls from that chat. Abort, a rejected flush, or the 30-second
  flush deadline prevents that attempt's POST. The shared save continues independently of the caller's wait.
- `requestServer` sends an empty string for an omitted MCP tool description, matching the job's tool descriptors.
- `ModelProfileEditor.svelte` shows a save timeout of `getOpenRouterModels` through `ModelGrid.loadError`. The comments
  on `getOpenRouterModels` and `getOpenRouterProviders` own the empty-list failures.
- OpenRouter Free Auto (`risu/free`) shares catalogue discovery within a server request registry by resolved key digest.
  `createOpenRouterModelCache` reuses a successful model id for one minute, up to 32 picks. Failed or empty discoveries
  retry on the next request. Cancelling the last caller aborts its pending lookup.
- Memory-host requests name a [stage connection](structured-memory/writer.md#a-writer-run), else the chat's captured
  `memoryProfileId`, else use the model preset's `memory` slot. `resolveScopeMemoryModel` in
  `server/src/jobs/jobScope.ts` serves fingerprints, task checks, and writer runs. The tab's HypaV3 `summarize` also
  passes the chat's named profile. Deleted named profiles refuse with `missingNamedProfile`, never fall back. Lua's
  `memory`-mode request in `server/src/lua/bindings.ts` keeps the slot. Tokenization follows the main model
  ([tokenizer invariants](tokenizers.md#invariants)).
- Input hooks use `runInputHook` and the [chat pipeline](chat-pipeline.md#input-hooks). The hook passes the chat's
  `chatRef` and owner, and server-dispatched attempts reach request history.
- The server dispatches through `resolveRequestModel` and `requestChatDataMain`. A named `profileId` takes precedence
  over `staticModel` and preset slots on both runtimes. The server applies the prompt-preset context override only in
  `model` mode with no `profileId` and with the main-slot profile resolved.
- The server dispatcher requests streaming when `forceStreaming` is set or when both `providers.useStreaming` and
  `useStreaming` are on. Adapters can still answer buffered. Half Streaming forces only the job's reply, with Response
  Streaming off. `previewPrompt` and OobaLegacy are excluded. See
  [streamed and buffered replies](server-generation.md#streamed-and-buffered-replies).
- Claude batches deliver a stream with a single answer. `requestChatDataMain` sets `acceptsStream` from the caller's
  `useStreaming` or `forceStreaming` before applying the Response Streaming preference. Buffered callers bypass
  batching.

### Request interception

- The runtime dispatching a format calls `applyRequestInterceptions` once on a fresh clone per attempt, after any
  before-request replacers and job request trigger, before `reformater`. The shared insertion helpers define filtering,
  list order, and assistant prefill placement. Rule text is literal. For later body rewrites see
  [plugin hooks](plugin-sandbox.md#hook-entry-points).
- Chat-reply assembly uses `interceptionMessages` to estimate tokens for its final recheck, including preview. This
  estimate is `interceptions` in the context report, omitted when zero. The server dispatcher reports a positive count
  of inserted messages through `describe`. [Request history](diagnostics.md) list and detail JSON carry
  `interceptions: null` when there is no count. Tab-local Plugin/WebLLM calls have no server row.

### Response checks

- Both outer loops call `responseRejection` on buffered successes after escaping and the after-request replacers. See
  `requestChatDataOuter` and `requestChatData` for their retry budget, the server's preview exclusion and how `escape`
  can turn a provider stream into a buffered answer. A rejection changes the response to a failure with the same
  attempt's metadata. A job's terminal request error can then name the last attempt's history row.
- When a reply stream ends, `runSpeaker` (`server/src/prompt/runner.ts`, header step 4) checks the first choice in the
  last snapshot containing text, before `removeIncompleteResponse` and without a continue's prefix. A rejected full
  stream (its text was shown) fails like a read failure: its text is stored, an in-place reroll gets its previous
  candidate back, and the job ends with a request-stage error carrying the rejection and the request's id, without a
  retry or `risuerror` text.
- A rejected Half Streaming stream (nothing was shown) is dropped unwritten and requested again, at most `requestRetrys`
  times; each request runs a new outer loop with its own budget. The re-sent call's `resent` mark makes the outer loop
  report a retry at its first dispatch, and the job emits `outputReset`. A continue or reroll keeps its row and
  output-script index. When the rejections run out, the last text is stored if a row exists or there is text to append,
  and the job fails as for a full stream. Row handling:
  [server generation](server-generation.md#streamed-and-buffered-replies).

### Provider responses and tools

- Server parsers produce cumulative `StreamResponseChunk` snapshots; `POST /api/llm/request` sends them as
  `set`/`append`/`remove` patches (legacy Ooba strings as `chunkText`), and `requestServer` rebuilds the snapshots. Job
  requests read the snapshots directly. Adapter comments own parser details.
- OpenAI Chat and Responses combine events per read. Chat tool follow-ups keep reasoning out of assistant text and
  replay it in `reasoning_content` when DeepSeek flags require it. Once the stream parser separates reasoning, quoted
  `<Thoughts>` tags in the answer remain part of the assistant text.
- `extractJSON` in `server/src/llm/jsonSchema.ts` takes reply text, evaluates the CBS path once per parsed answer and
  follows dotted keys and array indices. It returns text, encoding selected objects and arrays as JSON. Claude applies
  Extract JSON to buffered and batch answers. Its HTTP stream keeps the raw text.
- A tab request's tool calls go through the `mcpTool` callback (`mcp.ts` `callTool`), a job's through its job tool
  service; the adapter appends the results and sends the follow-up request. The callback runs against the chat that
  supplied the tool list. That chat stays pinned during callbacks. A
  [translated HTML export](translation.md#rendered-translation) captures its own tab target in `ChatlessRequestIds` for
  tools and CBS. Other chatless requests use the chat selected during tool discovery (`toolChatRef`).
- `server/src/llm/toolHistory.ts` adapts remembered arguments on replay. OpenAI Chat and Responses use JSON strings,
  Gemini and Claude use objects. Empty arguments mean `{}`. Invalid inputs omit the call and its result.
- OpenAI Chat and Responses decode tool markers only in assistant messages. Both omit audio, video and signature inlays
  while retaining text and images. Responses also accepts PDF data URLs. If that would leave the latest user turn empty,
  `unsupportedMediaFailure` refuses an audio or video send before contacting the provider.
- The tab passes the request signal and local `McpRequestState` through MCP callbacks. When the server ends the event
  stream, the tab aborts pending tool work, including any child request still running after a callback timeout.
- `requestChatDataMain` dispatches only a tool name the request offered and answers any other as an unknown tool. An
  explicit `tools: []` also leaves out the configured Responses web search; an omitted or automatically listed empty set
  keeps it (`allowConfiguredTools`). Suggestions, translations outside HTML export, HypaV3 modal summaries, image
  prompts and playground requests skip MCP discovery with an empty list and keep configured tools explicitly.
- The server's `requestChatDataMain` sets `saveSignatures` only in `model` mode when the provider setting is on. The
  Gemini adapter stores signatures in inlays and marks them in reply text. The marker renders as nothing
  ([rendering](cbs-rendering/display.md#inlays)). Assembly passes the raw JSON inlay back as a `signature` multimodal.
  `requestGoogleCloudVertex` replays it only for a matching model with the provider setting on. See `wrapToolStream` for
  tool follow-up handling.

## State

- `db` fields:
  - Model choice: the model preset's `mainSlot`, `subSlot`, `auxSlots` (`{ profileId }`, or `{ modelId }` in an
    auxiliary slot) and `seperateModelsForAxModels`; each profile's `modelId`. The root names `aiModel`, `subModel`, and
    `seperateModels` are derived model ids, never stored.
  - Profiles (`modelProfiles`): the model id, `credentialId?`, and the connection, routing, compatibility, and capacity
    fields, including the NanoGPT and Ollama model fields, `customTokenizer`, `localNetworkMode`, and
    `localNetworkTimeoutSec`; at root, the main profile's values.
  - Custom model definitions live in `customModels`. Additional parameters live in `providers.additionalParams` or the
    custom model's `params`. See `getAdditionalParameters` for which source an adapter reads.
  - With `dynamicModelRegistry` on, `registerModelDynamic` adds descriptors to the tab's `LLMModels`. Each provider
    reuses one pending or successful nonempty discovery for a minute. Binding changes, key writes and empty or failed
    results cause a fresh lookup on the next open.
  - Prompt insertion and response thresholds are global `providers` fields edited on the
    [Request Rules page](settings-i18n.md#pages). The server's `normalizeProviders` normalizes the
    `requestInterceptions` list, `banCharacterset` and each minimum on write. The minimum fields merge independently
    across tabs.
- `requestDataResponse` is `{type: 'success'|'fail'|'streaming'|'multiline', result, ...}`.

## Coupling

- Depends on [persistence](persistence.md) for `database.svelte.ts` and settings views, `globalApi.svelte.ts`
  ([Global API](global-api.md) owns `appendFetchLog` and discovery's `globalFetch`), `stringlize.ts`,
  `templates/chatTemplate.ts`, `tokenizer.ts`, `mcp.ts` ([MCP](mcp.md)), `pluginHooks.ts` `pluginHooks`,
  `src/ts/plugins/apiV3/providerMeta.ts` `customV3ProviderMetaStore`, and inlays.
- See [plugin hooks](plugin-sandbox.md#where-plugin-hooks-apply) for which request paths run them and
  [server generation](server-generation.md#generation-channels) for a job's requests and its owner callbacks.
- `Model/ProfileSlotSelect.svelte` writes the slots through the store actions (`setMainModelSlot`, `setSubModelSlot`,
  `setAuxModelSlot`). `Model/ModelProfileEditor.svelte` edits a profile through `profileForSlot`
  (`settingsViews.svelte.ts`); Connections renames and copies through `updateModelProfile`
  (`collectionStore.svelte.ts`).
- Before confirming deletion, Connections lists model and translator presets,
  [input hooks](chat-pipeline.md#input-hooks) that name the connection, the count of chats using it for memory, and
  HypaV3 presets using it for a Structured Memory stage. See `presetsUsingModelProfile`,
  `translatorPresetsUsingModelProfile`, and `deleteModelProfile` for preset lookup and last-profile protection.

## Invariants

- `LLMFlags`, `LLMProvider`, `LLMFormat`, and `LLMTokenizer` are persisted numeric codes; append values only
  ([STRUCTURE D5](../../STRUCTURE.md#data-and-persistence)). The custom flag editors preserve stored `hasCache` (5) and
  `poolSupported` (11) values but no longer offer toggles for them.
- Keep a model's `format`, `flags`, `parameters`, `internalID`, endpoint, and tokenizer consistent; the shared
  descriptor comment explains the prompt-shape failure.
- Both runtimes use `dynamicModelOf` for discovery ids. The server reconstructs the descriptor from the resolved model
  id. Standalone and OOC requests carry the tab's tokenizer scope and image capability without a model descriptor. See
  `dynamicModelOf` for provider-specific inheritance and fallback behavior.
- Profile custom flags replace eligible catalogue flags. Plugin descriptors keep their registered flags. See
  `resolveModelInfo` for lookup order and flag precedence. Model profile and custom model editors expose flags by
  `LLMFlags` name.
- The settings controls and the Claude adapter both use `resolveClaudeThinkingType`. With thinking off, the adapter
  sends an explicit disabled mode for `claudeThinkingOnByDefault` models and omits the field for other models.
- Streaming consumers expect cumulative text, not deltas. Tool metadata must survive to the final chunk.
- The Gemini adapter disables streaming for audio and image output requests.
- Keep `applyAdditionalParameters` and `setObjectValue` aligned in the tab and server copies of `shared.ts`. Their
  comments define the trusted configuration syntax, override order, and rejection of prototype paths.
- Configured provider URLs are fetched from the server, so `localhost` is the server's (in Docker, the container's: use
  `host.docker.internal` or the host's address).
- A provider change belongs in the server adapters; they read request settings from `arg.ctx` and their arguments
  (`server/src/llm/request.ts`).
- Keep slot and named-key refusals identical across runtimes. See `resolveSlotProfile` and `resolveCredentialBinding`
  ([credentials](llm-credentials.md#credentials)) for their fail-closed decisions.
- Adapters use the resolved key. `getOpenAIRequestKey` owns the OpenAI key precedence and never crosses provider
  defaults.
- `requestModelLookup` classifies every `pluginmodel:::` id as `LLMFormat.Plugin` across tab requests and generation
  jobs so unloaded plugin providers fail closed without falling back to `OpenAICompatible`. Server `requestChatDataMain`
  fails closed before credential resolution when an `xcustom:::` definition is missing or lacks a non-empty URL for
  network-dispatched formats.
- `arg.customURL` overrides provider defaults and global URL settings across custom-capable adapters (`requestNovelAI`,
  `requestHorde`, `requestOobaLegacy`, `requestOoba`, `requestKobold`, and non-cloud `requestOllama`) so `xcustom:::`
  credentials never reach unrelated hosts.
- For fire-and-forget adapter work, follow the rejection handling in the `server/src/llm/transport.ts` header.
- Tool-call and overload retries stay bounded and abortable; the adapter and `outer.ts` comments own the retry limits. A
  job's own request reports each re-send right before it (`reportRetry` on `OuterRequestDeps` and `RequestContext`,
  supplied by `server/src/lua/bindings.ts`); the [job registry](server-generation.md#generation-channels) counts them.
- `requestClaudeHTTP` and buffered `requestHTTPResponsesAPI` run tool follow-ups iteratively with bounded inner retries
  via `toolRetryDelay` and `reportRetry`, forwarding `abortSignal` and `providerFailureOptions` and returning
  `noRetry: true` on exhaustion, permanent error, or abort so outer loops never replay earlier rounds.
- One tab request (`createLlmRequests` `start`) has one cumulative budget of tool calls and generation POSTs across
  adapter continuations and retries (`MAX_STANDALONE_TOOL_CALLS`, `MAX_STANDALONE_GENERATION_POSTS`); exhaustion ends
  the request, as a `noRetry` failure when no stream was delivered. A job's tool budget is its own. Transport calls
  marked `cleanup` are not charged.
- A provider request carries at most four `cache_control` breakpoints, counting a top-level one. The Anthropic and
  Bedrock bodies and every OpenAI Chat send (first request, buffered follow-up, streaming continuation) go through
  `limitCacheControls`, which keeps the earliest marker and the newest ones. A remembered tool replay carries its
  entry's `cachePoint` only on its last message.
- The `cachePoint` entries come from [assembly](chat-pipeline.md#invariants) and the
  [Structured Memory writer](structured-memory/writer.md#a-writer-run), which marks only the leading system message of
  its default prompts.
- Claude replays remembered calls in assistant turns only when the request declares tools after parameter overrides. A
  tab tool's own failure becomes a redacted error result. Protocol and cancellation failures stop the request. For
  native Bedrock, the job body interceptor runs before signing. Previews skip the interceptor.
- A Claude tool loop whose first request had a marker moves one continuation marker onto the newest `tool_result` each
  round. The Claude adapter keeps one text block per prompt entry and drops blank appended text, so a moving marker
  never regroups the prefix before it.
- A permanent provider failure fails with `noRetry`, and both outer loops stop on it. The OpenAI Chat and Responses
  adapters classify by HTTP status and structured error codes (`server/src/llm/shared.ts` `providerFailureOptions`).
- A transient connection failure thrown before a job or direct OOC answer attempts a tool can use the outer
  `requestRetrys` budget. Once a tool has been attempted, only the adapter can retry its follow-up without replaying the
  tool.

### Compatibility Model-Root Writes

`src/ts/storage/settingsViews.svelte.ts` `writeModelRoot` is the client compatibility boundary for flat model roots used
by plugins and settings views. A supplied `scope.modelPresetId` fixes the target. The active view targets the open
chat's bound model preset when it exists, then the tab selection. The edited view targets the tab selection. `modelId`
and `credentialId` stay on the profile record.

The `writeModelRoot` comment owns the no-op, refusal and partial-application rules.

- A changed `aiModel`/`subModel` must name exactly one profile, then writes that profile id into the corresponding
  main/sub slot. Missing or ambiguous matches refuse.
- An auxiliary `seperateModels.<mode>` value of `""` clears that slot. One matching profile binds it; zero matches
  produces a bare `{ modelId }` only when `definitionNeedsProfile` is false; several matches refuse. `submodel` is not
  an auxiliary mode. The auxiliary toggle accepts a boolean.
- Profile-root writes, including `maxContext`, update the existing main profile after `isJsonData` validation and a
  detached clone; they do not create a profile. Shared profiles therefore affect every preset that names them.
- New UI code should use explicit profile/slot actions; [persistence](persistence.md) owns the record/view write
  boundaries.

## Recipes

- Change request interception end to end through `shared/llm/interception.ts`, both dispatchers, and the chat assembly
  reservation in `server/src/prompt/runner.ts`. Check the provider payload, history count and preview token budget
  separately ([request interception](#request-interception)).
- Add a model to a static provider: add an `LLMModel` in `shared/llm/providers/<p>.ts` with a stable `id`, the
  wire-level `internalID`, and accurate flags, parameters, and tokenizer. Verify with `getModelInfo(id)`,
  `getModelList`, and a request preview.
- Add a custom endpoint without code: use `CustomModelsSettings` to create an `xcustom:::` model.
- Add a provider that reuses an existing wire format: add a provider name, the model records, and the endpoint/key
  selection, then route through the existing handler. For named keys, give it a `credentialSlotOf` row (a
  `CREDENTIAL_TYPES` entry if it needs its own type, with `language.sharedApiKeys.types`/`defaults` strings), make its
  adapter prefer `arg.key`, and cover it in `credentialSlots.test.ts` ([credentials](llm-credentials.md#credentials)).
- Add a provider parameter:
  1. Add to `LLMParameter` (`shared/llm.ts`) and a model's `parameters` or a `shared/llm/types.ts` preset.
  2. Add its `Database`/`botPreset` fields (`shared/database.ts`) and `PRESET_DEFAULTS` (`shared/presets.ts`).
  3. Extend `applyParameters` in `server/src/llm/shared.ts` and the adapters' fixed lists and `rename` maps. Extend the
     tab's `src/ts/process/request/shared.ts` only for Plugin or WebLLM sampling. Both omit `-1000`. WebLLM uses
     `transformersParams`. Reasoning modes drop sampling fields afterwards (`normalizeGPT5Sampling` in
     `server/src/llm/shared.ts`, `normalizeThinkingSampling` in `server/src/llm/anthropic.ts`). Add a new sampling field
     there if those modes reject it.
  4. Add it to `allBasicParameterItems` (`src/ts/setting/botSettingsParamsData.ts`), gated by `modelInfo.parameters`.
- Add a new wire format:
  1. Append the enum values in `shared/llm.ts`.
  2. Add catalogue entries and UI options, including the `CustomModelsSettings` option lists.
  3. Write a handler that returns `requestDataResponse`.
  4. Add a `requestChatDataMain` case.
  5. Call `applyParameters` and `applyAdditionalParameters`.
  6. Implement streaming, tools, reasoning, and images, plus a tokenizer mapping.
  7. Add tests next to the adapter tests over `llmProviderAdaptersHarness.ts` (the adapter's whole request and answer)
     and `llmResponsesApi.test.ts` (the Responses API helpers).

## Tests

- Focused: `pnpm --silent test:agent shared/llm src/ts/model src/ts/process/request src/lib/UI/NanoGPTDashboard.test.ts`
  for the tab and shared code;
  `pnpm --silent test:agent server/src/tests/{llm*,toolSchemas,sseLines,providerFetch,providerModels}.test.ts` for the
  server.
- Interception coverage crosses `shared/llm/tests/interception.test.ts`, `requestPresetScope.test.ts`,
  `llmRequests*.test.ts`, and `server/src/tests/promptRunner*.test.ts`.
- Response-check coverage crosses `shared/llm/tests/responseChecks.test.ts`, `llmCharsetRetries.test.ts`,
  `src/ts/process/request/tests/responseRetries.test.ts`, `promptRunner*.test.ts`, and
  `src/ts/network/generationJobs.test.ts`.
- `slow`: `pnpm --silent test:agent --tags-filter=slow server/src/tests/llmCharsetRetries.test.ts`
  ([test-harness](test-harness.md) `Slow-test table`).
- `e2e`: `e2e/chatBinding.spec.ts` (two bound chats reach a mock provider with their own model and `max_tokens`).
- Adapter oracle: `server/src/tests/llmProviderAdapters*.test.ts`, `llmOpenAiAdapters.test.ts` and
  `llmGoogleTools.test.ts` record upstream calls over `llmProviderAdaptersHarness.ts`. The core file freezes time and
  ids, and its reference values come from recorded browser output. Fake timers drive the tool-call retry waits.
- `server/src/tests/llmStreamParsing.test.ts` runs the adapters over the real transport with explicit upstream reads and
  checks the SSE and delta contract.
- `server/src/tests/llmRequestsHarness.ts` `fakeStore` stands in for the `ResourceStore` under `createLlmRequests`, over
  records the test sets (`makeRecords`).
- `src/ts/process/request/tests/transport.test.ts` `controlledResponse` stands in for the `POST /api/llm/request` body:
  the test pushes its frames and closes it. The file runs in happy-dom, since the record views need client `$state`.
- `createRequestMock` (`src/ts/process/request/tests/requestMock.ts`) stands in for the request module, for callers that
  test routing into requests rather than providers.
- `server/src/tests/llmCharsetRetries.test.ts` drives `requestChatDataOuter` with finite attempt scripts. Its `slow`
  cases run a single-character Echo send in a child process with a kill deadline.
- Browser check outside the gate: `util/playwright/checkLlmTransport.mjs`. Credential traffic:
  [LLM credentials](llm-credentials.md#tests).
- Fail-closed `pluginmodel:::`/`xcustom:::` dispatch and `customURL` adapter routing: `llmLegacyFormats.test.ts`,
  `llmRequests.test.ts`, and `requestPresetScope.test.ts` (client tab refusal).
- For transport routing coverage and gaps see [network jobs](network-jobs.md#tests).

## Known Hazards

### Limitations

- An overload error event inside an Anthropic stream becomes redacted `Error:<message>` answer text. OpenAI Chat error
  events and Responses events of type `response.failed`, `response.error` or `error` fail the stream with
  `ProviderResponseError`. The parsers do not retry these events. In `outer.ts`, `requestChatDataOuter` honors
  `antiServerOverloads` for retryable server failures. See the stream error comment in `server/src/llm/anthropic.ts`.
- `requestClaude` sends Claude Messages requests that offer tools buffered and bypasses batching. See the
  `server/src/llm/anthropic.ts` header for the parser constraint and the request's `httpArg` for the follow-ups. The
  upstream RisuAI version reviewed for this decision shares the limitation. Decision: owner, 2026-11-08.
- MCP tool schemas and the chat reply's request interception messages are charged only in assembly's final recheck, as
  an estimate (other modes get no reservation): memory budgets and the no-memory trim plan without them, so the recheck
  can drop removable entries they kept. Decision: Found Issues Clearance Q2, 2026-11-09; the interceptions, Request
  Interception plan, 2026-11-17.
- A stream capture flushed by abort, cancellation, or a read error can keep a trailing credential prefix or end in
  U+FFFD. The capture bound is `STREAM_CAPTURE_BYTES` in `server/src/llm/transport.ts`. Only bound cuts get
  `trimPartial` in `server/src/llm/requests.ts`. An adapter's `addLog` counts logged text, as in Anthropic batching.
  Exchanges are stored in completion order. Decision: Request History and Diagnostics trade-offs (`ab11ea9d0`,
  [archive](../archived-plan/README.md)), recorded by Found Issues Clearance (owner, 2026-11-09).
- Request interception reaches only requests made through the request layer in one of its modes: the HypaV3 modal's
  `summarize` with a summarization model other than `subModel` (`chatCompletion` in `src/ts/process/webllm.ts`),
  SupaMemory and HypaV2 with a fixed model (`host.completions`), the local summarizer, token counting, embeddings,
  images, and TTS are not intercepted. What rewrites the provider body afterwards (additional parameters, a plugin's
  body interceptor, a plugin provider) can still change or drop the inserted text. Decision: Request Interception plan,
  owner, 2026-11-17.
- An image-only answer measures zero against a minimum. A thought outside the `<Thoughts>` wrapper or an in-stream
  provider error sent as text counts towards it. Later trimming (`removeIncompleteResponse`) can store a shorter or
  empty reply, and a long refusal can pass. Decision: Response Checks plan, owner, 2026-11-20.
- Response checks do not reach a plugin's `runLLMModel`, a tab request that streams, a stream a Lua script or a native
  trigger reads itself, or any `multiline` answer. Decision: Response Checks plan, owner, 2026-11-20.
- The reformatter in `server/src/llm/request.ts` joins same-role entries for a model with `requiresAlternateRole` unless
  the route passes `preserveLeadingSystemMessages`, which only the Claude Messages formats do. An OpenRouter or custom
  route with that flag joins the static, history and volatile entries, so its cache markers cover one growing block.
  Decision: Runtime Seam Remediation plan D5, 2026-12-03 (`request.ts` was outside its files).
- The Structured Memory writer is response-checked like every other `memory` request, so a Memory minimum can reject
  valid writer JSON: when the retries of an analysis or a required page patch run out, that recording attempt fails and
  its window stays unrecorded until a later recording; a rejected compaction adds a warning. Decision: Response Checks
  plan, owner, 2026-11-20.
- A rejected answer keeps its `success` row in request history because the provider answered. With Inlay Error Response
  on, a buffered rejection takes the in-chat error path and stops the job without a request-stage error. Decision:
  Response Checks plan, owner, 2026-11-20.
- NanoGPT profiles on different accounts share `providers.nanogptSubscriptionState` and
  `nanogptUseSubscriptionEndpoint`. A model-profile follow-up
  ([deferred work](../backlog/deferred-work.md#model-profiles)). Decision: owner, 2026-11-10 (known-issues review).
- A tab request (`POST /api/llm/request`) streams its `log` events whatever the durable capture setting, so the This tab
  Request Logs and plugins can read the request and response bodies; they made up most of a standalone answer's bytes in
  the transport audit. Decision: owner, 2026-12-09, transport-traffic audit.
- Gemini thought signatures stay whole in their inlay records: boot, inlay reads and a `PUT` answer carry the signature
  text (about 262 KB in the audit's cold boot). Decision: owner, 2026-12-09, transport-traffic audit (metadata
  projection deferred).
