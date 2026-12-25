# Mistake sweeps, 2026-12-24: what the fixes leave open

138 points that the fixes of [the audit](../mistake-sweeps-2026-12-24.md) leave open, collected from the reports about
the fixes, their reviews and the trials of the app. Each was compared with the code at `b8e356f6c`, and the line numbers
are from there. The last section came later and names lines of 26 December. 3 are graded P2, 135 P3. 60 are
faults, 73 are limits accepted on purpose, 5 could not be checked without a real call or device.

The open P3 findings of the audit are not repeated here, nor what [found issues](../../../../backlog/found-issues.md),
[known issues](../../../../backlog/known-issues.md) or a guide already says. Nothing was reproduced for this list; most
entries go back to a test or a trial of the report they come from.

## The heavier ones (P2)

### A plugin's page that never finishes loading keeps all rights of the plugin

A hostile plugin can send its own frame to a page of its author and let that page load without end. The app ends a
plugin only when a second page has finished loading in its frame (`src/ts/plugins/apiV3/factory.ts:1242`), and the
bridge checks only the window (`:1254`). The page goes on reading chats and prompts with every permission of the
plugin and can pass them on freely. The guide names the gap (`docs/structure/plugin-sandbox.md:318`), but the person
reads only that an opened address can carry what the plugin has read (`src/lang/en.ts:1245`).

**Grade:** P2. **Kind:** fault. **Suggestion:** a `frame-src` rule for the app's own page (`index.html`) that allows
only what the app itself embeds, its own downloads (`src/ts/globalApi.svelte.ts:1166`) and YouTube; not tried in a
browser.

### A short Max Response Size leaves old messages out of the prompt, unsummarized

With HypaV3, a summary that passes Max Response Size is refused and never stored
(`server/src/prompt/memory/hypav3.ts:2584`, the limit from `server/src/llm/request.ts:720`; in the memory window
`src/ts/process/memory/hypav3.ts:112`). The old messages then drop out of the prompt with nothing in their place, the
only sign is "summary failed" in the context line, and every further reply pays for one more try. Above "Ask Before
Summarizing Over" every send asks, and a send that has to summarize first (a card with a `request` trigger, a plugin
memory model) fails each time. A new prompt preset has 500 tokens and an imported one without a value 300
(`shared/presets.ts:141`, `:431`), and with many models the thinking counts too; how often a summary passes 500 was
not measured.

**Grade:** P2. **Kind:** limit on purpose. **Suggestion:** Waits for the owner: ask for summaries with at least 2,000
tokens whatever Max Response Size says (about 25 lines in 10 files). The listed P3-373 is the older, milder form of
this.

### The Claude cache renewal goes on sending text that was taken back after the reply

With "Claude Caching Retrival" on (off by default, shown only with the experimental features), the server repeats the
last Claude request up to five times, for about 23 minutes, or 4.6 hours with the one-hour cache. Many changes stop
it, but not when the person edits or deletes an earlier message, takes a module off the chat or off the list, loads an
older checkpoint, switches the chat to another card version or changes a chat variable
(`server/src/data/withdrawals.ts:9`, `server/src/data/resourceStore.ts:2707`). The removed text is then sent and paid
for again, and nothing in the app shows these requests. It needs a cache point and a request without thinking.

**Grade:** P2. **Kind:** limit on purpose. **Suggestion:** Waits for the owner: questions 7 to 9 of the dynamic section
report of 23 December. If the answer is "stop", count these writes too; each costs at most one cache miss.

## Chats, unsaved text and several devices

### An edit of a reply that another device is writing is lost if the browser stores nothing

The person edits a message, and before it is saved another device starts a reply in it. The server refuses the edit,
and the tab drops it with the general notice that the latest version was loaded
(`src/ts/storage/chatStore.svelte.ts:8032`). Normally the text waits under Recovered changes. In a browser that blocks
storage it is gone, and unlike for other refused chat changes the notice does not show it (`:8339`).

**Grade:** P3. **Kind:** fault. **Suggestion:** Show the text in the notice with `refusedText`, as for other refused
changes.

### Text typed into a preset that another device deletes can land in the first preset

The person types the text of a forced OOC toggle or the order number of a regex script, and another device deletes
that preset. The page switches to the first preset, and only then does Chrome report the edit of the field it removes.
The text goes into the first preset if that one forces the same toggle
(`src/lib/Setting/Pages/PromptSettings.svelte:423`), the number into its script at the same place
(`src/lib/SideBars/Scripts/RegexData.svelte:81`).

**Grade:** P3. **Kind:** fault. **Suggestion:** Remember the preset the editor was opened for and drop a late write, as
the OOC panel does for its chat (P3-097 is about typing on after the switch, not about this late write).

### A text file that arrives while a command still runs keeps the command in the box

`/input` or `/trigger` is still waiting when a TXT file picked before it has loaded. The file's text is put behind the
command line (`src/ts/process/inputTranslation.svelte.ts:147`), so the box no longer holds just the command and is not
emptied after the run (`src/lib/ChatScreens/DefaultChatScreen.svelte:1471`). The next Send can run the command a
second time.

**Grade:** P3. **Kind:** fault. **Suggestion:** Take only the command line out of the box once it has run.

### Most file pickers still drop a file of the wrong type without a word

On Android and on a PC the picker also lets other files through, and the app leaves out those it cannot use
(`src/ts/util.ts:176`). Only the message box names them. Stickers, emotion pictures, character and module assets and
every picker for a single file say nothing (`src/lib/ChatScreens/AssetInput.svelte:39`, `src/ts/characters.ts:206`,
`src/lib/SideBars/CharConfig.svelte:1192`, `src/lib/Setting/Pages/Module/ModuleMenu.svelte:383`).

**Grade:** P3. **Kind:** fault. **Suggestion:** Show the message box's dialog in `selectFileByDom` for every picker.

### An unsent message can stay hidden when two tabs start at the same moment

A page was closed while its message was on the way, and two tabs open at once. Each tab takes the closed page's lock
for a moment to see whether it is gone, so the other one takes the page for open and shows nothing
(`src/ts/storage/draftJournal.ts:2275`). The text appears once the chat is opened again.

**Grade:** P3. **Kind:** fault. **Suggestion:** Ask with `locks.query()`, as the list of editor texts does now
(`:2142`).

### The notice about waiting edits does not say that the browser's storage is full

Old changes that find no room stay in the browser and are tried again. The notice only says that they could not be
restored yet (`src/lang/en.ts:2190`), so nobody learns that freeing space or clearing the list would help.

**Grade:** P3. **Kind:** fault. **Suggestion:** Add a sentence for that reason.

### A form in the memory panel that was only opened still counts as unsaved

A form that opens with a prefilled choice differs from an empty one
(`src/lib/Others/StructuredMemory/PagesTab.svelte:442`). So the panel asks whether to keep unsaved changes when it is
closed or another tab is chosen, although nothing was typed. The list of unsaved drafts and the question before the
page closes already leave such a form out, the panel's own check does not (`src/ts/gui/editorDrafts.svelte.ts:350`).

**Grade:** P3. **Kind:** fault. **Suggestion:** Leave `untouched` forms out of `dirty()` too.

### Several pictures pasted at once can each bring up their own dialog

Files picked together share their dialogs, two at most. Pasted pictures are loaded one by one
(`src/lib/ChatScreens/DefaultChatScreen.svelte:3119`), so every one that fails shows its own.

**Grade:** P3. **Kind:** fault. **Suggestion:** Load the pictures of one paste together, like the files of one pick.

### Lore with @@reverse_depth moves by one message when the first template is made

Without a prompt template the last message is taken out of the chat before such an entry is placed
(`server/src/prompt/assemble.ts:3309`), with one it is not (`:3334`). After ticking Use Prompt Template the entry
therefore stands one message closer to the end. Entries with `@@depth` keep their place.

**Grade:** P3. **Kind:** fault. **Suggestion:** Leave it: the text stays in the request, and presets with a template
always counted this way.

### A number that the server corrects can bring up an untrue conflict notice

A value such as 1.5 chats per summary is saved, the server stores a corrected one, and its answer is lost on the way.
The app then takes the corrected record for another device's work (`src/ts/storage/recordMerge.ts:128`). The page goes
back to it, the notice blames another tab or device, and other changes of the same record wait under Recovered
changes.

**Grade:** P3. **Kind:** fault. **Suggestion:** Leave it: it needs an odd number and a lost answer at the same moment.

### Two failed writes around a visit to Settings leave a needless recovered change

The browser fails to store the message box when Settings opens and once more after the return. The app then files the
older stored text under Recovered changes (`src/ts/process/composerDrafts.svelte.ts:459`), although the box still
holds the newer one.

**Grade:** P3. **Kind:** fault. **Suggestion:** Leave it, as decided: nothing is lost, and the entry can be discarded.

