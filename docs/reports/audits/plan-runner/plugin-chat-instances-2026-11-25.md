# Plugin Chat Instances Plan audit, 2026-11-25

- Plan: `docs/plan/plugin-chat-instances.md`
- Commit audited: `1c33c9211` (first draft). The two confirmation turns read the uncommitted second and third drafts
  as diffs; the third draft is the one committed with this report.
- Mode: `full`, then two confirmation turns over the changed sentences
- Models: GPT-6.2-Astra (`xhigh`), read-only, run before plan-runner (three turns, about 28 minutes, 11.2 M tokens);
  the second attempt's fresh view and this report by the drafting session's model (Claude Fable 5.2)

**No P1 or P2 is `open`.** The last turn left A22, A23 and two Limitation wordings open, each with a correction the
auditor named. The owner had all four applied as written and declined a further audit turn, so those sentences are
not confirmed by the auditor. The owner also added one rule the audit did not read: chat instances start only for a
plugin whose key list is not empty (plan D1, D8), so a plugin with the option on and no key keeps today's behavior.

## Counts

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------- | --------------------------- | -------- |
| P1         | 3           | 3 (A19, A21, A22)           | 0        |
| P2         | 10          | 3 (A18, A20, A23)           | 0        |
| P3         | 2           | 0                           | 0        |
| unverified | 2           | 0                           | 2        |

## How it went

1. **Audit of the first draft.** 3 P1, 10 P2, 2 P3, 2 unverified. The three P1 (A1 to A3) were confirmed by the
   drafting session in the code and the bundle.
2. **First attempt.** The second draft corrected every finding. The confirmation turn confirmed nine corrections (A2,
   A3, A8, A9, A10, A13 to A16), disputed seven (A1, A4 to A7, A11, A12), and filed A18 to A21 about the corrections.
3. **Second attempt.** A fresh sub-agent of the session's model, given the plan, this report's draft and the sources,
   answered `RESHAPE OK`: chat instances in their own table with private hook sets and one bound walk (D2, D3); the
   ensure at `runPinnedServerJob`; a binding recorded under the job id instead of leases (D8 to D10); `clear` and the
   discard event as today; four cases to Limitations. The drafting session checked its code claims
   (`runPinnedServerJob` as the only creator, the follow's `finally` after the late replay, the reattach inside one
   lifecycle, `reloadPluginsWhenIdle`, the six registration helpers, the unload order) before applying it.
4. **Last confirmation turn.** Confirmed the reshape of D2, D3 and D10 and the dispositions below; disputed D8's
   binding condition (A22) and two Limitation wordings; filed A23.

## Findings

Each entry: severity, class, `today` or `introduced`; the plan sentence; the code; the disposition.

### P1

- **A1** (outcome, introduced). D8, first draft: "waits for its startup, at most 15 s per instance."
  `host.startup` settles when the guest's top-level script returns (`SCRIPT_SETTLED`, `src/ts/plugins/apiV3/factory.ts`
  ~1087, ~1233); Asset Maid ends with a detached `aSt()` and registers its hooks afterwards. **`fixed in plan`** for
  the chat instance: readiness is the startup result `ready` plus every hook kind the main instance has registered
  (confirmed). The cold-start remainder is a **`limitation`**, today's behavior: the manifest lists the kinds
  registered when it is captured. Wording corrected by the owner's decision, not confirmed: the auditor asked the
  Limitation to say "a kind absent from the
  aggregate main registry at manifest capture cannot be added to that job later; a later send recovers", since another
  plugin may already advertise the kind and a send can start while the plugin is still initializing.
- **A2** (outcome, introduced). D4/D10, first draft. `unregisterUIPart(id)` removes by id whoever registered
  (`src/ts/plugins/apiV3/v3.svelte.ts` ~3693); Asset Maid unregisters its fixed ids on unload. **`fixed in plan`:**
  removals are no-ops in a chat instance too (confirmed).
