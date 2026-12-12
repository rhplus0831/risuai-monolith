# Test-only review and independent follow-up

On 2026-12-12 the final 121 entries from the [original dead-code audit](static-audit-2026-12-10/dead-code.md) were checked against callers at `d1fa9de88`. Test-only describes how product code appeared to be used at the time of the audit. Some entries include several symbols or a public route. A single change can address multiple IDs.

| Review of test-only records  | Count |
| ---------------------------- | ----: |
| Removed from the product     |    94 |
| Moved to test code           |     9 |
| Narrowed to necessary access |     6 |
| Already addressed            |     0 |
| Retained                     |    12 |
| Total                        |   121 |

A separate review of the [previous batch](performance-cleanup-2026-12-12.md) found further improvements for 10 of the 12 partial or retained entries. The other 2 keep the existing behavior. Each entry below identifies the original change where applicable. A commit on a retained entry can cover tests, documentation or removal of a related caller.

## Verification and limits

Measurements use synthetic local inputs. Test runs for individual changes overlap. Performance improvements apply to the measured workloads. See the [manual checks](../../../backlog/manual-checks.md) for separate device and provider coverage.

- The old Responses filter no longer drops an explicitly configured `__lastOutput` parameter. The application no longer generates this private field.
- The test-only count includes public HTTP options that a normal tab does not currently select. Compatible callers can continue using the documented options. Lifecycle tests still require access to some cleanup operations.
- Restarting clears the in-process token cache. A longer conversation can still exceed it. Large diagnostic reads and atomic history deletions still perform synchronous SQLite work.

## Removed from the product

- `ASSETS-E1-8` Removed the six lifecycle test members and unused scan and sweep timings. Kept private write baselines, selected-row counts and inter-batch yields. (`6db61ab14`)

- `BACKUPHUB-E1-2` Removed hasAsset and the duplicate asset split and count from the database builder. (`98e201ce4`)

- `BACKUPHUB-E1-3` Replaced the database-only decoder with decodeUpstreamSave in tests and checkBinCompat, preserving SaveKV omission. (`98e201ce4`)

- `BACKUPHUB-E3-1` Removed the streaming writer return after a0244fc92 dropped the stage size. Kept its compressed byte cap. (`98e201ce4`)

- `BACKUPHUB-E3-2` Removed unused failure reasons and last-failure tracking. The archive plan passes ignored asset names directly. (`98e201ce4`)

- `CBS2-E1-12` Dropped the two transform client revision re-exports and boot stubs. Tests now change arguments via the plugin API while production writers still import pluginArgumentRevision. (`75de63f90`)

- `CHARS1-E1-5` Removed encodeRPackInPlace and exercised borrowed views through encodeRPack while retaining the server in-place decoder. (`2749b43f9`)

- `CHARS2-E1-7` Removed the browser getModuleTriggers and stale mocks. Verified embedded triggers through getModules and the server moduleTriggers resolver. (`2749b43f9`)

- `CHARS2-E1-8` Removed isCharacterFavorite and asserted the full live UI favorites list after each toggle. (`2749b43f9`)

- `CHATSTORE1-E1-4` Removed saying from the memo preview type and result. Stored messages retain their speaker field. (`ef23e3312`, `fcdfbd8d6`)

- `CHATSTORE2-E1-7` Removed test queries, ownerless streaming, baseline copy input and inactive bulk load options. Tests observe live queue, pins, streams and cache methods without runtime counters. (`d50959ac6`, `5074526ec`, `fcdfbd8d6`)

- `DIAG1-E1-7` Removed request history prune overrides, setLimits and storageMetrics. Tests use the app's configured row cap, pruneNow, reopening for byte caps and direct SQLite or WAL measurements. (`3cb52997b`, `bacc4c09b`)

- `DIAG1-E1-8` Restricted begin to admission metadata. Tests now use setPrompt and describe like historyObserver and cover serialization failures at the request layer. (`bacc4c09b`)

- `DRAFT-E1-3` Removed the separate journal removal and array-returning write overload. A test helper reads per-entry outcomes from the production batch writer. (`74cf91928`)

