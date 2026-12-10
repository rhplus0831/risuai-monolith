# Static audit 2026-12-10: efficiency findings

Part of the [whole-source static audit of 2026-12-10](../static-audit-2026-12-10.md), read at `5edeaf603`. The report explains the IDs, the ratings, the verdicts, the lines of an entry and what the lists do not cover. Entries are grouped by cut (the owning guides are in the heading) and sorted by rating. The first line of an entry is the ID, the rating after the check, the verdict and who gave it, the location, and the layers. The second line is the finder's own title, written before the check. This file holds the 405 kept efficiency findings. An Opus verifier read each one against the source; none was measured. The evidence line is the verifier's reason; it also carries corrections of the finder's figures or line numbers.

## ASSETS (assets)

8 kept: 1 Med, 7 Low.

- **`ASSETS-E1-1`** · Med · confirmed (Opus verifier) · `server/src/http/assetThumbnails.ts:347` · client/server
  - At the cache cap every new thumbnail entry re-walks and re-stats the whole thumbnail cache, and the thumbnail answer waits for it
  - Trigger: Thumbnail cache at its 4,000-entry cap; open a grid of images the server has not thumbnailed. Each miss: generate -> publish -> evictCache walks every key dir and lstats every entry (evicts to exactly the cap, no low-water mark) while holding one of 2 generation slots.
  - Evidence: assetThumbnails.ts:347 triggers on > cap, :239 stops at \<= cap, so at the cap every new WebP/.orig publish does a full readdir+lstat walk (:227-234) while holding a generation slot (:424-428). eviction ??= only merges overlapping walks. Not recorded anywhere. A fix must keep the flights.has skip at :241.
- **`ASSETS-E1-2`** · Low · confirmed (Opus verifier) · `server/src/http/assetThumbnails.ts:459` · server
  - The 15-minute maintenance thumbnail sweep stats every asset file and walks the whole cache twice, whatever the cache size
  - Trigger: Server with a large save/assets directory stays up: maintainStorage (app.ts:1627, every 15 min, under snapshots.exclusive) runs thumbnails.sweep, which lstats and hashes every asset file name and walks the cache twice, even when far under the caps.
  - Evidence: app.ts:1627/:641 runs sweep every 15 min: lstat+SHA-256 per asset file (:451-463) whatever the cache holds, then two cache walks (:464-511, :512). Caveat: skipping evictCache under the caps must exempt the startup call, the only hydration of knownEntries (:198, :235).
- **`ASSETS-E1-3`** · Low · confirmed (Opus verifier) · `server/src/http/assetThumbnails.ts:440` · client/server
  - Every asset write or removal scans every known thumbnail entry, with a path.join per entry
  - Trigger: Import a card with 500 assets while the thumbnail cache holds 4,000 entries: each record's removeKey (storage.ts:1032, also :919 /api/write, :818 /api/remove) loops over all 4,000 known entries computing path.join each time, though at most two match.
  - Evidence: assetThumbnails.ts:440-441 loops over all knownEntries (up to 4,000) and runs keyDirectory(hash), a path.join, once per entry. Hit per asset write or removal (storage.ts:818, :919, :1032; assetLifecycle.ts:1668). Small and bounded. Hoisting the prefix is free; a per-hash index risks the totals drifting.
- **`ASSETS-E1-4`** · Low · confirmed (Opus verifier) · `server/src/data/assetLifecycle.ts:983` · server
  - The scan's synchronous classification runs one snapshot-index search per snapshot for every file, including live files whose result is discarded
  - Trigger: Daily scan or Storage page Scan on a store with many asset files and up to 40 snapshots: classify (inside one synchronous transaction turn) runs files x snapshots binary searches; for live files the naming result is never used.
  - Evidence: assetLifecycle.ts:983 builds naming before live is checked. naming matters only via :984 (live \|\| naming.length) and :989 (!live && ...), so for live files it is unused. Runs synchronously in transaction at :1285-1298 on the daily or manual scan. S\<=40 (snapshots.ts:13-14). The result is unchanged if computed only when !live.
- **`ASSETS-E1-5`** · Low · confirmed (Opus verifier) · `src/ts/storage/assetQueue.ts:487` · client/server
  - A failed saveAssets completion check re-uploads every canonical asset in its own request
  - Trigger: Import a card with 300 assets while /api/assets/missing answers 503 (or exceeds 20 s) at the completion check: saveAssets marks all canonical keys missing and sends 300 sequential single-record POST /api/assets/write requests instead of batching.
  - Evidence: assetQueue.ts:476-488: when the check fails, every key goes through saveAssetBatch(\[one\]). Records without sha256 skip the missing check in writeAssets (assetClient.ts:461-465), so it is one POST per key where 500-record/64 MiB batches exist. Failure path only. Risk: up to 64 MiB of reloaded bytes held per group.
- **`ASSETS-E2-1`** · Low · confirmed (Opus verifier) · `server/src/data/assetLifecycle.ts:1435` · client/server
  - Each candidate a sweep clears is its own ledger commit (a WAL sync under the default synchronous) inside the synchronous deletion turn every request waits for
  - Trigger: Storage page delete (POST /api/assets/sweep) or the daily tick's auto-sweep: each batch of up to 50 keys/ids calls deleteUnreferenced/deleteOrphanInlay per item outside any transaction, so up to 50 WAL commits run in one event-loop turn where one would do.
  - Evidence: assetLifecycle.ts:1435/:1448 run autocommit DELETEs from the sync lock body (:1576,:1599,:1616,:1648) with no transaction; ledger sets WAL only (:455), node built with DEFAULT_WAL_SYNCHRONOUS=2, so up to 50 WAL syncs per batch turn. Daily/manual path. AL6 aside only, not tracked.
- **`ASSETS-E3-1`** · Low · confirmed (Opus verifier) · `server/src/data/assetLifecycle.ts:977` · server
  - The scan's synchronous classification re-encodes every asset file's key to its path (resolveStorageKey: encodeFileName plus two path.resolve), including files whose live status the tail match already settled
  - Trigger: Store with many asset files named by live text; daily tick or Storage Scan. classify's final no-await transaction (:1285-1298) runs resolveStorageKey for all A files at :977, though only the lease operand (:981) reads it. Sibling of ASSETS-E1-4.
  - Evidence: assetLifecycle.ts:977 runs resolveStorageKey (storage.ts:188-196, encodeFileName :128-150) for every file. fullPath is read only at :981, after the tail match and held checks, inside the await-free transaction :1285-1298. E1-4's fix leaves it in place. Not recorded. Lazy form is safe.
- **`ASSETS-E3-2`** · Low · confirmed (Opus verifier) · `server/src/http/assetThumbnails.ts:323` · client/server
  - Every .orig marker publication fsyncs an empty file whose bytes nothing reads, while the request holds one of two generation slots
  - Trigger: View a grid of small (short side \<=256), animated, or SVG images not yet decided: each ?w= or preview miss publishes a .orig marker via writeFile(..., flush: true), one fsync per marker inside the slot, before the redirect.
  - Evidence: assetThumbnails.ts:323 flushes the empty .orig marker inside the slot (:424-428). Nothing reads marker bytes (:420 isFile, :231/:488 stat), and there is no dir fsync after :324. Not recorded; 4a91a3af8 gives no reason. Not checked in the binary: that Node syncs a 0-byte write (typings say it does).

## BACKUPHUB (backup-sync-hub)

6 kept: 6 Low.

- **`BACKUPHUB-E1-5`** · Low · confirmed (Opus verifier) · `server/src/data/upstream/exportDatabase.ts:1268` · server
  - RisuAI-compatible export parses every exported chat's metadata JSON twice
  - Trigger: Settings > Backups > RisuAI-compatible backup. upstreamCharacters runs JSON.parse(row.meta) at :1167 for memory checks, then passes the same text to upstreamChat, which parses it again at :1268. That is one extra parse per chat, sized by its meta (summaries, lore, scriptstate).
  - Evidence: exportDatabase.ts:1167 parses row.meta, :1172 passes the text, :1268 parses again, once per chat per export (rare, user-triggered). chatMemory helpers only read, so passing the object is safe. Cheap fix, small gain.
- **`BACKUPHUB-E1-6`** · Low · confirmed (Opus verifier) · `server/src/data/upstream/risuSave.ts:331` · server
  - Split-chat block import deep-copies every chat with its messages, although each chat is normally attached once
  - Trigger: Restore an upstream block save with \_\_risuSplitChats characters and type-3 chat blocks. reconstructSplitChats (:331, :334) clones every parsed chat while the originals and the raw blocks stay alive, inside a worker capped at 2x the decoded-byte limit.
  - Evidence: risuSave.ts:331,334 deep-clone each freshly parsed chat; redundant for one owner. One-time import of upstream's opt-in split-chat blocks (ledger :43,234). Dup-chaId clone is pinned by upstreamRisuSave.test.ts:398. Small gain, likely not worth it.
- **`BACKUPHUB-E2-1`** · Low · confirmed (Opus verifier) · `server/src/data/upstream/risuSave.ts:504` · server
  - Block-save decode JSON-parses and holds every SaveKV namespace's contents through the conversion, but the import reads only the namespace names
  - Trigger: Restore an upstream block-format .bin with kv:\<namespace> blocks (Settings > Backups > load). decodeBlocks parses each KV block (:504); importStage.ts:108 reads only Object.keys(decoded.kv), and the trees stay held until :117 after conversion.
  - Evidence: risuSave.ts:504 parses each kv: block; the only product reader, importStage.ts:108, takes Object.keys; decoded is held until :118, after the conversion (:111-116). One-time import. A cheaper fix: drop kv right after :108 and keep the parse, so damaged-KV refusal and the tests stay.
- **`BACKUPHUB-EG-1`** · Low · confirmed (Opus verifier) · `server/src/data/upstream/exportStage.ts:37` · server
  - The RisuAI-compatible export worker parses, normalizes and holds every characterVersions (and inlays) row through the projection, though buildUpstreamDatabase reads only characters and singleton rows
  - Trigger: Create character versions (merge/activate cards), then Settings > Backups > RisuAI-compatible backup. readSnapshotFile (resourceStore.ts:852) keeps every row's text until buildUpstreamDatabase returns; exportDatabase.ts:330-336 skips all version rows.
  - Evidence: resourceStore.ts:852 keeps every walked row; exportDatabase.ts:330-336 reads only characters and singleton rows, and nothing else reads rows. characterVersions/inlay text is held through the projection on a rare export path. The S7 memory limitation predates the kind and covers only rows the export uses.
- **`BACKUPHUB-EG-2`** · Low · confirmed (Opus verifier) · `server/src/data/upstream/importStage.ts:128` · server
  - The upstream import prepare charges disk for and extracts every archive asset, including those whose target already exists and that the commit keeps (assetsSkipped); the version-2 import already skips them with a pre-pass
  - Trigger: Import an upstream .bin and commit; import the same library's backup again. Prepare charges (backupsUpstream.ts:297) and copies all asset bytes into staging; the commit marks nearly all keep (backups.ts:682-685) and deletes the copies.
  - Evidence: importStage.ts:127-130 extracts and backupsUpstream.ts:295-299 charges every asset; backups.ts:681-685 skips keep assets before stage(), so their copies go unused (test :336-365 shows it). The v2 pre-pass (backups.ts:557-570) avoids this. Re-import is rare. Reserve is max(5%,64MiB), not 5%.
- **`BACKUPHUB-EG-3`** · Low · confirmed (Opus verifier) · `server/src/routes/backupsUpstream.ts:40` · server
  - Every server start loads the upstream converter graph (6 modules, 145,596 bytes of TS), msgpackr with its native msgpackr-extract addon, and fflate into the main process for two path constants and an instanceof the production worker never satisfies
  - Trigger: Start the server. main.ts:6 -> app.ts:93 -> backupsUpstream.ts:40-41 load importStage.ts and risuSave.ts (-> importDatabase/importCharacters/importCollections/importRecords, msgpackr, msgpackr-extract, fflate); nothing on the main thread uses them.
  - Evidence: backupsUpstream.ts:40-41 are the only main-process value imports of importStage/risuSave, which pull in the converter, msgpackr (+native extract) and fflate at start. UpstreamFormatError instanceof (:554) is unreachable in production: app.ts:1519 has no runner, and importRunner.ts:105-128 wraps every error.

## CBS1 (cbs-rendering/display, cbs-rendering/runtime, cbs-rendering/transforms)

8 kept: 1 High, 3 Med, 4 Low.

- **`CBS1-E1-1`** · High · confirmed (Opus verifier) · `server/src/prompt/displayScope.ts:437` · client/server
  - Every send makes the next transform miss re-read, re-parse and re-walk the whole configuration (29 kinds), because the tab bumps `statics` per send and the configuration cache key covers every kind
  - Trigger: Have a few MB of configuration (a module with a big lorebook), send a message: incrementStatic writes statics, the reply row's /api/transform miss runs load, configurationKey misses, and readKinds plus retainedBytes rebuild the whole configuration once per send.
  - Evidence: serverGeneration.ts:139 bumps statics every send; flush at serverCommands.ts:1290 moves its revision; displayScope.ts:437 key covers all 29 kinds, so the reply's load (transform.ts:730->934) re-reads and walks the whole config. No display reader of statics. Fix: drop statics from the read.
- **`CBS1-E1-2`** · Med · confirmed (Opus verifier) · `server/src/prompt/transform.ts:666` · server
  - The zero-load cache probe reads every stored character's revision on each /api/transform request, though it needs only the owner's, members' and sources'
  - Trigger: Store a few hundred characters, open a chat and scroll: every /api/transform first call runs readKindRevisions over the characters kind (C rows), builds a map of all of them, and baseKey loops over all C entries only to skip them.
  - Evidence: transform.ts:666 reads revisions of jobScopeKinds incl. characters (one row per stored character) on every probe; only owner, memo members and target sources are used (:683, :700-703). Revision-only rows, so Med not High. revisionOf per id exists.
- **`CBS1-E2-1`** · Med · confirmed (Opus verifier) · `server/src/prompt/displayScope.ts:454` · server
  - Every display load re-reads and JSON-parses the owner's, members' and sources' whole character records. The loader caches configuration and transcripts by revision, and these character revisions are unchanged.
  - Trigger: Use a \~2 MB card and send a message. The probe's member memo is keyed by chat revision, so each /api/transform after the send loads. Each load calls readRefs and JSON-parses the whole card, although its revision and memoized identity have not changed.
  - Evidence: displayScope.ts:454 passes no cached owner; jobScope.ts:248,:264 -> resourceStore.ts:1939 JSON.parse per load, no store parse cache. Load runs on each new chat revision (transform.ts:677-679,:934), so at least once per send. Not recorded. Gain is mainly for large cards; the same load's transcript re-read is larger.
- **`CBS1-E3-1`** · Med · confirmed, narrower (Opus verifier) · `server/src/prompt/displayScope.ts:522` · server
  - For a chat pinned to a character version, every display load re-reads and JSON-parses the snapshot's whole card record (and queries its revision twice), though snapshots are read-only and unchanged (sibling of CBS1-E2-1)
  - Trigger: Merge an updated card into a character with the default pin-previous option, open its pinned chat and send; each /api/transform load calls store.get(characterVersions, id) and JSON-parses the unchanged snapshot card, then queries its revision again.
  - Evidence: Pinned-chat load parses the snapshot row each time (displayScope.ts:522 -> effectiveCharacter.ts:105 -> resourceStore.ts:1939), uncached, at least once per send. The second revisionOf is a negligible PK lookup. Snapshots can be PUT, so key by revision. Fold into E2-1's cache.
- **`CBS1-E1-3`** · Low · confirmed, narrower (Opus verifier) · `server/src/prompt/transform.ts:667` · server
  - The probe JSON-parses the chat's whole metadata row and re-digests its lore fields and variable guards on each request even when the chat revision has not moved
  - Trigger: Open a chat whose scriptstate holds hundreds of KB of variables and scroll: every /api/transform request runs chatMeta (JSON.parse of meta), stringifies and hashes localLore/loreOverrides, and recomputes guard digests under a fresh inputs object.
  - Evidence: chatMeta parses the whole meta row (chatStore.ts:2205) and baseKey re-hashes lore (transform.ts:619-631) every request at the same chat revision. Per-request guard digests are PERF-05's chosen granularity (runtime-seam-audit 2026-12-03), not new. Small gain.
- **`CBS1-E1-4`** · Low · confirmed (Opus verifier) · `server/src/prompt/transform.ts:217` · server
  - boundResponse serializes every result to measure it, and compressedJson serializes the whole answer again
  - Trigger: Open a chat of 30 long rows with a cold tab cache: each full-text /api/transform answer (up to 4 MiB) is JSON.stringify'd per entry plus byte-counted in boundResponse, then stringified again in compressedJson.ts:85.
  - Evidence: boundResponse stringifies each entry and the skeleton (transform.ts:210-223); compressedJson.ts:85 stringifies the answer again. Extra work is one stringify per answer, at most 4 MiB, and compression costs more. The gain is small and borders on not recommended.
- **`CBS1-E1-5`** · Low · confirmed (Opus verifier) · `shared/cbs/registry.ts:710` · client/shared
  - Eleven registry callbacks compute an unused contextChar (and getDatabase) before contextChat repeats the lookup; on the tab with a chatRef each is a scan of the whole character list
  - Trigger: With hundreds of characters stored, render rows or a GUI template using {{role}}, {{messagetime}} or {{firstmsgindex}}: each occurrence scans the reactive character list twice where once is used; rollp repeats the lookups per die.
  - Evidence: Unused selchar/db confirmed at registry.ts:335,356,400,433,463,487,505,577,633,710,1237; contextChat repeats contextChar. Tab characters = characterList() (parser.svelte.ts:1950), so it is an O(C) find per macro occurrence, microseconds each. Safe: no throw and no extra reactive dependency.
- **`CBS1-E2-2`** · Low · confirmed (Opus verifier) · `shared/cbs/evaluator.ts:235` · client/server/shared
  - dateTimeFormat constructs four Intl.DateTimeFormat objects on every {{date::fmt}}/{{time::fmt}} call, whether or not the format uses a month or weekday name
  - Trigger: A card prints {{date::YYYY.MM.DD}} on every row. Each call (server transform tail, tab pre-pass, prompt assembly) builds and runs four Intl.DateTimeFormat formatters whose output the format never uses.
  - Evidence: evaluator.ts:235-236,:245-246 build Intl.DateTimeFormat as replace arguments, before any match, on every date/time call with a format (registry.ts:1725,:1749). Small constant cost, only cards using the macro. A lazy form keeps output. Not recorded.

## CBS2 (cbs-rendering, cbs-rendering/display, cbs-rendering/runtime, cbs-rendering/transforms)

12 kept: 5 Med, 7 Low.

- **`CBS2-E1-1`** · Med · confirmed (Opus verifier) · `src/ts/parser/transformResults.ts:577` · client
  - Every tab-cache hit and every `same` confirmation rewrites the whole IndexedDB row (source + text) only to bump `used`
  - Trigger: Open a chat with mirrored rows, switch away and back in the same tab: each remounted row's render touches its entry at the hit (transformClient.ts:1269) and again on the `same` answer (:1392); each flush gets and puts the full DiskRow, about 2 x 2 x message size per row.
  - Evidence: transformResults.ts:97 hit touch and :111 confirm touch each do a get plus a full-row put (:572-585). Once the mirror is ready they flush separately (microtask vs network answer), so a chat switch rewrites every mirrored row twice. Not recorded. Cheap fix: confirm bumps memory only.
- **`CBS2-E1-2`** · Med · confirmed (Opus verifier) · `src/ts/parser/parser.svelte.ts:1110` · client
  - parseThoughtsAndTools allocates a 10-char slice and appends one character per character of every formatted body, with no \<Thoughts> fast path
  - Trigger: Open a chat with long rows, or stream a long reply containing '\<': each ParseMarkdown format (ChatBody.svelte:595 -> parser.svelte.ts:1305) runs the per-character slice/append loop over the whole body even when no \<Thoughts> occurs.
  - Evidence: parser.svelte.ts:1110/1124: a 10-char slice plus a one-char concat per character, called unconditionally at :1305 on each non-cached row format and each full-path streaming update. No fast path. The streaming reparse itself is rendering-perf F3; this loop is not recorded. An includes() guard is safe.
- **`CBS2-E2-1`** · Med (filed as High) · confirmed, narrower (Opus verifier) · `src/ts/parser/parser.svelte.ts:2039` · client/server
  - Every CBS-bearing parse reads chatCoordinates eagerly, so reactive callers whose CBS reads no index re-render on every append. The background re-runs its whole ParseMarkdown, including a /api/transform target; custom-GUI rows and style-CBS trims re-run too
  - Trigger: Character whose backgroundHTML has CBS that reads no index (e.g. {{getvar::hp}}). Open the chat, then send a message or let a reply start: each appendMessage reruns BackgroundDom's {#await}, a full ParseMarkdown 'back' plus a background transform target (alone at reply start).
  - Evidence: In single-char chats the per-turn reruns happen anyway: sharedParseArg :2034 -> withCompatChats/chatsOf tracks chat slots, and rows arrive as new objects (chatStore :3383,:3471). :2039 alone causes reruns only on in-place changes (reroll, delete), in group backgrounds, and in style-CBS rows.
- **`CBS2-E3-1`** · Med · confirmed (Opus verifier) · `src/ts/parser/parser.svelte.ts:2129` · client/shared
  - Text that risuChatParser/risuChatParserScoped have just proven plain (isCbsPlainText) is still run through the evaluator, which scans it per character (work charge + string append each, plus the scoped host's preset/persona lookups) and returns it unchanged
  - Trigger: Open a chat of plain (no CBS) multi-KB messages, or stream a reply containing '\<', '\[' or '\$': each row's display pre-pass sends its proven-plain text through the scoped evaluator, which scans it per character and returns it unchanged (the whole reply on every streamed update).
  - Evidence: parser.svelte.ts:2129/:2066 send isCbsPlainText text to evaluator.ts:719 parse; scopedDb finds (:2162), regex :823, per-char spendCbsWork + append :829-1024, returns input :1035. Reached from Chat.svelte:1577 effect per row mount/stream update; no memo. Server sibling GEN2-E2-1.
- **`CBS2-EG-2`** · Med · confirmed (Opus verifier) · `src/ts/parser/parser.svelte.ts:1418` · client/server
  - The first style-history admission of a chat skips the busy test. A streamed reply that opens a \<style> block in a windowed chat reads the whole chat from the server, and adoptChatRead always discards the copy.
  - Trigger: In a chat longer than the 80-row initial window, send a message whose streamed reply contains a \<style> block. Before \</style> arrives, the render sees an unclosed \<style> (:1488). The first admission calls ensureFullChatLoaded, whose copy is refused while isChatStreamedHere. This happens once per chat per page load.
  - Evidence: attempted=-1 (:1378) skips the busy test at :1418. readFullChat→loadChat makes an unlimited chats read, then adoptChatRead→canRefreshChat refuses it while streamed here or with unacked work. Chat.controls.test.ts:521 asserts this read. Once per windowed chat per page load. The :1320 await also stalls the stream render.
- **`CBS2-E1-3`** · Low · confirmed (Opus verifier) · `src/ts/parser/parser.svelte.ts:1612` · client
  - Styled trims serialize the sanitized tree twice (root.innerHTML for noteRenderText, then again for the result)
  - Trigger: Render or stream a reply containing \<style>: shownBody (ChatBody.svelte:945) calls trimMarkdown/trimMarkdownSharingStyles, which read root.innerHTML for noteRenderText (:1612/:1667) and serialize it again for the result (:1613/:1677).
  - Evidence: trimMarkdown :1612-1613 serializes the unchanged tree twice, even when metadata is undefined; trimMarkdownSharingStyles :1667 adds a serialization before the one at :1677. Styled, non-cached trims only. A local variable is safe in trimMarkdown; the shared variant inspects a different string.
- **`CBS2-E1-4`** · Low · confirmed (Opus verifier) · `src/ts/parser/partialEdit.ts:556` · client
  - The bigram fallback's 2,000-char bound never applies (guard always true), so long selections run a refine stage quadratic in selection length, rebuilding the selection's profile per window
  - Trigger: Enable Drag partial edit; drag-select over 2,000 rendered chars of a long message whose source has \*emphasis\* at the selection ends; click edit: exact and anchor miss, fuzzy is skipped (>500), stage 4 refines c x L/10 windows at O(L) each.
  - Evidence: partialEdit.ts:556 is `L>500 || L<=2000`, always true, and no caller sets bigramMaxLen. bigramSimilarity rebuilds the selection profile per window (:327); the refine is up to (M-L)x3L map ops. The path is rare and opt-in (both settings default off). Hoisting the profile keeps scores identical.
- **`CBS2-E1-5`** · Low · confirmed (Opus verifier) · `src/lib/ChatScreens/PartialEditController.svelte:339` · client
  - Block edit captures the block's innerHTML and rewrites it on cancel, though nothing ever modifies the block
  - Trigger: Enable Block partial edit; hover a paragraph, click edit, press Escape: findAndProcessMatches serialized the block (:339) and handleCancel (:511) parses it back into the live element, recreating its nodes.
  - Evidence: Capture at PartialEditController.svelte:339, restores at :431/:511. rg shows no other write to the hovered block, which is always a bodyRoot descendant. The first version c235c6edf also captured and restored without modifying. It serializes per block edit and reparses on cancel; a rare, opt-in path.
- **`CBS2-E2-2`** · Low · confirmed (Opus verifier) · `src/ts/parser/transformClient.ts:815` · client
  - The sourceDigest (pure-JS SHA-256 of the whole source) is recomputed on every render of a cached row or background; it is memoized only per operation, which ends at settlement
  - Trigger: Open a chat whose rows are in the tab cache (switch away and back, or reload after hydration). Each cached row's render sends knownKey, and wireTarget hashes its full source again; a CBS background is hashed again on every append.
  - Evidence: transformClient.ts:815 memoizes the digest per Operation, and settle->forgetOperation (:742,:427) drops it. Each render of a cached row or background hashes the whole source again. One linear hash beside other full-source passes. A WeakMap per entry is safe (transformResults.ts:94).
- **`CBS2-E2-3`** · Low · confirmed (Opus verifier) · `src/ts/parser/partialEdit.ts:245` · client
  - The fuzzy stage's fastEditDistance fills full rows of L cells and allocates an array per window where a 2\*cutoff+1 band suffices (boundedDistance in the same cut); with CBS2-D1-4 it runs at every position
  - Trigger: Enable Block partial edit. In a long message, hover a 150-500 char paragraph opening with \*action\* (anchor stage fails) and click edit: about (M-L) windows x \~33 rows x L cells on the main thread (estimate).
  - Evidence: partialEdit.ts:238/:245: an unbanded row and an array per window, at :470/:491. A band gives the same results at or under the cutoff. Rare opt-in click path (ui.ts:68-69), and most of the cost comes from CBS2-D1-4. A swap to boundedDistance changes acceptance, so land it with D1-4.
- **`CBS2-E3-2`** · Low · confirmed, narrower (Opus verifier) · `src/ts/parser/parser.svelte.ts:1056` · client/server
  - parseInlayAssets awaits each inlay's metadata read (and, without a capable worker, its media read) one after another, so a body with K inlays waits K round trips on a cold cache
  - Trigger: Send a message with three attached images (inlays), reload, open the chat: the row's three inlay metadata GETs run one after another (each awaited in the for loop) and the row renders only after the third; concurrent reads would take one round trip.
  - Evidence: Serial awaits real (:1056-1068), but bootstrap.ts:107 seedInlays (inlays.ts:281-297) fills metaCache at boot, so no metadata GETs after reload. Remains: fallback-mode media reads without a capable worker, and half-lease re-reads (PIPE1-E2-1's consequence).
- **`CBS2-EG-1`** · Low · confirmed, narrower (Opus verifier) · `src/lib/ChatScreens/PartialEditController.svelte:150` · client
  - Each block-hover cache miss deep-clones the block. Clones of {{audio::}}/{{video::}}/{{asset}} media start loading the asset, and an autoplaying copy can never be collected. The edit click repeats this at partialEdit.ts:65.
  - Trigger: Enable block partial edit. Open a chat whose finished row renders {{audio::x}} (or {{video::x}}) inside a p/div. Click the page once, then hover the player. Each hover after a remount or re-render clones the block, and the copied \<source> starts resource selection on a detached copy.
  - Evidence: The clone at :150 happens on each cache miss (setting off by default), and so does innerHTML at partialEdit.ts:65. A cloned media block runs resource selection and loads. 'Never collected' holds only for copies that play; muted video copies are probably visibility-gated and never play (unverified). The audible side belongs to lens D.

## CHARS1 (characters-modules)

6 kept: 1 Med, 5 Low.

- **`CHARS1-E1-1`** · Med · confirmed (Opus verifier) · `src/lib/SideBars/CharConfig.svelte:461` · client
  - One token-count effect re-runs the CBS expansion of description, first message and author's note on every keystroke in any one of them
  - Trigger: Bot-maker mode, CharConfig main tab, a card using {{char}}: each keystroke in the description re-runs the \$effect.pre at :457, which expands the unchanged first message and note too (tokenizer.ts:334 -> risuChatParser) before tokenCountField.ts:51 discards them.
  - Evidence: CharConfig.svelte:457-468: one \$effect.pre expands all three fields via tokenCountInput (tokenizer.ts:334) before tokenCountField.ts:51 dedups. Wrappers keep identity, so a per-field split isolates them. Bot-maker main tab, per keystroke. Plain text is cheap. Not recorded.
- **`CHARS1-E1-2`** · Low (filed as Med) · confirmed, narrower (Opus verifier) · `src/lib/Others/GridCatalog.svelte:59` · client
  - Catalog sorts and copies the whole character list per search keystroke only to show its length; the default view's child list sorts it again
  - Trigger: Open the catalog (opens in Simple view, selected=3) and type in search: GridCatalog's characters derived (only .length used at :200) and MobileCharacters.svelte:46 both run sortAndFilterCharacters (filter, lastChattedAt, localeCompare sort, spreads).
  - Evidence: Code as quoted. The view-3 double sort duplicates this run's UI1-E1-3 (MobileCharacters.svelte:47, same fix) and should merge there at Med. What remains: views 2 and 4 run the full filter, sort and copy only for the :200 count. Rare, non-default views.
- **`CHARS1-E1-3`** · Low · confirmed, narrower (Opus verifier) · `src/lib/Others/GridCatalog.svelte:257` · client
  - Each image-less grid row scans the whole character list via selectedCharacter() on every list change
  - Trigger: Grid view with many portrait-less characters; each search keystroke gives every keyed row a new object (characterCatalog.ts:82), so each image-less row re-runs selectedCharacter() (characterStore.svelte.ts:481, O(N)): O(rows x N).
  - Evidence: GridCatalog.svelte:257 re-runs per keystroke (new row objects, characterCatalog.ts:82). selectedCharacter (characterStore.svelte.ts:481) skips the scan at home and stops at the selected row, so the cost is image-less rows x selected index. Grid is not the default view.
- **`CHARS1-E2-1`** · Low · confirmed (Opus verifier) · `src/lib/SideBars/CharConfig.svelte:459` · client/server
  - For a private-licensed character the editor still expands and server-counts the hidden description and first message on every open and selection; the counts are never shown
  - Trigger: Bot-maker mode on; select a character with license "private": shownTab is forced to 0 (:455), so the effect (:459-462) runs CBS expansion and POST /api/tokens/count for desc and firstMessage, which :658 hides. Probe: CharConfig.emotions.test.ts:321 harness.
  - Evidence: CharConfig.svelte:455 forces shownTab 0 for a private card, :459 passes, :461-462 expand and send two signalled /api/tokens/count requests (tokenizer.ts:205-218). :658 hides the only readers (:667, :675). T2-10 never covered this case. Rare path (imported Realm private cards).
- **`CHARS1-E3-2`** · Low · confirmed, narrower (Opus verifier) · `src/lib/ChatScreens/AssetInput.svelte:118` · client/server
  - The chat's sticker picker previews every non-mp3 additional asset as an \<img>, so fonts, CSS and WebM files are fetched (whole without a service worker) for a preview that cannot render
  - Trigger: A character whose additional assets include a .ttf/.woff2 font or .css file (added in CharConfig's table or from a card); open the chat's sticker picker: each such row mounts LazyFileSrc and an \<img>, fetching the file (whole without a service worker) for a broken preview.
  - Evidence: AssetInput.svelte:110-128 previews every non-mp3 row as \<img>. But the picker sits behind opt-in useChatSticker (DefaultChatScreen:2555). Repeat opens revalidate (assetClient.ts:362 no-cache, 304 at storage.ts:461), so the whole download is the first open per asset on a workerless host.
- **`CHARS1-E3-3`** · Low · confirmed (Opus verifier) · `src/lib/Setting/Pages/Module/ModuleMenu.svelte:459` · client/server
  - With asset previews on, the module editor previews every non-mp4/mp3 module asset as an \<img>, fetching fonts, CSS and WebM for nothing; CharConfig's same table limits previews by extension
  - Trigger: Turn on Use Additional Assets Preview, edit a module whose assets include fonts/CSS/WebM, open its Additional Assets tab: each such row fetches the file via LazyFileSrc for an \<img> that cannot render; CharConfig.svelte:1087 gates previews by extension.
  - Evidence: ModuleMenu.svelte:458-474 previews non-mp4/mp3 assets as \<img> with no extension test. CharConfig.svelte:1087 has one, and the picker (:388-404) accepts fonts, CSS and WebM. Opt-in setting; the fetch path is the same as E3-2. Not recorded. The fix is cheap; a rare extension could lose its preview.

## CHARS2 (characters-modules)

4 kept: 4 Low.

- **`CHARS2-E1-1`** · Low · confirmed (Opus verifier) · `src/ts/pngChunk.ts:233` · client
  - A PNG card import decodes every text chunk's value in the counting pass and again in the reading pass; both passes throw the asset text away
  - Trigger: Import a PNG card with large chara-ext-asset\_\* chunks as a File (picker, drop, #import=): countPngAssetChunks (characterCards.ts:388) reads only keys, and the Blob reading pass (:439-440) reloads by range, yet readGenerator decodes each value (pngChunk.ts:233) in both passes.
  - Evidence: pngChunk.ts:233 decodes every tEXt value with no opt-out. The count pass (characterCards.ts:254) reads only key, the Blob range pass (:439-440) drops value, and the loader decodes again (:239). Rare path (each File/Blob PNG import), linear in asset text. Not recorded.
- **`CHARS2-E2-1`** · Low · confirmed (Opus verifier) · `src/ts/characters.ts:288` · client/server
  - An HTML chat export reads the chat's whole Structured Memory record set (package with trash, threads, facts) only to decide a notice that the first listing read already decides
  - Trigger: Open a chat with Structured Memory pages, Export -> 'Export as HTML File': after the contents GET, /package?includeTrash=1, /threads and /facts are read (paged); the HTML and its notice depend only on rows/failure, which the contents read gives.
  - Evidence: characters.ts:288 reads full records in mode 2; HTML body never reads them; notice :504-506 reduces to failed\|\|rows, and rows is set by the listing (structuredMemory:2428/2446). Only side effect: receipts kept in .idat if a record read fails after the listing. Not recorded. Rare path.
- **`CHARS2-E2-2`** · Low · confirmed (Opus verifier) · `src/ts/characters.ts:171` · client/server
  - A PNG picked as a character portrait is stored with every text chunk: card chara/ccv3 text is stored for nothing, and its chara-ext-asset\_\* chunks are copied into every later PNG export (all its text into the CharX x_meta JSON)
  - Trigger: Export a character with assets as V3 PNG (A.png); pick A.png as another character's portrait; it is stored whole. Export that character as PNG: A's asset chunks precede its own and are re-uploaded on import; as CharX: x_meta/main.json holds A's text.
  - Evidence: characters.ts:171 stores picked bytes whole; streamWriter.init drops only chara/ccv3 (pngChunk.ts:54), so foreign chara-ext-asset\_\* chunks reach PNG exports and are re-uploaded on import (:433-455); CharX x_meta gets all text (:2087-2099). Only card PNGs; rare; not recorded.
- **`CHARS2-E3-1`** · Low · confirmed (Opus verifier) · `src/ts/process/modules.ts:99` · client/server
  - A module CharX export without an icon stores /none.webp as an asset and reads it back from the server, though the card exporter falls back to the same file itself for an empty portrait
  - Trigger: Settings > Modules, a module with no icon: Download > CharX. The tab hashes /none.webp, POSTs /api/assets/missing (on a fresh server also /api/write), then GETs the asset back. With char.image left empty, readCardExportImage fetches /none.webp itself. The output is byte-identical.
  - Evidence: modules.ts:96-99 saves /none.webp; characterCards.ts:1855 reads it back, :1856 blanks char.image before createBaseV3 (:1951); with "" :1102 fetches same bytes, ccdefault uses img (:1968-1970). Output identical. Not recorded. Rare manual path, constant cost.

## CHATSTORE1 (chat-store)

3 kept: 3 Low.

- **`CHATSTORE1-E1-1`** · Low · confirmed (Opus verifier) · `src/ts/storage/chatFieldDraft.svelte.ts:71` · client
  - A started lore field draft deep-copies and serializes its whole array on every generation-progress frame (and send, follow or lock change), because its write effect tracks the send fence that reads runningGenerations()
  - Trigger: Open the Lorebook panel once (starts the local lore draft), then let a reply stream in another chat, tab or device (or another person on a shared instance): each \~1 s progress frame re-runs the draft effect, which deep-copies and serializes the whole local lorebook and writes nothing.
  - Evidence: chatFieldDraft:69-71 reads the fence tracked; runningGenerations reads every SvelteMap key source (map.js:278) and upsert sets a fresh entry per frame (generationProgress:79), so \~1/s per foreign job the effect re-snapshots+stringifies the field. Not recorded (CE05 is per-edit).
- **`CHATSTORE1-E1-2`** · Low · confirmed (Opus verifier) · `src/ts/chatMemos.ts:29` · client
  - listChatMemos builds fresh { id, memo } wrappers on every evaluation, so any memo action re-runs every card of the memo panel's keyed list (with Markdown on, re-renders and sanitizes every card)
  - Trigger: In the memo panel with Markdown on and many memos, pin, save, add or delete one memo: listChatMemos returns new wrappers for all memos, so the keyed list re-runs every card and renders and sanitizes every card's Markdown again, not only the changed one.
  - Evidence: chatMemos:29 makes new wrappers; MemoPanel each keyed by item.id gets EACH_ITEM_REACTIVE+IMMUTABLE (EachBlock.js:52-84, each.js:318), so each memo action reruns every card's {@html parseMarkdownSafe} when memoMarkdown is on. Rare action, off by default.
- **`CHATSTORE1-E1-3`** · Low · confirmed, narrower (Opus verifier) · `src/ts/storage/chatEdits.ts:32` · client
  - editChatSync hands its private structuredClone draft to applyChatResult, which JSON-clones the whole chat once more
  - Trigger: On the reroll-by-removal path in a long chat, press reroll back or forward (rerollHistory.move -> editChatSync): the private structuredClone draft is JSON-cloned again by applyChatResult, one extra whole-chat copy per press.
  - Evidence: Extra JSON clone at chatStore:5581 of editChatSync's private draft is real, but all callers sit on the reroll-by-removal fallback: server always sends rerollInPlace:true (routes/events.ts:228). Small gain; fix touches shared applyChatResult.

## CHATSTORE2 (chat-store)

7 kept: 1 Med, 6 Low.

- **`CHATSTORE2-E1-1`** · Med · confirmed (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:2352` · client/server
  - Consecutive patchLore ops never coalesce: each lore keystroke queues its own op with two whole-field copies, and the server rewrites the whole metadata row once per op
  - Trigger: Open a chat with 2+ lore overrides and type a sentence into one override's content box. Each keystroke goes setChatMeta -> lorePatch -> enqueueLocalEdit push. The next save sends K ops, the server does K whole-meta parse/serialize/UPDATEs, and each journal flush clones 2K whole arrays.
  - Evidence: coalesce has no patchLore case (chatStore.svelte.ts:2352). Each lore input flush is a setChatMeta (chatFieldDraft.svelte.ts:68-83), and the server rewrites the whole meta row once per op (server chatStore.ts:3053-3086). CE05 predates patchLore and covers only the client copy.
- **`CHATSTORE2-E1-2`** · Low · confirmed (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:1196` · client
  - snapshot() and withChatsCopy deep-copy each chat twice (\$state.snapshot, then a JSON round trip)
  - Trigger: Branch or copy a long chat: the create send goes through sendChat -> projectChat -> snapshot. Or with a plugin chatOutput listener, every reply runs withChatsCopy, which copies each of the speaker's active chats twice. Reroll history navigation goes through captureChatBaseline the same way.
  - Evidence: snapshot()=clone(\$state.snapshot) (:1195) and :1743 build two full copies (Svelte 5.57.1 clone.js:56-104). The callers are a few-per-session create, replace, baseline and plugin paths. The gain is one tree build. Not recorded.
- **`CHATSTORE2-E1-3`** · Low · confirmed (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:7077` · client
  - Every create group sent builds a clone plus a sorted-key canonical JSON of the whole chat that only a 409 recovery reads
  - Trigger: Branch, copy or import a chat with a long history. The save cycle's takeChatWork -> sentGroup computes canonicalChat(create.chat) on every send and resend, but recoverChatConflicts reads it (line 7729) only on a conflict.
  - Evidence: sentGroup :7077 builds canonicalChat on every create send. The only reader is recoverChatConflicts :7729, which runs on a conflict. O(chat bytes) per create, a few times a session. A lazy form must use the create as first sent, because :7700 respreads ops.
- **`CHATSTORE2-E1-4`** · Low · confirmed, narrower (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:1913` · client
  - chatEntry, entryAt and the open-chat binding source scan the proxied ids array with includes, although the indexed isMember exists
  - Trigger: Use a character with hundreds of chats. Each {{user}} in a row render goes getUserName -> checkPersonaBinded -> chatEntry, an O(N) proxied scan that also tracks every element. Collection applies call entryAt once per id, which is O(N^2).
  - Evidence: The CPU part holds: an O(position) proxy scan per chatEntry call and O(N^2) entryAt per collection apply (:8883, :8924). The reactivity claim fails: bumpChatMembership (:729) notifies isMember readers on every membership write, and includes reads length, which each splice changes.
- **`CHATSTORE2-E1-5`** · Low · confirmed (Opus verifier) · verifier's rating note: Low (not recommended) · `src/ts/storage/chatStore.svelte.ts:620` · client
  - retiredGenerations gains one id per followed generation and is never pruned or cleared
  - Trigger: Keep one tab open through a long session of replies, rerolls and continues. Each job end calls retireGeneration, which adds the id to the set. Nothing ever deletes from it, not even seedChats or assembleChats.
  - Evidence: The set is add-only (:620), with no delete or clear. It holds one UUID per generation (an estimated \~100 B each) and lookups are O(1). Pruning risks a late feed list re-locking a message, the case :605-609 keeps the set for. The fix costs more than the gain.
- **`CHATSTORE2-E2-1`** · Low · confirmed (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:905` · client
  - A created chat's journal create snapshot (a whole projected copy) stays cached in a chat-keyed WeakMap after its create is sent, for the held chat object's lifetime, and takeChatWork projects the same chat again for the create op
  - Trigger: Branch/copy/import a long chat while a save request is in flight, offline, or hide the tab at once: the journal projects the create snapshot (:905), takeChatWork re-projects it (:6958), and after the ack the copy stays until the chat is replaced or evicted.
  - Evidence: createSnapshots has only get :902 and set :905, never deleted. After the take (:6958-6960), pending.delete clears the journal copies, which leaves the WeakMap as the only holder. The held proxy outlives the ack. Built only if the journal flushes before the take (cycle in flight, backoff, hide). Rare and bounded by held chats.
- **`CHATSTORE2-E3-1`** · Low · confirmed (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:1666` · client/server
  - Memo and bookmark previews re-read every off-window source row on each install of the chat, since the row cache is valid only at the exact chat revision; ids the transcript proves gone are re-requested on every run
  - Trigger: Open the memo panel or bookmark list on a chat longer than 30 messages with memos/bookmarks on old messages, then let a reply generate: each \~3 s checkpoint (or own save, feed delta) re-sends the same chatRows read. Deleted bookmarked ids are requested on every open.
  - Evidence: chatStore:1666 keeps cache only at chatReadRevision; each install bumps chatInstallVersion (:3875, :7419), panels re-run (MemoPanel:70-75, BookmarkList:44-51), :9717 re-requests all off-window and gone ids. Checkpoint every 3 s via writeOwn->emitRecords->chatPatch. Rare panel path; not recorded.

## DIAG1 (diagnostics)

10 kept: 3 High, 2 Med, 5 Low.

- **`DIAG1-E1-1`** · High · confirmed (Opus verifier) · `server/src/data/requestHistory.ts:736` · server
  - With content capture on, each describe/firstByte/exchange/finish UPDATE rebuilds the whole request record including the stored prompt (up to 2 MiB) and rewrites its pages to the WAL when the length changes; row reads walk the prompt's overflow chain
  - Trigger: Content capture on; send a message with a \~500 KiB prompt. Probe: begin(content:true), setPrompt(512 KiB), then describe/firstByte/finish each grow storageMetrics().walBytes by \~512 KiB vs 1-2 frames for a content-off row.
  - Evidence: Prompt (col 23) precedes exchange_count..interceptions; setPrompt (requests.ts:825/1498) precedes describe/firstByte/finish, each a size-changing UPDATE that rewrites the overflow chain. Only the 2nd exchange changes size, so \~3 rewrites per request. Old installs keep content on (d637c53e8).
- **`DIAG1-E1-2`** · High · confirmed (Opus verifier) · `server/src/llm/historyObserver.ts:67` · server
  - With content capture off (default), every LLM request still JSON-serializes and redacts the whole prompt and redacts each exchange's whole body/header/URL/response, then the store opens a write transaction, finds content off, and drops them
  - Trigger: Content off (new-install default); send any message. Probe: requestCapture harness with content: () => false, wrap history.setPrompt/exchange to log sizes: they receive the full redacted prompt and body; get(id) has prompt null, exchanges null.
  - Evidence: historyObserver.ts:67-69 always defines prompt/exchange; requests.ts:553-566 stringifies and redacts the prompt, :659-671 redacts each exchange; store drops both at requestHistory.ts:1012,1101. Default off (normalize/providers.ts:58); job log is a no-op (requests.ts:846).
- **`DIAG1-E3-1`** · High · confirmed (Opus verifier) · `server/src/data/requestHistory.ts:691` · server
  - At either cap, each prune reads seq, bytes of the 64 oldest request rows to remove one or two; bytes lies after prompt, so with content rows each of the 64 reads walks that row's prompt overflow chain (sibling of DIAG1-E1-1 and DIAG1-E1-4)
  - Trigger: With requestHistoryContent on (kept by every pre-2026-12-02 install), fill the history to 1,000 rows or 512 MiB; each later LLM request's prune (and each growing write at the byte cap) reads bytes of the 64 oldest rows through their stored prompts to delete one row.
  - Evidence: requestHistory.ts:691/:852 steps 64 rows, :858-864 deletes 1 at the row cap; bytes after prompt since fcb035f44; per request via requests.ts:783->:530->historyObserver.ts:55->:1002->:878. Applies to content-on legacy installs (d637c53e8) on auto_vacuum=0 files. Sibling of E1-1, unrecorded.
- **`DIAG1-E1-3`** · Med · confirmed (Opus verifier) · `server/src/data/requestHistory.ts:878` · server
  - Every history write calls limitOf(), which in the server reads and JSON-parses the whole providers record from SQLite, 6 to 8+N times per generation, though the cap changes only on a providers write app.ts already observes
  - Trigger: Send any message. Probe: createRequestHistory({limit: spy}); one beginJob/begin/describe/firstByte/finish/finishJob sequence calls spy 6 times; in the server each is resources.get(providers) + JSON.parse.
  - Evidence: limitOf() at :878 runs before pruneTo's in-memory gate; app.ts:584 -> readProviders -> resourceStore readOne (select + JSON.parse, no cache). Called from beginJob, begin, describe, firstByte, finish, finishJob (6 per one-request generation). Not recorded.
- **`DIAG1-E1-4`** · Med · confirmed (Opus verifier) · `server/src/data/requestHistory.ts:667` · server
  - At the row cap, every job admission prunes one row with ORDER BY seq DESC LIMIT 1 OFFSET \<limit>, walking limit (default 1,000, up to 10,000) entries
  - Trigger: After limit jobs are recorded, each new generation. Probe: limit 10,000 with 10,000 jobs, time beginJob vs limit 10 with 10 jobs; per-admission cost grows with the cap.
  - Evidence: At the cap each beginJob (:1266-1268) makes totalJobRows=limit+1 and pruneJobs (:666-669) steps `limit` rowid entries via OFFSET to delete one. The 12-03 Promote 1 fix (9499e2a5f) gated only off-cap prunes. Absolute cost is small, but the fix is one statement.
- **`DIAG1-E1-5`** · Low · confirmed (Opus verifier) · `shared/diagnostics.ts:574` · client/shared
  - apiRouteTemplate splits each of the 157 route templates again on every call, and the collector calls it for every same-origin API fetch, success or not
  - Trigger: Any app fetch: collector.ts:392 wrapped fetch -> :408 describeFetch -> :352 apiRouteTemplate. Probe: 100k calls for /api/resources/batch vs templates split once at load.
  - Evidence: diagnostics.ts:574 splits inside the loop over 156 templates; collector.ts:408->352 calls it for every same-origin API fetch before the outcome is known. Constant microseconds per fetch; splitting once at load is safe.
- **`DIAG1-E1-6`** · Low · confirmed (Opus verifier) · `server/src/data/requestHistory.ts:748` · server
  - Indexes requests_character, requests_chat_id, jobs_character, jobs_chat_id are written on every insert/delete but serve only a lone chaId or chatId filter no product caller sends
  - Trigger: Every request/job insert. Probe: EXPLAIN QUERY PLAN for every product list/share/job statement shape; none uses the four indexes (viewers send chaId+chatId together or neither).
  - Evidence: Only list filters use cha_id/chat_id. Both viewers send both ids or neither (currentChatRef). requests_chat/jobs_chat serve that shape; index names appear only in their CREATE lines. Added by SRV1-11 (05bd1b1ee) to cover route-accepted lone filters, so the owner may keep them.
- **`DIAG1-E2-1`** · Low · confirmed (Opus verifier) · `server/src/llm/historyObserver.ts:89` · server
  - With content capture on, every provider exchange after a request's 32nd is still redacted whole (body, header, URL, response) and written through a write transaction, though the store keeps only its count (sibling of DIAG1-E1-2)
  - Trigger: Content capture on; an MCP character whose model calls tools for 33+ rounds in one reply (job budget MAX_JOB_TOOL_CALLS=64). Each later fetch: requests.ts:661 redactLogEntry over the growing body, then requestHistory.ts:1108 drops it and only counts.
  - Evidence: historyObserver.ts:89 forwards every exchange; requests.ts:659-671 redacts body/header/url/response first; store keeps content only below 32 (requestHistory.ts:1108), else countExchange. Up to \~65 fetches (requests.ts:58-59). Content-on and long tool loops only. Worth doing only inside E1-2's fix.
- **`DIAG1-EG-1`** · Low · confirmed (Opus verifier) · verifier's rating note: Low (not recommended) · `server/src/data/requestHistory.ts:907` · client/server
  - Expanding a request row reads every kept exchange with .all() and JSON-encodes the whole record (JSON.stringify, Buffer.from) in one synchronous step on the event loop; a long tool-loop content row reaches about 66 MiB (estimate), and every expansion repeats it
  - Trigger: Content capture on; a job making 31+ tool calls in one request over a chat whose provider body is 2 MiB+ (images, long context); expand that row in Server history. The viewer refuses to cache records over 4 MiB, so each re-expansion repeats the whole read and encode.
  - Evidence: Path checks out: routes/requestHistory.ts:244 -> data :1247 -> :907 .all(), then compressedJson.ts:85/:92 runs before the first await. 32x2 MiB is reachable (tool loop bounded only by the 64-call job budget), and >4 MiB rows are not cached. Streaming still does the stringify work and adds consistency risk. D-gap noted the same issue.
- **`DIAG1-EG-2`** · Low · confirmed (Opus verifier) · verifier's rating note: Low (not recommended) · `server/src/data/requestHistory.ts:1331` · client/server
  - Delete all frees the whole history in one synchronous BEGIN IMMEDIATE: with foreign_keys = ON the requests delete runs row by row (no truncate path), and on auto_vacuum = 0 files every overflow page of every stored prompt, body and response is read to free it (\~131k pages at 512 MiB)
  - Trigger: Content capture on, history file from before 2026-12-02 (auto_vacuum = 0), history near the 512 MiB cap; press Delete all in Server history. Every other request, including a streaming generation, waits until the delete commits.
  - Evidence: One BEGIN IMMEDIATE (:541) runs DELETE requests row by row (FK on :722, cascade :753), and auto_vacuum=0 holds for legacy files (sqliteMaintenance.ts:20). Truncation would walk the same overflow chains, so only replacing the file saves much, and that needs a sequence carry. Rare owner action, same as HISTORY-E3-2. D-gap noted it.

## DIAG2 (diagnostics)

3 kept: 3 Low.

- **`DIAG2-E1-1`** · Low · confirmed, narrower (Opus verifier) · `src/lib/Others/RequestLogs/requestLogView.ts:1` · client
  - Opening any settings page (and the Structured Memory Pages tab) loads and evaluates Highlight.js core and its JSON grammar, because DiagnosticsPanel/TrafficPanel/PagesTab import copyText/formatBytes from the module that statically imports highlight.js
  - Trigger: Open Settings -> Model (no code block, no request logs): SettingRenderer.svelte:6 -> settingRegistry.ts:15 -> SettingCustom.svelte:3 -> customComponents.ts:23,25 -> DiagnosticsPanel:5/TrafficPanel:4 -> requestLogView.ts:1-6 loads hljs core (\~19.7 KB min, 7.8 KB gz in an older build).
  - Evidence: The static chain SettingRenderer:6 -> settingRegistry:15 -> SettingCustom:3 -> customComponents:23,25 -> Diagnostics/TrafficPanel -> requestLogView:1-6 loads hljs once per page load. The PagesTab part duplicates SM5-E1-3 in this run. Only the Settings path is new. Merge the two; the module split fixes both.
- **`DIAG2-E1-2`** · Low · confirmed (Opus verifier) · `src/lib/Others/RequestLogs/ServerRequestHistory.svelte:120` · client
  - Every request detail read is re-serialized to JSON and UTF-8-encoded whole only to measure it for the detail cache (even far over the 4 MiB cap), though the record carries its stored size in bytes
  - Trigger: With content capture on, run a long-prompt generation, open Request logs -> Server history, expand the row: :494 toggle -> :343 loadDetail -> :329 cacheDetail -> :120 JSON.stringify + TextEncoder.encode of the whole record.
  - Evidence: ServerRequestHistory.svelte:120 stringifies and encodes the whole record before the 4 MiB check (:121), once per uncached expansion. record.bytes (shared/requestHistory.ts:61, NOT NULL at server requestHistory.ts:737) is already in hand. Rare path, one-line fix. Not recorded.
- **`DIAG2-EG-1`** · Low · confirmed (Opus verifier) · `src/lib/Others/RequestLogs/LogField.svelte:80` · client
  - Expanding a captured request row renders the whole prompt and every kept exchange's fields into the DOM at once (above 256 KiB each field is escaped by three regex passes, kept as an HTML string, and parsed via innerHTML), though each box shows about nine lines; a long tool-loop row is about 66 MiB of text (estimate)
  - Trigger: Content capture on; a job with 31+ tool calls in one request over a body at the 2 MiB cut. Open Request logs > Server history, expand the row: about 66 MiB (estimate) is escaped, HTML-parsed and laid out in 33 pre blocks; re-expansion repeats it (no cache over 4 MiB).
  - Evidence: Code as quoted: ServerRequestHistory.svelte:606-654 renders every field whole; LogField:80 escapes >256 KiB (requestLogView.ts:17-18); Svelte 5.57.1 html.js:84 innerHTML. 12rem box clips paint only. Not recorded. Rare debug path, so Low. Most of the cost is DOM layout, not the escape.

## DRAFT (draft-recovery)

4 kept: 1 Med, 3 Low.

- **`DRAFT-E1-1`** · Med · confirmed (Opus verifier) · `src/ts/storage/journalRecovery.ts:1501` · client
  - Every boot builds a full chat-list entry for every chat of every character, twice (:1501, :1605-1609), only to read ids, even when no chat or order row needs that membership
  - Trigger: Open or reload the app with the journal on and a large library, nothing unsaved: loadData (bootstrap.ts:117) awaits recoverJournal, which calls chatList for every character twice on the boot path inside the 5 s recovery deadline
  - Evidence: journalRecovery.ts:1501 and :1605-1609 run unguarded each boot (bootstrap.ts:117), building chatList entries (chatStore :1888,:1946, metaOf) for all chats; membership is read only for current-epoch chat/order rows (:1508,:1530,:1595-1626,:1635). Grows with total chats, once per load.
- **`DRAFT-E1-2`** · Low · confirmed (Opus verifier) · `src/ts/storage/recoveryDrafts.svelte.ts:42` · client
  - The 60 s expiry tick re-maps every draft to a new object, so the open Recovered changes dialog re-runs recoveryDraftDetails per row, re-parsing each record draft's JSON three to five times every minute
  - Trigger: Have a large record draft (e.g. a character captured at a conflict), open Review and leave the dialog open: each 60 s tick gives every row a new entry, its {@const details} recomputes, and journalRecovery.ts:828/:744/:753 parse the text again
  - Evidence: expire (:105,:109) makes entries map new objects (:42); keyed-by-id each makes items reactive (each.js:318), so details (RecoveryDrafts.svelte:157) re-parse record drafts every 60 s while the dialog is open. Non-character records: 2-4 parses. Rare path.
- **`DRAFT-E2-1`** · Low (filed as Med) · confirmed, narrower (Opus verifier) · `src/ts/storage/draftJournal.ts:1341` · client
  - When one journal write both removes and writes layers of the same key (each save cycle's dispatch flush for a journaled record or chat), writeBatch reads that row up to four times and may put it twice, re-walking its size, instead of one read and one put
  - Trigger: Edit a \~200 KiB character, pause so `latest` is journaled, let the save dispatch (sent write + latest removal in one write: 2 full gets, delete+put); keep typing until the ack: write(\[latest'\],\[remove sent\]) over {sent,latest} does 4 get(key) and 2 put(key) in one transaction.
  - Evidence: Code as quoted (4 gets/2 puts). Not every save: markKey sets the cycle timer first (resourceSync:1553-1554) and flushJournal clears the journal timer (:981-984). The path runs only when edits overlap a save in flight over \~500 ms (runCycle :3282), or on backoff or hide. Chat sends don't reach it. Small local cost.
- **`DRAFT-E2-2`** · Low · confirmed (Opus verifier) · `src/ts/storage/draftJournal.ts:1951` · client
  - listComposerValues cursors the whole draft\\0 key range, deserializing and validating every record, chat and order recovery draft (up to 64 MiB) only to discard it, though composer recoveries all sit under draft\\0composer\\0
  - Trigger: With any record/chat/order recovery draft stored, open Settings (chat screen unmount), delete a chat, or wait for the 30 min inlay claim poll: listComposerValues reads the whole draft\\0 range and deserializes each resource draft only to skip it.
  - Evidence: draftJournal.ts:1951-1964 cursors all of draft\\0, but :1962 admits only keys draftKey(composerRecoveryId(..)) = draft\\0composer\\0..., so narrowing the range changes nothing. Callers verified: boot, every 30 min, chat-screen unmount, chat removal. Waste only while resource drafts exist.

## GEN1 (server-generation)

10 kept: 4 High, 5 Med, 1 Low.

- **`GEN1-E1-1`** · High · confirmed (Opus verifier) · `server/src/jobs/generationJobs.ts:729` · server
  - Every admitted job re-serializes every stored message of its chat (chatBaseline), text the store had just read and discarded
  - Trigger: Send in a long chat: POST /api/generations -> create (:2927) -> readChatSource (:3012, parses every row) -> chatBaseline (:3015) -> JSON.stringify per row (:729). Once per send/continue/reroll, proportional to chat bytes.
  - Evidence: create :3012 readChatSource -> chatStore.ts:4441-4449 parses each row and drops its text; chatBaseline :729 stringifies every row again, per admitted job, no cache. Parse is reused by loadJobScope; stringify is not needed. Not recorded (SD01 was the checkpoint path).
- **`GEN1-E1-3`** · High · confirmed (Opus verifier) · `server/src/jobs/chatResult.ts:91` · server
  - Every trigger stage that runs deep-copies the whole result chat again only to guard an id rename that is almost never needed
  - Trigger: Card or module with one Lua trigger that leaves the chat alone; send in a long chat. input/start/output runOnCopy -> applyTriggerChat -> structuredClone(result) at :91 each stage, though no id is renamed.
  - Evidence: chatResult.ts:91 clones whole result; only :92/:97/:104 write next. Reached via runSetup.ts:459 on every stage with triggers (Lua runs every mode). GEN2-E1-2 excludes Lua stages. Op values are serialized at prepare, so no aliasing.
- **`GEN1-E2-1`** · High · confirmed (Opus verifier) · `server/src/jobs/chatResult.ts:120` · server
  - Every trigger stage that runs JSON-serializes every message and metadata field of the baseline and of the result to find what changed, though trigger edits replace the objects they change
  - Trigger: Card or module with one Lua trigger (selected in every mode); send in a chat of thousands of messages. input, start and output stages each stringify every row and metadata field twice at chatResult.ts:120/:259 and write nothing.
  - Evidence: chatResult.ts:118-121/:259 stringify every baseline and result row and meta field on each stage that runs (Lua selected every mode, triggers.ts:276; runSetup.ts:459). Not counted by GEN2-E1-2 or GEN1-E1-3. Edits replace objects. Gain needs triggers.ts:479 shallow copy plus GEN1-E1-3.
- **`GEN1-EG-2`** · High · confirmed (Opus verifier) · `server/src/translation/runner.ts:667` · server
  - Every finished send's translation hand-off reads and parses the whole chat (every message row) before checking the translator settings, which by default hand nothing over (cut TRANSL)
  - Trigger: Default settings (translator ""), chat with \~3,000 messages; send. runner.ts:670 handOffTranslations -> translation handOff :667 readRefs with chats parses every message row, then :673-681 returns \[\] before done is emitted.
  - Evidence: translation/runner.ts:667-669 parses every message row (chatStore.ts:4441-4449, :1701) before the settings test at :673-684; defaults translator ""/google return \[\]. Runs on every send, synchronously before done (prompt/runner.ts:670, :324). Not recorded.
- **`GEN1-E1-2`** · Med · confirmed (Opus verifier) · `server/src/jobs/generationJobs.ts:2991` · server
  - Admission parses the chat's whole metadata twice per send: store.chatMeta for two fields, then readChatSource again
  - Trigger: Send in a chat with large metadata (memos, oocLog, HypaV3 data): create -> store.chatMeta (:2991, JSON.parse(meta)) for characterVersionId/loreOverrides, then readChatSource (:3012) parses the same meta again.
  - Evidence: store.chatMeta :2991 -> chatRecord JSON.parse(row.meta); readChatSource :3012 parses the same meta again in the same sync create. meta is used only for characterVersionId and loreOverrides. Not recorded (SRV1-7 is about writes).
- **`GEN1-E1-4`** · Med · confirmed (Opus verifier) · `server/src/jobs/generationJobs.ts:2992` · server
  - A send in a pinned chat parses the card snapshot record at admission and again in loadJobScope; the admission snapshot does not carry it
  - Trigger: Merge an updated card (default pinPrevious), send in an older chat: create -> overlayPinnedVersion store.get (:2992) parses the snapshot; runner -> loadJobScope (jobScope.ts:410) parses it again.
  - Evidence: Pinned chat: overlayPinnedVersion :2992 -> store.get parses the snapshot record, then loadJobScope jobScope.ts:410-415 parses it again. AdmissionSnapshot carries only chat and owner/binding records. Card-sized, per send, pinned chats only. Not recorded.
- **`GEN1-E2-2`** · Med · confirmed (Opus verifier) · `server/src/jobs/generationJobs.ts:812` · server
  - Each own write that changes the job chat's metadata parses and re-serializes the whole stored metadata, then its patch parses it twice more and JSON-compares every field to find the one field the store already knew changed
  - Trigger: Chat with large metadata (100 memos of 5 KiB); Lua trigger sets one chat variable; send. The flush's meta write runs parse+stringify at :812, parse at :857, parse at :2028 and per-field sameJson to send a one-key metaFields.
  - Evidence: generationJobs.ts:812 parse+stringify, :857 parse, :2028 parse plus chatMetaFields per own meta write (flush jobScope.ts:815-848, runner meta writes); all tabs use meta=fields. Not recorded. Med: metadata usually small, one parse stays for stale socket bases.
- **`GEN1-EG-1`** · Med · confirmed (Opus verifier) · `server/src/prompt/memory/memoryTasks.ts:778` · server
  - Each background memory task's start parses the presets, model presets and personas records in readChatBindingState and again in loadJobScope; a Structured Memory chat at the default everyTurn cadence starts one task per send (cut MEM1)
  - Trigger: Structured Memory chat, default cadence, several presets/personas; send twice. The due hand-off starts a task: startChecks -> memoryScope -> loadTaskScope parses the three singletons at :778 (readRefs) and again at :798 (loadJobScope readKinds).
  - Evidence: memoryTasks.ts:778 readChatBindingState parses the three singletons (resourceStore.ts:1937-1939, no cache), records dropped; :798 loadJobScope without admission re-parses them (jobScope.ts:303-311). One start per send at default everyTurn (structuredMemory.ts:3080, window.ts:469-478). Not recorded.
- **`GEN1-EG-3`** · Med · confirmed (Opus verifier) · `server/src/translation/runner.ts:688` · server
  - In an auto-translating chat, each send's hand-off parses the three binding records in readChatBindingState, then the first handed message's translate parses them again in loadJobScope in the same synchronous turn (cut TRANSL)
  - Trigger: LLM translator, message target, chat Auto Translate on; send. handOff :688 readChatBindingState parses presets/modelPresets/personas; :711 translate -> :570 loadJobScope parses all three again before any await.
  - Evidence: runner.ts:688 readChatBindingState (records dropped), then :711 translate -> :570 loadJobScope (no admission) re-parses the three records in the same synchronous turn. Per send in auto-translating chats; small beside per-message scope loads and LLM calls.
- **`GEN1-E3-2`** · Low · confirmed (Opus verifier) · `server/src/jobs/chatBinding.ts:94` · server
  - readChatBindingLookup parses the presets, model presets and personas records and drops them; its only caller (Structured Memory contents and scene budget) then parses all three again in loadJobScope
  - Trigger: Open a chat's Structured Memory panel (GET /api/memory/structured/:c/:k): writerBlockingReason -> boundMemoryScope -> readChatBindingLookup parses the 3 settings singletons, then loadJobScope readKinds parses them again. Same on Record's scene budget.
  - Evidence: chatBinding.ts:94-100 parses the 3 singletons and drops them. The only caller, structuredMemory.ts:224, then calls loadJobScope with no admission, and jobScope.ts:308 readKinds parses them again (resourceStore.ts:1937-1945, no cache), in the same sync call. The path runs on panel opens only, so the gain is small.

## GEN2 (server-generation)

13 kept: 4 High, 5 Med, 4 Low.

- **`GEN2-E1-1`** · High · confirmed, narrower (Opus verifier) · `server/src/prompt/assemble.ts:1873` · server
  - Every send re-reads every image inlay of the whole history and, for a model without image input, re-captions each with the local model; nothing caches a caption
  - Trigger: Chat with N image inlays, main model without image input. Each send (each speaker/round, previews too) runs N disk reads plus base64 and N queued local caption inferences over the whole history before trimming, recomputing identical captions every time.
  - Evidence: Caption path holds: assemble.ts:1822 loops the whole eligible history, :1873 captions each image per send. No cache, and transformersWorker.ts:87-104 also reloads the pipeline per call. Narrower: an image-input model sends the bytes, so only reads for trimmed entries are waste.
- **`GEN2-E1-2`** · High · confirmed (Opus verifier) · `server/src/jobs/runSetup.ts:424` · server
  - A trigger stage whose job has triggers, none for that stage, still makes three whole-chat deep copies, two whole-chat JSON passes and a card copy at input, start and output
  - Trigger: Card with only non-Lua start (or manual) triggers, or a module with only display triggers. Each send: input/output (and start) stages pass the any-mode hasTriggers guard, clone the chat 3x, JSON-diff every message 2x, change nothing.
  - Evidence: runSetup.ts:424 is mode-blind, then :427, triggers.ts:395 and :479 copy. triggerSelected (:623) skips other-type and legacy conditional triggers; the non-null result reaches chatResult.ts:91 clone and :118-121 JSON. U3 fix 07520cf65 left this case open.
- **`GEN2-E1-3`** · High · confirmed (Opus verifier) · `server/src/prompt/assemble.ts:2029` · server
  - A HypaV3 send deep-copies the whole stored chat (detachedChat, and storedRoom on lease paths) for a step that only reads message ids and snapshots hypaV3Data itself
  - Trigger: Long HypaV3 chat with memory on. Each send/continue/reroll/preview structuredClones every message and metadata once (twice with a blocking reason, where the first copy is unused); prepareHypaV3 only reads it.
  - Evidence: assemble.ts:2143 deep-copies the whole chat each HypaV3 send. prepareHypaV3 only reads room ids and hypaV3Data, which it snapshots itself (hypav3.ts:472-509, 2560). The lease path at :1023 never reads that copy.
- **`GEN2-E2-1`** · High · confirmed (Opus verifier) · `server/src/prompt/assemble.ts:1826` · server/shared
  - Every assembly runs every eligible history message, plain text included, through the full CBS scanner (per-character loop, work charge, string append); no isCbsPlainText skip as regex.ts:146 has
  - Trigger: Long chat of ordinary-text messages; Send. Each assembly (per speaker/round, previews too) calls parse(msg.data) per eligible message; parseText walks every char and returns the input unchanged. Measured: \~1 s main-thread CBS CPU per warm send of a 772-message chat (3 such passes).
  - Evidence: assemble.ts:1826 parses all of ms (:1757-1763, before memory/trim) through bindings.ts:697-705 to evaluator.ts:720/829-1025 with no plain-text skip; plain text returns unchanged; isCbsPlainText guards only regex.ts:146. Each send, grows with history chars; not recorded.
- **`GEN2-E1-4`** · Med · confirmed (Opus verifier) · `server/src/prompt/assemble.ts:815` · server
  - A HypaV3 send hashes every message and deep-copies the whole formatted history and sources into a task input that is dropped unless work is due or a manual start waits
  - Trigger: Long HypaV3 chat with the default memory task service. Send between summary windows: SHA-256 over every message, structuredClone of the full OpenAIChat history (images included) and sources; handOffMemory discards it (runner.ts:736-740).
  - Evidence: assemble.ts:815-816 copies the history and sources, and :3461 hashes every message. runner.ts:736-740 hands off only when due or a manual start waits. The select-only path passes no validate hook, so the work is dropped otherwise. The share of such sends is not fixed by code.
- **`GEN2-E1-5`** · Med · confirmed (Opus verifier) · `server/src/jobs/runSetup.ts:521` · server
  - Every request attempt JSON-serializes the whole prompt for the request trigger, and copies the card and re-parses the prompt when any trigger exists, though hasRequestTriggers can rule it out
  - Trigger: Any character chat (no triggers is enough for the stringify; Lua-only or non-request triggers add card copy and JSON.parse). Each reply attempt, retry, in-job memory/IGP/emotion request repeats it.
  - Evidence: runSetup.ts:521 stringifies the prompt on every attempt (outer.ts:174). Wasted with no triggers (triggers.ts:391); with only non-request or Lua triggers, :2078 returns it unchanged after a card copy and runSetup.ts:536 re-parses it. hasRequestTriggers is the exact guard. Prompt-bounded, not chat-bounded.
- **`GEN2-E2-2`** · Med · confirmed (Opus verifier) · `server/src/prompt/assemble.ts:2976` · server
  - Every memory send JSON-serializes every history entry the memory step dropped into adoptSources' signature index, which no current memory algorithm ever consults
  - Trigger: Long chat with memory on (HypaV3/Structured Memory/etc.) over context; Send. adoptSources (assemble.ts:2213) stringifies each dropped entry's text (keyOf :2893); kept entries keep identity in every algorithm, so the take loop (:2979) adopts nothing.
  - Evidence: First loop (:2961-2971) sources every kept entry by identity or memo; all algorithms return original objects (hypav3, step.ts:291, hypav2, supa, hanurai), so :2976 stringifies each dropped entry for an unread index. Native per-byte cost keeps it Med; lazy build is safe.
- **`GEN2-E3-1`** · Med · confirmed, narrower (Opus verifier) · `server/src/prompt/assemble.ts:917` · server
  - Every memory send writes its memory field back (HypaV3 hypaV3Data selection, HypaV2 hypaV2Data, SupaMemory supaMemoryData/lastMemory) even when it equals the stored value; the store has no no-op check, so each pays a chat write, revision bump, whole-metadata read+parse and revision-only frames
  - Trigger: Memory-on HypaV3 chat with no summaries yet (or a HypaV2 chat, or SupaMemory over context): send twice. The second send writes hypaV3Data {summaries: \[\]} over the identical stored value: a new chat revision, a whole-metadata read and parse, revision-only frames.
  - Evidence: No equality check in runner.ts:1711-1722; store bumps revision unconditionally (chatStore.ts:3242, :3675). Holds for HypaV3 before first summary/all-deferred and HypaV2 sends with no chunk change. SupaMemory writes nothing under context (supaMemory.ts:213) and otherwise summarizes; equal write only on exhausted cursor.
- **`GEN2-E3-2`** · Med · confirmed (Opus verifier) · `server/src/prompt/assemble.ts:2177` · server
  - HypaV2 and SupaMemory sends deep-copy the whole stored chat (detachedChat) though SupaMemory only reads it and HypaV2 only repairs its own hypaV2Data (sibling of GEN2-E1-3)
  - Trigger: Settings > Memory > legacy algorithm SupaMemory (or HypaV2), memory on, long chat; send. Each send structuredClones the whole stored chat; SupaMemory only reads supaMemoryData and message ids, HypaV2 only the ids and hypaV2Data.
  - Evidence: assemble.ts:2029/:2096/:2177 clone the whole chat; supaMemory only reads room; hypav2 reads ids and builds its own data (cleanInvalidChunks reassigns arrays), mutating only damaged chatMemos in hypaV2Data (hypav2.ts:273-276). Legacy-selector users only, so Med.
- **`GEN2-E2-3`** · Low · confirmed (Opus verifier) · `server/src/prompt/assemble.ts:1928` · server
  - Each {{asset_prompt::}} in the whole history re-reads and base64-encodes its asset file, and rebuilds the module asset list, on every assembly, dropped messages included (sibling of GEN2-E1-1)
  - Trigger: Card whose messages carry {{asset_prompt::name}} in many history messages; Send. Each assembly does one readStorageFile + base64 per occurrence (runner.ts:1676) and a moduleAssets() concat per match, with no per-path cache.
  - Evidence: assemble.ts:1921-1943 in the whole-history loop; readAsset = readStorageFile (storage.ts:202-222, uncached) per match, dropped messages included; asset_prompt has no CBS callback so it survives the parse. Rare macro, so Low.
- **`GEN2-E2-4`** · Low · confirmed (Opus verifier) · `server/src/prompt/assemble.ts:2509` · server
  - With sendChatAsSystem, each assembly structuredClones every kept history entry (image base64, thoughts) though systemizeChat only rewrites top-level fields (sibling of GEN2-E1-3)
  - Trigger: Prompt preset with promptSettings.sendChatAsSystem on (default off) and a chat card without chatAsOriginalOnSystem; Send. Each distinct kept entry is deep-copied before systemizeChat; a shallow {...original} would do.
  - Evidence: assemble.ts:2509 structuredClone per kept entry; systemizeChat (:494-509) and later edits (:2384, :2698) are top-level only; outer.ts:159 clones again. Opt-in setting (presets.ts:161 default false), bounded by context: Low.
- **`GEN2-EG-1`** · Low · confirmed (Opus verifier) · `server/src/jobs/jobScope.ts:656` · server
  - The settings digest that gates Structured Memory's analysis reuse also hashes the patch/compaction connections and HypaV3-only preset fields, so a retry after a patch failure re-asks the analysis model when only those changed
  - Trigger: Structured Memory chat with a named patch connection; a recording's patch call fails (analysis kept); switch the patch connection (or edit the HypaV3 summarization prompt / rename the preset); next due send: replayedInput (writer.ts:606) mismatches and the same analysis input is sent again.
  - Evidence: jobScope.ts:656-665 hashes stageModels; writer.ts:606 drops replay on any digest change; analysis uses base model only (writer.ts:1263,:1312). A patch-connection change after a patch failure re-asks analysis. Rare. Fix needs a stored second digest + fallback; small gain.
- **`GEN2-EG-2`** · Low · confirmed (Opus verifier) · `server/src/prompt/commands.ts:285` · server
  - /setvar and /addvar (trigger v2Command) write the whole scriptstate as a separate chat write even when the value equals the stored one; the Lua/CBS setter and the client's /setvar skip an equal value
  - Trigger: Card with an output trigger whose v2Command line is '/setvar key=mood calm'; send twice: the second command writes an identical scriptstate: three builds, a store meta write, a revision bump, a whole-metadata read/parse and revision-only frames.
  - Evidence: commands.ts:282-297 builds never return null; writeChat skips only null ops (bindings.ts:557); store sets metaChanged unconditionally (chatStore.ts:3242). setChatVar and client setChatVarOf skip equal. Rare v2Command path. Simplest fix: return null on equal value.

## GEN3 (server-generation)

10 kept: 2 High, 6 Med, 2 Low.

- **`GEN3-E1-1`** · High · confirmed (Opus verifier) · `server/src/prompt/runner.ts:1503` · server/shared
  - runCurrentChatFunction runs every stored message, plain text included, through the full CBS scanner twice per round (assembly and tail) and once more per extra candidate
  - Trigger: Long chat of plain prose; Send. assemble.ts:1223 and runner.ts:2285/2412 each call risuChatParser(runVar) on every stored message; each returns its input unchanged. No isCbsPlainText skip as in shared/scripts/regex.ts:146.
  - Evidence: runner.ts:1503 parses each stored message with no plain-text guard. Callers: assemble.ts:1223 once per round, runner.ts:2285/:2412 once per reply, so 2 whole-chat scans per send. Plain text comes back unchanged (evaluator.ts:1034). The finder's '772 messages' is wrong: 384 messages, 772 is the worker-call count. Groups with sibling GEN2-E2-1.
- **`GEN3-E1-2`** · High · confirmed (Opus verifier) · `server/src/prompt/scripts.ts:262` · server/shared
  - runScriptTail re-parses every editprocess input (each history message per assembly), already parsed at assemble.ts:1826, without the plain-text guard
  - Trigger: Long chat of plain prose; Send or preview. Each history message goes parse (assemble.ts:1826) then scripts.process -> runScriptTail -> parse(input) at scripts.ts:262, a second full CBS scan returning the same text.
  - Evidence: scripts.ts:262 parses every editprocess input, which assemble.ts:1826 already parsed. This runs before the script check, even with no scripts, once per history message per assembly. The :319 'guard' the finder cites is only a purity predicate; the parse still runs there. Sibling of GEN2-E2-1.
- **`GEN3-E1-3`** · Med · confirmed (Opus verifier) · `server/src/prompt/runner.ts:2121` · server
  - writeReplyText writes the reply even when its text is unchanged: one or two no-op generation writes per reply, each a chat revision, SQLite updates and a chatPatch carrying the whole reply row
  - Trigger: Character without editoutput scripts/hooks or inlayViewScreen, streaming on; Send. After :2262 the tail writes the same text again at :2282 and :2299 (buffered: :2402), each bumping the revision and sending the reply row.
  - Evidence: writeReplyText (runner.ts:2121) has no equality check. An equal setText still runs setMessageData (chatStore.ts:3455) and setFence, and bumps the revision (:3676). diffChat sends the generated row until the final write: :2282/:2299 (stream) or :2402 (buffered). The finder's O(N) adoptChange claim is wrong (no rows).
- **`GEN3-E1-4`** · Med · confirmed (Opus verifier) · `server/src/prompt/triggers.ts:395` · server
  - A display render deep-copies the card and the message list for every target on a transform cache miss when the card or modules have any trigger, though no display trigger is selected
  - Trigger: Card with Lua (or start/output-only) triggers and a big lorebook; open a chat with a cold transform cache. transform.ts:805 -> runTrigger: hasTriggers (mode-agnostic, :391) passes, triggerCopy (:395) clones the card, nothing runs.
  - Evidence: triggers.ts:391 hasTriggers ignores the mode, so :395 deep-copies the card and :479 copies the message list on every transform cache miss (transform.ts:805). displayAllowList (shared/triggers.ts:957-1000) has no lore, character or Lua effect, so the run does nothing. Not in the backlog; GEN2-E-gap routed it to CBS1, so watch for a duplicate.
- **`GEN3-E2-1`** · Med · confirmed (Opus verifier) · `server/src/prompt/triggers.ts:444` · server
  - A trigger's lore, description and author's-note effects write even when the value is already stored; each no-op lore/description effect per send is a character write (revision bump, record reparsed) that resends the whole character record to every job socket (sibling of GEN3-E1-3, GEN2-E3-1, GEN2-EG-2)
  - Trigger: Card start/output trigger sets a lore entry's alwaysActive (or content, description, author's note) to the value it already holds. Each send the effect calls patchCharacter: new character revision, record reparsed, whole record JSON sent to every job socket.
  - Evidence: triggers.ts:441-449 has no compare. applyGlobalLoreChange (bindings.ts:178-208) is never null for a no-op set. patchCharacter (:757-786) writes; the store patch always bumps the revision (resourceStore.ts:2308). emitRecords sends the whole record. Per send only for cards that re-assert; not recorded.
- **`GEN3-E3-1`** · Med · confirmed (Opus verifier) · `server/src/prompt/scripts.ts:490` · server/shared
  - An @@inject editprocess script rewrites every matching history message with its own unchanged text on every send: one chat write (revision, SQLite updates, feed and job frames) per matching message per assembly
  - Trigger: Card with an editprocess regex script out '@@inject' matching text present in many messages; send. During assembly each matching history message gets a setText of its own stored text: one store write, chat revision and frame per message, every send.
  - Evidence: scripts.ts:489-491 has no text compare; regex.ts:207 injects data with the match kept. On equal text, chatStore.ts:3455/3461 still update and count the write, then bumpChat (:3675) and emitRecords (bindings.ts:641) run. Once per matching history message per send (assemble.ts:1822). Needs a niche @@inject script, so Med.
- **`GEN3-E3-2`** · Med · confirmed (Opus verifier) · `server/src/prompt/runner.ts:2672` · server
  - Each reply's generation-info write (whole-row setMessage) is superseded in the same synchronous turn by finalize's whole-row final write, which already rebuilds the row from storage (sibling of GEN3-E1-3)
  - Trigger: Any completed reply: the tail calls writeReplyGenerationInfo then finalize back to back (runner.ts:2672-2673, also :2592-2593 on resend); the first whole-row write is replaced in the same turn, costing a revision, row parses and a whole-row frame per socket.
  - Evidence: runner.ts:2672 writes the whole reply row, then finalize (:2673, no await) rebuilds it from storage (:1313) and writes it whole again (:1354). The final row gets generationInfo only through that first write. One extra write per reply. Risk: the reroll candidate (:1335) and the finally retry must still get the info.
- **`GEN3-EG-1`** · Med · confirmed, narrower (Opus verifier) · `server/src/prompt/scripts.ts:217` · server
  - With dynamicAssets on, each job, extra candidate and display-transform target that meets a missing asset name rebuilds a HypaProcesser over every card and module asset name (one synchronous SQLite vector-cache read, hash and copy per name, plus a used_at write per row idle over 60 s) and searches again, because the match cache lives one job or target, not the former tab's lifetime
  - Trigger: dynamicAssets on, a card with N assets; each reply naming {{img::smiling}} (absent) does N+1 vector-cache reads (+N touch writes after 60 s idle) for the same name and list; with dynamicAssetsEditDisplay, K missed display targets in one /api/transform do K x (N+1).
  - Evidence: Code and chain hold: lazy build scripts.ts:214-217, map per job/candidate/target (runSetup.ts:223,311; transform.ts:789), direct SQLite get+touch (vectorCache.ts:247-256). Narrower: display half needs display-stage names; ex-client rebuilt every call, so no lost cache.
- **`GEN3-E3-3`** · Low · confirmed (Opus verifier) · `server/src/prompt/triggers.ts:1299` · server
  - v2SetPersonaDesc writes the persona prompt even when unchanged: each such effect re-reads, patches to a new revision and re-sends the whole personas record (sibling of GEN3-E2-1)
  - Trigger: A low-level-access start/input/output trigger runs v2SetPersonaDesc with an unchanged value each send: the personas record is parsed, patched to a new revision and sent whole to every job socket though personaPrompt did not change.
  - Evidence: triggers.ts:1299 and bindings.ts:795-824 never compare personaPrompt. The store's patch branch (resourceStore.ts:2309-2314) always takes a new revision and updates the row, and emitRecords sends the whole personas record. Needs a low-level trigger. Not covered by the owner's emitRecords decision or GEN3-E2-1.
- **`GEN3-E3-4`** · Low · confirmed (Opus verifier) · `server/src/prompt/runner.ts:1216` · server
  - confirmMemoryTrim parses the whole stored character record on every send that reaches it, to read two head-local scalars the job scope already holds behind a revision check
  - Trigger: Memory algorithm set, chat memory off, history over context (trim answered 'ignore'): each send's confirmMemoryTrim does store.get + JSON.parse of the whole character record to read supaMemory and supaMemoryOnCount.
  - Evidence: runner.ts:1216 store.get calls readOne, which parses the whole record (resourceStore.ts:1937), every send in the memory-off, over-context state, before the trim check at :1222. Both fields are head-local; refreshCharacter (jobScope.ts:1102) uses revisions seeded at load. Moving the trim check first would change behavior if supaMemory is turned on between rounds.

## GLOBALAPI (global-api)

5 kept: 2 Med, 3 Low.

- **`GLOBALAPI-E1-1`** · Med · confirmed (Opus verifier) · `src/ts/globalApi.svelte.ts:1033` · client
  - Plain-fetch and userscript rawResponse calls log the response bytes as pretty JSON of every byte (\~16 chars/byte), re-parse it for redaction and retain it
  - Trigger: TTS GPT-SoVITS at http://127.0.0.1:9880 (or usePlainFetch on), speak a reply. Probe: stub fetch to return 100,000 bytes, globalFetch('http://127.0.0.1:9880/tts',{rawResponse:true}); getFetchLogs()\[0\].response.length is \~1.5M vs 'Uint8Array Response' on the proxy path.
  - Evidence: globalApi:1031/1056 pass the Uint8Array to :986 JSON.stringify(...,null,2), about 16 chars per byte, reparsed at :103 and kept as newest entry. Proxy :1107 logs a placeholder. Hit per reply by local GPT-SoVITS TTS (tts.ts:794) or usePlainFetch. Not recorded.
- **`GLOBALAPI-E1-2`** · Med · confirmed (Opus verifier) · `src/lib/Others/AlertComp.svelte:252` · client
  - Every error alert with a stack downloads and parses the build's multi-MB source maps (plus CDN WASM) before details are opened; the whole source-map library ships in the boot startApp chunk
  - Trigger: Production build: any alertError(Error) shows; network loads each stack chunk's .js.map (startApp map \~4 MB in a 12-02 build, uncompressed) and mappings.wasm without clicking Show details. AlertComp.test.ts:643-660 sees translateStackTrace called on show.
  - Evidence: AlertComp:244-254 starts translateStackTrace when the alert shows; details open only on click (:403/:411). Prod emits maps (package.json:12 --sourcemap; dist chunk has sourceMappingURL, 4-19 MB maps). bootstrap:459-473 alerts every uncaught error. Lens D's 'no maps' note is wrong.
- **`GLOBALAPI-E1-3`** · Low · confirmed (Opus verifier) · `src/ts/iris.ts:101` · client/server
  - Each Iris turn sends the RisuAccess tool list twice: as JSON text in the system prompt and as the request's tools
  - Trigger: Open Iris with a tool-capable aux model and send one message; the request body holds the 27-tool JSON (\~13 KB, estimate) both in formated\[0\].content and in tools (IrisModal.svelte:288-290, transport.ts:231).
  - Evidence: iris.ts:101 puts the 27-tool JSON in the system text, and IrisModal:290 sends the same list as tools (transport.ts:231, server requests.ts:1614). Constant size per Iris turn on a rare, lazy-loaded feature. Not recorded.
- **`GLOBALAPI-E1-4`** · Low · confirmed, narrower (Opus verifier) · `src/lib/Others/AlertComp.svelte:336` · client
  - The HypaV2 chunk editor JSON-round-trips the chat's whole hypaV2Data on every keystroke before setChatMeta, which stringifies and clones it again
  - Trigger: Chat with 50 HypaV2 chunks; open the HypaV2 dialog and type 10 characters in chunk 0. Probe: mount AlertComp {type:'hypaV2',chatRef}, spy JSON.stringify, dispatch 10 input events: whole hypaV2Data serialized per event.
  - Evidence: :336 round trip is real and per keystroke (TextAreaInput:271 bind:value), but setChatMeta does about 5 whole-value JSON passes itself (chatStore:5306 x2, :5309, :5351 old value, :5353). The fix removes about a fifth of the cost; legacy dialog, small gain.
- **`GLOBALAPI-E1-5`** · Low · confirmed (Opus verifier) · `src/ts/globalApi.svelte.ts:1668` · client
  - getLanguageCodes constructs one Intl.DisplayNames per candidate code (676 per call; PlaygroundTranslation calls it twice per render)
  - Trigger: Open Playground > Translation. Probe: wrap Intl.DisplayNames in a counting subclass, call getLanguageCodes() once, count 676 constructions.
  - Evidence: globalApi:1655-1672 builds 676 Intl.DisplayNames per call; callers PlaygroundTranslation:33,:41 and PlaygroundSubtitle:571 only. Rare pages, constant size; one instance before the map gives the same output. Not recorded.

## HISTORY (chat-history)

4 kept: 4 Low.

- **`HISTORY-E1-1`** · Low · confirmed (Opus verifier) · `server/src/data/chatHistoryStore.ts:730` · server
  - Every examine past upToDate has SQLite parse the whole character record for a json_extract name column nothing reads
  - Trigger: Character with a large card and several chats; edit them, then a timed pass runs (worker, per changed chat) or the character is deleted (main thread, once per chat): each examine runs json_extract over the full card and drops it; src.resource (:728) is the same query without it.
  - Evidence: chatHistoryStore.ts:729-731 selects json_extract(data,'\$.name') AS name; sole use :1365-1368 parses .data in JS, name unread. Runs per examine past upToDate (:1230): hourly pass in worker, rare before-loss. :728 resource statement is the narrow form.
- **`HISTORY-E2-2`** · Low · confirmed (Opus verifier) · `server/src/data/chatHistoryStore.ts:1835` · server
  - Every pin scans the whole historyCaptures table to count pins: no index serves pinned = 1
  - Trigger: POST /api/chat-history/pin {id, pinned:true} on an unpinned capture (dialog Pin button): inside BEGIN IMMEDIATE, :1835 runs COUNT(\*) WHERE pinned = 1 (:833); no index holds pinned (partial ones are pinned = 0), so every capture row is read.
  - Evidence: chatHistoryStore.ts:833 COUNT WHERE pinned = 1; no index holds pinned (partial :204-205 are pinned = 0), so full table scan in BEGIN IMMEDIATE per pin (dialog Pin button only, :1835). Rare path. Cheap fix: optional partial index + validate.ts:204 + copy.ts drop; small gain.
- **`HISTORY-E3-1`** · Low · confirmed (Opus verifier) · `src/lib/Setting/Pages/Storage/StorageChatHistory.svelte:276` · client/server
  - A history file import into a non-empty history uploads the whole file once only to be refused replaceRequired, then uploads it again; the panel already holds the capture count that makes the refusal certain
  - Trigger: Server behind nginx (default request buffering), history holds captures: Storage > Chat history > Import history, pick a large file. The whole file uploads, the route answers 409 replaceRequired unread (chatHistory.ts:738), then after confirm the file uploads again.
  - Evidence: StorageChatHistory.svelte:276 always sends the file without replace; routes/chatHistory.ts:738-739 answers 409 before :741 reads the body; the panel holds status.captures (:136, :337) but not the generation. Behind a buffering proxy (nginx default) the whole file is uploaded twice. Rare path. Not recorded.
- **`HISTORY-E3-2`** · Low · confirmed (Opus verifier) · verifier's rating note: Low (not recommended) · `server/src/data/chatHistoryStore.ts:1863` · server
  - A route delete (all, notConnected, lineage) removes every named capture, ref and page in one synchronous write transaction on the serving thread, while the cleanup bounds the same remove to 256 captures per transaction
  - Trigger: Grow a large history, then Storage > Chat history > Delete all history (POST /api/chat-history/delete {scope:all}): FK cascades over every capture and ref plus the page table run in one BEGIN IMMEDIATE turn; other requests wait.
  - Evidence: chatHistoryStore.ts:1863 runs the lineage, notConnected and all scopes in one BEGIN IMMEDIATE write, called synchronously from route :602, while cleanup batches 256 per write. Rare, explicit action. Batching gives up the all-or-nothing delete for a few seconds' stall (estimate) that the install's recorded Limitation already has.

## HOST (self-host-server)

6 kept: 6 Low.

- **`HOST-E1-1`** · Low (filed as Med) · confirmed (Opus verifier) · `server/src/app.ts:1149` · server
  - Every GET/HEAD to an API route first stats dist/\<path> twice (async fs.stat in createStaticCache, then serveStatic's synchronous statSync that throws ENOENT on the event loop) before its own handler runs
  - Trigger: Open a chat showing N assets: each GET /api/asset/\<hex> (and every other GET API route) passes app.ts:1149 staticCache.ts:80 fs.stat and app.ts:1150 serve-static statSync, both ENOENT, before storage.ts:664. Count stats under \<root>/dist/api/: 2 per request.
  - Evidence: app.ts:1149-1150 run before every GET API route (registered :1152-:1553); staticCache.ts:80 async stat + serve-static.mjs:88 statSync ENOENT per GET/HEAD. A fixed two failed stats per request, small next to the handler's open/fstat/ECDSA; verified assets are immutable-cached. Small, constant: Low.
- **`HOST-E1-2`** · Low · confirmed (Opus verifier) · `server/src/routes/storage.ts:1011` · server
  - The batch asset write takes the shared staging lock and a statfs for every body chunk, where /api/write rechecks every 4 MiB
  - Trigger: Import a card/module with tens of MiB of assets (POST /api/assets/write). Each parser data event calls reserve(0) -> stagingBudget exclusive + statfs. Inject a counting statfs: one 8 MiB record in 64 KiB chunks gives \~129 calls vs 2 via /api/write.
  - Evidence: storage.ts:1011 reserve(0) per parser data event → stagingBudget.ts:28-59 exclusive + diskSpace.ts:24 statfs (finder's helper line numbers wrong); /api/write checks per 4 MiB (spool.ts:75-78). Import/picked-file path only: rare, Low.
- **`HOST-E1-3`** · Low · confirmed (Opus verifier) · `server/src/data/dataHealth.ts:110` · server
  - A data health repair reads seven resource kinds and fully parses every character inside the writer transaction on the event loop, whatever actions were chosen, though it uses only character ids, trashTime and the character order row
  - Trigger: Seed many large characters plus one orphan chat order; POST /api/storage/health/repair with only remove_orphan_chat_orders; state() (:385) still JSON.parses every character and reads inlays/personas/modules/plugins/pluginStorage; measure event-loop delay.
  - Evidence: dataHealth.ts:107-117 reads 7 kinds and parses every character, called unconditionally at :385 in the writer transaction; only has/keys/trashTime and the characterOrder row (:433) are used. Manual repair only: Low. Route cite should be routes/dataHealth.ts:36-41.
- **`HOST-E1-4`** · Low · confirmed (Opus verifier) · `server/src/routes/auth.ts:191` · server
  - Every authenticated request re-imports the registered P-256 JWK before verifying, although the registered key set is fixed and already hashed
  - Trigger: Open a chat with N assets (or any N authenticated requests from one browser key); spy on webcrypto.subtle.importKey: N calls for one registered key, from verifyJwt via checkAuth.
  - Evidence: auth.ts:191 importPublicKey on every verifyJwt after the :182 hash check; no CryptoKey cache anywhere in server/src. Registered set only grows at login (:266-274). Small fixed per-request cost: Low.
- **`HOST-E2-1`** · Low · confirmed (Opus verifier) · `server/src/data/dataHealth.ts:22` · server
  - Every data health scan starts a fresh worker that loads and type-strips the resource store's module graph (62 files, 1.4 MB of TypeScript) to run a scan that uses about 300 lines of it
  - Trigger: Settings > Storage > Data health > Scan (or any Repair, which rescans): dataHealth.ts:36 starts a new Worker; dataHealthWorker.ts:4 imports dataHealth.ts, whose :21-23 imports pull in resourceStore.ts, routes/storage.ts, snapshots.ts and \~60 more files.
  - Evidence: Imports at dataHealth.ts:21-23 load value modules, and :36 starts a new Worker on each scan. My own rg BFS found 62 files and 1,404,117 bytes; a shared-only leaf is 55 KB. Scans run only on a button press. The gain is unmeasured and small next to integrity_check, and the fix is a moderate split.
- **`HOST-E3-1`** · Low · confirmed (Opus verifier) · `server/src/routes/storage.ts:302` · server
  - A Lua job's setAsset write hashes the asset bytes twice: mediaKey hashes them for the content name, then writeStorageFile, never given its hashHex, rehashes them while staging
  - Trigger: Lua command job calls an LLM (Gemini) that answers with inline audio: lua/bindings.ts:1275 mediaKey SHA-256s the bytes, :1278 writeStorageFile(savePath, key, bytes) passes no hashHex, so storage.ts:302 starts a second SHA-256 of the same bytes on the event loop.
  - Evidence: Quote matches. bindings.ts:1275 mediaKey hashes bytes; :1278 writeStorageFile, the sole caller, passes no hashHex, so storage.ts:302 hashes again (contentNameHash always matches inlay\_\<hex>). Reached only by Lua-job Gemini audio (google.ts:767). Not recorded. Fix: pass the hex.

## LIVE (chat-checkpoints, chat-metadata, live-update-feed, live-updates)

3 kept: 1 High, 2 Low.

- **`LIVE-E1-1`** · High (filed as Med) · confirmed (Opus verifier) · `shared/rerollCandidates.ts:84` · server/shared
  - Every stored message read serializes and UTF-8-encodes each reroll candidate, then the whole candidate list again; the per-candidate measurement can never change the outcome
  - Trigger: Chat with many rerolled replies; Send. Admission readChatSource -> readChat -> readMessage per row -> normalizeCandidateFields: each candidate stringified+encoded at :84, then all again at :126. :84 (256 KiB) is subsumed by the 192 KiB aggregate cap.
  - Evidence: :84 is subsumed by :125-131 (the aggregate JSON contains each candidate; 256 KiB > 192 KiB; the same fields are dropped). It runs on every generation: generations.ts:390 -> generationJobs.ts:3012 -> chatStore.ts:4447 -> :1702, with no cache. Grows with rerolled rows, so High by efficiency.md (as GEN1-E1-1).
- **`LIVE-E1-2`** · Low · confirmed (Opus verifier) · `src/ts/network/eventFeed.ts:130` · client/server
  - Typing the device name sends a feed register per keystroke from every tab of that browser, and the server broadcasts the whole presence list to every socket each time
  - Trigger: Settings > Device link > type a device name: bind:value sets clientName per input event -> registerClient sends register (same-browser tabs follow via storage event) -> server publishClients broadcasts a clients frame to every socket per keystroke.
  - Evidence: bind:value on DeviceNameInput.svelte:14 sets clientName on each input event. Every tab's storage listener follows, and eventFeed.ts:130 sends a register each time. events.ts:214 -> :170 broadcasts the list to all sockets. There is no debounce. It is a rare settings path; the gain is small and the fix cheap.
- **`LIVE-E2-1`** · Low · confirmed (Opus verifier) · `src/ts/checkpoints/chatCheckpoints.svelte.ts:215` · client/server
  - A checkpoint load confirms itself with a whole-chat loadChat read that installs the restored chat whole, even when the tab held a tail window, uncoordinated with the idle refresh the load's feed frame schedules 50 ms later
  - Trigger: Open a chat longer than its first window, chat list menu > Checkpoints > Load a checkpoint: after the 200 the tab reads the whole restored chat (readRefs chats, no chatWindows) and installs it whole; \~50 ms after the load's change frame the idle refresh reads the chat again.
  - Evidence: chatCheckpoints:215 loadChat reads whole (chatStore:9285) and installs window:undefined (:8048) over a 30-row default window. Feed notice from the replace (patchBase null) schedules a 50 ms window read that nothing dedupes; late window answer marks stale (:8314), so a second whole read. Rare action; not recorded.

## LLM1 (llm-requests)

7 kept: 1 High, 2 Med, 4 Low.

- **`LLM1-E1-1`** · High · confirmed (Opus verifier) · `server/src/llm/openAI/requests.ts:305` · server
  - OpenRouter "Free Auto" (risu/free) downloads, parses and sorts the whole OpenRouter model catalogue before every request, with no cache
  - Trigger: OpenRouter profile with model Free Auto (risu/free); send two messages. Each send (and each retry, aux request on that profile, prompt preview) first GETs https://openrouter.ai/api/v1/models in full, then posts the chat; the pick is never cached.
  - Evidence: requests.ts:304-310 calls openrouter.ts:20-64 (global fetch, no module state) on every requestOpenAI attempt with risu/free (offered as Free Auto, ModelProfileEditor.svelte:67). That is one extra awaited external GET of the whole catalogue per generation, retry and preview. No cache in front, not recorded anywhere.
- **`LLM1-E1-2`** · Med · confirmed (Opus verifier) · `server/src/llm/openAI/requests.ts:1253` · client/server
  - extractJSON runs on every streamed snapshot: parseCbs of the same path (a tab round trip on a tab request) and a parse attempt over the whole reply each time
  - Trigger: Preset with Enable Schema and an extractJson path, streaming on; send on an OpenAI-compatible, Gemini (google.ts:1117) or Responses (responses.ts:721) model. Every snapshot re-runs parseCbs and trims/parses the whole reply; only the last can succeed.
  - Evidence: emit (requests.ts:1250-1255, awaited per read at :1267-1270) runs extractJSON. That is a parseCbs call (a tab cbs callback round trip on tab requests, requests.ts:1538) plus trim, regex and a failing JSON.parse over the whole reply, per snapshot. Only the final attempt can change the output. Opt-in schema mode, not recorded.
- **`LLM1-E2-1`** · Med · confirmed (Opus verifier) · `server/src/llm/openAI/requests.ts:1318` · server
  - The streamed OpenAI Chat tool loop sends each round's reasoning back to the provider as \<Thoughts> assistant text in every later follow-up; the buffered loop and assembly do not
  - Trigger: Streaming on, OpenAI-compatible reasoning model without DeepSeek flags (e.g. OpenRouter), an MCP tool offered: the model reasons then calls the tool; the follow-up's assistant content is \<Thoughts>\\n\<whole reasoning>\\n\</Thoughts>, and each later round re-sends all earlier reasoning.
  - Evidence: requests.ts:1256-1258 wraps reasoning in \<Thoughts>. :1318/:1333/:1347 push it as assistant content unless DeepSeek flags are set (:1320-1329). Re-sent on each follow-up (:1418). There is no streaming guard with tools (:721). Buffered :887 and assemble.ts:1912 do not send it as text. Not recorded; same as upstream.
- **`LLM1-E1-3`** · Low · confirmed (Opus verifier) · `server/src/llm/openAI/responses.ts:802` · client/server
  - Responses stream parser emits one cumulative snapshot per SSE event (lifecycle events included), not one per read like the Chat and Gemini parsers
  - Trigger: Stream a reply on a Responses-format model. A network chunk carrying several SSE events (deltas, or response.created/in_progress/output_item.added) yields one snapshot per event, each O(reply) downstream and a chunk event when changed.
  - Evidence: responses.ts:784-803 emits once per SSE event, not once per read as Chat (:1267-1270) and Gemini (:1001-1004) do. Unchanged snapshots are dropped before the browser (runner.ts:2778, requests.ts:1689), so the cost is O(length) server work per lifecycle event plus extra small delta chunk events.
- **`LLM1-E1-4`** · Low · confirmed (Opus verifier) · `server/src/llm/openAI/responses.ts:341` · server
  - Every Responses send deep-clones the whole request body before serializing it, though nothing mutates either copy
  - Trigger: Any request on a Responses-format model (larger with images/files): the first send, each tool follow-up, each retry and a preview run structuredClone over the whole body before JSON.stringify; the JSON fallback at 336 cannot run on Node >= 24.
  - Evidence: responses.ts:341 structuredClones the whole body on every send. Streaming sends stringify it at once (:885, :971), and the buffered transport stringifies eagerly (transport.ts:455-461). The tool loop appends only after the response, so nothing needs the copy. The size of one copy is proportional to the body, small next to the two serializations each send already pays.
- **`LLM1-E1-5`** · Low · confirmed (Opus verifier) · `server/src/llm/openAI/requests.ts:201` · server
  - OpenAI Chat adapter deep-clones each image-bearing user message, copying every base64 image, then deletes the copies
  - Trigger: Chat with inlay images on an OpenAI Chat-format model with image input: each request structuredClones every user message with multimodals (all base64), deletes the clone's multimodals at 251, and sends the original strings.
  - Evidence: requests.ts:201 deep-clones image-bearing user messages, but the wire uses the original m.multimodals\[j\].base64 (:207) and the copies are deleted at :251. Every later change to v is top level (v.content is a fresh array), so { ...m } is equivalent. Cost is per attempt and proportional to the image bytes.
- **`LLM1-E3-1`** · Low · confirmed (Opus verifier) · `server/src/llm/outer.ts:159` · server
  - The outer loop deep-copies the whole prompt (all message text and base64 images) once per call only to unescape content; every attempt deep-copies it again at request.ts:575 before anything mutates a message
  - Trigger: Chat with inlay images on any server model; send a message. outer.ts:159 structuredClones the whole prompt, then request.ts:575 clones it again per attempt. requestTrigger and beforeRequest return JSON-fresh objects, so a per-message top-level copy would do.
  - Evidence: outer.ts:159 deep clone writes only content; every attempt of all 4 callers reaches request.ts:575 clone (requests.ts:1084, :1619) and nothing between writes nested arrays (runSetup.ts:518-536 JSON, channel callback, requests.ts:559 stringify). Bounded per-generation copy, small next to other serializations.

## LLM2 (llm-requests)

8 kept: 1 High, 7 Low.

- **`LLM2-E1-1`** · High (filed as Med) · confirmed (Opus verifier) · `server/src/llm/transport.ts:418` · server
  - Every buffered provider fetch pretty-prints its whole request body twice (history entry :461 and tab log entry :418); in a job request the log copy goes to a no-op sink
  - Trigger: Any buffered request (memory summary runner.ts:831, reply with streaming off) -> runInJob -> fetchBuffered: JSON.stringify(body,null,2) runs at :461 and again at :418 with equal results; requests.ts:846 log is () => {}.
  - Evidence: transport.ts:418 and :461 both pretty-print arg.body; the job log is a no-op (requests.ts:846). providers.useStreaming has no default (normalize/providers.ts:17), so request.ts:580 makes every job reply buffered. That means each generation, growing with prompt size.
- **`LLM2-E1-2`** · Low · confirmed (Opus verifier) · `server/src/llm/requests.ts:1198` · server
  - A tab request for a chat parses presets, model presets and personas for the binding check, discards them, then parses all three again in loadRequestDb in the same turn
  - Trigger: Ask an OOC question (ooc.ts:243 start with chatRef): chatRequestRefusal -> chatBinding.ts:117 readRefs(presets, modelPresets, personas), records dropped; run() -> settings.ts:135 reads and parses the same three again before any await.
  - Evidence: requests.ts:1198 -> chatBinding.ts:117 parses presets/modelPresets/personas and drops them; :1715 run() -> :1470 loadRequestDb parses them again in the same sync turn; readOne has no cache. Only the 3a per-job cache would cover it.
- **`LLM2-E1-3`** · Low · confirmed (Opus verifier) · `server/src/llm/settings.ts:145` · server
  - Every tab request parses up to two whole character records (and a pinned version snapshot) only to read their names; the names parameter that skips it is passed only by a test
  - Trigger: Any tab request from an open chat (OOC, tab HypaV3 summary, plugin runLLMModel): requests.ts:1470 loadRequestDb(..., undefined) -> settings.ts:145 parses whole character records; only record.name is used at :176.
  - Evidence: settings.ts:145 parses whole character records (plus a pinned snapshot, effectiveCharacter.ts:104) and uses only .name (:176-177). The only product caller passes names undefined (requests.ts:1482). A few times a session.
- **`LLM2-E1-4`** · Low · confirmed, narrower (Opus verifier) · `server/src/llm/requests.ts:261` · server
  - strongBan tokenizes its 45 punctuation characters twice per uncached phrase; the second result can never add a ban, and the per-tokenizer unbanChars list is rebuilt per phrase
  - Trigger: Preset bias phrase with -101, OpenAI-format send: openAI/requests.ts:285 -> strongBan cache miss makes 630 encode calls; the 45 at :261 repeat :257 (same input) and their check can never pass; a new phrase recomputes the 45 at :257.
  - Evidence: The :261 branch can never add a ban. The finder missed the encode id LRU (tokens.ts:325-339; useTokenizerCaching defaults to true, normalize/providers.ts:37): the repeated :261 and per-phrase :257 calls are cache hits. The gain is negligible, closer to a simplification.
- **`LLM2-E2-1`** · Low · confirmed (Opus verifier) · `server/src/llm/settings.ts:371` · server/shared
  - Every token count of a job's prompt assembly re-resolves the main model (catalogue scan and descriptor clone) through tokenScopeFor, though the job's request settings are frozen
  - Trigger: Send a message in a long chat: assemble.ts:1577 tokenizeChat per distinct entry -> chatTokens.ts:53 count -> runner.ts:908 tokenScopeFor(requestDb) -> settings.ts:371 mainModelOf -> models.ts:808-810 find + structuredClone, per count; memoryTaskHost.ts:172 already hoists the scope.
  - Evidence: runner.ts:908 calls tokenScopeFor per count -> models.ts:808-810 find+structuredClone. The history loop (assemble.ts:1822/1957) counts every eligible message, not only the context window. Each unit costs microseconds next to bigger per-entry work. memoryTaskHost.ts:172 already hoists the scope.
- **`LLM2-E2-2`** · Low · confirmed, narrower (Opus verifier) · `server/src/llm/requests.ts:244` · server
  - strongBan's charAlt holds the same variant up to four times, so about 270 of its 630 tokenizer calls per uncached phrase repeat an input (sibling of LLM2-E1-4)
  - Trigger: Preset bias \["word", -101\], OpenAI-format model, send: openAI/requests.ts:285 -> requests.ts:725 -> :244-251 charAlt has 3 distinct of 6 -> :270/:276 make 540 calls, 270 repeats; encode spy sees 630 calls, 315 distinct inputs.
  - Evidence: The duplicate charAlt variants and the 630/270 arithmetic hold. But tokenizeNum is tokens.encode (requests.ts:647), whose id LRU (tokens.ts:334-340; useTokenizerCaching defaults to true, providers.ts:37) answers the repeats. The tokenizer re-runs only with caching off. Rare path.
- **`LLM2-E3-1`** · Low · confirmed (Opus verifier) · `server/src/llm/requests.ts:647` · server
  - With a Google countTokens token scope, strongBan sends one HTTPS count per tokenizer call, sequentially (315-630 round trips per uncached -101 phrase), and the zero-filled answers cannot yield a banned id
  - Trigger: Main slot = custom model (format OpenAICompatible, tokenizer GoogleCloud), experimental Google Cloud tokenization on, Google key set, preset bias entry \["word", -101\]; send a message: strongBan awaits \~315 countTokens POSTs before the provider call and bans nothing.
  - Evidence: Traced: only an xcustom OpenAI-format model with GoogleCloud tokenizer + googleClaudeTokenizing reaches strongBan (requests.ts:647,:256-283); encode bypasses local LRU (tokens.ts:328), zero ids ban nothing; 315-630 awaited HTTPS calls once per phrase/process. Rare path, not recorded.
- **`LLM2-EG-1`** · Low · confirmed (Opus verifier) · `server/src/llm/request.ts:575` · server
  - Every attempt deep-copies the whole prompt, base64 inlays included, though downstream code writes only top-level message fields, the per-attempt array, and the multimodals/thoughts arrays
  - Trigger: Chat whose prompt window holds image inlays, on a model with image input; send a message (job or tab request). Each attempt structuredClones every message and base64 image at request.ts:575; each retry adds one more copy; a per-message copy would cover every write.
  - Evidence: request.ts:575 deep-clones the prompt per attempt (outer.ts:193 -> requests.ts:1084/1621). Later in-place writes touch only top-level fields, the multimodals/thoughts arrays (request.ts:350-359) and lists. MultiModal is only read. Bounded copy next to a model call; not recorded.

## LLM3 (llm-requests)

7 kept: 1 Med, 6 Low.

- **`LLM3-E1-1`** · Med · confirmed, narrower (Opus verifier) · `src/ts/process/request/request.ts:405` · client/server
  - Tab auxiliary requests that omit `tools` (suggestions per reply, input translation, HypaV3 summaries, image prompts, playground) discover the chat's MCP tools and send their schemas to the provider
  - Trigger: Chat with a module enabling an MCP server (e.g. internal:dice), suggestions on, server-format sub model; send a message: the suggestion POST /api/llm/request carries a non-empty tools array (request.ts:405 -> transport.ts:231) and the provider body gets tools.
  - Evidence: Hops hold: request.ts:405, :464-469, :759, transport.ts:231-239, server requests.ts:1614, openAI/requests.ts:600. Only chats with module MCP servers pay (mcp.ts:127); lists are cached (mcplib.ts:1089), so the cost is schema tokens. Inherited upstream default; which callers keep tools is the owner's call.
- **`LLM3-E1-2`** · Low · confirmed (Opus verifier) · verifier's rating note: Low (not recommended) · `src/ts/process/request/transport.ts:213` · client
  - A tab request's prompt is structured-cloned once, then JSON-stringified twice and parsed once per attempt before the POST
  - Trigger: Any tab request on a server format (largest with an image prompt): request.ts:428 clone, transport.ts:213 JSON round trip, transport.ts:317 stringify of the same formated, repeated per retry.
  - Evidence: transport.ts:213 and :317 run per attempt as quoted. Prompts are mostly text (Suggestion has at most 10 messages, translation 1 text), so the gain is sub-ms to a few ms. The fix needs a hand-built body around a pre-await string: fragile for little gain.
- **`LLM3-E1-3`** · Low · confirmed (Opus verifier) · `src/ts/process/request/transport.ts:298` · client/server
  - Tab requests upload every remembered tool-call record named by prompt markers, records the server already stores with the chat and reads itself for jobs and OOC
  - Trigger: Chat with remembered MCP tool calls whose markers are in recent messages, suggestions on; send: the suggestion POST body's toolRecords holds every named record (server reads chat.toolCalls itself at requests.ts:879, ooc.ts:233).
  - Evidence: transport.ts:298 uploads records that mergeChatMeta stored (mcp.ts:491) after the flush wait (:279). The route uses only the upload (requests.ts:1528, :1577); OOC reads the store (ooc.ts:229-241). A narrow server read exists (resourceStore.ts:4146 chatMeta). Needs remembered calls in recent history.
- **`LLM3-E1-4`** · Low · confirmed (Opus verifier) · `src/ts/process/request/transport.ts:749` · client
  - The SSE reader rescans and flattens the whole pending buffer for a frame separator on every network read, quadratic in a large event's size
  - Trigger: Tab request whose log/inlay/result event is multi-MB (e.g. Playground image translation): each 64 KB read re-runs indexOf from 0 over the growing cons-string buffer (est. \~128M chars scanned for a 4 MB event).
  - Evidence: transport.ts:749 rescans from offset 0 on every read. Multi-MB events are real: the log body is the whole request body (server/src/llm/transport.ts:416-424, capture bound :95), and inlays carry base64. Only image paths reach that size. Offset fix is small; SseFramer already exists.
- **`LLM3-E1-5`** · Low · confirmed (Opus verifier) · `src/lib/UI/ModelList.svelte:50` · client/server
  - Every open of the profile editor's model picker re-runs provider model discovery whose results are already registered
  - Trigger: dynamicModelRegistry on, profile with an OpenAI key: open its model picker three times; three openai-models aux ops reach the server and each result is deduped away (modellist.ts:160).
  - Evidence: ModelList.svelte:50 calls registerModelDynamic on every open; there is no memo in modellist.ts:67-184 and the dedupe drops repeats. Boot already ran discovery (bootstrap.ts:219). Settings path. A memo must key on the binding: presetPages.test.ts:228 pins rediscovery on a binding change.
- **`LLM3-E1-6`** · Low · confirmed (Opus verifier) · `src/lib/Setting/Pages/Model/ModelProfileEditor.svelte:267` · client/server
  - The NanoGPT list mode fetches both personalized and subscription model lists on every editor mount though only one is shown
  - Trigger: NanoGPT profile with a key and no active subscription, list mode: open Connections, switch profile and back; nanogpt-models and nanogpt-subscription-models are both fetched each mount though the subscription toggle is hidden.
  - Evidence: ModelProfileEditor.svelte:267 fetches both lists per mount (remounted per profile, ModelProfilesSettings.svelte:120-122). nanogpt.ts:171 skips only an unset key, so non-subscribers pay a discarded list. Gate on the toggle, not on the shared subscription state (owner Limitation).
- **`LLM3-E2-4`** · Low · confirmed (Opus verifier) · `src/ts/process/request/transport.ts:360` · client/server
  - A non-OK answer from POST /api/llm/request (400, 429, 503, 409 ended callback) is a retryable failure, so the tab repeats the whole send and full prompt upload up to requestRetrys more times with no wait
  - Trigger: Server in maintenance (503, Retry-After 5) or 32 live requests (429); send with suggestions on: 3 back-to-back POSTs. Probe: stub authFetch to 503, requestRetrys=2, call requestChatData on a server model, count /api/llm/request calls (3, not 1).
  - Evidence: transport.ts:360 returns fail without noRetry for 400/429/503/ended-callback 409. request.ts:523-537 retries at once (the sleep is only for failByServerError), up to requestRetrys (default 2), each time re-uploading the full body. Rare path. transport.test.ts:865-889 pins the current behavior; no owner decision.

## LOREOOC (lorebook-editor, ooc-session)

11 kept: 2 Med, 9 Low.

- **`LOREOOC-E1-1`** · Med · confirmed (Opus verifier) · `src/lib/SideBars/LoreBook/LoreOverrideList.svelte:79` · client
  - Every override row runs several linear scans of the owner lore (holdsOriginal includes, overrideFor find), so each render of the overrides list is O(N^2) wrapper reads, repeated on every Override/Off/Original click
  - Trigger: Character with \~500 lore entries: open a chat, lorebook tab, Chat, open the lore overrides accordion (one O(N^2) pass), click Override on an entry (draft.value.push re-runs every row's overrideFor), click Original (release replaces the draft, all rows re-run).
  - Evidence: LoreOverrideList.svelte:79,:95-97 scan owner lore per row (:389-390, Row:65-66). Closed folders don't mount children, but their `changed` (Row:117) runs changedIds with 2 scans per member, so it stays O(N^2). A pin's push re-runs every row's find. Opened a few times a session; not recorded.
- **`LOREOOC-E1-2`** · Med · confirmed (Opus verifier) · `src/ts/ooc/oocSession.svelte.ts:559` · client
  - Each streamed OOC chunk serializes and writes the whole accumulated answer to localStorage, so bytes written per answer grow with the square of its length
  - Trigger: Open the OOC panel and ask a question that streams a long answer: readAnswer calls flight.persist per chunk, savePartial JSON-stringifies the cumulative text into localStorage.setItem each time (plus a storage event in every other tab).
  - Evidence: oocSession.svelte.ts:559 persists on every chunk. transport.ts:700-716 enqueues the whole text so far per server chunk (requests.ts:1660-1700, not coalesced). savePartial stringifies all of it, so writes grow K\*L/2. No throttle. D5 allows a throttle. Not recorded. Absolute cost is modest.
- **`LOREOOC-E1-3`** · Low · confirmed (Opus verifier) · `src/ts/ooc/oocSession.svelte.ts:583` · client/server
  - Delete exchange, Clear earlier and Refresh load the whole chat history (ensureChatLoaded) for edits that need only oocLog or the newest message
  - Trigger: Open a long chat held as a tail window, open the OOC panel (loads only oocLog), click Delete on an exchange or Clear earlier: editSession runs ensureFullChatLoaded and fetches every message before a metadata-only mergeChatMeta.
  - Evidence: editSession :583 calls ensureFullChatLoaded (chatStore:9613-9654), which runs loadChat on a windowed chat. Delete and clear need only oocLog (mergeChatMeta guard :5390). The cost appears only before any question in the page (runQuestion :317 loads fully). T2-7b covers only the question. Rare path.
- **`LOREOOC-E1-4`** · Low · confirmed (Opus verifier) · `server/src/routes/ooc.ts:233` · server
  - The OOC answer route reads every message row of the chat (readChatSource) only to get toolCalls, a metadata field chatMeta returns without reading messages
  - Trigger: In a chat whose OOC tail holds \<tool_call> markers, ask an OOC question on the direct path: after assembly the route calls store.readChatSource, which selects and JSON-parses all message rows synchronously, to read .toolCalls.
  - Evidence: ooc.ts:233 readChatSource leads to chatStore.ts:4441-4450, which parses every message row. toolCalls is in row.meta, which readChatMeta (:3972-3975) returns without messages, and the route already calls chatMeta at :154. Runs only when the OOC prompt has \<tool_call> markers. Not recorded.
- **`LOREOOC-E1-5`** · Low · confirmed (Opus verifier) · `server/src/routes/ooc.ts:243` · server
  - LlmRequests redacts, serializes and encodes a fetch-log frame with the full prompt for every OOC request attempt, and the route then drops it in omitFetchLogs
  - Trigger: Ask an OOC question on the direct path: requests.start wires log to emitRedacted (requests.ts:1535), each provider attempt emits a log frame holding the stringified prompt and response, and omitFetchLogs (ooc.ts:64) discards it.
  - Evidence: requests.ts:1535 log->emitRedacted, :1303 redactLogEntry, :1282 stringify+encode. Streamed fetch logs the whole prompt body (server transport.ts:546-561), and ooc.ts:64 drops it. History record is separate. Linear in prompt size, once per attempt; the gain is small. Not recorded.
- **`LOREOOC-E1-6`** · Low · confirmed (Opus verifier) · `src/lib/SideBars/LoreBook/LoreBookList.svelte:809` · client
  - openFolders is a \$derived holding a function, so the count loop (an O(N) includes per open ref) runs once per folder row instead of once per list, on every open or close
  - Trigger: Character with many entries and several folders: open the lorebook tab, expand a folder, then open and close entries; each open/close re-evaluates every folder row's openFolders prop, each running listHolding (list.includes) per open ref.
  - Evidence: LoreBookList.svelte:809 \$derived holds a closure, so the count is never cached. Svelte 5.57.1 memoizes each row's openFolders() prop lazily, and only folder rows read it (LoreBookData:163). Each run is k includes over O(N) (listHolding with index -1), redone on every openedRefs change. Small. Not recorded.
- **`LOREOOC-E1-7`** · Low · confirmed (Opus verifier) · `src/lib/SideBars/LoreBook/LoreBookData.svelte:94` · client/shared
  - Each chat child row keeps its own offOverrideIds derived over the whole owner lore; all compute the same set and all recompute on every keystroke in a chat lore override field
  - Trigger: In a chat with many always-active-in-chat links (child rows), open lorebook tab Chat and an overridden entry in the overrides accordion, type in its prompt: each keystroke writes loreOverrides and every child row re-runs offOverrideIds.
  - Evidence: Chain holds: override keystroke -> setField -> draft effect (chatFieldDraft:68-82) -> setChatMeta replaces chat.loreOverrides on \$state held -> every mounted child row's offIds derived (LoreBookData:94,319) reruns the same match. Rare path, small C (opt-in links); NET1-9 cost is larger.
- **`LOREOOC-E1-8`** · Low · confirmed (Opus verifier) · `src/lib/SideBars/LoreBook/LoreBookList.svelte:195` · client
  - The lore search resolves each chat child link with a linear find over the character's lore, so each filter keystroke costs O(children x entries)
  - Trigger: In a chat with many child links and a large character lorebook, type in the Chat lore search field: rootMatches re-runs filterMatches, and every child entry (empty key/comment) calls linked(), a globalLore.find.
  - Evidence: LoreBookList:195 find runs per child link on every undebounced filter keystroke (:856-861 -> rootMatches :179-204); child links have empty fields so all call linked. Only the chat list holds them; gain is real only with many links (opt-in setting).
- **`LOREOOC-E1-9`** · Low · confirmed (Opus verifier) · `src/ts/ooc/oocSession.svelte.ts:181` · client
  - OOC partial-answer keys in localStorage for an earlier resource epoch, or for exchanges pruned or deleted elsewhere, are never removed until the chat is removed (old-epoch keys never)
  - Trigger: Ask an OOC question and Stop it mid-stream (partial key saved); delete that exchange from another device, let a later commit prune it, or restore a backup (new epoch); reload: the key stays in localStorage with no path that removes it.
  - Evidence: Commit prune (oocSession:502-505) removes exchanges without clearPartial; stateOf (:181) keeps keys of missing exchanges; prefix uses current epoch and nothing else touches risu:ooc-partial keys. Not recorded; rare, small bytes.
- **`LOREOOC-E2-1`** · Low · confirmed, narrower (Opus verifier) · `src/lib/SideBars/LoreBook/LoreOverrideList.svelte:302` · client/server
  - Lore metadata edits (override release, orphan delete/move, delete of a linked/overridden character entry, bulk delete) load the whole chat history via ensureChatLoaded although they touch only loreOverrides/localLore, which every window holds
  - Trigger: Chat with >30 messages (held as tail window); Lorebook > Chat > overrides: set an entry to Override, then Original. release() awaits ensureChatLoaded -> loadChat full read. Also :336, LoreBookData:275, LoreBookList:702. Chat then refreshes whole.
  - Evidence: Full read at all 5 sites confirmed (chatStore:9646 loadChat); windows omit only memos/oocLog, setChatMeta takes held windows. Narrower: later idle refreshes use row manifests (resourceSync:5141,5171), not whole reads; deleteSelected does pin across its dialog (LoreBookList:696).
- **`LOREOOC-E2-2`** · Low · confirmed (Opus verifier) · `src/ts/ooc/oocSession.svelte.ts:113` · client
  - OOC partial-answer keys of a chat removed in a page load where the OOC panel was never opened stay in localStorage forever: the onChatRemoved sweep registers only when the lazily loaded panel module first loads
  - Trigger: Ask an OOC question, Stop mid-stream (partial key saved); reload without opening the OOC panel; delete the chat or character (or server retention purges it). The risu:ooc-partial key is never removed.
  - Evidence: Sweep at oocSession:113 registers on module load; only importer is lazy OocPanel (App:14, 422-425); notifyRemoval has no replay (chatStore:1156); no other ooc-partial remover. Contradicts guide State; sibling of E1-9, same boot-sweep fix.

## MCP (mcp)

14 kept: 1 Med, 13 Low.

- **`MCP-E1-1`** · Med · confirmed (Opus verifier) · `shared/mcp/graphmem.ts:172` · client/server/shared
  - readMemory answers the whole graph once per query term: similaritySearch returns every entry ranked and nothing cuts it, so tool text grows with graph size x terms
  - Trigger: Enable internal:graphmem; write \~30 entries via writeMemory over turns; model calls readMemory with query \["a","b"\]: the answer lists all 30 entries under each term (pretty-printed), and grows as the graph grows each turn.
  - Evidence: similaritySearch ranks every vector with no cut on both hosts (embeddings.ts:1021-1035, hypamemory.ts:282-297), so graphmem.ts:171-184 returns the whole graph once per query term. E6-1's fix (92b187d35) kept the result sets. Not recorded. The module is opt-in and the model chooses the call.
- **`MCP-E1-2`** · Low (filed as Med) · confirmed, narrower (Opus verifier) · `server/src/mcp/jobTools.ts:310` · server
  - A remote MCP whose handshake failed is handshaken again by every job (no failure memory): initialize POST, or OAuth discovery + client registration + owner code prompt, before each generation's prompt assembly
  - Trigger: Enable a module with mcp.url http://127.0.0.1:9/mcp (or a 500/OAuth-dismissed server); send three messages: three 'Failed to initialize' warnings and three initialize POSTs (OAuth: three registrations and code prompts).
  - Evidence: Each job does retry the handshake (jobTools.ts:302-311), but this is designed recovery, pinned at mcp.jobTools.test.ts:730. Common cost: one failing POST per send. The OAuth re-prompt is the login offered again, and the 5-minute hold is latency (lens D). Not recommended.
- **`MCP-E1-3`** · Low (filed as Med) · confirmed, narrower (Opus verifier) · `src/ts/process/mcp/mcp.ts:244` · client
  - The tab registry forgets a failed remote handshake, so every standalone tab request (LLM translation per message, suggestions, memory) and tool callback handshakes the failing server again
  - Trigger: Enable a module whose remote mcp.url fails; turn on LLM translation and receive three messages: one handshake attempt per translation (an OAuth server without refresh token reopens the auth page and code prompt each time).
  - Evidence: mcp.ts:231-245 builds a new client on each sync and keeps nothing after a failure, so each tab request retries. A remote module exists only after a successful import (mcp.ts:441-447). Cost: one fast failure per request. Retry is the recovery path; OAuth and latency belong to lens D. Not recommended.
- **`MCP-E1-4`** · Low · confirmed (Opus verifier) · `server/src/mcp/internal.ts:241` · server/shared
  - Server internal:risuai resolves a character id by reading and JSON-parsing every character record (readKinds) instead of the primary-key store.get it uses for the empty id
  - Trigger: Enable an internal:risuai module; the model calls risu-get-character-info (or any character tool) with a character id: the whole characters table is read and parsed synchronously for one lookup.
  - Evidence: internal.ts:241 scans allCharacters(), which uses readKinds: selectKind.all plus JSON.parse on every row (resourceStore.ts:1942-1944). The primary-key storedCharacter is used only for an empty id. Rare model-driven path. Risk: the id/name tie-break order changes.
- **`MCP-E1-5`** · Low · confirmed (Opus verifier) · `server/src/mcp/internal.ts:232` · server/shared
  - risu-get-chat-history on the server reads and parses the whole chat to answer at most 100 messages, then copies and reverses the whole array
  - Trigger: Enable an internal:risuai module in a long chat; the model calls risu-get-chat-history with id "": every message row is read and parsed, though at most offset+100 newest are answered.
  - Evidence: internal.ts:232 readRefs chats reads the whole chat (readChatOrMissing, resourceStore.ts:2032-2038), although a chatWindows read exists. chats.ts:73 copies and reverses everything to return at most 100 messages. Rare model-driven path that scales with chat length.
- **`MCP-E1-6`** · Low · confirmed (Opus verifier) · `src/ts/process/mcp/mcp.ts:257` · client
  - A tab request for a chat without a per-character MCP module destroys that remote client; returning to the first chat re-handshakes it and, for OAuth, refreshes or logs in again
  - Trigger: Attach a remote-MCP module to character A only; request a suggestion in A, then in B (client destroyed), then in A again: a second full handshake and OAuth refresh to the same server.
  - Evidence: mcp.ts:249-262 destroys a pruned remote client, and destroy drops the session and token (mcplib.ts:1183-1194), so returning to the chat handshakes again (refresh, or a full login when there is no refresh token). Designed and pinned at mcpLeases.test.ts:159-164. Only per-chat or per-character modules trigger it. Gain is small.
- **`MCP-E1-7`** · Low · confirmed (Opus verifier) · `src/ts/process/mcp/mcplib.ts:1089` · client
  - The tab client caches only a non-empty tool list, so a server with an empty catalog gets full tools/list round trips on every listing and tool-call scan (server twin fixed under CHAL-LLM-12)
  - Trigger: Point a module at an MCP server declaring the tools capability whose tools/list answers {"tools": \[\]}; request two suggestions: two tools/list POSTs reach the server.
  - Evidence: mcplib.ts:1089 caches only non-empty lists, so a tools-capable server with zero tools is re-listed (1-32 POSTs) per getTools (mcp.ts:292) and per callMCPTool scan (mcp.ts:362). The fix 9d21b93b4 for CHAL-LLM-12 changed only the server client. Uncommon config, so Low. Needs cache invalidation.
- **`MCP-E1-8`** · Low · confirmed (Opus verifier) · `src/ts/process/dynamicutils/pdf.ts:23` · client/server
  - Each PDF read by internal:fs creates a pdf.js loading task with its own new Web Worker and never calls destroy, so a worker and its document copy outlive every call
  - Trigger: Enable internal:fs, pick a folder with a PDF, have the model call fs_read_file on it five times: five pdf.js workers stay alive in the tab afterwards (no loadingTask.destroy()).
  - Evidence: pdf.ts:23 getDocument without worker creates a new PDFWorker/Worker each time (pdf.mjs:11409-11416, 12314). Only loadingTask.destroy (pdf.mjs:11553) terminates it, and it is never called. Each model PDF read through fs_read_file (filesystemclient.ts:318,343) leaves a worker. Rare path. Not recorded.
- **`MCP-E1-9`** · Low · confirmed, narrower (Opus verifier) · `src/ts/process/mcp/filesystemclient.ts:637` · client/server
  - fs_search_files with content reads every file under the search path whole (no size or type cap), lowercases a full copy, and recompiles the glob per file
  - Trigger: Pick a directory with large media files; the model calls fs_search_files with {"content":"x"}: every file is read whole into a string and lowercased, though fs_read_file caps text at 100,000 bytes.
  - Evidence: What remains: filesystemclient.ts:636-637 reads every file whole with no size cap (fs_read_file caps text at 100 KB). The per-file glob compile costs almost nothing. detectFileEncoding marks only images as base64, so a size cap is the real fix, and it changes search results. Rare path, small gain.
- **`MCP-E2-1`** · Low · confirmed (Opus verifier) · `src/ts/process/mcp/mcp.ts:231` · client
  - Concurrent first uses of a remote MCP each build an MCPClient and run a full handshake (OAuth: own registration, auth page, code prompt); losers are destroyed, and MCPClient.checkHandshake shares no in-flight handshake after a reset
  - Trigger: Global module with remote mcp.url, LLM auto-translation on; reload and open a chat: each concurrently translated message's getTools sends its own initialize (all but one client destroyed, mcp.ts:236). Probe: two unawaited getMCPTools with a gated fake fetchNative -> 2 initialize POSTs.
  - Evidence: mcp.ts:158/231-239 publishes the client only after its handshake; mcplib.ts:665-673 shares none. LLM auto-translate rows run concurrent requestChatData->request.ts:405 getTools (translator.ts:1146-1180, no permit). Nothing warms the registry. Not recorded. Once per load per URL: Low.
- **`MCP-E2-2`** · Low · confirmed (Opus verifier) · `src/ts/process/mcp/risuaccess/host.ts:68` · client/shared
  - Tab risu-get-chat-history host fully hydrates the chat (ensureChatLoaded = ensureFullChatLoaded: every message row plus memos and oocLog) to answer at most 100 (default 20) newest messages
  - Trigger: Open a long chat (held as a window), open Iris and have the model call risu-get-chat-history with id "": the tab reads the whole chat and the memos/oocLog fields for a 20-message answer. Sibling of MCP-E1-5.
  - Evidence: host.ts:68 ensureChatLoaded = ensureFullChatLoaded (chatStore.svelte.ts:9613); readFullChat loads the whole windowed chat (:9646-9651) plus memos/oocLog (:9652), but chats.ts:68-76 needs at most offset+count rows. Reached via Iris/tab tool calls (rare). Not recorded.
- **`MCP-E2-3`** · Low · confirmed (Opus verifier) · `server/src/mcp/internal.ts:205` · server/shared
  - Server RisuAccess storedPin JSON-parses the job chat's whole metadata column (all remembered toolCalls, memos, oocLog, scriptstate) to read characterVersionId, up to 3 times per tool call
  - Trigger: Enable internal:risuai in a chat with many remembered tool calls; model calls risu-get-character-info id "" (1 parse) or risu-set-character-info (3 parses via getCharacter, findCharacter, updateCharacter). Sibling of MCP-E1-4.
  - Evidence: internal.ts:205 -> chatStore.ts:3972/2205 JSON.parse of the whole meta column (toolCalls up to 1 MiB each, grows as server remembers calls) for one string; 1-3x per call (internal.ts:214, :291; characters.ts:68/84). Rare path. json_extract precedent at resourceStore.ts:1108.
- **`MCP-E3-1`** · Low · confirmed, narrower (Opus verifier) · `server/src/mcp/client.ts:212` · client/server
  - Neither remote MCP client ends a streamable-HTTP session when it retires a client (no DELETE with Mcp-Session-Id), so every registry idle close, epoch change, shutdown, and tab prune/loser/import leaves a live session on the remote and the next use opens another
  - Trigger: Enable a module naming a streamable-HTTP MCP server; send a message (session A); wait 16 min and send again: the registry closed the client at 15 min with no DELETE, remote gets initialize for B and holds A and B. Tab twin mcplib.ts:1183 via mcp.ts:257/238.
  - Evidence: No DELETE anywhere (client.ts:207-227, mcplib.ts:1183-1206 drop sessionId; rg empty). But the next-use re-handshake comes from the registry idle close (registry.ts:83-99,112), not the gap. Only a remote-held streamable-HTTP session per retirement remains.
- **`MCP-E3-2`** · Low · confirmed (Opus verifier) · `src/ts/process/mcp/filesystemclient.ts:677` · client/server
  - fs_copy_file (and fs_move_file, which copies first) loads the whole source file into one ArrayBuffer before writing, so tab memory peaks at the file size where a stream would hold one chunk
  - Trigger: Enable internal:fs, pick a folder with a large file (e.g. 1 GB video), have the model call fs_copy_file or fs_move_file on it: copyFile does file.arrayBuffer() of the whole file, then writable.write. Sibling of MCP-E1-9.
  - Evidence: filesystemclient.ts:677 reads the whole source via arrayBuffer(), then one write at :681; moveFile :703 copies first; no size cap (caps only in readFile :314-315). Reached via jobTools.ts:406 -> jobChannel.ts:1124 and Playground. Rare path.

## MEDIA (embeddings, media-aux)

14 kept: 6 Med, 8 Low.

- **`MEDIA-E1-1`** · Med · confirmed (Opus verifier) · `src/ts/process/transformers.ts:130` · client
  - Tab runEmbedding returns subarray views of one batch tensor; HypaProcesser.addText stores each in IndexedDB, which clones the whole batch buffer per record (up to 50x bytes stored and re-read)
  - Trigger: Default MiniLM; attach a .txt of >=50 lines (DefaultChatScreen:2904 -> multisend:192 addText -> hypamemory:146 runEmbedding -> :266 setItem). Each hypaVector record's embedding.buffer is 50x384x4=76,800 B, not 1,536; warm reads re-allocate it per vector.
  - Evidence: transformers.ts:130 returns subarrays of the fresh batch buffer (Tensor.normalize -> clone). localforage puts the value as-is (store.put), and structured clone keeps the whole buffer, so each hypaVector record holds up to 50x384x4 B. Hit on every file attach. Not recorded.
- **`MEDIA-E1-2`** · Med · confirmed (Opus verifier) · `src/ts/process/memory/hypamemory.ts:237` · client
  - Tab HypaProcesser.addText does one awaited IndexedDB getItem per text, an O(texts x vectors) filter scan, and embeds in-call duplicates separately, on every .txt/.pdf/.xml attachment
  - Trigger: Attach a T-line .txt twice (multisend:192 -> hypamemory:237 serial getItem, :244 nested scan). Each attach makes T sequential IDB reads and \~T^2/2 comparisons; repeated lines are embedded/pushed per occurrence. The server port already uses a Set (embeddings.ts:973).
  - Evidence: hypamemory.ts:236-251 awaits one getItem per text in sequence, scans T(T+1)/2 on a warm cache, and does no in-call dedup. Hit on every txt/pdf/xml attach. Record U2 covered only the server port, now fixed at embeddings.ts:972-985.
- **`MEDIA-E1-4`** · Med · confirmed (Opus verifier) · `server/src/data/vectorCache.ts:263` · server
  - Every cached API (float64) vector is converted to number\[\] with Array.from on each read: a second O(dims) pass and allocation per vector for every eligible memory text on every send
  - Trigger: hypaModel=openai3small with Structured Memory: each send (assemble:2033 -> retrieve:379 loadCachedDocuments -> embeddings:542 cache.get) converts every stored vector; est. 6,000 texts x 1,536 dims = \~9.2M element copies and \~74 MB extra heap per send.
  - Evidence: vectorCache.ts:263 runs Array.from on every float64 hit; retrieve.ts:379 -> embeddings.ts:927/:542 reads all lane texts each send. Only API models are affected. Main risk: checkVectors (embeddings.ts:255) rejects Float64Array on the V2 hit path (:1358-1365).
- **`MEDIA-E1-5`** · Med · confirmed (Opus verifier) · `src/ts/process/tts.ts:744` · client/server
  - GPT-SoVITS re-reads the reference audio asset from the server and base64-encodes it byte by byte (reduce + string concat) on every spoken message
  - Trigger: Character with ttsMode gptsovits and a reference file, auto speech on: each reply runs sayTTS -> synthesize -> tts.ts:742 loadAsset (GET /api/asset, cache no-cache) and a per-byte reduce over up to \~1.9 MB; the result depends only on assetId.
  - Evidence: tts.ts:742-746 runs loadAsset (no memo; readAsset sends no-cache) plus a per-byte reduce concat on every synthesis. The synthesis cache keys on text, so each new reply misses. Chain: runner.ts:2208 -> jobChannel.ts:493 -> sayTTS. Not recorded.
- **`MEDIA-E3-1`** · Med · confirmed (Opus verifier) · `server/src/prompt/transformersWorker.ts:94` · server
  - Every caption, summarize and local-generation task loads its model and disposes it after one call, so consecutive same-model tasks (one caption per image inlay per send, back-to-back distilbart summaries, every WebLLM request) each pay a full model load
  - Trigger: Server chat, main model without image input, 3 image inlays in history; send. assemble.ts:1873 runs 3 caption tasks in a row; each withPipeline calls pipeline('image-to-text') then dispose(), loading the captioner 3 times per send. Same for consecutive SupaMemory distilbart summaries.
  - Evidence: transformersWorker.ts:93-103 loads and disposes the pipeline for every task. Same-model tasks run back to back: assemble.ts:1822->1873 (one caption per inlay, no cache), supaMemory.ts:327 loop, hypav2.ts:386, request.ts:811. No Decision covers it. Overlaps the GEN2-E1-1 verifier's remark, but the fix site differs.
- **`MEDIA-EG-1`** · Med · confirmed, narrower (Opus verifier) · `server/src/prompt/transformers.ts:330` · server
  - The eviction pass after each local-model task does not protect the model that just ran: a generation, summarizer or caption model over the 2 GiB cap is deleted after every task and downloaded again in full for the next
  - Trigger: Server with the default cap. Chat model is a custom WebLLM model whose fp32 onnx/model.onnx is over 2 GiB. Send: it downloads and generates, then :473 evicts it (worker reports loadedModels \[\] after generate, active is null). The next send downloads it again.
  - Evidence: transformers.ts:469-473: worker's loadedModels \[\] (worker:93,143) wipes the :543 entry, active nulled (:449), so a model alone over 2 GiB is rm'd (:337) and re-downloaded each task. Only WebLLM generation models: q8 summarizer/captioner never exceed the cap; gpt2-large unconfirmed.
- **`MEDIA-E1-6`** · Low · confirmed (Opus verifier) · `src/ts/process/transformers.ts:70` · client
  - Tab runTransformers builds a new text-generation pipeline on every WebLLM tab request and never disposes it
  - Trigger: Translate slot set to a WebLLM model whose weights load in the browser; each tab translation (translator:1285 -> request:799 -> :961) creates new ONNX sessions at transformers.ts:70 with no dispose, so tab memory grows per request.
  - Evidence: transformers.ts:70 builds a new pipeline on each WebLLM tab request and never disposes it. Transformers.js frees sessions only in dispose() (its FinalizationRegistry is still a @todo). Custom hf::: ids reach this path (models.ts:818-830). Rare path.
- **`MEDIA-E1-7`** · Low · confirmed (Opus verifier) · `server/src/prompt/transformers.ts:473` · server
  - After every local-model task, evictModelCache walks the whole model cache tree (readdir + stat per file) even when far under the 2 GiB cap
  - Trigger: Default local embedding model: every worker answer (transformers.ts:459 onMessage) calls evictModelCache -> cacheStats (:297-315), a full readdir/stat walk of save/models/transformers, before comparing with maxCacheBytes.
  - Evidence: transformers.ts:473 -> :318 cacheStats walks every dir/file before the :322 cap check, after each task answer; tasks run per embedding miss (embeddings.ts:128-137). Async, shared via cacheWork, constant in chat size: small gain, cheap guard. Not recorded.
- **`MEDIA-E1-8`** · Low · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundDocs.svelte:57` · client
  - CBS docs search re-parses and re-sanitizes the markdown of every shifted entry on each keystroke (unkeyed #each, no memo)
  - Trigger: Playground > CBS Docs, type in search: searchedDoc changes, the unkeyed #each updates each shifted index and re-runs parseMarkdownSafe (render + sanitize) for up to \~170 static descriptions per keystroke.
  - Evidence: Unkeyed #each (:50); Svelte 5.57.1 runes uses source(===) items (EachBlock.js:83-85), so each keystroke that shifts the filtered list re-runs parseMarkdownSafe (:57) for every changed index, up to 175 entries. Playground only. Not recorded.
- **`MEDIA-E1-9`** · Low · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundSubtitle.svelte:320` · client
  - Whisper Local on a video MP3-encodes the decoded audio in JS, then decodes that MP3 again for local transcription; the MP3 only serves the OpenAI upload
  - Trigger: Playground > Subtitles, Whisper Local, pick a video: decodeAudio (:307) -> lamejs MP3 encode (:320-338) -> transcribeLocally decodes the MP3 again (:442), though local mode needs only the first decode's PCM.
  - Evidence: Local mode on video: decode (:307), Int16 + lamejs MP3 (:310-340), then transcribeLocally decodes the MP3 again (:442); MP3 only feeds the OpenAI upload (:349-359). Rare path. Skipping it also changes the audio (encoder labels 44.1 kHz).
- **`MEDIA-E2-1`** · Low · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundInlayExplorer.svelte:209` · client/server
  - Inlay Explorer image cards download each full original into a Blob (no-cache revalidated) to show it 160 px tall; the server's 256 px WebP thumbnail and LazyFileSrc already serve previews elsewhere
  - Trigger: Open Playground > Inlay Explorer with generated inlay images: each image card issues GET /api/asset/\<hex> for the full original (e.g. 3,153,044 B for a 1024 px PNG vs 21,854 B thumbnail per the repo's measurement), 36 cards per page, none with ?w=256.
  - Evidence: :209 -> :42 getInlayAssetBlob -> inlays.ts:523 readAsset (no-cache) loads full originals for all 36 cards. Keys assets/inlay\_\<sha> qualify for ?w=256 through holdFileSrc. Missed: the 64 MiB blobCache (inlays.ts:59) spares revisits within one page load. Not recorded (N16 covered audio/video only). Rare path.
- **`MEDIA-E2-2`** · Low · confirmed, narrower (Opus verifier) · `src/ts/process/memory/hypamemory.ts:266` · client
  - The tab's hypaVector IndexedDB store is never trimmed: one record per distinct embedded line, item or name per model, kept forever, including every record of a model no longer selected
  - Trigger: Attach several different .txt/.pdf/.xml files over time (or switch hypaModel and attach again): the hypaVector record count only grows; nothing in src removes, clears or drops the store.
  - Evidence: hypamemory.ts:266 writes and nothing removes or clears hypaVector (rg finds dropInstance/deleteDatabase only in browserLocalImport). Narrower: old-model records are not unreachable, since switching back reads them (:237). Remains: storage-only growth on a rare path. A clear control is the cheap fix.
- **`MEDIA-E2-3`** · Low · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundSubtitle.svelte:419` · client
  - Local Whisper loads its pipeline without initTransformers(), so its model files land in transformers-cache or tfCache depending on whether another tab Transformers.js feature ran first: a second full download and a second stored copy
  - Trigger: Transcribe with Whisper Local in a fresh tab (model goes to transformers-cache); reload, attach a .txt with the default local embedding model, transcribe again: the model downloads again into tfCache; both caches keep a full copy.
  - Evidence: PlaygroundSubtitle.svelte:412-419 calls pipeline() with no initTransformers. Package 4.3.2 getCache (cache.js:21-56) uses tfCache only once transformers.ts:38-40 has set env, else transformers-cache (env.js:273). The cache Whisper uses depends on what ran first, so it downloads twice. Nothing trims either cache. Rare path.
- **`MEDIA-E3-2`** · Low · confirmed (Opus verifier) · `src/lib/Playground/PlaygroundImageTrans.svelte:93` · client/server
  - Manual Image Translation stretches the selected region to the whole image's pixel size and sends it as a PNG, so upload bytes and image tokens scale with the full image, not the crop
  - Trigger: Playground > Image Translation, manual mode: pick a 3000x2000 image, select a small bubble, click Image Translation. slicedCanvas is sized to canvas.width x canvas.height (:93-94), so the request carries a 3000x2000 PNG of the upscaled crop.
  - Evidence: PlaygroundImageTrans.svelte:92-118 sizes slicedCanvas to the full image (:64-65), stretches the crop into it and sends it as PNG. request.ts:756-759 relays it to the server unchanged, and nothing on that path resizes it. This is a rare Playground path and is not recorded.

## MEM1 (memory)

11 kept: 4 High, 5 Med, 2 Low.

- **`MEM1-E1-1`** · High · confirmed (Opus verifier) · `server/src/prompt/memory/hypav3.ts:1777` · server
  - Every HypaV3 send splits each unselected summary on a script worker, one sequential round trip per summary, even with the default separator; unchanged splits are never kept
  - Trigger: HypaV3 chat (default preset, similarMemoryRatio 0.4) with \~300 stored summaries; send any message. selectStandard issues one sequential script-worker split per unselected summary (\~300), again on every send, even for the default \\n\\n separator.
  - Evidence: hypav3.ts:1775-1778 awaits splitBySeparator per unused summary; default \\n\\n compiles (:104) so :108 host.regex → workerPool.ts:926 enqueue, no memo or in-thread path. Every HypaV3 send (assemble.ts:1170→985→874), S grows with chat length (en-1000: 304 summaries).
- **`MEM1-E1-2`** · High · confirmed (Opus verifier) · `server/src/prompt/memory/hypav3.ts:715` · server
  - The deferred-summary replay scans the history from index 0 once per stored summary on every send: O(summaries x messages), quadratic in chat length
  - Trigger: Long HypaV3 chat on a server with the memory task service (deferStored), history over maxContext, M messages and S summaries; send. deferredSteps calls storedCoverageEnd per summary, each scanning chats from index 0: about S\*M/2 visits per send.
  - Evidence: deferredSteps calls storedCoverageEnd per summary (hypav3.ts:715), findIndex from 0 (:680): \~3·S² visits. Reached every send: deferStored when job.tasks (assemble.ts:841, runner.ts:1580, app.ts:713) and !fits (:613). Synchronous, quadratic in chat length.
- **`MEM1-E2-1`** · High · confirmed (Opus verifier) · `server/src/prompt/memory/hypav3.ts:1801` · server
  - Every HypaV3 selection (and every HypaV2 and Hanurai send) reloads every stored document vector from the SQLite vector cache one row at a time (SHA-256, sync SELECT, copy/decode, and an UPDATE per row last touched over 60 s ago); nothing keeps decoded vectors between sends
  - Trigger: HypaV3 chat (default preset) with \~300 stored multi-paragraph summaries whose vectors are cached; send, wait >60 s, send again: each send does one SQLite SELECT+decode per paragraph of every unselected summary, and the second also one UPDATE write per row.
  - Evidence: Each send builds a new processor (hypav3.ts:1798) and runs a sync SQLite get per unused chunk (embeddings.ts:978->vectorCache.ts:247-263). A touch UPDATE fires when the last read was over 60 s ago. No decoded-vector memo (embeddings.ts:123). Grows with summary count. Not recorded.
- **`MEM1-EG-1`** · High · confirmed, narrower (Opus verifier) · `server/src/prompt/memory/structured/retrieve.ts:379` · server
  - Every Structured Memory send rereads each record vector from SQLite row by row and, with sends over a minute apart, writes one autocommit used_at UPDATE per row; the recorded read cost was measured with clocks under which no touch fires
  - Trigger: Structured Memory chat of \~1,000 turns (about 3,900 cached record texts, measured). Send, wait over 60 s, send again: retrieval does one SQLite SELECT plus one autocommit UPDATE vectors SET used_at per record text, all synchronous on the server thread.
  - Evidence: Chain holds: retrieve.ts:379 -> embeddings.ts:927/:542 -> vectorCache.ts:254-256 autocommit touch per row >60s old, once per record text each send. Row reads are owner-accepted (read Limitations, 2026-11-08). The touch writes remain: unrecorded, unmeasured (measure.ts:140 now=0). Fix together with MEM1-E2-1.
- **`MEM1-E1-3`** · Med · confirmed (Opus verifier) · `server/src/prompt/memory/hypav3.ts:1255` · server
  - Each accepted window re-validates every earlier window, each validation re-reading the chat (task: whole chat and character from SQLite) and rebuilding O(messages) maps: O(windows^2) reads in a backlog
  - Trigger: A 600-message chat switches to HypaV3 with no summaries; send so a task runs a \~95-window plan. settleWindow validates every accepted window per new window; each validate re-reads the whole chat and character: 95\*96/2 reads instead of 95.
  - Evidence: settleWindow validates completed+1 windows synchronously (hypav3.ts:1254); each calls readCurrent (:2449) → readRefs full chat + character parse (memoryTasks.ts:929, chatStore.ts:4441). O(W²) only on backlog tasks (no window cap, 30-min deadline); steady state negligible.
- **`MEM1-E1-4`** · Med · confirmed (Opus verifier) · `server/src/prompt/memory/hypav3.ts:1850` · server
  - Standard HypaV3 selection, HypaV2 and Hanurai embed each query with its own sequential call though getCachedQueries batches misses into one
  - Trigger: HypaV3 standard selection (or HypaV2/Hanurai) with a remote embedding model; send. Each uncached query (newest user message, reply, optional correction) gets its own sequential getEmbeds call instead of one batched getCachedQueries call.
  - Evidence: hypav3.ts:1850, hypav2.ts:528, hanurai.ts:71 embed one query per call; getCachedQueries (embeddings.ts:942-966) batches array misses into one getEmbeds. \~2 misses per send; one extra sequential round trip with remote models, default local. TOK2-5/6 did not cover cross-query batching.
- **`MEM1-E1-5`** · Med · confirmed (Opus verifier) · `server/src/prompt/memory/hanurai.ts:71` · server
  - Hanurai embeds and searches before it knows which chats it drops; with nothing dropped every result is skipped as kept and the embedding calls and scans are wasted
  - Trigger: Hanurai selected, chat still inside maxContext; send. hanuraiMemory embeds candidates and runs 3 query searches, then the drop loop drops nothing and every result is skipped as kept: the card is empty, the embedding calls wasted.
  - Evidence: hanurai.ts:62-77 embeds and scores before the drop loop (:82-88), which depends only on tokens. With nothing dropped every candidate (chats 0..len-4) is in keptDocumentTexts (:90-101, same trim/split), so :107 skips all; query embeds and scans wasted each such send.
- **`MEM1-E1-6`** · Med · confirmed (Opus verifier) · `server/src/prompt/memory/memoryTasks.ts:1048` · server
  - A HypaV3 task deep-copies the whole stored chat for prepareHypaV3, which only reads it and snapshots hypaV3Data itself
  - Trigger: Long HypaV3 chat past the lookahead trigger; send so a task starts. hypaV3Work structuredClones the whole stored chat (all messages and metadata) before prepareHypaV3, which only reads room and copies hypaV3Data itself.
  - Evidence: memoryTasks.ts:1048 deep-copies the chat; prepareHypaV3 only reads room (clones hypaV3Data :472, toHypaV3Data builds new objects, cleanup off, eligibleHistory non-mutating); hypaV3Work never reuses room; scope is task-local. O(chat) per due task, a few per session.
- **`MEM1-E3-1`** · Med · confirmed (Opus verifier) · `server/src/prompt/memory/hypav3.ts:1760` · server
  - While every applied summary fits the memory budget, each HypaV3 send still runs the whole similarity step (worker splits, vector loads, query embeddings, optional correction model call), though the card is then all applied summaries in chronological order; only the modal's Similar/Random chips depend on it
  - Trigger: Default preset, maxContext 128k (memory budget 25,600), chat with \~40 applied summaries of \~200 tokens. Each send splits, loads vectors, embeds \~2 new queries and ranks; random then takes all the rest, so the card equals the one a similarMemoryRatio 0 run builds.
  - Evidence: hypav3.ts:1760 has no fit check. Random budget :1890/:1899 absorbs unused recent+similar and :1910 continues, so when Σt fits \~a every summary is taken; :1923 sorts. Ranking only feeds metrics chips (modal-summary-item:439-451). Per send via assemble.ts:1143->:985->:874. Not recorded.
- **`MEM1-E1-7`** · Low · confirmed (Opus verifier) · `server/src/prompt/memory/memoryTasks.ts:1883` · server
  - A HypaV3 hand-off's input, already a fresh copy of the whole history, is deep-copied again by enqueue
  - Trigger: Due HypaV3 hand-off on a long chat: assemble clones the history for taskInput, then memoryTasks.enqueue structuredClones the same fresh input again before JSON-stringifying it for the byte cap.
  - Evidence: memoryTasks.ts:1883 clones an input already built from structuredClone(chats/sources) (assemble.ts:814-816) plus a fresh jobMemoryTaskBase (runner.ts:763-785); the only handOff caller (runner.ts:740) drops it afterwards. One extra O(history) copy per due hand-off: Low.
- **`MEM1-E2-2`** · Low · confirmed, narrower (Opus verifier) · `server/src/prompt/memory/memoryTasks.ts:1779` · server
  - The Structured Memory vector warmer loads and decodes every record's cached vector (touching each row) only to learn which are missing, and holds them all for the task's life
  - Trigger: Structured Memory chat with 2,000 record texts, 1,900 cached and 100 not (over the send's allowance); send: the warm task decodes all 1,900 cached vectors and touches their rows before embedding the 100 misses.
  - Evidence: loadCachedDocuments (memoryTasks.ts:1779) decodes and keeps every cached record vector only as a membership set, on a rare path (>100 deferred texts). The send's retrieve.ts:379 read of the same texts just refreshed used_at, so the touch writes are usually skipped.

## MEM2 (memory)

6 kept: 3 Med, 3 Low.

- **`MEM2-E1-1`** · Med · confirmed (Opus verifier) · `src/lib/Others/HypaV3Modal/modal-summary-item.svelte:168` · client
  - Each summary's orphan check scans the whole transcript once per covered message, about N^2/2 proxied reads per modal open
  - Trigger: Open the HypaV3 modal on a long chat (3,000+ messages, mostly summarized). When the full transcript loads, every summary item's isOrphan() runs a chat.message.findIndex per covered memo; it repeats whenever readOnly turns false. messagePositionOf (chatStore:1670) is O(1).
  - Evidence: modal-summary-item.svelte:168 findIndex per memo runs from :487 for every visible item (HypaV3Modal.svelte:1214; collapse doesn't hide the reroll button). Chat is deep \$state (chatStore:716), giving \~N^2/2 proxied reads per open. messagePositionOf (:1670) exists. Not recorded.
- **`MEM2-E1-2`** · Med (filed as Low) · confirmed (Opus verifier) · `server/src/prompt/memory/supaMemory.ts:437` · server
  - Legacy HypaMemory (asHyper) prepends a new entry holding every chunk so far on each summarizing send and never prunes; supaMemoryData grows quadratically and is parsed on every over-context send
  - Trigger: Stored setting hypaMemory: true (no UI control; imported upstream data) with SupaMemory. Chat past the context; each summarizing send unshifts {id, hypa: all chunks, supa}; after K sends about K^2/2 chunk copies are stored and JSON.parse'd per send (:110).
  - Evidence: supaMemory.ts:437 prepends a full chunk copy on each summarizing send, never pruned; :110 parses it on every over-context send. Finder's 'no UI control' is wrong: MemorySettings.svelte:858-861 shows Enable HypaMemory. Per-send growth, but a non-default legacy opt-in.
- **`MEM2-E2-1`** · Med · confirmed (Opus verifier) · `src/lib/Others/HypaV3Modal.svelte:1214` · client/server
  - Every replacement of the modal's copy by another writer (each memory-task commit while the modal is open) destroys and re-creates every visible summary item: :138 rebuilds the copy from JSON and the {#each} is keyed by object identity
  - Trigger: Open the HypaV3 modal on a chat with a few hundred unclassified summaries, press Summarize now; each task commit installs a new hypaV3Data (installChatPatch), :138 assigns JSON.parse(text), :1214 remounts all S items (K commits = K x S rebuilds).
  - Evidence: HypaV3Modal.svelte:138 reassigns the \$state copy from JSON.parse, so it gets all-new proxies; :1214 keys {#each} by identity, so every visible item remounts per external write. Own comment :98-99 says task writes replace the copy; one commit per summary. Not recorded (CE05 and T2-7a differ).
- **`MEM2-E1-3`** · Low · confirmed (Opus verifier) · `src/ts/process/webllm.ts:22` · client
  - A WebLLM engine loaded by a modal reroll or resummary stays in GPU memory for the rest of the session; unloadEngine is test-only
  - Trigger: Pick a Qwen3 (GPU) summarization model in a HypaV3 preset, open the HypaV3 modal, reroll one summary, close the modal: the model weights stay allocated until reload; unloadEngine has no product caller.
  - Evidence: webllm.ts:13-30 keeps the engine. unloadEngine refs are only the test oracle and a mock. Server refuses local models (server hypav3.ts:2660), so the modal is the only local path and nothing frees GPU memory until reload. Rare path. Not recorded.
- **`MEM2-E1-4`** · Low · confirmed (Opus verifier) · `src/lib/Others/HypaV3Modal.svelte:200` · client
  - The HypaV3 modal ticks a 1 s poll for uncertain and listing fences, which only reactive fence writes can resolve
  - Trigger: Press Summarize now while the server is unreachable or slow past 30 s (fence becomes uncertain) and keep the modal open: the effect re-arms a 1 s timer until feed evidence. StructuredMemoryPanel already gates its poll on memoryTaskNeedsRevisionPoll.
  - Evidence: HypaV3Modal.svelte:200 gates on memoryTaskAwaitingSync, which includes uncertain/listing fences. Those change only via the reactive fences SvelteMap (memoryTasks:66,247-255,641). Panel already uses memoryTaskNeedsRevisionPoll. UI2-11 fix a82db4e20 did not touch the modal.
- **`MEM2-E3-1`** · Low · confirmed (Opus verifier) · `src/ts/process/memory/hypav3.ts:103` · client/server
  - The modal's summary requests carry no abort signal: a bulk resummary's Cancel or re-run, or closing the modal, leaves the memory-model request running on the server to completion, and its result is dropped
  - Trigger: HypaV3 modal (subModel preset): select 2+ summaries, press Re-summarize, then press Cancel (or Re-summarize again, or close the modal) before the answer. requestChatData got no signal, so the /api/llm/request call runs to the provider's answer; :578 drops the result.
  - Evidence: hypav3.ts:103-114 passes no signal (request.ts:197 default null; SummarizeContext has none). Cancel (HypaV3Modal.svelte:681), re-run (:549), modal close and item reroll only drop the result (:578). Server aborts upstream only when the client leaves. Rare action, constant size. Not recorded.

## NETJOBS (network-jobs)

6 kept: 2 High, 3 Med, 1 Low.

- **`NETJOBS-E1-1`** · High · confirmed (Opus verifier) · `src/ts/network/jobChannel.ts:1457` · client/server
  - Each reply's chatOutput callback loads every active chat of the speaker whole and deep-copies all of them per listener; the pin release then evicts down to 8, so with more than \~9 active chats each reply re-reads the evicted chats whole
  - Trigger: Enable a plugin with addRisuChatListener("output"). Open one of a character's \~20 long chats and send messages: each reply's callback runs loadChats(speakerId,true) (whole readRefs of evicted chats) and copies all 20 chats into char.chats.
  - Evidence: jobChannel.ts:1457 loadChats reads unloaded active chats whole (chatStore:9459). The pin release at :1483 triggers a trim to 8 (chatStore:10189-10198), so with N>9 active chats each reply (runner.ts:2201-2205) re-reads N-9 chats. No detached cache in front. Not recorded; ST07 is a different trigger.
- **`NETJOBS-E2-1`** · High · confirmed (Opus verifier) · `src/ts/network/pushNotifications.ts:716` · client/server
  - Every completion push makes each app window that holds the chat (without a running follow of it) mark it stale and read every held row, or the whole chat, though its feed or just-ended follow already delivered the reply (sibling of NETJOBS-E1-3)
  - Trigger: Notification switch on and browser subscribed; open a chat (optionally in a second tab/device); send. After each reply the worker's risu-push-completion reaches refreshChatAfterPush → readRecoveringChat: one POST /api/resources/read of all held rows (or whole chat) per window, every reply.
  - Evidence: Chain verified: sw.js:517 → pushNotifications.ts:716 → serverCommands.ts:764 (guard only a running follow, cleared :541-547) → stale mark → held-rows/whole read, no revision condition. Notification opt-in. Same issue as PIPE2-E2-1 (serverCommands.ts:764): merge them.
- **`NETJOBS-E1-2`** · Med · confirmed (Opus verifier) · `src/ts/network/jobChannel.ts:338` · client/server
  - The job channel's answer cache keeps up to 500 callback answers after their jobs ended, including a whole prompt per replacerbeforeRequest and a whole request body per bodyIntercepter
  - Trigger: Enable a plugin registering a beforeRequest replacer (or body interceptor), chat in a long-history chat for many generations, then heap-snapshot: `requests` holds a prompt-sized ChannelAnswer per model request of ended jobs until 500 newer callbacks.
  - Evidence: answer() caches a parsed copy (:1582, :338). remember() evicts only past 500 (:262-274), and endJobChannel keeps answer (:1969-1976). beforeRequest answers are whole prompts (:1042-1047, outer.ts:170) and bodyIntercepter answers whole bodies. Only the detach path needs them.
- **`NETJOBS-E1-3`** · Med · confirmed (Opus verifier) · `src/ts/network/remoteSend.ts:548` · client/server
  - Every relayed send that ends with a host result marks the chat stale and reads every row the sender holds (or the whole chat), even when the live feed already delivered the host's writes
  - Trigger: Device A in Remote Host mode, device B with Remote Send to A. On B send a message; after the host result B issues a resources/read of the chat as a window from its first held row (or whole), on top of the feed traffic.
  - Evidence: remoteSend.ts:548 runs readRecoveringChat on every host result. markChatStale blocks the named-row read (chatStore:8388) and forces a held-window or whole read (:8258-8278), although feed notices apply patches or rows. The local path skips via needsChatRead. RemoteSendResult has no revision. Remote Send users only.
- **`NETJOBS-EG-1`** · Med · confirmed (Opus verifier) · `src/ts/network/jobChannel.ts:1228` · client/server
  - A host-mode tab answers every imggen callback by running stableDiff (a submodel request plus an image generation) whose only output is its own in-memory CharEmotion, hidden under the host lock screen and never sent to the sending device; the job's end, and the sender's result, wait for it
  - Trigger: Browser H in host mode with an image provider; character with viewScreen imggen, inlayViewScreen off. Browser S remote-sends a message: per reply H makes 1 submodel request (maxTokens 300) and 1 image request; S's image view never changes and its result waits for the image.
  - Evidence: jobChannel.ts:1228 has no hostMode check, unlike :489/:498. runner.ts:2663 awaits imggen before finalize() at :2673 and drops the value. stableDiff writes only the in-memory CharEmotion, behind the opaque host screen (App.svelte:105,320). That costs 1 submodel call and 1 image per reply. Nothing records it. The config is niche, so Med.
- **`NETJOBS-E1-4`** · Low · confirmed (Opus verifier) · `src/ts/network/handoff.ts:268` · client/server
  - Each tab with handoff acceptance off reads /api/generations/current for every absent offer of a job it did not create, and again after each feed hello, then always declines
  - Trigger: Two tabs, acceptance off. Send from one and background it for >10 s during the reply: the other tab issues GET /api/generations/current for the absent offer and declines; it repeats after each feed reconnect while the offer is open.
  - Evidence: handoff.ts:265 admits absent offers with acceptance off. :268 GETs /current for an unsaved job, and allowed() (:278-280) is false when !own and acceptHandoffs is false. A hello re-installs offer objects, and the evaluated WeakMap misses them, so each hello reads again. The trigger is rare and the GET small.

## PERSIST1 (persistence)

2 kept: 2 Low.

- **`PERSIST1-E1-1`** · Low · confirmed (Opus verifier) · `src/ts/storage/browserLocalImport.ts:321` · client
  - Every boot awaits serial IndexedDB opens of five legacy stores (creating them when absent) and a create-then-delete of risuSaveCache before the feed starts and plugins load, even when nothing is to import
  - Trigger: Open or reload the app in any browser profile: bootstrap.ts:167 awaits importBrowserLocalData, which opens inlay, plugin, plugin_permissions, iris_dialogues, google-search-credentials stores in turn and localforage.dropInstance recreates then deletes risuSaveCache.
  - Evidence: bootstrap.ts:167 awaits it on every tab load. The five createInstance stores are opened, and created when absent (localforage idb.open). :321 dropInstance creates risuSaveCache and then deletes it, and its ready() also opens the default 'localforage' DB, a sixth the finder missed. Constant and local. Not recorded.
- **`PERSIST1-E1-2`** · Low · confirmed (Opus verifier) · `src/ts/storage/characterStore.svelte.ts:334` · client
  - A plugin character write validates every chat and message again inside reconcileCharacterFields/replaceCharacterFields, which then drop the chats; the v3 caller already checked the same object (twice in setDatabase)
  - Trigger: A dbWrite plugin does getChar() (all chats with messages) then setChar(c): v3.svelte.ts:2467 walks all chats via checkCharacterInput, then characterStore.svelte.ts:334 (or :307) walks them again and discards them via INPUT_EXCLUDED.
  - Evidence: v3.svelte.ts:2467 checkCharacterInput(char), then fields with chats go to reconcileCharacterFields or replaceCharacterFields. Those check again at characterStore:334/:307 and then drop chats at :341/:314. setDatabase adds a third walk at :2565. Plugin path, one O(messages) pass among several. Not recorded.

## PERSIST2 (persistence)

6 kept: 1 Med, 5 Low.

- **`PERSIST2-E1-1`** · Med · confirmed (Opus verifier) · `src/ts/storage/serverAuth.ts:33` · client
  - Every authFetch re-reads the key pair from IndexedDB (new, never-closed connection), re-exports its JWK and signs a new token
  - Trigger: Sign in, then send one message: each resource save/read (resourceClient.ts:212), job start and poll goes through authFetch -> createAuth -> getKeyPair -> getKeypairStore -> indexedDB.open; spy shows one open per request.
  - Evidence: serverAuth.ts:211 calls createAuth per authFetch (50 call sites, incl. resourceClient.ts:212). Each call does getKeypairStore at :33, which opens IndexedDB (util.ts:900, never closed), then exportKey at :69, then encodes twice at :82/:85. Nothing caches the key. Constant cost on a hot path, so Med. Not recorded.
- **`PERSIST2-E1-2`** · Low (filed as Med) · confirmed, narrower (Opus verifier) · `src/ts/storage/characterVersions.svelte.ts:442` · client
  - Each CBS row parse scans the character list through record wrappers to find the chat owner, bypassing the memoized selected-chat state
  - Trigger: With hundreds of characters, open a chat of one late in the list whose messages hold {{user}}: every row render and streamed chunk runs withParseOwner -> effectiveCharacterState(ref) -> headOf -> characterList().find via wrapper traps.
  - Evidence: The headOf scan runs once per CBS row parse (parser.svelte.ts:1969). The same parse's contextChar (shared/cbs/registry.ts:127-134) already runs the same wrapper find for each char macro, and plain text returns early (:2066). The fix saves one scan of 1+k: small gain.
- **`PERSIST2-E1-3`** · Low · confirmed (Opus verifier) · `src/ts/storage/settingsViews.svelte.ts:661` · client
  - Reading settings.ui.memoryAlgorithmType spreads the whole 55-field memoryTranslateMedia section to read four flags
  - Trigger: With no memory algorithm chosen (no default), render a chat: each row template (Chat.svelte:1945) calls chatMemorySettings() -> the getter spreads 55 wrapper fields and subscribes to all of them.
  - Evidence: settingsViews.svelte.ts:661 spreads the root record proxy (55 fields, shared/sections.ts:140), but legacyMemoryAlgorithm reads only 5 (shared/chatMemory.ts:29-35). It runs whenever the value is not structuredMemory (no default), with a per-row read at Chat.svelte:1945. Small constant waste. Not recorded.
- **`PERSIST2-E1-4`** · Low · confirmed (Opus verifier) · `src/ts/storage/snapshots.svelte.ts:39` · client
  - The bug-report settings export deep-clones every settings record through wrappers, then deletes most of them
  - Trigger: Settings > Advanced > export settings for bug report: rootSnapshot plainClones plugins, plugin storage, modules, lorebook, presets (creating retained wrapper nodes), then buildSettingsReport deletes them.
  - Evidence: snapshots.svelte.ts:38-40 clones every SETTINGS_ROOT_KEYS root, then :194-206 deletes most keys by a name-only predicate, so filtering first gives the same report. The only caller is SettingsExportButtons.svelte:43 (one click): a rare path.
- **`PERSIST2-E2-1`** · Low · confirmed (Opus verifier) · `src/ts/storage/snapshots.svelte.ts:101` · client
  - A plugin's getDatabase with characters copies every visible character through the record wrappers: each nested property costs a trap chain to the root, and the first call builds and keeps a wrapper node per nested object of every character
  - Trigger: Hold 200 characters with 200 lore entries each; a db-permitted plugin calls getDatabase(\["characters"\], { chats: "summaries" }) in an output hook; each send walks all character data through wrapper traps; the first call builds \~40k retained TrackedNodes (estimate).
  - Evidence: snapshots.svelte.ts:101 snapshots wrapper elements (characterStore:74 -> records:3171/3022); every trap recurses resolve to root (records:1413); descriptor/get traps call childWrapper -> createNode, kept in strong child maps (:2434-2489). Plugin-only path, constant factor; not recorded beyond the general wrapper-cost gotcha.
- **`PERSIST2-E3-2`** · Low · confirmed (Opus verifier) · `src/ts/storage/snapshots.svelte.ts:124` · client
  - getDatabase of modules, plugins, personas or pluginCustomStorage copies those settings records through their record wrappers (trap chain per property, retained wrapper node per nested object); sibling of PERSIST2-E2-1
  - Trigger: Plugin with db permission calls getDatabase(\["modules","pluginCustomStorage"\]) in an output hook with \~2,000 module lore entries: each send walks both records through wrapper traps; first call builds one TrackedNode per nested object.
  - Evidence: snapshots.svelte.ts:122 readSettingsRoot routes to trackedRecord(kind) (settingsViews:695-713, records:3018). snapshot/plainClone go through the trap chain (resolve :1401) and childWrapper nodes (:2434). Only caller is plugin getDatabase (v3:3740). Plugin-only, constant factor: Low.

## PIPE1 (chat-pipeline)

6 kept: 1 High, 3 Med, 2 Low.

- **`PIPE1-E1-1`** · High · confirmed (Opus verifier) · `shared/lore/activation.ts:267` · server/shared
  - Every send's lore activation re-copies, lower-cases and comment-strips the same scanned chat rows once per keyed entry, per query, per recursion round (and re-sends unchanged rows to the regex worker each round), on the server main thread
  - Trigger: Send in a chat whose card or modules carry a few hundred keyed lore entries (recursion on, any entry activating): the server activation re-normalizes the last 5 rows for every entry, query and round; regex keys re-test the same rows in the worker each round.
  - Evidence: Code as quoted (activation.ts:182-224, :267-279, :303). Per send via runner.ts:1658 → assemble.ts:1361 → bindings.ts:2223/:1496. Every row is re-normalized per entry, query and round, and recursion reruns all entries. No cache. Not recorded: the owner Limitation covers only where it runs.
- **`PIPE1-E1-2`** · Med · confirmed (Opus verifier) · `shared/lore/activation.ts:343` · server/shared
  - Every activation structuredClones the whole lore (owner, chat and all enabled modules' lorebooks) although only child entries are ever written
  - Trigger: Send in a chat whose character or enabled modules carry a large lorebook: activateLore deep-copies all lore on the server each send, though only child entries are written (activation.ts:410-412).
  - Evidence: activation.ts:343 deep-clones all lore (structuredClone, bindings.ts:1508). The only entry writes are child entries at :410-412. mergeOwnerLore and jobModuleLorebooks pass references, so the full lore is copied on every send. Constant-size cost on a hot path. Not recorded.
- **`PIPE1-E1-3`** · Med · confirmed, narrower (Opus verifier) · `src/ts/process/chatStatus.svelte.ts:252` · client
  - Health-badge key derivation rescans every held character's active chat list, building full list entries, on every chat open and any chat metadata change, then churns the health map and badge readers
  - Trigger: With many characters and chats, open another chat: currentChatRef changes, healthChatKeys walks every held character's active chat list building full list entries, then healthStates and the Sidebar/MainMenu/GridCatalog badge deriveds recompute.
  - Evidence: Real: healthChatKeys (:250-268) reads currentChatRef and walks every held chat's listEntry on each chat open. Not real: the downstream churn on chat open. healthStates (:481) and the effect (:709) read currentChatRef themselves, so only the walk is avoidable.
- **`PIPE1-E2-1`** · Med · confirmed (Opus verifier) · `src/ts/process/files/inlays.ts:428` · client/server
  - Every plain inlay read (each row render's inlay pass, composer previews) re-fetches the metadata record once the cache entry is 30 min old, though only owner claim renewals need the read and live updates keep the cache fresh
  - Trigger: Open a chat with N inlays (images or Gemini signature markers); 30 min after boot or the last read, switch chats and back or re-render a row: each marker issues GET /api/resources/inlays/\<id> (serial within a message), repeated every 30 min per id.
  - Evidence: inlays.ts:428 age check is a renewal remnant (9a6746080); the cache contract :68-74 has no age freshness. The render chain via parser.svelte.ts:1056 has no cache in front, so one serial GET per inlay id every 30 min. The tick :273 relies on the check. Gemini signature size needs opt-in saveSignatures.
- **`PIPE1-E1-4`** · Low · confirmed (Opus verifier) · `src/ts/process/files/inlays.ts:320` · client
  - Inlay change bookkeeping (changedAt, absentClaims) gains an entry per inlay id and is never pruned for the tab's lifetime
  - Trigger: Keep a tab open across many generated or attached inlays: markChanged adds a changedAt entry per id (putMeta, noteRemoteInlay, removal) that nothing prunes; deleted ids stay in absentClaims until reload.
  - Evidence: changedAt (inlays.ts:310/:320) is never deleted, and absentClaims is cleared only by seedInlays (:285). There is one entry per distinct id, and live ids are already in metaCache and listedClaims. Only deleted or missing ids are extra, at about 100 B each. The fix is cheap but gains almost nothing.
- **`PIPE1-E3-1`** · Low · confirmed (Opus verifier) · `shared/lore/activation.ts:375` · server/shared
  - Lorebook folder entries (key folder:\<uuid>, content "") pass the keyed-entry guard and are searched against every scanned row in every recursion round of every send, though no text can match them and they never activate (sibling of PIPE1-E1-1)
  - Trigger: Character or module lorebook with folders made by the add-folder button, recursive scanning on, one entry activating; Send. Each folder runs searchMatch (row copy, lower-case, comment strip) once per round per send on the server main thread.
  - Evidence: activation.ts:375 passes folder keys (folder:uuid, content "", alwaysActive false; lorebook.svelte.ts:101-128, ModuleMenu.svelte:143-158); no folder test; :664 searchMatch rebuilds rows each round (:743 recursion). Not recorded; upstream same. Small per send: Low.

## PIPE2 (chat-pipeline)

5 kept: 2 High, 2 Med, 1 Low.

- **`PIPE2-E1-1`** · High · confirmed (Opus verifier) · `src/ts/process/inputTranslation.svelte.ts:75` · client/server
  - Input auto-translation sends one provider request per keystroke with the whole composer text, never debounced or cancelled (default Google translator)
  - Trigger: Turn on input auto-translation with the default Google translator, type a 40-char sentence: \~40 POST /proxy2 requests to translate.googleapis.com, each with the growing prefix (O(n^2) bytes), none aborted; every prefix also fills the shared pair cache.
  - Evidence: oninput (DefaultChatScreen.svelte:2629, :3012) -> run -> translate(:75) with no wait for Google; translateShared has no signal and the exact-text cache misses each new prefix -> one Google request via proxy per keystroke (translator.ts:646-655). Opt-in toggle; not recorded.
- **`PIPE2-E2-1`** · High · confirmed (Opus verifier) · `src/ts/process/serverCommands.ts:764` · client/server
  - With notifications on, each completion Web Push makes every app window holding the chat reread it in full (whole chat or all held window rows), including the tab whose own follow already applied that reply
  - Trigger: Notifications on and Web Push allowed; send in an open chat. After the follow ends on its applied done (followedJobs cleared, serverCommands.ts:543), the push reaches refreshChatAfterPush and readChatAgain reads the whole chat (complete mirror) or all held rows again.
  - Evidence: Traced runner.ts:2597 → sw.js:517 → pushNotifications.ts:716 → serverCommands.ts:764 (guard: running creator follow only, cleared :543) → stale read of held rows/whole chat, no revision (resourceSync.svelte.ts:5069). Creator case is timing estimate. Duplicate of NETJOBS-E2-1, merge.
- **`PIPE2-E1-2`** · Med · confirmed (Opus verifier) · `src/ts/process/serverGeneration.ts:139` · client/server
  - Every send dirties the statics record just before its preflight flush, so each send waits on an extra POST /api/resources/batch before the job is created
  - Trigger: With no unsaved edits, send a message: sendPinned's incrementStatic("messages") makes prepareServerJob's flushResources send and await a batch holding only `statics` before POST /api/generations; repeats per send, reroll, continue, preview.
  - Evidence: incrementStatic (serverGeneration.ts:139) dirties statics; prepareServerJob's waitForSendFlush (serverCommands.ts:1290) captures dirty (resourceSync:6978) and awaits a batch POST before createGenerationJob (:1426). Constant-size, every send. Not recorded.
- **`PIPE2-EG-1`** · Med · confirmed (Opus verifier) · `src/ts/process/files/multisend.ts:192` · client
  - A TXT attachment writes one never-deleted hypaVector record per line, and under the default local model each record stores its whole 50-line batch buffer (76,800 B for a 384-dim model instead of 1,536)
  - Trigger: Default embedding model (MiniLM). Chat menu > Post file > pick a .txt of N distinct lines: addText stores N IndexedDB records, each a subarray view whose whole batch ArrayBuffer is serialized (transformers.ts:130). Nothing ever deletes them, and there is no file size cap.
  - Evidence: Post file -> txt (multisend.ts:288,377) -> addText:192 -> 50-text batches; transformers.ts:130 returns subarray views of one batch Float32Array (tensor.js:1254, clone :383); each setItem (hypamemory.ts:266) serializes whole buffer; no cleanup of hypaVector in src. Not recorded.
- **`PIPE2-E3-1`** · Low · confirmed (Opus verifier) · `src/ts/process/files/multisend.ts:164` · client
  - Each PDF attachment starts a pdf.js loading task with its own new Web Worker and never destroys it, so the worker thread and its document copy outlive the attachment (on a failed parse too)
  - Trigger: With allowAllExtentionFiles on (or iOS), press Post file and pick a .pdf three times: each sendPDFFile getDocument (multisend.ts:164) makes a new pdf.js Worker that is never destroyed. Probe: mock getDocument, call postChatFile({name:'a.pdf',data}) twice; destroy is never called.
  - Evidence: multisend.ts:164 drops the loading task and never calls destroy. pdfjs 4.10.38 creates a new PDFWorker per task when workerPort is unset (pdf.mjs:11409-11416), and only task.destroy (:11553) ends it; a failed parse leaves it too. Rare: needs allowAllExtentionFiles or iOS (util.ts:162).

## PLUGINA (plugin-chat-instances, plugin-data-access, plugin-sandbox, plugin-storage)

8 kept: 3 Med, 5 Low.

- **`PLUGINA-E1-1`** · Med (filed as High) · confirmed, narrower (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:2318` · client/server
  - Each getCharacter()/getChar() loads every active chat of the character and the pin release trims them back to eight a tick later, so the next call re-reads the evicted chats' whole bodies from the server
  - Trigger: Character with 20 saved chats; plugin's beforeRequest replacer calls risuai.getCharacter(). Each send: withChatsLoaded loads \~19 chats, release -> scheduleTrim (setTimeout 0) evicts beyond MAX_LOADED_CHATS=8, next call re-reads \~12 whole chats via readUnloaded.
  - Evidence: The re-read is real: the pin release at v3:1632 schedules a trim (chatStore:10119, 10205) that keeps 8 chats, so the next call reloads the rest. It only happens when a plugin calls it repeatedly and the character has 9+ chats. Inside a hook, loading is the guide's chosen mode; the cheap detached fix applies outside hooks only.
- **`PLUGINA-E1-2`** · Med · confirmed (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:2205` · client
  - A full getDatabase read JSON-round-trips every chat once more in rememberCharacterReads, though held chats are already private deep copies and detached ones only need a top-level copy for the token
  - Trigger: Plugin calls risuai.getDatabase() (default full) in a hook or outside: withChatsCopy already clone()s each held chat; getDatabase then calls rememberCharacterReads in default 'shared' mode, which plainClone()s every chat of every visible character again.
  - Evidence: v3:2205 clones every chat again, but held chats are already private copies (chatStore:1743). Inside a hook (3775) no detached map exists, so the clone is pure overhead. Commit 5ebbf8c79 kept this copy only for shared detached bodies. Cost scales with library size on a plugin-driven path.
- **`PLUGINA-E2-1`** · Med · confirmed, narrower (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:2365` · client/server
  - setCharacter/setChar/setCharacterToIndex load every active chat of the character from the server and reconcile all of them on each call, even when chats is omitted or handed back unchanged; the database setters skip both (D9)
  - Trigger: Character A: 20 saved chats, none held. Plugin with db+dbWrite: getDatabase(\['characters'\],{chats:'summaries'}), edit desc, setCharacterToIndex(i,c): 20 whole chats read (setDatabaseLite reads 0). getCharacter then setCharacter reloads \~12 evicted chats and diffs all 20.
  - Evidence: Omitted chats: setChar loads every chat (2365, 1606-1617), but applyPluginCharacter never uses them (2495-2531). The DB setter skips this case (2971-2974). Unchanged lists: pluginChatsMatch only skips held or cached chats and fails the whole character on one miss, so getCharacter round trips with evicted chats still load.
- **`PLUGINA-E1-3`** · Low · confirmed (Opus verifier) · `src/lib/Setting/Pages/PluginSettings.svelte:464` · client/server
  - Each plugin row mount (page open, folder expand, back from Plugin data) fetches the plugin's update URL again through the server proxy; an up-to-date answer is never kept
  - Trigger: Two plugins with //@update-url at current version in a folder: open Settings > Plugins (2 proxied GETs), collapse/expand the folder (2 more), Plugin data then back (2 more); checkPluginUpdate caches only newer versions.
  - Evidence: {#await checkPluginUpdate} at PluginSettings:464 runs on every row mount (page open 958, folder expand 952, back from Plugin data 385). plugins.svelte.ts:106-131 caches only a newer version, so up-to-date plugins send a proxied GET each time. Rare settings path.
- **`PLUGINA-E1-4`** · Low · confirmed (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:1263` · client
  - A chat instance's silent permission check SHA-256-hashes the whole plugin script on every call that finds no page answer
  - Trigger: Plugin with chat instances on; its replacer calls getDatabase/getChats only inside hooks, so the main instance never caches a 'db' answer. Each job callback in the chat instance runs silentPluginPermission, which hashes the full script.
  - Evidence: A chat instance's checks are always silent (3264-3265), and silentPluginPermission hashes the whole script at :1263 unless the main instance cached an answer for that permission. Nothing memoizes the hash. Small, O(script length) per call.
- **`PLUGINA-E1-5`** · Low · confirmed (Opus verifier) · `src/ts/plugins/apiV3/pluginReadBaselines.ts:76` · client
  - Every retained read UTF-8-encodes its whole JSON snapshot only to measure its length
  - Trigger: Any plugin read (getDatabase, getCharacter, getChats, getChatFromIndex): rememberPluginRead allocates encoder.encode(json) the size of each character/chat baseline just to take byteLength, then discards it.
  - Evidence: pluginReadBaselines.ts:76 allocates a UTF-8 buffer the size of the JSON for each retained read, only to read its length. The gain is small next to the stringify already done. A fix changes the budget's unit and the test arithmetic unless the count avoids allocating.
- **`PLUGINA-E2-2`** · Low · confirmed (Opus verifier) · `src/ts/plugins/apiV3/pluginReadBaselines.ts:96` · client
  - Database setters parse and deep-freeze the retained baseline of every supplied chat at entry (captureCharacterWrite), including the unchanged chats they then skip without reading that baseline
  - Trigger: Library of a few MiB, chats held or cached. Plugin with db+dbWrite: db=getDatabase(); change pluginCustomStorage; setDatabaseLite(db). Every chat baseline is JSON.parsed and frozen at capture (v3:2287) though D9 skips reconciling all of them.
  - Evidence: capturePluginRead parses and freezes each chat baseline (pluginReadBaselines.ts:93-97) at setter entry (3376-3377). Unchanged chats only use kind/resourceId/chaId (2290-2293) and object identity (2536-2537). Rare path, one pass among several in the same call, fix touches a recently reworked store: borderline not recommended.
- **`PLUGINA-E3-1`** · Low · confirmed (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:2467` · client
  - Database setters deep-validate every supplied character (all chats and messages) in applyPluginCharacters and again on the same object in applyPluginCharacter; the second walk finds nothing new
  - Trigger: Plugin with db+dbWrite runs getDatabase(), edits one character field, calls setDatabaseLite(db). Spy on checkCharacterInput: each existing character object is walked at :2565 and again, unchanged, at :2467, including characters whose chats D9 skips.
  - Evidence: v3.svelte.ts:2565 checks each entry, then :2617 hands the same object to applyPluginCharacter, which checks it again at :2467 with nothing in between. setChar (:2371) is the only caller that needs it. PERSIST1-E1-2 only mentions this pair, and its fix leaves it. Several other full passes exist, so Low. Bundle the two.

## PLUGINB (plugin-chat-instances, plugin-data-access, plugin-sandbox, plugin-storage)

12 kept: 2 Med, 10 Low.

- **`PLUGINB-E1-1`** · Med · confirmed (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:3766` · client
  - getDatabase copies every held chat once more for read tokens (plainClone at 2205); inside a hook every chat is held and already a private copy
  - Trigger: A v3 plugin whose chatOutput listener calls risuai.getDatabase(); each reply runs withChatsLoaded, withChatsCopy clones each chat, then rememberCharacterReads("shared") JSON-round-trips every chat again although no detached cache body can be present.
  - Evidence: In-hook getDatabase: withChatsLoaded calls run() with no detached map (v3:1630), so withChatsCopy returns private clones or throws (chatStore:1743-1745); 3766 still uses default "shared", so 2205 plainClones each chat again. Same defect as PLUGINA-E1-2 in this run: merge.
- **`PLUGINB-E2-1`** · Med · confirmed, narrower (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:3950` · client/server
  - Each getCharacterFromIndex() loads every active chat of the character into the store and the pin release trims all but eight right after, so the next call re-reads the evicted chats' whole bodies from the server (sibling of PLUGINA-E1-1)
  - Trigger: Character with 20 saved chats; plugin replacer calls getCharacterFromIndex(await getCurrentCharacterIndex()). Each send: withChatsLoaded loads 19 chats (1615), release->scheduleTrim evicts \~11; next send reads them again.
  - Evidence: Traced v3:3950 -> withChatsLoaded pin/loadChats/release -> scheduleTrim -> trimLoadedChats (MAX 8) -> readUnloaded -> readRefs POST; re-reads \~N-9 chats. Remains: outside-hook calls (polling); in-hook loading is guide choice. Same fix as PLUGINA-E1-1, which names this site: merge.
- **`PLUGINB-E1-2`** · Low · confirmed (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:4597` · client
  - pluginStorage.getItem computes a version hash of the stored value and discards it
  - Trigger: Guest pluginStorage.getItem(key) -> \_getPluginStorage -> readOwnedPluginStorageItem(...).value: an extra JSON.stringify plus textHash over the value per call; left over since df643a503 removed implicit expectations. getOwnedPluginStorageValue returns the same value.
  - Evidence: \_getPluginStorage (v3:4597) uses only .value of readOwnedPluginStorageItem, which stringifies and textHashes the value (pluginStorageStore:209). getOwnedPluginStorageValue (190) returns the same value. Not recorded. Plugin-defined frequency, so Low.
- **`PLUGINB-E1-3`** · Low · confirmed, narrower (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:3387` · client
  - setDatabase structured-clones every supplied key of a payload postMessage already copied
  - Trigger: Plugin does db = await getDatabase(); edit; await setDatabase(db): setDatabaseWithPermission clones the whole characters array (all chat bodies) though deserializeArgs hands over the message's own copy and nested values are never host instances.
  - Evidence: The copy of event.data is redundant, but it can fail: the guest transfers a nested MessagePort or OffscreenCanvas (factory:188-205), structuredClone throws, and the key is refused (3428-3431). Stripping in place needs a replacement check, so the gain is small.
- **`PLUGINB-E1-4`** · Low · confirmed (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:3183` · client
  - Each chat instance start runs a synchronous pure-JS SHA-256 over the whole script that its main instance already hashed, on the send path
  - Trigger: Chat instances on with an instance-local key; first send in a chat: serverCommands ensureJobChatInstances -> ensureChatInstances -> startChatInstance -> makeRisuaiAPIV3 hashes JSON(\[script, language\]) again, before the job is created. Repeats after 5 min idle.
  - Evidence: The chat role passes main.script and main.plugin (v3:5111,5115), and main's identity.script is plugin.script (5450,5476), so the input to the SHA-256 at 3182-3186 is identical. Only for opt-in chat-instance plugins on a chat's first send; the iframe boot that follows costs more.
- **`PLUGINB-E1-5`** · Low · confirmed (Opus verifier) · `src/ts/plugins/plugins.svelte.ts:738` · client
  - Each remote plugins-record change serializes every loadable script to compare a load signature that also keeps a second copy of all scripts
  - Trigger: Another tab/device writes the plugins record (toggle, argument edit, a plugin's setArgument): notifyRemoteListeners -> reloadIfLoadChanged clones all rows and JSON.stringifies every script, comparing to appliedSignature.
  - Evidence: Each remote plugins record (plugins.svelte:743-746) runs loadSignature over every loadable script (585-596) after an rfdc clone of all rows (802-804). appliedSignature keeps a copy (637). No debounce. Multi-tab or multi-device only. Not recorded.
- **`PLUGINB-E1-8`** · Low · confirmed (Opus verifier) · `src/ts/plugins/plugins.svelte.ts:127` · client
  - The plugin page fetches every update URL again on each open when the last answer was no update
  - Trigger: Plugins with //@update-url at the hosted version: each open of Settings -> Plugins runs {#await checkPluginUpdate(plugin)} and refetches, because updateCache stores only newer versions.
  - Evidence: plugins.svelte.ts:106-136 caches only a newer version; each row mount (PluginSettings.svelte:463-464, page open or folder unfold) refetches; globalFetch has no cache. One \<=513-byte GET per update-URL plugin; negative cache trades freshness for small gain.
- **`PLUGINB-E1-9`** · Low · confirmed, narrower (Opus verifier) · `src/ts/plugins/apiV3/developMode.ts:150` · client
  - Each hot-reload pick starts a 500 ms polling loop that never stops; extra picks add loops that each re-import and reload all plugins
  - Trigger: Pick a file twice via Import plugin with hot reload, then save it once: two endless loops both call importPlugin (upsert, flush, loadPlugins), so all plugins reload twice per edit. Developer-only path.
  - Evidence: developMode.ts:130-153 loops forever with per-call lastModified; re-picking the same file doubles import, flush and full reload (plugins.svelte.ts:526, 918-949) per save. One loop and a second file's loop are the design; stop-on-new-pick would break two-file watching.
- **`PLUGINB-E2-2`** · Low · confirmed (Opus verifier) · verifier's rating note: Low (not recommended) · `src/ts/plugins/apiV3/v3.svelte.ts:5409` · client
  - Every plugin load terminates and restarts every plugin sandbox and disposes every chat instance, though only one plugin's toggle, key list, script or device-list entry changed; restarted plugins also forget page-load permission denials
  - Trigger: Install plugins A, B, C; toggle A off in Settings -> Plugins (PluginSettings.svelte:487 -> loadPlugins -> applyPluginLoad -> loadV3Plugins): B and C are terminated, re-run and may re-ask denied permissions.
  - Evidence: v3:5408-5426 unloads and restarts all on every local loadPlugins (plugins:632-633, 918-950; toggle PluginSettings:483-488); deliberate per comment at 927-928 and upstream 67cc80cf4. Diffed load needs per-owner hooks, changes replacer order; small gain.
- **`PLUGINB-E2-3`** · Low · confirmed (Opus verifier) · `src/ts/plugins/apiV3/factory.ts:677` · client
  - Every RPC message the host posts is walked value by value for transferables (whole getDatabase results, chatOutput char with all chats), though only a top-level readImage result and a TTS ctx.audio ever hold one
  - Trigger: Plugin with a chatOutput listener on a character with long loaded chats: each reply -> factory.ts:790 collectTransferables walks every message object before postMessage clones it again; same at 1219 for getDatabase results.
  - Evidence: factory:660-681 walks every array/plain-object value at 790 and 1219; getDatabase results and chatOutput char (all active chats, jobChannel:1449-1476) are plain all the way down. One extra JS pass beside JSON copy, clone and postMessage clone; transferables are shallow.
- **`PLUGINB-E2-4`** · Low · confirmed (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:4472` · client
  - Each createMutationObserver() adds an unload callback that is never removed, so a disconnected and released observer, its host callback wrapper and the guest callback stay alive until the plugin unloads
  - Trigger: Plugin that on each chat change disconnects its old observer and creates a new one: after K switches, record.unloadCallbacks grows by K and the guest's callbackRegistry keeps K callbacks (no RELEASE_CALLBACK).
  - Evidence: v3:4472 drops addPluginUnloadCallback's remover (799-805); closure -> observer -> native observer -> host wrapper keeps the WeakRef-cached wrapper alive, so callbackReleaseRegistry (factory:567-572) never posts RELEASE_CALLBACK. Plugin-defined growth, small.
- **`PLUGINB-E3-1`** · Low · confirmed (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:3823` · client
  - getChats outside a hook JSON-round-trips every detached page chat only to put a read token on it; a top-level copy keeps the token off the shared cache body (sibling of PLUGINA-E1-2 / PLUGINB-E1-1)
  - Trigger: Outside any hook a plugin with db calls risuai.getChats(chaId) for a character whose other chats are not loaded; each detached member (a detachedChatCache body) gets plainClone (stringify+parse) at 3823 before rememberChatRead adds only a top-level token.
  - Evidence: v3.svelte.ts:3823 deep-copies a cache or shared body (2020/2100/1808). The only write to it is the top-level token at 2188, made after the baseline stringify (pluginReadBaselines.ts:75), and the RPC path does not mutate it (factory.ts:928-941, 660-681). Not recorded. Plugin-only path. Same fix as PLUGINA-E1-2.

## SCREEN (chat-screen)

5 kept: 1 High, 1 Med, 3 Low.

- **`SCREEN-E1-1`** · High · confirmed (Opus verifier) · `src/lib/ChatScreens/DefaultChatScreen.svelte:2629` · client/server
  - Auto Translate Input sends one Google translation request per input event, each with the whole draft, through the server proxy. There is no quiet period, no cancel and no permit cap, and every result but the last is discarded.
  - Trigger: Use the default Google translator and turn Auto Translate Input on. Type 'hello world' in the main composer: 11 input events lead to run(false), then translate(), then 11 proxied Google requests, one per prefix. Only the last result is used. With an IME, every composition update adds a request. Typing in the translation box causes the same through run(true).
  - Evidence: oninput (DefaultChatScreen:2629, :3012) -> run translates at once for Google (inputTranslation.svelte.ts:63-75); translate() passes no signal, takes no permit (translator.ts:217, :266); globalFetch relays via proxy. CE02 only noted it as context; opt-in feature, per-keystroke round trip.
- **`SCREEN-E2-1`** · Med · confirmed, narrower (Opus verifier) · `src/lib/ChatScreens/DefaultChatScreen.svelte:657` · client/server
  - History paging past the held slice reads only chatLoadAdditionalPages rows (default 15, the render increment) per server read, where the store default is 80. Each 15 rows costs one round trip and one merge over all held rows.
  - Trigger: Default settings. Open a 300-message chat (held as an 80-row tail) and scroll to the top repeatedly. Once the held rows are mounted, each scroll sends chatWindows {beforeIndex, limit: 15}. Reaching message 0 takes 15 reads instead of 3. Scrolling toward the tail after a jump behaves the same way.
  - Evidence: :657 limit: count (15) overrides loadChatWindow's 80 (chatStore.svelte.ts:9832); server honours it. Premise wrong: default open tail is 30 rows (:9455), so every scroll past 30 fetches. Saving is per-request overhead and O(held) merges, not bytes; 80-row pages overfetch up to 65 rows.
- **`SCREEN-E1-2`** · Low · confirmed (Opus verifier) · `src/lib/ChatScreens/ContextMeter.svelte:363` · client/shared
  - The meter's estimate basis JSON-builds and hashes every held row's text after each reply and on every rebuild of source. It does this even on a tail window with older rows, where the digest can never match the report's full-history digest.
  - Trigger: Open a no-memory chat held as a tail window with hasOlder, with the meter on, and send a message. When the reply ends, generating turns false, basis reruns and historyDigest runs over the held rows, mismatches, and the estimate stays null. It runs again for each server page of older rows.
  - Evidence: ContextMeter:363 digests held rows; server digests whole chat (assemble.ts:1811), so it cannot match on hasOlder windows without allBefore. Runs a few times per reply, once per page or edit; small linear cost. Best folded into the lens-D fix (estimate never shows).
- **`SCREEN-E1-3`** · Low · confirmed (Opus verifier) · `src/lib/ChatScreens/DefaultChatScreen.svelte:465` · client/server
  - The composer restore's landed check reads the whole chat (ensureChatLoaded, which is ensureFullChatLoaded) only to test whether one user message id exists.
  - Trigger: In a long windowed chat, reload during a send (the journal keeps the 'sending' hand-off) or after a failed send was put back in the composer. Opening the chat makes restore call landed, which reads the full chat history to find one row.
  - Evidence: DefaultChatScreen:465 ensureChatLoaded = ensureFullChatLoaded (chatStore:9613). restore calls landed only for a journal value with userMessageId (composerDrafts:556), once per such chat per load. heldMessageById/loadChatMessageRows exist; keep unknown distinct from absent.
- **`SCREEN-E1-4`** · Low · confirmed (Opus verifier) · `src/lib/ChatScreens/DefaultChatScreen.svelte:3024` · client
  - The composer's attachment preview base64-encodes the whole inlay blob into a data URL (getInlayAsset). Transcript rows instead use getFileSrc or a cached, bounded object URL.
  - Trigger: Paste or post a large image or a video into the composer. The preview runs getInlayAsset, then blobToBase64 on the whole file, and keeps about 4/3 of the file size as a data URL until the send. Removing an earlier file re-encodes every later one (unkeyed each).
  - Evidence: DefaultChatScreen:3024 getInlayAsset -> blobToBase64 of the whole blob (inlays.ts:834-876) into img/video/audio src; transcript uses getFileSrc or bounded getInlayObjectUrl (parser.svelte.ts:1053-1069). Once per attachment; not recorded.

## SCRIPTS1 (scripts-triggers)

9 kept: 1 High, 5 Med, 3 Low.

- **`SCRIPTS1-E1-1`** · High · confirmed (Opus verifier) · `server/src/lua/bindings.ts:2265` · client/server
  - Every Lua run deep-clones the whole chat twice on the main thread (withChatReadView), including frozen display renders where writes are refused, once per Lua trigger per target
  - Trigger: Character or module with a Lua trigger, long chat (2,000+ messages). Open the chat: each uncached /api/transform target runs runLuaEdit -> runLua -> withChatReadView, two structuredClones of the whole chat; each send repeats it for editInput/editRequest/editOutput.
  - Evidence: bindings.ts:2265-2266 clones the whole chat twice per runLua (runSetup.ts:407), per triggerlua trigger (scripts.ts:150). Each send runs at least 3 hooks; display misses run too. Without a reroll carrier both clone one object. In frozen display runs both clones are waste. Main thread; grows with chat length.
- **`SCRIPTS1-E1-2`** · Med · confirmed (Opus verifier) · `server/src/lua/runtime.ts:463` · server
  - callListenMain decodes and re-encodes the whole hook payload in pure Lua JSON even when the run registered no listener for that hook (the full prompt for editRequest on every send)
  - Trigger: Lua trigger that registers no editRequest listener; send in a chat with a large prompt. The editRequest run JSON-encodes the prompt, decodes it byte by byte in rxi json.lua, re-encodes and parses it, returning equal content.
  - Evidence: runtime.ts:463/490 decode and re-encode the whole editRequest prompt in pure Lua (json.lua) before checking the listener list (local, filled only by listenEdit). Each send. D1 defers skipping the load or the call, not this in-call skip. Worker thread, bounded by context: Med.
- **`SCRIPTS1-E2-1`** · Med · confirmed (Opus verifier) · `server/src/lua/bindings.ts:679` · client/server
  - Each Lua chat-variable setter (setState/setChatVar/setChatVarChanged) in a live run without a trigger working copy is its own chat write and job-chat patch: the metadata batch never spans two synchronous host calls through the worker
  - Trigger: Lua trigger `function onButtonClick(id,d) for i=1,20 do setState(id,'k'..i,i) end end`; click its risu-btn. The command job makes 20 chat writes and 20 job-chat patch events (one per setter, flushed at workerPool.ts:713's await); same for setters in listenEdit hooks per send.
  - Evidence: Each worker sync setter is its own port message; answerSync awaits the handler (workerPool.ts:713), so the queued flush (jobScope.ts:888) writes and patches before the reply. K setters = K writes and K patches. jobMetadataScope.test.ts:332 asserts this on purpose, so a fix changes a tested contract.
- **`SCRIPTS1-E3-1`** · Med · confirmed (Opus verifier) · `server/src/lua/bindings.ts:1523` · server/shared
  - Each regex lore key test is its own worker round trip, and every recursive activation round re-sends the same (pattern, flags, message) tests whose answers the previous round already got
  - Trigger: Card with one alwaysActive lore entry plus several useRegex entries whose keys miss the last 5 messages; send a message: assembly tests every key per scanned message in round 1 and again in round 2 (started by the constant entry), each test a separate worker task.
  - Evidence: bindings.ts:1523 has no memo. activation.ts:364-369 revisits each inactive entry every round, and :738-750 starts a new round on any recursive activation. Scan rows and keys are fixed, so the same tests repeat, each as a worker task (workerPool.ts:926,:569) running a fresh RegExp (worker.ts:109). Not recorded. Applies only to regex-lore cards.
- **`SCRIPTS1-E3-2`** · Med · confirmed (Opus verifier) · `server/src/scripts/workerPool.ts:855` · server
  - Every Lua task JSON-stringifies its whole data on the main thread only to measure it; for editRequest that is the whole prompt with every in-context inlay's base64, once per Lua trigger per send, and the worker stringifies it again
  - Trigger: Character or module with any Lua trigger, an image-input model, and in-context messages with image inlays; send: the main thread stringifies the whole prompt incl. base64 once per Lua trigger just for the 16 Mi cap, then the worker builds the same JSON again (runtime.ts:828).
  - Evidence: workerPool.ts:855 stringifies the data only to measure it. For editRequest the data is the prompt with inlay base64 (assemble.ts:1862-1885, :2599), once per Lua trigger per send (scripts.ts:143-155). The worker stringifies again (runtime.ts:828). It is about 1x the clone the post already needs. Not recorded; E1-2 and D1 cover other passes.
- **`SCRIPTS1-EG-1`** · Med · confirmed (Opus verifier) · `server/src/lua/bindings.ts:1508` · server/shared
  - Every lore activation deep-copies all owner, chat-local and enabled-module lore with structuredClone on the main thread, though activation writes only three top-level primitive fields of child entries
  - Trigger: Character with a large lorebook or a large globally enabled module lorebook; send, reroll or continue. Each model request's assembly (runner.ts:1646 -> assemble.ts:1360 -> bindings.ts:2223 -> activation.ts:343) structuredClones the whole combined lore; only child entries are written (activation.ts:410-412).
  - Evidence: bindings.ts:1508 structuredClone is called once per send assembly (runner.ts:1658 -> assemble.ts:1360 -> bindings.ts:2223 -> activation.ts:343). The only writes are the top-level child fields at activation.ts:410-412. It is a constant-size waste per lorebook, and smaller than the searchMatch rescans.
- **`SCRIPTS1-E1-3`** · Low · confirmed (Opus verifier) · `server/src/scripts/workerPool.ts:914` · server
  - Each regex-script run re-serializes its result on the main thread to apply the same 16 Mi bound the worker already enforced
  - Trigger: Any send or display render with regex scripts of the mode: runScriptTail -> runScripts -> JSON.stringify(result.res) on the main thread; worker.ts:247 already applied the identical limit.
  - Evidence: workerPool.ts:914 repeats worker.ts:247 with the same 16 Mi constant (runtime.ts:32 = workerPool.ts:54). Every other luaDone source carries res undefined, so the clause can never be true. One main-thread stringify of the message text per runScripts miss: small.
- **`SCRIPTS1-E2-2`** · Low · confirmed (Opus verifier) · `server/src/scripts/worker.ts:271` · server
  - Every Lua print/log line is encoded, posted from the worker to the main thread, and dropped there: no product Lua host has a log sink
  - Trigger: A Lua script that calls print/log (e.g. in an editDisplay or editOutput hook): each line is posted to the main thread (up to 1 MiB per run) and discarded at workerPool.ts:768, since bindings.host and the runScripts host define no log.
  - Evidence: worker.ts:271 posts every print/log line; workerPool.ts:768 calls top.host.log?.(), but product hosts are bindings.ts:2253 {sync,async} and workerPool.ts:898 {sync}. A21 records only that no sink exists, not the traffic. Capped at 1 Mi chars per run.
- **`SCRIPTS1-E3-3`** · Low · confirmed (Opus verifier) · `server/src/lua/runtime.ts:34` · server
  - PREPARED_ENGINE_TARGET = 2 never shortens a run's wait (acquire always waits for the in-flight refill boot), so the second engine only adds one boot before each new worker's first task and one idle Lua state per worker
  - Trigger: Any new script worker (first task after start, a burst over 2 concurrent tasks after 30 s idle, or a replacement after a regex/Lua timeout kill) boots two Lua engines before its first task, though every run waits for the one in-flight refill either way.
  - Evidence: acquire (runtime.ts:640-642) waits for any in-flight boot even when a spare exists, and each run's finally boots exactly one engine (:755). Target 1 gives the same per-run boot count and wait. The second engine only adds a boot before ready (worker.ts:344; pool holds the first task, workerPool.ts:551,:754) and keeps one idle state per worker.

## SCRIPTS2 (scripts-triggers)

3 kept: 1 Med, 2 Low.

- **`SCRIPTS2-E1-1`** · Med · confirmed (Opus verifier) · `src/lib/SideBars/Scripts/RegexData.svelte:178` · client/server
  - Editing a regex script's name, mode or OUT text bumps ReloadGUIPointer, remounting every mounted ChatBody and re-sending their display transforms, whatever the script's mode
  - Trigger: Open a chat with 30+ rows and the character Scripts tab, expand an editinput regex, type 22 chars into OUT and blur (or rename it): each 11 chars and each commit remount all mounted ChatBodies and send POST /api/transform batches, though no row can change.
  - Evidence: Each bump re-keys every row's ChatBody (Chat.svelte:2091,2114), which sends a transform per row via POST /api/transform, and re-renders BackgroundDom:22. Nothing guards it, and no save ack reloads (save debounce 500 ms). Not in F6's source list. onInput fires every 12th input, not 11th.
- **`SCRIPTS2-E1-2`** · Low · confirmed, narrower (Opus verifier) · `src/lib/SideBars/Scripts/TriggerV2List.svelte:653` · client
  - The v2 editor rebuilds its guide-line overlay four or more times per trigger selection or effect-count change and on every resize event, each pass doing a findIndex and three getBoundingClientRect per block opener
  - Trigger: Open the v2 editor on a trigger with many effects and nested blocks; click between triggers: guideLineKey bumps 4 times per click (timers at 10/10/50/100 ms), each rebuild O(b\*n) scans plus 3b rect reads; dragging the window edge rebuilds per resize event.
  - Evidence: Four timers per selection hold. Resize is not waste: the lines are layout-dependent px and resize already fires at most once per frame. What remains: 1-2 redundant rebuilds per selection or count change (two 10 ms timers from two effects) plus the linear findIndex. Rare editor path.
- **`SCRIPTS2-E1-3`** · Low · confirmed (Opus verifier) · `src/lib/SideBars/Scripts/TriggerList.svelte:9` · client
  - The 4,356-line v2 trigger editor is statically imported via App -> Sidebar -> CharConfig -> TriggerList and ships in the boot startApp chunk (about 125 KB minified, estimate)
  - Trigger: Load the app: the startApp chunk (971,075 B in the 2026-12-02 dist) includes the editor between byte \~382,906 and \~507,667, parsed on every boot with no trigger editor opened.
  - Evidence: The static chain main->boot->startApp->App->Sidebar:49->CharConfig:85->TriggerList:9 is verified, with no manualChunks. dist startApp map lists TriggerV2List (no other chunk does). Markers 382,907-506,768 give about 124 KB minified (estimate). Once per page load. Not in NET2-5/NET2-16.

## SETTINGS1 (settings-i18n)

7 kept: 7 Low.

- **`SETTINGS1-E1-1`** · Low · confirmed (Opus verifier) · `src/lib/Setting/Pages/ImageGenerationSettings.svelte:56` · client/server
  - A reference-image upload stores the whole image as base64 in NAIImgConfig / secrets.wavespeedImage beside the saved asset, so every later edit of that object re-uploads, re-diffs and re-broadcasts the image bytes
  - Trigger: Image Generation > Novel AI > Enable I2I, upload a 2 MB PNG, then drag Strength: each 500 ms save cycle's field patch sets NAIImgConfig whole (about 2.7 MB base64, estimate); the server diffs and feeds it to every other tab. Same for WaveSpeed LoRA edits.
  - Evidence: Upload writes asset id + base64 (:56, :649, :729, :1128); generation reads base64 (stableDiff :447/:545/:990). NAIImgConfig goes whole in field patches (resourceSync :2883); secrets has no parts (:2188), so any secrets save carries it. Peer tabs refetch (>64 KiB patch dropped). Rare path.
- **`SETTINGS1-E1-2`** · Low · confirmed (Opus verifier) · `src/lib/Setting/Pages/PromptPresetSettings.svelte:75` · client
  - One effect CBS-expands all three legacy prompt fields (main, jailbreak, global note) on every keystroke in any one of them; two of the three expansions are discarded by same
  - Trigger: Settings > Prompt > Prompt tab on a preset without a prompt template; each keystroke in Main Prompt re-runs the effect at :73, which calls tokenCountInput (risuChatParser) on all three fields.
  - Evidence: bind:value (TextAreaInput :271) writes per input event, re-running the effect at :73 that CBS-expands all three fields via tokenCountInput (tokenizer :334) before `same` drops two (tokenCountField :50). No parse cache. Small, constant, settings page.
- **`SETTINGS1-E2-1`** · Low · confirmed (Opus verifier) · `src/lib/Setting/Pages/Device/DeviceNameInput.svelte:14` · client/server
  - Each keystroke in the device name sends a feed register frame from every tab of the browser, and the server broadcasts a new clients presence list to every socket for each one
  - Trigger: Two tabs in one browser plus another device; Settings > Device link, type a name: each char -> clientName.set -> register from each local tab (storage event) -> server publishClients -> clients frame to all sockets, no debounce.
  - Evidence: DeviceNameInput.svelte:14 binds \$clientName per input; preference.ts:26-42 fans it to other tabs; eventFeed.ts:130 registerClient sends at once (no debounce); events.ts:205-214 publishClients broadcasts to all sockets. Rare rename path, constant size: Low. Not recorded.
- **`SETTINGS1-E2-2`** · Low · confirmed (Opus verifier) · `src/lib/Setting/Pages/PromptSettings.svelte:138` · client/server
  - PromptSettings mounted with subMenu={1} (Prompt > Others > Prompt Template accordion) runs both whole-template token counts and templateCheck, whose results only the subMenu 0 view shows
  - Trigger: Settings > Prompt, preset with a template, Others tab, open Prompt Template accordion: mounts PromptSettings inline subMenu=1 (no tab bar), two tokenizePreset runs (2xN CBS parses, token POST on cache miss) + templateCheck, nothing displayed.
  - Evidence: PromptSettings.svelte:128-140 run templateCheck and two tokenizePreset counts whatever subMenu is; output only under subMenu===0 (:257,:376-377); inline mount PromptPresetSettings.svelte:455 fixes subMenu=1, tab bar absent (:228). Rare path. Distinct from CE07.
- **`SETTINGS1-E3-1`** · Low · confirmed (Opus verifier) · `src/lib/Setting/Pages/MemorySettings.svelte:557` · client/server
  - The ratio-mode max memory estimate runs its CBS expansion tracked, so a template item reading the last message re-runs the whole estimate on every streamed frame: all items re-parsed, one /api/tokens/count POST for the changed text, getCharToken, an LRU insert, no debounce or abort
  - Trigger: Put {{lastcharmessage}} in a plain item of the active prompt template; send a message and, while the reply streams, open Settings > Memory (ratio budget, the default). Each streamed frame re-runs estimateMaxMemoryRatio and sends one POST /api/tokens/count holding the partial reply.
  - Evidence: Svelte await expression runs tracked in block(); tokenizePreset->tokenizeAccurate->risuChatParser->lastmessage (registry.ts:764) reads held \$state chat; stream writes message.data per frame (chatStore:2505,2599) -> one unaborted /api/tokens/count POST per frame. Rare path. Not recorded.
- **`SETTINGS1-EG-1`** · Low · confirmed (Opus verifier) · `src/lib/Setting/Pages/ImageGenerationSettings.svelte:503` · client/server
  - A vibe import stores the whole .naiv4vibe file in NAIImgConfig.vibe_data, including the source image (image, base64) and metadata nothing reads; those bytes are re-serialized on every save of the memoryTranslateMedia section, re-sent with every NAIImgConfig edit, and carried by boot reads and backups
  - Trigger: Image Generation, NovelAI, Vibe mode: upload a .naiv4vibe exported from an image. vibe_data.image (source image base64, never read) is stored; each later NAIImgConfig edit re-sends it in the batch patch and every save of the section re-stringifies it.
  - Evidence: :503 stores the whole parsed file. Only thumbnail and encodings are read (page; stableDiff.ts:380-417), and no server code reads vibe_data. Sections stringify each field (resourceSync:2131, :2195-2200), and a changed NAIImgConfig is sent whole (:2875-2899). Rare settings path. Not recorded.
- **`SETTINGS1-EG-2`** · Low · confirmed (Opus verifier) · `src/lib/Others/PromptDiffModal.svelte:795` · client
  - The prompt diff's diffWordsWithSpace runs with no maxEditLength or timeout: a long single-line item (card view) or a whole changed block (Legacy view) is diffed as one token sequence, about D^2/2 path steps on the main thread, repeated on every style toggle
  - Trigger: Compare two presets whose same-position plain items hold different \~10,000-char texts with no newline: the card view word-diffs each whole item with no maxEditLength/timeout (about D^2/2 steps), freezing the tab; each Line/Intraline or Legacy toggle repeats it.
  - Evidence: :795 passes no options, and jsdiff 9.0.0 defaults to no cap and no timeout (base.js:33-38). Positional pairs reach it even with no anchor (:1020-1060, :686-692), and so do Legacy blocks (:755, :767). Hangul is one token per character (word.js:23). It reruns on each style toggle (:254-260). Rare modal path. Not recorded.

## SETTINGS2 (settings-i18n)

6 kept: 6 Low.

- **`SETTINGS2-E1-1`** · Low · confirmed (Opus verifier) · `src/ts/setting/customComponents.ts:48` · client
  - Custom-component registry statically imports 25 page-specific panels, so the first registry page opened loads Storage, Diagnostics, Traffic, Device and Translation panels, defeating per-page lazy loading
  - Trigger: Open Settings at desktop width (Model page, Settings.svelte:271). ModelSettings -> SettingRenderer -> settingRegistry -> SettingCustom -> customComponents.ts:1-42 pulls all 25 panels (\~3,100 source lines, estimate) although none of their pages was opened.
  - Evidence: customComponents.ts:19-42 is the only product importer of all 25 panels; chain SettingCustom:3 \<- settingRegistry:15 \<- SettingRenderer:6 \<- 14+ lazy pages; no manualChunks. Rare path, constant size. Gain small; lazy panels would break the one-tick search jump to custom items.
- **`SETTINGS2-E1-7`** · Low · confirmed (Opus verifier) · `src/lib/Setting/Pages/Storage/StorageAssetPreview.svelte:39` · client
  - Storage cleanup mounts every candidate row (up to 2 x ASSET_LIST_CAP = 4,000) and each image row creates its own IntersectionObserver
  - Trigger: Instance with many past-grace image assets; open Settings > Storage, scan. StorageCleanup.svelte:122/:185 render all rows unwindowed in a max-h-64 box; each StorageAssetPreview creates one observer; filter round trips recreate them.
  - Evidence: StorageCleanup.svelte:122,185 mount every row with no windowing, up to 2x ASSET_LIST_CAP=2,000; each image row makes its own IntersectionObserver (StorageAssetPreview:36-45). Previews already load lazily, so the waste is DOM rows and observers, per Storage visit. Rare.
- **`SETTINGS2-E2-1`** · Low · confirmed (Opus verifier) · `src/ts/setting/settingJump.svelte.ts:4` · client
  - settingJump imports the whole Display settings catalog for a one-line tab request; the chat screen imports settingJump, so the catalog (22,836 source bytes, 53 items) sits in the boot chunk and is evaluated on every app load
  - Trigger: Load the app. boot.ts:15 -> startApp.ts:2 App -> App.svelte:54 ChatScreen -> DefaultChatScreen.svelte:165 ContextMeter (and :101 RemoteSendMarker) -> settingJump.svelte.ts:4 -> displaySettingsData.svelte.ts lands in the boot chunk, though only requestDisplayTab is used.
  - Evidence: Static chain verified: boot.ts:15 > startApp.ts:2 > App.svelte:54 > ChatScreen:15 > DefaultChatScreen:101/:165 > RemoteSendMarker:9/ContextMeter:24 > settingJump:4. No other boot path reaches the catalog, and vite.config has no manualChunks. Small constant cost. The catalog has 52 items, not 53.
- **`SETTINGS2-E2-2`** · Low · confirmed (Opus verifier) · `src/lib/Setting/Settings.svelte:213` · client
  - SettingContext.subModelInfo (and persona) has no reader, yet the settings search on every keystroke and every sectioned page/renderer computes getModelInfoForMode("submodel") (catalog find plus structuredClone) to fill it
  - Trigger: Type in the settings search: each keystroke reruns the hits derived (Settings.svelte:206-216), calling getModelInfoForMode("submodel") at :213. Opening any sectioned page does the same (SettingsSections.svelte:27, SettingRenderer.svelte:52). No condition reads ctx.subModelInfo.
  - Evidence: rg --no-ignore-dot finds only declarations, computations, forwards and test literals. Every callback takes ctx and none reads ctx.subModelInfo or ctx.persona. The lookup (find plus structuredClone, models.ts:798-810) runs on each search keystroke and page mount. Settings search is a few-times-a-session path, so Low.
- **`SETTINGS2-E2-3`** · Low · confirmed (Opus verifier) · `src/lib/Setting/Pages/Storage/storageController.svelte.ts:34` · client
  - The Storage controller keeps the full read-only asset report in deep \$state, so every candidate, orphan inlay and owner row the page reads (up to 2 x 2,000 rows plus uncapped owners) gets a reactive proxy and per-field signals for each report applied
  - Trigger: With many past-grace unreferenced assets/inlays and owners, open Settings > Storage (load :164-167), or finish a scan or sweep (:152, :200, :216, :226). StorageCleanup's counts/filter/sort, selectedBytes and getTopOwners then read every row through proxies.
  - Evidence: The class \$state setter proxies the value (Svelte 5.57.1 ClassBody.js:49), and the get trap makes one source per row field read. The deriveds walk up to 2x2,000 rows plus uncapped owners. The rare path (page visit, scan, sweep) fits Low. Correction: getTopOwners spreads only the sliced owners, though its sort reads every one.
- **`SETTINGS2-E3-1`** · Low · confirmed (Opus verifier) · `src/ts/setting/utils.ts:14` · client
  - Opening Settings loads and evaluates every page's leaf settings array and the search index (\~100 KB source beyond the boot Display catalog): utils.ts imports all leaf arrays for getFullSettingsData and Settings.svelte imports searchSettings statically; only a typed query needs them
  - Trigger: Load the app and open Settings on any page without searching: App.svelte:4 lazy Settings.svelte -> :85 utils.ts:14-34 and :86 searchIndex.ts:23-36 pull 13 leaf modules plus the index into the shell chunk and evaluate them; only searchIndex.ts:336 uses them.
  - Evidence: utils.ts:14-34 leaf imports serve only getFullSettingsData (one caller, searchIndex.ts:336); Settings.svelte:85-86 static, App.svelte:4 lazy; no boot importer; 100,779 source bytes. Fix needs both the move out of utils and a lazy searchSettings, since renderers reach utils. Modest gain.

## SHELL (app-shell, build-test-platforms)

10 kept: 1 Med, 9 Low.

- **`SHELL-EG-1`** · Med · confirmed (Opus verifier) · `index.html:13` · client
  - Every page load fetches a render-blocking Google Fonts stylesheet for two families nothing in the product uses; the app entry cannot execute and the loading screen cannot paint until that third-party request settles
  - Trigger: Open the app with an empty cache: the css2?family=Tilt+Prism&family=Yellowtail request runs beside the entry, which evaluates only after it ends; no font file follows. Block fonts.googleapis.com by dropping packets and reload: blank page until it fails.
  - Evidence: index.html:12-15 kept ahead of entry (dist/index.html:11-17); no CSP, SW passes cross-origin; no CSS sets either family (ThanksPage .prism-font has no font-family). Hidden behind the 626 KB entry on open networks, exposed on LAN or Google-blocking networks each load: Med.
- **`SHELL-E1-3`** · Low · confirmed (Opus verifier) · `src/ts/bootstrap.ts:445` · client/server
  - An uncontrolled page (every hard reload; a first visit when the worker has not claimed in 100 ms) does the whole boot read, then the /sw/init 404 reloads the page and the boot read runs again
  - Trigger: Load the app, press Ctrl+Shift+R: loadBootSnapshot (:90) reads, fetch('/sw/init') reaches the server (no route, 404), registerSw reloads (:445) before the boot-cache commit, and the reloaded page repeats the same boot read.
  - Evidence: The boot read at bootstrap.ts:90 runs before registerSw at :122. On a shift-reload the page is uncontrolled and no claim runs, so /sw/init gets a server 404 (no sw route, app.ts:1147), :445 reloads, and the read runs again. Rare path. finder's hops main.ts:56 and startApp.ts:79 are really :24 and :33.
- **`SHELL-E1-4`** · Low · confirmed (Opus verifier) · `src/ts/bootstrap.ts:425` · client
  - Every boot waits a fixed 100 ms after serviceWorker.register on the critical path before loadedStore, even when a worker already controls the page and answers /sw/init at once
  - Trigger: Reload the app in a tab a worker controls: register() resolves at once, then sleep(100) idles before the probe; theme, sync start, plugins and loadedStore all wait behind it. Once per page load.
  - Evidence: bootstrap.ts:425 sleeps 100 ms unconditionally between register (:417) and the probe (:428). loadData awaits it at :122 before loadedStore (:191). A controlled page's worker answers /sw/init locally, and the controllerchange re-probe covers late claims. Constant and small.
- **`SHELL-E1-5`** · Low · confirmed, narrower (Opus verifier) · `src/main.ts:2` · client
  - The entry chunk, evaluated on every page load before the app chunk is requested, carries all of core-js/actual (788 modules, \~47% of entry source bytes) and web-streams ponyfills no target browser selects
  - Trigger: Every page load: dist entry index-\*.js 626,628 B (174 KB br); its map has 788 core-js sources (807 KB of 1.73 MB source). Target safari16.4+/firefox114+ has all streams; app code uses no API core-js adds.
  - Evidence: The dist map confirms 788 core-js sources, 46.6% of entry source chars, and no boot preload. Stream ponyfills are never selected. But app code calls toSorted/toReversed (contextReport.ts:114, editorDrafts:202), which target firefox114 lacks, so a withResolvers-only import would break: the subset needs a usage scan.
- **`SHELL-E1-6`** · Low · confirmed (Opus verifier) · verifier's rating note: Low (gain negligible; not recommended) · `public/sw.js:50` · client
  - The worker posts every batch of its own fetch timings to a window (clients.matchAll + postMessage) while the opt-in traffic meter is off, so each direct-asset load batch pays for a message the page drops
  - Trigger: With the meter off (default, no page listener), open a chat with 30 images: each fetchAsset fetch yields a timing entry, and every observer delivery runs matchAll and posts risu-traffic for nothing.
  - Evidence: sw.js:50-51 posts every batch unconditionally. The page listener exists only in beginMetering (trafficMeter.ts:603) and drops messages when metering is off. Each batch costs one matchAll and one small clone. The fix needs a page-to-worker protocol that survives restarts, for a few IPC calls.
- **`SHELL-E1-7`** · Low · confirmed (Opus verifier) · `public/sw.js:115` · client
  - The share target (and /sw/register) reads the whole file into an ArrayBuffer and copies it into a new Response body, holding two to three full copies in worker memory instead of storing the File/Request body
  - Trigger: On Android, share a large .charx to the installed PWA: /sw/share calls registerCache(file.arrayBuffer()) then new Response(buf) (a body copy), so worker memory rises by about twice the file size before the redirect.
  - Evidence: sw.js:115 passes file.arrayBuffer() (copy 1), :375 new Response(buf) copies the BufferSource (copy 2), so the worker peaks at 2x file size. Runs once per share and isn't recorded. Third copy uncertain; /sw/register only in fallback windows. Fix: strip the Blob type to keep sw.share.test.ts:183.
- **`SHELL-E2-1`** · Low · confirmed (Opus verifier) · verifier's rating note: Low (not recommended) · `src/ts/hotkey.ts:207` · client
  - Every keydown that is not a plain key in a text field runs a document-wide querySelector('\[role="dialog"\]\[aria-modal="true"\]') (editorNavigationBlocked) before the handler knows whether any hotkey matches
  - Trigger: In a long chat with no dialog open, type in the composer: each Shift/Ctrl/Alt stroke (capitals, punctuation, Ctrl+C/V) and any key outside a field reaches hotkey.ts:207, whose DOM scan grows with the rendered rows; for non-hotkey strokes its answer is unused.
  - Evidence: hotkey.ts:192-199 returns only plain keys in a text field; :207 editorNavigationBlocked runs dialogLayers.ts:62 querySelector when no store layer is open. Walk is bounded by the row window and sub-ms; reorder risks the dialog-gate invariants for no perceptible gain.
- **`SHELL-E2-2`** · Low · confirmed (Opus verifier) · `src/boot.ts:15` · client
  - The app graph loads in a three-hop chain: the entry imports boot-\*.js with an empty preload list, and only after that 91,590-byte chunk arrives and runs are startApp-\*.js and its 42 dependency chunks requested
  - Trigger: Open the app with a cold cache (first visit, or first load after the client is rebuilt): Network shows index-\*.js, then boot-\*.js alone, then startApp-\*.js and its deps starting only after boot-\*.js finished; one extra round trip per cold load.
  - Evidence: dist entry imports boot-\*.js with preload list \[\]; boot chunk (91,590 B, 20 KB gz) then imports startApp with 43 mapped files (3 already loaded). One serial RTT on cold loads only. Fix needs a bundler plugin or moving recorders into the entry.
- **`SHELL-E3-1`** · Low · confirmed (Opus verifier) · `src/lib/UI/MainMenu.svelte:98` · client
  - While home is shown during a generation this tab follows, every stream frame re-projects the recent chats of every character (entry, relative-time text, sort slot per active chat) because the projection reads the streaming row's text for its preview
  - Trigger: Send in a chat with streaming on, press Ctrl+H while the reply streams: each stream write (chatStore.svelte.ts:2505/:2599) invalidates recentChats via chatSummaryList :1867 -> :1481 (row data), so collectRecentChats runs over all chats per frame.
  - Evidence: HeldChats.chats is deep \$state (chatStore:695); chatSummaryList:1867 -> :1481 reads last row's data, written per frame (:2508/:2599, frame-capped :2465). MainMenu:98 re-projects all chats with no memo. Rare screen combo; small gain, pair with GridCatalog sibling.
- **`SHELL-E3-2`** · Low · confirmed (Opus verifier) · `src/ts/bootstrap.ts:90` · client/server
  - The boot data path (IndexedDB boot-cache read, then the boot read request) starts only after the whole startApp graph downloaded and evaluated and App mounted, so every page load runs it after that work instead of beside it
  - Trigger: Any page load: boot.ts:15 awaits import('./startApp') (971 KB + 42 chunks), startApp.ts:13 mounts App, :16 loadData -> bootstrap.ts:90 loadBootSnapshot -> bootCache.ts:890 IDB load -> :903 readBoot; nothing needs the graph first.
  - Evidence: boot.ts:15 -> startApp.ts:13 mount -> :16 loadData -> bootstrap.ts:90; bootCache:890 IDB then :903 readBoot -> authFetch -> first test_auth trip (serverAuth:143). None needs the app graph; nothing starts earlier. Per-load latency, estimated gain; password-prompt fallback needed.

## SM1 (structured-memory, structured-memory/page-updates, structured-memory/pages, structured-memory/writer)

5 kept: 2 Med, 3 Low.

- **`SM1-E1-1`** · Med · confirmed (Opus verifier) · `server/src/data/memoryStore.ts:801` · server
  - Past the 500-receipt cap, every write naming runs and every appendRun reruns the full receipt-protection pass (meta json_tree, every event's JSON, up to seven statement compiles) to evict at most one row
  - Trigger: Chat with >500 settled runs: protected rows keep the gate at :801 true for good, so each recorded window (opening row + closing write, writer.ts:909/757) and each appendRun parses chats.meta and every event JSON again (:816-830).
  - Evidence: Gate :801 counts protected settled rows while oldReceipts keeps 500 unprotected; :806 always protects settled writer runs, so past the cap every run-naming write reruns the meta json_tree and full event scan. Default everyTurn makes it per turn, but it adds a constant factor to commitWindow's own event read.
- **`SM1-E1-2`** · Med · confirmed (Opus verifier) · `server/src/data/memoryStore.ts:1822` · server
  - readHealth parses each live page's JSON in three statements and each event's in two; the contents route adds a fourth page pass, undoing the measured one-pass health read
  - Trigger: Each writer-task end in the open chat (chatStatus.svelte.ts:745-756 -> POST /health), each chat open, and each panel contents read (structuredMemory.ts:1170,1188) re-parse all live page JSON 3-4x, up to 16 MiB.
  - Evidence: readHealth :1821-1825 runs three separate page statements and two event statements per chat, with no cross-statement parse sharing; the contents route adds selectUnsupportedPages (:1188). Health reread at each task end (chatStatus:745). Capped at 16 MiB, so it is a constant 3-4x factor.
- **`SM1-E1-3`** · Low · confirmed (Opus verifier) · `server/src/prompt/memory/structured/inherit.ts:505` · server
  - inheritedRecords runs crossingHolders (facts x standing events x knowledge, two factKey regex normalizations per item) for every fact, and a plain copy never reads the result
  - Trigger: Copy or Branch a Structured Memory chat (SideChatList.svelte:216 / Chat.svelte:2755 -> POST /inherit -> structuredMemory.ts:2375). behind is empty on a copy, so the granted map built per fact at :505 is discarded.
  - Evidence: inherit.ts:505 calls crossingHolders for every fact, locked ones included; granted is read only at :509-510 for a holder behind. sortEvents leaves behind empty on a full copy. The only caller is the inherit route, a rare copy/branch path. A lazy guard is a safe fix.
- **`SM1-E2-1`** · Low · confirmed (Opus verifier) · `server/src/data/memoryStore.ts:1220` · server
  - A rebuild swap's planRemap parses every replaced event and scans all staged events once per replaced event, even with no chapter to remap; the skip can never fire on a write the store accepts
  - Trigger: Complete a non-fresh rebuild of a long chat with no chapters: the swap (memoryTasks.ts:1467 -> memoryStore.ts:2170) runs R x S .some calls (R replaced, S staged events) and R event parses, then finds no chapter and applies nothing.
  - Evidence: memoryStore.ts:1220 runs .some over all staged events once per replaced id. prepareKind :784-785 rejects an id that is both written and removed, so the skip never fires. With no chapter rows, :1233 never runs and the parses are thrown away. It runs once per person-started rebuild (memoryTasks.ts:1467 -> resourceStore.ts:3301 -> :2170). Rare path, cheap fix.
- **`SM1-E3-1`** · Low · confirmed (Opus verifier) · `server/src/data/memoryStore.ts:1003` · server
  - The receipt-prune guard `kinds.some(change => change.kind === "runs")` is always true (changedKinds lists all five kinds), so every live write, including panel edits, page tools, repairs, held-candidate writes and the swap's first write, runs pruneRunReceipts; past the cap each pays SM1-E1-1's full pass and evicts nothing
  - Trigger: Chat past 500 settled runs: save a section in the memory panel (POST /edits -> routes:2152 -> memoryStore:1577 -> :1003 true -> :1004). The page-only write runs the meta json_tree and every event's JSON scan and evicts nothing. Sibling of SM1-E1-1.
  - Evidence: changedKinds (memoryStore.ts:499-505) always lists runs, so :1003 is constant; every live write past :1574 (panel edits, /held, /decline, reconcile.ts:707, swap :2171) runs the pass. Correction: {} writes (/revert :2297) return early. Low; SM1-E1-1's low-water mark overlaps most gain.

## SM2 (structured-memory, structured-memory/page-updates, structured-memory/rebuild, structured-memory/threads, structured-memory/writer)

13 kept: 1 High, 6 Med, 6 Low.

- **`SM2-E1-1`** · High · confirmed (Opus verifier) · `server/src/prompt/memory/structured/reconcile.ts:675` · client/server
  - Every message edit or reroll-candidate switch in a memory chat lists every record kind (JSON-scanning all run and fact rows in SQLite) though only citing events and the revision are read
  - Trigger: In a Structured Memory chat with many runs/facts, switch reroll candidates (selectCandidate, chatStore.ts:3552) or edit a message: app.ts:765 -> reconcileMessageChanges -> readContents without kinds lists pages, runs, threads, facts; only events+revision used.
  - Evidence: reconcile.ts:675 omits kinds, so memoryStore.ts:1647-1648 lists all five kinds; runs/facts SQL JSON-parses every row (memoryStore.ts:321-329). Only events and revision are read (:680,:707). Each swipe (rerollCandidates.ts:54 -> chatStore.ts:3552) or by-id edit reaches it via app.ts:765.
- **`SM2-E1-2`** · Med · confirmed (Opus verifier) · `server/src/prompt/memory/structured/reconcile.ts:104` · client/server
  - A confirmed delete reads the contents listing four times and every unchanged page body twice; a re-record commit reads the listing twice
  - Trigger: Delete the newest recorded message with memory retraction: reconcile.ts:675, 566, 195, 104 each call full readContents; pages read at 595 and again at 121-123; retireRerecorded (476) then withUnsupportedSections (104) per re-record commit.
  - Evidence: A confirmed delete calls readContents for all kinds four times (reconcile.ts:675, :566, :195, :104). In the tail case it reads unchanged pages at :594-595 and again at :121-123. A re-record lists at :476 and again at :491->:104. These paths run a few times a session.
- **`SM2-E1-3`** · Med · confirmed (Opus verifier) · `server/src/prompt/memory/structured/pages.ts:245` · server
  - pageNamedInTexts renormalizes every text on every call, so each send lowercases and regex-strips the same 8 recent messages once per visible page, entry and named relationship
  - Trigger: Send in a chat with many pages: assemble.ts:2033 -> step.ts:326 prepareRetrieval -> retrieve.ts:1330 foundPages -> retrieve.ts:1108 pageNamedInTexts per visible page, each normalizing the same recentTexts array.
  - Evidence: pages.ts:244-252 renormalizes each text on every call. Each send, foundPages calls it once per visible page (retrieve.ts:1108) on the same 8 recentTexts (:1326-1330), then again per entry (:893) and per relationship (:791). It grows with page count. Not High: tokenization dominates selectMemory (read guide).
- **`SM2-E1-5`** · Med · confirmed (Opus verifier) · `server/src/prompt/memory/structured/pages.ts:337` · server
  - Each analysis cast row sends the page's state text twice, in lastState and again as that section's or entry's 120-char summary
  - Trigger: Record any window whose cast has a page with a currentState section (or only a condition entry): castRow puts the same opening text in lastState (\<=200) and sections\[\].summary (\<=120); up to 40 rows per analysis call.
  - Evidence: lastState (pages.ts:289-302, :337) repeats the currentState or newest section's 120-char summary (:340-351), or the first entry (:317-331). The cast slot goes in the uncached user turn (prompts.ts:411-412, :589) on every analysis call. Changing it alters the extraction prompt, so a writer replay should come first.
- **`SM2-E1-6`** · Med · confirmed (Opus verifier) · `server/src/prompt/memory/structured/pages.ts:542` · server
  - Each recorded window's held-candidate prune recomputes the held entry's seed-tied names (a scan of every lore seed) once per same-type live page
  - Trigger: Chat with a large lorebook, many pages and a near-full held list: each commit runs updateHeldCandidates -> pruneHeldCandidates (pages.ts:551) -> samePageNames -> tiedNames over all seeds per page, \~H\*P\*(1+A)\*S checks.
  - Evidence: pruneHeldCandidates (pages.ts:551) passes the held entry as b, so tiedNames (:284-286) scans all seeds once per entry name for every same-type page (:540-542). This runs on each recorded window via writer.ts:1626. The cost is near zero with an empty held list and large only when held entries, pages and lore are all large.
- **`SM2-E3-2`** · Med · confirmed (Opus verifier) · `server/src/prompt/memory/structured/pages.ts:903` · client/server
  - Every receipt row stores two SHA-256 hex hashes (\~159 bytes) that only the in-process compaction check reads; stored copies on runs and every recorded reply's generationInfo.memory have no reader
  - Trigger: Record replies (scene change: up to 3 rows; patch flush: up to 32+). Each row's beforeHash/afterHash is copied into the run receipt and every window reply (writer.ts:766-778); tab readers (structuredMemory.svelte.ts:523) never read them.
  - Evidence: Hashes written pages.ts:903-904/981-982/1063-1064; only reader compact.ts:58-59 on in-process receipts (writer.ts:1106,1868). Stored at writer.ts:1600 and copied to replies writer.ts:766-778; client receiptChanges copies named fields only. \~159 B/row per reply.
- **`SM2-EG-1`** · Med · confirmed (Opus verifier) · `server/src/prompt/memory/structured/pages.ts:1204` · server
  - Each recorded writer commit, flush and staged compaction embeds the changed rows of always/never pages and suppressed rows, whose vectors retrieval never looks up
  - Trigger: Set a character page to Always or Never (or suppress a section), then send replies that patch it: warmRecords (writer.ts:1651, 1927, 2054) embeds its changed texts via changedSectionTexts, but relatedPages, requiredPages and recordVectorTexts never read them.
  - Evidence: pages.ts:1204 filters only scenes. Retrieval embeds auto pages only (retrieve.ts:1149, :1324) and shown rows only (:776-785); required lane uses facts-only factBest (:1411); warmers skip always/never (:811). addText embeds cache misses (embeddings.ts:975-991). Per reply under everyTurn, needs a person's always/never/suppress.
- **`SM2-E1-4`** · Low (filed as Med) · confirmed (Opus verifier) · `server/src/prompt/memory/structured/patches.ts:375` · server
  - showTargets evaluates entry relevance (a name scan over all event and window texts) inside the sort comparator, about 2\*E\*log2(E) times per page instead of E
  - Trigger: A flushing writer window (writer.ts:1424) or flush (writer.ts:1695) targeting a page with many entries lacking targetPageId: comparator at patches.ts:372-378 calls relevant() twice per comparison, each calling pageNamedInTexts over all texts.
  - Evidence: The comparator does evaluate relevant twice per comparison (patches.ts:372-378). The cost is bounded: entriesPerPage is 64, texts are one window, and it runs only on non-deferred patch flushes (writer.ts:1424-1431). Most of the cost is SM2-E1-3's normalization; once that is fixed, each extra call is an indexOf. Small and bounded.
- **`SM2-E1-7`** · Low · confirmed (Opus verifier) · `server/src/prompt/memory/structured/rebuild.ts:983` · client/server
  - rebuildCost lists every kind and reads every event body one by one, and in fresh mode (Start over preview and the clear route) never uses those events
  - Trigger: Press Start over or confirm a clear on a chat with many events: rebuildCost(mode fresh) via structuredMemory.ts:2843/2884 reads all event bodies at rebuild.ts:983; fresh planning ignores events (rebuild.ts:230-249, 298).
  - Evidence: rebuild.ts:982-983 lists all 5 kinds and reads each event via readRecord. For fresh mode, :230-235, :243-249 and :298 short-circuit and folds at :1023 is backfill-only, so the events are discarded. Reached only from button presses (cost route :2843, clear route :2884). Not recorded anywhere.
- **`SM2-E2-1`** · Low · confirmed (Opus verifier) · `server/src/prompt/memory/structured/prompts.ts:629` · server
  - Every patch call sends each knowledge item whole, with code-owned grade, unexplained axes and an unresolvable factId, though the event-level copies are deliberately left out
  - Trigger: Record replies whose analysis lists knowledge (default prompt asks for axes) until a patch call fires (3rd eligible window, important event, or Apply now); patchSlots' previous JSON carries knowledge\[i\].axes, .grade and .factId, which no patch rule names.
  - Evidence: prompts.ts:629 passes knowledge whole. Admission keeps axes via ...rest, plus grade and factId (analysis.ts:722-747). The patch slots carry no facts list and no patch rule names axes or grade (prompts.ts:208-293, 633-651). The waste is small and constant per item on the patch path.
- **`SM2-E2-2`** · Low · confirmed (Opus verifier) · `server/src/prompt/memory/structured/pages.ts:585` · server
  - updateHeldCandidates recomputes each weak create's seed-tied names once per same-type live page and once per held entry (sibling of SM2-E1-6)
  - Trigger: Large lorebook, many same-type pages and held entries; record a reply whose analysis proposes low-confidence creates. Each refused create's tiedNames (full seed scan) is rebuilt per same-type page and per held entry on every commit attempt.
  - Evidence: pages.ts:585-586 rerun tiedNames, a scan of every seed (pages.ts:284), for each same-type page and held entry, on every recorded window (writer.ts:1626). R\<=8 makes it about 10x smaller than SM2-E1-6, and the same fix covers both. In product chatSeeds ties nothing, so the scan does no useful work.
- **`SM2-E2-3`** · Low · confirmed (Opus verifier) · `server/src/prompt/memory/structured/rebuild.ts:1063` · client/server
  - Record now's cost preview lists the chat's contents twice and parses every standing event body twice (readRerecordEvents then readRecordedMessages); the in-job record path does the same (sibling of SM2-E1-7)
  - Trigger: Press Record now or Resume on a chat with many events and runs: pressMemoryRecord reads GET .../cost mode=record; memoryWorkCost runs two five-kind listings and reads each standing event body twice. Same pair at recordJob.ts:243/249.
  - Evidence: rebuild.ts:1063 and :1073 each list the contents and read event bodies, with no cache (memoryStore.ts:1620, 1743). Runs on each Record now press. The same pair runs at recordJob.ts:243/249. The 2026-11-03 measurement records this pair only in memoryTasks (21 ms per parse at 975 events). It is a manual press.
- **`SM2-E3-3`** · Low · confirmed (Opus verifier) · `server/src/prompt/memory/structured/rebuild.ts:1166` · client/server
  - A Start over (fresh) start reads and parses every page, event, thread and fact body and uses none; backfill drops the thread and fact bodies it read (sibling of SM2-E1-7)
  - Trigger: Press Start over and confirm: runMemoryRebuild -> readRecordSet (five-kind listing + one readRecord per record) -> rebuildPlan ignores events in fresh, rebuildSeed('fresh') returns empty lists.
  - Evidence: rebuild.ts:1166 readRecordSet reads all bodies; fresh uses only !records (seed empty :471-473, events unused :230-249,:298); backfill drops threads/facts (:468-470). Distinct from SM2-E1-7 (rebuildCost) and the swap Gotcha. Rare press.

## SM3 (structured-memory, structured-memory/threads, structured-memory/writer)

9 kept: 2 High, 4 Med, 3 Low.

- **`SM3-E1-1`** · High · confirmed (Opus verifier) · `server/src/prompt/memory/structured/writer.ts:720` · server
  - Every writer commit (opening row and closing record, per window, per reply by default) JSON-parses the whole stored chat to check a small window; pendingBatch does it again
  - Trigger: Structured Memory on, default cadence everyTurn, long chat. Each confirmed reply runs one writer window; its opening and closing commits (commitWindow) and pendingBatch each call readChatSource, JSON-parsing every message row: 2-4 whole-chat parses per reply.
  - Evidence: writer.ts:720 readChatSource -> chatStore.ts:4446 JSON.parses every message row, no cache; commit needs only ids/disabled plus window bodies (window.ts:250,509). commitOf (memoryTasks.ts:1146) runs it on open and close of each window; default cadence everyTurn means once per send.
- **`SM3-E3-1`** · High · confirmed (Opus verifier) · `server/src/prompt/memory/structured/writer.ts:1485` · server
  - A writer window with no patch call (deferred or targetless, most windows under default batching) has its closing write list all kinds again, re-read and parse every page body and rerun admission that :1365-1400 already did in the same synchronous step
  - Trigger: Long chat, default settings (everyTurn, patchBatchEvents 3). Send after a reply whose analysis names an existing page (grade\<6, no new page), so the patch defers. After the answer, every page is read twice (:1369, :1485) and readContents runs twice (:1365, :955) with no await between.
  - Evidence: No await between writer.ts:1365/1369/1400 and :1552 unless :1443 (patch) or :1533 (compaction) runs; openRun's run has no patches (:829-845). Closing attempt relists (:955), rereads every page (:1485, no cache) and readmits (:1486) per deferred/targetless window, per send under everyTurn.
- **`SM3-E1-2`** · Med · confirmed (Opus verifier) · `server/src/routes/structuredMemory.ts:1627` · client/server
  - /find?page= re-reads and parses the whole chat on every round to map ids to positions, and the page lookup reads every round (200 hits each)
  - Trigger: Long chat, a character page named by >200 events. Select it in the panel's Pages tab (or a refresh arrives): the client reads every /find?page= round (200 hits each) and each round reparses the whole chat to map ids to positions.
  - Evidence: structuredMemory.ts:1627 parses the whole chat every round to map ids to indexes. The page-mode client reads every round (structuredMemory.svelte.ts:2266). PagesTab.svelte:1303 reruns on each selection and refresh. Panel path, a few times a session.
- **`SM3-E1-3`** · Med · confirmed (Opus verifier) · `server/src/routes/structuredMemory.ts:1193` · client/server
  - Every contents GET loads a whole job scope (all settings sections, collections, presets, modules parsed, no cache) to answer writerBlockingReason, also for title-only callers
  - Trigger: Owner with large modules/presets. Open the memory panel, switch tabs, or open the context meter popover: each contents GET runs loadJobScope (all settings sections, collections, presets, modules JSON-parsed, no cache) for writerBlockingReason.
  - Evidence: structuredMemory.ts:1193 -> boundMemoryScope -> jobScope.ts:309 readKinds over every section/collection/preset/module kind regardless of metadataOnly; readKind parses each row, uncached. Title-only callers (ContextMeter:794, receipt line:83) pay it too. Not in T2-8a/E5, which cover bytes.
- **`SM3-E2-2`** · Med · confirmed (Opus verifier) · `server/src/routes/structuredMemory.ts:272` · server
  - Every scene budget read loads the whole chat (every message row parsed) through a full job scope, though the required-lane count uses only the newest eight message texts
  - Trigger: Long chat; memory panel Pages tab, scene page, Manage view. Each scene copy refresh or send end reruns the PagesTab \$effect -> GET records/pages/\<scene>?sceneBudget=only -> boundMemoryScope(...,false) -> readChatSource parses every message row.
  - Evidence: structuredMemory.ts:272 metadataOnly=false -> jobScope.ts:331 readChatSource parses every row. The answer uses only required = requiredPages(reading) (retrieve.ts:1345), whose message input is the last 8 texts. The greeting's reset check reads disabled flags, which a tail read covers. Panel path, a few times a session. Not recorded.
- **`SM3-E2-3`** · Med · confirmed (Opus verifier) · `server/src/prompt/memory/structured/writer.ts:746` · server
  - Every writer commit lists pages, events, threads and facts (SQLite parses every event's JSON, walks every fact's holders) only to check the chat holds no record for the adoption hold
  - Trigger: Long Structured Memory chat, default cadence. Send after a reply: each opening and closing commit of the window reaches commitWindow, which lists four kinds at :746 right after the caller listed them, used only by adoptionHold (0 once any record exists).
  - Evidence: writer.ts:746 listing is used only for adoptionHold's non-empty test. adoptedEvents is \[\] unless hypaV3Data holds unsealed summaries (adopt.ts:91), so it never matters for ordinary chats. Runs per opening and closing commit. Native SQLite cost (estimate), small next to writer.ts:720. Openrun's 'same sync step' claim is wrong.
- **`SM3-E1-4`** · Low · confirmed (Opus verifier) · `server/src/routes/structuredMemory.ts:312` · server
  - The scene budget read parses every event and reconciles them (SHA-256 of every cited message) though the required lane it returns never reads events
  - Trigger: Pages tab, scene page in Manage view: each scene reread requests sceneBudget=only; savedSceneBudget parses every event and hashes every cited message (reconcileEvents) though the required lane it returns ignores events.
  - Evidence: required = requiredPages(reading) (retrieve.ts:1345). PageReading (:244) holds no events; shownLine/pageKnowledge read only facts, titles and stage. The event reads plus reconcileEvents at structuredMemory.ts:296-312 are discarded. Reached only from the scene page in Manage view: rare.
- **`SM3-E1-5`** · Low · confirmed, narrower (Opus verifier) · `server/src/routes/structuredMemory.ts:2143` · server
  - A page edit lists every record kind (events and runs JSON-validated by SQLite) up to three times in one step; line 2143 needs only threads
  - Trigger: Edit a relationship or entry in the Pages tab: the edits route calls readContents with no kinds up to three times in one synchronous step (SQLite JSON-validates every event and run row); line 2143 needs only the threads.
  - Evidence: The keep kinds (:2122) and the relationship/entry/link/place kinds (:2127) are disjoint, so a page edit lists every kind once or twice, not three times. :2143 could pass {kinds:\["threads"\]} as :2054 does. Occasional path, small gain.
- **`SM3-EG-1`** · Low · confirmed (Opus verifier) · `server/src/prompt/memory/structured/writer.ts:1575` · server
  - Every writer closing commit reads and parses every fact row (three statements and one JSON.parse each), though only an admitted, non-repeated event with knowledge items uses them; the fact count is not held to factsPerChat after Fill gaps, import or restore
  - Trigger: A Structured Memory chat with automatic recording holds 256 facts, or more after Fill gaps (rebuild.ts:469, :672-678) or an import/restore. Each reply hands off a window, and its closing commit (writer.ts:1552) reads all F fact rows whether or not the event has knowledge.
  - Evidence: writer.ts:1575-1577 reads every fact via readRecord (3 stmts + parse, memoryStore.ts:1743-1755, :969-972) before the knowledge check at :1578; reached on every recorded window per reply, up to 3 attempts (:954). Over-cap paths hold (rebuild.ts:469, :808). Not recorded. Small, \~256 rows: Low.

## SM4 (structured-memory, structured-memory/panel, structured-memory/threads)

6 kept: 1 Med, 5 Low.

- **`SM4-E2-1`** · Med · confirmed (Opus verifier) · `shared/structuredMemory.ts:1497` · client/server/shared
  - Every contents answer carries each fact's full text (`fact`) that no client or server code reads; the server extracts and materializes it on every readContents, internal ones included
  - Trigger: Open the memory panel or the context meter popover on a chat with facts: GET /api/memory/structured/:cha/:chat lists facts\[i\].fact (SQL json_extract at memoryStore.ts:327, copied :957); no reader exists (only a route test). Up to 256 facts x 300 chars per answer.
  - Evidence: memoryStore.ts:327/:957 project and copy \$.fact; route:1174 sends it. Client reads contents.facts only for length or for isAsymmetricMemoryFact (no text). Server reads ids only. Grows with fact count (cap 256x300) on a path hit a few times a session. Server cost is marginal.
- **`SM4-E1-1`** · Low · confirmed (Opus verifier) · `src/lib/Others/StructuredMemory/FactsTab.svelte:434` · client/server
  - After every accepted, revision-bound fact edit the Facts tab rereads contents, all fact bodies and the whole scene page though the answer already holds the changed fact and revision
  - Trigger: Open memory panel > Facts, expand a fact, press Lock: edit POST answers 200, then change() calls load(): GET contents, then GET facts (all rounds, up to 256 facts) and GET scene page record with history, two sequential round trips.
  - Evidence: FactsTab.svelte:434 load() runs after ok too. Edit is revision-bound (checkedBase memoryStore.ts:1478) and applyFactEdit touches one fact, so facts+scene rereads repeat held state. Rare path. A contents-only reread must fall back to full load() if the revision moved.
- **`SM4-E1-2`** · Low · confirmed (Opus verifier) · `src/lib/Others/StructuredMemory/FactsTab.svelte:251` · client/server
  - Each Facts tab load fetches the whole scene page record (sections and up to 80 history entries) only to read participants
  - Trigger: Open memory panel > Facts (or refresh, or any accepted fact edit): load() reads the scene MemoryPage whole via readStructuredMemoryRecord; only data.participants (\<=16 ids) feeds stageIds at :276.
  - Evidence: FactsTab.svelte:251 reads the whole scene MemoryPage (history up to 80) via record route :1200-1248; only participants used (:276). Contents rows lack participants. T2-8a fixed only PagesTab. Parallel request, bounded size, inspection tab: Low.
- **`SM4-E1-3`** · Low · confirmed (Opus verifier) · `src/lib/Others/StructuredMemory/HeldTab.svelte:104` · client/server
  - After an accepted held-candidate action the Held tab installs the answer and then rereads the whole contents listing anyway
  - Trigger: Open memory panel > Held, press Dismiss on a candidate: held POST (revision-checked) answers revision and list, tab installs it at :97, then readContents() issues a full GET contents.
  - Evidence: HeldTab.svelte:104 rereads contents after an ok held action. The route refuses a stale revision (:2559) and dismiss/restore/remove/clear change only heldCandidates (:2570-2580), which :97-98 already installed and published. Rare: Low.
- **`SM4-E2-2`** · Low · confirmed (Opus verifier) · `shared/structuredMemory.ts:1482` · client/server/shared
  - Every row of the contents answer (pages, trash, events, threads, facts, runs) carries `bytes` to the tab, which never reads it; only server-internal callers use it
  - Trigger: Open the memory panel on a chat with many events: each contents GET row holds "bytes":n (route sends ...listed at structuredMemory.ts:1173-1174); none of the 14 client consumers reads a row's bytes. Grows with record count.
  - Evidence: No client source reads a row's bytes. The trash size shown is the server-computed trashBytes. Server use is in-process (route:1172, :1622). Finder missed one test reader, e2e structuredMemoryUi.spec.ts:777 (trash\[\].bytes as oracle). Gain is a few KB zstd and needs a wire/internal type split.
- **`SM4-E3-2`** · Low · confirmed (Opus verifier) · `shared/structuredMemory.ts:2280` · client/server/shared
  - Each Log row expansion fetches the run detail with the parsed patches (and patchInput on a retry-eligible run), which the Log never reads
  - Trigger: Open memory panel > tools > Log, expand a record run card: GET .../runs/:runId answers logRun(record), carrying run.patches (whole new section bodies, up to 32 x 4,000 chars); memoryRunView reads receipt and analysis only.
  - Evidence: The route at :1699 returns logRun(), which strips only input and settingsFingerprint. The only caller is LogTab:228, and its only use (memoryRunView, svelte.ts:4043-4111) never reads patches or patchInput. The export uses plain /runs. It runs once per expanded row on an inspection tab, with size bounded by caps.

## SM5 (structured-memory, structured-memory/panel, structured-memory/threads)

7 kept: 3 Med, 4 Low.

- **`SM5-E1-1`** · Med · confirmed (Opus verifier) · `src/lib/Others/StructuredMemory/PagesTab.svelte:501` · client
  - Pages SHA-256-hashes every cited message of the chat (reconcileMemoryCoverage) to show greeting sources, but no Pages consumer reads any field the reconcile changes
  - Trigger: Open the memory panel on a long recorded chat, select a writer-made page, switch to Manage (or open Evidence missing): every cited message is hashed via reconcileMemoryCoverage, yet GreetingCitation reads no reconciled field (stale status, greetingChanged).
  - Evidence: PagesTab.svelte:499-509 is the only use of the reconcile. It changes only status (active to stale), staleReason and greetingChanged. GreetingCitation.svelte:44-67 reads greeting, greetingKept, status==='retracted', sources, rerecord and id, so the output is identical. Hashes all cited text once per mount when Manage shows a page.
- **`SM5-E1-2`** · Med · confirmed (Opus verifier) · `src/lib/Others/StructuredMemory/PagesTab.svelte:948` · client/server
  - Pages reads the chat's whole coverage (every round, every event record parsed on the server) on the first selection of a page with provenance even in Read, which renders nothing from it
  - Trigger: Open the memory panel (Pages, Read view) and press a page with section provenance: the effect at :942 reads every /coverage round though Read renders nothing from coverage; only Manage shows greeting sources and the coverage failure line.
  - Evidence: The effect at PagesTab.svelte:942-950 has no view gate and view starts as 'read' (:289). coverage, greetingEvents and coverageFailure are read only under the Manage {:else} of :3934 (:2352-2357, :2505-2510, :3965). The whole multi-round coverage read (route :1388-1422) runs once per mount and again per refresh, even in Read.
- **`SM5-E2-1`** · Med · confirmed (Opus verifier) · `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte:436` · client/server
  - The panel's contents effect tracks the activeTab object, which Threads/Facts/Held/Evidence missing rebuild when their label count changes, so a panel read that changes that count re-runs the effect and issues a second whole /contents read
  - Trigger: Open the panel from the thread chip (target Threads, >=1 unresolved thread): the first contents answer changes unresolvedThreads 0->N, activeTab becomes a new object, the effect reruns before contentsRefresh is set and GETs /contents again (2 vs 1). Also any refresh on those tabs that changes a count.
  - Evidence: :436 tracks the activeTab object (=== equality). Opening from the thread chip, 0->N unresolved gives Threads a new entry, and keepContents' flush reruns the effect before the .then at :449, so a second /contents GET starts (shared entry dropped at svelte.ts:1430). Every chip open.
- **`SM5-E1-3`** · Low · confirmed (Opus verifier) · `src/lib/Others/StructuredMemory/PagesTab.svelte:26` · client
  - The Pages chunk statically imports formatBytes from requestLogView.ts, pulling highlight.js core and the JSON grammar into the memory panel's default tab
  - Trigger: On a fresh page load with no fenced code block rendered, open the memory panel: the lazy Pages chunk imports requestLogView.ts, which loads highlight.js core (about 7.8 KB gzip in the 12-02 build) and the JSON grammar for a 9-line byte formatter.
  - Evidence: requestLogView.ts:1-6 statically imports highlight.js core and JSON. Its other static importers sit in lazy Settings and request-log chunks, the parser loads core only for a fence, and the stale 12-02 dist kept core lazy. So the first panel open pulls about 8 KB gzip (estimate), once per page load.
- **`SM5-E2-2`** · Low · confirmed (Opus verifier) · `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte:669` · client/server
  - pressRun moves refresh after a followed command job whose end already moved it through the job-end watcher, so Apply now and the rebuild offer and Resume presses reread the selected tab's routes twice in a row
  - Trigger: Press Apply now: the follow's finally drops followedJobs, jobRunning/readOnly fall and the watcher moves refresh (tab rereads), then runServerJob resolves and pressRun moves refresh again; on Pages the page record, facts, lookup and coverage are fetched twice.
  - Evidence: The creator follow adds followedJobs (serverCommands:441). The drop at :543-547 queues the flush before resolveFollow (:551), so the watcher (:356-363) and pressRun (:669) move refresh in separate flushes: two read rounds. Rare press. :669 can't just go: the no-job pressMemoryClear path needs it.
- **`SM5-E2-3`** · Low · confirmed, narrower (Opus verifier) · `src/lib/Others/StructuredMemory/PagesTab.svelte:1068` · client/server
  - A successful page-fact edit rereads the whole page record although a fact edit never changes the page and the copy's revision was already advanced from the answer
  - Trigger: Manage, a page's facts: press Lock/Reveal/Delete/Add; after the accepted edit changePageFact rereads contents and then GETs records/pages/\<id>, which returns the same page (server applyFactEdit/factAdd write only the fact).
  - Evidence: Server fact edits write only facts (routes:1986-2023), so :1068 usually rereads an unchanged page. But :1038 aborts and read() (:1259) skips record reads while sending, so :1068 is the catch-up for a refresh during the edit. The cheaper form needs a refresh-unchanged guard.
- **`SM5-EG-1`** · Low · confirmed, narrower (Opus verifier) · `src/lib/Others/StructuredMemory/PagesTab.svelte:1239` · client/server
  - Manage recounts the Scene charge on every copy replacement and every switch into Manage, even at an unchanged memory revision and chat, and each recount makes the server load the whole chat, job-scope resources and every memory record
  - Trigger: Pages harness: select the scene page, choose Manage, then press \[data-memory-panel-refresh\] or toggle Read/Manage: one more sceneBudget=only request each time with state.revision unchanged. Product: also one redundant recount when an automatic recording's fence lifts.
  - Evidence: Effect PagesTab.svelte:1238-1254 resends on each copy/view change with no key; no-store fetch; server reloads whole chat, job scope, all records (jobScope.ts:331, chatStore.ts:4441). Refresh press is not waste; remains Read->Manage toggles, prune/install doubles, fence-lift recount.

## SM6 (structured-memory, structured-memory/panel)

4 kept: 2 Med, 2 Low.

- **`SM6-E1-1`** · Med · confirmed (Opus verifier) · `src/ts/process/structuredMemory.svelte.ts:2267` · client/server
  - Page lookup reads every /find?page= round and keeps the newest 200; each extra round makes the server read and parse the whole chat again
  - Trigger: Seed a chat where page P is named by >200 events (e.g. 450). Open panel > Pages > Read, select P: client sends ceil(H/200) /find?page=P rounds (3), server runs readChatSource per round (routes:1627), tab keeps 200 events and drops the rest.
  - Evidence: Page branch (svelte.ts:2266-2268) never stops readRounds. Each /find round reruns readKinds and readChatSource (routes:1609,1627), and chatStore.ts:4441 parses every message row. Rounds end at 200 hits, so waste starts only above 200 naming hits. Path: Pages selection (PagesTab:1302,910). Not recorded.
- **`SM6-E2-1`** · Med · confirmed (Opus verifier) · `src/ts/process/structuredMemory.svelte.ts:2131` · client/server
  - Timeline's coverage window carries every unrecorded writer run (and drains runsNext continuations), which the server reads whole per run, yet Timeline never reads runs
  - Trigger: Seed a chat with \~300 failed/skipped writer runs; open the memory panel, pick Timeline: the first /coverage?direction=desc&limit=200 lists all 300 runs (server reads each run record whole at routes:1424) though Timeline never reads runs; each refresh, repair or edit repeats it.
  - Evidence: Timeline reads runs only at TimelineTab.svelte:402,409, never consumed (reconciled feeds rows via .events). Route :1382 lists runs at cursor 0 and :1424 parses each unrecorded writer run whole (cap 500). Risk: parseCoverageRound needs a runs array, so keep runs: \[\].
- **`SM6-E1-2`** · Low · confirmed (Opus verifier) · `src/ts/process/structuredMemory.svelte.ts:3239` · client
  - joinMemoryCoverage reads every eligible message's data, so the Coverage join reruns over the whole chat on every stream frame
  - Trigger: Long chat (e.g. 3,000 messages). Start a reply, then open the memory panel on Coverage while it streams: CoverageTab's coverage derived reruns joinMemoryCoverage over all rows once per stream frame (chatStore:2464-2506), not only on blank->nonblank.
  - Evidence: svelte.ts:3239 reads every eligible message's data inside the CoverageTab:113 \$derived. A stream frame write (chatStore:2499-2502) reruns the O(n) join each frame. Screening defaults return early (shared:2544). Happens only with Coverage open during streaming: Low. Not recorded.
- **`SM6-E2-2`** · Low · confirmed (Opus verifier) · `src/ts/process/structuredMemory.svelte.ts:2420` · client/server
  - A chat-file export probes each chat with the panel's /contents route, whose health, unsupported-pages, pending-patch, adoption and job-scope work the export discards
  - Trigger: Export all chats of a character with N chats: per chat readStructuredMemoryFile GETs /contents; the route computes health, unsupported pages, pending-patch status, adoption and a metadata job scope, and the export keeps only the revision and list lengths.
  - Evidence: structuredMemory.svelte.ts:2427-2432 uses only revision and list lengths. The contents route :1154-1195 also computes health, adoption, pending patches, unsupported pages and writerBlockingReason (loadJobScope), once per chat in exportAllChats (characters.ts:780). Rare path; small gain.

## SRVBACKUP (server-backups)

6 kept: 6 Low.

- **`SRVBACKUP-E1-1`** · Low · confirmed, narrower (Opus verifier) · `server/src/routes/backups.ts:689` · server
  - Every content-named asset an archive import or upstream commit adds or repairs is re-read in full and SHA-256 hashed inside the maintenance window, right after its bytes were copied
  - Trigger: Load a version-2 archive (POST /api/backups/import) or commit an upstream .bin import on a server lacking its assets: each content-named asset is copied (archive.ts:121, or importStage.ts:128 in the worker), then hashAssetFile re-reads and hashes it under withMaintenance.
  - Evidence: Chain holds (backups.ts:618 copy then 689 hash; upstream 510). The SHA-256 itself is needed (repair 690; seeds verification read at storage.ts:717-723), so v2 saves only one warm re-read; fsync at 695 dominates. Upstream hash would move, not vanish. Not recommended.
- **`SRVBACKUP-E2-1`** · Low · confirmed (Opus verifier) · `server/src/http/fileImport.ts:348` · server
  - Every module, CharX, Realm and upstream-prepare import that ends normally leaves a never-removed abort listener on its AbortSignal.any composite, which Node keeps alive with the request context and the route's generator until restart
  - Trigger: Import a module (POST /api/import/module) and read the NDJSON answer to its end, N times. After a full GC the N composite signals from fileImport.ts:284 still deref: the listener's closure holds c and cancelled, its sources (upstream: staging.signal).
  - Evidence: fileImport.ts:348 listener never removed; finalize :299-312 doesn't detach. On a normal end nothing aborts the composite (adapter aborts only if !writableFinished). Listener context holds c and cancelled (:346,:361), so its sources live and Node keeps it. Rare path, small per import.
- **`SRVBACKUP-E2-2`** · Low · confirmed (Opus verifier) · `server/src/data/upstream/importStage.ts:153` · server
  - The upstream import's throwaway build store uses the default per-commit WAL fsync and commits each character separately, though applyChanges({ ops }) and synchronous: "normal" exist and the file is deleted right after
  - Trigger: Prepare an upstream RisuAI .bin whose database holds many characters (e.g. 1,000): the worker's write phase issues one fsync'd commit per character (importStage.ts:164-166) into build.sqlite, which importStage.ts:176-180 then deletes.
  - Evidence: importStage.ts:153 uses default synchronous FULL in WAL (resourceStore.ts:1070, 5211-5213); each character put is its own commit (atomically :1801). Build file deleted at :176-181; synchronous:"normal" option exists (:1041). Only once per upstream prepare, in a worker.
- **`SRVBACKUP-E2-3`** · Low · confirmed (Opus verifier) · `server/src/routes/backups.ts:682` · server
  - A version-2 archive import holding more than 65,536 existing content-named assets re-hashes all of them inside the maintenance window: the pre-pass overflows the 65,536-entry verification cache and the in-maintenance pass misses in cascade
  - Trigger: On a server with >65,536 content-named assets, export a full version-2 archive and import it back. The pre-pass (backups.ts:561-566) caches only the last 65,536 results; the pass at :682 misses on every file and hashes each again while writes get 503.
  - Evidence: Pre-pass backups.ts:561-566 records one result per existing content-named file into the FIFO cache, max 65,536 (assetVerification.ts:103,111-118; lookup doesn't refresh). The :682 pass in the same order then misses every time and re-hashes under the gate. Rare; fix is moderate.
- **`SRVBACKUP-E3-2`** · Low · confirmed (Opus verifier) · verifier's rating note: Low (gain small, unmeasured) · `server/src/data/exportScrub/worker.ts:7` · server
  - The export scrub worker imports routes/storage.ts for the one-line isAssetStorageKey and so loads the resource store's whole module graph on every export
  - Trigger: Save a local backup (POST /api/backups/export). runExportScrubWorker starts a worker whose import of routes/storage.ts loads snapshots.ts -> resourceStore.ts: 65 modules / 1.44 MB of source instead of 6 / \~77 KB, once per export.
  - Evidence: worker.ts:7 -> storage.ts:21 -> snapshots -> resourceStore. My BFS: 65 modules (1,437,416 B), against 5 light modules (71,762 B) plus the worker. One worker per export (backups.ts:366, runner.ts:16), run from source. Same root and leaf-module fix as HOST-E2-1; do them together.
- **`SRVBACKUP-E3-3`** · Low · confirmed (Opus verifier) · `server/src/routes/importModule.ts:184` · client/server
  - The module import's result line sends the whole decoded module back to the tab, which already decoded it and uses only module.assets\[i\]\[1\]
  - Trigger: Import a .risum with a large lorebook (POST /api/import/module). The result line at importModule.ts:184 JSON-serializes the whole module (cap 64 MiB) on the serving thread; the tab JSON.parses it and copyStoredKeys reads only the asset keys.
  - Evidence: importModule.ts:184 stringifies the whole decoded module (main record up to 64 MiB) and sends it uncompressed. The only client (moduleImportClient.ts:34-41, modules.ts:430,461-476) reads only assets\[i\]\[1\], after decoding the main record itself (modules.ts:443). Rare path. Contract type and tests would change.

## SRVRES1 (server-resources)

9 kept: 5 Med, 4 Low.

- **`SRVRES1-E1-1`** · Med · confirmed (Opus verifier) · `server/src/data/checkpointStore.ts:208` · server
  - Every checkpoint-table call, including autoSave's policy check after every chat generation, reads the chat's whole meta text though only stage/compose use it
  - Trigger: Chat with multi-MiB meta (e.g. large scriptstate), no checkpoint policy; finish a send job or call checkpointService.autoSave. readPolicy runs SELECT seq, revision, meta and discards meta; autoSave time grows with meta size vs a 1 KiB-meta chat.
  - Evidence: checkpointStore.ts:208 selects meta; readPolicy :603-605 never uses it; per done via generationJobs.ts:2474 -> app.ts:542 -> checkpointService.ts:142. Meta-less form exists (chatStore.ts:1848). One text copy, no parse: Med. Not in SD04 or the backlog.
- **`SRVRES1-E1-2`** · Med · confirmed (Opus verifier) · `server/src/data/chatStore.ts:3211` · server
  - Merging one toolCalls record re-reads, re-validates, re-serializes, diffs and rewrites the chat's whole toolCalls map, so each tool call costs O(all stored tool calls)
  - Trigger: Chat whose toolCalls holds N \~100 KiB records; apply one {op:'meta', merge:{toolCalls:{newId:record}}} via store.applyChanges. Time grows linearly with N: map read twice, every record re-stringified for its size check, whole map serialized, diffed, json_set.
  - Evidence: A one-entry toolCalls merge reads the map twice (:2833,:3106), copies it (:3185-3204), revalidates every record (chats.ts:126-171), serializes and json_sets the whole map, and diffs whole maps in the feed (:803-826). Runs per tool call (requests.ts:876 -> bindings.ts:1298). Opt-in feature: Med.
- **`SRVRES1-E1-3`** · Med · confirmed (Opus verifier) · `server/src/data/chatStore.ts:3106` · server
  - A targeted metadata op reads its named fields twice, one SQLite statement (one full JSON parse of meta) per field each time
  - Trigger: Chat with 4 MiB meta; apply \[{op:'meta', set:{note:'x'}}\] through store.applyChanges. readMetaFields runs at chatStore.ts:2833 and again at 3106, one selectMetaField execution (full meta parse) per named field each time.
  - Evidence: chatStore.ts:2833 and :3106 both call readMetaFields; that is one statement per field, and SQLite's JSON parse cache resets per execution. In targeted mode only meta ops write meta, so the first op re-reads the same values. Per generation that changes meta, a constant factor: Med.
- **`SRVRES1-E1-4`** · Med · confirmed (Opus verifier) · `server/src/data/chatStore.ts:2922` · client/server
  - selectCandidate and patchLore groups read the whole meta text two to three times through the lazy row.meta getter, one or two reads unused
  - Trigger: Chat with 4 MiB meta, last reply with two candidates whose scriptstateAfter differ; send a selectCandidate group. SELECT meta FROM chats WHERE seq=? runs at 2922, 3517 and 3555; only one is needed.
  - Evidence: Each lazy getter access (:2802-2805) runs SQL. :2922 reads eagerly and the read goes unused when nothing changed. :3555/:3078/:3640 build {meta: row!.meta}, which freshSummaryText (:2313-2316) ignores when the summary is fresh; :3095 shows the lazy form. Runs per swipe or lore edit: Med.
- **`SRVRES1-E3-1`** · Med · confirmed (Opus verifier) · `server/src/data/chatStore.ts:3676` · server
  - Every applied chat group's revision bump rebuilds the chats row, so SQLite loads, copies and re-compares the chat's whole meta text even for message-only writes
  - Trigger: Store with chat A (8 MiB scriptstate) and chat B (tiny meta); append 200 messages one group each via store.applyChanges. A's appends cost ms more per write, scaling with meta size though no op names meta; timing UPDATE chats SET revision=revision+1 per seq isolates it.
  - Evidence: chatStore.ts:1871/3676 bumps revision on every applied group (job setText every 3 s, appends, tab saves). meta is in the same record, and the SQLite 3.53 UPDATE path rereads, copies and memcmps it. Nothing else reads meta on this path, and it is not recorded. Costs microseconds on typical chats, and the fix needs a schema migration.
- **`SRVRES1-E1-5`** · Low · confirmed (Opus verifier) · `server/src/data/chatStore.ts:2076` · server
  - planWindow, rowsBytes, targeted writeChatMeta and reroll-attempt paths compile SQL with db.prepare on every call
  - Trigger: Read a chat window with messageId set via POST /api/resources/read chatWindows; a probe wrapping db.prepare sees about six compilations per read. Targeted meta writes and reroll attempts also prepare per call.
  - Evidence: db.prepare runs per call at every cited line (planWindow :2075-2168, :2288, :2905, :3653, :3661, :3667, :3930), and the plain DatabaseSync has no statement cache. The cost is a few µs per statement, constant. Hoisting is safe: openChatSchema runs before createChatTables (resourceStore.ts:1274 \< :1725).
- **`SRVRES1-E1-6`** · Low · confirmed, narrower (Opus verifier) · `server/src/data/chatStore.ts:3688` · client/server
  - A create or replace answer lists every message id of the chat even when none was renamed; the tab ignores the list then
  - Trigger: Create a chat with 5,000 messages carrying valid unique ids via POST /api/resources/batch; the answer's chats\[0\].messageIds lists all 5,000 ids, equal to the sent ones, which adoptMessageIds discards.
  - Evidence: Code as quoted at :3688, and the tab ignores the list when nothing was renamed (chatStore.svelte.ts:7467). Only tab-sent create/replace answers grow: chatResult.ts:160 and Lua setFullChat are in-process, so they send no bytes. The list is small next to a request that already sent the whole chat. The change touches the shared/chats.ts:213 contract.
- **`SRVRES1-E1-7`** · Low · confirmed, narrower (Opus verifier) · `server/src/data/chatStore.ts:1935` · server
  - chats.trashedAt sits after meta, so reading a trashed chat's mark (summary listings, hourly purge scan, search skip) walks its metadata overflow chain
  - Trigger: Trash 20 chats each with 4 MiB meta; on a fresh connection with a small cache_size, time the summary listing or SELECT seq, revision, trashedAt FROM chats against the same query without trashedAt.
  - Evidence: trashedAt follows meta (82-91, ALTER 1566): summary, revision (hello digest app.ts:449) and hourly purge reads walk the chain per trashed chat. Search skip does not: IS NULL skips overflow loading. Covering index costs a write per chat write; only the purge index is worth it.
- **`SRVRES1-E2-1`** · Low · confirmed (Opus verifier) · `server/src/data/chatStore.ts:3865` · server
  - Every store write transaction structuredClones every live reroll attempt, including its immutable copy of the whole rerolled message row
  - Trigger: Start an in-place reroll of a reply row of \~200 KiB+ (16 candidates, long text); while the job runs, each write transaction (its own stream-end/final writes, other tabs' batches) runs beginTransaction -> structuredClone(attempts), copying the row each time.
  - Evidence: chatStore.ts:3865 structuredClone(attempts) runs in every write transaction (resourceStore.ts:1389 via 1805/2189/2393). The copy includes the immutable message string set at 2909. Only in-place rerolls, a few writes each. The gain is small (microseconds) and the fix touches rollback isolation.

## SRVRES2A (server-resources)

8 kept: 2 Med, 6 Low.

- **`SRVRES2A-E1-1`** · Med · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:1087` · server
  - The hourly character trash purge has SQLite JSON-parse every character record (json_type(data,'\$.trashTime')) to find the few trashed ones, synchronously on the event loop
  - Trigger: Run the server with a character library; 60 s after start and then hourly, characterTrashPurge.ts:29 -> expiredTrashedCharacters (resourceStore.ts:3808) runs selectCharacterTrash, parsing every character's full JSON whether or not any is trashed.
  - Evidence: resourceStore.ts:1085-1087 json_type runs on every characters row (kind index only), one sync .all(); characterTrashPurge.ts:58-65 runs 60 s after start then hourly with no cheaper precheck. Not recorded. Risk: instr prefilter relies on literal key; a column needs every mark writer kept in step.
- **`SRVRES2A-E2-1`** · Med · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:1866` · server/shared
  - Each save of an edited prompt preset parses, normalizes (deep-cloning every preset) and re-serializes the whole presets collection, then text-scans both versions for the feed diff
  - Trigger: Hold \~30 presets (\~3 MB, the repo's cc82acf27 fixture), type in a preset's main prompt: each \~500 ms save sends an item patch; presets is not shallowNormalize, so writePatch runs 1863-1868 over the whole list (\~35 ms per save, more than a whole write).
  - Evidence: presets lacks shallowNormalize (kinds.ts:164); writePatch :1863-1868 parses, serializes twice and plainClones every preset per op, each 500ms save while editing (resourceSync :300,:2937). Not in backlog; archived plan 3g only describes it. Fix moderate, \~30ms/save at 3MB.
- **`SRVRES2A-E1-2`** · Low · confirmed (Opus verifier) · `server/src/routes/resourceBoot.ts:196` · server
  - A warm boot lists every resource record's revision (store.listRevisions()) and keeps only the chat and chat-order revisions
  - Trigger: Reload a tab with a boot cache (claims chat collections) on a store with many records (e.g. thousands of inlays): readBoot calls listRevisions, scanning the whole resources table and building a token per row, then discards that part.
  - Evidence: resourceBoot.ts:195-206 uses only revisions.chats/chatOrders; listRevisions (resourceStore.ts:3677-3682) walks every resources row and tokenizes it, then discards it. Warm boots with chat claims only; small next to the boot's own reads. Not recorded.
- **`SRVRES2A-E1-3`** · Low · confirmed, narrower (Opus verifier) · `server/src/data/resourceStore.ts:651` · server
  - Every store open reads every character's text and JSON-parses in JS each one containing any '\\u' sequence, plus the credentials and llmSecrets singletons, for a TTS key migration with nothing left to do
  - Trigger: Store characters whose text has a '\\u' escape (e.g. a regex script with 　) and no legacy TTS key; restart the server: migrateCharacterTts (:1267) parses each such character in JS and rewrites nothing.
  - Evidence: String.raw '\\u' matches any \\u (incl. escaped backslash+u) at :650, so such characters plus both singletons are JS-parsed each open for no rewrite. The full byte scan per open is inherent to the documented every-open run (server-resources.md:363-366); only the parses remain.
- **`SRVRES2A-E1-4`** · Low · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:2318` · server
  - A whole character write parses its own just-serialized text again, parses the whole stored record for one field (trashTime), and serializes the card a second time
  - Trigger: Import a multi-MB card in a tab (batch create with a data op): applyChangesInScope serializes at :2139, then JSON.parse(entry.text) + ownCharacterTrashTime (stored-row parse on update, :1746) + serialize again at :2318.
  - Evidence: Batch whole write: :2139 serialize, then :2318 JSON.parse + ownCharacterTrashTime (:1746 parses stored row) + serialize again. Character edits go as patches, so only create/import/rare whole writes. put has no double serialize, only the stored-row parse. Risk: trash-mark/0-sentinel rules.
- **`SRVRES2A-E1-5`** · Low · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:1123` · server
  - Each character delete has SQLite JSON-parse every characterVersions record (each a whole card snapshot) to find that character's snapshots
  - Trigger: Keep characters with version snapshots, then permanently delete any character (trash delete route, batch delete, or the hourly purge): deleteCharacterVersions (:1640) runs json_extract over every snapshot of every character.
  - Evidence: selectCharacterVersionIds (:1122-1124) json_extracts every characterVersions row (whole card snapshots, no cap) per character delete (:2305, :3665, :3884; purge per expired character). Rare path. Not recorded. Risk: index adds parse to every version write.
- **`SRVRES2A-E2-2`** · Low · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:1854` · server
  - A plugins item patch (argument edit, toggle, setArgument) takes the whole-record path over every installed plugin's script, though the plugins normalizer already meets the shallowNormalize contract
  - Trigger: Install plugins with large scripts, edit a plugin text argument (or a plugin calls setArgument): each save sends a name-keyed item patch; kinds.ts plugins lacks shallowNormalize, so writePatch parses and re-serializes the whole plugins record.
  - Evidence: plugins (kinds.ts:179) has no shallowNormalize though requireArrayOfObjects returns its input; name-keyed patches (arg edit, toggle, setArgument) take :1863-1868 over all scripts. Fast path equivalent (applyItemPatch keeps refs, diffItems same key rule). Rare path.
- **`SRVRES2A-E3-1`** · Low · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:2613` · server/shared
  - A version merge or activate that moves chats to the new card rebuilds an index of every lore entry of the card once per chat (findOrphanedOverrides per chat), even for chats with no lore override: chats x lore entries inside the write transaction
  - Trigger: Character with a large lorebook and many unpinned chats; merge with "follow latest" or activate a snapshot choosing to move chats. replaceHeadCard calls findOrphanedOverrides per chat; matchOverrides indexes all L lore entries each time, so C x L work though loreOverrides is \[\].
  - Evidence: resourceStore.ts:2613 runs findOrphanedOverrides once per unpinned chat. overrides.ts:50-56 indexes every lore entry, but orphans come only from :60-68, so chats with \[\] overrides (chatStore.ts:4016) do C x L wasted work. Reached by a merge or activate click (rare). A length-0 skip is a safe one-line fix.

## SRVRES2B (server-resources)

1 kept: 1 Low.

- **`SRVRES2B-E1-1`** · Low · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:2861` · server
  - Narrowed asset re-mark computes lower(column) once per case-insensitive needle (2 per candidate key) on every row of 24 table columns, up to 100 full-text copies per row per batch
  - Trigger: Large chat store, >=50 assets past grace, any write after the daily scan: tick -> sweep -> batch(50 keys) -> remark (narrowed) -> readAssetReferenceText; each batch scans all tables with 2K lower() terms per row synchronously on the serving thread.
  - Evidence: resourceStore.ts:2861 adds one instr(lower(col)) per lower needle. Narrowed remark (assetLifecycle.ts:1336,1356; full=false in prod) passes 2 per key, K\<=50, over 24 columns. Daily or manual path. Fix risk: losing upper-hex selection unlinks live assets; LIKE keeps it.

## SYNCA (resource-sync)

9 kept: 2 Med, 7 Low.

- **`SYNCA-E1-1`** · Med · confirmed (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:2163` · client
  - Every save cycle (and journal flush) after a preset edit re-serializes every field of every prompt preset through the \$state proxies; only modules and characters have a field-text cache
  - Trigger: Hold \~30 prompt presets (\~3 MB, the cc82acf27 fixture), type continuously in a preset's main prompt: each \~500 ms save cycle runs itemProjection, stringifying every field of all presets to send a one-field patch.
  - Evidence: itemProjection :2163 stringifies every field of every preset each dirty generation; only modules have a field cache (:2182). Per-keystroke writes (PromptPresetSettings:541) re-project every \~500 ms cycle. cc82acf27 measured \~35 ms/edit at 3.16 MB. Fix is costly (stamps); owner may skip.
- **`SYNCA-E1-2`** · Med · confirmed (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:1382` · client
  - Each boot JSON.stringifies every cached-kind record again in seedResources although expandBootAnswer already holds that exact text
  - Trigger: Reload a tab with a library of several MB (measureBoot 'reported' fixture): seedResources re-stringifies every character, module, preset and inlay whose text the boot expansion held (claim.text, bootCache.ts:442 manifest text).
  - Evidence: seedResources :1382 re-stringifies every cached-kind record; expandBootAnswer held claim.text (:396), item texts (:426/:429) or stringified the same record.data (:442). Once per page load on the boot-cache path (not the plain fallback), proportional to library size. Not recorded.
- **`SYNCA-E1-3`** · Low · confirmed (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:1378` · client
  - seedResources serializes and keeps for the session the JSON text of every inlays and pluginPermissions record, kinds the mirror never compares or sends
  - Trigger: A user with many inlays (images, Gemini signature text) reloads: each inlay is stringified into persisted, never read except its revision, and walked by every per-cycle persisted scan (:3126).
  - Evidence: No kind filter at :1378. inlays/pluginPermissions are not mirrored (:5367); their entries are read only for revision (heldRecordRevision :6210 via jobChannel:683). heldRecordSnapshot is reached only for mirrored kinds (journalRecovery recordAddress). Text unused.
- **`SYNCA-E1-4`** · Low · confirmed (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:835` · client
  - The first journal flush after boot looks up every character with a linear findMirrorCharacter scan of the \$state list: quadratic in the character count
  - Trigger: Library of a few thousand characters, journal available; reload. startResourceSync marks every character, and the first flushJournal calls journalProjection's default findMirrorCharacter once per character: \~N^2/2 proxy reads.
  - Evidence: Default param :835 runs findMirrorCharacter (linear find over deep \$state list, :4981) before the cache check; :867 passes no character. Boot marks every character (:7312), so first flushJournal does \~N^2/2 proxy reads once per boot. Small below thousands of characters.
- **`SYNCA-E1-5`** · Low · confirmed (Opus verifier) · `src/ts/storage/bootCache.ts:223` · client
  - A warm boot parses each cached chat collection four times and hashes it five times
  - Trigger: Library with thousands of chats, warm boot cache; reload. load(:699), prepareBootRequest(:223), expandBootAnswer(:469) and the manifest check (:497) each JSON.parse and re-hash every @chatCollection.
  - Evidence: Counted per cached collection on warm boot: load :699, prepareBootRequest :223, expand :469, manifest :497-506 (claim :500 plus checkCachedRecord). 4 JSON.parse and 5 chatCollectionClaim hashes. Once per boot, \~1.2 MB summaries on audit fixture; small, not recorded.
- **`SYNCA-E2-1`** · Low · confirmed (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:1988` · client
  - The boot's marking loop is quadratic in the record count: every markKey -> schedule() walks every save-wait mark noted so far in noteWaitBlockers
  - Trigger: Hold a library of a few thousand characters and reload. startResourceSync (bootstrap.ts:161, before the main screen) marks 31 collections and N characters; each mark adds a saveWaits entry and schedule() scans all earlier ones: \~(N+31)^2/2 iterations, each setting nothing.
  - Evidence: Code as quoted. At boot (bootstrap.ts:161), the loop at :7309-7314 marks each record. Each markKey adds a saveWaits entry (:1636), then schedule at :1988 scans every entry before the timer early return at :1999. Nothing prunes inside the loop, so it is O((N+31)^2) and sets nothing. It runs once per page load, costs a few ms for typical libraries, and is not recorded. Low.
- **`SYNCA-E3-1`** · Low · confirmed (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:1196` · client
  - A journal transaction that keeps failing (storage quota exhausted) is retried every 500 ms with no backoff, re-cloning every pending layer each time; the 5 s large-record throttle does not apply because largeWriteAt advances only on commit
  - Trigger: Origin storage quota full (or IndexedDB writes failing after start), record intent kept pending (offline/backoff, quarantine, conflict drafts): flushJournal re-queues keys and re-arms 500 ms forever; each pass structuredClones and tries to store all pending text.
  - Evidence: After an uncommitted write, :1154 puts the keys back and :1191-1196 re-arms the 500 ms timer with no failure count. largeWriteAt changes only on commit (:1143 vs :1051). draftJournal never turns itself off after a write failure (:1466-1468; enabled=false only in close). Needs a persistent IndexedDB failure plus unsaved work. Not recorded.
- **`SYNCA-E3-2`** · Low · confirmed (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:1800` · client/server
  - While a write of character X is in flight, a queued listRefresh (or non-streaming hydrate) of X re-reads X's summary list about every 500 ms and readCharacter discards every answer, for as long as the write lasts
  - Trigger: X queued for listRefresh (ackChatWork after batch k, conflict recovery, requestChatListRefresh) while batch k+1 of X uploads: hasRefreshWork stays true, refreshCharacter reads, readCharacter drops it on writingCharacters; repeats per 500 ms + RTT.
  - Evidence: listRefresh is counted as work without a fence check (:1800), and refreshCharacter reads without checking writingCharacters (:4856-4869). The answer is discarded at :4924, and a resolved pass re-arms at 500 ms (:1950) with no backoff. :3535 drops the fence and :3407 raises it again before the 0 ms timer runs. Rare and bounded by the write. Not recorded.
- **`SYNCA-EG-1`** · Low · confirmed, narrower (Opus verifier) · `src/ts/storage/bootCache.ts:893` · client/server
  - A boot cache whose load keeps failing (readFailed, timeout) is never cleared or rewritten, so every later boot waits for the failure and downloads the whole library through the plain read
  - Trigger: Chrome, large library: one cached IndexedDB value turns unreadable (or the cache read passes 3 s). Each reload: load rejects, fallback takes the whole plain read (\~7 MB, 6.6 s at 10 Mbps on `reported` vs 17 KB warm) and clears nothing; heals only at an appVer change.
  - Evidence: bootCache.ts:893 falls back with no clear and :884 commits nothing, so an unreadable record/item value repeats a full plain read each boot until an appVer change. Narrower: a timeout and open/meta failures gain nothing from a clear (the clear opens and reads meta first).

## SYNCB (resource-sync)

3 kept: 3 Low.

- **`SYNCB-E1-1`** · Low (filed as Med) · confirmed, narrower (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:2532` · client
  - While a record is quarantined, every local write, save cycle, refresh stage and flush re-serializes it whole in recordQuarantine
  - Trigger: Behind a 1 MiB-body proxy, a 2 MB loreBook edit gets a 413 and is quarantined (3488). Then each keystroke in any other record runs hasUnsavedWork (2621) -> recordQuarantine -> JSON.stringify of the whole loreBook; each save cycle repeats it about 3 more times.
  - Evidence: The per-write (1553→1991→2621) and roughly-three-per-cycle (3012, 3556, 3328) projections are real. Only non-module settings collections are re-stringified; characters and modules reuse cached field text. A quarantine needs a server or proxy refusal, and it fails every send (6971; serverCommands.ts:1322) until the user retries or discards. Rare: Low.
- **`SYNCB-E1-2`** · Low · confirmed (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:3159` · client
  - Each save cycle JSON-serializes every chat group twice (planBatches, then batchBody) and UTF-8-counts the batch body twice
  - Trigger: Copy a long chat or edit a message: the next cycle stringifies each chat group in planBatches (3196) and again in batchBody (3159), then UTF-8-counts the whole body again in sendWriteJson (resourceClient.ts:706).
  - Evidence: chatWorkBody runs at 3196 (planBatches keeps only byte counts) and again per batch at 3159. utf8ByteLength runs at 3202 and again over the whole body at resourceClient.ts:706. This happens once per cycle with chat work. The cost scales with chat length only for creates and replaces, and the upload of the same bytes outweighs it. Not recorded.
- **`SYNCB-E1-3`** · Low · confirmed (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:3522` · client
  - After a character create is acknowledged, its whole text is JSON.parse'd again to read only trashTime
  - Trigger: Import a large character card: after its create batch is answered, cycle parses the full created text (3522) only to test trashTime, although op.parts already holds that field's span.
  - Evidence: Line 3522 parses each acknowledged create's whole text to read trashTime. op.parts already holds that field's span; canonicalCharacter reads it that way at 2472-2476. This is a rare path (create, copy, import) and one pass among several over the same text, so the gain is small. Not recorded.

## SYNCC (resource-sync)

2 kept: 2 Med.

- **`SYNCC-E1-1`** · Med · confirmed (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:5470` · client/server
  - Every live-update hello reconciles the whole revision listing, and noteRemoteChanges scans the mirror's character list once per listed chat and once per listed chat order
  - Trigger: Library of 300 characters x 10 chats; load the app or show a tab hidden >30 s. The hello reconcile hands all 3,000 listed chats and 300 orders to noteRemoteChanges, which runs findMirrorCharacter (linear proxied scan) for each: about M x N/2 element visits per hello.
  - Evidence: eventFeed.ts:444-445 runs reconcileRemote on every hello, even when the digest matches. At :5470 and :5497 each listed chat and order does a linear characterData().find over the \$state proxy. Nothing caches or short-cuts that lookup, and noteRemoteChat repeats it (chatStore:8723). Cost grows as chats x characters on boot, reconnect and 30 s resume. Not recorded.
- **`SYNCC-E1-2`** · Med · confirmed (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:5907` · client/server
  - A small remote item patch of modules (or presets) re-parses the whole held collection, reinstalls the whole list through applyRaw and re-serializes every module field on each observing tab
  - Trigger: Two tabs on a library with a multi-MB modules record. In tab A edit one short field of one module and let it save. Tab B receives a \<=64 KiB item patch yet JSON.parses the whole held modules text, applyRaws the whole list and re-stringifies every module field.
  - Evidence: A small item patch for modules or presets parses the whole held text (:5907) and reinstalls it through applyRaw. renewStamps runs and every module's assets are frozen (records:711-716). The cache, keyed by the old proxies, then misses, so every field is stringified again (:2241). Only observer tabs pay. The fix is costly because a missed stamp loses an edit. Not recorded.

## TOKCRED (llm-credentials, tokenizers)

7 kept: 2 Med, 5 Low.

- **`TOKCRED-E1-1`** · Med · confirmed, narrower (Opus verifier) · `server/src/prompt/tokens.ts:138` · server
  - Google token counts live only in a 1,500-entry in-memory LRU, so every restart and every send of a chat with >1,500 counted texts re-requests countTokens once per history message
  - Trigger: Gemini main model + googleClaudeTokenizing on; chat with 1,600 enabled messages; send twice: assembly counts every message in order (assemble.ts:1822/1957), the LRU thrashes and the 2nd send makes \~1,600 Google calls. After a restart, the first send of any chat makes one call per message.
  - Evidence: Chain holds (runner.ts:908, assemble.ts:1822/1957, tokens.ts:361-366,223). Restart refetch is F10's recorded first-use volume. New part: a working set over 1,500 thrashes the LRU, one countTokens per message each send. Needs the experimental opt-in.
- **`TOKCRED-E1-2`** · Med · confirmed (Opus verifier) · `src/ts/tokenizer.ts:84` · client
  - The tab's 1,500-entry count LRU keys each entry by the whole counted text, so each debounced editor count of a large field retains another full copy
  - Trigger: Default caching on; type in a long character description (or preset prompt, lore entry) with pauses >400 ms: each pause runs countTokens and dispatchCounts stores a new key holding the whole field text (tokenizer.ts:153). Bounded only by entry count.
  - Evidence: tokenizer.ts:209/84 key by full expanded text; CharConfig.svelte:461 -> tokenCountField.ts:86 (400 ms) -> :153 set. No clear; evicts only at 1,500. CHAL-LLM-11 fix was server-only. Memory only, matters for large fields.
- **`TOKCRED-E1-3`** · Low · confirmed (Opus verifier) · `server/src/prompt/tokens.ts:391` · server
  - With useTokenizerCaching on, every local count miss stores the text's ids in the id LRU, which count no longer reads (scalar LRU first) and encode never asks for message texts
  - Trigger: Default settings; any send with uncounted messages: count misses the scalar LRU and encodes, then cacheIds stores full ids + full-text key (up to 32 MiB), evicting the short strong-ban/bias entries encode reuses.
  - Evidence: Scalar LRU (10k, written :400 and :341) precedes the id read at :374. encode is reached only via tokenizeNum (bans, biases, emotions: short strings); memory-task encode is never called. Up to 32 MiB unread; CPU unchanged.
- **`TOKCRED-E1-4`** · Low · confirmed (Opus verifier) · `server/src/prompt/tokens.ts:379` · server
  - A count miss hashes the same full-text key with SHA-256 up to three times (digest, persistent get, persistent set)
  - Trigger: Server restart, then send in a long chat: each message is a persistent hit hashed twice (tokens.ts:368 and tokenCountCache.ts:157); fresh counts add a third pass at tokenCountCache.ts:177. Sync on the event loop.
  - Evidence: tokens.ts:368 plus tokenCountCache.ts:157,177 each SHA-256 the same UTF-16 key: 3 passes on a fresh count, 2 on a disk hit. Microseconds per text, small next to tokenizing, so marginal; worth fixing only with other tokens.ts work.
- **`TOKCRED-E2-1`** · Low · confirmed (Opus verifier) · `server/src/prompt/tokens.ts:341` · server
  - Every local encode stores its count in the shared 10,000-entry scalar count LRU, though no encode caller's text is ever counted; one cold strong-ban phrase inserts 315-585 such entries and evicts real message counts (sibling of TOKCRED-E1-3)
  - Trigger: Preset with -101 (strong-ban) bias rows and an OpenAI main model; after a restart, the first send runs 630 tokenizeNum encodes per phrase (requests.ts:256-280), each writing an unread count at tokens.ts:341 and evicting other chats' counts, which later fall back to SQLite reads.
  - Evidence: tokens.ts:341 writes the count LRU on every local encode. Only count reads it (:369). Encode is reached only via tokenizeNum (requests.ts:647, runner.ts:2625) on bias, strong-ban and emotion strings that nothing counts. 630 calls per cold phrase. Eviction costs one SQLite read and only matters once the LRU is full.
- **`TOKCRED-EG-1`** · Low · confirmed (Opus verifier) · `src/lib/SideBars/DevTool.svelte:216` · client/server
  - (Cross-cut, UI1) With dev tools on and the Tokens accordion open, each streamed frame recounts the whole held chat and posts the growing reply; the server encodes each prefix and stores a persistent row nothing reads
  - Trigger: Enable Dev Tools, open the sidebar wrench pane, expand Tokens, send with a streaming model: one /api/tokens/count per frame with the reply's current text, N scope captures and full-text keys per frame in the tab, one tokenCounts.sqlite row per frame.
  - Evidence: await.js tracks get_input; getChatToken reads every message's data synchronously (tokenizer.ts:411-417) from the \$state held chat that chatStore.svelte.ts:2505/:2599 writes once per frame; growing reply misses tab LRU, server encodes it and writes a persistent row (tokens.ts:387-401). Dev tools off by default: rare.
- **`TOKCRED-EG-3`** · Low · confirmed (Opus verifier) · `server/src/prompt/tokens.ts:26` · server
  - The one server-wide 10,000-entry scalar count LRU cycles under in-order send scans: past 10,000 distinct counted texts between two sends of a chat, every message of that send misses and takes the persistent path
  - Trigger: Two chats of 6,000 messages (or several users' long chats): send A, send B, send A. The third send makes 6,000 tokenCountCache reads (SHA-256 + SELECT) and no LRU hit, about 0.2-0.4 s CPU per send (estimate).
  - Evidence: One counter (app.ts:564). mnemonist LRUMap promotes on get and evicts the tail on set. assemble.ts:1822/:1957 counts every eligible message oldest first, so overflow makes every count miss into the tokenCountCache.ts:152 SELECT. Regime rare; cost estimated. Not recorded.

## TRANSCRIPT (chat-transcript)

14 kept: 7 Med, 7 Low.

- **`TRANSCRIPT-E1-1`** · Med · confirmed (Opus verifier) · `src/lib/ChatScreens/Chat.svelte:1589` · client
  - Every row mount runs its display CBS pre-pass twice: \$effect.pre, then the ReloadGUIPointer subscription's synchronous initial callback
  - Trigger: Open any chat. Each mounted Chat row runs updateDisplayedMessage in \$effect.pre (:1580) and again when onMount subscribes to the svelte/store writable ReloadGUIPointer (:1589-1590), so risuChatParserForDisplay runs twice on the same text; msgDisplay is unchanged.
  - Evidence: Chat.svelte:1580 \$effect.pre runs at creation (svelte effects.js:137), then onMount :1589 subscribes to writable(0) (stores.svelte.ts:130), which calls back at once: a second full risuChatParserForDisplay per row mount with the same text. Not recorded; inside known-issues.md:25 umbrella.
- **`TRANSCRIPT-E1-2`** · Med · confirmed (Opus verifier) · `src/lib/ChatScreens/Chat.svelte:1348` · client
  - Each append re-runs the display CBS pre-pass in every mounted row whose text has CBS, because displayParseArg reads chatCoordinates tracked
  - Trigger: Open a complete chat whose mounted messages contain {{char}} or {{img::x}}; send a message. Both appends change chat.message.length, which each CBS row's \$effect.pre read via chatCoordinates (:1348), so every such row re-parses its unchanged text. customHTML GUI template parse (:3088) too.
  - Evidence: Chat.svelte:1348 reads chatCoordinates tracked in the row \$effect.pre; chatStore:199 reads deep-\$state chat.message.length; appendMessage splices (:4527). CBS rows rerun the pre-pass per append, contrary to the guide's Limitation. Bounded by mounted rows.
- **`TRANSCRIPT-E1-3`** · Med · confirmed (Opus verifier) · `src/lib/ChatScreens/ChatBody.svelte:1036` · client
  - An older page of a windowed chat re-renders every mounted row (pre-pass, full markParsing, two body DOM rebuilds) because only its local idx shifted
  - Trigger: Open a windowed (hasOlder) chat and scroll up until loadChatWindow merges an older page. Kept rows get updateRow({idx}) (Chats.svelte:1203) with the same id and absoluteChatIndex; ChatBody's markParsingResult tracks idx (:1036) and runs ParseMarkdown again.
  - Evidence: Older-page merge (chatStore:9876) shifts local idx (Chats:1343) with the same id/absolute index; row gets updateRow({idx}) (:1203); ChatBody:1036 idx tracked reruns markParsing, and {#await} (await.js:125-136) rebuilds the body twice per row.
- **`TRANSCRIPT-E2-1`** · Med · confirmed (Opus verifier) · `src/lib/ChatScreens/ChatBody.svelte:1079` · client
  - Every body render, each stream frame included, builds the body DOM twice: the {#await} pending branch re-mounts the previous HTML, then :then mounts the new
  - Trigger: Stream a reply (display optimization off or balanced). Each frame (chatStore.svelte.ts:2466) updates msgDisplay; the new markParsing promise makes {#await} mount a pending branch with the previous HTML, then a :then branch with the new HTML.
  - Evidence: Svelte 5.57.1 await.js mounts PENDING after a microtask, and branches.js #commit destroys THEN at once (no async mode, no transitions). The new THEN mounts on resolve. lastParsed is a plain let (:228). Two {@html} builds per render. Distinct from E1-3 and F2.
- **`TRANSCRIPT-E2-2`** · Med · confirmed (Opus verifier) · `src/lib/ChatScreens/Chat.svelte:2775` · client/server
  - Disable Message and Cut Messages for AI fully hydrate the chat (whole-history read plus memo/OOC metadata read) to flip one held row's disabled flag
  - Trigger: Open a long chat (tail window) and click Disable Message or Cut Messages for AI: ensureChatLoaded = ensureFullChatLoaded reads the whole chat and its memo/OOC metadata before one patchMessage of a row already held.
  - Evidence: ensureChatLoaded is the full-hydration alias (chatStore:9613). It runs loadChat on hasOlder/hasNewer plus a meta read, which is always needed (omitHeavyMeta :9834, server :2196). patchMessage works on windows (:4659). The Playground switch already uses findChat (:3103). Not recorded.
- **`TRANSCRIPT-E2-3`** · Med · confirmed (Opus verifier) · `src/lib/ChatScreens/Chat.svelte:923` · client/server
  - A suffix-capable remove hydrates any held window, including a tail window that already holds every later message and a window that only omitted metadata
  - Trigger: With instantRemove on (or a long press, or a comment's remove), remove a row in a long chat opened as a tail window: removeFromMessage hydrates the whole chat and its memo/OOC metadata before asking, though every later message is held.
  - Evidence: Chat.svelte:923 gates on any chatWindow state (a tail-only or meta-only window, noteWindow :207-214), but only hasNewer can lack the suffix (CS-03). Existing tests use hasNewer:true. removeMessages works on held rows. Not recorded.
- **`TRANSCRIPT-EG-3`** · Med · confirmed (Opus verifier) · `src/lib/ChatScreens/Chat.svelte:1590` · client
  - Every chat switch reloads every mounted row of the chat being left: a synchronous display pre-pass per bump (two bumps from the sidebar) and, on a warm switch, a ChatBody destroy and re-create just before Chats removes the row
  - Trigger: Open a 30+ message chat, open a second chat of that character and return, then click the second chat in the sidebar: changeChatTo bumps ReloadGUIPointer (globalApi:1709) and SideChatList:590 bumps again; each old row re-runs its pre-pass twice and remounts ChatBody before removal.
  - Evidence: changeChatTo bumps (globalApi:1709) and the sidebar again (SideChatList:590/710); the old rows' subscriber (Chat:1590) re-runs the pre-pass on each bump; the {#key} at :2114 re-creates ChatBody in the root traversal before Chats' \$effect removes the rows. Router and plugin switches do not bump.
- **`TRANSCRIPT-E1-4`** · Low · confirmed (Opus verifier) · `src/lib/ChatScreens/messageSelection.ts:30` · client
  - The document-wide selectionchange handler serializes the whole selection before checking it lies in one message body
  - Trigger: Drag-select text across several transcript rows (or in another panel). Every selectionchange runs selection.toString() (:30) over the whole selection, then discards it because anchor and focus are in different \[data-memo-source\] bodies or none.
  - Evidence: messageSelection.ts:30 serializes before the body checks at :32-34 on a document-wide listener. The waste is limited to cross-row or non-transcript selections; serializing in one body is needed. Rare path, cheap reorder (keep the !text early return).
- **`TRANSCRIPT-E2-4`** · Low · confirmed, narrower (Opus verifier) · `src/lib/ChatScreens/ChatBody.svelte:600` · client
  - Each render hashes the prepared text with pure-JS SHA-256 before checking canReuse; streamed frames on the full parse path discard the digest unread
  - Trigger: Stream a reply containing '\<', '{{' or a list line: stableStreamingPrefix is null, parse falls to ParseMarkdown with prepared, which SHA-256-hashes the prepared text each frame though canReuse is false and the digest is never read.
  - Evidence: Waste holds for canReuse-false renders (streaming full-parse frames, not-ready renders). But the legacy notrim translation parse's digest is read by reuse('body:legacy') at :798 when canReuse, and the first suggested fix would empty that key's digest. Use the lazy-in-reuse fix.
- **`TRANSCRIPT-E2-5`** · Low · confirmed (Opus verifier) · `src/lib/ChatScreens/Chat.svelte:2350` · client/server
  - Copying a user message fetches, decodes and JPEG-encodes the character portrait, then discards it for the persona icon
  - Trigger: With chat copy on, click copy on a user message: the handler fetches the character portrait, converts it to a data URL, decodes and JPEG-encodes it, then sets finalHasValidImage=false and uses the persona icon instead.
  - Evidence: Chat.svelte:2350-2397 fetches and JPEG-encodes the character icon for every copy. For role user, :2415 resets finalHasValidImage and only the persona icon (:2431/:2454) is used at :2476. A rare click. Not recorded.
- **`TRANSCRIPT-E2-6`** · Low · confirmed (Opus verifier) · `src/lib/ChatScreens/Chat.svelte:1151` · client
  - A partial-edit save runs the display CBS pre-pass explicitly although the message write already re-runs it through \$effect.pre and the row then remounts
  - Trigger: Save a block or drag partial edit of a message: handlePartialEditSave writes message (re-running \$effect.pre's pre-pass), calls setMessageText (the row remounts), and also calls displaya on the same text.
  - Evidence: The original target is dispatched only without a translation view, so displayMessage equals the new message. The :1147 write re-runs \$effect.pre (:1580), and setMessageText remounts the row (Chats:1158,:1205), so the explicit displaya at :1151 is redundant. A rare save.
- **`TRANSCRIPT-E3-1`** · Low · confirmed, narrower (Opus verifier) · `src/lib/ChatScreens/Chat.svelte:1199` · client
  - Every row's display pre-pass (plain rows included) and every custom-GUI template parse track the selected chat's message array via getCbsCondition, so a newer-page window load re-runs them in every kept row with nothing changed
  - Trigger: Jump into a long chat's history (windowEnd set, held window hasNewer), scroll down until pageHistory("newer") merges the next page (chatStore :9913 chat.message = ...). Every kept row re-runs risuChatParserForDisplay with unchanged text, idx and message object.
  - Evidence: Plain rows: :1199 is the only source the :9913 newer-page merge (pageHistory, DefaultChatScreen:655) invalidates, so they rerun the pre-pass. CBS GUI templates and CBS rows rerun anyway via withChatCoordinates (E1-2); the gain is plain rows and plain GUI templates only. Rare path.
- **`TRANSCRIPT-EG-1`** · Low · confirmed (Opus verifier) · `src/ts/translator/translator.ts:1329` · client/server
  - When the LLMTranslateCache write fails, a paid rendered LLM translation is discarded after the request, so every later render of each translated row pays for the same text again
  - Trigger: Rendered LLM translation with chat auto-translate on; origin storage refuses writes (QuotaExceededError on setItem, reads work). Open the chat: one paid request and one alert per row; reopen: the same requests again. Probe: stub setItem to reject, call translateHTML twice.
  - Evidence: translator.ts:1329 awaits an uncaught, non-transient setItem after the paid call; ChatBody:820-852 does not retry it and shows the raw text, so each later render pays again. Rare precondition (writes refused, reads work). The D gap notes list the same behavior as Noted, not filed.
- **`TRANSCRIPT-EG-2`** · Low · confirmed (Opus verifier) · `src/lib/ChatScreens/ChatBody.svelte:1083` · client
  - A row whose style body still holds a CBS form after the display passes re-sanitizes its whole body on every append, because the style CBS parse subscribes the template to the selected chat's coordinates
  - Trigger: Chat with an earlier message `<style>.probe{color:red}/* {{nosuchfn}} */</style>Hello` mounted; append a message: that row's trimMarkdownSharingStyles / DOMPurify RETURN_DOM runs once more per append; without the {{...}} it does not.
  - Evidence: Literal CBS left in a style reaches decodeStyleContent (parser:1842), whose tracked chatCoordinates read makes the :then {@const} (ChatBody:1083) run a full sanitize again on each append. reusable=false (parser:1522) means finishedShown is never set. The waste applies only to rows with uncommon content.

## TRANSL (translation)

4 kept: 1 High, 2 Med, 1 Low.

- **`TRANSL-E1-1`** · High · confirmed (Opus verifier) · `server/src/translation/runner.ts:667` · server
  - Every finished send reads the whole chat (all message rows, JSON-parsed) in the translation hand-off before checking whether translation is on; with default settings the read is discarded
  - Trigger: Default settings (translator Disabled). Send in a long chat: runSend -> handOffTranslations (prompt/runner.ts:670) -> handOff readRefs({chats}) parses every message row, then returns \[\] at :673-680 before done is emitted.
  - Evidence: runner.ts:667 reads the whole chat (chatStore.ts:4446-4448, JSON.parse per row, no cache) before the settings checks at :673-684, which discard it under the defaults (translator "", type google). It runs on every finished send via prompt/runner.ts:670->:700, whose ids are always set (serverCommands.ts:1268). Not recorded.
- **`TRANSL-E1-2`** · Med · confirmed (Opus verifier) · `server/src/translation/runner.ts:570` · server
  - With auto-translate on, the hand-off loads a full job scope (whole chat plus every scope record) once per handed message of the same send, even for a message whose translation is already fresh
  - Trigger: Translator LLM, target message, chat Auto Translate on, bot-only off. Send: handOff reads the chat once, then translate() per handed id (reply, user message) calls loadJobScope: 3 whole-chat reads and 2 scope loads per send.
  - Evidence: With LLM auto-translate on, each handed id calls translate (:711), which runs loadJobScope at :570 (all scope kinds plus a whole-chat read, no admission reuse) before the fresh check at :603. The loop and work's sync prologue write nothing, so the N-1 repeats are waste. Opt-in setting; the LLM calls outweigh it.
- **`TRANSL-E3-1`** · Med · confirmed (Opus verifier) · `server/src/translation/runner.ts:706` · client/server
  - With composer Auto Translate Input, every send's hand-off runs a model call to translate the user message back into the text the user typed, though the tab held it and the server already accepts it as inputOriginal (Draft hooks only)
  - Trigger: LLM translator on "message", chat Auto Translate on, bot-only off, composer Auto Translate Input on: type Korean in the translation box, wait for the English, Send. The send carries no inputOriginal (DefaultChatScreen:1351), so handOff runs a second LLM call for the user message.
  - Evidence: runner.ts:706 keeps the user message (translateBotOnly off by default), :603 finds no stored translation, :626 work -> :401 llm.runInJob. DefaultChatScreen.svelte:1351 omits inputOriginal though snapshot.translate (:1247) holds the typed text; only the draft send passes it (:1444). Opt-in config, so Med.
- **`TRANSL-E2-1`** · Low · confirmed (Opus verifier) · `shared/translation/historySlots.ts:135` · server/shared
  - The server's history-slot build counts both blocks of every collected entry (up to 50 entries, 100 counts), though only the newest entries up to the first one past the token budget can be kept; older entries' counts are discarded
  - Trigger: LLM translator on "message", preset step prompt with {{slot::history::50}}, budget 2048, chat with 50+ \~1,000-char messages: send with auto-translate or press translate. The run makes 100 sequential counts (runner.ts:350-358); the slot keeps \~8 entries (18 counts needed).
  - Evidence: historySlots.ts:135-136 counts all entries; :141-147 keeps the newest min(c,k), so only the newest k+1 counts matter. Server runner.ts:344-358 uses this sequential path per handed message. Opt-in slot, max 100 counts, cache hits when warm: Low. Not recorded. Fixing changes the count order tests assert.

## UI1 (ui-theming)

10 kept: 5 Med, 5 Low.

- **`UI1-E1-1`** · Med · confirmed (Opus verifier) · `src/lib/ChatScreens/Suggestion.svelte:332` · client/server
  - Every suggestion request sends the stored \<Thoughts> reasoning of up to ten rows, which ordinary sends strip
  - Trigger: Auto Suggestions on; reasoning model whose replies store \<Thoughts> blocks (anthropic.ts:449, request.ts:196); send: sendEnded -> requestSuggestions joins raw b.data of last 10 rows; main prompt strips them (assemble.ts:1912).
  - Evidence: Suggestion.svelte:331-333/:343-346 join raw b.data. Stored replies keep \<Thoughts> (anthropic.ts:447-464, google.ts:649, request.ts:196). The main prompt, memory, triggers and translation strip it; the submodel path does not (client request.ts:639, server :355). Runs once per send, opt-in, 10-row cap.
- **`UI1-E1-3`** · Med · confirmed (Opus verifier) · `src/lib/Mobile/MobileCharacters.svelte:47` · client
  - Catalog default (simple) view sorts and filters the whole character list twice per input change
  - Trigger: Open catalog (simple view default, GridCatalog.svelte:53) and type a search: GridCatalog.svelte:58 and MobileCharacters.svelte:46 both run sortAndFilterCharacters on the same inputs; hideTrash pre-filter is a no-op.
  - Evidence: GridCatalog.svelte:58-66 derived is read unconditionally at :200, and the default view (selected=3, :53) mounts MobileCharacters, which re-runs sortAndFilterCharacters (:46-59). Every search keystroke or toggle runs the O(n) filter and the sort twice. The hideTrash pre-filter repeats characterCatalog.ts:58.
- **`UI1-E2-1`** · Med · confirmed (Opus verifier) · `src/lib/ChatScreens/BackgroundDom.svelte:24` · client/server
  - A background whose text has any CBS is torn down, re-parsed and re-sent to /api/transform on every appended or removed message
  - Trigger: Character backgroundHTML with {{char}}; send a message: withChatCoordinates subscribes the await to message.length, so the user row and the reply row each remove/rebuild the background DOM, rerun ParseMarkdown and post /api/transform with unchanged CBS output.
  - Evidence: Any CBS triggers withChatCoordinates (parser.svelte.ts:2068), which reads chat.message.length (chatStore:199). The await block (BackgroundDom:24) re-runs on every append (splice :4527) and sends /api/transform again (op deleted :428). Constant cost, only CBS backgrounds: Med.
- **`UI1-E2-2`** · Med · confirmed (Opus verifier) · `src/lib/ChatScreens/Suggestion.svelte:522` · client/server
  - Suggestion translation makes one translator call per suggestion (five per set with the default prompt) instead of one per list
  - Trigger: Auto suggestions on, LLM (or Google/DeepL) translator, chat with autoTranslate on: each finished send yields 5 suggestions and translateSuggest awaits translate() 5 times, i.e. 5 sequential translator pipelines per message.
  - Evidence: Suggestion.svelte:521-525 calls translate() once per item; each text gets its own producer/pipeline (translator.ts:229-293, 1274-1297). Default prompt asks for 5 options. A newline-joined text is one chunk in both line splitters. Per message, but behind two opt-ins: Med.
- **`UI1-E3-1`** · Med · confirmed (Opus verifier) · `src/lib/Others/characterCatalog.ts:82` · client
  - Each catalog recompute copies, and subscribes to, every field of every listed character through its record wrapper, though the views show five fields
  - Trigger: With several hundred characters, open the catalog (list view first) and type in its search box: each keystroke runs the spread at :82 over every listed character's \~80 fields through record-wrapper traps, twice; a write to any unshown field also recomputes it.
  - Evidence: characterCatalog.ts:82 spreads record wrappers: ownKeys/gOPD/get traps (records.svelte.ts:2964-2996, :2788) per field via resolve on \$state, so each derived tracks every field. Views read 5 fields. A selective query spreads only matches. Watch MobileCharacters.svelte:53 re-spread.
- **`UI1-E1-2`** · Low (filed as Med) · confirmed, narrower (Opus verifier) · `src/lib/Others/characterCatalog.ts:71` · client
  - Catalog sort lowercases and collates both names on every comparison, also in default mode where the result is discarded
  - Trigger: Large library; open the character catalog (default sort mode) and type in its search box: each keystroke re-sorts with 2 toLocaleLowerCase + localeCompare per comparison, O(n log n), run twice (E1-3).
  - Evidence: characterCatalog.ts:70-74 computes the name compare before the default return. But the filter runs before the sort (:53-66), so search keystrokes sort only matching rows. What remains is a per-comparison overhead inside a sort the view needs: catalog open and toggles, a few times a session.
- **`UI1-E1-4`** · Low · confirmed (Opus verifier) · `src/lib/SideBars/DevTool.svelte:216` · client/server
  - DevTool Tokens count recounts the whole chat and posts /api/tokens/count on every streamed frame
  - Trigger: Enable Dev Tools, open DevTool tab, expand Tokens, stream a reply: getChatToken tracks every message.data; each frame write (chatStore:2599) reruns it and POSTs the growing reply text (quadratic bytes).
  - Evidence: The DevTool.svelte:216 await tracks every d.data (tokenizer.ts:411-416). showStreamText writes message.data once per frame to the \$state holding (chatStore :2505, :716), so each frame reruns the block and POSTs /api/tokens/count with the reply so far. Gated by dev tools plus the open Tokens accordion: a rare path.
- **`UI1-E1-5`** · Low · confirmed (Opus verifier) · `src/lib/SideBars/SideChatList.svelte:446` · client/server
  - Folding, adding or deleting a chat folder remounts the chat background and resends its /api/transform
  - Trigger: Character with backgroundHTML, chat closed so SideChatList shows; click a folder header: ReloadGUIPointer bump remounts BackgroundDom {#key}, resets transform effects, POSTs the background to /api/transform.
  - Evidence: SideChatList :446/:547/:969 bump ReloadGUIPointer. SideChatList never reads it; BackgroundDom.svelte:22 {#key} remounts and posts a background /api/transform (parser.svelte.ts:1250-1260) with no knownKey. Side claim overstated: confirmed text stays cached (transformResults.ts:44). One request per click, constant size.
- **`UI1-E2-3`** · Low · confirmed (Opus verifier) · `src/lib/SideBars/SideChatList.svelte:224` · client/server
  - Copy settings loads the whole transcript plus memos and OOC log, then deep-copies all of it, to copy metadata fields only
  - Trigger: Row menu > settings-only copy of a long (windowed or unloaded) chat: chatCopySource calls ensureFullChatLoaded (full chat read + memos/oocLog) and \$state.snapshot of every row; chatSettingsCopy keeps only meta fields.
  - Evidence: Case 1 calls ensureFullChatLoaded (chatStore:9636-9658: loadChat for a windowed chat, plus memos/oocLog), then \$state.snapshot. chatSettingsCopy uses only meta fields. A window omits only memos/oocLog (:146), and createChat JSON-clones. Rare action, and only long or unloaded chats pay: Low.
- **`UI1-E3-3`** · Low · confirmed, narrower (Opus verifier) · `src/lib/ChatScreens/ResizeBox.svelte:47` · client
  - The emotion view box keeps a non-passive touchmove listener on window for as long as it shows, so every touch scroll waits for the main thread
  - Trigger: On a touch device, classic theme, open a chat whose character shows an emotion image (viewScreen not none): getEventListeners(window).touchmove lists a passive:false listener, so every touch scroll waits on the main thread, worst while a reply streams.
  - Evidence: ResizeBox.svelte:47 is the only permanent non-passive touch listener (Chats.svelte:252 keeps its own transient). Only gesture start waits, since touchmoves during a scroll are uncancelable. Safe fix needs touch-action:none on the handle, not just moving the listener.

## UI2 (ui-theming)

3 kept: 3 Low.

- **`UI2-E1-1`** · Low · confirmed (Opus verifier) · `src/lib/UI/recentChatsProjection.ts:249` · client
  - The catalog's Recent tab rebuilds the whole recent-chat projection on each search keystroke, then filters it a second time with the same query
  - Trigger: Open the character catalog, pick the Recent tab, type in the search box: each keystroke reruns collectRecentChats over every chat of every character (ago text, sort) via GridCatalog.svelte:96, then RecentChatsList.svelte:126 re-filters the same items.
  - Evidence: Double filter is real: GridCatalog.svelte:94-103 reruns the whole projection per keystroke on the Recent tab, and RecentChatsList.svelte:34-39 filters again with the same query. Where is wrong: the filter is at recentChatsProjection.ts:50 (file has 61 lines). Rare path, so Low.
- **`UI2-E2-1`** · Low · confirmed (Opus verifier) · `src/lib/SideBars/Sidebar.svelte:49` · client
  - The Sidebar imports CharConfig statically, so the whole character editor (CharConfig, lorebook editor, regex list, merge dialog, MultiLangInput, trigger editor) ships in the boot startApp chunk though it renders only on the Character tab; DevTool beside it is already lazy
  - Trigger: Load the app and stay on home or a chat: main.ts:24 -> boot.ts:15 -> startApp.ts:2 -> App.svelte:53 -> Sidebar.svelte:49 pulls \~238 KB of non-trigger editor source (wc -c) into startApp; the 12-02 dist map lists CharConfig and LoreBook files there. Sibling of SCRIPTS2-E1-3.
  - Evidence: Sidebar.svelte:49 imports CharConfig statically; it renders only at :1236-1237, and DevTool at :4 is lazy. Boot chain main:24>boot:15>startApp:2>App:53. Every other importer is behind lazyComponent, no manualChunks, the build map lists the subtree. Constant bytes once per load. Overlaps SCRIPTS2-E1-3: merge them.
- **`UI2-E3-1`** · Low · confirmed (Opus verifier) · `src/lib/SideBars/Sidebar.svelte:1239` · client/server
  - The closed sidebar keeps the open-chat pane mounted, so each chat opened with the sidebar closed (the phone default) mounts a hidden author-note editor that CBS-expands the note and sends POST /api/tokens/count for a count no one sees
  - Trigger: Viewport \<=1024px (sideBarStore false). Open a chat that has a non-empty author note from a home recent/pinned card without opening the sidebar: \~2s later the tab POSTs /api/tokens/count with the note. With caching off it repeats on each Settings or catalog return.
  - Evidence: App.svelte:298-311 keeps Sidebar mounted when sideBarStore is false (stores.svelte.ts:52 phone default); Sidebar:1239 -> OpenChatPanel:60-63 -> ChatNoteEditor:28 -> tokenizer.ts:209-218 sends POST once per distinct non-empty note (cache on by default). Not recorded. Quote off by one line.

## Not kept

Filed by a finder and then refuted, found already recorded, or left undecided.

- **`MEDIA-E1-3`** · Med · refuted (Opus verifier) · verifier's rating note: none (not recommended) · `server/src/prompt/embeddings.ts:1426` · server
  - HypaProcessorV2.similaritySearchScoredBatch recomputes both vector magnitudes for every query/vector pair on the event loop, 3x the arithmetic, per HypaV3-experimental send
  - Trigger: HypaV3 with useExperimentalImpl and many summaries: each send (assemble:2137 -> hypav3:2194) scores Q query paragraphs x N summary chunks x D dims, recomputing magA and magB per pair (embeddings:1423-1427); \~2/3 redundant, grows with chat length.
  - Evidence: The 3x op count is right but the time saving is not: magA and magB are independent accumulators reusing the dot product's two loads, so the scalar loop is bound by add latency or memory and the extra work costs little time. Opt-in path (useExperimentalImpl defaults to false, hypaV3Presets.ts:52).
- **`MEDIA-EG-2`** · Med · refuted (Opus verifier) · verifier's rating note: none (not recommended) · `server/src/prompt/embeddings.ts:1069` · server
  - cosineSimilarity recomputes both vector norms per call; Structured Memory calls it for every (record text, query) pair on every send, so about 60% of the scoring arithmetic on the event loop is repeated (sibling of MEDIA-E1-3)
  - Trigger: Structured Memory chat with warm vectors. Each send, bestSimilarities (retrieve.ts:329) scores every cached event text, fact (twice) and page text against up to 4 queries. Each cosine re-sums both norms: about 12ND multiply-adds where about 5ND would do.
  - Evidence: embeddings.ts:1063-1073: a\[i\]/b\[i\] loaded once; magA/magB are independent chains beside dot, so wall time is bound by the dot chain the cheaper form keeps. '60%' counts ops, not time; same Q\*N\*D scaling. Same argument refuted MEDIA-E1-3 (MEDIA-E-r1-v1.md:50-61).
- **`MEM2-E2-2`** · Low · already recorded (Opus verifier) · verifier's rating note: Low (as MEM2-D1-4, P3) · `src/ts/process/webllm.ts:13` · client
  - Two local (WebLLM) summaries started while the engine loads each call CreateMLCEngine; the first engine is overwritten and its GPU weights are never released (sibling of MEM2-E1-3)
  - Trigger: HypaV3 preset with a Qwen3 local summarizer, fresh page; in the modal click reroll on two summaries (or reroll plus bulk Re-summarize) within the load time; both pass :13 while engine is null, :22 runs twice, first engine unreachable.
  - Evidence: Same line and behavior as this run's MEM2-D1-4 (findings/MEM2-D-r1.md:205, verdicts/MEM2-D-r1-v1.md:10, confirmed-narrower P3). That verifier also narrowed 'never released' to release at GC. Nothing new beyond an estimated second download.
- **`PERSIST1-E2-1`** · Med · already recorded (Opus verifier) · `shared/presets.ts:556` · client/server/shared
  - A save of one prompt-preset field makes the server parse, clone (every field of every preset) and re-serialize the whole presets record; the cloning normalizer keeps the kind off the store's patched-parts fast path
  - Trigger: Library with many large prompt presets; type in a preset field (PromptPresetSettings.svelte:540). Each 500 ms save sends a one-field item patch, but writePatch takes the whole-record path and normalizePresets plainClones every field of every preset; cost grows with all presets' size.
  - Evidence: Code and chain hold (presets.ts:556 plainClone; kinds.ts:164-171 no shallowNormalize; resourceStore.ts:1854,1862-1866), but this run already filed the same slow path and fix as SRVRES2A-E2-1 (findings/SRVRES2A-E-r2.md:16), confirmed Med in verdicts/SRVRES2A-E-r2-v2.md.
- **`SM3-E2-1`** · High · already recorded (Opus verifier) · `server/src/prompt/memory/structured/window.ts:228` · server
  - Every writer task reads and JSON-parses every non-retracted event body (after an all-kinds listing) only to find the few events marked for a re-record
  - Trigger: Long Structured Memory chat (\~1,000 recorded turns, no marks), default everyTurn cadence. Send after a reply: the detached task's structuredWork (memoryTasks.ts:1256) calls readRerecordEvents, which reads \~1,000 event bodies one by one and discards them all, on every send.
  - Evidence: Code and per-send path hold (memoryTasks.ts:1256, everyTurn). But docs/reports/measurements/server/structured-memory-2026-11-03.md:79-82 measured readRerecordEvents (21-25 ms per hand-off at 1,000 turns, same body at 01de92df1) as a full event parse. writer.md:463 Gotcha names only the readRecordedMessages twin.
- **`SM4-EG-1`** · Low · refuted (Opus verifier) · verifier's rating note: none as E (cap = SM4-DG-1; residual Low, not recommended) · `shared/structuredMemory.ts:3103` · client/server/shared
  - The preset's screening lists have no count or length cap. Each send screens every confirmed reply against every entry about 3 times (assemble.ts:741, :754, memoryTasks.ts:1257) and lowercases each entry again per reply (:2548), so the cost grows with list size x replies
  - Trigger: Import a memory preset JSON whose structured.screening.refusal holds about 10,000 strings, or paste a long list into Settings. Bind it to a structured-memory chat with about 1,000 replies and send: each send runs \~3 passes of R x N toLowerCase+includes on the server event loop. Body cap is 100 MiB.
  - Evidence: Code and passes as quoted, but N x R growth is the feature's required includes (:2547-2552), not waste; its only fix, a cap at :3103, is lens D's SM4-DG-1 (P2, same line). Residual: per-reply needle lowercase and \~3 passes, constant factor, noted in SM4-E-r2/SM3-E-r2.
- **`SM5-E3-1`** · Low · refuted (Opus verifier) · `src/lib/Others/StructuredMemory/StructuredMemoryPanel.svelte:360` · client/server
  - A job followed while a press holds a local send (Preview, thread review, compaction preview, a chat send in flight) ends with two refresh rounds: jobRunning falls at the follow's end while the local send keeps readOnly up, then readOnly falls at release
  - Trigger: Threads harness: mock runServerJob to add then remove a followedJobs entry before resolving (serverCommands.ts:543-551 order), press Review; contents route /api/memory/structured/c/k is read twice after the press instead of once (Pages compaction: coverage and record x2).
  - Evidence: Both falls run in one microtask checkpoint. R2's reruns abort every R1 read (contents joins the shared in-flight read) while authFetch still waits on IndexedDB and WebCrypto tasks (serverAuth.ts:207-214), so no R1 request reaches the server. Only a rare feed-lag race remains.
- **`SRVBACKUP-E3-1`** · Low · refuted (Opus verifier) · verifier's rating note: none (not waste) · `server/src/routes/backups.ts:618` · server
  - A version-2 archive import copies and fsyncs every asset it adds or repairs inside the maintenance window, where the upstream import extracts its assets before the lock
  - Trigger: Load a version-2 archive with many assets onto a server lacking them (POST /api/backups/import). Inside withMaintenance each add/repair asset is copied out of archive.bin and fsync'd (backups.ts:618, :695) while every resource write answers 503; the upstream import extracts before the lock.
  - Evidence: Step 5: the copy (backups.ts:618) and fsync (:695) are needed. Moving them saves no work and the request is no shorter. A shorter gate only lets writes through that replaceAll (:728) then overwrites (snapshots.ts:562). A failed epoch check (:591) would waste the copies. Not recommended.
- **`UI1-E3-2`** · Low · already recorded (Opus verifier) · `src/lib/Others/MemoPanel.svelte:74` · client/server
  - While the memo panel (or bookmark list) is open, every acknowledged write of the chat re-reads every off-window source row in full, for an 80-character preview
  - Trigger: Open a long chat whose memos cite older off-window messages, open the memo panel, pin or unpin a memo: after the save is acknowledged a second /api/resources/read re-fetches every off-window source row in full. Bookmark Rename/Remove does the same.
  - Evidence: Same cause (chatStore.svelte.ts:1666 revision-keyed sourceRows, :9717 re-request) and same own-memo-save trigger as this run's CHATSTORE2-E3-1 (findings/CHATSTORE2-E-r3.md), confirmed Low in verdicts/CHATSTORE2-E-r3-v4.md; UI1-E3-2 is a subset of its triggers.
