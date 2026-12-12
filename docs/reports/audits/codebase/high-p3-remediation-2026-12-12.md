# High performance and P3 change log

This follow-up to the [whole-source audit](static-audit-2026-12-10.md#high-performance-and-p3-follow-up-2026-12-12) covers 32 High performance findings and 290 P3 records outstanding at `aecfdfc42` on 2026-12-12. The [original findings](static-audit-2026-12-10/) retain their original severity and evidence.

Each audit ID occurs once. Related reports can share a fix. P3 includes corrections to documentation and comments. Seven records were already covered at the starting revision and four more received regression tests for an earlier fix. Their entries identify the earlier commits.

The performance observations below are local comparisons under the indicated conditions. Counts measure work on individual paths. Provider calls use fixtures. See the [manual checks](../../../backlog/manual-checks.md) for separate device and live-service checks.

## Upgrade notes

- The request journal still reads prompts stored inline. Earlier builds cannot display new prompts written to the separate table.
- The [Caddy Compose build instructions](../../../../README.md#caddy-compose-builds) explain how to supply a current build ID. Without one the server normalizes records on each start and clients cannot detect a version change by build ID.
- The plugin starter archive now includes the same declarations as the source tree.

## Browser verification

Vite now prebundles the lazy subtitle encoder to avoid reloading an open playground on first use (`74fbfae3f`). The settings fixture waits for first-boot saves before it reads the revisions used to seed a chat (`225140637`). Two browser checks wait for the relevant list to load after navigation before asserting its contents (`3592c6f99`). These supporting changes do not add audit IDs.

## High performance findings

- `CBS1-E1-1` Exclude statics from display revision probes, configuration reads and projections. Keep all other configuration revisions and the full job and export projections. Eight uncached renders with a message counter update before each made 8 full configuration reads before and 1 after. (`35490a46d`)

- `DIAG1-E1-1` Write captured prompts in a cascading v1 table so summary writes leave them untouched. Details and shares also read existing inline prompts. A 512 KiB prompt followed by describe, first byte, two exchanges and finish wrote 2,195,992 WAL bytes before and 32,992 after, matching a 1-byte prompt. (`4701475d9`)

- `DIAG1-E1-2` Use an admission-time summary observer for status and sizes, skipping prompt and exchange writes. Redact the last response for a failure code on demand. A summary-only job went from 1 prompt serialization and 2 content store calls to 0 of each. (`0f7ba967a`)

- `DIAG1-E3-1` Delete the oldest request and return its bytes until both caps hold, with totals applied after commit. Evicting one of 65 captured requests returned 64 SQLite rows before and 1 after at each of the row and byte caps. (`4701475d9`)

- `GEN1-E1-1` Reuse stored row JSON for generation baselines, re-encoding rows only when candidate cleanup changes them. Skip the final broadcast with no open sockets. On a 33-row chat, admission and refresh each dropped from 33 message serializations to 1. (`d592ced24`)

- `GEN1-E1-3` Copy only the occurrence needing a fresh message id when reconciling a trigger result. Repeated references keep their original row intact. An unchanged Lua trigger on a one-row chat dropped from 1 deep result copy to 0. (`bb918f7d5`)

- `GEN1-E2-1` Give triggers their own chat and list over a detached baseline, sharing unchanged rows and metadata. Skip JSON comparisons for shared values, including across command boundaries. An unchanged Lua trigger on the same one-row chat dropped from 20 JSON serializations to 0, and from 60 to 0 with a slash command. (`bb918f7d5`)

- `GEN1-EG-2` Check global translation settings before the chat summary and restrict hand-off lookups to sent message IDs. An 18-message chat with default settings went from 18 message parses to 0 per hand-off. (`37863f415`)

- `GEN2-E1-1` Reuse image data URLs and successful captions in separate bounded server caches, checking MIME and the opened file identity each time. Clear both during maintenance and shutdown. For 3 identical prompt previews, full file reads fell from 3 to 1 in each model mode and mocked caption calls from 3 to 1 in text-only mode. (`7f9f32762`)

- `GEN2-E1-2` Check stage selection before copying the card and chat. Keep the unchanged result for history refresh and detach its fallback chat on read. With two messages and unmatched character or module triggers, each input, start and output stage went from 3 chat clones, 1 card clone and 4 row serializations to 0 of each. (`3c7701985`)

- `GEN2-E1-3` Prepare HypaV3 from read-only message ids and eligibility and the existing memory snapshot. Re-read the stored room after a writer lease. Five messages and one summary went from 1 full-room clone to 0 without the lease and 2 to 0 with it. (`d8d7929f2`)

- `GEN2-E2-1` Assemble plain history without rebuilding each string in the CBS scanner, preserving scope, recursion and budget checks. For 12 plain rows of 128 code units each, assembly made 1536 work charges before and 12 after, preserving 1536 charged units. An 8400-unit plain parse took 3 charges instead of 8400 with all four clock reads intact. (`5771eb434`)

- `GEN3-E1-1` Return plain history text before scanner allocation after scope and depth checks, charging through each clock threshold. In a 12-row send with one alternate reply, 36 runner parses made 4608 work charges before and 36 after. Both charged 4608 units and preserved the stored rows and both replies. (`5771eb434`)

- `GEN3-E1-2` Keep the editprocess CBS pass for plugin output and scripts while skipping character scans of plain inputs in the shared evaluator. For 12 plain rows of 128 code units each, editprocess made 1536 work charges before and 12 after, preserving 1536 charged units and the same text. (`5771eb434`)

- `LIVE-E1-1` Measure candidates and checkpoint together, skip empty budgets, and preserve snapshot limits and strict error priority. For 16 candidates, JSON serializations and UTF-8 encodes each fell from 17 to 1, and from 1 to 0 for a plain reply. (`114c7a8cd`)

- `LLM1-E1-1` Cache successful Free Auto model IDs for one minute by resolved key digest, sharing pending discovery and retrying failures. Mocked two sends and a preview with the same longest free model. Catalogue GETs fell from 3 to 1. (`1e62e1202`)

- `LLM2-E1-1` Share one formatted buffered request across the tab and history and omit log formatting on summary-only jobs. A buffered request used 3 total serializations before and 2 after, including 1 wire serialization. Body pretty-prints on a summary-only job fell from 2 to 0. (`0f7ba967a`)

- `MEM1-E1-1` Split ordinary double newlines locally within the worker limits. Jobs and tasks reuse successful small custom splits by separator and text in the bounded server cache. Other inputs still use workers. For 304 summaries, worker calls fell from 304 to 0 in each implementation. (`1925f609f`)

- `MEM1-E1-2` Advance a separate cursor through durable coverage during replay. Earlier memos after a merge still fold into the preceding window. 100 stored pairs over 200 messages went from 33,197 memo reads to 3,497. Both runs applied 55 pairs and deferred 900 tokens. (`aed9857cb`)

- `MEM1-E2-1` Reuse decoded vectors across Hypa and Hanurai jobs with a 16 MiB and 4096-row limit, independent copies and batched SQLite access. For 300 documents addText and addTexts each fell from 300 reads and 300 updates to 2 and 2 after reopening SQLite, then 0 and 2 on the next overdue pass. At exactly 60 seconds both ran 0 reads and 0 updates. (`039c67a88`, `91d55eba2`)

- `MEM1-EG-1` Load Structured Memory record vectors in bulk and batch overdue usage updates. Include overdue touches in the cache measurement. For 300 records loadCachedDocuments fell from 300 reads and 300 updates to 2 and 2 after reopening SQLite, then 0 and 2 on the next overdue pass. (`039c67a88`)

- `NETJOBS-E1-1` Reuse revision-checked detached speaker chats for live output and replay, preserving independent full copies and the callback flush. Pending settings or chat work and stale feeds fall back to pinned loads. With 13 chats and 2 listeners, the first reply still needed 12 full reads after trimming and hydration. Reads on the next reply fell from 4 to 0. One changed sibling cost 1 read. (`033309d65`)

- `NETJOBS-E2-1` Pass the final chat revision through the queued Web Push and worker announcement when available within the payload budget. Two covered pushes triggered 2 refresh calls before and 0 after. (`1f4ed5441`)

- `PIPE1-E1-1` Reuse normalized chat and recursive rows and regex outcomes within each activation, refreshing edited messages between queries. A recursive fixture reduced lowercasing of one tracked row from 9 to 1 and regex host calls from 9 to 4. (`3996d27c1`)

- `PIPE2-E1-1` Keep the latest edit after a 300 ms Google delay and cancel obsolete timers and subscriptions without stopping joined renders. A draft edited five times in quick succession made 5 Google requests before and 1 after per direction. (`ca35fa528`)

- `PIPE2-E2-1` Skip recovery for a current, non-stale chat after a follow or feed update. Keep the fallback for missing, newer and incomparable revisions. Two pushes covering the current revision triggered 2 refresh calls before and 0 after. Five newer, incompatible or stale cases still triggered 5 refresh calls. (`1f4ed5441`)

- `SCREEN-E1-1` Debounce both composer fields, abort superseded requests and share non-LLM worker slots with renders. Five edits 50 ms apart made 5 Google transport calls before and 1 after in each direction. Ten active renders plus one composer started 11 calls before and 10 after. (`ca35fa528`)

- `SCRIPTS1-E1-1` Capture live Lua view fields while sharing the immutable history and read frozen display snapshots directly. A four-message fixture reduced whole-chat deep clones from 2 to 0 per invocation for live, reroll and frozen display hooks. (`01dfc521e`)

- `SM2-E1-1` Limit live and staged message-change lookups to citing events while retaining the revision and separate retraction repairs. For one rewrite among 1,000 events, SQLite record listings fell from 5 to 1 live and from 10 to 2 during rebuild. Only the cited event was marked per store. (`413ba8524`)

- `SM3-E1-1` Read current window messages, ceiling and pending citations by ID, check history resets through the end, and preserve transcript distances across deletions. On 100 messages, opening and closing a window and checking its pending batch together parsed 300 stored message bodies before and 8 after. (`baf993a47`, `87dfd3e7f`)

- `SM3-E3-1` Reuse the latest listing, page bodies and admission on the first synchronous closing attempt. Refresh after model calls and revision conflicts. For both deferred and targetless three-page windows, full listings fell from 2 to 1, page body reads from 6 to 3 and last-event reads from 2 to 1. Empty patch responses and lost revisions still forced fresh reads. (`fa067de51`)

- `TRANSL-E1-1` Use the chat summary for automatic translation and binding checks, then filter sent messages by ID in reply-first order. On an 18-message chat, default settings went from 18 parsed rows to 0 and chat-level opt-out from 18 to at most 1. (`37863f415`)

## P3 records

### ASSETS

- `ASSETS-D1-1` Corrected comments and the asset guide to describe the zero-row default cutoff and filtered rechecks of changed stores. (`b38d1eedb`)

- `ASSETS-D1-2` Cache an original-image marker for any requested thumbnail size whose rounded long side exceeds WebP's 16,383-pixel maximum. (`fb4db44b8`)

- `ASSETS-DG-2` Close a partially initialized asset ledger and start with asset cleanup disabled until a restart with a usable ledger. (`b38d1eedb`)

- `ASSETS-DG-3` Reserve the unreadable snapshot reason prefix for snapshot reads. Report staging, ledger writes and link cleanup separately. (`b38d1eedb`)

### BACKUPHUB

- `BACKUPHUB-D1-1` Bind custom model profiles by the first surviving source index for each ID before deduplication. (`c212f5978`)

- `BACKUPHUB-D1-2` Publish nonempty Realm listing notices through a Svelte store and sanitize each update before rendering. (`2430757e7`)

- `BACKUPHUB-DG-3` Use the guarded JSON conversion for preset fields so an unrepresentable value rejects only that preset. (`c212f5978`)

- `BACKUPHUB-DG-4` Already fixed in the base. The backup guide lists the native download and Settings restore covered by the browser spec. (`86546b706`)

### CBS1

- `CBS1-D3-2` Use the existing undefined slot text when JSON serialization exceeds host depth during `#each`. Charge the replacement and continue the loop. (`7f5a1a0da`)

- `CBS1-D3-3` Already fixed by traversing object and array keys directly and parsing only strings containing JSON. (`5ddcbf6df`)

### CBS2

- `CBS2-D1-3` Already fixed. Exact asset and emotion lookups use null-prototype maps. (`356c0076f`)

- `CBS2-D1-5` Already fixed. The trimMarkdown comment describes retaining only approved imports, matching decodeStyleRule. (`1378fae57`)

- `CBS2-D3-4` Close an empty language-tagged fence at its own marker while retaining the tool-call body rule. (`6beb2b9f1`)

### CHARS1

- `CHARS1-D1-4` Keep the character-wide module switch read-only on pinned chats while retaining chat toggles and showing the snapshot module marks. (`e64827b82`)

- `CHARS1-D2-2` Use the edited card version for merge targets, merge and make-main labels, and newly stored snapshot metadata. Retain explicit blanks and support legacy version text. (`2181e539f`)

- `CHARS1-D3-2` Use empty search names for missing or non-string asset names without changing source indices or cached list ownership. (`e64827b82`)

- `CHARS1-DG-3` Read speech synthesis through globalThis so the editor can show its existing unsupported message. (`e64827b82`)

- `CHARS1-DG-4` Already fixed. Imported and stored character notes normalize to strings and the catalog parser treats any remaining non-string as empty. (`b221c4ae8`, `7f4fc2f5f`)

### CHARS2

- `CHARS2-D1-2` Import missing or non-string toggles as empty text and display and export older object toggles as empty text without rewriting existing cards. (`5aa7d400c`)

- `CHARS2-D1-3` Default missing card versions to empty text in both imported fields and V2 and V3 output while preserving numeric versions as text. (`5aa7d400c`)

- `CHARS2-D2-3` Use the pinned card name for owner replies in TXT and both HTML modes while preserving guest names. (`e6e46cdd4`)

- `CHARS2-D2-4` Reject unselected export formats before pinning or loading the chat. (`e6e46cdd4`)

### CHATSTORE1

- `CHATSTORE1-D2-1` Reject memo writes as missing and disable card actions while a window omits memos, including when older cards remain visible. (`dba851a82`)

- `CHATSTORE1-D3-1` Distinguish the production synchronous copy editor from the test-only async editChat helper. (`8f74a936e`)

### CHATSTORE2

- `CHATSTORE2-D1-2` Place the suffix replacement contract on patchedTail, separate from window-relative counts. (`f6820fe07`)

- `CHATSTORE2-D2-1` Whole-chat writes share server metadata checks and validate effective plugin changes before touching messages or reporting projection notices. (`b49632559`)

- `CHATSTORE2-D2-2` Document whole replacement at replaceChat and the narrower check at assertCompleteChat. (`f6820fe07`)

- `CHATSTORE2-D2-3` Clarify held chat and summary refresh, coalescing, and owner lifetime at the corresponding functions. (`f6820fe07`)

- `CHATSTORE2-D3-1` Check imported and incoming message roles and candidate fields before writes, and assign valid resource ids before queueing. (`b49632559`, `02803377f`)

- `CHATSTORE2-D3-2` Explain the absent placeholder retained until the next list refresh for the last removed chat. (`f6820fe07`)

- `CHATSTORE2-D3-3` Recheck ownership after joined and full reads, and retry bulk loads when membership or completeness changes. (`cc871a9e6`, `9b407f90f`)

- `CHATSTORE2-D3-4` Distinguish holding a partial window from loading all history and metadata. (`f6820fe07`)

- `CHATSTORE2-DG-1` Complete a partial transcript only when a pending Structured Memory delete loses sight of a target, then recheck ownership and locks. (`cc871a9e6`)

### DIAG1

- `DIAG1-D1-1` Document the startup temporary file sweep separately and attach the report retention rules to pruneReports. (`032a7e5b1`)

- `DIAG1-D1-2` Distinguish best-effort synchronous history operations from incremental vacuum, which can reject during maintenance. (`5e3d7a2ab`)

- `DIAG1-D1-3` Document recovery write failures with the number of surviving record entries that could not move to drafts. (`032a7e5b1`)

- `DIAG1-D2-1` List transaction, recovery lock, close, boot recovery and restore wait deadlines alongside journal opening. (`032a7e5b1`)

- `DIAG1-DG-2` Describe interception counts as truncated toward zero and kept only when the result is a nonnegative safe integer. (`5e3d7a2ab`)

- `DIAG1-DG-3` Check a standalone share's stored size before selecting prompts, errors or exchanges in the same snapshot. (`5e3d7a2ab`)

- `DIAG1-DG-4` Identify resource sync as a source of size skips and write failures, including failed restore capture. (`032a7e5b1`)

### DIAG2

- `DIAG2-D1-1` Correct the browser log header to mention the typed array sample of up to eight items. (`b428c7198`)

- `DIAG2-DG-1` Page large request log fields as plain text, copy the full stored field and skip cache serialization for rows already over budget. (`e7b623464`)

- `DIAG2-DG-2` Already fixed by `42f7388ed` through shared URL redaction. Add browser log storage and download regression coverage. (`42f7388ed`, `b428c7198`)

### DRAFT

- `DRAFT-D1-1` Corrected the Unicode escape and eligibility comments to describe provider and custom model checks and unparsed character records. (`5d6434514`)

- `DRAFT-D2-1` Documented how request updates and successful settlement cover the editable draft, hand-off and displaced recovery row. (`f12ecfd5c`)

- `DRAFT-D3-1` Clarified that removing a page-local displaced send can succeed with the journal off. (`f12ecfd5c`)

- `DRAFT-DG-1` `Apply` sends targeted pin and unpin flags through the chat store and retains skipped flags for missing memos. (`d4b5870d1`)

### GEN1

- `GEN1-D2-1` Document that emitRecords tracks the job chat without reading it or returning its receipt when no socket is open. (`ff177f8d4`)

- `GEN1-D3-2` Clarify that finalization clears sentChat and a sole late follower can set it again by taking a whole chat. (`ff177f8d4`)

### GEN2

- `GEN2-D1-2` Server /cut skips an explicit ID absent from the stored chat. (`ecec93167`)

- `GEN2-D1-4` Server /test_lorebook uses console.debug while preserving its alert and JSON output. (`ecec93167`)

- `GEN2-DG-1` Label an assembled Ollama Cloud reply with its cloud name or model ID when the adapter supplies no override. (`0f9141814`)

### GEN3

- `GEN3-D2-2` Document that an inlaid assembly or request error counts as the selected in-place reroll reply. (`ff177f8d4`)

- `GEN3-D3-3` Insert stored lore fields literally into slots and check the exact size before writing. (`b290f9020`)

### GLOBALAPI

- `GLOBALAPI-D1-1` Strip parenthesized narration and template markers from Iris replies while preserving literal markers in questions. (`3bf0dd3b7`)

- `GLOBALAPI-D1-2` Use replacement callbacks for character and persona names in suggestion prompts. (`43e9cf481`)

- `GLOBALAPI-D1-3` Document bare extensions and remove the redundant split check without changing asset keys. (`43e9cf481`)

- `GLOBALAPI-DG-1` Document stored translation hashes, chapter marks and the base hashes for chat edits and feed row deltas. (`43e9cf481`)

- `GLOBALAPI-DG-2` Fit recent turns using the auxiliary context and tokenizer, retain the saved log and restore failed input across modal mounts. (`3bf0dd3b7`, `3f1ccd13f`, `27d1ea0a4`)

- `GLOBALAPI-DG-3` Skip malformed toggle and prompt rows when displaying imported request information. (`43e9cf481`)

### HISTORY

- `HISTORY-D1-3` Run deferred and timed retention through the same failure reporting path and remove the redundant settings guard. (`8c3592899`)

- `HISTORY-D2-2` Clarify that orphan marks and key-only moves keep the import replacement generation. (`b1f3333ae`)

- `HISTORY-D2-3` Document concurrent exports and busy capture slots as 409 running and preparation expiry as 503 failed without a reason. (`b1f3333ae`)

- `HISTORY-DG-1` Remap page entry labels and text and prior entry snapshots on restore. Repair only matching source hashes. (`5f03ca285`)

- `HISTORY-DG-2` Rewrite inlay markers in reply checkpoint and candidate variable values during restore while preserving keys and scalar types. (`5f03ca285`)

- `HISTORY-DG-3` Wait for delete completion or connection failure without the client read timeout. (`8c3592899`)

### HOST

- `HOST-D1-3` Removed the obsolete event-loop warning so the guide points to the worker-based data health flow. (`97bee00ae`)

- `HOST-D2-2` Corrected the storage header and route comment to cover no-store on every missing-assets response, including refusals. (`97bee00ae`)

- `HOST-D3-1` Updated the guide to identify failed JWT checks logged at debug level by checkAuth. (`97bee00ae`)

- `HOST-DG-1` Distinguished the resolved local-only listener default from the explicit numeric loopback RISU_HOST checked for nonzero asset clock offsets. (`97bee00ae`)

### LIVE

- `LIVE-D1-2` Omit an unrepresentable timestamp without dropping the restored checkpoint or blocking its actions. (`aac22a396`)

- `LIVE-D1-3` Document the empty settings-only transcript and selection of the greeting by the copied fmIndex. (`8f74a936e`)

- `LIVE-D2-2` Correct the isLatestReply comment to match the final non-comment message check. (`8f74a936e`)

### LLM1

- `LLM1-D1-5` Correct both guides to describe OpenAI Responses stream failures and best-effort provider codes. (`de54bbabd`)

- `LLM1-DG-4` Reject unsupported optional interface properties before the provider call and explain the required fields in English and Korean help. (`b712915c4`)

- `LLM1-DG-5` Restore escaped apostrophes as literal apostrophes when decoding interface strings. (`b712915c4`)

- `LLM1-DG-6` Correct RequestContext.parseCbs to distinguish the server job evaluator from a requesting tab callback. The schema header was already correct. (`de54bbabd`)

### LLM2

- `LLM2-D1-5` Corrected the stop-string comment to distinguish the job evaluator from the requesting tab callback. (`b0ad08dc3`)

- `LLM2-D1-6` Ignore empty strong-ban entries without touching other biases. (`1bf395994`)

- `LLM2-D2-3` Apply the job retry guard to transient connection failures before a direct OOC answer attempts a tool. (`b0ad08dc3`)

- `LLM2-DG-1` Keep Google counts scalar and use the local Gemma SentencePiece fallback when a caller needs token ids. (`1bf395994`)

- `LLM2-DG-2` Emit one separator per Ollama Cloud object and ignore incoming top-level CR and LF separators. (`b0ad08dc3`)

### LLM3

- `LLM3-D1-2` Already fixed in the base. Both formatters insert system text via a replacement callback. (`1be2c0ef2`)

- `LLM3-D1-3` Show the thrown Error message with the tab plugin provider name, matching the server. (`7f6f46e99`)

- `LLM3-D2-2` Read string failure chunks directly and preserve split UTF-8 byte streams, releasing the reader. (`7f6f46e99`)

- `LLM3-D2-3` Correct the transport comment and MCP guide to describe chatless tool calls as unremembered. (`9d3f18024`, `cf62218ab`)

- `LLM3-DG-2` Accept resource links on tab and job tool paths, skip unfamiliar live blocks, and preserve validation of malformed known content and stored calls. (`9d3f18024`, `8fed85419`, `8cef96d71`)

- `LLM3-DG-3` End an SSE read after 45 seconds of silence. Count keepalives as activity and prevent buffered retries after MCP tool dispatch. (`cf62218ab`, `00bb3afed`)

- `LLM3-DG-4` Match Flash Latest for Gemini 3.5 and 3.6 Flash. Hide Minimal for flagged models while keeping the saved preset value. (`2c83d179e`)

- `LLM3-DG-5` Warn before deleting a connection used by Draft or BTW hooks in both English and Korean. (`bb496aecc`)

### LOREOOC

- `LOREOOC-D1-2` Distinguish the tab's local send slot from direct answer reservations held through stream completion. (`239681e14`)

### MCP

- `MCP-D1-6` Use file and slice byte sizes to decide and report text truncation. (`69628d8e8`)

- `MCP-D1-7` Default omitted character fields to id, name, description and greeting in the schema and handler. (`d5c1b727f`)

- `MCP-D1-8` Share the history default of 20 and maximum of 100 between the descriptor and handler. (`d5c1b727f`)

- `MCP-D1-9` Cancel the tab request's RisuAccess dialog and prevent writes if cancellation follows approval. Nested runLLM already received the signal in `54f56ec85`. (`54f56ec85`, `3e933e784`, `e40d1693a`)

- `MCP-D2-4` Resolve legacy SSE POST addresses on the configured origin in both clients. Use the final same-origin GET URL after a redirect and the configured URL when the response omits it. (`e93395cf8`, `65d23f9ee`)

- `MCP-D2-5` Clear the tab tool catalog on reset or tools/list_changed and prevent earlier listings from restoring stale tools. (`e93395cf8`)

- `MCP-D2-7` Use the supported group keyword in the RisuAccess toggle example. (`d5c1b727f`)

- `MCP-D2-8` Register filesystem and Google Search clients only after a successful shared handshake, allowing discovery to retry. (`3e933e784`)

- `MCP-DG-2` Reject ambiguous entry names before consent and recheck the current list before writing. Duplicate names require renaming in the editor. (`d5c1b727f`)

- `MCP-DG-5` Use an empty string for a missing client secret in tab registration exchanges, refresh forms and saved refresh records. (`8395454e2`)

- `MCP-DG-7` Correct ledger P2.4c to partial and document the Realm-only notice. The existing scope and permissions are unchanged. (`8395454e2`)

### MEDIA

- `MEDIA-D1-4` Publish the VITS model ID and pipeline together only after a successful load. (`46756ab5d`)

- `MEDIA-D1-5` Show DALL-E emotion errors as JSON or plain text and return false. (`ca7e68ecf`)

- `MEDIA-D1-6` Format local Whisper seconds as WebVTT timestamps before translation. Use the next start or decoded audio duration for missing ends. (`dd9045568`)

- `MEDIA-D1-7` Stop on a failed Whisper HTTP response, discard the error body and show the status. (`73c3dc1e5`)

- `MEDIA-D1-9` Send the selected local Whisper language, show English as the default and offer only supported codes. (`73c3dc1e5`, `8a72ce8e7`, `8b268b175`)

- `MEDIA-D1-10` Cancel before encoding or requesting an automatic translation and preserve the current image and output. (`3de003417`)

- `MEDIA-D1-11` Remove the selected file from the prompt conversion list and the input passed to Run. (`29f791333`)

- `MEDIA-D1-12` Include a digest of the resolved endpoint and routing query in the tab custom vector cache identity. (`b028dd464`, `0fd99746d`)

- `MEDIA-D2-1` Skip blank speech after quote filtering and preprocessing, before dispatch to any provider. (`37239fe1f`)

- `MEDIA-D2-2` Play OpenAI PCM as 24 kHz mono signed little-endian samples after audio hooks. (`37239fe1f`)

- `MEDIA-D2-3` End the last LLM caption at the measured media duration or after five seconds when duration is unavailable. (`dd9045568`)

- `MEDIA-D2-4` Pass decode and parse errors directly to the error dialog helper. (`3de003417`)

- `MEDIA-D2-5` Derive the default prompt from mode alone and redraw on committed font and JSON edits, allowing empty output. (`3de003417`)

- `MEDIA-D2-6` Show the WaveSpeed submission status with the serialized JSON error or original text. (`ca7e68ecf`)

- `MEDIA-D3-1` Lowercase the extension before both video routing decisions and data URL creation. (`73c3dc1e5`)

- `MEDIA-D3-2` Include hours in generated LLM cue timestamps so SRT exports use `HH:MM:SS,mmm`. (`dd9045568`)

- `MEDIA-D3-3` Parse only the leading bracketed timestamp and preserve brackets in caption text. (`dd9045568`)

- `MEDIA-D3-4` Use the shared path builder for both tab transports and preserve the query and fragment when adding the embeddings suffix. (`b028dd464`)

- `MEDIA-DG-2` Accept trailing JPEG bytes while still requiring start and end markers. (`004b66381`)

- `MEDIA-DG-3` Keep the canvas PNG fallback for formats with transparency when WebP encoding is unavailable and accept it in converted file reads. (`004b66381`)

- `MEDIA-DG-4` Crop at source resolution and derive overlay coordinates from the same selected pixels. (`3de003417`)

- `MEDIA-DG-5` Keep the original pointer position while computing each selection rectangle. (`3de003417`)

### MEM1

- `MEM1-D1-4` Reject malformed HypaV3 summaries and memo lists before cleanup with a memory error and no write. (`e35d6de0f`)

- `MEM1-D2-2` Reject malformed HypaV2 chunk lists, entries and memo IDs without changing saved data. Keep legacy empty-object memo sets readable. (`e35d6de0f`)

- `MEM1-D3-1` Recheck the stored chat switch at HypaV3 request and commit boundaries and retain memoryOff while active calls drain. (`d52aa7964`)

- `MEM1-DG-2` Fill server HypaV2 and HypaV3 ChatML slots with literal transcript text after parsing the template. (`87715228a`)

- `MEM1-DG-3` Clarify that the worker deadline starts at dispatch and queueing and startup count toward the cumulative budget. A late result fails selection and the send. (`1925f609f`)

- `MEM1-DG-4` Clamp both selection ratios before checking the sum, keeping the saved preset unchanged. (`6c3a9cb58`)

### MEM2

- `MEM2-D1-3` Reveal the active filtered search result without changing filters and expand matching message IDs before scrolling. (`41d5eb52a`)

- `MEM2-D1-4` Serialize local WebLLM generation and unload operations so overlapping summaries share a loaded engine. (`9d1d9a499`)

- `MEM2-D1-5` Read missing or non-array summary and message lists as empty in the modal while keeping Reset available and avoiding a repair write on open. (`41d5eb52a`)

- `MEM2-D1-6` Fill HypaV3 modal summary and resummary slots after parsing ChatML with the captured context. (`87715228a`)

- `MEM2-D1-7` Correct shared memory documentation to identify the server and test oracle as HypaV3 converters and the modal as a list editor. (`5f54c6816`)

- `MEM2-D2-1` Use the shared literal ChatML slot expansion for SupaMemory summary requests. (`87715228a`)

- `MEM2-D2-2` Clear the cached model and engine before unloading so a failed model switch cannot reuse the old unloaded engine. (`9d1d9a499`)

### PERSIST1

- `PERSIST1-D1-1` List characterVersions with the per-record kinds and link to the by-id snapshot contract. (`8fbe80eaf`)

- `PERSIST1-D2-1` Document that boot includes new kinds by default and by-id kinds require an explicit filter exclusion. (`8fbe80eaf`)

- `PERSIST1-D2-2` Document continuation for reads with continue enabled or any chat window in the wire types and server guide. (`8fbe80eaf`)

- `PERSIST1-D3-2` Describe delta selection against the complete patch size, targeted metadata writes and row-delta precedence. (`8fbe80eaf`)

### PERSIST2

- `PERSIST2-D1-2` Correct signing clocks from server Date headers and recheck a skewed sign-in once before prompting. Preserve expiry checks and the worker's single retry. (`d3be91f2f`)

- `PERSIST2-D2-1` Warn when an inserted clone lacks save confirmation and keep its ID. Open the retained copy only if navigation has not changed. (`f8743443a`)

- `PERSIST2-DG-2` Convert SillyTavern presence penalties to the stored preset scale once and preserve the missing-value default. (`48e47bdbd`)

### PIPE1

- `PIPE1-D1-2` Shared help warns that /del deletes all but the last N messages without confirmation and gives runnable /buttons and /len examples. (`ecec93167`)

- `PIPE1-D1-4` Check the sending tab's Web Lock before restore. Release matching ownership on failure and clear previous-page markers when reclaiming a tab ID. (`f12ecfd5c`, `dd173a5a2`)

- `PIPE1-D1-5` Document 30 as the default page size and 100 as the cap for larger requests. (`926f2f4ad`)

- `PIPE1-D1-6` Removed the obsolete console dependency from the lore activation comment. (`3996d27c1`)

- `PIPE1-D2-1` Help explains that /echo and /popup display a message and leave the incoming pipe unchanged. (`ecec93167`)

- `PIPE1-D2-2` Clarify that browser-local repair writes matching media directly under the existing key and leaves metadata unchanged. (`213af2ac4`)

- `PIPE1-D3-2` Both dispatchers pass empty text after /trigger and preserve its undefined result at the end of a line. (`ecec93167`)

- `PIPE1-D3-3` Help explains the zero-based button index returned as text. (`ecec93167`)

- `PIPE1-DG-1` Keep the claim timer registered through source polling and all renewal responses before scheduling the next half lease. (`213af2ac4`)

- `PIPE1-DG-2` A failed regex test ends its query and remains cached for that unchanged row through the activation. (`3996d27c1`)

- `PIPE1-DG-4` Reject a missing canvas context or output without a PNG signature before persona and card export. (`213af2ac4`)

- `PIPE1-DG-5` Include Request Interception tokens in the trim headroom contract alongside tool schema tokens. (`926f2f4ad`)

- `PIPE1-DG-6` Insert literal replacement text at the first matching slot in both lore entries and prompt cards. (`4801c4a91`)

### PIPE2

- `PIPE2-D1-3` Pass original bytes to PDF.js and await loading task cleanup on success or failure, preserving the conversion result. (`86e6266ee`, `dc15d1785`)

- `PIPE2-D1-4` Localize trashed and archived chat admission refusals, preserving earlier request uncertainty. (`200b45c43`)

- `PIPE2-D1-5` Apply the draft's shared generation guard to local lore entries and folders, including previews listed by the feed. (`939081fae`)

- `PIPE2-DG-1` Skip only the failed TXT, PDF or XML conversion. A blank composer takes the first seven passages without embeddings. (`86e6266ee`, `9015fff2f`)

- `PIPE2-DG-2` Both input shortcuts and Send await the current reverse translation. A chat switch cancels the send, preserving an unchanged draft for an explicit retry. (`ca35fa528`, `8a49522d9`, `f6b95580c`)

### PLUGINA

- `PLUGINA-D1-4` Click the template download link and remove it afterward. (`1ba25f875`, `8fed85419`)

- `PLUGINA-D1-5` Document output script handlers as transforming the completed model reply, including after streaming. (`33ea3ac87`, `8fed85419`)

- `PLUGINA-D1-6` Describe hook, fixed chat and tab selection precedence for CBS parsing, character reads and chat sends. (`33ea3ac87`, `8fed85419`)

- `PLUGINA-D1-7` Document the legacy opt-in, owner check and exclusions for removing omitted characters. (`600cfae6b`)

- `PLUGINA-D2-1` List all 17 color presets and custom in the declaration, including behavior for unknown names. (`33ea3ac87`, `8fed85419`)

- `PLUGINA-D2-2` Render each list argument option with its configured label. (`1ba25f875`)

- `PLUGINA-D3-2` Declare the four fetch log fields returned to the guest and allow absent request bodies and unknown statuses. (`33ea3ac87`, `8fed85419`)

- `PLUGINA-D3-3` Type provider callback mode as the fixed v3 literal the host supplies. (`33ea3ac87`, `8fed85419`)

- `PLUGINA-DG-3` Document signature text, base64 media data URIs and null on denied inlay permission or missing data. (`33ea3ac87`, `8fed85419`)

- `PLUGINA-DG-4` Return a DOMRect array from getClientRects and update the guest declaration and guide. (`600cfae6b`, `8fed85419`)

- `PLUGINA-DG-5` Explain that each output listener receives a fresh snapshot reflecting saves awaited by earlier listeners. (`33ea3ac87`, `8fed85419`)

- `PLUGINA-DG-6` Declare the model response object with text, cumulative stream and multiline variants and optional metadata. (`33ea3ac87`, `8fed85419`)

- `PLUGINA-DG-7` Document the legacy custom model tokenizer fallback and omit tokenizerFunc from the guest registration message without changing the caller's options. (`33ea3ac87`, `b24a47a19`, `8fed85419`)

- `PLUGINA-DG-8` Require an image filename, explain the optional assets prefix and separator rejection, and expose bytes or null. (`33ea3ac87`, `8fed85419`)

### PLUGINB

- `PLUGINB-D1-2` Recheck Custom entries after confirmation and batch deletion of reserved scalars while preserving live dictionaries. (`1ba25f875`)

- `PLUGINB-DG-1` Keep all fetch-log entries and return an empty URL for unparseable entries. (`600cfae6b`)

### SCREEN

- `SCREEN-D1-1` Distinguish a refused or rejected message-window read from a successful lookup that finds no target. Show a retry notice only while the jump owns the screen. (`ea7b14a04`)

- `SCREEN-D1-2` Restore the previous historical end by message ID before restoring the screenshot scroll offset. (`02e8dc968`)

- `SCREEN-D1-3` Document additional closed-chat openers including bookmarks, memo links, Structured Memory citations and remote sends. (`926f2f4ad`)

- `SCREEN-D2-2` Keep the remove button outside the attachment preview wait and show a localized fallback on missing or failed reads. (`02e8dc968`)

- `SCREEN-D2-3` Describe the context estimate input as the displayed chat's main composer text. (`926f2f4ad`)

- `SCREEN-D2-4` Localize screenshot progress and errors, the jump overlay, and the floating button tooltip and accessible name. (`02e8dc968`)

- `SCREEN-D3-1` Check for a newer server slice even when the screen remounts without an explicit window end. (`02e8dc968`)

- `SCREEN-DG-2` Apply vertical writing mode to the right-center latest-message label. (`02e8dc968`)

### SCRIPTS1

- `SCRIPTS1-D2-2` Use CPU budget checks to flag Lua timeouts so ordinary handler errors remain script errors. (`57eeda1c6`)

### SCRIPTS2

- `SCRIPTS2-D1-5` Key regex rows by backing identity and release the open count only when an expanded row closes or unmounts. (`43d35a425`)

- `SCRIPTS2-D1-6` Commit only safe integer orders, replacing legacy NaN or grouped order actions in place on a valid edit. (`43d35a425`)

- `SCRIPTS2-DG-1` Capture both trigger editor scroll offsets before switching views and restore them when the lists remount. (`b5b00ef78`)

- `SCRIPTS2-DG-2` Wait for resource flushing before refreshing chat rows after enabling, disabling or editing the output of a display regex. (`43d35a425`)

- `SCRIPTS2-DG-3` Require a nonblank index on the effect form before Save, preserving explicit zero, variable names and expressions. (`b5b00ef78`)

### SETTINGS1

- `SETTINGS1-D1-4` Keep WaveSpeed references between image-to-image models. Selecting a text-to-image model clears the mode, image and bytes and prevents pending saves from restoring them. (`83ff26f37`)

- `SETTINGS1-D1-6` Sort WaveSpeed models by display name, use the model ID for a missing name and skip rows without an ID. (`83ff26f37`)

- `SETTINGS1-D2-2` Count zero template tokens in the HypaV3 ratio estimate for a missing or null prompt template without changing the preset. (`85445fd07`)

- `SETTINGS1-D2-3` Describe reload as a host request and fallback as a browser-local preference. (`b4d467333`)

- `SETTINGS1-D3-1` Already fixed before this pass. Clearing a Bias weight keeps the last finite value, and normalization filters malformed rows. (`c82239f5a`)

### SETTINGS2

- `SETTINGS2-D1-3` Identify the Connections profile editor as the renderer of modelParameterItems. (`b4d467333`)

- `SETTINGS2-D1-4` Infer custom setting IDs from the registry keys and keep dynamic component props at the renderer. (`c08cb8bca`)

- `SETTINGS2-D1-5` Describe opt-in collapsible sections and the pending-jump opening rule without restricting them to particular categories. (`c08cb8bca`)

- `SETTINGS2-D3-2` Remove the stale duplicate ordering list and describe conditional visibility of prompt parameters. (`b4d467333`)

### SHELL

- `SHELL-D1-1` Focus Input consumes Space only when the composer takes focus. (`a528c34bc`)

- `SHELL-D1-2` Hotkey settings hide unused voice and webcam actions while retaining their saved bindings and the working Popup Editor action. (`a528c34bc`)

- `SHELL-D1-3` Resolve seasonal home artwork from the site root. (`971009eda`)

- `SHELL-D2-1` Home now clears Realm and playground state along with the selected character. (`a528c34bc`)

- `SHELL-D2-2` Include Spanish in first-boot browser language matching. (`80298ce9d`)

- `SHELL-D2-3` Apply Height Mode through GUI sizing on boot and local or remote changes. Normal removes the inline override. (`c31c1a17b`)

- `SHELL-D2-4` Match the mid-autumn logo to the stored Simplified Chinese locale. (`971009eda`)

- `SHELL-D3-1` Previous and next character shortcuts skip trash and archived groups while retaining the active playground character. (`a528c34bc`)

- `SHELL-DG-2` Ignore stored Compose build IDs and document explicit Git commit, date and dirty arguments for notices. Plain Caddy builds use an unknown ID and normalize on every start. (`3571d47fa`)

### SM1

- `SM1-D1-1` Documented the full prior body used for the panel diff, the 80-entry history bound and priority for the newest two edits per heading. (`237e2b51a`)

- `SM1-D1-2` The snapshot walk orders rollups by chat and rejects duplicates with ResourceValidationError before the repeated insert. (`3d8609762`)

- `SM1-D2-1` Documented facts.md as a recognized versioned Markdown file, including the newerVersion refusal. (`237e2b51a`)

- `SM1-D3-1` Corrected the core memory table list, separated optional facts and identified both health readers and all three embedded collections. (`3d8609762`)

- `SM1-DG-2` Health counts and unsupported-page lists now skip non-object sections and relationships while retaining valid siblings. (`3d8609762`)

### SM2

- `SM2-D1-3` Confirmed the merge blocker in `877244739` protects redirected relationships. Extended route coverage to a writer update with a saved target. (`877244739`, `b79535e6f`)

- `SM2-D2-3` Confirmed `877244739` blocks older reverts on both sides of a join. Extended coverage to an update of the surviving relationship. (`877244739`, `b79535e6f`)

### SM3

- `SM3-D1-1` Share adoption eligibility between the writer and the route so existing facts block adoption. (`762082ff8`)

- `SM3-D1-2` Document how retrieval uses stored facts, holders, subjects and visibility to select knowledge and secrets. (`087060d53`)

- `SM3-D1-3` Document fact hits in both search modes, relationship and entry matches on pages, and fact removal on clear. (`087060d53`)

- `SM3-D2-1` Describe facts in inheritance, restore and edits, plus the facts and relationship standings read routes. (`087060d53`)

- `SM3-D3-1` Keep live fact wording, subject, quote, grade, axes and timestamp when recording an earlier window while merging evidence and holders. (`d8a860022`)

- `SM3-D3-2` Flag a promoted section as unsupported when its only citation is retracted, retaining that citation. (`762082ff8`)

- `SM3-D3-3` Include stored fact bytes in the documented health budget for contents and batch health reads. (`087060d53`)

### SM4

- `SM4-D1-2` Show stored outcomes in detached older windows and reserve the no-outcome prompt for the newest eligible reply at the chat tail. (`f22dac9e7`)

- `SM4-D1-3` Correct the patchBatchEvents field comment to the default of 3. (`77ce0fe45`)

- `SM4-D2-1` Document free note headings and the page type's standard prose slots for create and sectionAdd. (`77ce0fe45`)

- `SM4-D3-1` Include facts in both find modes and describe their cursor order and page matches. (`77ce0fe45`)

- `SM4-D3-2` Document facts in clear, inheritance and chat files, and held candidates in clear. (`77ce0fe45`)

- `SM4-D3-3` Describe lone-surrogate handling in itemTag as a fallback for malformed input. (`77ce0fe45`)

- `SM4-DG-2` Use the shared UTF-16 clamp for owner instructions consumed by writer prompts and task fingerprints. (`eed4d4042`)

- `SM4-DG-3` Describe v3 source hashes with normalized text and speaker, and refer to the versioned input helper. (`77ce0fe45`)

### SM5

- `SM5-D1-1` Separated the panel destinations including Timeline from the tabs that sequence contents reads including Held. (`5c76f2cd8`)

- `SM5-D1-2` Corrected the Pages header to describe the read-only export button and chat revision. (`5c76f2cd8`)

### SM6

- `SM6-D1-1` Name readStructuredMemoryStoryByIds as the Timeline reader for loaded event IDs. (`1fc2e7b17`)

- `SM6-D1-2` Document facts.md and the shared revision for package, thread and fact reads in both export paths. (`1fc2e7b17`)

- `SM6-D2-1` List facts and held candidates in the clear operation and describe fact hits opening Facts in the panel guide and Timeline header. (`1fc2e7b17`)

- `SM6-D2-2` Distinguish reminders reading up to 20 named thread IDs from exports reading all threads. (`1fc2e7b17`)

- `SM6-D3-1` Report omitted events independently of the fact cap in page lookups. (`a3da12bbe`, `f8d61121d`)

- `SM6-DG-1` Preserve the original diff text or deletion when pruning removes a retained change's next snapshot. Older files still use the next snapshot or live text. (`e7d5bb1b2`)

- `SM6-DG-2` Use the localized counted chapter usage warning once per result and retain server text in the returned data. (`76291b3a6`)

- `SM6-DG-3` Localize memory read and write deadlines and share the pending-save message between chat loading and the transcript gate. (`76291b3a6`, `ce78b0e2c`)

### SRVRES1

- `SRVRES1-D1-1` Document startup recovery of interrupted rerolls, including the message, metadata and revision writes before summary rebuilding. (`976f00a93`)

- `SRVRES1-D3-1` Document character normalization as a copy with defaults and legacy TTS key removal. (`976f00a93`)

- `SRVRES1-D3-2` Name permanent trash deletion in the receipt comment and limit whole-chat edit lock checks to replacement. (`976f00a93`)

- `SRVRES1-DG-1` List memory facts and document their separate optional snapshot group. (`976f00a93`)

- `SRVRES1-DG-2` Preserve current custom chat metadata on manual and safety checkpoint loads. Leave checkpoint contents unchanged. (`ec1103f9b`)

### SRVRES2A

- `SRVRES2A-D1-1` Updated createResourceStore documentation for stamp handling, TTS migration, separate chat tables, async methods and direct plugin storage maintenance. (`9a428d03d`)

- `SRVRES2A-D1-2` Documented staged revision increments for TTS conversion and reroll recovery, and missing credentials and llmSecrets rows created at revision 1. (`9a428d03d`)

- `SRVRES2A-D1-3` The resource guide credits app middleware for no-store on every credential response, including refusals. (`9a428d03d`)

- `SRVRES2A-D2-1` Documented the TTS prefilter loading all matching character rows as one batch and the subsequent walk retaining the conversions. (`9a428d03d`)

- `SRVRES2A-D3-2` Clarified that startup reroll recovery increments the chat revision directly in SQL outside nextRevision. (`9a428d03d`)

### SRVRES2B

- `SRVRES2B-D1-1` Document generic and targeted SQL filters and their application to checkpoint pages including orphans. (`73c6fe408`)

- `SRVRES2B-D2-1` Correct the row read budget comment to cover each distinct requested metadata field and the history digest exception. (`73c6fe408`)

- `SRVRES2B-DG-1` Match messages and highlight snippets in NFC while keeping ASCII-only case folding and the original byte charge. (`ae879bc5a`)

### SYNCA

- `SYNCA-D2-1` Documented discarded chat work and the reload notice when a remote character deletion reaches the mirror. (`de683c30b`)

- `SYNCA-D3-1` Corrected the record conflict summary to cover lost replies and merges that preserve local work without a notice. (`de683c30b`)

### SYNCB

- `SYNCB-D2-1` Preserved the server's import-busy 409 as a request error so the backup dialog shows its message. (`ff3c22167`)

- `SYNCB-D2-2` Checked the database epoch on missing-record reads before translating a 404 into an absent record. (`ff3c22167`)

### SYNCC

- `SYNCC-D2-1` Used the localized generation message for character trash and restore when saving is blocked, avoiding a duplicate notice from the same flush. (`de683c30b`)

- `SYNCC-D3-1` Clarified that a deferred character list read can block chat creation or deletion while leaving the blocked chat list empty. (`de683c30b`)

### TOKCRED

- `TOKCRED-D1-1` Use the SHA-256 digest of text and model ID as the Google count LRU and in-flight key. (`df0486f9b`)

- `TOKCRED-D2-1` Limit signal-less count batches across tab scopes to four concurrent requests. Release the slot when each chunk settles. (`df0486f9b`)

- `TOKCRED-D2-2` Count locally with Gemma SentencePiece and signal an uncached fallback when the flat Google key is missing or blank. (`df0486f9b`)

- `TOKCRED-DG-1` Count supported OpenAI Chat images on user turns and Responses images on user and system turns, honoring proxy and Ollama Cloud adapter selection. (`0749ba9ef`)

### TRANSCRIPT

- `TRANSCRIPT-D1-2` Keep the explicit rendered translation choice on Chat when ChatBody remounts. (`873ffee4e`)

- `TRANSCRIPT-D2-1` Track the message ID for translation decisions and use the index only for unidentified rows. (`873ffee4e`)

- `TRANSCRIPT-DG-2` Patch held messages and expand bookmark previews during a local stream. Branch from a complete detached copy after checking revision and unsaved work. (`8d142efca`)

- `TRANSCRIPT-DG-3` Correct the guide to distinguish plain text from the display CBS pre-pass that tracks chat coordinates. (`873ffee4e`)

### TRANSL

- `TRANSL-D1-3` Resolve a pinned chat owner's edittrans scripts from its settled snapshot on both stored and rendered paths. (`717c47fb2`)

- `TRANSL-D2-2` Describe the shared composer and rendered pair cache and its eviction bound without the obsolete streaming rationale. (`955576244`)

- `TRANSL-DG-4` Keep matched Markdown emphasis together while counting sentences in bilingual prose. (`18f43bbc3`)

- `TRANSL-DG-6` Play completion audio once when a fresh rendered LLM result publishes, skipping cache hits and failures. (`e855a65f7`)

- `TRANSL-DG-7` Hide Combine Translation for LLM targets and limit No Wait and experimental Google translation to their respective providers. (`b03985379`)

- `TRANSL-DG-8` Use the Markdown style scanner for encoded translation placeholders so the search stops at an unfinished body. (`bc102b1dd`)

### UI1

- `UI1-D1-2` Opening a valid generation progress row closes Settings, the catalog and an overlay sidebar. (`000b5e505`)

- `UI1-D1-3` Read the stopped chat's effective card. A pinned limit is read-only, an inherited limit opens global settings, and Manage opens chat lore for pinned cards. (`9f8c512f9`)

- `UI1-D1-4` Remove obsolete alert z-index values from all three dialog headers while retaining the stacking order. (`000b5e505`)

- `UI1-D2-1` Ignore a dismissed or out-of-range folder color selection. (`000b5e505`)

- `UI1-D2-3` Use the same default suggestion prompt for separate-turn submodels as for the combined transcript. (`000b5e505`)

- `UI1-DG-1` Render each bookmark ID once in its first position without rewriting the imported list. (`000b5e505`)

- `UI1-DG-2` Keep detached previews through patches and revalidate them after a new window arrives. Show plain bookmark text while its message index is unknown. (`11d2ba22a`, `3416cc959`)

- `UI1-DG-4` Keep the host busy for queued saves and page-close holds, and retry an update when an unload warning cancels navigation. (`19fc57a2a`, `7d52f3d5e`)

### UI2

- `UI2-D1-3` Recompute the selected display language when creator notes change. (`dc24ba961`)

- `UI2-D2-3` Confirmed the existing editor reset from `7f4fc2f5f` and added direct regression coverage. (`7f4fc2f5f`, `dc24ba961`)

- `UI2-D3-1` Skip blank translation tabs and fall back to the first available translation when preferred languages and free text are blank. (`dc24ba961`)

- `UI2-DG-1` Leave an absent select value unselected without initializing its record on mount. (`bd3167215`)

- `UI2-DG-2` Use pointer events for mouse and touch holds and consume the release click after activation. (`8348e52a2`)

- `UI2-DG-3` Render registered hamburger actions with their names and optional icons on the scrollable menu sidebar. (`1208d12dd`)

- `UI2-DG-4` Use the same dark fallback for unknown scheme types across native controls, prose and built-in text themes. (`ed48abe8b`)