### Chats of a new character can stand in another order until a reload

The answer to a new character's first save is lost, and both devices add a chat to it before the next save. The tab
then lists the chats in another order than the server (`src/ts/storage/resourceSync.svelte.ts:5221`). Nothing is lost.

**Grade:** P3. **Kind:** fault. **Suggestion:** Leave it: a reload or the next change of the list settles it.

### Four guides are slightly over their size limits

`docs/structure/chat-transcript.md` (20,036 bytes), `docs/structure/media-aux.md` (20,095) and
`docs/structure/structured-memory/page-updates.md` (20,028) are over the 20,000 bytes up to which a guide may be read
whole. `docs/structure/structured-memory/read.md` is 318 bytes over the limit of 40,000 for one file.

**Grade:** P3. **Kind:** fault. **Suggestion:** Leave it for the next pass over the guides; a split waits for the owner.

### An edit of a reroll that can no longer be shown can only be exported

Apply keeps an edit of another reroll in the list until that reroll is shown
(`src/ts/storage/journalRecovery.ts:1368`). Once a message was sent below the reply, or the reroll is gone, that never
happens. The notice still says to switch to it, and after two days the text expires.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Offer Copy for such an entry, as for texts from an editor.

### The message box text of a chat that is itself a recovered change cannot be applied

A chat made offline and the text in its message box become two entries. The second one says "This chat was deleted"
and offers Copy, Export and Discard (`src/ts/storage/journalRecovery.ts:1305`). Applying the chat first does not help,
because the chat then gets a new id (`:2033`).

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Say that the chat waits in an entry of its own.

### A new chat in a character deleted elsewhere can only be exported or discarded

Another device deletes a character for good while a new chat is made in it here. The chat waits under Recovered
changes, but it cannot be applied without its character (`src/ts/storage/journalRecovery.ts:1344`). Its text comes
back only as an exported file.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it: the message says where the chat is, and no
character is left to hold it.

### Applying a refused OOC toggle turns the chat's own toggles on with that one alone

Another device switched the chat's own OOC toggles off, and a change of a single toggle from here was refused. Apply
writes that toggle into the chat (`src/ts/storage/journalRecovery.ts:1519`), which gives it a list of its own again
with nothing else in it. The other values that the preset forces then no longer count in this chat.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Skip it on Apply, and say so, while the chat has no toggles
of its own.

### A start that runs out of time does not mention the changes of a closed page

A start gives the recovery five seconds (`src/ts/storage/journalRecovery.ts:2238`). If another tab is frozen while it
holds the recovery lock, or the time ends just after the changes were filed, the app opens without a word about them.
The button in the settings stays hidden too (`src/ts/setting/advancedSettingsData.ts:12`). They are still stored and
appear at the next start.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Read the list once more shortly after such a start.

### Two devices that each add a character get a conflict notice although nothing is lost

Both saves change the order in the sidebar, which is always taken as a whole (`src/ts/storage/recordMerge.ts:101`).
The second device keeps the other order and adds its own character to it. It still shows the conflict notice and a
"Character order" entry under Recovered changes.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Merge the order when both sides only added characters.

### After sleeping through a reroll, typed text can stay open over the new reply

A device that missed a reroll compares the texts to tell it from a continue
(`src/ts/storage/messageEditorDrafts.svelte.ts:109`). In three rare cases a reroll still looks like a continue, for
example when the new reply begins with the old one. The typed text then stays open over the new reply, with the notice
that saving will overwrite the change. A continue that a script rewrote goes the other way: its text moves to the list
of unsaved drafts.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it: no text is lost, and the notice warns before Save.

### The box of unsaved drafts covers part of the newest message

While texts are listed, the closed box lies over the right half of the last two lines at the end of the chat
(`src/lib/Others/UnsavedEditorDrafts.svelte:28`). When the message box fills the screen (about 27 lines on a phone),
the box of drafts moves out of sight.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave a strip of free space above the message box while
drafts are listed.

### A Draft made by shortcut can miss the last letters typed in a toggle

A typed toggle is stored 300 ms after the last key (`src/lib/SideBars/Toggles.svelte:172`). A Send stores it at once,
but the Draft hook does not count as one (`:182`). A Draft started by shortcut within that time works with the older
text.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Store it where the Draft hook starts as well
(`src/lib/ChatScreens/DefaultChatScreen.svelte:1181`).

### A message with a photo does not go out when the app is left right after Send

Send waits for the photo, and the upload stops with the page. Whoever leaves the app on a phone right after the press
finds the text still in the box and no reply. The app asks before the page is closed
(`src/lib/ChatScreens/DefaultChatScreen.svelte:484`), but a phone can drop a page without asking.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it: this follows from the decision to send text and
photo together, and the text is kept.

### Only a spinning icon shows that a Draft press waits for the translation

With Auto Translate Input on, a press that makes a Draft waits until the translation is in. The line "Sends after
translation" would be wrong for it and is left out (`src/lib/ChatScreens/DefaultChatScreen.svelte:3480`), so only the
icon beside the box turns.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it, or give this press a line of its own.

### A card's trigger that sets the Author's Note wins over the person typing in it

A trigger changes the note while a reply runs and the person types in the note field. The next save from here is
refused, because the stored note is no longer the one it replaces (`src/ts/storage/chatExpectation.ts:15`), and the
field shows the trigger's note. The typed text waits under Recovered changes.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it, as decided: the text is kept, and the notice names
the note.

### An old lore entry forgets once that it was switched on or off for good

The state of `@@keep_activate_after_match` and `@@dont_activate_after_match` is stored under the entry's id, or under
its text while it has no id (`shared/lore/activation.ts:643`). The first edit of such an old entry gives it an id
(`src/ts/storage/localLoreDraft.svelte.ts:11`), so the state starts again in that chat.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it: it happens once per entry, and changing the entry's
text had the same effect before.

### A delete right after a refused switch of rerolls is refused as well

The server skips a switch when the reply shows another reroll by then (`server/src/data/chatStore.ts:4047`). A delete
or a plugin's rewrite sent with it expects the reroll that the switch would have shown. So it is refused too and waits
under Recovered changes.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it: the reply is no longer the one that was on screen,
and nothing is lost.

### Recovered changes can list a change that is already saved

What cannot be compared for certain is listed on purpose. Two cases could be told apart: a bookmark, module or list
entry that was added and removed again offline, which leaves an empty list where the server has none
(`src/ts/storage/journalRecovery.ts:743`), and two closed tabs with changes of the same data, where the older one is
listed without a look at the server (`src/ts/storage/draftJournal.ts:1774`). Nothing is lost, the entry only has to be
discarded.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Treat an empty list like a missing one in `chatHolds`, and
leave the rest.

### Applying an entry that holds a chat's copy and single edits writes only the edits

If the server has a chat of that id again, Apply writes the single edits and removes the entry
(`src/ts/storage/journalRecovery.ts:2048`), so what only the copy held is gone. It needs a chat that this page took
for deleted and that came back under the same id. An existing test asks for this behavior.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it: the case is very rare, and the single edits are the
newest work in the entry.

### "Usage statistics" can stay a few messages too low after a lost save

The count of sent messages passes as saved when the server's count is at least as high
(`src/ts/storage/journalRecovery.ts:1144`). If a save was lost and another device sent more meanwhile, the messages
from here are never added.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it: every device raises this count, so it cannot be
compared exactly.

### Old text of the Draft box can come back once after it was cleared

A page was lost during an ordinary Send, so the browser still holds that send with the Draft text of the time. If the
Draft text is changed and later cleared, the old one appears once more when the chat is opened again
(`src/ts/process/composerDrafts.svelte.ts:802`).

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it: it needs a page lost in the middle of a send, and
no text is lost.

### Deleting the site's data by hand while Settings is open empties the message box

After a visit to Settings the box follows the browser's store. If the stored text is gone there, another window must
have sent or cleared it (`src/ts/process/composerDrafts.svelte.ts:681`). Site data deleted by hand in between looks
the same, so the text goes.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it: the two cases cannot be told apart.

### A page that stays in front for two days can close without asking about typed text

A page that was hidden once has stored the text of its open editor and no longer asks before it closes
(`src/ts/storage/editorDraftGuard.svelte.ts:79`). That copy expires after two days. If the page then closes and the
write at closing does not finish, the text is gone.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it, as decided: the text has to stand unchanged for two
days in a page that is never hidden.

## Cards, plugins, files and appearance

### A RisuAI backup's own SupaMemory summary prompt is dropped without a word

The app keeps a person's own SupaMemory or HypaV2 prompt as an extra HypaV3 preset when it updates its own data
(`server/src/data/resourceStore.ts:704`). When a RisuAI backup is loaded, the text is used only if the backup has no
HypaV3 presets at all (`server/src/data/upstream/importDatabase.ts:1102`), and every current RisuAI save has some. The
report does not mention it (`:147`). The text is still in the backup file.