- `GEN1-E1-8` Removed GenerationReceipts.degraded and verified persistence and fallback through diagnostics and disk reads. (`f34e10b83`)

- `GEN1-E3-1` Restricted runner emits to reply, stage, retry, meter and terminal reports. Removed raw resource injection and its tail branch. (`c6e40c523`)

- `GEN2-E1-6` Removed the per-job loop and record revision map. DisplayScope alone requires the transform map. Job refreshes keep their live character revisions. (`5cd73f4c4`)

- `GEN2-E2-5` Removed the unused characters option from loadJobScope. Extra target sources now have coverage through the display loader. (`5cd73f4c4`)

- `GEN2-E3-3` Required memoryJob, structuredMemory and vectorInput in assembly. Removed the raw fallback and jobless branches while preserving jobs without background tasks. (`1902fd799`)

- `GEN2-EG-3` Made CommandHost private and required the job history view for /comment, /cut and /del. Updated all three test hosts. (`4870ae794`)

- `GEN2-EG-4` Required the initiating trigger grant and nesting depth on every server command. The trigger fixture now dispatches the executor directly. (`4870ae794`)

- `GEN3-E1-6` Removed the unused top-level progress frame. Transport and buffer tests now send stages, retries and notices. (`c6e40c523`)

- `GEN3-E1-7` Removed the trigger runtime's redundant allowlist exports. The test now imports both lists directly from shared/triggers.ts. (`eb70e7c51`)

- `GEN3-E1-8` Removed four unsent alert kinds and their server and tab routing. Retired the deferred cross-job clear issue. (`c6e40c523`)

- `GEN3-E2-3` Derived callback names from their payloads and removed editdisplay dispatch. Preserved hook registration for OOC and display transforms. (`c6e40c523`)

- `GEN3-E2-4` Removed string cache stats and per-lookup counters. Tests observe real reads and writes and check byte limits by eviction. (`eb70e7c51`)

- `GLOBALAPI-E1-11` Removed PerformanceDebugger, toggleFullscreen, trimNonLatin, getUserIconProtrait and matching mock entries. (`27e16eba7`)

- `GLOBALAPI-E1-12` Removed alertErrorWait and wait2 from the queue, UI, typed mock, stale lorebook example and headless host. (`ceea1ba3f`)

- `GLOBALAPI-E1-13` Removed alertSelectChar, its eager icon picker and mock alongside the job question in GEN3-E1-8. (`ceea1ba3f`)

- `GLOBALAPI-E2-1` Removed five unused fetchNative options, the proxy branch and the timeout stream wrapper. Kept MCP log suppression and the buffered risuFetch contract. (`240eb639e`)

- `HISTORY-E1-2` Removed the duplicate store reader, composer, query and read types. Tests consume openCapture preflight and download JSON, with the envelope type in fixtures. (`2a77c4d06`)

- `HISTORY-E1-3` Removed lastPass() from the store and read the saved result through status() in tests. (`2a77c4d06`)

- `HISTORY-E2-1` Removed the successful examine payload, memo reparse and page counter. Tests read persisted summaries, pages and byte totals. (`2a77c4d06`)

- `HOST-E1-5` Removed the boolean push upsert alias and moved all 29 test calls to register. (`87b94a81a`)

- `LIVE-E1-5` Removed eventSockets.size and checked active sockets through shutdown closes, heartbeat timers and admission outcomes. (`0a2ddc3ee`)

- `LLM1-E1-8` Removed the obsolete Responses filter for `__lastOutput`. Explicit custom settings for this key now reach providers. (`cd961ea32`)

- `LLM3-E2-1` Removed tab output escaping, forced streaming override and stream buffering. Preserved prompt decoding and server job escaping. (`1dbeca4e4`)

- `LLM3-E3-1` Removed the transport's second chat binding lookup. The dispatcher supplies a checked context with both chat and IDs. (`1dbeca4e4`)

- `LOREOOC-E2-3` Removed the duplicate anchor from earlier and current panel views while preserving stored segment and exchange anchors. (`5b54b827d`)

