# OOC Session: Questions Beside the Chat

## Scope

This guide owns the tab's per-chat OOC questions: segments, exchanges, the two answer paths, the partial-answer journal,
pruning, the panel's actions and the toggle settings. It also owns the server's answer route, `POST /api/ooc/answer`.
Start at a topic in **Files**.

Follow [server generation](server-generation.md#prompt-job-execution) for the OOC `preview` assembly and its refusal
codes, [chat store](chat-store.md#map-merges) for `oocLog` merges and the first stored answer,
[persistence](persistence.md) for stored validation, and [LLM requests](llm-requests.md#request-routing) for the request
layer. The panel's layout and mounting belong to [UI](ui-theming.md#dialogs-popovers-and-portals) and
[Escape order](app-shell.md#escape-order), the preset's `oocToggles` field and its editor to
[settings](settings-i18n.md#prompt-editors), and sends to [chat pipeline](chat-pipeline.md).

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
- `src/ts/ooc/oocToggleSettings.svelte.ts` resolves the chat's display preset (`presetOocToggles`, `useOwnOocToggles`)
  and the one-time offer (`oocToggleSuggestion`, `answerOocToggleOffer`, `oocToggleOfferHandled`).
  `src/lib/Setting/OocToggleEditor.svelte` edits a map.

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

`OocPanel.svelte` calls `askOoc` or `retryOoc`. Admission requires an active individual chat, complete bindings, an idle
slot, valid overrides, and a valid segment anchor. Before the reservation, a withheld plugin marked as needed for
auxiliary requests refuses the question on both paths (`pluginsWithheld` with `auxRequestRefusal`'s message,
[off on this device](plugin-sandbox.md#off-on-this-device)). `refreshOoc` moves a missing anchor to the latest message.
The tab reserves and pins the chat. Trash cancels the flight, and permanent removal clears the session state and partial
text.

1. The first question anchors a segment at the latest message. The question is merged into `oocLog` before any request;
   pruning waits for the answer's commit ([Gotchas](#gotchas)).
2. Direct path: with a resource epoch, a model that is not Plugin or WebLLM, and no registered hooks, providers, scripts
   or MCP tools, the tab flushes and calls `requestServerOoc`. A flush that discarded or refused this chat's work fails
   the question with `saveFailed`. The server assembles a `preview` on a detached chat and streams the answer with no
   tools ([Answer route](#answer-route-flow)). A 404 without a code from an older server falls through to the job path.
3. Job path: a server `preview` with `context.oocExchangeId` returns the prompt. The caller handles OOC refusals and
   requires `ooc: true`, then sends `requestChatData` with the captured chat owner and `tools: []`. See
   [server generation](server-generation.md#prompt-job-execution).
4. Both paths release the tab's local send slot before `readAnswer`, so the main chat can send while the answer streams.
   The panel sees each chunk. `savePartial` journals the first chunk immediately and the latest change every 250 ms,
   flushing on pagehide, Stop and stream completion or failure. Stop or a reload marks the partial text as stopped. A
   failure leaves the text visible with its error. An unanswered exchange in the current segment can be retried.
5. The tab merges with `ifOocUnanswered` and holds the pin and answer through a scoped flush. A refused, discarded,
   unconfirmed, or superseded save reports `saveFailed` and retains the streamed text. See the server's conditional
   merge and reread rules under [map merges](chat-store.md#map-merges).

### Answer route flow

1. `registerOocRoutes` checks auth and the body: valid `characterId`, `chatId` and `oocExchangeId` (400), then
   `parseLlmRequestBody` over the tab's mode and context with the prompt `arg`, `tools`, `toolRecords` and `channelCall`
   replaced, so a tab cannot supply the prompt or tools.
2. Admission checks epoch (412 `EpochMismatch`), shutdown or maintenance (503, `Retry-After: 5`), missing or trashed
   chat (404 or 409 `chatGone`), and an active answer for the chat or `chatHeld` (409 `chatBusy`). The process admits up
   to eight active previews and streams combined (429), then checks for an archived group owner (409 `groupArchived`) or
   orphaned overrides (409 `chatLoreOverrideOrphaned` with `entries`).
3. Assembly enters the maintenance gate and reserves the per-chat answer slot, then runs a `preview` through the
   generation runner with `context.oocExchangeId`, `NO_GENERATION_HOOKS`, a channel that refuses asks and callbacks, and
   a `write` that throws, so it never changes the chat. `JOB_MAX_DURATION_MS`, shutdown, maintenance and the client's
   disconnect abort it; a timeout answers 504 `previewFailed`, a binding refusal 409 with its code, and a runner error
   its status and the code it carries (such as `oocExchangeGone`, `oocAnchorGone` or `oocMemoryAhead`), or
   `previewFailed` when it carries none.
4. After assembly the route rechecks epoch, maintenance and trash, requires `ooc: true` with messages (500
   `previewFailed`) and copies `<tool_call>` matches from fresh chat metadata into `toolRecords`. `LlmRequests.start`
   gets the client signal, `emitFetchLogs: false` (history still records attempts) and `outerLoop: true`. As on the job
   path, `requestChatDataOuter` retries non-`noRetry` failures within `requestRetrys` and checks buffered answers for
   banned scripts and the Chat minimum. A refusal answers `requestFailed` with its status.
5. The response is the request layer's SSE stream without fetch-log frames (`omitFetchLogs`), sent `no-store`. The route
   holds both admission slots until the stream finishes, errors, or cancels. The prompt stays on the server. The route
   leaves the answer merge to the tab (step 5 above).

### Panel actions

- `OocPanel.send` captures the draft before `askOoc`. The unchanged text clears on a non-refusal or if another writer's
  answer is already stored (`alreadyAnswered`).
- When the chat window omits `oocLog`, the open panel loads it with `ensureChatMetaLoaded`. Delete and Clear earlier
  also ensure that field is loaded. Refresh uses `ensureChatTailLoaded` for the newest anchor. These actions keep
  windowed chats bounded ([selection](chat-store.md#selection)).
- `readOocSegments` gives the panel each segment's id, current flag and ordered exchanges. `oocAnchorKnowledge` reads
  the current anchor from chat metadata. It reports whether the anchor is present with a count of later messages (from
  `chatCoordinates`, whole-chat), present without a position (a detached preview row), unknown (a windowed chat that
  does not hold it), or gone (a complete chat without it). The panel says the anchor is gone only for gone, says it is
  not loaded for the unknown states, and shows the new-message count only when known.
- Clearing earlier segments pins the chat across the confirmation and removes only the ids `captureOocRemoval` captured.
  Attachments come from earlier segments and travel on the next question (`attached`).
- The header gear's "use this chat's own OOC toggles" copies the preset map into the chat (`useOwnOocToggles`). The
  offer to force the first checkbox toggle naming OOC in the preset appears only while the chat has no own map, the
  effective map forces nothing, and this device has not answered it for the preset.

## State

- OOC exchanges and segment anchors live in chat metadata. Partial answers live in this browser's `localStorage` under
  the epoch and chat (`partialPrefix`). Boot discards drafts from old epochs. A confirmed commit clears drafts for the
  answer and any pruned exchanges. Retry, delete and chat removal also clear their drafts.
- A draft records the chat revision so a tab with an older log keeps it. Once the log is hydrated and local writes have
  settled, recovery clears an answered draft at that revision or later and a missing question at a later revision. For
  older drafts without a revision, recovery must see the question before it can confirm its removal.
- `useOwnOocToggles` replaces the whole preset map, even with an empty map. Checkbox offer decisions stay on this device
  per preset (`oocToggleOfferHandled`).
- Session state (`OocSessionState`: streaming text, busy flag, error, picks) and flights are in this tab's memory, keyed
  by `chatStatusKey`.
- The direct route tracks chats in its `answering` set and counts concurrent answers in the process-wide
  `activeAnswers`. Both reservations last through [stream completion](#answer-route-flow).

## Coupling

- A change to the OOC `preview` (`context.oocExchangeId`, `oocTail`, the refusal codes) reaches both paths:
  `callerErrorCodes` in the tab and the route's error mapping. See
  [server generation](server-generation.md#prompt-job-execution).
- The tab takes the direct route only if it has a resource epoch and its registered hooks and chat model meet the
  route's requirements. The server assembles with `NO_GENERATION_HOOKS`. The fallback uses a job `preview` followed by
  tab `requestChatData` with `tools: []`. See [where plugin hooks apply](plugin-sandbox.md#where-plugin-hooks-apply).
- The answer's merge and the server's `oocLog` validation are [map merges](chat-store.md#map-merges) and
  [persistence](persistence.md). A refused OOC write in a scoped flush marks the chat's recovery draft discarded
  ([draft recovery](draft-recovery.md)).
- `parseLlmRequestBody` (`server/src/routes/llm.ts`), `readEvents` (`transport.ts`) and `LlmRequests.start` belong to
  LLM requests' [tab](llm-requests.md#tab-request-layer) and [server](llm-requests.md#server-request-layer) request
  layers; a change to their body or events reaches the direct path.
- The route is a resource route for [shutdown admission](self-host-server.md#boot).

## Invariants

- Only the stored exchange supplies the prompt. The route ignores a tab's prompt and tool declarations, and the job path
  assembles from `context.oocExchangeId`.
- Questions and answers live in `oocLog`, never in the chat's messages.
- The question is saved before any request. Only the tab's conditional merge stores an answer, and the first stored
  answer wins.
- A question pins its captured chat through its final write and rechecks the owner token and active chat after each
  await (`sameChat`).
- The tab refuses orphaned overrides before the merge, and the route refuses the same way
  ([chat pipeline](chat-pipeline.md#invariants)).
- The assembled prompt and fetch logs never reach the tab on the direct path.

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
  for the tab and `pnpm --silent test:agent server/src/tests/oocRoute.test.ts` for the route.
- `e2e`: `e2e/oocSession.spec.ts` runs the panel against a fake streaming provider: an answer, per-chat logs across chat
  switches, and Stop leaving the question unanswered and the transcript unchanged.
- `src/ts/ooc/oocSession.test.ts` uses the real chat store with the preview job, the answer request and the
  `/api/ooc/answer` fetch mocked.
- `server/src/tests/oocRoute.test.ts` drives the app with a fake upstream fetch, including the outer loop's retries of a
  buffered answer.

## Known Hazards

### Limitations

- An OOC answer that is streaming when the page reloads is not resumed or stored; only its partial text returns, on this
  browser (Decision: OOC Session D5, owner, 2026-11-14). `tools: []` disables dispatched tool calls and
  [configured web search](llm-requests.md#provider-responses-and-tools) (OOC Session D16, archive). OpenAI Responses
  protocol error events fail the stream with a redacted typed error, leaving the exchange unanswered (shared with main
  chat).
- A question loads the whole chat first (`ensureChatLoaded` in `oocSession.svelte.ts`) for the local anchor check and
  the job path, also when the direct route then answers. Decision: owner, 2026-12-09, transport-traffic audit
  (server-side anchor checks deferred).

### Gotchas

- A new question is merged without pruning; `oocPrune` runs at the answer's commit, so a failed question evicts no
  history. It never evicts the current segment, its attachments or the picked attachments. Unanswered exchanges and
  concurrent devices can push `oocLog` past `MAX_OOC_EXCHANGES`; the shared validator accepts
  `OOC_LOG_CONCURRENCY_SLACK` more. At that size, or when `oocPrune` cannot make room, a question is refused
  (`pruneFull`).
- While a direct answer streams, a main-chat send can proceed, but another direct answer for that chat gets 409
  `chatBusy`, including a retry from another tab. The first stored answer wins ([map merges](chat-store.md#map-merges)).
