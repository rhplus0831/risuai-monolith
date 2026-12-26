## `src/ts/network/jobChannel.ts`

> [!IMPORTANT]
> **Cross-Validation Note**: Cross-file symbol collision note (main-agent final review): `recoverJobChat` at `src/ts/network/jobChannel.ts:783` shares its name with `src/ts/process/serverCommands.ts:635` (different contracts). Rename internally during extraction (`recoverBarrierJobChat` vs `recoverFollowedJobChat`).

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Partial extraction`
- **Priority**: `P2`
- **Necessity**: **60 / 100** | **Risk**: **59 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

| Metric                                          | Value                                                                                                                                                                                                                                                            | Tag         |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Total lines                                     | 1,984                                                                                                                                                                                                                                                            | `[M]`       |
| Code / Comment / Blank lines                    | 1,899 / 71 / 14                                                                                                                                                                                                                                                  | `[M]`       |
| File size (bytes)                               | 87,206                                                                                                                                                                                                                                                           | `[M]`       |
| Estimated tokens (`bytes / 4`)                  | 21,802                                                                                                                                                                                                                                                           | `[E]`       |
| Named functions / All callables                 | 64 / 123                                                                                                                                                                                                                                                         | `[M]`       |
| Function lines (avg / p90 / max)                | 26.4 / 56 / 375                                                                                                                                                                                                                                                  | `[M]`       |
| Functions >50L / >100L / >200L                  | 11 / 2 / 1                                                                                                                                                                                                                                                       | `[M]`       |
| Largest function                                | `runHook` (`L1009–1383`, 375L)                                                                                                                                                                                                                                   | `[M]`       |
| Max cyclomatic (AST)                            | 74 (`runHook`, `L1009`); ~91 incl. inner closures/switch cases                                                                                                                                                                                                   | `[M]`/`[E]` |
| Sum / Avg cyclomatic (AST)                      | 465 / 7.27                                                                                                                                                                                                                                                       | `[M]`       |
| Max cognitive (AST)                             | 124 (`runHook`)                                                                                                                                                                                                                                                  | `[M]`       |
| Max nesting depth                               | 4 (`runHook`, `handleChannelEvent`)                                                                                                                                                                                                                              | `[M]`       |
| Imports (total / value / type-only)             | 32 / 25 / 7 (plus 12 dynamic `import()` sites)                                                                                                                                                                                                                   | `[M]`       |
| Exports (value / type-only)                     | 9 / 3 (`ChannelTransport`, `WindowHydrationRecord`, `RememberedHydration`)                                                                                                                                                                                       | `[M]`       |
| Fan-out (internal total / value)                | 38 / 33 (external: `svelte/store`)                                                                                                                                                                                                                               | `[M]`       |
| Fan-in prod (total / value)                     | 4 / 4                                                                                                                                                                                                                                                            | `[M]`       |
| Fan-in test (dossier / verified via `rg`)       | 14 (dossier) / 16+ direct & harness test files (dossier omitted `jobChannel.test.ts` & `jobChannel.callbacks.test.ts`)                                                                                                                                           | `[M]`       |
| Module mutable bindings                         | 11 verified (`transports`, `requests`, `outstanding`, `heldChild`, `uiQueue`, `jobStatuses`, `uiBusy`, `showing`, `hydrations`, `jobStreaming`, `progressJobId`); dossier reported `moduleMutableBindings=4` (`let`s only) and included 3 immutable `const Set`s | `[M]`       |
| Svelte runes                                    | 0                                                                                                                                                                                                                                                                | `[M]`       |
| Async functions / `await` expressions           | 14 / 58                                                                                                                                                                                                                                                          | `[M]`       |
| Duplicate 8-line windows                        | 0                                                                                                                                                                                                                                                                | `[M]`       |
| Static value SCC / All-value SCC / Any-edge SCC | None (`[]`) / 106 files / 124 files                                                                                                                                                                                                                              | `[M]`       |

> **Closure-inclusive complexity note**: Dossier AST metrics undercount inner closures in `readChatForReceipt` (`L872–979`: AST `cyc=22, cog=28, await=3` vs regex branch scan `~32, await=4` `[E]` due to `readWindow` and `lacking`), `runHook` (`L1009–1383`: AST `cyc=74` vs `~91` `[E]` incl. `stillWanted`, `unavailable`, `add`, `take`, `flush`, `release`), `runChatOutputListeners` (`L1414–1489`: AST `cyc=5, await=4` vs `~16, await=8` `[E]` due to inner `run` async arrow), and `barrier` (`L683–770`: AST `cyc=35` vs `~38` `[E]`).

### 2. Responsibilities & Code Locations

| Responsibility                                                                                 | Line Range(s) | Key Symbols                                                                                                                                                                                   | Approx. Lines | Tag         |
| ---------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------- |
| Channel transport, request dedup map, outstanding/held-child/hydration state & snapshot replay | `L150–343`    | `ChannelTransport`, `Outstanding`, `cancelOutstanding`, `RequestState`, `remember`, `resendProviderSnapshot`, `rememberHydration`, `rememberJobStreaming`, `liveChannelCallTargets`, `answer` | 194           | `[M]`/`[J]` |
| Serialized cross-job UI queue (notices, questions, HypaV3/memory progress)                     | `L348–637`    | `MODAL_NOTICES`, `QUEUED_NOTICES`, `showNotice`, `progressJobId`, `readMemoryProgress`, `applyMemoryProgress`, `applyEffect`, `ask`, `drainUi`, `cancelShowing`, `enqueueUi`                  | 290           | `[M]`/`[J]` |
| Callback hydration barrier & windowed chat receipt recovery                                    | `L642–983`    | `CallbackFailed`, `cancelledByServer`, `holds`, `replayHydration`, `barrier`, `recoverJobChat`, `fencedReceiptRead`, `readChatForReceipt`, `errorText`                                        | 342           | `[M]`/`[J]` |
| Heterogeneous hook / MCP / image / inlay / provider-stream callback executor                   | `L1009–1383`  | `runHook` (12 switch groups incl. `provider` streaming state machine)                                                                                                                         | 375           | `[M]`/`[J]` |
| Character version resolution & `chatOutput` listener execution/replay                          | `L1393–1528`  | `callbackCharacter`, `runChatOutputListeners`, `replaySkippedListeners`                                                                                                                       | 136           | `[M]`/`[J]` |
| Callback lane lifecycle, child-callback hold queue & admission control                         | `L1536–1738`  | `runCallback`, `takeHeldChild`, `retireHeldChild`, `resumeHeldChild`, `holdChild`, `handleCallback`, `startCallback`                                                                          | 203           | `[M]`/`[J]` |
| Registration snapshot, recent emotions & channel event router                                  | `L1748–1860`  | `registeredHooks`, `recentEmotions`, `handleChannelEvent`                                                                                                                                     | 113           | `[M]`/`[J]` |
| Memory run stop HTTP endpoint client                                                           | `L1863–1925`  | `ENDED_MEMORY_RUN`, `stopMemoryRun`                                                                                                                                                           | 63            | `[M]`/`[J]` |
| Job channel teardown & detach/release cleanup                                                  | `L1933–1984`  | `endJobChannel`                                                                                                                                                                               | 52            | `[M]`/`[J]` |

### 3. Internal Call Structure & External Dependencies

- **Internal clusters** `[M]`:
  - `handleChannelEvent` (`L1778`) fans out to UI queue (`showNotice`, `applyEffect`, `enqueueUi`, `cancelShowing`), child-hold/callback admission (`handleCallback`, `retireHeldChild`, `resumeHeldChild`), cancellation (`cancelOutstanding`, `resendProviderSnapshot`), and `answer`.
  - `startCallback` (`L1698`) invokes `runCallback` (`L1536`), which sequentially calls `barrier` (`L683`) -> `runHook` (`L1009`) -> scoped `flushResources`.
  - `barrier` drives `holds`, `replayHydration`, `recoverJobChat` (`L783`), and `readChatForReceipt` (`L872`) -> `fencedReceiptRead` (`L827`).
  - `runHook` delegates `chatOutput` to `runChatOutputListeners` (`L1414`), which shares `callbackCharacter` (`L1393`) with `generateImage` and `imggen`. `replaySkippedListeners` (`L1503`) is an independent entry point into `runChatOutputListeners`.
  - `stopMemoryRun` (`L1870`) is completely isolated from the rest of the file — it only uses `errorText` (`L981`), `authFetch`, `generationClientId`, `getResourceEpoch`, `epochMismatch`, and `memoryProgressStore`.
- **Key fan-in prod callers (4 total)** `[M]`:
  - `src/ts/network/generationJobs.ts`: imports `type ChannelTransport` statically (`L41`) and dynamically imports `jobChannel` (`L67–70`, `L667`).
  - `src/ts/process/serverCommands.ts`: statically imports `replaySkippedListeners` (`L52`).
  - `src/ts/ooc/oocSession.svelte.ts`: statically imports `registeredHooks` (`L58`).
  - `src/lib/Others/HypaV3Progress.svelte`: dynamically imports `stopMemoryRun` (`L71`).
- **Key fan-out (38 internal, 33 value)** `[M]`:
  - Heavy store/storage coupling: `chatStore.svelte.ts`, `resourceSync.svelte.ts`, `resourceClient.ts`, `resourceFlushWait.ts`, `readDeadline.ts`, `characterStore.svelte.ts`, `characterVersions.svelte.ts`, `settingsViews.svelte.ts`, `stores.svelte.ts`, `serverAuth.ts`, `archivedGroup.ts`.
  - Protocol/shared: `shared/jobs.ts`, `shared/resources.ts`, `shared/chatLoadPages.ts`, `shared/database.ts` (type), `shared/openai.ts` (type).
  - Plugin/MCP/UI: `pluginContext.ts`, `runtime.ts`, `pluginHooks.ts`, `devicePlugins.ts`, `pluginmcp.ts`, `alert.ts`, `remoteHost.ts`, `channelCallSource.ts`, `generationJobs.ts`, `lang/index.ts`.
  - 12 dynamic `import()` sites (`L481`, `L489`, `L506`, `L518`, `L1087`, `L1133`, `L1134`, `L1173`, `L1181`, `L1211`, `L1512`, `L1749`) lazy-load `tts`, `pushNotifications`, `storedTranslation.svelte`, `globalApi.svelte`, `mcp`, `stableDiff`, `inlays`, `plugins.svelte`, and `modellist`.
- **SCC membership** `[M]`:
  - **Not in static value SCC** (`inValueStaticSCC: []`).
  - **In 106-file dynamic value SCC** (`inValueAllSCC: [106]`), solely because of those 12 dynamic value imports (plus `generationJobs.ts` dynamic import back into `jobChannel.ts`).
  - **In 124-file any-edge SCC** (`inAnyEdgeSCC: [124]`).

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable bindings (11 total)** `[M]`:
  - Transport & request dedup: `transports` (`Map`, `L204`), `requests` (`Map`, `L206`, bounded to `MAX_REMEMBERED = 500` finished entries while retaining live running entries).
  - Callback execution lane: `outstanding` (`Outstanding[]`, `L207` — missed by dossier regex), `heldChild` (`let`, `L209`, holds `setTimeout` handle).
  - UI queue & statuses: `uiQueue` (`UiItem[]`, `L215` — missed by dossier regex), `jobStatuses` (`Map`, `L217`), `uiBusy` (`let`, `L218`), `showing` (`let`, `L220`), `progressJobId` (`let`, `L379`).
  - Hydration barrier caches: `hydrations` (`Map<jobId, Map<recordKey, RememberedHydration>>`, `L245`), `jobStreaming` (`Map<jobId, JobStreaming>`, `L255`).
  - _(False-positive check: `MODAL_NOTICES` `L348`, `QUEUED_NOTICES` `L349`, and `ENDED_MEMORY_RUN` `L1863` are immutable `const Set`s reported in `dossier.moduleState`.)_
- **External stores mutated** `[M]`: `ReloadGUIPointer`, `ReloadChatPointer`, `CharEmotion`, `hypaV3ProgressStore`, `memoryProgressStore`, `alertStore.clearStatus`. Also registers `setChannelCallSource(liveChannelCallTargets)` at module evaluation time (`L331`).
- **Side effects & security boundaries** `[M]`:
  - `authFetch` (`POST /api/generations/:id/memory-stop` at `L1887`).
  - Timers (3 sites): `holdChild` expiry rescheduling (`L1629`, `L1634`), provider chunk throttle (`L1352`).
  - DOM/Browser APIs: `new Image()` (`L1154`, `L1174`), `URL.createObjectURL` / `URL.revokeObjectURL` (`L1184`, `L1193`), `openURL` guarded to `/^https?:\/\//i` (`L517`).
  - Host mode guards: skips `tts` (`L477`), `notification` (`L486`), and `imggen` (`L1201`) when `get(hostMode)` is true, while `generateImage` still runs to return an inlay id.
  - Plugin execution: calls `invokeHook` with `channelCall: { jobId, callbackId }` (`L1011`), `bodyIntercepterStore` callbacks (without context, matching browser path, `L1068–1077`), and `readyTabClient` for tab MCPs (`L1090`).
  - `alert` / `console`: 20 `try/catch` blocks, 8 `console.*` calls.