- `MCP-E1-11` Removed prompt listing, its type and cache, and the custom transport. Tool pagination keeps all four limit and recovery cases. (`214d9ad9f`)

- `MCP-E2-4` Removed the constructor option and seeded the existing client field with synthetic data in stream fixtures. (`214d9ad9f`)

- `MEDIA-E1-13` Removed both server embedding key overrides and the V2 single-query wrapper. Tests use job keys and batch ranking. (`f34bef21b`)

- `MEDIA-E1-14` Removed VectorCache.clear and stats. Tests invalidate through sync and inspect committed rows through read-only SQLite. (`f34bef21b`)

- `MEM2-E1-6` Removed HypaV3Data.modalSettings, DisplayMode and DISPLAY_MODE. Test fixtures still exercise unknown stored fields without unsafe casts. (`2249f87dd`)

- `MEM2-E3-2` Removed three unused batch totals and their extra array scan. Kept ordered task results for summaries and embeddings. (`ff62aca13`)

- `NETJOBS-E1-5` Removed savedGenerationJobs and its mock. Tests inspect persisted chat keys and use savedGenerationJobIds like recovery and handoff. (`fed87c106`)

- `NETJOBS-E1-6` Removed completionReleasesSettled. Tests now wait on hostBusy, the signal used by RemoteHostScreen for its idle indicator. (`92d72d5eb`)

- `NETJOBS-E1-7` Removed resetServerUpdateNotice and the client build override. Tests load isolated bundle builds and clear the banner with a matching server build. (`96e251104`)

- `NETJOBS-E1-8` Replaced handoffOffers and the underlying writable store with a private map. Feed tests observe chat lookups on worker opt-in. (`96973b0a5`)

- `NETJOBS-E3-1` Removed the follow opened promise and role getter. The command lifecycle owns the role type and the transport retains viewing for callbacks. (`fed87c106`)

- `PERSIST2-E1-7` Removed insertCharacterRecord and switched all nine test consumers to the batch insertion path. (`2168a6556`)

- `PERSIST2-E1-8` Removed updatePersona and corrected the refusal message and Lua comment. Tests now use editor record writes and setPersonas. (`36c095f70`)

- `PERSIST2-E1-9` Removed setPlugins and tested list validation through the full plugin API and installation through upsertPlugin. Resource sync keeps its argument revision hook. (`36c095f70`)

- `PERSIST2-E1-10` Removed changeToModelPreset and switched fixtures to selectModelPreset. (`1db5afd22`)

- `PERSIST2-E1-11` Removed selectCharacterAt and selected fixture characters by ID. Updated the archived group guide. (`d8d6c9a60`)

- `PERSIST2-E1-12` Removed activeSubProfile, editedSubProfile and editedModelPresetRecord. Tests use profileForSlot, tabSelectionIds and the settings writer. (`1db5afd22`)

- `PERSIST2-E3-1` Removed JSON and return export modes and unused return data. The preset list downloads .risup files by ID. (`1db5afd22`)

- `PIPE1-E1-5` Removed invalidateInlayCaches and its boot mock. Tests use seedInlays, noteRemoteInlay and reconcileInlays. (`38e246394`)

- `PIPE1-E2-3` Removed renderer metadata re-exports, made TemplateEffect local and imported metadata directly in the server tests. (`74f6c56ad`)

- `PIPE2-E1-6` Unified all three composers on one handler requiring the resolved device mode. Legacy sendWithEnter stays in resolveSendKeyMode. (`027c68b68`)

- `PIPE2-E1-7` Dropped reconciled and callerErrorFollow from results and restricted followJobToEnd options to ticket. Only runServerJob assigns lore and OOC reporting. (`c3512754a`)

- `PLUGINA-E1-6` Removed the v3 provider store re-export and three stale mocks. Lifecycle and preset tests now import providerMeta directly. (`eb8c27b48`)

- `PLUGINB-E1-7` Removed detachedChatCacheSize. Tests now check every retained chat ID across eviction and all 64 structured cache hits before projection growth. (`393a93102`)

