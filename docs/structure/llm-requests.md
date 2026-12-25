# LLM Requests, Model Catalogue

## Scope

- Resolve a model, [preset slot](#model-preset-slots) or Connection in the [catalogue](#catalogue-and-model-resolution)
  and [settings pages](#settings-pages). For keys, the API Keys tab, `/proxy2` and redaction see
  [LLM credentials](llm-credentials.md).
- Change provider dispatch, streaming, retries, tools or sampling. Follow [request interception](#request-interception)
  for prompt rules and [response checks](#response-checks) for script bans and minimum length.
- Related paths include [prompt assembly](chat-pipeline.md), [tokenizers](tokenizers.md),
  [plugin callbacks](plugin-sandbox.md#hook-entry-points), [MCP definitions](mcp.md), [transport](network-jobs.md),
  [credential storage](persistence.md) and [credential writes](resource-sync.md#credential-writes).

## Files

### Catalogue and model resolution

- `shared/llm.ts` defines `LLMModel`, `LLMParameter` and the [persisted codes](#invariants). `shared/llm/types.ts`
  re-exports the codes and model type alongside `ProviderNames`, `OpenAIParameters` and `ClaudeParameters`.
- `shared/llm/models.ts` resolves `BASE_LLM_MODELS` (including `shared/llm/providers/`) and discovery IDs through
  `resolveModelInfo` and `dynamicModelOf`. `isUnresolvedModelId` detects the final as-is OpenAI-compatible fallback for
  the editor's `modelProfiles.unresolvedModelNotice`.
- `shared/llm/thinkingResolver.ts` supplies `resolveClaudeThinkingType` and `resolveReasoningEffort`. Adapters enforce a
  model's minimum effort without changing the saved preset.
- `shared/llm/interception.ts` owns `RequestInterception`, `MAX_REQUEST_INTERCEPTIONS`, `normalizeRequestInterceptions`
  and [insertion](#request-interception).
- `shared/llm/responseChecks.ts` owns `responseRejection`, `MIN_RESPONSE_LENGTH_FIELDS`, `normalizeBannedScripts`,
  `normalizeMinResponseLength` and `measureResponseLength`.
- `src/ts/model/modellist.ts` holds the tab registry (`LLMModels`, `registerModelDynamic`) and provides `getModelInfo`,
  `getModelInfoForMode` and `getModelList`. The server uses `requestModelLookup`.
- See `src/ts/model/openrouter.ts`, `src/ts/model/nanogpt.ts` and `src/ts/model/ollama.ts` for discovery and account
  fetches with the [profile's key](llm-credentials.md#credentials). Horde uses `src/ts/horde/getModels.ts`.

### Model preset slots

- `shared/llm/modelSlots.ts` defines routing and refusals for both runtimes. `resolveSlotProfile` checks a named
  `profileId` first, then `staticModel`, then the preset's `mainSlot`, `subSlot` or `auxSlots`. Disabled or unset
  auxiliary slots use sub. `definitionNeedsProfile` rules out bare IDs for some models. A
  [credential slot](llm-credentials.md#credentials) identifies a key type.
- `resolveFallbackSlot` and `resolveFallbackProfile` resolve optional `subFallbackSlot` and `auxFallbackSlots`
  (`{ profileId }` or `{ none: true }`) for non-`model` modes, including direct `profileId` overrides, skipping `Plugin`
  and `WebLLM` profiles (`isBrowserOnlyFallbackModel`).
- The tab calls `resolveModelSlot` and `resolveModelFallback` in `src/ts/storage/settingsViews.svelte.ts` (wrapped by
  `resolveTabFallbackProfile` in `src/ts/model/modellist.ts`). See [persistence](persistence.md) and
  [compatibility writes](#compatibility-model-root-writes).

### Tab request layer

- `src/ts/process/request/request.ts` owns `requestChatData`, `requestChatDataMain`, `reformater`, chat pins and
  `requestDataArgument.requestIds`. `src/ts/process/request/shared.ts` applies Plugin sampling or WebLLM temperature
  (`applyParameters`). `requestWebLLM` uses `applyAdditionalParameters`, `src/ts/process/templates/chatTemplate.ts`
  `applyChatTemplate`, `src/ts/process/transformers.ts` `runTransformers` and `src/ts/process/stringlize.ts`
  `unstringlizeChat`.
- `src/ts/process/request/transport.ts` pairs `requestServer` (`POST /api/llm/request`) with `server/src/routes/llm.ts`.
  `shared/llm/request.ts` defines the `REQUEST_ARG_KEYS` allowlist, events and callback answers. Keep `parseArgs`
  aligned. See [plugins](plugin-sandbox.md) for `channelCall` parentage.
- `requestServerOoc` ([`POST /api/ooc/answer`](ooc-session.md#answer-route-flow)) shares the SSE reader. `SseFramer`
  handles split events. Network reads time out after 45 seconds of silence. Comments count as activity.

### Server request layer

- `server/src/llm/request.ts` resolves a request-local profile (`resolveRequestModel`, `resolveJobRequestModel`).
  `requestChatDataMain` selects the key, reformats the prompt and dispatches by `LLMFormat`. Jobs use the outer loop
  `requestChatDataOuter` in `server/src/llm/outer.ts`.
- Follow the format switch to local functions, `server/src/llm/anthropic.ts`, `server/src/llm/google.ts` or
  `server/src/llm/openAI/`. Chat and legacy Instruct live in `server/src/llm/openAI/requests.ts`. Responses has its own
  adapter and parser in `server/src/llm/openAI/responses.ts`. Chat, Claude and Gemini use `server/src/llm/sseLines.ts`
  `SseLines`. See also `server/src/llm/nai.ts` and `server/src/llm/openrouter.ts`.
- `server/src/llm/openAI/shared.ts` defines `getOpenAIRequestKey` and `getLocalNetworkRequestOptions`.
  `server/src/llm/shared.ts` owns provider parameters and mirrors the tab's additional parameter syntax.
- `server/src/llm/claudeObserver.ts` runs one server-wide cache warmer (`createClaudeObserver`) outside generation logs.
  `truncateWarmPayload` stops at the last marker when valid. See `cacheSlots`, `getClaudeCacheControls` and
  `limitCacheControls` for marker order and limits. A [withdrawal](server-resources.md#coupling) that may concern the
  registered request ends it (`withdraw`), and `registerClaudeObserver` in `server/src/llm/requests.ts` skips a request
  whose settings were read before one.
- `server/src/llm/transport.ts` `createTransport` handles HTTP, body interception and exchange capture. Buffered calls
  format once for tab logs and history, skipping summary-only jobs. `server/src/llm/providerFetch.ts` `providerFetch`
  serves the transport (including local and cloud Ollama and Horde). `PROVIDER_RESPONSE_TIMEOUT_MS` sets header and body
  idle deadlines.
- `server/src/llm/jsonSchema.ts` `convertInterfaceToSchema` accepts raw JSON Schema or the required-property interface
  subset in `language.help.jsonSchema`. Optional properties (`?`) fail. `server/src/llm/messages.ts` holds schema and
  Gemini body errors, `customModelUrlMissing` and `customModelUrlInvalid`.
- `server/src/llm/settings.ts` builds the request database (`loadRequestDb`, `RequestTargetGoneError`, `tokenScopeFor`).
  Tab requests reuse admission's chat summary and binding lists. `readCharacterName` checks pins. Jobs and display
  transforms supply records to `buildRequestDb`. `loadAuxiliarySecrets` and `loadStoredSecrets` read separate
  [redaction inputs](llm-credentials.md#redaction).
- `serializeToolSchemas` in `server/src/llm/toolSchemas.ts` builds a job's adapter-specific MCP payload for assembly's
  token estimate. `jobTools` and tab admission deduplicate identical descriptors before estimation or dispatch.
  Conflicting definitions stay listed and route to the first match.
- `createLlmRequests` in `server/src/llm/requests.ts` owns admission, `runInJob`, the `strongBan` cache and tab SSE
  lifecycle (`IDLE_COMMENT_MS` keepalive). See [diagnostics](diagnostics.md) and [server](self-host-server.md) for
  history and observers.

### Settings pages

- `src/lib/Setting/Pages/Advanced/CustomModelsSettings.svelte` edits keyless `db.customModels` (`CustomModel`).
- `src/lib/Setting/Pages/ModelProfilesSettings.svelte` (`MODEL_PROFILES_SETTINGS_MENU`, Connections) selects, reorders,
  copies and deletes profiles. `src/lib/Setting/Pages/Model/ModelProfileEditor.svelte` edits by ID and shares Response
  Streaming and Half Streaming controls with `src/lib/Setting/Pages/ModelSettings.svelte`.
- `src/lib/UI/ModelList.svelte`, `src/lib/UI/ModelGrid.svelte`, `src/lib/UI/OpenrouterProviderList.svelte` and
  `src/lib/UI/NanoGPTProviderPicker.svelte` bind `value`. `src/lib/Setting/Pages/Model/ProfileSlotSelect.svelte` and
  `FallbackSlotSelect.svelte` write primary and fallback slots ([coupling](#coupling)).
- `src/lib/UI/NanoGPTDashboard.svelte` checks the edited account. Active or grace subscriptions enable opt-in. The
  editor fetches only the selected endpoint's list and allows opt-out even after an inactive or failed read.
- `ModelGrid.loadError` shows save timeouts from `getOpenRouterModels`. See that function and `getOpenRouterProviders`
  for empty-list failures.

## Flows

### Request routing

- Tab `requestChatData` checks `auxRequestRefusal` before pinning a chat or running tools and hooks. A
  [withheld required plugin](plugin-sandbox.md#off-on-this-device) stops all callers with `noRetry`. The retry and
  replacer loop calls `requestChatDataMain`. A plugin's `runLLMModel` calls the latter directly, skipping the loop and
  auxiliary guard. A Plugin model then requires `allowPlugins`.
- Tab `requestChatDataMain` checks the chat binding or active job callback IDs after hooks (`chatRequestRefusal`).
  `requestServer` takes both chat and IDs from that checked context. A binding mismatch on the server refuses the
  attempt without retry and reloads the chat.
- The tab runs Plugin and WebLLM locally. An unloaded `pluginmodel:::` fails locally with `noRetry` or the
  `blockPlugins` refusal. Other formats use `requestServer`. Jobs use `requestChatDataOuter` on the server, including
  the character's `request` trigger. WebLLM runs through `ctx.localGeneration` and plugin providers call the owning tab.
  Both dispatchers use `applyReverseProxyOverride` in `shared/llm/reverseProxy.ts`.
- [OOC answers](ooc-session.md#ooc-question) on server formats without registered plugin hooks can use
  `requestServerOoc`. The server runs retries and buffered checks and omits tab fetch logs.
- `requestServer` serializes once (missing MCP descriptions become `""`), then awaits `waitForResourceFlush` and
  rechecks chat ownership. Abort, a rejected save or the 30-second deadline prevents this POST. The shared save
  continues. For chat prompts with `<tool_call>` markers, `readStoredToolRecords` requests stored calls after the flush.
- `requestServer` returns `noRetry` on HTTP 400, 409, 429 or 503, on 404 with a `chatRef` and a string `error`, and on
  buffered transport failure after MCP dispatch. See [response checks](#response-checks) for later rejections.
- OpenRouter Free Auto (`risu/free`) shares discovery by key digest within a request registry.
  `createOpenRouterModelCache` keeps up to 32 successful picks for one minute. Failed or empty lookups retry next
  request. Cancelling the last waiter aborts discovery.
- Memory hosts prefer a [stage connection](structured-memory/writer.md#a-writer-run), then the chat's `memoryProfileId`,
  then the `memory` slot. `resolveScopeMemoryModel` in `server/src/jobs/jobScope.ts` serves fingerprints, task checks
  and writer runs. Tab HypaV3 `summarize` passes the chat profile. Deleted named profiles refuse with
  `missingNamedProfile`. Lua in `server/src/lua/bindings.ts` uses the slot. [Tokenization](tokenizers.md#invariants)
  follows the main model.
- [Input hooks](chat-pipeline.md#input-hooks) use `runInputHook` with `chatRef` and owner. Server attempts reach request
  history.
- The server applies the prompt preset's context override only in `model` mode with the main-slot profile and no
  `profileId`. It requests streaming with `forceStreaming` or when both `providers.useStreaming` and `useStreaming` are
  on. Adapters may buffer. [Half Streaming](server-generation.md#streamed-and-buffered-replies) forces only the job's
  reply with Response Streaming off, excluding `previewPrompt` and OobaLegacy.
- Claude batches stream one answer. Batching requires `acceptsStream` from the caller's `useStreaming` or
  `forceStreaming` before the provider preference applies.

### Request interception

- The dispatching runtime calls `applyRequestInterceptions` on a fresh clone per attempt after before-request replacers
  and any job request trigger. Only replacer edits and trigger changes carry over to the next attempt. Literal rules
  precede `reformater`, with end rules before a final assistant prefill. Cohere skips `reformater` to preserve roles.
  For later body edits see [plugin hooks](plugin-sandbox.md#hook-entry-points).
- Chat assembly and preview use `interceptionMessages` to estimate tokens for the final recheck. The context report
  omits `interceptions` when zero. Server dispatch reports positive message counts via `describe`.
  [Request history](diagnostics.md) list and detail JSON use `interceptions: null` without a count. Tab-local
  Plugin/WebLLM calls have no server row.

### Response checks

- Both outer loops run `responseRejection` after replacers on buffered successes. The script ban covers the whole
  answer. The minimum measures trimmed visible code points and skips continues. Server `requestChatDataOuter` skips
  preview checks and, with `escape`, turns streaming off and escapes replies before replacers. Rejections keep attempt
  metadata for job errors and can trigger a fresh attempt even after a successful tool round, but not after a failed
  Claude follow-up (`noRetry`).
- A stream passes through only to a caller with `useStreaming` or, on the server, `forceStreaming`. A Plugin provider
  can stream unasked: both outer loops read that answer to its end and treat it as buffered.
- `runSpeaker` in `server/src/prompt/runner.ts` checks the first raw choice of the last reply snapshot, ignoring `__`
  metadata, `removeIncompleteResponse` and the continue prefix. A rejected visible stream fails without retry or
  `risuerror` text. The job keeps the text or restores the prior reroll candidate and reports the rejection and request
  ID as a request-stage error.
- Half Streaming discards rejected streams and retries up to `requestRetrys` times. Each resend starts a fresh outer
  loop with its own budget. `resent` counts the first dispatch as a retry and the job emits `outputReset`. Continues and
  rerolls retain the row and output-script index. Exhaustion fails the job as for a visible stream. It stores the last
  text when there is a row or text to append. See [row handling](server-generation.md#streamed-and-buffered-replies).

### Provider responses and tools

- Jobs read cumulative `StreamResponseChunk` snapshots. `requestServer` rebuilds them from `set`, `append` and `remove`
  patches. OobaLegacy passes cumulative strings via `chunkText` to tabs and choice `"0"` to jobs.
- OpenAI Chat and Responses coalesce events per read. Chat tool follow-ups separate reasoning from replies and preserve
  quoted `<Thoughts>`. DeepSeek receives `reasoning_content` when required. Responses keeps continuation state separate
  from configured parameters. See `toExternalResponsesBody` for replay with `store: false`.
- `extractJSON` in `server/src/llm/jsonSchema.ts` evaluates a CBS path once per parsed answer. It follows dotted keys
  and array indices and encodes selected objects and arrays as JSON text. Claude applies Extract JSON to buffered and
  batch answers. Its HTTP stream keeps raw text.
- A tab's `mcpTool` callback uses `mcp.ts` `callTool` and a job uses its tool service. The adapter appends results
  before sending again. Tab callbacks pin the chat that supplied tools.
  [HTML export](translation.md#rendered-translation) captures its own tool and CBS target in `ChatlessRequestIds`. Other
  chatless requests use the selection at tool discovery (`toolChatRef`).
- OpenAI Chat and Responses answer the model with a tool's own error. They rethrow when the request was aborted or the
  Lua run ended, so the loop stops (`stopsToolLoop`, `appendResponsesToolOutputs`). OpenAI Chat gives a call without an
  id a generated one (`normalizeToolCalls`) and answers a malformed call, so every call has its tool message in the
  follow-up.
- `shared/llm/validate.ts` `readToolContent` keeps known MCP blocks including `resource_link`, skips new kinds and
  rejects malformed known blocks. `server/src/llm/toolHistory.ts` replays arguments as JSON strings for OpenAI Chat and
  Responses, objects for Gemini and Claude. Empty strings become `{}`. Invalid inputs omit call and result.
- OpenAI Chat and Responses decode tool markers only in assistant turns. Both keep text and images and omit audio, video
  and signatures. Responses also accepts PDF data URLs. `unsupportedMediaFailure` checks the original turn for audio or
  video that would leave it empty. Send Chat as System marks `mediaOnlyUserTurn` so neither the speaker label nor
  inserted rules can mask it.
- Tab MCP callbacks share the request signal and `McpRequestState`. Repeated callback IDs reuse one answer for
  `POST /api/llm/request/:id/answer`. Event stream closure aborts pending tools, including child requests still running
  after a callback timeout.
- Server `requestChatDataMain` dispatches only offered tool names. Explicit `tools: []` suppresses Responses web search
  unless `allowConfiguredTools` is true. Omitted or auto-discovered empty lists retain search. Suggestions, tab
  translations outside HTML export, HypaV3 modal summaries, image prompts and playground requests explicitly retain it
  while skipping MCP discovery.
- Server `requestChatDataMain` enables `saveSignatures` only in `model` mode with provider saving on. Gemini stores
  signatures in inlays and inserts [invisible markers](cbs-rendering/display.md#inlays). Assembly passes the JSON back
  as a `signature` multimodal. `requestGoogleCloudVertex` replays it only with saving on and a matching model. See
  `wrapToolStream` for follow-ups.

## State

- Model presets hold `mainSlot`, `subSlot`, `subFallbackSlot?`, `auxSlots`, `auxFallbackSlots` and
  `seperateModelsForAxModels`. Primary slots hold `{ profileId }` or, for auxiliary modes only, `{ modelId }`; fallback
  slots hold `{ profileId }` or (`auxFallbackSlots` only) `{ none: true }`. Flat `aiModel`, `subModel` and
  `seperateModels` are derived IDs.
- `modelProfiles` holds `modelId`, `credentialId?`, provider and capacity options, NanoGPT and Ollama model fields,
  `customTokenizer`, `localNetworkMode`, `localNetworkTimeoutSec`, `assumedCacheMinutes?`,
  [`dynamicCompaction?`](structured-memory/read.md#dynamic-section-compaction), and the optional Custom API
  (`reverse_proxy`) token price fields (`inputPricePerMillion?`, `outputPricePerMillion?`, `cacheReadPricePerMillion?`,
  `cacheWritePricePerMillion?`). Root options come from the main profile.
- `customModels` holds definitions. `getAdditionalParameters` selects `providers.additionalParams` or a custom model's
  `params`. A connection with a bound key does not get the shared headers that carry another key (`withoutOtherKeys`).
- With `dynamicModelRegistry` on, `ModelList.svelte` passes `profileId` on open to `registerModelDynamic`. It discovers
  the profile's Google, Anthropic or OpenAI models using its key. The tab appends to `LLMModels` and reuses pending or
  nonempty results for a minute per provider. A binding change, key write, failure or empty result forces a new lookup.
- [Request Rules](settings-i18n.md#pages) edits global `providers` fields. `normalizeProviders` normalizes
  `requestInterceptions`, `banCharacterset` and the minimum lengths on write. Each minimum merges independently.
- `requestDataResponse` carries `success`, `fail`, `streaming` or `multiline` results. `endReason: "length"` on it
  (`__endReason` on a snapshot) marks an answer that a token limit cut off. `answerEnd` in `server/src/llm/shared.ts`
  maps the providers' documented values to it. Any other or missing value counts as complete.

## Coupling

- Follow [settings views](persistence.md), [fetch logging and discovery](global-api.md), [MCP](mcp.md),
  [plugin hooks](plugin-sandbox.md#where-plugin-hooks-apply) and
  [job callbacks](server-generation.md#generation-channels). The tab resolves plugin descriptors from
  `customV3ProviderMetaStore` in `src/ts/plugins/apiV3/providerMeta.ts`.
- `ProfileSlotSelect.svelte` calls `setMainModelSlot`, `setSubModelSlot` or `setAuxModelSlot`, and
  `FallbackSlotSelect.svelte` calls `setSubFallbackSlot` or `setAuxFallbackSlot`. `ModelProfileEditor.svelte` uses
  `profileForSlot`. Connections copies via `copyModelProfile`, renames via `updateModelProfile` and reorders via
  `moveModelProfile` in `collectionStore.svelte.ts`.
- Before deletion, Connections lists affected model and translator presets, [input hooks](chat-pipeline.md#input-hooks),
  memory chat count and HypaV3 presets with matching Structured Memory stages. Check `presetsUsingModelProfile`,
  `translatorPresetsUsingModelProfile` and `deleteModelProfile` for preset lookup and last-profile protection.

## Invariants

### Model and endpoint selection

- Append only to persisted numeric codes `LLMFlags`, `LLMProvider`, `LLMFormat` and `LLMTokenizer`
  ([STRUCTURE D5](../../STRUCTURE.md#data-and-persistence)). Flag editors preserve `hasCache` (5), `poolSupported` (11)
  and `claudeTemperatureOrTopP` (28) without offering toggles.
- Keep `format`, `flags`, `parameters`, `internalID`, endpoint and tokenizer consistent. Both runtimes use
  `dynamicModelOf`. Standalone and OOC requests send the tab's tokenizer scope and image capability. The server
  reconstructs the descriptor from its resolved model ID.
- `resolveModelInfo` applies profile flags to eligible catalogue entries. Plugin descriptors keep their registered
  flags. Both editors use `LLMFlags` names.
- Settings and the Claude adapter use `resolveClaudeThinkingType`. With thinking off, send an explicit disabled mode for
  `claudeThinkingOnByDefault` models and omit the field otherwise.
- Claude 4 to 4.6 refuse Temperature beside Top P. Their catalogue entries carry `claudeTemperatureOrTopP`, so
  `keepOneSamplingValue` drops one slider's value, never a typed Additional Parameter. Custom flags replace the marker,
  and Custom API and custom models have none.
- Keep `applyAdditionalParameters` and `setObjectValue` aligned in both copies of `shared.ts`. See their comments for
  trusted syntax, override order and rejection of prototype paths.
- Server adapters read `arg.ctx` and their arguments. Provider URLs resolve on the server, so `localhost` in Docker is
  the container. Use `host.docker.internal` or the host address for a host service.
- Keep `resolveSlotProfile` and `resolveCredentialBinding` [refusals](llm-credentials.md#credentials) identical across
  runtimes. Adapters prefer the resolved key. `getOpenAIRequestKey` keeps defaults provider-specific.
- Server `requestModelLookup` treats every `pluginmodel:::` ID as `LLMFormat.Plugin` even if unloaded. Before resolving
  credentials, `requestChatDataMain` refuses missing `xcustom:::` definitions and empty URLs for network formats.
- `arg.customURL` overrides defaults and global URLs on custom-capable routes, including `requestNovelAI`,
  `requestNovelList`, `requestHorde`, `requestOobaLegacy`, `requestOoba`, `requestKobold`, `requestCohere` and non-cloud
  `requestOllama`. Ollama Cloud can delegate to Chat, Responses or Claude Messages via `ollamaRequestFormat`.

### Streaming and retries

- Preserve cumulative text and carry tool metadata through the final parser chunk. Gemini buffers audio and image
  output. Follow `server/src/llm/transport.ts` for background work's rejection handling.
- Bound tool and overload retries and propagate aborts. For job requests, `server/src/lua/bindings.ts` supplies
  `reportRetry` on `OuterRequestDeps` and `RequestContext`. Report just before each resend for the
  [job counter](server-generation.md#generation-channels).
- Both outer loops stop primary retries on `noRetry`, then switch once to an eligible `fallbackProfileId` (resetting
  `requestRetrys` on a clean prompt copy) unless the failure carries `noFallback`, the request is a preview, tools
  already ran, or it aborted. Jobs and direct OOC answers can spend `requestRetrys` on transient connection throws
  before any tool attempt.
- OpenAI Chat, Responses, Gemini and Claude classify permanent failures by HTTP status and structured codes
  (`providerFailureOptions`). Claude does so on every route, including the streaming handshake, batch submission and
  Bedrock (`claudeFailure`). There HTTP 529 or "overload" in the body sets `failByServerError`. Without `noRetry`, both
  outer loops then wait a second and, with `antiServerOverloads`, charge half a retry.
- OpenAI Chat streaming reports usage once per exchange with the last cumulative value, because the request tracker sums
  reports (`recordUsage`). It reports at the end of the stream or before a provider error event fails it. A stream
  aborted before its end reports none.
- `requestClaudeHTTP`, Gemini (`requestGoogleCloudVertex`), and buffered `requestHTTPResponsesAPI` retry tool follow-ups
  inside the adapter with `toolRetryDelay`, `reportRetry` and `abortSignal`, stopping on permanent failure (`noRetry`),
  abort or exhaustion. `requestHTTPResponsesAPI` returns `noRetry` on follow-up failure, while Gemini and, after a
  transient one, `requestClaudeHTTP` alert and return the output collected so far. [Response checks](#response-checks)
  run separately after a successful follow-up.
- Claude keeps a tool round's text only for requests that set `rememberToolUsage` (the reply, Iris).
- Each `createLlmRequests` `start` shares `MAX_STANDALONE_TOOL_CALLS` and `MAX_STANDALONE_GENERATION_POSTS` across
  continuations and retries within that request. Exhaustion terminates it, with `noRetry` before stream delivery.
  `cleanup` calls are free. A job has its own tool budget.

### Provider caching and tool replay

- `limitCacheControls` allows four `cache_control` breakpoints including any top-level one on Anthropic, Bedrock and
  OpenAI Chat sends, including continuations. It keeps the earliest marker and newest ones, after those named to give
  way. Remembered tool replay carries the entry's `cachePoint` only on its last message.
- [Assembly](chat-pipeline.md#invariants) and the [Structured Memory writer](structured-memory/writer.md#a-writer-run)
  supply `cachePoint`. The writer marks only its default prompts' leading system message.
- Claude replays remembered assistant calls only if tools remain declared after parameter overrides. A tab tool's own
  failure becomes a redacted error result. Protocol and cancellation failures stop the request. Native Bedrock omits
  generated tool descriptors and intercepts the job body before signing. Previews skip interception.
- A Claude tool loop with an initial marker moves one continuation marker to the newest `tool_result` each round. The
  adapter keeps a text block per prompt entry and drops blank appended text so moving a marker preserves the prefix.
- The [dynamic section](structured-memory/read.md#dynamic-section-placement)'s end marker moves by one entry an update,
  so the next request repeats every byte in front of it. In front of the chat, a route sends the section's entries so:

  | Route                                                 | Section entries                                | Marker                                                             |
  | ----------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------ |
  | Claude Messages: Anthropic, Bedrock, NanoGPT Messages | one `system` block each                        | `cache_control` on the block, read from up to 20 blocks further on |
  | OpenRouter Chat                                       | one `system` message each, a one-block array   | `cache_control` on that block                                      |
  | OpenAI-compatible Chat, Responses                     | one `system` message each                      | none sent                                                          |
  | Gemini                                                | joined by blank lines into `systemInstruction` | none sent                                                          |

- With the section's end marked, assembly sets two hints that no provider request or plugin provider prompt carries.
  `cacheBlock` on the section's entries keeps an OpenRouter message a block array once its marker moved on; other
  unmarked messages stay strings.
- `cacheYield` names the markers `limitCacheControls` drops first, last one first (`yieldingCacheControl`): history in
  front of the card, then the leading static text where a `longTerm` or `lorebook` marker covers it. So beside a
  request-wide `cache_control` or a tool continuation, the `longTerm`, `lorebook` and section markers stay.
- Behind the first chat message, a Claude request sends a section entry as a `user` text block of its own, and Gemini
  joins it to the user turn in front by a line break. No provider's cache read is measured in the tests: they check the
  request bodies.
- `assumedCacheTtlMs` (`server/src/llm/request.ts`) is how long the app assumes the main connection's provider cache
  lives, counted from a request's start. It reads `assumedCacheMinutes` (0: time never expires it). Empty or negative
  means 5 minutes, or 60 when `usesClaudeMessages` holds and `claude1HourCaching` is on. Only the app's
  [cache expiry estimate](structured-memory/read.md#the-read-path) reads it; no request does. `requestChatDataMain`
  shares `usesClaudeMessages` to keep leading system messages.

### Compatibility Model-Root Writes

`writeModelRoot` in `src/ts/storage/settingsViews.svelte.ts` serves plugins and legacy views. A captured
`scope.modelPresetId` fixes the target. The active view uses the open chat's bound model preset if present, then the tab
selection. The edited view uses the tab selection. Use explicit profile and slot actions for new UI
([persistence](persistence.md)).

- Equal values skip matching. Changed `aiModel` and `subModel` require exactly one matching profile and store its ID.
- `seperateModels.<mode>` clears on `""`, binds a unique match, or stores a bare `{ modelId }` if no profile matches and
  `definitionNeedsProfile` is false. Ambiguous matches and `submodel` refuse. Supplied modes apply independently. The
  auxiliary toggle requires a boolean.
- Profile options such as `maxContext` update the existing main profile after `isJsonData` validation and cloning. Every
  preset sharing the profile sees the change. `modelId` and `credentialId` stay on the profile.

## Recipes

- For [interception](#request-interception), update `shared/llm/interception.ts`, both dispatchers and
  `server/src/prompt/runner.ts`. Check payload, history count and preview token budget separately.
- Add a static `LLMModel` in `shared/llm/providers/<p>.ts` with stable `id`, wire `internalID`, flags, parameters and
  tokenizer. Verify `getModelInfo(id)`, `getModelList` and a request preview. For a custom endpoint create an
  `xcustom:::` model in `CustomModelsSettings`.
- To reuse a format, add the provider name, model records and endpoint and route to the existing adapter. Follow the
  [named-key recipe](llm-credentials.md#recipes).
- Add a parameter to `LLMParameter` and the model's `parameters` or a `shared/llm/types.ts` preset. Update `Database`
  and `botPreset` in `shared/database.ts`, `PRESET_DEFAULTS` in `shared/presets.ts` and `allBasicParameterItems` in
  `src/ts/setting/botSettingsParamsData.ts`, gated by `modelInfo.parameters`.
- Extend server `applyParameters`, adapter lists and `rename` maps. Only Plugin and WebLLM sampling
  (`transformersParams`) use the tab copy. Both omit `-1000` and ignore legacy `seperateParameters`. Check reasoning
  exclusions in `normalizeGPT5Sampling` and `normalizeThinkingSampling`.
- For a new wire format append codes in `shared/llm.ts`, update catalogue and `CustomModelsSettings` options, and
  dispatch from `requestChatDataMain`. Apply parameters and additional overrides and return `requestDataResponse`. Check
  streaming, tools, reasoning, images and tokenizer mapping with `llmProviderAdaptersHarness.ts`.
  `llmResponsesApi.test.ts` covers Responses helpers.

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
- `server/src/tests/dynamicSectionCacheSends.ts` sends one chat five times through assembly with automatic cache points
  on: a section composed, updated twice, sent unchanged, then compacted. `assemble.dynamicSectionCache.test.ts` reads
  its markers, and `llmDynamicSectionCache.test.ts` each route's request bodies and the warmer's.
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
  `summarize` with a summarization model other than `subModel` (`chatCompletion` in `src/ts/process/webllm.ts`), token
  counting, embeddings, images, and TTS are not intercepted. What rewrites the provider body afterwards (additional
  parameters, a plugin's body interceptor, a plugin provider) can still change or drop the inserted text. Decision:
  Request Interception plan, owner, 2026-11-17.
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