**Grade:** P3. **Kind:** fault. **Suggestion:** add the same extra, unselected preset when a backup is loaded.

### A plugin that updates another plugin can reset the values typed into it

An updater plugin sends a new version of another plugin with default values but without the list of its settings
(`arguments`). The app keeps a typed value only for a setting on that list (`src/ts/plugins/apiV3/v3.svelte.ts:3522`,
`shared/plugins.ts:112`), so a typed key or text is replaced by the default. Before this round the updater read the
real values and sent them back. `docs/plugin-api/data.md:262` promises that typed values stay. P3, because such an
update also hides all settings of the plugin, and no updater that does this is known.

**Grade:** P3. **Kind:** fault. **Suggestion:** keep the stored value for every name whose type the new version does not
give.

### An exported module file or a JPEG portrait can still carry another card inside

Only with Image Compression off (it is on by default). A card picture that was picked as a module asset before this
round still holds that card's hidden text, and the module file passes it on, because `exportModuleLegacy`
(`src/ts/process/modules.ts:197`) does not cut it as the card export does. A CharX-JPEG picked as portrait or asset
keeps the whole card behind the picture, since only PNG files are cleaned (`src/ts/pngChunk.ts:45`). The module export
also reports success with an asset over 100 MiB, which the import then refuses
(`server/src/routes/importModule.ts:277`).

**Grade:** P3. **Kind:** fault. **Suggestion:** clean and check assets in the module export as in the card export, and
cut what follows the end of a JPEG.

### Chats open with another greeting after a tool or a plugin changes the list

A chat remembers its greeting by its place in the list, and only the character editor moves these numbers along
(`src/lib/SideBars/CharConfig.svelte:629`). When the model removes or reorders greetings with the Risu Access tools
(`shared/mcp/risuaccess/characters.ts:646`), or a plugin does, existing chats open with another text, on screen and in
the prompt. When two devices change the list at once, the later list is set aside while its chats keep the new
numbers. The greeting can be picked again by hand in each chat.

**Grade:** P3. **Kind:** fault. **Suggestion:** match the greetings by their text after such a change, as
`transitionGreetingIndex` in `shared/characterVersions.ts:200` does for character versions.

### A trigger that reads a text in two ways can still write an older one over an edit

A trigger reads the description with an effect and then runs a Lua script that reads it again. The later read counts
for both (`server/src/lua/bindings.ts:233`), so an edit saved between the two no longer stops the effects from writing
back their older copy. The edit has to fall into the seconds between the two reads.

**Grade:** P3. **Kind:** fault. **Suggestion:** compare what an effect writes with what an effect read, and what Lua
writes with what Lua read.

### A plugin can remove or replace another plugin's buttons and panels

The ids of menu entries, buttons and panels are shared by all plugins (`src/ts/plugins/apiV3/v3.svelte.ts:957`).
`registerSetting` replaces an entry that has the same id (`:5144`), and `unregisterUIPart` removes any entry without
checking whose it is (`:5338`). The person sees a button vanish or do something else, also when two plugins happen to
use the same id. The lists name this only for the AI tools of plugins.

**Grade:** P3. **Kind:** fault. **Suggestion:** keep the plugin's name with each entry and refuse the id of another one.

### A crafted lorebook can still keep the server busy for about 45 seconds a message

A thousand long entries that call each other are read again in every round of the search, with the marks at their top
(`shared/lore/activation.ts:600`). The server answers others meanwhile and Stop works, but each send costs up to about
45 seconds of computing. The lore test of the developer pane (`src/lib/SideBars/DevTool.svelte:381`) and
`/test_lorebook` (`src/ts/process/command.ts:310`) run the same search without pauses, so the tab stands still for
that time.

**Grade:** P3. **Kind:** fault. **Suggestion:** read the marks of an entry once per search, and give the tab's search
the same pauses.

### {{tex}}, {{reverse}} and a shown {{comment}} keep only the text before a double colon

`{{tex::a::b}}` becomes the formula `a` (`shared/cbs/registry.ts:2335`), `{{reverse}}` cuts the same way (`:2310`),
and the box of a comment shows only its first part (`:2319`). A message is stored with its macros filled in, so for
the first two the rest of the typed text is gone after the send. Such text is very rare. `{{codeblock}}` had the same
fault and was corrected in this round.

**Grade:** P3. **Kind:** fault. **Suggestion:** join the parts again, as `{{codeblock}}` does now.

### A kept comment that contains {{:else}} breaks the condition around it

A comment in a message now stays in the stored text. If it stands in a one-line condition and holds `{{:else}}`
itself, the app takes that for the condition's own (`shared/cbs/evaluator.ts:657`):
`{{#when::1}}a{{comment::x {{:else}} y}}{{:else}}b{{/when}}` is stored as `a{{comment::x `, and the rest is gone.

**Grade:** P3. **Kind:** fault. **Suggestion:** the fix proposed for P3-895 in `p3-other.md` (note where `{{:else}}`
stood in the source) closes this too.

### Ctrl+C after the arrow keys copies the trigger clicked before, not the one shown

In the V2 trigger editor the arrow keys change the trigger that is shown
(`src/lib/SideBars/Scripts/TriggerV2List.svelte:2391`), but not the marked one. Copy takes the marked one (`:1958`),
so Paste brings the trigger that was clicked before.

**Grade:** P3. **Kind:** fault. **Suggestion:** let the arrow keys move the mark along, or clear it.

### The background macro darkens the chat under light color schemes too

`{{bg::name}}` always lays 80 % black over the picture (`src/ts/parser/parser.svelte.ts:990`), while the text on it
follows the color scheme and is dark under a light one. It then stands on a nearly black picture.

**Grade:** P3. **Kind:** fault. **Suggestion:** use the app's own text screen (`--risu-text-screen`,
`src/styles.css:285`), which follows the scheme.

### A permission taken back before the first character exists comes back

On a new server at the old address the person installs the same plugin again and takes a permission back in the
settings. That stores no refusal (`src/ts/plugins/apiV3/permissionStore.ts:411`). The next start with a character
moves the old browser's Yes to the server, because only a stored No stops it
(`src/ts/storage/browserLocalImport.ts:287`).

**Grade:** P3. **Kind:** fault. **Suggestion:** leave it; it needs the days before the first character, and the Yes was
their own.

### The advice to export a card with a large asset as PNG does not work for Realm

For an asset over 50 MiB the app advises a PNG export (`src/lang/en.ts:1160`, `:1162`, `:1166`). That file can be
imported from the disk, but a card from Realm is read on the server, which refuses a PNG with such an asset
(`server/src/routes/importPng.ts:61`). By reading, no Realm was used.

**Grade:** P3. **Kind:** fault. **Suggestion:** raise the server's limit for PNG assets, or say in the advice that Realm
refuses it.

### After a phone slept, an import advises a faster connection

The server ends an upload that sends nothing for 60 seconds (`server/src/http/spool.ts:8`), as when a phone puts the
page to sleep. The message says "Try again over a faster connection" (`src/lang/en.ts:1933`), which does not help. A
picture or video for a message shows only the browser's own words after its last attempt.

**Grade:** P3. **Kind:** fault. **Suggestion:** say "Keep this page open and try again".

### The Storage page does not say that unused pictures are deleted after seven days

The page lists "Unreferenced assets past the grace period" with a button to delete them (`src/lang/en.ts:5118`). It
does not say how long that period is, nor that a daily clean-up deletes them by itself
(`server/src/data/assetLifecycle.ts:1731`, `shared/assetLifecycle.ts:22`). Someone who sees a picture there that they
want to keep does not learn that time is running.

**Grade:** P3. **Kind:** fault. **Suggestion:** one sentence above the list, with the number of days.

### An error of the embedding server can show a key with an unusual name

Keys in the address of an embedding server are masked in its error text only if their name is on a fixed list
(`server/src/prompt/embeddings.ts:457`), while the logs go by a wider pattern (`shared/logRedaction.ts:44`). A server
that repeats its address in an error can thus show such a key in the app.

**Grade:** P3. **Kind:** fault. **Suggestion:** use the pattern for the masking alone; the list also decides whether
stored vectors count as current.

### A plugin that reloads its own page is switched off with only a console line

A plugin that calls `location.reload()`, or whose window follows a plain link, is ended until the plugins are loaded
again (`src/ts/plugins/apiV3/v3.svelte.ts:1016`). Its buttons and hooks are gone, and only the browser's console says
why.

**Grade:** P3. **Kind:** fault. **Suggestion:** a short notice that names the plugin.

### A card's animation named "spin" also turns the app's loading icons