- `SCREEN-E1-5` Removed messageJumpWindow and the expanding window path. Jump tests now use the required target preparation and bounded mounting callbacks. (`31d4fd474`)

- `SCREEN-E1-6` Removed screenshotRowSelector and tested selection and deselection of an imported #-1 id alongside the greeting. (`31d4fd474`)

- `SCRIPTS1-E1-5` Removed unused identity objects from Lua and regex tasks and host contexts. The smoke check now verifies host access. (`71e4727e8`)

- `SCRIPTS1-E1-6` Dropped collectStreamText from LuaBindingServices and both test stubs. Kept Lua's local collector for LLMMain and axLLMMain. (`4870ae794`)

- `SCRIPTS1-E1-7` Removed reset from the job cache. The test now verifies that two runs keep independent entries after eviction. (`eb70e7c51`)

- `SCRIPTS1-E2-4` The regex engine returns text and requires immediate effect delivery. Only the test fixture records a list of effects. (`eb70e7c51`)

- `SETTINGS2-E1-2` Removed unused color and accordion registry types, wrappers and options. Kept Display's color editor and collapsible settings sections. (`57dda73a5`)

- `SETTINGS2-E1-6` Removed the unused query filter from getFullSettingsData and tested context overrides through searchSettings. (`57dda73a5`)

- `SM2-E3-1` Removed group nickname seeds and the unused lore scans from held candidate matching and rebuild swaps. New pages still receive lore aliases. (`de21b2219`, `07665d50f`)

- `SM5-E1-4` Removed the component reset export. Pages and its fixture now use the in-memory compaction acknowledgement beside other Pages state. (`c50e5b1e6`)

- `SM6-E1-4` Removed the whole-story client reader. Timeline reads loaded event IDs at its coverage revision. (`fb9a38871`)

- `SM6-E2-3` Consolidated fact reads into one revision-required client function without ID selection or unpinned retries. (`fb9a38871`)

- `SRVBACKUP-E1-3` Replaced recursive staging byte counts with a bounded set of paths for retry. (`9d74d1901`)

- `SRVBACKUP-E1-4` Removed the export staging full getter. Prepare still checks closed and counts waiting exports plus running prepares. (`3be2bf420`)

- `SRVRES1-E1-8` Removed the checkpoint table floor reader and its redundant prepared statement. (`abc1f2187`)

- `SRVRES1-E1-9` Removed countChatOperations and checked prepared operations directly. Added a mixed batch at the HTTP limit plus one. (`abc1f2187`)

- `SRVRES2A-E1-6` Removed the in-memory checkpoint collector, snapshot checkpoint field and duplicate page hash set. Upstream export still counts checkpoints and native restore validates and stages their contents. (`ba6d205c9`)

- `SRVRES2B-E1-3` Removed standalone consent writes. Uninstall now requires the revision and storage choice already supplied by the route. Restart tests seed pending rows in closed SQLite fixtures. (`3abb0bc6b`)

- `SRVRES2B-E1-4` Removed the orphan pruning shortcut. The test runs the data health repair action in a store transaction and checks the installed namespace survives. (`3abb0bc6b`)

- `SRVRES2B-E1-5` Removed both store metrics wrappers and the unused SQLite storageMetrics helper. Tests read vacuumMetrics on read-only fixture connections and inspect the WAL directly. (`3cb52997b`, `bacc4c09b`, `bb5af3b7e`)

- `SRVRES2B-E1-6` Removed the store readFloor wrapper. Four assertions now inspect committed SQLite rows through read-only fixture connections. (`abc1f2187`)

- `SRVRES2B-E1-7` Removed standalone checkpoint pruning. Tests use applyChanges and the same transaction-bound prune as checkpointService. (`abc1f2187`)

- `SRVRES2B-E1-8` Removed the standalone chapter copy method. The test uses memory.write with the same copyChaptersFromChatId option as the inheritance route. (`870f944dc`)

