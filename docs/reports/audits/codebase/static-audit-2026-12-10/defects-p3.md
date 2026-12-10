# Static audit 2026-12-10: defects rated P3

Part of the [whole-source static audit of 2026-12-10](../static-audit-2026-12-10.md), read at `5edeaf603`. The report explains the IDs, the ratings, the verdicts, the lines of an entry and what the lists do not cover. Entries are grouped by cut (the owning guides are in the heading) and sorted by rating. The first line of an entry is the ID, the rating after the check, the verdict and who gave it, the location, and the layers. The second line is the finder's own title, written before the check. This file holds the 297 kept P3 defects. An Opus verifier read each one against the source; none was run. The evidence line is the verifier's reason; it also carries corrections of the finder's figures or line numbers.

## ASSETS (assets)

4 kept: 4 P3.

- **`ASSETS-D1-1`** · P3 · confirmed, narrower (Opus verifier) · `server/src/data/assetLifecycle.ts:394` · server
  - Re-mark comments say the full re-mark is the default and reads the chat history whole; since 05bd1b1ee the default (fullRemarkMaxRows ?? 0) is the narrowed re-mark
  - Trigger: Comment drift. Line 1542 uses `liveSelectedRows <= (fullRemarkMaxRows ?? 0)`, and any store with a chat selects rows, so the production re-mark is always narrowed. The comments at :394, :97 and :1320-1321 still describe the full re-mark.
  - Evidence: Default is ?? 0 since 05bd1b1ee (assetLifecycle.ts:1542); only tests pass fullRemarkMaxRows, so production re-mark is narrowed. :394 and :97 are stale and new. The remark doc (:1320) is already in structure-audit-2026-12-02/stale-comments.md:295.
- **`ASSETS-D1-2`** · P3 · confirmed, narrower (Opus verifier) · `server/src/http/assetThumbnails.ts:384` · server
  - An image over 64:1 (w=256) or 32:1 (w=512) passes every keep-original check, then the WebP encode always throws; no .orig marker, so every thumbnail and preview request decodes it again and fails
  - Trigger: Store a 690x50000 PNG (34.5 MP), for example from an imported card, and request /api/asset/\<hex>?w=256 or the cleanup preview. sharp throws 'too large for the WebP format' every time: error log, no-store 307 or 404, full decode in a slot.
  - Evidence: sharp common.cc:799-802 throws above 16383 px; aspect >64:1 (w=256) passes :380-386, so no .orig is cached. Each request logs, gets a no-store 307, and the preview 404s. A full decode per request is unproven (libvips is lazy) except for EXIF-rotated input.
- **`ASSETS-DG-2`** · P3 · confirmed (Opus verifier) · `server/src/data/assetLifecycle.ts:455` · server
  - A corrupt or unreadable asset ledger (derived state) makes createAssetLifecycle throw and the whole server refuse to start, unlike every sibling auxiliary SQLite store
  - Trigger: Put a non-database file (disk fault, interrupted copy of save/) at save/data/asset-lifecycle.sqlite and start the server: the WAL pragma throws, createServerContext has no catch, startServer exits 1.
  - Evidence: assetLifecycle.ts:453-478 has no try; app.ts:609 and main.ts:145-148 turn the throw into exit(1). Sibling stores catch and run without their file; the ledger is derived (grace restarts later, never earlier). Trigger is file-local damage only. Not recorded.
- **`ASSETS-DG-3`** · P3 · confirmed, narrower (Opus verifier) · `server/src/data/assetLifecycle.ts:1178` · server/client
  - Ledger-write, staging and link-cleanup failures are reported under the snapshot \<id> prefix, so the Storage page labels a readable backup 'Unreadable snapshot - delete it and scan again'
  - Trigger: With the disk full, run Scan while a snapshot is not yet indexed: the ledger insert (or staging copy, or link rm) fails, the reason reads 'snapshot \<id>: ...', and the Storage page tells the user the backup is unreadable and to delete it.
  - Evidence: Catch at :1178 and finally at :1183 label stageCopy/ledger/cleanup errors as 'snapshot \<id>', which the page shows as 'Unreadable, delete it'. Narrower: mkdir never fails, hard link and read-only open survive a full disk, ledger fails only if its WAL must grow, unindexed snapshots only.

## BACKUPHUB (backup-sync-hub)

4 kept: 4 P3.

- **`BACKUPHUB-D1-1`** · P3 · confirmed (Opus verifier) · `server/src/data/upstream/importDatabase.ts:631` · server
  - After a repeated customModels id, each later custom model is bound to the key of the entry before it (index misalignment hidden by a dead seen guard)
  - Trigger: Import an upstream .bin whose customModels repeats an id (e.g. the input of upstreamImportSettings.test.ts:674): normalizeCustomModels dedups, so definitions\[i\] != kept\[i\]; xcustom:::blank gets the plain-model key and its profiles send it to blank's URL.
  - Evidence: normalizeCustomModels (collections.ts:149-156) drops repeated ids, so definitions\[i\] != kept\[i\] after a duplicate; with the test input at upstreamImportSettings.test.ts:674 xcustom:::blank binds 'plain-model key'. seen guard is dead. Upstream UI never makes duplicate ids; not recorded.
- **`BACKUPHUB-D1-2`** · P3 · confirmed (Opus verifier) · `src/lib/UI/Realm/RealmMain.svelte:147` · client
  - Realm's additional hub HTML is read from a non-reactive module let, so it never shows on the first Realm visit (home screen no longer prefetches) and never updates within a visit
  - Trigger: Open RisuRealm in a fresh page while the hub listing returns { cards, additionalHTML }: {@html trimMarkdown(hubAdditionalHTML)} evaluated at mount with ""; getRisuHub sets the module let later and the block never re-runs.
  - Evidence: hubAdditionalHTML is a plain export let in characterCards.ts:2393 (no signal); its only writer getRisuHub has one caller, RealmMain:42, run after mount, so {@html} at :147 renders '' on first visit and never updates. Home prefetch removed in 3e4f9d0b9. Not recorded.
- **`BACKUPHUB-DG-3`** · P3 · confirmed (Opus verifier) · `server/src/data/upstream/importRecords.ts:122` · server
  - storedForm's JSON-copy fallback is outside any guard, so a BigInt (ext 0x42) or cycle in one preset field throws TypeError and refuses the whole upstream import, against the converter's per-entry recovery contract
  - Trigger: convertUpstreamDatabase({characters:\[\], botPresetsId:0, botPresets:\[{name:'P', temperature:10n}\]}) (BigInt as msgpack ext 0x42 in a crafted save): storedForm's plainClone fallback throws TypeError, convertPresets rethrows it, the whole import is refused.
  - Evidence: importRecords.ts:122 fallback plainClone (bare JSON.stringify, presets.ts:92-94) is unguarded unlike storedValue :146-151. A legacy-save ext 0x42 BigInt in a preset temperature reaches storedForm at importDatabase.ts:886, catch :925-928 rethrows, and the worker fails the whole import. Not recorded.
- **`BACKUPHUB-DG-4`** · P3 · confirmed (Opus verifier) · `docs/structure/backup-sync-hub.md:269` · client
  - The guide's Tests section says LocalWriter/streamSaver integration is untested and the browser suite runs no backup restore; e2e/backupRoundTrip.spec.ts does both
  - Trigger: Read backup-sync-hub.md Tests (:269-271): it says the streamSaver download is untested and no browser test restores a backup, but e2e/backupRoundTrip.spec.ts (92d0c6db6) downloads through streamsaver and restores the archive.
  - Evidence: backup-sync-hub.md:269-272 (written 2026-11-27) says the LocalWriter/streamSaver path is untested and the browser suite runs no restore. e2e/backupRoundTrip.spec.ts (92d0c6db6, 2026-12-06) downloads via streamsaver (:65-123) and restores via Load Backup Locally (:139-162).

## CBS1 (cbs-rendering/display, cbs-rendering/runtime, cbs-rendering/transforms)

2 kept: 2 P3.