Names of animations count for the whole page. Honest cards use the name `spin` too, and then the app's loading icons
(`src/styles.css:473`, and `animate-spin` in many places) move as the card says. A hostile card can stretch such an
icon over the chat while a reply runs; the dialog about servers is not affected.

**Grade:** P3. **Kind:** fault. **Suggestion:** give the app's own animations names of their own and drop card
animations with those.

### A key in the path of a Custom API address stays in the RisuAI backup without keys

Some proxies take the key as a part of the address, as in `https://host/KEY/v1`. A RisuAI-compatible backup made with
"No" cuts user name, query and fragment from such an address (`shared/logRedaction.ts:75`,
`server/src/data/upstream/exportDatabase.ts:980`), but the path stays; only addresses of tool servers lose it. The
question says that all keys are left out (`src/lang/en.ts:2080`).

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** keep the path, since most addresses need it, but say in the
question that web addresses can still hold a key.

### A model that reads and writes in one reply still replaces the person's edit

After a refused write the model is told to read the text again and to wait for the answer. If it sends the read and
the same write in one reply, the read counts at once, and the text made from the old version goes through
(`shared/mcp/risuaccess/reads.ts:52`). The person is asked first, but the question names only the field, not that an
edit of theirs goes. The tools cannot see today where a reply of the model ends.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** count a read only from the model's next step on.

### Triggers copied from one character get Low Level Access in another without a question

What was copied in the trigger editor survives a change of the character
(`src/lib/SideBars/Scripts/TriggerV2List.svelte:538`, `:636`). Paste adds the triggers without a question (`:1973`),
also where Low Level Access is on, although the import of a trigger file asks since this round. P3, because the person
has picked these triggers in the editor and could read them.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** ask as the file import does when the triggers come from
another character or module.

### Comments and hidden keys kept in a message are not treated the same everywhere

A sent message keeps `{{comment}}` and `{{hidden_key}}` since this round, but `/send` and `/sendas` still drop them
(`src/ts/process/command.ts:184`, `server/src/prompt/commands.ts:121`). Chat search, list previews and exports show
them as typed, and a card's own model call carries them. With the translation target "Rendered output" the comment box
is translated too.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** keep them for the two commands as well and leave the rest.

### Text in some panels that cards draw cannot be read

In Mobile Chat and CardBoard with a dark color scheme (contrast 1.0 to 3.1): a word marked dark in a paragraph, a
light panel without a text color, a thin dark veil, and light text from a class without a background. With every light
scheme: quotes and italics in a dark panel that names no text color, that comes from a class or that is half
transparent (1.1 to 2.3). The rules (`src/styles.css:602`, `src/ts/gui/colorscheme.ts:435`) see a `style` attribute
and class names, not the real background. The guide names one more case, a dark panel from a class
(`docs/structure/ui-theming.md:259`).

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** the review's idea, a small check in the page that looks at
the real background of each panel, would close all of them.

### Light text that a card writes straight on the message cannot be read on light schemes

With the themes Metatron and Waifulike the surface behind the messages now follows a light color scheme. A card that
writes light text on it, or on a thin veil, was made for the dark one and has a contrast of 1.0 to 2.5 there; quotes
on a dark veil have 1.1 to 4.0. The faded lines of the bilingual view have 3.4 to 3.5, and quotes on a dark screen
color of a person's own with Waifulike 1.4.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** leave it; the same check of the real background would help
here too.

### Text colors set by a plugin or an imported style sheet are not noticed

The app finds a person's own text color only in the text of Custom CSS and in the custom text colors
(`src/ts/gui/colorscheme.ts:399`). Light text from a plugin, or from a sheet that Custom CSS imports, is therefore
unreadable on Metatron with a light scheme (1.07), and a plugin's dark bubble in Mobile Chat or CardBoard gets dark
text. A plugin's color for italics is lost with Nature. Custom CSS that names `.prose-invert` no longer matches in
Mobile Chat and CardBoard.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** leave it, or read the computed color of the page once after
such a change.

### Some small texts stay faint in certain color schemes

Below the usual limit of 4.5: italics with Blockquote Styling (3.6 to 4.5), quotes in the bookmark list with Nature
(3.8), italics on a card's light panel in Standard Risu with Nature (2.0 to 2.2), comments in highlighted code (2.2 to
3), and italics on panels with Cherry, Galaxy and Nature (`src/lib/Others/OocPanel.svelte:260`,
`src/lib/Others/AlertComp.svelte:422`, `src/lib/UI/GUI/MultiLangDisplay.svelte:84`,
`src/lib/ChatScreens/messageCopy.ts:74`).

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** leave it; nearly all of it was so before.

### Old plugin data stays out of reach when a plugin saved new values first

Someone replaces RisuAI at the same address, loads no backup and installs a plugin before the first character exists.
The plugin finds nothing and saves its defaults. At the next start with a character the old data in the browser
differs, so it stays there and is named once (`src/ts/storage/browserLocalImport.ts:227`), but the app has no way to
show or fetch it. The talk with Iris and the Google key take the same path. Left by decision, since nothing is
deleted.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** a patch of about 80 lines is ready beside the report,
`first-start-copies-small-values.patch`.

### Servers updated since 17 December hold the old memory prompt only in older snapshots

An own SupaMemory or HypaV2 prompt is kept as an extra preset from now on. A server that ran a version between 17
December and this round has already dropped the text, so only snapshots from before still hold it. Restoring one of
them brings the prompt back, together with the older state of everything else.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** tell the owner; there is nothing left to repair in the code.

### A picture in a plugin's window can stay empty with no way to allow it

A server written as an IPv6 address or with an underscore in its name cannot be allowed
(`src/ts/plugins/apiV3/pluginFramePolicy.ts:7`), and neither can a file of the app itself such as its logo (`:26`).
Nobody is asked or told (`src/ts/plugins/apiV3/v3.svelte.ts:1792`). The plugin documentation names two more cases, a
redirect to another server and more than five servers per page load.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** one line in the console that names the address.

### A plugin that saves a new module each time asks each time

Turning on Low Level Access or adding a tool server through a plugin needs a Yes per record
(`src/ts/plugins/apiV3/pluginGuardedWrites.ts:97`). A plugin that makes a module with a new id on every save therefore
asks on every save, also after a No.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** leave it; no such plugin is known, and it can be switched
off.

### Every card asks again about the same server

The answer to "Load pictures, sounds and fonts from other servers?" is kept with the character
(`src/ts/parser/remoteMediaTrust.svelte.ts:81`). Ten cards that use the same picture host ask ten times, and a module
that is used in several cards asks in each of them.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** the owner was asked whether one answer may cover all
characters, with a list in the settings; no answer yet.

### Memos load pictures from other servers without asking

With Markdown switched on in the memo window (off by default), a picture address in a memo is loaded at once
(`src/lib/Others/MemoPanel.svelte:398`), while the chat asks. Macros are not filled in and "Add memo" takes only
visible text, so the server learns the network address and nothing else. It matters for an imported chat that brings
memos.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** pass the gate of the chat, as the export of a chat does.

### A card can still replace fonts set by the person's Custom CSS

A card may not bring a font under the name of the app's own font, so that it cannot redraw the app's words. The guard
knows the font of the text theme and the generic names (`src/ts/parser/chatStyleSyntax.ts:273`,
`src/ts/parser/parser.svelte.ts:1950`), not a font set in Custom CSS nor the monospace fonts. After a change of the
app's font, rows already drawn keep the old guard until a reload. The dialog about servers is protected on its own.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** leave it.

### One line of CSS in a card can crash Chrome when its chat opens

Chrome 159 crashes on `shape-outside: light-dark(url(...), url(...))`, also on an empty page without this app. A card
with that line makes its chat impossible to open there, again after every reload.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** leave it to Chrome, or drop this one declaration from the
styles of cards.

### Some translations still run while the translator is Disabled

A row that was translated by hand keeps translating when the setting Disabled arrives from another device
(`src/lib/ChatScreens/ChatBody.svelte:823`). The export of a chat and the translate buttons of the HypaV3 window also
work while it is Disabled (`src/ts/characters.ts:425`, `src/lib/Others/HypaV3Modal.svelte:841`,
`src/lib/Others/HypaV3Modal/modal-summary-item.svelte:223`), but these are presses of the person's own.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** check the setting in the row, leave the presses.

### A new module without content stays in the list when the page ends

The + button stores a new module at once, so that nothing typed is lost, and takes it away again if it is left empty
(`src/lib/Setting/Pages/Module/ModuleSettings.svelte:99`). If the page is closed or reloaded before that, a module
without a name stays in the list on every device.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** store the module with its first content.

### The first prompt template cannot do two things that the old prompt texts did