- `SRVRES2B-E1-9` Removed the resource store applyBatch wrapper and migrated all 47 test calls to applyChanges with the same operations and ordered results. (`968de5311`)

- `SYNCA-E1-6` Removed clearBootCache and made the IndexedDB clear require a generation, including null for absent or invalid metadata. (`7cd0ce8a3`)

- `SYNCA-E1-7` Removed whenBootCacheSettled and the shared promise. Both reload fixtures await the real scheduled commit for their page. (`7cd0ce8a3`)

- `TOKCRED-E1-6` Removed maskLlmSecrets and MaskedLlmSecrets. The 13 client and server test files now call maskSecrets with the llmSecrets kind directly. (`736da6520`)

- `TOKCRED-E1-7` Removed CredentialSlot.defaultDescription and its builder. Slot tests check the routing identity and accepted types across model exceptions and NanoGPT formats. (`3c727e2d9`)

- `TOKCRED-E1-8` Removed TokenCountCache.stats and kept the startup count. Tests inspect temporary SQLite files through a read-only connection. (`377c8ad61`)

- `TOKCRED-E1-10` Removed worker load requests and empty replies. Only the in-thread set retains explicit load for loadAll.ts. (`377c8ad61`)

- `UI1-E2-4` Removed the unused trash option from catalog sorting and counting. GridCatalog still builds Trash separately for deleted characters and archived groups. (`c6bc9efa3`)

## Moved into tests

- `CBS2-E1-10` Moved the full Int16 distance reference to assetFuzzy.test and removed four stale mocks. Asset and prefix searches still use boundedDistance. (`75de63f90`)

- `CHARS2-E1-9` Replaced PngChunk.read and the unused reader CRC option with independent export fixture checks for PNG text, duplicate keys and CRCs. (`2749b43f9`)

- `MEM1-E1-8` Moved browser fixture accounting into tests and deleted both duplicate execution loops. Jobs, tasks and fixtures now use the checkpoint executor. (`ca3744d0e`)

- `PERSIST2-E1-6` Moved takeRecordFields to storage tests and replaced both root maps with shared field definitions. Simple fixtures now initialize records directly. (`2168a6556`)

- `PIPE2-E1-8` Moved stage cleanup to a test helper that calls dropJobStage for staged jobs and independent retry counts. (`027c68b68`)

- `SCRIPTS1-E2-3` Moved pool warmup to concurrent regex probes in tests. Removed readiness waiters and eager replacement. Worker engine preparation remains. (`71e4727e8`)

- `SRVRES2B-E1-10` Moved snapshot inspection from the store to a shared test helper that calls the production export reader with the fixture registry. Removed disposable reader stores. (`ba6d205c9`)

- `SYNCB-E1-4` Moved chats=1 requests into StoreBackedServer.readAllWithChats. The tab requests plain kinds or summaries with orders on boot fallback. (`cd8ea5b1b`)

- `TOKCRED-E1-9` Moved prompt totals into the assembly test harness and removed the unused countThoughts option. Product callers count single messages. (`377c8ad61`)

## Narrowed to necessary access

- `HISTORY-E1-6` Removed the unused characterId option from the client lineage list. Preserved the documented GET chats query and store filter. (`2a77c4d06`)

- `LIVE-E3-1` Removed the extra count eviction pass and previousId check for oversized lists. Retained previousId for byte trimming because both stores now switch through selectCandidateChange. (`d0ea9e105`)

- `LLM2-E1-11` Replaced liveIds with liveCount for all 59 lifecycle checks across five files. The count still observes actual registry removal. (`f6be61711`)

- `PIPE1-EG-1` Removed the unreachable MKV upload option and duplicate media cases. The composer now uses the null result for unsupported files. (`38e246394`)

- `SM6-E1-3` Made all four Markdown renderers and the path helper private. Kept the documented versioned ZIP builder for format compatibility. The panel offers import only. (`89e728aeb`)

- `SRVRES2B-E2-2` Removed store.list and reused projected readKinds for GET /api/resources/:kind while preserving epoch and items. (`40ac9e5f4`)

