# Per-Device Plugin Off Plan

Status: drafted 2026-12-05 at `1b5e37e3b` from the owner's questions of the same day (a device that sends through a
remote host should not have to load the plugins that take part in generation), committed at `ee742ef46`, then audited
against the code at that commit ([report](../reports/audits/plan-runner/device-plugin-off-2026-12-05.md)) and
corrected in the same commit as the report. D1 to D4 are the owner's choices of 2026-12-05; D5 on are this plan's own
and open to the owner's change. D3's treatment of previews (a note on the result) replaces the confirmation the owner
first named; it was proposed in the same conversation and not objected to, so it is listed as this plan's own. From
the audit: the readiness of a plugin loaded for now (Terms, D9), the composer's route-aware check before it consumes
anything and the Iris check (slices 2 and 4), the one notice per job (slice 3), and the re-evaluation of handoff
offers (slice 2). Narrowed by the audit: the auxiliary switch covers the requests that run a plugin's replacers and
not every auxiliary request (D4, A3), and the server refuses a job's requests that take plugin hooks and not all of its
inference (D6, A4). Limitations by the audit session's call: a plugin loaded for now whose hooks did not register (A2),
and the two cases of a job that outlives a change of the withheld state (A8). The owner accepted these narrowings and
Limitations, and D3's preview note, on 2026-12-06 before the plan-runner run. Landed: 1 (`64e19c0cf`), 3 (`8d95d4f47`), 4 (`9d40441da`), 2 (`2a0981edc`), 5 (`a4fdfbc1b`); every slice has landed.

Sources: `loadSignature`, `loadablePlugins`, `reloadPlugins`, `watchRemotePlugins`, `queueDeferredCheck`, `importPlugin`
in `src/ts/plugins/plugins.svelte.ts`; `RisuPlugin` and `pluginCompletionQuietMs` in `shared/plugins.ts`;
`upsertPlugin` in `src/ts/storage/collectionStore.svelte.ts`; `preference`, `acceptHandoffs` and the offer evaluation
in `src/ts/network/handoff.ts`; `registerClient` in `src/ts/network/eventFeed.ts`; `remoteSendEligible`,
`remoteSendFallback` and `definite` in `src/ts/network/remoteSend.ts`; the send run of `receiveHostCommand` in
`src/ts/network/remoteHost.ts`; `REMOTE_COMMAND_REFUSAL_CODES` in `shared/remoteCommands.ts`; `runSend` and
`previewChat` in `src/ts/process/index.svelte.ts`; `sendChatOnServer` in `src/ts/process/serverGeneration.ts`;
`loadJobTarget`, `prepareServerJob` and `runServerCommand` in `src/ts/process/serverCommands.ts`; `sendChatMain` and
the reroll code in `src/lib/ChatScreens/DefaultChatScreen.svelte`; the plugin API's `sendChat` in
`src/ts/plugins/apiV3/v3.svelte.ts`; `src/lib/SideBars/DevTool.svelte` (preview and Autopilot);
`src/ts/process/files/multisend.ts`; the `previewRequest` hotkey in `src/ts/hotkey.ts`;
`src/lib/Others/StructuredMemory/PreviewTab.svelte`; `registeredHooks`, `runHook` and `handleCallback` in
`src/ts/network/jobChannel.ts`; `createGenerationJob` in `src/ts/network/generationJobs.ts`; `GenerationHooks` and
`GenerationCommand` in `shared/jobs.ts`; `parseGenerationHooks` in `server/src/jobs/channel.ts`; `runRequest` in
`server/src/lua/bindings.ts`; `jobMemoryBlockingReason` and `createJobMemoryHost` in `server/src/prompt/runner.ts`;
`structuredMemoryStagesUsePlugin` in `server/src/jobs/jobScope.ts`; `detachedHostDeps` in
`server/src/prompt/memory/structured/testRun.ts`; `requestChatData` and `chatRequestRefusal` in
`src/ts/process/request/request.ts`; `runQuestion`, the route choice and `OocErrorKind` in
`src/ts/ooc/oocSession.svelte.ts`; `submitUserInput` in `src/lib/Others/IrisModal.svelte`; `pluginsStarted` in
`src/ts/plugins/plugins.svelte.ts`; `sendMain` and `sendDraftMessage` in
`src/lib/ChatScreens/DefaultChatScreen.svelte`; `src/lib/Setting/Pages/PluginSettings.svelte`; `src/lang/en.ts`,
`src/lang/ko.ts`. The identifiers are the anchors. Re-verify each cited location before editing (STRUCTURE.md protocol
step 5).

## Goal

A phone that sends through a remote host keeps the generation plugins off on that phone only. The host goes on running
them. The phone loads a plugin only for the moment its own settings panel or button is needed.

- **Per device, per plugin (D1).** Each device keeps its own list of plugins it does not load. The synced plugin
  record, and so every other device, is unchanged.
- **Load for now (D2).** A plugin that is off on this device can be loaded until the page reloads, to use its UI. The
  next page load has it off again.
- **Nothing is generated without the plugins by accident (D3).** While this device withholds a plugin, a send from
  this device (a reply written into the chat) is refused before it changes anything, with a message that says why and
  what to do. A job this device does start (a Lua button, a preview) makes no model request that would have taken
  the plugins' hooks: that request fails with the same reason. A preview runs and says the plugins were not applied.
- **Auxiliary requests are the plugin's call (D4).** Each plugin has a synced switch, off by default: "also needed for
  auxiliary requests". While such a plugin is withheld here, this device sends no auxiliary LLM request through the
  tab's request path, the one that runs a plugin's replacers: suggestions, Iris, OOC, Draft and BTW, LLM translation,
  the HypaV3 summary dialog's memory-model summary, the playgrounds' LLM requests, the image prompt request.
