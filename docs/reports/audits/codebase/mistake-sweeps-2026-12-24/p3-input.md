# P3: Typing, keyboard, clipboard and touch

Part of [the mistake sweeps of 2026-12-24](../mistake-sweeps-2026-12-24.md). Paths and lines are at commit `2713e782e`. A reader or two and a challenger read these; the merge looked at the main line only.

- **P3-841 Ctrl+X opens the popup editor in long text fields instead of cutting the selected text**  
  You select text in a description, lore entry, prompt or message edit box and press Ctrl+X. The popup editor opens and nothing is cut. If you then paste somewhere else, you get what was in the clipboard before. _When:_ Always on Windows and Linux with the default hotkeys. On a Mac, Cut is Cmd+X and works.  
  `shared/hotkeys.ts:134`, `src/lib/UI/GUI/TextAreaInput.svelte:188`, `src/lib/UI/GUI/TextAreaResizable.svelte:156`. _Fix:_ Give popupEditor another default key in shared/hotkeys.ts and move stored lists that still hold the old default, or skip the popup in both keydown handlers when the field has a selection. _On record:_ new. RisuAI does the same.

- **P3-842 Selected text cannot be dragged into the message box or any other text field**  
  You select text and drag it onto the message box, or move a word within a text field with the mouse. The app refuses every drag that is not a file, so nothing happens when you let go. The text stays where it was. _When:_ Always when dragging with a mouse, in every text field of the chat screen and the settings.  
  `src/App.svelte:148`, `src/App.svelte:154`. _Fix:_ In App.svelte's dragover and drop handlers, return without preventDefault when the drag carries no files and the target is an input, a textarea or an editable element. _On record:_ new. RisuAI does the same.

- **P3-843 A picture dropped on the message box is treated as a character card and gives an import error**  
  You drop a photo on the message box to attach it. The app takes every dropped file as something to import, looks for a character card in the photo and shows an import error. Nothing is attached. _When:_ Always when an ordinary picture is dropped anywhere in the chat screen.  
  `src/App.svelte:154`, `src/App.svelte:170`, `src/ts/characterCards.ts:222`. _Fix:_ Give the composer in DefaultChatScreen.svelte its own drop handler that takes images as attachments and stops the event, so importDroppedFile only sees files dropped elsewhere. A character card dropped on the message box would then be attached instead of imported, so decide which one should win. _On record:_ new. RisuAI does the same.

- **P3-844 Pressing Escape in the bookmark name window still adds the bookmark**  
  You press Bookmark on a message and the app asks for a name. The window has only an OK button. Pressing Escape to back out counts as an empty name, so the bookmark is saved with an automatic name. There is no way to cancel. _When:_ Bookmarks switched on and a message that has no bookmark yet.  
  `src/lib/ChatScreens/Chat.svelte:1993`, `src/lib/ChatScreens/Chat.svelte:1983`, `src/lib/ChatScreens/Chat.svelte:2041`, `src/ts/alert.ts:461`. _Fix:_ Let alertInput report a dismissal separately from an empty answer when the caller asks for it, return from toggleBookmark on it, and give this dialog a Cancel button. _On record:_ new. RisuAI does the same.

- **P3-845 Pasting text that was copied together with a picture attaches the picture and drops the text**  
  You copy cells from a spreadsheet, or other text that comes with a picture of itself, and paste it into the message box. The app attaches the picture and does not insert the text. _When:_ The clipboard holds both text and a picture.  
  `src/lib/ChatScreens/DefaultChatScreen.svelte:2979`, `src/lib/ChatScreens/DefaultChatScreen.svelte:2977`. _Fix:_ In the onpaste handler, look for nonempty text/plain first. If there is some, let the browser paste the text and skip the picture, or insert the text and attach the picture. _On record:_ new. RisuAI does the same.