## Retained for compatibility or verification

- `CBS2-E1-11` Kept resetCssImportTrustState to clear private prompts and dismissals while preserving approvals and both warm caches. Changing grants invalidates scoped CSS and changes the finished-row cache key. (`75de63f90`)

- `DIAG1-E1-9` Kept status on the documented request list route and its typed client. The viewer currently omits the optional filter. (`6b4c24998`)

- `DIAG1-E2-2` Kept the documented limit parameter on both list endpoints and typed clients. Both viewers use the default page size. (`6b4c24998`)

- `GEN2-E2-6` Preserved confirmedThrough as the newest confirmed reply in the stored ContextReport, also returned by preview and serialized by chat export. (`1902fd799`)

- `LIVE-E1-4` Retained stopEventFeed for isolated teardown of the socket, resume subscription, retries and pending rerolls.

- `PIPE2-E3-2` Kept and documented the required remote outcome. A host omitting it would cause existing senders to treat even a completed job as uncertain. (`c3512754a`)

- `SM3-E3-2` Preserved the documented sceneBudget=1 response for older clients that request the saved record with its charge. Pages uses sceneBudget=only.

- `SM6-EG-2` Preserved the documented positional cursor on bare GET /story and removed its unused tab client. (`fb9a38871`)

- `SM6-EG-3` Preserved the documented GET /facts?ids= contract for up to 20 IDs and removed the unused tab option. (`fb9a38871`)

- `SRVRES2B-E2-1` Kept the documented chats=1 HTTP response with messages, orders and streaming locks. Whole chats and summaries now share order decoding. (`40ac9e5f4`)

- `SYNCC-E1-3` Retained stopResourceSync to detach page listeners, cancel timers and abort reads without triggering restore or reload.

- `TOKCRED-E1-5` Kept the externally callable google-count-tokens operation because auxOps.ts explicitly retained its JSON contract after tab counting moved to the server. (`10e679517`)

## Independent follow-up

- `CHATSTORE2-E1-5` **Further improvement.** Reuse the last live reply’s packed UUID on retirement. Retain one exact ID per generation for the tab lifetime because late job events, feed snapshots and reads can still name it. 10,000 sequential replies with 100 checks each required 10,000 conversions instead of 20,000. Retained size stays linear. All 230 focused tests passed. Removing the interleaved fallback let a late reply overwrite its successor in resourceSyncHydration.generation. Earlier work in `ae3ce0655`. (`dfedd6aa1`)

- `DIAG1-E1-6` **Further improvement.** Compacted the paired request and job indexes using rowid paging and excluding missing keys. Retained the four single-ID indexes because removing them caused scans or temporary sorts on supported routes. With 10,000 jobs and 10,000 requests including 5,000 without chat references, paired entries fell from 20,000 to 15,000. All 40 list plans avoided temporary sorts. 128 tests passed including serverPerfH1 upgrade and paging checks. Earlier work in `8cb0f20bb`. (`c8f3b2cb7`)

- `DIAG1-EG-1` **Further improvement.** Decode large UTF-8 payloads as each exchange drains, release consumed exchanges and skip single-chunk compression copies. SQLite still reads one synchronous snapshot to preserve deletion consistency. Small exchanges retain ordinary fields to avoid accessor overhead. 261 tests passed. For 32 synthetic 2 MiB bodies median initial read fell from 504 to 115 ms in Korean and 170 to 112 ms in ASCII. All three encoding hashes matched. Raw Korean snapshots can use more memory initially and total ASCII times varied. A separate 32 MiB Hangul sample retained about 32 MiB before draining compared with 21 MiB previously. Reading and serializing 32 small exchanges took 127 microseconds after restoring plain fields, down from 235 in the intermediate version. Earlier work in `d381ca607`, `8cb0f20bb`. (`2f75c70d3`, `2e89f2cc8`)