- **Nothing changes with an empty list.** A device that withholds nothing behaves exactly as today.

Not goals: turning off part of a plugin (its generation hooks but not its UI); running plugins on the server; relaying
to the host the sends that stay local today; a notification to a running plugin that its stored settings changed.

## Terms

- **Off here**: the plugin's name is in this device's list.
- **Loaded for now**: the plugin is off here and was asked to load on this page until its next reload. It is **ready**
  once the plugin startup that followed that load has settled (`pluginsStarted()`), whatever that startup's outcome
  (see Limitations).
- **Withheld**: an entry of `settings.plugins` that is `enabled`, has `version === "3.0"`, is off here, and is not
  loaded for now and ready. A plugin that is still starting is loading and still withheld. A plugin disabled for every
  device is not withheld: that is the owner's choice everywhere.

## Current State

- **Every tab loads the same plugins.** `enabled` is a field of the synced `plugins` record. `loadablePlugins` and
  `reloadPlugins` filter `settings.plugins` to `enabled` and `version === "3.0"`, and `loadSignature` (name, script,
  script language, IPC allowlist, chat-instance flag, instance-local keys, in list order) decides whether a remote
  change of that record reloads the tab (`watchRemotePlugins`, `queueDeferredCheck`, once plugin work is idle). A load
  unloads every running main instance and its chat instances, then starts the new list. `loadPlugins()` resolves when
  the loader has replaced the instances; `pluginsStarted()` resolves when the guests have reported their startup, and
  an ordinary send does not wait for it. The power button in `PluginSettings.svelte` writes `enabled` and so turns the
  plugin off on the host too.
- **What a loaded plugin costs a tab that owns no job.** At load, per plugin: a hidden iframe, a Sucrase compile for a
  TypeScript script, and the script's run. At render: `editdisplay` hooks run through `transformClient.ts` on a cache
  miss (results are cached per handler fingerprint in the tab, in IndexedDB, and in the server's process cache). The
  rest is what the plugin itself registers (DOM observers and key listeners with `mainDom`, timers). The host pushes
  no database or chat copies to a plugin; `getDatabase` and `getChats` are pulls. A viewer of another tab's job is
  never asked to run a callback (`handleCallback` answers "A viewer cannot run callbacks").
- **A tab loads the whole chat for a send while any plugin is enabled.** `loadJobTarget` asks for full history when a
  v3 plugin runs, when any entry of `settings.plugins` is `enabled`, when a hook is registered, or when chat instances
  are wanted. `prepareServerJob` calls it, the relaying sender's preflight included.
- **A job's plugin hooks are the creating tab's.** `createGenerationJob` fills `hooks` from `registeredHooks`: the
  replacer flags, the script hook modes, the interceptor flag, `chatOutput`, the providers with their descriptors, and
  the plugin MCP identifiers. The server calls back only for those. Every kind carries the manifest: `send`,
  `continue`, `reroll`, `preview`, `previewPrompt`, `command`. A tab without the plugin creates a job that runs without
  it, with no warning. A plugin provider model that is missing fails the request with "Unknown Plugin detected. Please
  change the model or enable the corresponding plugin.".
- **A hook that is listed but missing ends the job.** When the owner tab no longer has a listed replacer, edit hook,
  `chatOutput` listener or plugin MCP entry, `runHook` answers a `protocol` failure and the job ends with an error. A
  missing provider answers "The plugin provider <name> is not loaded any more" as an ordinary provider failure.
- **Handoff compares no plugins.** `takeover`, `attach` and `switchOwner` on the server, and the offer evaluation in
  `handoff.ts`, never compare the taking tab's registrations with `job.hooks`. A tab claims an offer addressed to it,
  its own job's `absent` offer, or a foreign untargeted offer while `acceptHandoffs` is on (default off; the value is
  also the `worker` flag of the feed registration). "Its own" means it created the job (`savedGenerationJobIds`, or
  the `owned` bit of `/current`), whoever owns it now. An offer is evaluated once per `acceptanceRevision`; only
  turning `acceptHandoffs` on raises it and runs `evaluateOffers` again, and `registerClient` sends presence only. The
  sender of a remote send is not a participant of the host's job and follows no job socket; it can become that job's
  owner only through one of those offers.
- **Remote send leaves these on the sending tab.** `remoteSendEligible` needs a request id, and a user message id for
  non-empty input, and excludes `localOnly`, previews and plugin sends. So these create the job locally:
  - a Send with empty input that is not an anchored Continue (`sendMain` appends `*says nothing*` first when
    `useSayNothing` is on);
  - a reroll by removal (a tail of more than one reply, or a server without in-place rerolls), which passes
    `localOnly`; the tab removes nothing itself, the admitted job does;
  - `preview` and `previewPrompt` (`previewChat` for the DevTool preview and the `previewRequest` hotkey,
    `previewChatReport` for the Structured Memory preview tab; OOC also runs a `preview` job when hooks are
    registered);
  - the plugin API's `sendChat`, DevTool's Autopilot and `multisend.ts` (each appends its user message, then calls
    `sendChat`);
  - every `command` job (`runServerJob`, through `runServerCommand` for buttons and manual triggers and directly for
    forms and the Structured Memory commands). The relay contract has only `send` and `reload`.
- **What the composer consumes before it sends.** `sendMain` (after the `*says nothing*` append) and
  `sendDraftMessage` journal the composer, clear its inputs and clear the reroll history, then call `sendChatMain`. A
  refused send gives the text back through the send draft's settle; the reroll history stays cleared.
- **The local fallback.** `risu-remote-send-fallback` defaults to on. A definite relay refusal sends from this tab
  through `sendChatOnServer` after a toast: no host, `targetUnavailable`, `targetFull`, `tooLarge`, an `expired`
  command, and a host refusal (`stopped`, `pluginsOff`, `chatMissing`, `busy`, `unsupported`). An uncertain end, a
  stopped send, and a refusal during the sender's preflight never fall back.
