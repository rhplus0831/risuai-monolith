# Static Audit Security Remediation Plan

Status: drafted 2026-12-11 at `90e73ca8b` from [static-audit-2026-12-10.md](../reports/audits/codebase/static-audit-2026-12-10.md) and the owner's 2026-12-11 security and permission decisions. Landed: S1 (`933a78f90`), S2 (`a4e31a64f`), S3 (`155a9c0d8`), S4 (`e41433811`), S5 (`28f1415f1`), S6 (`9dd3a260b`), S7 (`bd0716d85`).

Sources: [static-audit-2026-12-10.md](../reports/audits/codebase/static-audit-2026-12-10.md), [defects-p1-p2.md](../reports/audits/codebase/static-audit-2026-12-10/defects-p1-p2.md), [manual-checks.md](../backlog/manual-checks.md), [llm-requests.md](../structure/llm-requests.md), [cbs-rendering/display.md](../structure/cbs-rendering/display.md), [assets.md](../structure/assets.md), [plugin-sandbox.md](../structure/plugin-sandbox.md), [self-host-server.md](../structure/self-host-server.md), [persistence.md](../structure/persistence.md), [characters-modules.md](../structure/characters-modules.md), [scripts-triggers.md](../structure/scripts-triggers.md), [mcp.md](../structure/mcp.md), [hooks.md](../plugin-api/hooks.md), and current sources (`server/src/llm/request.ts`, `src/ts/process/request/request.ts`, `src/ts/model/modellist.ts`, `src/ts/parser/parser.svelte.ts`, `server/src/routes/assetLifecycle.ts`, `server/src/http/assetThumbnails.ts`, `src/ts/storage/assetLifecycleClient.ts`, `src/lib/Setting/Pages/Storage/StorageAssetPreview.svelte`, `src/ts/plugins/apiV3/v3.svelte.ts`, `src/ts/plugins/apiV3/permissionStore.ts`, `src/ts/storage/browserLocalImport.ts`, `src/ts/process/modules.ts`, `server/src/prompt/triggers.ts`, `src/ts/process/mcp/filesystemclient.ts`, `shared/mcp/risuaccess/modules.ts`, `shared/localNetwork.ts`, `shared/resources.ts`, `server/src/data/kinds.ts`, `src/ts/globalApi.svelte.ts`, `server/src/routes/proxy.ts`, `server/src/app.ts`, `src/lib/Setting/Pages/PluginSettings.svelte`) read at `90e73ca8b`.

## Goal

Close all **9 Security-boundary P1 defects** from the 2026-12-10 whole-source static audit together with the **2 owner-decided MCP security policies** (`MCP-DG-1`, `MCP-D1-5`) — **11 security items total**:

- **Fail-closed custom and plugin model dispatch (`LLM2-D1-1`, `LLM2-D2-1`, `LLM2-D3-1`):** stop deleted `xcustom:::` definitions, unloaded `pluginmodel:::` slots, and `xcustom:::` models using NovelAI/Horde/local-URL formats from sending prompts or bound credentials to unintended public provider hosts.
- **SVG markup and preview containment (`CBS2-D1-1`, `ASSETS-DG-1`):** preserve foreign element namespaces when restoring `<style>` elements so SVG CSS cannot re-parse as HTML XSS, and stop serving or creating same-origin `image/svg+xml` `blob:` previews outside the asset sandbox CSP.
- **Plugin argument isolation and resilient permission migration (`PLUGINA-D1-1`, `PERSIST1-DG-1`):** restrict legacy `getArg`/`setArg` strictly to the calling plugin's own keys, and ensure legacy `plugin_permissions` IndexedDB cleanup runs even when `localStorage` is full.
- **`applyModule` privilege-escalation gate (`CHARS2-D2-2`):** require explicit user confirmation before copying triggers from an unprivileged module onto a character with `lowLevelAccess`.
- **MCP filesystem confirmation and module-privilege lock (`MCP-DG-1`, `MCP-D1-5`):** gate destructive `internal:fs` operations behind an app-level confirmation prompt, and forbid modifying `lowLevelAccess` via `risu-set-module-info`.
- **Plugin fetch SSRF guard, per-host grants, and tamper-resistant opt-in toggle (`PLUGINA-DG-2`):** block loopback, private-network, and cloud-metadata destinations for plugin `risuFetch` / `nativeFetch` by default with DNS/redirect validation on `/proxy2`, require per-host user grants stored in `pluginPermissions`, and expose an opt-in override toggle stored inside server-owned `pluginPermissions` (unreachable by plugin database APIs).

## Current State

Verified on `dev` at `90e73ca8b`:

- **LLM routing (`server/src/llm/request.ts`, `src/ts/process/request/request.ts`, `src/ts/model/modellist.ts`):**
  - `requestModelLookup` ([request.ts:420](../../server/src/llm/request.ts#L420)) forces `LLMFormat.Plugin` for `pluginmodel:::` ids only when `browserOnlyModels` is `true` (generation jobs), so tab requests when the plugin is unloaded or disabled on this device resolve to fallback `OpenAICompatible` (`gpt-4o-mini` path) and hit `api.openai.com`. On the tab, `requestChatDataMain` ([request.ts:741,758](../../src/ts/process/request/request.ts#L741)) delegates anything not resolved as `Plugin`/`WebLLM` to `requestServer`.
  - In server `requestChatDataMain` ([request.ts:590-593](../../server/src/llm/request.ts#L590-L593)), a deleted `xcustom:::` definition leaves `targ.customURL` `undefined` while `resolveModelInfo` falls back to `OpenAICompatible`, sending the bound custom key and prompt to `api.openai.com`.
  - `requestNovelAI` ([request.ts:933-934](../../server/src/llm/request.ts#L933-L934)) hardcodes `https://text.novelai.net/ai/generate` / `https://api.novelai.net/ai/generate`, and `requestHorde` ([request.ts:1713,1750](../../server/src/llm/request.ts#L1713)) hardcodes `https://stablehorde.net/api/v2/generate/text/...`, ignoring `arg.customURL`. `requestOobaLegacy` (`:963-964`), `requestOoba` (`:1159-1161`), `requestKobold` (`:1229-1232`), and `requestOllama` (`:1445,1457`) also read global settings URLs instead of `arg.customURL`.
- **SVG style restoration and cleanup previews (`src/ts/parser/parser.svelte.ts`, `server/src/routes/assetLifecycle.ts`, `src/ts/storage/assetLifecycleClient.ts`, `src/lib/Setting/Pages/Storage/StorageAssetPreview.svelte`):**
  - `restoreStyles` ([parser.svelte.ts:1633](../../src/ts/parser/parser.svelte.ts#L1633)) replaces every `<style>`/`<risu-style>` node with `root.ownerDocument.createElement("style")` (HTML namespace) even inside `<svg>`, so `root.innerHTML` serializes raw `<` unescaped into foreign SVG content; `trimMarkdownSharingStyles` (`:1670`) also visits all `<style>` elements uniformly.
  - `GET /api/assets/preview/*` ([assetLifecycle.ts:85](../../server/src/routes/assetLifecycle.ts#L85)) allows `svg` because `isActiveAssetExtension("svg")` is `false` (`shared/assetMime.ts:29`); `assetThumbnails.ts` skips non-raster SVG (`kind: "original"`), returning raw `image/svg+xml` bytes; `loadAssetPreview` ([assetLifecycleClient.ts:126-130](../../src/ts/storage/assetLifecycleClient.ts#L126-L130)) creates a same-origin `blob:` URL without the asset route's sandbox CSP.
- **Plugin args and legacy permission import (`src/ts/plugins/apiV3/v3.svelte.ts`, `src/ts/storage/browserLocalImport.ts`):**
  - `getArg` ([v3.svelte.ts:2641-2648](../../src/ts/plugins/apiV3/v3.svelte.ts#L2641-L2648)) reads any `plugin::key` without checking `identity.name`; `setArg` (`:3927-3930`) gates cross-plugin writes only during read-only transforms (`refuseTransformWrite("setArg")`), per `docs/plugin-api/hooks.md:51`.
  - `importPermissions` ([browserLocalImport.ts:209](../../src/ts/storage/browserLocalImport.ts#L209)) calls `localStorage.setItem(PERMISSIONS_IMPORTED_KEY, "1")` outside a `try/catch` before cleaning up `plugin_permissions` IndexedDB entries, so a full `localStorage` throws and re-imports revoked grants on every subsequent boot.
- **Module application (`src/ts/process/modules.ts`, `server/src/prompt/triggers.ts`):**
  - `applyModule` ([modules.ts:982-986](../../src/ts/process/modules.ts#L982-L986)) appends `module.trigger` directly to `currentChar.triggerscript` with no check, and `server/src/prompt/triggers.ts:462-466` gives all character triggers `CharacterlowLevelAccess`.
- **MCP tools (`src/ts/process/mcp/filesystemclient.ts`, `shared/mcp/risuaccess/modules.ts`):**
  - `FileSystemMCPClient` ([filesystemclient.ts:456,525,665,692](../../src/ts/process/mcp/filesystemclient.ts#L456)) executes write, delete, copy, and move directly against `this.directoryHandle` with no app confirmation prompt.
  - `ModuleHandler.setModuleInfo` ([modules.ts:18,166,505-547](../../shared/mcp/risuaccess/modules.ts#L18)) exposes and updates `lowLevelAccess` behind a generic `"modify module (X) information"` prompt.
- **Plugin fetch & SSRF (`src/ts/plugins/apiV3/v3.svelte.ts`, `src/ts/globalApi.svelte.ts`, `shared/localNetwork.ts`, `server/src/routes/proxy.ts`, `shared/resources.ts`, `server/src/data/kinds.ts`):**
  - `risuFetch` ([v3.svelte.ts:3477-3493](../../src/ts/plugins/apiV3/v3.svelte.ts#L3477-L3493)) and `nativeFetch` (`:3494`) enforce only the 3-domain `urlBlacklist` (`assertPluginUrlAllowed`, `:1351`) and prompt for no fetch permission; `risuFetch` calls `globalFetch`, which relays via `POST /proxy2` ([proxy.ts:531-568](../../server/src/routes/proxy.ts#L531-L568)), where authenticated requests fetch any URL with `fetch()` following redirects and no destination or IP check.
  - `isLocalNetworkHost` ([localNetwork.ts:88](../../shared/localNetwork.ts#L88)) covers RFC1918/link-local/`127.0.0.1`/`::1`/`.local`/bare labels, but omits full `127.0.0.0/8`, `0.0.0.0/8`, `100.64.0.0/10`, `*.localhost`, `*.internal`, `::`, and IPv4-mapped IPv6 (`::ffff:*`).
  - `pluginPermissions` (`shared/resources.ts:126`, `server/src/data/kinds.ts:195`) is server-owned and inaccessible to plugin database APIs (`permissionStore.ts:13-16`).

## Design Decisions (D1–D6)

### D1 (S1 — Fail-closed custom & plugin model dispatch: `LLM2-D1-1`, `LLM2-D2-1`, `LLM2-D3-1`)

- **Always identify `pluginmodel:::` as `LLMFormat.Plugin` (`server/src/llm/request.ts`, `src/ts/process/request/request.ts`):**
  - In `requestModelLookup` ([request.ts:420](../../server/src/llm/request.ts#L420)), remove the `browserOnlyModels &&` gate so `modelId.startsWith("pluginmodel:::")` always returns `{ ...model, format: LLMFormat.Plugin }` on both tab requests and generation jobs. Server `requestChatDataMain` (`:565-573`) already refuses `LLMFormat.Plugin` without `ctx.pluginProvider` with `{ type: "fail", noRetry: true }`.
  - In client `requestChatDataMain` ([src/ts/process/request/request.ts:741](../../src/ts/process/request/request.ts#L741)), if `targ.aiModel.startsWith("pluginmodel:::")` and `targ.modelInfo.format !== LLMFormat.Plugin` (because `customV3ProviderMetaStore` lacks that plugin on this device/tab), fail closed locally with `noRetry: true` and an explicit message instead of falling through to `requestServer` (and update `getModelInfo` in `src/ts/model/modellist.ts` if needed or keep UI descriptor fallback separate while request dispatch refuses unloaded plugin models).
- **Fail closed on missing or URL-less `xcustom:::` models (`server/src/llm/request.ts`):**
  - In `requestChatDataMain` ([request.ts:590](../../server/src/llm/request.ts#L590)), when `targ.aiModel.startsWith("xcustom:::")`, look up `found = db.customModels.find((m) => m.id === targ.aiModel)`.
  - If `!found`, return `{ type: "fail", result: language.errors.unknownModel, noRetry: true }` **before** `resolveCredential` so no custom key or prompt can be sent to a fallback format/host.
  - Otherwise, trim `found.url`; for network-dispatched formats (`format !== LLMFormat.Echo && format !== LLMFormat.WebLLM && format !== LLMFormat.Plugin`), if `!trimmedUrl`, fail closed with `noRetry: true` and an explicit missing-URL error; if present, set `targ.customURL = trimmedUrl`.
- **Honor `arg.customURL` across custom-capable adapters (`server/src/llm/request.ts`):**
  - `requestNovelAI` (`:933-934`): use `arg.customURL ?? (aiModel === "novelai_kayra" ? "https://text.novelai.net/ai/generate" : "https://api.novelai.net/ai/generate")`.
  - `requestHorde` (`:1713,1750`): add a small URL helper so when `arg.customURL` is set (whether a base origin like `https://horde.example` or a full `/api/v2/generate/text/async` submit endpoint), submit uses that endpoint and status/cancel polls resolve relative to the matching `/api/v2/generate/text/status/<id>` base instead of `https://stablehorde.net`.
  - `requestOobaLegacy` (`:963-964`), `requestOoba` (`:1159-1161`), `requestKobold` (`:1229-1232`), and non-cloud `requestOllama` (`:1445,1457`): when `arg.customURL` is set, use it (with appropriate path resolution for Ooba/Kobold/Ollama) instead of reading `db.textgenWebUI*URL`, `db.koboldURL`, or `db.ollamaURL` so `xcustom:::` models with those formats never leak bound keys to global URLs.

### D2 (S2 — Preserve foreign `<style>` namespaces & block SVG blob previews: `CBS2-D1-1`, `ASSETS-DG-1`)

- **Foreign-namespace style restoration (`src/ts/parser/parser.svelte.ts`):**
  - In `restoreStyles` (`:1617-1641`), inspect the node's namespace (`const ns = el.namespaceURI || el.parentElement?.namespaceURI; const isForeign = Boolean(ns && ns !== "http://www.w3.org/1999/xhtml");`).
  - When creating the replacement element, use `isForeign ? root.ownerDocument.createElementNS(ns!, "style") : root.ownerDocument.createElement("style")` so `<svg><style>` stays an `SVGStyleElement` and `root.innerHTML` escapes `<` and `&` properly instead of emitting raw HTML RAWTEXT `<style>`.
  - Defense in depth: in `trimMarkdownSharingStyles` (`:1670`), skip any `<style>` whose `namespaceURI !== "http://www.w3.org/1999/xhtml"` so foreign SVG/MathML stylesheets are never hoisted into HTML `ChatStyle` buckets.
- **No active/SVG cleanup previews (`server/src/routes/assetLifecycle.ts`, `src/lib/Setting/Pages/Storage/StorageAssetPreview.svelte`, `src/ts/storage/assetLifecycleClient.ts`):**
  - On `GET /api/assets/preview/*` ([assetLifecycle.ts:85](../../server/src/routes/assetLifecycle.ts#L85)), treat `extension === "svg"` (`mime === "image/svg+xml"`) as non-previewable and return `404` (`Not found`).
  - In `StorageAssetPreview.svelte` (`:27`), add `assetExtension(key) === "svg"` (or `assetMimeType(assetExtension(key)) === "image/svg+xml"`) to the early return so SVG rows keep rendering the static `ImageIcon` without issuing preview requests.
  - In `loadAssetPreview` ([assetLifecycleClient.ts:126-130](../../src/ts/storage/assetLifecycleClient.ts#L126-L130)), validate both the `Content-Type` response header and `blob.type`: reject with an error if either indicates `image/svg+xml`, `text/html`, `application/xhtml+xml`, or any `+xml` media type before calling `URL.createObjectURL(blob)`.

### D3 (S3 — Isolate legacy `getArg`/`setArg` & harden permission-import cleanup: `PLUGINA-D1-1`, `PERSIST1-DG-1`)

- **Strict self-only legacy `getArg` / `setArg` (`src/ts/plugins/apiV3/v3.svelte.ts`, `docs/plugin-api/hooks.md`):**
  - Per the owner's 2026-12-11 decision, scope both `getArg` and `setArg` inside `createPluginV3HostApi` (`:3926-3930`) to `identity.name`: parse `[targetPlugin, realArg] = typeof arg === "string" ? arg.split("::") : ["", undefined]`. If `targetPlugin !== identity.name` or `realArg === undefined`, log a `console.warn` and return `undefined` (for `getArg`) or return without writing (for `setArg`). Remove the cross-plugin lookup loop in helper `getArg` (`:2641-2648`) or pass `identity.name` directly into both helpers.
  - Update `docs/plugin-api/hooks.md:51` to match: `setArg`/`getArg` only address the calling plugin's own keys; cross-plugin arguments are always blocked.
- **Resilient legacy `importPermissions` cleanup (`src/ts/storage/browserLocalImport.ts`):**
  - In `importPermissions` (`:209`), wrap `localStorage.setItem(PERMISSIONS_IMPORTED_KEY, "1")` in `try { ... } catch (error) { console.warn("[Import] Could not write permission-import marker:", error); }` so a `QuotaExceededError` never aborts the loop (`:210-220`) that deletes verified imported entries from the `plugin_permissions` IndexedDB store.

### D4 (S4 — Gate `applyModule` trigger privilege escalation: `CHARS2-D2-2`)

- **Confirm before elevating unprivileged module triggers (`src/ts/process/modules.ts`, `src/lang/en.ts`, `src/lang/ko.ts`):**
  - In `applyModule` ([modules.ts:954-989](../../src/ts/process/modules.ts#L954-L989)), before pushing any lorebook, regex, or trigger onto `currentChar`, check `currentChar.lowLevelAccess && !module.lowLevelAccess && Array.isArray(module.trigger) && module.trigger.length > 0`.
  - When true, ask via `await alertConfirm(...)` using a localized message (`language.applyModuleLowLevelWarning` in `src/lang/en.ts` and `src/lang/ko.ts`, naming the module and explaining that applying its triggers grants them the character's low-level access). If declined, return immediately with no partial mutation.
  - After `await alertConfirm(...)`, re-resolve both `currentChar` by `chaId` and `module` by `sel` (`STRUCTURE.md` U4) before mutating `currentChar`.
  - Keep existing behavior when `currentChar.lowLevelAccess` is false, `module.lowLevelAccess` is true, or `module.trigger` is empty.

### D5 (S5 — App confirmation for destructive `internal:fs` tools & `lowLevelAccess` ban in MCP: `MCP-DG-1`, `MCP-D1-5`)

- **App-level confirmation for destructive `internal:fs` operations (`src/ts/process/mcp/filesystemclient.ts`):**
  - Inject an optional `confirm?: (tool: string, action: string) => Promise<boolean>` dependency into `FileSystemMCPClient` (defaulting to `(tool, action) => alertConfirm(language.mcpAccessPrompt.replace("{{tool}}", tool).replace("{{action}}", action))`, matching `src/ts/process/mcp/risuaccess/host.ts:102`).
  - Gate destructive operations **after** verifying `this.directoryHandle` exists, and re-check `this.directoryHandle` after `await`:
    - `fs_delete_file`: confirm `delete file "${path}"` before `removeEntry`.
    - `fs_move_file`: confirm once at entry (`move file "${source}" to "${destination}"` — noting overwrite if destination exists, using an existence helper) and perform internal unconfirmed copy/delete steps so `moveFile` prompts once rather than twice.
    - `fs_write_file`: probe target existence (`getFileHandle(path, false)` ignoring `NotFoundError`); if it already exists, confirm `overwrite existing file "${path}"` before writing. Creating a new file proceeds without prompting.
    - `fs_copy_file`: probe destination existence; if it exists, confirm `overwrite existing file "${destination}"` before writing.
  - Declining returns `[{ type: "text", text: "Access denied by user." }]` without touching the filesystem.
- **Forbid `lowLevelAccess` edits via `risu-set-module-info` (`shared/mcp/risuaccess/modules.ts`):**
  - Remove `lowLevelAccess` from `infoFieldTypes` (`:18`) and from `risu-set-module-info` `inputSchema.properties.data.properties` (`:166`), while keeping `lowLevelAccess` readable via `risu-get-module-info`.
  - In `setModuleInfo` (`:505`), check `Object.hasOwn(data, "lowLevelAccess")` before calling `writeConfirmed` and immediately return `[{ type: "text", text: "Error: Field lowLevelAccess cannot be modified via MCP; change it in the module settings UI." }]`.

### D6 (S6 — Plugin fetch SSRF guard, per-host permission prompts & tamper-resistant toggle: `PLUGINA-DG-2`)

- **Tamper-resistant opt-in toggle in `pluginPermissions` (`shared/resources.ts`, `server/src/data/kinds.ts`, `src/ts/plugins/apiV3/permissionStore.ts`, `src/lib/Setting/Pages/PluginSettings.svelte`):**
  - Add optional `allowPrivateNetwork?: boolean` to `PluginPermissionGrants` (`shared/resources.ts:126`), validated in `server/src/data/kinds.ts:195` (`if (record.allowPrivateNetwork !== undefined && typeof record.allowPrivateNetwork !== "boolean") throw new ResourceValidationError(...)`) and preserved cleanly by `copyGrants` / `installGrants` / mutations in `permissionStore.ts`.
  - Because `pluginPermissions` is server-owned and unreachable from `setDatabase`, `setDatabaseLite`, and `pluginCustomStorage`, no plugin can modify `allowPrivateNetwork`.
  - Add `allowPluginPrivateNetwork()` and `setAllowPluginPrivateNetwork(enabled: boolean)` to `permissionStore.ts`, and render a toggle with a clear SSRF warning in `PluginSettings.svelte` (localized in `src/lang/en.ts` and `src/lang/ko.ts`). Default is `false` (block private/loopback/metadata destinations).
- **Shared & server SSRF destination validation (`shared/localNetwork.ts`, `server/src/http/pluginProxyGuard.ts`, `server/src/routes/proxy.ts`, `server/src/app.ts`):**
  - Add `isRestrictedNetworkHost(hostname)` and `isRestrictedNetworkUrl(url)` in `shared/localNetwork.ts` without changing existing `isLocalNetworkHost` semantics:
    - Restrict non-`http:`/`https:` protocols, `localhost`, `*.localhost`, `*.local`, `*.internal`, single-label hostnames, `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `::`, `::1`, `fc00::/7`, `fe80::/10`, and IPv4-mapped IPv6 (`::ffff:a.b.c.d` or hex form `::ffff:xxxx:yyyy`).
  - Add `pluginFetch?: boolean` to `GlobalFetchArgs` in `src/ts/globalApi.svelte.ts`; when `true`, `fetchWithProxy` includes outer header `"risu-plugin-fetch": "1"` on `/proxy2` (and strips it from upstream headers).
  - Create `server/src/http/pluginProxyGuard.ts` (with injectable `lookup?: (host: string) => Promise<string[]>` defaulting to `dns.promises.lookup(host, { all: true })`): validates URL scheme (`http:`/`https:`), rejects `isRestrictedNetworkHost(parsed.hostname)`, resolves DNS and rejects if any returned address fails `isRestrictedNetworkHost(ip)`, and executes the upstream fetch with `redirect: "manual"`, re-validating every `3xx` `Location` target (max 5 hops, stripping `authorization`/`cookie` on cross-origin redirects) before returning the response.
  - In `server/src/routes/proxy.ts` (`reverseProxy`), accept `allowPluginPrivateNetwork?: () => boolean` in `registerProxyRoutes` options (wired in `server/src/app.ts` from `resources.readRef(RESOURCE_KIND.pluginPermissions, SINGLETON_RESOURCE_ID)`). When `c.req.header("risu-plugin-fetch") === "1"` and `!allowPluginPrivateNetwork?.()`, run the guard and return `403` JSON on blocked destinations or unresolvable/looping targets.
- **Client per-host permission prompt and pre-flight check (`src/ts/plugins/apiV3/v3.svelte.ts`, `src/ts/plugins/apiV3/permissionStore.ts`):**
  - Add `getPluginFetchPermission(identity, hostname, silent)` backed by `pluginPermissions` grants keyed `${scriptHash}_fetch_${normalizedHost}` (so `resetPluginPermissions`, plugin uninstall, and script updates automatically revoke host grants, concurrent calls for the same `(plugin, host)` share one pending dialog, and silent chat instances consult stored grants without prompting).
  - Call `await ensurePluginFetchAllowed(identity, url, silent)` at the start of both `risuFetch` and `nativeFetch` after `assertPluginUrlAllowed(url)`:
    1. Reject non-`http:`/`https:` URLs.
    2. If `isRestrictedNetworkUrl(url)` and `!allowPluginPrivateNetwork()`, reject immediately without prompting (`"Access to local, private, or metadata network addresses is blocked for plugins unless enabled in Plugin Settings."`).
    3. Require per-host user consent (`getPluginFetchPermission`), rejecting with an explicit error if denied.
  - Pass `pluginFetch: true` when `risuFetch` calls `globalFetch`. Note: `risuFetch` returns `{ ok: false, data: ... }` on `globalFetch` failure or throws synchronously? Preserve `assertPluginUrlAllowed`'s existing synchronous behavior for blacklisted domains (`nativeFetch.test.ts:141`), while making `risuFetch` reject/return cleanly when the async host check fails (verify `risuFetch`'s return contract in `risuai.d.ts:1747` and `guestBridge.test.ts` before editing).

## Slices and Waves

| Slice  | Wave | Size         | Items                                 | Summary                                                                                       |
| :----- | :--: | :----------- | :------------------------------------ | :-------------------------------------------------------------------------------------------- |
| **S1** |  1   | medium       | `LLM2-D1-1`, `LLM2-D2-1`, `LLM2-D3-1` | Fail-closed `xcustom:::` / `pluginmodel:::` routing and `arg.customURL` adapter dispatch      |
| **S2** |  1   | small        | `CBS2-D1-1`, `ASSETS-DG-1`            | Foreign-namespace `<style>` restoration and SVG preview disablement                           |
| **S3** |  1   | small        | `PLUGINA-D1-1`, `PERSIST1-DG-1`       | Self-only legacy `getArg`/`setArg` and `localStorage`-resilient permission-import cleanup     |
| **S4** |  1   | small        | `CHARS2-D2-2`                         | `applyModule` confirmation gate when pushing triggers onto `lowLevelAccess` characters        |
| **S5** |  1   | small        | `MCP-DG-1`, `MCP-D1-5`                | Destructive `internal:fs` app confirmation and `lowLevelAccess` ban in `risu-set-module-info` |
| **S6** |  2   | medium-large | `PLUGINA-DG-2`                        | SSRF-guarded `/proxy2`, per-host plugin fetch consent, and `pluginPermissions` opt-in toggle  |
| **S7** |  3   | small        | Guide & audit sync                    | Update structure guides + audit disposition status, run full V1 + doc/test checks             |

Wave 1 slices (`S1`–`S5`) are file-disjoint and can run in parallel. `S6` runs in Wave 2 after `S3` (same plugin API/permission files). `S7` runs last across the combined tree.

### 1. S1 — Fail-Closed Custom & Plugin Model Dispatch (_medium_)

Wave 1 (disjoint). Implements D1 (`LLM2-D1-1`, `LLM2-D2-1`, `LLM2-D3-1`).

- Files:
  - `server/src/llm/messages.ts`
  - `server/src/llm/request.ts`
  - `server/src/llm/requests.ts`
  - `src/ts/process/request/request.ts`
- Implement:
  - D1: always classify `pluginmodel:::` as `LLMFormat.Plugin` in `requestModelLookup`; fail closed on client tab when an unloaded `pluginmodel:::` resolves outside `Plugin`; fail closed before credential resolution when an `xcustom:::` definition is missing or lacks a non-empty URL for network-dispatched formats; wire `arg.customURL` through `requestNovelAI`, `requestHorde`, `requestOobaLegacy`, `requestOoba`, `requestKobold`, and non-cloud `requestOllama`.
- Tests & V6:
  - Add V6-failing-first regression cases to `server/src/tests/llmRequests.test.ts` (deleted `xcustom:::` refuses before credential resolution with 0 network calls; unloaded `pluginmodel:::` on non-job `requestModelLookup` fails closed instead of hitting `api.openai.com`; `xcustom:::` with NovelAI, Horde, Ooba, Kobold, and Ollama formats posts to `customURL` rather than public/global URLs) and `src/ts/process/request/tests/requestChat.test.ts` (unloaded `pluginmodel:::` refuses locally without calling `/api/llm/request`).
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent server/src/tests/llmRequests.test.ts src/ts/process/request/tests/requestChat.test.ts`.

### 2. S2 — Foreign `<style>` Namespace & SVG Cleanup Preview Isolation (_small_)

Wave 1 (disjoint). Implements D2 (`CBS2-D1-1`, `ASSETS-DG-1`).

- Files:
  - `src/ts/parser/parser.svelte.ts`
  - `server/src/routes/assetLifecycle.ts`
  - `src/lib/Setting/Pages/Storage/StorageAssetPreview.svelte`
  - `src/ts/storage/assetLifecycleClient.ts`
- Implement:
  - D2: preserve `SVG`/`MathML` namespace in `restoreStyles` via `createElementNS` and exclude foreign `<style>` elements from `trimMarkdownSharingStyles`; reject `svg` on `/api/assets/preview/*`, skip SVG preview fetches in `StorageAssetPreview.svelte`, and block SVG/active XML MIME types before `URL.createObjectURL` in `loadAssetPreview`.
- Tests & V6:
  - Add V6-failing-first cases in `src/ts/parser/tests/trimMarkdownStyle.test.ts` and `src/ts/parser/tests/trimMarkdownSharingStyles.test.ts` (SVG `<style>` containing `<img src=x onerror=...>` keeps SVG namespace and escapes `<` in `trimMarkdown` and `trimMarkdownSharingStyles`), `server/src/tests/assetPreview.test.ts` (`GET /api/assets/preview/:hex` rejects `.svg` with `404`), `src/ts/storage/tests/assetLifecycleClient.test.ts` (rejects `image/svg+xml` blob response without calling `URL.createObjectURL`), and `src/lib/Setting/Pages/Storage/StorageSettings.test.ts` (SVG candidate row shows icon fallback and issues no preview request).
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent src/ts/parser/tests/trimMarkdownStyle.test.ts src/ts/parser/tests/trimMarkdownSharingStyles.test.ts server/src/tests/assetPreview.test.ts src/ts/storage/tests/assetLifecycleClient.test.ts src/lib/Setting/Pages/Storage/StorageSettings.test.ts`.

### 3. S3 — Plugin `getArg`/`setArg` Isolation & Resilient Legacy Permission Import (_small_)

Wave 1 (disjoint). Implements D3 (`PLUGINA-D1-1`, `PERSIST1-DG-1`).

- Files:
  - `src/ts/plugins/apiV3/v3.svelte.ts`
  - `src/ts/plugins/apiV3/risuai.d.ts`
  - `src/ts/storage/browserLocalImport.ts`
  - `docs/plugin-api/hooks.md`
  - `docs/plugin-api/data.md`
- Implement:
  - D3: enforce self-only `identity.name` ownership on both legacy `getArg` and `setArg`; guard `localStorage.setItem(PERMISSIONS_IMPORTED_KEY, "1")` with `try/catch` so IndexedDB `plugin_permissions` cleanup still runs under quota errors.
- Tests & V6:
  - Add V6-failing-first cases in `src/ts/plugins/apiV3/hostApiRouting.test.ts` verifying cross-plugin `getArg("other::foo")` returns `undefined` and cross-plugin `setArg("other::foo", ...)` leaves `other` untouched while own `getArg`/`setArg` continue working; and in `src/ts/storage/tests/browserLocalImport.test.ts` verifying legacy `plugin_permissions` IndexedDB entries are still deleted after `localStorage.setItem` throws `QuotaExceededError`, so revoking a grant does not restore it on next boot.
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent src/ts/plugins/apiV3/hostApiRouting.test.ts src/ts/storage/tests/browserLocalImport.test.ts`.

### 4. S4 — `applyModule` `lowLevelAccess` Consent Gate (_small_)

Wave 1 (disjoint). Implements D4 (`CHARS2-D2-2`).

- Files:
  - `src/ts/process/modules.ts`
  - `src/lang/en.ts`
  - `src/lang/ko.ts`
- Implement:
  - D4: prompt with `alertConfirm` when `applyModule` copies triggers from a module with `!module.lowLevelAccess` onto a character with `currentChar.lowLevelAccess`, aborting cleanly on decline and re-resolving character and module after `await` on confirm.
- Tests & V6:
  - Add V6-failing-first cases in `src/ts/process/modulesImport.test.ts` (or a new `src/ts/process/modulesApply.test.ts` (new)) covering: unprivileged module with triggers applied to a `lowLevelAccess` character prompts and aborts cleanly on cancel (no lore/regex/trigger pushed); confirming applies them; unprivileged character or triggerless module does not prompt.
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent src/ts/process/modulesImport.test.ts` (or `src/ts/process/modulesApply.test.ts`).

### 5. S5 — MCP Destructive Filesystem Confirmation & `lowLevelAccess` Ban (_small_)

Wave 1 (disjoint). Implements D5 (`MCP-DG-1`, `MCP-D1-5`).

- Files:
  - `src/ts/process/mcp/filesystemclient.ts`
  - `shared/mcp/risuaccess/modules.ts`
- Implement:
  - D5: gate `fs_delete_file`, `fs_move_file`, and overwriting `fs_write_file` / `fs_copy_file` behind `alertConfirm` (`language.mcpAccessPrompt`) with single-prompt handling on `fs_move_file`; remove `lowLevelAccess` from `risu-set-module-info`'s schema and reject attempts to pass it before prompting.
- Tests & V6:
  - Add V6-failing-first cases in `src/ts/process/mcp/tests/filesystemclient.test.ts` (delete, move, and existing-file overwrite prompt once and abort with `"Access denied by user."` when declined; creating a new file or reading/listing does not prompt) and `src/ts/process/mcp/risuaccess/tests/moduleWriters.test.ts` + `src/ts/process/mcp/risuaccess/tests/modules.test.ts` (update snapshot if needed; verify `risu-set-module-info` rejects `{ lowLevelAccess: true }` immediately without confirming or changing `module.lowLevelAccess`).
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent src/ts/process/mcp/tests/filesystemclient.test.ts src/ts/process/mcp/risuaccess/tests/modules.test.ts src/ts/process/mcp/risuaccess/tests/moduleWriters.test.ts`.

### 6. S6 — Plugin Fetch SSRF Guard, Per-Host Grants & Tamper-Resistant Toggle (_medium-large_)

Wave 2 (depends on S3, S4). Implements D6 (`PLUGINA-DG-2`).

- Files:
  - `shared/localNetwork.ts`
  - `shared/resources.ts`
  - `server/src/data/kinds.ts`
  - `server/src/http/pluginProxyGuard.ts` (new)
  - `server/src/routes/proxy.ts`
  - `server/src/app.ts`
  - `src/ts/globalApi.svelte.ts`
  - `src/ts/plugins/apiV3/permissionStore.ts`
  - `src/ts/plugins/apiV3/v3.svelte.ts`
  - `src/lib/Setting/Pages/PluginSettings.svelte`
  - `src/lang/en.ts`
  - `src/lang/ko.ts`
- Implement:
  - D6: `isRestrictedNetworkHost` / `isRestrictedNetworkUrl`; `PluginPermissionGrants.allowPrivateNetwork`; `pluginProxyGuard.ts` DNS + redirect hop enforcement wired into `/proxy2` when `risu-plugin-fetch: 1`; per-host plugin fetch consent stored in `pluginPermissions`; and the Plugin Settings toggle with security warning.
- Tests & V6:
  - Add V6-failing-first cases across:
    - `shared/tests/localNetwork.test.ts` (new): covers `127.0.0.2`, `0.0.0.0`, `100.64.0.1`, `169.254.169.254`, `::`, `::ffff:127.0.0.1`, `foo.localhost`, `metadata.google.internal`, and public hosts.
    - `server/src/tests/kinds.test.ts`: validates boolean `pluginPermissions.allowPrivateNetwork` and rejects non-boolean values.
    - `server/src/tests/proxy.test.ts`: with `risu-plugin-fetch: 1` and toggle off, `/proxy2` blocks loopback/private/metadata URLs, DNS answers resolving to `127.0.0.1`/`169.254.169.254`, and `302` redirects to private IPs (`403`); non-plugin `/proxy2` requests keep owner behavior; enabling `allowPrivateNetwork` permits the call.
    - `src/ts/plugins/apiV3/nativeFetch.test.ts` and `src/ts/plugins/apiV3/permissions.test.ts` (or `pluginFetchSecurity.test.ts` (new)): verifies both `risuFetch` and `nativeFetch` block restricted hosts when toggle is off, prompt once per `(plugin, host)`, remember/revoke via `resetPluginPermissions`, and send `risu-plugin-fetch: 1` on `risuFetch` → `/proxy2`.
    - `src/lib/Setting/Pages/PluginSettings.permissions.test.ts`: verifies the private-network toggle reads and updates `permissionStore`.
- Focused run: `pnpm check:changed` and `pnpm --silent test:agent server/src/tests/kinds.test.ts server/src/tests/proxy.test.ts src/ts/plugins/apiV3/nativeFetch.test.ts src/ts/plugins/apiV3/permissions.test.ts src/lib/Setting/Pages/PluginSettings.permissions.test.ts` (plus any new test files).

### 7. S7 — Guide Updates, Audit Status Sync & Full Verification (_small_)

Wave 3 (depends on S1–S6).

- Files:
  - Owning guides under `docs/structure/`: `llm-requests.md`, `cbs-rendering/display.md`, `assets.md`, `plugin-sandbox.md`, `self-host-server.md`, `persistence.md`, `characters-modules.md`, `mcp.md`
  - `docs/reports/audits/codebase/static-audit-2026-12-10.md` (record fix status/commits for the 11 closed items)
- Implement:
  - Update affected `Files`, `Flows`, `Invariants`, and `Tests` sections in the owning guides (`pnpm docs:ledger <guide>` for trims/moves).
  - Run full verification across the combined tree: `pnpm check`, `pnpm --silent test:agent`, `pnpm check:tests`, `pnpm check:docs`, `pnpm format:check`.

## Limitations and Deferred Boundaries

- **RisuNest item 11 (`pluginStorage`/`safeLocalStorage` isolation):** remains open in [open-decisions.md](../backlog/open-decisions.md) and is out of scope here (`PLUGINA-D1-1` isolates only legacy `getArg`/`setArg`).
- **Foreign `setArg` compatibility change:** restricting `setArg` to `identity.name` intentionally tightens the older cross-plugin behavior documented in `docs/plugin-api/hooks.md:51` per the owner's 2026-12-11 decision.
- **`internal:fs` browser gesture behavior:** adding app-level confirmation for destructive `internal:fs` tools resolves the missing app gate (`MCP-DG-1`), while Chrome's implicit `createWritable`/`removeEntry` permission prompt behavior without a user gesture stays in [manual-checks.md](../backlog/manual-checks.md).
- **Direct browser `nativeFetch`:** `nativeFetch` still runs in the browser (`fetchNative`); client-side pre-flight host checks and per-host grants apply to it, while DNS-rebinding/redirect enforcement lives on `/proxy2` for `risuFetch`.

## Not In This Plan

- Phase 2 data-loss P1s (19 findings plus `SCRIPTS1-D1-2`, making 20 total).
- Phase 3 wrong-result P1s (11 findings) and approved dead-code removals (`GLOBALAPI-E2-2`, `LOREOOC-EG-1/2`, `CBS1-E1-7`, `LLM2-E1-6/E1-8/E2-4`, `PERSIST1-EG-1`, `GEN3-E1-5/E3-5`, `SRVBACKUP-E2-4`, `ASSETS-E1-7`, `SM4-E1-4/E3-1`).
- Phase 4 P2 (157 findings) and High efficiency (32 findings plus `SM3-E2-1`, `MEM1/2-E2-3`, `MEM1-D1-1/DG-1`).
- Phase 5 P3, Med/Low efficiency, and test-only dead code.

## Manual Checks

- **SVG style XSS (`CBS2-D1-1`):** in real Chrome, import a card with `extensions.risuai.backgroundHTML` containing `<svg><style>a{x:<img src=x onerror=window.__xss=1>}</style></svg>`, open its chat, and verify `window.__xss` stays `undefined`.
- **Storage cleanup SVG preview (`ASSETS-DG-1`):** import a card with an `.svg` `additionalAssets` entry, delete it past grace, run Settings > Storage > Scan, and verify the SVG row shows the icon placeholder with no `blob:` `<img>` preview or `/api/assets/preview/*` image load.
- **Plugin fetch SSRF & opt-in toggle (`PLUGINA-DG-2`):** install a test plugin calling `risuFetch("http://127.0.0.1:...")` and `risuFetch("http://169.254.169.254/...")` with `plainFetchDeforce: true`; verify both fail with default settings, verify enabling the Plugin Settings private-network toggle + confirming the per-host prompt allows `127.0.0.1`, and verify disabling or resetting plugin permissions revokes access again.
- **Destructive `internal:fs` confirmation (`MCP-DG-1`):** in Chrome with `internal:fs` enabled on a picked folder, trigger `fs_delete_file`, `fs_move_file`, and an overwriting `fs_write_file`; verify the app confirmation prompt appears before any filesystem change and declining leaves the files untouched.