- `DIAG1-EG-2` **Retained.** Keep the atomic child-first delete with foreign keys enabled. Replacing the database would need to preserve active WAL readers and both cursor sequences. Overflow pages still take synchronous work. Five 36 MiB legacy inline-prompt runs cut read calls from 48,163 to 18,796 versus the earlier cascade. Reordering and larger caches gave no consistent gain. Verified WAL snapshots and old cursors. All 134 history, route, share and viewer tests passed. Earlier work in `948577fae`.

- `HISTORY-E3-2` **Further improvement.** Stream disconnected lineages, skip character lookups and reuse the unreferenced page hashes for byte counts and deletion. One synchronous transaction preserves rollback. For 512 captures and 4096 refs the removal SQL fell from 273724 to 256783 SQLite 3.46.1 VM steps. A failed final lookup preserved all 2048 lineages. Both regression checks failed before the fix and 147 focused tests passed. Earlier work in `4d5062055`. (`61b2e87dc`)

- `MCP-E1-2` **Retained.** Keep immediate server recovery. JobToolState reuses each ordered set and the registry shares pending handshakes. A failure cooldown would hide recovery on the next job. mcp.jobTools.test.ts verifies two overlapping jobs share one failed initialize. A synthetic run with three identical module URLs and two listings per job counted three initializes over three offline jobs and recovered on job four. Earlier work in `8106aa7df`.

- `MCP-E1-3` **Further improvement.** Deduplicate exact identifiers in first-seen order for each tab discovery. Distinct requests still retry immediately to allow recovery. mcpLeases.test.ts reduced three failed handshakes to one and verified routing after recovery. A scripted fetch confirmed one initialize for two overlapping discoveries and a fresh attempt on the next. 102 focused tests passed. Earlier work in `616f984c6`. (`f2303c412`)

- `MCP-E1-6` **Further improvement.** Tab listings and calls lease ready remotes before the first module waits, preserving dispatch order and immediate retirement after the last lease. A cancelled wait now releases those leases even if another caller still needs a shared prompt. A gated synthetic transport cut requests to the later server from 6 to 3 during pruning. Idle A to B to A still sent 6 because idle clients retire. All 308 focused tests passed including release on cancellation. Three tests failed when cancellation had to wait for the shared import or prompt. Earlier work in `616f984c6`. (`dddca23a6`, `5650ad3cf`)

- `PLUGINB-E2-2` **Further improvement.** Reuse the hook digest when name, script and language match across a full reload. Public reload semantics and pending permission resets still require fresh sandboxes. Disabling one of three plugins cut digest calls from 2 to 0 while all six main and chat guests terminated. Source and language changes rehashed. 175 tests passed across eight suites. Earlier work in `21b267acb`. (`71a5b48bd`)

- `SCRIPTS1-E2-1` **Further improvement.** Reuse queued Lua metadata only when the stored field delta matches exactly. Keep each live write and publication before the synchronous worker reply. With an existing variable map and a 9500-character memo, 20 host setters cut full metadata parses in the job scope from 20 to 0 and still emitted 20 updates. Normalized values fall back to stored metadata. 184 tests passed. Earlier work in `685e3ed41`. (`280e9977b`)

- `TOKCRED-E1-1` **Further improvement.** Track full passes from the first reuse after eviction to protect ordered scans while shorter histories can take over. 103 tests passed. Third scans fell from 202 to 101 synthetic Google requests at 1,600 texts and 3,000 to 1,510 at 3,000. Shrinking 1,800 to 1,500 reached zero on the third shorter scan. The process-local cache still misses on restart and missed all 12,000 in a larger scan. Compared with the first revision, a sweep of 336 synthetic workloads found four mixed or rotating cases that added one or two requests over six scans. Earlier work in `f023cf114`. (`3288208b8`, `eb301c60e`)

- `SM6-EG-1` **Further improvement.** Preserved documented direction and limit queries and replaced the separate full-list story path with one indexed reader for positional, windowed and selected reads. Timeline requests IDs. A one-event bare read at cursor 40 materialized at most 2 metadata rows instead of 64. SQLite still walks the offset. 272 focused tests passed and mutations broke the window cursor and selected limit checks. Earlier work in `a4309b6ee`. (`9b49994b9`)