- **A3** (outcome, introduced). Goal, first draft: "never prompts". `handlePluginInstallViaPlugin` opens its own
  confirmation (`src/ts/plugins/plugins.svelte.ts` ~852); the sandbox has `allow-modals` (`factory.ts` ~1060); a
  permitted `sendChat` can raise a host notice (`src/ts/process/loreOverrides.ts` ~43). **`narrowed`** (confirmed):
  installations are declined without a dialog and the sandbox omits `allow-modals`; the plan no longer promises that
  host code a chat instance calls shows no notice (a Limitation).
- **A19** (outcome, introduced; about the second draft). A tab hidden for 30 s replaces its socket and reattaches to
  the same job (`src/ts/network/socketLiveness.ts` ~19; `src/ts/process/serverCommands.ts` ~836). **`fixed in plan`**
  by the reshape: the binding is keyed by job id and lives for the page's follow of the job (confirmed).
- **A21** (outcome, introduced; about the second draft). A hook kind only a chat instance registers is never called,
  because the manifest is built from main entries (`src/ts/network/jobChannel.ts` ~1505,
  `server/src/jobs/channel.ts` ~737). **`limitation`** (confirmed as stating the code; introduced): a plugin that
  registers a kind only for some characters gets it called only once its main instance has registered it; no known
  plugin does this. Class changed to `edge` by the drafting session: it needs a plugin whose registrations depend on
  the character, and such a plugin gets no callback today either.
- **A22** (outcome, introduced; about the third draft). D8: "When the create answers with a new job, the tab records
  the job's binding under its id." When the first create answer is lost, the automatic retry returns
  `replayed: true, owned: true` for the same job (`src/ts/network/generationJobs.ts` ~503, ~675; the existing case in
  `src/ts/process/serverCommands.test.ts` ~1442), so no binding is recorded and the main instance serves the reply.
  **`fixed in plan`** by the owner's decision of 2026-11-25, not confirmed by the auditor: D8 also records the
  binding when the create exchange's first answer was lost and its automatic retry finds the owned, running job it
  started; a replay of an earlier job, a foreign job and a cancelled one stay unbound. As filed, it was `open`. When:
  the server admitted the job and its answer did not arrive. How often: a dropped connection at
  that moment, rare on a phone network and practically never on a headless host talking to its own machine. What the
  user loses: chat-instance service for that one reply, which is today's behavior; no stored data. The fix is one
  condition in `runPinnedServerJob` and one test case. Class as the drafting session reads it: `edge` with a cheap
  fix.

### P2

- **A4** (method, introduced) and **A18** (outcome, introduced; about the second draft). The 15 s wait did not fit
  `createGenerationJob`'s 10-second bounded attempt, and `prepareServerJob` also runs on the relaying device
  (`generationJobs.ts` ~384, ~631; `src/ts/network/remoteSend.ts` ~396). **`narrowed`** (confirmed): the ensure runs
  in `runPinnedServerJob` before `prepareServerJob`; a job the tab takes over or resumes is served by main instances.
  Noted: a cancelled relay can enter `sendChatOnServer` with an aborted signal and must start no instance.
- **A5** (method, introduced). The manifest belongs to the admission (`server/src/jobs/channel.ts` ~237).
  **`narrowed`** (confirmed): manifest from main entries; the Goal names the two fallbacks.
- **A6** (outcome, introduced). A running plugin reloads only on a load-signature change, and a local settings edit
  does not pass the remote-record listener (`plugins.svelte.ts` ~536, ~647; `PluginSettings.svelte` ~317).
  **`fixed in plan`** (confirmed): both options in the signature; the controls call `reloadPluginsWhenIdle`.
- **A7** (method, introduced). `clear` and the discard event bypass a per-key overlay
  (`src/ts/storage/pluginStorageStore.svelte.ts` ~267; `v3.svelte.ts` ~3730). **`narrowed`** (confirmed, today):
  `clear` stays as it is and deletes the stored value of a listed key; discard events are not filtered (a Limitation).
- **A8** (method, introduced). A fresh capture accepts a chat replaced under the same ids. **`fixed in plan`**
  (confirmed): the instance keeps its creation-time lifetime token.
- **A9** (outcome, introduced). TTS processors were missing from the inventory (`v3.svelte.ts` ~2964).
  **`fixed in plan`** (confirmed).
