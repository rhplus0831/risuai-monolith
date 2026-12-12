# Network and Jobs: Fetch Routing, Aux Fetch, Generation Job Client, Job Channel, Web Push

## Scope

For a tab's outbound fetch, proxy selection, auxiliary credential, generation socket, remote host, Web Push or server
upgrade notice, start here. A job handoff transfers responsibility for browser callbacks on an existing job. A remote
send asks another browser to start the send and provide those callbacks.

- [Server generation](server-generation.md#generation-channels) owns job admission and server-side channel dispatch.
  [Live updates](live-updates.md) owns the tab's feed socket, including the progress snapshot an observing tab sees
  before a reply. [Chat store](chat-store.md#callback-hydration) owns hydration inside `src/ts/network/jobChannel.ts`.
- [Plugins](plugin-sandbox.md) owns hook registration, consent and guest execution. [MCP](mcp.md) owns the clients
  reached by tool callbacks. Provider requests and prompt interception belong to [LLM requests](llm-requests.md).
- [Self-host server](self-host-server.md) owns the proxy and remote-command HTTP routes, [diagnostics](diagnostics.md)
  the durable request history, [assets](assets.md) the asset transport, and [global API](global-api.md) the notice UI.

## Files

### Network clients

- `src/ts/globalApi.svelte.ts`: `globalFetch`, `fetchWithProxy`, `fetchNative`, and the tab-log helpers. Their comments
  own routing, proxy headers, timeouts, and log limits.
- `shared/localNetwork.ts`: host classification shared with the server request and proxy layers; `isLocalNetworkHost`,
  `isLocalNetworkUrl`, `isRestrictedNetworkHost`, `isRestrictedNetworkUrl`. `src/ts/network/localNetwork.ts` is the
  client re-export.
- `src/ts/network/auxFetch.ts`: transport for stored LLM and auxiliary service credentials; `auxFetch`, `auxFetchJson`
  and their contracts.
- `src/ts/network/channelCallSource.ts`: lookup of a captured callback's live targets; `channelCallTargets`,
  `setChannelCallSource` and the module header.
- `src/ts/network/eventFeed.ts`: `/api/events/ws` client, owned by [live-updates](live-updates.md#feed-connection);
  `startEventFeed`.
- `src/ts/network/socketLiveness.ts`: shared liveness for job follows and the feed, owned by
  [live-updates](live-updates.md#feed-connection); `watchSocket`, `watchResume` and the module header.
- `src/ts/network/serverUpdateNotice.ts`: the tab's server upgrade notice; `noteServerBuild`, `serverUpdateNotice`,
  `dismissServerUpdateNotice`. See [server upgrade notice](#server-upgrade-notice).

### Generation job client

- `src/ts/network/generationJobs.ts`: transport; header contracts cover identity and saved jobs. Look up
  `generationClientId`, `savedGenerationJobIds`, `rememberGenerationJob`, `forgetGenerationJob`.
- Admission/control: `createGenerationJob`, `GenerationCreateError`, `GenerationBusyError`, `GenerationStaleError`,
  `ChatBindingRefusedError`, `ChatLoreOverrideOrphanedError`, `readGenerationJob`, `abortGenerationJob`,
  `readChatGeneration`, `stopChatGeneration`, `takeoverGenerationJob`, `requestGenerationHandoff`,
  `releaseCompletionHold`.
- Socket/events: `GenerationFollow`, `followGenerationJob`, `JobChatView`, `applyGenerationEvent`,
  `releaseGenerationJob`, `detachGenerationJob`, `resyncAfterLocalWork`, `requestResync`, `dispatcher`.
- `src/ts/process/serverCommands.ts`: `prepareServerJob` is the shared local-job and remote-send preflight. At create,
  `kind` and a command job's `command.type` identify the action. `GenerationContext` always carries `input` as a string,
  empty when there is no input. `followJobToEnd` and `resumeServerJobs` own follow and recovery lifetimes. `jobChatView`
  and `attachChatRevision` name the job chat's view.
- `src/ts/network/handoff.ts`: local preferences, offers, acceptance, presence and manual requests; module contract,
  `replaceHandoffOffers`, `receiveHandoffOffer`, `setHandoffWork`, `connectedClients`, `handoffTargets`, `handOffJob`.
  `src/lib/Others/HandoffStatus.svelte` renders worker progress.
- `src/ts/network/preference.ts`: `preference`, a device-local value in `localStorage` that follows `storage` events
  (the handoff, remote host and send, and plugins-off-here keys). It imports only `svelte/store`, so `devicePlugins.ts`
  can use it while `handoff.ts` and `eventFeed.ts` import `devicePlugins.ts`.
- `src/ts/network/remoteHost.ts` receives command frames and runs or reloads the selected host. `receiveHostCommand`,
  `recoverHostCommands` and `requestHostReload` handle a command, its saved attempt and a requester's reload,
  respectively. See [remote host commands](#remote-host-commands).
- `src/ts/network/remoteSend.ts` owns the sender's `remoteSendEligible`, `sendChatRemotely` and
  `receiveRemoteCommandState`. `src/lib/Setting/Pages/Device/RemoteHostControls.svelte` edits the preferences.
  `src/lib/ChatScreens/RemoteSendMarker.svelte` shows the selected host's connection in the composer.
- `util/headlessHost.mjs` runs an unattended host on loopback. For its dialog handling, configuration and standing
  plugin grants, see [headless host](build-test-platforms.md#headless-host).

### Job channel

- `src/ts/network/jobChannel.ts`: dispatcher of notices, questions and tab callbacks; module header,
  `ChannelTransport.viewing`, `handleChannelEvent`, `runHook`, `runCallback`, `CallbackFailed` (failure mapping),
  `drainUi`, `endJobChannel`, `registeredHooks`, `replaySkippedListeners`. For a new call, see [Recipes](#recipes).

### Web Push

- `src/ts/network/pushNotifications.ts`: this browser's push lifecycle and page notifications; module header,
  `PushAvailability`, `PushBrowserState`, `pushBrowserState`, `startPushNotifications`, `reconcilePush`,
  `ensureSubscribed`, `enablePushOnThisBrowser`, `disablePushOnThisBrowser`, `dismissCompletionNotifications`,
  `showCompletionNotification`.
- `shared/notifications.ts`: completion text, tags and worker payload shared with the server; `completionNotification`,
  `completionNotificationTag`, `parseChatRoutePath`, `COMPLETION_NOTIFICATION_TITLE`, `NOTIFICATION_ICON`,
  `PUSH_REGISTRATION_REFRESH_MS`.
- `src/lib/Setting/Pages/Display/NotificationToggle.svelte` and `src/lib/Others/PushPrompt.svelte`: settings and
  one-time banner for enabling push on this browser.

## Flows

### Plugin fetch boundary

- Use `globalFetch` for a buffered result. An explicit local route sends qualifying local-network URLs through the
  proxy. Otherwise the buffered path selects direct, userscript, or proxy fetch. Use `fetchNative` for a streamed
  `Response` via userscript or direct fetch. It passes the caller's signal through and leaves the body unread.
- The plugin `nativeFetch` adapter in `src/ts/plugins/apiV3/v3.svelte.ts` defaults to GET and passes only method,
  headers, body, and signal to `fetchNative`. It uses the host-call signal unless the caller supplies one. Both plugin
  fetch adapters check the URL, and `risuFetch` sets `pluginFetch: true` on `globalFetch` to pass `risu-plugin-fetch: 1`
  to `/proxy2` and strip it from forwarded headers ([plugin sandbox](plugin-sandbox.md#invariants),
  [Proxy routes](self-host-server.md#proxy-routes)). See the adapter for header and body normalization.
- Plugin body interceptors are opt-in transport hooks. Configured request interception inserts prompt messages in the
  [LLM request layer](llm-requests.md#request-interception).

### Auxiliary credentials

- `auxFetch` waits for the resource flush first, bounded by `waitForResourceFlush`, for a stored profile and for every
  operation that reads the `secrets` record or a character TTS binding (`auxiliarySettingsOps`), then calls
  `awaitSecretWrites` for [queued credential writes](resource-sync.md#credential-writes) before dispatch. See its
  contract for profile routing, cancellation, and the refusal when the flush discards or refuses the settings a row
  reads, and [transport](resource-sync.md#transport) for the shared auth check.
- Any flushing call also refuses when that flush discarded an `llmSecrets/...` write: the flush drains the credential
  queue, so the later `awaitSecretWrites` alone would miss a refused named key and dispatch with the previous one.
- Restore fence: `auxFetch` sends the loaded epoch in `x-resource-epoch`. `auxOp` in `server/src/routes/proxy.ts` runs
  `auxAdmission` from `server/src/app.ts` synchronously after reading the body, before it reads stored records or
  dispatches. The tab routes only a 412 with `risu-aux-refusal: epoch` and an `EpochMismatch` body through
  `epochMismatch` (`src/ts/storage/resourceClient.ts`): the proxy strips that header from upstream answers, so an
  upstream's own 412 reaches the caller as an ordinary error answer.
- `AuxOpName` and `AUX_OPS` in `server/src/llm/auxOps.ts` name the operations, their tab callers, key placement and
  response reading. `planAuxOp` owns endpoint matching, key refusals and the character binding; the
  `server/src/routes/proxy.ts` header owns redaction and the credential-echo checks. The stored records the rows read
  are under [LLM requests](llm-credentials.md#credentials).
- The `secrets` callers decide keyed or keyless only through `auxSecretSet` (`src/ts/storage/auxSecrets.ts`), which
  reads the masked `secrets` status with queued writes applied (a whitespace-only key counts as not set). A keyed
  request goes through `auxFetch`/`auxFetchJson` with no key; a keyless one keeps `globalFetch`/`fetchNative` and its
  local-network behavior. WaveSpeed's `outputs[0]` download stays in the tab without a key.
- Stored-target rows (`AUX_OPS` rows with a `target`) and their tab callers build the endpoint with the same
  `shared/auxTargets.ts` resolvers ([LLM requests](llm-credentials.md#credentials)). A tab URL stale against the stored
  settings is refused with 400, shown as the provider error. The server reaches the endpoint from its own network
  ([LLM credentials limitations](llm-credentials.md#limitations)).
- `openai-tts-character` is the one row with a character: `auxFetch` sends the URI-encoded id in `risu-aux-character`,
  and the server uses that character's enabled stored config and named credential, refusing a missing or empty binding.
- OpenAI TTS with a custom URL, a stored global key, and no character binding alerts `ttsCustomUrlNeedsKey` in
  `src/ts/process/tts.ts`. With neither key it keeps the keyless transport.

### Server upgrade notice

- The feed's same-epoch `hello` passes its `build` to `noteServerBuild` (`src/ts/network/eventFeed.ts`); a
  different-epoch hello halts before it. The server sends the served client's build id
  ([live-update hello](live-update-feed.md#live-update-hello)); a hello without one changes nothing.
- `noteServerBuild` compares it with this bundle's `formatBuildId(buildInfo)`. A bundle without a build id takes the
  first hello's build as a silent baseline. A matching build clears the notice; a dismissed build stays hidden until a
  different one arrives.
- `src/lib/Others/ReloadNotice.svelte` renders the notice with a reload button
  ([terminal and reload notices](global-api.md#terminal-and-reload-notices)).

### Job recovery

- Boot resumes saved jobs through `resumeServerJobs` / `followJobToEnd` (`src/ts/process/serverCommands.ts`). Their
  contracts cover recovery, roles, warnings and late listeners. Control-response 412s reach the resource client's
  `epochMismatch` and resource sync's restore halt.
- The follow loads the chat as a window unless a tab plugin could run during the job (`loadJobTarget`). `followOnce`
  passes the tab's view (`jobChatView`) with the held revision sampled in the same tick (`attachChatRevision`):
  `chatView=full` for a complete mirror or a plugin-capable tab, else `chatView=tail` with the omitted metadata and, for
  a window reaching the newest row, its first row and revision. `shared/jobs.ts` lists the socket flags.
- The server skips the attach's chat frame when that revision equals the stored one and the job has no generated rows
  beyond it (`attachChat`); otherwise it sends a patch or its snapshot, whole or a `chatWindow`
  ([job chat](server-generation.md#job-chat-and-barriers)). Every `resync` carries the view recomputed then. A
  `chatWindow` that installs as `"mismatch"` asks again, and `"busy"` waits for local work
  ([job hydration](chat-store.md#job-hydration)).
- See `resyncAfterLocalWork` in `generationJobs.ts` for recovery after local work blocks job hydration.
- `readChatGeneration` treats a 200 `null` or a legacy 404 as an idle slot. With acceptance off, a matching
  [feed entry](live-updates.md#feed-connection) naming another creator rules out an untargeted absent offer without a
  read. Handoff still checks the current slot's `owned` bit before claiming an unsaved job, since an offer can beat the
  create acknowledgement. Stop of another tab's generation uses `stopChatGeneration` to fence cancellation by the
  confirmed job id.
- `handoff.ts` holds plugin work through `pluginsStarted` and takeover; the follow holds it through attach and, when
  needed, terminal application and late listeners.
- While a plugin is withheld here, `handoff.ts` claims only offers of jobs this tab created (addressed to it, or
  `absent`), rechecked before the takeover, and `registration` sends `worker: false`. A change of the withheld plugins
  raises `acceptanceRevision`, evaluates the offers again and registers again (`eventFeed.ts`).
- The feed's first matching hello calls `recoverHostCommands` even with host mode off: a saved send or `plugins` reload
  reports `uncertain` before the same id can be read again, a saved `page` reload reports `done` after the boot's plugin
  load, independently of resumed jobs and plugin idleness. Other epochs are discarded.

### Remote host commands

- The host advertises `hostMode` on the live-update feed. `receiveHostCommand` reads the body through the
  [authenticated relay](self-host-server.md#remote-command-routes). A send pins and selects the target chat and holds
  plugin work through startup and the send. `runHostCommand` passes the sender's ids, original draft, lore-stop flag and
  action fields to `sendChat` with `localOnly` and `noHandoffPreference`.
- `runHostCommand` checks `canSelectCharacter` and chat availability before and after plugin startup, before pinning or
  selecting. A send gets `pluginsOff` in safe boot, and while a plugin is
  [withheld here](plugin-sandbox.md#off-on-this-device), checked at the same two points. Missing owners, archived
  groups, and missing, trashed or known-absent chats give `chatMissing` on the first attempt. A pre-send dynamic
  `import()` failure refuses a first attempt with `unsupported`. Any read marked `attempted` reports `uncertain` on
  refusal.
- `jobChannel.ts` suppresses TTS and page notification notices while the tab is in host mode.
  `prepareHostCompletionHold` takes a mutation mark before a local or relayed host send when notifications are enabled
  and a running v3 plugin opted in. The send passes `context.completionHoldMs` for a
  [server push hold](server-generation.md#completion-holds).
- A settled failure can release the hold immediately. After a relayed send the host queues its terminal report first. On
  success it waits for opted-in plugins to go quiet, then flushes the marked work. Activity during the flush starts
  another quiet period. A failed or lossy flush waits until the cap. The background wait acquires no chat pin or
  plugin-work hold, so a plugin calling `sendChat` can finish. An uncertain send or epoch change leaves release to the
  server deadline.
- `requestHostReload` polls HTTP status for one outcome. A plugins-only reload waits for
  [deferred reload](plugin-sandbox.md#deferred-reload). A confirmed page reload saves its attempt before navigating and
  reports the next boot's plugin load outcome. If it cannot save the attempt, it reports `notReloaded`.
  [Job recovery](#job-recovery) covers replay after reload.

### Remote send

- `runSend` (`src/ts/process/index.svelte.ts`) checks `remoteSendEligible` after `beginLocalSend`. That reservation
  covers the remote wait and any fallback. In `src/lib/ChatScreens/DefaultChatScreen.svelte`, `sendChatMain` passes the
  draft's ids for a Send with input and creates a fresh request id for an empty Send, an anchored Continue without input
  or an in-place reroll. Unanchored empty Continue and removal rerolls stay local.
- The adapter pins the chat, runs `prepareServerJob` (the job preflight of `serverCommands.ts`), and posts the command
  with the request id as its id (`uncertain` when the send is marked `requestUncertain`); a retry goes to the host it
  went to while that host stays connected.
- `prepareServerJob` checks the chat's binding before saving and rechecks for an archived owner after loading the chat.
  The sender's relay preflight starts no [plugin chat instances](plugin-chat-instances.md#creation-and-binding). The
  host runs the local job preflight.
- Each preflight flush wait ends on Stop or after 30 seconds (`waitForSendFlush` in `serverCommands.ts`, using
  `waitForResourceFlush`): before a local job, before the relay post, and on the receiving host. A stale chat refresh
  can require another flush. A pre-dispatch refusal preserves earlier request uncertainty and leaves the shared write
  running.
- Command jobs use the same preflight and show their own save-timeout message. See `waitForResourceFlush` in
  `src/ts/storage/resourceFlushWait.ts` and [flushResources](resource-sync.md#flushresources) for the caller wait and
  the save loop's retry.
- A Continue without input names the [last eligible reply](chat-pipeline.md#send) in `continueMessageId`. A message that
  lands before the host runs cannot redirect it. A Continue with input omits the target and its job appends and
  continues the user message. An empty Send, Continue or reroll is never retried under its request id (each press is a
  new command, as locally); the adapter forgets such a command at its end.
- The relay rejects send fields that would have no effect, so they cannot alter retry identity. See `parsePost` in
  `server/src/routes/remoteCommands.ts` and [remote-command routes](self-host-server.md#remote-command-routes).
- The composer waits for a connecting feed's hello before choosing an in-place reroll (`awaitServerRerollsInPlace`). See
  [reroll](chat-pipeline.md#reroll) for the capability check and target revalidation.
- The removal reroll stays local: its bundle history cannot be kept through a host. An uncertain end leaves the host's
  later replies unrecorded, so Undo loses the removed bundle; Undo (`rerollHistory.back`) has no settlement guard while
  the host's job may still write; and a host `busy` refusal is settled without `blockedChats`, so restoration could
  write the removed replies beside the host's other send.
- The waiter is installed before the post. Any frame restarts the poll backoff. A `done` frame queues one coalesced
  status read and an `uncertain` frame a fresh one; the relay's refused, expired, cancelled or forgotten frame settles
  the wait without a read. Status is also read after each hello and on a poll every `REMOTE_COMMAND_PICKUP_MS`, backing
  off to 120 s while `liveFeedCurrent()`. The post's own open answer is never an outcome, and a re-posted `uncertain`
  without a frame ends uncertain after `REMOTE_COMMAND_PICKUP_MS`. An `uncertain` ends the send; a later result is
  ignored.
- A definite relay refusal can fall back to `sendChatOnServer` with the same ids when fallback is on and the request has
  no earlier uncertainty. Otherwise it shows the reason. While a plugin is withheld here it never falls back, whatever
  the preference, and the toast adds that this device did not send it. A marked send or `commandChanged` keeps its
  uncertainty. See `waitForHost` for relay status classification.
- A successful host send reports its terminal `chatRevision` through `sendChat.onEnd`. The sender skips
  `readRecoveringChat` when the feed is current and the loaded, idle chat holds that revision or a newer one of the same
  incarnation through the tail. A missing revision, an older host, a pending change, Stop or an uncertain or failed
  result keeps the recovery read.
- The host forwards `sendChat.onEnd`'s `outcome` in `RemoteSendResult`. A missing or unrecognized value leaves the send
  uncertain, even if the relay says `done`.
- With a host result, the sender groups fresh notices in one toast. On failure it returns `loreStop` to the caller or
  shows fresh errors. It uses the "shown on the host" line only when the host flags it and sends no errors. Reports are
  deduplicated within the command. A failed result and failed read keep the request uncertain.
- Uncertain: an `uncertain` state, `forgotten`, a status of `unknownCommand`, a post or status read without an answer,
  `cancelled` without a Stop, or the host absent from presence for 60 s.
- Stop after the post: the relay cancel (its answer is not read) and, at once, `sendChatOnServer` with the aborted
  signal, `requestUncertain` and a discarded `reports` sink, which cancels the generation by request id
  (`cancelGenerationRequest`) and creates nothing. A settled answer ends the send; otherwise it waits for the host's
  closed state. A stopped send never falls back and shows no host report.
- Stop also cancels an earlier uncertain attempt during preflight, before the retry posts a command.

### Job callbacks

- When `presetChain` selects a prompt preset, callbacks after the input stage carry the pick in `targets.presetId`. It
  belongs to the job. The tab's selection and the chat's binding stay unchanged.
- The send guard in `src/ts/process/request/request.ts` reads `channelCallTargets` using the captured
  `PluginCallContext.channelCall`. Cancellation and the live lookup govern whether a captured context still applies.
- `runHook` and `runChatOutputListeners` read live hooks. Replacers, edit hooks and listeners use
  `jobHooks(kind, jobId)`; jobs without a binding use main instances. See
  [creation and binding](plugin-chat-instances.md#creation-and-binding) for startup, which creates qualify, and how long
  the binding lasts.
- Job script callbacks run `editinput`, `editprocess` and `editoutput`. `registeredHooks` also lists `editdisplay` for
  [OOC routing](plugin-sandbox.md#where-plugin-hooks-apply). Display handlers run in a
  [transform continuation](cbs-rendering/transforms.md#display-transform).
- `barrier` waits for the resource flush before checking hydration receipts. `runCallback` starts the scoped flush even
  when the hook throws. Both waits use `waitForResourceFlush` with the callback's abort signal. A timeout fails the
  barrier and leaves the write running. The socket asks for `records=receipt`, so `barrier` reads any listed record
  other than the job chat that it does not hold in one `readRefs` batch bounded by `BARRIER_READ_DEADLINE_MS`; an epoch
  change fails it. See [callback hydration](chat-store.md#callback-hydration) for the windowed receipt recovery.
- `endJobChannel` drops a terminal or gone job's answers and stream snapshots. Detaching from a running job keeps the
  bounded replay cache. When replaying a finished provider stream with sequenced chunks, the tab sends the final text
  before the cached success so the server can recover a missing chunk without running the provider again.
- `followLifecycle` calls `replaySkippedListeners` only once it holds the terminal revision, reading the chat first when
  necessary. The late-replay recipient sees the skipped text-hook warning. Only the creator sees a warning for a
  delivered listener whose outcome was missed. See [generation channels](server-generation.md#generation-channels).
- `runChatOutputListeners` builds the plugin's indices from visible characters and active chats, omitting archived
  groups and trashed chats. It treats a missing chat or speaker as a hook failure. Each listener gets its own copies in
  current order. `withChatOutputChats` reads unloaded speaker histories through the
  [plugin cache](plugin-data-access.md#state). A stale feed, pending UI settings or unsaved work on an unloaded chat
  sends the read through the pinned mirror. Listeners share the callback's flush, so earlier edits are visible without
  an intervening save.
- In host mode `imggen` answers false after the barrier. Its display would be hidden on the host. Inlay callbacks still
  generate and store the images used by the reply.
- `generateImage`, `imggen` and the `chatOutput` listeners' speaker copy read the job chat's own character under the
  card that chat uses (`callbackCharacter`, over the callback's `targets.chatRef`), so a chat pinned to a
  [character version](persistence.md#character-versions) generates and reaches its listeners with its snapshot's card. A
  snapshot that is gone fails the callback as `hook`. Any other character is its stored record, and the `tts` notice
  keeps the stored record, whose speech settings are the head's.
- `registeredHooks` adds `pluginsWithheld: true` while `pluginsWithheldHere()` holds and omits it otherwise;
  `parseGenerationHooks` refuses a value that is not a boolean. The server then refuses the job's model requests that
  take plugin hooks ([command jobs](scripts-triggers.md#command-jobs)). The flag is the creating tab's state at create:
  a handoff, a replay under the same request id and a resume after a reload keep it.

### Push delivery

- `src/ts/bootstrap.ts` calls `startPushNotifications` after `startRouter`. The worker sends `risu-push-completion` to
  pages before display. The client checks the route with `parseChatRoutePath` and the optional revision with
  `parseRevisionToken`. Boot wires `onCompletionPush` to `refreshChatAfterPush`. A local follow or a non-stale chat
  already at or beyond that revision skips the read. Other held chats use the recovery read.
- The runner's final write adds its revision to the pending push with `stampCompletionRevision`. A push serialized
  earlier (during an image callback, for example) or without room for the revision keeps the original payload. Missing,
  malformed and cross-epoch revisions cannot skip a recovery read.
- `completionNotificationTag` in `shared/notifications.ts` keys shown notices by chat. `completionTopic` in
  `server/src/push/pushService.ts` uses the same chat hash to replace that chat's undelivered push.
- For a [completion hold](server-generation.md#completion-holds), the host's `releaseCompletionHold` sends the request
  id to `POST /api/generations/completion-release`. The server's hold deadline covers a release that does not arrive.
- The client cannot inspect the server's subscription list. An identical subscription removed after delivery 404/410 or
  the 50-entry cap returns at the first eligible sync after the `risu-push-registered` stamp is 24 h old, or by turning
  this browser off and on.
- `NotificationToggle.svelte` and the one-time `PushPrompt.svelte` banner call `enablePushOnThisBrowser` directly from
  the click, so permission is requested before any queue or lock wait. They show `pushNotifications.failed` if enable
  returns an error through `pushBrowserState`.
- A browser unsubscribe failure is shown in settings and retried on the next eligible sync. A failed server DELETE is
  recorded separately for retry. See `disablePushOnThisBrowser`, `flushPendingUnsubscribe` and `flushPendingRemoval`.
- `requestPush` bounds each HTTP operation after sign-in. The `risu-push` lock also spans browser calls, whose waits
  have their own rules. See `loadServerKey`, `removeOnServer` and `ensureSubscribed` for the 30 s request bounds and
  recovery. A failed key read never replaces a subscription made for a different key.
- Enable, disable and sync serialize across tabs with Web Locks. On browsers with only a per-tab queue,
  `ensureSubscribed` rechecks opt-out after `subscribe`. If another tab opted out during the wait, it tries to
  unsubscribe and skips server registration.

## State

- `eventFeed.ts` supplies the server's offers and presence to `handoff.ts`. The default device name is browser and OS
  (`clientName`), and the same name is used for worker and host discovery. Device-local preferences hold `hostMode`, the
  sender's host name and local fallback choice. `serverCommands.ts` owns follow roles and lifetime.
- The relay holds command state. `remoteHost.ts` saves the read attempt in `sessionStorage` under
  `risu-remote-host-commands` before a send or reload. Reports use the client id of that read so a page that gets a new
  id on reload can still report the attempt. See `SavedCommand`, `prepareReport` and `pumpReports` for storage and
  cleanup.
- `hostCommandLog` is the lock screen's view of host command states. See `noteHostCommand` for its retention.
- `pushBrowserState` is the tab's view, backed by the browser subscription and local opt-out. The synced notification
  setting gates sending and automatic registration. `risu-push-registered` records evidence of a recent PUT.
- `applyGenerationEvent` mirrors the server's presentation stage in `src/ts/process/jobStages.ts` for the composer.
- `getFetchLogs` exposes the live `fetchLog` array to the popup's "This tab" view. The v3 API's `getFetchLogs` returns a
  permission-gated projection. All writes go through `writeFetchLog`, whose comment and `FETCH_LOG_MAX_*` constants
  define in-place retention. `shared/logRedaction.ts` redacts headers, bodies and URL credentials. Server request logs
  share the header and URL helpers.
- The `log` events of `/api/llm/request` supply redacted provider entries to the tab list via `appendFetchLog`.

## Coupling

- Job client and channel: `shared/jobs.ts` is the message contract. The server job, the channel, and call dispatch
  (`server/src/jobs/channel.ts`) are in [server generation](server-generation.md#generation-channels); plugin hooks and
  the API a plugin sees are in [plugins](plugin-sandbox.md).
- [Diagnostics](diagnostics.md) owns the durable request history, viewer, browser collector, reports and support
  sharing, including job timing and the opt-in traffic meter that counts job socket frames at send and receive.

## Invariants

- Route outbound tab requests through `globalFetch` or `fetchNative` so their routing and logs apply. Use `auxFetch`
  with a `server/src/llm/auxOps.ts` row for a stored LLM or auxiliary service credential, which stays on the server. A
  request with no stored key keeps `globalFetch`/`fetchNative`.
- Preserve proxy authentication. See [Proxying](self-host-server.md#proxying) and the `server/src/routes/proxy.ts`
  contract for the relay's target rules.
- The job channel's rules (UI order, the barrier, one root callback) are in the `jobChannel.ts` header; its failure
  classes are under [Job channel](#job-channel).

## Recipes

- For a new remote action, change `shared/remoteCommands.ts`, the
  [HTTP relay](self-host-server.md#remote-command-routes), and both tab adapters. Check replay identity, older hosts'
  declared action support, cancellation and fallback under uncertainty. Exercise `remoteSend.test.ts` and
  `remoteHost.test.ts` from both ends.
- Change network routing:
  1. Edit `globalFetch`, `fetchWithProxy`, and `fetchNative`.
  2. Update `server/src/routes/proxy.ts` if the contract changes.
  3. Verify direct, proxied, local-network, abort, and timeout behavior.
- Add a job call (`shared/jobs.ts`; client `jobChannel.ts`; server `server/src/jobs/channel.ts`). A callback needs
  `CallbackPayloads` (the keys define `CallbackName`), `runHook` and `hasHook`. A plugin hook also needs
  `GenerationHooks`, `NO_GENERATION_HOOKS`, `registeredHooks`, and `parseGenerationHooks`. A notice needs
  `GenerationNotice` and `applyEffect`, or `showNotice` with `QUEUED_NOTICES`, and `MODAL_NOTICES` if modal. A question
  needs `GenerationQuestion` and `ask`.

## Tests

- Vitest:
  `pnpm --silent test:agent src/ts/network src/ts/globalApiNativeFetch.test.ts src/ts/process/serverCommands*.test.ts shared/tests/{notifications,localNetwork}.test.ts`.
  Slow: none in this selection.
- `jobChannel.test.ts` covers notices, questions and memory progress. `jobChannel.callbacks.test.ts` covers callback
  dispatch and cancellation, and `jobChannel.callbackHandlers.test.ts` covers reply-tail, selected-chat and provider
  handlers. The split suites share the doubles in `src/ts/network/tests/jobChannelHarness.ts` and
  `src/ts/network/tests/jobChannelMocks.ts`. `jobChannelBarrier.test.ts` runs the barrier over the real stores and an
  in-memory server resource store, windowed receipts included. `e2e/transformAndWindowedSeam.spec.ts` checks windowed
  job sockets in a browser.
- Tab request-log retention: run `src/ts/globalApiRetention.test.ts`, included in the
  [assets test command](assets.md#tests).
- `generationJobsPluginWork.test.ts` uses `FakeSocket` to deliver job events and fake timers to advance retries.
- `src/ts/network/tests/generationJobsMock.ts` is the job transport double; see
  [mock factories](test-harness.md#mock-factories).
- `src/ts/network/serverUpdateNotice.test.ts` stubs `__RISU_BUILD__` before each fresh import to cover comparison,
  baseline and dismissal with known and unknown bundle builds.
- `pushNotifications.test.ts` uses `fakeSubscription` to control subscription and endpoint behavior and
  `FakeNotification` to control permission and page notices.
- Browser checks: [job protocol, handoff and headless host probes](playwright-harness.md#check-and-measurement-scripts)
  exercise real v3 callbacks and Remote Host outside the Playwright suite. `e2e/multiClientGeneration.spec.ts` covers
  reply hydration and write locks across clients.
- Not tested: the full `globalFetch` route-precedence matrix across explicit routing, user preference and userscript
  availability. See `src/ts/globalApiNativeFetch.test.ts` for existing coverage.
- Not tested: which worker `navigator.serviceWorker.ready` supplies during an upgrade in a real browser.
- Not tested: `callbackCharacter` in `jobChannel.ts` for a chat pinned to a character version (image callbacks and the
  `chatOutput` speaker copy).

## Known Hazards

### Limitations

- A binary auxiliary row (speech or image media) whose upstream echoes the stored credential inside a body labeled
  `audio/*`, `image/*`, or `application/octet-stream` streams it to the tab unchecked: buffering every media answer to
  scan it would delay playback. JSON, text, and XML labels on those rows are checked. Decision: owner, 2026-12-03
  (runtime seam audit, D1).
- Saved work can name an archived group chat at boot resumption, handoff, completion push refresh or Retry of a held
  write. The refused-data banner offers Export and Discard for that write in place of Open. Decision: owner, 2026-11-23.
- A plugin hook already inside `invokeHook` can outlast cancellation. The tab skips later hooks and holds its callback
  lane until the running hook settles. The scoped flush starts even after cancellation, which ends the wait for its
  acknowledgement. Decision: RisuNest Small Wins D4 and Per-Chat Send D1, [archive](../archived-plan/README.md).
- A `provider` callback (a plugin provider model of a server job) is the tab's outstanding callback for as long as its
  stream is read. The server sends no other root callback of this tab meanwhile, and one that arrives anyway is refused
  ("A callback may run only inside the outstanding one"). Decision: Per-Chat Send D1,
  [archive](../archived-plan/README.md).
- A cancelled hook that never settles keeps refusing roots (and plugin `sendChat`) until the page reloads. The server
  stops holding its lane `CANCELLED_CALLBACK_DRAIN_MS` after the cancel, so a later job's root callback is then refused
  rather than queued forever. Decision: Per-Chat Send D1, [archive](../archived-plan/README.md).
- `pluginsWithheld` is taken when the job is created. A job created with no plugin withheld keeps running without the
  flag after its tab reloads with one withheld or turns one off here; its callbacks follow the missing-hook rules. A
  server that predates the field drops it and refuses none of the job's requests. Decision: Per-Device Plugin Off plan
  (Limitations), owner 2026-12-06.
- A plugin-capable tab (`jobNeedsFullHistory`) loads the job chat whole with `chatView=full`, and chats other than the
  job's target stay whole on the socket and in barrier reads. Decision: Windowed Chat Completion (Limitations).
- A tab duplicated between `pagehide` and the next page's claim can share the released job owner id. A killed tab
  without `pagehide` or `wasDiscarded` mints a new id on return and loses saved job recovery. Decision: U1,
  [audit](../reports/audits/finished-plans/job-protocol-2026-10-29.md).
- A remote send ends uncertain whenever its state cannot be established (a status read that races the post, the sender's
  own feed down for 60 s, a host result after the end). The draft keeps its ids and the next Send re-posts the command.
  A Stop whose chat has left the list sends no generation cancel. Decision: Remote Host plan (slice 4).
- A host whose command read reached the relay but whose answer was lost runs nothing and reports nothing: the command
  stays `delivered` until the host's next registration notifies it again. Decision: Remote Host plan (slice 3).
- A notification click whose route is `/` (a payload without a chat route, `safeRoute` in `public/sw.js`) focuses an
  existing window or opens `/` if none exists. Decision: Web Push (`e148f7276`, [archive](../archived-plan/README.md));
  Found Issues Clearance (owner, 2026-11-09).
- A remote command's attempt is kept in the host tab's `sessionStorage` (`remoteHost.ts`). The headless host's own
  restarts (a crashed or closed page, a failed load, a dialog it cannot dismiss, the plugins-off reload) open a new tab
  (`util/headlessHost.mjs` `openPage`) with no record and a new client id: the requesting device shows "no answer" after
  two minutes, and the relay keeps the entry until it drops it. A remote "Reload page" keeps the tab. No chat data is
  lost. Decision: owner, 2026-11-21 (found-issues review): rare, and a fix changes where attempts are stored.
- A push request delayed in transit past its bound can land after a newer opposite request for the same endpoint: a
  stale registration is removed at the push service's first 404 or 410, and a stale removal lasts until the next
  registration (at most 24 h). The browser's own `subscribe` step has no bound. Decision: Bounded Client Waits D9,
  [archive](../archived-plan/README.md).

### Gotchas

- An unloaded provider fails its `provider` callback, so the server reports the request as
  `Plugin Error from <provider>: ...`, not as the unknown-plugin message.