"Use Prompt Template" splits the old texts at the lines that name a role (`shared/prompt.ts:157`). A global note that
is split this way keeps its later parts when a character brings a note of its own, which used to replace all of it. A
role line inside a condition is sent as text while the condition is on. An item of a template has one role and cannot
take it from a condition.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** leave it; both need a text with role lines, and the template
can be edited.

### A very short API key is cleared although another device has replaced it

The question before clearing a key names its last characters, and the Yes counts only for that key. A key that is too
short to be shown this way has no such mark (`shared/llmSecrets.ts:143`), so the check in
`src/lib/UI/GUI/SecretInput.svelte:66` cannot see that another device replaced it during the question.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** leave it; it takes a key of a few characters and two devices
within seconds.

### An HTML chat file imported into RisuAI gets no default author's note

The file no longer carries the private note, but a single space in its place, because RisuAI refuses a chat with an
empty one (`src/ts/characters.ts:300`). RisuAI then takes the space for a note that was set and does not fill in the
one of the preset. This app turns it back into an empty note.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** leave it; before the fix RisuAI refused such a file.

### A playlist that a browser kept from before the fix may still play

A sound file in a card can be a playlist that calls its author's server. The app no longer hands such a file out, but
a browser that stored one earlier plays it until it drops the copy. Whether MP4 files that name other files do the
same in Safari was not tried.

**Grade:** P3. **Kind:** not verified. **Suggestion:** leave the first part, it ends by itself; try such an MP4 file
once on an iPhone.

## Models, memory and costs

### The Responses format loses the text before a tool call when the next request fails

Without streaming, a reply in OpenAI's Responses format that calls a tool is returned only when the request after the
tool succeeds. If that request fails for good, or its answer reaches the token limit, everything the model wrote
before the call is dropped and the send ends with an error (`server/src/llm/openAI/responses.ts:717`). The other
formats keep that text after a passing failure. The request guide describes the difference, but does not call it
accepted.

**Grade:** P3. **Kind:** fault. **Suggestion:** Return the collected text together with the error, in one change with
the listed P3-638, which wants that for all formats.

### With Simplified tool usage, a reply written before the tool call can be lost

Some models write the whole reply, call a tool and then add nothing. With "Simplified tool usage" on (off by default)
the text before a call is left out, so only the mark of the tool is stored or the send fails: Chat Completions
(`server/src/llm/openAI/requests.ts:1018`, `:1551`), Gemini (`server/src/llm/google.ts:867`, `:1136`) and Responses
(`server/src/llm/openAI/responses.ts:601`). For Claude this was fixed in this round
(`server/src/llm/anthropic.ts:1239`).

**Grade:** P3. **Kind:** fault. **Suggestion:** Do as the Claude adapter does: keep the last text from before the call
when nothing follows it.

### Apply of a refused Undo Reroll leaves two replies in the chat and counts both