- **A10** (method, today). Copied views would change live iteration and the transform identity. **`moot`**
  (confirmed): the global sets and their readers are unchanged under D3's private sets.
- **A11** (method, introduced). Permission precedence and shared answers (`v3.svelte.ts` ~1124, ~1191).
  **`fixed in plan`** (confirmed): the page's answer first, then the saved grant; nothing written; disposal leaves the
  answers. The drafting session's call, a **`limitation`**: a chat instance uses a grant that is due for
  reconfirmation.
- **A12** (method, introduced). Leases before a job id. **`moot`** (confirmed): a binding exists only from the create
  answer to the follow's `finally`.
- **A13** (method, introduced). `pluginBusy` and `pluginsStarted` membership (`v3.svelte.ts` ~871 to ~906).
  **`fixed in plan`** (confirmed).
- **A20** (outcome, introduced; about the second draft). After one readiness mismatch the plugin gets no chat instance
  for any chat until it is reloaded. **`limitation`** (confirmed; introduced): it affects a plugin whose
  registrations differ between its main instance and a fresh one; the sends keep today's behavior, and a reload
  retries.
- **A23** (outcome, introduced; about the third draft). D8: "every hook kind its main instance has registered." A main
  instance with two listeners of one kind and a chat instance with one passes the readiness rule, and D3 then skips
  both main entries. **`fixed in plan`** by the owner's decision of 2026-11-25, not confirmed by the auditor:
  readiness requires, for every hook kind the main instance has entries of, the same number of entries; a mismatch is
  served by the main instance. As filed, it was `open`. When: a plugin adds a second callback of a kind after startup, for example from its
  settings UI. How often: no known plugin; Asset Maid registers one per kind at startup. What the user loses: the
  second callback's effect on every bound reply. Fix: treat a per-kind count mismatch as a readiness mismatch (the
  main instance then serves), with one test case; equal counts still do not prove equal work.

### P3

- **A14**, **A15.** Slice order, test placement, two overbroad Current State sentences. **`fixed in plan`**
  (confirmed).

### Unverified

- **A16.** The bundle's full runtime behavior and the Node run. Wording corrected; the run is the investigation's.
- **A17.** Whether the unpatched bundle becomes ready as a chat instance, hidden-iframe timers, native dialogs, memory,
  illustration results. Slice 2 has a gate for the first; the rest are slice 5 and Manual Checks.

### Limitation wordings the last turn disputed

Both corrected by the owner's decision, not confirmed by the auditor.

- The cold-start Limitation (see A1).
- "A tab set to prefer a worker for new jobs ... when another tab takes the job they serve nothing": the creator
  serves callbacks until the transfer and can serve the late replay; "serve nothing" holds for live callbacks while
  the other tab is the owner (`server/src/jobs/generationJobs.ts` ~1310, ~1729, ~2445).

### Noted, not recommended

- An explicit `setChatToIndex` after a separate user reorder resolves the supplied indexes when it starts.
- A timer overlapping another hook of the same instance inherits that hook's context (an existing Limitation).
- Two unload closures delete from `pluginHooks` directly (`v3.svelte.ts` ~2978, ~2993) and must follow the six
  helpers to the registry that received the callback.
- A discard event carries no key-list timestamp; a later conflict in legacy storage can also name a listed key.

## Dispositions the owner can undo

- `narrowed`: A3 (host notices), A4 and A18 (only jobs the tab creates are bound), A5 (manifest from main entries),
  A7 (`clear` and discard events as today).
- `limitation`: A1's cold start, A20, A21, and three the reshape added: a grant due for reconfirmation, a wrong key
  listed for a plugin's guard (an empty list now starts no chat instance), a tab that prefers a worker.

## Re-check list

- `patchMessage` closes an open generation fence: holds (`server/src/data/chatStore.ts` ~2691); slice 5's delayed
  `setChatToIndex` must write at an allowed point.
- The three feed sizes: hold (`server/src/data/chatStore.ts` ~1975); the plan does not depend on a form.
- `STORE_TABLES_SQL`: holds; the plan adds JSON fields and memory only.
- `sendText` delivery: holds (`server/src/jobs/channel.ts` ~539); the late replay depends on it.