- **P3-846 Escape does not close the hand-off menu beside the Stop button**  
  While a reply is running you open the menu that hands the job to another device. You press Escape and the menu stays open. The app's general key handling stops the key before the menu gets it. _When:_ A reply runs in this tab, another device is connected, and the menu is open.  
  `src/lib/ChatScreens/HandoffControls.svelte:31`, `src/lib/ChatScreens/HandoffControls.svelte:32`, `src/ts/hotkey.ts:409`. _Fix:_ Listen with onkeydowncapture in HandoffControls, with the checks the other panels use (alerts, terminal notice, topBindingLayer, IME), and stop the event. Or let initHotkey stop Escape only when it really closed something, which would also bring Escape back to the trigger editor in the character sidebar. _On record:_ new.

- **P3-847 Pressing Enter on a button in a bookmark row also opens or closes the row**  
  In the bookmark list you move with Tab to the go, rename or remove button of a row and press Enter. The button works, but the row itself opens or closes too. Opening it can load the whole chat for the preview. _When:_ Keyboard use of the bookmark list.  
  `src/lib/Others/BookmarkList.svelte:206`. _Fix:_ In the row's onkeydown call toggleExpand only when event.target is the row itself. _On record:_ new. RisuAI does the same.

- **P3-848 In the chat list window, Enter on the export or delete icon opens the chat instead**  
  In the chat list window that opens from the chat screen's menu you move with Tab to the export or delete icon of a chat and press Enter. The icon does nothing. The chat of that row is opened and the window closes. _When:_ Keyboard use, with "Show Menu Chat List" switched on.  
  `src/lib/Others/ChatList.svelte:72`, `src/lib/Others/ChatList.svelte:86`, `src/lib/Others/ChatList.svelte:41`. _Fix:_ Replace the two empty key handlers with the pattern of activateRowAction in src/lib/Setting/botpreset.svelte. _On record:_ new. RisuAI does the same.

- **P3-849 On a phone, Enter in the HypaV3 search jumps two results at a time**  
  On a phone you search in the HypaV3 window and press Enter on the keyboard. The search runs twice for one press, so the view lands on the second match and then moves on by two. With an even number of matches, half of them are never reached with Enter. _When:_ A phone or another device with a touch screen. On a desktop only a search for a message ID is affected.  
  `src/lib/Others/HypaV3Modal.svelte:540`, `src/lib/Others/HypaV3Modal.svelte:1241`, `src/lib/Others/HypaV3Modal.svelte:1255`. _Fix:_ Call preventDefault in onSearch when it gets a real Enter key, so that the form is not submitted as well. _On record:_ new. RisuAI does the same.

- **P3-850 In the HypaV3 tag manager, Enter or Escape acts while a Korean syllable is still being typed**  
  You type a Korean tag and press Enter while the last syllable is still underlined. The tag is added and that syllable then lands in the emptied field, so the next Enter adds it as a second tag. While you edit a tag, an Escape that should only end the syllable throws the edit away. _When:_ HypaV3 memory, on a Mac browser with Korean, Japanese or Chinese input. Windows reports these keys differently and is not affected.  
  `src/lib/Others/HypaV3Modal/tag-manager-modal.svelte:93`, `src/lib/Others/HypaV3Modal/tag-manager-modal.svelte:95`, `src/lib/Others/HypaV3Modal/tag-manager-modal.svelte:101`. _Fix:_ Return at the top of handleAddTagKeydown and handleEditTagKeydown when isImeComposing(event) (src/ts/ime.ts) is true. _On record:_ new. RisuAI does the same.

- **P3-851 HypaV3 translate buttons ignore the mouse on touch-screen computers and fire after a scroll on phones**  
  On a laptop with a touch screen, clicking a translate button in the HypaV3 window with the mouse does nothing. On a phone, a scroll that starts with the finger on such a button starts a translation when you let go. All four translate buttons of the window behave this way. _When:_ A device with a touch screen: the mouse is used on it, or a scroll starts on one of these buttons.  
  `src/lib/Others/HypaV3Modal/utils.ts:74`, `src/lib/Others/HypaV3Modal/utils.ts:44`, `src/lib/Others/HypaV3Modal/modal-summary-item.svelte:543`, `src/lib/Others/HypaV3Modal/modal-summary-item.svelte:638`, `src/lib/Others/HypaV3Modal/modal-summary-item.svelte:717`. _Fix:_ Let handleDualAction listen to click on every device and detect the double tap from two clicks. _On record:_ new. RisuAI does the same.