### 5. Async Processing, Execution Order & Data Consistency

- **Event dispatch vs callback execution** `[M]`: `handleChannelEvent` processes socket events synchronously in arrival order without awaiting callbacks, allowing an aux request's child callback to run while its parent waits (`L107–108`).
- **Cross-job UI serialization** `[M]`: `drainUi` (`L565`) holds `uiBusy` across all jobs' modal notices and questions. Each question uses `Promise.race([result, released])` (`L603`) so a server `cancel` or job end aborts the dialog and drops the answer immediately without stalling the queue.
- **One-root-callback lane & held replacement child** `[M]`: `handleCallback` (`L1642–1696`) refuses concurrent roots and nests at most one level deep (`event.parentId`). If a replacement child arrives while cancelled children of the same parent are still draining, `holdChild` (`L1623–1635`) delays it with an expiry timer capped at `event.deadline`; `startCallback` (`L1716–1718`) calls `resumeHeldChild()` and `reportCallbackDrained()` on settle.
- **Hydration barrier invariants** `[M]`:
  1. `waitForResourceFlush(flushResources(), entry.abort.signal)` (`L686`) runs first; any `discarded` keys fail as `"barrier"`.
  2. Replays remembered whole/window hydrations (`replayHydration`, `L675`) before fetching missing non-job records in one epoch-fenced `readRefs` call bounded by `BARRIER_READ_DEADLINE_MS = 30_000` (`L186`, `L702–716`).
  3. Recovers the job chat via `recoverJobChat` (`L783`) -> `readChatForReceipt` (`L872`), using a bounded window when the mirror is windowed/unloaded, retrying once forward from any missing generating row (`fromMessageId`, `L925`), and escalating to a full read only if the second window still lacks a row or returns `"mismatch"` (`L952–962`).
  4. Runs hook inside `beginMutationScope()` (`L1553`) and flushes scoped mutations _even after a hook throw_ (`L1566`); barrier failures take precedence over hook errors.
