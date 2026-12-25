# Mistake sweeps, 2026-12-24

- **Read at:** commit `2713e782e`, branch `dev`
- **Kind:** reading only. No test, probe or browser was run and no code was changed.
- **Read by:** Opus 5.6 and Fable 5.2, blind to each other, on every slice; a third agent tried to disprove what they found.
- **Fixed:** both P1s and all P2s, on 2026-12-25. See [Fixed](#fixed-2026-12-25).

Earlier audits read the source file by file and asked for any defect. This one hunted **one type of mistake at a time across the whole source**: 21 types, 16,060 places in 206 slices. Twelve types follow code patterns (text lost on save, wrong chat after a dialog, keys in logs, odd imports, work without a limit, requests built wrongly, and so on). Nine go through the app by feature: pairs of actions at the same time, every stored field, every setting, every function that scripts and plugins can call, old data, deletions, outside access, paid requests, and every text that promises something.

The findings were then merged by cause, and every P1, every P2 and every open question was walked through a second time.

**How far to trust it.** The main session read 32 of the entries in the code itself, among them both P1s; all of them held. None was reproduced by a test, so write the test named in an entry before fixing it. Where an entry depends on how a provider answers, that was not tried.

**How complete it is.** In the places that were read, the two readers' overlap suggests that about nine of ten P2s were found. The last rounds of the old search types brought almost only known defects, and no new P1. The searches by feature still found new P2s until the end.

**Grades.** P1: in ordinary use with default settings, something the user wrote or kept is lost for good, or a key or private text goes somewhere the user did not choose. P2: the same under narrower conditions, or a wrong result that a reload does not fix. P3: everything else. Behavior that RisuAI shares is marked, because changing it can affect existing cards.

**Codes under "On record".** They point to older lists. `DY-3.1` is section 3.1 of [dynamic-section-2026-12-23.md](dynamic-section-2026-12-23.md). `A10`, `A19` and `A20` are the static audits of 2026-12-10, 2026-12-19 and 2026-12-20. `TR` is the runtime trace audit of 2026-12-23, which is outside the repository in `/home/codex/review-reports/runtime-trace-audit-2026-12-23/`. `FI-20` is the 20th entry of `docs/backlog/found-issues.md` and `DW-127` the 127th entry of `docs/backlog/deferred-work.md`, both at the commit above. Codes that start with `S` or `L` are findings of this run.

## Numbers

| Grade | Defects | Not on any earlier list |
| ----- | ------: | ----------------------: |
| P1    |       2 |                       2 |
| P2    |     165 |                     135 |
| P3    |     980 |                     855 |

## P1

### P1-1 A typed OOC question disappears for good when Send is pressed while offline, or when Stop is pressed early

You type a question in the OOC panel and press Send. Before the question is saved, the app first reads the rest of the chat from the server. If that read fails, or you press Stop during it, the box is emptied although the question was never saved. Only an error line stays: there is no entry in the panel, no Retry button, and the text has to be typed again.

- **When:** The first question after opening a chat, because a chat is opened without its memos and the rest is read at Send. The read has to fail (offline, dropped connection, 60 second limit, unsent edits in a long chat) or be stopped. Once the whole chat is loaded, the question is saved at once and this does not happen.
- **Why this grade:** The settings are default, a phone that is offline when Send is pressed counts as ordinary use in the scale, and no copy of the typed question is left anywhere.
- **Where:** `src/lib/Others/OocPanel.svelte:171`, `src/ts/ooc/oocSession.svelte.ts:375`, `src/ts/ooc/oocSession.svelte.ts:377`, `src/ts/ooc/oocSession.svelte.ts:378`, `src/ts/ooc/oocSession.svelte.ts:419`, `src/ts/ooc/oocSession.svelte.ts:456`
- **Fix:** In OocPanel.send, clear the draft only when the question was stored: status done, or an error that carries an exchangeId (alreadyAnswered carries one too). This also clears the box when a refusal comes after the question was stored, where the text stays today and would be asked twice. Correct the sentence about clearing in docs/structure/ooc-session.md, Panel actions.
- **Test:** In OocPanel.test.ts let askOoc resolve to status failed without an exchangeId and expect the textarea to keep the text; in oocSession.test.ts reject the chat read during askOoc and expect a result without an exchangeId and an unchanged oocLog.
- **On record:** new. Found 7 times, read again by the main session. <!-- M-28-1: S1-06-C1 S1-60-C1 S1-83-C3 S1-87-C1 S12-52-C1 S13-59-C1 S1-13-C1 -->

### P1-2 A new module you are still writing is lost when you leave the Modules page before pressing Create Module

In Settings > Modules you press plus and write a module: name, lorebook entries, regex scripts, triggers, background HTML. If you open another settings entry, close Settings, go Back, click a character in the sidebar, or the phone discards the tab, everything you wrote is gone. Nothing asks or warns. Editing an existing module saves every keystroke, so nothing hints that this view does not.

- **When:** Always, when the create view has content and is left by any way other than its last button. Escape does it only while no text field has the focus.
- **Why this grade:** Default settings and one device are enough, and nothing the user typed was ever stored, so no copy is left; RisuAI adds the module as soon as you press plus and keeps every edit, so this is a regression.
- **Where:** `src/lib/Setting/Pages/Module/ModuleSettings.svelte:65`, `src/lib/Setting/Pages/Module/ModuleSettings.svelte:407`, `src/lib/Setting/Pages/Module/ModuleSettings.svelte:412`, `src/lib/Setting/Pages/Module/ModuleSettings.svelte:361`, `src/lib/Setting/Settings.svelte:427`, `src/lib/Setting/Settings.svelte:454`, `src/lib/Setting/Settings.svelte:390`, `src/ts/hotkey.ts:415`
- **Fix:** Keep tempModule outside the component (for example in the editor draft registry, src/ts/gui/editorDrafts.svelte.ts) and offer it again on the next plus. Or add the module to settings.modules at its first content and edit that stored record, which also survives a reload; commit 0d0927d7c removed the early add because it left a blank copy beside the edited one.
- **Test:** Mount ModuleSettings, press plus, type a name and add a lorebook entry, unmount, mount again, press plus, and expect the content to be offered or already stored; the test 'discards an edited draft when the page unmounts without confirmation' in ModuleSettings.test.ts now pins the opposite.
- **On record:** new. RisuAI does it differently. Found 5 times, read again by the main session. <!-- M-31-1: S1-11-C1 S1-59-C1 S1-84-C1 S1-85-C1 S18-53-C7 -->

## Fix these P2s first

|                                           | Defect                                                                                                            | Why first                                                                             |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [P2-015](mistake-sweeps-2026-12-24/p2.md) | Typing in the message box before a saved unsent message has come back deletes that message for good               | unsent text with its attachments is deleted, on one device, within a second of typing |
| [P2-016](mistake-sweeps-2026-12-24/p2.md) | An unsent message is deleted 48 hours after its first letter, even if you worked on it an hour ago                | the same box; the clock starts at the first letter, not the last                      |
| [P2-014](mistake-sweeps-2026-12-24/p2.md) | Opening Settings or the character grid empties the message boxes when the browser holds no valid copy of the text | the same box; no notice at all                                                        |
| [P2-004](mistake-sweeps-2026-12-24/p2.md) | Pressing a suggested reply, or its copy button, wipes the message you were typing                                 | one tap, no undo                                                                      |
| [P2-076](mistake-sweeps-2026-12-24/p2.md) | Switching preset or character by shortcut while typing in a text box overwrites the new one's text                | overwrites the text of another preset or character; RisuAI does not do this           |
| [P2-037](mistake-sweeps-2026-12-24/p2.md) | Ticking Inlay Screen or changing Additional Character Screen wipes the character's own image prompts              | one tick overwrites written prompts                                                   |
| [P2-151](mistake-sweeps-2026-12-24/p2.md) | After a crash, one slow or failed chat load leaves out every unsaved edit, and the app says nothing               | all unsaved edits after a crash, without a message                                    |
| [P2-024](mistake-sweeps-2026-12-24/p2.md) | Text removed from a chat left alone for over 30 days loses its only backup within about an hour                   | deletes the only backup of an old chat                                                |
| [P2-023](mistake-sweeps-2026-12-24/p2.md) | Restoring a snapshot or importing a RisuAI backup shortens the backup limits, and old chat backups are deleted    | deletes backups the user chose to keep                                                |
| [P2-070](mistake-sweeps-2026-12-24/p2.md) | Typing a larger limit deletes request log entries, and sometimes chat backups, by the half-typed number           | acts on a number that is not typed to the end                                         |
| [P2-043](mistake-sweeps-2026-12-24/p2.md) | Typing in the author's note on a device that has not caught up erases the note written on the other device        | the note is gone when a second device is behind                                       |
| [P2-052](mistake-sweeps-2026-12-24/p2.md) | Just opening the HypaV3 memory window on a device that is behind can empty the chat's memory                      | only opening a window can empty the memory                                            |
| [P2-072](mistake-sweeps-2026-12-24/p2.md) | Deleting or moving an alternative first message changes how existing chats of that character open                 | changes the opening of existing chats                                                 |
| [P2-088](mistake-sweeps-2026-12-24/p2.md) | A chat exported as an HTML page secretly carries the author's note, OOC talk, rejected replies and memory         | private text in a file made for sharing                                               |
| [P2-084](mistake-sweeps-2026-12-24/p2.md) | Character memory instructions are said to stay on this server, but every exported card contains them              | the app promises the opposite                                                         |
| [P2-080](mistake-sweeps-2026-12-24/p2.md) | A RisuAI-compatible backup made with "No keys" still contains the API keys typed into plugin settings             | keys in a file that is called free of keys                                            |
| [P2-085](mistake-sweeps-2026-12-24/p2.md) | After Translator Language is set to Disabled, unsent messages still go to Google while you type                   | text goes to Google after the user turned it off                                      |
| [P2-098](mistake-sweeps-2026-12-24/p2.md) | "Export Settings for Bug Report" contains your own prompts, regex scripts and other private text                  | own prompts in a file meant for strangers                                             |
| [P2-091](mistake-sweeps-2026-12-24/p2.md) | Just opening a hostile RisuRealm listing can send your persona and chat text to its author's server               | opening a page is enough, nothing is imported                                         |
| [P2-078](mistake-sweeps-2026-12-24/p2.md) | A plugin allowed only to change your data can run its own code in the app through the Custom CSS setting          | runs code in the app with only the right to change data                               |
| [P2-100](mistake-sweeps-2026-12-24/p2.md) | Claude 4.1, 4.5 and 4.6 refuse every message with a default preset: Temperature and Top P are both sent           | by Anthropic's rules every message is refused with a default preset                   |
| [P2-106](mistake-sweeps-2026-12-24/p2.md) | Claude models newer than Claude 5 Opus, picked from the discovered list, refuse every message by default          | the same for models the app does not know yet                                         |
| [P2-107](mistake-sweeps-2026-12-24/p2.md) | With tools on, everything Claude writes before it calls a tool is missing from the reply                          | part of the reply is lost and never stored                                            |
| [P2-105](mistake-sweeps-2026-12-24/p2.md) | After Continue on a reasoning model's reply, the model no longer sees the first part of that reply                | the model forgets part of its own reply                                               |
| [P2-147](mistake-sweeps-2026-12-24/p2.md) | A memory summary or translation cut off at the output limit is kept as if it were complete                        | memory loses facts without a notice                                                   |
| [P2-101](mistake-sweeps-2026-12-24/p2.md) | Claude gets the pictures of one message in reverse order                                                          | pictures arrive in the wrong order                                                    |
| [P2-134](mistake-sweeps-2026-12-24/p2.md) | CharX export with an asset over 50 MiB reports success, but the app then refuses to import that file              | the exported card cannot be read back                                                 |

## All P2s by kind

Every entry with steps, places, fix and test: [p2.md](mistake-sweeps-2026-12-24/p2.md).

### Text you typed is lost (21)

- **P2-001** A {{comment::...}} or {{hidden_key::...}} written in a chat message is deleted by the send
- **P2-002** Holding the pointer still in a message edit box closes it; in a bookmark preview the typed text is lost _(new)_
- **P2-003** Making a Draft again, or tapping its X, throws away your edits to the Draft without asking _(new)_
- **P2-004** Pressing a suggested reply, or its copy button, wipes the message you were typing _(new)_
- **P2-005** A tap beside the partial edit window throws away the rewritten text without asking _(new)_
- **P2-006** Edits to a rerolled HypaV3 summary vanish when the row is hidden, refreshed or the window closes _(new)_
- **P2-007** Text typed for a forced OOC toggle is dropped when you tap outside the OOC settings popover to close it _(new)_
- **P2-008** A question typed in the OOC session panel is lost on reload or close, with no question _(new)_
- **P2-009** Setting a forced OOC text toggle to "As in the chat" deletes the text written for it _(new)_
- **P2-010** Text typed into a chat's text toggle is lost if the page or sidebar goes away before you leave the field _(new)_
- **P2-011** Text in the full-page editor, memory forms and kept drafts is lost on reload, with no question
- **P2-012** A typed /send, /sendas or /comment line is thrown away when the chat's character version cannot be loaded _(new)_
- **P2-013** After a Send Draft that lost its answer but arrived, opening Settings deletes newly typed text _(new)_
- **P2-014** Opening Settings or the character grid empties the message boxes when the browser holds no valid copy of the text _(new)_
- **P2-015** Typing in the message box before a saved unsent message has come back deletes that message for good _(new)_
- **P2-016** An unsent message is deleted 48 hours after its first letter, even if you worked on it an hour ago _(new)_
- **P2-017** Text typed in an open message editor is gone after a reload, a closed tab or a tab the phone discarded _(new)_
- **P2-018** An unsaved edit typed directly in a reply disappears when 'Continue Response' on that reply finishes _(new)_
- **P2-019** Text typed directly in a message is thrown away without a word when that message is removed _(new)_
- **P2-020** Leaving the app right after editing a large character can delete the browser's safety copy of that edit _(new)_
- **P2-021** A restore on another device forces this page to reload and drops the text in open editors _(new)_

### A deletion or a limit takes too much (19)

- **P2-022** The daily cleanup deletes a picture that a plugin remembers only by its id _(new)_
- **P2-023** Restoring a snapshot or importing a RisuAI backup shortens the backup limits, and old chat backups are deleted _(new)_
- **P2-024** Text removed from a chat left alone for over 30 days loses its only backup within about an hour _(new)_
- **P2-025** A card script that removes a message near the end can delete the first message of a short chat instead _(new)_
- **P2-026** Deleting one old message drops the whole HypaV3 summary that covers it, and the other messages are forgotten _(new)_
- **P2-027** A memory Rebuild forgets that you suppressed a fact, and the fact is used in prompts again _(new)_
- **P2-028** Continue can cut off the end of the message it extends, or empty it, when Remove Incomplete Sentences is on _(new)_
- **P2-029** When the model sets a lore entry to always active, the entry's activation keys are erased _(new)_
- **P2-030** An update deletes the user's own SupaMemory/HypaV2 summary prompt without a copy or a message _(new)_
- **P2-031** Loading a RisuAI backup promises an undo from Snapshots, but that snapshot is deleted after 20 newer ones _(new)_
- **P2-032** Unticking Add Else on an If effect and saving deletes every effect inside the else branch _(new)_
- **P2-033** Unticking the box beside an Ooba text field deletes what was typed in it _(new)_
- **P2-034** Unticking Custom Inner Format deletes the wrapper text written for that prompt item _(new)_
- **P2-035** Deleting a dragged selection can also delete the rest of the paragraph, and the question does not show it _(new)_
- **P2-036** /del N deletes messages when the chat holds fewer than N, although it should then keep all of them _(new)_
- **P2-037** Ticking Inlay Screen or changing Additional Character Screen wipes the character's own image prompts _(new)_
- **P2-038** Bringing the same lore folder in twice links the two copies: deleting one folder deletes the entries of both _(new)_
- **P2-039** First start on the new server moves old chat images there; loading the RisuAI backup then deletes them _(new)_
- **P2-040** Plugin data and the Iris talk of a second browser are deleted when the server already has some _(new)_

### An older copy replaces something newer (29)

- **P2-041** A chat lore entry edited on a device that is behind overwrites its newer text or brings it back after deletion _(new)_
- **P2-042** Any change in the HypaV3 memory window on a device that is behind undoes memory edits from the other device _(new)_
- **P2-043** Typing in the author's note on a device that has not caught up erases the note written on the other device _(new)_
- **P2-044** Saving a memo on a device that is behind replaces the text another device wrote in the same memo _(new)_
- **P2-045** A message delete that waited offline later removes the reply another device has since rerolled or edited _(new)_
- **P2-046** After a failed reroll that could not be undone, a later server restart sets chat variables back to old values
- **P2-047** A script that waits before it writes puts old text over an author's note or description you just edited _(new)_
- **P2-048** A description or global note edited while a reply is being written is overwritten by the card's own trigger _(new)_
- **P2-049** Editing an older message while a reply is being prepared can be undone by an @@inject regex script _(new)_
- **P2-050** The Risu Access tools write the model's version over an edit you made to the same field in the meantime _(new)_
- **P2-051** A device that is behind writes its whole bookmark list and removes bookmarks made on another device
- **P2-052** Just opening the HypaV3 memory window on a device that is behind can empty the chat's memory
- **P2-053** Applying a bulk re-summary overwrites a correction made to a selected summary while it was running _(new)_
- **P2-054** Changing one of a chat's own OOC toggles on a device that is behind undoes toggles set on another device _(new)_
- **P2-055** Saving an open thread rename overwrites a title given on another device meanwhile
- **P2-056** Saving an open event edit in the memory Timeline overwrites the text saved on another device _(new)_
- **P2-057** Switching a chat's module on a device that is behind undoes the module switches made on another device _(new)_
- **P2-058** Personas, modules or settings changed while a plugin's save is waiting are put back to old values
- **P2-059** A plugin that saves data back can undo newer edits to personas, modules, folder order and settings _(new)_
- **P2-060** Changing a chat's lorebook on a device that is behind deletes lore entries written on another device
- **P2-061** Choosing a character version on a device that is behind undoes lore switches made on another device
- **P2-062** A plugin that rewrites a message overwrites a newer edit or reroll of it from another device _(new)_
- **P2-063** Applying a recovered character drops a version made meanwhile, and chats kept on that version cannot send _(new)_
- **P2-064** Applying recovered settings or a character puts the whole old copy back and removes newer items and edits _(new)_
- **P2-065** An edit that failed to save is sent again at the next start and replaces a newer edit from another device _(new)_
- **P2-066** Applying a recovered lore edit deletes the chat lore entries that were added since _(new)_
- **P2-067** Plugin settings just typed are lost when any other plugin changes on another device or is being removed _(new)_
- **P2-068** An API key waiting to be saved on one device replaces the newer key set on another device _(new)_
- **P2-069** After a dropped connection, your own older edit can replace your newest one, sometimes without any notice

### A setting acts before you have finished typing (1)

- **P2-070** Typing a larger limit deletes request log entries, and sometimes chat backups, by the half-typed number _(new)_

### The action hits another row (4)

- **P2-071** After a question in a command line, /cut deletes another message if the chat changed while it was open _(new)_
- **P2-072** Deleting or moving an alternative first message changes how existing chats of that character open _(new)_
- **P2-073** In the V2 trigger editor, Remove can delete triggers you did not select after the list has changed _(new)_
- **P2-074** /del N and /cut -1 can delete messages that another device just added and this one has not shown yet _(new)_

### The action lands on another chat or item (4)

- **P2-075** A trigger that finds no number deletes or rewrites the first lorebook entry or the chat's first message
- **P2-076** Switching preset or character by shortcut while typing in a text box overwrites the new one's text _(new)_
- **P2-077** When two characters share a name, the model's character tools change the first one, even one in the Trash _(new)_
- **P2-078** A plugin allowed only to change your data can run its own code in the app through the Custom CSS setting _(new)_

### Keys or private text get out (21)

- **P2-079** A RisuAI-compatible backup with keys can pair the sub model's key with an old address of the main model _(new)_
- **P2-080** A RisuAI-compatible backup made with "No keys" still contains the API keys typed into plugin settings
- **P2-081** The "No keys" backup keeps the download key inside fal and WaveSpeed LoRA links _(new)_
- **P2-082** A key typed as a header in Additional Parameters is sent to the address of every Custom API connection _(new)_
- **P2-083** A key inside a web address survives the "No keys" backup and the bug report file if its name is unusual
- **P2-084** Character memory instructions are said to stay on this server, but every exported card contains them _(new)_
- **P2-085** After Translator Language is set to Disabled, unsent messages still go to Google while you type _(new)_
- **P2-086** Using a card PNG as an emotion image or asset puts that whole other card into the character file you share _(new)_
- **P2-087** A persona PNG used as a character's portrait carries the persona's text into the exported PNG card _(new)_
- **P2-088** A chat exported as an HTML page secretly carries the author's note, OOC talk, rejected replies and memory _(new)_
- **P2-089** A card's hidden background-music marker can call any web address, with your persona or chat text in it _(new)_
- **P2-090** A stranger's card can send your persona, main prompt and chat text to its author's server through a picture address _(new)_
- **P2-091** Just opening a hostile RisuRealm listing can send your persona and chat text to its author's server _(new)_
- **P2-092** A plugin can send your chats to any server without the app asking, through image or font addresses
- **P2-093** A plugin's chat panel or button icon can load images from any server and so carry your text out unasked _(new)_
- **P2-094** The "No keys" backup keeps an MCP server's key, because the module description repeats the full address _(new)_
- **P2-095** VOICEVOX and non-English Huggingface voices send each spoken reply to Google although translation is Disabled _(new)_
- **P2-096** A plugin allowed to edit characters can have a character's speech API key sent to its own server _(new)_
- **P2-097** A plugin allowed to read the database also gets the API keys typed into other plugins' settings
- **P2-098** "Export Settings for Bug Report" contains your own prompts, regex scripts and other private text
- **P2-099** "Export Settings for Bug Report" shows the download key inside a fal LoRA link _(new)_

### The model gets something else than you set (7)

- **P2-100** Claude 4.1, 4.5 and 4.6 refuse every message with a default preset: Temperature and Top P are both sent _(new)_
- **P2-101** Claude gets the pictures of one message in reverse order _(new)_
- **P2-102** Ollama ignores Temperature, Top P, the penalties and the context size, and says nothing _(new)_
- **P2-103** Memory pages recorded before 7 December no longer tell the model a character's goals, injuries or belongings _(new)_
- **P2-104** Who knows which secret, recorded before 7 December, is no longer told to the model _(new)_
- **P2-105** After Continue on a reasoning model's reply, the model no longer sees the first part of that reply _(new)_
- **P2-106** Claude models newer than Claude 5 Opus, picked from the discovered list, refuse every message by default _(new)_

### The reply is stored or shown wrongly (10)

- **P2-107** With tools on, everything Claude writes before it calls a tool is missing from the reply _(new)_
- **P2-108** With a plugin model that streams, HypaV3 sends, emotion pictures and script requests fail after a paid answer _(new)_
- **P2-109** Ollama replies, translations and summaries are cut off at the first "Name:" or "system:" in the text _(new)_
- **P2-110** Pressing Stop while a reply's pictures are being made leaves "[Generating...]" in the message for good _(new)_
- **P2-111** Continue with typed text puts your words under the character's name, and Regenerate then removes them _(new)_
- **P2-112** Replies that contain reasoning cannot be translated by the model translator with its default options _(new)_
- **P2-113** A plugin model that streams cannot translate, suggest, write image prompts or answer Iris; each try is paid _(new)_
- **P2-114** Bilingual display pairs the model's reasoning with the translation, so every line gets the wrong translation
- **P2-115** Google translations glue words together between two italic or bold parts and break bullet lists _(new)_
- **P2-116** Translating a message can strip all of the card's styling and show a 'CSS ERROR' line instead _(new)_

### Import and export (1)

- **P2-117** A CharX or PNG card with one empty asset, or a zip folder entry, can never be imported _(new)_

### Another setting is used than the one you chose (2)

- **P2-118** A card's script cannot use an image that takes over a minute: it is dropped and the send ends with an error
- **P2-119** ComfyUI on another computer renders the image, but the app can never fetch it _(new)_

### One way of doing it lacks a check the others have (25)

- **P2-120** A faulty tool call by the model can wipe a lore text, regex or Lua script and then block every reply _(new)_
- **P2-121** Retranslate replaces a hand-corrected greeting or rendered translation without asking _(new)_
- **P2-122** One tap removes a bookmark together with the name you typed, with no question and no undo _(new)_
- **P2-123** One tap in the HypaV3 category list deletes a category and unsorts all its summaries, without asking _(new)_
- **P2-124** Delete under an OOC question removes the question and its answer at once, without asking _(new)_
- **P2-125** Discard in the "Unsaved editor drafts" box deletes the only copy of the text on one tap _(new)_
- **P2-126** Clear Cache in the Playground's translation tool deletes hand-corrected chat translations without asking _(new)_
- **P2-127** One tap on the trash icon of a custom model deletes its whole definition without asking _(new)_
- **P2-128** One tap on the trash icon under the arrows of an alternate greeting deletes the greeting without asking _(new)_
- **P2-129** Remove in the V2 trigger editor deletes whole triggers or effects without asking, and there is no undo _(new)_
- **P2-130** Triggers loaded from a file get the character's Low Level Access without any question
- **P2-131** Forms in creator notes, card backgrounds or plugin panels send what you type to the author's address _(new)_
- **P2-132** Clear, right beside Replace, deletes a saved API key on one tap without asking _(new)_
- **P2-133** One tap on the X of a prompt template block or a request rule deletes its whole text without asking _(new)_
- **P2-134** CharX export with an asset over 50 MiB reports success, but the app then refuses to import that file _(new)_
- **P2-135** Exporting a translated chat pays for translating every message again and ignores your corrected translations _(new)_
- **P2-136** "Reload the host page" from another device reloads even when the host still has unsaved work
- **P2-137** A plugin can replace itself with a page from the internet that keeps all of the plugin's permissions _(new)_
- **P2-138** A plugin can turn on Low Level Access or add an outside tool server without the usual question _(new)_
- **P2-139** A plugin refused "Read the full database" can still read every character, chat and private note
- **P2-140** A plugin refused "Replace chat content" can still read and rewrite what you send and the reply _(new)_
- **P2-141** Speech reads the model's hidden reasoning aloud before the reply, and paid voices charge for it _(new)_
- **P2-142** A hostile plugin can read pages from your home network through a character's speech address
- **P2-143** "Apply" on a recovered character deletion deletes the character and its chats without saying so _(new)_
- **P2-144** Retranslate replaces a translation you just corrected by hand on another device, without a word

### Something of the previous item is still in use (2)

- **P2-145** Automatic Claude cache renewal goes on after it is turned off, or after the key or chat is deleted
- **P2-146** A cut-off Retranslate starts again and overwrites a saved correction or the next greeting's translation _(new)_

### A failure looks like success, or never ends (6)

- **P2-147** A memory summary or translation cut off at the output limit is kept as if it were complete _(new)_
- **P2-148** Loading a local backup empties all API keys on the server, and no dialog says so
- **P2-149** Converting a SillyTavern instruct file says its chat format was saved, but the format is thrown away _(new)_
- **P2-150** After a partly applied recovery the app says all changes were saved and advises discarding the only copy _(new)_
- **P2-151** After a crash, one slow or failed chat load leaves out every unsaved edit, and the app says nothing
- **P2-152** After a failed recovery at start, new edits of the same character or chat get no safety copy in the browser

### Counts and prices (2)

- **P2-153** Continue replaces the reply's token count and cost with the last request's, so the chat total is too low
- **P2-154** Replies from Claude Opus 4.5 to 4.8 show three times their real cost, Claude Haiku 4.5 shows 20% too little _(new)_

### Work without a limit (3)

- **P2-155** If the network drops during an import upload, other imports are refused on every device for up to four hours
- **P2-156** A crafted lorebook can block the whole server for minutes to hours each time a message is sent _(new)_
- **P2-157** A crafted card, module or preset can freeze the whole server through the flag of one regex script _(new)_

### Typing, keyboard, clipboard and touch (3)

- **P2-158** Holding Delete in the V2 trigger editor removes effect after effect; holding Ctrl+V pastes many copies _(new)_
- **P2-159** Escape in the V2 trigger editor closes all of Settings and throws away a module that is not created yet _(new)_
- **P2-160** With Ask Removal off, holding the Remove shortcut deletes one message after another _(new)_

### Other (5)

- **P2-161** A reply fails completely when a tool returns more than 1 MB, such as a photo or a PDF read by Claude _(new)_
- **P2-162** Code with a double colon inside {{codeblock}} is cut, and the cut version is what gets stored
- **P2-163** Mobile Chat and CardBoard show near-white text on a light bubble with the default color scheme _(new)_
- **P2-164** Use Prompt Template cannot be turned off, and the old prompt texts leave the page and the request _(new)_
- **P2-165** With the default Metatron theme, any light color scheme makes chat messages unreadable _(new)_

## P3s

980 entries, one file per kind:

- [Text you typed is lost](mistake-sweeps-2026-12-24/p3-typed-text-lost.md): 18
- [A deletion or a limit takes too much](mistake-sweeps-2026-12-24/p3-deletes-too-much.md): 29
- [An older copy replaces something newer](mistake-sweeps-2026-12-24/p3-old-copy-over-new.md): 21
- [A setting acts before you have finished typing](mistake-sweeps-2026-12-24/p3-half-typed-value.md): 6
- [The action hits another row](mistake-sweeps-2026-12-24/p3-position-not-id.md): 12
- [The action lands on another chat or item](mistake-sweeps-2026-12-24/p3-wrong-target.md): 24
- [Keys or private text get out](mistake-sweeps-2026-12-24/p3-secret-or-private-out.md): 27
- [The model gets something else than you set](mistake-sweeps-2026-12-24/p3-request-wrong.md): 103
- [The reply is stored or shown wrongly](mistake-sweeps-2026-12-24/p3-answer-wrong.md): 52
- [Import and export](mistake-sweeps-2026-12-24/p3-import-unchecked.md): 70
- [Another setting is used than the one you chose](mistake-sweeps-2026-12-24/p3-wrong-setting.md): 61
- [One way of doing it lacks a check the others have](mistake-sweeps-2026-12-24/p3-check-missing.md): 138
- [Something of the previous item is still in use](mistake-sweeps-2026-12-24/p3-left-over-state.md): 54
- [A failure looks like success, or never ends](mistake-sweeps-2026-12-24/p3-failure-hidden.md): 135
- [Counts and prices](mistake-sweeps-2026-12-24/p3-count-or-price-wrong.md): 19
- [Work without a limit](mistake-sweeps-2026-12-24/p3-no-limit.md): 71
- [Typing, keyboard, clipboard and touch](mistake-sweeps-2026-12-24/p3-input.md): 35
- [Other](mistake-sweeps-2026-12-24/p3-other.md): 105

## Not settled, accepted and refuted

26 findings that reading could not settle, 2 that a guide accepts and 5 that turned out wrong are in [open.md](mistake-sweeps-2026-12-24/open.md).

## Owner decisions, 2026-12-25

These 14 P2s could not be fixed without a decision. The owner answered:

- **P2-163, P2-165:** message text must be readable in every theme with every color scheme.
- **P2-147:** a summary or translation cut off at the output limit is not stored. The message says which limit to raise.
- **P2-153:** a reply's figures add up over its Continue requests, and the chat total counts replies discarded by a reroll too, since they were paid.
- **P2-089:** a card's hidden music marker plays only the app's own sounds. Cards that name a web address there fall silent.
- **P2-090:** remote pictures and other media of a card load only after a question, once per card and server.
- **P2-096, P2-138, P2-142:** a plugin cannot change a voice's address or key, turn on Low Level Access or add a tool server without the user's agreement.
- **P2-097:** a plugin that may read the database does not get the settings of other plugins.
- **P2-092, P2-093, P2-139, P2-140:** what these entries let a plugin do without asking needs the same permission as its other ways. Existing plugins may ask more often.
- **Changes a closed page could not save** (found while fixing): they are no longer deleted after two days. They move to Recovered changes with a notice and stay there for two more days. Nothing that old is sent by itself.

## Fixed, 2026-12-25

Both P1s and all 165 P2s are fixed on `dev`, in 406 commits after `07bfc8066`. [fixed.md](mistake-sweeps-2026-12-24/fixed.md) names those of each finding.

- **How it was checked.** Every fix has tests that fail without it. This was tried for each of the 388 commits that change what the app does. A second agent then tried to break the fixes of every area: with random runs of two devices, lost answers and closed pages, and, for cards and plugins, in Chrome, Firefox and WebKit. What it found was fixed too. 204 of the commits are such corrections or faults seen on the way. The complete suite passes at `6c553cfad`: 22,588 tests and 54 slow ones. All 107 browser specs pass at the commit before it, after which only a help text changed.
- **Tried in the app.** Three trials ran the built app against the state before the fixes and against the version of October: updating data that was in use, an ordinary day on a computer and a phone, and speed with large chats. No message, text, card or setting was lost. The update from the state before the fixes changes no record. Going back to that state works on the same folder, but it refuses a snapshot that was taken while a reroll was running. The version of October cannot open the folder again. The speed is the same.
- **Not checked:** real providers, a real phone, Safari itself, Docker, and other people's plugins and cards. [Manual checks](../../../backlog/manual-checks.md) lists what a person should look at, under "Mistake Sweeps Fix Round".
- **The P3s are open**, except those that a P2's fix took along. Their lists were not checked again.
- **What the fixes leave open** is in [left-after-fixes.md](mistake-sweeps-2026-12-24/left-after-fixes.md). Three questions for the owner are in [open decisions](../../../backlog/open-decisions.md#mistake-sweeps-fix-round).
- **Found while fixing, on no earlier list:** a character that had just been made disappeared when another device had changed any record of the same save (`a25d8ac7d`, `52a04ceeb`); the whole server could die while scripts ran, by a fault in Node 24 (`7b8dd3466`); and the arrows for another reply could stand at the wrong message, by a fault in Svelte (`c8cfa7d49`).