- **P3-852 In the Iris assistant, Enter sends while the last Korean syllable is still being typed**  
  You type a question to Iris in Korean and press Enter while the last syllable is still underlined. The question is sent at once and the last syllable can stay behind in the emptied field. With Japanese or Chinese input, the Enter that only picks a word already sends the unfinished question. _When:_ A Mac browser with Korean, Japanese or Chinese input.  
  `src/lib/Others/IrisModal.svelte:277`. _Fix:_ Test isImeComposing(e) before Enter in handleInputKey, and still stop the event from reaching the window behind it. _On record:_ new. RisuAI does the same.

- **P3-853 Escape with the Prompt & Cache Inspector open closes the OOC panel behind it, or two windows at once**  
  With the OOC panel open you open the inspector from the context meter and press Escape. The OOC panel behind it closes and the inspector stays. If a dialog about left-out lorebook entries is open above the inspector, one Escape closes both. _When:_ First case: OOC panel and inspector open together, before you click inside the inspector. Second case: a send is stopped by that dialog while the inspector, the model list or the Iris window is open.  
  `src/lib/Others/PromptCacheInspectorModal.svelte:785`, `src/lib/Others/PromptCacheInspectorModal.svelte:792`, `src/lib/Others/OocPanel.svelte:210`, `src/lib/Others/OocPanel.svelte:218`, `src/ts/hotkey.ts:167`. _Fix:_ Give the inspector a place in topBindingLayer/topEscapeOwner (dialogLayers.ts) and close it from closeBindingLayer; let the window listeners of ModelList and IrisModal return on event.defaultPrevented. _On record:_ new.

- **P3-854 Adding a CSS domain that ends in Korean with Enter leaves a stray syllable and an error on a Mac**  
  In the Display settings, under "Allowed CSS import domains", you type a domain that ends in Korean and press Enter. The domain is added, but the last syllable lands in the emptied field and is tried as a second domain. An error about an invalid domain appears although everything worked. _When:_ A domain name that ends in Korean letters, typed in Chrome on a Mac.  
  `src/lib/Setting/Pages/Display/CssImportHosts.svelte:47`. _Fix:_ Return from the field's onkeydown when isImeComposing(event) is true, before the test for Enter. _On record:_ new.

- **P3-855 The hotkey recorder accepts any key, so an IME key, Tab or Ctrl alone replaces the shortcut**  
  In Settings > Hotkey you click a key box and press a key. With Korean input on, a key is stored that never fires. Tab is stored instead of moving on. If you press only Ctrl, or Ctrl+T which the browser keeps for itself, Ctrl itself becomes the shortcut: on the Home row every later press of Ctrl then leaves the chat. _When:_ The window is at least 768 pixels wide and the key box has the focus. The change goes to all devices.  
  `src/lib/Setting/Pages/HotkeySettings.svelte:67`, `src/lib/Setting/Pages/HotkeySettings.svelte:65`, `src/ts/hotkey.ts:146`, `src/ts/hotkey.ts:539`, `src/ts/hotkey.ts:542`. _Fix:_ In the recorder's keydown handler ignore composing keys (isImeComposing), modifier names, Tab, Escape, Process, Unidentified and Dead, and let Tab move the focus. _On record:_ new. RisuAI does the same.

