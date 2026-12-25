# UI Components and Theming

## Scope

This guide covers the sidebar, character catalog, recent chats, folder folding, branches, automatic suggestions,
dialogs, editor drafts, GUI primitives, gestures, sizing and themes. See `src/ts/gui/`, `src/styles.css`,
`src/lib/Mobile/` and `src/lib/Playground/PlaygroundMenu.svelte`. Use `pnpm docs:owner <path>` within the shared
`src/lib/{ChatScreens,SideBars,Others,UI}/` directories.

- See [app shell](app-shell.md) for screen selection and Escape order and [settings](settings-i18n.md) for pages.
- Follow [chat screen](chat-screen.md) for layout, composers, the context meter and navigation,
  [transcript](chat-transcript.md) for rows, scrolling and message editors, [rendering](cbs-rendering/display.md) for
  Markdown and HTML, and [chat pipeline](chat-pipeline.md) for sends.

## Files

Look for component contracts in their `<script>` headers and module contracts in file headers or export comments.

### Sidebar

- `src/lib/SideBars/Sidebar.svelte`: the character rail and folders (`RISU_SIDEBAR_DRAG_TYPE`, `checkCharOrder`), pane
  selection and `--sidebar-gutter` contract, and chat status badges. `CharConfig` and `DevTool` load on first use. The
  `memory` badge comes from memory tasks and `health` comes from
  [Structured Memory](structured-memory/read.md#the-health-badge).
- Plugin buttons registered at `hamburger` appear on the rail when `menuSideBar` is enabled and in the top or bottom
  hamburger menu otherwise. All three placements use `additionalHamburgerMenu`.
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
- `ChatBindingPanel`'s "Character version" row ([behavior](chat-metadata.md#chat-binding)) shows the latest card, the
  pinned label, or "deleted" in red, and toggles an inline picker: the latest card, then the snapshots newest first with
  label, card version, and date. Row and choices are disabled while a switch runs or the chat generates, and the picker
  closes when the panel's chat changes.
- `src/lib/SideBars/ChatDraftHookPanel.svelte`: chat-specific Draft hook choice (`draftHookId`, `setChatMeta`).
- `src/lib/SideBars/DevTool.svelte` owns prompt/lore previews and autopilot. Its Tokens panel waits for the selected
  chat's `streamingEntry` to clear before counting held messages so it sends no growing reply prefixes to the tokenizer.
- `src/lib/SideBars/Toggles.svelte` owns per-chat prompt toggles. Its select and text controls fill the remaining row
  width and wrap below long labels.
- `src/ts/gui/branches.ts` builds a greeting and message tree with `getChatBranches`. The sidebar opens it in
  `src/lib/Others/AlertComp.svelte`, which pins the character's chats until close. `branchesReady` waits for all active
  chats to be loaded in full. `chatInstallVersion` and each chat's
  [effective greeting](persistence.md#character-versions) trigger rebuilds on stored changes and snapshot arrival
  without rebuilding on each stream chunk.

### Dialogs, popovers, and portals

- Match the popup to its mount and dismissal pattern. See `ContextMeter` ([chat screen](chat-screen.md#context-meter))
  for an anchored popover, `PopupButton`/`PopupList` for a click menu, or `MessageSearch` for an app-mounted panel.
- `src/lib/UI/GUI/Portal.svelte`: a mount that preserves caller contexts. Use a portal or `App` mount when the popup
  must escape `ChatScreen`'s `isolate`.
- `src/lib/Others/LoreBudgetStopDialog.svelte`: the stop request and answer lifecycle in its header. Its navigation
  buttons open sidebar views through `sidebarLeaveDevTool` and `loreBookSubmenuRequest`, which the panels take and
  clear. For a [pinned character version](persistence.md#character-versions), the dialog waits for the card to name the
  limit. A snapshot's own limit is read-only; the inherited global limit opens Memory settings. Manage lorebook opens
  the chat's lore for a pinned version.
- `src/ts/gui/dialogLayers.ts`: `topBindingLayer` names the topmost open popup editor, picker, or chat dialog, and
  `topEscapeOwner` adds the terminal notice, alerts, the memory modal and the memo panel. Follow
  [Escape order](app-shell.md#escape-order) when adding capture handlers. Components own local dismissal behavior.
- `src/ts/gui/serverDialog.ts` (`askAboutServers`) asks before content of a card may use a server. It stands in the top
  layer and a closed shadow root, and takes no style, variable or font from the page. `shieldFromPage` holds off what
  reaches the top layer all the same. See the header before adding to it, and `src/ts/gui/tests/shownServerDialog.ts`
  for tests.
- On a backdrop containing the panel, use `{@attach backdropDismiss(close)}` from `src/ts/gui/backdropDismiss.ts`. It
  requires both press and release on the backdrop, checking `elementFromPoint` under pointer capture so dragging a text
  selection out of the panel keeps it open. A sibling backdrop like `InputHookPicker`'s needs no helper.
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
- `src/lib/Others/ChatCheckpointsDialog.svelte` ([chat store](chat-checkpoints.md#chat-checkpoints)) and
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
  `OocToggleEditor` over the chat's `oocToggles`. A press outside, unless a dialog is open, or Escape inside the popover
  dismisses that layer. Below the header buttons the panel may show the one-time offer to force an OOC toggle on in the
  preset.
- `src/lib/Others/PopupEditor.svelte`, `src/ts/popupEditorSession.svelte.ts` (`startPopupEditorSession`,
  `closePopupEditorSession`, `isPopupEditorSessionCurrent`, `popUpEditorStore`), `src/ts/gui/popupEditorMode.ts`
  (per-device Monaco/textarea).
- `startPopupEditorSession` returns a handle whose `closed` settles with a `PopupResult` reason: `accept`, `invalidate`,
  `unmount`, or `supersede`. Only an accepted, writable result may write back (`canApplyPopupEditorResult`). Each
  session registers an [editor draft](#editor-drafts), so other closes keep changed text.
- `PopupEditor` imports `src/lib/Others/MonacoEditor.svelte` only when the device chooses Monaco. Keep
  `editContext: false` for the textarea input and [global hotkeys](app-shell.md#hotkeys-and-observers). Language and
  theme are set at mount. The editor follows the session's `readonly` through `readOnly`, so a lock can change while the
  popup stays open. CBS runs in the popup preview. Monaco has no CBS language support.
- `src/lib/Others/PromptCacheInspectorModal.svelte`: the prompt and cache inspector. `openPromptInspector` in
  `src/ts/promptInspector.svelte.ts` opens it from the context meter and from an alert, and `App` mounts it. From `lg`
  up the diff tab fills the body: its two columns scroll on their own above a minimum height, under which the body
  scrolls. Below `lg` the cards flow in the body. In a scrolling flex column, a child that sets `overflow` needs
  `shrink-0`, or it shrinks below its content and cuts it off.
- HypaV3 modal/progress UI is chat-specific; its data and task fences belong to [memory](memory.md).

### Editor drafts

- `src/ts/gui/editorDrafts.svelte.ts` keeps unsaved editor text in tab memory. A changed draft holds the
  [close warning](resource-sync.md#unload) until a hidden page has filed it as a
  [recovery draft](draft-recovery.md#recovery-drafts).
- A panel owns a scope (`useEditorDraftScope` or `createEditorDraftScope`). Fields register through `useEditorDraft` and
  share the nearest scope by context. A dirty scope's `leave` asks Stay, Keep and leave, or Discard
  (`chooseDraftLeave`). A kept or unmounted field becomes `preserved`, as does a text while no editor shows it (`show`).
  An `untouched` form, which was only opened, is dropped instead.
- `restoreEditorDraft` returns a kept draft only for the same identity and saved base. A changed base marks it
  `conflicted`. `savedEditorDraft` clears a draft only when its submitted version is still current.
- `src/lib/Others/UnsavedEditorDrafts.svelte`, which `App` mounts, lists preserved and conflicted drafts for copying or
  discarding. Popup editor sessions, [message editors](chat-store.md#message-editor-drafts), `MemoPanel`, the Structured
  Memory tabs, HypaV3 reroll previews, `TriggerV2List`, and `PluginSettings` use the registry.
- Its box stands at the lower right in the lowest gap that it fits into (`freeSpace`) between elements marked with
  `{@attach keepClear}` (`src/ts/gui/keepClear.svelte.ts`). Mark what a person types into, presses or reads there: the
  message box, whatever stands or opens over it, the OOC question box, the status of handed-over jobs and the character
  list's Add button are. So are the [progress windows](#other-ui), which use `freeSpace` as well: each box keeps off
  those that `App` mounts before it, from the memory pill up to the drafts.

### GUI primitives

- `src/lib/UI/GUI/SelectInput.svelte` (`risu-select`) reads a missing value as null to avoid selecting and saving the
  first option on mount. `src/lib/UI/GUI/CheckInput.svelte` reads a missing value as false without writing it. A user
  change writes and notifies once.
- See the component headers for `src/lib/UI/GUI/SliderInput.svelte`, `src/lib/UI/GUI/OptionalInput.svelte`,
  `src/lib/UI/GUI/SegmentedControl.svelte` and `src/lib/UI/GUI/TextAreaResizable.svelte`.
- `src/lib/UI/GUI/SecretInput.svelte` shows [credential status](llm-credentials.md#credentials) and drops the
  replacement draft when the kind or path changes. `src/lib/UI/GUI/TextInput.svelte`'s `secret` prop marks even a
  visible field with `data-plugin-secret`.
- `src/lib/UI/GUI/Alert.svelte`: inline status box with an `actions` snippet. Its header has the color and `role` rules.
  Dialogs stay with `src/ts/alert.ts`.
- `src/lib/UI/GUI/NumberInput.svelte`: see `editing` and `seen` for the binding rules when a setter refuses an entry.
  Adopting a distinct outside value resets the displayed draft and its comparison baseline.
- `src/lib/UI/GUI/MultiLangDisplay.svelte` skips blank translations. A new value or UI language resets the choice to the
  UI language, English, the free text (`xx`), or the first available translation, in that order.
- `src/lib/UI/GUI/MultiLangInput.svelte` commits to `value` only on user text input, resyncs on `value` and
  `popupEditorContext` changes (promoting plain `xx` without mutating `value` and resetting `addingLang`), preserves
  non-empty `xx` preambles, prunes other empty draft tabs on switch, filters existing languages out of `+` with an
  overwrite guard, and passes `optimaizedInput={false}` with a language-scoped `popupEditorContext` to `TextAreaInput`.
- `src/lib/UI/GUI/TextAreaInput.svelte`: textarea with an expandable popup. Its header defines popup guards through
  `popupEditorContext` and `onPopupUnsaved`. `PromptDataItem` and `RegexData` use `recordValueIdentity` to replace the
  context only on an owner or row change, so remote replacement drops the write-back and the changed text stays an
  unsaved [editor draft](#editor-drafts). `LoreEntryFields` uses `onPopupUnsaved` to show unsaved text for copying
  through `alertNormal`.
- `src/lib/UI/GUI/LazyFileSrc.svelte` (object-URL ownership and `thumbnailSize` are in [assets](assets.md)) and
  `src/lib/UI/GUI/LazyCharImage.svelte` (256/512 server thumbnails, `thumb`) defer reads until near the viewport.
- `src/ts/gui/tooltip.ts` (`tooltip`, `tooltipRight`) and `src/ts/gui/longtouch.ts` (`longpress`): Svelte actions for
  hover labels and hold gestures. A completed mouse or touch hold consumes its release click so that the message removal
  button runs only one action.

### Editor token counts

- Use `createTokenCountField` (`src/ts/tokenCountField.ts`) for editor counts. Its header and
  [tab token counting](tokenizers.md#tab-token-counting) define the lifecycle. See `ContextMeter` for a scoped draft
  estimate and `src/lib/SideBars/ChatNoteEditor.svelte` for a field count. Closing the sidebar resets the note count and
  cancels any pending work while the editor stays mounted. `CharConfig` updates its fields only while its main tab shows
  them, so other tabs send no count.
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
  `data-dialogs`, `data-plugins-off`, `data-busy`, and each command's `data-command-id`, `data-command-type`,
  `data-command-state` and optional `data-command-code`. Change producer and reader together, including the
  [terminal and reload notices](global-api.md#terminal-and-reload-notices). See
  [headless host](build-test-platforms.md#headless-host).
- `src/lib/Others/GenerationProgressWindow.svelte`: the [live feed](live-updates.md#feed-connection)'s non-preview jobs
  and active message translations (`activeStoredTranslations` and `runningRenderedTranslations`, with Cancel on stored
  translation rows). Its header covers settings, ordering and navigation. Both it and `HypaV3Progress.svelte` follow
  `settings.ui.progressIndicatorPosition`: `bottom-right` by default, in [free space](#editor-drafts), or a fixed place
  at `top-right` / `bottom-left`, where `App` passes `memoryProgressShown` so the two stack without overlapping.
- `src/ts/gui/lazyComponent.svelte.ts` (`lazyComponent`): a component whose import starts on first read and stays
  cached. A failed import is logged and retried on the next read. `App`, `ChatScreen`, `Sidebar`, `AlertComp`,
  `Settings.svelte`, and the playground menu mount rarely used screens through it.
- `src/lib/Others/SavePopupIcon.svelte`: the save status, including the
  [unconfirmed-save warning](resource-sync.md#state).
- `src/lib/ChatScreens/Suggestion.svelte` owns the [automatic suggestions](#automatic-suggestions) strip.

### Character catalog and recent chats

- `src/lib/Mobile/MobileCharacters.svelte`: the list view of the character grid (`src/lib/Others/GridCatalog.svelte`,
  owned by [characters and modules](characters-modules.md#character-editor)). There is no separate mobile shell; small
  screens use the desktop layout.
- `GridCatalog` uses `sortAndFilterCharacters` (`src/lib/Others/characterCatalog.ts`) in simple, grid and list views and
  `countCatalogCharacters` in Trash and Recent Chats. Both filter active characters by favorites and name. Trash filters
  deleted records by name, including archived groups.
- The `default` order is `settings.characterOrder` with folder members in place (`flattenCharacterOrder`). `recent` and
  `favorite` use `characterLastChattedAt` ([last chatted](chat-store.md#last-chatted)). The sort mode is per device
  (`readCharacterSortMode`).
- `src/lib/Others/CharacterActions.svelte` (star and menu buttons) and `src/lib/Others/CharacterContextMenu.svelte` call
  `toggleCharacterFavorite`, `duplicateCharacter` and `removeChar` in `src/ts/characters.ts`. Favorites are
  `settings.ui.characterFavorites`, so they follow the `ui` section across devices.
- `CharacterContextMenu` is a fixed `z-50` element that `GridCatalog` mounts, not a portal. Its window capture listener
  takes arrow keys, Home, End and Escape. Outside press or Tab closes it, and every action closes it first.
- Its merge item calls `onMerge`, and `GridCatalog` then renders `src/lib/Others/CharacterVersionMergeDialog.svelte`
  with that row as the source; `CharConfig`'s share tab opens the same dialog. The dialog mounts through `Portal`,
  closes on backdrop press or Escape (yielding to alerts, the terminal notice, and IME composition) except while its
  request runs, and after a merge offers `removeChar` for the source. See
  [character versions](characters-modules.md#character-versions).
- `src/lib/UI/recentChatsProjection.ts` (`collectRecentChats`) projects chat summaries (`chatSummaryList`) and never
  loads a conversation. It skips trashed characters and chats, archived groups, the playground, and chats without a
  positive `lastMessageAt`, and sorts newest first. The catalog takes a snapshot of `lastMessagePreview`.
  [Home](app-shell.md#home-screen) uses `chatSummaryList(chaId, "live")` so streamed text updates the visible rows and
  search without sorting the list again. See [last chatted](chat-store.md#last-chatted).
- `src/lib/UI/RecentChatsList.svelte` filters the projected rows once (`filterRecentChats`) for its own search box or
  the caller's `searchQuery` before applying the collapsed limit. Rows open through `openPinnedChat`. Callers pass
  status maps built with `src/lib/SideBars/chatStatus.ts`.

### Theme

- `src/styles.css`: the Tailwind v4 `@theme` tokens map `--color-<name>` to `var(--risu-theme-<name>)`; its comments
  hold the `risu-select`, `.chat-message-container.far`, and `:root` `color-scheme` rules.
- `src/ts/gui/colorscheme.ts`: `updateColorScheme`, `updateTextThemeAndCSS` apply the saved palette and custom text/CSS.
  `src/ts/gui/animation.ts` `updateAnimationSpeed` and `src/ts/gui/guisize.ts` `updateGuisize` apply the other display
  values. Boot calls these together ([app shell](app-shell.md#boot)); `src/ts/gui/displayApply.ts`
  `applyDisplaySettings` runs all four for the writers named under Flows.
- Native controls, prose inversion and built-in chat text colors share the dark fallback for an unknown palette type.
- A message row takes its text colors for the surface it is drawn on, which `messageSurface` names. The bubbles of
  `mobilechat` and `cardboard` are light under every palette. The cards of `metatron` and the screen between a picture
  and the text follow the palette's type, but stay dark for a person's own text color that is light or that the app
  cannot read as a color (most names, `var()`).
- On the page and in the bookmark list, a built-in text color with a contrast under 4.5, or under 4 with a dark palette,
  is changed for the row alone: dialogs, the OOC panel and the rich copy read the root's variables. A person's own text
  color with a contrast under 2 on a light page means that they draw a dark card or page of their own: the row takes the
  colors for a dark surface there.
- A card can draw a panel of its own in a message. On a light surface the app's quotes and italics take the color of the
  text around them in every element with a class of the card, and all text takes the color of a panel whose `style` has
  a solid background and a text color (`[data-light-tones]` in `src/styles.css`).
- On a bubble under a dark palette (`[data-dark-page]`), a translucent background counts as well unless it is white. A
  panel whose `style` has no text color takes the one that a `style` around it sets, or else the page's colors, and in
  every element with a class of the card all text takes the color around it. A dark panel without a text color of its
  own that comes from a class, or stands in an element with one, is not recognized and is hard to read there.

## Flows

- `App` mounts `Sidebar` beside `ChatScreen`, which wraps `DefaultChatScreen` ([chat screen](chat-screen.md#flows)). See
  [Transcript flows](chat-transcript.md#flows) for the row chain.

### Sidebar actions

- Row buttons stop click propagation to the row's open handler. `chatOptions` captures the row before the dialog and
  rechecks active membership before opening settings, checkpoints or history. Both copy actions pin the source while
  loading and select the copy without opening it.
- A full copy loads the entire chat for `createInheritingChat`. A settings-only copy reads
  [settings](chat-metadata.md#chat-fields) from the [chat window](chat-store.md#selection) with
  `ensureChatWindowLoaded`. `chatSettingsCopy` picks the fields for `createChat`, which clones them. Both copies omit
  the sidebar pin (`pinned`) and keep the source's card selection (`characterVersionId`).
- Restore acts without confirmation. Delete forever and Empty trash ask once. `emptyTrash` captures refs and
  [trash tokens](chat-checkpoints.md#chat-trash) before asking, for the entire character's trash regardless of filter.
  It reports a combined failure list. Both confirmations warn that earlier history captures can remain. Folder deletion
  clears `folderId` only on active chats still in that folder (`setChatMeta`'s `expectFolderId`).
- `ChatCheckpointsDialog.svelte` closes with a notice when its chat is trashed. Its Save, Load, Rename and Delete
  actions recheck the captured chat after their prompt (`stillHere`); one that stops there reads no list (`act`).

### Automatic suggestions

- On a `localSends` reservation, `Suggestion.svelte` snapshots `suggestionInputs` across remounts when possible. These
  are the last ten rows, the effective character and persona names, binding IDs, prompt and submodel. Without a snapshot
  it clears stored suggestions on load or at the start. At the end, changed or unreadable inputs or a stale chat clear
  the list. An unchanged, nonempty list costs no write or request.
- The [server runner](server-generation.md#prompt-job-execution) clears stored suggestions in the same write that
  appends the input or reply, even if the sending tab closes. A tab observing the job through the
  [generation badge](chat-pipeline.md#state) waits for completion and any pending chat refresh before requesting
  suggestions. A request interrupted by that job or a chat switch queues once for the same owner across remounts.
- `requestSuggestions` pins the chat through the answer. When `heldTail` lacks rows, it tries a
  [detached read](chat-store.md#selection) before a full load. A translation or memory save can advance the revision
  without invalidating the inputs or stored list. Verifying an answer after a revision change re-reads a detached tail
  and never forces a full load.
- An answer that a token limit cut off is not stored: the strip names the setting to raise, until another device stores
  a list. The page remembers that request (`cutOffRequests`), and a mount or a reservation without a reply does not send
  it again. Changed inputs, a changed prompt preset and the refresh button do.
- Both prompt formats omit paired `<Thoughts>` blocks, comments and hidden keys while retaining the original rows for
  comparison. `suggestionBatch` numbers short, single-line options for one translation. If numbering or line boundaries
  change, the strip translates options separately. The send button uses the original text.

### Display settings

- Theme: a remote `ui` record (`watchRemoteRecords`), an applied `ui` recovery draft (`applyRecoveryDraft`), and a
  plugin database write of a `ui` field (`applyPluginKey`) call `applyDisplaySettings`; the display settings and the
  plugin theme APIs call the applier they change. Every color-scheme writer also calls `updateTextThemeAndCSS`, whose
  font colors follow the scheme's `type`.
- `updateGuisize` applies `settings.ui.heightMode` at boot, on edits to the `adv.heightMode` control in Display settings
  and on display refreshes. Normal clears the inline `--risu-height-size` so the stylesheet sets the height.

## State

- Components read settings and character/chat records through their [record views](persistence.md). Writes queue
  persistence through the owning store.
- `src/ts/stores.svelte.ts` owns structural refresh via `ReloadGUIPointer` and per-row remount counters via
  `ReloadChatPointer`. Rows read their counter through `chatRowReload`, so a bump wakes only that row. See
  `reloadChatKey` for the message-id and index fallback and see
  [Transcript rows](chat-transcript.md#transcript-rows-and-the-mount-hold) for remounting.
- `BackgroundDom` keeps the last sanitized HTML mounted while the transcript changes and replaces it only when the
  rendered output differs. An unchanged CBS expansion skips another transform unless scripts or further CBS may read the
  transcript. A chat, card, template or CSS policy change or a `ReloadGUIPointer` bump clears it first.
- `src/ts/gui/itemFolderFold.svelte.ts` keeps per-device fold state (`isFolderFolded`, `setFolderFolded`), one list per
  folder kind. The module catalog and the chat's module menu share the module list. `botpreset.svelte` and
  `PluginSettings.svelte` fold preset, model preset and plugin folders. Folder membership is server-backed. The persona
  grid navigates into one folder in component state and reads no fold state
  ([characters and modules](characters-modules.md#personas-and-conversion)).
- Display settings come from `settings.ui` (`SECTION_FIELDS.ui` in `shared/sections.ts`). `theme` controls layout and
  row variants. `colorScheme` and the text, sizing and animation settings are applied to CSS variables, the scheme type
  store, and the sizing stores by their [appliers](#theme).

## Coupling

- The [chat screen](chat-screen.md#coupling) mounts beside the sidebar and uses this guide's dialogs, layers and
  primitives.
- The sidebar shares binding, memory, and translation controls with their owning areas. See
  [Chat binding](chat-metadata.md#chat-binding), [Memory](memory.md), and [Translation](translation.md).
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
- HTML boundaries:
  - `ChatBody` sanitizes body HTML through `shownBody` and uses the fixed `LOADING_HTML` literal for the loading
    indicator. `BackgroundDom` and suggestions render sanitized parser output. `setChatPanel` in
    `src/ts/plugins/apiV3/v3.svelte.ts` sanitizes panel HTML before publish. Preserve its
    [`globalStyle` check](plugin-sandbox.md#permission-list).
  - `ChatBody`'s `finishedRows` holds only sanitized output and style descriptors, taken before `checkImg` or media
    recovery touch the DOM, so a remount hit never sends unsanitized HTML to `{@html}`.
  - Custom GUI rendering uses `risuChatParser` with `guiStyles`, so that CBS gives
    [text and values, but no markup or CSS of its own](cbs-rendering/display.md#invariants). Ordinary prompt CBS keeps
    raw values. `renderGuiHtmlPart` whitelists tags and keeps link targets starting with `https`.
  - Preserve [safe boot's CSS switch](app-shell.md#safe-boot) for `CustomCSSStore` and the `customHTML` row theme.
- Key editable lists by entry and bind through guarded getters and setters. Chrome fires `change` when removing a
  focused, edited control. Binding `list[i]` in an unkeyed `#each` can then write to the new row at that index.
  `CharConfig` and `ModuleMenu` [release name focus](characters-modules.md#asset-list-rows) on owner or outside row
  replacement. `LoreBookList` [checks live-list membership](lorebook-editor.md#lorebook-rows-and-writers).
- `TextAreaInput` stores on `input` only. For fields that store on `change`, `selectPreset` and `selectCharacter` blur
  the focused box before the selection changes, so the edit reaches the record it was made for.
- Runes and legacy stores are mixed: `$state`/`$derived`/`$props`/`$bindable`/snippets alongside `writable` stores,
  `.subscribe`, `createEventDispatcher`, and `on:save`. Match the local component.
- Primitive prop convention: an `interface Props`, destructured with `$props()`, `$bindable()` for mutable values,
  callback props (`onclick`, `onchange`), and `children: Snippet`.

## Recipes

- Add a sidebar chat operation: `SideChatList.svelte`, plus `Chat` in `shared/database.ts` if the shape changes. Write
  through the chat module, open a chat with `changeChatTo` (or only select it with `selectChat`), and bump
  `ReloadGUIPointer` where the operation needs a structural refresh. Use `openPinnedChat` for cross-character pins.
- Add a form primitive: follow the prop convention in `src/lib/UI/GUI/` and add cases to `guiRendering.test.ts`.
- Add a popup or portal: follow the nearest pattern in [Dialogs, popovers, and portals](#dialogs-popovers-and-portals).
  Use the caller's state for a local popover or a shared store when the trigger and app-mounted host need one. Clean up
  mounts and listeners.
- For a palette color, add a root variable and `@theme` token in `src/styles.css`, then update `ColorScheme` in
  `shared/settings.ts`, `defaultColorScheme` in `shared/colorScheme.ts`, the presets, `importColorScheme` and the
  applier in `src/ts/gui/colorscheme.ts`, and `src/lib/Setting/Pages/Display/CustomColorSchemeEditor.svelte`. A fixed
  shade needs only the root variable and `@theme` token.

## Tests

- Focused:
  `pnpm --silent test:agent src/lib/ChatScreens src/lib/SideBars src/lib/UI src/lib/Others src/lib/Mobile src/ts/gui`,
  plus `src/ts/{tokenCountField,stores.popupEditorSession}.test.ts` for the logic outside those folders
  (`src/lib/UI/GUI/MultiLangInput.test.ts` covers `MultiLangInput` resyncing, tab pruning, and `+` filtering).
- `slow`: none in this guide's paths.
- Run browser specs by path with `pnpm --silent test:agent --e2e <spec>`. `e2e/personaBinding.spec.ts` covers the
  binding panel and Chat Settings dialog, `e2e/readersCharacters.spec.ts` covers sidebar folders and character
  selection, and `e2e/welcomeAndChatSettings.spec.ts` covers icons and chat settings.
- `e2e/stage5Features.spec.ts` exercises folder persistence, catalog sort and favorites, menu duplication and Recent
  Chats preview, status, search and navigation. `e2e/chatHistoryAndTrash.spec.ts` covers restoring a trashed chat.
- `e2e/perChatSends.spec.ts` checks suggestions in concurrent chats. `e2e/oocSession.spec.ts` covers OOC streaming,
  switching chats and Stop. `e2e/transformAndWindowedSeam.spec.ts` covers unloaded OOC and DevTool data.
- `e2e` for layers: `e2e/popupEditorLayers.spec.ts` (popup editor and alert stacking, Escape ownership, a press dragged
  out over the backdrop). `backdropDismiss.test.ts` covers the helper; tests press with `press` from
  `src/ts/tests/pointerPress.ts`.
- `e2e/promptCacheInspector.spec.ts` measures the inspector's diff tab in wide, short and narrow windows and its jump to
  the first break. `PromptCacheInspectorModal.test.ts` checks its content in happy-dom, which computes no layout.
- `mountDraftBox` in `src/ts/tests/draftBox.ts` lists an unsaved draft beside elements whose place the test gives, and
  returns how far its box stands above the lower edge.
- `installFlatDatabase.ts` ([persistence](persistence.md#tests)) gives most component tests their records.
- `changeSelect` in `src/lib/UI/tests/changeSelect.ts` dispatches a single-select change in happy-dom. During dispatch
  it answers Svelte's `:checked` lookup from `selectedIndex`. Callers flush component updates as needed.
- `PreviewObserver` in `src/lib/UI/tests/previewObserver.ts` controls visibility in `LazyCharImage.test.ts` and
  `LazyFileSrc.test.ts`. The file preview tests check that the component releases its hold and ignores late results
  after a path change or unmount.
- `src/lib/Others/MonacoEditor.test.ts` stubs Monaco and its workers to check the editor options.
  `src/lib/Others/PopupEditor.backdrop.test.ts` drives presses across the editor boundary.
- `src/lib/ChatScreens/Chat.colors.test.ts` compiles the real `src/styles.css` and computes the contrast of every text
  of a mounted row, for each color scheme preset and built-in text color setting.
- `OocPanel.test.ts` mocks the OOC module and stands in for `ChatBody` with `tests/OocChatBodyStub.svelte`.
  `OocBookmarkLayers.svelte` mounts bookmarks and OOC together for Escape priority.
- `GenerationProgressWindow.test.ts` drives the window from the real progress store with fake `Date` and intervals, and
  mocks `openPinnedChat` at the module boundary.
- `src/lib/UI/tests/`: `reactiveProps.svelte.ts` changes a mounted component's props from a `.test.ts` file;
  `LazyCharImageFixture.svelte` awaits the image as real consumers do. `ChatStyleProviderFixture.svelte`
  (`src/lib/ChatScreens/tests/`) provides the `ChatStyleRegistry` the chat screen would.
- Browser script: `util/playwright/checkSidebarChatStatus.mjs` covers the status badges.
- Not tested in the browser: responsive interaction across the sidebar and catalog, the character row menu's placement
  and keyboard navigation, the OOC panel's wide and narrow layouts, and display scripts on a streamed OOC answer.
  `GridCatalog.test.ts` covers Escape and row actions and `RecentChatsList.test.ts` covers expansion in happy-dom.
- Not tested automatically: lost-follow recovery. Switch away from a running chat, stop the server until reattach
  attempts fail, confirm its recovery badges, then restart the server and reopen the chat.

## Known Hazards

### Limitations

- `src/lib/Others/PopupEditor.svelte` keeps only the text across its Monaco toggle: the textarea or the Monaco model is
  recreated, so selection and undo history are lost. One model across the switch is a larger editor-lifetime change.
  Observed by the
  [cross-plan review](../reports/audits/finished-plans/cross-plan-2026-10-29.md#noted-not-recommended-to-fix). Decision:
  text-only toggle contract kept, commit `634bc14c7`.

### Gotchas

- The avatar variant of `ChatStatusBadge.svelte` uses `pointer-events-none`, so a badge-level `title` cannot supply
  hover text; `Sidebar.svelte` adds status to the avatar name and `PinnedChatsRail.svelte` puts it in the row's `title`.