- **Provider streaming & replay** `[M]`: Negotiated `chunks: "append"` streams throttle at `PROVIDER_CHUNK_INTERVAL_MS = 50` (`L184`), emit full snapshots on failed sends, transport replacement, or `chunkResync`, retain `state.providerSnapshot` across detach (`L1364`, `L1977`), and clear snapshots on `release` or arrival of the next new callback (`L1674–1676`).
- **Cancellation & abort discipline** `[M]`: `cancelOutstanding` aborts `entry.abort` and calls `entry.onCancel?.()`. Provider readers are cancelled in `release()` (`L1278–1286`) and `releaseLock()` in `finally` (`L1377`). Note `entry.cancelled` prevents late answers from overwriting cached state, and `replaySkippedListeners` uses a no-op `stillWanted` while holding plugin work via caller (`serverCommands.ts`).
- **Ordering hazard** `[J]`: `handleChannelEvent` handles `progress` (`L379`, `L1792–1800`) using a single global `progressJobId` while `memoryProgressStore` tracks per-job entries; concurrent jobs with legacy `progress` notices can overwrite `progressJobId` and leave only the latest opener able to close.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Git metrics** `[M]`:
  - 30d: **14 commits**, `+363 / -136` (`net30d=+227`, `churn30d=499`).
  - 90d: **61 commits**, `+2,444 / -460` (`net90d=+1,984`, `churn90d=2,904`).
  - 100c: **0 commits**. Last commit: `9a77d7cda` (`2026-12-12T14:20:09+09:00`).
  - Distinct co-changed files (90d): **459**.