- **P3-856 On an iPhone a module cannot be switched for the character, although the dialog says to long-press**  
  The chat's Modules dialog says you can long-press a module to switch it for all chats using the main version. On an iPhone the long press does nothing. The character's modules can then only be changed on a desktop or an Android phone. Switching a module for the one chat works. _When:_ iPhone or iPad without a mouse, in a chat that follows the main version of the character.  
  `src/lib/Setting/Pages/Module/ModuleChatMenu.svelte:167`, `src/lib/Setting/Pages/Module/ModuleChatMenu.svelte:171`, `src/lang/en.ts:2045`. _Fix:_ Add a visible control for the character's modules, or use the longpress action (src/ts/gui/longtouch.ts) beside oncontextmenu so that one press acts once. _On record:_ new. RisuAI does the same.

- **P3-857 The Personality or Scenario box vanishes at the first key when you select all and retype it**  
  In the character editor you select the whole Personality or Scenario text and start typing a new one. After the first key the text is one character long, and the app hides the box because it is nearly empty. The old text is gone, and the rest of what you type does not reach the field. _When:_ Default settings ("Show Unrecommended Settings" off) and a card with one of these fields. Pasting a longer text is fine.  
  `src/lib/SideBars/CharConfig.svelte:1867`, `src/lib/SideBars/CharConfig.svelte:1876`. _Fix:_ In `CharConfig`, decide once per character and tab opening whether the two boxes are shown, and keep them while the tab is open, instead of testing the live length at every keystroke. _On record:_ new. RisuAI does the same.

- **P3-858 In Safari, Escape that only ends a syllable throws away the chat name you are typing**  
  You rename the open chat at the top of the chat panel and type in Korean. In Safari an Escape that should only end the syllable closes the field, and the typed name is dropped. With Japanese or Chinese input, the Enter that picks a word already saves the unfinished name. Other browsers are covered by a check that does not recognize Safari's way of reporting these keys. _When:_ Safari with Korean, Japanese or Chinese input.  
  `src/lib/SideBars/OpenChatHeader.svelte:57`. _Fix:_ Use isImeComposing(e), which also tests keyCode 229, instead of e.isComposing. _On record:_ new.

- **P3-859 In the trigger editor, Escape that only ends a Korean syllable closes the effect form**  
  You type Korean text in a field of a trigger effect and press Escape to end the syllable. The whole effect form closes and you are back in the trigger's overview. Your input is kept as an unsaved draft, but you have to open it again. _When:_ The V2 trigger editor on a Mac browser with Korean, Japanese or Chinese input.  
  `src/lib/SideBars/Scripts/TriggerV2List.svelte:2250`. _Fix:_ Return at the top of handleKeydown when isImeComposing(e) is true. _On record:_ new. RisuAI does the same.

- **P3-860 On an iPhone trigger effects cannot be edited or deleted, and triggers cannot be copied or deleted**  
  In the trigger editor, Edit, Copy, Paste and Remove exist only in the right-click menu. On an iPhone holding a row does not open that menu. Double-tapping an effect only opens the list for adding a new one. An effect you added by mistake cannot be changed or removed from the phone. _When:_ iPhone or iPad without a mouse or keyboard. Android opens the menu on a long press.  
  `src/lib/SideBars/Scripts/TriggerV2List.svelte:2973`, `src/lib/SideBars/Scripts/TriggerV2List.svelte:2707`, `src/lib/SideBars/Scripts/TriggerV2List.svelte:3086`, `src/lib/SideBars/Scripts/TriggerV2List.svelte:2490`, `src/lib/SideBars/Scripts/TriggerV2List.svelte:2559`. _Fix:_ Add a visible menu button to the trigger and effect rows that calls handleContextMenu, or attach the longpress action beside oncontextmenu. _On record:_ new. RisuAI does the same.

