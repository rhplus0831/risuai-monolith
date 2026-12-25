# Network and Jobs: Fetch Routing, Aux Fetch, Generation Job Client, Job Channel, Web Push

## Scope

Use this guide for tab fetch routing and logs, auxiliary credentials, job sockets, device handoff, remote send, Web Push
and upgrade notices. A handoff transfers browser callbacks on an existing job. A remote send asks another browser to
start the send and handle its callbacks.

- [Live updates](live-updates.md) owns feed progress in observing tabs, [chat store](chat-store.md#callback-hydration)
  hydration in `src/ts/network/jobChannel.ts` and [LLM requests](llm-requests.md) provider calls and prompt
  interception.
- [Self-host server](self-host-server.md) owns the proxy and relay routes, [assets](assets.md) asset transport and
  [global API](global-api.md) the notice UI.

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
  `ChatBindingRefusedError`, `ChatLoreOverrideOrphanedError`, `CharacterVersionGoneError`, `cancelGenerationRequest`,
  `readGenerationJob`, `abortGenerationJob`, `readChatGeneration`, `stopChatGeneration`, `takeoverGenerationJob`,
  `requestGenerationHandoff`, `releaseCompletionHold`.
- Socket/events: `GenerationFollow`, `followGenerationJob`, `JobChatView`, `applyGenerationEvent`,
  `releaseGenerationJob`, `detachGenerationJob`, `resyncAfterLocalWork`, `requestResync`, `dispatcher`.
- `src/ts/process/serverCommands.ts` shares `prepareServerJob` between local jobs and remote sends. At create, `kind`
  and a command's `command.type` identify the action. `GenerationContext.input` is a string, empty without input. See
  `runPinnedServerJob` for refusals and `followJobToEnd` and `resumeServerJobs` for [recovery](#job-recovery).
- `src/ts/network/handoff.ts`: local preferences, offers, acceptance, presence and manual requests; module contract,
  `replaceHandoffOffers`, `receiveHandoffOffer`, `setHandoffWork`, `connectedClients`, `handoffTargets`, `handOffJob`.
  `src/lib/Others/HandoffStatus.svelte` renders worker progress.
- `src/ts/network/preference.ts` shares device settings through `localStorage` and `storage` events. Keep `preference`
  dependent only on `svelte/store` to avoid cycles with `devicePlugins.ts`, `handoff.ts` and `eventFeed.ts`.
- `src/ts/network/remoteHost.ts` runs [host commands](#remote-host-commands) and recovers attempts.
- `src/ts/network/remoteSend.ts` handles eligibility, dispatch and frame reconciliation (`remoteSendEligible`,
  `sendChatRemotely`, `receiveRemoteCommandState`). `src/lib/Setting/Pages/Device/RemoteHostControls.svelte` edits
  preferences. `src/lib/ChatScreens/RemoteSendMarker.svelte` shows host presence or `feedConnecting` and opens Device
  Link.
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

- `globalFetch` buffers results. A qualifying local route takes the proxy. Otherwise the client selects direct,
  userscript or proxy fetch. `fetchNative` streams an unread `Response` via userscript or direct fetch with the caller's
  signal.
- Both plugin adapters in `src/ts/plugins/apiV3/v3.svelte.ts` check URLs and host consent. `nativeFetch` defaults to GET
  and forwards only the normalized method, headers, body and signal. Both default to the host-call signal and refuse
  once the instance is unloading. `risuFetch` sets `pluginFetch: true` on `globalFetch` for the outer
  `risu-plugin-fetch: 1` header on `/proxy2`. The client strips this header from forwarded headers. See
  [plugin sandbox](plugin-sandbox.md#invariants) and [proxy routes](self-host-server.md#proxy-routes).
- Body interceptors are opt-in transport hooks. [Request interception](llm-requests.md#request-interception) inserts
  prompt messages.

### Auxiliary credentials

- A stored profile or an `auxiliarySettingsOps` row first waits for `waitForResourceFlush`. Check that result for
  discarded `llmSecrets/...` writes, since the flush drains the queue. Then every `auxFetch` calls `awaitSecretWrites`
  for [queued writes](resource-sync.md#credential-writes). Its source contract covers cancellation, settings refusals
  and profile routing. See [transport](resource-sync.md#transport) for auth.
- `auxFetch` sends `x-resource-epoch`. After reading the body, `auxOp` in `server/src/routes/proxy.ts` runs
  `auxAdmission` from `server/src/app.ts` synchronously before reading records or dispatching. Only a 412 with
  `risu-aux-refusal: epoch` and an `EpochMismatch` body triggers `epochMismatch` in `src/ts/storage/resourceClient.ts`.
  The proxy strips that header from upstream answers.
- See `AuxOpName`, `AUX_OPS` and `planAuxOp` in `server/src/llm/auxOps.ts` for callers, keys, targets and refusals, the
  proxy header for response checks and [LLM credentials](llm-credentials.md#credentials) for stored records. Both sides
  resolve a row's `target` with `shared/auxTargets.ts`. A stale URL yields provider error 400. The server connects from
  [its own network](llm-credentials.md#limitations).
- For `secrets`, use `auxSecretSet` in `src/ts/storage/auxSecrets.ts` (masked status plus pending writes, blank counts
  as missing). Keyed calls use `auxFetch` or `auxFetchJson` without a key in the tab. Keyless calls keep `globalFetch`
  or `fetchNative` routing. WaveSpeed downloads `outputs[0]` without a key.
- Only `openai-tts-character` uses `risu-aux-character` (URI-encoded id). It requires enabled stored config and a named
  credential. For a custom URL without that binding, `src/ts/process/tts.ts` alerts `ttsCustomUrlNeedsKey` if a global
  key is set. Otherwise it uses keyless transport.

### Server upgrade notice

- On a same-epoch `hello`, `src/ts/network/eventFeed.ts` passes the
  [served build](live-update-feed.md#live-update-hello) to `noteServerBuild`. An absent build changes nothing. An epoch
  mismatch halts earlier.
- A build differing from `formatBuildId(buildInfo)` prompts a reload in
  [ReloadNotice.svelte](global-api.md#terminal-and-reload-notices) (`src/lib/Others/ReloadNotice.svelte`). A match
  clears the notice and dismissal. With no bundle id, the first build supplies a silent baseline. Returning to that
  baseline clears the notice but keeps the dismissed build hidden.
- The [headless host](build-test-platforms.md#headless-host) reads `data-server-update-notice` and clicks reload once
  idle with plugins on. Preserve the markup it queries in `util/headlessHost.mjs`.

### Job recovery

- Boot runs `resumeServerJobs` in `src/ts/process/serverCommands.ts`. See `followJobToEnd` for roles, recovery and
  warnings. Control-response 412s reach `epochMismatch` and halt saving.
- `loadJobTarget` loads a window unless a plugin could run. In `followOnce`, `jobChatView` and `attachChatRevision`
  sample view and revision together. `chatView=full` covers complete mirrors and plugin-capable tabs. `chatView=tail`
  names omitted metadata and, only for a live tail, the first row and revision (socket flags in `shared/jobs.ts`).
- `attachChat` can skip the frame for a matching revision with no extra generated rows. A tail must also have a valid
  first row. Otherwise expect a patch or snapshot, whole or `chatWindow`
  ([server rules](server-generation.md#job-chat-and-barriers)). A window `"mismatch"` requests `resync` with the current
  view. `"busy"` waits for local work via `resyncAfterLocalWork` in `generationJobs.ts`
  ([job hydration](chat-store.md#job-hydration)). A missing chunk base requires only `resyncReply`.
- `readChatGeneration` treats 200 `null` and legacy 404 as idle. With acceptance off, a matching foreign
  [feed entry](live-updates.md#feed-connection) rules out an untargeted absent offer. Otherwise, claiming an unsaved job
  checks the slot's `owned` bit because offers can precede create acknowledgement. `stopChatGeneration` requires the
  confirmed job id.
- `handoff.ts` holds plugin work across `pluginsStarted` and takeover, then the follow holds it through attach and any
  terminal replay. While a plugin is [withheld](plugin-sandbox.md#off-on-this-device), only this tab's own jobs
  (addressed here or absent) qualify. Recheck before takeover. Withholding changes raise `acceptanceRevision`,
  re-evaluate offers and refresh `registration` (`worker: false` while withheld).
- The first matching hello calls `recoverHostCommands` even with host mode off. Saved sends and `plugins` reloads report
  `uncertain` before the same id can run again. A saved `page` reload reports `done` after boot plugin load, independent
  of resumed jobs and plugin idleness. Other epochs are discarded.

### Remote host commands

- The feed advertises `hostMode`. A frame wakes `receiveHostCommand`, which reads the body through the
  [authenticated relay](self-host-server.md#remote-command-routes).
- `runHostCommand` checks `canSelectCharacter`, chat availability and
  [withheld plugins](plugin-sandbox.md#off-on-this-device) before and after plugin startup. Missing or trashed owners,
  archived groups and missing, trashed or known-absent chats give `chatMissing`. Withholding or safe boot disabling
  plugins gives `pluginsOff`. A first attempt gets `busy` if the host already has a send in that chat. A recognized
  pre-send dynamic import failure gives `unsupported`. Refusals after `attempted` report `uncertain`.
- The host holds plugin work through startup and send, pins and selects the chat, then calls `sendChat` with
  `localOnly`, `noHandoffPreference` and the sender's ids, input, `inputOriginal`, lore-stop flag and action fields.
  Host mode suppresses TTS and page notices in `jobChannel.ts`.
- With notifications enabled and a running v3 plugin opted in, `prepareHostCompletionHold` marks mutations before local
  or relayed sends. `context.completionHoldMs` requests a [push hold](server-generation.md#completion-holds). Queue the
  relay report before release. Settled failures can release immediately. Uncertain sends and epoch changes leave release
  to the server deadline.
- Success waits in the background for opted-in plugins to go quiet, then flushes the marked work. Activity during the
  flush restarts the wait. A failed or lossy flush waits until the cap. Keep the wait free of chat pins and plugin-work
  holds so a plugin's `sendChat` can finish.
- `requestHostReload` polls HTTP status for up to two minutes. Timeout leaves the command alone. A plugins-only request
  waits for [deferred reload](plugin-sandbox.md#deferred-reload). Page reload must save the attempt before navigating or
  report `notReloaded`. It also stays, with the reason `unsavedWork`, while only that page holds some work. What a
  plugin writes during a complete save does not keep it (`reloadUnattended`). See [job recovery](#job-recovery) for the
  outcome.

### Remote send

- `runSend` in `src/ts/process/index.svelte.ts` checks `remoteSendEligible` after `beginLocalSend`. The reservation
  covers the remote wait and fallback. In `src/lib/ChatScreens/DefaultChatScreen.svelte`, `sendChatMain` passes the
  draft's ids for input and creates a fresh request id for an empty Send, anchored empty Continue or in-place reroll.
  Unanchored empty Continue and removal rerolls stay local.
- Empty Continue targets the [last eligible reply](chat-pipeline.md#send) by `continueMessageId`, so a later message
  cannot redirect it. Continue with input appends and continues the user message without a target. Only ordinary sends
  with input retain retry state. See [reroll](chat-pipeline.md#reroll) for the hello wait (`awaitServerRerollsInPlace`)
  and target revalidation.
- Keep removal rerolls local. An uncertain end loses Undo's record of later replies, `rerollHistory.back` can race the
  host's write, and a settled host `busy` refusal lacks `blockedChats`, risking restoration beside another send.
- The adapter pins the chat and runs `prepareServerJob` without starting
  [plugin chat instances](plugin-chat-instances.md#creation-and-binding). The host runs local job preflight. Both check
  binding before saving and archived owners after loading. Each `waitForSendFlush` in `serverCommands.ts` ends on Stop
  or after 30 s. A stale refresh can require a second flush. Refusal preserves earlier uncertainty and leaves writes
  running.
- Command jobs use the same preflight with their own timeout message and a full flush. Sends can defer usage counters.
  See `waitForResourceFlush` in `src/ts/storage/resourceFlushWait.ts` and
  [flushResources](resource-sync.md#flushresources).
- Install the waiter before posting with request id as command id. Retry on the original connected host with `uncertain`
  for `requestUncertain`. To keep retry identity stable, `parsePost` in `server/src/routes/remoteCommands.ts` rejects
  [ineffective fields](self-host-server.md#remote-command-routes).
- `waitForHost` checks status after each hello and polls every `REMOTE_COMMAND_PICKUP_MS` (backing off to 120 s while
  `liveFeedCurrent()`). Any frame resets backoff and status failures. Status 404s while the initial post is pending are
  ignored. Transient status errors (network, 429, 5xx) retry up to `MAX_VISIBLE_STATUS_FAILURES` while visible (5 s
  after `done`, `REMOTE_COMMAND_PICKUP_MS` otherwise); hidden failures reconcile on visible. A repost answered
  `uncertain` without a frame gets one pickup interval first.
- A `done` frame coalesces status reads. An `uncertain` frame forces a fresh read for reports and rules out later
  success. Refused, expired, cancelled or forgotten frames settle directly. A missing or unknown
  `RemoteSendResult.outcome` leaves even `done` uncertain.
- Only a missing host or definite relay refusal allows `sendChatOnServer` fallback with the same ids (fallback on, no
  Stop, no prior uncertainty, no withheld plugin). Otherwise report the reason unless stopped. `commandChanged`,
  `forgotten`, post-settled `unknownCommand`, unanswered posts, exhausted status reads, `cancelled` without Stop and 60
  s of continuous host absence while `feedConnected` stay uncertain. Skip the uncertain toast when a non-preview foreign
  generation or chat write lock already indicates progress.
- With a host result, skip `readRecoveringChat` only when `holdsHostReply` confirms a settled success on a current feed,
  without Stop or uncertainty. The loaded idle chat must cover the tail and hold `sendChat.onEnd`'s `chatRevision` or
  newer in the same incarnation. A failed result plus failed read stays uncertain.
- Deduplicate reports per command. Group notices in one toast. On failure return `loreStop` or show fresh errors, using
  “shown on the host” only if flagged and no errors arrived.
- Stop after posting or during a previously uncertain retry cancels the relay and immediately calls `sendChatOnServer`
  with the aborted signal, `requestUncertain` and discarded `reports`. This calls `cancelGenerationRequest` by request
  id without creating a job. A settled answer ends the send. Otherwise wait for the host. Ignore the relay cancellation
  response and hide host reports.

### Job callbacks

- After input, a `presetChain` pick travels in `targets.presetId` for this job only. The guard in
  `src/ts/process/request/request.ts` checks `PluginCallContext.channelCall` via `channelCallTargets`. Without a live
  matching callback it checks the chat binding.
- `runHook` and `runChatOutputListeners` use live `jobHooks(kind, jobId)` for replacers, script edits and listeners.
  Unbound jobs use main instances. See [creation and binding](plugin-chat-instances.md#creation-and-binding). Jobs run
  `editinput`, `editprocess` and `editoutput`. `registeredHooks` also lists `editdisplay` for
  [OOC routing](plugin-sandbox.md#where-plugin-hooks-apply). Display uses
  [transform continuations](cbs-rendering/transforms.md#display-transform).
- With `records=receipt`, `barrier` flushes before checking revisions. It batches missing records other than the job
  chat in `readRefs`, bounded by `BARRIER_READ_DEADLINE_MS` and fenced by epoch. See
  [callback hydration](chat-store.md#callback-hydration) for window recovery. `runCallback` flushes scoped edits even
  after a hook throws. Both waits use `waitForResourceFlush` with the callback signal. Timeouts fail the barrier while
  writes continue.
- `endJobChannel` drops terminal or gone jobs' answers and stream snapshots. Detach retains bounded replay state. For a
  finished sequenced provider stream with a retained snapshot, replay sends final text before cached success so the
  server can recover a missing chunk without invoking the provider again.
- `followLifecycle` calls `replaySkippedListeners` only after holding the terminal revision, reading the chat if needed.
  The replay recipient sees the skipped text-hook warning. Only the creator sees the missed outcome warning for a
  delivered listener. See [generation channels](server-generation.md#generation-channels).
- Each `chatOutput` listener gets fresh copies and indices in current order, excluding archived groups and trashed
  chats. A missing chat or speaker fails the hook. Listeners share one callback flush. `withChatOutputChats` uses the
  [plugin cache](plugin-data-access.md#state) for unloaded speaker histories. A stale feed, pending UI settings, unsaved
  unloaded work or an awaited version read can require the pinned mirror.
- `callbackCharacter` resolves `targets.chatRef`'s owner under its [pinned card](persistence.md#character-versions) for
  `generateImage`, `imggen` and the listener's speaker copy. A missing snapshot fails as `hook`. Other characters and
  `tts` use stored records. In host mode `imggen` returns false after the barrier because the display is hidden. Inlay
  callbacks still produce images.
- `registeredHooks` adds `pluginsWithheld: true` only when `pluginsWithheldHere()` holds. `parseGenerationHooks`
  requires a boolean when supplied. The server refuses [hook-taking requests](scripts-triggers.md#command-jobs).
  Handoff, same-id replay and resume keep the creating tab's flag.

### Push delivery

- After `startRouter`, `src/ts/bootstrap.ts` calls `startPushNotifications` with `onCompletionPush` set to
  `refreshChatAfterPush`. Before display the worker sends `risu-push-completion`. The tab checks `parseChatRoutePath`
  and `parseRevisionToken`. A local follow skips the recovery read. Otherwise only a non-stale chat at or beyond the
  same-epoch revision skips it.
- `stampCompletionRevision` adds the final write's revision if it fits. A push serialized earlier, e.g. during an image
  callback, keeps the original payload. `completionNotificationTag` in `shared/notifications.ts` and `completionTopic`
  in `server/src/push/pushService.ts` use the same chat hash to replace displayed and undelivered notices respectively.
- The host releases a [completion hold](server-generation.md#completion-holds) by request id (`releaseCompletionHold`,
  `POST /api/generations/completion-release`). The server deadline covers lost releases.
- The tab cannot see removals at the server's 50-entry cap, delivery 404/410, or repeated delivery 401/403. An unchanged
  subscription returns at the first eligible sync once `risu-push-registered` is 24 h old, or after toggling off and on.
- `NotificationToggle.svelte` and `PushPrompt.svelte` call `enablePushOnThisBrowser` directly on click for permission
  before queue or lock waits. They show `pushNotifications.failed` on error through `pushBrowserState`.
- `disablePushOnThisBrowser` surfaces browser unsubscribe failures and tracks failed server DELETEs separately. See
  `flushPendingUnsubscribe` and `flushPendingRemoval` for retries.
- `requestPush` bounds HTTP operations after sign-in to 30 s. See `loadServerKey`, `removeOnServer` and
  `ensureSubscribed`. A failed key read never replaces a subscription made for another key.
- The `risu-push` Web Lock serializes enable, disable and sync including browser calls. With only a per-tab queue,
  `ensureSubscribed` rechecks opt-out after `subscribe` and attempts unsubscribe instead of registering if opted out.

## State

- `eventFeed.ts` supplies presence and offers to `handoff.ts`. Handoff and host discovery share `clientName` (browser
  and OS by default). `src/lib/Setting/Pages/Device/DeviceNameInput.svelte` debounces edits. The feed debounces
  name-only registrations separately. `hostTargets` chooses the newest eligible registration by name. An empty choice
  matches a connected unnamed host. `hostMode`, host choice and fallback are device-local.
- The relay holds command state. `remoteHost.ts` tries to save the attempt in `sessionStorage` under
  `risu-remote-host-commands`. Sends and plugin reloads continue if storage fails. Page reload requires a saved attempt.
  Reports use the client id of the original read, so a new id after reload still permits reporting. See `SavedCommand`,
  `prepareReport` and `pumpReports` for storage and cleanup.
- `hostCommandLog` is the lock screen's view of host command states. See `noteHostCommand` for its retention.
- `pushBrowserState` is the tab's view, backed by the browser subscription and local opt-out. The synced notification
  setting gates sending and automatic registration. `risu-push-registered` records evidence of a recent PUT.
- `applyGenerationEvent` mirrors the server's presentation stage in `src/ts/process/jobStages.ts` for the composer.
- `getFetchLogs` exposes the live `fetchLog` array to “This tab”. The v3 API returns a permission-gated projection.
  `writeFetchLog` trims in place (`FETCH_LOG_MAX_*`) after `shared/logRedaction.ts` masks headers, bodies and URL
  credentials. The server shares the header and URL helpers. Its `/api/llm/request` log events reach `appendFetchLog`
  through `src/ts/process/request/transport.ts`.
- `globalFetch` records a marker for raw response bytes. `fetchNative` logs a placeholder before dispatch by default, so
  a successful stream entry alone cannot confirm delivery.

## Coupling

- Job client and channel: `shared/jobs.ts` is the message contract. The server job, the channel, and call dispatch
  (`server/src/jobs/channel.ts`) are in [server generation](server-generation.md#generation-channels). Plugin hooks and
  the API a plugin sees are in [plugins](plugin-sandbox.md). [MCP](mcp.md) owns tool callback clients.
- [Request capture](diagnostics.md#request-capture-and-job-timing) distinguishes durable history from tab log events for
  job, ordinary tab and direct OOC retries. [Diagnostics](diagnostics.md) owns the viewer, collector, reports, support
  copies, timing and the opt-in traffic meter that counts socket frames at send and receive.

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
  `pnpm --silent test:agent src/ts/network src/ts/globalApi{NativeFetch,Retention}.test.ts src/ts/process/serverCommands*.test.ts shared/tests/{notifications,localNetwork,logRedaction}.test.ts`.
  Slow: none in this selection.
- `jobChannel.test.ts` covers notices, questions and memory progress. `jobChannel.callbacks.test.ts` covers callback
  dispatch and cancellation, and `jobChannel.callbackHandlers.test.ts` covers reply-tail, selected-chat and provider
  handlers. The split suites share the doubles in `src/ts/network/tests/jobChannelHarness.ts` and
  `src/ts/network/tests/jobChannelMocks.ts`. `jobChannelBarrier.test.ts` runs the barrier over the real stores and an
  in-memory server resource store, windowed receipts included. `e2e/transformAndWindowedSeam.spec.ts` checks windowed
  job sockets in a browser.
- `src/ts/network/tests/generationJobsHarness.ts` controls follow sockets and saved jobs.
  `generationJobsTransportMocks.ts` supplies transport dependencies.
- `src/ts/process/tests/serverCommandsHarness.ts` supplies follow, status and retry controls for server command tests.
- Device Link checks use
  `pnpm --silent test:agent src/lib/Setting/Pages/Device/{RemoteHostControls.svelte,DeviceNameInput}.test.ts`.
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
- A remote send ends uncertain whenever its state cannot be established (an unanswered post, exhausted status reads, a
  host absent from a connected feed for 60 s, or a host result after the end). An ordinary input draft keeps its ids to
  re-post on Send. A Stop whose chat has left the list sends no generation cancel. Decision: Remote Host plan (slice 4).
- A host whose command read reached the relay but whose answer was lost runs nothing and reports nothing: the command
  stays `delivered` until the host's next registration notifies it again. Decision: Remote Host plan (slice 3).
- A notification click whose route is `/` (a payload without a chat route, `safeRoute` in `public/sw.js`) focuses an
  existing window or opens `/` if none exists. Decision: Web Push (`e148f7276`, [archive](../archived-plan/README.md));
  Found Issues Clearance (owner, 2026-11-09).
- Saved attempts belong to the host tab’s `sessionStorage` (`remoteHost.ts`). The headless host’s own restarts (a
  crashed or closed page, a failed load, a dialog it cannot dismiss, the plugins-off reload) open a new tab
  (`util/headlessHost.mjs` `openPage`) with no record and a new client id. The requester can lose the outcome. A remote
  “Reload page” keeps the tab. Decision: owner, 2026-11-21 (found-issues review).
- A push request delayed in transit past its bound can land after a newer opposite request for the same endpoint: a
  stale registration is removed at the push service's first 404 or 410, and a stale removal lasts until the next
  registration (the first eligible sync after the 24 h interval, or a manual enable). The browser's own `subscribe` step
  has no bound. Decision: Bounded Client Waits D9, [archive](../archived-plan/README.md).

### Gotchas

- An unloaded provider fails its `provider` callback, so the server reports the request as
  `Plugin Error from <provider>: ...`, not as the unknown-plugin message.
