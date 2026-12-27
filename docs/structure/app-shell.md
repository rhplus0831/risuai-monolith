# App Shell

## Scope

This guide covers boot, screen selection, home, URL history, global stores, platform flags, hotkeys and DOM observers.

- For record installation in `loadData` and the save loop, see [resource sync](resource-sync.md#boot-load). See
  [persistence](persistence.md) for record shape and migrations and [network jobs](network-jobs.md) for `globalFetch`.
- Follow [chat screen](chat-screen.md) for layout and composers, [transcript](chat-transcript.md) for rows and
  scrolling, [UI](ui-theming.md) for the sidebar and dialogs, and [global API](global-api.md) for alerts and notices.
- The [server](self-host-server.md#routes) owns the client-route fallback in `server/src/app.ts`.
  [Settings](settings-i18n.md#pages) owns the page numbers.

## Files

### Entry and screens

- `src/main.ts` checks `isNodeServer`. Static pages mount only the English notice in
  `src/lib/Others/NodeServerRequired.svelte`. Server pages start [browser diagnostics](diagnostics.md#browser)
  (collector, opt-in log and traffic meter) before both dynamic imports.
- `src/boot.ts` reads the [boot snapshot](resource-sync.md#boot-cache) while `src/startApp.ts` loads the app. `startApp`
  mounts the root and passes the pending read to `loadData`. In `src/ts/storage/serverAuth.ts`, `ensureAuth` waits for
  mount only to show a password prompt. The [read deadline](resource-sync.md#read-deadlines) starts after sign-in. The
  entry releases its reference to the pending read once the app takes it or the import fails. A stylesheet preload
  listener can otherwise retain the original boot data after records are replaced or deleted.
- `src/App.svelte` documents [screen selection](#screen-selection), overlays, file drops and the keep-alive gesture. Its
  module script uses `lazyComponent` (`src/ts/gui/lazyComponent.svelte.ts`) for settings, the grid, Remote Host,
  `onboardingModalScreen` (`onboardingModalStore`), and many overlays. Its Aurora `$effect` toggles `html.risu-aurora*`
  and runs [`startAuroraArt`](ui-theming.md#theme); the narrow-screen sidebar wrapper carries `risu-sidebar-overlay`.
- `src/ts/keepAliveAudio.ts` `createKeepAliveAudio`: "Keep Session Alive: Via Sound"
  (`settings.ui.keepSessionAlive === "sound"`); its header documents the audio requirements.

### Router

- `src/ts/router/routes.ts`: the route table (pure): `Route`, `formatRoute`, `parseRoute`, `SETTINGS_PAGES`,
  `PLAYGROUND_TOOLS`, `SETTINGS_PAGE_ALIASES`, `settingsPageOf`, `playgroundToolOf`. The only place that maps the
  `SettingsMenuIndex` and `PlaygroundStore` numbers to URLs.
- `src/ts/router/router.svelte.ts`: `startRouter`, `openRoute`, and the history model ([URL routes](#url-routes)):
  `HistoryPort` (`browserHistory` over the Navigation API; a fake in the tests), `RouteState`, `sync`,
  `baseRouteOfState`/`layerRouteOfState`, `applyBase`/`applyLayer`.

### Bootstrap

- `src/ts/bootstrap.ts`: `loadData` ties together [record installation](resource-sync.md#boot-load) and
  [app startup](#boot). See the contracts on `installBootRecords`, `applyFirstBootDefaults`, `registerSw`,
  `maintainCharacters`, and `watchRemoteRecords` for their responsibilities.
- `src/ts/safeBoot.ts`: [Safe boot](#safe-boot) uses `createSafeBoot` and `safeBootOff`. The module header and exported
  stage hooks document the query, attempt record, and settle rules.

### Stores and platform

- `src/ts/stores.svelte.ts`: global UI [state](#state). Its header names its re-exports and import-time effects.
- `src/ts/screenVisibility.ts` (`settingsOpen`, `gridOpenStore`, `bookmarkListOpen`, `memoPanelOpen`, `hypaV3ModalOpen`)
  and `src/ts/popupEditorSession.svelte.ts` (`popUpEditorStore`, `startPopupEditorSession`): direct import paths for
  consumers that need the stores without evaluating `stores.svelte.ts`.
- `src/ts/pageVisibility.svelte.ts` `isPageVisible`, `pageRecoveryVersion`; `src/ts/ime.ts` `isImeComposing`.
- `src/ts/platform.ts`: injected flags (`isNodeServer`, `aiDisclosureEnabled`), device detection (`isMobile`, `isIOS`),
  alert labels (`getRisuEnvironmentLabel`, `getDetailedOSLabel`, `getFallbackOSLabel`), and short labels for handoff
  (`getBrowserName`, `getBrowserOSName`).
- `src/ts/polyfill.ts` installs `safeStructuredClone`, `Buffer` and, when needed, the mobile drag shim. Keep the core-js
  imports in `src/main.ts` after it. `src/vite-env.d.ts` declares the globals, including `userScriptFetch` and
  `__RISU_BUILD__`. `src/types.d.ts` holds `DeepPartial<T>`.

### Hotkeys and observers

- `src/ts/hotkey.ts`: `initHotkey` dispatches keys, `hotkeyMatches` matches stored bindings, and `enabledHotkeys` and
  `activeHotkeys` drive dispatch and `HotkeySettings.svelte` respectively. `changeToPreset` routes Ctrl+1..9 to the tab
  selection even with a chat open. See [chat bindings](chat-metadata.md#chat-binding).
- `shared/hotkeys.ts` `defaultHotkeys`, re-exported by `src/ts/defaulthotkeys.ts` with the `Hotkey` type of
  `shared/settings.ts`. The table hides the stored `toggleVoice` and `webcam` bindings and the `quickSettings` notice.
  Textarea components handle `popupEditor`.
- `focusInput` consumes Space only when the composer takes focus. Home clears the selection, Realm and playground state.
  Previous and next step by name, skipping trash and archived groups but including the playground character. This
  differs from [home recents](#home-screen).
- `src/ts/observer.svelte.ts` `startObserveDom`: the BGM markers (`risu-ctrl`, `BGM_STOP_GRACE_MS`) and the `x-hl-lang`
  code-block context menu.

### Home screen

- `src/lib/UI/MainMenu.svelte` owns home. Its component contract covers the shared pinned-chat projection and the More
  cards (Realm, import and Remote Host). Pins come from `activeChatList`, so a trashed chat stays off home just as it
  does off the sidebar.
- Home shows `v<upstream>/Monolith-<fork>` outside the Realm view. `copyVersion` asks for confirmation before copying
  that line with the build ID and the full commit when available.
- Home enables search in `RecentChatsList`, sets `HOME_RECENT_CHATS_COLLAPSED_LIMIT` and derives badges from the pins'
  status sets. See [recent chats](ui-theming.md#character-catalog-and-recent-chats) for `collectRecentChats` and
  `chatSummaryList` with live previews.
- `src/lib/UI/mainMenuProjection.ts` `collectHomeRecentCharacters` supplies home recents. Follow
  [Archived groups](characters-modules.md#archived-groups) when changing home or the previous/next character hotkeys.
- `src/lib/UI/Title.svelte`: the seasonal logo and mini-game, used only by `MainMenu.svelte`.

## Flows

### Boot

1. `index.html` enters through `main.ts`'s server gate. The [entry](#entry-and-screens) starts both imports after
   diagnostics. Hotkeys start without waiting for the snapshot.
2. `loadData` reads `?safe` before navigation, then follows [Boot load](resource-sync.md#boot-load) through record
   installation, [draft recovery](draft-recovery.md#boot-recovery), worker setup, and maintenance. A failed server
   snapshot read stops boot with an alert. See [Boot cache](resource-sync.md#boot-cache) for the server read fallback.
3. After the save adapter and remote-record watchers start, `loadData` calls `characterURLImport` without awaiting it.
   The import captures the link parameters before the router strips them and can await a save acknowledgement. Boot
   awaits browser-local migration, starts the feed, then awaits `loadPluginsForBoot`.
4. Boot sets `loadedStore`, starts the safe-boot settle window, then starts the router before notifications, job resume,
   and observers. A Remote Host `page` reload reports the [loader's outcome](network-jobs.md#remote-host-commands)
   through `bootPluginLoadOutcome`, independently of guest startup.

`updateErrorHandling` installs the app's window error alerts during theme setup. It logs all `error` payloads and alerts
only for non-null objects whose `target` is not a `Worker`. Unhandled rejections log and alert the reason.

### Safe boot

Safe boot lets the tab load when plugin startup, custom CSS, or custom GUI HTML breaks the page. See the header in
`src/ts/safeBoot.ts` for the `?safe` forms, attempt counter, and notice.

- `loadData` calls `beginSafeBoot` before navigation, `markSafeBootContentStage` before the theme, and
  `startSafeBootSettleWindow` after `loadedStore`. A failure before the content stage, including a worker init reload,
  leaves the attempt uncounted. The boot catch alerts with `bootErrorWithSafeBootHint`.
- The boot catch and a rejected `loadPluginsForBoot` call `latchSafeBootFailure`. Guest startup reaches the settle
  window through `captureBootGuests`. See [Load and reset](plugin-sandbox.md#load-and-reset) for replacement and
  removal.
- The `plugins` switch follows [Load and reset](plugin-sandbox.md#load-and-reset). The `css` switch sets `SafeModeStore`
  before `updateTextThemeAndCSS`. See the store's contract for the theme and hotkey behavior.
- Safe boot is tab-local. Disabling server-side module, global regex, or Lua work would require a job request flag.

### Screen selection

- Follow the render order in the `App.svelte` contract and the chat branch in
  `src/lib/ChatScreens/DefaultChatScreen.svelte`. The latter lazy-loads `PlaygroundMenu` and links the selected chat
  through `ClosedChatScreen`'s Open most recent chat button.
- Once `hostMode` and `loadedStore` are true, `App` mounts `src/lib/Others/RemoteHostScreen.svelte`. The screen stays
  mounted under the lock. See the component contract for inert layers and the `ondrop` guard for locked drops. Follow
  [Remote host commands](network-jobs.md#remote-host-commands) for the command flow.
- `App.svelte` mounts `MemoPanel.svelte` when `$memoPanelOpen` is true and `selectedChat()` returns the loaded chat. See
  [dialog entry points](ui-theming.md#dialogs-popovers-and-portals). A chat switch or panel teardown clears the flag. A
  source jump with an unsaved card first asks the [editor draft](ui-theming.md#editor-drafts) leave question, then calls
  `setChatOpen(true)`, queues `requestMessageJump` by message id, and closes the panel.
- `OocPanel` and `MessageSearch` mount only after `loadedStore`. The `App.svelte` contract covers why they stay mounted.

### URL routes

See `routes.ts` for the `Route` kinds and canonical paths. The `router.svelte.ts` header and contracts on `sync`,
`applyEntry`, and `normalize` cover how the router mirrors the stores into history and applies boot URLs and `popstate`
back to the stores. Follow [Add a screen or modal](#add-a-screen-or-modal) to add a route.

- `applyBase` checks `canSelectCharacter` before `ensureChat`, so a missing, archived or trashed character goes home
  without a chat being created. It calls `selectChat` before `selectCharacter` and sets `chatOpen` last. On refusal,
  `chatEntry` distinguishes a missing chat (keep the selection) from trash (show the closed chat or playground menu).
- The screen renders settings ahead of the grid. `normalize` closes the grid under settings and uses the same 700 px
  split as the list and page layout in `Settings.svelte`. From that width both select the model page when none is open:
  `normalize` after a store change, and the component after a window resize, which changes no store. Keep the two widths
  equal. The component's own initial selection starts at 900 px. `applyEntry` restores the saved base first so the
  settings page sees the right selected character.
- [Push notifications](network-jobs.md#push-delivery) use `openRoute` after router startup. It accepts only base routes,
  closes settings or the grid and applies the base through the stores. For a `chat` route it also sets
  `ShowLatestMessageStore` so `DefaultChatScreen` goes to the newest message even in an already open chat.
- If the selected character disappears, becomes archived or arrives trashed as a whole record, selection reconciliation
  clears it. A write of `trashTime` alone does not run it, so `removeChar` deselects the character itself. The router
  replaces a base entry naming it and rewrites a layer's saved base, keeping the layer open. See `namesMissingCharacter`
  and `sync`.
- An import that opens settings before router startup leaves the layer open over the boot URL's base. With no underlying
  entry, `startRouter` marks the layer `rootPending`. `startRootInsertion` inserts the base in window capture before app
  handlers on the first user activation, so the same gesture can close to that base.

### Escape order

- Window capture runs first, and `initHotkey`'s listener, installed by `startApp` before any panel mounts, runs ahead of
  the panels. While the [dialog about servers](ui-theming.md#dialogs-popovers-and-portals) is open, `serverDialogKey`
  lets no key past it: the browser works that dialog and closes it on Escape. When `topEscapeOwner()` is the popup
  editor it closes the session as `accept`, except in Remote Host Mode. When it is an alert or progress overlay it
  answers it. Either way, and for any auto-repeated Escape, it stops the event there.
- `topEscapeOwner` (`src/ts/gui/dialogLayers.ts`) ranks the terminal notice first, then the popup editor while no alert
  is up or its parent alert is visible, then alerts, `topBindingLayer()`, the memory modal and the memo panel.
  `PopupEditor` and `StructuredMemoryPanel` act on Escape only when it names them.
- `MemoPanel` and the BTW `InputHookPicker` yield to `doingAlert()`, the terminal notice, `topBindingLayer()`, and IME
  composition. `MemoPanel` also yields to the memory modal and in Remote Host Mode. Closing a memo with an unsaved card
  asks the editor draft leave question.
- The V2 trigger editor takes Escape and its list keys only while `topEscapeOwner()` is null. Escape closes its menu,
  then its palette or form, then the editor. A field in its list view keeps the key.
- Document capture runs before the global hotkey. `PromptDiffModal` yields to `doingAlert()` and the terminal notice.
  `MessageSearch`, `BookmarkList`, and `OocPanel` also yield to `topBindingLayer()`. OOC yields to search and bookmarks
  and acts only on an Escape inside OOC or from the page body.
- The settings search field consumes Escape to clear a nonempty query. The document hotkey handles the remaining cases.
  See `initHotkey` for the text-entry and IME guards, binding layers, repeats, and settings-before-grid order.
  `topBindingLayer` (`src/ts/gui/dialogLayers.ts`) follows the mounts in `App.svelte`. While `editorNavigationBlocked()`
  holds, the document runs no hotkey except an open picker's own shortcut, which closes it. A checkpoint load blocks
  shortcuts until its save, request, and refresh finish. Escape leaves the chat history dialog open while
  `chatHistoryBusy` holds an action.
- In Remote Host Mode `initHotkey` keeps alert Enter and Escape and skips its shortcuts, Ctrl+1..9, layer closes and
  triple-touch quick menu. Panel capture listeners have their own guards. See [Alert dialog keys](#alert-dialog-keys).

### Alert dialog keys

- `src/lib/Others/AlertComp.svelte` takes focus for a shown dialog and keeps the previous focus across queue gaps and
  unmounts. `restoreDialogFocus` restores it once the queue empties if `canRestoreLayerFocus` allows it and focus has
  not moved elsewhere. See [alert helpers](global-api.md#alert-helpers-and-alertcomp) for the queue and UI.
- `initHotkey` feeds `createDialogKeyGate` in window capture. The gate owns the stroke rules. Escape on an alert is
  answered in window capture and goes no further, so it never closes settings or the grid in the same stroke. Enter is
  answered in the document listener, which also stops Escape while a dialog is shown or queued.

## State

- `src/ts/storage/selection.svelte.ts` owns the tab's `selection.characterId` and `selection.chatOpen`. The URL restores
  both on reload. Preset, persona, and lorebook choices use the persistence described by the `Selection` contract.
- `hostMode` is a device preference. A change from another same-origin tab reaches this tab through the storage listener
  in `src/ts/network/preference.ts` `preference`.
- `src/ts/stores.svelte.ts` holds the UI state. See `SettingsMenuIndex` for the page retained across settings close,
  `sideBarStore` and `DynamicGUI` for sidebar layout, and `ReloadGUIPointer` and `ReloadChatPointer` for remount and
  redraw signals. A chat row reads its counter through `chatRowReload`, so one row's bump does not redraw the others.
- Overlay stores include alerts/notices, popups, picker lists, bookmarks, HypaV3, and chat binding. Their mount and key
  order belongs to [UI](ui-theming.md); checkpoint state belongs to [chat store](chat-checkpoints.md#chat-checkpoints).
- Plugin extension stores are `additionalSettingsMenu`, `additionalFloatingActionButtons`, `additionalHamburgerMenu`,
  `additionalChatMenu`, `chatPanelStore`, and `bodyIntercepterStore`.
- `SafeModeStore` is tab-local and never persisted. See its contract and `CustomCSSStore` for their effect on the theme.

## Coupling

- Changes to `stores.svelte.ts` can affect UI, job state, plugins, and resource sync. Use the direct import paths in
  [Stores and platform](#stores-and-platform) when only screen visibility or the popup session is needed.
- Service-worker edits in `bootstrap.ts` also follow [asset capability and cache recovery](assets.md#flows) and the
  [worker probe and signing contract](build-test-platforms.md#direct-assets).
- `src/ts/network/handoff.ts` uses `getBrowserName` and `getBrowserOSName` for its default device name. `AlertComp` uses
  the detailed OS and environment labels for error reports.
- `PopupEditor.svelte` reads its language and literal token-count mode from the session `startPopupEditorSession` opens.
  Request Rules relies on the literal count. The optional `isReadOnly` callback keeps the open editor in sync with a
  field's write lock. Follow [editor drafts](ui-theming.md#editor-drafts) for the text kept on close.
- Follow [server routes](self-host-server.md#routes) when adding a first path segment, and
  [settings pages](settings-i18n.md#pages) when changing a page label or slug.

## Invariants

- Preserve the `loadedStore` transition documented on that store. `App` uses it to switch from loading to screens backed
  by installed records. The boot catch leaves the flag at its current value.
- Use `selectedCharacter()` for the current head and `characterList()` for the list. Chat displays use
  [the effective character](persistence.md#character-versions) so a pinned chat shows its snapshot. Carry the `chaId`
  across awaits and re-resolve the record by id. See [screen actions](../../STRUCTURE.md#ui).
- A popup editor opener calls `startPopupEditorSession`, awaits its `closed` result, writes back only when
  `canApplyPopupEditorResult` accepts it and `isPopupEditorSessionCurrent` still holds after each await, and then calls
  `finishPopupEditorSession`. See `src/lib/UI/GUI/TextAreaInput.svelte` for an opener and
  [dialogs](ui-theming.md#dialogs-popovers-and-portals) for the close reasons.
- Call `startResourceSync()` only once, from `loadData`; it ignores a second call.
- Keep both dynamic imports behind the server gate in `main.ts`. See the `platform.ts` contracts on `isNodeServer` and
  `aiDisclosureEnabled` for the shared Hono and Vite page flags. See `main.ts`'s header for the polyfill import order.
- Screen actions change the stores. See the `router.svelte.ts` header for the history write boundary and
  `characterURLImport` in `src/ts/characterCards.ts` for startup link parameters.
- `startRouter()` runs once, after `loadedStore` is set and the plugin load has finished or failed; a second call does
  nothing.

## Recipes

### Add a screen or modal

1. Add a store in `stores.svelte.ts`.
2. Add its branch or overlay in `App.svelte`, respecting the branch order. Load a closed overlay through a
   `lazyComponent` entry in the module script, and give a dialog with its own Escape a place in
   [Escape order](#escape-order).
3. Set the store from the caller.
4. For a new routable screen, add a `Route` kind with `formatRoute`/`parseRoute` in `router/routes.ts`. Put any new
   first segment in `shared/routes.ts` (`CLIENT_ROUTE_SEGMENTS`). Map it in `baseRouteOfState` or `layerRouteOfState`
   and `applyBase` or `applyLayer`. Update `routes.test.ts` and `router.test.ts`.
5. For a page or tool within an existing route, update `SETTINGS_PAGES` or `PLAYGROUND_TOOLS`. Follow the
   [settings page recipe](settings-i18n.md#recipes) for the index, mount, navigation and search.
6. Verify with `pnpm check`, a fresh load, and a reload on the new screen.

### Change startup

Keep snapshot reads in `boot.ts` independent of the UI module graph so they can overlap the app import. Keep both behind
the `main.ts` gate, mount in `startApp.ts` and sequence installation through `bootstrap.ts`'s `loadData`. Check the
[boot order](#boot) and the [loadedStore transition](#invariants).

### Add platform behavior

1. Add or adjust the flag in `platform.ts`.
2. Update every consumer.
3. There is no browser-only runtime to keep working; do not reintroduce `isNodeServer` branches past `main.ts`.

### Add a hotkey

Add the built-in action to `defaultHotkeys` in `shared/hotkeys.ts` and its dispatch to `initHotkey`. Check that
`normalizeHotkeys` in `server/src/data/normalize/collections.ts` merges it into saved lists by `action`. Put any UI
setting gate in the readers (`enabledHotkeys`, `activeHotkeys`) so the saved binding survives the toggle.

## Tests

Runner, slow-test, and timing rules belong to [test-harness](test-harness.md). This area has no `slow` tests.

- Boot and safe boot: `pnpm --silent test:agent src/boot.test.ts src/ts/bootstrap.*.test.ts src/ts/safeBoot.test.ts`.
- Router: `pnpm --silent test:agent src/ts/router`.
- Hotkeys and dialogs:
  `pnpm --silent test:agent src/ts/hotkey*.test.ts src/ts/gui/dialogLayers.test.ts src/lib/Others/AlertComp.test.ts`.
- Global stores and memo mount:
  `pnpm --silent test:agent src/ts/stores.importOrder.test.ts src/ts/stores.simpleCharacter.test.ts src/lib/Others/MemoPanel.test.ts`.
- Observers and home:
  `pnpm --silent test:agent src/ts/observer*.test.ts src/ts/keepAliveAudio.test.ts src/lib/UI/mainMenuProjection.test.ts src/lib/UI/MainMenu.*.test.ts`.
- Browser chat routes and first-boot defaults:
  `pnpm --silent test:agent --e2e e2e/openChat.spec.ts e2e/0-idleReload.spec.ts`.
- `src/ts/tests/bootMocks.ts`: the complete typed service defaults the bootstrap suites share; each suite keeps its
  hoisted mock registrations and scenario overrides.
- `src/ts/tests/storesMock.ts`: the base of handwritten `stores.svelte.ts` doubles; it omits DOM subscriptions and
  module effects.
- `src/boot.test.ts` checks the server gate and import order with a pending snapshot and a stubbed `startApp`.
  `src/ts/storage/tests/serverAuth.test.ts` holds the mount promise to check the prompt boundary.
- `src/ts/bootstrap.serviceWorker.test.ts` fakes `navigator.serviceWorker`, `fetch`, `location.reload`, and
  `sessionStorage` around `loadData`. It also exercises post-boot window errors.
- `src/ts/bootstrap.safeBoot.test.ts` runs safe boot and sign-in delays through the real `loadData`.
  `src/ts/safeBoot.test.ts` runs the controller.
- Boot cache: `src/ts/storage/tests/bootCache.test.ts` and `src/ts/storage/tests/bootCacheServer.test.ts`; see
  [ownership and cache behavior](resource-sync.md#boot-cache).
- `src/ts/router/router.test.ts` runs the router against a fake `HistoryPort` with the real store graph and Svelte
  effects, and `browserHistory` against happy-dom and a fake Navigation API. `server/src/tests/app.test.ts` covers the
  client-route fallback.
- `src/ts/observer.test.ts` covers `startObserveDom` under happy-dom with an `Audio` stub and fake timers. Mutation
  records are delivered with `takeRecords()` because happy-dom's own timer is not faked.
- `src/ts/keepAliveAudio.test.ts` runs the controller over stubbed `Audio`, `URL.createObjectURL`, and
  `navigator.mediaSession`.
- Not tested: the complete root screen precedence and platform detection as a unit.
- Not tested: global hotkey dispatch for the message translate, edit, and copy buttons.
- Not tested: `src/App.svelte`'s `ondrop` wiring. `src/ts/characterCardsCharxImport.test.ts` exercises
  `importDroppedFile` directly.
- Not tested: Chrome skipping entries pushed without a user activation and its effect on Back from settings or the grid.
  The browser spec covers chat history. The router suite uses a fake Navigation API.
- Not tested: whether Chrome shows the tab as playing audio.

## Known Hazards

### Limitations

- Safe boot shares its attempt record across tabs, but concurrent writes are not atomic and a settled boot clears only
  its own record. Decision: D5 and D6 of RisuNest Small Wins ([archive](../archived-plan/README.md)).
- With readable and writable attempt storage, a plugin that always throws at startup trips safe boot after two recorded
  failures, unless its frame [refused code](plugin-sandbox.md#sandbox-host). The cycle repeats if each safe boot clears
  the attempt record. Decision: D5 and D6 of RisuNest Small Wins ([archive](../archived-plan/README.md)).
- The router traverses only to listed same-document entries. Without the Navigation API it never traverses back. See
  `browserHistory` in `src/ts/router/router.svelte.ts`.
- The router starts a traversal without waiting. If the browser drops the entry, the URL can lag until another route
  change. See `sync` in `src/ts/router/router.svelte.ts`.
- Overlapping back actions, script history writes, and router transitions have no defined winner. Decision: the
  transition model in `src/ts/router/router.svelte.ts`.
- After Back and Forward in narrow settings, closing a page can replace its entry with the list because the list's saved
  base may have changed. See `rebased` in `src/ts/router/router.svelte.ts`.
- A back pressed before any interaction on a directly opened settings or grid link leaves the app, like any first page.
  Decision: the router adds the root entry only at the first activation in `src/ts/router/router.svelte.ts`.
- BGM stop detection is marker-based. If a message re-render keeps its BGM marker out of the DOM for more than 1 s (for
  example a slow re-parse), the track stops and restarts from the beginning. Decision: `BGM_STOP_GRACE_MS` in
  `src/ts/observer.svelte.ts`.

### Gotchas

- Keep the first-call guard in the `ReloadGUIPointer` subscriber while the import cycle with `transformClient` remains.
  See the subscriber comment in `stores.svelte.ts` and `stores.importOrder.test.ts`.
- A lazy overlay whose import fails renders nothing while its store stays set. `lazyComponent` logs the error and
  retries when the block reads it again. `topBindingLayer` reads the stores, so Escape still closes an invisible picker
  or chat dialog. In a build, Vite's `vite:preloadError` also raises the refresh alert in `main.ts`.