- **P3-861 Renaming a chat while the chat list is searched makes the row vanish in the middle of typing**  
  You search the chat list, press the pencil and change the name of a chat or folder that was found. As soon as the new name no longer fits the search text, the row disappears with the box you are typing in. The name stays half typed, and the next keys go to the page or into the message box. _When:_ A search text above the chat list, rename mode, and a new name that stops matching the search.  
  `src/lib/SideBars/SideChatList.svelte:223`, `src/lib/SideBars/SideChatList.svelte:658`, `src/lib/SideBars/SideChatList.svelte:778`, `src/lib/SideBars/SideChatList.svelte:495`, `src/lib/SideBars/SideChatList.svelte:663`. _Fix:_ In rename mode, let `chatShown` decide the visible rows once per search text (as `rootMatches` in `LoreBookList` reads names untracked), or store the name only when the box is left (M-56-6). _On record:_ DW-23.

- **P3-862 On an iPhone a character folder in the sidebar cannot be renamed, recolored or given an image**  
  The menu with Rename, Color and Image of a character folder opens only on right-click. On an iPhone holding the folder does nothing, and no other button offers these actions. _When:_ iPhone or iPad without a mouse.  
  `src/lib/SideBars/Sidebar.svelte:790`. _Fix:_ Open the same menu from a visible button, or attach the longpress action to the folder's SidebarAvatar beside oncontextmenu. _On record:_ new. RisuAI does the same.

- **P3-863 Long Press to Open Popup Editor fails on iPhone and message editors, and replaces right-click on desktop**  
  You turn on Long Press to Open Popup Editor. On an iPhone holding a text field does nothing. In a message's edit box a hold closes the box instead of opening the popup, on any device. On a desktop a right-click opens the popup, so the browser's menu with paste and spelling is gone. _When:_ The setting is on (off by default).  
  `src/lib/UI/GUI/TextAreaInput.svelte:292`, `src/lib/UI/GUI/TextAreaInput.svelte:198`, `src/lib/UI/GUI/TextAreaResizable.svelte:165`. _Fix:_ Use the pointer-based longpress action for this setting in TextAreaInput and TextAreaResizable, and leave a mouse right-click alone. Decide it together with M-31-2. _On record:_ new.

- **P3-864 In the model picker's search, Escape that only ends a Korean syllable closes the picker**  
  You search for a model and type in Korean. An Escape that should only end the syllable closes the whole picker. You have to open it and search again. _When:_ A Mac browser with Korean, Japanese or Chinese input.  
  `src/lib/UI/ModelList.svelte:246`. _Fix:_ Return from onWindowKeyDown when isImeComposing(event) is true. _On record:_ new.

- **P3-865 OpenRouter provider picker saves the half-typed text instead of the provider you then click**  
  In the provider lists of an OpenRouter connection you open the picker, type part of a name in the box at the top and then click a provider below. The click first leaves the box, which saves the typed text and closes the picker, so the click never reaches the provider. The Back arrow saves the typed text too. With a wrong name in the "only" list, requests of that connection fail. _When:_ Always when text was typed in the box since it was last entered. Read from the code and from how browsers order these events, not tried out.  
  `src/lib/UI/OpenrouterProviderList.svelte:59`, `src/lib/UI/OpenrouterProviderList.svelte:21`. _Fix:_ In OpenrouterProviderList.svelte take the free text only on Enter or from a button of its own, and let Back, the backdrop and a click in the list ignore it. Filtering the list by the typed text would match what the box suggests. _On record:_ new. RisuAI does the same.