When another device continues a reply while this one presses Undo Reroll, the undo is refused and waits in Recovered
changes. Apply then skips the removal, because the reply's text has changed, but still adds the earlier reply and puts
its variables back (`src/ts/storage/journalRecovery.ts:1394`). The chat holds both replies with the older variables,
and both turns count in the cost ($10 for $7 in the reviewer's test).

**Grade:** P3. **Kind:** fault. **Suggestion:** Let Apply skip such a swap as a whole and keep it in the list.

### Reasoning that names its own tag is still cut at the wrong place outside the request

When a model's reasoning mentions its own tag ("the preset wants `<Thoughts>` first"), the text sent to the model now
ends the block at the right place (`shared/llm/responseChecks.ts:82`), but other readers do not. The message row draws
a broken block (`src/ts/parser/parser.svelte.ts:1209`), a translation fails as empty or stores the rest of the
reasoning (`shared/translation/pipeline.ts:217`, `:257`), and a HypaV3 summary stores it too
(`server/src/prompt/memory/hypav3.ts:2597`, `src/ts/process/memory/hypav3.ts:125`). The same cut is in JSON answers
(`server/src/llm/util.ts:119`, `src/ts/util.ts:698`), in tool rounds with DeepSeek
(`server/src/llm/openAI/requests.ts:1377`) and in the image prompt (`src/ts/process/stableDiff.ts:109`).

**Grade:** P3. **Kind:** fault. **Suggestion:** Use the request's helper in all of these places.

### "Run now" for chat backups cleans up with the limits from before the last edit

Typing a larger "Keep backups for" or size limit and pressing "Run now" starts the run before the setting is saved
(`src/lib/Setting/Pages/Storage/StorageChatHistory.svelte:225`). The server still reads the old limits
(`server/src/data/chatHistoryPass.ts:174`) and deletes backups that the person has just decided to keep. As a rule
only those are lost that passed the old limit since the last timed run (every hour by default), hence P3.

**Grade:** P3. **Kind:** fault. **Suggestion:** Save pending settings first, as the button for a database snapshot does
(`src/lib/Setting/Pages/Storage/storageController.svelte.ts:245`).

### A picture that takes over five minutes ends a finished send with an error

With "Additional Character Screen" set to Image Generation and "Inlay Screen" off, the tab makes a picture after the
reply is complete. If that takes over five minutes (`server/src/lua/bindings.ts:113`), the waiting step throws and the
whole send ends as failed, although the reply is stored (`server/src/prompt/runner.ts:2339`, `:2866`). A picture
inside the reply that takes too long is only left out.

**Grade:** P3. **Kind:** fault. **Suggestion:** Count the time limit as "no picture" here too.

### The model list still offers Claude models that Anthropic has switched off

Anthropic retired Claude Opus 4 and Sonnet 4 on 15 June, Opus 4.1 on 5 August and Sonnet 4.5 on 30 November 2026, and
the 3.x models earlier; Opus 4.5 follows on 22 January 2027. The built-in list still has them, among the unrecommended
models (`shared/llm/providers/anthropic.ts:123`, `:161`, `:179`, `:196`, `:215`). A connection set to one of them gets
an error for every message, and nothing tells the person to choose another model. Amazon Bedrock has dates of its own
for its entries (`shared/llm/models.ts:62`).

**Grade:** P3. **Kind:** fault. **Suggestion:** Mark the retired entries and name a successor in the error. Keep the
ids, because stored connections use them.

### A quotation of the first message keeps text that was removed from its markup

Structured Memory can quote the first message in the dynamic section, and it notices a change by a fingerprint of the
text without its markup (`server/src/prompt/memory/structured/dynamicItems.ts:578`,
`server/src/data/memoryStore.ts:2758`, `shared/structuredMemory.ts:603`). If the person deletes text from a comment or
a tag attribute of the greeting, the fingerprint stays the same and the old quotation stays in the section. In the
default layout only a reroll, or a send after the last message was edited or deleted, still carries it, and only
within five minutes. Quotations of ordinary messages were fixed in this round.

**Grade:** P3. **Kind:** fault. **Suggestion:** Take the fingerprint from the stored greeting, as for other messages.

### Answers of local Transformers.js models are still cut at the first "Name:"

These models get the prompt in their own chat format, so nothing has to be cut off the end of their answer. The app
still cuts it at the first "system:" or speaker's name with a colon, also in the middle of the text
(`server/src/llm/request.ts:1004`, `src/ts/process/request/request.ts:1023`, `server/src/llm/stringlize.ts:48`).
Ollama had the same cut and lost it in this round. The listed P3-254 names the cut only for an answer that begins with
the character's own name.

**Grade:** P3. **Kind:** fault. **Suggestion:** Drop the cut for these models, together with the listed P3-252 in the
same functions.

### The message about a cut-off text can name a setting that changes nothing

A refused summary, translation or suggestion tells the person to raise Max Response Size or Translation Response Size.
If the limit comes from Additional Parameters, from a custom model's own parameters or from the model's context size
(`server/src/llm/shared.ts:108`), that changes nothing, and each new try is paid for. The server's texts are also
English in a Korean app and name the English labels (`server/src/llm/messages.ts:52`; the tab's texts are at
`src/lang/en.ts:1519`, `:3338`, `:3643`).

**Grade:** P3. **Kind:** fault. **Suggestion:** Add "or the limit in Additional Parameters" to the texts, and let the
server send a code that the tab turns into its own language.

### Google and DeepL translations lose a card's header box

The translator removes the outer page tags with a pattern that also matches `<header>`
(`src/ts/translator/translator.ts:1046`). A card that styles its header with this tag then shows the translated text
without the box. The stored message is not touched, and RisuAI does the same.

**Grade:** P3. **Kind:** fault. **Suggestion:** Let the pattern match only the whole tag names.

### The question before a tool's change does not tell two characters of one name apart

The question shows only the character's name (`shared/mcp/risuaccess/characters.ts:106`). When two characters share it
and the model names one by its id, the person cannot see which one is meant and may allow a change to the wrong card.

**Grade:** P3. **Kind:** fault. **Suggestion:** Add the start of the id to the question when the name exists twice.

### The prompt says "Removed" when an old memory section turns into single entries

When the first entry is written into a section from before 7 December, the dynamic section tells the model "Removed:
[Ada: goals]" and lists the new entries after it (`server/src/prompt/dynamicSection.ts:310`). An old "current state"
that already stands in its first part also stays there until the next rebuild. No text is missing, but the model can
take the note for a change in the story.

**Grade:** P3. **Kind:** fault. **Suggestion:** Rebuild the section once at the conversion, or leave the note out when
the lines live on as entries.

### The memory panel can warn about a token limit that the send does not hit

A send whose required pages pass the limit is tried once more without their old sections
(`server/src/prompt/memory/structured/step.ts:411`). The count under the scene page does not know this second try
(`server/src/routes/structuredMemory.ts:252`), so it can ask the person to shorten the scene although the send goes
out.

**Grade:** P3. **Kind:** fault. **Suggestion:** Count a second time without the old sections in the panel too.

### A field with the speaker's name is filled for every request but never read

`speakerName` is set at `server/src/llm/settings.ts:162`, `server/src/llm/requests.ts:786`,
`server/src/jobs/jobScope.ts:458` and `server/src/prompt/displayScope.ts:586`. Nothing but tests reads it since the
change for Ollama (`server/src/llm/context.ts:30`). It has no effect for the person.

**Grade:** P3. **Kind:** fault. **Suggestion:** Remove it.

### A refused Undo Reroll leaves both replies when the provider reports no tokens

The app recognizes the swap of an Undo Reroll only by the token figures that the returning reply has taken over
(`src/ts/storage/chatStore.svelte.ts:8434`). With a provider that reports no tokens, the removal is refused because
another device continues the reply, but the earlier reply and its variables are saved all the same. The person then
has two replies and has to delete one.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Let Undo mark its swap itself, so that nothing has to be
guessed from figures. The entry above needs the same mark.

### Deleted lore counts as edited when a newer copy with the same id takes its place

With the lorebook prompt cache on (off by default), an entry is known by its list and its id, and all modules count as
one list (`server/src/prompt/loreDynamicItems.ts:96`, `shared/lore/activation.ts:461`). If the person deletes an entry
and then imports a newer copy from a file, or swaps a module for another one with the same entries, before the next
message, the app sees an edit. The old text then stays in the kept part of the prompt with the new text behind it. In
the default layout only a reroll, or a send after the last message was edited or deleted, still carries it, and only
within five minutes.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Waits for the owner: questions 8 and 13 of the dynamic
section report of 23 December. If the old text must go, build the section anew when an id has left a list.

### A server crash while pictures are made leaves "[Generating...]" in the reply

Before it asks for the pictures, the server stores the reply with "[Generating...]" in place of every picture command
(`server/src/prompt/runner.ts:2494`, `:2590`, `server/src/prompt/postProcess.ts:42`). Stop and failures put the
commands back since this round, a crash or a killed process cannot. The placeholder then stays in the message and goes
into later prompts, and the model's picture descriptions are lost.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it, since it needs a crash in exactly these minutes;
storing the original text beside the placeholder would close it.

### A script that makes several slow pictures is stopped after ten minutes in all

One picture may take five minutes, but one run of a Lua script may last ten minutes in all, waiting included
(`server/src/scripts/workerPool.ts:53`, `:534`). A card that makes three slow pictures in one run is stopped halfway.
No guide names this limit.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave out the time a script waits for a picture, or state the
limit in the scripting guide.

### Several features use a cut-off answer without saying so

Summaries, translations and suggestions refuse an answer that a token limit cut off, but other places do not look at
the end reason. The Draft box and other input hooks (`src/ts/process/inputHooks.ts:104`), out-of-character answers
(`src/ts/ooc/oocSession.svelte.ts:637`), Iris (`src/lib/Others/IrisModal.svelte:392`), Lua scripts
(`server/src/lua/bindings.ts:1507`) and triggers (`server/src/prompt/triggers.ts:1195`) take half a text for the
whole. A chat reply is stored without a mark as well, and the translation of a picture shows a JSON error instead.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Show one line under such an answer where a person reads it;
the end reason is already there.

### A reply whose thinking used up the token limit is requested and paid for again

When the thinking takes the whole limit, Gemini and Claude can send no text at all, and without streaming the app
counts that as a failure. Summaries and translations stop there, but a chat reply is requested again: three paid
requests by default, three more with a fallback connection (`server/src/llm/outer.ts:274`,
`src/ts/process/request/request.ts:563`). The error at the end shows the provider's raw answer and does not name the
limit. Whether Gemini really sends no text in this case was not checked with a real call.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Name the limit in the error; keep the retries only if the
owner wants them.

### The cost of a chat leaves out several paid requests and does not say so

A stopped reply of an OpenAI-style service counts nothing and a stopped Claude reply almost none of its text, because
these name the tokens only at the end (`server/src/llm/openAI/requests.ts:1204`). Also missing are the app's own
requests (memory, translation, emotion, picture prompts), a paid request that leaves no message, and a reroll in place
that was ended by force or by a server stop. Dropped versions get no price when a connection's prices are entered
later (`server/src/routes/promptSnapshots.ts:112`), and an Undo can miss a reply that was deleted by hand in between
(`shared/rerollCandidates.ts:237`). The overview still calls the sum "Total Cost" (`src/lang/en.ts:5896`).

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave the counting, and add a line to the overview that says
what is not in the sum.

### After a failed reroll, the old reply can stay hidden when there is no room for it

This needs a reroll in place whose closing write failed too, or a server that stopped, and then text typed over the
empty reply. If both texts together pass 192 KiB, the old reply waits in the server's journal
(`server/src/data/chatStore.ts:1892`, `:1930`): rerolls in place are refused in that chat, deleting the message
deletes it too, and restoring a snapshot drops it (`:5534`). Smaller leftovers of the same state: a checkpoint saved
in that gap holds the empty reply (`server/src/data/checkpointService.ts:299`), a damaged journal row makes a backup
impossible to restore, typing and switching replies in one save keeps the old variables, and the old reply's cost can
count twice.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it, because two rare things have to meet, but name the
size limit in the guide's section on rerolls in place.

### Some key headers typed in Additional Parameters still go to every connection

The shared Additional Parameters no longer carry one connection's key to another, but only four header names count as
a key (`server/src/llm/shared.ts:283`). A row `header::api-key` (Azure) or a cookie still goes to every Custom API
address, and with "Apply Additional Parameters to All Models" to every provider. A typed key header also goes to other
providers as long as no other Custom API address exists (`server/src/llm/request.ts:783`). The page says that headers
go to every Custom API connection (`src/lang/en.ts:1014`).

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Add `api-key` to the names. Leave the rest, since the page
says it.

### Memory sections removed between 7 and 25 December do not come back by themselves

When Structured Memory wrote the first single entry into an old section with goals, belongings or injuries, it took
the whole section off the page. Its lines now become entries (`server/src/prompt/memory/structured/pages.ts:741`), but
what was removed until then stays only in the page's history, and the model does not get it. It concerns only chats
recorded on a development build between 1 November and 7 December.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it, and tell the owner to look at the page history of
such chats.

### Facts that a person deleted can come back in a chat recorded in early December

While a chat has no facts, the app builds them from its events, unless an event shows that the chat once had a list
(`server/src/prompt/memory/structured/facts.ts:215`). Events of 7 to 12 December can lack that sign, so when the
person has deleted every fact of such a chat, the next prompt has them again. In a chat whose facts were all added by
hand, the facts of older events appear once the added ones are deleted.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it: it concerns five days of a development build, and
hiding a fact instead of deleting it works.

### A bracket inside a replaced memory line can bring the old line back

Old sections mark a replaced line with "(was: …)". An odd bracket in that text, for example a smiley, makes the reader
close it too early or too late, so an old goal counts as current again or the line behind it is dropped
(`server/src/prompt/memory/structured/pages.ts:702`).

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it, as the review decided: it is rare, and the old
writer read the text the same way.

### The rule that finds reasoning in a sent message still fails on two kinds of text

A reply that itself writes `<Thoughts>` at the end of a line, and a closing tag at the end of a later line, loses the
text between them in later requests (`shared/llm/responseChecks.ts:82`). The other way round, reasoning that quotes a
whole block, or names a closing and then an opening tag, is sent along and paid for.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it: the stored message stays whole, and the text alone
does not show which case it is.

### A server that calls every finished answer cut off gets no summaries or translations

A service that ends complete answers with the word `length` is taken at its word, so all summaries, translations and
suggestions through it are refused (`server/src/llm/shared.ts:124`). Only for KoboldCpp, which is known to do this,
the token count decides. Its streamed answers therefore always count as complete, and answers of its first versions as
cut off when the limit is 100 tokens or less.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it until such a server is reported, then add its name
to the same check.

### Unrelated edits end the Claude cache renewal

To be safe, every edit of a connection, preset or module ends the renewal, and a removal in any other chat keeps a
running reply from starting one (`server/src/llm/requests.ts:842`). The next message after a pause then pays once for
writing the cache again.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it: the opposite mistake would send removed text.

### Untouched sliders now override the values in an Ollama Modelfile

Sliders are sent to Ollama since this round, also those nobody has touched: Temperature 0.8, Top P 1 and both
penalties 0.7 replace what the Modelfile says (`server/src/llm/request.ts:1703`). The context size is still not sent;
a hint under the model field says how to raise it in Ollama (`src/lang/en.ts:1622`).

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it, but tell the owner: a slider that is switched off
is not sent.

### A connection with an outdated key no longer works through a shared key header

A Custom API connection that has a key of its own no longer takes another one from the shared Additional Parameters
(`server/src/llm/shared.ts:292`). Where its own key was wrong and only the shared header made it work, every message
is refused now. An import from RisuAI can create this state, because it gives the connection the old proxy key.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it, but tell the owner: taking the key off the
connection repairs it.

### After Continue on typed text, the model's part cannot be taken out again

Continue with text in the box lets the model go on inside the typed message. Nothing stores where the typed part ends,
so Regenerate cannot remove what the model added, and Continue with an empty box is off there
(`server/src/prompt/runner.ts:1533`, `src/lib/ChatScreens/DefaultChatScreen.svelte:1073`). Only editing the message
helps.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Store the length of the typed part with the message if the
owner wants Regenerate here; otherwise leave it.

### OpenAI may make the model fill in optional tool arguments

Tools go to the Responses format without the field `strict` (`server/src/llm/openAI/responses.ts:373`). OpenAI's guide
says that such requests are turned into strict mode where possible, and strict mode requires every argument. A model
could then send an empty text for a field it did not mean to change, for example in the tools that edit a card.
Missing: one real call, with a look at the returned `strict` and at the arguments.

**Grade:** P3. **Kind:** not verified. **Suggestion:** Send `strict: false`, which keeps today's meaning of the schemas.

### Claude through other services may still refuse Temperature together with Top P

Claude 4 to 4.6 take only one of the two. The app drops one for its own Claude and Bedrock entries, which carry a mark
for it (`server/src/llm/anthropic.ts:171`), but not for the same models through NanoGPT, Ollama Cloud or OpenRouter.
Missing: one message through each service with both sliders ticked, to see whether it refuses the pair, drops one or
ignores it.

**Grade:** P3. **Kind:** not verified. **Suggestion:** Apply the rule by the model's name for these three services too.

## What the last fixes themselves leave

### Sent text can stand in the box after a quick change of the chat

Come back from Settings and change the chat at that very moment, or while the app still asks whether an earlier failed
send has arrived. The look at what another window did to the stored text is dropped then and not made up for, because
`restore` in `src/ts/process/composerDrafts.svelte.ts` deletes `reclaimed` before it. A text that the other window has
sent still stands in the box when the chat is opened again. Nothing is lost.

**Grade:** P3. **Kind:** fault. **Suggestion:** Delete `reclaimed` only after the look, so that the next visit to the
chat takes it up.

### A failed send is gone when the browser's storage is full and the next text is already typed

A failed send that finds its box taken waits in its stored copy (`beginSend` in
`src/ts/process/composerDrafts.svelte.ts`). A storage that refuses writes has none. Send a message, type the next one
while the first is under way, and let the first fail before it reaches the chat: it is offered nowhere. An older stored
copy that could not be removed takes the box in the same way. One window is enough. With room in the storage the message
comes back.

**Grade:** P3. **Kind:** fault. **Suggestion:** Offer it from the page's memory, as Recovered changes does for a
displaced send when there is no storage at all.

### "Safe boot" can switch plugins and own CSS off although nothing is broken

Two visits of about five seconds one after the other, or "Reload" pressed in three tabs within ten seconds, count as two
starts that did not settle (`src/ts/safeBoot.ts`). The next start then leaves plugins, Custom CSS and Chat HTML off and
says so. Nothing is lost: OK, ten seconds and a reload bring them back.

**Grade:** P3. **Kind:** fault. **Suggestion:** Remember which plugins and styles have settled before, and do not count
a page that was closed alive with the same ones. A page that froze or stayed empty must still count.

### Editing a lorebook makes the browser store up to twice as much

While there are unsaved changes, the browser stores a copy of them about once a second. Each copy also holds the old value
of the changed field, and a whole lorebook or a module's picture list is one field (`journalBefore` in
`src/ts/storage/resourceSync.svelte.ts`): 25 instead of 15 MB in a minute of typing. Typing feels the same, and the old
value is the first to go when there is no room.

