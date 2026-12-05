# Per-Device Plugin Off Plan audit, 2026-12-05

- Plan: `docs/plan/device-plugin-off.md`
- Commit audited: `ee742ef46`. The confirmation turn read the uncommitted corrections in the working tree.
- Mode: `full`, then two read-only confirmation turns over the changed sentences, with a fresh-view judgment between
  them.
- Models: GPT-6-Astra (`xhigh`, read-only, 3 turns, about 28 minutes and 13.6 M tokens), chosen over Sol because
  slice 3 changes a `shared/` contract and server code; `read_only_violation: false` after every turn. The fresh
  view was one Claude Fable 5.2 sub-agent with a new context (read-only, about 10 minutes).

**No P1 is `open` by disposition, and one call needs the owner.** A2's residual is a `limitation` by this session's
call: a plugin loaded for now that fails at its start, or registers its hooks late, counts as loaded, so a job this
device then starts runs without that hook and nothing tells the user. The auditor's last turn called the limitation
accurate, said plainly that it leaves this ordinary path, noted that the same holds today for a plugin enabled on
every device, and disputed two clauses of its wording; those were rewritten in the auditor's words after the third
and last turn and were not read again. The other calls the owner can undo: **A3** and **A4** are `narrowed` (the
auxiliary switch covers the requests that run a plugin's replacers; the server refuses a job's requests that take
plugin hooks, not all of its inference), and **A8** is a `limitation` (a job that outlives a change of the withheld
state), also reworded in the auditor's words after the last turn.

## Counts

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------- | --------------------------- | -------- |
| P1         | 5           | 0                           | 0        |
| P2         | 4           | 0                           | 0        |
| P3         | 5           | 0                           | 0        |
| unverified | 0           | 0                           | 0        |

## How it went

1. **Audit.** Astra traced every tab path that creates a generation job, every model request a server job makes, and
   every caller of `requestChatData`, and checked the plan's Current State claim by claim. It confirmed the load
   filter and signature, the remote-send eligibility rules and the local fallback's conditions, that handoff compares
   no plugins, that detached memory work has no plugin channel, that an unload revokes nothing stored, and that the
   settings-owned plugin fields are carried over by `upsertPlugin`.
2. **First attempt.** All fourteen findings were answered in the plan. The confirmation turn confirmed eleven and
   disputed three: A2 (the readiness barrier does not prove a successful start), A4 (two sentences: what a failed
   preview leaves stored, and which image callback is which), and A8 (the two Limitations stated their occurrence and
   recovery too definitely). It filed nothing new.
3. **Second attempt.** The fresh view answered `RESHAPE OK` with no mechanism added or removed: keep the barrier and
   record A2's residual as a Limitation (a startup outcome does not say which hooks registered, in either direction,
   and a failed main instance is not unloaded), correct A4's two sentences, and reword A8's Limitations. Its code
   claims were read against the source before its text was applied (`pluginGuestsSettled`,
   `src/ts/plugins/apiV3/v3.svelte.ts:966`; the permission await in `addRisuReplacer`, `:3515`; IGP at
   `server/src/prompt/runner.ts:2529`; `imggen` at `:2653`; `generateImage` at `server/src/lua/bindings.ts:1090`).
4. **Last turn.** Astra confirmed A4. For A2 and A8 it found the Limitations accurate in substance and disputed
   clauses of their wording (an awaited permission question keeps the startup pending; a stalled plugin's UI is not
   guaranteed; a callback can fail before the owner-absence deadline; delivered listeners are recorded as missed, not
   skipped). The clauses were rewritten in its words. It filed nothing new.

## Findings

### P1

- **A1 — the auxiliary switch would write to the wrong plugin in grouped rows.** `method`, introduced. Slice 5 said
  the switch "writes `neededForAuxRequests` on `settings.plugins[i]`". The `i` of the `pluginList` snippet
  (`src/lib/Setting/Pages/PluginSettings.svelte:314`) is an index inside one folder or the root list, not in
  `settings.plugins`; the completion-wait switch uses `updatePluginRow(target, ...)` (`:569`, helper at `:144`).
  Trigger: two plugins, one moved into a folder, then the folder plugin's switch. **Fixed in plan** (confirmed):
  slice 5 writes through `updatePluginRow(target, ...)` and reads through `resolvePlugin(target)`.
