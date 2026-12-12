# Message Rendering, Styles, Inlays, and Partial Edits

## Scope

Owns the tab’s Markdown, sanitized HTML, scoped CSS, rendered assets and inlays, code-fence highlighting, and partial
edits.

## Files

### Client host and renderer

- `src/ts/parser/parser.svelte.ts`: the client host of the evaluator and the renderer (module header; `risuChatParser`,
  `risuChatParserScoped`, `risuChatParserForDisplay`, `isDisplayCbsHistoryFree`, `CLIENT_CBS_LIMITS`, `ParseMarkdown`,
  `renderMarkdown`/`renderHighlightableMarkdown`, `trimMarkdown`, `trimMarkdownSharingStyles`, `parseMarkdownSafe`;
  assets: `parseAdditionalAssets`, `assetRegex`, `resetAssetsCache`, `syncAssetsCache`, `getClosestMatch`).
- `src/ts/parser/chatStyles.ts`: the chat screen's shared row stylesheets (module header; `ChatStyleRegistry`,
  `ChatStyle`, `setChatStyleRegistry`/`getChatStyleRegistry`); `src/lib/ChatScreens/ChatRowStyles.svelte` holds a row's
  uses by value, so an equal re-render keeps them. See [Shared styles](#shared-styles).
- `src/ts/parser/streamingRender.ts`: append-only reuse of a streaming row's settled blocks (module header;
  `stableStreamingPrefix`, `StreamingRenderCache`, `StreamingPrePass`). See [Display](#display) for the callers.
- `src/ts/parser/assetSearch.ts`: the bounded asset-name distance (`boundedDistance`) and
  `src/lib/ChatScreens/ChatBody.svelte`'s image prefix scan (`findAssetPrefix`).
- `src/ts/parser/safeHtml.ts`: `escapeHtml` for scalar names and `sanitizeExportHtml`, the final HTML export policy
  shared with `parseMarkdownSafe`.
- `src/ts/parser/chatStyleSyntax.ts`: `replaceStyleBlocks` scans style tags for Markdown encoding, render reuse checks,
  and [translation placeholders](../translation.md#llm-translation). `withoutBackgroundUrls` scans whole inline
  declarations for Hide All Images. `checkCssStatementStrings` checks string termination in `@import`, `@charset` and
  `@namespace` before the CSS parser runs. Unfinished strings take the CSS error fallback.
- `shared/cssImportPolicy.ts`: CSS import target decoding, hostname normalization and the font allowlist.
  `src/ts/parser/cssImportTrust.svelte.ts` owns session prompts and policy invalidation;
  `src/lib/ChatScreens/CssImportBanner.svelte` offers host approval and session dismissal.
- `src/lib/Playground/PlaygroundSyntax.svelte` runs `risuChatParser` and `src/lib/Playground/PlaygroundParser.svelte`
  runs `ParseMarkdown`.

### Inlays

- `src/ts/parser/parser.svelte.ts` `parseInlayAssets` expands tags using `src/ts/process/files/inlays.ts`
  `getInlayMedia`. It reads up to four inlays at once per render and applies results and errors in marker order. See
  those contracts for media, missing records and [thought signatures](../llm-requests.md#provider-responses-and-tools).
- Audio and video use `getDirectAssetSrc` with a capable controlling worker and `getInlayObjectUrl` otherwise. Keep
  `shared/assetMime.ts` `assetMimeType` shared between `<source>`, the asset response and fallback Blobs. See
  [asset sources](../assets.md#asset-sources) for URL lifetime.

### Other parsers and editors

- `src/ts/parser/partialEdit.ts`: rendered text back to markdown ranges (module header; `findAllOriginalRangesFromText`,
  `findAllOriginalRangesFromHtml`, `replaceRange`, `EDITABLE_BLOCK_SELECTORS`).
- `src/lib/ChatScreens/PartialEditController.svelte`: hover and drag-select editing of rendered messages (component
  contract). See [Partial edits](#partial-edits) for the row and draft boundaries.

## Flows

### Display

1. `src/lib/ChatScreens/Chat.svelte` `displaya` runs the row's CBS pre-pass (`displayPrePass`:
   `risuChatParserForDisplay` with `rmVar` and `visualize`).
2. `src/lib/ChatScreens/ChatBody.svelte` `markParsing` captures the transform context and calls `ParseMarkdown` in
   `notrim` mode for the body. It passes one capture and abort signal through rendering, translation and retries. See
   the `ParseMarkdown` contract for asset and Markdown stages,
   [Rendered translation](../translation.md#rendered-translation) for translation branches, and the `ChatBody` contract
   and `src/ts/parser/renderErrors.ts` for retryable reads.
3. `ChatBody`'s `shownBody` sanitizes the result (`trimMarkdown`, then bilingual pruning), or
   `trimMarkdownSharingStyles` for a body with a `<style>` or `<risu-style>` under a `ChatStyleRegistry`
   ([Shared styles](#shared-styles)). Eligible rows reuse it on remount from `finishedRows` (the `ChatBody` header),
   gated by `Chat.svelte`'s `displayCbsReady`.

- On a windowed chat `matcherArg.chatID` stays the held offset. The client reads missing `absoluteChatIndex` and
  `totalMessages` on demand ([`chatCoordinates`](../chat-store.md#selection)) and loads the chat
  (`ensureFullChatLoaded`) before a `displayPrePass` or `ParseMarkdown` style that `isCbsHistoryFree` cannot prove. A
  style uses held rows while this tab streams into the chat or has unacknowledged work. Mounted rows refresh after the
  deferred read succeeds.
- While a row streams, `displayPrePass` evaluates only the text after its stable prefix through `StreamingPrePass`,
  keyed by message id, index and name. `markParsing` reuses settled block HTML through `StreamingRenderCache` on the
  `notrim` path when no stored display or bilingual pairing applies and there is no transform or a locked one, since an
  unlocked display script may rewrite earlier blocks. Changed `streamContext` inputs reset it. Text that
  `stableStreamingPrefix` rejects takes the full path.

### Shared styles

- `trimMarkdownSharingStyles` and the `src/ts/parser/chatStyles.ts` header have the placeholder, ordering, and
  retained-sheet rules; foreign-namespace `<style>` elements (SVG/MathML) stay inline rather than hoisting into HTML
  `ChatStyle` buckets. See [Bilingual rendering](../translation.md#bilingual-rendering) for pruning order.
- Equal CSS after CBS is scoped once ([Caches](#caches)) and reaches the registry as one `css` string.
- `scopeCss` removes denied and unapproved `@import` nodes, including inside grouping rules. Built-in font hosts and
  selected Korean font paths on jsDelivr remain allowed. Other HTTPS hosts require approval through the chat banner or
  Display → Theme → Custom CSS. `ui.allowedCssImportHosts` stores exact host grants; Ignore only hides the prompt for
  the session. Removing a grant blocks it again. A policy change re-prepares only rows whose render saw a style or
  `@import`.
- Retained layer sheets keep the first declaration order of layers. The shared-sheet position still matters for
  conflicts the layer step leaves tied. `scopeCss` sends unsupported `@scope` syntax to the CSS error fallback.
- The registry's hidden container sits at the end of `.default-chat-screen`, after the rows, greeting, `BackgroundDom`,
  suggestions, and plugin panels. Custom-GUI sheets in `Chat.svelte` stay at their row positions.
- `Chats` mounts its rows with its contexts (`getAllContexts`). Without a registry (`BookmarkList`, an `App` sibling,
  and component tests) a row keeps its own `<style>`s.

### Partial edits

- `PartialEditController.svelte` maps rendered selection back to source through `partialEdit.ts`. With a chat and
  message id, `proceedWithEdit` opens a draft through `openPartialEditorDraft`. Remounts release the draft for reuse
  when the same range is selected again. See [Message editors](../chat-transcript.md#message-editors) for reply and
  range identity.
- In `partialEdit.ts`, Stage 2 anchor pairing bounds span length (`maxSpanLen`), rejects blank-line crossings for
  single-paragraph selections, checks interior similarity (`stripInlineMarkup`, `bigramSimilarity`, and CBS macro
  precision), clamps confidence below `0.95`, and deduplicates overlapping spans.
- Stage 3 fuzzy matching uses `boundedDistance` with `maxDist = Math.min(CUTOFF, threshold)` and gates candidates on
  `d <= maxDist`. Stage 4 reuses the selection’s bigram profile. Selections longer than 2,000 normalized UTF-16 units
  need an exact or anchor match. The controller passes `edit` or `delete` to both matchers, and only deletion extends
  fuzzy and bigram matches toward line boundaries.
- The row's `handlePartialEditSave` cancels the original edit's `save` event when the target is locked. The controller
  keeps the draft on refusal. An original-text save carries the `TextEditExpectation` captured at selection
  ([by-id ops](../chat-store.md#by-id-ops)) into `setMessageText`, so an edit of a body that a Continue or candidate
  switch replaced is refused. Translated selections use `savePartialTranslation` for either
  [translation path](../translation.md#stored-display-and-edits).
- `Chat.svelte` keys the controller by reply and source text and hides it during a lock or stored bilingual display.

## State

### Caches

- Parser caches: `fileSrcCache` (2,000 entries, oldest inserted first), `scopeCss` (256 entries / 4 MiB),
  `literalStyleSources` (the same bounds), `fenceHighlights` (256 entries / 4 MiB, keyed with the UI language's error
  label), `scopedEvaluators` and the `syncAssetsCache` maps. Controller loss in `src/ts/bootstrap.ts` clears
  `fileSrcCache` through `invalidateFileSrcCache`. `blob:` sources skip `fileSrcCache`: the fallback cache that owns
  them can revoke them. The tab caches inlay URLs in `mediaObjectUrls` in `src/ts/process/files/inlays.ts`.
- `ChatBody.svelte`'s `finishedRows` keeps sanitized row HTML and style descriptors across remounts
  ([message row](../chat-transcript.md#message-row)); its module header has the bounds, key, admission and bypass rules.
- `decodeStyleContent` skips CBS for style text without CBS syntax, cached in `literalStyleSources`; other style text is
  evaluated on every render. It repeats the `isCbsPlainText` check inline, so change both together.
- Scoped CSS entries include blocked host metadata, replayed on cache hits. A changed normalized `allowedCssImportHosts`
  snapshot clears the cache and advances `cssImportPolicyVersion`, including synchronized settings changes. Session
  prompts deduplicate by host and retain at most 20 entries; saved grants cap at 100.

## Coupling

- `PopupEditor.svelte` passes its session's `readonly` to `MonacoEditor.svelte`. The editor updates `readOnly` on the
  existing instance as the session's write fence changes.
- [CBS evaluation](runtime.md#evaluation) owns parse limits and the behavior when a display pre-pass hits one.

- [Chat transcript](../chat-transcript.md#message-row) owns row lifetimes. [Translation](../translation.md) owns
  bilingual sentence grouping and translated HTML. The [transform client](transforms.md#script-transform-client) owns
  the server display stage.

## Invariants

- Before `{@html}`, pass rendered chat Markdown through `trimMarkdown` or `trimMarkdownSharingStyles`. The `notrim` mode
  returns an intermediate result.
- For custom GUI templates, `Chat.svelte` calls `risuChatParser` with `renderMode: "gui"`. `parseGuiHtml` keeps the
  owner's tags separate while evaluating CBS, then escapes the result once. Blocks can select and repeat elements. Text,
  classes and links can use substitutions. Keep CSS literal in `style` elements and attributes. To select styles with
  CBS, put the condition around the element. Ordinary CBS keeps raw values. HTML chat exports and rich copy escape
  scalar names. Export bodies pass through `sanitizeExportHtml` after transformations.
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
- `restoreStyles` preserves foreign element namespaces (SVG, MathML) via `createElementNS` instead of creating HTML
  `<style>` nodes, so `innerHTML` escapes `<` and `&` in foreign style text instead of emitting raw HTML markup.
  `trimMarkdownSharingStyles` leaves foreign-namespace `<style>` elements inline.
- Code that serializes or clones a row (plugins reading `.chattext`, `html-to-image` screenshots, which inline computed
  styles) gets the placeholders without the shared CSS, plus any retained sheets.
- A row whose sheet was removed after a real gap (a `{#key}` reload, a remount) gets a new one. Rows `Chats` trims are
  detached at once but unmounted over the next frames, and keep their sheets until then.
- Asset maps use the selected character's tuples and `getModuleAssets`, even for a row's `simple` argument. See
  `syncAssetsCache` for lazy rebuild and fallback inputs. Lorebook edits and disabled module asset edits leave the
  parser maps and `ChatBody`'s `imageAssets` intact.
  - `ChatBody` reads module assets before any translation or cache await so a module edit invalidates a render even when
    the parser reads assets after an await.
  - `resetAssetsCache(charAssets, emoAssets, moduleAssets)` keeps its public signature and map shape; an explicit reset
    (including `[]` modules in the golden fixture) wins until live inputs change.
  - Exact maps have no prototype, so names like `constructor` work even without an extension. `assetLookupName` skips
    tuples without a string name and path in exact, fuzzy and image prefix searches.
- `parseAdditionalAssets` uses `getClosestMatch` for character additional assets. `ChatBody.svelte` uses
  `findAssetPrefix` with character and module assets and ties its hit/miss memo to that list. Preserve the legacy UTF-16
  distance behavior documented on `boundedDistance`.

## Recipes

### Change message display

`Chat.svelte:displaya` or `ChatBody.svelte:markParsing` for call order, and `ParseMarkdown`, `parseAdditionalAssets`,
`renderMarkdown`, or `trimMarkdown` for rendering and security.

## Tests

Runner, slow-test, and timing rules belong to [test-harness](../test-harness.md).

- Parser, rendering, streaming reuse, lazy KaTeX/Highlight.js and tab transform:
  `pnpm --silent test:agent src/ts/parser` (the colocated `streamingRender.test.ts` and `parser.lazyMarkdown.test.ts`
  sit beside `tests/`).
- `src/lib/ChatScreens/Chat.controls.test.ts` exercises GUI name substitutions against ordinary CBS output.
- CSS import policy, style namespaces, and live approval: `shared/tests/cssImportPolicy.test.ts`,
  `src/ts/parser/tests/trimMarkdownStyle.test.ts`, `src/ts/parser/tests/trimMarkdownSharingStyles.test.ts`,
  `src/lib/ChatScreens/CssImportBanner.svelte.test.ts`, `src/lib/ChatScreens/ChatBody.styles.svelte.test.ts`, and
  `src/lib/Setting/Pages/Display/CssImportHosts.svelte.test.ts` cover foreign SVG `<style>` namespace preservation and
  HTML escaping, `@import` stripping, cache replay, approval, mounted sheets, and English/Korean key parity.
- Cache replay tests use `resetCssImportTrustState` to clear pending and dismissed prompts while keeping the saved
  grants, policy version, scoped CSS and finished rows intact.
- Editor component checks (`src/lib/ChatScreens/PartialEditController.test.ts`,
  `src/lib/ChatScreens/tests/PartialEditControllerIme.test.ts`, `src/lib/Others/MonacoEditor.test.ts`) run with the
  [UI checks](../ui-theming.md#tests).
- Finished-row reuse: `src/lib/ChatScreens/ChatBody.{assets,styles}.svelte.test.ts`. The windowed pre-pass:
  `Chat.controls.test.ts` under [chat transcript tests](../chat-transcript.md#tests).
- `src/ts/parser/tests/parseMarkdownLifetime.test.ts` stubs `getFileSrc`, `getInlayMedia`, and `serverProcessScript` to
  abort or reject a render between its awaits.

- The [browser golden fixture](transforms.md#tests) excludes stored inlays and embedding-based dynamic assets. Tab media
  paths have focused coverage in `src/ts/parser/tests/{inlayAssets,parseMarkdownLifetime}.test.ts`.
  `src/ts/parser/tests/partialEdit.test.ts` covers occurrences, rendered ruby, anchor pairing, the fuzzy cutoff,
  deletion bounds and bigram refinement at the selection length limit.

## Known Hazards

### Issues

- Unconfirmed: an additional-asset lookup can hang. `readRenderIO` checks abort around the read. The source-image test
  in `src/ts/parser/tests/assetFuzzy.test.ts` releases its paused `getFileSrc`; it does not cover a lookup that never
  settles. A browser measurement on 2026-11-14 held fallback reads for three asset forms for 11 s. Rows stayed empty
  during the hold and rendered on release. The search of stored content yielded no reproducible hang.

### Limitations

- Approved imported stylesheets are loaded by the browser and can affect the whole app; their contents, redirects and
  transitive imports are not fetched or scoped by the parser. The banner and Display domain manager explain this trust
  boundary. Decision: `306487400` (2026-12-02).
- `blob:` or style-CBS rows bypass `finishedRows`, keeping media and dynamic CSS fresh. Decision: Runtime Seam & Cache
  Remediation Q5 (owner, 2026-12-03).
- A pre-pass reads only held rows while `ensureFullChatLoaded` is refused, as `edittrans` `cbs`, GUI, background and
  editor-estimate parses always do. Decision: phase 2 plan Q2 (2026-12-03).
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
- Each `renderMarkdown` call admits up to 64 math blocks, each at most 2,048 UTF-16 units, with 8,192 units shared
  across them. Ordinary formulas allow 128 KaTeX expansions. A formula defining macros costs 16 times its length and
  allows 16 expansions. Definitions containing `#` and over-limit blocks stay in the Markdown source.