- **P3-866 Emptying the Custom Inner Format box to write a new text makes the box disappear**  
  Select all text in the Custom Inner Format box of a prompt item and press Delete. The box vanishes at once, because an empty text counts as switched off. What you type next goes nowhere, and Ctrl+Z cannot bring the old text back. _When:_ Always when the box is emptied first. Typing or pasting over the selected text works.  
  `src/lib/UI/PromptDataItem.svelte:474`. _Fix:_ Treat only null and undefined as off in the {#if} of PromptDataItem.svelte, so an empty text keeps the box open. _On record:_ new. RisuAI does the same.

- **P3-867 Copying a long or translated chat as an HTML table fails at the end in Safari and Firefox**  
  You choose "Export as HTML Embed", which copies the chat as a table. The app first prepares or translates every message and only then writes to the clipboard. By that time your click is too long ago, so the browser refuses. You waited for the whole translation, get an error, and trying again ends the same way. _When:_ Browsers that allow copying only shortly after a click, such as Safari and Firefox, with translation or a long chat. In any browser when the page is in the background at the end.  
  `src/ts/characters.ts:544`, `src/ts/characters.ts:540`, `src/ts/characters.ts:514`. _Fix:_ In mode 3 of exportChat build the table first, then show a dialog whose button starts clipboard.write, and offer the table as a file when the write is refused. copyMessage in messageCopy.ts already starts its write inside the click. _On record:_ FI-96. RisuAI does the same.

- **P3-868 A card that shows its own pop-up window switches off all keyboard shortcuts in that chat**  
  Some cards, modules or replies draw a window of their own with HTML. If that window is marked as a dialog, the app takes it for one of its own open dialogs. Every shortcut (reroll, translate, settings, Ctrl+1 to 9) then does nothing while it is on the page, and nothing says why. If it is in the card's background, this lasts for the whole chat. _When:_ The displayed HTML contains an element marked as a modal dialog (role="dialog" with aria-modal="true"), and you use a keyboard.  
  `src/ts/gui/dialogLayers.ts:62`, `src/ts/hotkey.ts:245`, `src/ts/hotkey.ts:400`, `src/ts/hotkey.ts:620`. _Fix:_ In editorNavigationBlocked, look for an attribute only the app's own dialogs carry, or skip matches inside rendered chat HTML. _On record:_ new.

- **P3-869 A hotkey bound to Shift and a letter fires while you type that capital letter**  
  On the hotkey page you can bind an action to Shift plus a letter, for example Shift+D for remove. When you then type a capital D in the message box, the letter does not appear and the action runs. Depending on the action, the app goes home, sends the message or asks to delete one. _When:_ Only when you bound an action to Shift with a letter, digit or sign. With remove and the removal question switched off, a message is deleted without asking.  
  `src/ts/hotkey.ts:192`, `src/ts/hotkey.ts:543`. _Fix:_ In initHotkey and hotkeyMatches, treat Shift with a single printable character as a plain key when a text field has the focus. Keep Shift+Enter and function keys working. _On record:_ new. RisuAI does the same.

- **P3-870 On a Mac, Ctrl+H, Ctrl+P and Ctrl+E in a text field run app shortcuts instead of editing**  
  On a Mac, Ctrl+H deletes a character, Ctrl+P goes up a line and Ctrl+E goes to the end of the line in every text field. In this app the default hotkeys use the same keys. Pressing them while typing leaves the chat for the home screen, or opens the preset or persona list. _When:_ A Mac with the default hotkeys and the cursor in a text field.  
  `src/ts/hotkey.ts:192`, `shared/hotkeys.ts:58`, `shared/hotkeys.ts:63`, `shared/hotkeys.ts:68`. _Fix:_ In initHotkey, on a Mac, let Ctrl with a single letter pass when a text field has the focus, or use other default keys there. _On record:_ new. RisuAI does the same.

- **P3-871 Letter shortcuts such as Ctrl+Alt+R do nothing while a non-Latin keyboard layout is active**  
  With a keyboard layout such as Russian, the browser reports the Russian letter even while Ctrl is held. The app compares only that letter with the shortcut, so Ctrl+Alt+R, Ctrl+Alt+D and the other letter shortcuts do nothing. Ctrl+C and Ctrl+V in the V2 trigger editor fail in the same way. _When:_ A layout that types non-Latin letters is active. Whether it also happens in Hangul mode depends on the system: it is possible on a Mac and unlikely on Windows.  
  `src/ts/hotkey.ts:542`, `src/lib/SideBars/Scripts/TriggerV2List.svelte:2301`, `src/lib/SideBars/Scripts/TriggerV2List.svelte:2297`, `src/lib/SideBars/Scripts/TriggerV2List.svelte:2337`, `src/lib/SideBars/Scripts/TriggerV2List.svelte:2341`. _Fix:_ In hotkeyMatches, when a modifier is held and ev.key is not a Latin letter, compare the letter from ev.code (KeyR) with the stored key, and use the same helper in the trigger editor's handleKeydown. Keep ev.key first, so that Latin layouts with moved letters and shortcuts already recorded in another layout keep working. _On record:_ new. RisuAI does the same.

- **P3-872 On an iPhone the Copy and Download menu of a code block cannot be opened**  
  A code block in a message has a small menu with Copy and Download that opens on right-click. On an iPhone holding the block does not open it, and there is no button for it. _When:_ iPhone or iPad without a mouse.  
  `src/ts/observer.svelte.ts:252`, `src/ts/observer.svelte.ts:41`. _Fix:_ Draw a small button on code blocks that opens the menu of onDocumentContextMenu. _On record:_ new.

- **P3-873 A text file chosen with Post File lands in the middle of the sentence you are typing**  
  You choose a .txt file with Post File and go on typing in the message box while the app reads it. When it is ready, the file's marker is added at the end of what is there so far, and the cursor jumps behind it. The rest of your sentence ends up after the marker, and with a Korean or Japanese keyboard the letter being composed can be cut. _When:_ A text file from the picker, and typing before it is ready. The wait is longest when the box already holds text, because the file's lines are then compared with it.  
  `src/ts/process/inputTranslation.svelte.ts:103`, `src/ts/process/inputTranslation.svelte.ts:99`, `src/lib/ChatScreens/DefaultChatScreen.svelte:1074`, `src/lib/ChatScreens/DefaultChatScreen.svelte:3281`. _Fix:_ In appendFile, wait for compositionEnd("main") while composing.main is set, and put the cursor back where it was after the write. RisuAI also appends the marker to the box; no card or preset depends on when it is added. _On record:_ new. RisuAI does the same.

- **P3-874 Holding Enter or Ctrl+M in the message box repeats the action: an error after sending, or repeated rerolls**  
  You press Enter to send and hold it a moment too long. The message is sent, and the repeated key tries to send again, so a box says that the chat is generating a reply. If you hold Ctrl+M in the message box, the app steps through the stored replies one after another and then starts a new, paid reply. _When:_ The key is held past the keyboard's repeat delay. Ctrl+M starts a reroll only while the cursor is in a message box.  
  `src/ts/process/inputTranslation.svelte.ts:265`, `src/ts/process/inputTranslation.svelte.ts:269`. _Fix:_ In handleComposerKeydown do not call send or reroll when event.repeat is set, but still prevent the default so that a held Enter adds no empty lines. _On record:_ new. RisuAI does the same.

- **P3-875 Ctrl+M in a message box rerolls the last reply instead of opening Quick Model Select**  
  The hotkey page lists Ctrl+M as Quick Model Select. With the cursor in the message box, the Draft box or the translation box, Ctrl+M rerolls the last reply instead, and the model list does not open. A new reply that may cost money replaces the shown one. Changing the hotkeys does not help, because this key is fixed and no page shows it. _When:_ The cursor is in one of the three boxes, the chat is idle and its last reply can be rerolled.  
  `src/ts/process/inputTranslation.svelte.ts:269`, `src/ts/process/inputTranslation.svelte.ts:270`, `src/ts/hotkey.ts:149`, `shared/hotkeys.ts:73`. _Fix:_ Remove the fixed Ctrl+M from handleComposerKeydown, since Reroll has its own hotkey (Ctrl+Alt+R), or run it only when no stored hotkey uses Ctrl+M. The test 'keeps Ctrl+M outside composition' in inputTranslation.test.ts and the Ctrl+M sentence in chat-screen.md have to change with it. _On record:_ new. RisuAI does the same.