- **A2 — "loaded for now" cleared the refusal before the plugin had started.** `method`, introduced. Slice 1 dropped
  a name from "withheld" as soon as it was asked to load; `loadPlugins()` resolves when the loader replaced the
  instances (`src/ts/plugins/plugins.svelte.ts:800`), not at guest startup (`pluginsStarted()`, `:810`), and an
  ordinary send does not wait (`src/ts/process/index.svelte.ts:160`). Trigger: press "Load until reload", then send
  locally while the plugin still initializes; the manifest is captured without its hooks and without the flag.
  **Fixed in plan** for the start window: a plugin loaded for now counts as withheld until the `pluginsStarted()` that
  follows its load. The confirmation turn disputed the rest: `pluginsStarted()` awaits `pluginGuestsSettled`, which uses `Promise.allSettled` and discards
  the outcomes (`src/ts/plugins/apiV3/v3.svelte.ts:965`); a script that throws reports `"failed"`
  (`src/ts/plugins/apiV3/factory.ts:1276`), and with no loaded instance the barrier also resolves. A plugin that
  failed before registering its hook would be marked ready. The auditor's smallest correction: require the requested,
  still-current instance's startup outcome to be `"ready"`, as the boot code distinguishes
  (`src/ts/plugins/plugins.svelte.ts:608`). It also notes what no barrier covers: hooks registered from a detached
  timer or behind an unawaited permission prompt (`addRisuReplacer` awaits permission, `v3.svelte.ts:3515`). **Limitation** for that residual, class `edge` by
  this session's reading (it needs a plugin whose start fails or registers late, loaded for now, and then a send from
  this device): the outcome check is not adopted, because the outcome does not say which hooks registered and the
  same holds for every enabled plugin today; the plan's Limitations state the case, that the user is not told, and
  the recovery (a reroll once the plugin has registered). The plan no longer promises that a plugin counted as loaded
  has registered its hooks.
- **A3 — the two auxiliary checks did not cover the promised requests.** `method`, introduced. D4 said "All of the
  tab's own requests are covered". The HypaV3 dialog's local-model summary calls `chatCompletion` directly
  (`src/ts/process/memory/hypav3.ts:146`); image generation, Whisper transcription, embeddings and DeepL, DeepLX and
  Google translation also bypass `requestChatData`. None of them runs the tab's replacers. **Narrowed** (confirmed):
  the switch covers every request that runs a plugin's replacers (`requestChatData`), OOC on both routes and Iris;
  Slice 4 lists what is not covered. The plan no longer promises a refusal for auxiliary work that no plugin replacer
  takes part in on any device.
- **A4 — `runRequest` is not the one place every model request of a job passes, and a preview can store a summary.**
  `method`, introduced. Legacy completion summaries go through `postJson` (`server/src/prompt/runner.ts:846`), local
  summaries through Transformers (`:865`), embeddings through their own service (`server/src/lua/bindings.ts:705`);
  SupaMemory's preview path summarizes and writes `supaMemoryData` and `lastMemory`
  (`server/src/prompt/assemble.ts:2172`, `:2196`). **Narrowed** (confirmed in the last turn): slice 3 names `runRequest` as
  where a job's request takes plugin hooks, lists what is refused and what is not, and says a preview's assembly
  request is refused. The plan no longer promises a refusal for inference that takes no plugin hook. The first
  confirmation turn disputed two sentences, since corrected: (1) "fails the preview ... and so stores nothing" is too strong: no new summary is
  stored, but the start trigger ran earlier (`assemble.ts:1797`) and its writes are applied
  (`server/src/jobs/runSetup.ts:454`); (2) Current State puts Lua image generation and the image-view prompt both
  through `imggen`, while Lua uses `generateImage` (`bindings.ts:1090`) and the image view uses `imggen`
  (`runner.ts:2653`); the tail's "image-prompt request" in the refusal list is IGP (`runner.ts:2529`), not the
  image-view prompt. The narrowed request boundary itself is supported by the trace.
- **A5 — the auxiliary refusal lost a submitted Iris question.** `outcome`, introduced. `submitUserInput` pushes the
  question and clears the input before the request (`src/lib/Others/IrisModal.svelte:202`); a failure pops the
  question and does not restore the text (`:219`). Trigger: a marked plugin withheld, then an Iris question. **Fixed
  in plan** (confirmed): slice 4 adds `IrisModal.svelte`, which asks before it consumes the question.

### P2