**Grade:** P3. **Kind:** fault. **Suggestion:** Store only the piece that differs, after the check for keys has seen the
whole patch. Rows stored before must stay readable.

### Without a network the app says two misleading things

The first tap on the pencil of a message advises to refresh the page, which cannot help there. And a message that was sent
is safe, but the chat shows it only when the line is back.

**Grade:** P3. **Kind:** fault. **Suggestion:** Load that part of the app at the start, and show the waiting message at
once with a mark.

### On a phone the red warning sign covers "Jump to bottom"

The sign of a save without an answer stands where the button is, so the button cannot be pressed until the sign is gone.

**Grade:** P3. **Kind:** fault. **Suggestion:** Put the sign beside the navigation bar.

### After deleting a character, the Storage page does not say why its pictures still take up space

Every delete first makes a backup of the character's chats, and that backup keeps the pictures. The Storage page counts
them as used and names no reason (`src/lib/Setting/Pages/Storage/StorageChatHistory.svelte`; the owners in
`server/src/data/assetLifecycle.ts` know no backups). "Delete backups of deleted chats" frees them after the usual week.

**Grade:** P3. **Kind:** fault. **Suggestion:** A line under "Backup size", such as "Backups of deleted chats also keep
3 pictures (88.8 KiB)".

### A reply can stay untranslated when another chat of the same tab is still generating

With automatic translation and a translator that costs money, the tab that sent the messages holds back every translation
while any of its replies runs (`anyLocalSend` in `translateHTML`, `src/ts/translator/translator.ts`). A reply that ends
while another chat still generates is then not translated until its chat is opened again. The rows themselves know by now
which of them is still being written.

**Grade:** P3. **Kind:** fault. **Suggestion:** Take that one condition out. Tried: no unfinished text is translated. In
return other rows, exports and memory summaries would be translated while a reply runs.

### A list entry with a dollar sign can come out changed, as in RisuAI

