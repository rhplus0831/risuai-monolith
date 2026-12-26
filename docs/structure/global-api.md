# Global API, Utilities, Alerts

## Scope

- Owns the client facade's writers, downloads, chat navigation and fold state, plus utility helpers, alerts, toasts,
  terminal and reload notices, and Iris.
- See [assets](assets.md#scope) for asset sources and batching, [network jobs](network-jobs.md#scope) for fetch and
  request logs, [resource sync](resource-sync.md#save-cycle) for saves and their indicator, and
  [plugin sandbox](plugin-sandbox.md#scope) for the plugin host API.

## Files

### Other `globalApi` exports

- `src/ts/globalApi.svelte.ts`: the client facade. Read the export comments for `LocalWriter`, `VirtualWriter`,
  `BlankWriter`, `AppendableBuffer`, `downloadFile`, and `openURL`.
- For [streamed downloads](#streamed-downloads) start at `LocalWriter`. Module export can also use `VirtualWriter` for
  in-memory bytes. JSON card export uses `BlankWriter` and calls `downloadFile` directly.
- Chat navigation starts at `changeChatTo` and `openPinnedChat`. `createChatCopyName` generates Copy, Branch, and
  Settings names against the active chats of the target character.
- `getLanguageCodes` lists named two-letter codes for translation or localizes a supplied list for Whisper subtitles.
  `getVersionString` reports the compatibility version. `aiLawApplies` exposes the page's AI disclosure flag.
- The network exports (`globalFetch`, `GlobalFetchArgs`, `fetchNative`, `addFetchLog`, `appendFetchLog`, `getFetchLogs`,
  `getFetchData`) are owned by [network jobs](network-jobs.md#scope).
- `src/ts/chatFold.svelte.ts` owns `chatFoldedState`, `chatFoldedStateMessageIndex`, and `foldChatToMessage`.

### `util.ts`

- `src/ts/util.ts` re-exports `pickHashRand` from `shared/hashRand.ts`. The server CBS host, Lua and RisuAccess import
  it directly.
- `src/ts/util.ts`: DOM file pickers (`selectSingleFile`, `selectMultipleFile`, `selectFileByDom`,
  `selectSingleFileHandle`, `selectMultipleFileHandles`).
- `src/ts/util/keypair.ts` keeps DPoP key storage (`openKeypairStoreDB`, `saveKeypairStore`, `getKeypairStore`)
  independent of UI modules during boot.
- Pass lowercase extensions without a leading dot to the pickers. `selectFileByDom` adds the dots for `accept` and
  lowercases extensions when filtering. Callers still receive the original filenames. The allow-all setting, iOS and a
  leading `"*"` bypass the filter. `accept` is only a hint on other devices, so `onRefused` tells the composer of each
  file the filter drops. Other callers drop them silently.
- The handle helpers return unread files for streaming or [queued reads](assets.md#asset-queues). The byte helpers read
  immediately. A cancelled or empty selection yields `null` from the single-file helpers and `[]` from the multiple-file
  helpers and `selectFileByDom`.
- `displayPersona` backs `getUserName`, `getUserIcon` and `getPersonaPrompt`. Pass the displayed chat ref for another
  chat's export or rendering. Its [binding](chat-metadata.md#chat-binding) can resolve while the transcript is unloaded.
  `replacePlaceholders` inserts character and persona names literally into the suggestion prompt.
- `getNodetextToSentence` flattens a rendered paragraph to Markdown-like text for `translateHTML`'s
  [combine translation](translation.md#translator). Its comment covers the line break after a `<br>`.
- `encodeMultilangString` prepends `data.xx` once, skips `xx` in the section loop and empty sections, and ignores
  prototype-pollution keys; `parseMultilangString` guards non-string inputs, preserves empty sections, consumes
  separator newlines so `xx` keeps exact preamble text, and ignores prototype-pollution keys.
- Name an exported file after its record with `fileNamePart`, which replaces characters that a file system refuses.

### Alert queue

- `src/ts/alertQueue.ts`: `createAlertQueue`, `AlertQueue`, `AlertDialog`, `NEXT_DIALOG_GAP_MS`, and
  `createDialogKeyGate`. See the module header for ordering and `src/ts/hotkey.ts`'s `initHotkey` for key handling.

### Alert helpers and `AlertComp`

- `src/ts/alert.ts`: helpers over the alert slot. Start at `alertData` for the payload, `openAlertDialog` for an
  individual dialog handle, and `alertWait`, `alertToast`, and `alertClear` for status ownership. See the helper
  comments for each answer shape.
- `src/lib/Others/AlertComp.svelte` renders and answers the visible alert. Its header owns dismissals and keyboard
  handling. See `restoreDialogFocus` for focus across the queue. Opening error details loads the source-map translator
  on demand. See `loadTranslatedTrace` for stale-trace guards.
- `src/lib/Others/AlertToast.svelte`: bottom-right toast. See `TOAST_DURATION_MS` and `release` for timing and `click`
  for selection-aware dismissal.

### Terminal and reload notices

- `src/ts/alert.ts`: see `alertTerminal`, `terminalNotice`, `terminalNoticeShown`, and `acknowledgeTerminalNotice` for
  restore acknowledgement. See `alertReloadNotice`, `reloadNotice`, and `dismissReloadNotice` for distinct notice
  reasons and dismissal order, and `refusedDrafts` for refused changes that wait as
  [recovery drafts](draft-recovery.md#conflict-capture), all told in one notice.
- `src/lib/Others/TerminalNotice.svelte` renders the restore notice; it prevents default `Escape` keydown events (with
  `oncancel`/`onclose` fallbacks) so repeated `Escape` strokes never close the modal or leak keys.
  `src/lib/Others/ReloadNotice.svelte` renders the save and refusal notices, the independent reminders of recovery
  drafts and of edits still waiting for recovery, and the [server upgrade notice](network-jobs.md#server-upgrade-notice)
  with its reload button, which files unsaved editor text first. Their headers describe layers and input.
- [Headless host](build-test-platforms.md#headless-host) reads `data-terminal-notice` on the terminal dialog and finds
  its single OK button there. `data-reload-notice` identifies the reload panel only while it shows a reload reason.
  `data-server-update-notice` carries the server build id on the upgrade block, and its reload control lives inside
  `[data-server-update-reload] button`; `util/headlessHost.mjs` clicks it once per target build when idle and settled.
  Change these selectors with `util/headlessHost.mjs` and see the [host lock](ui-theming.md#other-ui).

### Other modules

- `src/ts/util/koreanSearch.ts`: shared matcher for list filters and settings search. See `prepareQuery`, `matchText`,
  `MATCH_SCORE`, and `matchesAny`.
- `src/ts/dragTypes.ts`: the `RISU_*_DRAG_TYPE` MIME markers used to keep in-app drags out of file import.
- `src/ts/iris.ts` builds RisuAccess instructions in `getIrisSystemPrompt` and `compactIrisPrompt`.
  `src/lib/Others/IrisModal.svelte` owns [questions and history](#iris), using `src/etc/Airisu.webp` for the portrait.
- `src/ts/sourcemap.ts`'s `translateStackTrace` resolves original stack positions. `src/ts/licenses.ts`'s
  `CCLicenseData` maps Creative Commons licenses. `src/ts/util/inlayTokens.ts` re-exports `replaceInlayTokens` from
  `shared/inlayTokens.ts`, which HypaV3 summaries use to replace inlay tokens.
- `src/ts/hash.ts` exports `hasher` for SHA-256 of bytes as lowercase hex. See [hash consumers](#hash-consumers).
- `shared/textHash.ts` exports `textHash` and incremental `TextHash`. See [hash consumers](#hash-consumers) before
  changing the output.

## Flows

### Streamed downloads

- [Card and module exports](characters-modules.md#card-export) and `streamToFile` in `src/ts/drive/streamToFile.ts` for
  [backups](backup-sync-hub.md#files) and [chat history](chat-history.md) use `LocalWriter`.
- `openDownload` transfers a readable stream to the [app worker](build-test-platforms.md#service-worker-and-pwa). The
  tab requests the one-use path in a hidden frame and waits for the worker's `started` acknowledgement before writing.
  The 15-second deadline covers both steps. A timeout after requesting the path stops the export to avoid a duplicate
  download. Pass the cancellation signal to `init` so Cancel can interrupt even a stalled write.
- With no controlling worker, unsupported stream transfer or no path offered in time, `blobDownload` buffers the whole
  file until close. Large downloads on this path can exhaust tab memory.

### Dialogs and navigation

- `alert.ts` helpers enqueue dialogs in the store instantiated in `src/ts/stores.svelte.ts`. `AlertComp` or `initHotkey`
  answers the visible dialog. Identical consecutive notices can share one answer. During the gap before a queued dialog,
  the slot reads `none` with `dialogPending` set. `doingAlert()` also covers this gap and progress overlays.
- `alertToast` and `errorAlert` forward entries to the opt-in [browser log](diagnostics.md#browser) before installing
  their status or dialog.
- The model button in [a message row](chat-transcript.md#message-row) calls `alertRequestData`. `AlertComp` shows token
  counts, metadata, and any saved prompt. `alertRequestLogs` opens request history separately.
- Close the owning dialog before opening its follow-up. The job error opens request history with its job filter. See the
  [request history viewer](diagnostics.md#browser) and `ServerRequestHistory.svelte` for its close before confirmation
  or a share error.
- `openPinnedChat` checks for a selectable owner and an active chat before selecting the chat ahead of the character.
  This order loads the target without loading the owner's previous chat. `changeChatTo` opens the screen and bumps the
  refresh pointer only after selection succeeds.
- `withServerImportWait` in `src/ts/storage/serverImportClient.ts` and `streamToFile` pass the same Cancel action and
  `keepAcrossDialogs` to each run's `alertWait` updates. The queue hides the wait behind dialogs and preserves it
  through toasts. Cancel aborts the transfer. Cleanup retires the last wait by identity.

### Iris

- `submitUserInput` checks `auxRequestRefusal` before taking the question out of the input
  ([off on this device](plugin-sandbox.md#off-on-this-device)). `requestLLM` sends the RisuAccess tools separately from
  the system prompt through `requestChatData` in `otherAx` mode.
- `requestHistory` reserves space for instructions, tools, the question and response. It counts recent history backwards
  with the resolved auxiliary model's tokenizer and profile override
  ([tokenizer fallbacks](tokenizers.md#tokenizer-selection-and-server-counting)). It keeps whole preceding turns.
- When the question or previous turn does not fit, `compactIrisPrompt` shortens instructions and describes repeated
  arguments once, keeping every tool. Iris uses the cheaper estimate, warns if it omits all earlier exchanges and stops
  before sending if the question still exceeds the budget.

## State

- `createAlertQueue` owns pending dialogs and the replaceable status. The terminal and reload notices have separate
  stores in `alert.ts`, with components mounted independently in `src/App.svelte`. The
  [server upgrade notice](network-jobs.md#server-upgrade-notice)'s store is `serverUpdateNotice` in
  `src/ts/network/serverUpdateNotice.ts`.
- `chatFold.svelte.ts` owns the transient fold target and synchronous derived index. Its module header describes when
  the target clears and why reads stay scoped to the selected chat.
- Iris saves both sides of a successful turn together in the full server-backed `settings.ui.irisDialogue` log. See the
  `IrisModal` header for boot import. Reply cleanup keeps parenthetical name suffixes while removing recognized leading
  actions. `pendingReply` and `retryQuestion` survive modal remounts and restore a failed question. `resetDialogue`
  invalidates a pending reply.

## Coupling

### Facade and alert consumers

- `globalApi.svelte.ts` re-exports `saving` from `src/ts/storage/resourceSync.svelte.ts`, `checkCharOrder` from
  `src/ts/storage/characterOrder.ts`, and the chat-fold helpers from `src/ts/chatFold.svelte.ts`.
- `alertInput` takes `{ secret: true }` as its fourth argument. `AlertComp` passes it to `TextInput`, whose
  `data-plugin-secret` marker excludes credentials, including visibly typed text, from
  [plugin keyboard listeners](plugin-sandbox.md#limitations).
- The save adapter emits `resourceReloaded`, or a notice that names a chat's refused changes (`takeRefusedChanges`) and
  holds their text where the browser keeps no recovery drafts. Where it keeps them, both go to `refusedDrafts` instead.
  Other writers use the same reload notice for chat trash, a refused memory, translation or OOC answer edit, and a
  character write refused in favor of character trash. At restore, `resourceSync.svelte.ts` waits for the terminal
  notice's OK before reloading. The plugin key gate stays closed through the acknowledgement and reload.
- Review in `ReloadNotice` and Settings open the same [recovery dialog](draft-recovery.md#recovery-drafts).
  `ReloadNotice` renders `RecoveryDrafts.svelte` outside the notice panel, so Settings can open it after dismissal.
- `alertChatOptions` offers Chat History. `SideChatList.svelte` rechecks the captured chat's active membership before
  opening its [capture dialog](chat-history.md#routes-and-client).
- A popup editor opened from an alert records it as its parent (`parentAlertForElement` in `alertQueue.ts`, called by
  `src/ts/popupEditorSession.svelte.ts`). The lookup finds a connected opener's `data-alert-dialog` ancestor registered
  with `registerAlertLayer` whose handle is the visible alert; otherwise the editor has no parent.
  `onVisibleAlertRemoval` closes that editor as `invalidate` when the alert leaves, and `alertLayerZIndex`
  (`src/ts/gui/dialogLayers.ts`) paints other alerts above the editor
  ([layers](ui-theming.md#dialogs-popovers-and-portals)).

### Hash consumers

- `characterCards.ts` checks the encrypted bytes of an `rccv1` card with `hasher`. `assetKey` uses a supplied ID first,
  otherwise the digest, with a UUID fallback on failure. `src/ts/parser/parser.svelte.ts` re-exports `hasher` for
  `scriptHash` in `src/ts/plugins/apiV3/v3.svelte.ts`, which hashes UTF-8 script bytes for plugin permissions.
- Preserve `textHash` output for completion notification tags (`shared/notifications.ts`), stored translation
  `sourceHash` (`shared/translation/hash.ts`) and chapter marks (`memoryChapterMark` in `shared/structuredMemory.ts`).
  The incremental `TextHash` backs `historyDigest` in `shared/contextReport.ts`.
- The tab (`src/ts/storage/chatStore.svelte.ts`) and server (`server/src/data/chatStore.ts`) must agree on base text
  hashes for `setText` and `patchText` edits and text changes in feed row deltas.
- Also check `contextHash` on both sides of [contextual embeddings](embeddings.md#files) and
  [plugin storage](plugin-storage.md#plugin-storage) versions for owned keys and instance-local values.

## Invariants

- `alertSelect` keeps the display text and options in `selection` so a literal `||` in a label cannot shift an answer's
  index. An empty list resolves as cancellation without opening a dialog. Direct store writes that supply only the
  legacy `msg` still use its encoded options.
- Every `AlertComp` dismissal resolves its shown dialog. After an await, pass the captured `alertData` object to
  `alertStore.answer` as `expected`. Status writers use `alertClear`, with the installed object when cleanup can race
  another writer. See `AlertQueue.set` for the dialog-answer behavior of a legacy `none` write.
- The chat options dialog uses its captured chat ref to disable full copy while the chat generates. Settings-only copy
  remains available. The sidebar rechecks the full-copy guard when it handles the answer.
- Preserve the non-extractable signing key created by `src/ts/storage/serverAuth.ts` and the IndexedDB location used by
  `src/ts/util/keypair.ts` and `public/sw.js`. See `saveKeypairStore` and `readAssetKeyPair`.

## Recipes

- Add an alert by extending `alertData` and its helper in `alert.ts`, then adding a render and answer branch in
  `AlertComp.svelte`. Follow the first guard and layer comment above it. A new wrapper keeps `data-alert-dialog`,
  `use:registerAlertLayer={shownHandle}`, and `style:z-index={alertZIndex}`. For a new Enter answer, update
  `answerDialogKey` in `src/ts/hotkey.ts`.
- Change save behavior in [the save adapter](resource-sync.md#save-cycle) and `src/ts/storage/records.svelte.ts`. See
  [persisted records](persistence.md#scope).

## Tests

- Vitest:
  `pnpm --silent test:agent src/ts/alert{Queue,Terminal,CardExport,BrowserLog}.test.ts src/lib/Others/{AlertToast,AlertComp,IrisModal,ReloadNotice.drafts}.test.ts src/ts/{sourcemap,util,globalApiDisclosure}.test.ts src/ts/util/koreanSearch.test.ts`.
- `src/ts/hash.test.ts` checks a byte subarray. `characterCardsRealmImport.test.ts` checks card checksums and
  `plugins/apiV3/permissions.test.ts` controls the parser's hash mock.
- `src/ts/globalApiRetention.test.ts` in the [assets test command](assets.md#tests) covers `assetKey`,
  `AppendableBuffer` and simulates worker replies for `LocalWriter` cancellation and fallback. `AlertComp.test.ts`
  covers download waits.
- `src/ts/tests/alertMock.ts` provides `createAlertMock` for helper and answer stubs.
- `src/ts/tests/globalApiMock.ts` provides `createGlobalApiMock` for facade stubs and `globalFetchFromResponse` for an
  answer built from a fetch-shaped stub.
- Browser specs:
  `pnpm --silent test:agent --e2e e2e/terminalNotice.spec.ts e2e/welcomeAndChatSettings.spec.ts e2e/personaBinding.spec.ts e2e/pluginSandbox.spec.ts e2e/backupRoundTrip.spec.ts`.
  They cover terminal acknowledgement, Iris persistence, the sidebar's chat options entry, and the alert layer above a
  full-screen plugin. The backup round trip checks the worker download path. No focused tests here are tagged slow.
- `multisend.test.ts` covers picking multiple attachments and `translationSettingsData.test.ts` covers the JSON cache
  picker. `util.test.ts` checks IndexedDB DPoP keypair store reads, writes, and connection cleanup. Most
  `src/ts/util.ts` helpers lack focused tests, including `selectMultipleFileHandles`.
- Not tested in browser: status replacement during the gap between queued dialogs and native file-picker cancellation.

## Known Hazards

### Limitations

- `aiLawApplies` reads an opt-in page flag. See [server flags](self-host-server.md#files) for the setting, the affected
  UI, and when a change reaches the browser. Decision: owner, 2026-11-08.