- **Top co-changed files (90d)** `[M]`:
  1. `src/ts/network/jobChannel.test.ts` (28)
  2. `shared/jobs.ts` (24)
  3. `src/ts/network/generationJobs.ts` (18)
  4. `docs/structure/self-host-server.md` (17)
  5. `docs/structure/global-api.md` (14)
  6. `docs/structure/chat-pipeline.md` (13)
  7. `server/src/lua/bindings.ts` (13)
  8. `src/ts/storage/chatStore.svelte.ts` (12)
  9. `server/src/tests/jobChannel.test.ts` (12)
  10. `src/ts/network/generationJobs.test.ts` (11)
  11. `src/ts/process/serverCommands.ts` (11)
  12. `server/src/jobs/channel.ts` (11)
- **Hotspot insight** `[J]`: Every protocol change to `shared/jobs.ts` / `server/src/jobs/channel.ts` / `server/src/lua/bindings.ts` forces edits into this single 1,984L file, creating merge friction across simultaneous hydration-barrier work, plugin-callback work, and UI-progress work.

### 7. Duplication, Dead Code & Over-Abstraction

- **Dossier anomalies verified** `[M]`:
  - `internalDuplicates8Line`: **0** repeated windows (verified — no copy-pasted blocks).
  - `unreferencedPrivateTopLevel`: **[]** (verified — all private symbols are called).
- **Cross-file duplication** `[M]`:
  - `errorText(error: unknown)` at `L981–983` is duplicated verbatim in 11 other files across `src/` and `server/`, including `src/ts/process/serverCommands.ts:158`.