- **`CBS1-D3-2`** · P3 · confirmed, narrower (Opus verifier) · `shared/cbs/evaluator.ts:936` · client/server/shared
  - #each serializes a non-string element with JSON.stringify inside parseText, outside the matcher's catch; a deeply nested element throws RangeError out of the whole parse (sibling of CBS1-D2-2)
  - Trigger: Imported greeting or display script with {{#each \[\[\[...\~10^5 levels...\]\]\] as x}}{{slot::x}}{{/each}}: JSON.parse accepts it, JSON.stringify overflows, and the error escapes risuChatParser on the tab and on the server.
  - Evidence: evaluator.ts:936 is outside matcher catch (:193-216); parse has only finally; scripts.ts:262 and risuChatParserForDisplay rethrow. Holds on Node 24 server (Dockerfile:3) and recursive-stringify browsers; V8 13.8+ (Chrome 138+) iterates, so tab may not throw. Upstream parity, unrecorded.
- **`CBS1-D3-3`** · P3 · confirmed (Opus verifier) · `shared/cbs/registry.ts:1313` · client/server/shared
  - {{element}} with two or more keys JSON.parses the object the previous key returned and answers "null", so the nested traversal its description promises never works
  - Trigger: {{element::{{getvar::stats}}::user::name}} with stats={"user":{"name":"John"}} answers null; the description's own example says John.
  - Evidence: registry.ts:1313 re-parses the object set at :1317 ('\[object Object\]' -> SyntaxError -> 'null'); multi-key traversal never works though :1328-1329 (shown in PlaygroundDocs) promises it. Upstream parity; not in backlog; D2-2's leaf fix does not reach it.

## CBS2 (cbs-rendering, cbs-rendering/display, cbs-rendering/runtime, cbs-rendering/transforms)

4 kept: 4 P3.

- **`CBS2-D1-3`** · P3 · confirmed (Opus verifier) · `src/ts/parser/parser.svelte.ts:817` · client
  - Asset macro naming an Object.prototype key ({{img::constructor}}, {{asset::\_\_proto\_\_}}) throws a TypeError; the row shows raw text with an error alert
  - Trigger: A message or greeting containing {{img::constructor}}: assetPaths is a plain object, so match = Object and match.srcPaths\[0\] throws; ChatBody alerts and shows the input text. A card asset named Constructor is never usable
  - Evidence: The maps are plain {} (parser.svelte.ts:707). At :817, {{img::constructor}} or \_\_proto\_\_ resolves to an inherited object, and :831 then throws on srcPaths\[0\]. CBS leaves doc_only macros literal. The error is unmarked (renderErrors.ts:31), so ChatBody.svelte:846-852 alerts and shows the raw text. Not recorded.
- **`CBS2-D1-4`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/parser/partialEdit.ts:470` · client
  - Partial-edit fuzzy stage accepts any window for selections of 200+ chars, because the distance is capped at CUTOFF+1 (21) and compared with a larger threshold
  - Trigger: Hover-edit a 200+ char paragraph whose first or last 12 chars cross markup and whose source differs by more than 20 edits: every window ties at d=21 (confidence >= 0.3), and the editor opens on the message start or a chooser of unrelated ranges where the match-failed dialog belongs
  - Evidence: fastEditDistance returns 21 (partialEdit.ts:252), and :471 accepts it when the threshold is 21 or more. Confidence 1-21/threshold reaches 0.3 at L>=200, so windows that tie at 21 win in scan order. Narrower: only L 200-500 (FUZZY_MAX, :463), and it skips the bigram stage. The editor shows the wrong text at 30% before any save.
- **`CBS2-D1-5`** · P3 · confirmed (Opus verifier) · `src/ts/parser/parser.svelte.ts:1573` · client
  - trimMarkdown comment says only raw data: @imports are emptied and quoted/url() data imports are kept; the code drops every import classifyCssImport does not allow
  - Trigger: Read the comment against decodeStyleRule (1725-1728) and shared/cssImportPolicy.ts classifyCssImport: url("data:...") is removed, and unapproved HTTPS hosts are removed and prompted
  - Evidence: The comment at parser.svelte.ts:1573-1574 says only raw data: imports are emptied and quoted/url() data imports are kept. decodeStyleRule (:1725-1728) removes every import that classifyCssImport (shared/cssImportPolicy.ts:118-153) does not allow, data: in any spelling included. Not in the stale-comments audit or the backlog.
- **`CBS2-D3-4`** · P3 · confirmed (Opus verifier) · `src/ts/parser/parser.svelte.ts:117` · client
  - An empty language-tagged code fence emits a placeholder the (.+?) placeholder regex cannot match, so the match runs to the next fence's closer and everything between renders as escaped HTML inside one code block
  - Trigger: Message '\`\`\`js\\n\`\`\`\\ntext\\n\`\`\`py\\nx\\n\`\`\`': the js placeholder is empty, the regex spans to the py closer, and \<p>text\</p> plus the py fence show as escaped text in one JS code block.
  - Evidence: parser.svelte.ts:117 emits a \<pre placeholder for empty str; markdown-it.mjs:1478,816-818 pass "" and return it raw; (.+?) at :331/:349/:548 needs 1+ chars, so the match runs to the next fence's closer and :528-550 escape the span into one block. Display only, unrecorded.

## CHARS1 (characters-modules)

5 kept: 5 P3.

- **`CHARS1-D1-4`** · P3 · confirmed (Opus verifier) · `src/lib/Setting/Pages/Module/ModuleChatMenu.svelte:170` · client
  - Chat module menu right click toggles the head's modules while its violet mark shows the pinned snapshot's modules
  - Trigger: On a version-pinned chat open the chat module menu and right-click a module marked violet (in the snapshot) that the head lacks: the head gains it, changing every unpinned chat, and the mark does not move.
  - Evidence: ModuleChatMenu.svelte:151 marks violet from effectiveCharacter() (the snapshot; modules is a card field, characterVersions.ts:75) but :170 toggles headCharacter.modules. On a pinned chat the right click flips the head's list with no visible change, and no notice like CharConfig's. Not recorded.
- **`CHARS1-D2-2`** · P3 · confirmed (Opus verifier) · `src/lib/Others/CharacterVersionMergeDialog.svelte:74` · client
  - Merge and make-main default snapshot labels (and the version shown beside targets) read characterVersion, which the editor's Character Version box never writes (it edits additionalData.character_version, the field the export writes)
  - Trigger: Edit Character Version in the character editor (this writes additionalData.character_version), then merge an updated card into that character or make a version main. The default label and the target list still show the import-time characterVersion.
  - Evidence: Quote holds at MergeDialog:74, :229-230, CharConfig:258, resourceStore.ts:2633. Only editor control (CharConfig:1852) binds additionalData.character_version; characterVersion is written only at import/creation/normalize, nothing syncs. Edited version never reaches labels. Not recorded (CHARS2-D1-3 is distinct).
- **`CHARS1-D3-2`** · P3 · confirmed (Opus verifier) · `src/ts/assetList.ts:26` · client/server
  - Asset name search lowercases stored names without a type check; a number or null name (kept as is from a card or .risum) throws on every keystroke in the editor, sticker picker and module editor searches (sibling of CBS2-D3-1)
  - Trigger: Import a card whose risuai additionalAssets (or a v3 x-risu-asset) has a numeric or null name; type in CharConfig's asset search or the chat sticker search: TypeError in the \$derived, an error alert per keystroke.
  - Evidence: assetList.ts:26/36/51 call asset\[0\].toLowerCase() with no type check. characterCards.ts:1248 (v2) and :1345 (v3, truthy) keep a number name, and so does decodeModuleMain (a \[\] entry passes too). No normalizer checks the tuples. All three searches hit it on any non-empty query. Not recorded; sibling of CBS2-D3-1.
- **`CHARS1-DG-3`** · P3 · confirmed (Opus verifier) · `src/lib/SideBars/CharConfig.svelte:1322` · client
  - The Web Speech 'not supported' guard reads the bare global speechSynthesis, which throws ReferenceError where the API is missing, so the branch never shows and the TTS tab of a Web Speech character goes blank (upstream parity)
  - Trigger: In a browser without speechSynthesis (Firefox with media.webspeech.synth.enabled off, Android WebView), pick Web Speech as a character's TTS provider or reopen its TTS tab: ReferenceError alert, the not-supported text never shows, the tab is blank on reopen.
  - Evidence: CharConfig.svelte:1322 `{#if !speechSynthesis}` reads a bare global with no polyfill or typeof check. Where the engine lacks it (Firefox with the pref off), the read throws during creation (svelte error-handling.js:38-45, no boundary), so the message branch is dead. Not recorded. Upstream has the same line (:793).
- **`CHARS1-DG-4`** · P3 · confirmed (Opus verifier) · `src/lib/Others/GridCatalog.svelte:300` · client/server
  - The catalog's list view (and trash view, :348) calls parseMultilangString on creatorNotes, which runs .replace on it; one character with a non-string creatorNotes (kept as is from a card) makes the view throw for every character
  - Trigger: Import a card whose creator_notes is a number (e.g. 5); open the character catalog's list view (or the trash view with that character trashed): parseMultilangString calls .replace on the number and the view throws for all characters, alerting on each render.
  - Evidence: characterCards.ts:1437 keeps a non-null creator_notes. checkCharacterInput, normalizeCharacter and the server normalizer do no type check. util.ts:393 data.replace throws in the row effect at creation (no boundary), so the list view (and the trash view once the card is trashed) fails for everyone. Not recorded; sibling of CHARS2-D1-4.

## CHARS2 (characters-modules)

4 kept: 4 P3.

- **`CHARS2-D1-2`** · P3 · confirmed (Opus verifier) · `src/ts/characterCards.ts:1481` · client
  - A card without extensions.risuai.toggles imports customModuleToggle as the object {}; the editor shows \[object Object\] and the export writes toggles: {}
  - Trigger: Import any v2/v3 card without extensions.risuai.toggles (e.g. from another tool). customModuleToggle is stored as {}; CharConfig's toggle textarea shows '\[object Object\]' and a V3 re-export writes toggles: {}.
  - Evidence: characterCards.ts:1481 stores {} for any card lacking risuai.toggles (incl. Risu V2 re-imports); no normalizer coerces it; CharConfig.svelte:1845 textarea bind shows \[object Object\]; :2341 exports toggles:{}. Runtime readers drop non-strings, so no prompt effect. Not recorded.
- **`CHARS2-D1-3`** · P3 · confirmed (Opus verifier) · `src/ts/characterCards.ts:1443` · client/server
  - A card without character_version imports characterVersion "undefined", which the Character Versions labels now show
  - Trigger: Import a card without character_version (or null). characterVersion is stored as 'undefined'; merging an updated card into it or 'make main' defaults the snapshot label to 'undefined', shown in the version list and binding panel.
  - Evidence: characterCards.ts:1443 template literal yields "undefined"; normalizer fills only missing; no editor control for top-level field; shown by merge dialog :74-75, CharConfig :258-262/:1270, ChatBindingPanel :250, copied at resourceStore.ts:2633; export :1729/:2316 writes it. Not recorded.
- **`CHARS2-D2-3`** · P3 · confirmed (Opus verifier) · `src/ts/characters.ts:370` · client
  - TXT/HTML chat exports label each generated reply with the head's name (findCharacterbyId(v.saying)) while the header and greeting use the pinned snapshot's card, contrary to the guide
  - Trigger: Merge an updated card with another name into a character (pinPrevious) or rename the head, then export a pinned chat as TXT/HTML: title, header and greeting show the snapshot's name, every server reply row (saying = chaId) the head's name.
  - Evidence: characters.ts:370/444/485 name saying rows via findCharacterbyId (heads, util.ts:228); runner sets saying=owner chaId; char is the snapshot view (:307-311). Merge default pinPrevious or a rename splits names; the chat screen uses the effective card (Chats.svelte:803). Guide :206-208 and comment :303 wrong.
- **`CHARS2-D2-4`** · P3 · confirmed (Opus verifier) · `src/ts/characters.ts:481` · client
  - Escape (answer "") at the chat export's format dialog runs the TXT export and downloads a .txt with a success alert
  - Trigger: Chat menu > Export chat > press Escape at the format choice: alertSelect answers "", which the final else branch treats as TXT; the chat is pinned and fully loaded and \<name>\_\<date>\_chat.txt downloads with successExport.
  - Evidence: Escape answers "" (hotkey.ts:108-113); alertSelect returns it raw; exportChat tests only 0/2/3, so the else at :481 pins, loads, downloads a .txt and alerts success. Sibling HS5-8 got strict checks in caeff7c29; exportChat not touched or recorded.

## CHATSTORE1 (chat-store)

2 kept: 2 P3.

- **`CHATSTORE1-D2-1`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/chatMemos.ts:79` · client
  - Memo writers throw 'Load memos before writing it' instead of returning a ChatMemoWriteResult while memos are omitted; canAddChatMemo's omitted-count branch admits an add that can then only throw
  - Trigger: Hydrate memos, close the panel. Another client writes the chat. Page older before the feed applies it: loadChatWindow (omitHeavyMeta, !sameBody) re-omits memos and keeps the old map. Reopen the panel and click pin or delete during hydration: mergeChatMeta throws, alerted raw.
  - Evidence: Code as quoted: the :43-44 branch can only admit an add that throws at mergeChatMeta (chatStore:5390). Reachable only via MemoPanel's ungated pin/delete on a map re-omitted by loadChatWindow !sameBody (:9914-9931). Alert only, no write. Guide part refuted: chat-store:158 states hydrate-first.
- **`CHATSTORE1-D3-1`** · P3 · confirmed (Opus verifier) · `docs/structure/chat-pipeline.md:471` · client
  - The chat-pipeline guide says editChat and editChatSync are in src/ts/storage/chatEdits.ts, but editChat has been test-only in src/ts/storage/tests/editChat.ts since f5b1d235f
  - Trigger: A reader follows chat-pipeline Gotchas to write an async whole-chat edit and looks for editChat in chatEdits.ts. It is not there; it lives only in tests/editChat.ts, and importing it from product code would break V8.
  - Evidence: chat-pipeline.md:471 names editChat in chatEdits.ts; that file exports only editChatSync (:25) plus meta/detached-read helpers. f5b1d235f moved editChat to storage/tests/editChat.ts:16 and updated chat-store.md but not this line (last changed 912e57b9b). No product import; not recorded.

## CHATSTORE2 (chat-store)

9 kept: 9 P3.

- **`CHATSTORE2-D1-2`** · P3 · confirmed (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:3957` · client
  - patchedTail's contract comment sits above localWindowPatch, which inherits a doc describing behavior it does not have; patchedTail has none
  - Trigger: Read localWindowPatch (:3972): the JSDoc block at :3957-3970 is patchedTail's contract (patched tail, read back from the end); patchedTail at :3986 has no doc.
  - Evidence: chatStore.svelte.ts:3957-3970 documents patchedTail (:3986, matches :3997/:4007/:4022) but a825bf47d put localWindowPatch (:3971-3984) between the block and patchedTail, so the wrong contract heads localWindowPatch and patchedTail has no doc. No record found in docs or audits.
- **`CHATSTORE2-D2-1`** · P3 · confirmed (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:5589` · client/server
  - Plugin whole-chat writes (applyChatResult, createChat via reconcileCharacterChats) check only message data; a metadata value normalizeChatMeta refuses is queued, and the 400 quarantines the chat with the user's own edits, again on every later edit
  - Trigger: A v3 plugin's setChatToIndex/setCharacter adds an oocLog entry oocLogError refuses (or bad oocToggles/name/localLore). Mirror takes it, meta op queued; server 400s chats\[i\].ops\[j\]; quarantineChat keeps the chat's edits; each later edit's snapshot replace is refused again.
  - Evidence: applyChatResult/createChat check only messages (:5589, :4268); setChatMeta type-checks only unloaded chats (:5273). Server normalizeChatMeta refuses with chats\[i\], so quarantineChat holds it and the snapshot retry from the mirror (:6305) is refused again. Not recorded; edits kept and exportable, so P3.
- **`CHATSTORE2-D2-2`** · P3 · confirmed (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:5454` · client
  - replaceChat's doc block sits above assertCompleteChat (inserted by a825bf47d), so assertCompleteChat carries a wrong contract and the exported replaceChat has none (sibling of D1-2)
  - Trigger: Read chatStore.svelte.ts:5454-5465: the 'Replaces a whole chat...' doc precedes function assertCompleteChat; replaceChat below has no doc.
  - Evidence: Code matches the quote at :5454-5465. Blame shows doc and replaceChat from f3d9b9fdf, and a825bf47d inserted assertCompleteChat between them. Not in the stale-comment audits. A D8 comment defect, same class as D1-2.
- **`CHATSTORE2-D2-3`** · P3 · confirmed (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:9384` · client
  - The summary-list reader's doc sits above the summaryReads map (inserted by 20e0d2c31); readSummaryList, fetchSummaryList and the exported refreshChatEntry have none (sibling of D1-2)
  - Trigger: Read chatStore.svelte.ts:9384-9392: 'Reads a character's summary list and applies it...' documents a Map; the functions that read and apply it are undocumented.
  - Evidence: Code matches the quote at :9384-9392. 20e0d2c31 replaced readSummaryList under the old doc with the summaryReads map, so refreshChatEntry, readSummaryList and fetchSummaryList have no doc. Not recorded. A D8 comment defect, same class as D1-2.
- **`CHATSTORE2-D3-1`** · P3 · confirmed (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:2022` · client/server
  - validateChatInput (the import check) and prepareMessages (every whole-chat and append writer) check only message.data. A message role other than user/char, an id the server's isValidResourceId refuses, malformed candidates, or a bad import field gets queued, and the server's 400 quarantines the chat (sibling of D2-1)
  - Trigger: Import a risuChat v2 file whose message has role "assistant" (or have a plugin's setChatToIndex add {role:"system"}). It is created or appended locally; the server answers 400 "message.role must be user or char"; quarantineRejectedChat quarantines the chat, and every later edit is refused again.
  - Evidence: validateChatInput :2021-2025 checks only data; prepareMessages keeps any isValidId id. Server refuses role (chats.ts:193), strict candidates on create (chatStore.ts:927), bad chat id (:1346). HTML/v1 imports reach createChat unchecked; 400 quarantines. Invalid msg ids on create are renamed, refused only on ops.
- **`CHATSTORE2-D3-2`** · P3 · confirmed (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:8001` · client
  - acceptRemoteChat's doc says a gone chat is removed and a character left without chats gets a new one; removeRemoteChat keeps the last chat as an absent placeholder and creates none
  - Trigger: Read acceptRemoteChat's contract, then follow a gone server copy of a character's only chat through applyRemoteChat to removeRemoteChat (:8596-8599): no chat is removed or created, which contradicts :8464 and :8583 (drifted from 51dd50f828's ensureChat).
  - Evidence: Doc :8000-8001 promises a new chat; applyRemoteChat :8027-8031 -> removeRemoteChat :8596-8599 marks the only chat absent and creates none (its own doc :8582-8586 says so); no ensureChat follows acceptRemoteChat. Sentence dates from f3d9b9fdf.
- **`CHATSTORE2-D3-3`** · P3 · confirmed (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:10084` · client
  - loadChats' loaded branch awaits loadFullChat per chat (added in a825bf47d/ecb090f638), then returns chatsOf with no lifetime or chatsLoaded recheck, against its doc (every one loaded; an empty list after a reset)
  - Trigger: loadChats on a character whose chats are all held. During a loadFullChat await, its owner is reset (installCharacterChats), or ensureChatMetaLoaded returns silently because the held object was replaced. The function resolves with the new owner's chats or an incomplete chat.
  - Evidence: Loaded branch :10081-10084 awaits loadFullChat (added a825bf47d/ecb090f638) then returns chatsOf with no lifetime or chatsLoaded recheck; readFullChat returns undefined on owner change (:9644/:9653), ensureChatMetaLoaded returns silently (:9679). No caller uses the list.
- **`CHATSTORE2-D3-4`** · P3 · confirmed (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:1441` · client
  - isLoaded's doc says a loaded chat holds its whole chat; since windowed chats it is true for any held slice, while the similarly documented chatsLoaded requires complete windows
  - Trigger: Open a chat longer than the initial window: isLoaded(ref) is true while chatWindow(ref) reports hasOlder, so the doc's "its whole chat is held" is false. An editor taking isLoaded as a completeness check would read a slice as the whole history.
  - Evidence: isLoaded :1441-1443 returns heldChat !== undefined, true for a held window slice; doc says whole chat. chatsLoaded :1447-1457 checks window flags (a825bf47d) while isLoaded doc stayed from 089adfcb57. Callers already treat it as held; comment wrong.
- **`CHATSTORE2-DG-1`** · P3 · confirmed (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:4884` · client
  - A confirmed delete in a Structured Memory chat silently removes nothing when the held window moved off the message during the coverage read or dialog
  - Trigger: SM chat open as a window; delete message M; before the coverage read answers, jump to a search hit outside the window (or a job resync window lands during the dialog); removeAfterAsking finds M not held, returns with no removal and no notice.
  - Evidence: Code at :4883-4887 is as quoted. pinChat (:10132) blocks only eviction. loadChatWindow (:9842-9851) has no fence on a pending delete. A jump during the coverage read (DefaultChatScreen.svelte:775/793/830, merge=false) replaces the rows at :9913, then :4884 drops M silently. Not recorded anywhere.

## DIAG1 (diagnostics)

7 kept: 7 P3.

- **`DIAG1-D1-1`** · P3 · confirmed (Opus verifier) · `server/src/diagnostics/journal.ts:829` · server
  - pruneReports' doc comment is attached to sweepTemps, so the temp sweep is documented as pruning reports past 50 and pruneReports has no doc
  - Trigger: Read journal.ts at sweepTemps (line 834): the doc block above it describes deleting the oldest reports past REPORTS_KEPT; sweepTemps deletes .report-/.state- temp files, and pruneReports (line 849), which the block describes, has no doc.
  - Evidence: journal.ts:829-833 doc (REPORTS_KEPT, keep, stops at failed delete) sits on sweepTemps (:834, added f22b83c39 under the old doc); pruneReports (:849) has none. 2026-12-02 stale-comments audit recorded only the header omission, not this.
- **`DIAG1-D1-2`** · P3 · confirmed (Opus verifier) · `server/src/data/requestHistory.ts:65` · server
  - Header and type doc say the request history store never throws, but incrementalVacuum (line 1420) is passed through unguarded and rejects on a SQLite error
  - Trigger: Storage maintenance (app.ts:637) awaits requestHistory.incrementalVacuum; a SQLite error from PRAGMA incremental_vacuum (sqliteMaintenance.ts:65) rejects past the store's guard; app.ts:646 catches it and skips the rest of that maintenance pass.
  - Evidence: requestHistory.ts:65 and :180 say failures never escape; :1420 passes incrementalVacuum unguarded to sqliteMaintenance.ts:54-71 (no catch). Only caller app.ts:637 catches at :646, so no user impact; the contract text is wrong. Not recorded.
- **`DIAG1-D1-3`** · P3 · confirmed (Opus verifier) · `shared/diagnostics.ts:137` · client/shared
  - SYNC_PHASES doc says journal recovery fails only with timeout or readFailed, but recovery also emits journalFailed write with an entries count
  - Trigger: Boot recovery leaves adopted record moves in the draft journal; journalRecovery.ts:1662 records sync journalFailed reason=write entries=N, which the SYNC_PHASES catalog attributes only to the save loop's draft journal.
  - Evidence: shared/diagnostics.ts:137 lists only timeout/readFailed for recovery failures; journalRecovery.ts:1662 (added 2026-12-02, test bootstrap.journalRecovery.test.ts:772) emits journalFailed write with entries. Doc drift, not recorded.
- **`DIAG1-D2-1`** · P3 · confirmed (Opus verifier) · `shared/diagnostics.ts:132` · client/shared
  - SYNC_PHASES doc says journalFailed timeout means the journal did not open, but it is also emitted for a transaction, recover lock, close, or restore snapshot past its deadline (sibling of DIAG1-D1-3)
  - Trigger: Read a report's sync journalFailed timeout via SYNC_PHASES: doc says opening timed out, but draftJournal.ts:657/1688/2514 and resourceSync.svelte.ts:1316 emit it for a slow transaction, recover lock, close, or the restore snapshot wait.
  - Evidence: diagnostics.ts:132 ties timeout to opening only, but draftJournal emits it for transaction deadlines at runtime (:657 via :1893/:1934/:1970), close's aborts (:2521->:1467), recover lock (:1686), close (:2514), and restore wait (resourceSync:1316). Unrecorded; separate from D1-3.
- **`DIAG1-DG-2`** · P3 · confirmed (Opus verifier) · `server/src/data/requestHistory.ts:108` · server
  - interceptions doc says a value that is not a whole, nonnegative number is stored as null, but size() truncates a fraction (2.5 is stored as 2)
  - Trigger: A begin/describe caller passes interceptions: 2.5. The doc says null is stored, but size() at :986/:1075 stores 2. The only producer (request.ts:601) passes integers.
  - Evidence: requestHistory.ts:107-110 doc says non-whole is null; int() :333-339 Math.trunc, size() :342-345 keeps >=0, so 2.5 stores 2 (writers :986, :1075). Only producer request.ts:601 passes an integer (interception.ts:114), so doc-only. Not recorded.
- **`DIAG1-DG-3`** · P3 · confirmed (Opus verifier) · `server/src/data/requestHistory.ts:220` · server
  - readShare doc says a tooLarge target's content is not read, but a lone request's row is read with its prompt and error before the byte check
  - Trigger: PUT /api/request-history/share for a lone request whose row bytes pass SHARE_MAX_BYTES: readShare reads the row with prompt and error at :1386 before answering tooLarge at :1390, though the doc says content is not read.
  - Evidence: Lone branch :1386 runs get (:647 selects error, prompt) before :1390 bytes>maxBytes; job branch :1376-1384 matches doc. Lone row can pass SHARE_MAX_BYTES 32 MiB (share.ts:16), so reachable; exchanges not read. Route doc counts prompt/error as content. Not recorded.
- **`DIAG1-DG-4`** · P3 · confirmed, narrower (Opus verifier) · `shared/diagnostics.ts:130` · client/shared
  - SYNC_PHASES attributes journalSkipped tooLarge and journalFailed write to the draft journal only; resourceSync.svelte.ts also emits them, including write for a failed restore capture (not covered by DIAG1-D2-1)
  - Trigger: A report shows sync journalSkipped tooLarge or journalFailed write from resourceSync.svelte.ts:1035/1297/1204/3926 (record journal, rejected save-journal queue, failed restore capture). The catalog sends the reader to draftJournal.ts.
  - Evidence: resourceSync :1035/:1297 tooLarge, :1204/:3926 write exist; not in D2-1/D1-3. Meanings hold for the first three (emitter list short). :3926 reports a capture throw as write. Proxy-shows-as-write-not-uncloneable sub-claim not established (layers are text or clone()d).

## DIAG2 (diagnostics)

3 kept: 3 P3.

- **`DIAG2-D1-1`** · P3 · confirmed (Opus verifier) · `src/ts/diagnostics/browserLog.ts:21` · client
  - Browser log header says typed arrays are written as their size without reading contents, but describeBinary writes a typed array's first 8 items
  - Trigger: Turn the browser log on and console.log a Float32Array embedding or Uint8Array TTS answer: the entry holds its type, length and first 8 values (browserLog.ts:564-571), contrary to the module header at :21-24 and its '(... logged whole)' parenthetical.
  - Evidence: browserLog.ts:21-22 says typed arrays are written as size without reading contents; describeBinary :568-571 slices the first BINARY_SAMPLE=8 items, pinned by browserLog.test.ts:322,324. Not recorded. The parenthetical reads as the reason, not a contradiction.
- **`DIAG2-DG-1`** · P3 · confirmed, narrower (Opus verifier) · `src/lib/Others/RequestLogs/requestLogView.ts:18` · client/server
  - Expanding a request-history row renders every field whole: the >256 KiB fallback still inserts the full escaped text, so a near-bound content row (\~66 MiB) is parsed, measured, escaped and laid out at once with no render cap
  - Trigger: Content capture on; a row with 32 tool-loop exchanges at the 2 MiB body cut plus a 2 MiB prompt; owner opens Request logs > Server and expands it. \~70 MiB parsed, re-serialized, escaped, then \~66M chars laid out in pre-wrap blocks: estimated multi-second freeze or tab kill on phones.
  - Evidence: requestLogView.ts:17-18 escapes whole field, LogField.svelte:80 {@html}, ServerRequestHistory.svelte:606-654 renders all; no render cap. Tab kill needs rare \~66 MiB tool-loop row; common rows (1-8 MiB) only pause. Same code and fix as DIAG2-EG-1 (confirmed Low): merge.
- **`DIAG2-DG-2`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/diagnostics/browserLog.ts:398` · client
  - Browser-log masking omits URL userinfo and most credential query names that shared/logRedaction.ts masks, so a configured endpoint's user:pass@ reaches the downloadable log
  - Trigger: Browser log on; SD WebUI/ComfyUI URL set to http://user:pass@127.0.0.1:...; plain fetch throws a TypeError whose message holds the URL (Chromium/Firefox); alertError records it via console.error and recordBrowserLog; maskSecrets has no userinfo rule; Download exports it.
  - Evidence: maskSecrets (browserLog.ts:398-416) has no userinfo rule; traced stableDiff.ts:214,241 -> globalApi.svelte.ts:1027,1036 -> alert.ts:186,206 -> browserLog.ts:200. Only userinfo has a site; missing query/header names have none. Needs log on, failing config, user sharing file.

## DRAFT (draft-recovery)

4 kept: 4 P3.

- **`DRAFT-D1-1`** · P3 · confirmed (Opus verifier) · `src/ts/storage/journalEligibility.ts:89` · client
  - isJournalEligible and hasUnicodeEscape comments describe a character apiKey check that c1e3fa023 removed
  - Trigger: Read the comments at journalEligibility.ts:31-32 and :89-91: they say characters are parsed when an apiKey or \\u escape appears, but the switch at :104-121 has no characters case, so every character text is eligible without parsing.
  - Evidence: journalEligibility.ts:89-91 and :31-32 still describe a character apiKey/escape check, but the switch at :104-121 has no characters case (default true). c1e3fa023 removed it and left the comments. Test :42-51 asserts characters with apiKey are accepted. Not recorded.
- **`DRAFT-D2-1`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/storage/draftJournal.ts:566` · client
  - updateComposerRequest and settleComposerSend interface comments omit the displaced recovery row that 0540277e63 made both methods update or delete ("Updates both rows")
  - Trigger: Read the DraftJournal interface: updateComposerRequest says it updates both rows and settleComposerSend lists hand-off, draft and legacy row, but the bodies (:2267-2269, :2275-2279) also update/delete draftKey(composerRecoveryId(...)) and its page-only copy.
  - Evidence: draftJournal.ts:566 says 'Updates both rows' but :2267-2269 update three durable rows (send, editable, recovery key); 0540277e63 added the third and left the comment. The settle comment (:577) is loose, not false: header :21 calls the displaced row the same moved hand-off.
- **`DRAFT-D3-1`** · P3 · confirmed (Opus verifier) · `src/ts/storage/draftJournal.ts:540` · client
  - removeDraft interface comment says it answers false while the journal is off; since 0540277e6 it deletes a page-only displaced send and answers true
  - Trigger: Journal off (no IndexedDB/Web Locks/sessionStorage); a displaced send kept in memoryDrafts; Discard in Recovered changes calls removeDraft(id): tracked() returns memoryDrafts.has(id)=true and deletes it, contrary to the comment. Sibling of DRAFT-D2-1.
  - Evidence: draftJournal.ts:540 says false while off, but :2019 passes memoryDrafts.has(id) as the tracked off fallback (:876-877) and :2033 deletes it. While off, :2232 fills memoryDrafts, so Discard of that id answers true. 0540277e6 replaced tracked(false) and left the comment. Not recorded.
- **`DRAFT-DG-1`** · P3 · confirmed (Opus verifier) · `src/ts/storage/journalRecovery.ts:950` · client
  - Apply drops a recovered meta op's memoPins: it writes nothing, reports nothing skipped, and removes the draft as applied
  - Trigger: Pin a memo (setChatMemoPinned queues {op:"meta",memoPins}); the page dies before the save, or the group conflicts or is refused, so it becomes a recovery draft. Apply: setChatMeta({},\[\]) and the merge loop ignore memoPins, and the draft is removed.
  - Evidence: journalRecovery.ts:930/950 reads only set/unset/merge/mergeUnset, never memoPins. A {op:meta,memoPins} op passes validRecoveryOp, drafts at boot (:363, no before), then Apply's setChatMeta no-ops (chatStore:5338), no skipped entry, draft removed (:1419), dialog says applied. Not recorded anywhere.

## GEN1 (server-generation)

2 kept: 2 P3.

- **`GEN1-D2-1`** · P3 · confirmed, narrower (Opus verifier) · `server/src/jobs/generationJobs.ts:310` · server
  - RunningJob.emitRecords documents a receipt for each named chat, but for the job chat with no open socket it neither reads the chat nor returns a receipt
  - Trigger: A runner calls job.emitRecords({ chats: \[jobChat\] }) while no owner or viewer socket is open (tab reloading, owner away): the branch at :2836-2838 continues, so the returned list lacks the job chat's receipt the doc at :306-313 promises. No caller uses the result today.
  - Evidence: Code as quoted (:2836-2838 skips the job chat when no socket is OPEN). The doc's 'Reads the named records and chats' is false there. Its receipt clause ('of each record read / of the copy delivered') still holds. No caller reads the return value. Skip is deliberate perf (b43fdc797), so fix the doc only.
- **`GEN1-D3-2`** · P3 · confirmed, narrower (Opus verifier) · `server/src/jobs/generationJobs.ts:2082` · server
  - Job.sentChat is documented "Null once the job ends", but an attach after the end that gets the whole chat sets it again
  - Trigger: Attach to an ended job in its 60 s grace naming another revision: attachChat's whole path delivers, and with no other open follower :2082 stores the whole baseline in sentChat.
  - Evidence: Field doc :587 "Null once the job ends" is wrong: ended-job attach with other revision takes :2147 patch=false -> :2154 whole -> :2082 sets sentChat when no other open follower. No reader after end. Wrong line is :587, not :2082; finalize comment :2466 is accurate.

## GEN2 (server-generation)

3 kept: 3 P3.

- **`GEN2-D1-2`** · P3 · confirmed (Opus verifier) · `server/src/prompt/commands.ts:251` · server
  - /cut with an empty or otherwise non-id argument sends remove { ids: \[""\] }, which prepareIdList refuses; writeChat latches the error and the whole job ends, where the client's filter was a no-op
  - Trigger: A trigger runs a bare '/cut' with an empty pipe (arg becomes ""). writeChat -> job.write -> applyChanges -> prepareIdList throws ResourceValidationError -> bindings.ts:627 latch -> the send or manual job ends with 'remove.ids must be a non-empty array of ids'.
  - Evidence: Bare /cut: arg=pipe="" (commands.ts:143-145) -> ids \[""\] (:251) -> prepareIdList throws (chatStore.ts:1010, isValidResourceId needs length>=1) -> writeChat latches (bindings.ts:627), v2Command has no catch; job ends. Client filters to present ids. Not recorded.
- **`GEN2-D1-4`** · P3 · confirmed (Opus verifier) · `server/src/prompt/commands.ts:309` · server
  - Server /test_lorebook console.logs the whole lore activation (card and chat prompt text) on every run, against S4; the diagnostics exception names only the client's command.ts
  - Trigger: Any trigger or composer '/test_lorebook' on a server job prints every active lore prompt to the server's stdout at log level.
  - Evidence: commands.ts:309 console.log(p) prints LoreActivation prompt text at default level on each server /test_lorebook (trigger or command job); S4 requires console.debug; diagnostics exception names only client command.ts; no console rebinding on server; not recorded.
- **`GEN2-DG-1`** · P3 · confirmed (Opus verifier) · `server/src/prompt/assemble.ts:433` · client/server
  - Ollama Cloud replies sent with a non-native request format are stored with generationInfo.model "Ollama Local \<local model fields>"
  - Trigger: Select aiModel ollama-cloud with ollamaRequestFormat OpenAI-compatible/Responses/Anthropic and send: assembly calls getGenerationModelString(db) without name, the branch tests name === "ollama-cloud", and those adapters return no model, so the stored label stays "Ollama Local ...".
  - Evidence: assemble.ts:433,436 test `name`, and :2735 calls without it. Non-native Ollama Cloud requests go to adapters that return no `model` (request.ts:1385-1407), so runner.ts:1931 keeps the 'Ollama Local' label in the badge and dialog. Inherited from upstream, not recorded; display only.

## GEN3 (server-generation)

2 kept: 2 P3.

- **`GEN3-D2-2`** · P3 · confirmed, narrower (Opus verifier) · `server/src/prompt/runner.ts:301` · server
  - runPromptJob's doc and the server-generation guide say a failed in-place reroll restores the previous candidate; with Inlay Error Response a request or assembly failure is kept as the new selected candidate
  - Trigger: inlayErrorResponse on, in-place reroll, provider request fails: throwError writes the risuerror block into the carrier and returns stop without setting failed; finalize sees non-empty text, so rollback is false and the error becomes the selected candidate.
  - Evidence: runner.ts:1157-1179 inlays error on carrier w/o failed; finalize :1315 keeps it selected. Wrong: runner.ts:300-301, guide 'Streamed and buffered replies'. 'Reroll in place' binary is fine. Behavior is plan-chosen (7a4e8d113 plan :517-519) and tested (promptRunner.replies.test.ts:1396-1414); fix doc only.
- **`GEN3-D3-3`** · P3 · confirmed, narrower (Opus verifier) · `server/src/prompt/triggers.ts:1776` · server
  - v2ModifyLorebookByIndex passes the entry's stored comment, key, content and order as replacement strings. \$\$, \$&, \$\` and \$' in the stored text are expanded, so the lore entry written back is altered.
  - Trigger: A card appends to a lore entry with content '{{slot}} more' while the entry holds 'Price: \$\$5'. The written entry becomes 'Price: \$5 more'. The same value-as-replacement pattern appears at :1780, :1784, :1788, :1086 and :2026/:2036.
  - Evidence: triggers.ts:1776/1780/1784 pass stored comment/key/content as string replacements; persisted via writeLore->patchCharacter. Editor defaults all fields to {{slot}} (TriggerV2List.svelte:1516-1530). :1788 has no effect (numeric toString, Number() gate). Unrecorded; upstream parity.

## GLOBALAPI (global-api)

6 kept: 6 P3.

- **`GLOBALAPI-D1-1`** · P3 · confirmed (Opus verifier) · `src/lib/Others/IrisModal.svelte:175` · client
  - trimDialogueMeta's regex starts with an empty alternative, so it never strips (…) narration or {{…}} from Iris replies or saved dialogue
  - Trigger: Ask Iris anything; a reply containing "(smiles)" or "{{x}}" is shown and saved unchanged, because /\|\\(.\*?\\)\|\\{\\{.\*?\\}\\}/g matches the empty string at every position and never tries the other alternatives.
  - Evidence: IrisModal.svelte:175 regex starts with an empty alternative (od -c shows no hidden byte), so the replace does nothing. Reached from pushDialogue :183 for user lines and Iris replies, then saved at :200. Display only. Not recorded in backlog, audits or sibling notes.
- **`GLOBALAPI-D1-2`** · P3 · confirmed (Opus verifier) · `src/ts/util.ts:96` · client
  - replacePlaceholders passes character and persona names as String.replace replacement patterns, so \$1, \$&, \$\`, \$' in a name expand instead of appearing literally
  - Trigger: Import a card named "Agent \$1" and use auto-suggest (Suggestion.svelte:327/341): the prompt gets "Agent {{char}}" instead of the name; a name ending in \$' inserts the rest of the prompt.
  - Evidence: util.ts:96-97 pass the char and persona names as replacement strings. Reached via Suggestion.svelte:327/:341, and the default prompt (presetTemplates.ts:460) has {{char}} and {{user}}. A name with \$&, \$1, \$\` or \$' garbles the auto-suggest prompt only. Not recorded.
- **`GLOBALAPI-D1-3`** · P3 · confirmed (Opus verifier) · `src/ts/globalApi.svelte.ts:709` · client
  - assetKey's comment says the key takes "fileName's extension, default png", but a dot-less fileName becomes the extension verbatim (callers rely on it) and the length > 0 test is always true
  - Trigger: assetKey(bytes, "", "jpg") gives assets/\<sha>.jpg, not the png default the comment implies; V2 card import passes bare extensions (characterCards.ts:1239-1241).
  - Evidence: globalApi.svelte.ts:709 comment implies png for a name with no extension, but :723 split('.').length>0 is always true, so a dot-less name becomes the whole extension. characterCards.ts:1239-1241 passes bare extensions. The 11-04 audit noted the behavior but never flagged the comment.
- **`GLOBALAPI-DG-1`** · P3 · confirmed (Opus verifier) · `docs/structure/global-api.md:75` · client/server/shared
  - The guide lists only the notification tag and historyDigest as textHash outputs to preserve, omitting stored translation sourceHash, stored memory chapter marks, and the tab/server edit and feed base-hash checks
  - Trigger: A maintainer changes textHash (hash, padding or default radix) while keeping the two listed outputs: every stored translation sourceHash and chapter mark goes stale, and text edits from a tab on the other build fail their expectBaseHash/baseHash checks.
  - Evidence: global-api.md:75-76 is the only guide statement on textHash and names two consumers. It omits stored translation sourceHash (shared/translation/hash.ts:12), stored chapter marks compared at memoryStore.ts:1152 and structuredMemory.svelte.ts:3417, and the tab/server base-hash checks (chatStore.ts:3401, :3415, :2631). Not recorded.
- **`GLOBALAPI-DG-2`** · P3 · confirmed (Opus verifier) · `src/lib/Others/IrisModal.svelte:283` · client/server
  - Iris resends its whole saved dialogue every turn and nothing trims it, so past the aux model's context every turn fails and drops the typed question until Reset
  - Trigger: Use Iris across sessions (or with a small-context local aux model) until saved irisDialogue plus prompt and tools exceed the context; each new question is pushed, input cleared, provider refuses, line popped, text lost; repeats every turn.
  - Evidence: IrisModal.svelte:283-288 sends every saved line. request.ts:754-756 forwards it unchanged, llm.ts parseArgs only checks shape, and outer.ts:159-193 and request.ts do not trim (maxContext is only a provider param). irisDialogue has no cap and only Reset clears it. The question loss is A5's remnant; the permanent failure past the context is new.
- **`GLOBALAPI-DG-3`** · P3 · confirmed (Opus verifier) · `src/lib/Others/AlertComp.svelte:809` · client/server
  - The request-info Prompt tab throws on a null promptText/promptToggles entry of an imported message's unvalidated promptInfo
  - Trigger: Import a risuChat v2 file whose message has generationInfo {model} and promptInfo {promptText:\[null\]}; with request info in chat on, click the model button, then Prompt: null.role throws in render and a window error alert is queued.
  - Evidence: AlertComp.svelte:809 {block.role} and :792 {toggle.key} have no guard. Message-level promptInfo is never validated: validateChatInput checks data, memos and OOC; normalizeMessage checks role, data, chatId, candidates and translation; promptInfo is checked only for candidates (rerollCandidates.ts:81). An imported v2 chat with promptText:\[null\] throws when the Prompt tab is clicked.

## HISTORY (chat-history)

8 kept: 8 P3.

- **`HISTORY-D1-2`** · P3 · confirmed (Opus verifier) · `server/src/data/chatHistoryStore.ts:46` · server/shared
  - Store header, shared ChatHistoryEnvelope comment and two chat-history guide sentences say captures hold pages, events and threads; they also hold facts
  - Trigger: Read chatHistoryStore.ts:46-47, shared/chatHistory.ts:66, chat-history.md:173 and :357: they name three memory kinds, while CAPTURED_MEMORY_KINDS, compose, openCapture and restore carry facts too.
  - Evidence: chatHistoryStore.ts:46 says three kinds; CAPTURED_MEMORY_KINDS (:113) has facts, compose's held (:1648) and capture preflight (chatHistoryCapture.ts:163-166) count facts; shared/chatHistory.ts:66 and guide :174, :357 stale. Also guide :105 and deferred-work.md:273. Not recorded.
- **`HISTORY-D1-3`** · P3 · confirmed (Opus verifier) · `server/src/data/chatHistoryPass.ts:410` · server
  - requestCleanup ignores a failed markOrphans/cleanup answer without the log the guide promises; its `if (ui)` guard is dead
  - Trigger: A before-loss capture schedules requestCleanup; markOrphans or cleanup answers failed (store methods never throw, e.g. SQLITE_FULL): the answer is dropped and nothing is logged, contrary to the guide's 'logs a failure once'.
  - Evidence: chatHistoryPass.ts:406-417 ignores markOrphans/cleanup answers; both run in guard (chatHistoryStore.ts:1037-1046) and never throw, so failures go unlogged despite guide :135-137. readUi always returns an object, so if (ui) at :409 is dead. Next timed run logs via fail.
- **`HISTORY-D2-1`** · P3 · confirmed (Opus verifier) · `docs/structure/chat-history.md:105` · server
  - Guide says the capture's dependency scan reads memory pages, events and threads; examineChat scans facts too (sibling of HISTORY-D1-2)
  - Trigger: chatHistoryStore.ts:1408 loops CAPTURED_MEMORY_KINDS, which includes facts (:113), so inlay markers in fact rows become dependencies and restore rewrites them (chatHistoryCapture.ts:460); the guide sentence names three kinds.
  - Evidence: Guide chat-history.md:104-106 names pages, events, threads; the scan at chatHistoryStore.ts:1408-1418 iterates CAPTURED_MEMORY_KINDS (:113), which includes facts. Same cause as HISTORY-D1-2. The r1 verifier already listed this line, so merge it into that fix.
- **`HISTORY-D2-2`** · P3 · confirmed (Opus verifier) · `docs/structure/chat-history.md:243` · server
  - Guide says every commit changing lineages rotates the replacement generation; orphan marks and key-only moves do not
  - Trigger: markOrphans (chatHistoryStore.ts:1731-1749) sets/clears orphanedAt and the equal-content examine path moves the key (:1480-1488) without rotateGeneration unless a page was re-stored or repaired.
  - Evidence: markOrphans (chatHistoryStore.ts:1720-1749, setOrphaned) never rotates. Examine's equal-content moveKey (:1480-1488) rotates only if changed. Guide :243-245 says every lineage-changing commit rotates. Code is sound (only import replaceRequired reads it), so reword the guide.
- **`HISTORY-D2-3`** · P3 · confirmed (Opus verifier) · `shared/chatHistory.ts:202` · server/shared
  - ChatHistoryErrorCode comment gives `failed` only as 500 and `running` only as a running pass; transfer routes also answer 503 failed and 409 running
  - Trigger: routes/chatHistory.ts:552-555 answers 503 `failed` when the 2-minute preparation deadline expires and :458-461 answers 409 `running` when the four transfer slots are taken; neither the shared comment nor the route header lists them.
  - Evidence: routes/chatHistory.ts:458-461 answers 409 running when all 4 transfer slots are busy. :552-555 answers 503 failed, with no reason, at the 2-min preparation deadline. shared/chatHistory.ts:193/:202 give running only as a pass and failed only as a 500. The client maps errors by code name, so it is comment-only.
- **`HISTORY-DG-1`** · P3 · confirmed (Opus verifier) · `server/src/data/chatHistoryCapture.ts:437` · server
  - The restore's inlay remap leaves page entries (label/text) and entry history snapshots (entryBefore) on the old id and skips their source repair; 16066a7b3 moved list sections into entries, and the guide says memory text is rewritten
  - Trigger: Capture a chat whose memory page entry or entryBefore holds {{inlay::X}}; X's live inlay record changes; restore the capture. X gets a fresh id and the section/title text is rewritten, but the entry text still names the live, different inlay.
  - Evidence: Pages schema at chatHistoryCapture.ts:437-447 omits entries and history.entryBefore, and :477-484 skips their sources. restore.ts:182-222 keeps both and findInlays scans them (chatHistoryStore.ts:1408-1418), which breaks the guide's claim about memory text. Rare remap path. Not recorded.
- **`HISTORY-DG-2`** · P3 · confirmed (Opus verifier) · `server/src/data/chatHistoryCapture.ts:412` · server
  - The remap rewrites chat.scriptstate but not the newest reply's scriptstateCheckpoint or the candidates' scriptstateAfter, which reroll and candidate switch compare against and copy back
  - Trigger: A variable holds {{inlay::X}} in the chat map and the reply's checkpoint; X collides on restore. The chat map gets the new id and the snapshots keep X, so a reroll or switch no longer rolls the variable back, and a later reroll can copy X back.
  - Evidence: Only data/translation are rewritten (:411-421). Checkpoints survive capture (normalizeCandidateFields) and the create op. runner.ts:1395-1430 and rerollCandidates.ts:172-195 compare and copy the old-id values, so a second reroll can merge the old marker back into scriptstate. Rare.
- **`HISTORY-DG-3`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/checkpoints/chatHistory.svelte.ts:405` · client/server
  - A history delete runs under the client's 30 s deadline while the server deletes the scope in one synchronous transaction; one that outlasts it is reported as a failed request though it commits
  - Trigger: Large history (hourly or 10-min captures of a 20k-message chat, \~1M-5M refs): Storage > Chat history > Delete all. The client times out at 30 s, alerts 'request failed... try again'; the server commits, and the refresh shows the scope gone.
  - Evidence: Delete runs under the 30 s deadline (:108,:405) while the route deletes synchronously (chatHistoryStore.ts:1863-1907). The header exempts the pass for this reason. Over 30 s is unmeasured and needs a huge history; the only effect is a misleading notice.

## HOST (self-host-server)

4 kept: 4 P3.

- **`HOST-D1-3`** · P3 · confirmed (Opus verifier) · `docs/structure/self-host-server.md:427` · server
  - Guide Gotcha says a data health scan blocks the event loop, but scans run in a worker thread since d6262e90f
  - Trigger: Read the self-host-server Gotchas: it claims the scan blocks the event loop for its whole run, while runScan (dataHealth.ts:32-67) runs it in dataHealthWorker.ts, as the guide's own Data health flow says.
  - Evidence: Gotcha at self-host-server.md:427 is quoted exactly. The production store is file-backed (app.ts:401), so scan goes to runScan, which starts a Worker (dataHealth.ts:36,187). The worker runs integrity_check on its own read-only connection (dataHealthWorker.ts:20-36). 2c9a5dbb4 updated Flows but missed this. Not recorded anywhere.
- **`HOST-D2-2`** · P3 · confirmed (Opus verifier) · `server/src/routes/storage.ts:60` · server
  - Storage module header and the /api/assets/missing route comment say only the success answer is no-store; the app middleware marks every answer of that route no-store since 9499e2a5f
  - Trigger: Read storage.ts:60 and :1117-1118 against app.ts:999 and :1038-1060 (privateNoStore includes ASSET_MISSING_PATH and sets no-store on every answer, refusals included).
  - Evidence: storage.ts:60 says no-store on success only, and :1117-1118 implies the same. app.ts:999 and :1042-1059 set no-store on every answer of the route, and app.test.ts:1243-1249 asserts no-store on its unauthenticated 400. The comments predate 9499e2a5f. Not recorded in the backlog or audit reports.
- **`HOST-D3-1`** · P3 · confirmed (Opus verifier) · `docs/structure/self-host-server.md:32` · server
  - Guide explains the logLevel.ts header's "failed logins" line, but since 61de0c3d2 the header says "failed JWT checks on authenticated requests"; the quoted line no longer exists
  - Trigger: Read self-host-server Entrypoints: it says logLevel.ts's header has a "failed logins" line (checkAuth's debug line). 61de0c3d2 (2026-12-09) rewrote that header line (logLevel.ts:9-11) and left the guide; rg finds no such phrase in server/src.
  - Evidence: self-host-server.md:31-32 cites the logLevel.ts header's "failed logins" line; 61de0c3d2 changed logLevel.ts:9-11 to "failed JWT checks on authenticated requests" and left the guide as it was. The checkAuth console.debug fact (auth.ts:206-215) still holds. Not in backlog or reports. Stale doc only.
- **`HOST-DG-1`** · P3 · confirmed (Opus verifier) · `server/src/listenConfig.ts:21` · server
  - Listen-config header calls the bypass and asset-clock offset one loopback rule, but the offset reads raw RISU_HOST (app.ts:344) while the bypass accepts --local-only's 127.0.0.1
  - Trigger: pnpm run server:local-only with RISU_AGENT_DEV_ASSET_CLOCK_OFFSET_MS=86400000 and RISU_HOST unset: start throws 'needs RISU_HOST set to a numeric loopback address' though the listener is 127.0.0.1 and the bypass is accepted under the same env; lines 17-18 also misstate the bypass rule.
  - Evidence: listenConfig.ts:51 checks resolved hostname (127.0.0.1 under --local-only, :48; test :87 allows bypass without RISU_HOST) but app.ts:344 passes raw process.env.RISU_HOST to :118, so local-only + nonzero offset throws. Header :17-18, :21-22 (and :108) misstate this. Not recorded.

## LIVE (chat-checkpoints, chat-metadata, live-update-feed, live-updates)

3 kept: 3 P3.

- **`LIVE-D1-2`** · P3 · confirmed (Opus verifier) · `src/lib/Others/ChatCheckpointsDialog.svelte:302` · client/server
  - A checkpoint createdAt past the Date range (accepted by the restore walker and the client validator) makes the checkpoint dialog's render throw RangeError in toISOString()
  - Trigger: Restore a backup whose checkpoint row has createdAt 9007199254740991 (accepted by walkCheckpointSnapshot and summary()), then open that chat's Checkpoints dialog: new Date(createdAt).toISOString() throws during render.
  - Evidence: Dialog :302 calls toISOString on createdAt. Restore walker checkpointStore.ts:848 and client summary() both accept any safe integer above 8.64e15, and the list read passes it unchanged (:267). No svelte:boundary exists in src. Only a restored backup can carry it. Not recorded.
- **`LIVE-D1-3`** · P3 · confirmed (Opus verifier) · `docs/structure/chat-metadata.md:71` · client
  - chat-metadata says SideChatList supplies the owner's opening messages for the settings-only copy; the code supplies none
  - Trigger: Read chat-metadata 'Chat fields': the settings-only copy is said to get the owner's opening messages, but SideChatList passes chatSettingsCopy's empty message array straight to createChat (the group openingMessages path is gone).
  - Evidence: SideChatList.svelte:230-234 hands chatSettingsCopy (message: \[\], chatSettingsCopy.ts:90) to createChat, which adds no rows. The greeting comes from the copied fmIndex. The sentence dates from the removed group openingMessages helper (4a44b704a), and rg finds no openingMessages. Not recorded.
- **`LIVE-D2-2`** · P3 · confirmed (Opus verifier) · `shared/rerollCandidates.ts:346` · server/shared
  - isLatestReply's doc comment states the inverse of what it returns (true when no later non-comment message exists)
  - Trigger: Read the comment at shared/rerollCandidates.ts:346 against the body at :348-352 and its caller runner.ts:1347 (!isLatestReply strips checkpoints).
  - Evidence: rerollCandidates.ts:346 says 'Whether a later non-comment message has committed...' but :347-353 return true only when the id is the last non-comment message (test :131-145 pins this; runner.ts:1347 uses !isLatestReply to strip). Comment-only, not recorded anywhere.

## LLM1 (llm-requests)

4 kept: 4 P3.

- **`LLM1-D1-5`** · P3 · confirmed (Opus verifier) · `docs/structure/llm-requests.md:369` · server
  - The guide says an OpenAI Responses stream error event becomes the answer text; since d82b4c6ee it fails the stream
  - Trigger: Read the Limitations bullet: it says a Responses error event becomes the answer; responses.ts:752-756 throws ProviderResponseError and the stream fails (code changed in d82b4c6ee, guide not updated).
  - Evidence: llm-requests.md:368-369 says a Responses error event becomes answer text; responses.ts:752-756 throws ProviderResponseError, :800 rethrows, so the stream fails (test llmResponsesApi.test.ts:830-842). Stale since d82b4c6ee. diagnostics.md:272 repeats the same stale claim.
- **`LLM1-DG-4`** · P3 · confirmed, narrower (Opus verifier) · `server/src/llm/jsonSchema.ts:82` · server
  - The interface schema parser keeps the ? of an optional property in the property name and marks it required
  - Trigger: A preset schema 'interface A { nickname?: string }' (one property per line) yields a required property named 'nickname?'; the model answers with that key and Extract JSON 'nickname' returns empty.
  - Evidence: jsonSchema.ts:76,82,132: `nickname?: string` gives a required key `nickname?`. Narrower: help (en.ts:448-449) lists the supported subset, which has no `?`. What remains: the parser accepts this out-of-subset input silently, though it refuses others at :79/:111.
- **`LLM1-DG-5`** · P3 · confirmed (Opus verifier) · `server/src/llm/jsonSchema.ts:115` · server
  - The interface schema parser restores an escaped \\' as \\' inside a JSON string, so its own JSON.parse throws
  - Trigger: A preset schema line mood: 'don\\'t know' \| 'fine' makes JSON.parse throw 'Bad escaped character' at jsonSchema.ts:115, failing every request on that preset with a bare parse error.
  - Evidence: jsonSchema.ts:57 stores `\'` as a placeholder; :115 restores it as backslash+quote inside "...", and JSON.parse rejects that escape. CBS at :24 keeps plain backslashes (evaluator.ts:687 only in #normalize). Schema requests throw a bare JSON error. Not recorded.
- **`LLM1-DG-6`** · P3 · confirmed (Opus verifier) · `server/src/llm/jsonSchema.ts:2` · server
  - jsonSchema.ts header and context.ts:68-71 say parseCbs is evaluated in the client's tab; a job's request evaluates CBS on the server
  - Trigger: Reading jsonSchema.ts:2 or context.ts:69, a maintainer assumes CBS in a job's request runs in the tab; it runs in the server evaluator (requests.ts:849 -> bindings.ts:1252).
  - Evidence: requests.ts:849 job parseCbs wraps spec.parseCbs, which is the server evaluator (bindings.ts:1252, memoryTaskHost.ts:207, translation/runner.ts:299). Only a tab request asks the tab (requests.ts:1538-1550). Also stale: request.ts:169. Not recorded.

## LLM2 (llm-requests)

5 kept: 5 P3.

- **`LLM2-D1-5`** · P3 · confirmed (Opus verifier) · `server/src/llm/request.ts:169` · server
  - parseStopStrings comment says stop strings are parsed in the client's tab; a job's request parses them with the server's evaluator
  - Trigger: Read request.ts:169 against requests.ts:849 and lua/bindings.ts:1251: for runInJob, ctx.parseCbs is the job's own server-side risuChatParser, not a tab callback.
  - Evidence: request.ts:169 says tab parses; a job's ctx.parseCbs is spec.parseCbs (requests.ts:849) = server evaluator (bindings.ts:1252), reached via Ooba/OobaLegacy (request.ts:969,1146). Same stale wording in context.ts:69-72 and jsonSchema.ts:2. Not recorded.
- **`LLM2-D1-6`** · P3 · confirmed (Opus verifier) · `server/src/llm/requests.ts:249` · server
  - An empty strong-ban phrase throws a TypeError in createStrongBan, failing every OpenAI-format send for that character
  - Trigger: A card or preset bias entry with empty text and -101 (or CBS that evaluates to ''), on an OpenAI-format model: openAI/requests.ts:285 calls strongBan(''), and data\[0\].toLocaleUpperCase() throws, failing every send.
  - Evidence: requests.ts:249 data\[0\] undefined for ""; openAI/requests.ts:284 calls strongBan for any -101 entry, no empty check or try; assemble.ts:2245 no filter; preset editor allows \["",-101\]. Send fails loudly until edited. Not recorded.
- **`LLM2-D2-3`** · P3 · confirmed (Opus verifier) · `server/src/llm/requests.ts:1619` · server
  - The OOC answer's server outer loop lets a thrown adapter error end the answer with no retry, unlike the tab loop (sibling of LLM2-D1-2)
  - Trigger: OOC question on Claude with streaming on (or Gemini/Ollama/Horde); the provider connection fails before headers: the throw escapes requestChatDataOuter, the answer ends with an error event and requestRetrys is never used
  - Evidence: requests.ts:1619 runs the attempt with no try. outer.ts:193 lets the throw out (fetchStream rethrows at transport.ts:579; Claude stream, Gemini, Ollama, Horde). requests.ts:1715 sends an error event. The client turns it into a fail (transport.ts:731) and the OOC session does not retry it, while the tab loop retries up to requestRetrys (default 2).
- **`LLM2-DG-1`** · P3 · confirmed (Opus verifier) · `server/src/llm/requests.ts:647` · server/shared
  - With Google Cloud tokenization on, tokenizeNum returns Google's count as all-zero ids: every plain bias phrase biases token 0 and every -101 strong ban bans nothing
  - Trigger: Experimental Google Cloud Tokenization on, valid Google key; main slot = custom definition, format OpenAICompatible, tokenizer GoogleCloud; preset bias \[\["word",50\]\] or \[\["word",-101\]\]. Send: body gets logit_bias {"0":50}, or no bans.
  - Evidence: requests.ts:647 -> tokens.ts:327-331 -> :172 Uint32Array(count) zeros; used as ids at openAI/requests.ts:288-291, requests.ts:256-284 (empty ban, cached), request.ts:862-877. Reach: xcustom def with GoogleCloud tokenizer (models.ts:871), switch on, valid key. Not recorded.
- **`LLM2-DG-2`** · P3 · confirmed (Opus verifier) · `server/src/llm/request.ts:275` · server
  - Ollama Cloud's native stream re-framer doubles each NDJSON newline, so the Ollama SDK prints 'invalid json:' on the server console once per streamed chunk
  - Trigger: Model ollama-cloud with the default request format (Ollama) and Response Streaming on; send a message. Each streamed object becomes '{..}\\n\\n'; the SDK's parseJSON hits an empty line and console.warns per chunk.
  - Evidence: request.ts:249/272-276 copies the NDJSON \\n and adds another after each top-level }; ollama 0.6.4 parseJSON (browser.mjs:168-197) parses empty parts in its loop -> console.warn per object; warn prints at default info (logLevel.ts). Text still parsed; not recorded.

## LLM3 (llm-requests)

8 kept: 8 P3.

- **`LLM3-D1-2`** · P3 · confirmed (Opus verifier) · `src/ts/process/request/request.ts:613` · client
  - Tab reformater inserts system text as a String.replace replacement, so \$\$, \$&, \$\` and \$' in converted system messages are rewritten (tab twin of LLM2-D1-4)
  - Trigger: Tab Plugin/WebLLM request whose model lacks hasFullSystemPrompt (v3 provider with own flags, unlisted hf::: id), default 'system: {{slot}}', a system message containing '\$\$x\$\$' -> sent as 'system: \$x\$'.
  - Evidence: request.ts:612-614 expands \$\$/\$&/\$\`/\$' at :787 for tab Plugin/WebLLM models lacking hasFullSystemPrompt (plugin flags v3:3571, hf::: outside catalogue models.ts:826, custom flags :811). LLM2-D1-4 already names this line and says fix both copies: merge into it.
- **`LLM3-D1-3`** · P3 · confirmed (Opus verifier) · `src/ts/process/request/request.ts:900` · client
  - A throwing tab plugin provider is reported as 'Plugin Error from \<name>: {}' because JSON.stringify drops the Error message (server copy at server/src/llm/request.ts:768 uses error.message)
  - Trigger: Tab request (translation, HypaV3 modal, runLLMModel) on a plugin provider whose function throws new Error('quota') -> failure text 'Plugin Error from X: {}'.
  - Evidence: request.ts:900 JSON.stringify(error); a guest throw reaches the host as new Error(msg) (factory.ts:465,1103), so the user sees 'Plugin Error from X: {}'. The server copy at server/src/llm/request.ts:768 uses error.message; the tab test checks only the prefix (requestPresetScope.test.ts:304).
- **`LLM3-D2-2`** · P3 · confirmed (Opus verifier) · `src/ts/process/request/request.ts:870` · client
  - A tab plugin provider's failure stream (typed ReadableStream\<string>) is read with new Response(stream).text(), which rejects string chunks, so the provider's failure text becomes 'Plugin Error from \<name>: {}' (sibling of LLM3-D1-3; jobChannel reads string chunks)
  - Trigger: A plugin provider returns { success: false, content: ReadableStream of strings } for a tab request (translation, HypaV3 modal, Suggestions): Response.text() throws a TypeError, caught at :896, and the user sees the generic plugin error instead of the provider's text.
  - Evidence: request.ts:870 reads the failure stream with new Response().text(). The host rebuilds the guest stream with its chunks unchanged (factory.ts:985-994), so they are strings per risuai.d.ts:1282. Response.text() rejects them with a TypeError, and :900 turns that into '{}'. jobChannel.ts:1296 reads strings. Not recorded.
- **`LLM3-D2-3`** · P3 · confirmed (Opus verifier) · `src/ts/process/request/transport.ts:509` · client
  - ReadOptions.chatRef's comment says a chatless request's tool call is stored in 'this browser's own store'; encodeToolCall drops it and decodeToolCall reads no browser store
  - Trigger: Read the comment against src/ts/process/mcp/mcp.ts:490-525: with chatRef null, encodeToolCall warns 'A tool call without a chat is not remembered' and decodeToolCall returns undefined.
  - Evidence: transport.ts:509 says a chatless call goes to 'this browser's own store'. But chatRef null (:154) goes to encodeToolCall, which stores nothing (mcp.ts:490-497), and decodeToolCall reads only chat.toolCalls (mcp.ts:507-525). The store was removed in 12ed3baec. Stale comment, not recorded.
- **`LLM3-DG-2`** · P3 · confirmed (Opus verifier) · `shared/llm/validate.ts:37` · client/server/shared
  - isToolContentEntry accepts only text/image/audio/resource, so an MCP resource_link (or any newer content type) ends a tab request fatally and replaces a job's whole tool answer with a failure, though every adapter tolerates unknown entries
  - Trigger: A remote MCP server on a current SDK answers a tool call with a resource_link entry (neither client filters content by negotiated version) during a tab auxiliary request: requests.ts:1557 fatal; retries rerun the tool.
  - Evidence: validate.ts:31-42 is a closed set; tab answers are unfiltered (mcp.ts:345-387, transport.ts:601). requests.ts:1557 aborts fatally, which arrives as a fail without noRetry (transport.ts:729), so request.ts:523 retries and reruns the tool. jobTools.ts:423 replaces the whole answer. Not recorded anywhere.
- **`LLM3-DG-3`** · P3 · confirmed (Opus verifier) · `src/ts/process/request/transport.ts:743` · client/server
  - The tab SSE reader has no idle deadline although the server sends a keepalive at least every 30 s and the job/feed sockets treat 45 s of silence as dead; a half-open response leaves the request pending until TCP gives up
  - Trigger: Mobile freeze or network loss during a tab auxiliary request leaves the response half-open; reader.read() never resolves; hypav3.ts:103 and IrisModal.svelte:286 pass no abort signal, so their UI waits minutes.
  - Evidence: pump (transport.ts:740-797) has no timer, and comment frames are skipped silently. The server sends ': idle' every 15-30 s (requests.ts:1345). watchSocket covers only the feed and job sockets. Related but not covering: upstream-ledger.md:152 excluded upstream's Tauri provider-fetch idle timeout before the keepalive existed.
- **`LLM3-DG-4`** · P3 · confirmed (Opus verifier) · `shared/llm/providers/google.ts:103` · client/server/shared
  - gemini-3.6-flash and gemini-3.5-flash lack geminiThinkingNoMinimal while the same file's alias comment (and commit e4ea7c5a3) records that 3.6 has no minimal level; the lowest effort sends thinkingLevel minimal
  - Trigger: Select Gemini Flash 3.6 (or 3.5, routed to 3.6) and set reasoning effort to its lowest value; the request sends thinkingLevel "minimal" while the gemini-flash-latest alias for the same target sends "low".
  - Evidence: google.ts:96-124 has no geminiThinkingNoMinimal, while the alias comment at :5-6 and e4ea7c5a3 say 3.6 has no minimal level. The UI offers Minimal, shared.ts:317 maps it to 'minimal', and google.ts:494-501 remaps it only under the flag. Whether the provider refuses it is unverified. Not recorded.
- **`LLM3-DG-5`** · P3 · confirmed (Opus verifier) · `src/lib/Setting/Pages/ModelProfilesSettings.svelte:69` · client
  - The connection delete confirmation lists preset slots, translator steps, memory chats and memory presets but not input hooks that name the connection; after the delete every run of such a hook is refused
  - Trigger: Give an input hook a profile model, then delete that connection in Connections: the confirm does not mention the hook; each later hook run fails with missingNamedRequest.
  - Evidence: remove() (ModelProfilesSettings.svelte:53-73) and en.ts deleteConfirm leave out input hooks. A hook's model can carry a profileId (inputHooks.ts:83), and after the delete request.ts:720-737 refuses it with missingNamedRequest. The llm-requests Coupling section lists only the other four referrers. Not recorded.

## LOREOOC (lorebook-editor, ooc-session)

1 kept: 1 P3.

- **`LOREOOC-D1-2`** · P3 · confirmed (Opus verifier) · `docs/structure/ooc-session.md:124` · server
  - OOC guide says the answer route holds the chat only while it assembles; the code holds it until the stream ends
  - Trigger: State (:124) and Gotchas (:196) describe an `assembling` set released after assembly. Since 21c009bb9, ooc.ts holds `answering` until omitFetchLogs finishes, so another tab's direct retry gets 409 chatBusy while the answer streams.
  - Evidence: ooc.ts:257 hands release to omitFetchLogs and :283 skips it when streaming, so answering (:99) holds the chat to stream end; 2nd direct POST gets 409 chatBusy (:145), test oocRoute.test.ts:377 asserts it. Guide :124/:196 stale since 21c009bb9; step 5 (:96) already says the opposite. Not recorded.

## MCP (mcp)

12 kept: 12 P3.

- **`MCP-D1-6`** · P3 · confirmed (Opus verifier) · `src/ts/process/mcp/filesystemclient.ts:397` · client
  - readFileAsText compares UTF-16 length with byte size, so a complete multibyte text file is reported as truncated
  - Trigger: fs_read_file on a 30 KB UTF-8 Korean text file: content.length (10K UTF-16 units) \< file.size (30K bytes), so the whole file is prefixed with 'Content truncated (showing 10000 of 30000 remaining bytes)'.
  - Evidence: filesystemclient.ts:397 compares content.length (UTF-16) with file.size (bytes); readFile always passes offset 0, limit 100000 (:314,:328), so any whole non-ASCII text file is labelled truncated. Content is complete, only the annotation is wrong. Not recorded.
- **`MCP-D1-7`** · P3 · confirmed (Opus verifier) · `shared/mcp/risuaccess/characters.ts:509` · client/server/shared
  - risu-get-character-info throws 'fields is not iterable' when the schema-optional fields is omitted
  - Trigger: Model calls risu-get-character-info {id:''} without the schema-optional fields: the handler iterates undefined and answers 'Error: fields is not iterable'.
  - Evidence: characters.ts:509 iterates args.fields (:431) with no default; schema requires only id (:122); no upstream arg validator fills defaults. The TypeError is caught by createRisuAccess.call (index.ts:25-29) and answered as Error text. Module twin defaults (modules.ts:470-471).
- **`MCP-D1-8`** · P3 · confirmed (Opus verifier) · `shared/mcp/risuaccess/chats.ts:27` · client/server/shared
  - The risu-get-chat-history description tells the model the maximum count is 20; the code clamps at 100
  - Trigger: The model reads 'maximum and default is 20' in risu-get-chat-history's description; the handler clamps count at 100 (chats.ts:68), so the stated bound is wrong.
  - Evidence: chats.ts:27 tells the model 'maximum and default is 20' while :68 clamps at 100. Model-facing description states a bound the code does not have. Not recorded.
- **`MCP-D1-9`** · P3 · confirmed (Opus verifier) · `src/ts/process/mcp/mcp.ts:375` · client
  - callMCPTool drops the caller's signal for chat clients: a stopped request's nested runLLM (and an open RisuAccess consent) keeps going
  - Trigger: A tab request (e.g. translation) offering internal:aiaccess is stopped while the model's runLLM runs: callMCPTool passes no signal to callToolForChat, so the nested requestChatData runs to completion.
  - Evidence: mcp.ts:375 drops signal (passed at :367,:377); toolChatRef is never undefined in a tab request (transport.ts:157), and aiaccess.ts:46 calls requestChatData without abortSignal, so a stopped request's nested runLLM runs on; server twin passes ctx (internal.ts:416). Discard is transport.ts:561, not 596-600.
- **`MCP-D2-4`** · P3 · confirmed (Opus verifier) · `server/src/mcp/client.ts:560` · client/server
  - Legacy SSE endpoint event is joined as origin + endpoint (also mcplib.ts:728): an absolute endpoint URI, which the spec allows, or a slash-less relative path gives an unusable POST target
  - Trigger: Legacy SSE server whose endpoint event carries http://h:8080/message?sessionId=1; client posts to http://h:8080http://h:8080/message... (invalid URL), initialize fails, handshake fails on both sides.
  - Evidence: client.ts:560 and mcplib.ts:728 prepend the origin to the endpoint event's raw data (client.ts:330, mcplib.ts:307). The POST uses sseEndpoint (client.ts:385, mcplib.ts:397) with nothing normalizing it, so an absolute or slash-less endpoint gives a broken target. Not recorded.
- **`MCP-D2-5`** · P3 · confirmed (Opus verifier) · `src/ts/process/mcp/mcplib.ts:1089` · client
  - The tab's remote MCP client keeps its first non-empty tool list for its life: reset() does not clear it and notifications/tools/list_changed is ignored (tab twin of CHAL-LLM-12)
  - Trigger: Remote MCP server changes its tools while the tab keeps the client (same chat); tab requests keep offering the old list; removed tools answer errors, new tools never offered until reload.
  - Evidence: mcplib.ts:1089 returns cached.tools, and reset() (mcplib.ts:1190-1206) never clears it. handleSseEvent ignores tools/list_changed. The server twin is fixed (CHAL-LLM-12). The list stays stale until the registry drops the client or the page reloads. Round 1 E handed this staleness to lens D.
- **`MCP-D2-6`** · P3 · confirmed (Opus verifier) · `src/ts/process/mcp/filesystemclient.ts:317` · client
  - The PDF check is case-sensitive: Report.PDF is read as up to 100 KB of binary text
  - Trigger: internal:fs, model calls fs_read_file {path:"Report.PDF"}; endsWith(".pdf") false, detectFileEncoding gives text, readFileAsText sends 100 KB of binary decoded as UTF-8 to the model.
  - Evidence: filesystemclient.ts:317 checks endsWith('.pdf') case-sensitively. For Report.PDF, detectFileEncoding returns text (not image/), so readFileAsText returns up to 100,000 bytes of binary decoded as UTF-8. Not recorded.
- **`MCP-D2-7`** · P3 · confirmed (Opus verifier) · `src/ts/process/mcp/risuaccess/client.ts:51` · client
  - RisuAccess instructions teach the toggle keyword groupStart; parseToggleSyntax accepts only group, so a group the model writes is dropped
  - Trigger: Model follows the instructions' example and sets customModuleToggle with '=Collapsible Group=groupStart' via risu-set-module-info; parser drops the keyless non-group line, leaving a stray groupEnd.
  - Evidence: risuaccess/client.ts:51 teaches '=Collapsible Group=groupStart'. parseToggleSyntax (shared/prompt/toggles.ts:44-63) knows only 'group', and the keyless line fails key&&value, so it is dropped by every consumer (Toggles.svelte:48, assemble.ts). groupStart appears nowhere else.
- **`MCP-D2-8`** · P3 · confirmed (Opus verifier) · `src/ts/process/mcp/mcp.ts:158` · client
  - After a failed first handshake of internal:fs or internal:googlesearch, the tab registry keeps the client registered and never retries the handshake; tools stay offered without a directory or key
  - Trigger: First tab request with internal:fs: picker refused/cancelled, readyTabClient throws after MCPs\[mcp\] was set (mcp.ts:166); later syncs skip the block, tools are offered and every call answers 'No directory available'.
  - Evidence: mcp.ts:157-161 registers the client before readyTabClient. If the picker or key prompt is cancelled, the entry stays, and later syncs skip the handshake (if !MCPs\[mcp\]) while the tools are still offered, e.g. on Playground Refresh. A chat without the module, a reload, or a job's readyTabClient clears it.
- **`MCP-DG-2`** · P3 · confirmed, narrower (Opus verifier) · `shared/mcp/risuaccess/characters.ts:670` · client/server/shared
  - RisuAccess lorebook/regex/asset set and delete tools act on the first of duplicate display names; later same-name entries cannot be addressed
  - Trigger: A character lorebook has two entries commented 'Alice'; with internal:risuai the model calls risu-set-character-lorebook or risu-delete-character-lorebook with name 'Alice' meaning the second; after consent the first entry is changed or deleted.
  - Evidence: First-match findIndex at characters.ts:670/726/802/848/910 and modules.ts:625/682/747/793 is real and unrecorded (upstream-inherited). 'Cannot be addressed' overstates: renaming the first via newName (:700) reaches the next. Remains: direct set/delete hits the first; consent text can't tell which.
- **`MCP-DG-5`** · P3 · confirmed (Opus verifier) · `src/ts/process/mcp/mcplib.ts:1038` · client
  - When a client registration answers no client_secret, the tab sends the literal client_secret=undefined in the token and refresh requests (the server port sends an empty value)
  - Trigger: A remote MCP OAuth server whose dynamic registration answers no client_secret; the tab's token exchange and later refresh send client_secret=undefined (URLSearchParams of undefined) while the server port sends an empty value.
  - Evidence: mcplib.ts:1038 and :920 pass undefined into URLSearchParams, which sends 'undefined'; addAuthRefresh drops the key so refresh repeats it. Server port sends "" (client.ts:744,:815). Rare: registration asks client_secret_basic; refusal is server-dependent. Unrecorded.
- **`MCP-DG-7`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/process/mcp/mcplib.ts:1011` · client/server
  - MCP OAuth logins send the authorization code through RisuAI's account.sionyw.com helper without the RisuAI terms gate the fork requires before using RisuAI services
  - Trigger: Import an OAuth-protected remote MCP server and log in (tab import or a server job): the code goes to account.sionyw.com/oauthhelper/api, RisuAI's service, without the terms acceptance ensureRealmTerms requires before Realm use (ledger P2.4c says landed).
  - Evidence: Helper calls at mcplib.ts:1011 and server client.ts:835 are ungated, but the fork's gate is Realm-scoped by a9fa6f8c5 and owner decision (notice, not boundary). Remains: ledger P2.4c marked landed though its survey item (pocketrisu-survey.md:928) names the MCP OAuth helper.

## MEDIA (embeddings, media-aux)

23 kept: 23 P3.

- **`MEDIA-D1-4`** · P3 · confirmed (Opus verifier) · `src/ts/process/transformers.ts:177` · client
  - runVITS records the new model before loading it; after a failed load the previous model's voice speaks for it
  - Trigger: Speak as character A (VITS model X), then as B whose imported VITS model fails to load (e.g. .onnx member skipped as over 100 MiB): lastSynth already names B's model, so B's later lines play with A's synthesizer and no error.
  - Evidence: transformers.ts:165,177 set lastSynth before await pipeline; on reject synthesizer keeps the prior model and :169 skips reload next time, so tts.ts:476 speaks B's text with A's model. No other writer. Needs a prior successful load. Not recorded.
- **`MEDIA-D1-5`** · P3 · confirmed (Opus verifier) · `src/ts/process/stableDiff.ts:626` · client/server
  - DALL-E emotion failure alert calls Buffer.from on a JSON object and throws TypeError; the provider or refusal message is never shown
  - Trigger: sdProvider 'dalle' with no OpenAI key (server refusal {error}) or any DALL-E JSON error, character viewScreen 'imggen': on send, Buffer.from(object) throws in the buffer polyfill, the imggen callback fails as 'hook' and the server only logs it.
  - Evidence: auxFetchJson parses JSON error bodies into data (auxFetch.ts:233); buffer@6.0.3 from()/fromObject throws TypeError for a plain object; imggen (jobChannel.ts:1228) turns it into a hook failure the server only logs (runner.ts:2166). Alert never runs.
- **`MEDIA-D1-6`** · P3 · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundSubtitle.svelte:472` · client
  - Local Whisper writes cue timings as raw seconds (and possibly null), not WebVTT/SRT timings
  - Trigger: Subtitles, 'Whisper Local': chunks are written as '0 --> 5.24' (null end possible) under a WEBVTT header; the preview track drops the cues and the VTT/SRT downloads carry invalid timings.
  - Evidence: PlaygroundSubtitle.svelte:472 writes numeric seconds (tokenization_whisper.js rounded_time, end may be null) under WEBVTT; translation keeps them, so the track (:628) and downloads (:645,:651) get invalid cue timings. Not recorded.
- **`MEDIA-D1-7`** · P3 · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundSubtitle.svelte:361` · client/server
  - OpenAI Whisper error body is used as the transcript and sent to the chat model
  - Trigger: Subtitles, 'Whisper' with no OpenAI key (server 400) or a file over the API limit: auxFetch returns the error Response, d.text() is taken as the transcript without an ok check, and it is sent to the model as WEBVTT to translate.
  - Evidence: auxFetch returns the Response for any status except epoch 412 (auxFetch.ts:156-178); :361 reads d.text() with no ok check, so a 400 no-key refusal or OpenAI 4xx body becomes the {{slot::data}} of the translation request. No alert. Not recorded.
- **`MEDIA-D1-8`** · P3 · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundSubtitle.svelte:310` · client
  - A mono-audio video throws at getChannelData(1) in both Whisper modes
  - Trigger: Subtitles, 'Whisper' or 'Whisper Local' with a mono-audio video: getChannelData(1) throws IndexSizeError, the output is cleared and an error alerted.
  - Evidence: :310 calls getChannelData(1) in the video branch (:299), before the local/OpenAI split (:344); decodeAudioData keeps a mono source's single channel, so IndexSizeError is thrown and startRun alerts. Audio files are unaffected.
- **`MEDIA-D1-9`** · P3 · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundSubtitle.svelte:569` · client
  - The Source Language select never changes sourceLang; local transcription always auto-detects
  - Trigger: Subtitles, 'Whisper Local': choose a Source Language other than Auto; the SelectInput gets a one-way value with no bind or handler, sourceLang stays null, and the transcriber is called with language: null.
  - Evidence: :569 passes value without bind: or onchange; SelectInput's \$bindable value then stays inside the child. sourceLang is assigned only at :45, so :466 always passes language: null. Present since upstream 5df9e68ba. Not recorded.
- **`MEDIA-D1-10`** · P3 · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundImageTrans.svelte:80` · client
  - Image Translation auto mode sends the blank or stale canvas to the model after the file picker is cancelled
  - Trigger: Playground Image Translation, mode auto: click Translate and cancel the picker; selectFile resets loading and returns, imageTranslate continues and sends canvas.toDataURL() (blank or the previous overlaid image) to the translate model.
  - Evidence: selectFile (:42-47) returns on null from selectSingleFile (cancel resolves \[\] at util.ts:188-191) with no signal; imageTranslate :79-87 still sends canvas.toDataURL to requestChatData :190. loading already false, so a 2nd click runs concurrently. Untested, unrecorded, upstream.
- **`MEDIA-D1-11`** · P3 · confirmed (Opus verifier) · `src/lib/Playground/ToolConversion.svelte:47` · client
  - The Prompt Conversion Delete button has no handler; the file stays and is converted on Run
  - Trigger: Playground Prompt Conversion: add two JSON files, click Delete on one, click Run: the Button has no onclick, the file stays in files and promptConvertion turns it into a preset.
  - Evidence: ToolConversion.svelte:47 \<Button>Delete\</Button> has no onclick; Button.svelte only binds the onclick prop. The file stays in files and promptConvertion(files) at :55 converts it. Workaround: reopen the tool. Unrecorded, upstream since 2024.
- **`MEDIA-D1-12`** · P3 · confirmed (Opus verifier) · `src/ts/process/memory/hypamemory.ts:237` · client
  - Tab custom-embedding cache key omits the endpoint, so another endpoint's vectors are ranked against the new query
  - Trigger: Tab embeddings with model 'custom' and a blank request model: embed texts at endpoint A, switch the URL to endpoint B; hypaVector serves A's vectors under 'text\|custom', B embeds the query, and the ranking mixes vector spaces (or NaN).
  - Evidence: hypamemory.ts:237/266 key text\|model\[-reqModel\] omits hypaCustomSettings.url; query uncached (:274-279). U1/CHAL-LLM-09 covered only the server: 2a8e9fdd1 added embeddingSpaceKey to server embeddings.ts only. No tab decision or backlog entry.
- **`MEDIA-D2-1`** · P3 · confirmed (Opus verifier) · `src/ts/process/tts.ts:441` · client
  - "Read Only Quoted" with no quote in the text still sends an empty-text synthesis request (every provider but NovelAI)
  - Trigger: Character with ttsReadOnlyQuoted on and ttsMode elevenlab/openai/etc.; speak a reply without straight or 「」 quotes (narration, curly quotes). The :430 empty guard ran before the filter, so synthesize sends text "" and alerts the provider error.
  - Evidence: tts.ts:430 empty guard runs before the quote filter, and :441 sets text=""; only NovelAI (:677) skips it. It is reachable from the speech button, speak, and auto speech (runner.ts:2207, jobChannel.ts:493). ElevenLabs and OpenAI get empty input, and the error answer is not cached (:200). Web Speech sends no request. Not recorded.
- **`MEDIA-D2-2`** · P3 · confirmed (Opus verifier) · `src/ts/process/tts.ts:664` · client
  - OpenAI speech format "pcm" (offered in CharConfig) is headerless PCM that decodeAudioData cannot decode: every speech alerts
  - Trigger: CharConfig: OpenAI TTS enabled, format "pcm" (CharConfig.svelte:1514). Speak any message: raw 24 kHz s16le bytes reach playProcessedAudio's decodeAudioData (:305), which rejects; sayTTS alerts "TTS Error" every time.
  - Evidence: CharConfig.svelte:1514 offers pcm, and tts.ts:622 sends response_format pcm. :664 maps it to audio/pcm, and the headerless samples go to decodeAudioData (:305), which rejects. The error is rethrown (:330) and alerted (:514). No WAV wrap exists outside a plugin hook. Not recorded.
- **`MEDIA-D2-3`** · P3 · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundSubtitle.svelte:510` · client
  - LLM subtitle mode ends the last cue at 99:99.000, an invalid WebVTT timestamp: the final caption is dropped from the preview and the VTT
  - Trigger: Playground Subtitles, type LLM, run on a media file. convertTransToObj sets the last cue's end to "99:99.000"; the WebVTT parser reads 99 as hours, needs a second ':', discards the cue: last line never shows in the \<track>; .vtt/.srt carry it.
  - Evidence: PlaygroundSubtitle.svelte:510 '99:99.000' fails WebVTT timestamp parsing: 99>59 makes it hours, then ':' is required where '.' is found. It reaches the \<track> (:288,:628) and the .vtt download (:645), so the last cue is dropped. Not recorded.
- **`MEDIA-D2-4`** · P3 · confirmed, narrower (Opus verifier) · `src/lib/Playground/PlaygroundImageTrans.svelte:249` · client
  - Image Translation alerts JSON.stringify(error), which is {} for every Error/DOMException (non-JSON answer, undecodable image)
  - Trigger: Playground Image Translation; the model answers non-JSON (SyntaxError at :219) or the picked image fails img.decode() (:59). The catch alerts JSON.stringify(error) = "{}"; the cause is never shown.
  - Evidence: The mechanism holds: :249 JSON.stringify(Error) gives "{}". But no alert reading {} appears: alert.ts:181 errorReportText returns null for "{}", so no dialog opens and the failure is silent (console only). The test mocks src/ts/alert. Remaining defect: the error is lost silently. Same fix.
- **`MEDIA-D2-5`** · P3 · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundImageTrans.svelte:350` · client
  - The mode \$effect tracks output/fontFamily through render(): after a mode switch it resets the edited prompt and alerts SyntaxErrors
  - Trigger: Mode manual, press Image, pick a PNG (output=""), switch Mode to auto: render() parses "" and the rejection is alerted. Thereafter each result, JSON keystroke or Font edit reruns the effect, overwriting the user's edited prompt.
  - Evidence: render() has no await, so the effect (:344-351) tracks output (:266) and fontFamily (:298) once a mode switch reruns it with an image loaded. Edits then reset prompt. JSON.parse("") after selectFile (:70) rejects unawaited, and bootstrap.ts:468-471 alerts it. Not recorded.
- **`MEDIA-D2-6`** · P3 · confirmed (Opus verifier) · `src/ts/process/stableDiff.ts:1043` · client
  - WaveSpeed submit failure alerts the parsed JSON error body as \[object Object\] (sibling of MEDIA-D1-5)
  - Trigger: sdProvider wavespeed with a key; submit fails (bad model path, balance, invalid LoRA). auxFetchJson returns data as a parsed object; the template literal alerts "Submit task failed 400: \[object Object\]".
  - Evidence: WaveSpeed always uses fetchAuxiliaryImageJson (key required, :977). auxFetchJson parses JSON bodies of non-OK answers (auxFetch.ts:234-235), so :1043 interpolates an object as \[object Object\]. The sibling branches :1080, :1087 and fal :856 stringify. Not recorded.
- **`MEDIA-D3-1`** · P3 · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundSubtitle.svelte:299` · client
  - Subtitle tool checks the video extension case-sensitively: an uppercase .MOV/.MP4 skips the Whisper MP3 conversion and is labelled audio in LLM mode
  - Trigger: Subtitles, Type Whisper, Run, pick IMG_0001.MOV or GX010001.MP4 (the picker lowercases, util.ts:181). The raw video is posted to OpenAI unconverted and refused (format or >25 MB); in LLM mode it is sent as data:audio/MOV.
  - Evidence: PlaygroundSubtitle.svelte:242-243 and :297-299 compare the raw extension. The picker lowercases only in its own filter (util.ts:181), so a .MOV file is not converted for OpenAI Whisper (:355) and in LLM mode becomes data:audio/MOV, which google.ts:199-205 passes on as the mimeType. Whisper Local is unaffected.
- **`MEDIA-D3-2`** · P3 · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundSubtitle.svelte:553` · client
  - LLM-mode SRT download writes MM:SS,mmm timings with no hour field; SubRip parsers skip every cue
  - Trigger: Subtitles in LLM mode on any media, then Download, SRT. Cues are written as 00:01,000 --> 00:03,000 (webVttToSrt only swaps the dot). VLC and ffmpeg/mpv require HH:MM:SS,mmm, so no subtitle shows.
  - Evidence: LLM-mode cue times are \[MM:SS\]+'.000' (:500, :503), written as WebVTT at :287. webVttToSrt at :553 only swaps '.' for ',', giving 00:05,000 with no hour field. SubRip parsers that require HH:MM:SS (VLC, ffmpeg srtdec, judged from their source, not run) skip the cue. Not covered by D2-3 or D1-6.
- **`MEDIA-D3-3`** · P3 · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundSubtitle.svelte:505` · client
  - LLM subtitle parsing rejoins cue text with spaces instead of '\]', dropping every bracket inside a cue
  - Trigger: In LLM mode the model answers '\[00:05\] \[Music\]' or '\[00:07\] I said \[sic\] that'. split('\]') then join(' ') gives ' \[Music ' and ' I said \[sic that' in the preview, the VTT and the SRT.
  - Evidence: :497 split('\]') with :505 join(' ') turns '\[00:05\] \[Music\]' into ' \[Music ' and drops every '\]' inside a cue. The text reaches the preview track (:288, :628) and both downloads (:645, :651). Not recorded.
- **`MEDIA-D3-4`** · P3 · confirmed (Opus verifier) · `docs/structure/embeddings.md:76` · client/server/shared
  - Embeddings guide says custom URLs get /embeddings on the pathname with the query kept; the tab's keyed and keyless paths append to the whole string
  - Trigger: Set the custom embedding URL to https://host/v1?model=x and use the tab's HypaProcesser (playground, multisend). Keyless appendLastPath and keyed resolveCustomEmbeddingsTarget (also auxOps.ts:491) request ...?model=x/embeddings.
  - Evidence: embeddings.md:76 states the pathname-aware rule for every custom URL. Only server embeddings.ts:721-726 follows it. The tab's keyless appendLastPath (hypamemory.ts:159-161) and the keyed custom-embeddings aux op (auxOps.ts:491 -> auxTargets.ts:17-20) append to the whole string, query included.
- **`MEDIA-DG-2`** · P3 · confirmed (Opus verifier) · `src/ts/media/imageType.ts:10` · client
  - A JPEG with bytes after its EOI marker is classified Unknown, so plugin createInlay refuses a JPEG the plugin API says it accepts
  - Trigger: A v3 plugin calls Risuai.createInlay with a motion-photo JPEG (MP4 appended after FF D9) or a padded JPEG; getImageType returns Unknown and createInlayFromData (inlays.ts:797-799) rejects 'must match a supported raster image format'.
  - Evidence: imageType.ts:10 requires FF D9 as the last two bytes. createInlayFromData (inlays.ts:797-799) is the only consumer that refuses Unknown, so a plugin's JPEG with bytes after EOI is rejected, though assets-theming.md:41 promises JPEG. The rule is inherited from upstream and no decision record covers it. Narrow trigger.
- **`MEDIA-DG-3`** · P3 · confirmed (Opus verifier) · `src/ts/media/compressImage/lossyCompression.ts:47` · client
  - Export compression's JPEG fallback drops transparency: transparent PNG/GIF/BMP assets are written on an opaque black background where the canvas does not encode WebP
  - Trigger: With imageCompression on (default), export a card or module with transparent PNG sprites in a browser whose canvas lacks WebP encoding (Safari to verify): toDataURL('image/jpeg') composites onto black, the exported sprites lose alpha.
  - Evidence: lossyCompression.ts:47 falls back to JPEG, and the canvas spec composites JPEG onto black, so alpha is lost in card and module exports (imageCompression is on by default). F16 and the help text do not cover alpha. It would be P2 if WebKit lacks canvas WebP encoding; that is still a manual check.
- **`MEDIA-DG-4`** · P3 · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundImageTrans.svelte:115` · client
  - Manual Image Translation stretches the selected region to the whole image's size and aspect ratio, so the model reads distorted text
  - Trigger: Playground, Image Translation, manual: select a 400x100 bubble in a 1000x1500 image and translate; the crop is drawn into a 1000x1500 canvas (2.5x by 15x), so glyphs reach the model six times taller than wide.
  - Evidence: PlaygroundImageTrans.svelte:93-94 and :107-117 draw the selection onto a canvas the size of the whole image, so the crop is stretched to the image's aspect ratio before it is sent. The overlay uses the stored bounds, so only OCR quality suffers. Same lines and fix as MEDIA-E3-2 (efficiency); merge them for the owner.
- **`MEDIA-DG-5`** · P3 · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundImageTrans.svelte:416` · client
  - The manual selection loses its drag anchor: dragging left or up leaves a rectangle as wide as the last pointer step
  - Trigger: Manual mode: press on the canvas and drag to the left (or up). Each move overwrites style.left/top with the pointer and measures width from it, so the selection is a sliver of the last step, and that sliver is translated.
  - Evidence: The drag start is kept only in style.left/top (:406-407), and :421-422 overwrite it with min(current, left). Simulated: start 200, then 190, then 170 gives a box from 170 to 190. A drag left or up selects a sliver as wide as the last pointer step. No stored anchor, and the only test drags right and down.

## MEM1 (memory)

6 kept: 6 P3.

- **`MEM1-D1-4`** · P3 · confirmed (Opus verifier) · `server/src/prompt/memory/hypav3.ts:2544` · client/server
  - A stored hypaV3Data whose summaries or chatMemos is present but not an array throws a TypeError in every HypaV3 step of that chat
  - Trigger: Import a v2 chat file with hypaV3Data.summaries\[0\].chatMemos as a string; nothing validates it; every HypaV3 send of that chat fails in toHypaV3Data until memory is reset or turned off.
  - Evidence: hypav3.ts:2540/2544 call .map on unchecked values; chat import (validateChatInput, keepsHeldHypaV3Data:5059) and normalizeChatMeta store hypaV3Data as given; every hypaV3Step path calls prepare first and rethrows (assemble.ts:826-832). Confined to that chat, recoverable: P3. Not recorded.
- **`MEM1-D2-2`** · P3 · confirmed (Opus verifier) · `server/src/prompt/memory/hypav2.ts:273` · client/server
  - A stored hypaV2Data whose mainChunks or chunks is present but not an array (or holds a null item) throws a TypeError in every HypaV2 send of that chat (sibling of MEM1-D1-4)
  - Trigger: Import a chat file whose hypaV2Data has mainChunks: {} (or a non-array chunks, or a null main chunk) and send with HypaV2: toHypaV2Data / cleanInvalidChunks throw a TypeError on every send of that chat.
  - Evidence: hypav2.ts:271-277 and :281/:251 apply `?? []`, which only replaces a missing value. A stored mainChunks of {}, a null item, or chunks of {} throws on every non-preview HypaV2 send (assemble.ts:2099 has no catch; runner.ts:347 turns it into a 500). Nothing validates hypaV2Data on import or at the server normalizer. Only that chat is affected and it recovers. Not recorded elsewhere.
- **`MEM1-D3-1`** · P3 · confirmed (Opus verifier) · `server/src/prompt/memory/memoryTasks.ts:1084` · client/server
  - Turning a chat's memory off does not stop its running HypaV3 task: the start check refuses memoryOff, but the per-window/per-commit recheck reads only the algorithm, so an uncapped plan keeps requesting and saving summaries
  - Trigger: Owner turns a HypaV3 chat's memory off (setChatMemoryEnabled, a meta write that records no invalidation) while a background task runs a long lookahead plan; summaries keep being requested and committed until the plan ends or the 30-min deadline, unless Cancel is pressed.
  - Evidence: memoryTasks.ts:1083-1084 rechecks only chatMemoryAlgorithm (ignores memoryEnabled). memoryOff is checked only at start (:836). A meta op is never invalidated (chatStore.ts:3049). Plan has no window cap (hypav3.ts:982), only a 30 min deadline. Not recorded; Cancel is the workaround.
- **`MEM1-DG-2`** · P3 · confirmed (Opus verifier) · `server/src/prompt/memory/hypav3.ts:2621` · server
  - Chat text slotted into a ChatML summarization prompt with string replaceAll is rewritten by \$\$, \$&, \$\` and \$' replacement patterns, and ChatML markers in chat text split the request into extra roles (same at hypav2.ts:72)
  - Trigger: Summarization prompt starting with \<\|im_start\|> and holding {{slot}}; a window message containing \$\$, \$&, \$\` or \$' (LaTeX \$\$x\$\$, shell \$'\\n'). The request gets \$x\$, or the prompt's head or tail spliced into the chat text and split into extra ChatML roles.
  - Evidence: hypav3.ts:2621 and hypav2.ts:72 pass chat text to replaceAll as a replacement string, so GetSubstitution expands the \$ patterns. Applies only when the prompt starts with \<\|im_start\|> (triggers.ts:150; the default is ""). Not recorded; structured/prompts.ts:31-35 fills its slots after parsing to avoid exactly this.
- **`MEM1-DG-3`** · P3 · confirmed (Opus verifier) · `docs/structure/memory.md:392` · server
  - The separator Gotcha says worker queueing can extend the chunking step beyond its budget; the code fails the split, the selection and the send once a queued or booting split returns past 5,000 ms
  - Trigger: Gotcha at memory.md:391-392 says queueing extends the chunking step; hypav3.ts:113-115 throws once a queued or booting split returns past the 5,000 ms budget, failing the selection and the send (:1787-1794) or the task's warming.
  - Evidence: memory.md:392 was written in 8a3f4aa02, when a split could finish past the budget and succeed. b13600b8e added the check at hypav3.ts:113-115, so a split that returns past 5,000 ms now throws and fails the step (:1787, :2127, :2357). The sentence was only reworded later. host.ts:78-81 is a minor side point.
- **`MEM1-DG-4`** · P3 · confirmed (Opus verifier) · `server/src/prompt/memory/hypav3.ts:457` · client/server/shared
  - Selection ratios above 1 (with a negative partner so the sum passes) let the HypaV3 memory card exceed its reservation; only the settings page's display effect clamps them, not the normalizer or the server
  - Trigger: Preset with recentMemoryRatio 5, similarMemoryRatio -4 (sum 1) arriving by backup restore, upstream import or raw write, not yet shown on Settings > Memory: card up to 5x the reserved budget; blocking sends throw over-context, select-only trims extra history or fails.
  - Evidence: The math holds: :457 checks only the sum, and r=5,s=-4 reserves 5a at :1728 with the random step skipped. createHypaV3Preset and the server normalizer keep the value. The sliders (0-1) and the page's clamp effects (MemorySettings.svelte:114-146) fix it on display, so it needs a restored or upstream-imported value. Clamp at read (unitRatio).

## MEM2 (memory)

7 kept: 7 P3.

- **`MEM2-D1-3`** · P3 · confirmed (Opus verifier) · `src/lib/Others/HypaV3Modal.svelte:849` · client
  - Search navigation throws a TypeError for a match in a filtered-out summary or a chat-id match in a collapsed summary; nothing scrolls and isNavigating stays true
  - Trigger: Open the HypaV3 modal with any important summary (important-only filter turns on) and search text found only in an ordinary summary, or search a message id (every summary starts collapsed).
  - Evidence: findAllMatches (:465-491) searches all summaries; only isSummaryVisible items render (:1215), default filter hides some (:358-370); :849/:852 and :882 deref undefined/null (all collapsed :354, refs null item:106). Throw skips :896 reset; alert via bootstrap.ts:460. Not recorded.
- **`MEM2-D1-4`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/process/webllm.ts:13` · client
  - Concurrent local (WebLLM) summaries each create an MLC engine; the first is overwritten without unload and keeps its GPU memory until reload
  - Trigger: Select a local Qwen summarization model; in the HypaV3 modal press Reroll on two summaries (or reroll plus bulk resummarize) while the first model load is still running.
  - Evidence: webllm.ts:13-30 has no in-flight guard; engine set only after await CreateMLCEngine, per-item isRerolling, so two rerolls or reroll+bulk load two engines and the first is replaced without unload(). 'Held until reload' unproven: orphan freed at GC.
- **`MEM2-D1-5`** · P3 · confirmed (Opus verifier) · `src/lib/Others/HypaV3Modal.svelte:354` · client/server
  - Stored hypaV3Data without a summaries array, or with a summary whose chatMemos is null or a non-array, makes the HypaV3 modal throw on open, so its Reset is unreachable (client sibling of MEM1-D1-4)
  - Trigger: Import a chat file whose hypaV3Data is {} (or has a summary with chatMemos null or an object), select the chat and open the HypaV3 memory modal.
  - Evidence: Modal copies any truthy unsealed value (:125-131); :354, :360, :1034 and item :106/:163/:627 assume arrays. Import keeps hypaV3Data (characters.ts:517-536, chatStore:2018-2034), server tolerates missing (hypav3.ts:2540). Crafted file only; MEM1 noted it as side note only.
- **`MEM2-D1-6`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/process/memory/hypav3.ts:79` · client
  - The modal's resummarize and reroll slot text into a custom {{slot}} prompt with a string replaceAll, so \$&, \$', \$\` and \$\$ in summary or message text are expanded (client copy of MEM1-DG-2)
  - Trigger: Set a (re)summarization prompt containing {{slot}}; resummarize or reroll a summary whose text or source messages contain \$& or \$\$.
  - Evidence: hypav3.ts:79 string replaceAll expands \$\$ \$& \$\` \$'. Narrower: only used when the prompt starts with \<\|im_start\|> (chatML.ts:18-21); otherwise fallback :81-90 sends raw text. Tab location of MEM1-DG-2, which names it in passing; fix together.
- **`MEM2-D1-7`** · P3 · confirmed (Opus verifier) · `shared/memory.ts:5` · shared
  - Module header names src/ts/process/memory/hypav3.ts as the tab's HypaV3 copy that converts with toHypaV3Data/toSerializableHypaV3Data; that file holds only summarize and preset lookup, the conversion is in the test oracle
  - Trigger: Read shared/memory.ts:5-12 against src/ts/process/memory/hypav3.ts (178 lines, no conversion) and tests/hypav3Oracle.ts:1432,1446.
  - Evidence: shared/memory.ts:11-12 says toHypaV3Data/toSerializableHypaV3Data are in both HypaV3 copies; rg finds them only in server hypav3.ts:2534 and tests/hypav3Oracle.ts:1432. Removed from the tab module in f5b1d235f; header not updated. :5-6 is loose.
- **`MEM2-D2-1`** · P3 · confirmed (Opus verifier) · `server/src/prompt/memory/supaMemory.ts:297` · server
  - SupaMemory slots the chunk text into a custom ChatML {{slot}} prompt with a string replaceAll, so \$\$, \$&, \$\` and \$' in chat text are expanded as replacement patterns (server SupaMemory copy of MEM1-DG-2 / sibling of MEM2-D1-6)
  - Trigger: Settings > Memory: SupaMemory with supaModelType subModel and a supaMemoryPrompt starting with \<\|im_start\|> holding {{slot}}; chat history with \$\$..\$\$ or \$' gets summarized; the model sees altered text and \$' splices ChatML markers into extra role messages.
  - Evidence: supaMemory.ts:297 string replaceAll expands \$\$, \$&, \$\`, \$' from chunk/summary text (callers :354, :391, :403). Applies only with subModel (:254) and a \<\|im_start\|> prompt (triggers.ts:149-152). Not in backlog/audits; MEM1-DG-2 names it only in passing. Fix with MEM1-DG-2.
- **`MEM2-D2-2`** · P3 · confirmed (Opus verifier) · `src/ts/process/webllm.ts:14` · client
  - A failed WebLLM model switch leaves engine pointing at the engine just unloaded and lastModel at the old model, so every later local summary with the old model fails with ModelNotLoadedError until reload
  - Trigger: Chat X's preset uses local model A (loaded by a reroll); a reroll in chat Y with local model B fails to load (8B over GPU memory, interrupted download, unknown model id). Back in chat X every reroll/resummary fails until the tab reloads.
  - Evidence: webllm.ts:14 unloads but keeps engine/lastModel; if CreateMLCEngine (:22) throws, the next call for the old model skips :13 reload, and web-llm 0.2.85 throws ModelNotLoadedError (index.js:13155, 10107). No reset anywhere (unloadEngine is test-only). Tab reload recovers. Not recorded.

## PERSIST1 (persistence)

4 kept: 4 P3.

- **`PERSIST1-D1-1`** · P3 · confirmed (Opus verifier) · `docs/structure/persistence.md:139` · shared
  - The guide's list of resource kinds names only characters and inlays as per-record kinds, leaving out the per-record characterVersions kind
  - Trigger: A reader takes the Flows > Resources 'Kinds (shared/resources.ts)' list as complete. shared/resources.ts:43 registers characterVersions, and its own comment at :80 names it as a non-singleton kind, but the guide lists only characters and inlays.
  - Evidence: persistence.md:139 lists only characters and inlays as per-record kinds. shared/resources.ts:43 and :80 make characterVersions a third. The line dates from 2026-11-01, and the kind was added on 2026-12-08 (e5ac90003). The guide's Character versions section and resource-sync.md:49 cover the boot exclusion, so the impact is narrow.
- **`PERSIST1-D2-1`** · P3 · confirmed (Opus verifier) · `docs/structure/persistence.md:290` · shared
  - The guide says to register a new kind in BOOT_RESOURCE_KINDS unless it is read only by id, but that list is built from RESOURCE_KIND minus an explicit exclusion, so a by-id-only kind needs an exclusion the guide never asks for
  - Trigger: A reader adds a kind the tab reads only by id and follows persistence.md:289-290. They skip BOOT_RESOURCE_KINDS, which builds itself from every RESOURCE_KIND except characterVersions (shared/resources.ts:435), so both boot reads fetch the whole kind on every boot.
  - Evidence: persistence.md:289-290 treats BOOT_RESOURCE_KINDS as opt-in, but shared/resources.ts:435-437 builds it as RESOURCE_KIND minus an exclusion, so a by-id kind needs that exclusion. bootCacheServer.test.ts:535-539 uses the same filter, so no test catches the miss. Not recorded anywhere.
- **`PERSIST1-D2-2`** · P3 · confirmed (Opus verifier) · `shared/resources.ts:345` · server/shared
  - The ResourceReadRequest and ResourceReadRefsAnswer comments say an answer without continue: true is whole, but the read route also applies the byte budget and leaves entries unanswered for any request with a chat window
  - Trigger: POST /api/resources/read with chatWindows and no continue: true. The route takes readRefsWithinBudget whenever a window is present (server/src/routes/resources.ts:401-404), so entries can come back in unanswered, which the shared type comment says cannot happen.
  - Evidence: routes/resources.ts:402-404 also budgets requests that carry chatWindows, so shared/resources.ts:345 and :352 are wrong. The only client always sends continue, so this is a stale comment from be53ea533 that a825bf47d made stale. The same omission is at :324-326 and at server-resources.md:469.
- **`PERSIST1-D3-2`** · P3 · confirmed (Opus verifier) · `shared/resources.ts:596` · server/shared
  - ChatDeltaBody comment says a feed entry carries a delta when the whole metadata would pass MAX_FEED_PATCH_BYTES; the server picks it when the whole-row patch (metadata plus rows) passes the cap and the delta fits
  - Trigger: Comment vs chatFeedChange (server/src/data/chatStore.ts:2608-2614): a chat with 40 KiB metadata and 30 KiB of new rows gets a delta although its metadata is under the cap.
  - Evidence: resources.ts:596 is wrong. chatFeedChange (chatStore.ts:2608-2620) picks a delta when the whole patch, rows included, passes the cap and the delta fits. The targeted-meta caller also forces it once a chat passes 8 KiB (:3735-3742). Correct order at :635-641 and :663-667. Not recorded anywhere.

## PERSIST2 (persistence)

3 kept: 3 P3.

- **`PERSIST2-D1-2`** · P3 · confirmed (Opus verifier) · `src/ts/storage/serverAuth.ts:73` · client/server
  - The risu-auth token expiry comes from the tab's clock, so a device clock more than 5 minutes behind the server makes every token expired while the sign-in check reports a wrong password
  - Trigger: Use the app on a device whose clock is >5 min behind the server: each token is expired on arrival, /api/test_auth answers 'incorrect', the password login succeeds, authChecked is set, then every request gets 401; a reload repeats it.
  - Evidence: serverAuth.ts:63,73 stamps exp from the tab clock. auth.ts:44-46,179 tolerates only a fast clock. test_auth:237 answers 'incorrect' and login is a no-op, so authChecked is set for good. Later requests get 400 Token Expired (401 on assets). Not recorded; owner's iat decision does not cover it.
- **`PERSIST2-D2-1`** · P3 · confirmed (Opus verifier) · `src/ts/storage/characterVersions.svelte.ts:762` · client
  - Cloning a version adds the character before the flush wait; a failed or timed-out wait is reported as 'request did not complete, try again' though the clone is kept and saved, so a retry duplicates it
  - Trigger: With any record quarantined (refused-data banner), a deferred streaming chat, or a >30 s save, click Clone on a stored version in CharConfig: addCharacter inserts it, waitForResourceFlush rejects, requestFailed alert shows; clicking Clone again adds a second copy.
  - Evidence: addCharacter (sync) runs before the :762 wait, with no catch. Any quarantined record (resourceSync:6971, 2657), a deferred chat (:6996), or the 30 s timeout rejects it. CharConfig:200-235 then shows requestFailed and skips selection, so a retry clones again. The importer (characterCards:1515) handles these cases. Not recorded anywhere.
- **`PERSIST2-DG-2`** · P3 · confirmed (Opus verifier) · `src/ts/storage/presets.svelte.ts:254` · client
  - SillyTavern import multiplies presence_penalty by 0.7 before the x100 scaling, so every imported presence penalty is 70% of the file's value
  - Trigger: Import an ST preset JSON with presence_penalty: 1; the stored PresensePenalty is 70 instead of 100 (the sibling converter in prompt.ts:358 scales by 100 only).
  - Evidence: presets.svelte.ts:254 is `pre.presence_penalty * 0.7 * 100` (upstream e4ecb4695, still in kwaroran/main); siblings prompt.ts:380 and :236 scale x100 only; normalizePreset keeps the field; request/shared.ts:270 divides by 100, so ST 1 is sent as 0.7. Not recorded. Visible and editable in the UI, so P3.

## PIPE1 (chat-pipeline)

13 kept: 13 P3.

- **`PIPE1-D1-2`** · P3 · confirmed (Opus verifier) · `src/ts/process/command.ts:285` · client
  - /? help says /del deletes a message (example /del 1) but /del keeps the last N and removes every other message unasked; /buttons and /len examples do nothing
  - Trigger: Type /?, follow its example /del 1: every message except the last is removed without confirmation (the command keeps the last N). The /buttons Yes§No and /len Hello§World examples change nothing.
  - Evidence: command.ts:285-287 help says /del deletes ("/del 1"); :196-206 keeps the last size and removes the rest via removeMessagesUnasked, no confirm. /buttons Yes§No: no '=' so labels unset (:142). /len Hello§World: JSON.parse throws (:210). Upstream parity; not recorded.
- **`PIPE1-D1-4`** · P3 · confirmed (Opus verifier) · `src/ts/process/composerDrafts.svelte.ts:554` · client
  - A second tab that opens a chat during another tab's send restores that in-flight hand-off (text and ids) into its composer and takes the row over
  - Trigger: Tab A sends in chat X; before the server appends the user row, tab B opens chat X with an empty composer: B fills its composer with A's text and ids and replaces A's hand-off row; the sent text stays in B.
  - Evidence: sending is per tab (:113); the hand-off row is browser-wide (draftJournal.ts:81,2108-2113, no owner/age check). Tab B opening chat X before U lands restores A's text, takes over the row with A's ids (:585-591) and adopts U/R. Narrow window, no loss.
- **`PIPE1-D1-5`** · P3 · confirmed (Opus verifier) · `shared/messageSearch.ts:21` · server/shared
  - MESSAGE_SEARCH_DEFAULT_LIMIT comment says 30 is the most a page holds and larger limits clamp to it; the server clamps to 100
  - Trigger: Read the constant's comment: it says a larger limit is clamped to 30; server/src/routes/messageSearch.ts:154 clamps to MESSAGE_SEARCH_MAX_LIMIT (100), as its test asserts.
  - Evidence: shared/messageSearch.ts:21 says DEFAULT_LIMIT 30 is the most a page holds and larger limits clamp to it; server/src/routes/messageSearch.ts:149-154 clamps to MESSAGE_SEARCH_MAX_LIMIT (100), test asserts 100. Stale comment, not recorded.
- **`PIPE1-D1-6`** · P3 · confirmed (Opus verifier) · `shared/lore/activation.ts:20` · shared
  - Activation module comment says it uses console; the module has no console call
  - Trigger: Read the module comment of shared/lore/activation.ts: it lists console as a dependency; rg finds no console call in shared/lore (a regex failure returns false silently).
  - Evidence: shared/lore/activation.ts:20 says the module uses console; rg finds no console call in shared/lore/ (only the comment). 6007dfc0e removed the last debug log. Stale comment, not recorded.
- **`PIPE1-D2-1`** · P3 · confirmed (Opus verifier) · `src/ts/process/command.ts:254` · client
  - /? help says /echo and /popup return the input text; both return the incoming pipe (sibling of PIPE1-D1-2)
  - Trigger: Following the help, type `/echo Hello | /send`: /echo returns the prior pipe "" (command.ts:132-135), /send takes it as its argument and appendMessage adds an empty user message instead of "Hello".
  - Evidence: command.ts:252-259 help says /echo and /popup "Return input text" (same phrase /pass uses for arg); :132-136 does alertNormal(arg); return pipe. /echo Hello \| /send appends an empty user message (:109-111,:157; appendMessage has no guard). Not recorded; server mirror and upstream also return pipe.
- **`PIPE1-D2-2`** · P3 · confirmed (Opus verifier) · `src/ts/process/files/inlays.ts:29` · client
  - Inlay module header says every media write checks server presence and rewrites metadata; repairInlayMedia does neither (sibling of PIPE1-D1-6)
  - Trigger: Read the header (inlays.ts:29-31) against repairInlayMedia (:1092-1111): it calls writeAsset directly at :1107 with no missingAssets check and leaves the metadata unchanged, as its own doc says.
  - Evidence: inlays.ts:29-31 says every media write checks missingAssets and rewrites metadata; repairInlayMedia (:1092-1111, writeAsset at :1107) does neither. It is one of only two writeAsset sites. Deliberate (own doc :1090), no runtime effect; header added after it (blame). Not recorded.
- **`PIPE1-D3-2`** · P3 · confirmed (Opus verifier) · `src/ts/process/command.ts:244` · client
  - /trigger returns undefined into the pipe: a following `/send {{pipe}}` appends the text "undefined", and a following command without an argument throws a TypeError
  - Trigger: Type `/trigger t | /send {{pipe}}`: a user message "undefined" is appended. `/trigger t | /echo` passes undefined to risuChatParser, whose isCbsPlainText throws; the screen alerts the TypeError after the trigger ran.
  - Evidence: command.ts:239-245 returns undefined; :80 pipe=undefined; :345 .replace("{{pipe}}",undefined) gives "undefined" sent at :157; a following no-arg command (e.g. /getvar key=x) sets arg=pipe (:110) and risuChatParser throws at evaluator.ts:745. Not recorded; upstream parity; tests pin only end-of-line undefined.
- **`PIPE1-D3-3`** · P3 · confirmed (Opus verifier) · `src/ts/process/command.ts:265` · client
  - `/?` help says /buttons returns the selected label; it returns the button's index ("0", "1", ...)
  - Trigger: `/buttons labels=["Yes","No"] | /send {{pipe}}`: alertSelect's dialog answers i.toString() (AlertComp.svelte:545-551), so "0" or "1" is sent, not the label the help promises.
  - Evidence: Help :265 says label; :146 pipes alertSelect's answer, which AlertComp.svelte:545-551 gives as i.toString() (alert.ts:329 doc: index string). PIPE1-D1-2 covered only the /buttons example, not the return value; fix with it.
- **`PIPE1-DG-1`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/process/files/inlays.ts:273` · client/server
  - The inlay claim timer is re-armed inside its own tick, so owned ids are re-claimed about once per lease instead of every half lease and the server claim lapses briefly each hour
  - Trigger: Hold an unsent composer attachment with a claim source registered: the tick re-arms during the source poll, before the renewal GETs answer, so the next tick sees ages under 30 min and skips; each id is re-read about every 60 min against a one-lease server claim.
  - Evidence: The re-arm happens before the renewal (inlays.ts:175/:338 before :335), and :428 skips ids younger than 30 min. The skip is reliable once the microtask send-confirmations source exists, or for ids answered after the first fillMeta. Hidden-tab throttling makes the skip rare, not a minute-long lapse.
- **`PIPE1-DG-2`** · P3 · confirmed (Opus verifier) · `shared/lore/activation.ts:257` · client/server/shared
  - A regex lore key whose worker test timed out is tested again every recursion round, each costing the full 1 s deadline and a worker termination, with no activation-wide bound or report
  - Trigger: Import a card with K use_regex entries keyed /(.+)+#/ plus a constant entry; each send's activation times out every entry in round 1 and again in round 2 (1 s and a worker kill each), about 2K seconds before the model call, entries silently inactive.
  - Evidence: The catch at activation.ts:257 returns false and keeps nothing. Every round re-searches all inactive entries (:366), and the messages come first in mList, so the same row times out again. Each timeout costs 1 s plus a worker kill (workerPool.ts:566-570). Not recorded.
- **`PIPE1-DG-4`** · P3 · confirmed (Opus verifier) · `src/ts/process/files/inlays.ts:1143` · client
  - reencodeImage returns an empty buffer as PNG bytes when the canvas cannot encode; persona and PNG card exports then write a file with no PNG signature or image and report success
  - Trigger: On iOS Safari export a persona (or a card as PNG) whose image is a non-PNG above 16.7 M px (a 24 MP photo): toDataURL gives 'data:,', reencodeImage returns 0 bytes, and the export writes a file without signature or IHDR and shows success.
  - Evidence: inlays.ts:1141-1145 checks neither ctx nor the payload. If toDataURL gives "data:," (WebKit's lazy buffer over its area cap), PngChunk.write and StreamChunkWriter.init write no signature or IHDR, and both exports report success. The browser hop is not run; a null ctx throws and is reported.
- **`PIPE1-DG-5`** · P3 · confirmed (Opus verifier) · `shared/contextReport.ts:188` · server/shared
  - trim.headroom doc says 'minus tool schemas'; the producer also subtracts Request Interception tokens
  - Trigger: Compare the field doc with contextTrim (server/src/prompt/assemble.ts:3357): headroom = ledger.headroom - toolSchemaTokens - interceptionTokens since 353cb4ac8; a reader following the doc would subtract interceptions twice.
  - Evidence: The doc at contextReport.ts:188 says 'minus tool schemas', but assemble.ts:3357 also subtracts arg.interceptionTokens. The meter uses headroom as given (ContextMeter.svelte:482), so only the doc is wrong. Left behind by 353cb4ac8.
- **`PIPE1-DG-6`** · P3 · confirmed (Opus verifier) · `shared/lore/activation.ts:829` · client/server/shared
  - @@inject_replace passes the injecting lore's text to String.replace as a replacement pattern, so \$\$, \$&, \$\` and \$' in it are expanded
  - Trigger: A lore entry with @@inject_lore Target and @@inject_replace PRICE whose content is 'It costs \$\$5.' injects 'It costs \$5.' into Target's prompt; '\$&' inserts the matched text. Sibling at server/src/prompt/assemble.ts:1491 (GEN2).
  - Evidence: activation.ts:829 passes lore.prompt to String.replace as a string replacement, so \$\$, \$&, \$\` and \$' expand. param and prompt are raw decorator and content text (:543-553). The same form is at assemble.ts:1491. Not recorded.

## PIPE2 (chat-pipeline)

5 kept: 5 P3.

- **`PIPE2-D1-3`** · P3 · confirmed (Opus verifier) · `src/ts/process/files/multisend.ts:321` · client
  - A PDF attachment is UTF-8 decoded to a string before pdfjsLib.getDocument, corrupting its binary streams
  - Trigger: With allowAllExtentionFiles on or on iOS, attach a .pdf via Post File: BufferToText decodes it as UTF-8, pdf.js maps chars back to bytes (&0xff), compressed streams break and the passage search finds nothing or throws.
  - Evidence: multisend.ts:321 passes BufferToText (UTF-8 TextDecoder) to getDocument; pdf.js 4.10.38 getDataProp->stringToBytes (charCode&0xff) collapses multibyte and maps invalid bytes to 0xFD, corrupting streams. Reached only on iOS or allowAllExtentionFiles (picker omits pdf). Not recorded.
- **`PIPE2-D1-4`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/process/serverCommands.ts:1478` · client/server
  - A create refused as chatTrashed shows the raw code, and chatTrashed or groupArchived after an uncertain attempt show serverJob.lost, since neither is in admissionRefused
  - Trigger: Send, Lua button or trigger into a chat another device just trashed, before this tab's list update: the 409 chatTrashed alert reads "chatTrashed", or "Lost connection to the active job" when an earlier attempt of the create went unanswered.
  - Evidence: chatTrashed falls to errorText at :1538-1542 (raw code alert), or serverJob.lost when uncertain; reached by a send racing another device's trash. groupArchived half is pre-empted by prepareServerJob :1346 local group refusal; its uncertain handling is plan D6's choice.
- **`PIPE2-D1-5`** · P3 · confirmed (Opus verifier) · `src/ts/process/lorebook.svelte.ts:48` · client
  - localLoreWriteFenced claims to be the localLoreDraft fence but omits the feed-announced running jobs that loreWriteFenced counts
  - Trigger: Comment and module header describe appendLocalLore's check as the shared lore fence; it lacks runningGenerations() added by 2e0402cbd for Lua upserts before a lock, so addLorebook(1)/addLorebookFolder(1) rely only on the disabled button.
  - Evidence: lorebook.svelte.ts:48 omits runningGenerations() that loreWriteFenced (chatFieldDraft.svelte.ts:15-21) counts, yet its doc calls it the localLoreDraft fence. Only callers are LoreBookSetting buttons disabled by loreWriteFenced, so it is a wrong comment plus a weaker second-line check.
- **`PIPE2-DG-1`** · P3 · confirmed (Opus verifier) · `src/ts/process/files/multisend.ts:380` · client
  - A failing TXT/PDF/XML conversion rejects postChatFile out of its loop: media of the same pick already uploaded never reach the composer, and with an OpenAI embedding model a TXT picked from an empty composer always fails (empty query)
  - Trigger: Set hypaModel to openai3small; with an empty composer use Post File and pick photo.png and notes.txt together. similaritySearch("") gets OpenAI's 400 and sendTxtFile throws out of postChatFile: an error alert, and the uploaded photo is never attached.
  - Evidence: multisend.ts:377-386 has no try, unlike media :357-367; postChatFile has only a finally; Post File onclick (DefaultChatScreen:2901-2916) has no catch, so a throw drops earlier media ids. Empty xquery goes to OpenAI as input "" (passthrough auxOps:175), and getEmbeds throws (hypamemory:208). Not recorded.
- **`PIPE2-DG-2`** · P3 · confirmed (Opus verifier) · `src/ts/process/inputTranslation.svelte.ts:137` · client
  - Enter in the translation composer sends the main box as it stands while the reverse translation of the typed text is still pending: a stale or empty main text is sent and the typed text is cleared
  - Trigger: Auto-translate input on: type a sentence in the translation box and press Enter before its reverse translation lands (Google round trip, or 1.5 s plus an LLM call). The main box's older translation or "" is sent and the typed text is cleared.
  - Evidence: Enter calls sendMain, which snapshots draft.input at once (DefaultChatScreen:1244). ownsDraft (inputTranslation:55-61) publishes nothing while the user is typing, and :1364-1367 clears the box and invalidates the pending run. Stale or empty main text is sent. Not recorded; visible and editable, so P3.

## PLUGINA (plugin-chat-instances, plugin-data-access, plugin-sandbox, plugin-storage)

14 kept: 14 P3.

- **`PLUGINA-D1-4`** · P3 · confirmed (Opus verifier) · `src/lib/Setting/Pages/PluginSettings.svelte:993` · client
  - Download plugin template appends an anchor but never clicks it, so nothing downloads
  - Trigger: Settings > Plugins > code menu > 'Download plugin template': anchor appended to body without click; no download, one stray \<a> per attempt.
  - Evidence: PluginSettings.svelte:989-994 builds and appends the anchor with no click() and no removal, so 'Download plugin template' does nothing and leaves a stray \<a>. public/plugin_start.7z exists. Same since upstream ff1a850e9. Not recorded in backlog or audits.
- **`PLUGINA-D1-5`** · P3 · confirmed (Opus verifier) · `src/ts/plugins/apiV3/risuai.d.ts:2036` · client
  - Declaration says script handler mode output modifies text before sending to the AI; it transforms the model reply
  - Trigger: Plugin author reads addRisuScriptHandler mode list in risuai.d.ts; contradicts docs/plugin-api/hooks.md and editoutput behavior.
  - Evidence: risuai.d.ts:2036 says 'output' modifies text before sending to AI. v3.svelte.ts:2660 maps it to editoutput, and server runner.ts:2272-2281 runs that on the completed reply. hooks.md:30 agrees with the code. Not recorded.
- **`PLUGINA-D1-6`** · P3 · confirmed (Opus verifier) · `src/ts/plugins/apiV3/risuai.d.ts:1474` · client
  - parseRisuChat is declared to use the selected character and chat; it uses the hook's or chat instance's chat
  - Trigger: parseRisuChat called inside a hook or from a chat instance uses targetContext() (v3:4005-4026), not the selection the declaration names.
  - Evidence: risuai.d.ts:1474 says the selected character/chat. v3.svelte.ts:4006-4054 uses targetContext() (:3274-3285: the hook's chat, preset and persona, else the chat instance's fixed chat). data.md:292-305 states the right rule. Not recorded. Note: the getCharacter d.ts doesn't state the rule either.
- **`PLUGINA-D1-7`** · P3 · confirmed (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:2547` · client
  - applyPluginCharacters JSDoc says omitted characters are removed; without the legacy opt-in they are kept
  - Trigger: Code at v3:2631-2636 blocks omission unless allowLegacyUnsafeWrites and owner token matches; JSDoc describes unconditional removal.
  - Evidence: JSDoc v3.svelte.ts:2545-2547 says omitted characters are removed. Code at :2631-2636 blocks every omission unless safety.legacy() (allowLegacyUnsafeWrites, :3235), then removes only owner-token matches via removeCharacters. The guides state the opt-in rule. Not recorded.
- **`PLUGINA-D2-1`** · P3 · confirmed (Opus verifier) · `src/ts/plugins/apiV3/risuai.d.ts:1703` · client
  - changeColorScheme declaration lists 9 available presets; the host accepts 17 presets plus custom
  - Trigger: A plugin author reads the d.ts list (default, dark, light, cherry, galaxy, nature, realblack, monokai-light, monokai-black); colorscheme.ts also accepts ocean, aurora, twilight, sky-light, sage-light, lavender-light, slate-light, lite and custom, as the author guide says.
  - Evidence: risuai.d.ts:1703 lists 9 presets; colorscheme.ts:14-214 has 17 keys and :220 accepts "custom"; v3.svelte.ts:3846-3848 forwards the name unchanged. assets-theming.md:63-65 lists all, so author sources disagree. Not recorded.
- **`PLUGINA-D2-2`** · P3 · confirmed (Opus verifier) · `src/lib/Setting/Pages/PluginSettings.svelte:822` · client
  - Every option of a list-typed plugin argument is labelled with the literal letter "a"
  - Trigger: A plugin row with a list-typed argument (installed through setDatabase({plugins}) or from an upstream backup) is expanded in Settings > Plugins; the select shows "a" for every option because the template renders the text a, not {a}.
  - Evidence: PluginSettings.svelte:822 renders literal text 'a' (OptionInput renders children as label). Reach is narrow: import parser rejects list types (plugins.svelte.ts:320), but setDatabase plugin installs (v3:3089-3110, plugins:986-1017) keep arguments unparsed. Not recorded.
- **`PLUGINA-D3-2`** · P3 · confirmed (Opus verifier) · `src/ts/plugins/apiV3/risuai.d.ts:2316` · client
  - getFetchLogs is declared to return a required timestamp and an error field; the host returns only url, body, status and response
  - Trigger: A plugin reads entry.timestamp from risuai.getFetchLogs() as the declaration types it; the host map at v3.svelte.ts:4530-4537 never sets it, so it is always undefined; the author guide lists only the four fields.
  - Evidence: risuai.d.ts:2316 declares required timestamp and error?; host v3.svelte.ts:4530-4537 returns only url/body/status/response, stored fetchLog has date string, no timestamp/error (globalApi.svelte.ts:77-87). Author guide network.md:163-165 disagrees with d.ts. Not recorded.
- **`PLUGINA-D3-3`** · P3 · confirmed (Opus verifier) · `src/ts/plugins/apiV3/risuai.d.ts:1272` · client
  - ProviderArguments.mode is declared as the generation mode; the host always passes "v3"
  - Trigger: A provider written from the declaration branches on args.mode (model/submodel); the provider wrapper sets arg.mode = "v3" before every call (v3.svelte.ts:3609), as the author guide states, so the branch never matches.
  - Evidence: d.ts:1271-1272 says 'Generation mode'; sole provider registrar v3.svelte.ts:3590 sets arg.mode="v3" (:3609) before every guest call; both callers (request.ts:817, jobChannel.ts:1242) go through it. Guide network.md:91 says always "v3". Comment-only, not recorded.
- **`PLUGINA-DG-3`** · P3 · confirmed (Opus verifier) · `src/ts/plugins/apiV3/risuai.d.ts:110` · client
  - InlayAssetForPlugin.data and readInlay are declared to always be a base64 data URI; a signature inlay returns its stored text, and the inlay permission (null on denial) is not mentioned
  - Trigger: A plugin calls readInlay(id) for a signature inlay and treats data as a data URI per the declaration; the host returns the signature's stored text. The declaration also omits that readInlay needs the inlay permission and returns null on denial.
  - Evidence: risuai.d.ts:107-110,2224 say data is always a base64 data URI; getInlayAsset (inlays.ts:868-869) returns the signature JSON text, and signature inlays are real (inlays.ts:824). readInlay returns null on inlay permission denial (v3.svelte.ts:3689-3691), which is not declared. Only the author guide states both.
- **`PLUGINA-DG-4`** · P3 · confirmed (Opus verifier) · `src/ts/plugins/apiV3/risuai.d.ts:843` · client
  - SafeElement.getClientRects() is declared to return a DOMRectList; the host's DOMRectList cannot be cloned across the iframe bridge, so the call always rejects
  - Trigger: With mainDom, a plugin calls (await doc.querySelector('div')).getClientRects(); postMessage cannot clone the host's DOMRectList, so the promise rejects instead of returning the declared DOMRectList (the author guide already says so).
  - Evidence: v3.svelte.ts:497-499 returns the host DOMRectList. factory.ts:1207 serialize and :930 (rebuilds only constructor===Object) pass it unchanged, so :1234 postMessage throws DataCloneError and :1238 posts an error, and the call always rejects. Recorded only in dom.md:179, not in the declaration or the backlog.
- **`PLUGINA-DG-5`** · P3 · confirmed (Opus verifier) · `src/ts/plugins/apiV3/risuai.d.ts:2117` · client
  - addRisuChatListener says listeners receive the same event snapshot; each listener gets a fresh copy reflecting earlier listeners' writes
  - Trigger: Two plugins register output listeners; the first saves a change through setChatToIndex; the second receives a fresh copy that includes that change, not the same event snapshot the declaration promises.
  - Evidence: jobChannel.ts:1454-1470, the only chatOutput runner, reloads the chats and builds withChatsCopy(plain(...)) and plain(chat) for each listener, so a later listener sees an earlier one's awaited saves. hooks.md:98 and the runner's own doc say fresh; the d.ts:2117 'same event snapshot' is false.
- **`PLUGINA-DG-6`** · P3 · confirmed (Opus verifier) · `src/ts/plugins/apiV3/risuai.d.ts:2396` · client
  - runLLMModel is declared to return a string or a stream; it returns a { type, result } object
  - Trigger: A plugin calls const text = await risuai.runLLMModel({ messages, mode: 'model' }) and uses it as a string per the declaration; it gets a { type, result } object (requestDataResponse).
  - Evidence: v3.svelte.ts:4706-4728 returns withRequestChat(requestChatDataMain), and both are typed Promise\<requestDataResponse> (request.ts:293-297, 689-693). That is a {type, result} union (request.ts:142-168), not the string or stream the d.ts:2396 declares. network.md:105 is correct.
- **`PLUGINA-DG-7`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/plugins/apiV3/risuai.d.ts:1300` · client
  - ProviderOptions.tokenizerFunc is declared as a custom tokenizer function; the host never calls it, and tokenizer applies only to legacy custom counting
  - Trigger: A provider plugin passes addProvider(name, fn, { tokenizerFunc }) expecting its counts to be used; the host never calls tokenizerFunc (the server counts with cl100k_base), and the 'gpt-4' tokenizer example is not a recognized name.
  - Evidence: tokenizerFunc has no caller, but that behavior is a decided tokenizers Limitation. What remains: d.ts:1296-1301 does not say the callback is ignored, and its 'gpt-4' example is not a byName case (tokenizerChoice.ts:193-203), so it falls back to o200k_base. tokenizer applies only when aiModel is custom.
- **`PLUGINA-DG-8`** · P3 · confirmed (Opus verifier) · `src/ts/plugins/apiV3/risuai.d.ts:2214` · client
  - readImage declares its path optional; the host throws a TypeError without one
  - Trigger: A plugin calls risuai.readImage() without a path, as the optional parameter allows; the host's path.startsWith('assets/') throws TypeError, and the filename rule (no '/' or '\\\\') is undeclared.
  - Evidence: d.ts:2214 declares readImage(path?). readAssetImage (v3.svelte.ts:3131-3132) calls path.startsWith with no default, so readImage() throws a TypeError inside the factory.ts:1183-1197 try and the guest gets an error. A path containing / or \\ also throws (:3136-3137), which is not declared.

## PLUGINB (plugin-chat-instances, plugin-data-access, plugin-sandbox, plugin-storage)

2 kept: 2 P3.

- **`PLUGINB-D1-2`** · P3 · confirmed (Opus verifier) · `src/lib/Setting/Pages/PluginDataSettings.svelte:134` · client
  - The plugin data page lists a reserved storage name holding a non-dictionary value under Custom, but its Delete and Delete all always throw for that name; Delete all stops partway and leaves a stale list
  - Trigger: A plugin with dbWrite calls setDatabase({\_pluginStorage: 1}), or an upstream backup import keeps a non-dict \_pluginStorage. Settings > Plugin data lists it under Custom. Delete calls setPluginCustomValue(key, undefined), which throws the namespace-revision error.
  - Evidence: pluginStorageStore:394-402 throws for any non-object current when value is undefined and no revision is given; the page passes none (:134,:152); inventory :118-125 lists it under Custom by test. dbWrite setDatabase or upstream import makes the state; no other UI path; Delete all skips refresh. Not recorded.
- **`PLUGINB-DG-1`** · P3 · confirmed (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:4531` · client/server
  - getFetchLogs rejects the whole call for every plugin while any of the 20 retained fetch-log entries holds a URL that new URL cannot parse, and product paths write such entries
  - Trigger: Set a reverse-proxy URL without a scheme (192.168.0.10:5000/v1) with streaming on and send a tab-side request. The server's fetchStream logs the raw URL before parsing it, and the tab appends it. Each plugin's getFetchLogs then throws Invalid URL until 20 newer requests push the entry out.
  - Evidence: v3.svelte.ts:4531 calls new URL(log.url) with no guard. fetchNative (globalApi:1422-1433) and server fetchStream (transport.ts:548-561) log before parsing: a scheme-less proxy URL, #import=, a plugin's relative nativeFetch, MCP endpoints. Not recorded; same code in upstream.

## SCREEN (chat-screen)

8 kept: 8 P3.

- **`SCREEN-D1-1`** · P3 · confirmed (Opus verifier) · `src/lib/ChatScreens/messageJump.ts:100` · client
  - A failed slice load during a message jump is reported as "That message is no longer in the chat."
  - Trigger: Tail-window chat; search hit/bookmark/memo/citation for an older message; chatWindows read fails (offline, 5xx, 60 s deadline) or is refused (isBusy). prepareTarget's rejection counts as settled, the id is missing, runMessageJump answers gone, screen alerts messageGone.
  - Evidence: settle maps a rejected prepareTarget to settled (messageJump.ts:81-84). loadChatWindow throws on transport failure or the deadline (chatStore:9826) and returns false on isBusy/canRefreshChat (:9849,:9871). The rows stay unchanged, so :110 returns gone and the screen alerts messageGone (:870). Not recorded.
- **`SCREEN-D1-2`** · P3 · confirmed (Opus verifier) · `src/lib/ChatScreens/DefaultChatScreen.svelte:2254` · client
  - A screenshot from a detached older window leaves the reader at the tail; the comment says the previous window comes back
  - Trigger: Jump to an old message (detached window, windowEnd set), take a screenshot: ensureFullChatLoaded + windowEnd=null; finally restores only loadPages and scrollTop, so the view lands on the newest rows. A selected capture also mounts all rows from it to the tail.
  - Evidence: Line :2196 clears windowEnd after the full load and finally (:2250-2259) restores only loadPages and scrollTop. effect.pre (:563-607) cannot restore it once hasNewer is false, so Chats.svelte:1547 renders the tail. The guide counts windowEnd as part of the window, which makes the comment at :2159 false. Only the whole-chat load is the owner's decision.
- **`SCREEN-D1-3`** · P3 · confirmed (Opus verifier) · `src/lib/ChatScreens/ClosedChatScreen.svelte:15` · client
  - ClosedChatScreen comment lists chat openers as exhaustive but omits bookmarks, memos, Structured Memory citations and the remote host
  - Trigger: Read the comment against setChatOpen(true) callers: BookmarkList.svelte:137, MemoPanel.svelte:266, StructuredMemoryPanel.svelte:771, remoteHost.ts:562 also open the chat.
  - Evidence: Comment lists four openers. setChatOpen(true) is also called at BookmarkList:137, MemoPanel:266, StructuredMemoryPanel:771 and remoteHost:562, and these are the ways out of this screen. 4b1148830 dropped 'only', so this is an omission, not a contradiction (low-end P3).
- **`SCREEN-D2-2`** · P3 · confirmed (Opus verifier) · `src/lib/ChatScreens/DefaultChatScreen.svelte:3024` · client
  - A composer attachment whose inlay read fails or resolves null renders no preview and no remove button (null throws in the {:then} branch; no {:catch})
  - Trigger: Reload on a flaky connection restoring a draft with attachments (inlay metadata read times out), or delete the attached inlay in the Playground Inlay Explorer: the preview and its X button never render; only sending or reloading clears it.
  - Evidence: DefaultChatScreen.svelte:3024-3056: remove button only in {:then}, no {:catch}. getInlayAsset returns null (inlays.ts:866,873) or rejects (10 s deadline :442-447). Restore keeps a failed lookup (composerDrafts.svelte.ts:48-50,86-88). Not recorded. A chat switch and back retries it.
- **`SCREEN-D2-3`** · P3 · confirmed (Opus verifier) · `src/lib/ChatScreens/ContextMeter.svelte:75` · client
  - The meter's draft prop comment says the composer text is "shared across chats"; the composer has been one per chat since 2026-10-27
  - Trigger: Read the Props comment against composerDrafts.svelte.ts:22-25 (one composer per chat, switchTo stashes drafts) and DefaultChatScreen.svelte:2522 (passes the shown chat's composer.input).
  - Evidence: ContextMeter.svelte:75 says the text is 'shared across chats'. The composer is per chat (composerDrafts.svelte.ts:22-24, switchTo :355-374) and the screen passes the shown chat's composer.input (:2522). Comment from 69858ee8b, made stale by cc2b86eeb. Not recorded.
- **`SCREEN-D2-4`** · P3 · confirmed (Opus verifier) · `src/lib/ChatScreens/DefaultChatScreen.svelte:2192` · client
  - Screenshot progress/error alerts, the jump overlay's "Loading...", and a Korean new-message button tooltip are hardcoded outside src/lang (invariant U2)
  - Trigger: Take a screenshot ("Taking screenShot...", "Error while taking screenshot" at :2192/:2237/:2248), jump to a message ("Loading..." :2374), or use the floating-circle new-message style (title "4. 원형 (우하단)" :2309) in any locale.
  - Evidence: DefaultChatScreen.svelte:2192,2237,2248,2309,2374 are hardcoded strings (U2). The Korean title is the only label of the icon-only floating-circle button. language.loading (en.ts:2933) and newMessage keys exist and sibling styles use them. No backlog or audit record.
- **`SCREEN-D3-1`** · P3 · confirmed, narrower (Opus verifier) · `src/lib/ChatScreens/DefaultChatScreen.svelte:2467` · client
  - A detached older window shown again with windowEnd null (screen remount from Settings/grid, or chat switch and back) never pages newer rows on scroll; guide says windowEnd null means the window ends at the newest message
  - Trigger: Jump to an old message (search hit, Turn, Top) so a detached slice is held; open and close Settings, or switch chats and back (windowEnd resets to null, slice stays held with hasNewer); scroll to the bottom: the onscroll gate needs windowEnd !== null, so nothing loads.
  - Evidence: The quote is accurate. After a chat switch or a remount, :410 nulls windowEnd while the held detached slice stays (chatStore:9604), so :2467 never pages newer and the guide's :36 sentence is false. Narrower: one Prev, Next, Turn or search press sets windowEnd again (messageJump.ts:125, :840-849).
- **`SCREEN-DG-2`** · P3 · confirmed (Opus verifier) · `src/lib/ChatScreens/DefaultChatScreen.svelte:2321` · client
  - The right-center new-message button's label uses class writing-mode-vertical, which nothing defines, so the label renders horizontally
  - Trigger: Set settings.ui.newMessageButtonStyle to right-center; the label shows horizontally and the narrow flex-col button widens over the transcript's right edge. Upstream 7f296898a; no CSS or Tailwind utility defines the class.
  - Evidence: DefaultChatScreen.svelte:2321 quoted correctly; right-center is a user option (accessibilitySettingsData.ts:58). rg --no-ignore-dot finds writing-mode only there; Tailwind 4.3.3 and @tailwindcss/\* have no writing-mode; styles.css defines no @utility. Label renders horizontal. Not recorded. Visual only.

## SCRIPTS1 (scripts-triggers)

1 kept: 1 P3.

- **`SCRIPTS1-D2-2`** · P3 · confirmed (Opus verifier) · `server/src/lua/runtime.ts:495` · server
  - Any Lua handler error whose text contains "timeout" is reported as timedOut, which every caller treats as a spent budget and ends the job instead of logging the script's failure
  - Trigger: A button/trigger/edit-hook handler raises `error("request failed: " .. r.data)` after `request` hit its 10 s deadline (data "request timeout"): commandRunner/runSetup/scripts.ts end the job with 500 instead of logging and continuing.
  - Evidence: runtime.ts:494-496/:731-733 mark any error containing 'timeout' as timedOut; commandRunner.ts:211, runSetup.ts:493, scripts.ts:157 then end the job. Only real sources: LUA_BUDGET_MESSAGE and the pool's explicit flags. Wider: wasmoon's chunk name (first script line) is part of each error. Unrecorded.

## SCRIPTS2 (scripts-triggers)

5 kept: 5 P3.

- **`SCRIPTS2-D1-5`** · P3 · confirmed (Opus verifier) · `src/lib/SideBars/Scripts/RegexData.svelte:135` · client
  - Deleting a closed regex row runs onClose, so the list's open counter drifts and drag reorder stays off after the next open/close
  - Trigger: Regex list with 3 closed rows: delete row 3 (opened -> -1), open and close row 1 (destroy at 0, no create at -1). Drag reorder no longer works until the list remounts.
  - Evidence: RegexData.svelte:135 `if (!open) onClose()` is inverted (upstream 7fed5813cf). Deleting a closed row with none open sets opened=-1; the next open goes to 0 and destroys the Sortable, the close goes to -1 and skips createStb (RegexList:61-66). Drag stays off until remount. Not recorded.
- **`SCRIPTS2-D1-6`** · P3 · confirmed (Opus verifier) · `src/lib/SideBars/Scripts/RegexData.svelte:207` · client/server
  - Committing an empty Order box writes \<order NaN>; later order edits are dropped and the run sorts with a NaN order
  - Trigger: Custom Flag on, FLAGS open: clear the Order box and blur. changeOrder(parseInt('')) writes '\<order NaN>'; the replace regex never matches it again, so later edits are lost; parseScripts sorts with a NaN comparator.
  - Evidence: NumberInput is type=number and passes the raw change event, so committing an empty box runs changeOrder(NaN) and writes \<order NaN>. The replace pattern -?\\d+ never matches NaN, so later edits are dropped. Server parseScripts sorts with a NaN comparator (it matters only next to ordered scripts). Not recorded.
- **`SCRIPTS2-DG-1`** · P3 · confirmed (Opus verifier) · `src/lib/SideBars/Scripts/TriggerV2List.svelte:2639` · client
  - The v2 editor's scroll save and restore never keeps a position: unbound scroll handlers throw on every scroll event and the mode-change save runs after both lists are torn down
  - Trigger: Open the v2 trigger editor on a long list, scroll the trigger or effect list, open the palette or an effect form, go Back: both lists are at the top. Each scroll event throws (this = the element) and is caught as console.warn.
  - Evidence: Svelte 5.57.1 wraps the handler as handler?.apply(this) with this = the div (events.js:137, :67), so every scroll throws a caught TypeError. The {#if} branch is destroyed inline in batch traverse and bind_this nulls the refs before the queued \$effect saves (batch.js:493-515, :443-444). Lists reset to top.
- **`SCRIPTS2-DG-2`** · P3 · confirmed (Opus verifier) · `src/lib/SideBars/Scripts/RegexData.svelte:159` · client/server
  - Display regex mode/OUT edits re-render the chat before the record save, so rows show the previous scripts' output and nothing re-renders after the save lands
  - Trigger: With a chat open, switch a character regex from disabled to editDisplay (or edit its OUT). The reload sends /api/transform before the 500 ms record save; the server renders the stored old scripts; no re-render follows the save.
  - Evidence: A bump (RegexData:159/178) remounts the rows (Chat.svelte:2114). serverProcessScript sends only chaId and source, with no save wait. The server reads stored revisions, and markKey saves after a 500 ms debounce. The save ack touches only persisted (resourceSync:3498-3512), and no bump follows, so the stale render stays.
- **`SCRIPTS2-DG-3`** · P3 · confirmed (Opus verifier) · `src/lib/SideBars/Scripts/TriggerV2List.svelte:1535` · client/server
  - Index-taking effects default to an empty index that Save accepts and the runtime reads as index 0 (Delete Lorebook By Index removes the first lorebook entry on every run)
  - Trigger: Add Delete Lorebook By Index to a trigger and Save without typing an index (stored index ""). Each run, Number("") = 0 passes the NaN guard and the runtime removes the character's first lorebook entry, persisted.
  - Evidence: The default index is "" (TriggerV2List:1536), and saveEffectEdit never checks fields. In triggers.ts:1799-1809, Number(parse("")) is 0, which passes the NaN/range guard, so writeLore removes entry 0 and patchCharacter saves it. No normalizer or validator exists. It stays P3 because the author must save without the only required field.

## SETTINGS1 (settings-i18n)

6 kept: 6 P3.

- **`SETTINGS1-D1-4`** · P3 · confirmed (Opus verifier) · `src/lib/Setting/Pages/ImageGenerationSettings.svelte:224` · client
  - WaveSpeed model change resets the reference for image-to-image models and keeps it for text-to-image ones, inverse of its comment; t2i requests keep sending images
  - Trigger: WaveSpeed: set reference mode Upload/Character on an i2i model, then pick a t2i model: reference_mode stays, UI hides it, stableDiff.ts:988-1001 still adds body.images. Picking another i2i model clears the upload.
  - Evidence: ImageGenerationSettings.svelte:224 resets only when supportsImageInput (:202, image-to-image), inverse of the :223 comment. The t2i UI hides the controls (:1116) while stableDiff.ts:986-1001 still sends body.images. Not recorded; inherited from 21602f96d. Test :484-501 encodes the current reset.
- **`SETTINGS1-D1-5`** · P3 · confirmed (Opus verifier) · `src/lib/Setting/Pages/ImageGenerationSettings.svelte:503` · client
  - Vibe import stores vibe_data and the vibe model before validating encodings; a malformed file leaves stored config the page template throws on
  - Trigger: NovelAI v4.5 + Vibe: import a .naiv4vibe with version 1/identifier/thumbnail but no encodings (or entries without params). Catch alerts after vibe_data is saved; template :621/:623/:639 dereference undefined on render.
  - Evidence: :503 stores vibe_data before :525/:529 dereference encodings/params; the catch skips the :535-540 init and the server normalizer gives reference_strength_multiple no default; :621/:623/:639 then throw in render. Needs thumbnail truthy. Generation guarded (stableDiff.ts:396).
- **`SETTINGS1-D1-6`** · P3 · confirmed (Opus verifier) · `src/lib/Setting/Pages/ImageGenerationSettings.svelte:206` · client
  - WaveSpeed model sort compares a.name with b.model_id: not sorted by name as commented, and a nameless model fails the whole fetch
  - Trigger: Refresh Models on WaveSpeed: list order is not by name; if the API returns a model with a non-string name, localeCompare throws and the catch reports 'Failed to fetch models' for the whole list.
  - Evidence: :206 compares a.name with b.model_id under the 'sort models by name' comment (:187), so the order is inconsistent unless name==model_id. A nameless model throws, caught at :210-211 for the whole list (that part needs a remote answer). Not recorded; upstream origin.
- **`SETTINGS1-D2-2`** · P3 · confirmed (Opus verifier) · `src/lib/Setting/Pages/MemorySettings.svelte:172` · client
  - HypaV3 ratio-mode max-memory estimate throws for a prompt preset without a template and shows 'Unable to calculate Max Memory Tokens Ratio' (sibling of SETTINGS1-D1-1)
  - Trigger: Prompt preset in legacy mode (promptTemplate null or absent) and the shared HypaV3 preset in ratio mode: open Settings > Memory. tokenizePreset(null) throws in its for-of, and the await block shows only the error line, with no estimate.
  - Evidence: MemorySettings.svelte:172 passes activePreset.promptTemplate (undefined via presetFieldValue, shared/presets.ts:151, or kept null :369; from importPreset presets.svelte.ts:216-219 or upstream import :679) to tokenizePreset, whose for-of (prompt.ts:30) throws; :560 shows only the error label.
- **`SETTINGS1-D2-3`** · P3 · confirmed (Opus verifier) · `docs/structure/settings-i18n.md:93` · client
  - Guide says RemoteHostControls 'sends reload or fallback commands'; no fallback command exists, the fallback is a browser-local preference
  - Trigger: Read settings-i18n Pages: RemoteHostControls sends only reload commands (requestHostReload). remoteSendFallback is a local preference read by remoteSend.ts:495.
  - Evidence: Component sends only requestHostReload (RemoteHostControls.svelte:146); server accepts only reload/send commands (remoteCommands.ts:33,:44); fallback is the local preference remoteSend.ts:33 read at :495. Wording slip from 912e57b9b trimming.
- **`SETTINGS1-D3-1`** · P3 · confirmed (Opus verifier) · `src/lib/Setting/Pages/PromptPresetSettings.svelte:404` · client/server/shared
  - A cleared Bias value box stores null as the entry's bias; nothing checks it before the adapters, so a NovelList send throws (bia\[1\].toString()) and OpenAI-format/NovelAI sends carry null biases (sibling of SETTINGS1-D1-3)
  - Trigger: Settings > Prompt > Others > Bias: clear a row's value box and leave it. NumberInput's plain binding stores \[word, null\]; normalizeFields keeps it; assemble.ts:2245 passes v\[1\]; request.ts:1309 null.toString() throws; openAI/requests.ts:280/290 puts null in logit_bias.
  - Evidence: Plain bind at PromptPresetSettings.svelte:404 plus Svelte to_number('')===null stores \[word,null\]. normalizeFields keeps it (presets.ts:552), assemble.ts:2245 passes v\[1\], and request.ts:1309 bia\[1\].toString() throws on NovelList. OpenAI/NovelAI sends carry null. Not recorded.

## SETTINGS2 (settings-i18n)

4 kept: 4 P3.

- **`SETTINGS2-D1-3`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/setting/botSettingsParamsData.ts:354` · client
  - Comment places modelParameterItems on ModelSettings.svelte; they render in the Connections profile editor
  - Trigger: Comments at :4-5 and :353-356 name the Model page / ModelSettings.svelte; the only renderer is Model/ModelProfileEditor.svelte:115 and search places it on MODEL_PROFILES_SETTINGS_MENU.
  - Evidence: botSettingsParamsData.ts:354 names ModelSettings.svelte, but the items render only in Model/ModelProfileEditor.svelte:115 (Connections, menu 18). The header at :4-5 ('Model page') is accurate because one Model sidebar entry spans menus 1/18/17 (Settings.svelte:124), so only :354 is wrong.
- **`SETTINGS2-D1-4`** · P3 · confirmed (Opus verifier) · `src/ts/setting/customComponents.ts:78` · client
  - "Type-safe" CustomComponentId is string, so a mistyped componentId compiles and renders nothing
  - Trigger: customComponents is annotated Record\<string, Component\<any>>, so keyof is string; SettingItem.componentId accepts any string and SettingCustom silently renders nothing for an unregistered id.
  - Evidence: customComponents.ts:48 annotates Record\<string, Component\<any>>, so as const does not narrow it and CustomComponentId (:81) is string. types.ts:195 accepts any string, and SettingCustom.svelte:11,14 renders nothing for a typo. All 25 current ids are registered. Not recorded.
- **`SETTINGS2-D1-5`** · P3 · confirmed (Opus verifier) · `src/ts/setting/types.ts:223` · client
  - SettingSection doc says only advanced/experimental/developer/legacy groups collapse; Storage, Display and Model sections also do
  - Trigger: storage.owners/details, display.theme.customCSS and model.customModels are collapsible; the guide's Invariants point to this comment for which sections collapse.
  - Evidence: types.ts:222-224 limits collapsible to advanced/experimental/developer/legacy, but storage.owners/details (storageSettingsData.ts:268,274), display.theme.customCSS (displaySettingsData.svelte.ts:582) and model.customModels (modelSettingsData.ts:152) also collapse. settings-i18n.md:282 defers to this comment.
- **`SETTINGS2-D3-2`** · P3 · confirmed (Opus verifier) · `src/ts/setting/botSettingsParamsData.ts:373` · client
  - allBasicParameterItems' order comment omits four items (maxContextOverride, its size, deepseekThinkingType, deepseekReasoningEffort), and basicParameterItems is called always visible though one item is conditional
  - Trigger: Read the comments at botSettingsParamsData.ts:13-15 and :371-374 against the arrays at :16-49 and :375-396.
  - Evidence: botSettingsParamsData.ts:373 Order list lacks maxContextOverride, its size, deepseekThinkingType, deepseekReasoningEffort (array :375-396). :14 says always visible, but :46 is conditional. :376 also calls seedSetting always shown, but it is conditional (:59-60). Not recorded. Comment-only fix.

## SHELL (app-shell, build-test-platforms)

9 kept: 9 P3.

- **`SHELL-D1-1`** · P3 · confirmed (Opus verifier) · `src/ts/hotkey.ts:270` · client
  - The Space focusInput hotkey swallows Space where no composer exists, so a focused native button is not activated
  - Trigger: Home, playground, closed chat, Settings or grid (no .text-input-area): Tab to a button, press Space. focusInput matches (only text entry is excluded), focusQuery finds nothing, but hotkeyRan still calls preventDefault, so Chromium never activates the button.
  - Evidence: hotkey.ts:236/269-272/391-394: focusInput counts as run even when focusQuery finds no .text-input-area (only DefaultChatScreen.svelte:2568). Home, Settings (App.svelte:277-280) and grid get Space default-prevented, so Chromium skips button activation. Enter still works. Not recorded.
- **`SHELL-D1-2`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/hotkey.ts:381` · client/shared
  - Default hotkeys toggleVoice, webcam and popupEditor do nothing, yet the Hotkey settings table lists them as working
  - Trigger: Settings > Hotkeys shows Toggle Voice/Webcam/Popup Editor (activeHotkeys filters only quickSettings). Rebind one and press it: initHotkey's switch has no case (default sets hotKeyRanThisTime=false). shared/hotkeys.ts:80 comment is stale.
  - Evidence: popupEditor IS dispatched by TextAreaInput.svelte:183-195 and TextAreaResizable.svelte:151-163 via hotkeyMatches. Only toggleVoice and webcam are undispatched yet listed (HotkeySettings.svelte:25-27). shared/hotkeys.ts:80 is stale: 9 of 11 below it work. Dropping popupEditor would be wrong.
- **`SHELL-D1-3`** · P3 · confirmed (Opus verifier) · `src/lib/UI/Title.svelte:92` · client/server
  - Seasonal logo images use document-relative paths and break after closing settings over home
  - Trigger: On Dec 19-25 at /, open Settings (URL /settings/model), close it. Title mounts before the router's async traverse back to /, so ./santa.png resolves to /settings/santa.png and the server's client-route fallback returns the HTML index.
  - Evidence: Title.svelte:92,111,122,153 use ./ paths, with no base set. Closing Settings from /settings/model remounts Title before the async navigation.traverseTo (router.svelte.ts:147-157) commits. The img asks for /settings/santa.png, which app.ts:1147 serves as index HTML. Cosmetic and seasonal.
- **`SHELL-D2-1`** · P3 · confirmed (Opus verifier) · `src/ts/hotkey.ts:283` · client
  - The Home hotkey only clears the character selection, so it does nothing on Realm, the playground menu or its tools, and opens the playground menu from the playground chat
  - Trigger: Open /realm or /playground (or a playground tool) and press Ctrl+H: nothing changes and the key is swallowed. From the playground chat, Ctrl+H lands on /playground. The sidebar Home button and the prev/next hotkeys also reset PlaygroundStore and OpenRealmStore.
  - Evidence: hotkey.ts:282-285 only calls selectCharacter(null). Selection listeners never reset PlaygroundStore or OpenRealmStore, while Sidebar Home, the router home route and prev/nextChar do. So Realm and the playground screens stay put, and the playground chat goes to the menu (router.test.ts:550 pins this). Not recorded.
- **`SHELL-D2-2`** · P3 · confirmed (Opus verifier) · `src/ts/bootstrap.ts:295` · client
  - First-boot browser-language matching leaves out Spanish, a shipped and selectable UI locale, so a Spanish browser's fresh store opens in English
  - Trigger: Open a fresh store (didFirstSetup unset) from a browser whose navigator.language is es-ES: applyFirstBootDefaults finds no match because BROWSER_UI_LANGUAGES is de/en/ko/vi, keeps en and sets didFirstSetup, so it never tries again.
  - Evidence: bootstrap.ts:295 lists only de/en/ko/vi, but es ships (lang/index.ts:12) and is selectable (languageSettingsData:41). An es-ES first boot keeps en and sets didFirstSetup. Inherited from the wizard list (1c1a262a8). The quoted guide recipe line is no longer in settings-i18n.md.
- **`SHELL-D2-3`** · P3 · confirmed (Opus verifier) · `src/ts/bootstrap.ts:479` · client
  - Height Mode applies only at boot: the Display setting has no onChange, and a remote ui change re-applies the other display settings but not this one
  - Trigger: Settings > Display > Height Mode: switch Normal to DVH on a phone. --risu-height-size stays unchanged until a reload. updateHeightMode is private to bootstrap.ts, and applyDisplaySettings, run on a remote ui record, leaves it out.
  - Evidence: Private updateHeightMode is called only at bootstrap.ts:156. adv.heightMode has no onChange, and applyDisplaySettings (displayApply.ts:6-11) leaves it out, so neither a local nor a remote change applies before a reload. A fix needs a 'normal' case: the switch has none.
- **`SHELL-D2-4`** · P3 · confirmed (Opus verifier) · `src/lib/UI/Title.svelte:31` · client
  - The mid-autumn logo checks the language code zh, which the UI never stores, so Simplified Chinese (cn) users never see it
  - Trigger: Set the UI language to 中文 (stored as cn) and open home on Sep 16: the plain logo shows. The check is language === "zh-Hant" \|\| language === "zh", and no code path stores zh.
  - Evidence: Title.svelte:31 compares to 'zh', but the UI codes are cn/zh-Hant: no writer stores 'zh', and upstream already used cn when e6cf4aa27 added the variant. So cn users never see the mid-autumn logo. Cosmetic. Not recorded.
- **`SHELL-D3-1`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/hotkey.ts:535` · client
  - The previous/next character hotkeys step onto trashed characters and the playground's §playground "assistant" character, which the sidebar, home and the catalog all leave out
  - Trigger: Open the playground chat once (creates §playground "assistant") or trash a character; on a character adjacent by name press Ctrl+\] or Ctrl+\[: the hidden playground chat (PlaygroundStore 0) or the trashed character opens, though no list shows either.
  - Evidence: Trash half holds: hotkey.ts:533-538 drops only groups, selection.svelte.ts:163-171 admits trashed ids. Playground half fails: catalog active view lists §playground (characterCatalog.ts:53-61, GridCatalog.svelte:58-66). Matches upstream; no guide says hotkeys skip trash.
- **`SHELL-DG-2`** · P3 · confirmed (Opus verifier) · `server/src/buildInfo.ts:84` · server/client
  - In a built image the server identity is the unverified RISU_BUILD_COMMIT; the Caddy compose file feeds it from .env without RISU_BUILD_DIRTY, so a stale value keeps the normalization stamp and build id across an upgrade
  - Trigger: Compose operator sets RISU_BUILD_COMMIT in deploy/.env as its comment asks, later git pull && docker compose up --build. Same stamp: resourceStore.ts:1269 skips normalizeStoredRecords; hello.build equals the old tab's id, so no server-update notice.
  - Evidence: Traced: compose.caddy.yml:6-8 passes hand-set RISU_BUILD_COMMIT, no DIRTY; runtime has no .git, so buildInfo.ts:84 uses dist/build-info.json; resourceStore.ts:1268-1271 skips the pass on equal stamp; serverUpdateNotice.ts:16 matches. Needs a literal operator value; better anchor is the compose file.

## SM1 (structured-memory, structured-memory/page-updates, structured-memory/pages, structured-memory/writer)

5 kept: 5 P3.

- **`SM1-D1-1`** · P3 · confirmed (Opus verifier) · `docs/structure/structured-memory/page-updates.md:259` · server
  - The page-updates guide says a manual compaction's edit entry lasts until a 60-entry history drops it; the bound is 80 entries, with the newest 2 per heading protected
  - Trigger: Read the Limitation, then compare it with pageHistoryEntries: 80 (shared/structuredMemory.ts:415) and prunePageHistory's two-per-target protection (pages.ts:715-756). records.md:229 already says 80. The entry also keeps the whole prior body, not a word diff.
  - Evidence: page-updates.md:259 says a 60-entry history. The code bound is pageHistoryEntries 80 (shared/structuredMemory.ts:415), and prunePageHistory (pages.ts:715) keeps the newest 2 entries per heading. The 80 came in f8291e9f8 after this sentence (82fa49f7c), and records.md:229 states it correctly. Not recorded anywhere.
- **`SM1-D1-2`** · P3 · confirmed (Opus verifier) · `server/src/data/memoryStore.ts:2327` · server
  - The snapshot walk does not refuse duplicate memory_run_rollups chatSeq rows, so a crafted backup hits a SQLite UNIQUE failure in the staging sink instead of a ResourceValidationError
  - Trigger: Restore a backup whose memory_run_rollups table has no primary key and holds two valid rows for one chat. The walk passes both rows, the second INSERT at :2458 throws a constraint error, and the restore answers as an internal failure, against the contract at :2297-2299.
  - Evidence: The rollup walk (memoryStore.ts:2323-2366) has no duplicate-chatSeq check, and snapshotTableGroup checks only column names. A crafted table without a primary key gives a UNIQUE failure at staging INSERT :2458, which validateWorker marks known:false and backups.ts:927 rethrows as a 500 instead of a 400. Nothing is installed.
- **`SM1-D2-1`** · P3 · confirmed (Opus verifier) · `server/src/prompt/memory/structured/importPackage.ts:309` · server
  - parseMemoryPackage's doc says any file other than a page, timeline.md or threads.md is unknownFile and only those two can be newerVersion; facts.md is read and can be newerVersion
  - Trigger: Read the doc at importPackage.ts:307-315 against :46 and :350-366: facts.md is matched as FACTS, admitted as facts records, and refused as newerVersion when newer. The pages guide already describes facts.md correctly.
  - Evidence: importPackage.ts:308-311 names only pages, timeline.md and threads.md, but :350-351 reads facts.md before the unknownFile fallback (:357-358) and :362-363 refuses a newer facts.md as newerVersion. Not recorded in backlog or audits. The guides are correct and only the comment is stale (since 7de7717a5).
- **`SM1-D3-1`** · P3 · confirmed (Opus verifier) · `docs/structure/structured-memory/store.md:87` · server
  - The store guide says MEMORY_TABLE_COLUMNS lists memory_facts (it lists memory_state instead) and names a checkHealth reader that exists nowhere in the source
  - Trigger: Read store.md:87-91 against memoryStore.ts:256-262. The constant has no memory_facts entry, because walkMemoryFacts (:2269) checks facts as their own group. checkHealth matches nothing in server/shared/src; the reader is readHealth (:1802). The note also omits the \$.entries scan.
  - Evidence: memoryStore.ts:256-262 lists memory_state+pages/events/threads/runs, no memory_facts (facts inline at :2269, optional group). checkHealth absent from server/shared/src; reader is readHealth :1802; \$.entries also scanned (:1403-1419). Not in backlog/audits; SRVRES1-DG-1 verdict notes it only as an aside.
- **`SM1-DG-2`** · P3 · confirmed, narrower (Opus verifier) · `server/src/data/memoryStore.ts:1391` · server
  - Health SQL dereferences every sections element with ->> and no element-type guard (entries have one), so one natively restored page whose sections holds a string fails the whole /health batch and that chat's panel read
  - Trigger: Import a backup whose memory_pages row has sections:\["x"\]; the chat list's POST /api/memory/structured/health (or that chat's panel GET) runs countSectionFlags, whose ->> on the text element raises 'malformed JSON' and answers 500 for the batch.
  - Evidence: memoryStore.ts:1390-1394 and :1413/:1415 run ->> on json_each elements with no type='object' guard (entries have one, test entries.test.ts:190); checkMemoryRow admits any sections. Narrower: the client batch is open chat plus pinned SM chats, sent whole only on first read and tab return.

## SM2 (structured-memory, structured-memory/page-updates, structured-memory/rebuild, structured-memory/threads, structured-memory/writer)

2 kept: 2 P3.

- **`SM2-D1-3`** · P3 · confirmed (Opus verifier) · `server/src/prompt/memory/structured/pages.ts:2128` · client/server
  - A merge remaps other pages' relationship targets but not their relationshipBefore history, so a later revert reconnects the relationship to the trashed source page
  - Trigger: Page P has relationship R1 to page S. The owner merges S into T: R1 now targets T, but P's history snapshots still name S. Reverting a writer change of R1 restores target S, which is now the trashed source.
  - Evidence: pages.ts:2104-2134 remaps live rel.target and entryBefore only; merge adds no entry on other pages, so the pre-merge writer entry stays newest and revertChange (1446,1450,1287) restores before.target = trashed source. No route/store target check. Revert offered in history list and Evidence-missing flow. Not recorded.
- **`SM2-D2-3`** · P3 · confirmed (Opus verifier) · `server/src/prompt/memory/structured/pages.ts:2117` · client/server
  - A merge joins another page's relationships to source and target with no history entry, so an older writer change of the kept relationship can be reverted over the join
  - Trigger: Alice has writer relationships to Bob and Robert; merge Robert into Bob joins them on Alice with no merge entry; Revert on Alice-to-Bob's older writer change is not refused superseded and replaces the joined standing, dropping Robert's half.
  - Evidence: pages.ts:2117 joins into the kept id with no history entry on the other page (merged page gets merge entries at :2006/:2020). revertChange's later check (:1383-1386, key rel:\<id>) passes, and :1443-1455 restores the pre-merge standing or drops a created one. Contradicts the comment at :68-71. Not recorded; distinct from SM2-D1-3.

## SM3 (structured-memory, structured-memory/threads, structured-memory/writer)

7 kept: 7 P3.

- **`SM3-D1-1`** · P3 · confirmed (Opus verifier) · `server/src/routes/structuredMemory.ts:2711` · client/server
  - Adopt route's 'already has records' check ignores facts that adoptionHold counts; adoptionHold comment claims they cannot drift
  - Trigger: Chat whose only records are facts (e.g. restored from a chat file) with adoptable HypaV3 summaries: writer/contents treat it as not held (adoptable 0), but POST /adopt still writes adopted events beside the facts.
  - Evidence: Adopt route structuredMemory.ts:2711 tests pages/events/threads; adoptionHold writer.ts:363 adds facts (7de7717a5 updated only one side); comment writer.ts:353-360 claims no drift. Facts-only state reachable by restore (2432-2439); stale tab or direct POST then adopts. Not recorded.
- **`SM3-D1-2`** · P3 · confirmed (Opus verifier) · `server/src/prompt/memory/structured/retrieve.ts:1228` · server
  - prepareRetrieval doc describes an event-knowledge join by whitespace-collapsed fact text that the code does not do
  - Trigger: Read retrieve.ts:1227-1242; pageKnowledge/unawareFacts (705-773) read MemoryFact rows (subjectPageId, holders, visibility) and nothing reads event.knowledge or joins by text.
  - Evidence: retrieve.ts:1227-1242 describes event knowledge joined by whitespace-collapsed text and no subject field; code reads MemoryFact rows (:1343) ranked by subjectPageId/holders in pageKnowledge/unawareFacts (:705-773); no join exists. Unrecorded.
- **`SM3-D1-3`** · P3 · confirmed (Opus verifier) · `server/src/routes/structuredMemory.ts:860` · server
  - Route header omits facts in /find (both modes) and /clear, and relationship/entry hits in /find
  - Trigger: Header 858-866 and 1061 vs code: find reads facts (1613, 1622, 1639) and page relationship/entry hits (581-627); clear removes facts (2904). Facts landed 2026-12-07, after the recorded stale-comment audits.
  - Evidence: Header :858-866/:1061 omits facts; /find reads facts in both modes (:1610-1614, :1639), page hits add relationship/entry hits (:581-627), /clear removes facts (:2904). 12-02/12-05 stale-comment entries cover other header gaps only.
- **`SM3-D2-1`** · P3 · confirmed (Opus verifier) · `server/src/routes/structuredMemory.ts:1013` · server
  - Route header says a facts-only source inherits nothing, lists /restore without facts, and omits /facts, /relationship-standings and the fact edits (sibling of SM3-D1-3)
  - Trigger: Read the header against the code. Inherit with a facts-only source runs inheritedRecords and answers inherited:true (:2364, :2392). /restore validates and writes facts (restore.ts:412, :2432-2438). /edits handles 7 fact edits (:1986-2023). /facts (:1726) and /relationship-standings (:1526) have no bullet.
  - Evidence: Header :1012-1014 says a source with no page/event/thread answers false; code :2364/:2392 counts facts and inherit.ts:494-501 lets them cross. Restore :1017, edits :919-947 omit facts; /facts (:1726), /relationship-standings (:1526) lack bullets. Not recorded.
- **`SM3-D3-1`** · P3 · confirmed (Opus verifier) · `server/src/prompt/memory/structured/writer.ts:1579` · client/server
  - A live historical window applies its knowledge to live facts (applyEventFacts), replacing an uncorrected fact's quote, grade, subject and wording, although a historical run must leave current state alone and backfilledFacts keeps live wording
  - Trigger: Record W1 (fact F), later windows reuse F with new wording; edit a W1 message; the automatic re-record runs historical (historicalWindow); the model reuses F's id with W1 wording/quote; the closing write overwrites F and bumps updatedAt.
  - Evidence: writer.ts:1576-1589 runs applyEventFacts with no historical check (historicalAnalysis :1204 strips threads/scene only); facts.ts:115-125 overwrites quote/grade/updatedAt, wording/subject if uncorrected. backfilledFacts (rebuild.ts:664, same 7de7717a5) keeps live wording. Unrecorded.
- **`SM3-D3-2`** · P3 · confirmed (Opus verifier) · `server/src/routes/structuredMemory.ts:2592` · client/server
  - Held promotion cites the candidate's lastEventId even when that event is retracted and writes the page without flagUnsupportedSections, so its only-retracted evidence is not flagged unsupported
  - Trigger: Writer leaves held candidate H with lastEventId E; person retracts E (or deletes a message E cites); Held tab Promote on H; the new page's section has provenance \[E\] and no unsupported flag; health and panel flag counts miss it.
  - Evidence: structuredMemory.ts:2592 finds lastEventId in contents.events incl. retracted; promoteHeldCandidate cites it; write at :2603 skips flagUnsupportedSections (unlike :2303, :2509). Re-record retracts old event (reconcile.ts:501), lastEventId never updated. Flag-only effect.
- **`SM3-D3-3`** · P3 · confirmed (Opus verifier) · `server/src/routes/structuredMemory.ts:895` · server
  - Route header says contents and health charge live pages, events and runs against MEMORY_HEALTH_ROUND_BYTES; sumChatHealthBytes also charges facts (sibling of SM3-D1-3/SM3-D2-1)
  - Trigger: Read the header at :810-812 and :895-896 against memoryStore.ts:1420-1426: a chat whose facts push it over the budget answers unavailable for a reason the header does not name.
  - Evidence: Header :810-812 and :895-896 name pages, events, runs; sumChatHealthBytes (memoryStore.ts:1420-1426) also sums memory_facts, used by readHealth for both routes. Store copy only Noted in SM1-D-r1; distinct bullet from SM3-D1-3/D2-1.

## SM4 (structured-memory, structured-memory/panel, structured-memory/threads)

8 kept: 8 P3.

- **`SM4-D1-2`** · P3 · confirmed (Opus verifier) · `src/lib/ChatScreens/MemoryReceiptLine.svelte:70` · client
  - In a detached older window the receipt line treats the last held reply as the chat's newest, showing working/no-receipt and Record now on an old row
  - Trigger: Jump to an old part of a long chat whose replies predate receipts; the last held reply shows 'no receipt yet' (or 'working' while a task runs) with Record now, though the transcript's newest reply is elsewhere.
  - Evidence: A jump installs an older slice (loadChatWindow merge=false, hasNewer; DefaultChatScreen:830-837). Receipt line :70 takes the slice's last reply as newest, with no hasNewer guard at Chat.svelte:1945. noOutcomeView then shows working/none plus Record now. Chats.svelte:91 and the panel (:454) do guard. Not recorded.
- **`SM4-D1-3`** · P3 · confirmed (Opus verifier) · `shared/structuredMemory.ts:1393` · shared
  - patchBatchEvents field comment says default 1; normalizer, writer guide and tests use 3
  - Trigger: Read the comment at :1393 against integerIn(source.patchBatchEvents, 3, 1, 10) at :3043 and writer.md:304.
  - Evidence: structuredMemory.ts:1393 says default 1, but the normalizer at :3043 uses 3, as do writer.md:304 and normalizeCollections.test.ts:638. Commit 1bb340a4c changed the default and left the comment from 309e3989c. TOK2-2 recorded the old default, not the stale comment.
- **`SM4-D2-1`** · P3 · confirmed (Opus verifier) · `shared/structuredMemory.ts:2060` · shared
  - Page-tool create and sectionAdd contract comments say a character takes any CHARACTER_SECTION_SLOTS key / any fixed slot but relationships; the server accepts only the type's standard prose slots
  - Trigger: Read the StructuredMemoryPageTool comment (:2060) or StructuredMemoryEdit comment (:1923-1924) and send a character create or sectionAdd with heading goals/condition/inventory; parseMemoryPageTool (pages.ts:1543-1547) and addSection (edits.ts:690-691) refuse anything but isPageProseSlot.
  - Evidence: Comments at structuredMemory.ts:2060 and :1923-1924 allow any CHARACTER_SECTION_SLOTS key or any fixed slot except relationships. The server allows only the type's prose slots (pages.ts:1543-1547, edits.ts:690-691), and guides state the right rule. Nothing records it. Stale since before 65bfaee90.
- **`SM4-D3-1`** · P3 · confirmed (Opus verifier) · `shared/structuredMemory.ts:1909` · shared
  - Find-round and find-hit contract comments name only pages, events and threads; the /find route also walks every fact in both modes and answers kind "fact" hits
  - Trigger: Read StructuredMemoryFindRound (:1908-1911) and StructuredMemoryFindHit (:1873-1876) comments vs server/src/routes/structuredMemory.ts:1610-1623 (facts appended to both walks) and findFactHits :685-722. Comments predate facts (7de7717a5, 2026-12-07).
  - Evidence: Comments at shared/structuredMemory.ts:1874-1875 and :1909-1910 omit facts; /find reads facts in both modes (routes/structuredMemory.ts:1613), lists them last (:1622) and answers findFactHits kind "fact" (:1639-1640, :704-707). Not recorded.
- **`SM4-D3-2`** · P3 · confirmed (Opus verifier) · `shared/structuredMemory.ts:1620` · shared
  - Clear, inherit and chat-file-entry contract comments say a chat with no page, event or thread answers false or has no entry; facts (and held candidates for clear) count
  - Trigger: Clear route :2900-2913 sets cleared from facts and heldCandidates too; inherit :2364/:2392 and inherit.ts:494-501 carry facts-only sources; exportChatMemory (structuredMemory.svelte.ts:2484,2494) writes an entry for a facts-only chat. Siblings :2119, :2193.
  - Evidence: Clear counts facts and heldCandidates (routes :2904-2912); inherit refuses only when facts also empty (:2364) and counts crossed facts (:2392, inherit.ts:494-501); exportChatMemory makes an entry for facts-only chats (svelte.ts:2484,2494). Not recorded.
- **`SM4-D3-3`** · P3 · confirmed (Opus verifier) · `shared/structuredMemory.ts:2328` · shared
  - itemTag comment says a valid resource id can hold lone surrogates; isValidResourceId refuses them and stored message ids pass it
  - Trigger: shared/resources.ts:92-101 refuses lone surrogates (since 46d63674c, 2026-09-29); server/src/data/chats.ts:199-200,236-237 validates message ids on every write, so encodeURIComponent cannot throw on any manifest id.
  - Evidence: isValidResourceId refuses lone surrogates (shared/resources.ts:85,100). itemTag ids are record ids checked at memoryStore.ts:393/:2241, message ids checked at chats.ts:199/:236, or ".". Only a test id carries \\ud800, so the stated reason is false.
- **`SM4-DG-2`** · P3 · confirmed (Opus verifier) · `shared/structuredMemory.ts:3202` · client/server/shared
  - structuredMemoryInstructionsOverride cuts owner instructions with a UTF-16 slice(0, 2000). When an astral character spans the cut, a lone high surrogate lands in every writer prompt, and strict providers refuse such a JSON body
  - Trigger: Import a card (or type in Settings) whose structuredMemoryInstructions run past 2,000 units, with an emoji at units 1999-2000. Every analysis, patch and compact prompt then carries an unpaired \\udXXX escape. On providers that refuse it, the writer fails and pauses
  - Evidence: shared/structuredMemory.ts:3202 cuts with a raw slice(0,2000), while the clampText imported at :2 and used at prompts.ts:435 and :498 drops a split high surrogate. Card import and Settings store any length. withOwnerInstructions only trims, and anthropic.ts:386 sends the body through JSON.stringify. Provider refusal is an outside fact.
- **`SM4-DG-3`** · P3 · confirmed (Opus verifier) · `shared/structuredMemory.ts:495` · shared
  - MemoryAnchoredSource.hash comment describes the version-1 preimage (SHA-256 of role and data). New hashes are v3: prefixed and digest role, memorySourceText(data) and the speaker
  - Trigger: Read the field comment against memorySourceHashVersion/memorySourceHashFields (:2725-2750) and both hashers (memoryStore.ts:2503-2515, structuredMemory.svelte.ts:2995-3008)
  - Evidence: The comment at :495 describes the v1 preimage. New hashes are v3 (memorySourceHashVersion :2725-2730): the digest of \[role, memorySourceText(data), speaker\] with a v3: prefix (:2737-2755). The server and tab hasher comments state this correctly. Not recorded anywhere; the line is unchanged since e6f7343030.

## SM5 (structured-memory, structured-memory/panel, structured-memory/threads)

2 kept: 2 P3.

- **`SM5-D1-1`** · P3 · confirmed (Opus verifier) · `docs/structure/structured-memory/panel.md:54` · client
  - Panel guide says a panel target can name Held and omits Timeline; the parenthetical fuses the beginContentsRead tab list into the target sentence
  - Trigger: Read panel.md 'The memory panel': it lists Pages, Facts, Relationships, Threads, Held as tabs takeMemoryPanelTarget can name; MemoryPanelTarget (structuredMemory.svelte.ts:2808) names timeline/pages/threads/relationships/facts, never held.
  - Evidence: panel.md:54-55 lists Held and omits Timeline as targets. MemoryPanelTarget (structuredMemory.svelte.ts:2808-2812) allows timeline/pages/threads/relationships/facts only. Commit 7de7717a5 merged this with the separate beginContentsRead sentence. Not recorded anywhere.
- **`SM5-D1-2`** · P3 · confirmed (Opus verifier) · `src/lib/Others/StructuredMemory/PagesTab.svelte:185` · client
  - Pages header comment says lorebook export needs the chat loaded and nothing else, but the button is disabled under readOnly
  - Trigger: Comment at PagesTab.svelte:184-185 vs the export Button disabled={readOnly} at :3168 and exportToLore's own doc at :2170-2171 ('readOnly only disables the button').
  - Evidence: PagesTab.svelte:184-185 says export needs the chat loaded and nothing else. The button's only render (:3168) is disabled={readOnly}, and the function doc at :2170-2171 says so. Small impact, but the header is wrong and unrecorded.

## SM6 (structured-memory, structured-memory/panel)

8 kept: 8 P3.

- **`SM6-D1-1`** · P3 · confirmed (Opus verifier) · `src/ts/process/structuredMemory.svelte.ts:176` · client
  - Module header says Timeline Read reads stories through readStructuredMemoryStory; Timeline uses readStructuredMemoryStoryByIds and the former has no product caller
  - Trigger: Read the header at :176 and follow it: TimelineTab.svelte:480 calls readStructuredMemoryStoryByIds; readStructuredMemoryStory (:2184) is called only from structuredMemory.test.ts.
  - Evidence: Header at structuredMemory.svelte.ts:176 names readStructuredMemoryStory for Timeline Read; TimelineTab.svelte:480 calls readStructuredMemoryStoryByIds. rg (--no-ignore-dot) finds the former only in structuredMemory.test.ts. Not recorded in backlog or audits. Only the name is stale.
- **`SM6-D1-2`** · P3 · confirmed (Opus verifier) · `src/ts/process/structuredMemory.svelte.ts:2750` · client
  - Package and export comments list timeline, threads and pages ("all three record kinds") but the zip also writes facts.md and both reads fetch facts
  - Trigger: Compare the comments at :155-157, :2406-2407 and :2750 with zipPackage (:2735-2739 writes facts.md) and the facts reads at :2441 and :2763.
  - Evidence: zipPackage writes facts.md (:2738), buildStructuredMemoryPackage reads /facts at the package revision (:2763), readStructuredMemoryFile reads and returns facts (:2441,:2450). The comments at :155-157, :2406-2407 and :2746-2751 leave facts out. Not recorded.
- **`SM6-D2-1`** · P3 · confirmed (Opus verifier) · `src/ts/process/structuredMemory.svelte.ts:1830` · client/server
  - clearStructuredMemory's comment lists what the clear removes without facts or held candidates; Timeline's header (TimelineTab.svelte:87-88) and panel.md:126 list search hits without fact hits (sibling of SM6-D1-2)
  - Trigger: Read the comment: the clear route also removes facts and empties heldCandidates (server routes/structuredMemory.ts:2904, :2911, :2921); Timeline renders and opens fact hits (TimelineTab.svelte:1272, :1281-1282).
  - Evidence: Comment at structuredMemory.svelte.ts:1830 lists pages/events/threads; route :2900-2921 also removes facts and empties heldCandidates (facts added in 7de7717a5 after the 11-27 fix). TimelineTab:87-88 and panel.md:126 omit fact hits, which open Facts (TimelineTab:1281, PagesTab:4155).
- **`SM6-D2-2`** · P3 · confirmed (Opus verifier) · `src/ts/process/structuredMemory.svelte.ts:178` · client
  - Module header (and readThreads' comment at :2018) say readThreads collects every thread for reminder reads; the reminder read names at most 20 ids (sibling of SM6-D1-1)
  - Trigger: readMemoryQuietThreads calls readThreads(ref, { ids }) with quietThreads.slice(0, 20) (chatStatus.svelte.ts:451-454); with ids the read fetches only those threads (:2027, server requestedIds(c, 20)).
  - Evidence: Header :178-179 and :2018 say readThreads reads every thread for reminders; the only reminder caller chatStatus.svelte.ts:451-454 passes at most 20 ids, read by ?ids= with maxRounds ids.length (:2027,:2039), server cap 20 (:1707). Guide threads.md:60 is already correct.
- **`SM6-D3-1`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/process/structuredMemory.svelte.ts:2285` · client/server
  - A page lookup sets `more` when only its fact hits pass the 200 cap, so Pages' Records says "Showing latest 200 events." with every naming event listed; header and function comment say `more` reports cut events only
  - Trigger: Character page named as subject/holder by 201+ facts and by \<=200 events: open panel > Pages > page > Records. All naming events list, yet PagesTab.svelte:3320 shows eventsMore because findStructuredMemory counts fact hits into `more`.
  - Evidence: structuredMemory.svelte.ts:2283-2285 sets `more` from fact hits too; the only consumer, PagesTab:3320, shows 'Showing latest 200 events.' Narrower: needs 201-256 of max 256 facts (shared:330) naming the page with \<=200 events; header ':182' is not wrong, only the :2251 comment is.
- **`SM6-DG-1`** · P3 · confirmed (Opus verifier) · `src/ts/process/structuredMemory.svelte.ts:3618` · client/server
  - Pages history shows a merge or split entry's diff against a later state once history pruning has dropped the changes between them
  - Trigger: Merge a page into a character page; later writer runs change a merged heading 3+ times and the page passes 80 history entries. prunePageHistory keeps the old merge blocker plus the newest 2, so the merge row diffs against a later before.
  - Evidence: structuredMemory.svelte.ts:3618 takes the after-state from the next kept entry. pages.ts:726-752 keeps each target's newest 2 entries plus an old merge/split (732-735) and drops the changes between them, so the merge row's diff (PagesTab.svelte:2871-2911) includes those dropped changes. Display only, not recorded.
- **`SM6-DG-2`** · P3 · confirmed (Opus verifier) · `src/ts/process/structuredMemory.svelte.ts:4170` · client/server
  - The chapter press's usage-log alert shows the server's English warning although the translated memoryTasks.countedReasons.usageLogFailed(count) exists
  - Trigger: In a non-English UI, press Make chapters or Remake in Timeline while the chapter run log append fails; memoryChaptersResultView alerts the server-built English warning (or an English fallback) instead of the localized text.
  - Evidence: The alert at 4168-4177 shows the server's English warning (chapters.ts:56-63) or an English literal. The translated countedReasons.usageLogFailed(count) exists (en.ts:3136, ko.ts:3014), and writer.md:104 says the detached path uses it in place of the server English. Append failure is rare. Not recorded.
- **`SM6-DG-3`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/process/structuredMemory.svelte.ts:2883` · client
  - Client-authored English detail texts (transcript gate incompleteDetail, memory read/write deadline texts, 'Unexpected answer') reach the panel inside localized templates, against U2
  - Trigger: Open the memory panel in a Korean UI while local writes keep the chat windowed: chatLoadFailed shows 'The complete chat is waiting for local writes to settle'; a timed-out contents read shows 'The memory read timed out'.
  - Evidence: Remains: the deadline texts (384, 1439, 2418) and incompleteDetail (2883), client state texts shown in localized templates, while sibling chatEdits.ts:77 uses language.chatLoadTimedOut. 'Unexpected answer' (405) drops out: it fills the raw error-detail slot the app-wide errorText pattern uses. chatStore.svelte.ts:9650 throws 2883's text too.

## SRVRES1 (server-resources)

5 kept: 5 P3.

- **`SRVRES1-D1-1`** · P3 · confirmed, narrower (Opus verifier) · `server/src/data/chatStore.ts:4845` · server
  - Comments name copyStagedChats as the only chats.meta writer besides writeChatMeta (and say an idle open writes nothing), but openChatSchema's interrupted-reroll recovery also rewrites chats.meta, a message row and the revision
  - Trigger: Compare chatStore.ts:4844-4846, 2262-2266 and 1553-1556 with chatStore.ts:1594-1602: openChatSchema runs `UPDATE chats SET meta = ?, revision = revision + 1` (and a messages UPDATE) at open, a chats.meta writer outside writeChatMeta that the comments and the guide's Invariants pointer omit.
  - Evidence: copyStagedChats (chatStore.ts:4844-4845) wrongly claims exclusivity; openChatSchema:1599 writes chats.meta and its docstring omits it. The writeChatMeta half is recorded in structure-audit-2026-12-02/stale-comments.md:321-323. The 'writes nothing' sentence holds: the bump forces a rebuild.
- **`SRVRES1-D3-1`** · P3 · confirmed (Opus verifier) · `server/src/data/kinds.ts:158` · server
  - DEFAULT_RESOURCE_KINDS comment says plain record kinds return input unchanged except presets, but the characters kind returns a new object with defaults filled and oaiTTSConfig.apiKey dropped
  - Trigger: Read kinds.ts:157-162 against kinds.ts:223-230 -> normalize/characters.ts:26-27 -> shared/characters.ts normalizeCharacter (fills missing defaults, rebuilds group talk lists, drops oaiTTSConfig.apiKey).
  - Evidence: kinds.ts:158 says plain kinds return input unchanged except presets; characters kind (kinds.ts:223-230) returns normalizeCharacter's new object (shared/characters.ts:186-223: defaults filled, oaiTTSConfig.apiKey dropped). Other plain kinds do return input. Not recorded.
- **`SRVRES1-D3-2`** · P3 · confirmed (Opus verifier) · `server/src/data/chatStore.ts:140` · server
  - chatGroups comment (and refusedByLock's at 2442) names a delete op as a chat deletion path; since Chat Trash every delete op is refused with useTrash and the real permanent delete (deleteChat) is not named
  - Trigger: Read chatStore.ts:137-146 and 2441-2445 against 2848-2850 (any group whose first op is delete conflicts with useTrash) and lockedTargets 1512-1539 (chat=true only for replace); comments predate 4b8e45126.
  - Evidence: chatStore.ts:2848-2850 refuses every delete-op group (useTrash); no other delete-op apply path; lockedTargets sets chat only for replace. Chat Trash commit 4b8e45126 removed the apply case but left comments at :140 and :2442. Guide is correct; not recorded.
- **`SRVRES1-DG-1`** · P3 · confirmed (Opus verifier) · `server/src/data/chatStore.ts:204` · server
  - MEMORY_TABLES_SQL comment omits memory_facts and calls the memory tables one all-or-none snapshot group, but facts are a separate optional group
  - Trigger: Read chatStore.ts:194-206 beside walkMemorySnapshot (memoryStore.ts:2369-2400): the SQL creates memory_facts and the walk checks it as its own optional group, so a snapshot with the core tables but no memory_facts restores, contrary to the comment.
  - Evidence: chatStore.ts:194-206 names four record tables and an all-or-none group, but the SQL creates memory_facts (:243-250). MEMORY_TABLE_COLUMNS (memoryStore.ts:256-262) omits it, and walkMemoryFacts (:2262-2270) checks it as its own optional group. Not recorded.
- **`SRVRES1-DG-2`** · P3 · confirmed (Opus verifier) · `server/src/data/checkpointStore.ts:542` · client/server
  - Checkpoint load deletes chat-metadata keys outside CHECKPOINT_CHAT_FIELDS, and the safety checkpoint does not hold them either
  - Trigger: A plugin sets a top-level chat key via setChatToIndex (or an upstream import keeps onboardingDone); the owner loads any checkpoint of that chat: compose builds the chat only from CHECKPOINT_CHAT_FIELDS, the replace deletes the key, and the safety checkpoint lacks it.
  - Evidence: compose (checkpointStore.ts:541-570) keeps only CHECKPOINT_CHAT_FIELDS keys, and the replace op (chatStore.ts:3000-3023) writes the whole meta. Plugin- or upstream-written keys that normalizeChatMeta keeps are deleted, and stage (:374-386) never captures them. Not recorded. No reader, so P3.

## SRVRES2A (server-resources)

5 kept: 5 P3.

- **`SRVRES2A-D1-1`** · P3 · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:1018` · server
  - createResourceStore header says only backupTo is async, chat tables come later, a stamped open only deletes retired kinds, and every write runs its normalizer; none holds
  - Trigger: Comment only: searchMessages (:4166) is async; chat tables exist; a stamped open also runs migrateCharacterTts (:1267) and openChatSchema; pruneOwnedStorage (:2466) writes pluginStorage without its normalizer.
  - Evidence: All four header claims fail: searchMessages is async (:4166, yields at :4336); chat tables exist (chatStore.ts:81,1559); migrateCharacterTts runs on every open incl. stamped (:1267); pruneOwnedStorage writes pluginStorage raw (:2466). Harmless today. Not recorded.
- **`SRVRES2A-D1-2`** · P3 · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:891` · server
  - writeValidatedStore header says revisions stay as stored and no singleton is created, but the TTS conversion bumps revisions and can add credentials/llmSecrets rows
  - Trigger: Comment only: walkSnapshotFile stages TTS-rewritten rows with nextRevision(row.revision, 1) (:794) and adds missing credentials/llmSecrets singletons at revision 1 (:799-808).
  - Evidence: Walk stages TTS-rewritten rows at nextRevision (:794) and adds absent credentials/llmSecrets singletons at revision 1 (:799-808; characterTtsCredentials.ts:35-36) before replaceAll; header :890-892 says revisions stay and no singleton is created.
- **`SRVRES2A-D1-3`** · P3 · confirmed (Opus verifier) · `docs/structure/server-resources.md:109` · server
  - Guide says the credential routes set no-store on success; the routes set nothing and the app marks every credential answer, refusals included
  - Trigger: Guide only: llmSecrets.ts sets no Cache-Control; app.ts:942/:992/:1054-1058 marks all credential answers (400/409/412/413/429/503 too) no-store.
  - Evidence: llmSecrets.ts sets no Cache-Control; app.ts:942,992-994,1054-1058 marks every credential answer no-store, refusals/429/413 included. Guide line 109 was not updated after the 12-06 wide-review fix; self-host-server.md:196 is correct.
- **`SRVRES2A-D2-1`** · P3 · confirmed, narrower (Opus verifier) · `server/src/data/resourceStore.ts:685` · server
  - walkSnapshotFile/writeValidatedStore headers say the walk holds only ids and row text only while checking, but the TTS prefilter loads and parses every character row containing "apiKey" or \\u at once
  - Trigger: Restore or upstream-export a snapshot whose characters contain a literal backslash-u (e.g. regex \[　\\s\], stored as \\\\u): characterTtsRewrites (:649-663) .all()-loads and JSON.parses every such row before the walk (:737), contradicting :685 and :903.
  - Evidence: :685 'ids, never a table' is false: the prefilter (:649-663) loads and parses at once every character row with \\u or "apiKey", more than the legacy rows :697 names. Overstated: those rows are freed before the walk. Only converted legacy records stay (:737), and :903-904 leaves them out.
- **`SRVRES2A-D3-2`** · P3 · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:317` · server
  - nextRevision header says every resource, chat and chat-order counter increment goes through it; the open-time reroll recovery bumps a chat revision in SQL without it
  - Trigger: Comment vs code: chatStore.ts:1599 `UPDATE chats SET meta = ?, revision = revision + 1` at every open skips nextRevision, so a crafted chat counter plus an interrupted in-place reroll can commit 2^53.
  - Evidence: The resourceStore.ts:316-317 header says every resource/chat/order increment goes through nextRevision. chatStore.ts:1599 (reroll recovery at open, resourceStore.ts:1274) runs revision = revision + 1 with no guard. Every other SQL revision bump calls nextRevision first. Not recorded anywhere.

## SRVRES2B (server-resources)

3 kept: 3 P3.

- **`SRVRES2B-D1-1`** · P3 · confirmed, narrower (Opus verifier) · `server/src/data/resourceStore.ts:2820` · server
  - readAssetReferenceText's header says the lifecycle passes only generic needles (no per-key SQL predicates) and that every checkpoint page is read; neither holds
  - Trigger: A non-full sweep re-check (assetLifecycle.ts:1355) passes per-candidate key prefixes and hex URL needles; the method binds one instr predicate per needle over every row (resourceStore.ts:2856-2862) and filters checkpointPages.text the same way, so pages without a needle or escape are never read.
  - Evidence: Needles half holds: remark passes per-key needles when not full (assetLifecycle.ts:1335-1358), each one an instr predicate (resourceStore.ts:2856-2862). Stale since 05bd1b1ee. Checkpoint half fails: pages were needle-filtered from dd35ebc52; 'every' means orphan pages too, which holds.
- **`SRVRES2B-D2-1`** · P3 · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:3455` · server
  - readRefsWithinBudget's header says a chatRows read naming metadata fields is charged the whole stored metadata; since a825bf47d rowsBytes charges only each named field's JSON size
  - Trigger: Comment defect: rowsBytes (chatStore.ts:3925-3940) sums octet_length(json_quote(json_extract(meta, path))) per named field; the header at resourceStore.ts:3455-3456 (and rowsBytes' own header, outside this cut) still claims a whole-metadata charge.
  - Evidence: resourceStore.ts:3455 says whole stored metadata; chatStore.ts:3930-3939 charges each named field's json_quote size since a825bf47d (removed row.bytes). Not recorded. Direction fix: an absent field costs 4 bytes (json_quote(NULL)='null'), not 0.
- **`SRVRES2B-DG-1`** · P3 · confirmed (Opus verifier) · `server/src/routes/messageSearch.ts:128` · client/server
  - Message search recomposes the query to NFC but matches it against raw stored text, so non-NFC stored text is never found, even by an identical-bytes query
  - Trigger: Store a message "Việt Nam" (Windows Vietnamese layout, NFD paste, or imported chat); search "Việt" typed the same way: client and route recompose it to "Việt", the SQL instr over raw data finds nothing, the page has no hits.
  - Evidence: messageSearch.ts:128 and MessageSearch.svelte:59 NFC only the query. chatStore.ts:1996 instr and :4570 indexOf match raw Message.data, and no write path normalizes it. Queries spanning a non-NFC sequence miss, even with identical bytes; other queries still hit. Not recorded.

## SYNCA (resource-sync)

2 kept: 2 P3.

- **`SYNCA-D2-1`** · P3 · confirmed (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:254` · client
  - Module header says a live update discards nothing and shows no notice, but a remote character deletion discards that character's unsent chat work and shows the reload notice
  - Trigger: Another device deletes a character while this tab holds unsent chat edits for it: applyRemoteUpdates -> applyToMirror -> applySyncedCharacter -> forgetCharacter({discard:true}) discards them and runRefresh shows the reload notice, contrary to the header (:252-255).
  - Evidence: Header :254 says live updates discard nothing and show no notice. A remote character deletion passes canApplyRemote (:5997, chats excluded) and reaches forgetCharacter({discard:true}) via :6156→:5341→characterStore:435. runRefresh :1926 then shows the notice. Not recorded elsewhere.
- **`SYNCA-D3-1`** · P3 · confirmed (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:242` · client
  - Module header says every 409 reloads the server copy into the mirror and shows the reload notice, but a merged conflict or a recognized lost reply keeps the local edit and shows no notice
  - Trigger: Read the header against recoverConflictedWork (:4775-4817): lost-reply match, adoptInDoubt and mergeConcurrentChange (contract :4319-4325 'no discard or reload notice') keep local work silently; only acceptRemote owes the notice. Sibling of SYNCA-D2-1.
  - Evidence: Header :242-244 says a 409 reloads and shows the notice. In recoverConflictedWork, lost reply (:4779), adoptInDoubt (:4792) and a successful merge (:4800, contract :4323 'no reload notice') keep the local copy; notice.owed is set only at :4816. Header predates the merge (f2b8fcae2). Not recorded.

## SYNCB (resource-sync)

2 kept: 2 P3.

- **`SYNCB-D2-1`** · P3 · confirmed (Opus verifier) · `src/ts/storage/resourceClient.ts:880` · client/server
  - A backup import refused with 409 'Another import is running' is reported to the user as 'Revision conflict'
  - Trigger: Import a local backup archive while another import holds the server slot (e.g. a retry after a proxy 524 on a long import): send() turns the 409 into ResourceConflictError('Revision conflict'); LoadLocalBackup shows that instead of the server text.
  - Evidence: importBackup (resourceClient.ts:880) omits conflictAsRequestError; send:253-258 turns the route's 409 'Another import is running' (backups.ts:518-519) into ResourceConflictError 'Revision conflict', shown by LoadLocalBackup via restoreErrorText:449. Not recorded; no data change.
- **`SYNCB-D2-2`** · P3 · confirmed (Opus verifier) · `src/ts/storage/resourceClient.ts:481` · client/server
  - getResource maps a 404 to null without the epoch check the module contract and guides promise; the server's 404 body carries the epoch
  - Trigger: After a restore elsewhere, getMeta (inlays) or fetchGrants (plugin permissions) reads a record absent in the new DB: the 404 with the new epoch returns null, marking the inlay missing or installing empty grants, instead of halting.
  - Evidence: getResource:480-485 maps 404 to null; send reads epoch only on 412. Server 404 body carries epoch (resources.ts:579). Contradicts resourceClient.ts:54-56, resource-sync.md:345, live-updates.md:120. Writes still 412 and socket halts, so no loss. Not recorded.

## SYNCC (resource-sync)

2 kept: 2 P3.

- **`SYNCC-D2-1`** · P3 · confirmed, narrower (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:6859` · client
  - Trash and restore alert the raw English message of a flush or readback failure (GenerationBlockedError, 'Could not save every change', 'Resource refresh timed out') instead of a language string
  - Trigger: A chat of character A has an edit refused as generating (job-blocked); the user trashes character B. captureCharacterTrash's flushResources throws GenerationBlockedError and 6859 alerts its hard-coded English message; other flush callers map it to language.chatGenerating.
  - Evidence: 6859 alerts error.message raw; GenerationBlockedError text (6367) has no src/lang key, errorAlert maps nothing, and other flush callers map it to language.chatGenerating. Generic flush/timeout errors are alerted raw by those callers too, so only the GenerationBlockedError mapping remains.
- **`SYNCC-D3-1`** · P3 · confirmed (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:7078` · client
  - flushResources throws GenerationBlockedError(\[\]) while a chat's own work waits on a hydrate read deferred by this tab's generation, contradicting the class contract that chats is empty only when a record or chat order waits
  - Trigger: This tab streams a reply in chat A of character C while a hydrate read of C is queued (e.g. after a conflicted reorder) and chat X of C has held, undeferred work; a flush (e.g. a send in X) reaches 7078 and throws with chats \[\] although X's change waits.
  - Evidence: 7078 throws \[\] while chat X's create/delete waits: held by waitsForLostOrderRead (chatStore 6074) until the hydrate read, which refreshCharacter skips while streamed here (4865). No user effect. Fix only the comment: listing X would make rerollHistory 272-276 return unsafe.

## TOKCRED (llm-credentials, tokenizers)

4 kept: 4 P3.

- **`TOKCRED-D1-1`** · P3 · confirmed (Opus verifier) · `server/src/prompt/tokens.ts:223` · server
  - The Google count LRU keys each entry by the whole counted text, so its 1,500-entry bound does not bound memory (unlike the digest-keyed scalar LRU and byte-bounded id LRU fixed by CHAL-LLM-11)
  - Trigger: Gemini main model + googleClaudeTokenizing on; repeatedly edit a MB-sized description so each 400 ms-quiet count of a new version gets a 200 from Google: each adds a full text copy as a googleCache key, up to 1,500 copies (GBs).
  - Evidence: tokens.ts:223 keys googleCache by JSON of full text; :138 bounds only 1,500 entries; :173 sets on 200. Reached via /api/tokens/count (one text up to 2 MiB) and job counts with googleCloud choice. Local caches are digest/byte-bounded; not recorded in backlog, guides or audits.
- **`TOKCRED-D2-1`** · P3 · confirmed (Opus verifier) · `src/ts/tokenizer.ts:183` · client/server
  - A signal-less count batch posts all its chunks at once, but the token routes admit 8 requests in flight and answer 429; the tab neither bounds the fan-out nor retries, so every text of the refused chunks rejects
  - Trigger: HTTP/2 public instance; open Structured Memory Coverage on a chat with >2,048 uncovered messages (or DevTool Tokens on a long chat / a lore-heavy imported card): 9+ chunks post together, the 9th+ get 429, counts show unavailable.
  - Evidence: tokenizer.ts:183 dispatches every chunk at once; routes/tokens.ts:90-92 answers 429 past 8 in flight; :102-104,:157-160 reject the chunk, no retry in authFetch. Needs HTTP/2 and >2,048 unique texts (Coverage gap). Not recorded. Cite fix: chatTokens.ts:53, not :289.
- **`TOKCRED-D2-2`** · P3 · confirmed, narrower (Opus verifier) · `server/src/prompt/tokens.ts:157` · client/server
  - With googleClaudeTokenizing on and no flat google.accessToken (key held as a named credential), every Google-family count posts the text to Google with key=undefined and falls back uncached, so each later count repeats the doomed call
  - Trigger: Enable experimental Google Cloud tokenization, use a Gemini main model bound to a named Google key with the flat default key empty; every count field, meter and job count calls countTokens?key=undefined, gets 400, returns the uncached Gemma fallback.
  - Evidence: Empty flat key still posts to Google (tokens.ts:157), uncached fallback repeats; also hit by Vertex variants (models.ts:627-637). Default is "" so key=. Ignoring the bound key is policy (owner-decided count-row Limitation), not a defect.
- **`TOKCRED-DG-1`** · P3 · confirmed (Opus verifier) · `shared/prompt/chatTokens.ts:59` · server/shared
  - A prompt's count charges every image on assistant messages (and system messages for OpenAI Chat formats), which the OpenAI Chat and Responses adapters never send, so assembly trims history and overstates inputTokens for images the model never receives
  - Trigger: Gemini image replies are stored as {{inlayeddata::id}} (or a card emits {{asset_prompt::}} in character replies). Switch the main model to GPT-5.4/GPT-4o (OpenAI format): each image is counted (up to about 1,229 tokens at default low), requestOpenAI/Responses drop them, and history is trimmed early.
  - Evidence: chatTokens.ts:57-60 counts every image whatever the role. openAI/requests.ts:200 sends images only for user messages (:251 deletes the rest), and responses.ts:121-134 sends assistant text only. Assistant images come from assemble.ts:1835-1871 and feed the trim at :1956. Not recorded; the Limitation covers the formula only.

## TRANSCRIPT (chat-transcript)

4 kept: 4 P3.

- **`TRANSCRIPT-D1-2`** · P3 · confirmed (Opus verifier) · `src/lib/ChatScreens/ChatBody.svelte:234` · client
  - Explicit translation toggle is reverted when ChatBody remounts, though the comment says the choice persists until character, index or auto flag change
  - Trigger: On the rendered translation path in a chat without autoTranslate, toggle translation on, then open Edit and Cancel. ChatBody remounts, restartAuto resets userOwnsTranslation, and 10 ms later translated is set back to false.
  - Evidence: ChatBody.svelte:229-235 ownership state is per instance; :665-666 resets it on a fresh mount, :741-756 flips Chat's bound translated (Chat.svelte:434) 10 ms later. Edit-cancel (Chat.svelte:2046) and reloadDisplay/module bumps (2091 key; Chats mount key lacks it) remount only the body. Not recorded.
- **`TRANSCRIPT-D2-1`** · P3 · confirmed (Opus verifier) · `src/lib/ChatScreens/ChatBody.svelte:665` · client
  - Explicit rendered-path translation toggle reverts when only the row's window-relative index shifts (sibling of TRANSCRIPT-D1-2)
  - Trigger: Long windowed chat, autoTranslate off: toggle a row's translation on, then scroll up so an older page loads (or Disable/Branch hydrates the chat, or a message above is removed). updateRow({idx}) re-renders ChatBody; chatID !== lastChatId clears userOwnsTranslation; translated flips false.
  - Evidence: ChatBody:665 resets ownership when chatID (=idx) changes. Older-page prepend (chatStore:9876-9889), full hydration, or removal above shift idx in place: row key/mount key/ChatBody {#key} are message-id based, so updateRow, then 10 ms flip. Not recorded; sibling of D1-2. Key on messageId.
- **`TRANSCRIPT-DG-2`** · P3 · confirmed (Opus verifier) · `src/lib/ChatScreens/Chat.svelte:2775` · client
  - Disable, Cut and Branch (and a bookmark preview's expand) on a windowed chat fail while this tab's reply streams: full hydration is refused and the unhandled rejection alerts the store's 'waiting for local writes to settle' error
  - Trigger: In a chat longer than 30 messages (held as a window), send a message and, while the reply streams, press Disable, Cut or Branch on an older row: readFullChat throws (isChatStreamedHere) and the global handler alerts; nothing changes.
  - Evidence: Chat.svelte:2701/2775/2796 await ensureChatLoaded uncaught; readFullChat chatStore:9646-9650 throws when adoptChatRead :8524 is refused by canRefreshChat (isChatStreamedHere :2422); locked covers only the streaming row; bootstrap.ts:468-470 alerts. Contradicts ui-theming Branch invariant. Not recorded.
- **`TRANSCRIPT-DG-3`** · P3 · confirmed (Opus verifier) · `docs/structure/chat-transcript.md:191` · client
  - Guide Limitations says older rows do not rerender on a chat length change, but rows with non-plain display CBS re-run their pre-pass on each append (tracked chatCoordinates) and re-render when the output changes
  - Trigger: A mounted older row whose display text contains {{lastmessageid}}: each append changes chatCoordinates.totalMessages read tracked at Chat.svelte:1348, the \$effect.pre re-runs, msgDisplay changes and the row re-renders, contrary to the guide sentence.
  - Evidence: chat-transcript.md:191-192 is false: \$effect.pre (Chat.svelte:1580) -> displayParseArg :1348 reads chatCoordinates outside untrack, which reads \$state chat.message.length (chatStore:199); {{lastmessageid}} (registry.ts:772-774) changes each append. Plain rows exempt.

## TRANSL (translation)

7 kept: 7 P3.

- **`TRANSL-D1-3`** · P3 · confirmed (Opus verifier) · `src/ts/translator/translator.ts:778` · client
  - Guide invariant and translationCharacter doc promise no character edittrans scripts (never the head's) while a pinned snapshot is loading or gone; product renders apply the head's scripts
  - Trigger: Chat pinned to a character version whose snapshot is gone (or still loading): rows pass createSimpleCharacter(effectiveCharacter()) (head fallback), so translateHTML applies the head's edittrans scripts, contrary to the guide invariant.
  - Evidence: Chat rows pass createSimpleCharacter(effectiveCharacter()) (DefaultChatScreen:330, Chats:1222). effectiveCharacter gives the head when loading/missing/failed (characterVersions:480-492). translator.ts:778 then applies the head's edittrans, which the guide Invariant says never happens. Not recorded anywhere.
- **`TRANSL-D1-4`** · P3 · confirmed (Opus verifier) · `src/ts/translator/storedTranslation.svelte.ts:40` · client
  - ANSWER_TIMEOUT_MS comment says a newer-text request waits for the in-flight run's deadline; the runner aborts the superseded run at once
  - Trigger: Read storedTranslation.svelte.ts:39-43 against runner.ts:546-548: a newer-text request aborts the old run at once; it never waits for that run's 10-minute deadline as the comment says.
  - Evidence: runner.ts:546-548 aborts a superseded run at once. ended settles inside the abort listener (:620-625, race at :635), so the newer request gets one 10-min deadline. The comment dates from a3fc311b5, before ea5f7c68d added the abort, and was never updated. Not recorded.
- **`TRANSL-D2-2`** · P3 · confirmed (Opus verifier) · `src/ts/translator/translator.ts:59` · client
  - Pair-cache comment justifies its bound by streaming translation adding a growing paragraph per frame; rendered-path streaming text is not translated since fd26e2dd9
  - Trigger: Read translator.ts:57-62 against ChatBody.svelte:656-662 (streaming text parsed without translateHTML) and the guide's Rendered translation flow; the remaining per-input producer is composer input translation.
  - Evidence: translator.ts:59-60 is quoted correctly. ChatBody.svelte:656-662 returns before translateHTML while streaming (set by Chat.svelte:452/2133 and OocPanel:380). No other translateHTML or translate caller runs per frame (fd26e2dd9). Not recorded. Fix is comment-only; the bound still serves composer pairs.
- **`TRANSL-DG-4`** · P3 · confirmed (Opus verifier) · `src/ts/parser/sentenceBreaks.ts:108` · client
  - Sentence pairing breaks inside Markdown emphasis (\*She smiles. She walks away.\*), leaving literal asterisks and no italics in each bilingual pair
  - Trigger: Chat bilingual display with pairing every 1 sentence; a reply with asterisk narration spanning two sentences: each pair shows '\*She smiles.' and 'She walks away.\*' with literal asterisks.
  - Evidence: sentenceBreaks.ts:108 breaks on sentence count and quote state only. A `*She…` line is not a list (:24 needs whitespace) and :13 masks no emphasis, so `*A. B.*` splits into two pairs (bilingualInterleave.ts:173,184) and markdown-it shows literal asterisks. Not recorded; display only.
- **`TRANSL-DG-6`** · P3 · confirmed (Opus verifier) · `src/ts/translator/translator.ts:806` · client
  - Rendered LLM path plays the translate-completion sound on every translateHTML return, cache hits and failures included; a chat opened with N translated rows plays N overlapping sounds
  - Trigger: Play Audio on Translate Completion on, LLM translator on the rendered path with chat auto-translate; reopen a chat whose rows are cached: each row's cached render plays the sound (stored path plays only for applied).
  - Evidence: translator.ts:806 plays after cached r (:802-804), a translateLLM cache hit (:1245-1250) or a failure return (:1323-1327). ChatBody calls translateHTML per auto-translated row on each markParsing (:771-805). Needs rendered target or greeting rows. Same as upstream. Stored path: applied only.
- **`TRANSL-DG-7`** · P3 · confirmed (Opus verifier) · `src/ts/setting/translationSettingsData.ts:193` · client
  - Translation settings are shown for translators that never read them: Combine Translation for the LLM translator, No Wait for Translate for all but DeepL X, New Google Translate for non-Google types
  - Trigger: Settings > Translation with translator type Ax. Model: Combine Translation is shown and toggles nothing (read only on the non-LLM DOM path, translator.ts:843); No Wait shows with any type.
  - Evidence: Only readers: combineTranslation translator.ts:843 (after LLM return :799-812), noWaitForTranslate :584 (DeepL X), useExperimentalGoogleTranslator :617 (Google fallthrough). Yet the conditions at :193, :234-239, :251-259 show them for other types. Same as upstream. Not recorded.
- **`TRANSL-DG-8`** · P3 · confirmed (Opus verifier) · `src/ts/translator/translator.ts:1263` · client
  - Tab-side \<risu-style> placeholder regex scans to the end from every unclosed opener; raw message text reaches it with Translate Before HTML Formatting or Legacy Translation, so a crafted imported message freezes the tab
  - Trigger: LLM translator, rendered target, Translate Before HTML Formatting on; import a chat whose message is '\<risu-style>'.repeat(50000) and translate it: \~1.6e10 regex steps freeze the tab (sibling of CBS2-D1-2).
  - Evidence: Regex :1263 is quadratic on unclosed openers and runs on every translateLLM cache miss. Raw text reaches it via ChatBody.svelte:771-774 (before-HTML mode) and :794-795 (legacy, notrim untrimmed). No size cap. Narrow config and shared fix with CBS2-D1-2 keep it at P3. 50k openers is 600 KB, not 650 KB.

## UI1 (ui-theming)

8 kept: 8 P3.

- **`UI1-D1-2`** · P3 · confirmed (Opus verifier) · `src/lib/Others/GenerationProgressWindow.svelte:109` · client
  - A progress-window row clicked while Settings or the catalog is open selects the chat behind that layer; the screen does not change
  - Trigger: Enable the generation progress window, start a job, open Settings or the character catalog, click the job row: openPinnedChat runs without a reseter, settingsOpen/gridOpenStore stay on.
  - Evidence: GenerationProgressWindow.svelte:109 calls openPinnedChat(ref) with no reseter. globalApi:1716-1728 leaves settingsOpen and gridOpenStore as they are. App.svelte:277-315 shows Settings or the catalog in place of the chat. The fixed z-40 window (App:455) stays clickable over both. Not recorded.
- **`UI1-D1-3`** · P3 · confirmed (Opus verifier) · `src/lib/Others/LoreBudgetStopDialog.svelte:39` · client/server
  - For a version-pinned chat the lore-budget stop dialog names and opens the head card's (or global) budget, not the snapshot budget the send used
  - Trigger: Pin a chat to a snapshot whose loreSettings.tokenBudget differs in presence from the head's; trigger a lore budget stop; the limit line and Change limit target the wrong source.
  - Evidence: ownBudget (:39) reads the head's loreSettings from characterList(). loreSettings is a snapshot field (shared/characterVersions.ts:48), and the server's activation uses the pinned card's tokenBudget (activation.ts:347, jobScope.ts:410). So for a pinned chat the source line and the changeLimit target can be wrong. Not recorded.
- **`UI1-D1-4`** · P3 · confirmed (Opus verifier) · `src/lib/Others/RecoveryDrafts.svelte:14` · client
  - RecoveryDrafts, LoreBudgetStopDialog and ChatBindingDialog headers give the alert layer as z-index 50; alerts render at 1100/1102
  - Trigger: Read the headers against dialogLayerZ in src/ts/gui/dialogLayers.ts:27-42.
  - Evidence: RecoveryDrafts:14, LoreBudgetStopDialog:27-28 and ChatBindingDialog:17 put alerts at 50. Every AlertComp container sets style:z-index from alertLayerZIndex(), which is 1100 or 1102 (dialogLayers.ts:27-42), and no z-50 remains. The order still holds; the number is stale. Not recorded.
- **`UI1-D2-1`** · P3 · confirmed (Opus verifier) · `src/lib/SideBars/SideChatList.svelte:504` · client
  - Dismissing the folder color list (Escape) clears the folder's color instead of keeping it
  - Trigger: Folder menu > Change folder color, then Escape: hotkey.ts:109-113 answers "", parseInt gives NaN, colors\[NaN\] is undefined, and :504 writes target.color = undefined; the folder loses its stored color.
  - Evidence: SideChatList.svelte:498-505 writes colors\[parseInt(answer)\] with no index check. The color list has no cancel button (AlertComp.svelte:545-552), and Escape answers "" (hotkey.ts:109-113), so the color becomes undefined and the write-through record saves that. Not recorded (HS5-8 covered other sites).
- **`UI1-D2-3`** · P3 · confirmed (Opus verifier) · `src/lib/ChatScreens/Suggestion.svelte:341` · client
  - On the mancer/textgen_webui/local\_ submodel branch the suggestion system prompt is the raw preset field, so an empty one sends no instruction instead of the default
  - Trigger: Preset with autoSuggestPrompt "" (presetTemplates.ts:403 or a cleared field) and submodel mancer: :341 sends an empty system message, unlike :320-323's default fallback; no '-' lines come back and the strip stays empty.
  - Evidence: Suggestion.svelte:320-323 falls back to the default prompt, but :337-342 sends the raw field. New Preset comes from OAI2 with autoSuggestPrompt "" (botpreset.svelte:143, presetTemplates.ts:403), and no normalizer fills it. mancer is a live OobaLegacy profile, so a mancer submodel gets an empty instruction.
- **`UI1-DG-1`** · P3 · confirmed (Opus verifier) · `src/lib/Others/BookmarkList.svelte:181` · client
  - A chat whose imported bookmarks repeats a message id makes the bookmark list throw each_key_duplicate; the overlay never appears and bookmarkListOpen stays true until reload
  - Trigger: Import a chat file with "bookmarks": \["m1","m1"\] (no import, createChat or server normalizer dedupes it), open it, click the bookmark list button: keyed #each throws with no boundary; the button stops responding and visibleChatKey reads the chat hidden.
  - Evidence: Import (characters.ts:534-628), validateChatInput, prepareChatInput and server normalizeChatMeta never touch bookmarks. A repeated id gives a duplicate key at :181; Svelte 5.57.1 throws in prod, there is no boundary, and only BookmarkList:39 resets bookmarkListOpen.
- **`UI1-DG-2`** · P3 · confirmed (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:1666` · client/server
  - During a server reply, memo source lines read 'Source message is gone' and off-window bookmark rows vanish at each job checkpoint until the re-read lands
  - Trigger: Long chat, memo sourced from an older message; open the memo panel while a reply streams. Each 3 s checkpoint patch moves the revision and bumps windowVersions (or replaces the chat object keying sourceRows), so heldMessageById returns undefined until loadChatMessageRows answers.
  - Evidence: installChatPatch bumps windowVersions (:3861-3869) then moves the revision (:3872); window copy replaces the WeakMap key (:3471). :1666 returns undefined until loadChatMessageRows lands. Bookmark half already Noted in CHATSTORE2-D-gap s5; memo label not.
- **`UI1-DG-4`** · P3 · confirmed (Opus verifier) · `src/lib/Others/RemoteHostScreen.svelte:32` · client
  - data-busy reads idle while writes are still queued, so the headless host's update reload hits beforeunload, is dismissed and cancelled, and is not retried for that build
  - Trigger: Headless host with a write in the 500 ms debounce, failed-save backoff or a held refusal when the server-update notice shows: busy=false (saving.state only), util/headlessHost.mjs clicks reload, beforeunload prompts, the host dismisses it; serverUpdateReloaded blocks retries.
  - Evidence: saving.state is true only while batches send (:3384, :3317). Debounce, backoff and held refusals give busy=false while hasUnsavedWork makes beforeunload ask. headlessHost.mjs dismisses every dialog (:305) and sets serverUpdateReloaded before clicking (:521), so it never retries.

## UI2 (ui-theming)

7 kept: 7 P3.

- **`UI2-D1-3`** · P3 · confirmed, narrower (Opus verifier) · `src/lib/UI/GUI/MultiLangDisplay.svelte:24` · client
  - The creator-notes display keeps a clicked language across a character switch, so the next character's notes render blank
  - Trigger: In A's creator notes box (en and ko sections), click ko. Switch to character B, whose notes have en but no ko. selectedLang stays ko because defaultLang did not change, so B's notes box renders blank until a language is clicked.
  - Evidence: Sidebar character switch closes the chat (selection.svelte.ts:175) and remounts the quote; same for an unloaded chat or one with messages (holdGreeting, DefaultChatScreen:365,3210). Left: openPinnedChat/router to a loaded empty chat, same default lang, clicked lang missing
- **`UI2-D2-3`** · P3 · confirmed (Opus verifier) · `src/lib/UI/GUI/MultiLangInput.svelte:5` · client
  - The creator-notes editor keeps its selected language across a character switch, so a character without that language shows an empty box and typing there adds a new section
  - Trigger: Advanced tab on A, select 한국어 in Creator Notes, then click B in the rail (CharConfig is unkeyed). B has only en notes: the box is bound to valueObject.ko and shows empty, with no button highlighted. Typing saves a new ko section for B.
  - Evidence: MultiLangInput.svelte:5 selectedLang is set only by clicks; :37 re-parse keeps it. A rail switch keeps CharConfig and the editor mounted (no {#key}, reseter leaves botMakerMode and the tab alone), so :80 shows '' for a missing key and typing saves a new section to B. Nothing is lost. Not recorded anywhere.
- **`UI2-D3-1`** · P3 · confirmed, narrower (Opus verifier) · `src/lib/UI/GUI/MultiLangDisplay.svelte:18` · client
  - The creator-notes display picks the editor's whitespace-only English placeholder as the default language, so notes written in RisuAI in one non-English language render blank for readers of every other UI language
  - Trigger: Author creator notes only in Korean in the Advanced tab; MultiLangInput:29-31 saves en: " " beside ko. A reader with UI language en (line 18) or any non-ko language (line 19) gets defaultLang en and an empty Creator Notes box above the greeting; export carries it.
  - Evidence: MultiLangDisplay.svelte:18-19 picks en by presence; MultiLangInput.svelte:29-31 always keeps en:" " after a user updateValue, so Korean-only notes default to a blank box for non-ko UIs. Narrower: :56-66 still shows the 한국어 button; one click shows the notes. Not recorded.
- **`UI2-DG-1`** · P3 · confirmed (Opus verifier) · `src/lib/UI/GUI/SelectInput.svelte:35` · client
  - A select bound to an absent record field writes its first option into the record on mount (sibling of the fixed CheckInput X4-3); imported regex/trigger rows without a type become active when their editor opens
  - Trigger: Import a regex JSON or card whose customscript row has no `type` (inert: regex.ts:152 skips it). Open that row in RegexData: Svelte's select binding writes `editinput` through bind:value on mount, so the script now edits user input. Same for a type-less trigger (`start`).
  - Evidence: Svelte 5.57.1 select.js:109-111,213-221 writes the first option when mounting with undefined; SelectInput.svelte:35 has no getter guard (unlike CheckInput). RegexData:145,156 writes editinput into typeless imported rows (regexFiles.ts:46-50, no normalizer); regex.ts:152 gates on type. Not recorded.
- **`UI2-DG-2`** · P3 · confirmed (Opus verifier) · `src/ts/gui/longtouch.ts:19` · client
  - The longpress action listens only to mouse events, so a touch hold never fires it: the documented long-press remove and the editor long-press do nothing on phones
  - Trigger: On Chrome Android or iOS Safari with instantRemove off, long-press a message's trash button. Touch browsers send mousedown only after a tap ends, so the 500 ms timer never starts and the three-way remove choice the chat-transcript guide promises never appears.
  - Evidence: longtouch.ts:19-20 listens only to mousedown/mouseup; touch browsers send them back to back after a tap and none during a hold. No touch-to-mouse shim (polyfill.ts only adds drag events). Chat.svelte:2534 and TextAreaResizable:165 lose the gesture; tests mock the action. Not recorded.
- **`UI2-DG-3`** · P3 · confirmed (Opus verifier) · `src/lib/SideBars/Sidebar.svelte:488` · client
  - With menuSideBar on, plugin buttons registered at the documented `hamburger` location are rendered nowhere
  - Trigger: Install a plugin that calls registerButton({location:'hamburger'}), then turn on Display > menu sidebar. Only the two hamburger variants (:614, :1125) loop over additionalHamburgerMenu; the menu-sidebar rail (:488-559) has no loop, so the button has no entry point.
  - Evidence: Both additionalHamburgerMenu renderers (Sidebar.svelte:614,1125) are inside the {:else} at :560-1155; the menuSideBar rail :488-559 has no loop and rg finds no other renderer. plugin-api/ui.md:70-72 lists hamburger with no caveat. Not recorded.
- **`UI2-DG-4`** · P3 · confirmed (Opus verifier) · `src/ts/gui/colorscheme.ts:320` · client
  - An imported color scheme whose type is neither light nor dark gets light-theme font colors while native controls and prose-invert treat it as dark, so chat text renders dark on a dark background
  - Trigger: Import a colorScheme.json with nine color strings and "type":"Dark". importColorScheme (:298) checks only that it is a string. updateColorScheme reads it as dark, but updateTextThemeAndCSS (:320) sets --FontColorStandard #0f172a, so .chattext p is dark navy on the dark background.
  - Evidence: colorscheme.ts:320,338 use === "dark", while :262 and the prose-invert readers treat any non-light type as dark. importColorScheme :298 checks only that type is a string, so a type like "Dark" gives #0f172a .chattext p text on a dark background. Not recorded.

## Not kept

Filed by a finder and then refuted, found already recorded, or left undecided.

- **`CBS2-D2-3`** · P3 · already recorded (Opus verifier) · verifier's rating note: P3 (duplicate of CBS2-E1-4, Low) · `src/ts/parser/partialEdit.ts:556` · client
  - The bigram stage's length guard is always true, so bigramMaxLen never bounds it and a long unanchored partial-edit block runs O(n^2) work on the UI thread
  - Trigger: Hover-edit a 20,000-char block (a status div whose source wraps text in tags) in a 25,000-char message: exact/anchor fail, fuzzy is skipped over 500, and the bigram stage runs despite bigramMaxLen 2000, about 3e8 map operations on the UI thread.
  - Evidence: Code at partialEdit.ts:556 is as quoted, no caller sets fuzzyMaxLen or bigramMaxLen, and the cost is about (M-L)\*3L. This is the same line and claim as this run's CBS2-E1-4 (findings/CBS2-E-r1.md:15), confirmed Low in verdicts/CBS2-E-r1-v1.md. The bound was lost in 84338a69d.
- **`CHARS2-D3-1`** · P3 · already recorded (Opus verifier) · `src/ts/characters.ts:536` · client/server
  - A chat file import checks less than the server stores, so a chat the server refuses is created, announced as imported, and held quarantined, contrary to addChats' 'a refused chat leaves the import unapplied'
  - Trigger: Import Chat with a risuChat v2 JSON whose message has role "assistant" (or chat name 7, fmIndex "0"): validateChatInput passes, createChat inserts, successImport alerts; the server's normalizeChatMeta/normalizeMessage refuse the create and it stays quarantined.
  - Evidence: The code and the chain check out (characters.ts:536/:598, chatStore:2021-2034, server chats.ts:55,70,193, quarantine at resourceSync:3853). It is the same defect as this run's CHATSTORE2-D3-1 (entry 1: import, successImport, quarantine), confirmed P3 at index/findings.md:177. Only the comments at :532/:588 are new; jsonl cannot trigger it.
- **`CHATSTORE1-D1-1`** · P3 · refuted (Opus verifier) · `src/ts/storage/chatEdits.ts:113` · client
  - Chat exports fail on any unrelated refused record; the character-key refusal check below the flush is all but unreachable
  - Trigger: Have any record quarantined by a server 400/413 (a module, preset, settings, another character), then run Export all chats or the dataset export: flushResources rejects via quarantineReason before readChatsDetached's concerns filter runs, so the export fails with that record's error.
  - Evidence: Mechanics hold, but the rejection is flushResources' documented contract (resourceSync:6960), shared by every flush caller (backuplocal.ts:131). The docstring (chatEdits:101-103) says it throws when the save fails. The character arm is live for discarded (ac03fecf9). Guides are incomplete, not wrong.
- **`DIAG2-DG-3`** · P3 · already recorded (Opus verifier) · `src/ts/diagnostics/collector.ts:230` · client
  - Gecko/WebKit stack reader drops the whole stack on one name@\[native code\] line, which WebKit async stacks normally carry, so Safari/iOS runtime events usually record no frames
  - Trigger: On Safari/iOS, an error thrown after an await or in a .then callback goes unhandled; its stack holds asyncFunctionResume@\[native code\] / promiseReactionJob@\[native code\]; AT_FRAME fails on that line and browserStack returns \[\] (V8 skips such frames).
  - Evidence: b9d766f6c put 'WebKit \[native code\] lines give no frames' in diagnostics.md Limitations (Found Issues Clearance, owner, 2026-11-09); 912e57b9b trimmed it to the browserStack pointer (:277). collector.test.ts:1217-1219 names promiseReactionJob@\[native code\].
- **`GEN2-D1-3`** · P3 · refuted (Opus verifier) · `server/src/prompt/assemble.ts:1998` · server
  - The no-memory trim question counts whitespace-only history as text (keptEntry does not trim), so it asks when formatting would drop those entries anyway, against the memory guide
  - Trigger: Memory method set but off, prompt over the context, and the oldest history entries to drop are only whitespace (editprocess or \<Thoughts> stripping left "\\n"). memoryTrim.confirm() is asked; blankEntry and formatting treat those entries as empty.
  - Evidence: Deliberate, tested: commit d1a40c7ce and assemble.test.ts:793-816 assert a whitespace-only dropped entry still asks; memory guide defines blank by the final re-check's rule, which is the same untrimmed keptEntry (assemble.ts:2666,2682). No guide mismatch.
- **`LLM2-DG-3`** · P3 · refuted (Opus verifier) · `server/src/llm/transport.ts:12` · server
  - The transport comment says record gets the bytes sent and received; buffered bodies and answers are recorded as pretty-printed re-serializations (only sizes are exact)
  - Trigger: Any buffered provider fetch with request history on: the entry body is stringify(arg.body) (indented) while JSON.stringify(arg.body) is sent, and the answer is JSON.parse(text) re-serialized, not the received text.
  - Evidence: 'the bytes sent and received before any redaction or cut' names the ExchangeDetail sizes (transport.ts:82-89 'sizes before any redaction or cut', historyObserver.ts:8-10 same phrase), which are exact; the same comment says streams keep the first STREAM_CAPTURE_BYTES. Wording only.
- **`LLM3-D1-4`** · P3 · refuted (Opus verifier) · `src/ts/process/request/transport.ts:134` · client
  - requestServer's comment says a just-made edit reaches the provider and a refused flush fails the request, but the flush result's discarded/refused keys are ignored at :279
  - Trigger: Comment at transport.ts:133-134 vs code at :279 (await waitForResourceFlush(...) result dropped); send path and auxFetch check discarded/refused.
  - Evidence: In this codebase 'a refused flush' means a rejected flush: transport.test.ts:678 calls mockRejectedValueOnce 'the flush is refused', and :287-289 fails the request on it. Refused records also make flushResources reject (resourceSync:6971-6974, 7042-7045), so the comment matches the code.
- **`PERSIST1-D3-3`** · P3 · already recorded (Opus verifier) · `shared/resources.ts:325` · server/shared
  - Sibling of PERSIST1-D2-2: MAX_READ_RESPONSE_BYTES says the budget applies to a client that sent continue: true, but the read route also budgets any request with a chat window
  - Trigger: Comment vs server/src/routes/resources.ts:401-404 (continue: true OR chatWindows.length > 0 selects readRefsWithinBudget); D2-2's fix names only two other comments.
  - Evidence: The comment is wrong (routes/resources.ts:402-405 also budgets requests with a chat window), but the D2-2 verifier already named this line as a sibling the D2-2 fix must cover (verdicts/PERSIST1-D-r2-v2.md:50-52). Merge it into the PERSIST1-D2-2 fix.
- **`PIPE1-D1-3`** · P3 · refuted (Opus verifier) · `src/ts/process/command.ts:235` · client
  - /test_lorebook prints lore prompts and matched chat text with console.log, against invariant S4
  - Trigger: Type /test_lorebook in a chat: the activation result, with active lore prompts and the scanned message text, goes to the browser console via console.log instead of debugLog.
  - Evidence: docs/structure/diagnostics.md:185-186, the guide owning S4, exempts it: output a user asks for stays on console.log, naming the test_lorebook command in command.ts. Intended behavior, not a defect.
- **`SM3-DG-1`** · P3 · refuted (Opus verifier) · `server/src/prompt/memory/structured/writer.ts:437` · server
  - readPages comment says the store has no bulk read, but readContents({ bodies }) is one and the send path uses it
  - Trigger: Comment defect: WriterMemory picks readContents, whose bodies option (memoryStore.ts:1620-1651) returns every page body in one ordered read, as readMemoryRecords does on each send (step.ts:196-201).
  - Evidence: WriterMemory also stands for the rebuild's staged set (writer.ts:234-235). rebuildStore passes rebuild.staged as memory (rebuild.ts:895-922), and that readContents takes and returns no bodies (memoryStore.ts:2041-2056). readPages runs there (writer.ts:1954 and others), so the comment holds.
- **`UI1-D2-2`** · P3 · refuted (Opus verifier) · `src/lib/Others/LoreBudgetStopDialog.svelte:106` · client/server
  - For a version-pinned chat, Manage lorebook opens the head card's lorebook; edits there do not change the lore that chat is sent with (sibling of UI1-D1-3)
  - Trigger: Chat pinned to a character version hits the lore budget stop; Manage lorebook opens the head's lorebook tab (openLorebookTab). globalLore is a snapshot field the server overlays (effectiveCharacter.ts), so the next send stops again the same way.
  - Evidence: The lorebook tab it opens has a Chat submenu with overrides against the pinned snapshot's lore (LoreBookSetting.svelte:263-269, LoreOverrideList.svelte:23-26,64), and the send applies them (activation.ts:337-339). The editor also warns about the pin above the tabs (CharConfig.svelte:585-595).
