# Performance and cleanup review

This follow-up to the [whole-source audit](static-audit-2026-12-10.md#med-low-and-deletion-review-2026-12-12) covers 507 IDs outstanding at `570af62fd` on 2026-12-12. The [source reports](static-audit-2026-12-10/) retain the evidence and original ratings.

| Category            | Changed | Previously addressed | Partly improved | Retained | Total |
| ------------------- | ------: | -------------------: | --------------: | -------: | ----: |
| Med                 |     113 |                    3 |               2 |        0 |   118 |
| Low                 |     234 |                    9 |               7 |        2 |   252 |
| Deletion candidates |     136 |                    0 |               0 |        1 |   137 |
| Total               |     483 |                   12 |               9 |        3 |   507 |

Each record appears once. Several can share a change. A deletion candidate can cover multiple symbols. The review removes only unused parts and retains active consumers. Performance counts compare local fixtures and can overlap across entries. External model calls used local substitutes.

## Upgrade notes

- Opening a version 3 resource store migrates it to version 4. Chat metadata moves to its own table. Version 3 snapshots can still be restored. Keep a pre-upgrade backup for rollback because the older server cannot open a migrated store.
- Update the server before refreshing tabs. Current tabs can request remembered tool calls from the server. Older tabs can still supply the records.
- Graph memory limits results to 20 entries per term and reports truncation. The fallback for partial edits uses bigrams for selections through 2,000 UTF-16 units. Longer selections can still match exactly or by anchors.
- Partial OOC answers are checkpointed every 250 ms and flushed on normal exit, stop and completion. An abrupt exit can lose the newest interval. A stale tab keeps drafts until it can confirm removal.
- Local vector storage keeps up to 4,096 records across models after successful trimming. Server model switches discard the previous pipeline. Existing inline image settings remain readable. Compatible exports rebuild inline image references within the upload limit.

## Remaining tradeoffs

The entries marked **Partly improved** reduce work while preserving behavior such as intermediate Lua revisions, bounded caches or all-or-nothing deletion. **Retained** marks a reviewed contract kept intact. See the [manual checks](../../../backlog/manual-checks.md) for separate device and provider testing.

## Med performance

### Med ASSETS

- `ASSETS-E1-1` Evict from the in-memory LRU under the key lock and skip active flights. (`6767a081a`)

### Med CBS1

- `CBS1-E1-2` Read distinct character revisions by id for the owner, stored speakers and target sources. (`69e5085cb`, `b30138238`)

- `CBS1-E2-1` Cache immutable character records by epoch and revision with fresh display projections and unchanged snapshot charges. (`69e5085cb`)

- `CBS1-E3-1` Share the bounded card cache with pinned versions and use the loaded revision for owner identity. (`69e5085cb`)

### Med CBS2

- `CBS2-E1-1` Promote a confirmed hit again in memory without repeating the disk touch from lookup. Keep disk promotion for a version-only confirmation. (`c937eb1cd`)

- `CBS2-E1-2` Added a no-marker return to the existing linear thought and tool formatter. (`413161239`, `0673923b2`)

- `CBS2-E2-1` Read missing coordinates once on demand across nested CBS calls and pass supplied card fields without collecting held chats. (`95cd57c72`)

- `CBS2-E3-1` Verified existing plain-text batching through both client entry points and removed their redundant held-chat lookup. Kept scoped preset and persona checks for deleted targets. (`5771eb434`, `95cd57c72`)

- `CBS2-EG-2` Defer the initial style history load while this tab is streaming or has unacknowledged work. Refresh mounted rows when idle. (`0673923b2`)

### Med CHARS1

- `CHARS1-E1-1` Track each editor field's token input independently while retaining model and CBS dependencies. (`bdc3f6ba3`)

### Med CHATSTORE2

- `CHATSTORE2-E1-1` Fold compatible lore keystrokes while preserving the first stored-id checks, first journal before value and final whole-field intent. (`ff9097abf`, `ae3ce0655`)

### Med DIAG1

- `DIAG1-E1-3` Cache the row cap until the providers record or epoch changes and retry failed reads. (`5fa01c31a`, `b66f327c7`)

- `DIAG1-E1-4` Evict the oldest excess jobs using the committed row count. (`5fa01c31a`)

### Med DRAFT

- `DRAFT-E1-1` Read detached member IDs including trash only for current chat and order targets, then recheck after chat reads. (`07d39fee2`)

### Med GEN1

- `GEN1-E1-2` Reuse the checked metadata when loading admitted messages at the same chat revision. (`b823681ae`)

- `GEN1-E1-4` Carry the pinned card into the scope with epoch, revision, pin and owner checks. (`b823681ae`)

- `GEN1-E2-2` Reuse a targeted write's stored metadata delta only for sockets at its base revision. Preserve full and stale projections. (`cbe4d56f7`)

- `GEN1-EG-1` Reuse the revision-checked binding lists in the synchronous load of each memory task scope. (`1267bd79d`, `9103dbc33`)

- `GEN1-EG-3` Reuse the display binding records when loading the hand-off scope. (`1267bd79d`, `882c7ebd6`)

### Med GEN2

- `GEN2-E1-4` Hash HypaV3 source snapshots only for validation or actual handoff and isolate the retained prompt entries from the original task history. (`7780c20ab`)

- `GEN2-E1-5` Check eligible character and module request effects each attempt before serializing the prompt. Retain cancellation and failure checks. (`f3af4a37c`)

- `GEN2-E2-2` Build fallback signature buckets only when a retained entry lacks an identity or memo match. (`aa30e152b`)

- `GEN2-E3-1` Skip unchanged HypaV3 selection, HypaV2 and SupaMemory metadata after merging against current storage. (`aa30e152b`)

- `GEN2-E3-2` Read durable message IDs directly for HypaV2 and SupaMemory and snapshot only the HypaV2 merge baseline. (`aa30e152b`)

### Med GEN3

- `GEN3-E1-3` Skip unchanged reply text unless the checkpoint claims a newer chunk. Preserve metadata flushes and the final generation write. (`c71c4e9f0`)

- `GEN3-E1-4` Skip card and message list copies when no character or module effect can run for display. (`63906f401`)

- `GEN3-E2-1` Compare character fields and lore with current storage and author notes with live chat metadata. Keep pending flushes and retry checks. (`60b650a84`)

- `GEN3-E3-1` Compare injected text with the current message by stable ID at the chat write boundary. (`ecee00426`)

- `GEN3-E3-2` Store completed context and timings in the final reply and its selected candidate. Keep the accepted model checkpoint on a quiet retry. (`c71c4e9f0`)

- `GEN3-EG-1` Share unique best asset indexes in a 1 MiB per-service LRU keyed by vector generation, embedding space, ordered names and query. Recompute ties. (`5dab2fe29`)

### Med GLOBALAPI

- `GLOBALAPI-E1-1` Use the proxy's fixed response marker for every binary fetch log and return the bytes unchanged. (`959c8818a`)

- `GLOBALAPI-E1-2` Load the source-map translator on the first details expansion and ignore stale imports and results. (`959c8818a`)

### Med LLM1

- `LLM1-E1-2` Skip implausible JSON endings and reuse the last extraction per choice and tool round. (`1a2824dc2`, `4cef7020d`)

- `LLM1-E2-1` Render streamed reasoning separately from assistant text sent on tool follow-ups. Preserve literal tags and exclude stream metadata from alternative replies. (`1a2824dc2`, `4cef7020d`, `a368c8f16`)

### Med LLM3

- `LLM3-E1-1` Skip chat MCP discovery for suggestions, ordinary translations, HypaV3, image prompts and playground requests. Keep configured web search, HTML export and nested tools. (`ac0d5affe`)

### Med LOREOOC

- `LOREOOC-E1-1` Index live owner entries, folder members and draft overrides once per list while preserving first matches and bulk pin order. (`6f678c24c`)

- `LOREOOC-E1-2` Save the first streamed answer snapshot immediately and checkpoint changes every 250 ms with a final flush on interruption or completion. (`3e271cbd1`)

### Med MCP

- `MCP-E1-1` Return up to 20 ranked graph entries per term across depths on both hosts, flag truncation and retain exact name matches. Embeddings still rank all names. (`04bfaa910`)

### Med MEDIA

- `MEDIA-E1-1` Slice the tab embedding batch into independent Float32 buffers before individual records reach IndexedDB. (`85acb175e`)

- `MEDIA-E1-2` Admit distinct document texts once in server order and batch cache operations in groups of 32. (`3da5a8c05`)

- `MEDIA-E1-4` Decode SQLite blobs directly and cache copies of the original API numbers. Preserve plain arrays, float64 precision and isolated results. (`452e28836`)

- `MEDIA-E1-5` Share concurrent GPT-SoVITS clip reads and reuse one bulk-encoded reference up to 4 MiB after verifying its asset hash. Preserve cancellation and cache invalidation. (`d65435c7d`)

- `MEDIA-E3-1` Reuse one worker pipeline for the same task and model. Dispose before switching or after inference failure, and report the resident model and reuse. (`a49e6c3f5`)

### Med MEM1

- `MEM1-E1-3` **Previously addressed.** Fixed by reading and indexing one source snapshot per settlement while rechecking all earlier windows. (`97ee57998`)

- `MEM1-E1-4` Batch standard HypaV3, HypaV2 and Hanurai query misses and score each vector in the original order with its original weight. (`6251a49ae`)

- `MEM1-E1-5` Skip Hanurai indexing when the reservation fits, keeping the empty memory card and all messages. (`6251a49ae`)

- `MEM1-E1-6` Pass the task's private chat to read-only HypaV3 preparation, which still snapshots the summaries. (`9103dbc33`)

- `MEM1-E3-1` Job selections skip ranking when all or none of the eligible summaries fit the similar allocation. Keep separator validation and rank mixed cases for the Similar and Random chips. (`cdaaa7ec4`)

### Med MEM2

- `MEM2-E1-1` Use the chat store index for orphan checks, connected messages and the next summary target. (`631593007`)

- `MEM2-E1-2` Share identical legacy HypaMemory chunk prefixes across saved cursors. Restore independent arrays on branches, in the editor and for compatible exports. (`65f3d3f28`)

- `MEM2-E2-1` Transfer render keys only for matching same-chat rows without previews. Keep fresh summary objects for confirmation and bulk action checks. (`631593007`)

### Med NETJOBS

- `NETJOBS-E1-2` Clear cached answers on terminal release and keep bounded IDs for late duplicate suppression. Preserve replay on detach. (`3b1658a7f`)

- `NETJOBS-E1-3` Relay terminal chat revisions on successful sends. Skip recovery only when the current feed covers the same idle chat through its tail. (`625b039a3`)

- `NETJOBS-EG-1` Answer display-only imggen callbacks with false on a host. Keep callback barriers and persisted inlays. (`3b1658a7f`)

### Med PERSIST2

- `PERSIST2-E1-1` Reuse the checked key and exported public key in this tab, sign each request afresh and close key store connections. (`07ce44b3f`)

### Med PIPE1

- `PIPE1-E1-2` Snapshot activation fields for owner, local and module lore without cloning nested metadata. Child expansion stays detached across worker waits. (`50a212e56`, `6b14a918d`)

- `PIPE1-E1-3` Derive pin keys separately from selection and read only active chat membership and pins, including unloaded summaries. (`3bdf6d0c1`)

- `PIPE1-E2-1` Check metadata age only for claim renewal. Reuse cached inlays for ordinary reads until invalidation. (`6b14a918d`)

### Med PIPE2

- `PIPE2-E1-2` Send preflight leaves usage counts for normal saving and still waits for other writes. (`280393fd6`)

- `PIPE2-EG-1` Store each local embedding in its own buffer and trim the shared cache on overflow. (`85acb175e`, `3da5a8c05`)

### Med PLUGINA

- `PLUGINA-E1-1` Use the bounded detached chat cache for getChar and getCharacter outside hooks. Keep hook loading and reject stale message reorders. (`107032a9c`, `0fe617a39`)

- `PLUGINA-E1-2` Add read tokens to private held copies and shallow copies of shared detached bodies in getDatabase. (`107032a9c`)

- `PLUGINA-E2-1` Skip loading and reconciling omitted chats and verified unchanged lists for all three character setters. Compare retained reads even after eviction. Compare equivalent bodies independently of property insertion order. (`107032a9c`, `0fe617a39`)

### Med PLUGINB

- `PLUGINB-E1-1` Reuse the private held bodies in hook database reads when recording chat tokens. (`107032a9c`)

- `PLUGINB-E2-1` Share the detached character read path with getCharacterFromIndex while preserving index targeting and hook loading. (`107032a9c`, `0fe617a39`)

### Med SCREEN

- `SCREEN-E2-1` Batch whole scroll steps up to 80 rows or one larger step within the server limit. The default read can fetch 60 extra rows ahead. (`5fbbdb5a0`, `75fcb7964`)

### Med SCRIPTS1

- `SCRIPTS1-E1-2` Return stable edit JSON from the default dispatcher when no listener matches while preserving script startup, overrides, detached results and codec normalization. (`391b16f9f`)

- `SCRIPTS1-E2-1` **Partly improved.** Reduced per-setter work by updating the stored Lua read baseline directly. Cross-call batching would hide tested intermediate revisions and patches. (`685e3ed41`)

- `SCRIPTS1-E3-1` **Previously addressed.** Fixed by caching regex results per unchanged scan row during one lore activation. (`3996d27c1`)

- `SCRIPTS1-E3-2` Send the measured edit JSON and form metadata directly to the worker while retaining the pre-dispatch size check. (`391b16f9f`)

- `SCRIPTS1-EG-1` Shared with PIPE1-E1-2. Snapshot the lore fields used during activation so child expansion stays isolated across worker waits. (`50a212e56`)

### Med SCRIPTS2

- `SCRIPTS2-E1-1` Skip chat reloads for script names and send-only edits while preserving display save order and immediate translation updates. (`453ad5e8b`)

### Med SHELL

- `SHELL-EG-1` Removed the unused Tilt Prism and Yellowtail stylesheet and its two Playwright stubs. (`64ad8eb5c`)

### Med SM1

- `SM1-E1-1` Track pending patch candidates transactionally for the last chat over the exact receipt cap, reuse small metadata walks and prepare rollup statements once. (`da5174157`, `5837c1e4c`)

- `SM1-E1-2` Aggregate health in one SQLite pass per kind and collect flagged page IDs during the contents scan. Preserve separate page availability when total health exceeds the byte cap. (`f9022005d`)

### Med SM2

- `SM2-E1-2` Share the ordered evidence listing and lazy page reads within each synchronous retraction while isolating live and staged records. (`48ec07685`)

- `SM2-E1-3` Reuse lazily normalized messages across page, entry and relationship mentions within one retrieval or writer cast. (`419e261c5`)

- `SM2-E1-5` Mark the last state in its section or entry and keep the longer excerpt. Preserve a separate state only when its source falls outside the displayed rows. (`d75aa991f`)

- `SM2-E1-6` Expand each held candidate's direct seed ties once when checking live pages of its type. (`419e261c5`)

- `SM2-E3-2` Track changed prose per attempt for compaction and omit body hashes from new receipts. Keep history IDs and legacy optional fields. (`721bf44b9`)

- `SM2-EG-1` Share page visibility filters with retrieval and skip warming required, hidden and suppressed rows while retaining visible link titles. (`f6823e282`)

### Med SM3

- `SM3-E1-2` Resolve cited message IDs in batches and count intervening rows on the position index for page and relationship hits. (`fa021b3b4`)

- `SM3-E1-3` Project only the collections needed by the bound writer and tokenizer. Title readers can share a pending panel read or omit the writer check. (`a4309b6ee`)

- `SM3-E2-2` Read backward for the eight newest eligible nonblank texts and honor greeting suppression after a history reset. (`a4309b6ee`, `2a31af37e`, `6979e973d`)

- `SM3-E2-3` Check unsealed summaries against live record existence and decline state at writer, rebuild and flush commits. Preserve the adoption hold when only trash or runs remain. (`9af50ae9b`)

### Med SM4

- `SM4-E2-1` Skip fact text in live and staged SQLite listings while preserving visibility and belief and suppression flags. (`47a780ea7`)

### Med SM5

- `SM5-E1-1` Read stored events for page citations and compare only the current greeting. (`8ff1d6f3c`)

- `SM5-E1-2` Wait for Manage before fetching citation coverage and cancel superseded reads. (`8ff1d6f3c`)

- `SM5-E2-1` Depend on the selected tab value so changing label counts keep the outstanding panel request. (`886768cd6`)

### Med SM6

- `SM6-E1-1` Rank page matches within each stored-byte budget and merge only the newest 200 per kind at one revision. (`fb89345cd`)

- `SM6-E2-1` Request events alone for Timeline windows and skip run continuations while preserving the Coverage read contract. (`fb89345cd`)

### Med SRVRES1

- `SRVRES1-E1-1` Fetch metadata only when staging a checkpoint or composing a restore. Check policies, floors and lists using the chat sequence and revision. (`1124c2d72`, `5837c1e4c`)

- `SRVRES1-E1-2` Use the merged tool call path for validation, writes and feed diffs on an existing map. SQLite still updates the enclosing JSON. (`8adfebbfd`)

- `SRVRES1-E1-3` Read targeted fields together and use the normalized result as the next metadata operation's input. (`8adfebbfd`)

- `SRVRES1-E1-4` Memoize original metadata for structural edits and defer fetching it until candidate checks pass. (`8adfebbfd`)

- `SRVRES1-E3-1` Move metadata into chatMetadata on version 4 open. Keep version 3 snapshot reads, transactional upgrades and failure recovery. (`052da179c`, `5837c1e4c`)

### Med SRVRES2A

- `SRVRES2A-E1-1` Prefilter literal and Unicode-escaped trash fields before SQLite JSON checks, retaining numeric validation and the purge revision fence. (`e8ec27afa`)

- `SRVRES2A-E2-1` Reuse unchanged normalized presets and cached item texts for feed comparisons. Empty or duplicate lists still use full repair. (`e8ec27afa`)

### Med SYNCA

- `SYNCA-E1-1` Reuse the latest field spans per preset identity and write stamp, detach plain inputs and bypass reuse for shared or non-JSON state. (`b31a61db1`)

- `SYNCA-E1-2` Pass captured whole-record and ordered item text from the boot cache to the save baseline. (`2ec965eb5`, `5d68bdf94`)

### Med SYNCC

- `SYNCC-E1-1` Index characters after applying the records of each multi-entry delivery and validate chat position hints. (`c650a0e2f`)

- `SYNCC-E1-2` Use clean list spans to detach changed modules and presets while retaining untouched proxies and stamps. Reorders and tainted lists still install full copies. (`be739bb7f`)

### Med TOKCRED

- `TOKCRED-E1-1` **Partly improved.** Use bounded eviction hints to reduce repeated scan misses within 1,500 Google counts. Keep Google results process-local as required by the cache contract. (`f023cf114`)

- `TOKCRED-E1-2` Hash serialized text and scope keys longer than 512 UTF-16 units with SHA-256 in the tab count cache. Keep short keys inline and batching synchronous. (`288a0c7d5`)

### Med TRANSCRIPT

- `TRANSCRIPT-E1-1` Run the display pre-pass from one reactive effect, including GUI refreshes. (`31042ed46`)

- `TRANSCRIPT-E1-2` Track the absolute row position and history requirement independently and let CBS read totals on demand. (`31042ed46`, `95cd57c72`)

- `TRANSCRIPT-E1-3` Keep identified bodies at a stable absolute index through paging and read the current offset for later stages. (`5c355aa95`, `31042ed46`, `95cd57c72`)

- `TRANSCRIPT-E2-1` Retain the previous DOM while pending and mount each completed body once, including when an asset edit leaves identical markup. (`5c355aa95`)

- `TRANSCRIPT-E2-2` **Previously addressed.** Both disable actions patch the held message by ID after rechecking the target and lock. (`8d142efca`)

- `TRANSCRIPT-E2-3` Hydrate only if the suffix is missing. A cut removing every held tail row first pages in the preceding messages. (`31042ed46`, `416c60c21`)

- `TRANSCRIPT-EG-3` Keep the departing row's GUI and per-message reload counters stable until teardown. (`31042ed46`)

### Med TRANSL

- `TRANSL-E1-2` Share a read-only scope across starts at one chat revision and keep provider settings independent. (`882c7ebd6`)

- `TRANSL-E3-1` Send the matching typed original and attachment tags when the stored LLM translator would translate user messages. (`bba13b302`)

### Med UI1

- `UI1-E1-1` Omit paired reasoning blocks in both suggestion prompt formats without altering stored rows. (`e11980e79`)

- `UI1-E1-3` Share the sorted catalog rows between the header and simple list. Remove the duplicate search and trash filter. (`d8426f698`)

- `UI1-E2-1` Skip background transforms for unchanged CBS output while tracking scripts and further CBS. (`966ad2828`)

- `UI1-E2-2` Translate numbered short suggestions in one request and fall back to individual calls for ambiguous answers. (`e11980e79`)

- `UI1-E3-1` Project only catalog fields from matching records and render simple rows directly. (`d8426f698`)

## Low performance

### Low ASSETS

- `ASSETS-E1-2` Rebuild LRU accounting during the stale-entry sweep and stat only sources with cache directories. (`6767a081a`)

- `ASSETS-E1-3` Index tracked entries by key so invalidation only visits that key's variants. (`6767a081a`)

- `ASSETS-E1-4` Skip snapshot probes after establishing a live reference. (`56be28e66`)

- `ASSETS-E1-5` Batch forced completion uploads within the framed limits and preserve each hash-checked payload when loaders reuse buffers. (`b9093f698`)

- `ASSETS-E2-1` Commit cleared stamps together in each synchronous file or inlay batch before updating the report. (`56be28e66`)

- `ASSETS-E3-1` Resolve a lease path only for files that still need a lease check. (`56be28e66`)

- `ASSETS-E3-2` Skip the empty marker flush while retaining exclusive staging, rename and WebP flushing. (`6767a081a`)

### Low BACKUPHUB

- `BACKUPHUB-E1-5` Reuse the parsed chat metadata for memory selection and export projection. (`443754d6d`)

- `BACKUPHUB-E1-6` Attach freshly decoded chats to the first owner and copy them for duplicate owners. (`8922951ae`)

- `BACKUPHUB-E2-1` Validate SaveKV JSON and keep just namespace names during import while preserving full decode by default. (`8922951ae`)

- `BACKUPHUB-EG-1` Release version cards and inlays immediately after validation while retaining characters and singleton rows for projection. (`a0244fc92`)

- `BACKUPHUB-EG-2` Charge and extract only assets to add or repair. Recheck under maintenance and recover from the upload on file changes or retries. (`eb6c95661`, `291df4af7`)

- `BACKUPHUB-EG-3` Share stage paths and the format error separately so the import route can load without the converter and codec. (`8922951ae`)

### Low CBS1

- `CBS1-E1-3` Reuse retained chat metadata and bounded guard digests while chat, globals and client inputs agree. (`69e5085cb`)

- `CBS1-E1-4` Reuse measured JSON fragments within the response budget and compress the assembled answer. (`6e1e83597`)

- `CBS1-E1-5` Remove redundant owner and database lookups in eleven transcript callbacks. Read the template only when the chat lacks a note. (`5518230d0`)

- `CBS1-E2-2` Format English date names only when their tokens occur. Retain local time, replacement order and the invalid timestamp fallback. (`5518230d0`)

### Low CBS2

- `CBS2-E1-3` Reuse inline HTML and skip pre-sharing serialization without metadata. Keep pre-sharing inspection for metadata callers. (`0673923b2`)

- `CBS2-E1-4` Restore the 2,000 normalized UTF-16 unit bigram limit and reuse the selection profile. Longer selections now require exact or anchor matches. (`c584ab04d`)

- `CBS2-E1-5` Drop the rendered block snapshot and cancel only the editor or chooser state. (`e152e83cc`)

- `CBS2-E2-2` Memoize the UTF-8 source digest weakly by exact transform cache entry for messages and backgrounds. (`c937eb1cd`)

- `CBS2-E2-3` Use boundedDistance for both fuzzy passes with the existing clamped cutoff. (`c584ab04d`)

- `CBS2-E3-2` Read inlay metadata and media in bounded groups of four per render. Preserve marker order, ordered failures and cancellation checks. (`be2b4e5be`)

- `CBS2-EG-1` Read text nodes outside buttons on hover and traverse ruby annotations in place on click. (`e152e83cc`)

### Low CHARS1

- `CHARS1-E1-2` Count filtered active characters without building rows on Trash and Recent Chats. Share the simple view rows with its count. (`d8426f698`)

- `CHARS1-E1-3` Compare the grid row id directly with the reactive selection id for portraitless icons. (`252d30e7b`)

- `CHARS1-E2-1` Skip hidden description and greeting counts on private cards and cancel pending work when privacy changes. (`bdc3f6ba3`)

- `CHARS1-E3-2` Limit sticker file previews to supported images and MP4. Keep other stickers selectable by name. (`abe78d27d`)

- `CHARS1-E3-3` Gate module previews on supported image, MP4 and MP3 types. Fall back to the file key for missing or unknown extensions. (`abe78d27d`)

### Low CHARS2

- `CHARS2-E1-1` Count PNG asset keywords without decoding values and defer Blob asset decoding to the loader. (`7ba2b09a3`)

- `CHARS2-E2-1` Use the row summary for HTML receipt removal and the omission notice. Keep complete reads for JSON. (`b93a44b68`)

- `CHARS2-E2-2` Remove card JSON and embedded asset chunks from newly picked PNG portraits. Preserve unrelated text and metadata. (`7ba2b09a3`)

- `CHARS2-E3-1` Let the card exporter embed the fallback portrait directly for iconless CharX modules. (`a57f110de`)

### Low CHATSTORE1

- `CHATSTORE1-E1-1` Check the current lore fence only on a pending draft write, without tracking job updates. (`7faa43cb8`)

- `CHATSTORE1-E1-2` Keep immutable keyed items for unchanged live memos in a WeakMap. (`7faa43cb8`)

- `CHATSTORE1-E1-3` Compare messages before deep copying a chat result. Copy metadata and edited rows separately and retain unchanged nested data from the detached baseline. (`14c036bc2`)

### Low CHATSTORE2

- `CHATSTORE2-E1-2` Serialize held chats directly for baseline and plugin copies. (`9fc933b38`)

- `CHATSTORE2-E1-3` Compute replay comparison only on demand from the detached create payload captured at send. (`9fc933b38`)

- `CHATSTORE2-E1-4` Use the existing membership index for entries, collection updates, selected bindings and selection checks. (`b4c60943d`)

- `CHATSTORE2-E1-5` **Partly improved.** Retain all retirement ids for late job, feed and read events. Pack lowercase UUIDs exactly and skip conversion for consecutive checks of a live id. (`ae3ce0655`)

- `CHATSTORE2-E2-1` Reuse versioned journal JSON for the pending create, keep separate decoded copies and delete the cache entry at take. (`9fc933b38`)

- `CHATSTORE2-E3-1` Skip source requests on complete transcripts and remember up to 2048 confirmed missing ids across checked window patches. A replacement at a new revision revalidates them. (`e00a7c5bf`)

### Low DIAG1

- `DIAG1-E1-5` Precompute fixed route segments and wildcard flags while keeping matching order. (`207567555`)

- `DIAG1-E1-6` **Partly improved.** Preserve indexed lone filters required by serverPerfH1, omit null ids and use the implicit rowid for paging. (`8cb0f20bb`)

- `DIAG1-E2-1` Switch full captured rows to summaries and a single count update. Keep tab logs and failure attribution. (`7a8883f31`, `8cb0f20bb`)

- `DIAG1-EG-1` **Partly improved.** Encode large request details one exchange per event loop turn under backpressure. Keep a single synchronous SQLite snapshot for consistent reads. (`d381ca607`, `8cb0f20bb`)

- `DIAG1-EG-2` **Partly improved.** Clear prompts and exchanges before requests in the same atomic delete with foreign keys enabled. Overflow pages still require synchronous work. (`948577fae`)

### Low DIAG2

- `DIAG2-E1-1` Share the Pages fix that moves Highlight.js into LogField and leaves the Settings helpers lightweight. (`9b96773a1`)

- `DIAG2-E1-2` Charge the detail cache by the uncompressed JSON response size including escapes, without serializing the parsed record again. (`6c633fd73`)

- `DIAG2-EG-1` **Previously addressed.** Verified the existing fix pages large log fields while copying the complete stored text. (`e7b623464`)

### Low DRAFT

- `DRAFT-E1-2` Keep review entries stable when a countdown tick expires no drafts. (`c0daeaabc`)

- `DRAFT-E2-1` Stage paired removals and writes per mutation key and persist only the admitted result. (`960460469`)

- `DRAFT-E2-2` Restrict the draft cursor for composer values to displaced send keys while retaining row and expiry checks. (`960460469`)

### Low GEN1

- `GEN1-E3-2` Read binding IDs from the panel chat and validate once against the lists loaded by the job scope. (`a4309b6ee`)

### Low GEN2

- `GEN2-E2-3` Share per-message asset reads and reuse the bounded file-versioned image cache. Keep macro order and refresh module assets on membership changes. (`82bb1f9f6`, `68cb8c405`)

- `GEN2-E2-4` Copy mutable history fields for system-role cards while sharing their immutable text and media strings. (`82bb1f9f6`)

- `GEN2-EG-1` Reuse failed-run analysis across patch or compaction connection changes and HypaV3-only edits. Retain full settings checks for queued work and older runs. Keep both digests out of the Log. (`0f475aab9`)

- `GEN2-EG-2` Compare the computed variable string to the live stored value before copying or writing scriptstate. (`447d8b272`)

### Low GEN3

- `GEN3-E3-3` Accept an unchanged effective persona prompt without patching or emitting the personas record. (`60b650a84`)

- `GEN3-E3-4` Reuse the projected owner for trim decisions only at the current stored revision. Recheck it when recording an ignore answer. (`c71c4e9f0`)

### Low GLOBALAPI

- `GLOBALAPI-E1-3` Build the Iris prompt and request from one client and send the tool descriptors only in the tools field. (`d4d00ab32`)

- `GLOBALAPI-E1-4` Copy the edited HypaV2 list and row while leaving the full snapshot to setChatMeta. (`d4d00ab32`)

- `GLOBALAPI-E1-5` **Previously addressed.** The base already creates one language formatter per lookup and keeps Whisper vocabulary handling separate. (`8a72ce8e7`)

### Low HISTORY

- `HISTORY-E1-1` Reuse the data-only character query and decode the character once in JavaScript. (`fea0083d2`, `e3cfae91d`)

- `HISTORY-E2-2` Count pins via a partial covering index installed on open, checked on import and omitted from compatible exports. (`fea0083d2`)

- `HISTORY-E3-1` Confirm the status count and generation together before upload, retaining challenges for older servers and stale destinations. (`ef07b3533`)

- `HISTORY-E3-2` **Partly improved.** Keep selective deletion in SQLite and clear children first for full deletion. One synchronous transaction remains for atomic rollback. (`4d5062055`)

### Low HOST

- `HOST-E1-1` Run both static handlers after registered routes while keeping flagged client pages and static fallback. (`00b4069d9`)

- `HOST-E1-2` Reserve each full batch record and recheck space at 4 MiB boundaries, including within large chunks. (`8e37e9900`)

- `HOST-E1-3` Query only selected repairs and project numeric trash times for character order checks. (`3aa35b48c`)

- `HOST-E1-4` Reuse up to 64 registered public key imports per auth store and discard failed imports. (`00b4069d9`)

- `HOST-E2-1` Move snapshot scanning into the read worker and share only order and storage key helpers with the server. (`f7ef4c2d1`, `3aa35b48c`)

- `HOST-E3-1` Pass the Lua audio content digest to storage for verification during publication. (`8e37e9900`)

### Low LIVE

- `LIVE-E1-2` Debounce device name registrations for 250 ms per tab while keeping hello and availability changes immediate. (`7cc906c26`)

- `LIVE-E2-1` Preserve the held window and share checkpoint and feed readback when it covers both the restore and latest known revision. (`22dd2ed36`)

### Low LLM1

- `LLM1-E1-3` Combine Responses events per read and suppress unchanged snapshots while retaining tool updates and pre-error text. (`ccef3b1eb`)

- `LLM1-E1-4` Copy the Responses input list while sharing immutable payloads and preserving continuation sanitization. (`ccef3b1eb`)

- `LLM1-E1-5` **Previously addressed.** Fixed by shallow-copying image messages while rebuilding their content. (`dac32c4f6`)

- `LLM1-E3-1` Unescape messages while copying mutable fields for hooks and keep per-attempt provider isolation. (`cfe350b12`)

### Low LLM2

- `LLM2-E1-2` Reuse the binding records and chat summary during synchronous admission, then release unused records before streaming. (`6adf194dd`)

- `LLM2-E1-3` Project names in SQLite and share pinned name resolution with search while preserving ownership and membership checks. (`6adf194dd`)

- `LLM2-E1-4` Keep the last tokenizer’s completed punctuation set and remove the redundant punctuation pass. (`469898d5c`)

- `LLM2-E2-1` Resolve the main tokenizer scope once per prompt counter and reuse it with the same abort signal. (`469898d5c`)

- `LLM2-E2-2` Deduplicate case and trim variants in first-seen order. (`469898d5c`)

- `LLM2-E3-1` **Previously addressed.** Fixed by using local Gemma SentencePiece ids for Google-counted biases and strong bans. (`1bf395994`)

- `LLM2-EG-1` Copy per-attempt messages, lists and media descriptors while sharing immutable payload strings. (`ca83c8578`)

### Low LLM3

- `LLM3-E1-2` Capture the complete tab request in one JSON string before waiting for saves. Retain the outer clone for hooks. (`f4af05d6e`)

- `LLM3-E1-3` Resolve remembered markers on the server from the bound chat after flushing. Preserve OOC and earlier tabs' supplied records. (`f4af05d6e`)

- `LLM3-E1-4` Use the shared byte framer to decode complete SSE events while preserving ordered writes and callbacks. (`f4af05d6e`)

- `LLM3-E1-5` Reuse one pending or successful nonempty discovery per provider for up to one minute with binding and key version checks. (`82bc15e0b`)

- `LLM3-E1-6` Fetch the NanoGPT list selected by the endpoint toggle while retaining key refresh and manual mode. (`82bc15e0b`)

- `LLM3-E2-4` Stop automatic retries for HTTP 400, 409, 429 and 503 admission failures. Preserve transient gateway retries. (`f4af05d6e`)

### Low LOREOOC

- `LOREOOC-E1-3` Load OOC metadata for deletion and clearing and use the bounded tail for refresh. (`c1dcedcea`)

- `LOREOOC-E1-4` Read tool calls from fresh chat metadata after preview assembly. (`9edc8bbc2`)

- `LOREOOC-E1-5` Disable tab fetch-log generation for direct OOC requests and retain the independent history observer and route filter. (`9edc8bbc2`)

- `LOREOOC-E1-6` Derive the open folder count once per list using tracked membership. (`9df3f052e`)

- `LOREOOC-E1-7` Share off override IDs across root and nested child rows in the active lore list. (`9df3f052e`)

- `LOREOOC-E1-8` Reuse the first owner entry for each ID across child labels and untracked search. (`9df3f052e`)

- `LOREOOC-E1-9` Discard old epochs at boot and clear drafts for committed prunes and missing or answered exchanges after log hydration. Check the installed revision before discarding a partial from another tab. (`c1dcedcea`, `fb5b11dbf`)

- `LOREOOC-E2-1` Keep chat windows pinned through override release and linked entry deletion. Orphan delete and move already used the held window. (`9df3f052e`)

- `LOREOOC-E2-2` Register partial answer removal at boot independently of the lazy OOC panel. (`c1dcedcea`)

### Low MCP

- `MCP-E1-2` **Retained.** Retain immediate recovery on the next job as designed. A new regression test covers shared failure and later discovery without caching an outage. (`8106aa7df`)

- `MCP-E1-3` **Partly improved.** Share simultaneous failed connection attempts. Preserve immediate retry on a later request to recover without caching an outage. (`616f984c6`)

- `MCP-E1-4` Resolve the first matching id or name in stored order in SQLite and fetch that card by key. Earlier names can still require a SQL scan. (`932bf561f`, `2e3fd9669`)

- `MCP-E1-5` Pass page dimensions to both hosts and read only the requested stored rows on the server before formatting newest first. (`932bf561f`, `2a31af37e`)

- `MCP-E1-6` **Partly improved.** Reuse a pruned remote while a caller still holds it. Keep the existing contract that idle pruned clients retire immediately. (`616f984c6`)

- `MCP-E1-7` Cache completed empty tool catalogs until a reset or change notification. Keep the stale-list fence. (`616f984c6`)

- `MCP-E1-8` Release the PDF loading task in a finally block without masking conversion errors. (`616f984c6`)

- `MCP-E1-9` Compile the glob once and search large files in UTF-8 slices with overlap. Case-insensitive Greek sigma queries keep whole-file lowercase for context. (`616f984c6`)

- `MCP-E2-1` Share a connecting remote per identifier across discoveries and retain independent cancellation. The client already shares a reconnect handshake. (`616f984c6`)

- `MCP-E2-2` Use held rows or bounded metadata-free pages at one revision. Keep full reads for unpaged requests, unavailable pages and revision changes. (`932bf561f`, `616f984c6`)

- `MCP-E2-3` Read each current pin from the chat summary, retaining the synchronous check after consent and before writes. (`932bf561f`)

- `MCP-E3-1` Attempt one best-effort DELETE for an initialized streamable session at retirement. Both hosts close locally without waiting and give cleanup five seconds. (`8106aa7df`)

- `MCP-E3-2` Give the native destination writer the source File directly for copy and move. (`616f984c6`)

### Low MEDIA

- `MEDIA-E1-6` Reuse a single idle tab generator for up to five minutes when the model and device match. Release switched, failed and superseded generators safely. (`cad47a591`)

- `MEDIA-E1-7` Skip automatic model cache scans only after successful worker pipeline reuse and a current in-budget scan. (`5e000df6c`, `a49e6c3f5`)

- `MEDIA-E1-8` Reuse each sanitized CBS description across search filters and refresh it when Markdown settings change. (`3edae13fb`)

- `MEDIA-E2-1` Use the current inlay key for lazy 256-pixel thumbnails with a held original as the fallback outside direct mode. (`3edae13fb`)

- `MEDIA-E2-2` Trim the shared device vector cache above 4096 records and prefer the active file across models. (`3da5a8c05`)

- `MEDIA-E2-3` Initialize the tab's Transformers cache before creating a local Whisper pipeline. (`3edae13fb`)

- `MEDIA-E3-2` **Previously addressed.** Already fixed in the base history. Manual image translation encodes the selected source region at its own dimensions. (`3de003417`)

### Low MEM1

- `MEM1-E1-7` Transfer the job's detached memory input to the queue while preserving copies for callers retaining their input. (`9103dbc33`)

- `MEM1-E2-2` Find missing records from cache keys without loading vectors or refreshing recency, and release each completed warming batch. (`d3f265b92`)

### Low MEM2

- `MEM2-E1-3` Queue WebLLM unload on modal teardown behind prior local generation. (`85d358fdf`)

- `MEM2-E1-4` Limit the one-second timer to revision fences while showing the sync notice for every waiting fence. (`85d358fdf`)

- `MEM2-E3-1` Abort discarded modal resummaries and rerolls through the request layer and serialized WebLLM queue. Ignore late results. Prevent saving pending or failed preview text as a summary. (`4ed92f763`, `ae594ddca`, `bcf719997`)

### Low NETJOBS

- `NETJOBS-E1-4` Skip untargeted absent offers while opted out when matching feed progress confirms another creator. Keep checks for unsaved claims. (`625b039a3`)

### Low PERSIST1

- `PERSIST1-E1-1` Skip absent legacy databases after listing IndexedDB and overlap store opens before ordered imports. (`874ddb3ca`)

- `PERSIST1-E1-2` Separate validated chats and chatPage before handing a plugin update to character field writers. (`dfe4532e5`)

### Low PERSIST2

- `PERSIST2-E1-2` Use the tracked character index for explicit chat owners before accessing the matching wrapper. (`3bcba6af9`, `667e26796`)

- `PERSIST2-E1-3` Read only the four memory flags used by the shared legacy selector. (`3bcba6af9`)

- `PERSIST2-E1-4` Filter settings names before copying report values and retain endpoint and header redactions. (`b6b2258dc`)

- `PERSIST2-E2-1` Snapshot visible character data directly from live state while retaining captured membership and chat projection. (`b6b2258dc`)

- `PERSIST2-E3-2` Copy plugin collections directly from live record data and retain JSON copying for user-keyed plugin storage. (`b6b2258dc`)

### Low PIPE1

- `PIPE1-E1-4` Keep change markers only during overlapping reads and use the seeded listing for absence. Preserve owner intent on deletion. (`6b14a918d`)

- `PIPE1-E3-1` Skip empty editor folder markers before key matching while retaining entry positions. (`50a212e56`, `6b14a918d`)

### Low PIPE2

- `PIPE2-E3-1` **Previously addressed.** The PDF loading task is destroyed after extraction or failure. (`dc15d1785`)

### Low PLUGINA

- `PLUGINA-E1-3` Reuse current plugin versions for 60 seconds across settings row remounts under a 128-entry bound. (`9b6e0dd4a`)

- `PLUGINA-E1-4` Share the permission hash for one loaded script and retry on a failed digest. (`21b267acb`, `6d3b9cfd1`)

- `PLUGINA-E1-5` Measure retained snapshot UTF-8 size with the existing allocation-free counter and preserve the FIFO byte budget. (`d481c8668`)

- `PLUGINA-E2-2` Capture immutable identities before consent and parse the shared frozen snapshot only on first use. (`d481c8668`)

- `PLUGINA-E3-1` Reuse list preflight validation when applying each existing character at the host. (`21b267acb`)

### Low PLUGINB

- `PLUGINB-E1-2` Read detached storage values directly unless the caller asks for a version. (`21b267acb`)

- `PLUGINB-E1-3` Strip tokens from plain RPC data in place and keep per-key native cloning for aliases, special values and direct callers. (`21b267acb`)

- `PLUGINB-E1-4` Reuse the main instance's script and language digest when starting chat instances. (`21b267acb`)

- `PLUGINB-E1-5` Compare ordered script strings directly and clone the list only for actual loads. Keep the reload options detached. (`9b6e0dd4a`)

- `PLUGINB-E1-8` Share the bounded update result used for PLUGINA-E1-3 and leave failed header reads retryable. (`9b6e0dd4a`)

- `PLUGINB-E1-9` Deduplicate repeated hot reload picks by file identity while preserving distinct files with the same name. (`83d19fe5d`)

- `PLUGINB-E2-2` **Retained.** Retained full reloads because local loads replace pending forced permission resets and clear global hook registries. (`21b267acb`)

- `PLUGINB-E2-3` Skip host transferable scans for JSON database reads and marked chat output payloads. Keep nested transfers for arbitrary callbacks and streams. (`acbf744de`)

- `PLUGINB-E2-4` Keep one unload callback per connected observer and release it on disconnect. (`21b267acb`)

- `PLUGINB-E3-1` Give detached page chats a private top level during assembly and reuse it for read tokens. (`107032a9c`)

### Low SCREEN

- `SCREEN-E1-2` **Previously addressed.** The existing fix verifies partial history at the held revision. Added a regression check for redundant client hashing. (`70205ba1b`, `43f3f8a6f`)

- `SCREEN-E1-3` Check journaled sends against the pinned chat window and named rows. Unknown reads retain the draft and retry id. (`e00a7c5bf`, `35d22f642`)

- `SCREEN-E1-4` Use the bounded inlay object URL cache for queued media and leave unavailable files removable. (`35d22f642`)

### Low SCRIPTS1

- `SCRIPTS1-E1-3` Rely on the regex worker's JSON size check and keep the main-thread error and text checks. (`3c233de3b`)

- `SCRIPTS1-E2-2` Post print and log lines only when the task host has a log sink, keeping Lua formatting and limits in place. (`3c233de3b`)

- `SCRIPTS1-E3-3` Share one prepared engine between warm-up and acquisition and boot one replacement after each run. (`3c233de3b`)

### Low SCRIPTS2

- `SCRIPTS2-E1-2` Match closing rows in one reverse pass and measure the guides after DOM updates using a shared pane origin. (`dcec4c81a`)

- `SCRIPTS2-E1-3` Load the V2 editor on the first V2 selection and retain it across mounts. (`dcec4c81a`)

### Low SETTINGS1

- `SETTINGS1-E1-1` Save reference asset IDs and read the bytes for generation. Retain legacy reads, backup assets and compatible export copies. (`1058150a7`)

- `SETTINGS1-E1-2` Track each legacy prompt field and its CBS and tokenizer dependencies independently. (`69c4561e4`)

- `SETTINGS1-E2-1` Publish the browser name after 300 ms of quiet and flush edits on change, page hide or unmount. (`a4ca319d0`)

- `SETTINGS1-E2-2` Check the template and schedule counts only while its tab is visible. Reset pending counts on hide. (`69c4561e4`)

- `SETTINGS1-E3-1` Sample message-dependent HypaV3 template estimates while streaming and recount at completion. (`a4ca319d0`)

- `SETTINGS1-EG-1` Keep only the Vibe format markers, thumbnail and encodings on import. (`1058150a7`)

- `SETTINGS1-EG-2` Cap word diffs at 512 edits, highlight both full sides above the limit and reuse results across Line and Intraline. (`c050b9de4`)

### Low SETTINGS2

- `SETTINGS2-E1-1` Have each lazy page provide its typed panel set synchronously to the custom wrapper. (`94b369ea7`)

- `SETTINGS2-E1-7` Page each cleanup list independently at 50 rows, share one visibility observer and keep select-all across every matching row. (`1455596d7`)

- `SETTINGS2-E2-1` Hold tab requests with jump state and resolve the requested ID against Display tabs at mount. (`94b369ea7`)

- `SETTINGS2-E2-2` Drop unused submodel and persona context fields from search, renderers, wrappers and fixtures. (`94b369ea7`, `e3cfae91d`)

- `SETTINGS2-E2-3` Keep report rows plain and track scan status separately on a held report. (`1455596d7`)

- `SETTINGS2-E3-1` Move the catalog to the search index and import it on a nonblank query, retaining or cancelling early Enter as appropriate. (`94b369ea7`)

### Low SHELL

- `SHELL-E1-3` Ask an active worker to reclaim an uncontrolled hard reload before the probe. Keep the bounded retry for late claims or older workers. (`15ad6a6d2`)

- `SHELL-E1-4` Probe immediately after registration when the page already has a controller. (`15ad6a6d2`)

- `SHELL-E1-5` Load six core-js modules for the browser baseline and use native streams. (`fe1391d26`)

- `SHELL-E1-6` Sync the meter switch to the controller and skip disabled batches. A restarted worker can send an initial report until the page repeats the off signal. (`a81e03e54`)

- `SHELL-E1-7` Cache an untyped share Blob or the uploaded asset stream directly with the existing MIME and cache headers. (`ffba34ad4`)

- `SHELL-E2-1` Defer DOM modal checks to bound actions, preset keys and Escape while keeping store dialog precedence. (`49511659e`)

- `SHELL-E2-2` Start diagnostics at the server gate and request the data and app modules together. (`55af9252b`)

- `SHELL-E3-1` Let home rows and active search read live previews independently of sorting. Snapshot callers keep eager previews. (`4c7c46e27`)

- `SHELL-E3-2` Read the snapshot during app loading. Keep prompts and record installation behind mount and report early failures through safe boot. (`55af9252b`)

### Low SM1

- `SM1-E1-3` Sort crossing events and replay acquisitions only when a branch needs to restore an unprotected holder. (`0d0d21b65`)

- `SM1-E2-1` Use chapter claims to limit rebuild remaps to replaced members and remove the repeated scan of staged IDs. (`0d0d21b65`)

- `SM1-E3-1` Skip receipt pruning for writes with no run changes unless prompt pruning was requested. (`da5174157`, `5837c1e4c`)

### Low SM2

- `SM2-E1-4` **Previously addressed.** Fixed by evaluating entry relevance before sorting patch targets. (`5a2323793`)

- `SM2-E1-7` Fresh cost previews skip live records. Rebuild and backfill previews read events in one ordered pass. (`412eb5e5f`)

- `SM2-E2-1` Omit grade, axes and factId only from knowledge items shown to the patch model. Preserve stored evidence, visibility and holders. (`da1acf4ca`)

- `SM2-E2-2` Reuse each weak proposal's expanded names when checking live pages and held candidates. (`419e261c5`)

- `SM2-E3-3` Check chat existence for a fresh rebuild and load only live pages and events for backfill staging. (`412eb5e5f`)

### Low SM3

- `SM3-E1-4` Skip event listing and reconciliation when counting required pages for the scene budget. (`a4309b6ee`)

- `SM3-E1-5` List only relevant kinds for page edits and check threads only for supplied entry links. (`a4309b6ee`)

- `SM3-EG-1` Read fresh facts only when a non-repeated event contributes knowledge, keeping admission and retry reads current. (`9af50ae9b`)

### Low SM4

- `SM4-E1-1` Reuse the confirmed fact change and scene participants while contents still names the edit revision. Reload on drift or an uncertain answer. (`897860deb`)

- `SM4-E1-2` Project scene participant IDs in SQLite and include them on request in the first fact round. (`897860deb`)

- `SM4-E1-3` Install the returned held list and revision. Retain promotion navigation and reload after refusals or a refresh during the write. (`897860deb`)

- `SM4-E2-2` Keep row sizes in the store for server budgets and send the aggregate trash size to the panel. (`47a780ea7`)

- `SM4-E3-2` Omit patches and patch input from expanded Log details while keeping both in the plain runs export. (`47a780ea7`)

### Low SM5

- `SM5-E1-3` Move JSON highlighting into LogField so Pages and Settings can import lightweight request log helpers. (`9b96773a1`)

- `SM5-E2-2` Reuse the same chat’s job-end refresh on command completion and keep an explicit refresh after direct clears. (`886768cd6`)

- `SM5-E2-3` Reuse the page after successful fact edits when its base, selection, refresh and returned contents agree. (`44c4426af`)

- `SM5-EG-1` Keep one successful scene charge per Pages tab and share equivalent reads until inputs change or Refresh is pressed. (`6e9727c14`)

### Low SM6

- `SM6-E1-2` Track streamed turn presence and screening independently of the full Coverage join and read only needed turn text. (`c5d3f2db9`)

- `SM6-E2-2` Probe revision and indexed row presence for chat exports, including trash and runs-only chats, without assembling panel contents. (`fb89345cd`)

### Low SRVBACKUP

- `SRVBACKUP-E1-1` Hash v2 and upstream content records during extraction and reuse the digest after checking the staged file identity and timestamps. (`eb6c95661`, `291df4af7`)

- `SRVBACKUP-E2-1` Detach the file import abort listener in the shared finalizer and preserve cancellation while streaming. (`a43d6da5d`)

- `SRVBACKUP-E2-2` Batch singleton and character writes in the disposable import store and use NORMAL synchronization for that store only. (`fb9f696cc`)

- `SRVBACKUP-E2-3` Retain preflight results up to the archive record limit through FIFO eviction and release them after the import. Writes and removals invalidate retained entries. (`af5ec7167`)

- `SRVBACKUP-E3-2` Import the storage key predicate directly in the export worker and keep route re-exports intact. (`f7ef4c2d1`, `fb55719e2`)

- `SRVBACKUP-E3-3` Request keys and counts for module uploads while keeping legacy full results in both directions. Leave metadata-only entries intact. (`a43d6da5d`)

### Low SRVRES1

- `SRVRES1-E1-5` Prepare fixed window, row and reroll statements once and cache up to 32 dynamic SQL shapes per store. (`8adfebbfd`)

- `SRVRES1-E1-6` Let the tab request compact create and replace receipts. Renames and default callers still receive the full list, including replays. (`a7ce4c827`, `daf3765ad`)

- `SRVRES1-E1-7` Keep the trash mark on the small chat row and index marked chats by expiry and sequence. (`052da179c`)

- `SRVRES1-E2-1` Share the immutable serialized reroll reply while staging a separate copy of mutable variable provenance. (`a7ce4c827`)

### Low SRVRES2A

- `SRVRES2A-E1-2` Read only chat and chat order revisions when checking cached chat collection claims. (`353296867`)

- `SRVRES2A-E1-3` Check for both possible legacy speech keys before parsing migration rows and their companion records. (`353296867`)

- `SRVRES2A-E1-4` Read the numeric trash mark in SQLite and reuse validated batch JSON whenever the server mark agrees. (`353296867`)

- `SRVRES2A-E1-5` Prefilter version rows by serialized owner id or alternate JSON escapes before verifying the stored owner. (`353296867`)

- `SRVRES2A-E2-2` Use the bounded item patch cache for plugin arrays while preserving name and unique id feed keys. (`e8ec27afa`)

- `SRVRES2A-E3-1` Return before indexing owner lore when a chat has no overrides. (`353296867`)

### Low SRVRES2B

- `SRVRES2B-E1-1` Reuse one lowercase value per row across encoded asset URL comparisons with a correlated SQLite subquery. (`353296867`)

### Low SYNCA

- `SYNCA-E1-3` Keep only revisions for records outside the save mirror. (`2ec965eb5`)

- `SYNCA-E1-4` Index live characters once per multi-record journal pass and resolve missing characters without rescanning. (`d051ff1d7`)

- `SYNCA-E1-5` Reuse a validated chat collection once and retain its original text on a full cache hit. (`01b4c4e8b`)

- `SYNCA-E2-1` Arm the timers on the first boot mark and check the remaining blockers together at membership marking. (`d051ff1d7`)

- `SYNCA-E3-1` Back off failed automatic journal writes from 1 second to 30 seconds, retaining immediate save and hide flushes. (`d051ff1d7`)

- `SYNCA-E3-2` Defer list and hydration reads during writes for that character, then wake the refresh queue on settlement. (`9583ba74f`)

- `SYNCA-EG-1` Clear unreadable records or items only for the generation that failed. Keep open failures, metadata failures and timeouts on plain fallback. (`849a40ba7`)

### Low SYNCB

- `SYNCB-E1-1` Reuse verified collection refusals through unrelated edits, invalidating on local marks and raw replacements. (`fa2d196a6`, `5c26343b6`)

- `SYNCB-E1-2` Reuse measured chat and order JSON through dispatch and recompute rebased orders. Supply exact body bytes to deadline handling. (`85d581433`)

- `SYNCB-E1-3` Read trashTime from the acknowledged create span, keeping a whole-text fallback for projections without parts. (`85d581433`)

### Low TOKCRED

- `TOKCRED-E1-3` Request scalar results for local worker counts with id caching enabled. Only explicit encodes populate the id cache. (`f023cf114`)

- `TOKCRED-E1-4` Reuse one UTF-16 SHA-256 digest for memory, SQLite lookup and storage while preserving existing keys. (`f023cf114`)

- `TOKCRED-E2-1` Keep explicit encodes out of both scalar count caches. (`f023cf114`)

- `TOKCRED-EG-1` Defer the DevTool chat count until the selected chat stops streaming to keep reply prefixes out of the tokenizer. (`fe58506f6`)

- `TOKCRED-EG-3` Use bounded eviction hints to preserve counts during ordered scans beyond the 10,000-entry local cache. (`f023cf114`)

### Low TRANSCRIPT

- `TRANSCRIPT-E1-4` Check both selection endpoints before converting a message selection to text. (`31042ed46`)

- `TRANSCRIPT-E2-4` Compute prepared text digests at finished cache lookup, retaining the source for legacy translation keys. (`5c355aa95`)

- `TRANSCRIPT-E2-5` **Previously addressed.** The base already selected the sender's avatar before loading it. Strengthened the user-copy test with both avatars present. (`d48cfcfd2`, `31042ed46`)

- `TRANSCRIPT-E2-6` Let the message change update the display after an original partial edit. (`31042ed46`)

- `TRANSCRIPT-E3-1` Use the supplied row role for display and GUI conditions so a new page can keep the same row. (`31042ed46`)

- `TRANSCRIPT-EG-1` Return successful rendered translations after storage refusal and reuse up to 128 answers or 4 million UTF-16 units per tab. Preserve explicit save failures. (`9e23a953f`)

- `TRANSCRIPT-EG-2` Use the shared lazy CBS coordinates and test style invalidation under the row stylesheet registry. (`95cd57c72`, `5c355aa95`)

### Low TRANSL

- `TRANSL-E2-1` Count history pairs newest first through the first pair over budget and preserve chronological output. (`88771bf8f`)

### Low UI1

- `UI1-E1-2` Fold names once when sorting by name or breaking ties. Skip collation for default order and decisive activity values. (`d8426f698`)

- `UI1-E1-4` Show streaming status in the open Tokens panel and resume counting held messages on release. (`fe58506f6`)

- `UI1-E1-5` Let reactive chat folder edits update the list without forcing a global chat and background remount. (`2e3408891`)

- `UI1-E2-3` Pin the source and copy only the setup from a chat window. Leave full hydration and snapshots to full copies. (`2e3408891`)

- `UI1-E3-3` Capture resize gestures on the handle with touch-action none and release on pointer end, cancellation or lost capture. (`08bedaf0e`)

### Low UI2

- `UI2-E1-1` Project and sort recent chats independently of the search query and filter once in RecentChatsList before collapse. (`8dfdf54a0`)

- `UI2-E2-1` Load CharConfig on first use of the Character tab through the sidebar lazy loader. (`cd7902194`)

- `UI2-E3-1` Keep the mounted author-note editor but reset token counting while the sidebar is closed. (`cd7902194`)

## Deletion candidates

### Cleanup ASSETS

- `ASSETS-E1-6` Remove the unused lifecycle metrics and clock offset getters and the retained scan metrics reference. (`56be28e66`)

- `ASSETS-E2-2` Keep eviction private to thumbnail publication and maintenance. (`6767a081a`)

- `ASSETS-E2-3` Remove the unreachable missing result and both route branches while retaining each caller's regular-file check. (`6767a081a`)

### Cleanup BACKUPHUB

- `BACKUPHUB-E1-1` Drop the unused translator conversion code and its English and Korean labels while keeping the translator exclusion. (`a1a66eaf1`)

- `BACKUPHUB-E1-4` Keep the character ID set local for uniqueness and group repair instead of returning it. (`a1a66eaf1`)

- `BACKUPHUB-E2-2` Return the registry ID directly and remove the unused creation flag. (`a1a66eaf1`)

### Cleanup CBS1

- `CBS1-E1-6` Deleted never-enabled comment and thinking mode state and the write-only block type map. (`4328f3d79`)

- `CBS1-E1-8` Removed the unused newer-window flag and its client computation from both history proof paths. (`4328f3d79`)

- `CBS1-E2-3` Removed the unreachable underscore-only entry, its host callbacks and the sole internal visibility flag. Matcher normalization still leaves these calls literal. (`a78913f9a`)

- `CBS1-E2-4` Removed the redundant depth branch in function calls. Parse entry still checks the immutable call depth before evaluation. (`4328f3d79`)

- `CBS1-E3-2` Remove the unread private Snapshot.shared field and initializer while retaining the budget and CBS time on target runs. (`69e5085cb`)

### Cleanup CBS2

- `CBS2-E1-6` Deleted the unused macro collector, empty registration hook, single editor call, mock and empty directory ownership rule. (`a78913f9a`)

- `CBS2-E1-7` Remove the unused chatIndex prop and its three arguments from the row and test mounts. (`e152e83cc`)

- `CBS2-E1-8` Removed the unused trigger script copy and type from simple row arguments. Preserved full card triggers and edit scripts. (`e59441efb`)

- `CBS2-E1-9` Removed the unused client type re-exports. Kept both registry values and the shared type definitions. (`a78913f9a`)

- `CBS2-E2-4` Remove the unused mode argument from the local match chooser and both render sites. (`e152e83cc`)

- `CBS2-E2-5` Replace unused internal range options with the two controller modes and share line expansion for deletes. (`c584ab04d`)

- `CBS2-E3-3` Removed the unused character lookup from client, shared, proof and parity hosts. Kept the job host lookup for Lua. (`95cd57c72`)

- `CBS2-E3-4` Accept only rendered blocks in the internal HTML matcher and remove the string and serialization fallbacks. (`e152e83cc`)

### Cleanup CHARS1

- `CHARS1-E1-4` Remove the unreachable group icon branch and its import from the grid. (`252d30e7b`)

### Cleanup CHARS2

- `CHARS2-E1-2` Remove unreachable V2 emotion and additional asset export loops while retaining legacy imports. (`1c22be0f1`)

- `CHARS2-E1-3` Remove the unused PngChunk.trim method and its guide reference. (`7ba2b09a3`)

- `CHARS2-E1-4` Remove three unused persona conversion helpers and correct their documentation. (`1c22be0f1`)

- `CHARS2-E1-5` Remove the unused isArchivedGroup re-export from characters.ts. (`1c22be0f1`)

- `CHARS2-E2-3` Remove the unused client MCPModule re-export and keep the shared type. (`a57f110de`)

### Cleanup CHATSTORE2

- `CHATSTORE2-E1-6` Remove the unused loreOverridesDraft export. Keep localLoreDraft because the local activation guard now checks the selected chat and row against it. (`411b71ce6`)

### Cleanup DIAG1

- `DIAG1-E1-10` Remove three unused re-exports and make internal diagnostics field sets, journal defaults and stack matching private. (`27e8f63bf`)

- `DIAG1-E2-4` Make the support copy size limit private to share.ts without changing its value or enforcement. (`27e8f63bf`)

### Cleanup DIAG2

- `DIAG2-E1-3` Keep browser and OS family lists and the debug storage key private to their modules. (`a8cd798b5`)

### Cleanup GEN1

- `GEN1-E1-5` Removed the write-only socketFlags map and kept protocol logging. (`6be9c5229`)

- `GEN1-E1-6` Required a runner in the registry and removed the unreachable unavailableRunner fallback. (`6be9c5229`)

- `GEN1-E1-7` Removed the unused GenerationRunnerDeps re-export from commandRunner. (`6be9c5229`)

- `GEN1-E3-3` Removed the obsolete alternatives deletion from retained done terminals. (`6be9c5229`)

### Cleanup GEN2

- `GEN2-E1-7` Remove the unused top-level maxContextTokens result while retaining generationInfo.maxContext and the context report. (`b2b68bbd7`)

- `GEN2-E2-7` Remove the unused default metadata read and store and reference parameters from the orphaned lore check. (`af1323032`)

### Cleanup GLOBALAPI

- `GLOBALAPI-E1-6` Remove 10 unused import statements, 7 other unused bindings and the private formDataToString helper. (`f87529a89`)

- `GLOBALAPI-E1-7` Remove obsolete LocalWriter backup framing, getBasename, its regex and its mock. (`f87529a89`)

- `GLOBALAPI-E1-8` Remove four unused client helpers and the sfc32 and sidebarToggleGroupEnd re-exports while preserving shared and server definitions. (`f87529a89`)

- `GLOBALAPI-E1-9` Remove five unused Svelte and PopupList imports and break the utility import cycle. (`f87529a89`)

- `GLOBALAPI-E1-10` Remove the unused pukmakkurit discriminator, exclusion and retired preview dialog. (`f87529a89`)

- `GLOBALAPI-E2-3` Remove the unused client prompt copy and correct its server comment while preserving the character setting and server prompt. (`f87529a89`)

### Cleanup HISTORY

- `HISTORY-E1-4` Remove the unused internal chat history metrics wrapper, optional member and imports. (`fea0083d2`)

- `HISTORY-E1-5` Omit the unused trash timestamp from pass keys and keep the lineage state lookup intact. (`fea0083d2`)

### Cleanup HOST

- `HOST-E1-6` Remove the unused in-memory scan backup and require a file-backed database at scan time. (`3aa35b48c`)

- `HOST-E1-7` Remove the context relay member and the exposed sweep method while preserving internal sweeps. (`87c64d802`)

- `HOST-E2-2` Require the save directory and shutdown signal for health scans and post-repair rescans. (`3aa35b48c`)

- `HOST-E2-3` Remove five unused context overrides and the unused route body limit override. Keep the relay clock and direct relay test limits. (`87c64d802`)

- `HOST-E2-4` Require the shared staging budget and upload cap, remove the unused missing-file verification override and keep its type local. (`87c64d802`)

- `HOST-E2-5` Remove unused relay timer injection and use runtime timers for scheduling and cleanup. (`ba32620ad`)

- `HOST-E2-6` Remove the unused staging limit override and preserve the shared 16 GiB cap. (`ba32620ad`)

- `HOST-E2-7` Remove unused temporary directory overrides from both durable file writers. (`ba32620ad`)

- `HOST-EG-1` Drop unused pageSize and skip WAL probing for snapshot compaction. Retain walBytes because requestHistory.test.ts measures it. (`8afaf819d`)

### Cleanup LIVE

- `LIVE-E1-3` Removed the write-only feed protocol WeakMap and updated the wire and guide comments while preserving the debug log. (`7cc906c26`)

### Cleanup LLM1

- `LLM1-E1-6` Remove the duplicate Google streaming preview branch and keep the entry-point preview. (`30b849a6d`)

- `LLM1-E1-7` Remove the empty tool_use check in the final Claude text loop. (`30b849a6d`)

- `LLM1-E1-9` Remove the unused server NAISettings re-export while keeping the shared settings type. (`30b849a6d`)

- `LLM1-E2-2` Replace the private incomplete response subclass and its unread fields with ProviderResponseError. (`ccef3b1eb`)

- `LLM1-E3-2` Remove two unused OpenAI Chat function fields and preserve tool_calls and Responses function items. (`30b849a6d`)

### Cleanup LLM2

- `LLM2-E1-5` Drop autoSuggestPrefix from the server request projection while retaining the stored UI preference. (`6adf194dd`)

- `LLM2-E1-7` Remove browser-only transport flags and buffered route lookups. Keep the adapter’s local streaming usage check. (`201d737d9`)

- `LLM2-E1-9` Remove the unused server ToolCall alias and adapter escape field. Keep the separate OpenAI type and outer escape behavior. (`ca83c8578`)

- `LLM2-E1-10` Remove the unused server ModelModeExtended import and re-export. (`30b849a6d`)

- `LLM2-E2-3` Remove personaPrompt from the provider projection while preserving selected and effective names and the job persona prompt. (`6adf194dd`)

- `LLM2-E2-5` Remove the unused upperType option and recursively simplify schemas without it. (`30b849a6d`)

- `LLM2-E2-6` Drop the unused suggesting option and unreachable double-newline stop from server stop strings. (`30b849a6d`)

- `LLM2-E3-2` Remove the unused descriptor lookup wrapper after request model resolution. (`ca83c8578`)

### Cleanup LLM3

- `LLM3-E1-7` Limit tab parameter handling to Plugin sampling and WebLLM temperature. Keep reasoning resolution on the server. (`c3b11a44d`)

- `LLM3-E1-8` Remove seven unused assignments during Plugin and WebLLM preparation, including the extra preset lookup. (`dcb72e6e9`)

- `LLM3-E1-9` Remove unused picker callbacks, filtering and margin options while retaining bindings and click containment. (`82a3f0d76`)

- `LLM3-E1-10` Keep Ollama model discovery on the cloud path and remove its unused local branch. (`82a3f0d76`)

- `LLM3-E1-11` Remove unused OpenRouter discovery name and priceDisplay strings while retaining grid labels and prices. (`82a3f0d76`)

- `LLM3-E1-12` Remove the unreferenced tab ToolCall type. Keep the separate server adapter type. (`dcb72e6e9`)

- `LLM3-E2-2` Remove unreachable preview branches and unused tab argument fields. Keep the server wire and job fields. (`dcb72e6e9`)

- `LLM3-E2-3` Stop projecting unused maximum output and capabilities into both NanoGPT discovery lists. (`82a3f0d76`)

### Cleanup LOREOOC

- `LOREOOC-E3-1` Remove 4 unused English and Korean fallback strings and require the supplied message for both error kinds. (`c1dcedcea`)

### Cleanup MCP

- `MCP-E1-10` Remove unused remote client wrappers, response map, callback and debug constructor option. Keep protocol ping handling and prompt listing. (`b4d479734`)

- `MCP-E1-12` Remove two unused private AI Access fields. (`b4d479734`)

- `MCP-E1-13` Remove Google Search’s unused destroy override. Preserve the inherited no-op. (`b4d479734`)

### Cleanup MEDIA

- `MEDIA-E1-10` Remove unused tab summary and image caption wrappers, their stale mock and references. Keep the server implementations. (`5e000df6c`, `cad47a591`)

- `MEDIA-E1-11` Remove the unused tab OpenAI key path, testText, similarityCheck and cosineSimilarity plus stale references. (`3da5a8c05`)

- `MEDIA-E1-12` Remove the unused server similarityCheck wrapper and gpuModels list while retaining GPU aliases and ranking. (`1342404d9`)

- `MEDIA-E1-15` Keep cacheStats and ModelCacheStats private to eviction. The only remaining service consumers were three test reads, now direct file checks. (`5e000df6c`)

### Cleanup MEM1

- `MEM1-E1-9` Remove the unused server re-summary parameter and branch. Keep the separate client prompt and persisted preset field. (`30a87cd63`)

- `MEM1-E1-10` Remove the unreachable recovery call from the detached warmer and keep the live job-host recovery paths. (`d3f265b92`)

### Cleanup MEM2

- `MEM2-E1-5` Remove the modal display and client preset type re-exports. Keep the shared DISPLAY_MODE constant used by the stored modalSettings type. (`962a765d2`)

- `MEM2-E1-7` Remove the write-only manual importance filter flag and its two writes. (`85d358fdf`)

- `MEM2-E1-8` Omit lastSelectedSummaries from newly initialized memory while preserving saved legacy fields. (`85d358fdf`)

- `MEM2-E1-9` Remove five unused child props, three unused character derivations, five dead locals and the duplicate DualActionParams type. (`85d358fdf`)

- `MEM2-E1-10` Remove the unused failFast option while retaining cancellation of pending tasks on failure. (`962a765d2`)

### Cleanup PERSIST2

- `PERSIST2-E1-5` Remove unused defaultAIN and defaultOoba aliases from the database entrypoint while keeping shared defaults. (`b3b3fe28c`)

### Cleanup PIPE1

- `PIPE1-E1-6` Remove the unused activePreset import from inlays. The model list still imports the settings module. (`6b14a918d`)

- `PIPE1-E1-7` Keep default prompt strings directly and remove the unused OAI preset object. NAI and OAI2 remain unchanged. (`8c3a51d7b`)

- `PIPE1-E2-2` Remove the unused CharacterSectionSlot type import and retain StoredCharacterSectionSlot for validation. (`8c3a51d7b`)

### Cleanup PIPE2

- `PIPE2-E1-3` Remove unused tab serialization, stop-string and AIN helpers. Preserve WebLLM speaker and system trimming. (`4abbf1495`)

- `PIPE2-E1-4` Remove the unused character argument from job and memory calls, including the receipt prop and redundant OOC lookup. Preserve owner and group guards. (`876397d48`)

- `PIPE2-E1-5` Remove four unused tab re-exports while retaining shared declarations. (`4abbf1495`)

### Cleanup PLUGINA

- `PLUGINA-E1-7` Remove the unused blank plugin factory, settings import, typed boot mock and guide reference. Keep hot reload and explicit review options. (`9b6e0dd4a`)

- `PLUGINA-E1-8` Remove unused activePreset imports from the v3 host and plugin settings. (`be66bb53a`)

- `PLUGINA-EG-1` Remove the unused SafeElement check for the freezed attribute. (`be66bb53a`)

### Cleanup PLUGINB

- `PLUGINB-E1-6` Remove the unused debug global, iframe execution method, guest evaluation branch and 11 empty method stubs. (`be66bb53a`)

### Cleanup SCREEN

- `SCREEN-E1-7` Removed the unused activePreset and MobileGUI bindings while retaining both module imports. (`77c2275c9`)

- `SCREEN-E1-8` Removed an unreferenced component-scoped spin animation. Both Stop controls retain the global loadmove animation. (`77c2275c9`)

### Cleanup SCRIPTS1

- `SCRIPTS1-E1-4` Remove the unused Lua run memory field and mock values while retaining the engine allocation limit. Job, worker and smoke consumers read other fields. (`3c233de3b`)

### Cleanup SCRIPTS2

- `SCRIPTS2-E1-4` Remove the standalone Else initializer while keeping paired Else creation in the If form. (`dcec4c81a`)

- `SCRIPTS2-EG-1` Require the editor list for regex export and remove the unused global fallback. Keep the legacy stored field. (`453ad5e8b`)

### Cleanup SETTINGS1

- `SETTINGS1-E1-3` Remove the constant sorted key around template rows. (`69c4561e4`)

- `SETTINGS1-E2-3` Remove the unreachable nested accordion and its registry prop from the character set editor. (`880e2c6bb`)

- `SETTINGS1-E2-4` Remove the unused stored reference array reset while retaining the legacy field type and provider arrays. (`1058150a7`)

### Cleanup SETTINGS2

- `SETTINGS2-E1-3` Remove five unassigned schema fields, redundant text input forwarding and the unused SettingCategory type. (`a47ea6c53`)

- `SETTINGS2-E1-4` Remove the unread serialized prompt from drag data. Drops use the typed marker and source index. (`69c4561e4`)

- `SETTINGS2-E1-5` Remove the unread displayIndex prop and both preview index remaps. Keep original indices and rule IDs. (`69c4561e4`)

- `SETTINGS2-E3-2` Remove unread scores from returned and hand-built hits while ranking on the private candidate score. (`a47ea6c53`)

### Cleanup SHELL

- `SHELL-E1-1` Removed the retired model route, custom cache headers and redundant lookup path. (`ffba34ad4`)

- `SHELL-E2-3` Remove the unused iOS drag flag assignment while retaining mobile drag setup. (`49511659e`)

- `SHELL-EG-2` Dropped vite-plugin-wasm from client config, package and lockfile. (`fe1391d26`)

- `SHELL-EG-3` Removed the ineffective legacy Svelte accessibility warning filter. (`fe1391d26`)

### Cleanup SM1

- `SM1-E2-2` Remove the unused lane anchor charge, relative date flag and producers while preserving the rendered date label and card frame charge. (`07e622735`)

### Cleanup SM2

- `SM2-E2-4` Remove the unused ShowTargetsContext.threads field and its three arguments. Keep thread lists for prompt links and patch admission. (`da1acf4ca`)

### Cleanup SM4

- `SM4-E1-5` Remove unused CharacterProseSlot and CharacterEntrySlot aliases and retain their slot lists. (`97c049c86`)

### Cleanup SM6

- `SM6-EG-1` **Retained.** Retain the documented story direction and limit query options as an HTTP contract despite no current tab caller. (`a4309b6ee`)

### Cleanup SRVBACKUP

- `SRVBACKUP-E1-2` Remove unused progress messages and no-op restore callbacks while retaining upstream validation progress. (`fb55719e2`)

- `SRVBACKUP-E3-4` Remove the unconsumed encoded size from the internal export worker response. (`a0244fc92`)

- `SRVBACKUP-E3-5` Remove the unused cold record limit override from the import worker input. (`fb9f696cc`)

### Cleanup SRVRES1

- `SRVRES1-E1-10` Removed ten unused export modifiers without changing their definitions. (`e7ed73bf3`)

- `SRVRES1-E2-2` Keep the row and byte limits private to the content page cutter. (`1124c2d72`)

- `SRVRES1-EG-1` Made MEMORY_TABLES_SQL local to the schema module. (`e7ed73bf3`)

### Cleanup SRVRES2B

- `SRVRES2B-E1-2` Remove the uncalled internal plugin storage cancellation method and retain reconciliation. (`353296867`)

- `SRVRES2B-E1-11` Remove the unused textless object diff branch and supply stored texts at both feed call sites. (`e8ec27afa`)

### Cleanup SYNCA

- `SYNCA-E1-8` Remove only the unused Database and heldChatRevision imports in the sync adapter. (`b4562c646`)

### Cleanup TOKCRED

- `TOKCRED-E3-1` Remove the unused delayMs option from createTokenCountField and keep the 400 ms debounce. (`f087b5fe8`)

- `TOKCRED-EG-2` Remove the unused encoder dependency and per-task wrapper from detached memory hosts. Preserve request-layer encoding and count tracking. (`437dea683`)

### Cleanup TRANSCRIPT

- `TRANSCRIPT-E1-5` Remove the always-true component-local partial edit flag from the controller condition. (`31042ed46`)

- `TRANSCRIPT-E1-6` Remove the unused ChatBody name declaration and the sole prop passed from Chat. (`5c355aa95`)

### Cleanup UI2

- `UI2-E1-2` Remove the unused indeterminate checkbox prop and mixed-state rendering. (`b0a8be7c3`)

- `UI2-E1-3` Remove the unused character prop from Toggles, OpenChatPanel and all forwarders while retaining chat refs. (`b0a8be7c3`)

- `UI2-E1-4` Remove constant sidebar modes, redundant selection conditions and the unreachable edit style. (`b0a8be7c3`)

- `UI2-E3-2` Remove the unused reversed checkbox layout and recursive toggle argument while preserving divider alignment. (`b0a8be7c3`)