- **Same-name cross-file hazard** `[M]`:
  - `recoverJobChat` (`L783`) shares its exact name with `src/ts/process/serverCommands.ts:635` despite having different semantics (barrier receipt recovery vs post-follow visibility/online chat refresh).
- **Minor dead/over-abstracted patterns** `[M]`:
  - `readMemoryProgress` (`L382–412`) manually validates wire shape in the client rather than sharing a guard with `shared/jobs.ts` if the server also parses it.
  - `progressJobId` legacy overlay tracking overlaps semantically with `memoryProgressStore.legacy` (`L469`).
  - No meaningless pass-through wrappers or legacy dead branches found; `runHook` is monolithic rather than over-abstracted.

### 8. Test Coverage & Regression Risks

- **Runtime line/branch coverage**: Not measured (no coverage run in scope).
- **Direct test suites verified via `rg`** `[M]` (note: dossier `fanInTests` omitted `jobChannel.test.ts` and `jobChannel.callbacks.test.ts` and labeled `jobChannel.callbackHandlers.test.ts` type-only because they import via `jobChannelHarness.ts` / dynamic import):
  - `src/ts/network/jobChannel.test.ts`: 839L, 25 cases (notices, questions, memory progress).
  - `src/ts/network/jobChannel.callbacks.test.ts`: 890L, 23 cases (callback dispatch, barrier, cancellation, lanes).
  - `src/ts/network/jobChannel.callbackHandlers.test.ts`: 888L, 19 cases (reply-tail, selected-chat, `imggen`, `generateImage`, provider streams, snapshots).
  - `src/ts/network/jobChannelBarrier.test.ts`: 1,269L, 17 cases (window receipts, streamed row references over real stores).
  - Total direct `jobChannel*.test.ts`: **3,886L, 84 test cases** `[M]`.
- **Indirect / cross-layer suites verified** `[M]`:
  - Client: `permissions.test.ts` (99), `getDatabaseDetached.test.ts` (55), `imageDelivery.test.ts` (33), `pluginLifecycle.test.ts` (18), `resourceSyncNotices.test.ts` (21), `pluginWorkIdle.test.ts` (13), `pluginContextSaved.test.ts` (14), `mcpContext.test.ts` (5), `PluginSettings.safeBoot.test.ts` (1), `generationJobs*.test.ts`, `serverCommands*.test.ts`, `HypaV3Progress.test.ts`.
  - Server: `server/src/tests/jobChannel.test.ts`, `jobChannel.lifecycle.test.ts`, `generationJobs.handoffs.test.ts`, `luaBindings.test.ts`.
  - E2E: `e2e/transformAndWindowedSeam.spec.ts` (per `job-hydration.md:83`).
- **Explicit untested risky paths** `[M]`:
  - `callbackCharacter` (`L1393–1405`) for a chat pinned to a character version across `generateImage`, `imggen`, and `chatOutput` speaker copy (`rg` confirmed zero matches for `callbackCharacter`/version-snapshot tests in `src/ts/network/jobChannel*.test.ts`, matching `docs/structure/network-jobs.md:359`).
  - `stopMemoryRun` (`L1870–1925`) 412 `EpochMismatch` vs 409 `ENDED_MEMORY_RUN` paths should be verified directly in `HypaV3Progress.test.ts` or `jobChannel.test.ts` (not isolated in `jobChannel*.test.ts`).
  - `replaySkippedListeners` (`L1503–1528`) combined with a version-pinned chat whose snapshot is missing.

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Est. tokens**: ~21,802 `[E]` (1,984L). Agents editing a single callback handler (e.g., `generateImage` or `provider` stream) or UI notice routinely read through the hydration barrier, child-hold timer logic, and `stopMemoryRun` because all live in one module; `runHook` alone is 375L.
- **Owning guides checked via `node util/docsRead.mjs`** `[M]`:
  - `docs/structure/job-hydration.md` (9,229 bytes, read `--all`): Accurately describes `rememberHydration`, `rememberJobStreaming`, `endJobChannel`, `barrier`, and `readChatForReceipt` window-retry + `"mismatch"` escalation (`job-hydration.md:14–16, 47–62`).
  - `docs/structure/network-jobs.md` (`Job channel`, `Job callbacks`, `State`, `Invariants`, `Tests`, `Limitations`, `Gotchas`): Accurately lists `ChannelTransport.viewing`, `handleChannelEvent`, `runHook`, `runCallback`, `CallbackFailed`, `drainUi`, `endJobChannel`, `registeredHooks`, `replaySkippedListeners`, `callbackCharacter`, `withChatOutputChats`, and explicitly notes the untested `callbackCharacter` version-pin path (`network-jobs.md:61–64, 217–246, 359`).
  - `docs/structure/scripts-triggers.md` (`Lua callbacks to the tab`): Accurately documents `alertInput` `defaultValue` forwarding (`scripts-triggers.md:124–126`) matching `jobChannel.ts:532`.
