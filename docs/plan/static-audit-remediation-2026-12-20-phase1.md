# Static Audit Remediation Plan — Phase 1: Priority Defects, High Efficiency & Coupled Clusters (2026-12-20)

Status: planned 2026-12-20 (drafted at `f64e2c492` from [static-audit-2026-12-20.md](../reports/audits/codebase/static-audit-2026-12-20.md) and the owner's 2026-12-20 decisions D1–D4). Landed: S1 (`f498ca1b7`), S3 (`07df9a2c1`), S4 (`49a249747`), S2 (`fc3232326`), S7 (`f9ec5ccf6`), S6 (`d463a27fe`), S8 (`1130473e2`), S5 (`a9230387f`), S9 (`842b4eff6`), S11 (`003779e91`), S10 (`a0744fcbc`), S13 (`f2a773ef3`), S12 (`c4691f1cb`), S14 (`d9b472ee0`).

Sources: [static-audit-2026-12-20.md](../reports/audits/codebase/static-audit-2026-12-20.md) (baseline `66967648e`, verified at `f64e2c492`), [wave1-ui-settings-screens.md](../reports/audits/codebase/static-audit-2026-12-20/wave1-ui-settings-screens.md), [wave2-content-plugins-cbs-network.md](../reports/audits/codebase/static-audit-2026-12-20/wave2-content-plugins-cbs-network.md), [wave3-process-storage-shared-http.md](../reports/audits/codebase/static-audit-2026-12-20/wave3-process-storage-shared-http.md), [wave4-server-data-prompt-memory-llm.md](../reports/audits/codebase/static-audit-2026-12-20/wave4-server-data-prompt-memory-llm.md), [STRUCTURE.md](../../STRUCTURE.md), [network-jobs.md](../structure/network-jobs.md), [llm-credentials.md](../structure/llm-credentials.md), [diagnostics.md](../structure/diagnostics.md), [server-generation.md](../structure/server-generation.md), [llm-requests.md](../structure/llm-requests.md), [chat-pipeline.md](../structure/chat-pipeline.md), [media-aux.md](../structure/media-aux.md), [server-resources.md](../structure/server-resources.md), [memory.md](../structure/memory.md), [structured-memory/README.md](../structure/structured-memory/README.md), [structured-memory/panel.md](../structure/structured-memory/panel.md), [chat-store.md](../structure/chat-store.md), [draft-recovery.md](../structure/draft-recovery.md), [plugin-sandbox.md](../structure/plugin-sandbox.md), [mcp.md](../structure/mcp.md), [cbs-rendering/display.md](../structure/cbs-rendering/display.md), [chat-screen.md](../structure/chat-screen.md), [chat-metadata.md](../structure/chat-metadata.md), [characters-modules.md](../structure/characters-modules.md), [lorebook-editor.md](../structure/lorebook-editor.md), [scripts-triggers.md](../structure/scripts-triggers.md), and [ui-theming.md](../structure/ui-theming.md).

Companion plan: [static-audit-remediation-2026-12-20-phase2.md](static-audit-remediation-2026-12-20-phase2.md) (remaining 83 `P3` and `Med` findings; 100% product-file-disjoint from Phase 1).

## Goal

Close **72 of 155 confirmed findings** from the 2026-12-20 full-codebase 28-shard static audit — **100% of `P2` defects (36/36)**, **100% of `High` efficiency findings (1/1)**, and **35 directly same-file or cross-wave-cluster companions** (`26 P3`, `9 Med`) — across **14 conflict-free slices (`S1`–`S14`) in 3 waves**:

- **Server, shared security & generation pipelines (`S1`–`S4`, Wave 1):** close `S4` credential query/header/`Map` redaction gaps and JSON/form redaction CPU spikes (`W3-D4`, `W2-D17`, `W3-E3`, `W3-D17`); fix oversized non-job-chat resource socket termination loops and name the job `WebSocketServer` `maxPayload` explicitly (`W3-D2`, `W3-D19`); fix Gemini schema `null` crashes, OpenAI streaming `usage` overcounting, OpenAI tool-loop abort/malformed-call handling, and Anthropic streaming/batch/Bedrock failure classification (`W4-D1`–`W4-D3`, `W4-D17`, `W4-D27`); fix bare `@@position`, null `chatML`, `{{inlayeddata}}` text corruption, `newGenData` partial/pinned crashes, `NaN` emotion `logit_bias`, non-streaming auto-continue token double-counting, and `assemble.ts` hot-path waste (`W4-D4`–`W4-D8`, `W4-D12`, `W4-E3`, `W4-E4`); seal server `D7` chat-trash leaks in detached auto-chapter `appendRun` and MCP `readRecentMessages` (`W4-D9`, `W2-D13`).
- **Client storage, plugin v3 sandbox, MCP, parser & image generation (`S5`–`S7`, Wave 1):** prevent unsaveable ghost chats on refused-create discard and redundant `ensureChatMetaLoaded` retries (`W3-D1`, `W3-E1`); defer `draftJournal.putComposer` in-memory deletion until commit, align `updateComposerRequest` epoch rules, isolate `writeBatch` draft clones, and fix partial recovery error classification (`W3-D3`, `W3-D9`, `W3-D15`, `W3-D16`); prevent `</script>` breakout in plugin `srcdoc` without weakening nonce CSP, propagate abort/unload checks through `risuFetch`/`nativeFetch`, isolate DOM/IPC rejections and delayed key timers, fix `collectTransferables`/menu identity/`parseRisuChat` pin/abort-listener leaks (`W2-D1`–`W2-D3`, `W2-D11`, `W2-D12`, `W2-D29`, `W2-E3`); validate `risu-set-character-info` field types, fix zero-width `partialEdit` `NaN` ranges and Stage-2 pair budgets, guard `command.ts` after `await`, and harden ComfyUI/Stability image generation (`W2-D4`–`W2-D6`, `W3-D5`, `W3-D12`, `W2-E5`).
- **Client modals, chat screens, sidebars, editors & Structured Memory UI (`S8`–`S13`, Wave 2):** eliminate `HypaV3Modal` 7× serialization per keystroke and abort bulk resummary on chat switch (`W2-E1`, `W2-D21`); move `BookmarkList` to `mergeChatMeta` + `isActiveChat` guards and add capture/abort guards to `PromptCacheInspectorModal` (`W2-D7`–`W2-D9`); block opening trashed characters in `GridCatalog`/`selection`/`characters` and snapshot `PlaygroundInlayExplorer` batch deletes (`W2-D10`, `W1-D10`); add post-`await` guards to `DefaultChatScreen` `screenShot`/`reroll`/`unReroll`, enforce `D7` + `{#key}` isolation in chat toggles/`DevTool` (`W1-D2`–`W1-D4`, `W1-D7`, `W1-D36`); fix empty-key lorebook folders, `Sidebar` Escape/bounds/perf, `TriggerV2List` focus/editor/timers, `CharConfig` `additionalAssets`/keyed lists/VOICEVOX, `SideChatList` keyed folders/Sortable/perf, `RegexList`, and `tts.ts` error decoding (`W1-D1`, `W1-D5`, `W1-D6`, `W1-D8`, `W1-D9`, `W1-D15`, `W1-D16`, `W1-D34`, `W1-D35`, `W1-D38`–`W1-D40`, `W1-E3`, `W1-E4`, `W3-D11`); seal Structured Memory panel post-confirm `mounted`/`pageId`/`readOnly`/`inTrash` fences, 409 `readStory` retry, and `PagesTab` next-page lookup (`W1-D11`, `W1-D12`, `W1-D48`, `W1-D49`, `W1-E9`).

**Explicitly out of scope:** the 8 refuted candidates (`W1-S3-E1`, `W1-S4-E1`, `W1-S5-D2`, `W1-S5-E1`, `W1-S6-D1`, `W2-S3-D3`, `W3-S1-D4`, `W4-S5-D2`), the 1 already-recorded backlog item (`W2-S6-D3`), and the 83 remaining `P3`/`Med` items tracked in [Phase 2](static-audit-remediation-2026-12-20-phase2.md).

## Owner Decisions (2026-12-20 — Confirmed 4/4)

1. **D1 (Two-phase plan split):** Execute the 155 confirmed findings as two file-disjoint `plan-runner` plans — Phase 1 (`72` items: all `36 P2` + `1 High` + `35` same-file/cluster companions) followed by Phase 2 (`83` remaining `P3` + `Med` items) — keeping each plan within a single Sol audit pass and ensuring zero source files are edited in both phases.
2. **D2 (`W2-E1`, `HypaV3Modal` summary edit commit timing):** Short-circuit `$effect.pre` in `HypaV3Modal.svelte` by storing `lastSourceRef = findChat(ref)?.hypaV3Data` immediately _after_ `setChatMeta` (matching `chatFieldDraft.svelte.ts:100-103`, since `setChatMeta` stores `clone(value)`), replace `JSON.parse(text)` with `structuredClone($state.snapshot(...))`, and buffer `<textarea>` typing in `modal-summary-item.svelte` (`draftText`, immediate write-fence check on `input`, 300 ms debounce) with a synchronous parent commit callback (`commitSummaryText(capturedRef, summary, text)`) flushed on `blur`, `change`, before summary row actions, on `HypaV3Modal` unmount (`onDestroy`), and inside `$effect.pre` _before_ `syncedChatKey` switches chats (preventing unmount data loss and cross-chat writes); update `HypaV3Modal.fence.test.ts`'s `modal.type()` helper to flush (`change`/blur) while preserving all fence/identity assertions. _(Alternative: keep synchronous per-keystroke `input` writes and only eliminate the redundant `$effect.pre` / `JSON.parse` passes.)_
3. **D3 (`W2-D1`, Plugin `srcdoc` safe user-code loading under nonce CSP):** Keep `GUEST_BRIDGE_SCRIPT` verbatim inside the main `<script nonce="${this.nonce}">` (preserving `v3.declarations.test.ts` and `script-src 'nonce-...' 'wasm-unsafe-eval'` with zero `'unsafe-eval'`), escape `<`, `>`, `\u2028`, and `\u2029` in `developMode.ts:12` and a `safeInlineJsonString` helper in `factory.ts`, clear `nonce = ""` + `removeAttribute("nonce")` + `.remove()` on both bootstrap and fallback `<script>` elements synchronously, and execute `options.guestPrelude` and `userCode` via dynamically created nonce'd `<script>` elements whose leading statement wipes and removes `document.currentScript` _before_ any user code tokens (closing real-browser nonce theft via wrapper breakout), followed by `finally` element cleanup and an explicit `typeof runner !== "function"` check that throws `SyntaxError` so real-browser non-throwing parse failures still post `{ type: "SCRIPT_SETTLED", failed: true }`; update the fake `document` harness and `guestBridge.test.ts:813-824` / `databaseAccessRecorder.test.ts:329`.
4. **D4 (`W3-D19`, Generation job WebSocket `maxPayload`; revised by the owner on 2026-12-20 during the run):** State the limit explicitly as `maxPayload: 100 * 1024 * 1024` (100 MiB, the `ws` default the server already inherits) on the generation job `WebSocketServer` in `server/src/jobs/generationJobs.ts:1197`, and do not lower it. The first version of D4 set 32 MiB, taking `MAX_PROVIDER_TEXT_CHARS = 4 MiB` JSON-escaped text (~24 MiB) as the largest legitimate frame. The tab also answers `bodyIntercepter` and `replacerbeforeRequest` over this socket with the whole request body or prompt, inline base64 media included (one inlay may be 32 MiB, ~43 MiB as base64, `src/ts/process/files/inlays.ts:57`); a lower cap closes the socket on such an answer, and the tab resends the cached answer on every reconnect. `W3-D19` is therefore closed by naming the limit and its reason, not by reducing it.

## Execution Notes for Slice Workers

- Follow `STRUCTURE.md` invariants: **`T5`** (describe current behavior and its reason in comments, test titles, and identifiers — keep `W1-D*`/`S1`/plan/audit labels out of code and test titles), **`V6`** (reproduce each defect in a failing test before fixing), **`T4`** (`pnpm format:changed --write && pnpm format:changed`), and **`V8`** (stay under the 2,500-line test file budget in `util/testInventory.mjs`; run `pnpm check:tests` whenever adding/moving/tagging tests).
- Stay strictly inside your slice's declared `Files` and `Tests & V6` files; do not edit plan files or `docs/plan/README.md`.

## Slices and Waves

| Slice   | Wave | Size         | Depends On | Items                                                                                               | Summary                                                                                      |
| :------ | :--: | :----------- | :--------- | :-------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------- |
| **S1**  |  1   | small-medium | —          | `W3-D4` (P2), `W2-D17`, `W3-D17`, `W3-E3`                                                           | `S4` URL/header/`Map` redaction, non-throwing JSON/single-pass form redaction, FQDN dot trim |
| **S2**  |  1   | medium-large | —          | `W3-D2` (P2), `W4-D1` (P2), `W4-D2` (P2), `W4-D3` (P2), `W3-D19`, `W4-D17`, `W4-D27`                | Job WS snapshot/`maxPayload`, Gemini schema `null`, OpenAI usage/tools, Anthropic failures   |
| **S3**  |  1   | medium-large | —          | `W4-D4` (P2), `W4-D5` (P2), `W4-D6` (P2), `W4-D7` (P2), `W4-D8` (P2), `W4-D12`, `W4-E3`, `W4-E4`    | `@@position`, `chatML`, `{{inlayeddata}}`, `newGenData`, emotion bias, auto-continue, perf   |
| **S4**  |  1   | small-medium | —          | `W4-D9` (P2), `W2-D13`                                                                              | Server `D7` trash isolation in `memoryStore.appendRun`/`chapters` & MCP `readRecentMessages` |
| **S5**  |  1   | medium       | —          | `W3-D1` (P2), `W3-D3` (P2), `W3-D9`, `W3-D15`, `W3-D16`, `W3-E1`                                    | Refused ghost-chat discard, `ensureChatMetaLoaded` fast bail, `draftJournal` commit/recovery |
| **S6**  |  1   | medium-large | —          | `W2-D1` (P2), `W2-D2` (P2), `W2-D3` (P2), `W2-D11`, `W2-D12`, `W2-D29`, `W2-E3`                     | Plugin `srcdoc` isolation, `risuFetch`/`nativeFetch` abort, DOM/IPC/key timers, leaks        |
| **S7**  |  1   | medium       | —          | `W2-D4` (P2), `W2-D5` (P2), `W2-D6` (P2), `W3-D5` (P2), `W3-D12`, `W2-E5`                           | MCP character validation, zero-width/bounded `partialEdit`, `command.ts`, ComfyUI/Stability  |
| **S8**  |  2   | medium       | —          | `W2-E1` (High), `W2-D7` (P2), `W2-D8` (P2), `W2-D9` (P2), `W2-D21`                                  | `HypaV3Modal` edit perf & bulk abort, `BookmarkList` `D4`/`D7`, `PromptCacheInspectorModal`  |
| **S9**  |  2   | small-medium | —          | `W2-D10` (P2), `W1-D10` (P2)                                                                        | `GridCatalog`/`selection`/`characters` trash guard, `PlaygroundInlayExplorer` batch delete   |
| **S10** |  2   | medium       | —          | `W1-D2` (P2), `W1-D3` (P2), `W1-D4` (P2), `W1-D7` (P2), `W1-D36`                                    | `DefaultChatScreen` `await` guards, chat toggle `D7` & `{#key}` isolation, `DevTool` guards  |
| **S11** |  2   | medium       | —          | `W1-D1` (P2), `W1-D5` (P2), `W1-D9` (P2), `W1-D15`, `W1-D16`, `W1-D35`, `W1-D38`, `W1-D40`, `W1-E4` | Empty-key lorebook folders, `Sidebar` Escape/bounds/perf, `TriggerV2List` focus/editor/timer |
| **S12** |  2   | medium       | —          | `W1-D6` (P2), `W1-D8` (P2), `W1-D34`, `W1-D39`, `W1-E3`, `W3-D11`                                   | `CharConfig` `additionalAssets`/keys/VOICEVOX, `SideChatList` keys/perf, `RegexList`, `tts`  |
| **S13** |  2   | medium       | —          | `W1-D11` (P2), `W1-D12` (P2), `W1-D48`, `W1-D49`, `W1-E9`                                           | Structured Memory panel post-confirm fences, `readStory` 409 retry, `PagesTab` next-page     |
| **S14** |  3   | small        | `S1`–`S13` | Guide sync & full verification gate                                                                 | Update affected `docs/structure/` guides and run full V1/V4/V8/T4 + `pnpm build` gates       |

All 13 implementation slices (`S1`–`S13`) are 100% pairwise file-disjoint across both product and test files. Grouping them into Wave 1 (core server/shared/storage/sandbox) and Wave 2 (client UI/modals/sidebars/memory panel) prioritizes backend, data-safety, and security boundaries first while letting `plan-runner` schedule up to `max_parallel` cleanly per wave. `S14` runs last over the merged tree.

---

### 1. S1 — `S4` Log/URL Redaction, Console `Map` Masking, Redaction Perf & Local FQDN (_small-medium_)

Wave 1 (disjoint). Covers `W3-D4` (P2), `W2-D17` (P3), `W3-D17` (P3), `W3-E3` (Med).

- **Files:**
  - `shared/logRedaction.ts`
  - `src/ts/diagnostics/consoleOutput.ts`
  - `shared/localNetwork.ts`
- **Design:**
  - **`W3-D4` & `W2-D17` (`shared/logRedaction.ts:5-36`):** Add `"risu-auth"` to `SECRET_HEADERS`, and add `"api-key"`, `"x-api-key"`, `"x-goog-api-key"`, `"risu-auth"`, and `"ticket"` to `SECRET_QUERY_FIELDS` (keep `shared/logRedaction.ts` zero-dependency and `T2`-compliant).
  - **`W2-D17` (`src/ts/diagnostics/consoleOutput.ts:44-53, 162-169, 183-189`):** Add `"risu-auth"`, `"ticket"`, and `"x-goog-api-key"` to the query pattern (`:48`) and add `"risu-auth"` and `"ticket"` to the JSON-key pattern (`:50`, which already includes `"x-goog-api-key"`) in `SECRET_PATTERNS` so URLs and standalone headers/tokens logged to the browser console are masked; extract a shared `isSecretKey(key)` predicate matching `SECRET_HEADERS`, `"ticket"`, and the existing `:185` regex and apply it in `describeValue` (called by `formatArgs`) to **both** plain objects (`:183-186`) and `Map` entries with string keys (`:162-169`), without mutating the caller's `Map`.
  - **`W3-E3` (`shared/logRedaction.ts:97-140`):**
    - In `redactFormText`, fast-path `if (!body.includes("=")) return body;`, and compute `new URLSearchParams(body).get("grant_type") === "authorization_code"` at most **once** lazily per call (only when a `code=` field is actually encountered) instead of re-parsing the entire `body` on every `code=` match.
    - In `redactBodyText`, only call `JSON.parse` when the trimmed input starts with `{`, `[`, or `"` (preserving double-JSON-encoded strings); route any other string directly to `redactFormText(body)` without throwing `SyntaxError`. Inside the reviver for `typeof value === "string"`, recurse to `redactBodyText(value)` only when trimmed `value` starts with `{`, `[`, or `"`, call `redactFormText(value)` directly (no `JSON.parse`) when `value.includes("=")`, and return plain strings directly otherwise.
  - **`W3-D17` (`shared/localNetwork.ts:6-12`):** Strip trailing DNS root dots (`.replace(/\.+$/, "")`) inside `normalizeHost`, matching `isRestrictedNetworkHost` (`:279`), so `http://localhost./v1` and `http://ollama.local./v1` resolve as local-network hosts.
- **Tests & V6:**
  - `shared/tests/logRedaction.test.ts`: verify `redactUrlCredentials` masks `api-key`, `x-api-key`, `x-goog-api-key`, `risu-auth`, and `ticket`; verify `redactHeaderText` masks `risu-auth`; verify `redactBodyText` masks nested JSON/form OAuth secrets (`grant_type=authorization_code&code=...`) without calling `JSON.parse` on plain string leaves (spy/count test).
  - `src/ts/diagnostics/browserLog.test.ts`: verify `maskSecrets`/`formatArgs`/`recordBrowserLog` redact `risu-auth`, `ticket`, `x-goog-api-key`, and both plain-object and `Map` entries containing secret keys (`authorization`, `api_key`, `x-api-key`, `risu-auth`, `ticket`).
  - `shared/tests/localNetwork.test.ts`: verify `isLocalNetworkHost` / `isLocalNetworkUrl` return `true` for `localhost.`, `ollama.local.`, and `LOCALHOST.` while preserving non-local rejections.
- **Checks:** `pnpm check:changed && pnpm --silent test:agent shared/tests/logRedaction.test.ts shared/tests/localNetwork.test.ts src/ts/diagnostics/browserLog.test.ts`

---

### 2. S2 — Server Job Socket Snapshot & `maxPayload`, Gemini Schema `null`, OpenAI Stream/Tools & Anthropic Failures (_medium-large_)

Wave 1 (disjoint). Covers `W3-D2` (P2), `W4-D1` (P2), `W4-D2` (P2), `W4-D3` (P2), `W3-D19` (P3), `W4-D17` (P3), `W4-D27` (P3).

- **Files:**
  - `server/src/jobs/generationJobs.ts`
  - `server/src/llm/jsonSchema.ts`
  - `server/src/llm/openAI/requests.ts`
  - `server/src/llm/openAI/responses.ts`
  - `server/src/llm/anthropic.ts`
- **Design:**
  - **`W3-D2` (`server/src/jobs/generationJobs.ts:1318-1333`):** In `sendResource`, pass `event.type === "resource"` as the `snapshot` argument to `sendSocket(job, ws, text, bytes, event.type === "resource")` so `> 4 MiB` `characters`/`personas`/auxiliary `chats` frames arm `bytesAfterSnapshot` just like `deliverJobChat` (`:2037`) and `attachChat` (`:2173`), preventing immediate `ws.terminate()` on the following `stage`/`terminal` frame and breaking the infinite reconnect loop.
  - **`W3-D19` (`server/src/jobs/generationJobs.ts:1197`, D4):** Pass `maxPayload: MAX_JOB_SOCKET_PAYLOAD_BYTES` (named constant, `100 * 1024 * 1024`) to `new WebSocketServer({ noServer: true, ... })`, with a comment saying why it is not lower (D4). Add no byte check before `JSON.parse(String(data))`: with the same bound as `maxPayload` it could never run.
  - **`W4-D1` (`server/src/llm/jsonSchema.ts:150-161`):** Guard `if (data[key] !== null && typeof data[key] === "object")` inside `getGeneralJSONSchema`'s recursive `process(data)` (and guard `if (!data || typeof data !== "object") return data;` at function entry) so valid schemas with `"default": null`, `"const": null`, or `"examples": [null]` do not throw `TypeError`.
  - **`W4-D2` (`server/src/llm/openAI/requests.ts:1202-1206, 1238, 1281-1293`):** In `getTranStream`, capture the latest parsed usage into a closure variable `let latestUsage: TokenUsage | null = null;` inside `applyLines` instead of calling `arg.ctx.reportUsage?.(parsedUsage)` on every SSE chunk; flush `latestUsage` once (`if (latestUsage) { arg.ctx.reportUsage?.(latestUsage); latestUsage = null; }`) both right before throwing `failure` at `:1238` and in `flush(control)` outside the `if (!done ...)` guard (so `[DONE]` and normal EOF both report once per exchange, matching `google.ts`, `anthropic.ts`, and `responses.ts`).
  - **`W4-D3` (`server/src/llm/anthropic.ts:488-499, 632-663, 982-1000, 1043-1048`):** Apply `providerFailureOptions(bodyOrData, status)` and `failByServerError` (`status === 529 || stringified.toLocaleLowerCase().includes("overload")`, updating `claudeBufferedFailure` at `:988, 997` for `status === 529` parity too) to:
    1. `requestClaudeHTTP` streaming non-200 (`:1043-1048`, parsing JSON safely when possible before calling `providerFailureOptions`),
    2. batch submission non-200 (`:632-663`), and
    3. Bedrock `!res.ok` and `res.data?.error` (`:488-499`).
  - **`W4-D17` (`server/src/llm/openAI/requests.ts:940-947, 1414-1421`, `server/src/llm/openAI/responses.ts:574-577`):** In all OpenAI Chat (buffered and streaming) and Responses tool-execution `catch` blocks, rethrow when `arg.ctx.signal.aborted || arg.abortSignal?.aborted || hasNoRetry(error) || (error as { name?: string })?.name === "AbortError"` (matching `anthropic.ts:125-132` and `google.ts:136-143`; note `LuaRunEndedError` extends `DOMException(..., "AbortError")` so `name === "AbortError"` catches it cleanly without adding a Lua import) so aborts, `CallbackFailedError` on cancelled requests, and ended Lua runs are never swallowed into fake tool error messages or spurious `alertError` notices.
  - **`W4-D27` (`server/src/llm/openAI/requests.ts:877-901, 1349-1374`):** In both buffered and streaming OpenAI Chat tool loops, give every `tool_calls` entry without a non-empty `id` a generated one (`randomUUID()`) before pushing the assistant message, so the assistant message and its tool responses carry the same `id` and tools keep running on OpenAI-compatible servers that send no `id` (owner decision, 2026-12-20; do not drop such calls). For any call missing `function?.name` or with `function?.arguments` `undefined` or `null`, push a matching `{ role: "tool", content: "Tool call failed: malformed tool call payload", tool_call_id: toolCall.id }` instead of `continue`-skipping it, preserving 1:1 `tool_call_id` parity on the follow-up request.
- **Tests & V6:**
  - `server/src/tests/generationJobs.handoffs.test.ts` (1360 lines; already owns `recoverySocket` and all `MAX_BUFFERED_BYTES` / `bytesAfterSnapshot` tests — keep `generationJobs.test.ts` clean): test `> 4 MiB` `characters` resource emit + reconnect `snapshot()` followed by `stage`/`terminal` without `ws.terminate()` (preserving existing backlog-termination tests), and assert the job socket server runs with the named 100 MiB `maxPayload` (a callback answer over 32 MiB is not refused).
  - `server/src/tests/llmGoogleTools.test.ts`: test Gemini request with raw JSON Schema containing `"default": null` and `"examples": [null]` reaches upstream cleanly (`W4-D1`).
  - `server/src/tests/llmOpenAiAdapters.test.ts`: test multi-chunk SSE `usage` reports final usage once (1 call, non-inflated tokens/cost); test buffered & streaming tool loops rethrow abort/`LuaRunEndedError` without `alertError`; test malformed `tool_calls` maintain 1:1 `tool_call_id` parity, and a call without an `id` still runs its tool with one generated `id` on both messages.
  - `server/src/tests/llmResponsesApi.test.ts`: test Responses tool loop rethrows abort and `LuaRunEndedError` cleanly.
  - `server/src/tests/llmRequests.claude.test.ts`: test Anthropic streaming, batch submit, and Bedrock HTTP 400/401/403 (`noRetry: true`) and HTTP 529 / `overloaded_error` (`failByServerError: true`).
- **Checks:** `pnpm check:changed && pnpm --silent test:agent server/src/tests/generationJobs.handoffs.test.ts server/src/tests/llmGoogleTools.test.ts server/src/tests/llmOpenAiAdapters.test.ts server/src/tests/llmResponsesApi.test.ts server/src/tests/llmRequests.claude.test.ts`

---

### 3. S3 — Server Prompt Assembly, Lore `@@position`, Emotion Bias & Non-Streaming Auto-Continue (_medium-large_)

Wave 1 (disjoint). Covers `W4-D4` (P2), `W4-D5` (P2), `W4-D6` (P2), `W4-D7` (P2), `W4-D8` (P2), `W4-D12` (P3), `W4-E3` (Med), `W4-E4` (Med).

- **Files:**
  - `shared/lore/activation.ts`
  - `server/src/prompt/assemble.ts`
  - `server/src/prompt/postProcess.ts`
  - `server/src/prompt/runner.ts`
- **Design:**
  - **`W4-D4` (`shared/lore/activation.ts:585-594`):** In `case "position"`, guard `if (typeof arg[0] !== "string" || !arg[0]) break;` before `arg[0].startsWith(...)` so bare `@@position` decorators are ignored cleanly instead of throwing `TypeError`.
  - **`W4-D5` (`server/src/prompt/assemble.ts:2034-2038, 2757-2761`):** Check `if (!prompts) continue;` (or `if (prompts) { ... }`) after `parseChatML(...)` in both template passes (`tokenizeChatArray` and `pushPrompts`) so empty or non-`<|im_start|>` `chatML` prompt cards never crash with `prompts is not iterable`.
  - **`W4-D8` (`server/src/prompt/assemble.ts:2174-2226`):** Strip inlay markers uniformly in the `msg.role !== "char"` branch using `.replace(/{{(inlay|inlayed|inlayeddata)::(.+?)}}/g, (_m, _p1, p2) => { if (p2) inlays.push(p2); return ""; })` (matching `msg.role === "char"`'s stripped IDs), and delete the redundant post-loop `formatedChat = formatedChat.replace(inlay, "")` at `:2225` (plus the now-unneeded `.replace("{{inlayed::", "")...` unwrap at `:2196-2200`) so assistant body text matching an inlay ID (e.g., `"cat"`) is never silently deleted.
  - **`W4-D12` (`server/src/prompt/assemble.ts:1744-1757`):** Resolve `const newGen = currentChar.newGenData;` safely with defaults from `inlayScreenGenData` (matching `shared/characters.ts:244-246` and `postProcess.ts:44-46`): use `(newGen?.emotionInstructions ?? inlayScreenGenData.emotionInstructions).replaceAll(...)` and `newGen?.instructions ?? inlayScreenGenData.instructions`, and guard `currentChar.emotionImages ?? []` so partial `newGenData: {}` or pinned character versions omitting `newGenData` never crash.
  - **`W4-E4` (`server/src/prompt/assemble.ts:1681-1705`):** Change `:1686` from `if (!reasons.has("initial") && !reasons.has("expired"))` to `if (reasons.size === 0)` so snapshot lore skips CBS parsing of discarded `retained` slots whenever `"overBudget"` (or any other rebuild reason) has already forced a card rebuild.
  - **`W4-E3` (`server/src/prompt/assemble.ts:3457, 3505-3518, 4845-4867`):** Replace `removableEntryKey` + `removableEntryCounts`'s `JSON.stringify` + SHA-256 of full `chat.multimodals` base64 buffers with lightweight descriptor buckets (`signatureBuckets`-style key over `role`, `content`, and multimodal metadata `[type, base64.length, width, height]` paired with exact `multimodals` equality matching — reusing `entrySignature` captured in `beforeEdit` at `:3463` without `name` so the exact removable-identity fields `[role, content, multimodals]` are preserved). **Do not skip** removable-entry verification when `attributionExact === true`, because `attributionExact` (`:3478-3485`) does not check `chat.removable` and an `editRequest` hook could otherwise set `chat.removable = true` in place on a protected entry.
  - **`W4-D6` (`server/src/prompt/postProcess.ts:173-196`):** In `runEmotionMode`, guard `if (!Object.hasOwn(emobias, token)) continue;` (or `if (emobias[token] === undefined) continue;`) before `emobias[token] -= modifier` so historical emotions removed from `currentChar.emotionImages` never produce `NaN` (`JSON null`) in `logit_bias`.
  - **`W4-D7` (`server/src/prompt/runner.ts:2486-2501, 2589-2601`):** Track `let resultIsCumulative = false;`, setting it to `true` in the non-streaming `arg.continueSend` branch (`:2486`) where `result` already holds `(lastMessage?.data ?? "") + mess`. At `:2590`, compute `resultTokens = resultIsCumulative ? await services.tokenize(result) : (await services.tokenize(result)) + arg.usedContinueTokens;`, preventing prior-round double counting while keeping streaming (`promptTail.test.ts`) unchanged.
- **Tests & V6:**
  - `server/src/tests/lore.test.ts`: test bare `@@position\nLore body` does not throw and activates cleanly.
  - `server/src/tests/assemble.test.ts`: test empty/non-`<|im_start|>` `chatML` card (`W4-D5`), assistant message `"The cat sat on the mat. {{inlayeddata::cat}}"` preserves `"cat"` and user `{{inlay::cat}}` strips marker (`W4-D8`), partial `newGenData: {}` and pinned version without `newGenData` (`W4-D12`), and protected removable entry with multimodal media avoids hashing base64 while still stripping `chat.removable = true` mutated in place by an `editRequest` hook (`W4-E3`).
  - `server/src/tests/assemble.loreSnapshot.test.ts`: test `"overBudget"` snapshot rebuild skips CBS evaluation on inactive `retained` slots (`W4-E4`).
  - `server/src/tests/postProcess.test.ts`: test `runEmotionMode` submodel path with removed/unknown emotion history emits only finite numeric `logit_bias` values (`W4-D6`).
  - `server/src/tests/promptTail.test.ts`: test non-streaming `autoContinueMinTokens` runs the exact expected rounds without double-counting prior rounds (matching streaming parity, `W4-D7`).
- **Checks:** `pnpm check:changed && pnpm --silent test:agent server/src/tests/lore.test.ts server/src/tests/assemble.test.ts server/src/tests/assemble.loreSnapshot.test.ts server/src/tests/postProcess.test.ts server/src/tests/promptTail.test.ts`

---

### 4. S4 — Server `D7` Chat-Trash Isolation in Memory Tasks & MCP Chat History (_small-medium_)

Wave 1 (disjoint). Covers `W4-D9` (P2), `W2-D13` (P3).

- **Files:**
  - `server/src/data/memoryStore.ts`
  - `server/src/prompt/memory/structured/chapters.ts`
  - `server/src/prompt/memory/memoryTasks.ts`
  - `server/src/data/chatStore.ts`
- **Design:**
  - **`W4-D9` (`server/src/data/memoryStore.ts:1378, 2071-2089`, `chapters.ts:185-204`, `memoryTasks.ts:1211-1224`):**
    - Add a prepared statement `const selectActiveChat = db.prepare("SELECT seq FROM chats WHERE characterId = ? AND id = ? AND trashedAt IS NULL");` in `createMemoryTables` (leaving `selectChat` intact for read/export/backup operations).
    - Use `selectActiveChat.get(characterId, chatId)` inside `appendRun` (`:2081`) so trashed chats throw `ResourceConflictError(null)` inside the SQLite transaction before inserting into `memory_runs`, calling `pruneRunReceipts`, or letting `resourceStore.ts:3178` increment `countWrite()`.
    - In `memoryTasks.ts:1214` (`makeTaskChapter`'s `guard()`), also check `store.chatTrashState(input.chatRef.chaId, input.chatRef.chatId)?.trashedAt != null` so trashing immediately fails the guard.
    - In `chapters.ts:194-203` (`finally`), wrap `try { store.memory.appendRun(...); } catch ...` in `if (store.chatTrashState(chatRef.chaId, chatRef.chatId)?.trashedAt == null)` (do **not** `return` inside `finally`, which would swallow errors rethrown from `catch`) so expected cancellation on trash neither writes nor logs a spurious warning / increments `arg.usageLog.failures`.
  - **`W2-D13` (`server/src/data/chatStore.ts:1936-1938, 4260-4265`):** In `readRecentMessages`, type `row` as `Pick<ChatRow, "seq" | "trashedAt"> | undefined` and return `null` when `!row || row.trashedAt !== null` (matching `internal.ts:244, 264`'s `?? []` / `if (!found)` contract) so `risu-get-chat-history` never returns messages from a trashed chat (`D7`).
- **Tests & V6:**
  - `server/src/tests/memoryStore.test.ts` (currently 1859 lines — keep addition compact): assert `appendRun` throws `ResourceConflictError` on a trashed chat without inserting rows, pruning receipts, or incrementing `writeCount()`.
  - `server/src/tests/memoryTasks.recording.test.ts` (currently 1958 lines — keep addition compact): trash chat mid-`makeTaskChapter` and assert zero `memory_runs` chapter failure rows and zero `writeCount()` increment after trash.
  - `server/src/tests/chatStore.test.ts` & `server/src/tests/mcpInternal.test.ts`: assert `readRecentMessages` and `risu-get-chat-history` refuse/omit rows for trashed chats while active chats continue working.
- **Checks:** `pnpm check:changed && pnpm --silent test:agent server/src/tests/memoryStore.test.ts server/src/tests/memoryTasks.recording.test.ts server/src/tests/chatStore.test.ts server/src/tests/mcpInternal.test.ts`

---

### 5. S5 — Client Refused Ghost-Chat Discard, `ensureChatMetaLoaded` Fast Bail & `draftJournal` Durability (_medium_)

Wave 1 (disjoint). Covers `W3-D1` (P2), `W3-D3` (P2), `W3-D9` (P3), `W3-D15` (P3), `W3-D16` (P3), `W3-E1` (Med).

- **Files:**
  - `src/ts/storage/chatStore.svelte.ts`
  - `src/ts/storage/draftJournal.ts`
  - `src/ts/storage/journalRecovery.ts`
- **Design:**
  - **`W3-D1` (`src/ts/storage/chatStore.svelte.ts:6484-6500, 8127-8156, 8718-8740, 9048-9053`):**
    - Add an internal option `discardUncommitted?: boolean` to `acceptRemoteChat` → `applyRemoteChat` → `removeRemoteChat`, passed as `true` only from `discardRefusedChat` (`:6498`).
    - In `removeRemoteChat`, when `!revision && discardUncommitted`, remove the uncommitted local chat whatever the number of chats (skipping `recordRemoval`, since no server revision exists): `removeChat(chaId, chatId)`, `dropChatRevision(key)`, and `changed(key)`, followed by `syncSelection`, `notifyRemoval`, and `remoteListener`.
    - When it was the character's only chat, give the character an empty "Chat 1" with `ensureChat(chaId)`, as boot does for a character without chats, select it, and read the chat list again (owner decision, 2026-12-20). Do not mark the discarded chat `"absent"` and leave `applyRemoteCollection` unchanged: a discarded chat kept as a member keeps `localIds` non-empty, so the empty order's revision is never held (`:9086`) and `isCharacterKnown` (`:6954`) holds back every later chat of that character.
  - **`W3-E1` (`src/ts/storage/chatStore.svelte.ts:9846-9892`):** In `ensureChatMetaLoaded`, when `chatRows` returns `"moved"`, `!canRefreshChat(ref)`, and the held revision is still the one the request was sent with, break/throw immediately instead of looping `MAX_LOAD_READS - 1` more times with the unchanged stale revision.
  - **`W3-D3` (`src/ts/storage/draftJournal.ts:2108-2145`):** Move in-memory `handoffs`/`memoryDrafts` cleanup in `putComposer` to **after** `await composerTransaction(...)` resolves (note `putComposer` has no `recovery` parameter — `restoreComposerDraft` at `:2023-2028` already deletes `memoryDrafts` on `"off"` restore):
    - When `outcome === "written"` and `takeOver !== undefined`, delete matching `handoffs` (`handoffs.get(chatKey)?.value.userMessageId === takeOver`, and only while it is still the entry held when `putComposer` was called, so a newer hand-off of the same message id survives) and `memoryDrafts.delete(composerRecoveryId(chatKey, takeOver))`.
    - When `outcome === "off"` and `takeOver !== undefined` (journal disabled, e.g., `placeSend` moving a handoff into the live composer), delete matching `handoffs` for `chatKey` while leaving displaced `memoryDrafts` untouched.
    - When `outcome` is `"skipped"`, `"failed"`, or `"stale"`, leave both `handoffs` and `memoryDrafts` intact so send drafts and attachment inlay claims survive.
  - **`W3-D9` (`src/ts/storage/draftJournal.ts:2223-2249`):** Align the in-memory branch of `updateComposerRequest` (`:2232-2239`) with the IDB branch (`:2243-2248`): only write `identity` when `pending.requestId === undefined`, clear `requestId`/`requestEpoch` only when `!identity && pending.requestId === requestId`, and never overwrite/restamp an existing `requestId`/`requestEpoch` with a newer epoch.
  - **`W3-D15` (`src/ts/storage/draftJournal.ts:1194-1215`):** Clone each `ConflictDraft` in `writeBatch` inside a per-item `try/catch` (mirroring `items` isolation at `:1218-1237`) so one uncloneable draft reports `"uncloneable"` and is skipped without aborting valid `items`, `removals`, and sibling `drafts`.
  - **`W3-D16` (`src/ts/storage/journalRecovery.ts:1675-1680, 1729-1731, 1774-1789`):** Detect `journal.moveToDrafts(moves) === null` for partial `layers: ["pending"]` moves as a journal storage failure (not `reason: "format"` corruption): skip only that chat, record `journalFailed` with `reason: "write"`, and go on with the other installations, as a failed record move does (`:1733-1747`). Do not throw as the full-move failure at `:1729` does: one failed row would put off the whole boot's recovery.
- **Tests & V6:**
  - `src/ts/storage/tests/chatStore.recovery.test.ts`: reproduce `W3-D1` for both `413` `quarantineChat` and `409` `quarantineRefusedCreate` (multi-chat and singleton-chat), asserting ghost chat is removed, subsequent edits do not wedge `warnsOnUnload()`, and `flushResources()` succeeds; for the singleton chat, also that an empty "Chat 1" is selected and that it and a chat created later are saved.
  - `src/ts/storage/tests/chatLazyLoading.test.ts`: assert `ensureChatMetaLoaded` makes only 1 `chatRows` call when `"moved"` and `!canRefreshChat(ref)` (`W3-E1`).
  - `src/ts/storage/tests/draftJournal.durability.test.ts` (avoid growing 2104-line `draftJournal.test.ts`) & `src/ts/process/composerDrafts.test.ts`: test `putComposer` `"skipped"`/`"failed"`/`"stale"` preserves `handoffs`/`memoryDrafts`/inlay claims while `"written"` clears them and `"off"` honors `placeSend`; test `updateComposerRequest` does not restamp `requestEpoch` across epoch changes; test `writeBatch` isolates a single uncloneable draft.
  - `src/ts/storage/tests/journalRecovery.test.ts`: test partial `layers: ["pending"]` `moveToDrafts` returning `null` records `journalFailed`/`write` instead of `journalSkipped`/`format`, and the other entries are still recovered.
- **Checks:** `pnpm check:changed && pnpm --silent test:agent src/ts/storage/tests/chatStore.recovery.test.ts src/ts/storage/tests/chatLazyLoading.test.ts src/ts/storage/tests/draftJournal.durability.test.ts src/ts/process/composerDrafts.test.ts src/ts/storage/tests/journalRecovery.test.ts`

---

### 6. S6 — Plugin v3 Sandbox `srcdoc` Escaping, `risuFetch`/`nativeFetch` Cancellation & Callback Hardening (_medium-large_)

Wave 1 (disjoint). Covers `W2-D1` (P2), `W2-D2` (P2), `W2-D3` (P2), `W2-D11` (P3), `W2-D12` (P3), `W2-D29` (P3), `W2-E3` (Med).

- **Files:**
  - `src/ts/plugins/apiV3/factory.ts`
  - `src/ts/plugins/apiV3/developMode.ts`
  - `src/ts/plugins/apiV3/v3.svelte.ts`
- **Design:**
  - **`W2-D1` (`src/ts/plugins/apiV3/factory.ts:1241-1285`, `developMode.ts:12`, D3):**
    - In `developMode.ts:12`, escape `<`, `>`, `\u2028`, and `\u2029` in `pluginName` (`JSON.stringify(pluginName).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")`) so `databaseAccessRecorderScript` can never emit `</script>` or `<!--`.
    - In `factory.ts:1241-1285`, add `safeInlineJsonString(value: string)` with the same `<`/`>`/`\u2028`/`\u2029` escapes. Keep `GUEST_BRIDGE_SCRIPT` verbatim inside the main `<script nonce="${this.nonce}">` (preserving `v3.declarations.test.ts:60` and the two-`<script>` structure). Synchronously at the top of both the main `<script>` and the fallback `<script>` (`:1275`), wipe and remove the script element guarded with `typeof document !== "undefined"` (`const cs = typeof document !== "undefined" ? document.currentScript : null; if (cs) { cs.nonce = ""; cs.removeAttribute?.("nonce"); cs.remove?.(); }`) alongside removing `meta#csp-meta`, so no DOM `<script>` retains the nonce while `guestBridge.test.ts:819,822` (`new Function("window", fallback)({ parent })` without passing `document`) continues running cleanly without `ReferenceError`.
    - Execute `options?.guestPrelude` (when provided) and `userCode` via a helper `runDynamicScript(code, runnerProp)` closed over `__nonce` inside the bootstrap IIFE: create `s = document.createElement("script")`, set `s.setAttribute("nonce", __nonce); s.nonce = __nonce;`, set `s.textContent = 'if (document.currentScript) { document.currentScript.nonce = ""; document.currentScript.removeAttribute("nonce"); document.currentScript.remove(); }\nwindow.' + runnerProp + ' = async () => {\n' + code + '\n};'` (ensuring `document.currentScript.nonce` is cleared **before** any `userCode` tokens can run, even if `userCode` closes the wrapper early with `}; ...`), append inside `try { document.body.appendChild(s); } finally { s.nonce = ""; s.removeAttribute("nonce"); s.remove(); }`, then extract `const fn = window[runnerProp]; delete window[runnerProp]; if (typeof fn !== "function") throw new SyntaxError("Failed to parse plugin script"); await fn();` (handling real-browser non-throwing `<script>` parse failures so `{ type: "SCRIPT_SETTLED", failed: true }` always posts). Zero `'unsafe-eval'` is added.
  - **`W2-D2` (`src/ts/plugins/apiV3/v3.svelte.ts:1400, 3725-3788, 5413-5453`):**
    - Capture `const callSignal = hostCallSignal();` synchronously on entry to `risuFetch` and forward `abortSignal: callSignal` (combined with any caller signal) to `globalFetch`.
    - Add a helper checking `unloading || callSignal?.aborted || disposed` on entry AND immediately after every `await` boundary (`permissionHash()`, `options.body.arrayBuffer()`, consent prompts) in both `risuFetch` and `nativeFetch`, refusing dispatch cleanly when unloading/aborted/disposed.
    - In `disposeChatInstance` (`:5413-5453`), mark the chat instance disposed and invalidate pending silent permission checks so requests awaiting `permissionHash()` never dispatch after disposal.
  - **`W2-D3` (`src/ts/plugins/apiV3/v3.svelte.ts:582-631, 5090-5096, 5653-5659`):**
    - Attach `.catch((error) => console.error(...))` (swallowing expected `"The plugin was unloaded"` rejections quietly) to guest callback invocations in `SafeElement.addEventListener` and `postPluginChannelMessage` so guest errors/unloads never bubble into global `unhandledrejection` / `alertError`.
    - Track all pending 0–99 ms delayed key-event `setTimeout` handles per listener record; clear them on `removeEventListener` and plugin unload, and re-verify listener active status, `!unloading`, and `!terminalNoticeShown()` right inside the timer callback before invoking the guest listener.
  - **`W2-D11` (`src/ts/plugins/apiV3/v3.svelte.ts:835, 849-856`):** Update `makeMenuUnloadCallback` to match by object identity (`entry === item`, matching `setChatPanel`/`registerMCP`/`addPluginChannelListener`) instead of `item.id === menuId` alone.
  - **`W2-D29` (`src/ts/plugins/apiV3/v3.svelte.ts:4243-4260`):** Wrap `parseRisuChat`'s `await ensureChatLoaded(ref)` in `const unpin = pinChat(ref); try { ... } finally { unpin(); }` (`D1`).
  - **`W2-D12` (`src/ts/plugins/apiV3/factory.ts:199-219, 363-386, 635-656`):** Track `seen = new WeakSet<object>()` and deduplicate `ArrayBuffer` transferables via `Set<Transferable>` in both guest and host `collectTransferables`, and wrap guest `sendRequest` serialization/posting in `try/catch` that deletes `pendingRequests.delete(reqId)` before rejecting on synchronous throws.
  - **`W2-E3` (`src/ts/plugins/apiV3/factory.ts:149-153, 312-357, 398-415, 735-753, 932-1010, 1078-1093, 1297-1320`):** Retain `{ signal, handler }` cleanup pairs for forwarded `AbortSignal` listeners per request/callback on both guest and host sides. Remove listeners immediately on synchronous send error, error response, non-streaming settlement, or `SandboxHost.terminate()`. **Crucially, when `RESPONSE` (guest) or `CALLBACK_RETURN` (host) reconstructs bridged streams via `reconstructStreamsFromPorts`, defer listener removal until all reconstructed streams complete or cancel** (via an `onStreamsFinished` hook on `reconstructStreamsFromPorts`, mirroring guest `:473-474`) so mid-stream aborts for streaming plugin providers and streaming `nativeFetch` remain intact.
- **Tests & V6:**
  - `src/ts/plugins/apiV3/guestBridge.test.ts`, `src/ts/plugins/apiV3/databaseAccessRecorder.test.ts`, `src/ts/plugins/apiV3/developMode.test.ts`, & `src/ts/plugins/apiV3/v3.declarations.test.ts`: extend fake `document` in test harnesses to execute dynamically appended `<script>` elements (emulating real browsers by catching `SyntaxError` inside `appendChild` rather than rethrowing, exposing `document.currentScript` during execution, and in `databaseAccessRecorder.test.ts:124-129` forwarding the same `(guestWindow, fakeDocument, { log, error }, globalApi)` arguments into `new Function` so recorder logs still hit the spy); update `guestBridge.test.ts:813-824` (where `main` now parses cleanly and reports `SCRIPT_SETTLED { failed: true }` on unparseable `userCode` via the `typeof fn !== "function"` check while `fallback` still covers bootstrap errors) and `databaseAccessRecorder.test.ts:324, 329, 333` (assert all three checks against the escaped JSON-serialized `guestPrelude` so `:324`/`:333` do not pass vacuously); verify `v3.declarations.test.ts` still discovers guest helpers from the verbatim `GUEST_BRIDGE_SCRIPT`; assert `userCode` containing `</script><div id="injected">`, `}; window.__leaked = document.currentScript?.nonce; //`, `//@name` containing `</script>`, and `guestPrelude` containing `</script>` execute cleanly with zero injected DOM nodes and zero nonce leakage; assert circular objects & shared `ArrayBuffer` views succeed without `RangeError`/`DataCloneError` and synchronous send throws clean `pendingRequests`.
  - `src/ts/plugins/apiV3/nativeFetchAbort.test.ts`: assert `risuFetch` aborts on `terminate()`, `nativeFetch`/`risuFetch` refuse dispatch after `Blob.arrayBuffer()`/1s `onUnload`/`disposeChatInstance`.
  - `src/ts/plugins/apiV3/hostApi.terminalKeys.test.ts`: assert guest DOM/IPC callback rejections do not trigger unhandled rejections, and delayed key timers cancel on `removeEventListener`, plugin unload, and `terminalNoticeShown()` latch.
  - `src/ts/plugins/apiV3/hostApiChats.test.ts` & `src/ts/plugins/apiV3/sandboxActivity.test.ts`: assert `makeMenuUnloadCallback` checks object identity, `parseRisuChat` pins across load, and forwarded `AbortSignal` listeners are removed on non-streaming settlement, after reconstructed streams end/cancel (still forwarding aborts mid-stream!), and on `terminate()`.
- **Checks:** `pnpm check:changed && pnpm --silent test:agent src/ts/plugins/apiV3/guestBridge.test.ts src/ts/plugins/apiV3/databaseAccessRecorder.test.ts src/ts/plugins/apiV3/developMode.test.ts src/ts/plugins/apiV3/nativeFetchAbort.test.ts src/ts/plugins/apiV3/hostApi.terminalKeys.test.ts src/ts/plugins/apiV3/hostApiChats.test.ts src/ts/plugins/apiV3/sandboxActivity.test.ts src/ts/plugins/apiV3/v3.declarations.test.ts`

---

### 7. S7 — MCP Character Validation, Partial Edit Zero-Width & Budget, Slash Commands & Image Gen (_medium_)

Wave 1 (disjoint). Covers `W2-D4` (P2), `W2-D5` (P2), `W2-D6` (P2), `W3-D5` (P2), `W3-D12` (P3), `W2-E5` (Med).

- **Files:**
  - `shared/mcp/risuaccess/characters.ts`
  - `src/ts/parser/partialEdit.ts`
  - `src/ts/process/command.ts`
  - `src/ts/process/stableDiff.ts`
- **Design:**
  - **`W2-D4` (`shared/mcp/risuaccess/characters.ts:625-660`):** Guard `!data || typeof data !== "object" || Array.isArray(data)` before `writeConfirmed` (mirroring `shared/mcp/risuaccess/modules.ts:510-537`), and inside `writeConfirmed` validate every allowed `fieldRemap` key's value type before calling `patchCharacter`: require `typeof value === "string"` for the 5 string input keys (`name`, `greeting`, `description`, `replaceGlobalNote`, `backgroundEmbedding`) and `Array.isArray(value) && value.every((v) => typeof v === "string")` for `alternateGreetings`, returning an `Error: ...` MCP text response with zero write when any field fails validation (`D4`). An `undefined` value passes: the shared write layer defines it as removing the field (`shared/mutationValidation.ts:114-118`), `server/src/tests/mcpInternal.test.ts:1290` pins that path, and tool arguments from a model are JSON, which cannot carry it.
  - **`W2-D5` (`src/ts/parser/partialEdit.ts:534-543, 583-589, 900-902`):** In `findAllOriginalRangesFromText`, return `[]` immediately when normalized `plN.length === 0` or `mdN.length === 0` (covering zero-width-only `U+200B`–`U+200D` selections). Also guard `mapBack` so `endIndex <= startIndex` or non-finite bounds never emit `NaN` ranges, and guard `replaceRange` against invalid bounds (`!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || end > original.length`).
  - **`W2-E5` (`src/ts/parser/partialEdit.ts:608-699`):** Cap Stage-2 anchor pair evaluations with a deterministic budget (e.g., pre-filter candidate `(head, tail)` spans by plausible length ratio relative to `plainText.length` and stop scoring after a fixed pair cap such as `MAX_STAGE2_PAIR_CHECKS = 4000`) so repetitive messages cannot stall the UI thread for hundreds of milliseconds on click.
  - **`W2-D6` (`src/ts/process/command.ts:94-107, 157-238`):** After `await resolveEffectiveCharacterOrAlert(ref)` (`:97`), when `ref !== null`, check `if (!currentChat || !isActiveChat(ref)) return "";` (matching `:76, :94, :100`'s `Promise<false | string | undefined>` consumption contract), and guard `if (!ref || !currentChat) return "";` inside every chat-requiring command case (`/send`, `/sendas`, `/comment`, `/cut`, `/del`, `/setvar`, `/addvar`, `/getvar`, `/test_lorebook`) so both post-`await` chat disappearance/trashing and `ref === null` direct calls consume cleanly without throwing (`D1`/`D7`).
  - **`W3-D5` (`src/ts/process/stableDiff.ts:778-785, 802-805`):** Replace `Object.values(item.outputs).flatMap((output: any) => output.images)[0]` with `Object.values(item.outputs ?? {}).flatMap((output: any) => Array.isArray(output?.images) ? output.images : []).find((img: any) => typeof img?.filename === "string")` and return `alertError` + `false` cleanly if no image output exists.
  - **`W3-D12` (`src/ts/process/stableDiff.ts:189-196, 653-658`):** Wrap the `stability` branch's `auxFetch`/`fetchNative`/`da.arrayBuffer()` calls in `try/catch` (rethrowing aborts via `signal?.throwIfAborted()` if aborted, otherwise `alertError(...)` and `return false`), matching sibling providers (`webui`/`novelai`/`fal`/`comfyui`).
- **Tests & V6:**
  - `src/ts/process/mcp/risuaccess/tests/characters.test.ts`: test non-string `name`/`desc`/`firstMessage`/`backgroundHTML`/`replaceGlobalNote` and non-string-array `alternateGreetings` return `Error:` with zero mutation on both tab and server paths.
  - `src/ts/parser/tests/partialEdit.test.ts`: test `\u200B`/`"  \u200B  "` returns `[]` (no `NaN` range, no prepend), test `replaceRange` bounds guard, and test repetitive-anchor input stays bounded under Stage-2 pair cap.
  - `src/ts/process/command.test.ts`: test chat deletion/trash during `resolveEffectiveCharacterOrAlert` and `ref === null` across `/comment`, `/cut` (3 forms), `/del`, `/send`, `/sendas`, `/setvar`, `/addvar`, `/getvar`, and `/test_lorebook` return cleanly without throwing.
  - `src/ts/process/imageDelivery.test.ts`: test ComfyUI `outputs` with leading non-image node (`"3": { text: ["ok"] }`, `"9": { images: [...] }`) succeeds for both `"comfyui"` and `"comfy"`, and test `stability` network/412 error calls `alertError` and returns `false` without unhandled rejection.
- **Checks:** `pnpm check:changed && pnpm --silent test:agent src/ts/process/mcp/risuaccess/tests/characters.test.ts src/ts/parser/tests/partialEdit.test.ts src/ts/process/command.test.ts src/ts/process/imageDelivery.test.ts`

---

### 8. S8 — `HypaV3Modal` Edit Perf & Bulk Abort, Bookmarks `D4`/`D7` & `PromptCacheInspectorModal` (_medium_)

Wave 2 (disjoint). Covers `W2-E1` (High), `W2-D7` (P2), `W2-D8` (P2), `W2-D9` (P2), `W2-D21` (P3).

- **Files:**
  - `src/lib/Others/HypaV3Modal.svelte`
  - `src/lib/Others/HypaV3Modal/modal-summary-item.svelte`
  - `src/lib/Others/BookmarkList.svelte`
  - `src/lib/Others/PromptCacheInspectorModal.svelte`
- **Design:**
  - **`W2-E1` (`HypaV3Modal.svelte:170-208`, `modal-summary-item.svelte:540-549`, D2):**
    - In `HypaV3Modal.svelte`, track `lastSourceRef` pointing to the stored chat mirror reference read **after** `setChatMeta(ref, { hypaV3Data: copy })` (`lastSourceRef = findChat(ref)?.hypaV3Data`, matching `chatFieldDraft.svelte.ts:100-103`, because `setChatMeta` at `chatStore.svelte.ts:5475` stores `clone(value)` as a new object). In `$effect.pre`, short-circuit immediately when `chatHypaV3Data === lastSourceRef && key === syncedChatKey` without running `$state.snapshot` or `JSON.stringify` (leaving `writeHypaV3Data` at `:214-227` outside the `lastSourceRef` short-circuit so its store writes continue to mirror back into local `hypaV3Data` via `$effect.pre`). Replace `JSON.parse(text)` in the write path with `structuredClone($state.snapshot(hypaV3Data))`.
    - In `modal-summary-item.svelte`, bind the original summary `<textarea>` to local `draftText` synced from `summary.text`. On `input`, if fenced (`readOnly` / `memoryWriteFence(ref)`), reject immediately with the fence notice and restore `summary.text`; otherwise debounce committing via a synchronous parent callback (`onCommitText(capturedRef, summary, text)` -> updates `summary.text`, checks write fence, calls `setChatMeta(capturedRef, { hypaV3Data: structuredClone($state.snapshot(hypaV3Data)) })`, and updates `lastSourceRef` + `syncedHypaV3Text` when `capturedRef` still matches the currently synced chat) after 300 ms. Register each row's flush function with `HypaV3Modal` so pending edits flush synchronously to their captured `ref` on `blur`, `change`, before summary row actions (`reroll`, `delete`, `translate`, bulk operations), on `HypaV3Modal` `onDestroy` (avoiding Svelte 5 post-unmount `$effect` disposal loss), and inside `$effect.pre` **before** `syncedChatKey` switches from Chat A to Chat B (after which `$effect.pre` loads Chat B and sets `lastSourceRef = chatHypaV3Data` for Chat B, preventing loss or misdirected writes).
  - **`W2-D21` (`HypaV3Modal.svelte:170-184, 575-592, 657-670`):** In `$effect.pre` on `key !== syncedChatKey`, abort any in-flight `bulkResummaryRequest` (`bulkResummaryRequest?.abort(); bulkResummaryRequest = null;`) and guard post-`await` result/failure alerts on `chatKey === capturedChatKey` and `!signal.aborted`.
  - **`W2-D7` & `W2-D8` (`src/lib/Others/BookmarkList.svelte:46-54, 125-148`):**
    - Replace `setChatMeta(ref, { bookmarkNames: ... })` in `editName` (`:133`) with `mergeChatMeta(ref, "bookmarkNames", { [chatId]: newName })`, and in `removeBookmark` (`:145-147`) split into `setChatMeta(ref, { bookmarks: chat.bookmarks.filter((id) => id !== chatId) })` + `mergeChatMeta(ref, "bookmarkNames", {}, [chatId])` (using `mergeChatMeta`'s 4th `removals` parameter at `chatStore.svelte.ts:5503-5507`, matching `shared/chats.ts:20-33`) so concurrent bookmark edits from other tabs are never overwritten (`D4`).
    - After `await alertInput` and `await ensureChatWindowLoaded(ref)` in `editName` (`:125-135`), verify `isActiveChat(ref)` and `current.bookmarks?.includes(chatId)` before calling `mergeChatMeta` (`D7`/`D1`). Also guard `removeBookmark` on `isActiveChat(ref)`.
  - **`W2-D9` (`src/lib/Others/PromptCacheInspectorModal.svelte:249-284, 440-452, 778-781`):**
    - In `handleClearSnapshots`, capture `const targetRef = request.chatRef;` before `await alertConfirm`, and verify the component is still mounted and `request.chatRef` still matches `targetRef` before calling `clearChatPromptSnapshots` and reloading.
    - Track a modal-wide `listAbort: AbortController | null` and monotonic `listSeq` inside `loadList()`: abort any prior in-flight `loadList()` (including Refresh and post-clear calls), pass `{ signal }` into the fetch, ignore stale/aborted responses, and abort on `request` change or unmount.
- **Tests & V6:**
  - `src/lib/Others/HypaV3Modal.fence.test.ts`: update `modal.type()` per D2 to flush (`change`/blur), add tests proving rapid 10-keystroke typing batches into a single `setChatMeta` write with zero `$effect.pre` re-serializations, closing the modal or switching chats within 300 ms flushes the draft to Chat A (never lost or written to Chat B), and chat switch aborts in-flight `bulkResummaryRequest` without showing alerts on the new chat (`W2-E1`, `W2-D21`).
  - `src/lib/Others/BookmarkList.test.ts` _(new)_: test `editName` emits `mergeChatMeta` (`merge.bookmarkNames`) and `removeBookmark` emits `mergeChatMeta(ref, "bookmarkNames", {}, [chatId])` (`mergeUnset.bookmarkNames`) preserving sibling tab names, and test `alertInput` + concurrent trash or bookmark removal skips writing (`W2-D7`, `W2-D8`).
  - `src/lib/Others/PromptCacheInspectorModal.test.ts`: test `request` change during `alertConfirm` does not clear Chat B, and slow Refresh finishing after Clear Snapshots does not resurrect deleted snapshots (`W2-D9`).
- **Checks:** `pnpm check:changed && pnpm check:tests && pnpm --silent test:agent src/lib/Others/HypaV3Modal.fence.test.ts src/lib/Others/BookmarkList.test.ts src/lib/Others/PromptCacheInspectorModal.test.ts`

---

### 9. S9 — `GridCatalog` Character Trash Guard & `PlaygroundInlayExplorer` Snapshot Batch Delete (_small-medium_)

Wave 2 (disjoint). Covers `W2-D10` (P2), `W1-D10` (P2).

- **Files:**
  - `src/lib/Others/GridCatalog.svelte`
  - `src/ts/characters.ts`
  - `src/ts/storage/selection.svelte.ts`
  - `src/lib/Playground/PlaygroundInlayExplorer.svelte`
- **Design:**
  - **`W2-D10` (`selection.svelte.ts:163-166`, `characters.ts:1187-1202`, `GridCatalog.svelte:330-343`):**
    - In `canSelectCharacter(chaId)` (`selection.svelte.ts:163-166`), return `false` when `isValidCharacterTrashTime(characterData()[index]?.trashTime)` (importing `isValidCharacterTrashTime` from `shared/characters.ts`, matching `resourceStore.ts`/`resourceSync.svelte.ts`/`isArchivedGroup`), automatically protecting `selectCharacter`, `reconcileSelection`, URL routing, and remote sends.
    - In `changeChar` (`characters.ts:1194`), guard `if (isArchivedGroup(character) || isValidCharacterTrashTime(character?.trashTime)) return;` before `ensureChat(chaId)` so trashed characters never create `"Chat 1"`.
    - In `GridCatalog.svelte:336-341` (Trash tab `selected === 2`), omit `onClick` on `<BarIcon additionalStyle={image} />` (optional prop defaulting to `() => {}` in `BarIcon.svelte:10`) so only Restore / Permanent Delete operate on trashed cards.
  - **`W1-D10` (`src/lib/Playground/PlaygroundInlayExplorer.svelte:33, 44, 70-105, 203`):**
    - Track `deleting` state to disable selection checkboxes and batch-delete button while deletion is in flight.
    - Snapshot `const targets = [...selection];` before iterating `for (const id of targets)`.
    - In both `deleteAsset` and `deleteSelected`, wrap `await removeInlayAsset(id)` in `try/catch` (calling `alertError` on failure), and add `id` to `removedIds` / remove from `allAssets` and `selection` **only after** `removeInlayAsset(id)` resolves successfully (never pre-hiding previews before confirmation).
- **Tests & V6:**
  - `src/lib/Others/GridCatalog.test.ts` & `src/ts/storage/tests/selection.test.ts`: assert `canSelectCharacter` returns `false` for trashed characters, `changeChar` on a trashed character does not select it or call `ensureChat`, and clicking a trashed avatar in `GridCatalog` does not open it (`W2-D10`).
  - `src/lib/Playground/PlaygroundInlayExplorer.test.ts`: assert toggling checkboxes during `deleteSelected` does not delete unconfirmed inlays or leave deleted inlays in `allAssets`, and `removeInlayAsset` rejection surfaces `alertError` without poisoning `removedIds`/previews (`W1-D10`).
- **Checks:** `pnpm check:changed && pnpm --silent test:agent src/lib/Others/GridCatalog.test.ts src/ts/storage/tests/selection.test.ts src/lib/Playground/PlaygroundInlayExplorer.test.ts`

---

### 10. S10 — `DefaultChatScreen` `await` Guards, Chat Toggles `D7` & `{#key}` Isolation & `DevTool` Guards (_medium_)

Wave 2 (disjoint). Covers `W1-D2` (P2), `W1-D3` (P2), `W1-D4` (P2), `W1-D7` (P2), `W1-D36` (P3).

- **Files:**
  - `src/lib/ChatScreens/DefaultChatScreen.svelte`
  - `src/ts/toggles/chatToggles.svelte.ts`
  - `src/ts/toggles/togglePresets.svelte.ts`
  - `src/lib/SideBars/Toggles.svelte`
  - `src/lib/SideBars/OpenChatPanel.svelte`
  - `src/lib/SideBars/DevTool.svelte`
- **Design:**
  - **`W1-D3` (`src/lib/ChatScreens/DefaultChatScreen.svelte:451-477, 2452-2520`):** Capture `capturedOwner = chatOwnerToken(captureRef.chaId)` before `await ensureFullChatLoaded(captureRef)`, check `const loaded = await ensureFullChatLoaded(captureRef); if (!loaded || signal.aborted || chatKey !== capturedChat || chatOwnerToken(captureRef.chaId) !== capturedOwner) return;` **before** setting `windowEnd = null`, `capturingSelection`, or `loadPages = Infinity`, and only alert `language.screenshotSaved` when capture completed without abort or chat switch (`D1`/`U4`).
  - **`W1-D4` (`src/lib/ChatScreens/DefaultChatScreen.svelte:1737-1765, 2010-2021`):** In both `reroll()` and `unReroll()`, capture `owner = chatOwnerToken(ref.chaId)` before `await ensureFullChatLoaded(ref)`, check `const loaded = await ensureFullChatLoaded(ref);` and re-verify `loaded`, `chatOwnerToken(ref.chaId) === owner`, `currentChat` non-null, and `!isScreenBusy(ref)` after the `await` before calling `rerollCarrier(currentChat)` (`D1`/`U4`).
  - **`W1-D2` (`chatToggles.svelte.ts:13-21`, `togglePresets.svelte.ts:12-65`, `Toggles.svelte:76-137`):**
    - Add `if (!isActiveChat(ref)) return ...;` guards to `setChatToggle`, `captureChat`, `saveTogglePresetFromChat`, `overwriteTogglePreset`, `applyTogglePreset`, and `unlinkTogglePreset` (before any `settings.togglePresets` mutation or `setChatMeta`/`mergeChatMeta` call, `D7`).
    - In `Toggles.svelte`, check `isActiveChat(ref)` (and component `mounted`) before and after `alertConfirm`/`alertInput` in `selectPreset`, `savePreset`, `renamePreset`, `removePreset`, and `write`.
  - **`W1-D7` (`OpenChatPanel.svelte:61`, `Toggles.svelte:133-137, 232-258`, `DevTool.svelte:168-197`):**
    - Wrap `<Toggles chatRef={currentRef} />` in `OpenChatPanel.svelte:61` with `{#key `${currentRef.chaId}\u0000${currentRef.chatId}`}` (matching `OpenChatHeader` and `ChatNoteEditor`).
    - Inside `Toggles.svelte`, ALSO isolate the toggle input controls per chat with a frozen snapshot via `{#each chatRef ? [{ chaId: chatRef.chaId, chatId: chatRef.chatId }] : [] as boundRef (`${boundRef.chaId}\u0000${boundRef.chatId}`)}` and pass `boundRef` into `write(boundRef, key, value)` (do **not** pass live prop `chatRef` inside `{#key}`, because Svelte 5's `$props()` getter already returns Chat B during Chat A's teardown `blur`/`change`!), protecting every `<Toggles>` mount site including `CharConfig.svelte:703` (`D1`/`U4`).
    - In `DevTool.svelte:168-197`, capture `const activeRef = currentChatRef();` into keyed row items (`${activeRef.chaId}\u0000${activeRef.chatId}\u0000${key}`) and pass that frozen `ref` into `setScriptVariable(ref, key, value)` with `isActiveChat(ref)` verification instead of calling live `currentChatRef()`.
  - **`W1-D36` (`src/lib/SideBars/DevTool.svelte:97, 278`):** Wrap `JSON.parse` in `showPreviewBody` (`:97`) and Autopilot import (`:278`) in `try/catch` with `alertError` (fallback to raw body string in preview).
- **Tests & V6:**
  - `src/lib/ChatScreens/DefaultChatScreen.screenshot.test.ts`: reproduce `W1-D3` (post-flush chat switch race leaves `other` chat's `loadPages` intact; `undefined` return skips `screenshotSaved`).
  - `src/lib/ChatScreens/DefaultChatScreen.controls.test.ts` (currently 1987 lines — keep compact): reproduce `W1-D4` (`ensureFullChatLoaded` returning `undefined` / unloading chat or starting `beginLocalSend` during load does not throw or run `reroll`/`unReroll`).
  - `src/ts/toggles/chatToggles.test.ts` & `src/lib/SideBars/Toggles.test.ts`: verify all 5 toggle/preset write helpers refuse trashed chats without mutating `settings.togglePresets`, and verify chat switch during toggle edit (`blur`/`change`) never writes Chat A's value into Chat B (`W1-D2`, `W1-D7`).
  - `src/lib/SideBars/DevTool.test.ts`: verify keyed `scriptstate` inputs do not leak across chat switches and malformed Autopilot/preview JSON shows `alertError` cleanly (`W1-D7`, `W1-D36`).
- **Checks:** `pnpm check:changed && pnpm --silent test:agent src/lib/ChatScreens/DefaultChatScreen.screenshot.test.ts src/lib/ChatScreens/DefaultChatScreen.controls.test.ts src/ts/toggles/chatToggles.test.ts src/lib/SideBars/Toggles.test.ts src/lib/SideBars/DevTool.test.ts`

---

### 11. S11 — Lorebook Empty-Key Folder Guards, `Sidebar` Safety/Perf & `TriggerV2List` Fixes (_medium_)

Wave 2 (disjoint). Covers `W1-D1` (P2), `W1-D5` (P2), `W1-D9` (P2), `W1-D15` (P3), `W1-D16` (P3), `W1-D35` (P3), `W1-D38` (P3), `W1-D40` (P3), `W1-E4` (Med).

- **Files:**
  - `src/lib/SideBars/LoreBook/LoreBookList.svelte`
  - `src/lib/SideBars/LoreBook/LoreBookData.svelte`
  - `src/lib/SideBars/Sidebar.svelte`
  - `src/lib/SideBars/Scripts/TriggerV2List.svelte`
- **Design:**
  - **`W1-D1` (`LoreBookList.svelte:795-827, 981, 1017, 1053`, `LoreBookData.svelte:285-288, 400, 425`):** Require a non-empty string folder key (`const folderKey = typeof book.key === "string" && book.key.length > 0 ? book.key : null;`, matching `shared/lore/overrides.ts:76-99` `isNonEmptyString`):
    - In `setFolderActive`, return immediately when `!folderKey`.
    - In `removeEntry`, when `book.mode === "folder"` and `!folderKey`, remove only `book` itself (`item !== book`) rather than matching `item.folder !== book.key`.
    - In `LoreBookData.svelte:285-288`, collect child links only when `folderKey !== null`.
    - In `LoreBookData.svelte:396-431` and `LoreBookList.svelte:970-1053`, only render nested `<LoreBookList showFolder={folderKey} />` when `folderKey !== null` (preventing keyless folders from opening as the root list or recursing into themselves); in `LoreBookList.svelte`, use `isRootList ? !book.folder : (typeof showFolder === "string" && showFolder.length > 0 && showFolder === book.folder)`; and in `LoreBookData.svelte:413-427` (`+` inside a folder), ensure a valid non-empty `folderKey` (or disable adding into a keyless folder / assign a fresh `v4()` key first) so newly created entries never receive `folder: ""`.
  - **`W1-D5` (`Sidebar.svelte:799-805`):** Guard `if (!Number.isInteger(sel) || sel < 0 || sel >= colors.length) return;` after `parseInt(await alertSelect(colors))` so dismissing with `Escape` does not throw `TypeError` (`U3`).
  - **`W1-D35` (`Sidebar.svelte:234-240, 254, 308-316, 369-375`):** Check `!== -1` on every `getFolderIndex(...)` return in `inserter` and `createFolder` before indexing `order[...]`.
  - **`W1-D40` (`Sidebar.svelte:339-347`):** Escape `characterId` with `CSS.escape(characterId)` in `document.querySelector(...)` and clean up the 100 ms `setTimeout` on re-run/unmount.
  - **`W1-E4` (`Sidebar.svelte:163, 175-227`):** Replace `let IconRounded = $state(false)` + lines `:224-226` with `const IconRounded = $derived(settings.ui.roundIcons)` (completely decoupling `roundIcons` from the catalog-rebuilding `$effect`), and avoid rebuilding/deep-comparing unchanged character metadata via `lodash/isEqual` on unrelated character edits.
  - **`W1-D9` (`TriggerV2List.svelte:2224-2346, 2398`):** At the start of `handleKeydown`, check whether `e.target` is an editable form control (`INPUT`, `TEXTAREA`, `SELECT`, or `isContentEditable`); when true, ignore trigger/effect shortcuts (`Ctrl+C`/`Ctrl+V`/`Delete`/`Arrow*`/`Alt+Arrow*`) so Tab-focused editing never duplicates triggers or deletes effects (and let inputs handle `Escape` cleanly without closing the modal unless intended).
  - **`W1-D15` (`TriggerV2List.svelte:3456`):** Include `selectedEffect.type === "v2GetLorebookCount"` alongside `v2GetLorebookCountNew` (or add its `outputVar` editor branch) so deprecated `v2GetLorebookCount` effects remain editable instead of falling through to `language.noConfig`.
  - **`W1-D16` (`TriggerV2List.svelte:1689, 1857, 1882-1889, 2245-2291`):** Guard `Alt+ArrowUp`/`Alt+ArrowDown` swaps against moving `v2Else` or `v2Header`, and require matching `indent` + paired `v2If` in `deleteEffect` when removing `v2Else`.
  - **`W1-D38` (`TriggerV2List.svelte:502-532`):** Track and clear all `setTimeout` handles (plus a generation counter) in the mode-restore `$effect` cleanup function so rapid mode switches or unmounts never overwrite the active selection.
- **Tests & V6:**
  - `src/lib/SideBars/LoreBook/LoreBookList.test.ts` & `src/lib/SideBars/LoreBook/LoreBookData.delete.test.ts`: test deleting/toggling/opening `key: undefined` and `key: ""` folders preserves all root and `folder: ""` items (`W1-D1`).
  - `src/lib/SideBars/Sidebar.test.ts`: test `Escape` on folder color dialog (`W1-D5`), missing folder index during drag (`W1-D35`), special-character `characterId` selector + unmount timer cleanup (`W1-D40`), and `roundIcons` toggle without catalog rebuild (`W1-E4`).
  - `src/lib/SideBars/Scripts/TriggerV2List.test.ts`: test Tab-focused Name input ignores `Ctrl+C`/`Ctrl+V`/`Delete`/`Escape` (`W1-D9`), `v2GetLorebookCount` renders `outputVar` input (`W1-D15`), `Alt+Arrow`/`deleteEffect` guard malformed `v2Else`/`v2Header` (`W1-D16`), and rapid mode switch clears stale restore timers (`W1-D38`).
- **Checks:** `pnpm check:changed && pnpm --silent test:agent src/lib/SideBars/LoreBook/LoreBookList.test.ts src/lib/SideBars/LoreBook/LoreBookData.delete.test.ts src/lib/SideBars/Sidebar.test.ts src/lib/SideBars/Scripts/TriggerV2List.test.ts`

---

### 12. S12 — `CharConfig` Safety/Keyed Lists/VOICEVOX, `SideChatList` Keys/Sortable/Perf, `RegexList` & `tts.ts` (_medium_)

Wave 2 (disjoint). Covers `W1-D6` (P2), `W1-D8` (P2), `W1-D34` (P3), `W1-D39` (P3), `W1-E3` (Med), `W3-D11` (P3).

- **Files:**
  - `src/lib/SideBars/CharConfig.svelte`
  - `src/lib/SideBars/SideChatList.svelte`
  - `src/lib/SideBars/Scripts/RegexList.svelte`
  - `src/ts/process/tts.ts`
- **Design:**
  - **`W1-D6` (`CharConfig.svelte:942-951`):** Guard `(currentCharacter.additionalAssets?.length ?? 0)` (optional chaining on `additionalAssets`) before disabling `inlayViewScreen` so turning off `inlayViewScreen` after `imggen` → `emotion` on a blank/normalized character succeeds and calls `updateInlayScreen` (`D2`).
  - **`W1-D8` (`CharConfig.svelte:1735-1763, 1898-1939`, `SideChatList.svelte:425-453`):** Key editable `{#each}` rows with stable per-row identities:
    - For `chatFolders` in `SideChatList.svelte`, key by `(folder.id)` and mutate the row/folder by `folder.id` (never stale index `i`).
    - For `bias` (`[string, number][]` tuple objects) in `CharConfig.svelte:1735-1763`, key each row by tuple object identity (or a `WeakMap<object, number>` / parallel key array) and commit edits only while the tuple still belongs to `currentCharacter.bias`. For `alternateGreetings` (`string[]` primitives — **not** usable as `WeakMap` keys and allowing duplicate `""` entries), maintain a parallel monotonic `greetingRowKeys: number[]` array synchronized on character switch, add, delete, move up/down, **and** external length changes (e.g., remote sync / MCP updates, appending/trimming keys in `$effect.pre` so `{#each}` never encounters `undefined` keys / `each_key_duplicate`), key `{#each currentCharacter.alternateGreetings as _greeting, i (rowKey)}` by that key, pass row-scoped `popupEditorContext={`${currentCharacter.chaId}\u0000${rowKey}`}` (per `TextAreaInput.svelte:28`), and commit via Svelte 5 function binding `bind:value={() => ..., (val) => { const idx = greetingRowKeys.indexOf(rowKey); if (idx !== -1 && idx < currentCharacter.alternateGreetings.length) currentCharacter.alternateGreetings[idx] = val; }}` so deleting the last row or row 0 never resurrects a deleted greeting on `change` or overwrites the shifted next row.
  - **`W1-D34` (`RegexList.svelte:33-54`, `SideChatList.svelte:276-364`):**
    - In `RegexList.svelte:49-50`, track `destroyed` and re-check `!destroyed && opened === 0 && ele` after `await sleep(1)` before calling `createStb()`.
    - In `SideChatList.svelte:321`, replace arrow-function `this.destroy()` with the stored Sortable instance reference, and bounds-check `folders[folderIdx]` / `chara.chatFolders[folderIdx]` at `:298` and `:341` before reading `.id` or splicing so mid-drag folder changes never insert `undefined`.
  - **`W1-E3` (`SideChatList.svelte:426, 432, 579, 696`):** Precompute `$derived` `folderById` (`Map<string, ChatFolder>`), `chatsByFolder` (`Map<string | null, Chat[]>`), and `chatIndexById` (`Map<string, number>`) once per render, reducing per-render complexity from $O(F^2 \times C + C^2)$ to $O(C + F)$.
  - **`W1-D39` (`CharConfig.svelte:1362`, `src/ts/process/tts.ts:951-963`):** Wrap `new URL(...)` and `fetch(...)` inside `getVOICEVOXVoices()` in `try/catch` (returning `[]` on error, matching `:945-947`) and add `{:catch}` fallback to `{#await getVOICEVOXVoices()}` in `CharConfig.svelte:1362`.
  - **`W3-D11` (`src/ts/process/tts.ts:859-861, 889-891`):** In `gptsovits` and `fishspeech` error branches, decode `response.data` safely by checking `response.data instanceof Uint8Array` (using `new TextDecoder().decode(response.data)` — respecting `byteOffset`/`byteLength` on sliced views) or `typeof response.data === "string"` instead of `Buffer.from(response.data.buffer)`.
- **Tests & V6:**
  - `src/lib/SideBars/CharConfig.emotions.test.ts`: test `inlayViewScreen` toggle `imggen` → `emotion` → off with `additionalAssets === undefined` (`W1-D6`), and test deleting `alternateGreetings` last row (with `change` event) and `bias` row 0 neither resurrects nor overwrites adjacent rows (`W1-D8`).
  - `src/lib/SideBars/CharConfig.voicevox.test.ts`: test invalid URL / failed fetch in `getVOICEVOXVoices` resolves gracefully with zero unhandled rejection (`W1-D39`).
  - `src/lib/SideBars/SideChatList.test.ts`: test deleting folder 0 preserves focus/values of folder 1 (`W1-D8`), mid-drag folder removal does not throw or insert `undefined` (`W1-D34`), and derived folder grouping preserves exact display order (`W1-E3`).
  - `src/lib/SideBars/Scripts/RegexList.test.ts`: test unmount / open-item during `sleep(1)` skips `createStb()` (`W1-D34`).
  - `src/ts/process/ttsPlayback.test.ts`: test `gptsovits` and `fishspeech` string network errors and sliced `Uint8Array` error bodies decode cleanly (`W3-D11`).
- **Checks:** `pnpm check:changed && pnpm --silent test:agent src/lib/SideBars/CharConfig.emotions.test.ts src/lib/SideBars/CharConfig.voicevox.test.ts src/lib/SideBars/SideChatList.test.ts src/lib/SideBars/Scripts/RegexList.test.ts src/ts/process/ttsPlayback.test.ts`

---

### 13. S13 — Structured Memory Panel Post-Confirm Fences, `readStory` 409 Retry & `PagesTab` Lookup (_medium_)

Wave 2 (disjoint). Covers `W1-D11` (P2), `W1-D12` (P2), `W1-D48` (P3), `W1-D49` (P3), `W1-E9` (Med).

- **Files:**
  - `src/lib/Others/StructuredMemory/MemoryEntryList.svelte`
  - `src/lib/Others/StructuredMemory/PagesTab.svelte`
  - `src/lib/Others/StructuredMemory/TimelineTab.svelte`
  - `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte`
  - `src/lib/Others/StructuredMemory/memoryRecordPress.ts`
- **Design:**
  - **`W1-D11` (`MemoryEntryList.svelte:140-143`, `PagesTab.svelte:1558-1589, 3889-3908`):** Capture `const targetPageId = pageId;` before `await alertConfirm(...)` in `MemoryEntryList.remove`, track `mounted` in both `MemoryEntryList` and `PagesTab`, and verify `mounted && copy !== null`, and `copy.data.id === edit.pageId` for an edit that names a page, inside `PagesTab.send` (`:1592`; not in `sendChange`, which has no `edit` and also carries purge, merge and split, whose confirmed request keeps going to the confirmed chat after a chat switch, as `StructuredMemoryPanel.pageTools.test.ts:699` pins; ignoring stale calls cleanly instead of throwing `TypeError` or sending `entryDelete` after unmount/page switch, `D4`).
  - **`W1-D12` (`TimelineTab.svelte:640-669, 726, 752-759, 802`, `PagesTab.svelte:2107-2131, 2412-2429`):**
    - Track `mounted` in `TimelineTab` and re-check `mounted && sameChat(ref) && !readOnly` after `await alertConfirm` in `retract`, `releaseText`, and `removeRetracted` (and verify `!readOnly` in `sendRepair`). A `retract` confirmed after a chat switch is therefore dropped, as `releaseText` and `removeRetracted` already are; `StructuredMemoryPanel.pageTools.test.ts:699` pins the opposite for `retract`, so move that case to one that expects no request.
    - In `PagesTab.releaseSection` (`:2412-2429`), re-check `mounted && !actionsOff && !inTrash && copy?.data.id === capturedPageId` after `await alertConfirm` before calling `sendChange`.
  - **`W1-D48` (`StructuredMemoryPanel.svelte:603-627, 661-690, 728-745`):** Re-check `mounted && identity === chatIdentity && !readOnly && !taskLive` after `await alertConfirm` in `pressChoice` for `pressDecline` and `pressReset`, and only `mounted && identity === chatIdentity` for `pressAbandon` (`readOnly` includes the rebuild it ends, `:331-341`). For the rebuild presses, pass the four-condition check to `pressMemoryRebuild` and `pressMemoryClear` in `memoryRecordPress.ts`, which own the confirmations, as a `beforeSend` argument like `pressMemoryChapters`'s; Resume asks nothing and takes no check. Guard `refresh += 1` on `mounted && identity === chatIdentity`.
  - **`W1-D49` (`TimelineTab.svelte:469-496`):** When `readStory()` receives HTTP 409 `{ outcome: "refused", reason: "changed" }`, reset `storyRevision` and retry once after refreshing coverage (matching `readCoverage` at `:394-398` and `FactsTab.load` at `:257`) instead of sticking in permanent `storyFailure`.
  - **`W1-E9` (`PagesTab.svelte:1482-1507`):** Replace `filtered.some((row) => row.id === id)` inside `pages.slice(position + 1).find(...)` with `const filteredIds = new Set(filtered.map((row) => row.id));` lookup ($O(P)$ instead of $O(P \times F)$).
- **Tests & V6:**
  - `src/lib/Others/StructuredMemory/StructuredMemoryPanel.pages.test.ts`: test unmount / page switch (`copy === null` and `pageA` → `pageB`) during `MemoryEntryList.remove` confirm sends zero edits and throws zero `TypeError`; test `inTrash` / unmount during `PagesTab.releaseSection` confirm sends zero `sectionRelease` (`W1-D11`, `W1-D12`, `W1-E9`).
  - `src/lib/Others/StructuredMemory/TimelineTab.test.ts` (avoid growing 1836-line `StructuredMemoryPanel.timeline.test.ts`): test `readOnly = true` and unmount during `retract` confirm sends zero `retract`; test 409 `changed` in `readStory()` retries and recovers (`W1-D12`, `W1-D49`).
  - `src/lib/Others/StructuredMemory/StructuredMemoryPanel.test.ts`: test chat switch / unmount / `readOnly` flip during `pressChoice`/`pressRun` confirm cancels mutation and does not bump `refresh` on the new chat, and Abandon still works while its rebuild makes the panel read-only (`W1-D48`).
  - `src/lib/Others/StructuredMemory/StructuredMemoryPanel.pageTools.test.ts`: the `retract` case of the chat-switch test expects no request; purge, merge and split stay as they are (`W1-D12`).
- **Checks:** `pnpm check:changed && pnpm --silent test:agent src/lib/Others/StructuredMemory/StructuredMemoryPanel.pages.test.ts src/lib/Others/StructuredMemory/TimelineTab.test.ts src/lib/Others/StructuredMemory/StructuredMemoryPanel.test.ts src/lib/Others/StructuredMemory/StructuredMemoryPanel.pageTools.test.ts src/lib/Others/StructuredMemory/StructuredMemoryPanel.records.test.ts`

---

### 14. S14 — Phase 1 Structure Guide Sync & Full Verification Gate (_small_)

Wave 3 (depends on `S1`–`S13`; runs last over the merged tree).

- **Guide updates (only where contracts/invariants changed; verify every guide stays within `docs/structure/README.md` size limits):**
  - `docs/structure/network-jobs.md` / `docs/structure/llm-credentials.md` / `docs/structure/diagnostics.md`: note expanded `SECRET_HEADERS` (`risu-auth`), `SECRET_QUERY_FIELDS` (`api-key`, `x-api-key`, `x-goog-api-key`, `risu-auth`, `ticket`), console `Map` secret masking (`S1`).
  - `docs/structure/server-generation.md` / `docs/structure/llm-requests.md`: document `sendResource` oversized-snapshot framing, the named 100 MiB job socket `maxPayload` and why it is not lower, OpenAI single-per-exchange streaming `reportUsage`, and Anthropic streaming/batch/Bedrock `providerFailureOptions`/`failByServerError` parity (`S2`).
  - `docs/structure/plugin-sandbox.md`: document nonce'd dynamic `<script>` execution for `userCode`/`guestPrelude` (preventing `</script>` breakout without `'unsafe-eval'`), `risuFetch` `hostCallSignal` propagation, `disposeChatInstance` cancellation, and DOM/IPC callback rejection + delayed-key-timer isolation (`S6`).
  - `docs/structure/chat-store.md` / `docs/structure/draft-recovery.md`: note uncommitted refused-chat discard cleanup and `putComposer` post-commit memory cleanup (`S5`).
  - `docs/structure/characters-modules.md`: note `canSelectCharacter`/`changeChar` trash-time rejection (`S9`).
  - `docs/structure/memory.md` / `docs/structure/structured-memory/panel.md`: note `HypaV3Modal` debounced/flushed summary edits (`S8`), `memoryStore.appendRun` `trashedAt IS NULL` enforcement (`S4`), and post-confirm `mounted`/`pageId`/`readOnly`/`inTrash` guards (`S13`).
- **Verification (V1, V4, V8, T4):**
  - `pnpm format:changed --write && pnpm format:changed`
  - `pnpm check`
  - `pnpm check:docs`
  - `pnpm check:tests`
  - `pnpm test:agent` (full suite — cross-layer edits across `shared/`, `server/`, `src/`)
  - `pnpm build`
  - Run targeted Playwright sandbox check if available (`e2e/pluginSandbox.spec.ts` for `W2-D1` CSP & `</script>` verification — report as unverified if browser run is skipped per V5).
  - Archive Phase 1 per `docs/archived-plan/README.md` once all slices `S1`–`S14` land.

---

## Finding Coverage Index — Phase 1 (72 / 155 Confirmed Items)

| Wave    | Priority (`P2`/`High`) | Companions (`P3`/`Med`) | Total  | Slice Mapping                                                                                                                                                                                                                                                 |
| :------ | :--------------------: | :---------------------: | :----: | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Wave 1  |        12 `P2`         |    10 `P3`, 3 `Med`     |   25   | `W1-D1`(S11), `D2`–`D4`(S10), `D5`(S11), `D6`(S12), `D7`(S10), `D8`(S12), `D9`(S11), `D10`(S9), `D11`–`D12`(S13), `D15`–`D16`(S11), `D34`(S12), `D35`(S11), `D36`(S10), `D38`(S11), `D39`(S12), `D40`(S11), `D48`–`D49`(S13), `E3`(S12), `E4`(S11), `E9`(S13) |
| Wave 2  |   10 `P2`, 1 `High`    |     6 `P3`, 2 `Med`     |   19   | `W2-D1`–`D3`(S6), `D4`–`D6`(S7), `D7`–`D9`(S8), `D10`(S9), `D11`–`D12`(S6), `D13`(S4), `D17`(S1), `D21`(S8), `D29`(S6), `E1`(S8), `E3`(S6), `E5`(S7)                                                                                                          |
| Wave 3  |         5 `P2`         |     7 `P3`, 2 `Med`     |   14   | `W3-D1`(S5), `D2`(S2), `D3`(S5), `D4`(S1), `D5`(S7), `D9`(S5), `D11`(S12), `D12`(S7), `D15`–`D16`(S5), `D17`(S1), `D19`(S2), `E1`(S5), `E3`(S1)                                                                                                               |
| Wave 4  |         9 `P2`         |     3 `P3`, 2 `Med`     |   14   | `W4-D1`–`D3`(S2), `D4`–`D8`(S3), `D9`(S4), `D12`(S3), `D17`(S2), `D27`(S2), `E3`–`E4`(S3)                                                                                                                                                                     |
| **Sum** | **36 `P2`, 1 `High`**  |  **26 `P3`, 9 `Med`**   | **72** | All 83 remaining `P3`/`Med` findings are mapped 1-to-1 in [Phase 2](static-audit-remediation-2026-12-20-phase2.md).                                                                                                                                           |
