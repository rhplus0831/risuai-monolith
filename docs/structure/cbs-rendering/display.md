# Message Rendering, Styles, Inlays, and Partial Edits

## Scope

Owns the tab’s Markdown, sanitized HTML, scoped CSS, rendered assets and inlays, code-fence highlighting, and partial
edits.

## Files

### Client host and renderer

- `src/ts/parser/parser.svelte.ts`: the client host of the evaluator and the renderer (module header; `risuChatParser`,
  `risuChatParserScoped`, `risuChatParserForDisplay`, `isDisplayCbsHistoryFree`, `CLIENT_CBS_LIMITS`, `ParseMarkdown`,
  `renderMarkdown`/`renderHighlightableMarkdown`, `trimMarkdown`, `trimMarkdownSharingStyles`, `parseMarkdownSafe`,
  `parseOnboardingHTML`; assets: `parseAdditionalAssets`, `assetRegex`, `resetAssetsCache`, `syncAssetsCache`,
  `getClosestMatch`).
- `parseOnboardingHTML` uses `onboardingPurifyConfig` (adding only the four onboarding binding attributes), scopes
  `<style>` to `.chattext`, filters `@import` hosts, closes remote media, and returns `""` while `SafeModeStore` is
  active.
- `src/ts/parser/chatStyles.ts`: the chat screen's shared row stylesheets (module header; `ChatStyleRegistry`,
  `ChatStyle`, `setChatStyleRegistry`/`getChatStyleRegistry`); `src/lib/ChatScreens/ChatRowStyles.svelte` holds a row's
  uses by value, so an equal re-render keeps them. See [Shared styles](#shared-styles).
- `src/ts/parser/streamingRender.ts`: append-only reuse of a streaming row's settled blocks (module header;
  `stableStreamingPrefix`, `StreamingRenderCache`, `StreamingPrePass`). See [Display](#display) for the callers.
- `src/ts/parser/assetSearch.ts`: the bounded asset-name distance (`boundedDistance`) and
  `src/lib/ChatScreens/ChatBody.svelte`'s image prefix scan (`findAssetPrefix`).
- `src/ts/parser/safeHtml.ts` provides `parseGuiHtml`, `drawnGuiHtml` and `guiHtmlStyles` for GUI templates,
  `escapeHtml` for scalar names and `sanitizeExportHtml` for exports and `parseMarkdownSafe`.
- `src/ts/parser/chatStyleSyntax.ts`: `replaceStyleBlocks` scans style tags for Markdown encoding, render reuse checks,
  and [translation placeholders](../translation.md#llm-translation). `cssAddresses` finds the addresses in CSS text, cut
  as a browser's tokenizer cuts it. `withoutBackgroundUrls` and `scopeCss` use it to strip declarations that load an
  image (including inside keyframes) for Hide All Images. `checkCssStatementStrings` checks string termination in
  `@import`, `@charset` and `@namespace` case-insensitively before the CSS parser runs. Unfinished strings take the CSS
  error fallback.
- `shared/cssImportPolicy.ts`: CSS import target decoding, hostname normalization and the font allowlist.
  `src/ts/parser/cssImportTrust.svelte.ts` owns session prompts and policy invalidation;
  `src/lib/ChatScreens/CssImportBanner.svelte` offers session dismissal and opens the dialog that approves a host.
- `src/ts/parser/remoteMedia.ts` closes the media addresses of other servers in rendered content and opens them again.
  `remoteCssAddresses` lists those in CSS that nothing closes, for [plugin saves](../plugin-data-access.md#writes).
  `src/ts/parser/remoteMediaTrust.svelte.ts` reads and stores the answers (`remoteMedia` on the character or group).
  `src/lib/ChatScreens/RemoteMediaBanner.svelte` refuses or opens the dialog. A card can cover and reword both bars, so
  only the [dialog about servers](../ui-theming.md#dialogs-popovers-and-portals) may let one in.
- `src/lib/Playground/PlaygroundSyntax.svelte` runs `risuChatParser` with `consistantChar` (fixed names).
  `src/lib/Playground/PlaygroundParser.svelte` runs `ParseMarkdown` with no character or display scripts.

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

1. `src/lib/ChatScreens/Chat.svelte` runs the row's CBS pre-pass through `displaya` → `displayPrePass` →
   `risuChatParserForDisplay` with `rmVar` and `visualize`. [Strong streaming](#windowed-and-streaming-rows) shows raw
   untranslated text. The stored bilingual source and copying a raw stream still use the pre-pass.
2. In `src/lib/ChatScreens/ChatBody.svelte`, `markParsing` passes one transform capture and abort signal through
   rendering, [translation](../translation.md#rendered-translation) and retries. See the `ChatBody` header and
   `src/ts/parser/renderErrors.ts` for retryable reads.
3. `ParseMarkdown` prepares assets, the [display transform](transforms.md#display-transform) and inlays before
   `ChatBody` checks `finishedRows`. A hit can skip formatting and sanitizing only with matching inputs and
   `displayCbsReady` for both pre-passes. See [Caches](#caches).
4. On a miss, `formatPreparedMarkdown` handles thoughts, tools and styles and renders Markdown in `normal` and `notrim`
   modes. `pretranslate` sanitizes but keeps styles encoded through the translation. Only `notrim` defers sanitizing to
   `shownBody`, which calls `trimMarkdown` before bilingual pruning or `trimMarkdownSharingStyles` for a `<style>` or
   `<risu-style>` under a [`ChatStyleRegistry`](#shared-styles).

### Windowed and streaming rows

- `matcherArg.chatID` indexes held rows. The client reads missing `absoluteChatIndex` and `totalMessages` on demand
  ([`chatCoordinates`](../chat-store.md#selection)). When `isCbsHistoryFree` cannot prove the row safe, `displayPrePass`
  requests `ensureFullChatLoaded`, then resolves the local index again by message ID. A refused read uses held rows.
  Retries wait for a change in work or window state and an idle chat.
- `ParseMarkdown` checks styles separately for the selected chat, even in `notrim`. `loadStyleHistory` shares the read
  across rows and defers it while this tab streams into the chat or has unacknowledged work. `onStyleHistoryLoaded`
  refreshes affected mounted rows when history arrives.
- `StreamingPrePass` reuses a stable text prefix. `StreamingRenderCache` reuses settled block HTML on the `notrim` path
  without a shown stored translation or bilingual pairing, provided the transform is absent or locked. An unlocked
  script can rewrite earlier blocks. Changes to `streamContext` reset reuse. Text rejected by `stableStreamingPrefix`
  takes the full path.

### Shared styles

- `trimMarkdownSharingStyles` and the `src/ts/parser/chatStyles.ts` header define placeholders, order and retained
  sheets. See [Bilingual rendering](../translation.md#bilingual-rendering) for pruning order.
- Equal CSS after CBS shares a [scoping cache](#caches). Sharing the sheet also requires equal sanitized attributes.
- `scopeCss` keeps every rule below `.chattext`. `confineCss` reads the finished text as a browser does and drops the
  whole style if css-tools cut it elsewhere and left a rule without the scope or overlooked an at-rule it does not know,
  such as `@property`. It also takes the name off a `@font-face` that uses one of the app's own font names
  (`--risu-font-family`), as such a font would redraw the app's words. The same goes for `system-ui` and `sans-serif`,
  which WebKit (Safari) looks for among the page's fonts, too.
- `scopeCss` removes denied and unapproved `@import` nodes, including inside grouping rules. Built-in font hosts and
  selected Korean font paths on jsDelivr remain allowed. Other HTTPS hosts require approval through the chat banner or
  Display → Theme → Custom CSS. `ui.allowedCssImportHosts` stores exact host grants; Ignore only hides the prompt for
  the session. Removing a grant blocks it again. A policy change re-prepares only rows whose render saw a style or
  `@import`.
- Retained layer sheets keep the first declaration order of layers. The shared-sheet position still matters for
  conflicts the layer step leaves tied. `scopeCss` sends unsupported `@scope` syntax to the CSS error fallback.
- The registry sits at the end of `.default-chat-screen`, after rows, greeting, `BackgroundDom`, suggestions and plugin
  panels. Custom GUI sheets stay in the row.
- `Chats` passes the registry through `getAllContexts`. Rows outside it (`BookmarkList`, component tests) keep their own
  styles.

### Partial edits

- With chat and message IDs, `PartialEditController.svelte`'s `proceedWithEdit` calls `openPartialEditorDraft`.
  Selecting the same range after remount reuses the draft. See [Message editors](../chat-transcript.md#message-editors).
- `blockText` reads hovered blocks in place to avoid reloading media. Both block and drag selections use the first
  successful match stage in `partialEdit.ts`. The controller proceeds for one match or exactly one at or above `0.95`
  confidence. It offers a chooser for other multiple matches.
- After exact matches, anchor pairing bounds spans (`maxSpanLen`), rejects blank-line crossings for single-line
  selections, checks interior text (`stripInlineMarkup`, `bigramSimilarity` and CBS precision), caps confidence below
  `0.95` and removes overlaps.
- Fuzzy matching allows up to 500 normalized UTF-16 units (`boundedDistance`, `d <= maxDist`, where
  `maxDist = Math.min(CUTOFF, threshold)`). Bigram matching reuses the selection profile up to 2,000 units. Both
  matchers take `edit` or `delete`. Only a block's deletion extends approximate ranges toward line boundaries: a dragged
  passage is matched with `edit` for both actions. The delete question shows the whole range unless the match is exact.
- The row's `handlePartialEditSave` cancels `save` for a locked original, keeping the draft open. Otherwise the
  controller closes on dispatch. `setMessageText` receives the `TextEditExpectation` of the whole message as the window
  opened on it, also for a kept draft. The [by-ID write](../chat-store.md#by-id-ops) is optimistic. The server rejects a
  base or candidate that changed since. Translated selections use `savePartialTranslation` for either
  [translation path](../translation.md#stored-display-and-edits).
- All mounted controllers share one `document` listener per event type through `register` in the component's module
  script, which passes an event only to the row owning its target and the rows showing a button. Add pointer, scroll or
  selection handling there, since a listener per row repeats its work for every row near the viewport.
- `Chat.svelte` keys the controller by reply and source text and hides it during a lock or stored bilingual display.

## State

### Caches

- `scopeCss`, `literalStyleSources` and `fenceHighlights` each keep up to 256 entries / 4 MiB. `scopeCss` keys include
  `hideAllImages` and, for sheets with fonts, the app's own font; fence keys include the UI language's error label.
  `closedSheets` keeps up to 4 MB of large sheets with their addresses closed. See [CBS state](runtime.md#state) for
  `scopedEvaluators`.
- `fileSrcCache` evicts the oldest insertion past 2,000 entries. Controller loss in `src/ts/bootstrap.ts` clears
  `fileSrcCache` through `invalidateFileSrcCache`. `blob:` sources skip `fileSrcCache`: the fallback cache that owns
  them can revoke them. The tab caches inlay URLs in `mediaObjectUrls` in `src/ts/process/files/inlays.ts`.
- `ChatBody.svelte`'s `finishedRows` keeps sanitized row HTML and style descriptors across remounts
  ([message row](../chat-transcript.md#message-row)); its module header has the bounds, key, admission and bypass rules.
- `decodeStyleContent` skips CBS for style text without CBS syntax, cached in `literalStyleSources`; other style text is
  evaluated on every render, or left as it is and uncached with `literalStyles`. It repeats the `isCbsPlainText` check
  inline, so change both together.
- Scoped CSS entries include blocked host metadata, replayed on cache hits. A changed normalized `allowedCssImportHosts`
  snapshot clears the cache and advances `cssImportPolicyVersion`, including synchronized settings changes. Session
  prompts deduplicate by host and retain at most 20 entries; saved grants cap at 100.

## Coupling

- See [popup editors](../ui-theming.md#dialogs-popovers-and-portals) for Monaco and the session's write fence.
- [CBS evaluation](runtime.md#evaluation) owns parse limits and the behavior when a display pre-pass hits one.
- [Chat transcript](../chat-transcript.md#message-row) owns row lifetimes. [Translation](../translation.md) owns
  bilingual sentence grouping and translated HTML. The [transform client](transforms.md#script-transform-client) owns
  the server display stage.

## Invariants

- Before `{@html}`, pass rendered chat Markdown through `trimMarkdown` or `trimMarkdownSharingStyles`. The `notrim` mode
  returns an intermediate result.
- Both trim functions close the media of other servers, because a macro, script or model can put private text into an
  address. `finishedRows` can show a body for another character, so it stays closed there and opens only in the page.
  Never store or send the closed form: `notrim` and `pretranslate` output, which translators get, is not closed.
- Render creator notes, Realm listings and the hub notice with `literalStyles`. It leaves macros in their CSS as text:
  an evaluated one can put the persona or chat messages into a `url()`. So the media of listings and the notice stay
  open. A plugin can write a card's notes, so in a chat (`chaId` of `MultiLangDisplay.svelte`) their media are closed
  and asked about like a row's.
- For custom GUI templates, `Chat.svelte` calls `risuChatParser` with `guiStyles`. `parseGuiHtml` keeps the owner's tags
  and the pieces of their CSS separate while evaluating CBS, then escapes the result once. Blocks can select and repeat
  both. Text, classes and links can use substitutions. A value, an entry of a loop and an argument of a function are
  text there ([`plainValues`](runtime.md#invariants)). Ordinary CBS keeps raw values. HTML chat exports and rich copy
  escape scalar names. Export bodies pass through `sanitizeExportHtml` after transformations.
- In the CSS of a GUI template a macro gives a value and no structure. `fillCss` fits it to the token around it:
  numbers, names, colors, plain quoted texts and lists of them in a declaration, one name or number in a selector or a
  condition, any text in a string. It names no function or at-rule. What does not fit is left out, and a rule whose
  selector or condition needs it applies to nothing. A tag that CBS leaves as text, such as a comment or an else in an
  `{{#if}}`, stands there as `{{}}`, which browsers read as they read the tag in RisuAI. A style with CSS from a
  `{{#func}}` is left out.
- `drawnGuiHtml` draws no CSS of a GUI template but that of `guiHtmlStyles`, which reads the text of the template alone,
  and what `parseGuiHtml` has made of it. A block can cut a tag in two and so make a style of the text behind it, and
  browsers read `noscript` or `select` differently. So one device can judge a
  [plugin's save](../plugin-data-access.md#writes) for all of them.
- In a style with CBS an address loads only if the same address stands whole between the tags, in the same kind of place
  (`@import` or not). `judgedCssAddresses` names these for the gate and for the question before a plugin's save. Keep it
  the only reader for both, or something loads that no question named.
- `{{codeblock::lang::code}}` must evaluate to readable text, because a send stores evaluated messages and prompts carry
  them. `shared/cbs/registry.ts` therefore writes the code entity-escaped inside a `pre-hljs-placeholder` tag.
  `renderHighlightableMarkdown` takes that body out of the source before Markdown can rewrite it (`renderCarryingCode`),
  decodes it (`decodeCodeBody`) and escapes it once for display. Change the registry's escapes and `decodeCodeBody`
  together, and keep text stored earlier decodable.
- An aborted render still meets `ChatBody`'s run guards and the `isCurrent` fences.
- A new setting or input that changes rendered HTML must join `ChatBody`'s `streamContext`, and Markdown syntax that
  reaches across blocks must make `stableStreamingPrefix` return `null`; otherwise a streaming row keeps stale settled
  blocks until the stream ends.
- Keep the DOMPurify hooks in `parser.svelte.ts` intact (class prefixing, links, YouTube embeds, blob `src` allowlist,
  `rel` normalization, and `hideAllImages`: `<img src>`, `srcset`/`imagesrcset`, `poster`, `background`, SVG
  `image`/`feImage` `href`/`xlink:href`, and `source` in `imageCBS`).
- `applyMarkdownToNode` builds its span in the text node's own document, so Markdown inside a parsed (inert) document
  never becomes markup of the live page before it is sanitized.
- `trimPurifyConfig` admits the script attributes and DOMPurify keeps form controls while stripping event handlers and
  `javascript:` values. `src/App.svelte` cancels every form submit in the document except `method="dialog"`, so no form
  sends its fields or leaves the app. A row's form still reaches `Chat.svelte`'s `handleFormTriggerWithin`.
- Both trim functions use `restoreStyles` for encoded and ordinary styles in the sanitized tree. `decodeStyleRule` must
  keep nested rules scoped and preserve the scope on a second trim of translated HTML. CSS import targets are decoded
  before classification: `data:`, other non-HTTPS schemes, relative URLs, credentials, malformed targets and path
  traversal are always stripped without prompting. Built-in CDN path checks use URL-normalized paths and repository or
  package boundaries, never a blanket grant for jsDelivr. User grants match exact normalized DNS hostnames.
- `restoreStyles` preserves SVG and MathML namespaces with `createElementNS` so `innerHTML` escapes `<` and `&` in their
  style text. `trimMarkdownSharingStyles` keeps those `<style>` elements inline.
- Code that serializes or clones a row (plugins reading `.chattext`, `html-to-image` screenshots, which inline computed
  styles) gets the placeholders without the shared CSS, plus any retained sheets.
- A row whose sheet was removed after a real gap (a `{#key}` reload, a remount) gets a new one. Rows `Chats` trims are
  detached at once but unmounted over the next frames, and keep their sheets until then.
- Exact asset maps and `ChatBody`'s `imageAssets` use the open chat's `effectiveCharacter()` (including a pinned card)
  and `getModuleAssets`, even for a row's `simple` argument. Lorebook edits and disabled module asset edits leave both
  intact. See `syncAssetsCache` for lazy rebuild and fallback inputs.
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
- `src/lib/ChatScreens/Chat.controls.test.ts` exercises GUI name substitutions against ordinary CBS output, and what
  macros, loops and functions give in a GUI template and its CSS.
- `shared/tests/cssImportPolicy.test.ts`, `src/ts/parser/tests/trimMarkdown{Style,SharingStyles}.test.ts`,
  `src/lib/ChatScreens/{CssImportBanner,ChatBody.styles}.svelte.test.ts` and
  `src/lib/Setting/Pages/Display/CssImportHosts.svelte.test.ts` cover SVG namespaces, HTML escaping, `@import`
  stripping, cache replay, approval, mounted sheets and English/Korean key parity.
- Cache replay tests use `resetCssImportTrustState` to clear pending and dismissed prompts while keeping the saved
  grants, policy version, scoped CSS and finished rows intact.
- Editor component checks (`src/lib/ChatScreens/PartialEditController.test.ts` and
  `src/lib/ChatScreens/tests/PartialEditControllerIme.test.ts`) run with the [UI checks](../ui-theming.md#tests).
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
