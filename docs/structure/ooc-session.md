# OOC Session: Questions Beside the Chat

## Scope

This guide covers per-chat OOC questions, answer paths, partial answers, pruning, panel actions, toggle settings and
`POST /api/ooc/answer`.

- See [server generation](server-generation.md#prompt-job-execution) for preview assembly,
  [chat store](chat-store.md#map-merges) for `oocLog` merges, [persistence](persistence.md) for validation and
  [LLM requests](llm-requests.md#request-routing) for request routing.
- Follow [UI](ui-theming.md#dialogs-popovers-and-portals) for dialog layers, [Escape order](app-shell.md#escape-order)
  for key handling, [settings](settings-i18n.md#prompt-editors) for the preset's `oocToggles` editor and
  [chat pipeline](chat-pipeline.md) for sends.

## Files

### Session module

- `src/ts/ooc/oocSession.svelte.ts` owns the tab's per-chat state and actions. Start with `askOoc`, `retryOoc` and
  `stopOoc` for a question, `refreshOoc` for its segment and `readOocSegments` for panel order. `deleteOocExchange`,
  `captureOocRemoval` with `clearOocLog`, and `toggleOocAttachment` edit the log and the next question's attachments.
  `readOocState` exposes `OocSessionState`. See [OOC question](#ooc-question) for persistence and the two answer paths.
- `src/ts/ooc/oocPartials.ts` owns journal key prefixes and removal across epochs and chats. Boot imports it even when
  the panel stays closed.
- `requestServerOoc` in `src/ts/process/request/transport.ts` posts to `/api/ooc/answer` and reads the answer with the
  request layer's SSE reader (`readEvents`). It returns an answer, `olderServer` or an error code
  (`OocTransportResult`).

### Panel and toggles

- The composer menu of `src/lib/ChatScreens/DefaultChatScreen.svelte` opens `src/lib/Others/OocPanel.svelte` through
  `src/ts/ooc/oocPanel.svelte.ts` (`openOocPanel`). The panel and `askOoc` refuse an archived group owner.
- After loading, `App` mounts the panel on first open and retains it
  ([screen selection](app-shell.md#screen-selection)). The wide panel leaves chat interactive. The narrow panel fills
  the viewport. Rows use `ChatBody` with `idx={-1}` and wait for a streamed answer to settle before translating.
- The gear opens the chat toggle switch and, when enabled, `OocToggleEditor` for `oocToggles`. Escape inside the popover
  or an outside press with no dialog open dismisses it. The panel can offer once to force a toggle on in the preset.
- `src/ts/ooc/oocToggleSettings.svelte.ts` resolves the chat's display preset (`presetOocToggles`, `useOwnOocToggles`)
  and the one-time offer (`oocToggleSuggestion`, `answerOocToggleOffer`, `oocToggleOfferHandled`).
  `src/lib/Setting/OocToggleEditor.svelte` edits a map. The panel merges the one key a person changes into the chat's
  own map (`mergeChatMeta`). Only switching that map on or off writes it whole.

### Answer route

- `server/src/routes/ooc.ts` `registerOocRoutes` mounts `OOC_ANSWER_PATH`. `server/src/app.ts` passes the generation
  runner, `LlmRequests`, the maintenance gate, the shutdown and maintenance signals, and `chatHeld`. See
  [Answer route](#answer-route-flow).

### Shared records

- `shared/ooc.ts` defines stored exchanges, segments, limits and pruning for both runtimes (`OocExchange`, `OocSegment`,
  `oocPrune`, `oocTail`, `oocToggleValues`, `oocExchangeError`). [Persistence](persistence.md) owns its validation of
  stored data.

## Flows

### OOC question

1. `OocPanel.svelte` calls `askOoc` or `retryOoc`. In `runQuestion`, `guard` checks for an active individual chat with
   no OOC flight, local send, followed job or message lock ([tab status](chat-pipeline.md#state)). Before reservation,
   `auxRequestRefusal` rejects both paths for a [withheld plugin](plugin-sandbox.md#off-on-this-device) needed for
   auxiliary requests (`pluginsWithheld`).
2. Reserve the OOC flight and pin the chat. Load the whole chat and any uncached pinned character version. Repeat
   admission with binding, version, lore override and anchor checks. Retry requires an unanswered exchange in the
   current segment. The first question anchors a segment at the latest message or `null` in an empty chat. Merge the
   question into `oocLog` before preview. Defer [pruning](#gotchas) until answer commit.
3. `answerQuestion` takes the local send slot. Both paths assemble a server `preview` for `context.oocExchangeId` and
   require `ooc: true`. The runner cuts a detached chat at the anchor, adds `oocTail` and applies `oocToggleValues`
   ([server generation](server-generation.md#prompt-job-execution)).
   - The **direct route** needs an epoch, a model other than Plugin or WebLLM and no request replacers, interceptors,
     script hooks, providers or custom MCP tools in `registeredHooks`. A `chatOutput` listener alone permits this path.
     Flush before `requestServerOoc`. Discarded or refused writes affecting the chat, order or character fail with
     `saveFailed`. Only a 404 without a code and with `error` absent or equal to `Not found` or `Not Found` falls
     through.
   - On the **job path**, `runServerJob` returns the preview prompt to the tab. Release the local send slot and call
     `requestChatData` with the captured owner and `tools: []`.
4. Both paths free the local send slot before `readAnswer`, allowing main-chat sends during streaming. Each chunk
   replaces the entire displayed answer. `savePartial` journals the first change immediately, then the latest every 250
   ms. Flush on pagehide, Stop and stream completion or failure.
5. Merge with `ifOocUnanswered`. Hold the pin and answer through a scoped flush. A refused, discarded, unconfirmed or
   superseded save reports `saveFailed` and retains the text. If another answer already exists before merging, clear the
   partial and report `alreadyAnswered`. See [map merges](chat-store.md#map-merges).

### Answer route flow

1. `registerOocRoutes` checks auth, `characterId`, `chatId`, `oocExchangeId` and client environment.
   `parseLlmRequestBody` reads mode and context after replacing `arg`, `tools`, `toolRecords` and `channelCall`. Invalid
   ids or request fields return 400.
2. Check epoch (412 `EpochMismatch`), shutdown or maintenance (503 with `Retry-After: 5`), missing or trashed chat (404
   or 409 `chatGone`), an existing answer stream or preview, and a job or lock in `chatHeld` (409 `chatBusy`). The
   process admits eight concurrent OOC answers including previews (429). Then refuse archived groups (`groupArchived`),
   missing pinned snapshots (`characterVersionGone`) and orphaned lore overrides on the
   [effective character](persistence.md#character-versions) (`chatLoreOverrideOrphaned` with `entries`), all 409.
3. Hold the maintenance gate during assembly. The generation runner gets `NO_GENERATION_HOOKS`, a channel that refuses
   asks and callbacks and a `write` that throws. Shutdown, maintenance, disconnect and `JOB_MAX_DURATION_MS` abort
   assembly. Timeout returns 504 `previewFailed`, binding refusal 409 with its code. Runner errors keep their status and
   code (`oocExchangeGone`, `oocAnchorGone`, `oocMemoryAhead`), defaulting to `previewFailed`.
4. Recheck epoch, maintenance and trash. Require messages and `ooc: true` (500 `previewFailed`). Resolve `<tool_call>`
   markers to `toolRecords` from fresh chat metadata. `LlmRequests.start` takes the client signal,
   `emitFetchLogs: false` and `outerLoop: true`. A refusal returns `requestFailed` with its status.
   `requestChatDataOuter` retries eligible failures within `requestRetrys`, respects `noRetry` and checks buffered
   answers for banned scripts and the Chat minimum. These retries share one
   [history row](diagnostics.md#request-capture-and-job-timing).
5. Return the `no-store` SSE stream through `omitFetchLogs`. The prompt stays on the server. Keep the per-chat and
   process slots until EOF, error or cancellation. The tab merges the answer.

### Panel actions

- `OocPanel.send` captures the chat and draft. Unchanged text clears once the question is stored: on `done`, or on an
  error with an `exchangeId`. The panel uses the chat's effective character for scripts and assets.
- The open panel, Delete and Clear earlier load an omitted `oocLog` via `ensureChatMetaLoaded`. Refresh starts a new
  segment on the latest message via `ensureChatTailLoaded` and refuses during a flight. These actions keep
  [windowed chats](chat-store.md#selection) bounded.
- `readOocSegments` orders earlier segments by first exchange with the current segment last. `oocAnchorKnowledge` uses
  `chatCoordinates` for whole-chat counts after the anchor. Detached preview rows prove only presence. A window missing
  the anchor leaves it unknown. Both cases show `anchorNotLoaded` and no count. Only a complete transcript can prove the
  anchor gone.
- Delete and Clear earlier pin through confirmation. Clear earlier removes just the ids captured by `captureOocRemoval`.
  Attach answered earlier exchanges to the next question (`attached`). `oocTail` places each once before the exchange
  citing it and skips earlier unanswered exchanges.
- Enabling chat toggles copies the preset map (`useOwnOocToggles`). Switching them off deletes the chat's map. If it
  holds typed text that the preset lacks (`ownOocTexts`), the panel names those toggles and asks first, and again for
  text added elsewhere during the question.
- If this device has yet to answer for the preset and the chat has neither its own map nor forced values, the panel
  offers the first checkbox whose key or label includes OOC. Acceptance writes `"1"` into the preset.

## State

- Chat metadata holds exchanges and anchors. `OocSessionState` (text, busy, error, picks) and flights are tab-local per
  `chatStatusKey`. Trash stops the flight. Permanent removal clears state and partials. The panel draft survives closing
  and switching chats. Until the chat's log holds the question, it is an unsaved
  [editor draft](ui-theming.md#editor-drafts). Expansion and translation flags reset with the open chat.
- `partialPrefix` scopes browser `localStorage` by epoch and chat. Boot discards old epochs. Retry clears a partial on
  reservation, before the second admission check. Deletion and confirmed saves clear the affected drafts, including
  pruned exchanges.
- Recovery shows the newest partial as stopped. When the log is hydrated and writes have settled, `confirmedRevision`
  uses the installed body to clear an answered draft at its revision or later, or a missing question at a later
  revision. For a legacy draft without a revision, observe the question before confirming removal.
- A chat's own map replaces the whole preset map, even when empty. Offer decisions stay on this device per preset
  (`oocToggleOfferHandled`).
- The route's `answering` set and process-wide `activeAnswers` count track [direct answers](#answer-route-flow).

## Coupling

- An OOC preview change reaches `callerErrorCodes` and the route's error mapping. When changing hook eligibility in
  `answerQuestion`, check [where plugin hooks apply](plugin-sandbox.md#where-plugin-hooks-apply).
- The answer's merge and the server's `oocLog` validation are [map merges](chat-store.md#map-merges) and
  [persistence](persistence.md). A refused OOC write in a scoped flush marks the chat's recovery draft discarded
  ([draft recovery](draft-recovery.md)).
- `parseLlmRequestBody` (`server/src/routes/llm.ts`), `readEvents` (`transport.ts`) and `LlmRequests.start` belong to
  LLM requests' [tab](llm-requests.md#tab-request-layer) and [server](llm-requests.md#server-request-layer) request
  layers. A change to their body or events reaches the direct path.
- The route is a resource route for [shutdown admission](self-host-server.md#boot).

## Invariants

- Build the OOC prompt from the stored exchange. Ignore tab-supplied prompt and tool declarations on the direct route.
  Keep assembled messages and fetch logs off that route's response.
- Store questions and answers in `oocLog`, outside transcript messages. Save the question before preview. Only the tab's
  conditional merge stores an answer. First stored answer wins.
- Pin the captured chat through the final write. Recheck the owner token and active chat (`sameChat`) before merging and
  after the flush. Enforce [lore overrides](chat-pipeline.md#invariants) on both sides.

## Recipes

- Add a refusal: the route (`server/src/routes/ooc.ts`) or assembly, `callerErrorCodes` for a job code, the mapping in
  `requestServerOoc` and `answerQuestion`, and an `ooc` string in `src/lang`. Errors that always carry a message use
  `problemWithMessage` and name their kind in `OocErrorKind`. Cover it in `oocRoute.test.ts` and `oocSession.test.ts`.
- Change what disables the direct path: the hook checks in `answerQuestion`. Keep the job path for Plugin and WebLLM.
- Change the stored exchange: `shared/ooc.ts` (validators for both runtimes and `oocTail`), then
  [chat metadata](chat-metadata.md#recipes).

## Tests

- Focused:
  `pnpm --silent test:agent src/ts/ooc shared/ooc.test.ts src/lib/Others/OocPanel.test.ts src/lib/Setting/OocToggleEditor.test.ts`
  for the tab and `pnpm --silent test:agent server/src/tests/{oocRoute,promptRunner.stages}.test.ts` for the route and
  detached assembly.
- `e2e`: `e2e/oocSession.spec.ts` runs the panel against a fake streaming provider: an answer, per-chat logs across chat
  switches, and Stop leaving the question unanswered and the transcript unchanged.
- `src/ts/ooc/oocSession.test.ts` uses the real chat store with the preview job, the answer request and the
  `/api/ooc/answer` fetch mocked.
- `server/src/tests/oocRoute.test.ts` drives the app with a fake upstream fetch, including the outer loop's retries of a
  buffered answer and the pinned character's greeting.
- `OocPanel.test.ts` stubs session actions and `ChatBody` to isolate panel state, keyboard and toggle behavior.

## Known Hazards

### Limitations

- Reloading during a stream restores only journaled text in this browser (OOC Session D5, owner, 2026-11-14).
- `tools: []` disables dispatched tool calls and [configured web search](llm-requests.md#provider-responses-and-tools)
  (OOC Session D16, [archive](../archived-plan/README.md)).
- A question loads the whole chat first (`ensureChatLoaded` in `oocSession.svelte.ts`) for the local anchor check and
  the job path, also when the direct route then answers. Decision: owner, 2026-12-09, transport-traffic audit
  (server-side anchor checks deferred).

### Gotchas

- OpenAI Responses protocol error events fail the stream with a redacted typed error, leaving the exchange unanswered.
- A new question checks `oocPrune` for capacity. Only an answer commit applies removals, so a failed question evicts no
  history. It never evicts the current segment, its attachments or the picked attachments. Unanswered exchanges and
  concurrent devices can push `oocLog` past `MAX_OOC_EXCHANGES`; the shared validator accepts
  `OOC_LOG_CONCURRENCY_SLACK` more. At that size, or when `oocPrune` cannot make room, a question is refused
  (`pruneFull`).
- While a direct answer streams, a main-chat send can proceed, but another direct answer for that chat gets 409
  `chatBusy`, including a retry from another tab. The first stored answer wins ([map merges](chat-store.md#map-merges)).