- **A6 — the empty-send check sat after the write.** `method`, introduced. The `*says nothing*` append is in
  `sendMain` (`src/lib/ChatScreens/DefaultChatScreen.svelte:1095`), which also clears the inputs and the reroll
  history (`:1107`) before `sendChatMain`; `sendDraftMessage` does the same (`:1147`). **Fixed in plan** (confirmed):
  both ask a route-aware `composerSendRefusal` before they consume anything; it refuses when the send cannot go
  through a host (remote send off, host mode, or an empty input that is not an anchored Continue). This is a new
  helper.
- **A7 — D3's stored-result rule and "a refusal happens before anything changes" conflicted with D4 and D6.**
  `outcome`, introduced. Suggestions, Iris, OOC and Draft store results and are allowed while the switch is off; a
  command can write before it asks for a model. **Fixed in plan** (confirmed): D3 is stated in three forms, the rule
  is narrowed to sends and auxiliary requests, and slice 3 sends one `alertError` notice per job at the first refusal
  (new surface), since `v2RunLLM` writes `"null"` and goes on (`server/src/prompt/triggers.ts:1046`).
- **A8 — a creation-time flag does not protect a job resumed or taken back after the withheld state changed.**
  `method` as filed; `edge` by this session's reading (it needs a page reload in the middle of a job that was created
  during a load for now, or a handoff taken before the plugin was turned off). Hook registrations are category flags
  (`shared/jobs.ts:157`), so another plugin's handler masks a missing one (`src/ts/network/jobChannel.ts:882`). **Limitation**:
  two entries and a statement that the flag is a snapshot. The confirmation turns disputed their wording, since
  rewritten in the auditor's words: the first Limitation is
  not restricted to commands or sends with remote send off (an empty Send, a removal reroll and a plugin send also
  create local jobs), and the result depends on whether a later callback needs the missing registration; the second
  says "the creator or another worker takes it", which is not guaranteed (`server/src/jobs/generationJobs.ts:1310`,
  `:2607`); a required callback can fail at its effective deadline (`server/src/jobs/channel.ts:459`), and a delivered
  `chatOutput` listener is recorded as missed (`server/src/prompt/runner.ts:2144`).
- **A9 — registering again did not reconsider offers left alone while withheld.** `method`, introduced. An offer is
  evaluated once per `acceptanceRevision` (`src/ts/network/handoff.ts:270`); only turning `acceptHandoffs` on raises
  it (`:333`). **Fixed in plan** (confirmed): a change of the withheld state raises the revision, runs
  `evaluateOffers` and registers again, and the claim rechecks after its awaits.

### P3

- **A10 — the shared-file list was incomplete.** Slices 2 and 4 both edit `devicePlugins.ts`, `en.ts` and `ko.ts`.
  **Fixed in plan** (confirmed): slices 2 to 4 run one at a time, and Order lists the shared files and guides.
- **A11 — wrong anchors.** `jobMemoryBlockingReason` is in `server/src/prompt/runner.ts:786`; forms and the memory
  commands call `runServerJob` directly; the memory preview uses `previewChatReport`. **Fixed in plan** (confirmed).
- **A12 — "only the removal path" and "written by the settings page only" were too strong.** A permission reset
  button and the Plugin Data page also revoke and delete; a backup restore and an upstream import restore a plugin
  entry's fields. **Fixed in plan** (confirmed).
- **A13 — the preference is shared per origin, not per browser profile.** **Fixed in plan** (confirmed).
- **A14 — body interceptors do apply to a tab request with a parent job callback.** **Fixed in plan** (confirmed).

## Noted, not recommended

- A server older than slice 3 drops the new manifest field; a tab older than slice 1 ignores the device list. In the
  plan's Limitations.
- Two tabs of one origin that edit the list in the same moment: the later write wins. In the plan's Limitations.
- A change of the withheld state does not cancel provider work already dispatched.

## Noted in the confirmation turns

- Name the tail's request "IGP" and distinguish `generateImage` from `imggen`.
- One refusal notice per job is not one visible dialog: a failed preview also reports its terminal error, and IGP
  emits its own failure notice (`server/src/prompt/runner.ts:2545`).
- "The command ends `done`" means the refusal itself does not fail the command.
- A new tab against an old server needs the server upgraded, not a reload.
- The image-provider request is not an opted-in fetch today; Ollama model listing is (`src/ts/model/ollama.ts:47`).
- Slice 4's test wording "an import ... cannot set the field" should say a plugin installation or import.
- Both Limitations' "no withheld flag" holds only while no other plugin is withheld. In the plan.
- Turning a plugin off "at once" means without a page reload; the runtime replacement is queued on the loader chain.
