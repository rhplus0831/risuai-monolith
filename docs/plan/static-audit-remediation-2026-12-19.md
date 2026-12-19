# Static Audit Remediation Plan (2026-12-19)

Status: completed 2026-12-19 (drafted at `30503e9f5` from [static-audit-2026-12-19.md](../reports/audits/codebase/static-audit-2026-12-19.md) and the owner's 2026-12-19 decisions D1–D6). Landed: S1 (`070549108`), S2 (`afee62d6a`), S3 (`2f7805d07`), S4 (`422ff1029`), S5 (`af0c76c54`), S6 (`3ba9e3105`), S7 (`e30ac5b02`, `316690eca`), S8 (`3e9b68c9b`), S9 (`c811feeee`), S10 (`c4472988f`), S11 (`9b7f50575`), S12 (`1d20a2fc9`), S13 (`0c223691d`).

Sources: [static-audit-2026-12-19.md](../reports/audits/codebase/static-audit-2026-12-19.md) (baseline `a7ccbbc3c`, verified at `30503e9f5`), [STRUCTURE.md](../../STRUCTURE.md), [self-host-server.md](../structure/self-host-server.md), [server-resources.md](../structure/server-resources.md), [server-backups.md](../structure/server-backups.md), [chat-history.md](../structure/chat-history.md), [persistence.md](../structure/persistence.md), [draft-recovery.md](../structure/draft-recovery.md), [chat-store.md](../structure/chat-store.md), [ooc-session.md](../structure/ooc-session.md), [cbs-rendering/display.md](../structure/cbs-rendering/display.md), [plugin-sandbox.md](../structure/plugin-sandbox.md), [diagnostics.md](../structure/diagnostics.md), [mcp.md](../structure/mcp.md), [memory.md](../structure/memory.md), [structured-memory/writer.md](../structure/structured-memory/writer.md), [structured-memory/rebuild.md](../structure/structured-memory/rebuild.md), [structured-memory/read.md](../structure/structured-memory/read.md), [chat-pipeline.md](../structure/chat-pipeline.md), [server-generation.md](../structure/server-generation.md), [tokenizers.md](../structure/tokenizers.md), [llm-requests.md](../structure/llm-requests.md), [media-aux.md](../structure/media-aux.md), [chat-transcript.md](../structure/chat-transcript.md), [chat-screen.md](../structure/chat-screen.md), [translation.md](../structure/translation.md), [characters-modules.md](../structure/characters-modules.md), and [lorebook-editor.md](../structure/lorebook-editor.md).

## Goal

Close all **56 kept findings** from the 2026-12-19 high-risk static audit — **35 defects** (`1 P1`, `8 P2`, `26 P3`) and **21 efficiency findings** (`0 High`, `9 Med`, `12 Low`) — in three conflict-free waves (`S1`–`S13`), landing every `P1` and `P2` defect in Wave 1:

- **Security & proxy boundaries (`SEC`, 11 items):** eliminate the `/proxy`·`/proxy2` SSRF DNS-rebinding TOCTOU and IPv6/IPv4 blocklist gaps (`SEC-D1`), close the DOMPurify `x-risu-` ASCII whitespace bypass (`SEC-D2`), harden proxy header parsing, cross-origin API-key stripping, constant-time login comparison, `hideAllImages` CSS stripping, at-rule case handling, `S4` debug logging, `S3` policy reactivity, proxy request-body memory pressure, and MCP glob matching.
- **Data durability, sync & storage efficiency (`DATA`, 24 items):** prevent permanent `draftJournal` reservation lockouts on aborted orphan transfers (`DATA-D1`), redact omitted private/large keys from settings reports (`DATA-D3`), preserve own `"__proto__"` keys across client/server metadata and snapshots (`DATA-D2`, `DATA-D8`), surface post-commit storage-health repair results (`DATA-D5`), harden upstream export cancellation/prechecks, history worker termination, search error precedence, `recoveryDrafts` refresh state, OOC omitted-meta reads, and eliminate SQLite window/collection/recovery/draft-journal scaling waste.
- **Generation, prompt assembly & memory (`GEN`, 8 items):** enforce mid-task `chat.memoryEnabled = false` across Structured Memory writer, auto-chapter, and rebuild tasks (`GEN-D1`), prune duplicated evidence after lore-shrink retrim (`GEN-D2`), eliminate duplicate depth-lore CBS parsing (`GEN-D3`), duplicate buffered `continue` `editoutput` (`GEN-D4`), and false prefix-change coalescing (`GEN-D5`), and remove redundant retrieval vector/page scans and tokenizer buffer copies.
- **LLM providers, client rendering & translation (`CLI`, 13 items):** route `requestHorde` and local `requestOllama` through `arg.ctx.transport` (`CLI-D1`), fix OpenAI Responses multi-part/multi-delta stream corruption (`CLI-D2`), add `providerFailureOptions`/`noRetry` classification and non-200 body draining to Gemini (`CLI-D4`), fail closed on missing NovelAI `NAII2I` reference images (`CLI-D5`), fix `Chat.svelte`/`ChatBody.svelte`/translator/OpenAI-reasoning/character-export edge bugs, and optimize module cache, cached-translation double-reads, and lorebook drag reordering.

**Explicitly out of scope (refuted in audit):** `SEC-D3` (Safe Boot `css` scope excludes `BackgroundDom`) and `CLI-D3` (`Chat.svelte` copy unmount guard already cancels cross-chat capture).

## Owner Decisions (2026-12-19 — Confirmed 6/6)

1. **D1 (Scope & structure):** Put all 56 kept findings into this single multi-wave plan (`docs/plan/static-audit-remediation-2026-12-19.md`), with all 9 `P1`/`P2` defects landing in Wave 1.
2. **D2 (`GEN-D4`, buffered `continue` `editoutput`):** Run `editoutput` once on the combined completed text in `server/src/prompt/runner.ts` (matching streaming `continue` and `runner.ts:306`) and update `server/src/tests/promptTail.test.ts:299-330`.
3. **D3 (`CLI-D5`, NovelAI `NAII2I` missing reference image):** Fail closed with `alertError(language.errors.noData)` and `return false` when `NAII2I` is enabled and no non-empty uploaded or character avatar image is available, preventing silent malformed requests or unintended txt2img Anlas spend.
4. **D4 (`SEC-E1`, proxy body memory pressure):** Replace `collectBytes` 2x doubling with chunk-list + exact-size single allocation, and stream non-plugin `/proxy`·`/proxy2` POST bodies via `duplex: "half"` with verified outer `Content-Length` only when declared `Content-Length > 1 MiB` (preserving 307/308 redirect compatibility for normal API payloads, `Content-Length` forwarding, and `limitedBody` enforcement).
5. **D5 (`DATA-D5`, `/api/storage/health/repair` post-commit rescan failure):** Change `DataHealthRepairResult` in `shared/dataHealth.ts` to `{ snapshotId, repaired, report: DataHealthReport | null, rescanError?: string }`. When `store.transaction(...)` commits and post-commit `scan()`/`admit()` fails (other than client disconnect), return HTTP `200` with `report: null` and `rescanError`, and surface the saved `snapshotId` plus partial-success warning in `StorageHealth.svelte` (U2 i18n copy in `en.ts`/`ko.ts`).
6. **D6 (`DATA-E3`, `chatHistoryLoss` cleanup & `OVER_CAP_KEY` fsync):** Skip unchanged `OVER_CAP_KEY` `synchronous = FULL` writes in `chatHistoryStore.ts:1988`, narrow `chatHistoryLoss.ts:104` `afterCapture()` to `answer.outcome === "captured"`, and update `docs/structure/chat-history.md:132` to match.

### Standard Contract Defaults Confirmed with Current Source

- **`SEC-D1` CIDR parity:** Match `server/src/lua/egress.ts:42-96` exactly (`2002::/16` checked via embedded IPv4, `::/96` blocked unconditionally, plus all missing IPv4/IPv6 ranges) while keeping `isLocalNetworkHost` / `isLocalNetworkUrl` unchanged.
- **`SEC-D4` `risu-header` status codes:** Catch `URIError` and `SyntaxError` on `risu-url`/`risu-header` decode/JSON parse to return `400`; preserve `buildUpstreamHeaders`'s `TypeError` (`500`) on non-object JSON per `server/src/routes/proxy.ts:112` and `server/src/tests/proxy.test.ts:200-232`.
- **`SEC-D7` `hideAllImages` CSS scope:** Strip unquoted image URL declarations (`url(...)` excluding fragment-only `url(#id)`, plus `image-set(` / `-webkit-image-set(`) in inline styles and `<style>` rules/keyframes while preserving `@font-face { src: url(...) }` and quoted strings; key `scopedCssCache` by `hideAllImages`.
- **`DATA-D3` report redaction:** Add `"NAIImgConfig"`, `"characterFavorites"`, `"globalscript"` to `REPORT_REMOVED_KEYS`, preserving diagnostic UI/prompt keys pinned by `src/ts/storage/tests/snapshots.test.ts:512-521`.
- **`GEN-D1` auto-chapter boundary:** Enforce `memoryEnabled === false` (`memoryOff`) before `storedAlgorithm` in `requireStructured`, and check both inside `makeTaskChapter`'s `guard()` so already-committed windows keep `"done"` while blocking any chapter LLM call or write.
- **`CLI-D1` Horde poll logging & local Ollama transport:** Route Horde submit (`POST`, `logFetch: true`) and polls (`GET`, `logFetch: false`, terminal poll recorded once via `addLog` matching Anthropic Batch) plus local Ollama through `arg.ctx.transport.fetchStream` (sharing `interceptor: "ollama_sdk"`, with `normalizeOllamaStreamResponse` gated by `isCloud`).

## Slices and Waves

| Slice   | Wave | Size         | Items                                                                       | Summary                                                                               |
| :------ | :--: | :----------- | :-------------------------------------------------------------------------- | :------------------------------------------------------------------------------------ |
| **S1**  |  1   | medium-large | `SEC-D1` (P1), `SEC-D4`, `SEC-D5`, `SEC-D6`, `SEC-E1`                       | Plugin proxy DNS-pinned SSRF guard, CIDR parity, redirect headers, proxy/auth hygiene |
| **S2**  |  1   | medium       | `SEC-D2` (P2), `SEC-D7`, `SEC-D8`, `SEC-D9`, `SEC-D10`, `SEC-E2`            | DOMPurify class-prefix fix, `hideAllImages` CSS, `S3`/`S4` parity, non-backtrack glob |
| **S3**  |  1   | medium       | `DATA-D1` (P2), `DATA-D10`, `DATA-E4`, `DATA-E10`, `DATA-E11`, `DATA-E12`   | `draftJournal` commit-safe `reserved`, journal recovery $O(N)$ indexing & IDB trims   |
| **S4**  |  1   | small-medium | `DATA-D3` (P2), `DATA-D2`, `DATA-E5`                                        | Settings report redaction, `__proto__`-safe snapshots, `chatFieldDraft` lifecycle     |
| **S5**  |  1   | medium       | `GEN-D1` (P2), `GEN-E1`, `GEN-E2`, `GEN-E3`                                 | Mid-task `memoryEnabled=false` stop, retrieval Map/score caches, `tokenizers.count`   |
| **S6**  |  1   | medium       | `GEN-D2`, `GEN-D3`, `GEN-D4`, `GEN-D5`                                      | Retrim evidence pruning, single depth-lore parse, single `editoutput`, prefix hash    |
| **S7**  |  1   | medium-large | `CLI-D1` (P2), `CLI-D2` (P2), `CLI-D4` (P2), `CLI-D10`                      | Horde/local-Ollama transport, Responses stream parts, Gemini `noRetry`, `<Thoughts>`  |
| **S8**  |  1   | small-medium | `CLI-D5` (P2), `CLI-D11`, `CLI-E1`, `CLI-E3`                                | Fail-closed `NAII2I`, `exportAllChats` guard, `getModules` LRU, $O(N)$ lorebook drag  |
| **S9**  |  2   | medium-large | `DATA-D8`, `DATA-D9`, `DATA-E1`, `DATA-E2`, `DATA-E6`, `DATA-E7`, `DATA-E8` | `__proto__`-safe chat meta, DESC window/collection queries, search/inlay route fixes  |
| **S10** |  2   | medium       | `DATA-D4`, `DATA-D5`, `DATA-D6`, `DATA-D7`, `DATA-E3`, `DATA-E9`            | Health repair partial result, upstream export abort/recheck, history runner/fsync     |
| **S11** |  2   | small-medium | `DATA-D11`, `DATA-E13`                                                      | OOC `omittedMeta` guard, per-character revision index, bounded parallel `loadChats`   |
| **S12** |  2   | medium       | `CLI-D6`, `CLI-D7`, `CLI-D8`, `CLI-D9`, `CLI-E2`                            | `Chat` transform/genInfo binding, `ChatBody` image/cache handoff, abortable `deeplX`  |
| **S13** |  3   | small        | Guide sync & full verification gate                                         | Update affected `docs/structure/` guides, run full V1 + docs/tests/format/build gates |

Wave 1 slices (`S1`–`S8`) are 100% file-disjoint across product and test files and can run in parallel. Wave 2 slices (`S9`–`S12`) are likewise 100% file-disjoint (with `S12` cleanly after `S2` on `ChatBody` styles/rendering). `S13` runs last across the combined tree.

---

### 1. S1 — Plugin Proxy SSRF Pinning, Blocklist Parity, Redirect Headers & Proxy/Auth Hygiene (_medium-large_)

Wave 1 (disjoint). Covers `SEC-D1` (P1), `SEC-D4` (P3), `SEC-D5` (P3), `SEC-D6` (P3), `SEC-E1` (Med).

- **Files:**
  - `shared/localNetwork.ts`
  - `server/src/http/pluginProxyGuard.ts`
  - `server/src/routes/proxy.ts`
  - `server/src/routes/auth.ts`
- **Design:**
  - **`SEC-D1` (`shared/localNetwork.ts`):** Keep `shared/localNetwork.ts` zero-dependency (`T2`) and leave `isLocalNetworkHost` / `isLocalNetworkUrl` unchanged. Expand `isRestrictedIPv4Octets` to block `192.0.0.0/24`, `192.0.2.0/24`, `192.88.99.0/24`, `198.18.0.0/15`, `198.51.100.0/24`, and `203.0.113.0/24`. Expand `isRestrictedIPv6` for parity with `server/src/lua/egress.ts:42-96`: block `::/96` unconditionally (`hextets[0..5] === 0`), `64:ff9b:1::/48`, `100::/64`, `2001::/23`, `2001:db8::/32`, `3fff::/20`, `5f00::/16`, `2620:4f:8000::/48`, and check `2002::/16` (6to4) via `isRestrictedIPv4Octets` on the embedded IPv4 octets.
  - **`SEC-D1` (`server/src/http/pluginProxyGuard.ts`):** Split internal `resolvePluginProxyTarget(rawUrl, lookup)` returning `{ url: URL; addresses: string[] }` (keeping exported `validatePluginProxyTarget` returning `Promise<URL>`). For each hop in `fetchWithPluginProxyGuard`, build a per-hop `undici` `Agent` with `connect: { lookup }` pinned strictly to the validated `addresses` (fail-closed if lookup `hostname` mismatches the validated bare host, honoring `options?.family` and `options?.all` for Happy Eyeballs while preserving URL hostname for HTTP `Host` and TLS SNI/certificate validation). Pass `{ dispatcher }` into `fetchImpl(currentUrl.href, ...)`, close the `Agent` on error/redirect (`await dispatcher.close().catch(() => {})`), and trigger graceful `void dispatcher.close().catch(() => {})` before returning the final response so active body streams finish cleanly.
  - **`SEC-D5` (`server/src/http/pluginProxyGuard.ts`):** Expand cross-origin redirect header stripping to `["authorization", "proxy-authorization", "cookie", "x-api-key", "xi-api-key", "x-goog-api-key", "api-key", "x-auth-token"]` while keeping same-origin redirects and non-sensitive headers intact.
  - **`SEC-D4` (`server/src/routes/proxy.ts`):** Add a shared decode/parse helper used by both `auxOp` (`:352-360`) and `reverseProxy` (`:554-562`) that catches `URIError` on `decodeURIComponent(risuUrl)` and `URIError`/`SyntaxError` on `JSON.parse(decodeURIComponent(risuHeader))` and returns `400` JSON (`Invalid risu-url header` / `Invalid risu-header`). Keep `buildUpstreamHeaders`'s `TypeError` (`500`) on non-object JSON intact (`proxy.ts:112`, `proxy.test.ts:200-232`).
  - **`SEC-E1` (`server/src/routes/proxy.ts`, D4):** Rewrite `collectBytes` (`:160-187`) to accumulate `Uint8Array[]` chunks while enforcing `cap` (cancelling reader immediately on overflow) and perform a single exact-size concatenation at EOF (no 2x growth buffer). For non-plugin `/proxy`·`/proxy2` POSTs (`:592`), when `c.req.raw.body` is present, no `transfer-encoding` header is set, and declared numeric `content-length > 1_048_576` (1 MiB), stream `body: c.req.raw.body` with `duplex: "half"` and forward the verified `content-length` header; keep `<= 1 MiB` and chunked bodies buffered via `arrayBuffer()` so 307/308 POST redirects and `limitedBody` remain intact.
  - **`SEC-D6` (`server/src/routes/auth.ts`):** In `isStoredPassword` (`:218-220`), hash both trimmed UTF-8 values with `createHash("sha256")...digest()` (fixed 32-byte buffers) and compare via `timingSafeEqual` from `"node:crypto"`.
- **Tests & V6:**
  - `shared/tests/localNetwork.test.ts`: cover all newly blocked IPv4/IPv6 ranges (`2002:7f00:0001::`, `64:ff9b:1::a9fe:a9fe`, `198.18.0.1`, `2001::1`, `100::1`, `3fff::1`, `5f00::1`, `::8.8.8.8`, `2620:4f:8000::1`, etc.) plus public IPv6 allow cases and `isLocalNetworkHost` non-regression.
  - `server/src/tests/proxy.test.ts`: verify `dispatcher` is passed on initial and redirect hops, prove with a local `node:http` server + `undici.fetch` that a 2nd DNS answer cannot rebind the connection and streamed bodies finish after `dispatcher.close()`, test newly blocked IPv6 literals/DNS answers returning `403`, test expanded cross-origin API-key header stripping vs same-origin retention, test malformed percent-encoding/JSON `risu-url`/`risu-header` returning `400` on both `/proxy2` and `risu-aux-op`, and test `collectBytes` chunk assembly/overflow + `> 1 MiB` non-plugin POST streaming with `Content-Length` preserved.
  - `server/src/tests/app.test.ts`: test `/api/login` with mismatched-length, same-length wrong, and whitespace-padded matching digests (keep addition compact to respect the 2500-line file budget).

---

### 2. S2 — HTML/CSS Sanitizer Class Prefix, `hideAllImages`, At-Rule Case, Policy Reactivity, Debug Log & MCP Glob (_medium_)

Wave 1 (disjoint). Covers `SEC-D2` (P2), `SEC-D7` (P3), `SEC-D8` (P3), `SEC-D9` (P3), `SEC-D10` (P3), `SEC-E2` (Low).

- **Files:**
  - `src/ts/parser/parser.svelte.ts`
  - `src/ts/parser/chatStyleSyntax.ts`
  - `src/ts/process/command.ts`
  - `src/lib/Others/AlertComp.svelte`
  - `src/lib/UI/GUI/MultiLangDisplay.svelte`
  - `src/lib/UI/Realm/RealmMain.svelte`
  - `src/ts/process/mcp/filesystemclient.ts`
- **Design:**
  - **`SEC-D2` (`src/ts/parser/parser.svelte.ts:163-179`):** Tokenize `class` attributes with `.split(/[\t\n\f\r ]+/).filter(Boolean)` (WHATWG HTML ASCII whitespace), prefixing every token not starting with `hljs` or `x-risu-` and joining with `" "` so internal `\t`/`\n`/`\f`/`\r` or entities cannot leak unprefixed host classes and consecutive whitespace emits no bare `"x-risu-"`.
  - **`SEC-D7` (`src/ts/parser/chatStyleSyntax.ts`, `src/ts/parser/parser.svelte.ts`):**
    - Add `hasCssImageUrlValue(value: string): boolean` in `chatStyleSyntax.ts` scanning CSS declaration values outside comments and quoted strings (respecting CSS escapes) for unquoted `url(...)` (excluding fragment-only `url(#...)`) and `image-set(` / `-webkit-image-set(`.
    - Update `withoutBackgroundUrls` to drop any inline declaration whose value matches `hasCssImageUrlValue` (not only `background`/`background-image`), preserving quoted strings like `content: 'background:url(icon);'`.
    - In `scopeCss` (`parser.svelte.ts:1740-1848`), read `const hideImages = !!settings.ui.hideAllImages`, key `scopedCssCache` by `${hideImages ? "1" : "0"}:${text}`, and pass `hideImages` into `decodeStyleRule` to filter matching declarations from `rule` and `keyframes` blocks (recursing through grouping rules) while leaving `font-face` rules untouched.
  - **`SEC-D8` (`src/ts/parser/chatStyleSyntax.ts:99-124`):** Make `checkCssStatementStrings` case-insensitive (`/@(?:import|charset|namespace)/i` and `text.slice(i, i + 10).toLowerCase()`).
  - **`SEC-D9` (`src/ts/process/command.ts:232-236`):** Replace `console.log(p)` in `/test_lorebook` with `debugLog(p)` from `../diagnostics/debugLog` (`S4`).
  - **`SEC-D10` (`AlertComp.svelte`, `MultiLangDisplay.svelte`, `RealmMain.svelte`):** Track `cssImportTrust.cssImportPolicyVersion` synchronously before calling `ParseMarkdown` (`AlertComp.svelte:412`, `MultiLangDisplay.svelte:71`) and in a `$derived.by` wrapping `trimMarkdown($hubAdditionalHTML)` (`RealmMain.svelte:147`), matching `Suggestion.svelte:656-660` (`S3`).
  - **`SEC-E2` (`src/ts/process/mcp/filesystemclient.ts:706, 734, 773-781`):** Replace `globToRegex` with a deterministic non-backtracking two-pointer wildcard matcher `createGlobMatcher(pattern, caseSensitive)` (collapsing consecutive `*`, $O(|p| \cdot |n|)$ worst case) and update private `searchInDirectory`'s parameter type to `((name: string) => boolean) | undefined`.
- **Tests & V6:**
  - `src/ts/parser/tests/trimMarkdownStyle.test.ts`: test `\t`/`\n`/`\f`/`\r` & numeric entity class-prefix isolation across `trimMarkdown`/`trimMarkdownSharingStyles`/`ParseMarkdown`, test `hideAllImages` across inline `mask-image`/`border-image`/`list-style-image`/`content: url(...)`/`cursor`/`image-set`/`--var` + `<style>`/`@media`/`@keyframes` + preserved `@font-face`/`url(#id)`/quoted strings + cache toggle, and test uppercase `@IMPORT`/`@CharSet`/`@NAMESPACE` in `checkCssStatementStrings`.
  - `src/lib/ChatScreens/ChatBody.styles.svelte.test.ts`: verify toggling `hideAllImages` updates `<style>` image URLs on `ChatBody`.
  - `src/ts/process/command.test.ts`: verify `/test_lorebook` does not call `console.log` when `debugLog` is disabled and logs when enabled.
  - `src/lib/Others/AlertComp.test.ts`, `src/lib/UI/GUI/guiRendering.test.ts`, `src/lib/UI/Realm/RealmMain.test.ts`: verify `@import` strips initially, appears after `allowCssImportHost`, and strips again after `removeCssImportHost`.
  - `src/ts/process/mcp/tests/filesystemclient.test.ts`: test `*`/`?`/case/metacharacters plus pathological `****...*x` and `*a*a*...*b` patterns on long non-matching filenames.

---

### 3. S3 — Draft Journal Commit Safety, Recovery Performance & `recoveryDrafts` Refresh State (_medium_)

Wave 1 (disjoint). Covers `DATA-D1` (P2), `DATA-D10` (P3), `DATA-E4` (Med), `DATA-E10` (Low), `DATA-E11` (Low), `DATA-E12` (Low).

- **Files:**
  - `src/ts/storage/draftJournal.ts`
  - `src/ts/storage/journalRecovery.ts`
  - `src/ts/storage/recoveryDrafts.svelte.ts`
- **Design:**
  - **`DATA-D1` (`src/ts/storage/draftJournal.ts:1581-1586`):** Collect `adoptedTargets: string[]` inside `withDatabase("readwrite", ...)` in `transfer()`, return `{ taken, adoptedTargets }`, and call `reserved.add(target)` only **after** `await withDatabase(...)` commits so an aborted/quota/timed-out orphan transfer never leaves a phantom entry in `reserved`.
  - **`DATA-E12` (`src/ts/storage/draftJournal.ts:1203-1385, 1937-1939`):**
    1. Pass `{ measure: false }` into `draftOf` at `:1203` (measuring once at `:1302` after `createdAt` resolution).
    2. Compute `totalSize(store)` lazily only when a batch contains draft/mutation writes needing budget admission (skipping it on removal-only batches).
    3. Avoid repeated futile `evict()` cursor scans within one transaction (track exhausted eviction threshold or fetch eviction candidates lazily once per transaction).
    4. In `listComposerValues()` (`:1937-1939`), `structuredClone` only in-memory `handoffs`/`memoryDrafts` entries when pushing, avoiding redundant cloning of freshly deserialized IDB rows.
  - **`DATA-D10` (`src/ts/storage/recoveryDrafts.svelte.ts:151-164`):** Track `let activeRefreshes = 0;` (`activeRefreshes += 1; refreshing = true;` on entry; `activeRefreshes -= 1; refreshing = activeRefreshes > 0;` in `finally`) so overlapping `refresh()` calls keep `refreshing === true` until the last settles while interleaved `replace()`/`remove()` never wedge it `true`.
  - **`DATA-E4` (`src/ts/storage/journalRecovery.ts:894-916`):** Build a `Map<string, DeepReadonly<Message>>` once before the `applyChatOps()` loop and maintain it incrementally across `append`, `remove`, and message updates instead of rebuilding `new Set(...)` and linearly calling `.find(...)` per op.
  - **`DATA-E10` (`src/ts/storage/journalRecovery.ts:355-495`):** In `decideChatOpsRecovery()`, clone `observed` once, build `scratch` via shallow copy + copy-on-write on mutated fields/messages, and maintain `Map<string, number>` (message ID → index) maps for `observed` and `scratch`.
  - **`DATA-E11` (`src/ts/storage/journalRecovery.ts:1108-1134, 1588-1603`):** Add optional `{ existingDrafts?: DraftEntry[]; refresh?: boolean }` to `keepRecoveryMemory()`; inside `recover()`, lazily load `existingDrafts` once on first need, deduplicate and append newly filed drafts in memory, and pass `refresh: false` so boot recovery skips per-item double IDB scans before its existing final `listDrafts()`/`replace()`.
- **Tests & V6:**
  - `src/ts/storage/tests/draftJournal.durability.test.ts` & `draftJournal.test.ts`: abort `put` during `adoptOrphans()` and assert subsequent `writeEntries()` returns `"written"` (reproducing `DATA-D1`); cover removal-only batch, budget eviction, and `listComposerValues` isolation.
  - `src/ts/process/composerDrafts.test.ts`: verify in-memory handoff/memory draft isolation.
  - `src/lib/Others/RecoveryDrafts.test.ts`: overlapping `refresh()` calls + interleaved `remove()`/`replace()`.
  - `src/ts/storage/tests/journalRecovery.test.ts` & `src/ts/bootstrap.journalRecovery.chats.test.ts`: multi-op `applyChatOps` (appends, duplicate IDs, removals, patches), `decideChatOpsRecovery` input immutability & parity, and multi-`hypaV3Data` `keepRecoveryMemory` deduplication with bounded `listDrafts()` calls.

---

### 4. S4 — Settings Report Redaction, `__proto__`-Safe Snapshots & `chatFieldDraft` Lifecycle (_small-medium_)

Wave 1 (disjoint). Covers `DATA-D3` (P2), `DATA-D2` (P3), `DATA-E5` (Med).

- **Files:**
  - `src/ts/storage/snapshots.svelte.ts`
  - `src/ts/storage/chatFieldDraft.svelte.ts`
- **Design:**
  - **`DATA-D3` (`src/ts/storage/snapshots.svelte.ts:156-204`):** Add `"NAIImgConfig"`, `"characterFavorites"`, and `"globalscript"` to `REPORT_REMOVED_KEYS`.
  - **`DATA-D2` (`src/ts/storage/snapshots.svelte.ts:114, 140, 149`):** Replace `$state.snapshot(...)` with `plainClone(...)` (`shared/presets.ts:100`) so own `"__proto__"` keys inside `characters`, `modules`, `plugins`, `personas`, `enabledModules`, and settings roots survive as own data properties instead of being dropped or mutating object prototypes.
  - **`DATA-D2` & `DATA-E5` (`src/ts/storage/chatFieldDraft.svelte.ts:55-84`):**
    1. Replace `JSON.stringify($state.snapshot(...))` with direct `__proto__`-safe serialization (`JSON.stringify(...)` verified against Svelte 5 `$state` proxies in happy-dom Vitest; if Svelte proxies omit own `"__proto__"` during `JSON.stringify`, add a tiny recursive plain-data clone helper using `Object.defineProperty` / `Object.entries` without `$state.snapshot`).
    2. Reference-count component mounts in `useDraft()`: attempt `onDestroy(release)` in `try/catch`; inside a component, increment `mounts`, start `$effect.root` on `0 → 1`, and tear it down on `1 → 0` (when `!pinned`); outside a component (unit tests), mark `pinned = true`.
    3. Track `lastSource` (reference to the last synced `chatStore` array) so `$effect.pre` short-circuits when `source === lastSource && key === draft.key` without re-stringifying on every keystroke or unrelated chat tick, updating `lastSource` right after `write(ref, parsed)` in `$effect`.
- **Tests & V6:**
  - `src/ts/storage/tests/snapshots.test.ts`: add the 3 keys to `LATER_REMOVED_KEYS`, verify base64/vibe `NAIImgConfig`, `characterFavorites`, and `globalscript` are stripped from `buildSettingsReport()` (while present in `rootSnapshot()`), and verify own `"__proto__"` keys in `characters.extentions`, `plugins.realArg`, and `globalLore.extentions` survive `buildDatabaseSubset` without prototype pollution.
  - `src/ts/storage/tests/localLoreDraft.fence.test.ts` & `loreOverridesDraft.fence.test.ts`: verify own `"__proto__"` keys survive unrelated edits, verify component mount/unmount tears down `$effect.root`, and verify external chat-store writes still resync the draft.

---

### 5. S5 — Structured Memory Off-Switch Enforcement, Retrieval Indexing & Tokenizer Count (_medium_)

Wave 1 (disjoint). Covers `GEN-D1` (P2), `GEN-E1` (Med), `GEN-E2` (Med), `GEN-E3` (Low).

- **Files:**
  - `server/src/prompt/memory/memoryTasks.ts`
  - `server/src/prompt/memory/structured/retrieve.ts`
  - `server/src/prompt/tokens.ts`
- **Design:**
  - **`GEN-D1` (`server/src/prompt/memory/memoryTasks.ts:899-904, 1206-1210`):**
    - In `requireStructured`, read `const current = store.chatMeta(input.chatRef.chaId, input.chatRef.chatId)?.data;` once; check `if (current?.memoryEnabled === false)` first and end the task `{ state: "skipped", reason: "memoryOff" }` (before `storedAlgorithm(input, current) !== STRUCTURED_MEMORY_ALGORITHM` → `"notStructuredMemory"`, matching `hypaV3Work`). This automatically guards `commitOf`, `structuredWork`, `rebuildOpen`, `commitOfRebuild`, `commitRebuildFlush`, and `swapRebuild`.
    - In `makeTaskChapter`'s `guard()` (`:1206-1210`), read `current` and throw if `current?.memoryEnabled === false || storedAlgorithm(input, current) !== STRUCTURED_MEMORY_ALGORITHM` so chapter planning/LLM/write is blocked while preserving `"done"` for already-committed windows (consistent with `!inputCurrent`). Leave `commitWindow` (`writer.ts`) and in-job `flushJob.ts` untouched per `memory.md` D17.
  - **`GEN-E1` (`server/src/prompt/memory/structured/retrieve.ts:385-491, 1739`):** Inside `sendEmbeddings`, lazily build and cache `vectorsByContent: Map<string, VectorArray>` (invalidating/updating whenever `processor.vectors` grows via `records()` or `best(..., true)`) and maintain `scoreCache = new Map<string, number>()` for scored hits across the send (do not cache misses so a later `embed = true` call can score newly embedded texts). Eliminates 4–5× `Map` rebuilds and duplicate cosine scoring on `factBest` (`:1739`).
  - **`GEN-E2` (`server/src/prompt/memory/structured/retrieve.ts:281-297, 797-808, 994-1009, 1639`):** Precompute `pagesById: ReadonlyMap<string, MemoryPage>` and `visibleNameKeys: readonly { id: string; keys: readonly string[] }[]` (deduplicated lowercase `flattened(name)` over `[title, ...aliases]`) once on `PageReading` in `prepareRetrieval`; replace `reading.pages.find(...)` in `pageKnowledge` with `reading.pagesById.get(...)` and short-circuit `relationshipBody` immediately on an on-cast non-self match.
  - **`GEN-E3` (`server/src/prompt/tokens.ts:248, 463`):** Switch Google non-200 fallback (`:248`) and `countLocal` (`:463`) from `(await tokenizers.encode(...)).length` to `await tokenizers.count(...)`, avoiding copying unused `Uint32Array` buffers from the tokenizer worker. Keep `:448-450` (standalone counter without `countCache`) untouched per `tokenizers.md:94`.
- **Tests & V6:**
  - `server/src/tests/memoryTasks.recording.test.ts`: mid-task `memoryEnabled: false` ends `"skipped"` with `reason: "memoryOff"` without committing remaining windows; flipping `memoryEnabled` or mode before `makeTaskChapter` blocks chapter LLM/write while keeping committed windows `"done"`. Also update the spy at `:358-364` from `t.tokenizers.encode` to `t.tokenizers.count` (`GEN-E3`).
  - `server/src/tests/memoryTasks.rebuild.test.ts`: mid-rebuild `memoryEnabled: false` during window / before flush / before `swapRebuild` ends `"skipped"` (`reason: "memoryOff"`), preserves live records, and records `memoryOff` on the stopped run.
  - `server/src/tests/memoryTasksHarness.ts` & `server/src/tests/memoryTaskHost.test.ts`: add `count` to `stubTokens` (`satisfies Pick<Tokenizers, "encode" | "count">`).
  - `server/src/tests/tokens.test.ts`: add `count` to `stubTokenizers`, update `:874` to mock `tokenizers.count`, and assert `countLocal` and Google 429 fallback call `tokenizers.count` without calling `tokenizers.encode`.
  - `server/src/prompt/memory/structured/retrieve.test.ts`, `facts.test.ts`, `retrieve.relationships.test.ts`: verify identical scores across all retrieval lanes, verify `best(..., true)` scores previously uncached text after `best(..., false)`, and verify scene-page fact lookup & multi-line legacy relationship filtering.

---

### 6. S6 — Prompt Assembly Retrim Pruning, Single-Parse Depth Lore, Prefix Hash & Buffered Continue `editoutput` (_medium_)

Wave 1 (disjoint). Covers `GEN-D2` (P3), `GEN-D3` (P3), `GEN-D4` (P3), `GEN-D5` (P3).

- **Files:**
  - `server/src/prompt/memory/structured/card.ts`
  - `server/src/prompt/memory/structured/step.ts`
  - `server/src/prompt/assemble.ts`
  - `server/src/prompt/runner.ts`
- **Design:**
  - **`GEN-D2` (`card.ts`, `step.ts:805-852`):**
    - Add pure helper `pruneCardEvidence(card, dropIds, { useDynamicSlot })` in `card.ts` operating strictly on `volatile` (never mutating already-emitted `stable` / `longTerm` or `midTerm`): filter matching `evidence` entries from `card.items` (keeping parallel `card.itemFragments` aligned) and `card.excluded`, subtract their `.tokens` from the `evidence` spend entry (clamped `>= 0`), remove matching `[m:evidence:<id>]` lines from `card.volatile`, drop empty `"Original messages:"` header, and clear `RULE_HEADER` when no stable/midTerm items remain and `volatile` has no remaining body.
    - In `retrimHistory` (`step.ts:805-852`), collect `survivingIds` from `trimmed.history` (mapping greetings to `MEMORY_GREETING_EVIDENCE_ID`); if `state.card` has matching evidence items/exclusions, derive `prunedCard` without mutating `state.card`, rebuild `prunedPlaced = cardEntries(prunedCard, useDynamicSlot)`, and adjust `trimmed.currentTokens` and `prunedCard.tokens` downward by the volatile token delta (without running a second restore pass, preserving `step.ts:348`).
  - **`GEN-D3` (`server/src/prompt/assemble.ts:2314-2323, 3031-3039`):** Populate `renderedDepthPrompts` once during the initial token-counting loop (`:2314-2323`) and delete the duplicate `depthPrompts.map(...)` re-parse block at `:3031-3039`.
  - **`GEN-D4` (`server/src/prompt/runner.ts:2486-2505`, D2):** Replace the redundant `mess.trim()` `editoutput` call + immediate overwrite with a single `scripts.process(owner, rawText, "editoutput", arg.continueSend ? indexOfMessage(lastMessage?.chatId) : outputIndex, {}, { messageId: outputMessageId! })` call followed by `setup.check()`.
  - **`GEN-D5` (`server/src/prompt/assemble.ts:2589-2596, 2796-2802`):** Gate `:2594`'s `canMergeLaterStaticSystem(last)` fallback with `section === "static" && canMergeLaterStaticSystem(last)` (because `"memory"` never merges into a preceding `"static"` card) and simplify `memoryPreHash` (`:2796-2802`) to `lorePrefixHash(prefixEntriesForHash(formated, false))`.
- **Tests & V6:**
  - `server/src/prompt/memory/structured/card.test.ts`: unit tests for `pruneCardEvidence` (partial prune, last-line header cleanup, empty volatile `RULE_HEADER` cleanup, `itemFragments` alignment, greeting evidence ID).
  - `server/src/tests/assemble.placementCoordination.test.ts`: end-to-end `memory`-before-`lorebook` `snapshot` shrink restoring `u1` raw while pruning `u1` from `volatile` and `report.memory.items` without changing emitted `longTerm`; add trailing-whitespace-before-`memoryCard` 0-memory → 1-memory test asserting identical `precedingPrefixHash` and zero false `preceding_prefix_changed` / `prefixChanged`.
  - `server/src/tests/assemble.test.ts`: verify `@@depth 1` and `@@reverse_depth 1` lorebook entries run stateful CBS (`{{addvar::...}}`) exactly once and match counted tokens.
  - `server/src/tests/promptTail.test.ts:27, 299-330`: update buffered `continue` test to expect one `editoutput` callback on `"Again. More text."` and verify stateful side effects execute once.

---

### 7. S7 — LLM Provider Transport, OpenAI Responses Stream Parts, Gemini `noRetry` & Buffered Reasoning Guard (_medium-large_)

Wave 1 (disjoint). Covers `CLI-D1` (P2), `CLI-D2` (P2), `CLI-D4` (P2), `CLI-D10` (P3).

- **Files:**
  - `server/src/llm/request.ts`
  - `server/src/llm/openAI/responses.ts`
  - `server/src/llm/openAI/requests.ts`
  - `server/src/llm/google.ts`
- **Design:**
  - **`CLI-D1` (`server/src/llm/request.ts:220-238, 1663-1674, 1926-2025`):**
    - Generalize `ollamaCloudFetch` into `ollamaTransportFetch(transport, { normalize })` using `transport.fetchStream(..., { interceptor: "ollama_sdk" })` and wire both cloud (`normalize: true`) and local (`normalize: false`) Ollama through it (removing the direct `providerFetch` bypass; `transport.fetchStream` already uses `providerFetch`, combines abort signals, and runs `watchFirstByte`).
    - Route `requestHorde` submit `POST` through `arg.ctx.transport.fetchStream(hordeUrls.submitUrl, { body: JSON.stringify(finalBody), method: "POST", headers, signal, firstByte: false })` and poll `GET` through `arg.ctx.transport.fetchStream(statusUrl, { method: "GET", signal, firstByte: false, logFetch: false })`, recording the terminal poll (`done`, `!is_possible`, or unreadable body) once via `arg.ctx.transport.addLog(...)` (matching `anthropic.ts:758-800`).
  - **`CLI-D2` (`server/src/llm/openAI/responses.ts:773-850`):** Replace flat `text`/`reasoning` + `appendReasoning` in `getResponsesTranStream` with ordered per-part buffers (`{ key?: string; text: string; done: boolean }[]`) for output text and for reasoning. Key indexed events by `${item_id ?? output_index ?? ""}:${content_index ?? 0}` (output) and `${kind}:${item_id ?? output_index ?? ""}:${summary_index ?? content_index ?? 0}` (reasoning); for unindexed events, append `.delta` verbatim to the latest open part and finalize it on `.done` (or push a new closed part when none is open). Never insert `"\n\n"` between deltas within a part and never drop deltas via `endsWith`. Join non-empty text parts with `"\n"` and reasoning parts with `"\n\n"` (matching `extractResponsesText:505-507`), keeping `response.completed` fallback intact when `response.output` is omitted.
  - **`CLI-D4` (`server/src/llm/google.ts:676-718, 837-851, 1064-1087`):** Import `providerFailureOptions` from `./shared.ts`. Attach `...providerFailureOptions(text, f.status)` on primary stream non-200 (`:676-685`) and `...providerFailureOptions(data, res.status)` on primary buffered `!res.ok` (`:708-718`). Stop buffered tool follow-up retry on `resRec.type != "fail" || resRec.noRetry` (`:842`). In `wrapToolStream` (`:1076-1087`), drain non-200 bodies (`const errorBody = await resRec.text().catch(() => "")`) and break immediately when `arg.abortSignal?.aborted || providerFailureOptions(errorBody, resRec.status).noRetry`.
  - **`CLI-D10` (`server/src/llm/openAI/requests.ts:847`):** Add `&& !result.startsWith("<Thoughts>")` to the `dat?.choices?.[0]?.message?.reasoning` branch so responses containing both `reasoning_content`/`<think>` and `message.reasoning` do not double-wrap `<Thoughts>`.
- **Tests & V6:**
  - `server/src/tests/llmLegacyFormats.test.ts`, `requestCapture.test.ts:1554-1586`, `providerFetch.test.ts:116-117`: update Horde/local-Ollama mocks to go through transport, assert Horde submit + terminal poll capture with redacted `apikey` and `MAX_STANDALONE_GENERATION_POSTS` budget enforcement, and pass `onFirstByte` in `ollamaContext`.
  - `server/src/tests/llmResponsesApi.test.ts`: test indexed and unindexed multi-part `output_text.delta`/`.done`, multi-delta + multi-part reasoning (including repeated identical token deltas), interleaved `item_id`s, and missing `response.completed`.
  - `server/src/tests/llmGoogleTools.test.ts`: verify primary stream/buffered HTTP 400/403 return `noRetry: true`, buffered & streaming tool follow-ups stop with 0 retries on 400/403 while draining non-200 bodies, and 429/500/`RESOURCE_EXHAUSTED` still retry with backoff.
  - `server/src/tests/llmOpenAiAdapters.test.ts`: verify buffered responses with `reasoning_content` + `message.reasoning`, `<think>` + `message.reasoning`, and `message.reasoning` alone produce a single `<Thoughts>` block.

---

### 8. S8 — NovelAI `NAII2I` Fail-Closed Guard, Character Export Guard, Module LRU Cache & Lorebook Folder Drag (_small-medium_)

Wave 1 (disjoint). Covers `CLI-D5` (P2), `CLI-D11` (P3), `CLI-E1` (Med), `CLI-E3` (Low).

- **Files:**
  - `src/ts/process/stableDiff.ts`
  - `src/ts/characters.ts`
  - `src/ts/process/modules.ts`
  - `src/lib/SideBars/LoreBook/LoreBookList.svelte`
- **Design:**
  - **`CLI-D5` (`src/ts/process/stableDiff.ts:215-227, 520-562`, D3):** Require `bytes && bytes.length > 0` in `uploadedReference`. In the `NAII2I` `!image` branch, read `currentChar.image` only when non-empty inside `try/catch` (rethrowing aborts via `signal?.throwIfAborted()`, alerting on read errors) and require `img && img.length > 0`. If `!base64img` when `NAII2I` is `true`, call `alertError(language.errors.noData)` and `return false` (never falling through with `reqlist = {}`).
  - **`CLI-D11` (`src/ts/characters.ts:825-831`):** Insert `if (!char) { return; }` right after `const char = selectedCharacter();` in `exportAllChats()`, matching `exportChat` and `importChat`.
  - **`CLI-E1` (`src/ts/process/modules.ts:754-801`):** Replace the single-slot `getModules` cache with a bounded LRU `Map<string, RisuModule[]>` (`MAX_MODULE_CACHE_ENTRIES = 64`), cleared on `lastModuleRevision !== revision`, refreshing LRU order on hit and preserving `untrack(() => getModuleByIds(ids, personaIds))` dependency tracking and external `embeddedModule` append. Use a `Set<string>` in `deduplicateModuleById`.
  - **`CLI-E3` (`src/lib/SideBars/LoreBook/LoreBookList.svelte:513-538`):** Replace the $O(N \times F)$ nested scan in drag `onEnd` with an $O(N)$ bucketed cycle-safe DFS (`childrenByFolder` map + `processedItems` mark before recursing), preserving top-level order, orphan order, and nested subfolder children.
- **Tests & V6:**
  - `src/ts/process/imageDelivery.test.ts`: test `NAII2I: true` with empty `currentChar.image`, `readAsset` returning `null` / 0-byte buffer / throwing, and empty uploaded reference across both `auxFetch` and `globalFetch` paths, asserting `alertError` and zero network calls.
  - `src/ts/charactersCapture.test.ts`: call `exportAllChats()` with `selectCharacter(null)` and assert clean return with zero errors/fetches.
  - `src/ts/storage/tests/moduleCache.test.ts`: test alternating `getModules(refA)`/`getModules(refB)` cache hits without recomputation, revision invalidation, and LRU cap eviction.
  - `src/lib/SideBars/LoreBook/LoreBookList.test.ts`: test top-level reorder with folders, nested subfolder preservation, and cyclic folder keys.

---

### 9. S9 — Server Chat Metadata Safety, Window Query Optimization, Collection Batching & Search/Inlay Routes (_medium-large_)

Wave 2 (disjoint). Covers `DATA-D8` (P3), `DATA-D9` (P3), `DATA-E1` (Med), `DATA-E2` (Med), `DATA-E6` (Low), `DATA-E7` (Low), `DATA-E8` (Low).

- **Files:**
  - `shared/chats.ts`
  - `shared/chatValidation.ts`
  - `server/src/data/chats.ts`
  - `server/src/data/chatStore.ts`
  - `server/src/data/resourceStore.ts`
  - `server/src/routes/messageSearch.ts`
  - `server/src/routes/resources.ts`
- **Design:**
  - **`DATA-D8` (`shared/chats.ts`, `shared/chatValidation.ts`, `server/src/data/chats.ts`):** Add `"__proto__"` to `CHAT_META_FORBIDDEN_KEYS` in `shared/chats.ts`; assign copied metadata properties via `Object.defineProperty(meta, key, { value, enumerable: true, writable: true, configurable: true })` in `server/src/data/chats.ts:50-54`; read metadata fields via `Object.hasOwn` in `shared/chatValidation.ts:14-31`.
  - **`DATA-E1` (`server/src/data/chatStore.ts:2202-2281`):** Add prepared statements `windowSizesDesc` (`ORDER BY position DESC LIMIT ? OFFSET ?`) and `windowSizesTailFrom` (`AND position >= ? ORDER BY position DESC LIMIT ?`). Resolve `tailFromMessageId` via `windowPosition.get(...)` directly (removing `COUNT(*)`), query `windowSizesTailFrom` (or `windowSizesDesc` `OFFSET 0` if missing), reverse, and compute `start = totalMessages - sizes.length`. For other windows closer to the tail (`start > totalMessages - (start + count)`), use `windowSizesDesc` + reverse instead of forward `OFFSET`.
  - **`DATA-E2` (`server/src/data/chatStore.ts:2287-2316`):** When `!skipAllMeta && omitted.length > 0`, select `${metaExpression} AS meta` once in `planWindow`, compute `Buffer.byteLength(strippedMeta, "utf8")`, retain `strippedMeta` for `read()` (clearing it on read), and query only `trashedAt, ${WINDOW_META_COUNTS}` inside `read()`.
  - **`DATA-E6` (`server/src/data/resourceStore.ts:2159-2162, 3637-3639`):** Cache `chatTables.readChatSummary` results per named entry during budget sizing in `readRefsWithinBudget` (mirroring `windowPlans`) and populate `read.chatSummaries` from the cache instead of re-reading in `readNamed`.
  - **`DATA-E7` (`server/src/data/chatStore.ts:4778-4793`, `server/src/data/resourceStore.ts:2170-2178`):** Add a batched `selectCharacterChatMessages` query (`JOIN chats c ON c.seq = m.chatSeq WHERE c.characterId = ? ORDER BY m.chatSeq, m.position`) grouped by `chatSeq` for `readCollection`, and batch-read structured-memory events + revisions for a character's projected chats in `resourceStore.ts` to eliminate N+1 collection queries.
  - **`DATA-D9` (`server/src/routes/messageSearch.ts:251-260`):** Handle `MaintenanceError` and `ResourceStoreClosedError` via `storeErrorResponse(c, error)` **before** `if (signal.aborted)` so concurrent maintenance/shutdown + client abort still returns `503` with `Retry-After`.
  - **`DATA-E8` (`server/src/routes/resources.ts:505-510`):** In batch inlay lease claiming, read `operations[index].data` directly for non-delete, non-patch `inlays` operations instead of re-reading from SQLite (`store.get` only for `patch` ops).
- **Tests & V6:**
  - `server/src/tests/chatStore.meta.test.ts` & `chatStore.test.ts`: reject `"__proto__"` in `meta` ops with `400`, strip own `"__proto__"` on create/replace while persisting own default fields; verify collection read ordering, empty chats, and `planWindow` byte/budget parity.
  - `server/src/tests/chatStore.messages.test.ts`: verify identical `startIndex`/`hasOlder`/`hasNewer`/rows across tail, `tailFromMessageId` (found/missing/over `maxRows`), `fromMessageId`, `messageId`, and `beforeIndex`.
  - `server/src/tests/resourceStore.test.ts`: verify `readRefsWithinBudget` summary caching and batched memory projection overlay.
  - `server/src/tests/messageSearch.test.ts`: assert concurrent `MaintenanceError`/`ResourceStoreClosedError` + aborted signal returns `503` with `Retry-After`.
  - `server/src/tests/resources.test.ts`: assert both whole-write and patch `inlays` batch writes claim inlay + asset leases.

---

### 10. S10 — Storage Health Repair Contract, Upstream Backup Export & Chat History Durability/Efficiency (_medium_)

Wave 2 (disjoint). Covers `DATA-D4` (P3), `DATA-D5` (P3), `DATA-D6` (P3), `DATA-D7` (P3), `DATA-E3` (Med), `DATA-E9` (Low).

- **Files:**
  - `shared/dataHealth.ts`
  - `server/src/data/dataHealth.ts`
  - `server/src/data/dataHealthWorker.ts`
  - `server/src/routes/dataHealth.ts`
  - `src/ts/storage/dataHealthClient.ts`
  - `src/lib/Setting/Pages/Storage/StorageHealth.svelte`
  - `src/lang/en.ts`, `src/lang/ko.ts`
  - `server/src/routes/backupsUpstreamExport.ts`
  - `server/src/data/chatHistoryFile/examineRunner.ts`
  - `server/src/data/chatHistoryStore.ts`
  - `server/src/data/chatHistoryLoss.ts`
- **Design:**
  - **`DATA-D5` (`shared/dataHealth.ts`, `server/src/data/dataHealth.ts`, `routes/dataHealth.ts`, `dataHealthClient.ts`, `StorageHealth.svelte`, `src/lang/{en,ko}.ts`, D5):**
    - Update `DataHealthRepairResult` to `{ snapshotId: string; repaired: Partial<Record<DataHealthRepairAction, number>>; report: DataHealthReport | null; rescanError?: string }`.
    - In `server/src/data/dataHealth.ts:250-254`, wrap the post-commit `store.dataHealth.scan(...)` + `signal.throwIfAborted()` + `admit(...)` in `try/catch`: rethrow if `signal.aborted`, otherwise return `{ snapshotId: snapshot.id, repaired, report: null, rescanError: error instanceof Error ? error.message : String(error) }` with HTTP `200`.
    - In `StorageHealth.svelte:35-44`, always persist `snapshotId = result.snapshotId`, set `report = result.report` (`null` on rescan failure), clear `selected = []`, and when `result.rescanError` is set show a U2 localized `alertError` message (`storagePage.health.rescanFailed`) including `snapshotId` and the error detail so the user knows the repair committed and can restore or re-scan.
  - **`DATA-E9` (`server/src/data/dataHealthWorker.ts:108-170`):** Hoist `chatOrders` and `chats` `db.prepare(...)` statements outside the `characters.keys()` loop and remove `'plugins', 'pluginStorage'` from the `:123` `IN (...)` query so they are read and parsed once at `:167-170`.
  - **`DATA-D4` (`server/src/routes/backupsUpstreamExport.ts:532-546`):** Pass `{ signal }` directly to `iteratorStream(records(), finalize, { signal })` and remove the manual `abort` listener (matching `backups.ts:462`) so mid-stream client aborts error the stream controller cleanly and never leak listeners on normal completion.
  - **`DATA-D7` (`server/src/routes/backupsUpstreamExport.ts:309-319`):** Inside `snapshots.exclusive(...)`, recheck `staging.closed`, `signal.aborted`, and `ensureFreeSpace(savePath, 2 * (await liveDatabaseBytes(savePath)), { statfs: arg.statfs })`, then recheck `staging.closed`/`signal.aborted` before `staging.hold()` and `store.backupTo(copy)` (matching `backups.ts:341-348`).
  - **`DATA-D6` (`server/src/data/chatHistoryFile/examineRunner.ts:37-46`):** Add `.catch(() => {})` before `.then(...)` on `worker.terminate()` (matching `chatHistoryFile/runner.ts:58-60`) so `pending.release()` and `pending.reject(error)` always run and `captureFlights` never leaks.
  - **`DATA-E3` (`server/src/data/chatHistoryStore.ts:1988`, `server/src/data/chatHistoryLoss.ts:104-105`, D6):** Check current `s.metaValue.get(OVER_CAP_KEY)?.value` before writing `OVER_CAP_KEY` and skip the `synchronous = FULL` write when unchanged; narrow `chatHistoryLoss.ts:104` `afterCapture?.()` gating to `answer.outcome === "captured"`.
- **Tests & V6:**
  - `server/src/tests/dataHealth.test.ts` & `src/lib/Setting/Pages/Storage/StorageHealth.test.ts`: test post-commit rescan failure returning HTTP `200` with `snapshotId`, `repaired`, `report: null`, `rescanError` and UI displaying `snapshotId` + partial-success alert; verify worker orphan plugin storage & chat order scans stay green.
  - `server/src/tests/upstreamExportRoute.test.ts`: test abort between chunks erroring the stream + cleaning staging, and test abort/closing/shrunk `statfs` while queued on `snapshots.exclusive` skipping `store.backupTo`.
  - `server/src/tests/chatHistoryFile.test.ts` (or `chatHistoryPass.test.ts`): mock `worker.terminate()` rejection in `examineRunner` and assert `release()` and rejection still settle.
  - `server/src/tests/chatHistoryRetention.test.ts` & `chatHistoryLoss.test.ts`: assert unchanged `overCap` skips `OVER_CAP_KEY` write and `beforeLoss` invokes `afterCapture` only on `"captured"` (not `"upToDate"`/`"unchanged"`/`"missing"`).

---

### 11. S11 — Client `chatStore` Indexing, Parallel Hydration & OOC Omitted-Meta Guard (_small-medium_)

Wave 2 (disjoint). Covers `DATA-D11` (P3), `DATA-E13` (Low).

- **Files:**
  - `src/ts/storage/chatStore.svelte.ts`
  - `src/ts/ooc/oocSession.svelte.ts`
  - `src/lib/Others/OocPanel.svelte`
- **Design:**
  - **`DATA-D11` (`src/ts/ooc/oocSession.svelte.ts:758-817`, `src/lib/Others/OocPanel.svelte:65-182`):**
    - Add `chatWithLoadedOocLog(ref)` in `oocSession.svelte.ts` returning `undefined` when `chatWindow(ref)?.omittedMeta.includes("oocLog")`, and use it in `readOocSegments`, `captureOocRemoval`, and `exchangeOf` (mirroring `src/ts/chatMemos.ts:39-41`).
    - In `OocPanel.svelte`, derive `oocLogOmitted = $derived(!!ref && !!chatWindow(ref)?.omittedMeta.includes("oocLog"))`, gate `picks` on `!oocLogOmitted`, disable "Clear earlier" while `oocLogOmitted`, and in `clearEarlier(target)` call `await ensureChatMetaLoaded(target, ["oocLog"])` under `pinChat(target)` before `captureOocRemoval(target)`.
  - **`DATA-E13` (`src/ts/storage/chatStore.svelte.ts:7122-7124, 7518-7522, 10254-10257`):**
    - Maintain a per-character index `characterRevisionKeys = new Map<string, Set<string>>()` updated through small helpers (`setChatRevision`, `deleteChatRevision`, `clearChatRevisions`) everywhere `chatRevisions` is mutated, and iterate only `characterRevisionKeys.get(chaId)` in `takeChatWork` and `ackChatWork`.
    - In `loadChats`, after `readUnloaded`, filter to chats still needing full hydration (`hasOlder || hasNewer || omittedMeta.length > 0`) and run `loadFullChat` in bounded concurrent batches of `LOAD_CHUNK`, checking `lifetimeOf(chaId) !== lifetime` between batches.
- **Tests & V6:**
  - `src/ts/ooc/oocSession.test.ts` & `src/lib/Others/OocPanel.test.ts`: assert `readOocSegments` and `captureOocRemoval` ignore stale `oocLog` when `omittedMeta` includes `"oocLog"`, and `clearEarlier` loads fresh `oocLog` before capturing target IDs.
  - `src/ts/storage/tests/chatStore.test.ts` & `chatStore.recovery.test.ts`: verify multi-character `takeChatWork`/`ackChatWork` scoping and `loadChats` bounded parallel hydration + character-reset abort.

---

### 12. S12 — Client Chat Transform/GenInfo Binding, `ChatBody` Image/Cache Handoff & Abortable `deeplX` (_medium_)

Wave 2 (disjoint; runs after `S2` for clean `ChatBody` test layering). Covers `CLI-D6` (P3), `CLI-D7` (P3), `CLI-D8` (P3), `CLI-D9` (P3), `CLI-E2` (Low).

- **Files:**
  - `src/lib/ChatScreens/Chat.svelte`
  - `src/lib/ChatScreens/ChatBody.svelte`
  - `src/ts/translator/translator.ts`
- **Design:**
  - **`CLI-D6` (`src/lib/ChatScreens/Chat.svelte:689-694, 1350-1403, 1767`):** Import `captureTransform` from `src/ts/parser/transformClient`; maintain a row-scoped `AbortController` aborted on `displayedChat?.chaId`/`chatId`/`messageId` change and `onDestroy`. In `getTranslationCacheKey()`, capture `transform = captureTransform(idx, { chatRef: displayedChat, message: messageId && absoluteChatIndex !== undefined ? { messageId, chatIndex: absoluteChatIndex } : undefined })`, pass `transform, signal` to `ParseMarkdown(...)`, return `null` on abort, and guard `if (!key) return;` in `loadTranslationForEdit`.
  - **`CLI-D7` (`src/lib/ChatScreens/Chat.svelte:2126-2138`):** In the `genInfo` button handler, resolve `liveMessage` from `displayedChat` (`messageId ? heldMessage(displayedChat, messageId) : findChat(displayedChat)?.message[idx]`, falling back to `currentChat?.message[idx]` only when `displayedChat` is unset) and derive `currentGenerationInfo` and `message` from `liveMessage`.
  - **`CLI-D8` (`src/ts/translator/translator.ts:552-561`):** Check `arg.signal?.throwIfAborted()` **before** advancing `waitTrans`, replace `sleep(slot - now)` with `sleepAbortable(slot - now, arg.signal)` from `src/ts/util.ts:31-45`, and on abort roll back `waitTrans = slot` if `waitTrans === slot + 3000` so aborted calls do not stall subsequent translations.
  - **`CLI-D9` (`src/lib/ChatScreens/ChatBody.svelte:914, 926-948`):** Use `effectiveCharacter(chatRef ?? undefined)?.prebuiltAssetStyle ?? ""` at `:914`; in the exact-match `checkImg` branch (`:926-931`), await `getFileSrc(foundAsset)`, check `if (destroyed) return;`, re-read `name2 = img.getAttribute("src")?.toLocaleLowerCase() || ""`, and apply classes + `img.src = got` only when `name === name2` (also add `if (destroyed) return;` in the prefix-match branch at `:945`).
  - **`CLI-E2` (`src/lib/ChatScreens/ChatBody.svelte:642-652, 739-780`, `src/ts/translator/translator.ts:715, 754-756`):** Keep a one-shot `hit?: string` on `lastCacheProbe` in `ChatBody.svelte` when `getLLMCache(translationSource)` hits, consume and clear it on the immediate `cacheOnly` `translateHTML` rerun via an optional `prefetchedCache?: { key: string; value: string }` parameter on `translateHTML`, and reuse `prefetchedCache.value` inside `translateHTML` iff `prefetchedCache.key === cacheKey` (falling back to `readLLMCacheEntry` otherwise).
- **Tests & V6:**
  - `src/lib/ChatScreens/Chat.draft.test.ts` & `Chat.interactions.svelte.test.ts`: verify `getTranslationCacheKey` passes `displayedChat`'s `capturedTransform` + `AbortSignal` and aborts on switch/unmount; verify `genInfo` click reads `displayedChat`'s message/generationInfo when mounted for a non-selected chat.
  - `src/lib/ChatScreens/ChatBody.assets.svelte.test.ts` & `ChatBody.svelte.test.ts`: test `checkImg` with `effectiveCharacter() === undefined` and post-await `img.src` mutation in exact-match branch; test `autoTranslateCachedOnly` one-shot `prefetchedCache` handoff and clearing on `revision`/`retranslate`.
  - `src/ts/translator/translateHtmlWorkers.test.ts` & `translatorLLM.test.ts`: test pre-aborted & mid-wait aborted `deeplX` slot handling (fake timers) and `translateHTML` `prefetchedCache` hit/mismatch paths.

---

### 13. S13 — Structure Guide Sync & Full Verification Gate (_small_)

Wave 3 (runs last across the merged tree).

- **Guide updates:**
  - `docs/structure/self-host-server.md`: document DNS-pinned per-hop connection in `fetchWithPluginProxyGuard` (`SEC-D1`), expanded cross-origin stripped headers (`SEC-D5`), `> 1 MiB` non-plugin `/proxy*` POST streaming + `collectBytes` chunk assembly (`SEC-E1`), and `DataHealthRepairResult` partial-success `report: null` + `rescanError` contract (`DATA-D5`).
  - `docs/structure/cbs-rendering/display.md`: document `withoutBackgroundUrls`/`scopeCss` image-URL stripping under `hideAllImages` and `scopedCssCache` keying (`SEC-D7`).
  - `docs/structure/persistence.md`: verify `buildSettingsReport` omitted-key note covers `NAIImgConfig`, `characterFavorites`, and `globalscript` (`DATA-D3`).
  - `docs/structure/memory.md`, `docs/structure/structured-memory/writer.md`, `docs/structure/structured-memory/rebuild.md`: document mid-task `memoryEnabled: false` (`memoryOff`) stops on Structured Memory writer/auto-chapter/rebuild (`GEN-D1`) and `memory.md:430` "tracked local count" wording (`GEN-E3`).
  - `docs/structure/llm-requests.md`: update `:75-76` (`providerFetch` serves the transport, including local Ollama & Horde, `CLI-D1`) and `:271` (include Gemini under `providerFailureOptions`, `CLI-D4`).
  - `docs/structure/chat-history.md`: update `:132` so `beforeLoss` schedules `requestCleanup()` only on `"captured"` (`DATA-E3`).
  - `docs/structure/media-aux.md`: verify `NAII2I` fail-closed missing-image contract matches (`CLI-D5`).
- **Verification (V1, V4, V8, T4):**
  - `pnpm format:changed --write && pnpm format:changed`
  - `pnpm check`
  - `pnpm check:docs`
  - `pnpm check:tests`
  - `pnpm test:agent` (full suite — cross-layer edits across `shared/`, `server/`, `src/`)
  - `pnpm build`
  - Archive this plan per `docs/archived-plan/README.md` once all slices land.

---

## Finding Coverage Index (56/56 Kept Items)

| Track   | Count | Mapping                                                                                                                                                                                                                                                                                                                                                                              |
| :------ | :---: | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATA`  |  24   | `DATA-D1`(S3), `DATA-D2`(S4), `DATA-D3`(S4), `DATA-D4`(S10), `DATA-D5`(S10), `DATA-D6`(S10), `DATA-D7`(S10), `DATA-D8`(S9), `DATA-D9`(S9), `DATA-D10`(S3), `DATA-D11`(S11), `DATA-E1`(S9), `DATA-E2`(S9), `DATA-E3`(S10), `DATA-E4`(S3), `DATA-E5`(S4), `DATA-E6`(S9), `DATA-E7`(S9), `DATA-E8`(S9), `DATA-E9`(S10), `DATA-E10`(S3), `DATA-E11`(S3), `DATA-E12`(S3), `DATA-E13`(S11) |
| `SEC`   |  11   | `SEC-D1`(S1), `SEC-D2`(S2), `SEC-D4`(S1), `SEC-D5`(S1), `SEC-D6`(S1), `SEC-D7`(S2), `SEC-D8`(S2), `SEC-D9`(S2), `SEC-D10`(S2), `SEC-E1`(S1), `SEC-E2`(S2)                                                                                                                                                                                                                            |
| `GEN`   |   8   | `GEN-D1`(S5), `GEN-D2`(S6), `GEN-D3`(S6), `GEN-D4`(S6), `GEN-D5`(S6), `GEN-E1`(S5), `GEN-E2`(S5), `GEN-E3`(S5)                                                                                                                                                                                                                                                                       |
| `CLI`   |  13   | `CLI-D1`(S7), `CLI-D2`(S7), `CLI-D4`(S7), `CLI-D5`(S8), `CLI-D6`(S12), `CLI-D7`(S12), `CLI-D8`(S12), `CLI-D9`(S12), `CLI-D10`(S7), `CLI-D11`(S8), `CLI-E1`(S8), `CLI-E2`(S12), `CLI-E3`(S8)                                                                                                                                                                                          |
| Refuted |   2   | `SEC-D3`, `CLI-D3` (out of scope)                                                                                                                                                                                                                                                                                                                                                    |
