# Regex Scripts, Triggers, Lua Scripting

## Scope

This guide owns the shared regex engine, trigger and Lua semantics, their editors and the jobs that chat buttons, forms
and manual triggers start. For prompt orchestration and job admission, follow [server generation](server-generation.md).
[CBS rendering](cbs-rendering/transforms.md#display-transform) owns the tab side of display transforms.
[Translation](translation.md#translator) owns the browser’s `applyEdittransRegex`, and
[characters and modules](characters-modules.md#modules) owns module selection. The author examples are in
`src/etc/docs/regex.cbs`.

## Files

- `shared/scripts/regex.ts`: the worker's regex engine. See `runRegexScripts` for flags, order, directives and the CBS
  skip rule, `RegexScriptRun` for host calls, and `regexScriptCacheKey` / `createScriptCache` for cache behavior.
- `shared/scripts/regexRows.ts` validates regex JSON files (`readRegexRows`) and the fields used by the editor and both
  runtimes (`hasRegexFields`).
- `shared/triggers.ts`: persisted trigger types (`triggerscript`, `triggerEffect`) and the v2 layout, documented on
  `triggerscript`. `server/src/prompt/triggers.ts` executes triggers (`createTriggerRuntime`).
- `server/src/scripts/workerPool.ts`: the script worker pool (`createScriptWorkerPool`, `createLuaBudget`,
  `resolveJsonLuaPath`, the `MAX_*` bounds). `server/src/scripts/worker.ts`: one worker (`REGEX_SCRIPTS_MODE`,
  `RegexScriptsInput`, `runRegexOp`, `RegexOp`). `server/src/scripts/smoke.ts`: the pool's smoke checks.
  `public/lua/json.lua`: the JSON library the workers load.
- `server/src/lua/runtime.ts`: the Lua engine in a worker (`createLuaRuntime`, `LUA_PRELUDE`, `declareBuiltins`,
  including `request` and `logMain`). Check `installValueGuard` and `installHook` when upgrading wasmoon.
  `server/src/lua/bindings.ts`: a job's Lua and trigger host functions (`createLuaBindings`, `LuaJobFatalError`).
  `server/src/lua/runEnded.ts`: `LuaRunEndedError` tells host calls and their model requests that the handler ended.
  `server/src/lua/egress.ts` owns `request` admission, address pinning and limits (`serverLuaRequest`,
  `validateEgressUrl`).
- `server/src/prompt/scripts.ts`: job and transform adapters for the script worker (`runScriptTail`,
  `createScriptProcessor`, `runLuaEdit`). `server/src/jobs/runSetup.ts` binds triggers and the slash-command executor to
  the job's chat.
- `src/ts/process/regexFiles.ts`: `exportRegex`/`importRegex` for the regex editors.
- `src/ts/process/serverCommands.ts`: the tab's side of command and send jobs and their follow. `runServerButton`,
  `runServerManualTrigger`, `runServerJob`, `followJobToEnd`.
- `src/lib/ChatScreens/Chat.svelte`: captures the row's target and dispatches jobs (`handleButtonTriggerWithin`,
  `handleFormTriggerWithin`). `server/src/jobs/commandRunner.ts` runs the interaction (`runLuaInteractionTrigger`,
  `runManualTrigger`).
- `src/ts/process/command.ts` dispatches composer slash commands (`processMultiCommand`).
  `server/src/prompt/commands.ts` executes trigger slash commands (`createCommandExecutor`). Both use
  `isRetiredMultisend` from `shared/slashCommands.ts`.
- `src/lib/SideBars/Scripts/RegexData.svelte`, `src/lib/SideBars/Scripts/RegexList.svelte`: the regex editor.
- `src/lib/SideBars/Scripts/TriggerList.svelte` selects v2 or Lua, shows `triggerLegacyUnsupported` for legacy triggers
  and loads the v2 editor on first use through `lazyComponent`.
- `src/lib/SideBars/Scripts/TriggerV2List.svelte`: the v2 editor. `effectCategories`, `checkSupported`,
  `makeDefaultEditType`, and the block helpers `deleteEffect`, `copyEffect`, `getInsertIndent`, `getBlockRange`.
- `src/lib/SideBars/Scripts/triggerEffectDisplay.ts`: the v2 effect list's summary markup (`formatEffectDisplay`, given
  the editor's `checkSupported` answer) and its drag-preview text (`effectDisplayText`).
- Editor bindings: `src/lib/SideBars/CharConfig.svelte` for character regex and triggers,
  `src/lib/Setting/Pages/PromptPresetSettings.svelte` for preset regex, and
  `src/lib/Setting/Pages/Module/ModuleMenu.svelte` for module regex and triggers.
- See [CBS and Markdown playgrounds](cbs-rendering/display.md#client-host-and-renderer) for the rendering paths.

## Flows

### Script stages

- A send with new character-chat input runs the `input` trigger and `editinput` before appending the user message
  (`runPromptSend`). Unless the chat sets `firstMessageDisabled` or a message disables all before it
  (`disabled: "allBefore"`), `assemblePrompt` processes the greeting with `editprocess` before `start`. If the trigger
  returns a result, assembly rereads history before `editprocess` runs on those messages. The send tail runs
  `editoutput` before `output`.
- `runOnCopy` returns null when neither the character nor its modules have triggers. If none of the registered triggers
  match the stage (`triggerSelected`), it keeps the unchanged result so `start` still refreshes history. It skips the
  chat diff and copies the fallback chat only on read. A supplied system prompt still goes through token counting.
- In prompt assembly, `assemblePrompt` calls the Lua `editRequest` hook. For each request attempt, `runSetup.ts`
  supplies the native `request` trigger, and `server/src/llm/outer.ts` runs it after the plugin before-request
  replacers. A nonfatal trigger error keeps the messages entering the trigger, while aborts and latched failures end the
  request. Standalone tab LLM calls have no job `request` trigger.
- [`editdisplay`](cbs-rendering/transforms.md#display-transform) goes through `/api/transform` from `ParseMarkdown` and
  `transformClient.ts`. [Translation](translation.md#invariants) runs `edittrans` in the tab.
- The server script worker calls the main-thread host for CBS and repeat-back. `runRegexScripts` sends each matching
  effect to `applyEffect` immediately and returns the final text. A worker failure ends the run. A fatal host answer
  must latch and abort because the engine catches errors per script. See `REGEX_SCRIPTS_MODE` in
  `server/src/scripts/worker.ts` and `runScriptTail`.
- The worker observes rejections on promises passed into Lua. A script can discard a helper or catch its error with
  `pcall` around `:await()` without interrupting another coroutine. A rejected handler still reports its own error.
- For Lua edits, the worker receives the JSON measured by the pool and still runs the script and its `callListenMain`.
  With no matching listener the default dispatcher returns the serialized value directly when `json.lua` would preserve
  it. Parsing still produces a detached result. Form metadata also reuses the measured JSON.
- When the serialized data and metadata exceed `MAX_TASK_JSON_CHARS`, the pool refuses the task before dispatch.
  `runLuaEdit` keeps the original content as for other load failures. Pool faults and timeouts still end the run. The
  runtime marks `timedOut` on a failed CPU budget check. A handler error that mentions a timeout remains a script error,
  which the job logs.
- Extra reply candidates run `editoutput` in a private scope; a registered browser `editoutput` hook omits them
  ([streamed and buffered replies](server-generation.md#streamed-and-buffered-replies)).

### Command jobs

- The chat row captures its chat before dispatch. Lua buttons call `runServerButton`, manual triggers call
  `runServerManualTrigger` (also used by the composer’s `/trigger`), and forms submit `command.type: "form"` to
  `runServerJob`. The tab pins the target and preflights its binding and resource saves before create. A timed-out save
  wait refuses the command without cancelling the shared save (`prepareServerJob`, `waitForResourceFlush`).
- The row, `runServerCommand` and `prepareServerJob` refuse an archived group chat. See `handleFormTriggerWithin` for
  the form's chat check, values and remount rule. `server/src/routes/generations.ts` caps the form's `values` JSON at
  `MAX_FORM_VALUES_BYTES` (64 KiB of UTF-8) and `runLuaInteractionTrigger` passes the key and values to `onFormSubmit`.
- Fresh server admission refuses a trashed chat with `chatTrashed` or an archived group with `groupArchived`. See
  [generation admission](server-generation.md#generation-admission).
- Commands share the [plugin chat instance lifecycle](plugin-chat-instances.md#creation-and-binding). The tab can wait
  for instances before preflight and binds them for its own creation before `onStart` and the follow. If `onStart`
  throws, the tab still follows the admitted job to release its holds (`runPinnedServerJob`).
- `runLuaInteractionTrigger` routes `onButtonClick` and `onFormSubmit` runs through `setup.runLua` (entering
  `withChatReadView`), dispatching to the character's Lua scripts and then the modules' under one job budget.
  `runManualTrigger` runs `createTriggerRuntime` on a working chat copy. See the runner comments for handler failure,
  load failure and stop behavior.
- When Lua returns or a handler raises a recoverable dispatch error, the pool cancels that handler's unfinished host
  calls with `LuaRunEndedError`. Later handlers can still run. An explicit abort or timeout still ends the job.
- `risu-id` travels in `context.triggerId` for the job's `{{trigger_id}}`. The row sets the browser's
  `CurrentTriggerIdStore` in `onStart` for display and defers clearing it for 100 ms after the follow. The owner token
  keeps an older job's cleanup from clearing a newer trigger's value (`handleButtonTriggerWithin`).
- `followedJobsOf` makes a followed command job stoppable on the selected chat. See `abortChat` in
  `src/lib/ChatScreens/DefaultChatScreen.svelte` and the `followedJobs` contract in `serverCommands.ts`.
- A job whose creating tab withheld a plugin ([off on this device](plugin-sandbox.md#off-on-this-device)) carries
  `hooks.pluginsWithheld`. `runRequest` in `server/src/lua/bindings.ts` then fails each of its requests except a
  `previewPrompt` body (`previewBody`): after `fence` and before tools, the `request` trigger or a plugin callback, with
  `messages.errors.pluginsWithheld`. The job's first refusal also sends one `alertError` notice.
- Under that refusal Lua `LLM`, `axLLM` and `simpleLLM` get `success: false`, `v2RunLLM` writes `null`, and the command
  ends as its script ends. The in-job memory writer and a send fail as for any failed request.

### Lua callbacks to the tab

- `alertInput` accepts an optional string default. The prelude and `alertInputMain` forward it as the job question's
  `defaultValue`, which `src/ts/network/jobChannel.ts` passes to the dialog. A non-string is omitted before the
  primitive host boundary.
- `generateImage` forwards `orientation`, a nonempty `name`, and the NovelAI per-character `characters` and `use_coords`
  options through `generateImageMain`. The prelude marks an encode failure or JSON over `MAX_IMAGE_OPTIONS_JSON_BYTES`.
- `parseLuaImageOptions` in `shared/naiImageOptions.ts` returns an `Error:` string for an invalid option before
  dispatch. The prelude drops a non-string `name`, and an invalid position axis falls back to automatic placement.
- For `generateImage`, the owning tab generates and stores the named inlay, then returns its id for the Lua
  `{{inlay::id}}` result. See `CallbackPayloads.generateImage` in `shared/jobs.ts` and [media](media-aux.md#flows) for
  the image request.

### Trigger writes and slash commands

- `createTriggerRuntime` caps each variable string (including local and temporary values) and each written lore text
  field at 10,000,000 UTF-16 code units. Array growth and literal splits allow 100,000 entries. The runtime checks the
  size of lore slot substitutions before expansion. In `v2ModifyLorebookByIndex`, `{{slot}}` inserts the stored name,
  key or content literally. The order slot keeps zero and defaults to 100 only for a missing order. Exceeding a limit
  throws `TriggerEffectLimitError` and preserves earlier writes.
- `runOnCopy` snapshots the live chat as a detached baseline. `triggerChatCopy` gives the trigger its own chat object
  and message list. Native effects and Lua setters replace changed rows and nested metadata so `applyTriggerChat` can
  skip shared values and compare only replacements. A new message id applies only to its occurrence in the write.
- When no character or module effect passes display selection and the allowlist, a render keeps its text without copying
  the character or message list. Reading the result's chat still yields a separate list.
- Character, lore and persona setters compare with storage after flushing pending metadata and again on a write retry.
  An equal value succeeds without advancing the revision or emitting a record. The author's note effect compares against
  the live chat including pending changes.
- `runOnCopy` applies pending copy edits before `v2Command` dispatch and refreshes the copy and baseline from storage
  after it. `createCommandExecutor` reads the live chat before each command. Later trigger edits build on the commands'
  writes, and a later append follows any messages the commands added.
- At the end of the trigger, `applyTriggerChat` in `server/src/jobs/chatResult.ts` applies the remaining copy edits as
  one revision-checked write. A row, field or `CHAT_META_MERGE_KEYS` entry changes only while its stored value still
  matches the baseline, so other writers' edits survive; its comment has the reorder rule. A metadata flush can advance
  the revision and cause a trigger's reorder to be dropped while its other changes apply.
- A retired `/multisend` segment consumes the rest of the pipeline. The composer shows a removal notice, and the server
  executor consumes it silently. `v2Command` skips a leading literal token before CBS and the trigger proceeds to its
  next effect. See [Limitations](#limitations) for evaluated operands.

## State

- `customscript.type` is a string in `shared/database.ts`. The active sources are `presetRegex` in the bound prompt
  preset, `customscript` on the character and `regex` on the enabled modules. Each editor passes its own list to
  `exportRegex`. Characters own `triggerscript` and modules own `trigger`.
- `importRegex` and the regex JSON branch of `importModule` reject a malformed file as a whole. They give missing or
  null comments a blank name. For stored rows, `RegexList.svelte` keeps malformed entries removable and shows unnamed
  scripts without changing them. `runScriptTail` and `applyEdittransRegex` skip rows missing valid execution fields.
- Valid regex rows keep their open state by identity. Dragging resumes when the last open row closes or unmounts.
  `RegexData.svelte` only writes safe integers to the order action. A valid edit can replace a legacy `<order NaN>`.
  Output edits and mode changes refresh chat rows only when the current or former mode affects rendering. `editdisplay`
  waits for [flushResources](resource-sync.md#flushresources) before refreshing, including when switching to
  `edittrans`. Other `edittrans` changes refresh immediately. Name changes keep the rows mounted.
- V2 JSON uploads reject the whole file if an effect lacks a nonempty string type or supplies a nonnumeric indent.
  Stored rows without a usable type stay removable. The editor suspends effect moves and clipboard operations for that
  trigger until those rows are removed. Summaries, closing rows and guides use `effectDisplayIndent`. The editor matches
  each block to the next closing row at its body indent and measures the guides after DOM updates.
- `leaveEffectList` captures both panes' scroll positions before the palette or edit form replaces them. Switching
  triggers resets the effect pane.
- Runtime variables live under `chat.scriptstate["$" + key]`. See `chatVarText` in `server/src/lua/bindings.ts` for
  Lua's stored values and [reroll in place](server-generation.md#reroll-in-place) for variable restore and rollback. V2
  display and request setters write to temporary variables (`createTriggerRuntime`).
- `runScriptTail` filters preset, character, then module scripts by mode. With no scripts of that mode it skips the
  worker and still runs the dynamic-asset stage. Each job or transform target keeps its own final texts and asset
  matches. The [embedding service](embeddings.md#state) also shares unique best matches across runs. Pure `editprocess`
  worker results enter the server-wide `createSharedScriptCache`
  ([process memory](server-generation.md#process-memory)). See `runScriptTail` for purity, cache hits and effect replay.
- An `editprocess` run stays pure while its only host calls are `parse` on CBS-free text (`isCbsPlainText`), which still
  runs the fence and the CBS budget; a CBS parse, `@@repeat_back` or an effect makes it impure for good.
- Each script worker caches compiled expressions; see `runRegexScripts` for its size, lending and `lastIndex` rules. It
  showed no end-to-end gain on a 30-message miss
  ([measured](../reports/measurements/server/transform-miss-profile-2026-12-03.md)).
- Inlay records that Lua request helpers write (`writeInlay` in `server/src/lua/bindings.ts`: signatures and audio) take
  `created` from the clock on first write. A replacement keeps the stored record's `created`, absent included. The
  [`inlays` kind](server-resources.md#resource-routes) refuses a `created` that is not a finite timestamp.
- When testing ties in script priority, follow the server order above or the
  [tab translation order](translation.md#invariants) for `applyEdittransRegex`.

## Coupling

- Changes to command dispatch reach [job recovery](network-jobs.md#job-recovery),
  [callback hydration](chat-store.md#callback-hydration) and [resource flushing](resource-sync.md#flushresources).
- Changes to request trigger timing reach [LLM request interception](llm-requests.md#request-interception).
- Changes to the tab's provisional display or plugin display hooks reach
  [display transforms](cbs-rendering/transforms.md#display-transform).

## Invariants

- Preserve `customscript.type` and the serialized trigger discriminators and block layout documented on `triggerscript`
  in `shared/triggers.ts`. Legacy `conditions` with entries suppress runtime execution (`triggerSelected`).
- Keep the editor and runtime on `displayAllowList` and `requestAllowList` from `shared/triggers.ts`. See
  `checkSupported` and `effectRunsIn`.
- Low-level effects are filtered in the UI and checked at runtime via `trigger.lowLevelAccess`, derived from the owning
  character or module rather than the stored trigger's claim. Lua edit hooks always run with `lowLevelAccess:false`.
- `v2Command` must pass the initiating trigger's grant and nesting depth to the server's `processMultiCommand`. Without
  the owner's grant, `/speak` preserves the pipe and skips provider work. Later commands still run.
- `v2SetPersonaDesc` requires that grant to write the effective shared persona and belongs in the editor's Low Level
  palette; `v2GetPersonaDesc` stays in Data.
- Without the owner's grant, Lua `getTokens`, `v2Tokenize`, `/test_lorebook`, and trigger-added system-prompt slots use
  the model's local counting fallback without changing settings. Mixed or unknown slot provenance stays local across
  nested runs.
- Trigger mode changes and V2 imports capture the editor owner and backing-list identity before waiting, cancelling on
  owner/list replacement or editor destruction.
- The v2 effect form captures the owner, trigger and effect identities and the affected block before detaching.
  `saveEffectEdit` resolves them again and keeps the draft instead of saving when any changed.
- `isRunTriggerTarget` requires nonblank names for `v2RunTrigger` Save and dispatch and for `/trigger` after pipe and
  CBS expansion. Names match exactly. Save requires nonblank indexes and accepts zero, variable names and CBS
  expressions.
- Regex deletion captures owner and row identity before confirmation and resolves that row again before removal;
  `RegexList.svelte` imports call `importRegex([])`, abort on cancel or changed owner/`recordValueIdentity`, and append
  to the current list.
- `TriggerV2List.svelte` blocks `deleteEffect` and `copyEffect` on `v2EndIndent` and `v2Header` (and `copyEffect` on
  `v2Else`), rejects standalone structural markers at `clipboard.value[0]` in `pasteEffect` while allowing valid effect
  pastes onto `v2EndIndent`, and clamps `selectedEffectIndex` to `-1` when the effect list becomes empty. Paste and
  palette insert on `v2Else` preserve its pairing with the If by inserting first in the Else body.
- `regexScriptCacheKey` shares `parseFlagActions` with execution. It expands the input pattern when `ableFlag` is on and
  an action is `cbs`, including comma-separated blocks such as `<cbs,no_end_nl>`. Its `onPattern` passes the same
  expanded patterns to the shared `editprocess` cache key (`sharedScriptKey` in `server/src/prompt/scripts.ts`). The
  job-local key is one JSON tuple (text, mode, chat, message index, and per script its pattern, replacement, flag,
  enabled flag and literally-empty source), so no field can run into the next.
- `v2RunTrigger` and `/trigger` share `MAX_TRIGGER_DEPTH` of ten nested calls after the initial run, including with
  low-level access. A deeper call is skipped. Siblings and later commands still run. The job's `MAX_TRIGGER_EFFECTS`
  limit of 100,000 covers all runs. The effect loop in `createTriggerRuntime` fences cancellation and yields after 50 ms
  so aborts and pending I/O can run.
- Lua chat getters expose the stored message id as both `id` and `chatId`. Live and working-copy `setFullChat` use
  `fullChatMessages` in `server/src/lua/bindings.ts` to retain stored metadata when matching rows. Before matching, a
  role other than `user` becomes `char` and missing data becomes empty text, as for `addChat`. A positional match
  requires equal role and text. Unmatched input rows get fresh ids, and omitted rows are removed.
- Each live Lua run reads the chat through one view captured at its start (`withChatReadView`, entered by `runLua`).
  Indexes resolve against that view plus the run's own accepted writes. Indexed setters refuse with a warning when the
  target field changed since the read, insertions refuse when their anchor is gone, and live `setFullChat`
  (`setFullChatMain`) fails closed without a read view or when the stored chat differs from the view.
- Queued variable and note setters update the view's stored baseline immediately. They leave the visible message list
  alone. The flush advances the view's revision only across the job's own write, never an external edit. When the stored
  field delta exactly matches the queued primitive values, the job scope reuses its updated metadata.
- A live Lua read view shares the scope's message lists, rows and nested metadata. Replace these on edits to preserve
  the view across awaits. Frozen display runs read the target's fixed transcript directly.
- A trigger effect or Lua function that changes a character writes one field of the run's character; never the selected
  index or the whole working copy.
- While the job's chat is pinned to a character version snapshot, `patchCharacter` in `server/src/lua/bindings.ts`
  writes no card field (`CARD_SNAPSHOT_FIELDS`) and no lore entry of the chat's owner. It reads the stored chat's pin
  inside the write and its retry, because another tab can pin the chat while a script awaits. A Lua setter then writes
  nothing, and a trigger effect warns and skips. Chat-local writes (`localLore`, `scriptstate`, chat variables) stay
  allowed. Getters read the pinned card ([effective character](server-generation.md#effective-character)).
- A lore effect writes one `globalLore` entry through `applyGlobalLoreChange` inside each revision-checked write, so
  another writer's edit to a different entry survives the run. An entry with an `id` takes each set field only while it
  holds its read value or the new one, and a removal needs the whole entry unchanged. A legacy entry without one needs
  an unchanged value at its index. Outside display mode the trigger's copy takes the change only after the write is
  accepted.
- The v2 editor renders `formatEffectDisplay` output with `{@html}`. Preserve its escape of stored values and fallback
  type names and its numeric indent coercion. Language description templates supply the trusted markup.
- Preserve the worker's access gate for Lua `request`. `declareBuiltins` returns Lua `nil` when the key lacks low-level
  access, before the worker pool calls `serverLuaRequest` on the main thread.
- Lua values cross a typed store boundary. `server/src/lua/bindings.ts` (`createLuaBindings`) and
  `server/src/tests/luaBindings.test.ts` own each getter's missing-character and access results, setter value types, and
  conversion of non-finite numbers. Trigger variable serialization and lore insert order are in
  `server/src/prompt/triggers.ts`.
- While reroll history hides the carrier, Lua getters and indexed setters share that view. Setters write by message id,
  and insertions beside the carrier anchor as trigger insertions do. Live `setFullChat` keeps the hidden carrier after
  its nearest surviving predecessor. The server slash commands `/comment`, `/cut` and `/del` resolve "last" and indexes
  through the required `CommandHost.historyMessages` view, which excludes the hidden carrier.
- Lua and native lore lookup differ. See `getLoreBooksMain` and `upsertLocalLoreBookMain` in
  `server/src/lua/bindings.ts` for merged reads and chat-local writes.
- Character and lore effects warn and skip missing targets. See `applyGlobalLoreChange` for stale or duplicate entries
  and `v2SetLorebookActivation` for invalid indexes. A character patch refused by the store ends the job through the
  `LuaJobFatalError` latch.

## Recipes

- Add the mode to `RegexData.svelte`. For a server mode, extend `RegexScriptMode` in `shared/scripts/regex.ts` and wire
  the server caller. For a translation-only mode, update `applyEdittransRegex` in `translator.ts`.
- Add a regex flag: add it to the UI in `RegexData.svelte`, parse the `<...>` metadata in `parseScripts` and implement
  it in `executeScript` (both in `shared/scripts/regex.ts`, strict-checked by the server `tsc`), and add the translator
  equivalent if needed.
- Add a v2 effect:
  1. Add the type and union member in `shared/triggers.ts`.
  2. Update `effectCategories` and `makeDefaultEditType` in `TriggerV2List.svelte`. Check availability with
     `checkSupported`.
  3. Add the field editor branch.
  4. Add a case to the server runtime (`server/src/prompt/triggers.ts`).
  5. Update the allowlists (`shared/triggers.ts`) if the effect should run in display or request mode. A display effect
     that reads the chat, a variable outside `getVar`, a clock or a random value marks the run's `DisplayReadTracker`
     ([transform read guards](cbs-rendering/transforms.md#transform-read-guards)).
  6. Add the `triggerDesc` language key in `src/lang/en.ts`.
- Add a block-type v2 effect: also update `deleteEffect`, `copyEffect`, `getInsertIndent`, `getBlockRange`, and
  `opensBlock`, which `saveEffectEdit` and `affectedBlockEnd` use to generate and bound the closing `v2EndIndent`.
- Add a Lua API: the server bindings (`server/src/lua/bindings.ts`, with the guard of its provenance), plus the prelude
  wrapper in `server/src/lua/runtime.ts` if it is async or JSON-based. Add a case to
  `server/src/tests/luaBindings.test.ts` (the name contract). A display run treats a binding missing from
  `classifiedDisplayBindings` as reading everything; list it there once its reads are tracked or keyed
  ([transform read guards](cbs-rendering/transforms.md#transform-read-guards)).
- Change a slash command: check `processMultiCommand` for the composer and `createCommandExecutor` for `v2Command`.
  Update the `/?` help of each executor whose command set changes. For `/trigger`, follow [Command jobs](#command-jobs)
  and the server's nested path in `runSetup.ts`.

## Tests

- The pool starts and replaces workers on demand. For timed cases, `warmScriptWorkers` in
  `server/src/tests/warmScriptWorkers.ts` runs concurrent regex probes before measurement.
- Regex and the worker boundary run with
  `pnpm --silent test:agent server/src/tests/{regex,regexScriptsTask,scriptWorker,scriptWorkerOptions}.test.ts src/ts/translator/edittransRegex.test.ts`.
- For triggers, permissions, Lua and command dispatch, use
  `pnpm --silent test:agent server/src/tests/{triggerRuntime*,luaRuntime,luaRuntimeCharge,luaBindings,luaBindingsFences,commandExecutor,manualTriggers,commandRunner}.test.ts`.
  For form admission use `server/src/tests/generations.test.ts`.
- `server/src/tests/triggerRuntimeHarness.ts` supplies the split trigger suites with controlled job services and the
  real worker regex engine.
- For trigger writes use `server/src/tests/{manualTriggerMetadata,chatMetadataCoalescing,chatResult}.test.ts`.
  `server/src/tests/promptRunner*.test.ts` runs an end-to-end send through real Lua and regex workers with a fake
  provider and a plugin hook. `promptRunner.scriptCache.test.ts` covers the shared `editprocess` cache.
- Lua dialog defaults and image options cross the job channel. `src/ts/network/jobChannel.test.ts` covers the dialog
  default, `jobChannel.callbackHandlers.test.ts` the image names and options on the tab side,
  `shared/naiImageOptions.test.ts` the option validation, and `server/src/tests/luaBindings.test.ts` the bindings and
  the `created` stamps of `writeInlay`.
- For the editors and tab dispatch run
  `pnpm --silent test:agent src/lib/SideBars/Scripts src/ts/process/{command,serverCommands*}.test.ts src/lib/ChatScreens/Chat.test.ts`.
  The rendered display integration runs in `e2e/transformGolden.spec.ts` and `e2e/serverTransform.spec.ts`.
- `src/ts/process/tests/serverCommandsHarness.ts` supplies the shared chat fixture and job transport stubs to the split
  tab suites.
- The withheld-plugin refusal: `server/src/tests/luaBindings.test.ts` (Lua and `v2RunLLM` results, the create body's
  400), `luaBindingsFences.test.ts` (one notice per job, abort first) and `memoryTaskHost.test.ts` (in-job memory
  refused; preview body, detached memory, completions and embeddings made).
- Some worker, Lua, trigger and prompt cases are slow. Use `pnpm --silent test:agent --all <file>` for an affected file
  and see the [slow-test table](test-harness.md#slow-test-table) for membership.
- Not tested: most v2 block-editor interactions, the chat row's trigger-id owner token, and following a command job
  after `runPinnedServerJob`'s `onStart` callback throws.

## Known Hazards

### Limitations

- A literal `v2Command` with `/multisend` after another command runs CBS on the whole line before the retired segment is
  consumed. A variable-sourced line evaluates the variable name, then the executor consumes any retired segment.
  Decision: owner, 2026-11-23.
- See `triggerEffect` in `shared/triggers.ts` for legacy effect execution. Decision: `triggercode` is legacy and
  unsupported (`TriggerList.svelte`, Files above).
- Character and lore writes, pending metadata and mutating slash commands can commit before the run ends. Waits can
  expose intermediate revisions. See [Trigger writes and slash commands](#trigger-writes-and-slash-commands). Decision:
  owner, 2026-11-10 (known-issues review): no transaction or rollback policy is wanted.
- An enabled empty flag starts with legacy `g` before move handling and normalization. See `runRegexScripts` and
  `server/src/tests/regex.test.ts`. Decision: owner, 2026-11-10 (known-issues review): compatibility with existing
  cards.
- `v2Calculate` substitutes chat variables and calls the calculator directly, outside the CBS evaluator's cooperative
  work/time budget; expensive expressions can hold the server thread. Decision: owner, 2026-11-10 (known-issues review):
  isolation would be designed with the server CBS thread (server-generation).
- On a chat pinned to a character version snapshot, trigger, Lua, and MCP writes to card fields are refused while
  chat-local `localLore` and `scriptstate` writes go through ([invariant](#invariants)), so a script that edits its own
  card behaves differently once its chat is pinned. Decision: Character Versions D6,
  [archive](../archived-plan/README.md).

### Gotchas

- In `server/src/tests/scriptWorker.test.ts`, the gated `summed across them` and `right after a resumption` cases can
  exhaust their Lua budget under load before exercising their intended distinction; a passing gate alone does not prove
  those distinctions. `luaRuntimeCharge.test.ts` checks summation with a controlled clock.
- `src/ts/process/serverCommands.ts` `followJobToEnd` accepts the terminal result even when a resumed reply is already
  present and streaming; successful completion need not increase the message count, so recovery must not use that count
  as its success check.
- Job `scriptstate` and `note` setters batch until a microtask or explicit flush. A Lua worker waits for each
  synchronous host reply, so outside a trigger's working copy each live variable write lands before the next call. Chat
  writes flush first, so their refusal preserves earlier setters (`createChatMetadata` in `jobScope.ts`).
