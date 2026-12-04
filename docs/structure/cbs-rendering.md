# CBS Template Language and Message Rendering

## Scope

This guide owns the shared CBS evaluator and variables, the tab’s Markdown, sanitized HTML and scoped CSS, display
transforms, rendered assets and inlays, ChatML, partial edits and code-fence highlighting. The static author docs are in
`src/etc/airisu.cbs` and the search-excluded `src/etc/docs/{cbs_docs,cbs_intro,docs_text}.cbs`.

Follow [scripts and triggers](scripts-triggers.md) for script execution,
[chat transcript](chat-transcript.md#message-row) for row lifetimes, [translation](translation.md) for bilingual
sentence grouping and translated HTML, and [chat toggles](persistence.md#chat-toggles) for saved values and presets.

## Files

### CBS runtime

- `shared/cbs/registry.ts`: the CBS function catalogue, re-exported by `src/ts/cbs.ts` (`registerCBS`,
  `defaultCBSRegisterArg`). A function's rule is the comment at its registration (`lorebook`, `prefillsupported`).
- `shared/cbs/types.ts`: the host boundary (`CBSRegisterArg`, `RegisterCallback`, `CbsDatabase`, `CbsConditions`,
  `matcherArg`).
- `shared/cbs/evaluator.ts`: the parse loop, block statements, and matcher (module header; `createCbsEvaluator`,
  `CbsHost`, `CbsParseArg` `callStack`, `risuEscape`/`risuUnescape`, `isCbsPlainText`).
- `shared/cbs/historyProof.ts`: `isCbsHistoryFree`.
- `shared/cbs/limits.ts`: cooperative evaluation limits (module header; `CbsLimits`, `CbsLimitError`, `CbsLimitReason`,
  `DEFAULT_CBS_MAX_WORK`, `enterCbsParse`/`leaveCbsParse`, `spendCbsWork`, `replaceAllBound`).
- `shared/cbs/calc.ts`: the `{{? ...}}` and trigger calculator (`calcString`, `CalcVariables`);
  `src/ts/process/infunctions.ts` adapts it to the tab, and `server/src/jobs/cbsHost.ts` to the server.

### Client host and renderer

- `src/ts/parser/parser.svelte.ts`: the client host of the evaluator and the renderer (module header; `risuChatParser`,
  `risuChatParserScoped`, `risuChatParserForDisplay`, `CLIENT_CBS_LIMITS`, `ParseMarkdown`,
  `renderMarkdown`/`renderHighlightableMarkdown`, `trimMarkdown`, `trimMarkdownSharingStyles`, `parseMarkdownSafe`;
  assets: `parseAdditionalAssets`, `assetRegex`, `resetAssetsCache`, `syncAssetsCache`, `getClosestMatch`,
  `getDistance`).
- `src/ts/parser/chatStyles.ts`: the chat screen's shared row stylesheets (module header; `ChatStyleRegistry`,
  `ChatStyle`, `setChatStyleRegistry`/`getChatStyleRegistry`); `src/lib/ChatScreens/ChatRowStyles.svelte` holds a row's
  uses by value, so an equal re-render keeps them. See [Shared styles](#shared-styles).
- `src/ts/parser/streamingRender.ts`: append-only reuse of a streaming row's settled blocks (module header;
  `stableStreamingPrefix`, `StreamingRenderCache`, `StreamingPrePass`). See [Display](#display) for the callers.
- `src/ts/parser/assetSearch.ts`: the bounded asset-name distance (`boundedDistance`) and
  `src/lib/ChatScreens/ChatBody.svelte`'s image prefix scan (`findAssetPrefix`).
- `src/ts/parser/safeHtml.ts`: `escapeHtml` for scalar names and `sanitizeExportHtml`, the final HTML export policy
  shared with `parseMarkdownSafe`.
- `shared/cssImportPolicy.ts`: CSS import target decoding, hostname normalization and the font allowlist.
  `src/ts/parser/cssImportTrust.svelte.ts` owns session prompts and policy invalidation;
  `src/lib/ChatScreens/CssImportBanner.svelte` offers host approval and session dismissal.
- `src/lib/Playground/PlaygroundSyntax.svelte` runs `risuChatParser` and `src/lib/Playground/PlaygroundParser.svelte`
  runs `ParseMarkdown`.

### Inlays

- `src/ts/parser/parser.svelte.ts` `parseInlayAssets` expands tags using `src/ts/process/files/inlays.ts`
  `getInlayMedia`. See those contracts for media, missing records and [thought signatures](llm-requests.md#flows).
- Audio and video use `getDirectAssetSrc` with a capable controlling worker and `getInlayObjectUrl` otherwise. Keep
  `shared/assetMime.ts` `assetMimeType` shared between `<source>`, the asset response and fallback Blobs. See
  [asset sources](assets.md#asset-sources) for URL lifetime.

### Script transform client

- `src/ts/parser/transformClient.ts`: the tab client of `POST /api/transform` (module header; `captureTransform`,
  `CapturedTransform`, `serverProcessScript`, `rerenderMessage`, `resetTransformEffects`).
- `src/ts/parser/transformResults.ts`: the tab's bounded transform cache and its IndexedDB mirror (module header;
  `getTransformResult`, `replaceTransformResult`, `confirmTransformResult`, `clearTransformResults`,
  `setTransformResultsEpoch`, `stopTransformResultsPersistence`). See [Caches](#caches).
- `src/ts/parser/displayTransformRecovery.svelte.ts`: failed display transforms and their retry rounds (module header;
  `markDisplayTransformFailed`, `markDisplayTransformSucceeded`, `showDisplayTransformSource`,
  `displayTransformRetryRound`). See [Display transform failures](#display-transform-failures).
- `src/lib/ChatScreens/settledRender.svelte.ts`: [the mixed render refresh](#mixed-render-refresh).

### Variables

- `src/ts/parser/chatVar.svelte.ts`: the variable accessors (`getChatVar`/`setChatVar`, `getChatVarOf`/`setChatVarOf`,
  `getGlobalChatVar`/`getGlobalChatVarOf`, `globalToggleDefinitions`).
- `shared/prompt/toggles.ts`: toggle definitions and the global-value resolution (`parseToggleSyntax`, `valueToggles`,
  `toggleDefault`, `resolveGlobalChatVar`).

### Other parsers and editors

- `src/ts/parser/chatML.ts`: the client ChatML splitter (`parseChatML`), used by `src/ts/process/memory/hypav3.ts`;
  prompt-card ChatML uses `server/src/prompt/triggers.ts` `parseChatML` from `server/src/prompt/assemble.ts`.
- `src/ts/parser/partialEdit.ts`: rendered text back to markdown ranges (module header; `findAllOriginalRangesFromText`,
  `findAllOriginalRangesFromHtml`, `replaceRange`, `EDITABLE_BLOCK_SELECTORS`).
- `src/ts/gui/codearea/cbsMonaco.ts`: `registerCBSMonaco`, empty, so `src/lib/Others/MonacoEditor.svelte` has no CBS
  language support.
- `src/lib/ChatScreens/PartialEditController.svelte`: hover and drag-select editing of rendered messages (component
  contract). See [Partial edits](#partial-edits) for the row and draft boundaries.

## Flows

### Evaluation

- The tab's `CLIENT_CBS_LIMITS` and the server's `serverCbsLimits` share `DEFAULT_CBS_MAX_WORK`. The tab allows 2 s per
  top-level parse. Server defaults are 5 s per template and 60 s cumulative per send, command run or transform request.
  See `shared/cbs/limits.ts` for the cooperative checks.
- `risuChatParserForDisplay` localizes `CbsLimitError` for the row and its streaming copy,
  `src/lib/ChatScreens/BackgroundDom.svelte` and `src/lib/Others/PopupEditor.svelte`. The standalone server LLM
  request's `cbs` callback uses `risuChatParserScoped` and reports a parse failure through
  `src/ts/process/request/transport.ts` (`parseInLoadedChat`).

### Display

1. `src/lib/ChatScreens/Chat.svelte` `displaya` runs the row's CBS pre-pass (`displayPrePass`:
   `risuChatParserForDisplay` with `rmVar` and `visualize`).
2. `src/lib/ChatScreens/ChatBody.svelte` `markParsing` captures the transform context and calls `ParseMarkdown` in
   `notrim` mode for the body. It passes one capture and abort signal through rendering, translation and retries. See
   the `ParseMarkdown` contract for asset and Markdown stages,
   [Rendered translation](translation.md#rendered-translation) for translation branches, and the `ChatBody` contract and
   `src/ts/parser/renderErrors.ts` for retryable reads.
3. `ChatBody`'s `shownBody` sanitizes the result (`pruneEmptyBilingualPairs(trimMarkdown(...))`). Under the chat screen
   (`DefaultChatScreen` provides a `ChatStyleRegistry`), a body that holds a `<style>` or `<risu-style>` goes through
   `trimMarkdownSharingStyles` instead: [Shared styles](#shared-styles).

- On a windowed chat `matcherArg.chatID` stays the held offset; the client adds `absoluteChatIndex` and `totalMessages`
  (`chatCoordinates`) and loads the chat (`ensureFullChatLoaded`) before a `displayPrePass` or `ParseMarkdown` style
  that `isCbsHistoryFree` cannot prove.
- While a row streams, `displayPrePass` evaluates only the text after its stable prefix through `StreamingPrePass`,
  keyed by message id, index and name. `markParsing` reuses settled block HTML through `StreamingRenderCache` on the
  `notrim` path when no stored display or bilingual pairing applies and there is no transform or a locked one, since an
  unlocked display script may rewrite earlier blocks. Its context holds the assets, `renderRevision`, the CSS import
  policy version and the image and quote settings; a change resets it. Text that `stableStreamingPrefix` rejects takes
  the full path.

### Display transform

- On a cache miss, the server's first call runs Lua `editDisplay` and the `display` trigger. If tab `editdisplay`
  handlers apply, the tab runs them between calls under the read-only transform context. The server then runs CBS, regex
  scripts and dynamic assets (`server/src/prompt/transform.ts` `runScriptTail`). The translator's browser `edittrans`
  pass is described under [Rendered translation](translation.md#rendered-translation).
- `captureTransform` uses the chat's [display ids](persistence.md#chat-binding). It skips the server stage while the
  chat has no server revision. `Chat.svelte` uses `chatSaveVersion` from `src/ts/storage/chatStore.svelte.ts` to restart
  the render after the first save.
- See the `src/ts/parser/transformClient.ts` header for batching, subscriber cancellation, permit lifetime and the
  failure toast. See [server confirmations](server-generation.md#transform-confirmations) for the first-call answer.
- Two-call transform chunks share the transcript charge and must fit the snapshot and retained-scope budgets; consult
  the [capacity measurement](../reports/measurements/server/transform-snapshot-2026-11-09.md) before changing those
  budgets.
- `ChatBody` opts into provisional text on stored and plain display paths. `serverProcessScript` requires an exact
  cached `editdisplay` message result and a current capture with no unacknowledged work at capture time. Translation
  inputs and auto-translate probes wait for the answer.
- `Chat.svelte` holds a nonempty locked row until release if `isMessageStreamed` is false. `Chats.svelte` sends
  text-only changes and release to the same mounted `Chat`, so a continue keeps its existing body. See
  `ChatBody.svelte`'s `held` contract for abort, loading and `whenRendered` behavior.

### Display transform failures

- A failed `editdisplay` answer records a `transformFailed` diagnostics notice. A current capture with a message id
  registers a retryable failure with `displayTransformRecovery.svelte.ts`. See `sendChunk`, `ownChangeSaved` and the
  `transformClient.ts` header for splitting, permanent failures and the binding retry after a local save.
- When a continuation receives a splittable refusal, `sendChunk` releases its original snapshot and permit before
  sending both halves through the first call again, within the same deadline.
- `Chat.svelte` reports display text and the bilingual source through `showDisplayTransformSource` and retries on
  `displayTransformRetryRound`. See the recovery module for source matching and backoff.
- Recovery registration requires `editdisplay` and a captured message id. Greetings have no captured id. Bookmark
  previews can capture one from the message index, while `Chat.svelte` only subscribes a row with the `messageId` prop
  to retry rounds. `BookmarkList.svelte` supplies `bookmarkMessageId` for editing.

### Mixed render refresh

- An `editdisplay` answer for a captured message marks its render mixed if it began with unacknowledged work or its
  chat's install version moved before the answer, including across the plugin continuation.
- A handed-off answer carries its originating capture's install version: the correction also marks itself mixed if it
  began with unacknowledged work, its install version moved during its asset wait, or the originating and correction
  captures have different install versions. A validated handoff still returns its text without another request; the
  mixed report schedules the settled refresh.
- `ChatBody` reports the newest live render once, after any provisional confirmation/replacement decision; `Chat.svelte`
  registers it with `settledRender.svelte.ts`.
- `Chat.svelte` disposes its `waitForSettledRender` registration on unmount or chat/message change and bumps
  `chatBodyRevision` when it drains. The [chat store](chat-store.md#coupling) supplies the settle inputs. Quarantined,
  deferred and job-blocked writes keep the chat unsettled (`chatHasUnackedWork`).
- This refresh covers the server transform; the browser CBS pre-pass keeps its own reactivity, and rows rendered before
  this window receive no refresh (they update on remount).

### Shared styles

- `trimMarkdownSharingStyles` and the `src/ts/parser/chatStyles.ts` header have the placeholder, ordering, and
  retained-sheet rules. See [Bilingual rendering](translation.md#bilingual-rendering) for pruning order.
- Equal CSS after CBS is scoped once ([Caches](#caches)) and reaches the registry as one `css` string.
- `scopeCss` removes denied and unapproved `@import` nodes, including inside grouping rules. Built-in font hosts and
  selected Korean font paths on jsDelivr remain allowed. Other HTTPS hosts require approval through the chat banner or
  Display → Theme → Custom CSS. `ui.allowedCssImportHosts` stores exact host grants; Ignore only hides the prompt for
  the session. Removing a grant blocks it again. `ChatBody` observes the policy version when preparing both pending and
  settled HTML, updating inline and shared sheets without reloading or remounting rows.
- Retained layer sheets keep the first declaration order of layers. The shared-sheet position still matters for
  conflicts the layer step leaves tied. `scopeCss` sends unsupported `@scope` syntax to the CSS error fallback.
- The registry's hidden container sits at the end of `.default-chat-screen`, after the rows, greeting, `BackgroundDom`,
  suggestions, and plugin panels. Custom-GUI sheets in `Chat.svelte` stay at their row positions.
- `Chats` mounts its rows with its contexts (`getAllContexts`). Without a registry (`BookmarkList`, an `App` sibling,
  and component tests) a row keeps its own `<style>`s.

### Partial edits

- `PartialEditController.svelte` maps rendered selection back to source through `partialEdit.ts`. With a chat and
  message id, `proceedWithEdit` opens a draft through `openPartialEditorDraft`. Remounts release the draft for reuse
  when the same range is selected again. See [Message editors](chat-transcript.md#message-editors) for reply and range
  identity.
- The row's `handlePartialEditSave` cancels the original edit's `save` event when the target is locked. The controller
  keeps the draft on refusal. An original-text save carries the `TextEditExpectation` captured at selection
  ([by-id ops](chat-store.md#by-id-ops)) into `setMessageText`, so an edit of a body that a Continue or candidate switch
  replaced is refused. Translated selections use `savePartialTranslation` for either
  [translation path](translation.md#stored-display-and-edits).
- `Chat.svelte` keys the controller by reply and source text and hides it during a lock or stored bilingual display.

## State

### Variable storage

- Chat variables live in `Chat.scriptstate`; `setChatVarOf` and `setChatVar` use `mergeChatMeta` for
  [single-entry writes](chat-store.md#map-merges). The accessors use the supplied `chatRef` through the host, or the
  selected chat without one. See `shared/cbs/evaluator.ts` for temporary variables and `#func` scope.
- `GLGlobalVariables` holds per-chat overrides. `globalToggleDefinitions` supplies `chatToggleDefinitions` for the
  sidebar and preset operations. Those callers and CBS use `resolveGlobalChatVar` for defaults and lookup order. See
  [Chat toggles](persistence.md#chat-toggles) for stored values and preset writes.

### Caches

- Parser caches: `fileSrcCache` (2,000 entries, oldest inserted first), `scopeCss` (256 entries / 4 MiB),
  `literalStyleSources` (the same bounds), `fenceHighlights` (256 entries / 4 MiB, keyed with the UI language's error
  label), `scopedEvaluators` and the `syncAssetsCache` maps. Controller loss in `src/ts/bootstrap.ts` clears
  `fileSrcCache` through `invalidateFileSrcCache`. `blob:` sources skip `fileSrcCache`: the fallback cache that owns
  them can revoke them. The tab caches inlay URLs in `mediaObjectUrls` in `src/ts/process/files/inlays.ts`.
- `decodeStyleContent` remembers style text with no `{{`, `{#` or `<user>`/`<char>`/`<bot>` in `literalStyleSources` and
  skips CBS for it; other style text is evaluated on every render.
- Scoped CSS entries include blocked host metadata, replayed on cache hits. A changed normalized `allowedCssImportHosts`
  snapshot clears the cache and advances `cssImportPolicyVersion`, including synchronized settings changes. Session
  prompts deduplicate by host and retain at most 20 entries; saved grants cap at 100.
- The server result LRU stores text and emotions (`server/src/prompt/transformCache.ts` `createTransformCache`) under a
  stable key without the chat revision, viewport, browser language, chat variables or global variables. Each entry
  carries a read guard of what its server stages read ([read guards](server-generation.md#transform-read-guards)), so a
  remount after a save, a resize or a new message misses only the rows that read the changed input. See `baseKey`,
  `targetKey` and `cachedResults` in `server/src/prompt/transform.ts`.
  - A message target's `chatIndex` is its absolute transcript index (the held window's `startIndex` plus the local
    offset), so loading an older page or the full hydration before a send keeps every row's key, unless the row's
    browser pre-pass source changes: that pre-pass still runs with the held-array offset (`chatID: idx` in
    `Chat.svelte`), and the key hashes the source.
  - Settings enter the key by `DISPLAY_KIND_CLASSIFICATION` (`server/src/prompt/displayKinds.ts`): `keep` kinds by whole
    revision; `ui` as `language`, `jailbreakToggle` and `dynamicAssetsEditDisplay`; `secrets`, `llmSecrets` and
    `memoryTranslateMedia` only while that flag is on.
  - Modules, presets, personas, model presets and model profiles enter as digests of the records the chat uses (the
    `jobModules` sequence in order, the sent preset and model preset, the main and sub profile, the effective persona)
    plus whether each bound and sent id exists, so editing a record the chat does not use keeps the key.
  - `createDisplayScopeLoader` keeps those inputs in a bounded memo keyed by the scoped revisions and the chat's
    selection fields (`cachedKeyInputs`). A changed scoped revision costs one load, whose own probe then hits under the
    unchanged key; record digests and the chat's `localLore` / `loreOverrides` use stored property order, since CBS
    serializes lore with `JSON.stringify`.
  - The tab's `handlers` value is a fingerprint of its owned display or process hooks
    ([plugin hook entry points](plugin-sandbox.md#hook-entry-points)), so it repeats across reloads.
- Tab transform (`parser/transformResults.ts`): its header has the bounds and eviction, the `transformClient.ts` header
  `knownKey`, `same`, the emotions, and the generation fences.
  - `serverProcessScript` builds the tab identity and the separate batch and operation keys. See `getTransformResult`
    for the exact-source check after hashing.
  - The identity holds the captured message id and absolute transcript index, never the held-array offset.
    `Chats.svelte` captures both per row (`absoluteChatIndex`) and hands them through `Chat.svelte` and
    `ChatBody.svelte` to `captureTransform`; other callers derive the index from `chatWindow` when they capture.
  - Viewport and browser language stay out of the identity but in the batch key and the request, so after a resize the
    entry still matches and sends its `knownKey` when it is eligible (a simple character, or emotions already applied),
    and the server's read guard decides. Provisional text shows only in the tab environment its entry version was last
    confirmed in (`entryEnvironments`, memory only); a hydrated entry adopts the environment of its first observation,
    and a handed-off correction (`provisionalOutcome`) applies only in its request's environment.
  - `resourceClient.ts` clears the entries on a changed epoch (`setResourceEpoch`) and at once on `epochMismatch`;
    [Script transform client](#script-transform-client) has the other resets (`rerenderMessage`,
    `resetTransformEffects`).
  - Message `editdisplay` results with a reload-stable `handlers` value are mirrored in the origin's
    `risu-transform-results` IndexedDB database (no emotions, the same 2,048-entry / 8 MiB bounds in one LRU across tabs
    and epochs). Rows are keyed by `[epoch, identity]`; hydration, Re-render deletions and clears touch only the tab's
    epoch, at most four epochs are kept, and eviction is a clean miss.
  - `setResourceEpoch` starts persistence (`setTransformResultsEpoch`): rows of the same epoch survive a reload, another
    format clears them, and hydration never delays a render or replaces an entry live work has touched. `epochMismatch`,
    an empty epoch or an IndexedDB failure stops persistence and leaves the memory LRU.
  - After a reload the hydrated text shows provisionally and, for `simple` callers, sends `knownKey`; `same` still needs
    a retained [server cache](server-generation.md#transform-confirmations) hit, an unchanged source and absolute
    transcript index.

## Coupling

- The tab calculator uses the selected chat's variables even with a supplied `chatRef`. `risuChatParserScoped` keeps
  that selection and uses the scope's preset defaults. The server calculator reads the job's chat.
- Group-only CBS paths can remain for preserved records. See [Archived groups](characters-modules.md#archived-groups)
  for the tab and generation boundaries and [server limitations](server-generation.md#limitations) for direct display
  transforms.
- `PopupEditor.svelte` passes its session's `readonly` to `MonacoEditor.svelte`. The editor updates `readOnly` on the
  existing instance as the session's write fence changes.
- `stores.svelte.ts` imports `resetTransformEffects` from `transformClient.ts`, which imports the stores back. The
  `ReloadGUIPointer` subscriber in `stores.svelte.ts` skips its first, synchronous call so that loading either module
  first never calls into the other before its bindings exist (`stores.importOrder.test.ts`); keep the module-level reads
  lazy.
- `src/lib/Playground/PlaygroundDocs.svelte` uses `registerCBS` for live function descriptions.

## Invariants

- Before `{@html}`, pass rendered chat Markdown through `trimMarkdown` or `trimMarkdownSharingStyles`. The `notrim` mode
  returns an intermediate result.
- For custom GUI templates, `Chat.svelte` calls `risuChatParser` with `renderMode: "gui"`. The GUI host supplies
  `formatName` to escape the `char`/`bot` and `user` substitutions before the template becomes HTML. Ordinary CBS hosts
  keep raw names. HTML chat exports and rich copy also escape scalar names. Export bodies pass through
  `sanitizeExportHtml` after transformations.
- An aborted render still meets `ChatBody`'s run guards and the `isCurrent` fences.
- A new setting or input that changes rendered HTML must join `ChatBody`'s `streamContext`, and Markdown syntax that
  reaches across blocks must make `stableStreamingPrefix` return `null`; otherwise a streaming row keeps stale settled
  blocks until the stream ends.
- Keep the DOMPurify hooks in `parser.svelte.ts` intact. They apply across the tab, including to class prefixing, links,
  the YouTube embed allowlist and blob media sources. The attribute hooks normalize `rel` and keep blob `src` only on
  their tag allowlist.
- `applyMarkdownToNode` builds its span in the text node's own document, so Markdown inside a parsed (inert) document
  never becomes markup of the live page before it is sanitized.
- `trimPurifyConfig` admits the script attributes and DOMPurify keeps form controls while stripping event handlers and
  `javascript:` values. `Chat.svelte`'s `handleFormTriggerWithin` prevents navigation on every row form submit.
- Both trim functions use `restoreStyles` for encoded and ordinary styles in the sanitized tree. `decodeStyleRule` must
  keep nested rules scoped and preserve the scope on a second trim of translated HTML. CSS import targets are decoded
  before classification: `data:`, other non-HTTPS schemes, relative URLs, credentials, malformed targets and path
  traversal are always stripped without prompting. Built-in CDN path checks use URL-normalized paths and repository or
  package boundaries, never a blanket grant for jsDelivr. User grants match exact normalized DNS hostnames.
- Code that serializes or clones a row (plugins reading `.chattext`, `html-to-image` screenshots, which inline computed
  styles) gets the placeholders without the shared CSS, plus any retained sheets.
- A row whose sheet was removed after a real gap (a `{#key}` reload, a remount) gets a new one. Rows `Chats` trims are
  detached at once but unmounted over the next frames, and keep their sheets until then.
- Plugin continuations run with `PluginCallContext.purpose: "transform"`; the host's write boundary and API results are
  owned by [plugin-sandbox](plugin-sandbox.md#invariants) and the
  [plugin author contract](../plugin-api/hooks.md#read-only-transform-continuations).
- Transform batches key the captured plugin context as well as the server context so purposes, owner lifetimes and job
  parents cannot be borrowed from another call. Job-channel callbacks keep their normal write contract.
- Mutating functions must respect `rmVar` and `runVar`. For example, `setvar` clears the call under `rmVar`, writes only
  with `runVar`, and otherwise leaves the call literal.
- Keep aliases and name normalization compatible. Shared cards use historical spellings.
- Asset maps use the selected character's tuples and `getModuleAssets`, even for a row's `simple` argument. See
  `syncAssetsCache` for lazy rebuild and fallback inputs. Lorebook edits and disabled module asset edits leave the
  parser maps and `ChatBody`'s `imageAssets` intact.
  - `ChatBody` reads module assets before any translation or cache await so a module edit invalidates a render even when
    the parser reads assets after an await.
  - `resetAssetsCache(charAssets, emoAssets, moduleAssets)` keeps its public signature and map shape; an explicit reset
    (including `[]` modules in the golden fixture) wins until live inputs change.
- `parseAdditionalAssets` uses `getClosestMatch` for character additional assets. `ChatBody.svelte` uses
  `findAssetPrefix` with character and module assets and ties its hit/miss memo to that list. Preserve the legacy UTF-16
  distance behavior documented on `boundedDistance`.
- CBS dates use the evaluating host's time zone. `dateTimeFormat` formats month and weekday names in English.
  `metadata::browserlang` and its aliases read the tab language separately.

## Recipes

### Add a CBS function

1. Add an entry in `shared/cbs/registry.ts:registerCBS`: name, callback, aliases, precise `description`. Use only
   injected helpers (a new host read is a new `CBSRegisterArg` field in `shared/cbs/types.ts`, wired in
   `parser.svelte.ts` and `server/src/jobs/cbsHost.ts`). The file is strict-checked by the server `tsc`.
2. Add a test under `src/ts/parser/tests/cbs/` using the `cbs` helper from `lib.ts`.
3. Confirm it appears in Playground → CBS docs.

### Change message display

`Chat.svelte:displaya` or `ChatBody.svelte:markParsing` for call order, and `ParseMarkdown`, `parseAdditionalAssets`,
`renderMarkdown`, or `trimMarkdown` for rendering and security.

### Change variable semantics

`chatVar.svelte.ts` plus the `getvar`/`setvar`/`tempvar`/`getglobalvar` callbacks.

## Tests

Runner, slow-test, and timing rules belong to [test-harness](test-harness.md).

- Parser, rendering, streaming reuse, lazy KaTeX/Highlight.js and tab transform:
  `pnpm --silent test:agent src/ts/parser` (the colocated `streamingRender.test.ts` and `parser.lazyMarkdown.test.ts`
  sit beside `tests/`).
- Server host and limits: `pnpm --silent test:agent server/src/tests/cbs*.test.ts`.
- Server transform:
  `pnpm --silent test:agent server/src/tests/{transform,transformService,transformService.identity,transformBudget,dynamicAssets}.test.ts`.
- Shared toggles: `pnpm --silent test:agent shared/prompt/toggles.test.ts`.
- `src/lib/ChatScreens/Chat.controls.test.ts` exercises GUI name substitutions against ordinary CBS output.
- CSS import policy and live approval: `shared/tests/cssImportPolicy.test.ts`,
  `src/ts/parser/tests/trimMarkdownStyle.test.ts`, `src/lib/ChatScreens/CssImportBanner.svelte.test.ts`,
  `src/lib/ChatScreens/ChatBody.styles.svelte.test.ts`, and
  `src/lib/Setting/Pages/Display/CssImportHosts.svelte.test.ts` cover stripping, cache replay, approval/revocation,
  mounted shared sheets, settings validation and English/Korean key parity.
- Editor component checks (`src/lib/ChatScreens/PartialEditController.test.ts`,
  `src/lib/ChatScreens/tests/PartialEditControllerIme.test.ts`, `src/lib/Others/MonacoEditor.test.ts`) run with the
  [UI checks](ui-theming.md#tests).
- `src/ts/parser/tests/cbs/lib.ts`: the `cbs` helper writes a `{{op::args}}` string; `holdMockedChats` installs fixture
  characters and chats the way boot does.
- Host parity: `server/src/tests/fixtures/cbs-parity.json` holds hand-derived cases pinning the legacy quirks, run
  through the client host (`src/ts/parser/tests/cbs/hostParity.test.ts`) and a Node host
  (`server/src/tests/cbs.test.ts`).
- `server/src/tests/cbsLimitsJobs.test.ts` drives the job channel against a fake provider to check that a CBS budget
  error stops the job at the failing stage.
- `src/ts/parser/tests/transformClient.test.ts` fakes requests and time. It controls binding retry by changing the
  chat's unacknowledged-work state and render locking through `transformReactive.svelte.ts`.
- `src/lib/ChatScreens/Chat.settledRender.svelte.test.ts` holds transform replies to drive cache confirmation, chat
  acknowledgement and whole-reply lock transitions.
- `src/ts/parser/tests/parseMarkdownLifetime.test.ts` stubs `getFileSrc`, `getInlayMedia`, and `serverProcessScript` to
  abort or reject a render between its awaits.
- `e2e`: `pnpm --silent test:agent --e2e e2e/serverTransform.spec.ts e2e/transformGolden.spec.ts`. The golden spec
  compares final browser HTML against `server/src/tests/fixtures/baseline/markdown.json`.
- `slow`: the fresh-process cases of `server/src/tests/cbsLimits.test.ts`.
- `src/ts/parser/tests/chatML.test.ts` has skipped and FIXME cases.
- The browser golden fixture excludes stored inlays and embedding-based dynamic assets. Tab media paths have focused
  coverage in `src/ts/parser/tests/{inlayAssets,parseMarkdownLifetime}.test.ts`. Not directly tested: many registry
  functions and the partial-edit matcher’s anchor, fuzzy and bigram stages.
- Not tested: direct cache-key variation for per-chat `GLGlobalVariables`, context preset/persona ids, greeting index
  and background target kind. Binding refusals and the greeting's retry after a save have separate coverage.

## Known Hazards

### Issues

- Unconfirmed: an additional-asset lookup can hang. `readRenderIO` checks abort around the read. The source-image test
  in `src/ts/parser/tests/assetFuzzy.test.ts` releases its paused `getFileSrc`; it does not cover a lookup that never
  settles. A browser measurement on 2026-11-14 held fallback reads for three asset forms for 11 s. Rows stayed empty
  during the hold and rendered on release. The search of stored content yielded no reproducible hang.
- Unconfirmed: Re-render can visibly replace a row body twice. `e2e/serverTransform.spec.ts` allows up to two targets in
  one request, with a cache bypass only on the first. A browser measurement on 2026-11-14 observed one body replacement
  per click with plain, randomized and interactive content.

### Limitations

- Approved imported stylesheets are loaded by the browser and can affect the whole app; their contents, redirects and
  transitive imports are not fetched or scoped by the parser. The banner and Display domain manager explain this trust
  boundary. Built-in exceptions are limited to dedicated font hosts and selected font repository/package paths.
- `{{// ...}}` stays literal everywhere in rendered and prompt text: `shared/cbs/registry.ts` registers it `doc_only`,
  so the evaluator leaves it. Only lore key matching strips it (`shared/lore/activation.ts`). Decision: client/server
  and upstream parity (`server/src/tests/fixtures/cbs-parity.json`).
- Plugin-private writes and allowed indirect host effects can change opaque handler output without invalidating its
  transform cache entry. See the [host write boundary](plugin-sandbox.md#invariants). Decision: the
  [plugin author contract](../plugin-api/hooks.md#read-only-transform-continuations); a plugin-side "re-render me" call
  is to be part of the plugin API design (owner, 2026-11-10).
- The evaluator has quadratic paths in nesting, `#each` and `filter`. The cooperative budget bounds total work across
  branches of a `call::` fan-out, while the call stack limit bounds nesting. A budget error terminates server jobs that
  hit it. Decision: the limits are policy (`server/src/jobs/cbsHost.ts`); the `call::` trade-off is pinned in
  `server/src/tests/cbsCallDepth.test.ts`.
- On a chat switch, already-dispatched chunks can finish before row unmount cancels their last subscribers. See the
  permit rules in `transformClient.ts`. Decision: Found Issues Decisions (owner, 2026-11-08),
  [measurement](../reports/measurements/client/render-work-budget-2026-11-05.md#acceptance-after-slices-14).
- A chat write the render does not read still moves the chat revision, which rows that read the transcript or a clock or
  random value are guarded on: with `useAutoSuggestions` on, a suggestion save (`Suggestion.svelte`, `setChatMeta`)
  re-renders those rows on the next visit, and a `{{random}}` row can change. Decision: Found Issues Decisions (owner,
  2026-11-08).
- When whole-chunk cancellation aborts a chunk's first `/api/transform` call (`postOnce`, `transformClient.ts`) before
  its headers arrive, `snapshotGone` stays `true` and the chunk releases its permit at once, though the server may have
  stored the snapshot: it lives until its 30 s TTL and counts toward `MAX_TRANSFORM_SNAPSHOTS_PER_CLIENT`, so the next
  chunk can evict a live one (`SnapshotExpired`, a raw row, one retry round). Decision: Implementation Audit Fixes R4
  (2026-11-06), to avoid holding a permit 30 s on every scroll-away abort.
- A Re-render's cache bypass (`noCacheNext`) is consumed when its operation is created. A `cancelled` settlement
  restores it, including departures in a surviving chunk (`transformClient.ts` `restoreBypass`, `departed`, `settle`).
  Before that settlement a same-input replacement can send `noCache: false` and read the old server cache. Decision:
  excluded as an edge (2026-11-05),
  [RW3](../reports/audits/finished-plans/render-work-budget-2026-11-05.md#rw3--a-departed-forced-refresh-can-leave-its-replacement-using-the-old-server-cache).
- A permanent display failure is not remembered: when another target of the same row fails transiently (a legacy
  rendered translation's paragraph beside an oversized original), that row's retry round rerenders it whole, so the
  permanent target is requested and its toast shown again every round. A fix would remember terminal outcomes per
  target. Decision: owner, 2026-11-10 (known-issues review): per-target terminal outcomes are not worth their lifecycle
  state.
- A request of the old source still in flight when its message is edited can fail after the edited source renders. The
  failure is recorded against the source shown then, so its retry round rerenders the edited row once (typed form input
  included). The capture carries no shown source to fence it. Decision: owner, 2026-11-10 (known-issues review): one
  extra rerender is accepted.
- The transform's invalidation guarantee does not cover inlay records or file existence read by Lua
  `getCharacterImage`/`getPersonaImage`; those inputs are not keyed. Decision: owner, 2026-11-10 (known-issues review):
  a media revision in the key waits for a card that needs it.
- A `{{random}}` or clock row may change when it remounts after its chat changed. After eviction or Re-render elsewhere,
  a random/clock/plugin row can be refilled with different text under the same key, and `same` can still confirm the
  tab's older text: the key names inputs, not output. Decision: owner, 2026-11-10 (known-issues review): upstream
  re-evaluates these on every render too.
- The transform result mirror in IndexedDB keeps a deleted message's text until the budget evicts it or the epoch
  changes; only a Re-render deletes a message's rows. A full answer another tab received before this tab's Re-render can
  still be written after it and return on a later reload (the Re-render generation is per tab); another Re-render
  recovers. Decision: Transform Cache Stability plan, slice 5 (2026-12-03): a cross-tab generation would need a shared
  clock or tombstones for a rare stale display.
- Resize and rotation do not re-render rows; the new viewport takes effect on the next remount. Decision: owner,
  2026-11-10 (known-issues review): the next remount is enough.
- A pre-pass reads only held rows while `ensureFullChatLoaded` is refused, as `edittrans` `cbs`, GUI, background and
  editor-estimate parses always do. Decision: phase 2 plan Q2 (2026-12-03).
- A transform entry hydrated from IndexedDB does not record the viewport or language it was rendered in: after a reload
  in another window size or language, a row whose server stages read them shows its stored text provisionally until the
  answer replaces it. Decision: runtime seam remediation plan, slice 4 (2026-12-03): the first observation adopts the
  tab's environment so reload provisional display keeps working; an in-tab change withholds it.
- A [permanent display failure](#display-transform-failures) is not retried when only the stored data shrinks: a
  transcript or character trimmed under the limit renders the row on its next mount or a Re-render, not on its own.
  Decision: owner, 2026-11-10 (known-issues review): a fix needs its own invalidation of the remembered failure when
  stored data shrinks (the per-target outcomes of the toast entry above would not clear it).
- A script whose output size varies (`{{random}}`, a clock) can fail the head limit once and fit on the next run; it is
  still marked permanent. Decision: owner, 2026-11-10 (known-issues review).
- A screenshot taken while a provisional display awaits a replacing answer can capture the cached text:
  `ChatBody.svelte`'s `whenRendered` waits for current parses and auto-translation, not the transform confirmation.
  Decision: owner, 2026-11-10 (known-issues review).

### Gotchas

- A CSS-only change to a shared sheet does not mutate the row's DOM, so `Chats` does not re-observe a `.far` row. Its
  remembered `contain-intrinsic-block-size` updates when the row renders near the viewport through
  `content-visibility: auto`.
- KaTeX and Highlight.js load on first use. The async renderers (`ParseMarkdown`, `postTranslationParse`) await KaTeX
  when the text has `$$`, but the synchronous `parseMarkdownSafe` and `applyMarkdownToNode` leave `$$...$$` as written
  until some render has loaded it; they only start the load.
- See the `date`, `time`, and `lastmessage` registrations in `shared/cbs/registry.ts` for legacy output formats.
