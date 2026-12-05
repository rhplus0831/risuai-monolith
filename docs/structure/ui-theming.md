# UI Components and Theming

## Scope

- Owns:
  - the chat screen, composers, message jumps, chat navigation, screenshot export, and sidebar,
  - the character catalog's sort, favorites and row menu, and the recent chats list,
  - per-device folder fold state,
  - the reusable GUI primitives,
  - popups and portals,
  - theme colors and CSS tokens,
  - GUI sizing, tooltip, and longpress actions,
  - chat branches.
- Paths:
  - `src/lib/ChatScreens/`, `src/lib/SideBars/`, `src/lib/Others/`, and `src/lib/UI/` have UI and feature-specific
    owners. Use `pnpm docs:owner <path>` for individual files.
  - `src/lib/Mobile/*`
  - `src/lib/Playground/PlaygroundMenu.svelte`
  - `src/styles.css`
  - `src/ts/gui/*`, except `codearea/`
- Not here:
  - [Transcript rows, scrolling, the message row and its editors](chat-transcript.md#scope).
  - Screen selection in `App.svelte` → `app-shell.md`.
  - Settings pages → `settings-i18n.md`.
  - Markdown/HTML rendering internals → [message rendering](cbs-rendering/display.md).
  - The send path → `chat-pipeline.md`.

## Files

Look for component contracts in their `<script>` headers and module contracts in file headers or export comments.

### Chat screen

- `src/lib/ChatScreens/ChatScreen.svelte`: chat layout, custom background, and popup stacking context
  ([portals](#dialogs-popovers-and-portals)).
- `src/lib/ChatScreens/DefaultChatScreen.svelte`: home/playground/closed-chat selection, composers and menus, and the
  transcript window (`loadPages`, `windowEnd`, `pageHistory`, `onTrim`). Its header defines the
  `chat-screen-content-width` contract with `src/styles.css`, which also styles the `metatron` cards.
- `pageHistory` grows the mounted window inside the held slice first. Past its edge it pages the next older or newer
  server slice through `loadChatWindow` ([selection](chat-store.md#selection)). `windowEnd` is null while the window
  ends at the newest message.
- `src/lib/ChatScreens/ClosedChatScreen.svelte`: the selected character's closed-chat screen and its last selected chat
  button.
- `src/lib/ChatScreens/messageJump.ts`: `runMessageJump` and `messageJumpWindow`. See [Message jumps](#message-jumps).
  `src/lib/ChatScreens/chatNav.ts`: the visible-row lookup, step targets and turn number of
  [Chat navigation](#chat-navigation).
- `src/lib/ChatScreens/screenshotSelection.ts`: row keys, ranges, and `screenshotSelectionWindow`. See
  [Screenshot export](#screenshot-export) for its callers.
- `src/lib/ChatScreens/screenshotCapture.ts` (`prepareScreenshotCapture`) prepares fonts and captures rows.
  `src/lib/ChatScreens/screenshotExport.ts` plans canvas pages and composes downloads.
- `src/lib/ChatScreens/composerPlaceholder.ts`: main placeholder. `DefaultChatScreen.svelte` owns the Main, Translation,
  and Draft textareas. `createComposer` in `src/ts/process/composerDrafts.svelte.ts` owns text and files.
  `src/ts/process/inputTranslation.svelte.ts` owns translation and key routing. See `bindingIncomplete` for the
  read-only and setup rules.
- `src/lib/ChatScreens/RemoteSendMarker.svelte` shows the sender's selected host above the composer and opens the Device
  Link controls ([remote send](network-jobs.md#remote-send)).
- `src/lib/ChatScreens/InputHookPicker.svelte`: BTW hook choice from the composer menu. See `showDraft` for the Draft
  textarea's visibility and [Input hooks](chat-pipeline.md#input-hooks) for ownership of the results.
- `src/lib/ChatScreens/HandoffControls.svelte` renders handoff and take-back beside Stop from the screen's followed job
  ids; presence, target selection, and requests belong to [network jobs](network-jobs.md#generation-job-client). See
  [Other UI](#other-ui) for the app-mounted generation progress window.

### Context meter

- `src/lib/ChatScreens/ContextMeter.svelte`: the composer's context line and popover. See `estimateBasis`,
  `displacement`, `position`, `SPLIT_GROUPS`, `SPLIT_FROM`, and `chipLine`. The meter colors for lore, character, and
  memory are fixed across themes in `src/styles.css`.
- The [quiet-thread chip](structured-memory/threads.md#chip-and-popover) sits beside the meter and can show when the
  meter is off.
- The popover's `loreBudgetWarnOff` toggle also controls the chat's lore budget send stop
  ([chat pipeline](chat-pipeline.md#send)). Its memory switch shares `setChatMemoryEnabled` with the sidebar.

### Sidebar

- `src/lib/SideBars/Sidebar.svelte`: the character rail and folders (`RISU_SIDEBAR_DRAG_TYPE`, `checkCharOrder`), pane
  selection and `--sidebar-gutter` contract, and chat status badges. The `memory` badge comes from memory tasks and
  `health` comes from [Structured Memory](structured-memory/read.md#the-health-badge).
- `src/lib/SideBars/chatStatus.ts` owns badge priority and the character and folder aggregates (`groupMemoryCount`,
  `groupHealthState`). `src/lib/SideBars/SideChatList.svelte` owns the chat list, folders, filtering, drag, and row
  actions (`chatOptions`, `reorderActiveChats`). See its header for drag and view lifetime.
- The Trash button shows the character's trashed chat count when nonzero. Trash hides New Chat and shows newest-first
  rows with name, existing folder, trash time, and days left from [retention](settings-i18n.md#pages). Search filters by
  name. See [Sidebar actions](#sidebar-actions) for the writes and their guards.
- `src/lib/SideBars/PinnedChatsRail.svelte` and `src/lib/SideBars/pinnedChats.ts` share the pinned-chat projection with
  home cards (`openPinnedChat`).
- The pinned rail and modal chat list (`src/lib/Others/ChatList.svelte`) show flat lists.
- `src/lib/SideBars/OpenChatPanel.svelte`: the open-chat view, replacing `SideChatList` in the chat tab except in the
  playground. Its header defines which panels can use the list entry and which wait for the loaded chat. The Chat
  settings dialog reuses `ChatBindingPanel` and `src/lib/SideBars/ChatMemoryPanel.svelte`.
- `src/lib/SideBars/ChatDraftHookPanel.svelte`: chat-specific Draft hook choice (`draftHookId`, `setChatMeta`).
- `src/lib/SideBars/DevTool.svelte` owns prompt/lore previews and autopilot. `src/lib/SideBars/Toggles.svelte` owns
  per-chat prompt toggles. Its select and text controls fill the remaining row width and wrap below long labels.
- `src/ts/gui/branches.ts` (`getChatBranches`): the character's active chats as a greeting and message tree. The sidebar
  opens the view in `src/lib/Others/AlertComp.svelte`, which pins the chats before loading and releases them when the
  view closes.

### Dialogs, popovers, and portals

- Match the popup to its mount and dismissal pattern. See `ContextMeter` for an anchored popover,
  `PopupButton`/`PopupList` for a click menu, or `MessageSearch` for an app-mounted panel.
- `src/lib/UI/GUI/Portal.svelte`: a mount that preserves caller contexts. Use a portal or `App` mount when the popup
  must escape `ChatScreen`'s `isolate`.
- `src/lib/Others/LoreBudgetStopDialog.svelte`: the stop request and answer lifecycle in its header. Its navigation
  buttons open sidebar views through `sidebarLeaveDevTool` and `loreBookSubmenuRequest`, which the panels take and
  clear.
- `src/ts/gui/dialogLayers.ts`: `topBindingLayer` names the topmost open popup editor, picker, or chat dialog, and
  `topEscapeOwner` adds the terminal notice, alerts, the memory modal and the memo panel. Follow
  [Escape order](app-shell.md#escape-order) when adding capture handlers. Components own local dismissal behavior.
- `dialogLayerZ` holds the layer values. `PopupEditor`, `AlertComp` (through `alertLayerZIndex`) and
  `UnsavedEditorDrafts` read it; other components own their z-index classes, and the terminal notice is a modal dialog
  in the top layer. `alertLayerZIndex` lifts an alert above an open popup editor unless that alert is the editor's
  [parent](global-api.md#coupling). `canRestoreLayerFocus` refuses focus restoration under a higher layer.
- `ContextMeter` closes on outside press or focus leaving its trigger and panel. Escape yields to alerts, the terminal
  notice, and `topBindingLayer()`, then closes the popover and restores trigger focus when those layers are clear.
- `src/lib/UI/PopupButton.svelte` writes `popupStore`; `src/lib/UI/PopupList.svelte` is the fixed-position host mounted
  by `App`.
- `src/lib/Others/RecoveryDrafts.svelte`: recovery review dialog. See `apply` for confirmation on a fresh record or chat
  write and [Apply](draft-recovery.md#apply) for settling an earlier answer and preserving unapplied work.
- `src/lib/Others/ChatCheckpointsDialog.svelte` ([chat store](chat-store.md#chat-checkpoints)) and
  `src/lib/Others/MessageSearch.svelte` ([search state](chat-pipeline.md#slash-commands-and-search)).
- `src/lib/Others/ChatHistoryDialog.svelte` opens above checkpoints and below the preset pickers in the binding stack.
  See its [entry points](chat-history.md#files).
- `src/lib/Others/MemoPanel.svelte`: sidebar and composer menus open it through `memoPanelOpen`. A message row uses
  `openMemoPanelWithSource` (`src/ts/gui/memoPanelSource.svelte.ts`) with a chat ref, message id, and selected text.
  With `settings.ui.memoMarkdown` on, `parseMarkdownSafe` renders cards with literal CBS. The panel forbids `mark` to
  avoid bare highlights and `form` to prevent navigation. See [mount and jump](app-shell.md#screen-selection) and
  [memo writes](chat-store.md#map-merges).
- `MemoPanel` moves focus into the dialog on mount. On close it restores the opener when `canRestoreLayerFocus` allows
  it and focus stayed in the dialog or returned to the page body. Closing with an unsaved card asks the
  [editor draft](#editor-drafts) leave question.
- `src/lib/Others/OocPanel.svelte`: `App` mounts it at its first open after loading and keeps it mounted
  ([screen selection](app-shell.md#screen-selection)). The open flag is in `src/ts/ooc/oocPanel.svelte.ts`. The wide
  panel leaves the chat interactive, and the narrow panel fills the viewport. Rows use `ChatBody` with `idx={-1}` and
  defer translation of a streamed answer until it settles. See [Escape order](app-shell.md#escape-order) for bookmark
  and search priority and [OOC actions](ooc-session.md#panel-actions).
- `OocPanel`'s header gear opens an anchored settings popover: "use this chat's own OOC toggles" and, while on,
  `OocToggleEditor` over the chat's `oocToggles`. Outside press or Escape inside the popover dismisses that layer. Below
  the header buttons the panel may show the one-time offer to force an OOC toggle on in the preset.
- `src/lib/Others/PopupEditor.svelte`, `src/ts/popupEditorSession.svelte.ts` (`startPopupEditorSession`,
  `closePopupEditorSession`, `isPopupEditorSessionCurrent`, `popUpEditorStore`), `src/ts/gui/popupEditorMode.ts`
  (per-device Monaco/textarea).
- `startPopupEditorSession` returns a handle whose `closed` settles with a `PopupResult` reason: `accept`, `invalidate`,
  `unmount`, or `supersede`. Only an accepted, writable result may write back (`canApplyPopupEditorResult`). Each
  session registers an [editor draft](#editor-drafts), so other closes keep changed text.
- HypaV3 modal/progress UI is chat-specific; its data and task fences belong to [memory](memory.md).

### Editor drafts

- `src/ts/gui/editorDrafts.svelte.ts` keeps unsaved editor text for the tab session, in memory only. Persisted recovery
  drafts belong to [draft recovery](draft-recovery.md).
- A panel owns a scope (`useEditorDraftScope` or `createEditorDraftScope`). Fields register through `useEditorDraft` and
  share the nearest scope by context. A dirty scope's `leave` asks Stay, Keep and leave, or Discard
  (`chooseDraftLeave`). A kept or unmounted field becomes `preserved`.
- `restoreEditorDraft` returns a kept draft only for the same identity and saved base. A changed base marks it
  `conflicted`. `savedEditorDraft` clears a draft only when its submitted version is still current.
- `src/lib/Others/UnsavedEditorDrafts.svelte`, which `App` mounts, lists preserved and conflicted drafts for copying or
  discarding. Popup editor sessions, `MemoPanel`, the Structured Memory tabs, `TriggerV2List`, and `PluginSettings` use
  the registry.

### GUI primitives

- `src/lib/UI/GUI/SelectInput.svelte` (`risu-select`), `src/lib/UI/GUI/SliderInput.svelte`,
  `src/lib/UI/GUI/OptionalInput.svelte`, `src/lib/UI/GUI/SegmentedControl.svelte`,
  `src/lib/UI/GUI/TextAreaResizable.svelte`: each one's rules are its header.
- `src/lib/UI/GUI/Alert.svelte`: inline status box with an `actions` snippet. Its header has the color and `role` rules.
  Dialogs stay with `src/ts/alert.ts`.
- `src/lib/UI/GUI/NumberInput.svelte`: see `editing` and `seen` for the binding rules when a setter refuses an entry.
  Adopting a distinct outside value resets the displayed draft and its comparison baseline.
- `src/lib/UI/GUI/CheckInput.svelte` reads an absent value as false without writing through its setter on mount; user
  changes still write and notify once per change.
- `src/lib/UI/GUI/TextAreaInput.svelte`: textarea with an expandable popup. Its header defines popup guards through
  `popupEditorContext` and `onPopupUnsaved`. `PromptDataItem` and `RegexData` use `recordValueIdentity` to replace the
  context only on an owner or row change, so remote replacement drops the write-back and the changed text stays an
  unsaved [editor draft](#editor-drafts). `LoreEntryFields` uses `onPopupUnsaved` to show unsaved text for copying
  through `alertNormal`.
- `src/lib/UI/GUI/LazyFileSrc.svelte` (object-URL ownership is in [assets](assets.md)) and
  `src/lib/UI/GUI/LazyCharImage.svelte` (256/512 server thumbnails, `thumb`) defer reads until near the viewport.
- `src/ts/gui/tooltip.ts` (`tooltip`, `tooltipRight`) and `src/ts/gui/longtouch.ts` (`longpress`): Svelte actions for
  hover labels and hold gestures.

### Editor token counts

- Use `createTokenCountField` (`src/ts/tokenCountField.ts`) for editor counts. Its header and
  [tab token counting](tokenizers.md#tab-token-counting) define the lifecycle. See `ContextMeter` for a scoped draft
  estimate and `src/lib/SideBars/ChatNoteEditor.svelte` for a field count.
- A Request Rule opens `PopupEditor.svelte` in `literal` mode. `startPopupEditorSession` selects `plaintext`, and the
  popup counts the literal text while editing, with Preview hidden. A default Markdown session counts CBS-expanded text
  in Preview.

### Other UI

- `src/lib/UI/RefusedDataBanner.svelte`, `src/lib/UI/refusedData.ts`: the save adapter's refusal inventory as a chat
  banner and an app-level pill (`refusedItemsFor`), and Record Export (`refusedRecordExportText`). `App` mounts the
  `app` form beside reload and terminal notices, below alerts.
- `src/lib/Others/RemoteHostScreen.svelte` renders the host lock between plugin containers and app alerts. Leave host
  mode stays reachable above an alert or status overlay. Follow [app shell](app-shell.md#entry-and-screens) for screen
  and drop behavior.
- `util/headlessHost.mjs` reads the lock's `data-remote-host-screen` presence marker, `data-feed-connected`,
  `data-dialogs`, `data-plugins-off`, and each command's `data-command-id`, `data-command-type`, `data-command-state`
  and optional `data-command-code`. Change producer and reader together, including the
  [terminal and reload notices](global-api.md#terminal-and-reload-notices). See
  [headless host](build-test-platforms.md#headless-host).
- `src/lib/Others/GenerationProgressWindow.svelte`: the [live feed](live-updates.md#feed-connection)'s non-preview jobs.
  Its header covers settings, ordering and navigation. `App` passes `memoryProgressShown` for placement below the memory
  progress overlay.
- `src/ts/gui/lazyComponent.svelte.ts` (`lazyComponent`): a component whose import starts on first read and stays
  cached. A failed import is logged and retried on the next read. `App`, `ChatScreen`, `Sidebar`, `AlertComp`,
  `Settings.svelte`, and the playground menu mount rarely used screens through it.
- `src/lib/Others/SavePopupIcon.svelte`: the save status, including the
  [unconfirmed-save warning](resource-sync.md#state).

### Character catalog and recent chats

- `src/lib/Mobile/MobileCharacters.svelte`: the list view of the character grid (`src/lib/Others/GridCatalog.svelte`,
  owned by [characters and modules](characters-modules.md#character-editor)). There is no separate mobile shell; small
  screens use the desktop layout.
- `src/lib/Others/characterCatalog.ts`: `sortAndFilterCharacters` serves both catalog views. It drops archived groups,
  separates trash from live rows, and filters by favorites and name. The `default` order is `settings.characterOrder`
  with folder members in place (`flattenCharacterOrder`). `recent` and `favorite` use `characterLastChattedAt`
  ([last chatted](chat-store.md#last-chatted)). The sort mode is per device (`readCharacterSortMode`).
- `src/lib/Others/CharacterActions.svelte` (star and menu buttons) and `src/lib/Others/CharacterContextMenu.svelte` call
  `toggleCharacterFavorite`, `duplicateCharacter` and `removeChar` in `src/ts/characters.ts`. Favorites are
  `settings.ui.characterFavorites`, so they follow the `ui` section across devices.
- `CharacterContextMenu` is a fixed `z-50` element that `GridCatalog` mounts, not a portal. Its window capture listener
  takes arrow keys, Home, End and Escape. Outside press or Tab closes it, and every action closes it first.
- `src/lib/UI/recentChatsProjection.ts` (`collectRecentChats`) projects chat summaries (`chatSummaryList`) and never
  loads a conversation. It skips trashed characters and chats, archived groups, the playground, and chats without a
  positive `lastMessageAt`, and sorts newest first. The preview is the summary's `lastMessagePreview`
  ([last chatted](chat-store.md#last-chatted)).
- `src/lib/UI/RecentChatsList.svelte`: search (its own box or the caller's `searchQuery`), the collapsed count, and rows
  that open through `openPinnedChat`. Callers pass status maps built with `src/lib/SideBars/chatStatus.ts`. Home
  ([app shell](app-shell.md#home-screen)) and the catalog's Recent tab mount it.

### Theme

- `src/styles.css`: the Tailwind v4 `@theme` tokens map `--color-<name>` to `var(--risu-theme-<name>)`; its comments
  hold the `risu-select`, `.chat-message-container.far`, and `:root` `color-scheme` rules.
- `src/ts/gui/colorscheme.ts`: `updateColorScheme`, `updateTextThemeAndCSS` apply the saved palette and custom text/CSS.
  `src/ts/gui/animation.ts` `updateAnimationSpeed` and `src/ts/gui/guisize.ts` `updateGuisize` apply the other display
  values. Boot calls these together ([app shell](app-shell.md#boot)); `src/ts/gui/displayApply.ts`
  `applyDisplaySettings` runs all four for the writers named under Flows.

## Flows

- `App` mounts `Sidebar` beside `ChatScreen`, which wraps `DefaultChatScreen`. See
  [Transcript flows](chat-transcript.md#flows) for the row chain.
- First greeting: rendered as a separate `Chat` with `idx: -1`. The chat screen, prompt assembly, the CBS registry,
  triggers (`v2GetFirstMessage`), regex `repeatBack`, the HTML export, branch view and HypaV3 modal
  (`src/ts/characters.ts`, `src/ts/gui/branches.ts`, `src/lib/Others/HypaV3Modal/utils.ts`) resolve it through
  `shared/greetings.ts`. The screen uses `greetingText` for the row and `greetingIndex`, `nextGreetingIndex`, and
  `previousGreetingIndex` for navigation.
- The greeting row's toggle (`onToggleFirstMessageDisabled`) flips the chat's `firstMessageDisabled` through
  `setChatMeta`, refused while the screen or chat is busy. Prompt assembly then leaves the greeting out
  ([server generation](server-generation.md#prompt-job-execution)).

### Composer controls

- The screen's `stoppable` uses its own abort controller and followed job ids for the selected chat. Its `processStage`
  falls back to that chat's foreign job during a remote send. While this Stop is absent, `foreignStoppable` uses either
  a foreign mark or a running feed job in that chat. Its `chat-process-stage-<n>` ring takes the feed stage, so it stays
  uncolored for a mark alone. The loading label follows `loadingJobChats`.
- `reroll` rechecks the chat and reply after waiting for the connecting feed's hello. The removal path holds the
  page-close warning until the restore decision. See [Reroll](chat-pipeline.md#reroll) and
  [Unload](resource-sync.md#unload).
- While only a window of the chat is held, `reroll`, `unReroll`, and `screenShot` first call `ensureFullChatLoaded` and
  recheck the selected chat after it.
- The HypaV2 menu can open the alert while `memoryEditorWriteFence` is active. It initializes missing `hypaV2Data` only
  if the sidebar's memory write fence allows it.
- `bindingIncomplete` makes the main, Draft, and translation composers read-only while preserving their focus and text.
  Draft Enter opens setup only when `draftSendDisabled` is false.
- The main, Draft and translation key handlers take `resolveSendKeyMode(settings.ui, isMobileDevice())` from
  `shared/database.ts`. `isMobileDevice` also counts a coarse pointer, so a touch screen uses the mobile send key. The
  handlers belong to `src/ts/process/inputTranslation.svelte.ts`
  ([chat pipeline](chat-pipeline.md#composer-and-drafts)).

### Message jumps

- `DefaultChatScreen.svelte` claims requested jumps once the target chat is loaded, shown, and has a transcript. Search,
  bookmarks, memo source links, and Structured Memory citations all use `requestMessageJump`.
- Claimed jumps run through the screen's `scrollToMessageId` owner and suspend trims. It supplies the DOM lookups to
  `runMessageJump`, which resolves targets by id again after every await.
- Its `prepareTarget` loads the server slice around a message missing from the held window, or the chat's start for the
  greeting at `-1`, through `loadChatWindow`. `setWindowEnd` then mounts a bounded neighborhood of at most 200 rows
  instead of the whole history.

### Chat navigation

- The `data-chat-nav` bar (Top, Prev, Turn, Next, Bottom) shows over a shown chat outside screenshot selection.
- Every control runs through `scrollToChatTarget`, the owner a claimed jump also uses. A press stops a running jump, and
  the same chat and owner rechecks follow every await. Top targets the greeting. Bottom loads the newest server slice
  and clears `windowEnd`.
- Prev, Next and Turn address positions in the whole chat (`totalMessages` from `chatWindow`). A target outside the held
  slice loads a slice of at most 200 rows around it through `loadChatWindow`. Turn asks through `alertInput`.
- `navAnchor` records the row the last move reached, so the next step continues from it. A scroll of 2 px or more, a
  changed slice, or a failed move clears it, and steps fall back to the row nearest the viewport's top
  (`findVisibleMessageIndex` reads the rows' `data-chat-index`).

### Screenshot export

- Screenshot opens selection mode in `DefaultChatScreen.svelte`. The scroller captures row clicks and form submits
  before they reach row controls. `src/styles.css` dims the rows and disables content pointer events. The screen
  provides its selection set (`provideScreenshotSelection`), and `Chat.svelte` reads it through
  `readScreenshotSelection` to set `data-screenshot-selected`, so a remounted row keeps its mark.
  `screenshotSelection.ts` defines keys and Range behavior.
- `screenShot` loads the full chat, clears `windowEnd`, and passes `capture` to `Chats.svelte`. See `screenShot`'s
  comment for the window, render wait, restoration, and cancellation, and the `capturingSelection` effect for appends.
  `untilAborted` releases mount and font waits and `composeScreenshot` checks the signal between rows and pages.
  Switching chats or unmounting the screen aborts the capture.
- Font preparation may still be reading files after cancellation. A nested `withFileSrcFetch` keeps asset fetches signed
  until it settles or `FONT_SIGNING_HOLD_MS` elapses. See [asset sources](assets.md#asset-sources) for
  `SCREENSHOT_CAPTURE_OPTIONS` and the signing scope.

### Sidebar actions

- Row buttons stop click propagation to the row's open handler. `chatOptions` selects a copied chat without opening it.
  It uses `createInheritingChat` for a full copy and `createChat` for a settings-only copy
  ([copied fields](persistence.md#chat-fields)).
- Chat history opens for the captured row only if it is still active after the options dialog.
- Restore acts without confirmation. Delete forever and Empty trash ask once. `emptyTrash` captures refs and
  [trash tokens](chat-store.md#chat-trash) before asking, for the entire character's trash regardless of filter. It
  reports a combined failure list. Both confirmations warn that earlier history captures can remain. Folder deletion
  clears `folderId` only on active chats still in that folder (`setChatMeta`'s `expectFolderId`).
- `ChatCheckpointsDialog.svelte` closes with a notice when its chat is trashed. Its Save, Load, Rename and Delete
  actions recheck the captured chat after their prompt (`stillHere`).

### Display settings

- Theme: a remote `ui` record (`watchRemoteRecords`), an applied `ui` recovery draft (`applyRecoveryDraft`), and a
  plugin database write of a `ui` field (`applyPluginKey`) call `applyDisplaySettings`; the display settings and the
  plugin theme APIs call the applier they change. Every color-scheme writer also calls `updateTextThemeAndCSS`, whose
  font colors follow the scheme's `type`.

## State

- Components read settings and character/chat records through their [record views](persistence.md). Writes queue
  persistence through the owning store.
- `src/ts/stores.svelte.ts` owns structural refresh via `ReloadGUIPointer` and per-row remount counters via
  `ReloadChatPointer`. Rows read their counter through `chatRowReload`, so a bump wakes only that row. See
  `reloadChatKey` for the message-id and index fallback and see
  [Transcript rows](chat-transcript.md#transcript-rows-and-the-mount-hold) for remounting.
- `src/ts/gui/itemFolderFold.svelte.ts` keeps per-device fold state (`isFolderFolded`, `setFolderFolded`), one list per
  folder kind. The module catalog and the chat's module menu share the module list. `botpreset.svelte` and
  `PluginSettings.svelte` fold preset, model preset and plugin folders. Folder membership is server-backed. The persona
  grid navigates into one folder in component state and reads no fold state
  ([characters and modules](characters-modules.md#personas-and-conversion)).
- Display settings come from `settings.ui` (`SECTION_FIELDS.ui` in `shared/sections.ts`). `theme` controls layout and
  row variants. `colorScheme` and the text, sizing and animation settings are applied to CSS variables, the scheme type
  store, and the sizing stores by their [appliers](#theme).
- The context meter reads the newest valid `generationInfo.context` (`shared/contextReport.ts`), with a fallback to
  legacy counts; a window that cannot prove the newest report shows it as not loaded
  ([chat pipeline](chat-pipeline.md#gotchas)). The occupied share includes the report's separate `toolSchemas` and
  `interceptions` costs. `estimateBasis` does not track edits to Request Rules, so the meter shows their cost once a new
  report arrives.
- The context meter reads the current algorithm and switch from the chat's list entry and settings (`memoryNow`).
  `reportedNow` uses the last report's coverage only while the same algorithm is enabled. `memoryTaskStatus` is live and
  separate from that report. See `reportMemory` and `chipLine` for how a Structured Memory retry takes over the failure
  word.

## Coupling

- [Send and reroll](chat-pipeline.md#send), [input hooks](chat-pipeline.md#input-hooks), and
  [job following](network-jobs.md#generation-job-client) drive the composer and its Stop controls. The meter reads the
  [context report](chat-pipeline.md#context-report) and [memory task state](memory.md#state).
- The sidebar shares binding, memory, and translation controls with their owning areas. See
  [Chat binding](persistence.md#chat-binding), [Memory](memory.md), and [Translation](translation.md).
- Sidebar lists and pins follow the [archived group filters](characters-modules.md#archived-groups).
- [CBS rendering](cbs-rendering/display.md#display) owns the parser and sanitization path for chat UI. Follow
  [Plugin permissions](plugin-sandbox.md#permission-list) when changing how plugin panels are mounted.

## Invariants

- Use theme tokens (see STRUCTURE.md U1). The `primary`, `secondary`, `danger`, `success`, `warning`, and `neutral`
  shade ramps are fixed in `src/styles.css` across palettes.
- A title never differs from the text under it by weight alone: `--risu-font-family` can be the user's `customFont`,
  which may render no visible bold. Pair `font-semibold` with a size step or a muted color on the secondary text, as the
  Read view of `TimelineTab.svelte` does.
- Chat structure operations go through the [chat module](chat-store.md#chat-writes) (`createChat`, `confirmTrashChat` in
  `src/ts/checkpoints/chatTrash.ts`, `reorderActiveChats`, `setChatMeta` for `folderId`) and
  [select](chat-store.md#selection) with `changeChatTo`/`selectChat`; `chatPage` is derived from the per-tab selected
  chat id and is never assigned.
- Components never `bind:` a chat field directly: bind a getter/setter pair that calls the module, or a synced editing
  copy.
- A locked message (`isMessageLocked`) disables edit, delete, regenerate, and Branch. An open message or
  stored-translation editor, including its popup, keeps its text and stays read-only until the lock releases. Branch
  rechecks the target message's lock after loading, so an earlier, unlocked reply can still branch.
- The chat list's full copy and the checkpoint dialog's Save and Load disable on `isChatGenerating`, which checks for a
  locked message anywhere in the chat. `chatOptions` checks again before and after loading the full-copy source. A
  settings-only copy remains available while a message is locked.
- `DefaultChatScreen` derives `screenBusy` from `$localSends`, generation state and hook runs. That state disables the
  transcript reroll arrows and side menu's Continue and Reroll. Enter in Draft shares the Send Draft button's
  `draftSendDisabled` guard. Handlers still check at dispatch. Ctrl+M and the move-to-trash action show `chatGenerating`
  when their guard blocks them.
- HTML boundaries:
  - `ChatBody` sanitizes body HTML through `shownBody` and uses the fixed `LOADING_HTML` literal for the loading
    indicator. `BackgroundDom` and suggestions render sanitized parser output. `setChatPanel` in
    `src/ts/plugins/apiV3/v3.svelte.ts` sanitizes panel HTML before publish. Preserve its
    [`globalStyle` check](plugin-sandbox.md#permission-list).
  - `ChatBody`'s `finishedRows` holds only sanitized output and style descriptors, taken before `checkImg` or media
    recovery touch the DOM, so a remount hit never sends unsanitized HTML to `{@html}`.
  - Custom GUI rendering uses `risuChatParser` with `renderMode: "gui"` to escape character, nickname, `bot`, and
    persona name substitutions before parsing the owner's template. Ordinary prompt CBS keeps raw names.
    `renderGuiHtmlPart` whitelists tags and keeps link targets starting with `https`.
  - Preserve [safe boot's CSS switch](app-shell.md#safe-boot) for `CustomCSSStore` and the `customHTML` row theme.
- For new lists that can change while an input has focus, key rows by entry and bind through guarded getter/setters;
  never bind `list[i]` in an unkeyed `#each`. Chrome fires `change` on a focused, edited control while removing it, and
  an index binding then resolves the new row at that index. Existing `CharConfig` and `ModuleMenu` index-addressed name
  rows release focus on owner or outside row replacement; `LoreBookList` guards keyed rows by live-list membership. See
  [characters and modules](characters-modules.md#lorebook-rows-and-writers).
- Runes and legacy stores are mixed: `$state`/`$derived`/`$props`/`$bindable`/snippets alongside `writable` stores,
  `.subscribe`, `createEventDispatcher`, and `on:save`. Match the local component.
- Primitive prop convention: an `interface Props`, destructured with `$props()`, `$bindable()` for mutable values,
  callback props (`onclick`, `onchange`), and `children: Snippet`.

## Recipes

- Add a sidebar chat operation: `SideChatList.svelte`, plus `Chat` in `shared/database.ts` if the shape changes. Write
  through the chat module, open a chat with `changeChatTo` (or only select it with `selectChat`), and bump
  `ReloadGUIPointer` where the operation needs a structural refresh. Use `openPinnedChat` for cross-character pins.
- Add a form primitive: follow the prop convention in `src/lib/UI/GUI/` and add cases to `guiRendering.test.ts`.
- Add a composer button in the composer row of `DefaultChatScreen.svelte`. Follow
  [Composer controls](#composer-controls) and [Dialogs, popovers, and portals](#dialogs-popovers-and-portals).
- Add a popup or portal: follow the nearest pattern in [Dialogs, popovers, and portals](#dialogs-popovers-and-portals).
  Use the caller's state for a local popover or a shared store when the trigger and app-mounted host need one. Clean up
  mounts and listeners.
- Add a palette color: add a root variable and `@theme` token in `src/styles.css`, then update `ColorScheme` in
  `shared/settings.ts`, `defaultColorScheme` in `shared/colorScheme.ts`, the presets and the applier in
  `src/ts/gui/colorscheme.ts`, and the custom editor and import validator. A fixed shade needs only the root variable
  and `@theme` token.

## Tests

- Focused:
  `pnpm --silent test:agent src/lib/ChatScreens src/lib/SideBars src/lib/UI src/lib/Others src/lib/Mobile src/ts/gui`,
  plus `src/ts/{tokenCountField,messageSearch,chatLoadPages,screenshotCaptureCache,stores.popupEditorSession}.test.ts`
  for the logic outside those folders.
- `slow`: none in this guide's paths.
- `e2e` for the chat screen: `e2e/chatBinding.spec.ts` (incomplete-binding mark, composer placeholder and readonly
  state, setup dialog), `e2e/openChat.spec.ts` (closed chat), `e2e/perChatSends.spec.ts` (per-chat Stop and stages),
  `e2e/refusedData.spec.ts` (refused chat badge and banner export).
- `e2e` for the sidebar and settings: `e2e/personaBinding.spec.ts` (binding panel and Chat Settings dialog),
  `e2e/readersCharacters.spec.ts` (sidebar folder menu stays addressed while the order changes),
  `e2e/welcomeAndChatSettings.spec.ts` (catalog and home icons, chat screen settings).
- `e2e` for layers: `e2e/popupEditorLayers.spec.ts` (popup editor and alert stacking, Escape ownership).
- `installFlatDatabase.ts` ([persistence](persistence.md#tests)) gives most component tests their records.
- `src/lib/ChatScreens/tests/contextMeterHarness.ts` mounts the meter for the three `ContextMeter*.svelte.test.ts`
  suites, installs fake timers, and stubs the chip's rectangle (happy-dom has no layout). Each suite mocks `authFetch`
  for the count route: each count is one request the test answers when it chooses, so fake timers and deferred answers
  drive the debounce and the races.
- `OocPanel.test.ts` mocks the OOC module and stands in for `ChatBody` with `tests/OocChatBodyStub.svelte`.
  `OocBookmarkLayers.svelte` mounts bookmarks and OOC together for Escape priority.
- `DefaultChatScreen.controls.test.ts` and `DefaultChatScreen.foreignProgress.test.ts` mock the screen's children.
  `tests/ChatsStub.svelte` supplies the transcript's follow, reveal, and hold interfaces.
- `GenerationProgressWindow.test.ts` drives the window from the real progress store with fake `Date` and intervals, and
  mocks `openPinnedChat` at the module boundary.
- `screenshotExport.test.ts` fakes canvases (happy-dom has no 2D context), counting sizes, draws, and releases.
- `DefaultChatScreen.screenshot.test.ts` uses `tests/ChatsStub.svelte` to supply newest-first `.risu-chat` rows and
  mocks the export plan and capture.
- `src/lib/UI/tests/`: `reactiveProps.svelte.ts` changes a mounted component's props from a `.test.ts` file;
  `LazyCharImageFixture.svelte` awaits the image as real consumers do. `ChatStyleProviderFixture.svelte`
  (`src/lib/ChatScreens/tests/`) provides the `ChatStyleRegistry` the chat screen would.
- Browser script: `util/playwright/checkSidebarChatStatus.mjs` covers the status badges.
- Not tested: the mounted screen's claim of a requested jump and its handoff to `scrollToMessageId`.
  `messageJump.test.ts` drives the helper. Sidebar rail rendering and mobile catalog clicks have component tests.
  Responsive interaction with the whole sidebar and catalog still needs a browser check.
- Not tested in the browser: screenshot failure and cancellation scroll restoration, the notice for partial downloads,
  and selection marks, touch taps, and custom-CSS rows. The mounted screen test covers window restoration and the wait
  clearing on cancellation before any downloads.
- Not tested in the browser: the OOC panel's wide and narrow layout and a real streamed answer's display scripts.
- Not tested in the browser: the chat navigation bar over a real reverse-flex scroller, the character row menu's
  placement and keys, and the recent chats list. `DefaultChatScreen.controls.test.ts`, `GridCatalog.test.ts` and
  `RecentChatsList.test.ts` cover them in happy-dom.
- Not tested automatically: lost-follow recovery. Switch away from a running chat, stop the server until reattach
  attempts fail, confirm its recovery badges, then restart the server and reopen the chat.

## Known Hazards

### Limitations

- `src/lib/Others/PopupEditor.svelte` keeps only the text across its Monaco toggle: the textarea or the Monaco model is
  recreated, so selection and undo history are lost. One model across the switch is a larger editor-lifetime change.
  Observed by the
  [cross-plan review](../reports/audits/finished-plans/cross-plan-2026-10-29.md#noted-not-recommended-to-fix). Decision:
  text-only toggle contract kept, commit `634bc14c7`.
- Screenshot export's renderer peak grows with row count despite bounded pages: html-to-image creates per-row clone,
  SVG, and decoded-image garbage that the browser reclaims lazily. Per-page releases do not bound this peak; reducing
  copied custom properties needs pixel comparisons. Decision: measured miss recorded 2026-11-09
  ([audit](../reports/measurements/client/screenshot-memory-2026-11-09.md)).

### Gotchas

- The avatar variant of `ChatStatusBadge.svelte` uses `pointer-events-none`, so a badge-level `title` cannot supply
  hover text; `Sidebar.svelte` adds status to the avatar name and `PinnedChatsRail.svelte` puts it in the row's `title`.
- `ContextMeter.svelte`'s `estimate` counts displaced old history; for an ordinary next send with nonempty user and
  reply messages, the next report's kept message count is the previous kept count + 2 minus that displacement, because
  `DefaultChatScreen.svelte` sends a new user message and the previous reply joins history.