- **Minor guide gap** `[J]`: `network-jobs.md:61–64` does not list `stopMemoryRun` (called by `HypaV3Progress.svelte`) or `rememberHydration`/`rememberJobStreaming` (covered in `job-hydration.md`), and the dossier's `fanInTests` count misses two main unit suites.

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction`. The file's core dispatch/lane coordinator is cohesive and already well-documented, and its direct test suite is strong. However, it interleaves 5 independent subsystems (UI queue, hydration barrier, 375L `runHook` switch with an embedded provider streaming state machine, `chatOutput` listener runner, and `stopMemoryRun` HTTP client), pushing `runHook` to `cyc=74, cog=124` and Risk to 59. Extracting the self-contained subsystems behind `jobChannel.ts` as the stable entry facade will isolate protocol changes and reduce merge conflicts with `shared/jobs.ts`.
- **Extractable Units**:
  1. `src/ts/network/jobChannelUi.ts`: Move `UiItem`, `MODAL_NOTICES`, `QUEUED_NOTICES`, `jobStatuses`, `uiQueue`, `uiBusy`, `showing`, `progressJobId`, `showNotice`, `readMemoryProgress`, `applyMemoryProgress`, `applyEffect`, `ask`, `drainUi`, `cancelShowing`, `enqueueUi`, `stopMemoryRun`, `ENDED_MEMORY_RUN` (`L188–190`, `L215–226`, `L348–637`, `L1785–1803`, `L1863–1925`). Purely handles UI/progress effects, question queueing, and the memory-stop HTTP route; receives `{ sendAnswer, getTransport }` callbacks from `jobChannel.ts`.
  2. `src/ts/network/jobChannelBarrier.ts`: Move `WindowHydrationRecord`, `RememberedHydration`, `hydrations`, `JobStreaming`, `jobStreaming`, `recordKey`, `rememberHydration`, `rememberJobStreaming`, `holds`, `replayHydration`, `barrier`, `recoverJobChat` (consider renaming internally to `recoverBarrierJobChat` to avoid collision with `serverCommands.ts`), `fencedReceiptRead`, `readChatForReceipt`, `BARRIER_READ_DEADLINE_MS` (`L186`, `L232–320`, `L655–979`).
  3. `src/ts/network/jobChannelProviderStream.ts`: Move the `provider` streaming reader/throttle/snapshot-replay loop out of `runHook` (`L1217–1381`, ~165L) into `runProviderCallback(entry, event, context, transportOf, requests)`. Immediately drops `runHook` from 375L (`cyc=74, cog=124`) to ~210L (`cyc~45` `[E]`).
  4. `src/ts/network/jobChannelHooks.ts` (optional step 4, only after steps 1–3 prove smooth): Extract `callbackCharacter`, `runChatOutputListeners`, and `replaySkippedListeners` (`L1393–1528`), keeping `jobChannel.ts` re-exporting `replaySkippedListeners`.
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `transports`, `requests`, `outstanding`, `heldChild`, `handleCallback`, `startCallback`, `runCallback`, `takeHeldChild`, `retireHeldChild`, `resumeHeldChild`, `holdChild`, `cancelOutstanding`, `handleChannelEvent`, and `endJobChannel` together in `jobChannel.ts`. They enforce the single-root-callback lane, snapshot retention across detach, `reportCallbackDrained()` timing, and `liveChannelCallTargets()` consistency.
  - Keep `setChannelCallSource(liveChannelCallTargets)` registered inside `jobChannel.ts` so `auxFetch` attribution stays tied to the live `outstanding` array.
  - Keep `CallbackFailed` and `cancelledByServer` in a shared leaf (or `jobChannelTypes.ts`) if imported by both `jobChannelBarrier.ts` and `jobChannel.ts`.
- **Proposed File & Directory Structure**:
  ```text
  src/ts/network/
    jobChannel.ts                (~650L facade, lane, dispatch, runHook core, endJobChannel)
    jobChannelTypes.ts           (~40L CallbackFailed, cancelledByServer, Outstanding, RequestState, errorText)
    jobChannelUi.ts              (~360L UI queue, notices, questions, memory progress, stopMemoryRun)
    jobChannelBarrier.ts         (~340L hydrations, streaming metadata, barrier, window receipt recovery)
    jobChannelProviderStream.ts  (~180L provider callback & sequenced chunk streaming)
  ```
- **Dependencies Before vs After**:
  - Before: `jobChannel.ts` imports 38 internal modules directly across UI, storage, plugins, MCP, and media; `HypaV3Progress.svelte` imports the whole dispatcher just for `stopMemoryRun`.
  - After: `jobChannel.ts` -> `{ jobChannelTypes, jobChannelUi, jobChannelBarrier, jobChannelProviderStream }`; sibling modules never import `jobChannel.ts` (DAG). `jobChannel.ts` re-exports every existing public symbol so `generationJobs.ts`, `serverCommands.ts`, `oocSession.svelte.ts`, and `HypaV3Progress.svelte` keep working unchanged (optionally `HypaV3Progress.svelte` may import `stopMemoryRun` from `jobChannelUi.ts` later).
- **Circular Dependency Prevention Strategy**:
  - Pass `getTransport(jobId)` / `sendAnswer(jobId, msg)` / `isOutstanding(entry)` / `getRequestState(id)` via narrow parameter objects (or setter callbacks) rather than importing `jobChannel.ts` from extracted helpers.
  - Put `CallbackFailed`, `cancelledByServer`, `Outstanding`, `RequestState`, `ChannelTransport`, and `errorText` in `jobChannelTypes.ts` (zero imports from `jobChannel*`).
  - Preserve the existing 12 dynamic `import()` calls for heavy/cyclic modules (`tts`, `pushNotifications`, `storedTranslation.svelte`, `globalApi.svelte`, `mcp`, `stableDiff`, `inlays`, `plugins.svelte`, `modellist`) so `jobChannel.ts` stays **out** of the 53-file static value SCC.
- **Preserving Existing Public APIs**:
  - Re-export `ChannelTransport`, `WindowHydrationRecord`, `RememberedHydration`, `rememberHydration`, `rememberJobStreaming`, `liveChannelCallTargets`, `replaySkippedListeners`, `registeredHooks`, `recentEmotions`, `handleChannelEvent`, `stopMemoryRun`, and `endJobChannel` from `src/ts/network/jobChannel.ts`.
  - Note: `jobChannel.ts` is not under `shared/` or `server/`, so standard Vite/TS extensionless imports apply; keep `shared/jobs.ts` imports using `.ts` and `import type` per `STRUCTURE.md` T2.
- **Phased Extraction Sequence**:
  1. Add missing tests for `callbackCharacter` version-pinned chats (`imggen`, `generateImage`, `chatOutput`) and `stopMemoryRun` 409/412 paths.
  2. Extract `jobChannelTypes.ts` (pure types + `CallbackFailed` + `errorText` — zero behavior change).
  3. Extract `jobChannelProviderStream.ts` (purest single-branch cut inside `runHook`).
  4. Extract `jobChannelBarrier.ts` (move hydration/streaming maps + `barrier` + `readChatForReceipt`, keeping `endJobChannel` calling `clearJobBarrierState(jobId)`).
  5. Extract `jobChannelUi.ts` (move UI queue + memory progress + `stopMemoryRun`, keeping `endJobChannel` calling `endJobUi(jobId)` and `handleChannelEvent` delegating notices/questions).
  6. Update `docs/structure/network-jobs.md` and `docs/structure/job-hydration.md` ownership links and verify with `pnpm check:docs`.
- **Tests to Reinforce Beforehand**:
  - `jobChannel.callbackHandlers.test.ts`: `callbackCharacter` for a version-pinned chat (`generateImage`, `imggen`, `chatOutput` speaker copy, including missing snapshot throwing `CallbackFailed("hook")` and `withChatOutputChats` fallback when snapshot load is async).
  - `jobChannel.test.ts`: `stopMemoryRun` returning 412 `EpochMismatch`, 409 `ENDED_MEMORY_RUN`, network failure while run is still current vs replaced.
  - `jobChannelBarrier.test.ts`: ensure no regression when `jobStreaming` & `hydrations` live in `jobChannelBarrier.ts` and are cleared by `endJobChannel`.
- **Phase-by-Phase Verification Methods**:
  - Per phase: `pnpm check:changed`, `pnpm --silent test:agent src/ts/network/jobChannel src/ts/network/generationJobs src/ts/process/serverCommands`, `pnpm --silent test:agent --changed`.
  - After all phases: `pnpm --silent test:agent --e2e e2e/transformAndWindowedSeam.spec.ts e2e/multiClientGeneration.spec.ts`, `pnpm check:tests`, `pnpm check:docs`, and `rg -n "jobChannel" src server e2e util docs` (`STRUCTURE.md` V4).
- **Anticipated Side Effects & Rollback Procedures**:
  - Risk: Splitting `requests` or `outstanding` ownership could break replay snapshot delivery or `reportCallbackDrained` ordering; keeping them solely in `jobChannel.ts` mitigates this.
  - Risk: Module-level `setChannelCallSource(liveChannelCallTargets)` runs on import; keep it in `jobChannel.ts` and verify no test mocks break (`jobChannelHarness.ts`, `jobChannelMocks.ts`).
  - Rollback: Each step is an independent PR/commit; reverting any single extraction restores `jobChannel.ts` cleanly with zero persisted format or wire-protocol changes.
- **Tradeoffs / Drawbacks of Separation**:
  - Adds 3–4 files in `src/ts/network/` and small context/callback plumbing between `jobChannel.ts` and `jobChannelUi.ts`/`jobChannelBarrier.ts`.
  - `endJobChannel` coordinates teardown across 3 modules (`clearJobBarrierState`, `endJobUi`, local lane/requests) instead of reading all maps inline.
  - Splits `jobChannel.ts` internal harness mocks only if tests reach internals (current suites test public exports `handleChannelEvent`/`endJobChannel`/`rememberHydration`/`rememberJobStreaming`, so mocks stay clean).
- **Expected Agent Efficiency Gains** `[E]`:
  - Editing provider streaming touches ~180L (~2k est. tokens) instead of ~1,984L (~21.8k est. tokens) — ~90% context reduction on that task.
  - Editing barrier/receipt logic touches ~340L (~3.8k est. tokens) — ~82% reduction; editing UI notices/memory progress touches ~360L (~4k est. tokens) — ~81% reduction.

### 11. Scoring Breakdown

| Dimension     | Category                    | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                     |
| ------------- | --------------------------- | ------- | ------ | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity     | Responsibility entanglement | 25      | 18     | High       | 5 independent concerns interleaved (`UI queue`, `barrier`, `375L runHook`, `chatOutput replay`, `stopMemoryRun` HTTP client) `[M]`/`[J]`     |
| Necessity     | Change frequency & growth   | 20      | 11     | High       | `commits90d=61`, `commits30d=14`, `commits100c=0`, `net90d=+1,984` (Active band 8–11) `[M]`                                                  |
| Necessity     | Function complexity         | 15      | 10     | High       | `runHook` 375L, AST `maxCyclomatic=74`, `maxCognitive=124` (>110 High band 10–12); closure-inclusive ~91 `[M]`/`[E]`                         |
| Necessity     | Dependencies & coupling     | 15      | 10     | High       | `fanOut=38` (31–55 band), `cochangeDistinct90d=459`, 106-file dynamic-value SCC (no static SCC) `[M]`                                        |
| Necessity     | Agent navigation cost       | 15      | 8      | High       | ~21.8k est. tokens `[E]`, 375L monolithic `runHook`, interleaved subsystems; guides are accurate `[M]`/`[J]`                                 |
| Necessity     | File size                   | 10      | 3      | High       | 1,984L (1,500–1,999 band) `[M]`                                                                                                              |
| **Necessity** | **Total**                   | **100** | **60** | **High**   | **Sum = 18+11+10+10+8+3**                                                                                                                    |
| Risk          | Data consistency & loss     | 25      | 16     | High       | Barrier governs flush/epoch/revision/window hydration invariants across active persisted records `[M]`/`[J]`                                 |
| Risk          | Shared state & side effects | 20      | 12     | High       | 11 mutable bindings, 3 timers, `authFetch`, DOM `Image`/ObjectURL, stores, plugin execution `[M]`                                            |
| Risk          | Lack of tests               | 20      | 7      | High       | 84 direct cases across 4 `jobChannel*.test.ts` + 12+ indirect/server suites; documented gap on pinned-card `callbackCharacter` `[M]`         |
| Risk          | Async & order dependencies  | 15      | 14     | High       | Re-entrant callback lane, held child expiry, flush+epoch+window barrier, provider append/snapshot resync, cancel-racing UI queue `[M]`/`[J]` |
| Risk          | Impact on external APIs     | 10      | 5      | High       | `fanInProd=4`, but implements cross-client `shared/jobs.ts` wire protocol & `/api/generations/:id/memory-stop` `[M]`                         |
| Risk          | Circular dependency risk    | 10      | 5      | High       | Dynamic-value SCC (106 files), `inValueStaticSCC=[]`, `generationJobs.ts` dynamic import edge `[M]`                                          |
| **Risk**      | **Total**                   | **100** | **59** | **High**   | **Sum = 16+12+7+14+5+5**                                                                                                                     |