`{{#each}}` and `{{call}}` put an entry in with `replaceAll(slot, value)` (`shared/cbs/evaluator.ts:1017`, `:1067`), and
JavaScript reads `$$`, `$&`, `` $` `` and `$'` in it as commands: "$$5" comes out as "$5", and `$'` inserts the text behind
the slot. RisuAI does the same, so no card can rely on the right text today.

**Grade:** P3. **Kind:** fault. **Suggestion:** Pass the value as a function. It changes the output only for entries
with these signs; decide whether to differ from RisuAI there.

### A text that the other window has sent can still stand there as unsent

This needs "Auto Translate Input" and one chat open in two windows. Type into the translation box of the first window,
reload the second one while the translation is on its way, and press Send there. The message goes out, translated. The
first window goes on showing the same text as unsent, also after a reload, so it is easily sent twice. It drops a text only
when its stored copy is gone (`src/ts/process/composerDrafts.svelte.ts:1118`), but the arriving translation has just
written that copy again. If the translation was there before the Send, the box is empty as it should be.

**Grade:** P3. **Kind:** fault. **Suggestion:** Compare with the messages sent since then, also when the stored copy is
there.

### On a phone a waiting notice covers the X of an open message editor

The X can be pressed again once the notice is dismissed. It was the same before the fixes.

**Grade:** P3. **Kind:** fault. **Suggestion:** Show the notice below the editor's buttons while an editor is open.

### An open plugin window loses its typed text when a plugin is installed or removed elsewhere

A change of the plugin list on one device restarts the plugins on the others. A window of another plugin that is open there
closes, with the text typed in it, at every install or removal (seen in Chrome; the same before the fixes). The restart
after a Yes already waits until no plugin window is open (`makeNewFrames`, `src/ts/plugins/apiV3/v3.svelte.ts`).

**Grade:** P3. **Kind:** fault. **Suggestion:** Let this restart wait for an open window too, but not when the plugin of
that window is the one that was removed or turned off.

### Three rare layouts of a Chat HTML style let a value reach further than its place, or lose a rule

A macro that fails on its value ends the rule in which it stands: `.hp-{{fixnum::{{getvar::hp}}::0}} .bar{…}` with the
value `5::200` also applies to `.bar` alone, as in RisuAI. A tag right behind the brace of a rule, as in
`.a{{{// note }}color:red}`, loses this rule and the next one, which RisuAI draws. And a `;` inside brackets of a selector
lets a value there add a second selector. No value can load an address or bring CSS of its own in any of them
(`src/ts/parser/safeHtml.ts:30` and `:147`).

**Grade:** P3. **Kind:** fault. **Suggestion:** In `splitCbs`, put a blank behind a brace that stands right before a
tag. In `fillCss`, write `{{}}` only for a tag that starts with `#`, `:` or `/`, or that stands behind a blank, a brace
or a semicolon. The third layout takes a real CSS parser; leave it.

### Recovered changes can list a message that another window has sent

With one chat open in two windows, text of this window is filed when the other window's text takes its place, unless the
chat shows it as sent (`isSentText` in `src/ts/process/composerDrafts.svelte.ts`). It is listed although it was sent if
a card's script or a macro rewrote it, if the send is still under way when the person comes back from Settings, or if this
window had not loaded the chat. A text that was only shown here can be listed too when the other window replaces it.
Nothing is lost, and the entry can be discarded.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** None; a copy too many is better than a text too few.

### The question before Apply is not exact in two rare cases

An order of chats is named as replaced when only a chat was added since, because the entry does not keep the order
before the edit (`replacesNewerOrder` in `src/ts/storage/journalRecovery.ts`). And a lorebook entry without an id that
was deleted elsewhere comes back without being named, because nothing tells it from a new one. No text is lost.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** None.

### `/cut` stops once more than needed behind other commands

A number that is known only when the line runs, or that stands behind `/del` or a trigger, stops the line after any
change of the chat's messages, also when it would still name the same message (`src/ts/process/command.ts`). Sending the
line again runs it.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** None.

### The question about servers in Custom CSS and Chat HTML does not cover four cases

What a plugin saved into the two settings before the question existed counts as the person's own text. A server stays
usable for every plugin while the text names it, also after its permission was taken back. An allowed style sheet can
load files from further servers. A device that still runs an older version draws Chat HTML without the new check.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** After the update, look through both settings once if a plugin
with access to the data has written into them.

### Some buttons still meet when the message box is very tall

With the navigation bar set to the middle of the right edge, the button to a new message at the lower right meets it on
a phone from about nine lines, the round one from six. Progress windows at the lower left lie over the start of a long
text. A message box higher than the screen, about 30 lines on a phone, moves the windows out of sight.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Hide the navigation bar while the message box takes up more
than half of the screen, if it bothers someone.

### Loading a RisuAI backup keeps only two kinds of pictures

Pictures already on the server stay when a chat of the backup names them, or when they were moved here from the browser of
an old RisuAI. One that only a card or a plugin's data names goes, and so does one that arrives after the loading was
prepared (`server/src/data/upstream/`). Pictures moved by a version from before 26 December have no mark, so a later backup
or the clean-up after a week can still take them. Loading a backup is a full replacement on purpose.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** None.

### `{{char}}` in a script does not count as reading the name

A script's write to a text is refused if a person changed that text since the script read it. The macro `{{char}}` does
not count as reading the character's name, so `setName` can replace a name that was edited meanwhile. Nearly every text
holds the macro, and counting it would refuse many harmless writes.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** None.

### Text left in Partial Edit stays in the box of unsaved drafts

Esc or a press beside the window of Partial Edit keeps changed text for the next edit on purpose. The box "Unsaved editor
drafts" then stays on the screen until the text is discarded there, with one more question. Cancel in the window discards
it at once.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** None.

### Test runs can still die from the fault in Node 24 that no longer reaches the server

The server sets two V8 options at its start (`server/src/v8Flags.ts`), because Node 24 can free a piece of WebAssembly code
twice and then dies. The test suite and `server/src/scripts/smoke.ts` run script workers without them, so a test process can
end once in a while with "Check failed: jit_page.has_value()". A second run passes.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Give Vitest's processes the same two options, or move to Node
26, which no longer has the fault.

### The text of a very short streamed reply can still go away for a moment at its end

Seen only in Chrome's emulation of a slow line: a reply of about half a second, HTTP slow, the socket not. The text is gone
for 0.2 seconds (`src/lib/ChatScreens/Chats.svelte:1241`). In 72 other ends, with Stop, errors and slow lines, it stayed.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Leave it.

### A message is still empty for a moment when its text changes in other ways

The end of a streamed reply no longer empties the row. Three other changes still do, for as long as the new form is being
made: switching between stored answers, saving an edit, and a text that another device or a script has changed
(`src/lib/ChatScreens/Chats.svelte:1241`). No text is lost.

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** Keep the old form until the new one is ready here too, if it
bothers anybody.

### Styles with macros in Chat HTML differ from RisuAI in a few places

A macro in a style gives a value: a number, a length, a name, a color or a text in quotes. Left out are values with `/` or
`:`, `!important`, `calc()` and `var()` from a macro, and every address with a macro in it. The help of the box says so in
English and Korean. An emoji in a class name becomes `_`. CBS in an entry of a list, such as `{{user}}`, stays as typed in
Chat HTML. Without these limits a card or another person's list could change the look of the whole app or load an address.
A style of 50,000 characters with macros takes about 10 ms for each message, one of 5,000 about 1.3 ms (`fillCss` in
`src/ts/parser/safeHtml.ts`).

**Grade:** P3. **Kind:** limit on purpose. **Suggestion:** None for the values. Remembering the last template would save
about a quarter of the time.

### On an iPhone the text may run away while a reply is being written

In WebKit, the engine of Safari, the text that somebody reads further up moves with every new line of a running reply. The
message list leaves this to the browser (`src/lib/ChatScreens/Chats.svelte`), and WebKit holds the place only sometimes.
Chrome and Firefox always did. Seen in a test browser with touch and with a mouse wheel, not on a real phone.

**Grade:** P3. **Kind:** not verified. **Suggestion:** Look once on a real iPhone. If it happens there, let the list
hold the reader's row itself, and try that on the phone, because it must not stop a running swipe.

### A newer Svelte cures the cause of the missing arrows in the library itself

Svelte 5.57.1 can leave effects that were created together linked to each other, and then some of them never update again.
The rows of a chat avoid that now (`rowRoot` in `src/lib/ChatScreens/Chats.svelte`). `src/ts/ooc/oocSession.svelte.ts` could
in theory be affected too; no fault was seen there.

**Grade:** P3. **Kind:** not verified. **Suggestion:** Update Svelte to 5.61.0 or later some time. Then `rowRoot` can
go; the random test of the rows shows whether that is safe.

## Small points that need no work

Each was named by a report, still holds, and costs next to nothing.

- An exported HTML page holds the addresses of refused pictures in coded form (`src/ts/parser/remoteMedia.ts:236`).
  The chat's text is in the file anyway, and a hidden persona name is masked before.
- If the copy of a doubled lore folder comes or goes while the question about it is open, nothing is deleted and nothing
  is said.
- A `<Thoughts>` block that was never closed is read aloud (`src/ts/process/tts.ts:500`). A choice.
- In the notes of a card, whose macros stay unfilled, a macro outside quotes can drop that block of styles.
- The text of a toggle is lost when its chat is left and opened again within 0.3 seconds. No person does that.
- If the answer to a save gets lost, a draft stays of a text that is already saved.
- A running retranslation ends when the shown text changes for long enough to be drawn translated.
- The export of a chat as HTML stops with an error if a translation brings a `<frameset>`
  (`src/ts/parser/safeHtml.ts:18`).
- A picture address with a character outside ASCII directly before `url(` stays closed after a Yes. Not tried with a
  real card, none is known.
- A plugin's panel is drawn anew after a Yes, so elements that the plugin had looked up are gone.
- A Yes to a question that another device refused seconds ago restarts the plugins at once.
- While a plugin's own model runs, its hooks wait for an answer without a limit
  (`src/ts/plugins/apiV3/v3.svelte.ts:4136`); the server ends a hook after 60 seconds.
- A tab that still runs the version before this round drops the stored refusals when it saves a permission, so the
  questions come once more.
- That the API keys were cleared by a local backup is shown only until the page reloads
  (`src/ts/drive/backuplocal.ts:537`). The question before it says so too.
- After importing the same lorebook twice and deleting the first copy, a chat's own changes to the entries read
  "original deleted".
- A second browser that holds only the greeting Iris writes after a reset gets a notice about a talk that nobody had
  (`src/ts/storage/browserLocalImport.ts:405`).
- A CharX file that this app wrote before the fix, with an asset named like `scenes/` and no extension, is refused
  (`shared/charxImport.ts:445`).