- **What a preview runs.** Both kinds run the `editprocess` stage, so a listed `editprocess` plugin hook changes the
  result. `previewPrompt` also runs `replacerbeforeRequest` and `replacerafterRequest`. Neither calls a plugin
  provider ("Plugin is not supported in preview mode") or, for its own request, a body interceptor. A preview appends
  no message; its start trigger's writes are saved. Only the preview's own body request carries `previewBody`: a
  request its assembly makes on the way (a SupaMemory summary, which is then stored in `supaMemoryData` and
  `lastMemory`; a start trigger's `v2RunLLM`) is an ordinary request.
- **What a command job runs.** A button, form or manual trigger reaches plugin hooks only when its script makes a
  model request (Lua `LLM`, `axLLM`, `simpleLLM`; the `v2RunLLM` trigger effect). That request goes through the job's
  `runRequest`, which adds the replacers the manifest lists, the body interceptor on an HTTP request, and the provider
  callback for a plugin model. No command runs `editoutput` or `chatOutput`. A script can write variables or messages
  before it asks for a model. A failed request reaches Lua as `{ success: false, result }`; `v2RunLLM` writes `"null"`
  to its output variable and goes on; the command still ends `done`.
- **Where a job's request takes plugin hooks.** `runRequest` is that place: a send's own request and its later
  rounds, the Lua calls and `v2RunLLM`, the in-job memory host's request (`createJobMemoryHost`: the Structured Memory
  writer, an approved gap run, a legacy algorithm's `subModel` summary), the emotion and IGP requests of a reply's
  tail, and the internal MCP `runLLM` tool. A job's other inference takes no plugin hook on any device: a legacy
  summary through the completions endpoint or the local summarizer, embeddings, image captions, and the detached
  stored-message translation after a reply. Two callbacks run image work on the owner tab: Lua `generateImage` (the
  `generateImage` callback) and the image view of a reply (the `imggen` callback, whose prompt request is the tab's
  own and goes through `requestChatData`).
- **Memory work mostly runs without a tab.** The background writer and the `memoryTest`, `memoryFlush`,
  `memoryChapters`, `memoryThreadReview`, `memoryCompactPreview` and `memoryRebuild` commands use a detached host
  (`detachedHostDeps`): no replacer, no interceptor, no provider. With a plugin memory model they are refused on any
  device (409, "... needs this tab ..."). `memoryRecord` queues detached work too, unless `jobMemoryBlockingReason` is
  set (a plugin memory model, or a `request` trigger of the character or a module applies to the chat); then the
  writer runs inside the job through `runRequest`, with the manifest's replacers. A gap run the user approved during a
  send, and a legacy algorithm's `subModel` summary inside a send, also use `runRequest`.
- **Requests the tab makes itself.** `requestChatData` runs the tab's before-request replacers, and the after-request
  replacers on a buffered success. A body interceptor applies only to a request with a parent job callback (the
  image-view prompt). Its callers: suggestions (stored in the chat's `suggestMessages`), Iris (stored in
  `settings.ui.irisDialogue`), the OOC answer (stored in the chat's `oocLog`), Draft and BTW (`inputHooks.ts`; a Draft
  result enters the journaled composer), the LLM translation pipeline (cached in the browser), the HypaV3 summary
  dialog's `subModel` summary (stored when applied), the image-translation and subtitle playgrounds, the image prompt
  request (`stableDiff.ts`) and the internal MCP `runLLM` tool (`aiaccess.ts`). OOC takes another route when the tab
  has no replacer, interceptor, script hook, provider or plugin MCP entry and the model is a server format:
  `requestServerOoc`, which never enters `requestChatData`.
- **Requests that never run the tab's replacers.** A plugin's own `runLLMModel`, `requestServerOoc`, the
  stored-message translation route, the HypaV3 dialog's summary with a local model (`chatCompletion`), image
  generation, Whisper transcription, embeddings, and DeepL, DeepLX and Google translation.
- **Iris consumes the question first.** `submitUserInput` pushes the question into the dialogue and clears the input
  before the request; a failed request pops the question and does not put the text back.
- **Not loaded is not removed.** An unload revokes no stored grant, deletes no stored data and leaves the provider
  setting of `activeMainProfile` alone; those happen in the confirmed removal path, the permission reset button and
  the Plugin Data page. An unload forgets the plugin's in-page permission answers and removes its runtime
  registrations (settings entry, buttons, chat panels, providers and their model descriptors). Unload callbacks get
  one second; their plugin storage writes are accepted while the plugin's row is installed.
- **Settings a plugin reads.** `getArgument` reads `realArg` from the current settings on every call, and `realArg` is
  outside `loadSignature`: an argument edit reaches a running instance on the next read, on every device.
  `PluginSettings.svelte` shows a disabled row's arguments too. A plugin's own settings entry (`registerSetting`)
  exists only while its main instance runs in the tab. Plugin storage has no change callback. The settings page
  already offers a host plugin reload (`requestHostReload`).
- **Settings-owned plugin fields.** `completionWait`, `completionQuietSeconds`, `chatInstances`, `instanceLocalKeys`
  and `allowLegacyUnsafeWrites` cannot be set by an install, an update or the plugin API: `upsertPlugin` deletes them
  from an incoming entry and carries the installed values over. The settings page writes them through
  `updatePluginRow(target, ...)`, which finds the entry by name and record identity; a row's index inside the page's
  `pluginList` snippet is not its index in `settings.plugins` (folders render separately). The server's normalization,
  a backup restore and the upstream import and export keep whatever fields a plugin entry holds.
- **Device-local preferences.** `preference()` keeps a boolean or a string in `localStorage` and follows `storage`
  events, so the tabs of one origin in one browser profile share a value. `risu-handoff-*`, `risu-remote-host` and
  `risu-remote-send*` use it.
- **Safe boot.** `?safe=plugins` turns every plugin off for one page load (`safeBootOff("plugins")`); it is not
  persisted and has no switch in the UI. A host in that state refuses a remote send with `pluginsOff`.

## Rules For Every Slice

- A device whose list is empty behaves exactly as today: the same loads, the same create bodies byte for byte, the same
  refusals.
- "Withheld" is read through the helpers of slice 1 only. No caller reads the stored list or the plugin's `enabled`
  flag to decide a refusal.
- The synced `enabled` flag keeps its meaning. Import, update, the deferred TypeScript compile, the unsupported-plugin
  report, permission grants and plugin storage treat a withheld plugin as the enabled, installed plugin it is.
- A refused send appends no user message, removes no reply and creates no job, and the composer's text is kept or
  given back. Where the refusal is known before the composer is consumed (the checks of slice 2), the reroll history
  is untouched too; a relayed send the host refused ends as it does today with the fallback off. A refused auxiliary
  request leaves what the user typed. This rule is about sends and auxiliary requests only: a command or a preview
  does start, and what its script wrote before a refused model request stays written.
- The relay contract (`shared/remoteCommands.ts`) and the server's handoff rules do not change.
- A plugin's new field is read through one shared helper and written by the settings page only.
- V1 to V9 apply. Each slice updates the guides it names and the path ownership of its new files
  (`pnpm docs:owner <path>`, `pnpm check:docs`). Full checks: `pnpm check`, `pnpm check:docs`, `pnpm format:check`,
  `pnpm --silent test:agent`, and the specs `pnpm --silent test:agent --e2e` selects for the diff.
- Workflows: `opus-lite` for a slice without a size, `opus-workflow` for a _hard_ slice.

## Order

1, then 2, 3 and 4 in any order, then 5. Slices 2 to 4 read the helpers of slice 1; slice 5 offers the switches of 1
and 4. Until slice 5 lands nothing can fill the list, so every earlier slice ships with no visible change. Slice 2 runs
alone: 2 and 4 both add helpers to `src/ts/plugins/devicePlugins.ts` and strings to `src/lang/en.ts` and
`src/lang/ko.ts`, and 2 and 3 both edit `network-jobs.md`. Slices 3 and 4 may run side by side: their files and guides
are disjoint, and 3 edits neither `devicePlugins.ts` nor the language files. Slice 3's product files are its own
(`jobChannel.ts` is edited by 3 only), and `PluginSettings.svelte` and `Suggestion.svelte` by 5 only. Shared guides: `plugin-sandbox.md` (1, 2,
4, 5), `chat-pipeline.md` (1, 2), `network-jobs.md` (2, 3); a new file's ownership entry edits
`docs/structure/ownership.json`.

## Slice 1. The device list and the load (`plugin-sandbox.md`, `chat-pipeline.md`)

New file: `src/ts/plugins/devicePlugins.ts` with its test. Existing: `src/ts/plugins/plugins.svelte.ts`,
`src/ts/process/serverCommands.ts`.

- **The list.** `devicePlugins.ts` keeps the names that are off here in `localStorage` under `risu-plugins-off-here`,
  through `preference<string>` as a JSON array of names. A stored value that is not an array of strings reads as
  empty. The module imports no plugin runtime and no settings page, so the send and feed modules can import it.
- **Loaded for now.** Two sets of names in the page's memory, never stored: the names asked to load, and of those the
  names that are ready.
- **The helpers.**
  - `pluginOffHere(name)` and `setPluginOffHere(name, off)`. Turning a plugin on here also drops it from both page
    sets.
  - `loadPluginForNow(name)`: adds the name to the asked set, calls `loadPlugins()`, awaits `pluginsStarted()`, then
    adds the name to the ready set (unless it was turned off or on here meanwhile). It resolves then. Both calls go
    through a dynamic import of `plugins.svelte`, as `handoff.ts` does, so the module keeps no static import of the
    plugin runtime; `setPluginOffHere` loads the same way.
  - `pluginLoadsHere(plugin)`: `enabled`, `version === "3.0"`, and not off here or in the asked set. The loader's
    question.
  - `withheldPlugins()`: the entries of `settings.plugins` that are withheld (see Terms: a plugin that is loading and
    not ready still counts), in list order. `pluginsWithheldHere()` says whether there is one. Every refusal and the
    job manifest's flag read these, so a send in the moment before the plugin has registered its hooks is still
    refused.
  - `withheldPluginNames()`: their display names (`displayName`, else `name`), for messages.
  - `onWithheldChange(listener)`: called when the withheld state changes (the list, a page set, or the plugin record).
- **The load.** `loadablePlugins` and the `enabledPlugins` list of `reloadPlugins` keep the entries for which
  `pluginLoadsHere` holds. `loadSignature` is computed from the list that loads, as today, so a change of the device
  list changes it. The unsupported-plugin report keeps reading every `enabled` entry.
- **Applying a change.** `setPluginOffHere` calls `loadPlugins()` after the change, as the power button does. Another
  tab of the same origin learns of a list change through the preference's `storage` event and requests the deferred
  reload (`requestDeferredReload`), which waits for idle plugin work as a remote record change does.
- **Full history.** In `loadJobTarget` the `settings.plugins?.some((plugin) => plugin.enabled)` term becomes "an
  enabled entry that is not withheld". The other three terms stay.
- **Names that no longer exist.** A name in the list with no installed entry is kept and has no effect. Removing a
  plugin through the settings page removes its name from this device's list.
- Tests (`devicePlugins.test.ts`, the loader's tests, `serverCommands.send.test.ts`):
  - a malformed stored value reads as empty; a `storage` event updates the list;
  - a withheld entry is not loaded and an entry loaded for now is; a globally disabled entry is never withheld;
  - an entry loaded for now stays withheld until `pluginsStarted()` resolves, and `loadPluginForNow` resolves after
    it;
  - a list change reloads this tab at once and requests the deferred reload in a tab that only saw the event;
  - `loadJobTarget` loads the window when every enabled plugin is withheld and nothing runs, and the whole chat when
    one enabled plugin is not withheld.

## Slice 2. Sends from this device are refused (_hard_, `network-jobs.md`, `chat-pipeline.md`, `plugin-sandbox.md`)

Existing: `src/ts/process/serverGeneration.ts`, `src/ts/network/remoteSend.ts`, `src/ts/network/remoteHost.ts`,
`src/ts/network/handoff.ts`, `src/ts/network/eventFeed.ts`, `src/lib/ChatScreens/DefaultChatScreen.svelte`,
`src/ts/plugins/apiV3/v3.svelte.ts`, `src/lib/SideBars/DevTool.svelte`, `src/ts/process/files/multisend.ts`,
`src/ts/hotkey.ts`, `src/lib/Others/StructuredMemory/PreviewTab.svelte`, `src/lang/en.ts`, `src/lang/ko.ts`.

- **One question, one message.** `localSendRefusal()` in `devicePlugins.ts` returns `null`, or the message while a
  plugin is withheld: which plugins are off on this device, that a send from this device would run without them, and
  the two ways on (send through the host; load the plugins here for now).
- **The local send path.** `sendChatOnServer` asks it before pinning, for every kind but `preview` and
  `previewPrompt`. A refusal shows the message as an alert and returns the refused result the function already has
  for a missing target (`outcome: "refused"`, with the caller's `requestUncertain` kept). The cancel-only call a
  stopped remote send makes (an aborted signal with `requestUncertain`) is not refused: it creates nothing.
- **Callers that change the chat or the composer before they send** ask first and stop without changing anything:
  - `sendMain` and `sendDraftMessage`, before the `*says nothing*` message, the journal entry and the clearing of the
    inputs and the reroll history. Their question is route-aware (`composerSendRefusal` in `devicePlugins.ts`): it
    returns the message while a plugin is withheld and the send cannot go through a host, that is, remote send is
    off, or this tab is in host mode, or the input is empty and the send is not an anchored Continue. A send that can
    be relayed is not refused here;
  - the reroll code, before it chooses a reroll by removal (before `rerollHistory.begin` and the leave question; the
    replies are still in the chat, since only an admitted job removes them);
  - the plugin API's `sendChat`, after consent and before its user message (it resolves `false`);
  - DevTool's Autopilot and `multisend.ts`, before their user message.
- **No fallback.** In `remoteSend.ts`, `definite` does not call `sendChatOnServer` while a plugin is withheld. The
  toast is the relay's reason followed by a line that this device did not send because plugins are off here. The
  preference keeps its value.
- **A host does not serve sends while it withholds a plugin.** The send run in `remoteHost.ts` refuses with
  `pluginsOff` where it refuses for safe boot.
- **No foreign job.** While a plugin is withheld, the offer evaluation in `handoff.ts` leaves alone every offer for a
  job this tab did not create, targeted at it or not; among its own jobs the existing rules decide (an offer
  addressed to it, an `absent` offer). The feed registration reports `worker: false` whatever `acceptHandoffs` holds.
  On `onWithheldChange` the module raises `acceptanceRevision` and runs `evaluateOffers`, as turning `acceptHandoffs`
  on does, and `registerClient` runs again; the claim rechecks the withheld state after its awaits, before the
  takeover.
- **Previews say so.** A preview's job is created. When a plugin is withheld, each of the three views shows one line
  above its result, with the plugin names: plugins turned off on this device were not applied. `devicePlugins.ts`
  supplies the line (`withheldPreviewNote()`, `null` without a withheld plugin); the DevTool preview and the
  Structured Memory tab render it, and the hotkey puts it first in its Markdown. A preview whose assembly must ask a
  model (slice 3) ends as that request's caller decides: a memory summary's failure fails the preview with the
  message.
- Strings in English and Korean, following `docs/ux-copy.md`.
- Tests:
  - `serverGeneration.test.ts`: `send`, `continue` and `reroll` are refused with the alert and create no job; both
    preview kinds run; the cancel-only call still cancels;
  - the screen's tests: an empty Send appends nothing and leaves the composer and the reroll history; a Send with
    text and a draft send are refused before consumption while remote send is off, and are relayed while it is on; an
    anchored Continue without input is relayed; a reroll by removal removes nothing and leaves the history;
  - the plugin API's `sendChat` appends nothing and resolves `false`;
  - `remoteSend.test.ts`: each definite refusal shows the reason and the extra line, and nothing is sent locally; with
    no withheld plugin the fallback runs as today;
  - `remoteHost.test.ts`: a send command is refused `pluginsOff`;
  - `handoff.test.ts` and `eventFeed.test.ts`: a foreign offer of each kind is left alone, an own `absent` offer and
    an own offer addressed to this tab are claimed, the registration says `worker: false`, and it is sent again when
    the state changes; an open foreign offer left alone while withheld is evaluated again, and claimed under the
    existing rules, once nothing is withheld;
  - each preview view shows the note only while a plugin is withheld.

## Slice 3. The server refuses a model request of a withheld job (`server-generation.md`, `scripts-triggers.md`, `network-jobs.md`)

Existing: `shared/jobs.ts`, `server/src/jobs/channel.ts`, `server/src/lua/bindings.ts`, `server/src/llm/messages.ts`,
`src/ts/network/jobChannel.ts`.

- **The field.** `GenerationHooks.pluginsWithheld?: boolean`. `registeredHooks` sets it to `true` while
  `pluginsWithheldHere()`, and omits it otherwise, so a body without a withheld plugin is unchanged.
  `parseGenerationHooks` refuses a present value that is not a boolean (400) and keeps `true` only. It is not part of
  the request fingerprint, as the rest of `hooks` is not.
- **The refusal.** `runRequest` returns `{ type: "fail", noRetry: true, result }` with one fixed message (a plugin is
  turned off on the device that started this, so this model request was not made), before it resolves a model or
  calls a hook, when `job.hooks.pluginsWithheld` is set and the request's own argument is not `previewBody`.
  `runRequest` is where a job's request takes plugin hooks (see Current State), so this covers every request a
  withheld plugin could have changed: the Lua `LLM`, `axLLM` and `simpleLLM` calls, the `v2RunLLM` effect, the in-job
  memory host's requests, the tail's emotion and IGP requests, the internal MCP `runLLM` tool, and a send's own
  request.
- **What is not refused.** A job's inference that takes no plugin hook on any device goes on as today: a legacy
  summary through the completions endpoint or the local summarizer, embeddings, image captions, the stored-message
  translation after a reply. The `generateImage` and `imggen` callbacks run on the owner tab as today.
- **One notice per job.** The first refusal in a job also sends the existing `alertError` notice with the same fixed
  message. `v2RunLLM` swallows a failure, so without the notice a trigger would show `null` and no reason. It is one
  notice, not one dialog: a caller that reports the failure itself (a failed preview, a failed memory command, a
  send's error, IGP's own notice) shows the message again.
- **What follows from it.**
  - A Lua button, form or manual trigger runs, and what it wrote before asking stays written. Its script gets
    `{ success: false, result }` where it asked for a model, as for any request failure; `v2RunLLM` writes `"null"`.
    The refusal itself does not fail the command: it ends as its script ends.
  - `memoryRecord` on a chat with a `request` trigger or a plugin memory model ends its writer run failed with that
    message, and the command errors as it does for any failed run. Every detached memory path is untouched: it never
    calls `runRequest`.
  - A preview's own body request is answered. A request its assembly makes is refused: a SupaMemory `subModel`
    summary fails the preview with the message, so no summary is stored, and what the start trigger wrote before it
    stays written, as in any preview; a start trigger's `v2RunLLM` gets `"null"` and the preview goes on.
  - A send that reached the server from a withheld device in spite of slice 2 fails at its first request (through
    the send's ordinary error path) instead of generating without the plugins.
  - The flag is a snapshot taken when the job was created. A handoff, a replay under the same request id and a
    resume after a page reload keep the job's manifest as it was (see Limitations).
- **Guide budget.** `server-generation.md` is 65 bytes under its size budget at `1b5e37e3b` (`pnpm check:docs`). This
  slice's guide text goes to `scripts-triggers.md` (the request refusal) and `network-jobs.md` (the manifest field);
  `server-generation.md` gets a link only if the budget allows it.
- Tests (`luaBindings.test.ts`, the channel's tests, `jobChannel` tests):
  - the manifest carries the field only while a plugin is withheld; a non-boolean value is a 400;
  - with the flag, a Lua `LLM` call returns the failure and no replacer, interceptor or provider callback is sent; a
    `previewBody` request is answered; a second refusal in the job sends no second notice;
  - with the flag, an in-job memory request fails with the message; a detached memory request, a completions-endpoint
    summary and an embedding request are made;
  - without the flag, each of these behaves as today.

## Slice 4. The plugin's switch for auxiliary requests (`plugin-sandbox.md`, `llm-requests.md`, `ooc-session.md`, `persistence.md`)

Existing: `shared/plugins.ts`, `src/ts/storage/collectionStore.svelte.ts`, `src/ts/plugins/devicePlugins.ts`,
`src/ts/process/request/request.ts`, `src/ts/ooc/oocSession.svelte.ts`, `src/lib/Others/IrisModal.svelte`,
`src/lang/en.ts`, `src/lang/ko.ts`.

- **The field.** `RisuPlugin.neededForAuxRequests?: boolean`, read through `pluginNeededForAuxRequests(plugin)` in
  `shared/plugins.ts` (`=== true`). `upsertPlugin` deletes it from an incoming entry and carries the installed value
  over, with the other settings-owned fields, so an install, an update and the plugin API cannot set it. A backup
  restore and an upstream import bring back what the record held. It needs no normalizer and no migration, and it is
  outside `loadSignature`: changing it reloads nothing.
- **The question.** `auxRequestRefusal()` in `devicePlugins.ts` returns `null`, or the message while a withheld plugin
  has the switch on: which plugin is off on this device and marked as needed for auxiliary requests, and the way on
  (load it here for now).
- **The tab's requests.** `requestChatData` asks it first, before `chatRequestRefusal`, and returns
  `{ type: "fail", noRetry: true, result }` with the message. Every caller of `requestChatData` is covered, whatever
  it stores: these are the requests that run a plugin's replacers.
- **Iris.** `submitUserInput` asks it before it pushes the question and clears the input, and shows the message
  without consuming anything. (Its handling of any other failed request, which does not put the text back, is today's
  behavior and is not changed here.)
- **OOC.** `runQuestion` asks it beside its first guard, before it reserves the flight, clears a retry's partial
  answer, or creates a segment or an exchange, so both routes (`requestServerOoc` included) are refused. The refusal
  is a new `OocErrorKind` whose message is the same text, with status `refused`.
- **What is not covered**, because no plugin replacer takes part in it on any device: a plugin's own `runLLMModel`,
  the stored-message translation route, every detached memory request, the HypaV3 dialog's summary with a local
  model, image generation, Whisper transcription, embeddings, and DeepL, DeepLX and Google translation. The switch's
  help line says "LLM requests".
- Tests (`collectionStore.test.ts`, the request module's tests, `oocSession.test.ts`):
  - a plugin installation or update, or a plugin API replacement, cannot set the field and keeps the installed value;
  - with a withheld plugin that has the switch on, `requestChatData` fails without running a replacer or sending a
    request, for a request with and without a chat;
  - the OOC question is refused on both routes, creates no segment or exchange and writes nothing to `oocLog`;
  - an Iris question is refused with the text still in the input and the dialogue unchanged;
  - a HypaV3 dialog summary with a local model, and a DeepL translation, still run;
  - with the switch off, or the plugin loaded for now, or the plugin disabled everywhere, both run as today.

## Slice 5. Settings (`plugin-sandbox.md`, `settings-i18n.md`)

Existing: `src/lib/Setting/Pages/PluginSettings.svelte` and its tests, `src/lib/ChatScreens/Suggestion.svelte` and its
tests, `src/lang/en.ts`, `src/lang/ko.ts`.

- **Each enabled `3.0` plugin's row** gets:
  - a `CheckInput` "Off on this device", bound to `pluginOffHere` and `setPluginOffHere`, with a help line that the
    choice is kept in this browser and that other devices keep running the plugin;
  - while it is off here and not loaded for now, a button "Load until reload" (`loadPluginForNow`); while it is loaded
    for now, a line that says so;
  - a `CheckInput` "Also needed for auxiliary requests", which writes `neededForAuxRequests` through
    `updatePluginRow(target, ...)` and reads it through `resolvePlugin(target)`, as the completion-wait switch does
    (never by the row's index in the list), with a help line that names what is refused on a device where the plugin
    is off: its LLM requests outside a send.
- **A banner** at the top of the page while a plugin is withheld, beside the safe-boot banner: the plugin names, what
  this device refuses (sends that do not go through the host; auxiliary requests when a marked plugin is among them),
  and that previews and display on this device do not apply those plugins.
- **Removal.** The confirmed removal path also drops the plugin's name from this device's list.
- **Suggestions (D14).** Before it requests, `Suggestion.svelte` asks `auxRequestRefusal()`. When that answers, it makes
  no request and shows the message as one line in the suggestion area, with no dialog, until the next suggestion request
  or a chat change. Any other failed suggestion request stays silent, as today.
- A row for a plugin that is disabled everywhere, or of an unsupported API version, shows none of the three controls.
- Strings in English and Korean under the existing plugin group.
- Tests (`PluginSettings` tests, `searchIndex.test.ts` when the page's strings are indexed): the controls write the
  device list, the page set and the synced field; "Load until reload" shows only while withheld; the banner follows
  the withheld state; removal clears the name. `Suggestion.svelte.test.ts`: while `auxRequestRefusal()` answers, no
  request is made and the line shows; another failed request shows nothing; the line goes when the refusal ends.

## Decisions

- **D1. The list is per device and not synced.** (Owner, 2026-12-05.) The purpose is to remove the lag on one device
  while the host keeps the plugins.
- **D2. Normally off, on only when the plugin's UI is needed.** (Owner, 2026-12-05.) This plan gives it the form of a
  load that ends with the page: nothing to remember to turn off again.
- **D3. A stored result decides, in three forms.** (Owner, 2026-12-05: what stores a result is refused, what does not
  is not.) This plan applies it by kind of action:
  - a send, whose reply is stored in the chat, is refused before it starts;
  - a command or a preview does start, since most store nothing a model made; the model request inside it is what is
    refused (D6);
  - an auxiliary LLM request follows the plugin's switch (D4), which the owner chose knowing that suggestions, Iris
    and OOC store their answers.
    For previews the owner named a confirmation; this plan shows a note on the result instead (its own choice): a
    confirmation is answered once and forgotten, while the misleading part of a preview is the result on screen.
- **D4. A synced switch per plugin for auxiliary requests, covering every one that runs a replacer.** (Owner,
  2026-12-05.) Off by default. Whether a plugin's replacer matters outside the main generation is a fact about the
  plugin, the same on every device. Every request through `requestChatData` is covered and not only the three that
  store a result (suggestions, Iris, OOC): one check in `requestChatData`, one in the OOC session and one where Iris
  takes the question, in place of a tag on each caller. Requests that run no plugin replacer on any device (a local
  model's summary, image generation, transcription, embeddings, machine translation) are not covered: a withheld
  plugin changes nothing about them.
- **D5. Any withheld plugin refuses a local send.** A device cannot know which hooks a plugin it did not load would
  have registered. A plugin with no generation hook that is turned off on a device therefore also refuses that
  device's local sends; the way out is to leave it on.
- **D6. The server refuses the model request, not the command.** A Lua button that only changes variables works on a
  withheld device. The tab cannot know whether a script will ask for a model, so the refusal sits in `runRequest`,
  where a job's request takes its plugin hooks. A script's writes before the request stay, and a script may ignore
  the failure, so the job also tells the tab once. The same check is the backstop for a send that slipped past the
  tab's refusal. Inference that takes no plugin hook is not refused.
- **D7. Memory commands are not refused as such.** Detached memory work uses no tab's plugins on any device, so a
  withheld device changes nothing there. Only the in-job writer (a `request` trigger, a plugin memory model) is
  stopped, through D6.
- **D8. No fallback, no foreign job, no hosting while a plugin is withheld.** Each of the three would run a
  generation on a tab that lacks the plugins: the first two silently or with a job error, the third for another
  device.
- **D9. The list lives in `localStorage`; a load for now lives in the page.** The tabs of one origin in one browser
  profile share the list, as they share the handoff and remote-send preferences. The page's sets make "until reload"
  literal, and a plugin loaded for now counts only once its startup has settled (`pluginsStarted()`, the barrier
  remote host sends and takeovers already use). The startup's outcome is not checked: it does not say which hooks a
  script registered (one that throws after registering keeps them, one that registers from a timer reports ready
  first), and an enabled plugin on any device is treated the same way today.
- **D10. Names are the key.** The plugin's internal `name` is its identity everywhere else (storage, arguments,
  permission times); an update keeps it.
- **D11. `enabled` keeps its meaning.** A withheld plugin is installed and enabled. Nothing that reads `enabled` for
  another purpose (import, the deferred compile, the unsupported report, grants, storage) changes.
- **D12. Display differs on a withheld device.** A plugin's `editdisplay` hook does not run where the plugin is not
  loaded. Nothing of a display transform is stored in the chat, and the caches are keyed by the handler set, so the
  difference stays on that device. The settings banner says it.
- **D13. No reload request to the host is added.** An argument edit reaches the host's instance on its next read. A
  plugin that reads its stored settings once at start needs the host plugin reload the settings page already has.
- **D14. A refused suggestion says so in place.** (Owner, 2026-12-06.) Suggestions are requested after each reply and
  their failures are silent today, so the auxiliary refusal of slice 4 alone would leave the suggestion area empty with
  no reason. A dialog would appear after every reply; one line where the suggestions would be tells the user once per
  reply without interrupting.

## Limitations

- **A plugin loaded for now that did not register its hooks.** "Ready" means the startup settled, not that it
  succeeded. A script that throws at its start before it registers, or one that registers from a timer, an unawaited
  call, or a permission-gated registration its startup did not await, leaves the plugin counted as loaded while a
  hook is missing: with no other plugin withheld, a job this device starts then runs without that hook and carries no
  withheld flag, and nothing tells the user the hook was missing. The same holds for an enabled plugin on any device
  today. The reply can be rerolled once the plugin has registered; a plugin that failed for good needs its cause
  fixed and another load first. A page reload turns the plugin off here again. A plugin whose startup never settles
  stays withheld; any UI it has already registered stays available. A fix would compare a job's manifest with what
  each plugin is expected to register, which no plugin declares today.
- **A job that outlives a load for now.** A job this tab created while a plugin was loaded for now and no other
  plugin was withheld (a command, an empty Send, a reroll by removal, a plugin's or Autopilot's send, a send with
  remote send off) carries that plugin's hook categories and no withheld flag. If the page reloads before the job
  ends, the tab resumes it with the plugin withheld, and the rest depends on the callbacks the job still makes: none
  for a missing category, and the job ends as usual; one for a category no loaded plugin registers, and the job ends
  with the missing-hook error (a missing provider is an ordinary provider failure); one for a category another loaded
  plugin registers, and that part runs without the first plugin's hook, with no warning. The reply can be rerolled or
  sent again. Turning a plugin off here during a job this tab owns has the same effect without a page reload, as the
  power button has today. A fix would freeze per-plugin membership in the manifest.
- **A job this tab took over earlier.** A tab that owns a job it did not create, and reloads while a plugin is
  withheld, does not claim that job again. The job goes on as any job whose owner left: its creator can take it back
  and another device that accepts handoffs may take it. Without another owner, a required callback can fail at its
  effective deadline, bounded by owner absence. Optional reply hooks follow their existing disconnect policy:
  undelivered listeners are recorded as skipped, delivered listeners as missed, and the completed reply is kept. It
  needs a handoff taken before the plugin was turned off here, and a reload during that job.
- **Mixed builds.** A server older than slice 3 drops the manifest's new field, so a command's model request is not
  refused there until the server is upgraded; a tab older than slice 1 ignores the device list and loads every
  enabled plugin until it reloads.
- **Two tabs editing the list at once.** Each write replaces the whole stored list, so of two edits made in the same
  moment in two tabs of one origin the later one wins.
- **Body interceptors outside the request path.** A plugin's body interceptor on an opted-in fetch (the Ollama model
  listing, for example) does not run where the plugin is withheld, and the auxiliary switch does not refuse that
  fetch. The switch is about LLM requests.

## Not In This Plan

- Relaying an empty Send, a reroll by removal or a command to the host. It would turn the refusals of slice 2 into
  sends; it changes the relay contract and the reroll history's guarantees.
- An exemption per plugin from D5 ("this plugin has nothing to do with generation").
- Turning off a plugin's generation hooks while keeping its UI on a device.
- A change callback for plugin storage, or an automatic host reload after a settings change.
- A persisted, whole-device "no plugins" mode built on safe boot.
- Any change to what the host does with a remote send, to the handoff rules on the server, or to detached memory work.

## Manual Checks

Run on a phone that sends through a remote host, with one plugin that registers a before-request replacer and its own
settings entry installed on both. Unrun checks go to `docs/backlog/manual-checks.md` at close-out.

- Turn the plugin off on the phone. The host still lists and runs it; the phone's settings no longer show the plugin's
  own entry, and the phone's next page load starts without the plugin's iframe.
- Send with text from the phone: the reply is generated on the host with the replacer applied.
- On the phone, an empty Send and a reroll of a two-reply tail are refused with the message, and the chat is
  unchanged. A one-reply reroll goes through the host.
- Stop the host. A Send from the phone shows the relay's reason and the extra line, and creates no reply.
- A prompt preview on the phone shows the note with the plugin's name.
- A Lua button that only sets a variable works on the phone. One that calls `LLM` reports the failure message.
- "Load until reload" brings the plugin's settings entry back; a page reload removes it again and the list still has
  the plugin off.
- Mark the plugin "Also needed for auxiliary requests" on the desktop. On the phone, an Iris question and an OOC
  question are each refused with the message, and after a reply the suggestion area shows the one-line note in place
  of suggestions. Clear the switch: they run again.
- Turn "accept handoffs" on at the phone while the plugin is off there. The phone does not appear as a handoff target
  on the desktop.
- A second tab of the same browser follows a list change without a manual reload once its plugin work is idle.
