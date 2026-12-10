# Static audit 2026-12-10: dead code

Part of the [whole-source static audit of 2026-12-10](../static-audit-2026-12-10.md), read at `5edeaf603`. The report explains the IDs, the ratings, the verdicts, the lines of an entry and what the lists do not cover. Entries are grouped by cut (the owning guides are in the heading) and sorted by rating. The first line of an entry is the ID, the rating after the check, the verdict and who gave it, the location, and the layers. The second line is the finder's own title, written before the check. This file holds the 284 kept dead-code findings. An Opus verifier repeated the reference checks of each one. The evidence line is the verifier's reason; it also names references the finder missed. Nothing was deleted.

## ASSETS (assets)

7 kept: 3 safe-to-delete, 1 test-only, 3 owner-decision.

- **`ASSETS-E1-6`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/assetLifecycle.ts:1784` · server
  - The lifecycle's metrics and clockOffsetMs getters are read by nothing
  - Trigger: None in product or tests: rg for .metrics/.clockOffsetMs/"metrics" across server, src, shared, util, e2e (with --no-ignore-dot) finds no reader of either getter; only the like-named option is read.
  - Evidence: Reran rg across the repo, vendored payloads included: no .metrics or .clockOffsetMs read on a lifecycle (only option fields, HypaV3 metrics). Also checked destructuring, string keys, context serialization and plugin API: no hits. git log -G finds no reader ever. let metrics (:532) is read only by the getter.
- **`ASSETS-E2-2`** · safe-to-delete · confirmed (Opus verifier) · `server/src/http/assetThumbnails.ts:399` · server
  - The thumbnail service exposes evictCache, which nothing outside the file calls
  - Trigger: None; rg for evictCache finds only the local function, its two internal calls, and this member. Sibling of ASSETS-E1-6.
  - Evidence: rg --no-ignore-dot evictCache: only assetThumbnails.ts:224,347,399,512. Routes use get/removeKey, app sweep, tests cacheStats/get/sweep; no mock or docs name it. Only the returned member (:399) is dead; the function stays.
- **`ASSETS-E2-3`** · safe-to-delete · confirmed (Opus verifier) · `server/src/http/assetThumbnails.ts:402` · server
  - The thumbnail service's { kind: "missing" } result is unreachable: both callers check stat.isFile() on the same stat first
  - Trigger: None; storage.ts:709-713 and routes/assetLifecycle.ts:100-101 return 404 for a non-file before calling get with that stat, so get's check and the callers' missing branches (storage.ts:759, assetLifecycle.ts:103) never run.
  - Evidence: Only missing return is assetThumbnails.ts:403, before the flight; generate/publish never return it. Both callers check isFile() on the same stat first (routes/assetLifecycle.ts:101, storage.ts:709-712); tests pass file stats. Caller branches unreachable.
- **`ASSETS-E1-8`** · test-only · confirmed (Opus verifier) · `server/src/data/assetLifecycle.ts:1772` · server
  - lastAutoSweep, tick, wallNow, monoNow, runIdentity and sweepMetrics on the lifecycle are read only by tests
  - Trigger: None in production: only storageGc.test.ts, assetLifecycle.test.ts and app.test.ts read these members; production still times every sweep batch solely to fill sweepMetrics.
  - Evidence: Product reads only previewable/closed/sweep/report/version/running/scan/start/beginShutdown/close; the six members appear only in storageGc, assetLifecycle and app tests. Side note: stats.batches also gates yields (:1680, :1684), not only sweepMetrics.
- **`ASSETS-E1-7`** · owner-decision · confirmed (Opus verifier) · `server/src/data/assetLifecycle.ts:1191` · server
  - Every scan writes a runs ledger row that no product code or test reads
  - Trigger: Any scan (daily tick or POST /api/assets/scan) inserts and prunes a runs row with JSON metrics; no SELECT from runs exists anywhere and the support share omits the ledger.
  - Evidence: record (:1190-1204) inserts and prunes runs on every scan; rg finds no SELECT from runs in product, tests, util, diagnostics. Report is in memory, never rebuilt from runs. Plan D4 remnant; header :56-57 advertises it, so drop-vs-surface is the owner's call.
- **`ASSETS-E2-4`** · owner-decision · confirmed (Opus verifier) · `shared/assetLifecycle.ts:80` · client/server/shared
  - The sweep's dry-run mode has no first-party caller: the tab and the scheduled tick always send dryRun false; only tests use true
  - Trigger: Only tests (7 calls) or a hand-written POST /api/assets/sweep with dryRun true reach the eight dryRun branches in sweep; assetLifecycleClient.ts:64 hard-codes false since 967cc5be1.
  - Evidence: First-party senders hard-code dryRun:false (assetLifecycleClient.ts:64, assetLifecycle.ts:1741); true only in 7 server tests. Route contract (:41-43) keeps it live. No runtime cost; removal rewrites tests, so small gain.
- **`ASSETS-E2-5`** · owner-decision · confirmed, narrower (Opus verifier) · verifier's rating note: owner-decision (not recommended) · `server/src/data/assetLifecycle.ts:489` · server
  - Ledger columns unreferenced.bytes (read only by a test) and snapshotIndexed.indexedAt (read by nothing) are written; each complete scan rewrites every existing unreferenced row's bytes
  - Trigger: Any complete scan (daily or Scan button): classify upserts every unreferenced file with ON CONFLICT DO UPDATE SET bytes, rewriting every stamped row in the synchronous final turn for a column no product code selects.
  - Evidence: Columns unread by product (:481-487; bytes only test :100). But no per-scan rewrite: an unchanged upsert row is byte-identical and SQLite btreeOverwriteContent skips the page write. Documented at :56-60; dropping NOT NULL columns costs more than it saves.

## BACKUPHUB (backup-sync-hub)

7 kept: 3 safe-to-delete, 4 test-only.

- **`BACKUPHUB-E1-1`** · safe-to-delete · confirmed (Opus verifier) · `shared/upstreamExportReport.ts:21` · client/shared
  - Export report code translator-steps-flattened is declared and translated (en.ts:1951, ko.ts:2440) but has never been emitted
  - Trigger: None: no server code emits it (git log -S on exportDatabase.ts is empty since adc90f97d). Lossy translator presets are reported only as excluded 'translator-steps' (exportDatabase.ts:905), so the label is unreachable.
  - Evidence: No emitter: every report.converted writer in exportDatabase.ts (10 calls) names another code; translator loss goes to excluded translator-steps at :905; git log -S on server/ is empty. Only the declaration and en/ko labels remain; remove them together.
- **`BACKUPHUB-E1-4`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/upstream/importCharacters.ts:94` · server
  - ConvertedCharacters.ids is returned (:241) but its only consumer never reads it
  - Trigger: convertCharacters has one caller, importDatabase.ts:221 (library). It reads only library.characters, .renamed and .chats (:256, :261, :314, :332). No test calls convertCharacters directly.
  - Evidence: Only caller importDatabase.ts:221 reads library.characters/.renamed/.chats (:256,261,314,332) and builds its own id set at :255; no test imports importCharacters.ts. Only the returned field at :94/:241 is dead; the local set stays.
- **`BACKUPHUB-E2-2`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/upstream/importDatabase.ts:531` · server
  - CredentialRegistry.add returns a created flag that none of its four callers reads
  - Trigger: None (dead field). The four call sites (importCharacters.ts:206, importDatabase.ts:605, :864, :871) read .id or discard the result; createCredentialRegistry is not exported and no test reaches the flag.
  - Evidence: importDatabase.ts:531/546/552. All four callers read .id or drop the result (importCharacters.ts:207, importDatabase.ts:606,865,871). createCredentialRegistry is not exported, and no test, doc, string key, or plugin API reaches the registry. The rerun rg checks are empty.
- **`BACKUPHUB-E1-2`** · test-only · confirmed (Opus verifier) · `server/src/data/upstream/exportDatabase.ts:514` · server
  - UpstreamExportOptions.hasAsset and the missing-asset split in buildUpstreamDatabase are reached only by tests; the route repeats the split and overwrites counts.assets
  - Trigger: The only product caller, exportStage.ts:40, never passes hasAsset, so :514 always pushes to assetKeys. backupsUpstreamExport.ts:358-363 classifies missing assets against the disk and :383 overwrites the count set at exportDatabase.ts:533.
  - Evidence: Sole caller exportStage.ts:40 passes the parsed request (backupsUpstreamExport.ts:225-249, no hasAsset; workerData cannot carry functions). Route re-splits at :359-363 and overwrites counts.assets at :383. Only upstreamExport.test.ts:832,903 pass hasAsset.
- **`BACKUPHUB-E1-3`** · test-only · confirmed (Opus verifier) · `server/src/data/upstream/risuSave.ts:182` · server
  - decodeUpstreamDatabase has no product caller; only tests, a perf test and util/upstream/checkBinCompat.mjs use it
  - Trigger: The product import decodes with decodeUpstreamSave (importStage.ts:91). rg finds decodeUpstreamDatabase only in risuSave.ts, 8 test or harness files, and the dev script util/upstream/checkBinCompat.mjs:47,195.
  - Evidence: Product decodes via decodeUpstreamSave (importStage.ts:91). Non-test refs only util/upstream/checkBinCompat.mjs:47,195, a manual check. Value small: 3-line wrapper, removal edits 8 test files plus the util script.
- **`BACKUPHUB-E3-1`** · test-only · confirmed (Opus verifier) · `server/src/data/upstream/risuSave.ts:632` · server
  - writeUpstreamDatabase's byte count becomes UpstreamExportStageResult.size, which the export route never reads; only serverPerfH1.test.ts reads the return
  - Trigger: Settings > Backups > RisuAI-compatible backup: exportStage.ts:42-43 stores the returned size in the stage result, the worker posts it, and backupsUpstreamExport.ts:358 destructures only assetKeys and report. Only serverPerfH1.test.ts:779-780 reads the value.
  - Evidence: risuSave.ts:632 return flows via exportStage.ts:42-43 and the worker message to backupsUpstreamExport.ts:358, which destructures only assetKeys and report. Repo-wide rg: only serverPerfH1.test.ts:779-780 reads the return. Not recorded. Removing it is safe; the gain is hygiene only.
- **`BACKUPHUB-E3-2`** · test-only · confirmed (Opus verifier) · `server/src/data/upstream/archive.ts:156` · server
  - ColdRecordResult's failure reason (and UpstreamIgnoredRecord.reason, :58) is read only by tests; the import reports every failure without it
  - Trigger: Upstream .bin import: readColdRecord/readColdEntry set reason tooLarge/invalidJson (:170,:177,:218) and planUpstreamArchive sets invalidAssetKey (:136); consumers read only ok/value/pluginValue and ignored.name. Only upstreamArchive.test.ts asserts the reasons.
  - Evidence: Cold-result consumers (importCharacters.ts:257,588; importCollections.ts:303,344,391) read only ok/value/pluginValue and map every failure to cold-missing. importStage.ts:105-106 reads only ignored.name. reason is read only in upstreamArchive.test.ts:107,258-261,293-294. Not recorded.

## CBS1 (cbs-rendering/display, cbs-rendering/runtime, cbs-rendering/transforms)

6 kept: 5 safe-to-delete, 1 owner-decision.

- **`CBS1-E1-6`** · safe-to-delete · confirmed (Opus verifier) · `shared/cbs/evaluator.ts:1026` · client/server/shared
  - parseText's comment/thinking mode is a constant-false flag guarding an unreachable block, and pureModeNestType is write-only; each parse still allocates their buffer and Map
  - Trigger: n/a (dead state): rg finds commentMode, commentLatest, commentV, thinkingMode and pureModeNestType only in evaluator.ts; commentMode is never set true, and every parse allocates a Uint8Array(512) and a Map for them.
  - Evidence: evaluator.ts:780-783 are never set true, so :1026-1033 is unreachable; pureModeNestType is only set (:897) and deleted (:914). The rerun rg --no-ignore-dot check finds only these 12 lines. They are function locals, so no string key, barrel, plugin API or test can reach them.
- **`CBS1-E1-8`** · safe-to-delete · confirmed (Opus verifier) · `shared/cbs/historyProof.ts:73` · client/shared
  - isCbsHistoryFree's \_hasNewer parameter has been unused since the group-chat removal, yet the tab computes it for every proof
  - Trigger: n/a (dead parameter): since 1c7bcbccc the body never reads \_hasNewer; isDisplayCbsHistoryFree (parser.svelte.ts:2077) still reads chatWindow(ref)?.hasNewer per proof only to pass it.
  - Evidence: historyProof.ts:73 \_hasNewer is never read (readers removed in 1c7bcbccc). rg -w \_hasNewer hits only :73. Only callers are parser.svelte.ts:2083-2091, which compute it at :2078. No d.ts or test use. Callers must drop the argument in the same change.
- **`CBS1-E2-3`** · safe-to-delete · confirmed (Opus verifier) · `shared/cbs/registry.ts:2480` · client/server/shared
  - {{\_\_}} can never run: the matcher strips '\_' from names, so '\_\_' is looked up as ''. Its callback, CBSRegisterArg.callInternalFunction (three host implementations) and internalOnly are dead.
  - Trigger: n/a, unreachable. {{\_\_::x}} normalizes to the name '' in matcher (evaluator.ts:205), finds no callback and stays literal. No other path runs registered callbacks: Playground docs skip internalOnly entries, and historyProof keeps only safe names.
  - Evidence: Lookup at evaluator.ts:205-207 strips '\_', so '\_\_' is looked up as ''; nothing is stored under ''; ev.matchers.get is the only lookup. Reference checks rerun, not plugin-facing. internalOnly is live today only to hide \_\_, so it goes in the same change.
- **`CBS1-E2-4`** · safe-to-delete · confirmed (Opus verifier) · `shared/cbs/evaluator.ts:982` · client/server/shared
  - The call:: branch re-checks callStack > 20, which parseText already returned on at :795. The check has been dead since 99d5c11c14 made the depth a const.
  - Trigger: n/a, unreachable. callStack is a const, and parseText returns 'ERROR: Call stack limit reached' at :795 when it is over 20. The re-check at :982 can never fire, and a too-deep child is refused by its own top check.
  - Evidence: callStack is const (evaluator.ts:793) and :795 returns when it is over 20, so :982 can never be true. Dead since 99d5c11c14 (upstream mutated arg.callStack). The D-r1 notes of this run mention it, but no repo record does.
- **`CBS1-E3-2`** · safe-to-delete · confirmed (Opus verifier) · `server/src/prompt/transform.ts:121` · server
  - Snapshot.shared is written once per kept snapshot (:1035) and never read; the runs already share the Lua budget and CBS time through run.setup
  - Trigger: n/a (dead field): a plugin-handler /api/transform request keeps a snapshot with `shared` set at transform.ts:1035; nothing reads it, and continuations use the budget through run.setup (:769).
  - Evidence: Snapshot.shared is set at transform.ts:1035 only. Every Snapshot use (:460-490, :896-901, :1045-1061, :1089-1155) reads other fields, and rg --no-ignore-dot finds no reader. Module-local type, no test or barrel. The runs keep the budget via :769.
- **`CBS1-E1-7`** · owner-decision · confirmed (Opus verifier) · `shared/cbs/registry.ts:531` · client/server/shared
  - time is registered twice; the first callback is overwritten in every evaluator and survives only as a duplicate Playground docs entry
  - Trigger: Open Playground > CBS docs and search time: two entries. The evaluator's matcher Map keeps only the second registration (registry.ts:1733), so the first callback at :530-540 never runs; the runtime guide's Gotcha quotes its description.
  - Evidence: registry.ts:531 and :1733 both register time; evaluator.ts:122 Map.set keeps the second everywhere. First survives only in PlaygroundDocs.svelte:19-31 and the runtime Gotcha. Upstream has the pair; cbs-parity.json:187 pins 'second time registration wins' as a quirk.

## CBS2 (cbs-rendering, cbs-rendering/display, cbs-rendering/runtime, cbs-rendering/transforms)

11 kept: 8 safe-to-delete, 3 test-only.

- **`CBS2-E1-6`** · safe-to-delete · confirmed, narrower (Opus verifier) · `src/ts/gui/codearea/cbsMonaco.ts:3` · client
  - getMacroData is never called; registerCBSMonaco is an empty function with one caller
  - Trigger: rg -n getMacroData finds only its definition and a comment; registerCBSMonaco's sole call (MonacoEditor.svelte:44) does nothing, plus one test mock; the CBS editor option is disabled (PopupEditor.svelte:146).
  - Evidence: getMacroData: no reference anywhere (rg, --no-ignore-dot), safe-to-delete. registerCBSMonaco is empty but has one live call (MonacoEditor.svelte:44), a test mock (MonacoEditor.test.ts:24) and a guide line (runtime.md:35); removing it means editing those, with no behavior change.
- **`CBS2-E1-7`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/ChatScreens/PartialEditController.svelte:40` · client
  - chatIndex prop is required and passed but never read
  - Trigger: rg -n '\\bchatIndex\\b' in the controller prints only the Props field (:40) and the destructure (:57); Chat.svelte:2151 and two tests pass it; unused since the first commit c235c6edf.
  - Evidence: PartialEditController.svelte names chatIndex only at :40 (Props) and :57 (destructure). There is no \$\$props or rest use. The only product mount, Chat.svelte:2151, and two tests pass it. Nothing reads it, and the message is identified by chatRef/messageId. Not recorded.
- **`CBS2-E1-8`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/parser/parser.svelte.ts:1103` · client
  - simpleCharacterArgument.triggerscript is written by createSimpleCharacter and read by nothing (browser trigger stage retired)
  - Trigger: stores.svelte.ts:294 copies char.triggerscript into every simple character; no consumer on the Chat/ChatBody/ParseMarkdown/translator/plugin path reads it (rg of triggerscript there shows only the write and the type).
  - Evidence: Written only at stores.svelte.ts:294. Every product .triggerscript read is on a full character (characterCards, interchangeability, modules, CharConfig, recordMerge). Simple-char consumers read only assets/emotions/type/chaId/customscript, with no spreads or serialization. Not recorded.
- **`CBS2-E1-9`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/cbs.ts:3` · client
  - Type re-exports CBSRegisterArg, matcherArg, RegisterCallback are imported by nothing
  - Trigger: Only PlaygroundDocs.svelte:2 and cbsMonaco.ts:1 import src/ts/cbs, both for the registerCBS/defaultCBSRegisterArg values; no type import goes through it.
  - Evidence: cbs.ts:3 type re-export. The only importers (PlaygroundDocs.svelte:2, cbsMonaco.ts:1) take only values. vitest.resetModules doMock takes no types. The server imports matcherArg from shared/cbs/types.ts. No .d.ts names them.
- **`CBS2-E2-4`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/ChatScreens/PartialEditController.svelte:810` · client
  - The MatchSelectionModal snippet's mode parameter is passed by both render sites and read by nothing (sibling of CBS2-E1-7)
  - Trigger: n/a: rg shows the snippet only at :810, :930 and :932; its body (:811-859) never reads mode, and selectMatchAtIndex branches on matchingState.mode.
  - Evidence: PartialEditController.svelte:810: no 'mode' read in the snippet body :811-859 (rg exit 1). rg --no-ignore-dot finds only the definition and the render sites :930/:932. The snippet is component-local, so no string or test reaches it.
- **`CBS2-E2-5`** · safe-to-delete · confirmed, narrower (Opus verifier) · `src/ts/parser/partialEdit.ts:35` · client
  - 12 of 14 FindRangeOptions fields are passed by no product caller (one test passes maxResults at its default), so their defaults are constants and the 'fuzzy+eol' method is unreachable
  - Trigger: n/a: the only product caller (PartialEditController.svelte:307-310) passes extendToEOL and snapStartToPrevEOL, both equal; rg finds no other option key except partialEdit.test.ts:49 maxResults: 10.
  - Evidence: Product passes only extendToEOL/snapStartToPrevEOL, both false or both true (:307-310), so 'fuzzy+eol' is unreachable. maxResults is test-only (partialEdit.test.ts:49). fuzzyMaxLen/bigramMaxLen are already in CBS2-E1-4. What remains: 9 fields and the fuzzy+eol branch.
- **`CBS2-E3-3`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/parser/parser.svelte.ts:2019` · client/shared
  - The client CBS host's findCharacterById is built for every host and never called; only the server's Lua binding reads the server host's own member
  - Trigger: None at run time: rg finds no caller of a client host's findCharacterById; only server/src/lua/bindings.ts:1509 calls the server host's member. The client member exists only to satisfy the shared CbsHost/CbsHistoryHost types.
  - Evidence: rg --no-ignore-dot: only call is server/src/lua/bindings.ts:1509 on the server host; evaluator, registry and historyProof (:79-92) never read it; clientCbsHost not exported. Deleting the client member needs the type member moved out of CbsHost/CbsHistoryHost.
- **`CBS2-E3-4`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/parser/partialEdit.ts:54` · client
  - htmlToPlain's string branch and its innerHTML/empty fallbacks cannot run: every caller of findAllOriginalRangesFromHtml passes an HTMLElement, whose outerHTML is never empty
  - Trigger: None at run time: findAllOriginalRangesFromHtml's only callers (PartialEditController.svelte:340, partialEdit.test.ts:39) pass an HTMLElement, so htmlToPlain's string branch and innerHTML/empty fallbacks never run.
  - Evidence: htmlToPlain is private, called only at partialEdit.ts:649; PartialEditController.svelte:290/:335-340 pass only a truthy HTMLElement, test passes createElement('p'); outerHTML always non-empty, so :54, :58, :61 cannot run.
- **`CBS2-E1-10`** · test-only · confirmed (Opus verifier) · `src/ts/parser/parser.svelte.ts:1000` · client
  - getDistance (full Int16 Levenshtein) is referenced only by tests and mocks; product uses boundedDistance
  - Trigger: rg finds getDistance only in assetFuzzy.test.ts (the oracle), three vi.mock factories, bootMocks.ts:194 and two doc comments (one stale at parser.svelte.ts:895).
  - Evidence: A --no-ignore-dot rg finds only the definition at :1000, two comments, the display.md file list, the assetFuzzy.test oracle, three vi.mock factories and bootMocks:194. Product code uses boundedDistance (closestAsset :989, assetSearch.ts:81), which has its own legacyDistance.
- **`CBS2-E1-11`** · test-only · confirmed (Opus verifier) · verifier's rating note: test-only (not recommended to move) · `src/ts/parser/cssImportTrust.svelte.ts:113` · client
  - resetCssImportTrustState is called only from tests
  - Trigger: Every call site is in seven \*.test.ts files; rg with --no-ignore-dot outside tests prints only the definition.
  - Evidence: Only 7 test files call it. Its doc comment declares it a test reset of module-private state, matching repo seams like resetChatStatusForTests. Moving it to tests/ means exposing state or resetting modules, so it is a small gain for real test churn.
- **`CBS2-E1-12`** · test-only · confirmed (Opus verifier) · `src/ts/parser/transformClient.ts:158` · client
  - Re-export of notePluginArgumentListChange/notePluginArgumentsChanged is used only by tests and the boot mock
  - Trigger: Product writers import pluginArgumentRevision.ts directly; only transformClient.handlerFence/reload tests and bootMocks.ts:213-214 use the re-export kept by 88098ee8c.
  - Evidence: transformClient.ts:26-27 imports the two names only for the :158 re-export. Non-test references are bootMocks.ts:213-214. Product writers import pluginArgumentRevision.ts directly (PluginSettings:17, collectionStore:56, resourceSync:78). The tests are handlerFence:274,326 and reload:189.

## CHARS1 (characters-modules)

2 kept: 1 safe-to-delete, 1 test-only.

- **`CHARS1-E1-4`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/Others/GridCatalog.svelte:261` · client
  - Grid view's group icon branch and the Users import are unreachable: the iterated list never holds a group
  - Trigger: n/a: characters comes from sortAndFilterCharacters, which drops every type==='group' row (characterCatalog.ts:57, archivedGroup.ts:2); GridCatalog.test.ts:61 asserts groups are hidden in grid; Users used only at :262.
  - Evidence: characterCatalog.ts:57 drops every type==='group' row (archivedGroup.ts:2-3) before the grid each at :234. Users is used only at :5/:262. No test expects the icon, and GridCatalog.test.ts:60-87 asserts groups stay out. DC2-5 did not name this branch.
- **`CHARS1-E1-5`** · test-only · confirmed (Opus verifier) · `shared/rpack.ts:69` · shared
  - encodeRPackInPlace has no product caller; only shared/tests/rpack.test.ts uses it
  - Trigger: n/a: rg --no-ignore-dot finds only shared/rpack.ts:69 and shared/tests/rpack.test.ts:8,56; the client bridge src/ts/rpack/rpack_js.js:2 re-exports only encodeRPack/decodeRPack; added in 6e05701ad.
  - Evidence: rg --no-ignore-dot finds encodeRPackInPlace only at shared/rpack.ts:69 and shared/tests/rpack.test.ts:8,56. The rpack_js.js:2 barrel re-exports only encodeRPack and decodeRPack. No wildcard import, .d.ts or plugin API use. Not recorded.

## CHARS2 (characters-modules)

8 kept: 5 safe-to-delete, 3 test-only.

- **`CHARS2-E1-2`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/characterCards.ts:1881` · client
  - The V2 card export's emotion and additional-asset loops can never run: createBaseV2 never sets those fields
  - Trigger: No trigger reaches them. exportChar ccv2 -> exportCharacterCard(png, v2) -> createBaseV2 (fields commented out at :1732/:1738, risuai key skipped at :1759), so both conditions at :1881 and :1897 are always false.
  - Evidence: createBaseV2 (characterCards.ts:1667, sync) has emotions/additionalAssets commented out (:1732, :1738) and skips the risuai key of extentions (:1759). :1881 and :1897 are constant false. rg finds risuai.emotions/additionalAssets only inside the loops. Upstream has the same dead loop.
- **`CHARS2-E1-3`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/pngChunk.ts:266` · client
  - PngChunk.trim has no reference
  - Trigger: None. rg 'PngChunk\\.trim\|PngChunk\\\[' over src/server/shared/e2e/util/public is empty; the only mentions are the pngChunk.ts header and the characters-modules Files line.
  - Evidence: rg --no-ignore-dot for PngChunk.trim, PngChunk\[, \["trim"\] and destructured trim finds no PngChunk hit. Tests use only .read, .streamWriter and .readGenerator, mocks only readGenerator, no plugin exposure. Only text mentions: pngChunk.ts:13 and characters-modules.md:26.
- **`CHARS2-E1-4`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/interchangeability.ts:136` · client
  - convertCharacterToPersona, convertPersonaToModule and convertModuleToPersona have no reference
  - Trigger: None. Repo-wide rg finds only their definitions (:136, :148, :177), the module header and the guide text. Upstream kwaroran/main also only defines them.
  - Evidence: rg --no-ignore-dot finds the three names only at their definitions, the header comment and the guide line. All three importers of interchangeability import only convertCharacterToModule/convertModuleToCharacter. No dynamic, namespace, test or plugin use.
- **`CHARS2-E1-5`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/characters.ts:84` · client
  - The export { isArchivedGroup } re-export in characters.ts has no importer
  - Trigger: None. No static, dynamic, destructured or mocked import of isArchivedGroup from characters exists; all 19 users import storage/archivedGroup directly.
  - Evidence: All 19 named imports of isArchivedGroup come from storage/archivedGroup. No import from characters, no .isArchivedGroup namespace use, no mock key or string key (rg exit 1). importOriginal spreads carry it, but no consumer reads it.
- **`CHARS2-E2-3`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/process/modules.ts:76` · client
  - The MCPModule type re-export in modules.ts has no importer (sibling of CHARS2-E1-5)
  - Trigger: None: rg for \\bMCPModule\\b finds only shared/modules.ts and this re-export line.
  - Evidence: Whole-tree rg --no-ignore-dot for \\bMCPModule\\b finds only modules.ts:76 and shared/modules.ts:6,24; no test, d.ts, dynamic or namespace reference. Type-only re-export, not recorded.
- **`CHARS2-E1-7`** · test-only · confirmed (Opus verifier) · `src/ts/process/modules.ts:900` · client
  - getModuleTriggers has no product caller since the browser trigger runtime was removed (12ed3baec)
  - Trigger: None in the product. The only call is personaModuleLinks.test.ts:146; the other hits are mocks (bootMocks.ts:184 and three tests) and a server comment.
  - Evidence: Full rg (no-ignore-dot) finds the definition at modules.ts:900, one call in personaModuleLinks.test.ts:146, four test mocks, a server JSDoc comment and a survey doc. Product code has no namespace or dynamic import of process/modules. 12ed3baec removed the last caller. Not recorded anywhere.
- **`CHARS2-E1-8`** · test-only · confirmed (Opus verifier) · `src/ts/characters.ts:880` · client
  - isCharacterFavorite is called only by characters.test.ts
  - Trigger: None in the product. Repo-wide rg finds only the definition, characters.test.ts:461/473 and the guide Files line; the catalog reads favorites through sortAndFilterCharacters.
  - Evidence: rg across the whole tree finds the definition at characters.ts:880, calls only in characters.test.ts:461,473, and the guide's Files line. The UI imports only toggleCharacterFavorite. It is not in a namespace import, not in risuai.d.ts, and not recorded.
- **`CHARS2-E1-9`** · test-only · confirmed (Opus verifier) · `src/ts/pngChunk.ts:101` · client
  - PngChunk.read is called only by tests
  - Trigger: None in the product. The only calls are characterCardsRoundTrip.test.ts:584/610/623 and exportBatches.test.ts:504/584/628, plus a commented-out line at characterCards.ts:377.
  - Evidence: Product code reaches PngChunk only through write, readGenerator and streamWriter. Nothing uses bracket access, destructures it, aliases it or names it by string. read is called only in characterCardsRoundTrip.test.ts and exportBatches.test.ts, plus a commented-out line at characterCards.ts:377. Not recorded.

## CHATSTORE1 (chat-store)

1 kept: 1 test-only.

- **`CHATSTORE1-E1-4`** · test-only · confirmed (Opus verifier) · `src/ts/chatMemos.ts:136` · client
  - ChatMemoSourceLine.saying is read only by tests since the group-chat speaker lookup left the memo panel
  - Trigger: None in product: MemoPanel's sourceText reads only role and preview; since fbea4d9bc removed the group speaker lookup, only chatMemos.test.ts reads the saying field returned at chatMemos.ts:136.
  - Evidence: Repo-wide rg (--no-ignore-dot) finds ChatMemoSourceLine only in MemoPanel (reads present/role/preview, :258-261), chatMemos.ts and chatMemos.test.ts:158-185; fbea4d9bc removed the source.saying lookup. No plugin/string reference.

## CHATSTORE2 (chat-store)

2 kept: 1 safe-to-delete, 1 test-only.

- **`CHATSTORE2-E1-6`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/storage/localLoreDraft.svelte.ts:10` · client
  - The exported draft objects localLoreDraft and loreOverridesDraft (loreOverridesDraft.svelte.ts:13) are imported by nothing
  - Trigger: No caller. rg with --no-ignore-dot finds neither a named import nor a property access of either name in src, e2e, util, shared or server. Every importer takes only useLocalLoreDraft or useLoreOverridesDraft.
  - Evidence: rg --no-ignore-dot for both names over the repo finds only the definitions, comments, test titles and import paths. Every import names useLocalLoreDraft or useLoreOverridesDraft. There is no vi.mock, namespace import, dynamic import or risuai.d.ts hit.
- **`CHATSTORE2-E1-7`** · test-only · confirmed (Opus verifier) · `src/ts/storage/chatStore.svelte.ts:6081` · client
  - Reached only from tests: hasChatWork, heldOrderCharacters, isChatPinned, messagePositionStats (and its counters), setStreamingState, captureChatBaseline's copy parameter, and loadChats' activeOnly=false default
  - Trigger: No product caller. rg -l -w \<name> over src, server, shared, e2e, public and util, minus test files, prints only chatStore.svelte.ts. Every product loadChats call passes true, and no product call passes captureChatBaseline's copy.
  - Evidence: Rerun rg -w over the whole tree, including vendored payloads, string keys, namespace or dynamic imports and d.ts: no product reference. Product calls pass no copy (chatEdits.ts:29, v3:4132, :5819) and pass activeOnly=true. messagePositionStats is a deliberate test seam (:746); low value to move.

## DIAG1 (diagnostics)

7 kept: 2 safe-to-delete, 4 test-only, 1 owner-decision.

- **`DIAG1-E1-10`** · safe-to-delete · confirmed (Opus verifier) · `shared/diagnostics.ts:8` · server/shared
  - Re-exports and value export keywords nothing imports: PROVIDER_CODE_PATTERN from shared/diagnostics.ts, two path re-exports of routes/requestHistory.ts, and ten module-internal constants/functions
  - Trigger: No importer: rg for each symbol (with --no-ignore-dot) finds only its own module or imports from shared/requestHistory.ts; no namespace or dynamic import of shared/diagnostics exists.
  - Evidence: Reran rg --no-ignore-dot per symbol: each is used only in its own module. PROVIDER_CODE_PATTERN's test imports it from shared/requestHistory.ts. Only app.ts:127-131 and 2 tests import the route module, none taking the JOBS/SHARES paths. No namespace, dynamic, or barrel import, and no source-parsing test.
- **`DIAG1-E2-4`** · safe-to-delete · confirmed (Opus verifier) · `server/src/diagnostics/share.ts:16` · server
  - `export` on `SHARE_MAX_BYTES` has no importer; the constant is used only inside share.ts (sibling of DIAG1-E1-10)
  - Trigger: Not applicable: rg finds it only in share.ts (:16, :94, :101), a comment in routes/requestHistory.ts:81, and the guide; no test or module imports it.
  - Evidence: rg --no-ignore-dot SHARE_MAX_BYTES finds only share.ts:16,64,94,101 plus a route comment and guide prose. Importers of diagnostics/share take only createRequestShares, RequestShares and SHARE_FORMAT; no namespace, dynamic or mock import. Not in E1-10's list.
- **`DIAG1-E1-7`** · test-only · confirmed (Opus verifier) · `server/src/data/requestHistory.ts:232` · server
  - RequestHistory.prune(limit), setLimits (with explicitLimit), and storageMetrics are called only by tests
  - Trigger: No product caller: rg for .setLimits(, .storageMetrics(), and history/store .prune( hits only server/src/tests files; app.ts uses pruneNow, incrementalVacuum, checkpointWal.
  - Evidence: setLimits hits only requestHistory.ts:234,1422 and tests (storageGc 857, requestHistoryJobs 244); no product .storageMetrics() method call; prune(limit) unused. app.ts:590,596,636-639 call only pruneNow/incrementalVacuum/checkpointWal. explicitLimit is written only at :1423. Not recorded.
- **`DIAG1-E1-8`** · test-only · confirmed (Opus verifier) · `server/src/data/requestHistory.ts:960` · server
  - begin's prompt serialization and model fields are reached only by tests; the only product caller (historyObserver.ts:55) passes neither
  - Trigger: No product caller: historyObserver.ts:55-65 passes id, jobId, source, mode, chaId, chatId, messageId, startedAt, content only; prompts go through setPrompt, models through describe.
  - Evidence: The only product store begin is historyObserver.ts:55-65: no prompt, model, or interceptions fields. Those arrive via setPrompt (:67-68) and describe (:70-77). So the :960 branch never runs in product. RequestHistoryBegin is imported only by 3 test files. Not recorded.
- **`DIAG1-E1-9`** · test-only · confirmed (Opus verifier) · `server/src/routes/requestHistory.ts:158` · client/server
  - The status filter of GET /api/request-history (route, store query field, client query type) is sent only by tests
  - Trigger: No product caller: the only listRequestHistory call (ServerRequestHistory.svelte:237) sends cursor/chaId/chatId/jobId; ?status= appears only in requestHistoryRoutes.test.ts:271-277.
  - Evidence: The only product listRequestHistory caller, ServerRequestHistory.svelte:237-242, passes cursor/chaId/chatId/jobId. No other fetcher of REQUEST_HISTORY_PATH exists. ?status= appears only in requestHistoryRoutes.test.ts:244,271-277,324 and requestHistory.test.ts:742. Documented only in the route header :65. Not recorded.
- **`DIAG1-E2-2`** · test-only · confirmed (Opus verifier) · `server/src/routes/requestHistory.ts:131` · client/server
  - The page-size `limit` parameter of both list routes (route parse and PAGE_SIZE, store query fields, client query types) is sent only by tests; both viewers always get the default 50 (sibling of DIAG1-E1-9)
  - Trigger: Not applicable: ServerRequestHistory.svelte:237 and ServerJobHistory.svelte:44 never pass limit; only requestHistory\*.test.ts and requestHistoryRoutes.test.ts:228 do.
  - Evidence: Only product callers ServerRequestHistory.svelte:237 and ServerJobHistory.svelte:44 pass no limit; withQuery drops absent keys; no other fetcher of the routes; ?limit= appears only in requestHistoryJobs.test.ts:491,498,505 and store tests. Not recorded; sibling of E1-9.
- **`DIAG1-E2-3`** · owner-decision · confirmed (Opus verifier) · `shared/diagnostics.ts:693` · client/shared
  - The `jobLink` schema field `terminal` has had no emitter since it was introduced (87d2e81b6); only a test feeds it, and the frozen v1 report format forbids removing a field
  - Trigger: Not applicable: none of the 11 jobLink recordClientEvent sites passes `terminal`; sw.js writes no jobLink; only shared/tests/diagnostics.test.ts:457-473 supplies it.
  - Evidence: shared/diagnostics.ts:693; none of the 11 jobLink emitters (generationJobs.ts, serverCommands.ts) passes terminal, and no dynamic builder exists; only diagnostics.test.ts:457-473 feeds it. The v1 freeze (diagnosticsReport.ts:51-53) plus the strict rebuild (:393-404) make removal an owner call.

## DIAG2 (diagnostics)

1 kept: 1 safe-to-delete.

- **`DIAG2-E1-3`** · safe-to-delete · confirmed (Opus verifier) · `shared/diagnosticsReport.ts:65` · client/shared
  - export keywords nothing imports: BROWSER_FAMILIES and OS_FAMILIES (shared/diagnosticsReport.ts:65-66) and DEBUG_LOG_ENABLED_KEY (src/ts/diagnostics/debugLog.ts:17) are used only inside their own modules
  - Trigger: Not applicable: rg -w (with --no-ignore-dot) finds each symbol only in its own module (and the guide text for DEBUG_LOG_ENABLED_KEY); no namespace import or barrel re-export reads them.
  - Evidence: rg --no-ignore-dot -w over the whole checkout finds BROWSER_FAMILIES, OS_FAMILIES and DEBUG_LOG_ENABLED_KEY only in their own modules (plus one prose line in a guide). No named, namespace, dynamic, d.ts or test import. Only the export keyword can go. No runtime effect.

## DRAFT (draft-recovery)

1 kept: 1 test-only.

- **`DRAFT-E1-3`** · test-only · confirmed (Opus verifier) · `src/ts/storage/draftJournal.ts:1538` · client
  - DraftJournal.remove and the two-argument write(items, removals?) overload returning WriteOutcome\[\] are called only by tests; product code always uses the three-argument write
  - Trigger: None in product: rg finds no product journal.remove call; the only product journal.write calls (resourceSync.svelte.ts:1136, :1302) pass drafts; about 110 test call sites use remove and the two-argument write
  - Evidence: Product journal.write calls are only resourceSync.svelte.ts:1136 and :1302, both three-argument; no product .remove on a journal (per-file tally, e2e/util use listDrafts/readOwn/enabled, no .d.ts). remove and the two-arg overload/:1168 branch are test-only.

## GEN1 (server-generation)

6 kept: 4 safe-to-delete, 2 test-only.

- **`GEN1-E1-5`** · safe-to-delete · confirmed (Opus verifier) · `server/src/jobs/generationJobs.ts:1167` · server
  - socketFlags WeakMap is written at every socket attach and never read
  - Trigger: None: rg --no-ignore-dot socketFlags finds only the declaration (:1167) and the set (:3398); no read since it was added in f906c864e.
  - Evidence: rg --no-ignore-dot socketFlags finds only :1167 (declaration) and :3398 (set), closure-local, no reads, no tests. Added for Incremental Chat Transport D4's future floor, which Q8 left unplanned; logging is unaffected.
- **`GEN1-E1-6`** · safe-to-delete · confirmed (Opus verifier) · `server/src/jobs/generationJobs.ts:390` · server
  - unavailableRunner ("Server generation is not available yet") is the default of an option every caller sets
  - Trigger: None: app.ts:540 always passes runner, and all 11 test constructors pass runner; the fallback at :1126 is unreachable.
  - Evidence: rg --no-ignore-dot finds unavailableRunner only at :390/:391/:1126. app.ts:531 and all 11 test createGenerationJobs callers pass a defined runner (generationReceipts' is a param with a default). The fallback is unreachable.
- **`GEN1-E1-7`** · safe-to-delete · confirmed (Opus verifier) · `server/src/jobs/commandRunner.ts:33` · server
  - export type { GenerationRunnerDeps } re-export nothing imports
  - Trigger: None: the only importer of commandRunner.ts is app.ts:62 (createGenerationRunner); every GenerationRunnerDeps importer names runSetup.ts.
  - Evidence: commandRunner.ts:33 re-export confirmed. rg --no-ignore-dot GenerationRunnerDeps: every importer names runSetup.ts; the only import of commandRunner.ts is app.ts:62 (createGenerationRunner). No barrel or dynamic import. It is a shim left from 416145ac1. Type-only.
- **`GEN1-E3-3`** · safe-to-delete · confirmed (Opus verifier) · `server/src/jobs/generationJobs.ts:660` · server
  - keptTerminal deletes a done terminal's alternatives, a field retired in 30bec41a4 that no emitter sets any more
  - Trigger: None (no behavior). Every done emitter builds its terminal from named fields without alternatives; disk receipts are read back without passing this line; pre-30bec41a4 payloads expired (24 h).
  - Evidence: generationJobs.ts:660 deletes a key no done source sets (runner.ts:321/324 with PromptSendResult :673-679, commandRunner.ts:262, memory jobs). An rg for alternatives outside tests finds only unrelated comments. keptStatus is called only from :2387 and :3310 with live terminals. The field was retired in 30bec41a4.
- **`GEN1-E1-8`** · test-only · confirmed (Opus verifier) · `server/src/data/generationReceipts.ts:334` · server
  - GenerationReceipts.degraded() is read only by tests
  - Trigger: None in product: rg finds degraded() only in generationReceipts.test.ts (10 assertions); app, registry and state.json never read it.
  - Evidence: generationReceipts.ts:334 (type member at :60, not :61). rg --no-ignore-dot degraded: only the 10 assertions in generationReceipts.test.ts and a prose line in the guide. Product code uses admit/sync/read/readByRequest/cancel/prune/end/close only. No product read in git history.
- **`GEN1-E3-1`** · test-only · confirmed (Opus verifier) · `server/src/jobs/generationJobs.ts:2790` · server
  - RunningJob.emit accepts resource events and has a job-chat tail-delivery branch for them, but no runner emits one; only a test emits a resource, to check the hidden-kind refusal
  - Trigger: None (no behavior). All 30 product emit call sites pass accepted/stage/done/preset/chunk/output/outputReset/retry; the only resource emit is generationJobs.test.ts:635 (llmSecrets), which throws at :2721 before the case at :2790-2813.
  - Evidence: Code as quoted (generationJobs.ts:2721-2723, :2790-2813). All 30 non-test .emit( sites pass non-resource literals; stubs runSetup.ts:306 and ooc.ts:207 only receive. Only generationJobs.test.ts:635 emits a resource, which throws at the guard. The case itself is reached by nothing.

## GEN2 (server-generation)

8 kept: 2 safe-to-delete, 6 test-only.

- **`GEN2-E1-7`** · safe-to-delete · confirmed (Opus verifier) · `server/src/prompt/assemble.ts:315` · server
  - AssembledPrompt.maxContextTokens is returned by every assembly and read by nothing
  - Trigger: Any send builds the field (assemble.ts:2782); runner.ts, the only product consumer, never reads it and no test asserts it; generationInfo.maxContext carries the same value.
  - Evidence: assemble.ts:315/:2782 as quoted. The only consumer, runner.ts:1778-1809, reads type/error/code/lore/formated/biases/promptInfo/generationInfo/memoryTask/memoryVectorWarm/memoryBlock and never passes the whole object on. The rg --no-ignore-dot search finds no reader in tests, snapshots or docs. The value remains in generationInfo.maxContext.
- **`GEN2-E2-7`** · safe-to-delete · confirmed (Opus verifier) · `server/src/jobs/loreOverrides.ts:15` · server
  - readOrphanedOverrideEntries' default chat read (and so its store and ref parameters) is unreachable: both callers pass meta ?? null
  - Trigger: None: generationJobs.ts:2996 and ooc.ts:157 both pass a fourth argument that is never undefined, so the default store.chatMeta read never runs; no test calls the function.
  - Evidence: loreOverrides.ts:15 default runs only on undefined; the sole callers generationJobs.ts:2996 and ooc.ts:157 pass `meta ?? null` (since 70e25a4fe). store/ref are used only in that default. rg --no-ignore-dot finds no other caller, test, mock, or string reach. Not recorded.
- **`GEN2-E1-6`** · test-only · confirmed (Opus verifier) · `server/src/jobs/jobScope.ts:451` · server
  - loadJobScope builds JobScope.revisions on every job load; only jobScopeCharacters.test.ts reads it (the transform cache key comes from the display scope's own map)
  - Trigger: Any job start (generation, translation, Structured Memory route, memory task) runs the loop over every record read; no product reader of a job scope's revisions exists.
  - Evidence: Reran rg --no-ignore-dot for scope.revisions and destructuring. transform.ts:943 and displayScope.ts:288 read only the display scope's own map (displayScope.ts:564-611). The only reader of loadJobScope's map is jobScopeCharacters.test.ts:105.
- **`GEN2-E2-5`** · test-only · confirmed (Opus verifier) · `server/src/jobs/jobScope.ts:295` · server
  - loadJobScope's characters option is passed only by jobScopeCharacters.test.ts:99; transforms read through displayScopes.load (sibling of GEN2-E1-6)
  - Trigger: None in product: the four product loadJobScope callers pass admission, binding, or metadataOnly/chatMetadata only; readCharacters always gets undefined extra from a job load.
  - Evidence: rg loadJobScope over the repo incl. ignored payloads: product calls runSetup.ts:557, translation/runner.ts:570, memoryTasks.ts:798, routes/structuredMemory.ts:227 pass no characters; only jobScopeCharacters.test.ts:99 does. Transforms use displayScope.ts:459.
- **`GEN2-E2-6`** · test-only · confirmed (Opus verifier) · `server/src/prompt/assemble.ts:3327` · server/shared
  - The stored context report's memory.confirmedThrough is written on every Structured Memory reply and read only by tests
  - Trigger: Any Structured Memory send stores the id in generationInfo.context.memory; no src/ code reads it (git log -S in src empty), only tests and the parser's optional type check.
  - Evidence: No src/ reference, git log -S confirmedThrough -- src empty; client report readers use named fields only (ContextMeter's whole-report JSON key is change detection). Keep type and parser for stored reports; one id per reply.
- **`GEN2-E3-3`** · test-only · confirmed (Opus verifier) · `server/src/prompt/assemble.ts:661` · server
  - AssemblyHost.memoryJob (and AssemblyMemoryJob.structuredMemory, vectorInput) are optional but the only product caller always supplies them; the raw result and job-less HypaV3 branches run only in tests
  - Trigger: None in product: runner.ts:1760 always passes memoryJob with structuredMemory and vectorInput; the raw result and job-less HypaV3 branches run only from test hosts (assembleHarness.ts:225, assemble.test.ts:447).
  - Evidence: runner.ts:1576-1621 always builds memoryJob with vectorInput and structuredMemory, passed at :1760; runner.ts:1646 is the only product assemblePrompt caller; hypaV3Step/structuredMemoryStep unexported; only assembleHarness.ts:225 and assemble.test.ts:447 omit it.
- **`GEN2-EG-3`** · test-only · confirmed (Opus verifier) · `server/src/prompt/commands.ts:14` · server
  - CommandHost.historyMessages is optional, but the only product host (runSetup.ts:479) always supplies it; the '?? chat.message' fallbacks of /comment, /cut, /del (:228, :237, :262) run only in tests
  - Trigger: None in product code: createCommandExecutor has one product caller (runSetup.ts:475), which passes historyMessages unconditionally; only the three test hosts omit it.
  - Evidence: Only product host runSetup.ts:475-481 always passes historyMessages; the three test hosts (commandExecutor, chatMetadataCoalescing, triggerRuntime) omit it, so the ?? chat.message fallbacks at :228/:237/:262 run only in tests. No other importer.
- **`GEN2-EG-4`** · test-only · confirmed (Opus verifier) · `server/src/prompt/commands.ts:89` · server
  - processMultiCommand's lowLevelAccess default (ctx.access === "lowLevel") is reached only by tests; the only product caller always passes the trigger's flag
  - Trigger: None in product code: runSetup.ts:504 forwards triggers.ts:984's 'trigger.lowLevelAccess ?? false' (always boolean); only three tests call with one argument.
  - Evidence: Sole product call runSetup.ts:504 forwards triggers.ts:984's boolean (typed lowLevelAccess: boolean, triggers.ts:106); one-argument calls only in three test files, so the default at commands.ts:89 is test-only.

## GEN3 (server-generation)

7 kept: 5 test-only, 2 owner-decision.

- **`GEN3-E1-6`** · test-only · confirmed (Opus verifier) · `shared/jobs.ts:1010` · client/server/shared
  - The { type: "progress"; payload } generation event has no product emitter or reader; only tests send it
  - Trigger: None in product: no server code emits type progress on a job and the tab's applyGenerationEvent has no case; server and client tests use it as a generic forwarded frame.
  - Evidence: No product job.emit sends type 'progress' (all emit sites checked), and git log -G shows only test senders since 9b41aa282. The client applyGenerationEvent has no case for it and the socket parse has no type allowlist. Only server and client tests send it, as a generic frame.
- **`GEN3-E1-7`** · test-only · confirmed (Opus verifier) · `server/src/prompt/triggers.ts:27` · server
  - The re-export of displayAllowList and requestAllowList from the server trigger runtime is imported only by triggerRuntime.test.ts
  - Trigger: None in product: product code imports both from shared/triggers.ts; only server/src/tests/triggerRuntime.test.ts imports them from server/src/prompt/triggers.ts.
  - Evidence: triggers.ts:27 re-exports the shared allowlists. Every importer of the module was checked: no namespace or dynamic import and no barrel. Only triggerRuntime.test.ts:8,12 imports the two names. TriggerV2List.svelte imports them from shared/triggers.ts. The gain from removing it is one line.
- **`GEN3-E1-8`** · test-only · confirmed (Opus verifier) · `shared/jobs.ts:521` · client/server/shared
  - Four job-channel kinds (notices alertWait, alertClear; questions alertSelectChar, alertModuleSelect) have never had a server sender; only tests send them to the tab's handlers
  - Trigger: None in product: added in 250c0f962 for parity; no server code sends them (rg and git log -G empty); client cases jobChannel.ts:375-380, :549-552 run only in jobChannel.test.ts.
  - Evidence: Every server notice()/ask()/askOptional() call sends a literal kind, and none is one of the four (no computed kinds; the Lua passes calls straight through). git log -S shows no server sender since 250c0f962. Only tests send them. Deleting them would also make deferred-work A1 (alertClear clearing another job's status) moot.
- **`GEN3-E2-3`** · test-only · confirmed, narrower (Opus verifier) · `shared/jobs.ts:815` · client/server/shared
  - The editdisplay job callback (CallbackPayloads.editdisplay, the tab's case "editdisplay") has never had a server sender; the tab advertises the hook and the server validates and stores it, but only a test sends the callback
  - Trigger: None in product: no server code calls job.channel.callback with "editdisplay" (display plugin hooks run via /api/transform's two-call protocol); the tab still lists it in hooks.scripts. Only pluginContextSaved.test.ts sends the callback.
  - Evidence: No server callback("editdisplay") ever existed (git log -G). Only CallbackPayloads.editdisplay and the tab's case are test-only. The advertisement is live: oocSession.svelte.ts:401 routes OOC on hooks.scripts.length, so dropping it changes behavior.
- **`GEN3-E2-4`** · test-only · confirmed (Opus verifier) · `server/src/prompt/scripts.ts:114` · server
  - The shared editprocess script cache's stats(), and the hit/miss counters bumped on every lookup for it, are read only by promptRunner.scriptCache.test.ts
  - Trigger: None in product: stats() and the hits/misses counters incremented on every shared-cache get are read only by promptRunner.scriptCache.test.ts; app.ts uses only clear() and no diagnostics surface exposes them.
  - Evidence: scripts.ts:76-114: hits/misses/stats() have no product reader. Product uses only get/set/clear (app.ts:699-847, scripts.ts:287,350). The diagnostics (app.ts:388-390) expose other stats. --no-ignore-dot rg finds .stats() only in promptRunner.scriptCache.test.ts.
- **`GEN3-E1-5`** · owner-decision · confirmed (Opus verifier) · `shared/jobs.ts:1002` · client/server/shared
  - The preset generation event is still emitted (runner.ts:547), kept and replayed on every attach, but the tab's only handler is a no-op since ff930abd4
  - Trigger: Set presetChain and Send: the job socket carries a preset frame, replayed on each attach (generationJobs.ts:3411); src/ts/network/generationJobs.ts:1530 returns without reading it.
  - Evidence: Emitted at runner.ts:547, stored at generationJobs.ts:2774 and replayed on attach (:3411). The client case (generationJobs.ts:1530) returns without reading it, since ff930abd4. The finder missed tests that use it to see the picked preset: promptRunner.test.ts:1548/1559 and assemble.test.ts:357.
- **`GEN3-E3-5`** · owner-decision · confirmed (Opus verifier) · `shared/jobs.ts:49` · client/server/shared
  - GenerationContext.mode is required on every job create (400 without it) and set by every writer, but no product code has ever read it
  - Trigger: No behavior trigger: every POST /api/generations must carry context.mode (generations.ts:215 refuses a body without it), the tab and server-built contexts set it, and nothing reads it since 9b41aa282.
  - Evidence: Re-run rg finds no reader: no context.mode beyond generations.ts:215/216/296, no destructuring, not in requestFingerprint or plugin types. The finder missed writers at translation/runner.ts:564 and memoryRecordPress.ts (7 sites). The parser requires the field, so it is not safe-to-delete.

## GLOBALAPI (global-api)

11 kept: 6 safe-to-delete, 4 test-only, 1 owner-decision.

- **`GLOBALAPI-E1-6`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/globalApi.svelte.ts:19` · client
  - Ten whole import statements and eleven more bindings of globalApi.svelte.ts are unused (left from upstream's loadData extraction), plus the uncalled private formDataToString
  - Trigger: None (static imports). rg -n -w per symbol in src/ts/globalApi.svelte.ts finds only the import lines (5,6,7,9,11-13,19,20,23,24,28,45-49) and the definition at 1175.
  - Evidence: Every listed binding hits only its import line (rg -w). No re-export. formDataToString has 1 repo-wide hit (--no-ignore-dot). verbatimModuleSyntax keeps them evaluated, but each module has other importers, so only eval order changes. Title count wrong: 7 partial bindings, not 11.
- **`GLOBALAPI-E1-7`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/globalApi.svelte.ts:1212` · client
  - LocalWriter.writeBackup has had no caller since backups moved to the server (46d63674c); getBasename exists only for it (plus a mock stub)
  - Trigger: None. rg -w 'getBasename\|writeBackup' across src server shared util e2e public docs finds only globalApi.svelte.ts:1141,1186,1212,1213 and globalApiMock.ts:56.
  - Evidence: Whole-repo rg -w getBasename\|writeBackup: only globalApi.svelte.ts:1141,1186,1212-1213 and the satisfies-required stub globalApiMock.ts:56. No plugin/namespace/dynamic-import route. 46d63674c removed the last writeBackup callers. Not recorded.
- **`GLOBALAPI-E1-8`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/util.ts:787` · client
  - util.ts exports nothing imports: simplifySchema, isLastCharPunctuation, trimUntilPunctuation, findCharacterIndexbyId, and the sfc32 and sidebarToggleGroupEnd re-exports
  - Trigger: None. rg -w for each symbol over src public e2e util plugins shared finds only util.ts definitions/self-recursion, shared definitions, and the server's own copies in runner.ts.
  - Evidence: Per-symbol whole-repo rg -w (outside server's own same-named copies) finds only util.ts self-hits and shared/ definitions. The namespace and dynamic util imports, all in tests, do not use these names. Only runner.ts:150,216 comments cite them.
- **`GLOBALAPI-E1-9`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/util.ts:9` · client
  - util.ts imports PopupList.svelte, mount, unmount, Snippet and Attachment and uses none, creating a util/PopupList import cycle
  - Trigger: None. rg -n -w 'Attachment\|mount\|unmount\|Snippet\|PopupList' src/ts/util.ts prints only lines 7-9.
  - Evidence: rg -w of Attachment\|mount\|unmount\|Snippet\|PopupList in util.ts hits only lines 7-9. Upstream e2940085d added them unused. PopupList.svelte:3 imports sleep from util (cycle). App.svelte:81 is the real importer. No source-text reader of util.ts.
- **`GLOBALAPI-E1-10`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/Others/AlertComp.svelte:1117` · client
  - The pukmakkurit alert type and its AlertComp branch (retired log-generator preview) have no producer
  - Trigger: None. rg -w pukmakkurit finds only alert.ts:50 and AlertComp.svelte:343,1117; upstream removed the opener in e0de68cf9.
  - Evidence: Whole-repo rg -i pukmakkurit hits only alert.ts:50 and AlertComp.svelte:343,1117. Non-literal alertStore.set (characterCards.ts:1817) and job statuses carry literal types. Plugins reach only alertToast. No test uses the type.
- **`GLOBALAPI-E2-3`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/util.ts:863` · client
  - util.ts's prebuiltAssetCommand prompt constant has no importer since 12ed3baec; the live copy is the server's PREBUILT_ASSET_COMMAND (sibling of GLOBALAPI-E1-8)
  - Trigger: None. No named or namespace import of the constant in src/server/shared/e2e/util; its text appears only in util.ts and server/src/prompt/assemble.ts:129; the other name hits are the character field.
  - Evidence: rg -w with --no-ignore-dot finds only util.ts:863 and the server comment; every other hit is the character field. Named, barrel, namespace-member and dynamic-import checks all come back empty, and no test uses the constant. The only other copy of the text is the server's PREBUILT_ASSET_COMMAND. Not recorded.
- **`GLOBALAPI-E1-11`** · test-only · confirmed (Opus verifier) · `src/ts/globalApi.svelte.ts:1590` · client
  - PerformanceDebugger, toggleFullscreen, trimNonLatin (globalApi) and getUserIconProtrait (util) are referenced only by a test mock or one test
  - Trigger: None in product code. References: globalApiMock.ts:61,62,76 stubs, chatBindingReaders.test.ts:106, guide mention of toggleFullscreen.
  - Evidence: Whole-repo rg -w: definitions, satisfies-mock stubs globalApiMock.ts:61,62,76, chatBindingReaders.test.ts:106, and the global-api.md:16 doc mention. The last toggleFullscreen caller went with an orphan component in b83908a76. No plugin exposure.
- **`GLOBALAPI-E1-12`** · test-only · confirmed (Opus verifier) · `src/ts/alert.ts:339` · client
  - alertErrorWait and the wait2 dialog it opens are used only by tests (the one call site is commented out)
  - Trigger: None in product code. rg 'alertErrorWait\|wait2' finds tests, alertMock.ts:51, a commented call at LoreBookList.svelte:524, and wait2 handling in AlertComp/alertQueue.
  - Evidence: rg alertErrorWait\|wait2: the only call is in a block comment (LoreBookList.svelte:524). It is the sole wait2 producer. Product hits are consumers only (AlertComp:221,349, alertQueue:19). Tests alertQueue.test.ts, AlertComp.test.ts:603-610, alertMock.ts:51.
- **`GLOBALAPI-E1-13`** · test-only · confirmed (Opus verifier) · `src/ts/alert.ts:402` · client
  - alertSelectChar and AlertComp's selectChar dialog are reachable only via the alertSelectChar job question, which no server code sends (sibling of GEN3-E1-8)
  - Trigger: None in product code: the only caller is jobChannel.ts:549-550, driven only by jobChannel.test.ts; shared/jobs.ts:579 has no server sender.
  - Evidence: alert.ts:402 has one product caller, jobChannel.ts:549-550, reached only from server question events. Every server ask site sends a literal kind other than alertSelectChar. The last direct caller (group.ts) was deleted in b83908a76. This is the cascade of GEN3-E1-8 and belongs in the same change.
- **`GLOBALAPI-E2-1`** · test-only · confirmed (Opus verifier) · `src/ts/globalApi.svelte.ts:1419` · client
  - fetchNative's internal options (networkRoute and its /proxy2 branch, requestTimeoutMs and the body-forwarding stream, useRisuTk, interceptor, chatId) have no product caller; about 80 of its 150 lines run only in globalApiNativeFetch.test.ts
  - Trigger: None in product. All 9 fetchNative calls pass only method/headers/body/signal/logFetch; the plugin adapter strips the rest (v3.svelte.ts:3537, nativeFetch.test.ts:105-119). Callers left with 9d09288b0/12ed3baec and 6a1ef3e83.
  - Evidence: I checked every product fetchNative call (characterCards 807/834, stableDiff 664/762/789, mcplib 503/691/886, v3 3537). They pass only method, headers, body, signal and logFetch. With no timeout, buildTimeoutSignal sets detach undefined, so the stream wrap never runs. Only globalApiNativeFetch.test.ts drives these options. Not recorded.
- **`GLOBALAPI-E2-2`** · owner-decision · confirmed (Opus verifier) · `src/lib/Others/AlertComp.svelte:753` · client
  - The generation-info dialog's Log tab looks up the tab request log by generation id, which no product request has carried since the browser generation path was removed (12ed3baec); it always shows 'This request log is removed'
  - Trigger: Enable request info inside chat, send a message, click the reply's model button, open Log: getFetchData(generationId) returns null because no product caller sets a tab-log chatId (only a plugin risuFetch could).
  - Evidence: No tab-log entry ever has chatId set to a generation id: no tab caller or plugin requestChatDataMain call passes chatId. One correction: the server send still passes chatId: generationId (runner.ts:1855), but its log sink is a no-op (requests.ts:846). The Log tab is still live UI. Not recorded.

## HISTORY (chat-history)

6 kept: 2 safe-to-delete, 4 test-only.

- **`HISTORY-E1-4`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/chatHistoryStore.ts:1949` · server
  - The history store's storageMetrics() method has no caller at all
  - Trigger: rg '\\.storageMetrics\\(' finds only storageGc.test.ts calls on the resource store and request history; no string key reaches it. Method :1949-1957, optional interface member :427, import specifiers :1.
  - Evidence: rg storageMetrics --no-ignore-dot: history store only :1,:427,:1949,:1952; storageGc.test.ts calls are on createResourceStore and createRequestHistory. No string key, no ?.() caller, optional member.
- **`HISTORY-E1-5`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/chatHistoryStore.ts:1704` · server
  - ChatHistoryChatKey.trashedAt is selected and returned for every chat each pass and nothing reads it
  - Trigger: Each pass calls chatKeys() (chatHistoryPass.ts:206), which reads only lineage/characterId/chatId; trashedAt (last chats column, after meta) is never read; for trashed chats SQLite walks meta's overflow chain to get it.
  - Evidence: chatKeys() sole product caller chatHistoryPass.ts:206 reads only lineage, characterId, chatId (:212,:218,:240); ChatHistoryChatKey referenced only in its file; tests read .key/lineage or snapshot both sides.
- **`HISTORY-E1-2`** · test-only · confirmed (Opus verifier) · `server/src/data/chatHistoryStore.ts:1804` · server/shared
  - The store's read (with compose, CorruptCapture, the capture statement, ChatHistoryReadResult) is reached only by tests
  - Trigger: No product caller: rg for history/chatHistory .read( outside tests is empty; 23 test calls in 6 server test files. The POST /read route is gone; download and restore use openCapture. About 100 product lines.
  - Evidence: No product .read( on the history store, no read route; calls only in six server test files. Message import stays (used :579). Guide chat-history.md:36-38 states it serves tests and its Recipe keeps compose maintained, so owner may keep it as oracle.
- **`HISTORY-E1-3`** · test-only · confirmed (Opus verifier) · `server/src/data/chatHistoryStore.ts:2201` · server
  - The store's lastPass() method is reached only by tests; product reads the last pass through status()
  - Trigger: rg '\\.lastPass\\(' outside tests is empty; 14 calls in chatHistoryPass.test.ts and chatHistoryLoss.test.ts. GET /status answers lastPass via readLastPass inside status() (:1928).
  - Evidence: lastPass() :2201 has no product caller; product reads status().lastPass (:1928, routes/chatHistory.ts:360). .lastPass( only in chatHistoryPass.test.ts and chatHistoryLoss.test.ts.
- **`HISTORY-E1-6`** · test-only · confirmed (Opus verifier) · `server/src/data/chatHistoryStore.ts:1762` · client/server
  - The lineage list's characterId filter has no product caller; only a route test and an e2e cleanup use it
  - Trigger: listChatHistoryLineages' characterId option is set by no caller (tests included); the route param and store branch (characterLineages) are hit only by chatHistoryRoutes.test.ts:367,369 and e2e/chatHistoryAndTrash.spec.ts:251.
  - Evidence: UI caller StorageChatHistory.svelte:142,168 never passes characterId; server branch :1762-1764 reached only by chatHistoryRoutes.test.ts:367,369 and e2e cleanup :251. Client option has no caller even in tests.
- **`HISTORY-E2-1`** · test-only · confirmed (Opus verifier) · `server/src/data/chatHistoryStore.ts:1546` · server
  - The examine result's captured payload (capture summary, its memos-page parse, pagesAdded) is read only by tests
  - Trigger: Every timed or before-loss examine of a changed chat parses the memos page (chatHistoryStore.ts:1443-1445) and returns capture/pagesAdded (:1546-1559); the pass (chatHistoryPass.ts:260) and loss hook (chatHistoryLoss.ts:105) read only outcome; \~33 test sites read it.
  - Evidence: Product callers read only .outcome: chatHistoryPass.ts:260, chatHistoryLoss.ts:104-107; worker/runner pass it through. pagesAdded/capture/hasMemos (:1443-1445,:1546-1559) read only by \~34 test sites (capture.id). Not recorded. Runtime waste negligible; keep-or-drop is owner's call.

## HOST (self-host-server)

10 kept: 9 safe-to-delete, 1 test-only.

- **`HOST-E1-6`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/dataHealth.ts:188` · server
  - The in-memory-store branch of the data health scan (temp dir, sqlite backup, scan of the copy) is reached by no product path and no test
  - Trigger: None: store.dataHealth.scan is called only from createDataHealth, wired once in app.ts:1379 to the file-backed store; dataHealth.test.ts also uses a file-backed context, so db.location() is never null.
  - Evidence: store.dataHealth.scan only from dataHealth.ts:481/:513 via createDataHealth, registered once (app.ts:1379) with the file-backed store (app.ts:400, resourceStore.ts:1067); tests are file-backed; no string access. path/tmpdir/backup/fs imports are branch-only.
- **`HOST-E1-7`** · safe-to-delete · confirmed (Opus verifier) · `server/src/app.ts:1584` · server
  - The server context's remoteCommands member and the relay's exposed sweep member (remoteCommands.ts:241) are read by nothing
  - Trigger: None: rg for '.remoteCommands', 'commands.sweep', 'remoteCommands.sweep' across server, src, util, e2e and tests returns nothing; the relay calls sweep only internally.
  - Evidence: Code as quoted (app.ts:1584, remoteCommands.ts:241). Repo-wide rg incl. vendored payloads: remoteCommands local read only at app.ts:460,870,1227; no context.remoteCommands, destructuring or generic context access; no .sweep on the relay in routes, tests, util or probes; never used in git history.
- **`HOST-E2-2`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/dataHealth.ts:304` · server
  - The scan's no-save-path mode (if (!savePath) continue) and scanSignal's no-shutdown branch are unreachable: the one caller always supplies both
  - Trigger: None: the only scans are createDataHealth's (:481, :513); its only caller (app.ts:1379) always passes savePath (a string, app.ts:345) and shutdown (app.ts:1380); no test calls a scan directly.
  - Evidence: Scans run only at dataHealth.ts:481 and :513. The one caller (app.ts:1379) always passes shutdown (an AbortController signal at :486) and savePath (app.ts:345, from listenConfig.ts:60, never empty). The test proxy spreads the original workerData. So :304 and the no-shutdown branch at :463 are unreachable.
- **`HOST-E2-3`** · safe-to-delete · confirmed (Opus verifier) · `server/src/app.ts:329` · server
  - Five createServerContext options (maintenanceIntervalMs, transformersMaxCacheBytes, chatTrashPurge, characterTrashPurge, remoteCommandOptions.limits) are passed by no caller; the remote-command routes' bodyBytes is fed only by one of them
  - Trigger: None: main.ts:53-58, testSupport.ts:102-127 and every test construction pass none of them (rg output in notes); reads at app.ts:404, :602, :1231, :1260, :1266, :1627 always take the default.
  - Evidence: A repo-wide rg (util, e2e and docs probes included) finds the five options only in app.ts. createTestServer forwards only remoteCommandOptions, and tests pass only now. registerRemoteCommandRoutes has one caller (app.ts:1226). The caps line at self-host-server.md:371 would need an edit.
- **`HOST-E2-4`** · safe-to-delete · confirmed (Opus verifier) · `server/src/routes/storage.ts:570` · server
  - registerStorageRoutes' missingVerification option is passed by no caller, and its stagingBudget and maxWriteBytes fallbacks (:574-575) are never reached
  - Trigger: None: the only caller is app.ts:1362, which passes stagingBudget and maxWriteBytes and no missingVerification; no test calls registerStorageRoutes.
  - Evidence: registerStorageRoutes has one caller, app.ts:1362-1372. It passes stagingBudget and maxWriteBytes and never missingVerification. No test calls it. So storage.ts:570 and :1162 are dead, and the fallbacks at :574-575 are never reached.
- **`HOST-E2-5`** · safe-to-delete · confirmed (Opus verifier) · `server/src/remoteCommands.ts:105` · server
  - The relay's timers injection option is passed by no caller
  - Trigger: None: app.ts:468 passes a spread typed {now, limits}; the three test constructions (remoteCommands.test.ts:625, :889, :928) omit it and use vi fake timers.
  - Evidence: The relay is built only at app.ts:468 (its option type has only now and limits) and at remoteCommands.test.ts:625, :889 and :928, which pass no timers. Both suites install fake timers before construction, so switching to globals changes no test.
- **`HOST-E2-6`** · safe-to-delete · confirmed (Opus verifier) · `server/src/http/stagingBudget.ts:10` · server
  - The staging budget's maxBytes option is passed by no caller; the cap is always 16 GiB
  - Trigger: None: createStagingBudget is called at app.ts:1361, storage.ts:575 and backups.ts:137 with statfs or nothing; no test builds a staging budget.
  - Evidence: createStagingBudget is called only at app.ts:1361 (statfs), storage.ts:575 (no options) and backups.ts:137 (statfs). No test references it, so maxBytes is always 16 GiB.
- **`HOST-E2-7`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/durableWrite.ts:135` · server
  - writeFileDurableSync and writeFileDurable take a tempDir option that no caller passes
  - Trigger: None: every call (pushService.ts:207, :450; auth.ts:154, :272, :317; snapshots.ts:247, :434; durableWrite.test.ts) passes mode, fs, or nothing; rg 'tempDir:' is empty.
  - Evidence: durableWrite.ts:132/135/158/162 as quoted. Repo-wide rg --no-ignore-dot: every writeFileDurable\* call (pushService 207/450, auth 154/272/317, snapshots 247/434, tests) passes a literal {mode}/{fs}/none; no forwarding, no barrel. Unused since 9c460b847 added it; not recorded.
- **`HOST-EG-1`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/sqliteMaintenance.ts:26` · server
  - StorageMetrics.walBytes and pageSize are read by nothing, in product or tests; the one product caller (snapshot compaction) pays for them with a WAL statSync that always throws ENOENT and a page_size pragma
  - Trigger: Take any snapshot (periodic tick after a write, manual, or a repair/restore safety snapshot): snapshots.ts:375 calls storageMetrics on the rollback-journal copy; :26 statSync of \<copy>-wal throws ENOENT, :33 reads page_size; nothing reads walBytes or pageSize.
  - Evidence: rg for walBytes/pageSize (no-ignore-dot) hits only sqliteMaintenance.ts:9-10,24-34. The only product caller, snapshots.ts:375-381, reads autoVacuum/freelistCount/pageCount. Tests read the same fields. backupTo sets journal_mode=DELETE (resourceStore.ts:4483), so :26 always hits ENOENT. Low cost.
- **`HOST-E1-5`** · test-only · confirmed (Opus verifier) · `server/src/push/pushService.ts:614` · server
  - PushService.upsert is called only by tests; the subscription route uses register
  - Trigger: None in production: rg '\\.upsert\\(' finds 29 calls, all in server/src/tests/push.test.ts; routes/push.ts:68 calls push.register.
  - Evidence: pushService.ts:614 upsert; product code uses publicKey/register/remove/send/close/drain only (routes/push.ts:68, completionHolds, runSetup Pick\<send>); all 29 .upsert calls on a push service are in server/src/tests/push.test.ts.

## LIVE (chat-checkpoints, chat-metadata, live-update-feed, live-updates)

4 kept: 1 safe-to-delete, 3 test-only.

- **`LIVE-E1-3`** · safe-to-delete · confirmed (Opus verifier) · `server/src/routes/events.ts:82` · server
  - The protocols WeakMap is written at every live-update socket attach and never read
  - Trigger: None (no behavior): protocols.set at events.ts:178 on each attach; rg finds no get/has anywhere. Guide live-update-feed Limitations names the map and needs rewording.
  - Evidence: rg -w protocols finds only events.ts:82 and :178 plus prose; protocols.get/has gives no output. Function-local, not returned. Plan D4 (a future floor) and Q8 do not read it, and the floor is not planned. The guide bullet at live-update-feed.md:190 and the header comment need rewording.
- **`LIVE-E1-4`** · test-only · confirmed (Opus verifier) · `src/ts/network/eventFeed.ts:673` · client
  - stopEventFeed has no product caller; only tests and a boot mock call it
  - Trigger: None: rg -w stopEventFeed finds only the definition, src/ts/tests/bootMocks.ts and test files; bootstrap.ts imports only startEventFeed.
  - Evidence: rg -w stopEventFeed over the repo (--no-ignore-dot) finds the definition at eventFeed.ts:673, a guide file list, bootMocks.ts:279 and test files only. Product importers (bootstrap.ts:46 etc.) never name it. It is already labelled "(tests)", so the value is low.
- **`LIVE-E1-5`** · test-only · confirmed (Opus verifier) · `server/src/routes/events.ts:345` · server
  - The event sockets' size() method is called only by server/src/tests/events.test.ts
  - Trigger: None: eventSockets.size() appears only at events.test.ts:566, :671, :968; app.ts uses isHost, sendToClient, clientName, close, handleUpgrade.
  - Evidence: size() calls appear only in server/src/tests/events.test.ts (7 sites). Product uses of eventSockets (app.ts:470,471,554,869,1583,1606) never call size. rg for .size() in product code gives no output.
- **`LIVE-E3-1`** · test-only · confirmed (Opus verifier) · `shared/rerollCandidates.ts:213` · server/shared
  - trimCandidates' previousId parameter is passed only by shared/tests/rerollCandidates.test.ts; in production its id terms are constant true, the second drop loop (:251-253) adds nothing, and the fallback search (:267) never changes the index
  - Trigger: None in product: runner.ts:1348 and importCharacters.ts:757 call trimCandidates(message, notice); only rerollCandidates.test.ts:89-93 passes "reply-1". The last product caller passing the id was removed in c7f9f2269. Delete vs re-wire is the owner's call.
  - Evidence: Only shared/tests/rerollCandidates.test.ts:89-93 passes previousId; runner.ts:1348 and importCharacters.ts:757 pass two args and all ids are non-empty strings (normalized on read, UUIDs), so :249/:266 id terms are true, :251-253 never adds, :267 never changes index. Not in backlog or guides.

## LLM1 (llm-requests)

6 kept: 5 safe-to-delete, 1 test-only.

- **`LLM1-E1-6`** · safe-to-delete · confirmed (Opus verifier) · `server/src/llm/google.ts:656` · server
  - requestGoogle's previewBody branch cannot run: both callers are past the preview return
  - Trigger: None reaches it: requestGoogle is private; google.ts:619 runs after the preview return at 608 and :836 is the buffered tool loop, both with previewBody false. The format test at 653 is always true (request.ts:657-659).
  - Evidence: requestGoogle is module-private and its callers are google.ts:619, after the previewBody return at :608-617 on the same arg, and :836 in the buffered branch. No server code assigns previewBody. The rerun rg with --no-ignore-dot found no other reference, and a preview test gets the identical result from :608.
- **`LLM1-E1-7`** · safe-to-delete · confirmed (Opus verifier) · `server/src/llm/anthropic.ts:1200` · server
  - Empty, unreachable tool_use branch in requestClaudeHTTP's final text loop
  - Trigger: None: hasToolUse (anthropic.ts:1087) makes the block at 1089-1177 return whenever any content block is tool_use, so the empty if at 1200-1201 never runs.
  - Evidence: anthropic.ts:1087 hasToolUse=contents.some(tool_use); block 1089-1177 always returns at 1176, no await or write to contents before the loop at 1178, so the empty if at 1200-1201 is unreachable and does nothing. Not recorded in backlog or audits.
- **`LLM1-E1-9`** · safe-to-delete · confirmed (Opus verifier) · `server/src/llm/nai.ts:60` · server
  - Unused `export type { NAISettings }` re-export in nai.ts
  - Trigger: None: the only importer of nai.ts (request.ts:23) takes NovelAIBadWordIds and stringlizeNAIChat; shared/presetTemplates.ts imports NAISettings from shared/settings.ts directly.
  - Evidence: Sole importer of nai.ts is request.ts:23 {NovelAIBadWordIds, stringlizeNAIChat}; no export-star, dynamic import, risuai.d.ts or upstream-harness use; NAISettings type imports go to shared/settings.ts (presetTemplates.ts:2, database.ts:25).
- **`LLM1-E2-2`** · safe-to-delete · confirmed (Opus verifier) · `server/src/llm/openAI/responses.ts:426` · server
  - IncompleteResponseError's reason and partialText fields are written and never read
  - Trigger: None: the module-private class sets both fields in its constructor (since 89c5a8447); every consumer and test reads only the error's message and noRetry.
  - Evidence: responses.ts:425-433 sets fields on a module-private class. The repo-wide rg --no-ignore-dot finds only that file. Readers use message/noRetry only (:628, errorText requests.ts:1805, tests :584 toMatchObject). No generic serializer copies them, and both values stay in message.
- **`LLM1-E3-2`** · safe-to-delete · confirmed (Opus verifier) · `server/src/llm/openAI/types.ts:119` · server
  - OpenAIChatExtra.function and OpenAIChatFull.function_call (legacy OpenAI function-calling type members) are never written or read
  - Trigger: None (type-only). rg finds no reader or writer of OpenAIChatExtra.function; OpenAIChatFull's two uses (openAI/requests.ts:412, :838) read only msg.content.
  - Evidence: Type-only members types.ts:100-103, :119-124. Every function: literal is in tool_calls/body.tools (requests.ts:147,:604,:1337); OpenAIChatFull reads only msg.content (:415,:839); no barrel, test or other import of openAI/types; risuai.d.ts:239 is its own type.
- **`LLM1-E1-8`** · test-only · confirmed (Opus verifier) · `server/src/llm/openAI/responses.ts:340` · server
  - toExternalResponsesBody strips \_\_lastOutput, which no product code writes since 89c5a8447
  - Trigger: Product code never sets body.\_\_lastOutput since 89c5a8447 removed its writes; only server/src/tests/llmResponsesApi.test.ts:715 supplies it and :389 checks it is stripped.
  - Evidence: Whole-tree rg --no-ignore-dot for lastOutput: only responses.ts:340 and llmResponsesApi.test.ts:389,715. 89c5a8447 removed every write and the reader. Only a user additional param literally named \_\_lastOutput (shared.ts:234) could carry it. Not recorded.

## LLM2 (llm-requests)

12 kept: 8 safe-to-delete, 1 test-only, 3 owner-decision.

- **`LLM2-E1-5`** · safe-to-delete · confirmed (Opus verifier) · `server/src/llm/settings.ts:243` · server
  - RequestDb.autoSuggestPrefix is projected and never read on the server; it is the only reason a tab request reads and parses the whole ui record
  - Trigger: rg autoSuggestPrefix over server: only the write at settings.ts:243, the type at :53, normalize/ui.ts and test fixtures; loadRequestDb reads the ui singleton (:138) only for it.
  - Evidence: rg --no-ignore-dot autoSuggestPrefix: only writer settings.ts:243, type :53, normalize, shared types, fixtures. No computed-key db read, and RequestDb never reaches the tab or plugins. Dropping ui changes the :204 guard and the jobScope/displayScope tuples.
- **`LLM2-E1-7`** · safe-to-delete · confirmed (Opus verifier) · `server/src/llm/transport.ts:38` · server
  - Transport argument fields of the browser routing (plainFetchForce, plainFetchDeforce, useRisuToken, useRisuTk, networkRoute) are never read by the server transport
  - Trigger: rg 'arg\\.(plainFetchForce\|plainFetchDeforce\|useRisuToken\|useRisuTk\|networkRoute)' server/src/llm/transport.ts is empty; only writers exist (anthropic.ts:413, OpenAI/Responses adapters' networkRoute).
  - Evidence: transport.ts fetchBuffered (:431-512) and fetchStream (:514-612) and both wrappers (requests.ts:679-688, :1597-1611 reads only method/cleanup) never read the five fields; rg over server/shared/e2e/util shows only declarations and writers (anthropic.ts:413, OpenAI adapters). Not recorded.
- **`LLM2-E1-9`** · safe-to-delete · confirmed (Opus verifier) · `server/src/llm/request.ts:59` · server
  - The ToolCall type and RequestDataArgumentExtended.escape field in request.ts are declared and never used
  - Trigger: rg -w ToolCall finds only request.ts:59 for this type (other hits are openAI/types.ts's own interface); no import from request.ts; rg '\\.escape\\b\|escape:' server/src/llm is empty (outer.ts:147 strips escape).
  - Evidence: Repo-wide rg -w ToolCall: only request.ts:59, the client's own type, and openAI/types.ts's separate interface. escape is stripped at outer.ts:147 and is not in REQUEST_ARG_KEYS, and no adapter reads arg.escape. b83908a76 did not touch request.ts.
- **`LLM2-E1-10`** · safe-to-delete · confirmed (Opus verifier) · `server/src/llm/shared.ts:24` · server
  - The ModelModeExtended type re-export (and its import at :6) in server/src/llm/shared.ts has no importer
  - Trigger: Multiline rg for any import of ModelModeExtended from a relative shared.ts across server/src/shared/e2e is empty; no export \* barrel re-exports the file.
  - Evidence: Every ModelModeExtended import (multiline search over server/shared/e2e/src) names shared/llm/request.ts or the client's request/shared. None names server/src/llm/shared.ts, and nothing re-exports it through a barrel or namespace import.
- **`LLM2-E2-3`** · safe-to-delete · confirmed (Opus verifier) · `server/src/llm/settings.ts:239` · server
  - RequestDb.personaPrompt is projected from the selected persona and nothing reads it through a RequestDb (sibling of LLM2-E1-5)
  - Trigger: Not applicable (dead field): rg of personaPrompt in server/src/llm shows only settings.ts:18/52/79/239; every other server reader uses scope.db, an exported db, or a persona record.
  - Evidence: settings.ts:239-242 writes it. Every .personaPrompt reader takes scope.db, a persona or an export (assemble.ts:1424, cbsHost.ts:311, runSetup.ts:502, runner.ts:1657). No computed-key read, cast or serialization of a RequestDb, and no client or test use.
- **`LLM2-E2-5`** · safe-to-delete · confirmed (Opus verifier) · `server/src/llm/util.ts:44` · server
  - simplifySchema's args.upperType option is never passed and never read; args is only threaded through the recursion
  - Trigger: Not applicable: rg upperType finds only util.ts:44 and the tab copy src/ts/util.ts:790; all six simplifySchema callers pass one argument; git log -G args.upperType is empty.
  - Evidence: util.ts:41-113 only passes args down (:66, :73, :109) and never reads upperType. All six server callers pass one argument. upperType otherwise appears only in the tab's copy (src/ts/util.ts:790, another cut). No test or guide mirror contract.
- **`LLM2-E2-6`** · safe-to-delete · confirmed (Opus verifier) · `server/src/llm/stringlize.ts:41` · server
  - getStopStrings's suggesting branch cannot run: both callers pass false
  - Trigger: Not applicable: callers request.ts:967 and :1144 both pass false; git log -G for a true argument is empty.
  - Evidence: Both callers pass false (request.ts:967, :1144), with no other caller or test repo-wide and no history of passing true. The tab's getStopStrings has no caller and is no server contract.
- **`LLM2-E3-2`** · safe-to-delete · confirmed (Opus verifier) · `server/src/llm/request.ts:552` · server
  - requestChatDataMain rebinds ctx.getModelInfo to a cloning wrapper on every attempt and nothing calls it; its last reader was removed by dbac134ba
  - Trigger: Not applicable: rg for getModelInfo finds only resolveRequestModel (request.ts:482, called before the rebinding) and other hosts' own members; no adapter or test calls a context's getModelInfo.
  - Evidence: request.ts:552 wrapper never invoked: only ctx.getModelInfo read is request.ts:482 before rebinding; adapters forward ctx only as Picks without it; no string key, plugin API, or test reader; dbac134ba removed the last post-rebinding read.
- **`LLM2-E1-11`** · test-only · confirmed (Opus verifier) · `server/src/llm/requests.ts:1798` · server
  - LlmRequests.liveIds is a product API member that only tests call
  - Trigger: rg liveIds: requests.ts:1798 plus llmRoutes.test.ts, requestCapture.test.ts, llmLegacyFormats.test.ts, llmRequests.jobs.test.ts; no product caller.
  - Evidence: Only the definition outside tests (requests.ts:1798, a seam documented as test-only). Tests call it 54 times across 5 files, not the finder's 9 (it missed llmRequests.test.ts). No run-time cost, so I do not recommend removing it.
- **`LLM2-E1-6`** · owner-decision · confirmed (Opus verifier) · `server/src/routes/llm.ts:174` · client/server/shared
  - The tab's dynamicModel descriptor hint is sent, validated and copied into LlmRequestBody, and nothing reads it since the server resolves dynamic ids from the id
  - Trigger: Tab request with a dynamic\_\* model: client transport.ts:240 sends dynamicModel; routes/llm.ts:174 validates, :218 copies; requests.ts never reads it (dynamicModelFor at :1534); llmRequests.test.ts:267 asserts it is ignored.
  - Evidence: No reader of LlmRequestBody.dynamicModel. Writers: client transport.ts:240/:420; the route validates and copies it (llm.ts:174, :218). Ids resolve via dynamicModelFor (requests.ts:1835). Tests pin the 400 refusal and the ignored hint, so dropping it is a protocol change.
- **`LLM2-E1-8`** · owner-decision · confirmed (Opus verifier) · `shared/llm.ts:15` · client/shared
  - LLMFlags.hasCache (5) and LLMFlags.poolSupported (11) have no reader on either runtime, yet the custom-flag editors still offer them as toggles
  - Trigger: Toggle hasCache/poolSupported in ModelProfileEditor.svelte:406 or CustomModelsSettings.svelte:198/:204: no flags.includes of either code exists; poolSupported's reader was removed upstream in ccebb4d66.
  - Evidence: No named, numeric or dynamic read of codes 5/11 on either runtime. The live toggles at CustomModelsSettings.svelte:198,204 and ModelProfileEditor.svelte:406 (hasCache only) and stored flags make removal the owner's call; the codes stay defined (D5).
- **`LLM2-E2-4`** · owner-decision · confirmed (Opus verifier) · `server/src/routes/llm.ts:44` · client/server/shared
  - The useEmotion request argument has had no writer since 2023 and no reader since 2025, yet stays in RequestArgs, REQUEST_ARG_KEYS and the route's strict allowlist; the Q14 record names only isGroupChat
  - Trigger: Not applicable (no writer): tab transport.ts:205 copies REQUEST_ARG_KEYS (useEmotion never set) -> routes/llm.ts:59-63 accepts, :91-95 validates -> nothing reads; removal would 400 a body carrying it.
  - Evidence: A repo-wide rg (no-ignore-dot) finds only the 4 type/allowlist lines. The last reader went in c3d83e225 (2025-06) and no tab caller sets it. The strict allowlist (routes/llm.ts:59-63) is a live reference for third-party clients. Q14 (deferred-work.md:310) names only isGroupChat.

## LLM3 (llm-requests)

10 kept: 8 safe-to-delete, 2 test-only.

- **`LLM3-E1-7`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/process/request/shared.ts:252` · client
  - The tab copy of applyParameters keeps reasoning, verbosity, thinking, top_a, capability-marker, ignoreTopKIfZero, rename and modelId paths its only caller never reaches
  - Trigger: Reference check: the only product caller (request.ts:832) passes a fixed 7-parameter sampling list, rename {}, no ignoreTopKIfZero; the one test passes only temperature.
  - Evidence: Only caller request.ts:832 passes a fixed 7-param list, rename {}, no ignoreTopKIfZero; the only test passes \["temperature"\]. No other importer. The change must also update the chatBindingViews test (modelId) and the mirror recipe in llm-requests.md:318.
- **`LLM3-E1-8`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/process/request/request.ts:776` · client
  - requestChatDataMain writes bias, currentChar, useStreaming, continue, biasString, multiGen, extractJson onto the argument; neither tab adapter reads them
  - Trigger: Reference check: requestPlugin (request.ts:808-904) and requestWebLLM (:906-966) read none of the fields set at :774-783; interface members multiGen, customURL, key, additionalOutput, saveSignatures are never set or read.
  - Evidence: targ===arg (request.ts:704). Each attempt gets a fresh spread (:464) or a plugin literal (v3:4708) that is never read back. requestPlugin and requestWebLLM read none of these fields. The server path uses `original` from before the writes. The scopedPresetRoot at :783 cannot throw after :772.
- **`LLM3-E1-9`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/UI/ModelList.svelte:165` · client
  - ModelList's blankable, excludesPrefix, noMargin, onChange, onclick props (and OpenrouterProviderList's onChange, onclick) are passed by no caller
  - Trigger: Reference check: the sole ModelList caller (ModelProfileEditor.svelte:110) passes value and profileId; the three OpenrouterProviderList uses pass bind:value and options only; last users removed in 91e35c5b9.
  - Evidence: The sole ModelList mount (ModelProfileEditor.svelte:110) passes value and profileId. The three OpenrouterProviderList mounts (OpenrouterSettings:51,85,119) pass value and options. No spreads, globs or test mounts. Keep stopPropagation.
- **`LLM3-E1-10`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/model/ollama.ts:55` · client
  - getOllamaModels's local-host branch is unreachable: every caller passes "cloud"
  - Trigger: Reference check: callers are ModelProfileEditor.svelte:166 and discovery.test.ts:112, both with "cloud"; true since the function was added in 0a613b99f.
  - Evidence: Both callers (ModelProfileEditor.svelte:166 and discovery.test.ts:112) pass "cloud". The local model is a plain TextInput (:208-219). The ollama_models interceptor stays used by the cloud call.
- **`LLM3-E1-11`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/model/openrouter.ts:76` · client
  - getOpenRouterModels builds a legacy name and priceDisplay per model that nothing reads
  - Trigger: Reference check: the only consumer maps results through toModelGridItem (openrouter.ts:117-146), which reads cleanName and the per-million prices, never name or priceDisplay.
  - Evidence: The only consumer maps the results through toModelGridItem (ModelProfileEditor:303, openrouter.ts:117-146), which never reads name or priceDisplay. priceDisplay is referenced only in openrouter.ts, no test asserts the fields, and risuai.d.ts has no OpenRouter model type.
- **`LLM3-E1-12`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/process/request/request.ts:61` · client
  - The exported ToolCall type in the tab request module is referenced nowhere
  - Trigger: Reference check: rg -w ToolCall finds only the server's own copies (server/src/llm/request.ts:59, openAI/types.ts:90) and this unused definition.
  - Evidence: `rg -w ToolCall` over src/e2e/util/public/shared finds only request.ts:61. The server's ToolCall is its own (openAI/types.ts), and the server never imports the tab module. risuai.d.ts has only MCPToolCall\* names.
- **`LLM3-E2-2`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/process/request/request.ts:819` · client
  - The tab's previewBody branches (plugin, WebLLM, response-check skip) and the requestDataArgument members continue, biasString, chatId, extractJson, imageResponse, rememberToolUsage, PresensePenalty, frequencyPenalty have no writer, product or test
  - Trigger: None: no product caller or test sets these members (last previewBody writer removed in 12ed3baec). Probe is the reference check: rg previewBody src e2e util public shows only the declaration and three readers.
  - Evidence: No product literal or request test sets previewBody or the eight members. The server's provider callback calls the plugin directly (jobChannel.ts:1237-1253), not requestPlugin. The continue/biasString/extractJson reads at :777-783 (LLM3-E1-8) must go in the same change.
- **`LLM3-E2-3`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/model/nanogpt.ts:229` · client
  - NanoGPT discovery builds max_output_tokens and capabilities for every listed model and nothing reads them (sibling of LLM3-E1-11)
  - Trigger: None reaches a reader: the only consumer (ModelProfileEditor.svelte:267) maps through toModelGridItem, which never reads either field. Probe is the reference check (rg max_output_tokens\|.capabilities src).
  - Evidence: rg finds max_output_tokens and NanoGPT capabilities only in nanogpt.ts. The sole consumer, ModelProfileEditor.svelte:267-274, maps through toModelGridItem, which reads neither field; ModelGridItem has neither. discovery.test.ts checks only ids and auxFetch calls.
- **`LLM3-E2-1`** · test-only · confirmed (Opus verifier) · `src/ts/process/request/request.ts:422` · client
  - The tab's escape handling (forceStreaming clearing, bufferStreamedReply, the risuEscape step) runs only in tests: no tab caller has set escape since the browser generation path was removed
  - Trigger: None in product code: every requestChatData caller passes a literal without escape; only requestPresetScope.test.ts:191,220 sets it. Probe is the reference check (rg "\\bescape\\s\*:" src e2e util public).
  - Evidence: None of the 11 product requestChatData literals sets escape or forceStreaming. Plugin runLLMModel goes to requestChatDataMain, which never reads escape. Only requestPresetScope.test.ts:191,220 reaches request.ts:422-504 and bufferStreamedReply. The writer went in 12ed3baec.
- **`LLM3-E3-1`** · test-only · confirmed (Opus verifier) · `src/ts/process/request/transport.ts:171` · client
  - requestServer's branch for a chat request without a plugin context (fresh binding read, local chatBindingIncomplete refusal) runs only in tests: its only product caller always supplies a context for a chat
  - Trigger: None in product: requestChatDataMain (request.ts:695-697) sets pluginContext = capturePluginContext(chatRef) (always an object) before snapshotting original (:703) and calling requestServer (:759), so the first branch always wins. Only transport.test.ts:718-769, :785-845 reach it.
  - Evidence: Only product call is request.ts:759. Before it, request.ts:695-697 sets pluginContext for every chatRef (capturePluginContext returns an object for any non-null ref, pluginContext.ts:70-87), and :703 copies it into original, so transport.ts:171-176 is reached only by transport.test.ts:718+ and :771+. Not recorded anywhere.

## LOREOOC (lorebook-editor, ooc-session)

4 kept: 1 safe-to-delete, 1 test-only, 2 owner-decision.

- **`LOREOOC-E3-1`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/ooc/oocSession.svelte.ts:236` · client
  - language.ooc.requestFailed and language.ooc.pluginsWithheld (en.ts:138/146, ko.ts:109/117) are never shown: every problem() call with those kinds passes its own message, so the default lookup language.ooc\[kind\], their only reader, never runs for them
  - Trigger: Not applicable (dead strings). problem() is called with pluginsWithheld only at :299 with auxRefusal, and with requestFailed only at :426 (result.message, a required string) and :485 (error text); the default at :236 is evaluated only for an undefined message.
  - Evidence: Default at oocSession.svelte.ts:236 is the only language.ooc\[kind\] reader; every call with these kinds passes a string (:299 truthy auxRefusal, :426 string message, :485). No test, alias or plugin API reads the texts. To delete them, problem's default type must also be narrowed.
- **`LOREOOC-E2-3`** · test-only · confirmed (Opus verifier) · `src/ts/ooc/oocSession.svelte.ts:95` · client
  - OocSegmentView.anchorMessageId is computed for every segment by readOocSegments and read only by tests; OocPanel never reads it
  - Trigger: Not applicable: OocPanel reads only segment id, current and exchanges; only oocSession.test.ts:713 and OocPanel.test.ts fixtures reference the field.
  - Evidence: OocPanel reads only id/current/exchanges of segments (:89-439); anchor state comes from oocAnchorKnowledge. Only oocSession.test.ts:713 and OocPanel.test.ts fixtures use the view field. Gain negligible (one property copy per segment).
- **`LOREOOC-EG-1`** · owner-decision · confirmed (Opus verifier) · `src/lib/SideBars/LoreBook/LoreBookSetting.svelte:190` · client
  - The LoreBook+ (lorePlus) checkbox, its prop threaded through LoreBookList/LoreBookData/LoreEntryFields, and its label and help strings in 7 locales serve a feature nothing reads since upstream 706e208f5; turning it on only hides live activation fields
  - Trigger: Turn on useExperimental, open a character's lorebook Settings sub-tab, tick LoreBook+. Sends match exactly as before (no reader in shared/server/src/ts), while root entries lose their key, secondkey, insertorder, selective and useRegex fields, which activation.ts:375/:388/:652-669 still reads.
  - Evidence: Rerun rg (incl. --no-ignore-dot, risuai.d.ts, tests): lorePlus is read only by UI guards; type, snapshot list and card I/O are live refs. Reader removed upstream 706e208f5. Card import (characterCards.ts:1464) can also set it. Not in backlog/audits; upstream parity.
- **`LOREOOC-EG-2`** · owner-decision · confirmed, narrower (Opus verifier) · `src/lib/SideBars/LoreBook/LoreEntryFields.svelte:67` · client
  - The entry's Probability input edits activationPercent, which no prompt-time code reads (retired by the bookVersion 2 @@probability conversion); it shows on entries imported unconverted, and editing it changes nothing
  - Trigger: Import an old RisuAI lorebook (no bookVersion, activationPercent: 30) on the CHAT sub-tab (lorebook.svelte.ts:264 skips upgradeLorebook). Open the entry: Probability 30 is shown and editable; 0 or 100 makes no difference, since activation has no reader for it.
  - Evidence: No prompt-time reader (activation reads only @@probability, activation.ts:619); input shows on unconverted chat-local/module imports. Narrower: edited value feeds upgradeLorebook after export and re-import (modules.ts:66-68, lorebook.svelte.ts:252, modules.ts:356) and card export.

## MCP (mcp)

5 kept: 3 safe-to-delete, 2 test-only.

- **`MCP-E1-10`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/process/mcp/mcplib.ts:651` · client
  - MCPClient.getCapabilities, loadPrompt, ping, write-only sseResponses, never-assigned onDestroy hook, and the constructor's debug option have no caller in product or tests
  - Trigger: None: rg over src, server, shared, e2e, util, public (with --no-ignore-dot) finds only the declarations; MCPClient is built only at mcp.ts:231 and never handed to plugins.
  - Evidence: rg --no-ignore-dot over the repo finds only the declarations of getCapabilities, loadPrompt, ping(), sseResponses, onDestroy (assigned nowhere) and debug (no caller passes it). Tests use request("ping"). No dynamic key, plugin API or risuai.d.ts reference. Not recorded.
- **`MCP-E1-12`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/process/mcp/aiaccess.ts:18` · client
  - AIAccessClient declares private directoryHandle and initialized fields that nothing reads or writes
  - Trigger: None: rg "directoryHandle\|initialized" in aiaccess.ts finds only lines 18-19; the fields are private and no test names the class.
  - Evidence: aiaccess.ts:18-19 private fields are never read or written in the 52-line file. The base MCPClientLike declares neither, and no duck-typed .initialized or .directoryHandle reader exists in src/ts or src/lib. The class is built only at mcp.ts:178.
- **`MCP-E1-13`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/process/mcp/googlesearchclient.ts:349` · client
  - GoogleSearchClient.destroy() is unreachable: the tab registry never destroys TAB_MCP_IDENTIFIERS clients and no test calls it
  - Trigger: None: every product .destroy() call in mcp.ts (lines 90, 238, 242, 257) is guarded away from internal:googlesearch or targets a remote MCPClient; tests never call it.
  - Evidence: Override at googlesearchclient.ts:349 is never called. Registry destroys (mcp.ts:257, :90 via destroyWhenFree filled at :255) sit behind !TAB_MCP_IDENTIFIERS (:253), which lists internal:googlesearch. tabClients and jobChannel never destroy. No test calls it. Base no-op stays.
- **`MCP-E1-11`** · test-only · confirmed (Opus verifier) · `src/ts/process/mcp/mcplib.ts:1066` · client
  - MCPClient.getPromptList (cached.prompts, the prompts kind of listEntries, MCPPrompt) and the customTransport branch of request are reached only by mcplib.test.ts
  - Trigger: None in the product: getPromptList is called only at mcplib.test.ts:513 and customTransport is set only at mcplib.test.ts:851.
  - Evidence: getPromptList, MCPPrompt, cached.prompts and the prompts kind of listEntries are reached only from mcplib.test.ts:483-513. customTransport is reached only from mcplib.test.ts:851, and its own comment at :134 says no app caller uses it. The guide and server header describe them but do not record a keep decision.
- **`MCP-E2-4`** · test-only · confirmed (Opus verifier) · `src/ts/process/mcp/mcplib.ts:196` · client
  - The MCPClient constructor's accessToken option is passed only by mcplibStreams.test.ts:114; the one product construction (mcp.ts:231) passes no options
  - Trigger: None in product: rg "new MCPClient\\(" shows mcp.ts:231 without options and tests only; rg "arg\\.accessToken" shows only mcplib.ts:191-197. Sibling of MCP-E1-10/E1-11.
  - Evidence: Reran rg with --no-ignore-dot: only product construction is mcp.ts:231 (no options); only mcplibStreams.test.ts:114 passes {accessToken}. No subclass, string key, plugin or d.ts exposure. MCP-E1-10 covered only the debug option.

## MEDIA (embeddings, media-aux)

6 kept: 4 safe-to-delete, 2 test-only.

- **`MEDIA-E1-10`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/process/transformers.ts:79` · client
  - Tab runSummarizer and runImageEmbedding have no caller
  - Trigger: rg '\\brunImageEmbedding\\b' / '\\brunSummarizer\\b' (no-ignore-dot): only the definitions, the guide line, server comments, the server service's own runSummarizer, and a key in memoryOracle.test.ts's vi.mock factory. No importer.
  - Evidence: rg --no-ignore-dot for runSummarizer/runImageEmbedding: only definitions, same-named server service members, comments, the guide, and a vi.mock factory key (memoryOracle.test.ts:67). No dynamic import, glob, or plugin API exposes them.
- **`MEDIA-E1-11`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/process/memory/hypamemory.ts:193` · client
  - Tab HypaProcesser.oaikey is never assigned, so the own-key globalFetch branch is unreachable; testText, similarityCheck and cosineSimilarity have no caller
  - Trigger: rg '\\boaikey\\b', '\\btestText\\b', '\\bsimilarityCheck\\b', '\\bcosineSimilarity\\b' (no-ignore-dot): no tab assignment or call; retrieve.ts imports the server's cosineSimilarity.
  - Evidence: Tab oaikey never assigned (only reads at hypamemory.ts:193,195), so the own-key arm is unreachable; testText, similarityCheck, tab cosineSimilarity have no caller, including subclass HypaProcesserEx and all hypamemory importers.
- **`MEDIA-E1-12`** · safe-to-delete · confirmed (Opus verifier) · `server/src/prompt/embeddings.ts:1040` · server
  - Server HypaProcesser.similarityCheck and localModels.gpuModels have no reader
  - Trigger: rg '\\bsimilarityCheck\\b' returns the two definitions only; rg gpuModels finds only the server definition (:177) and tab-only readers of the tab's own localModels.
  - Evidence: Server similarityCheck: two definitions only. Server localModels is read only as .models (embeddings.ts:535,903,1476); gpuModels hits elsewhere are the tab's own object. sendProbe, Lua, MCP never reach them.
- **`MEDIA-E1-15`** · safe-to-delete · confirmed (Opus verifier) · `server/src/prompt/transformers.ts:597` · server
  - The transformers service's exposed cacheStats member (and TransformersService.cacheStats?) has no consumer; only the internal function is used
  - Trigger: rg cacheStats (excluding assetThumbnails and its storageGc tests) returns only transformers.ts:49,256,297,318,597; ModelCacheStats has no importer.
  - Evidence: rg --no-ignore-dot for cacheStats\|ModelCacheStats finds only transformers.ts:47,49,256,297,298,318,597 plus the unrelated thumbnails cache. The spreads at jobTiming.ts:213 and embeddings.ts:128 copy it but nothing reads it, and no test calls it.
- **`MEDIA-E1-13`** · test-only · confirmed (Opus verifier) · verifier's rating note: test-only (oaiKey option part: safe-to-delete) · `server/src/prompt/embeddings.ts:848` · server
  - Server HypaProcesser.oaikey is set only by tests; HypaProcessorV2.similaritySearchScored (single query) and the oaiKey option are used only by tests
  - Trigger: rg '\\boaikey\\b': assignments only in embeddings.test.ts:349,1824. Production new HypaProcessorV2 (hypav3:2140,2389) passes only rateLimiter; the single-query V2 search is called only in embeddings.test.ts.
  - Evidence: oaikey set only at embeddings.test.ts:349,1824; V2 built only at hypav3.ts:2140,2389 with {rateLimiter}, and the prod similaritySearchScored callers are all HypaProcesser. The oaiKey option (embeddings.ts:1091,1127,1497) is passed by no caller at all, tests included.
- **`MEDIA-E1-14`** · test-only · confirmed (Opus verifier) · `server/src/data/vectorCache.ts:347` · server
  - VectorCache.clear() and VectorCache.stats() are called only by tests
  - Trigger: app.ts is the only production holder (:568) and calls sync/close; embeddings use get/set/generation. clear/stats appear only in vectorCache.test.ts and embeddings.test.ts (plus mocks).
  - Evidence: The only prod holder is app.ts:568, which calls sync/close and hands the cache to createEmbeddings. Embeddings uses only get/set/generation (embeddings.ts:125,319,542,548,1358). stats()/clear() are called only in vectorCache.test.ts and embeddings.test.ts.

## MEM1 (memory)

4 kept: 2 safe-to-delete, 1 test-only, 1 owner-decision.

- **`MEM1-E1-9`** · safe-to-delete · confirmed (Opus verifier) · `server/src/prompt/memory/hypav3.ts:2607` · server
  - The server summarize's isResummarize parameter and re-summarization prompt branch: no caller passes it
  - Trigger: None: all five server summarize(host, ...) calls pass two arguments and no file imports the server summarize, so the isResummarize branch (reSummarizationPrompt) never runs.
  - Evidence: All five callers (hypav3.ts:1088,1139,1334,1386,1830) pass two arguments; no server route or importer of the server summarize, in product or tests; isResummarize appears only in the client's own summarize. reSummarizationPrompt must stay for the modal.
- **`MEM1-E1-10`** · safe-to-delete · confirmed (Opus verifier) · `server/src/prompt/memory/memoryTasks.ts:1788` · server
  - warmWork calls host.recoverLocalModelFailure?.() on a task host that never defines it
  - Trigger: None: warmWork's host always comes from createMemoryTaskHost, which never defines recoverLocalModelFailure, so the optional call is always a no-op.
  - Evidence: host at memoryTasks.ts:1770 is createMemoryTaskHost's, whose object (memoryTaskHost.ts:225-271) has no recoverLocalModelFailure and whose forJob embedding env (:136-140) has no latch; the call is always a no-op. writer.ts/retrieve.ts uses stay live under the job host.
- **`MEM1-E1-8`** · test-only · confirmed (Opus verifier) · `server/src/prompt/memory/hypav3.ts:362` · server
  - hypaMemoryV3 and the no-hooks execution paths only it reaches (executeExperimental, the standard no-hooks loop) are called only by tests
  - Trigger: None in production: hypaMemoryV3 and executeHypaV3Plan's no-hooks paths are called only from server/src/tests; every production executeHypaV3Plan call passes hooks.
  - Evidence: No product importer of hypaMemoryV3 (assemble.ts:64-86, memoryTasks.ts:63-70, step.ts:30); hooks() always returns an object (assemble.ts:896), so executeExperimental and the no-hooks loop run only via hypav3.ts:392. The guide's HypaV3 parts section documents the intent.
- **`MEM1-E2-3`** · owner-decision · confirmed (Opus verifier) · `server/src/prompt/memory/hypav2.ts:45` · server
  - HypaV2's completions branch maps stored supaModelType curie to text-curie-001 and any other non-offered value to text-davinci-003, OpenAI models shut down in 2024; the UI no longer offers them but stored or imported values reach it
  - Trigger: Import a database whose supaModelType is curie (or davinci) with HypaV2 on, set a memory key, send past the context: each HypaV2 summary request asks OpenAI completions for text-curie-001 or text-davinci-003.
  - Evidence: hypav2.ts:44-49 sends retired models to the fixed api.openai.com (runner.ts:848). The UI cannot set curie/davinci, but the normalizer keeps any string and the export round-trips it. The fixture it cites (scenarios.ts:380) is SupaMemory's, not HypaV2's.

## MEM2 (memory)

8 kept: 5 safe-to-delete, 2 test-only, 1 owner-decision.

- **`MEM2-E1-5`** · safe-to-delete · confirmed, narrower (Opus verifier) · `src/lib/Others/HypaV3Modal/types.ts:114` · client/shared
  - DISPLAY_MODE (const and re-export) and the HypaV3Preset/HypaV3Settings type re-exports of the tab's hypav3.ts are imported by nothing
  - Trigger: rg for DISPLAY_MODE finds only its definition (shared/memory.ts:26), the types.ts re-export and a guide recipe line; no importer of HypaV3Modal/types or of hypav3.ts takes DISPLAY_MODE, HypaV3Preset or HypaV3Settings.
  - Evidence: Re-exports types.ts:114-115 and hypav3.ts:22-24 (HypaV3Preset/Settings) have no importer (rg incl. --no-ignore-dot, d.ts, tests, harness). But the DISPLAY_MODE const is still referenced by typeof at shared/memory.ts:32, used by modalSettings :192, so it goes only with E1-6. Guide lines need edits.
- **`MEM2-E1-7`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/Others/HypaV3Modal.svelte:372` · client
  - FilterState.isManualImportantToggle is initialized and reset but never read
  - Trigger: rg --no-ignore-dot isManualImportantToggle: HypaV3Modal.svelte:334 (init), :372 (write), types.ts:105 (field); no reader, no test.
  - Evidence: rg --no-ignore-dot over the whole tree finds only HypaV3Modal.svelte:334 and :372 (writes) and types.ts:105 (field). The two children that get filterState read only showImportantOnly and selectedCategoryFilter. Nothing spreads or snapshots the object, and no test or doc mentions the field. Not recorded anywhere.
- **`MEM2-E1-8`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/Others/HypaV3Modal.svelte:120` · client/server
  - The modal seeds the legacy lastSelectedSummaries: \[\] into every new memory value; nothing reads it and the server strips it at the next memory write
  - Trigger: Open the modal on a chat without hypaV3Data: emptyHypaV3Data() writes lastSelectedSummaries: \[\]. Server toHypaV3Data drops it (hypav3.ts:2536) and both merges delete it (memory.ts:424, :496); no reader or test.
  - Evidence: The only writer is HypaV3Modal.svelte:120, and nothing reads the field: server hypav3.ts:2536 strips it, the merges at memory.ts:424/496 delete it, and upstream only seeds and strips it too. Nuance: only server HypaV3 writes remove it; the modal's own writes keep it. Drop the seed line only.
- **`MEM2-E1-9`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/Others/HypaV3Modal/bulk-edit-actions.svelte:32` · client
  - Unused props and locals in the modal's children: five props never read, three currentCharacter deriveds feeding dead char locals, a duplicate DualActionParams type
  - Trigger: rg in bulk-edit-actions (hypaV3Data, showImportantOnly, selectedCategoryFilter) and modal-header (uiState, hypaV3Data) shows only Props and destructuring; char locals at summary-item:156,209, footer:25, modal:945,953 are never used.
  - Evidence: Five props are destructured but never read (bulk-edit-actions :32,:35,:36; modal-header :50,:51). Five char locals read only the currentCharacter deriveds (summary-item :156,:209; footer :25; modal :945,:953). Local DualActionParams at :1020 is unused. No test renders the children. The real inputs keep their own dependencies.
- **`MEM2-E1-10`** · safe-to-delete · confirmed (Opus verifier) · `shared/taskRateLimiter.ts:184` · server/shared
  - The rate limiter's failFast option is never set by any caller, so its false path is unreachable
  - Trigger: rg -w failFast (also --no-ignore-dot): only taskRateLimiter.ts; every new TaskRateLimiter( in server/src/prompt/memory/hypav3.ts, embeddings.ts and tests omits it, so options.failFast is always the default true.
  - Evidence: Every new TaskRateLimiter( call passes a literal without failFast, or no argument (hypav3.ts x4, embeddings.ts:1128, tests, oracle). TaskRateLimiterOptions is imported nowhere. failFast appears only in taskRateLimiter.ts, read once at :184, so it is always true. Not recorded.
- **`MEM2-E1-6`** · test-only · confirmed (Opus verifier) · `shared/memory.ts:191` · server/shared
  - HypaV3Data.modalSettings (and its DisplayMode type) has no product reader or writer; only server tests set it
  - Trigger: rg modalSettings: only the type, two doc comments and server tests (hypaV3MemoryWrite, hypaV3Parts.execution). git log -S displayRangeFrom -- src/lib is empty: no component ever used it. Merges spread stored, so runtime is unchanged.
  - Evidence: modalSettings is referenced only by the shared/memory.ts:191 type, doc comments :352/:443 and three server tests. No writer in fork or upstream history (git log -S displayRangeFrom: 30365b1d1 type add, a82359f73 move). Merges spread stored, so dropping the type has no runtime effect.
- **`MEM2-E3-2`** · test-only · confirmed (Opus verifier) · `shared/taskRateLimiter.ts:85` · server/shared
  - BatchResult.successCount, failureCount and allSucceeded are computed for every executeBatch and read only by server/src/tests/embeddings.test.ts
  - Trigger: Any TaskRateLimiter.executeBatch (server HypaV3 experimental summaries, HypaProcessorV2 embeddings) fills the three count fields; every product caller and the client oracle read only results.
  - Evidence: rg --no-ignore-dot -w successCount\|failureCount\|allSucceeded: only taskRateLimiter.ts and embeddings.test.ts:966,983,1018. Product callers (server hypav3.ts:1167, embeddings.ts:1261,1370) and test helpers read .results only. Not in risuai.d.ts. Not recorded.
- **`MEM2-E2-3`** · owner-decision · confirmed (Opus verifier) · `server/src/prompt/memory/supaMemory.ts:259` · server
  - SupaMemory still maps supaModelType curie and every unknown value to OpenAI text-curie-001 / text-davinci-003, retired models the UI dropped in 2024; reachable only from stored or imported settings, where each summary request fails
  - Trigger: Stored or imported settings with supaModelType 'curie' or 'davinci' (normalizer keeps any string), SupaMemory selected, chat over context: host.completions posts the retired model to /v1/completions and the send fails with SupaMemory: HTTP.
  - Evidence: supaMemory.ts:254-267 maps curie/unknown to text-curie-001/text-davinci-003. UI offers only distilbart/instruct35/subModel; normalizer keeps any string (memoryTranslateMedia.ts:69); 'none' never reaches it (chatMemory.ts:34); fixture scenarios.ts:380 pins it. Sibling of MEM1-E2-3: one decision.

## NETJOBS (network-jobs)

5 kept: 5 test-only.

- **`NETJOBS-E1-5`** · test-only · confirmed (Opus verifier) · `src/ts/network/generationJobs.ts:298` · client
  - savedGenerationJobs is called only by tests and the transport mock
  - Trigger: None in product code; rg -w savedGenerationJobs finds only generationJobs.test.ts, generationJobs.transport.test.ts and tests/generationJobsMock.ts besides the definition.
  - Evidence: A whole-checkout rg with --no-ignore-dot finds only the definition (generationJobs.ts:298), two test files (including a string key), tests/generationJobsMock.ts and the guide anchor network-jobs.md:39. No namespace spread. Product code uses savedGenerationJobIds.
- **`NETJOBS-E1-6`** · test-only · confirmed (Opus verifier) · `src/ts/network/remoteHost.ts:133` · client
  - completionReleasesSettled is called only by remoteHost.test.ts
  - Trigger: None in product code; rg -w completionReleasesSettled finds only remoteHost.test.ts besides the definition.
  - Evidence: A whole-checkout rg with --no-ignore-dot finds the definition at remoteHost.ts:133 and calls only in remoteHost.test.ts. Nothing in docs, util, e2e or harnesses. The completionReleases set itself is live (syncBusy).
- **`NETJOBS-E1-7`** · test-only · confirmed (Opus verifier) · `src/ts/network/serverUpdateNotice.ts:32` · client
  - resetServerUpdateNotice is called only by two test files
  - Trigger: None in product code; rg -w resetServerUpdateNotice finds only serverUpdateNotice.test.ts and ReloadNotice.drafts.test.ts besides the definition.
  - Evidence: serverUpdateNotice.ts:32-36 as quoted. Whole-repo rg --no-ignore-dot finds only ReloadNotice.drafts.test.ts:6,48 and serverUpdateNotice.test.ts:6,10. Product imports only noteServerBuild (eventFeed.ts:11) and dismiss/store (ReloadNotice.svelte:4). No barrel, dynamic import, d.ts, docs, or record.
- **`NETJOBS-E1-8`** · test-only · confirmed (Opus verifier) · `src/ts/network/handoff.ts:149` · client
  - The handoffOffers readonly store is read only by tests
  - Trigger: None in product code; rg -w handoffOffers finds only handoff.test.ts and eventFeed.test.ts besides the definition; the module reads `offers` directly.
  - Evidence: handoff.ts:148-149 as quoted; the module reads offers directly. Whole-repo rg finds handoffOffers only in handoff.test.ts and eventFeed.test.ts. Every product importer (eventFeed.ts:1-8, HandoffControls, serverCommands, etc.) takes other members. No barrel, d.ts, docs, or record.
- **`NETJOBS-E3-1`** · test-only · confirmed (Opus verifier) · `src/ts/network/generationJobs.ts:958` · client
  - GenerationFollow.opened (and the role getter) are read only by tests since the follow's connect deadline moved into the transport
  - Trigger: None in product code: followOnce (serverCommands.ts:947-971) reads only closed, viewing, send and close; opened lost its one reader in 7d558b5e5. Readers: generationJobs.transport.test.ts:917-948, generationJobs.test.ts:133,903.
  - Evidence: Code as quoted (generationJobs.ts:958,1050-1056,1112,1187-1189,1211). Sole product caller serverCommands.ts:947-972 reads only closed/send/viewing/close; ChannelTransport (jobChannel.ts:152) has no role/opened. rg incl. --no-ignore-dot, risuai.d.ts: only tests and mock read them. Not recorded.

## PERSIST1 (persistence)

4 kept: 4 owner-decision.

- **`PERSIST1-E1-3`** · owner-decision · confirmed, narrower (Opus verifier) · `shared/sections.ts:119` · client/server/shared
  - llmSecrets.vertexAccessToken and vertexAccessTokenExpires are stored, normalized, masked and projected, but no product code reads or writes them (Vertex tokens live in an in-memory cache)
  - Trigger: Import an upstream backup (or any record) carrying vertexAccessToken: it stays in llmSecrets forever; normalizeLlmSecrets defaults both every boot, settings.ts copies them per request, nothing reads them (vertexToken.ts header confirms).
  - Evidence: No reader in Metatron's request path or UI. But the upstream export with secrets passes the stored token through (exportDatabase.ts:376-384 clears it only without secrets), and upstreamExport.credentials.test.ts:282 asserts this. So 'nothing reads them' is too strong. Not recorded.
- **`PERSIST1-E3-1`** · owner-decision · confirmed (Opus verifier) · `shared/characters.ts:154` · client/server/shared
  - character.backgroundCSS is defaulted to "" and stored on every single character, typed, and copied into every version snapshot, but no product code (here or upstream) ever reads or sets it
  - Trigger: Create or import a character (or let the server normalization pass run): normalizeCharacter fills backgroundCSS: "" via SINGLE_CHARACTER and it is stored and snapshotted; no UI, prompt, Lua, card export or job reads it. Sibling of PERSIST1-E1-3.
  - Evidence: shared/characters.ts:154 matches the finding. The extended rg (keys, d.ts, Lua, card I/O, dynamic keys) finds no reader, upstream too. Not recorded. Dropping only the default is safe. Removing the CARD_SNAPSHOT_FIELDS entry would make normalize/characterVersions.ts:31-35 refuse stored snapshots.
- **`PERSIST1-EG-1`** · owner-decision · confirmed (Opus verifier) · `shared/database.ts:1697` · client/server/shared
  - 14 of the 29 ooba prompt-preset leaves are defaulted onto every prompt preset and nothing reads them; three (Top A, Skip Special Tokens, Use Name Prefix) are editor controls that change no request
  - Trigger: Pick a textgen_webui/mancer/local\_/hf::: model; in the prompt preset editor change Top A, Skip Special Tokens or Use Name Prefix (PromptPresetSettings.svelte:171,184,230); the request body and prompt are unchanged. normalizeFields (shared/presets.ts:572-583) stores 11 more unread leaves on every preset.
  - Evidence: Request builders read 13 leaves (request.ts:974-991, :801-804; client request.ts:953-956); formating only {userPrefix,seperator} (stringlize.ts:35/:40). Other 14 unread here and upstream; top_a, skip_special_tokens, useName bound at PromptPresetSettings.svelte:171/184/230. Not plugin-exposed.
- **`PERSIST1-EG-2`** · owner-decision · confirmed (Opus verifier) · `shared/database.ts:1262` · client/server/shared
  - hordeConfig.model, hordeConfig.softPrompt and sdConfig.script_name are defaulted by the section normalizers and kept in stored sections, but no code here or upstream reads them
  - Trigger: Fresh instance or upstream import: llmSecrets normalizer (normalize/llmSecrets.ts:22) stores hordeConfig {model:'',softPrompt:''} (projected to the tab in the masked status) and memoryTranslateMedia.ts:26 stores sdConfig.script_name; no request, setting or job reads them.
  - Evidence: Full-tree rg for softPrompt/script_name: only type, normalizer defaults, redact.ts comment, tests, fixture. Only hordeConfig reader is apiKey (request.ts:1690); stableDiff.ts:221-232 skips script_name. Upstream same. Leaves ride in upstream export and tests, so owner decides.

## PERSIST2 (persistence)

9 kept: 1 safe-to-delete, 8 test-only.

- **`PERSIST2-E1-5`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/storage/database.svelte.ts:31` · client
  - Re-export of defaultAIN and defaultOoba that nothing imports
  - Trigger: None: rg finds no import of either name from database.svelte; tests import defaultOoba from shared/presets.ts.
  - Evidence: Reran rg --no-ignore-dot -w defaultAIN\|defaultOoba: hits are only database.svelte.ts:2,31 and 3 tests that import from shared/presets.ts. No .d.ts, string key, namespace, barrel, or production dynamic-import use. presetTemplate keeps the same import.
- **`PERSIST2-E1-6`** · test-only · confirmed (Opus verifier) · `src/ts/storage/records.svelte.ts:170` · client
  - takeRecordFields with RECORD_ROOT_FIELDS and SELECTABLE_ROOT_FIELDS is used only by tests; its comment still names boot
  - Trigger: None in product: 26 test files call it; boot installs via installBootRecords (bootstrap.ts:241).
  - Evidence: Outside tests, takeRecordFields and both maps are referenced only in records.svelte.ts and test helpers (storage/tests/chatStoreHarness.ts, installFlatDatabase.ts, parser/tests/cbs/lib.ts). Boot builds RecordFields itself (bootstrap.ts:241-262), so the :165 comment is stale. V8 supports moving it to tests/.
- **`PERSIST2-E1-7`** · test-only · confirmed (Opus verifier) · `src/ts/storage/records.svelte.ts:3275` · client
  - insertCharacterRecord (single) is used only by tests; production adds through insertCharacterRecords
  - Trigger: None in product: characterStore.svelte.ts:265 calls insertCharacterRecords; nine test files call the single form.
  - Evidence: records.svelte.ts:3275: rg --no-ignore-dot finds only the definition, an audit report, and 9 tests/ files; product uses insertCharacterRecords (characterStore.svelte.ts:265). No namespace/dynamic import. Last product call removed by af549771e, not 139fc73b8 as cited.
- **`PERSIST2-E1-8`** · test-only · confirmed (Opus verifier) · `src/ts/storage/collectionStore.svelte.ts:263` · client
  - updatePersona is used only by tests since the browser Lua runtime was removed
  - Trigger: None in product: last caller removed in 12ed3baec; four test files call it; line 141 refusal text still names it.
  - Evidence: collectionStore.svelte.ts:263: non-test hits are the definition, the refusal string at :141 and a server comment; 12ed3baec removed the last call (triggers.ts). Not in risuai.d.ts; no namespace or dynamic import. The :141 message must change with it.
- **`PERSIST2-E1-9`** · test-only · confirmed (Opus verifier) · `src/ts/storage/collectionStore.svelte.ts:529` · client
  - setPlugins is used only by tests since the plugin lite setter stopped writing plugins
  - Trigger: None in product: caller removed in 052b6cad9; only collectionStore.test.ts calls it.
  - Evidence: collectionStore.svelte.ts:529: only the definition outside tests/collectionStore.test.ts; 052b6cad9 removed the v3 setter call. notePluginArgumentListChange stays live (resourceSync.svelte.ts:4052, :5321).
- **`PERSIST2-E1-10`** · test-only · confirmed (Opus verifier) · `src/ts/storage/presets.svelte.ts:55` · client
  - changeToModelPreset is used only by tests
  - Trigger: None in product: the UI uses selectModelPreset; seven test files call it.
  - Evidence: presets.svelte.ts:55: only the definition outside 7 test files; no changeTo\* string access; e2e/transformGolden.spec.ts:117 calls changeToPreset, not this. No product namespace or dynamic import of presets.svelte.
- **`PERSIST2-E1-11`** · test-only · confirmed (Opus verifier) · `src/ts/storage/selection.svelte.ts:191` · client
  - selectCharacterAt is used only by tests and a test harness
  - Trigger: None in product: hotkeys and remoteHost select by id; 18 test files call it; characters-modules.md:271 still names it.
  - Evidence: selection.svelte.ts:191: non-test hits are the definition and guide characters-modules.md:271; remoteHost.ts:530 dynamic import uses only canSelectCharacter, selectCharacter and setChatOpen. 18 test files. The guide sentence must change.
- **`PERSIST2-E1-12`** · test-only · confirmed (Opus verifier) · `src/ts/storage/settingsViews.svelte.ts:824` · client
  - activeSubProfile, editedSubProfile (:898) and editedModelPresetRecord (:914) are read only by tests
  - Trigger: None in product: only presetViews/settingsViews tests and e2e/welcomeAndChatSettings.spec.ts read them.
  - Evidence: settingsViews.svelte.ts:824/:898/:914: non-test hits are the definitions and the :80 comment; remoteHost.ts:142 destructures only settings. Readers: e2e/welcomeAndChatSettings.spec.ts:104, tests/presetViews.test.ts and tests/settingsViews.test.ts.
- **`PERSIST2-E3-1`** · test-only · confirmed (Opus verifier) · `src/ts/storage/presets.svelte.ts:123` · client
  - downloadPreset's "json" mode (the default) and "return" mode are reached only by presetIds.test.ts; the one product caller passes "risupreset"
  - Trigger: None in the product. botpreset.svelte:591 calls downloadPreset(id, "risupreset") and ignores the result; the "return" mode's last caller (RealmFrame.svelte) was removed in 116c26d47. Only presetIds.test.ts passes "return"/"json".
  - Evidence: presets.svelte.ts:123/:144/:159: the json and return modes and the default are referenced only by presetIds.test.ts and the fixtures README. The one product call, botpreset.svelte:591, passes risupreset. A whole-repo --no-ignore-dot rg found no barrel, dynamic import, plugin or MCP reference.

## PIPE1 (chat-pipeline)

6 kept: 3 safe-to-delete, 3 test-only.

- **`PIPE1-E1-6`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/process/files/inlays.ts:2` · client
  - Unused activePreset import in inlays.ts
  - Trigger: Static: the activePreset import at inlays.ts:2 has no use in the file since 111ba8d2d/91e35c5b9; verbatimModuleSyntax keeps it in emitted code and no lint flags it.
  - Evidence: rg -w activePreset in inlays.ts matches only the import at :2. verbatimModuleSyntax keeps it in emit. settingsViews is still loaded through modellist.ts:9 (imported at inlays.ts:5), so evaluation order does not change. Not recorded.
- **`PIPE1-E1-7`** · safe-to-delete · confirmed (Opus verifier) · `shared/presetTemplates.ts:168` · client/server/shared
  - prebuiltPresets.OAI is never used as a template; only its mainPrompt and jailbreak strings are read
  - Trigger: Static: nothing reads prebuiltPresets.OAI except defaultMainPrompt/defaultJailbreak (presetTemplates.ts:450-452); its other fields (long globalNote, samplers, ooba, ainconfig) ship unused in client and server.
  - Evidence: OAI entry (presetTemplates.ts:168-237) read only at :450/:452 for two strings. Rerun rg (--no-ignore-dot) finds no other .OAI read, string key, enumeration, keyof, d.ts or test use; harness loads upstream's file. Not recorded. Keep the two strings byte-identical as constants.
- **`PIPE1-E2-2`** · safe-to-delete · confirmed (Opus verifier) · `shared/contextReport.ts:14` · client/server/shared
  - Unused `type CharacterSectionSlot` import left when 7de7717a5 switched isMemorySlots to StoredCharacterSectionSlot
  - Trigger: Static: `rg -n -w CharacterSectionSlot shared/contextReport.ts` finds only the import line; neither tsconfig sets noUnusedLocals.
  - Evidence: rg -w CharacterSectionSlot shared/contextReport.ts (no-ignore-dot) finds only :14. 7de7717a5 replaced its one use with StoredCharacterSectionSlot. It is a type-only specifier that is never re-exported and is erased under verbatimModuleSyntax.
- **`PIPE1-E1-5`** · test-only · confirmed (Opus verifier) · `src/ts/process/files/inlays.ts:407` · client
  - invalidateInlayCaches has no product caller since the bootstrap moved to clearMissingInlayCache
  - Trigger: Static: no product code calls invalidateInlayCaches since 137776287; only src/ts/process/files/tests/inlays.test.ts and the boot mock (src/ts/tests/bootMocks.ts:223) reference it.
  - Evidence: Reran rg --no-ignore-dot -w invalidateInlayCaches. Only inlays.ts:407, bootMocks.ts:223, inlays.test.ts (6 lines) and an audit row reference it. No product caller: bootstrap.ts:43 imports other names, and jobChannel's dynamic imports take only writeInlayImage. 137776287 kept it deliberately as the 'full reset'.
- **`PIPE1-E2-3`** · test-only · confirmed (Opus verifier) · `shared/prompt/chatTemplate.ts:5` · client/server/shared
  - The Jinja module's re-export of chatTemplates, templateEffect and TemplateEffect has only server/src/tests/chatTemplate.test.ts as importer
  - Trigger: Static: product importers of shared/prompt/chatTemplate.ts take only renderChatTemplate (server/src/llm/chatTemplate.ts:2, the tab's lazy loader); metadata readers import chatTemplateMetadata.ts; TemplateEffect has no importer.
  - Evidence: Product importers of shared/prompt/chatTemplate.ts take only renderChatTemplate (server/src/llm/chatTemplate.ts:2, client lazy import :14-15). DevTool reads chatTemplates through the client adapter, which comes from the metadata module. TemplateEffect has no importer. The only user is server/src/tests/chatTemplate.test.ts:5.
- **`PIPE1-EG-1`** · test-only · confirmed (Opus verifier) · `src/ts/process/files/inlays.ts:54` · client
  - postInlayAsset's mkv video entry and its unknown-extension return null (:681) are reached by no product input; only tests reach the null return
  - Trigger: No product input reaches it: postChatFile (multisend.ts:302-356, the only product caller) calls postInlayAsset only for jpg/jpeg/png/webp/gif/avif/wav/mp3/ogg/flac/mp4/webm, all in its lists; a .mkv picked under allow-all or on iOS matches no case and never reaches it.
  - Evidence: Only product caller multisend.ts:359 sits under cases jpg..webm (:341-356), no mkv, no default, same split; other refs are tests, bootMocks, a dev script (png). :681 reached only by inlays.test.ts:720-744. Decide with PIPE2-D-r1, whose fix may make both live.

## PIPE2 (chat-pipeline)

7 kept: 3 safe-to-delete, 4 test-only.

- **`PIPE2-E1-3`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/process/stringlize.ts:12` · client
  - Tab copies of stringlizeChat, getStopStrings and unstringlizeAIN (plus helpers and the AIN mode of getUnstringlizerChunks) have no importer since requests moved to the server
  - Trigger: rg -w for the three names across src/shared/util/e2e/public (also --no-ignore-dot) finds only their definitions; request.ts imports only unstringlizeChat; no dynamic import or test reference.
  - Evidence: rg --no-ignore-dot -w for the five names outside server/ finds only definitions and chat-pipeline.md:49-50; server uses its own server/src/llm/stringlize.ts; the only tab import is unstringlizeChat (request.ts:45). No dynamic or plugin use.
- **`PIPE2-E1-4`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/process/serverCommands.ts:1183` · client
  - runServerJob's char parameter is never read, yet 11 call sites and the pressMemory\* wrappers resolve a character only to pass it
  - Trigger: runServerJob forwards char to runPinnedServerJob (:1377), whose body never reads it; oocSession.svelte.ts:436 scans characterList() and memoryRecordPress takes owner only for this argument.
  - Evidence: char is read nowhere in runPinnedServerJob (serverCommands.ts:1376-1609, only the param line matches -w char); 11 product call sites pass it, memoryRecordPress owner and the OOC characterList().find exist only for it. Not plugin-facing; tests shift.
- **`PIPE2-E1-5`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/process/templates/chatTemplate.ts:7` · client
  - Unused tab re-exports: templateEffect (chatTemplate.ts:7), prebuiltNAIpresets and PresetTemplate (templates.ts:7), MultiModal (index.svelte.ts:23)
  - Trigger: rg -w for each name in src/util/e2e/public finds only the re-export line; importers of these modules take only chatTemplates, prebuiltPresets and OpenAIChat.
  - Evidence: rg --no-ignore-dot -w per symbol: templateEffect, prebuiltNAIpresets, PresetTemplate, MultiModal are imported only from shared/ directly; importers of the tab modules take applyChatTemplate, chatTemplates, prebuiltPresets, sendChat. No namespace import.
- **`PIPE2-E1-6`** · test-only · confirmed (Opus verifier) · `src/ts/process/inputTranslation.svelte.ts:113` · client
  - The composer key handlers' sendWithEnter fallbacks run only in tests: every product caller passes a defined sendKeyMode
  - Trigger: DefaultChatScreen.svelte:2578/2972/3006 pass sendKeyMode from resolveSendKeyMode (never undefined), so :113's fallback and :133-134 run only in inputTranslation.test.ts:221-247; the passed sendWithEnter is never read.
  - Evidence: All three product calls (DefaultChatScreen.svelte:2576, :2970, :3004) pass resolveSendKeyMode(...), which always returns a string (shared/database.ts:166-171); the sendWithEnter fallbacks at :113 and :134 run only in inputTranslation.test.ts:217-251.
- **`PIPE2-E1-7`** · test-only · confirmed (Opus verifier) · `src/ts/process/serverCommands.ts:1466` · client
  - Send-outcome surface only tests read: reconciled (threaded through four modules and RemoteSendResult), callerErrorFollow, and followJobToEnd's loreStopCaller/callerErrorCodes options
  - Trigger: reconciled flows serverCommands:1466 -> serverGeneration:228 -> index.svelte:169 -> remoteHost result with no product reader; callerErrorFollow (:1603) and loreStopCaller are read only by tests; callerErrorCodes on followJobToEnd by nothing.
  - Evidence: reconciled (:1466) is carried via serverGeneration:228, index.svelte:169, remoteHost:595 and remoteSend:562 but never read; sendChatMain's types drop it. callerErrorFollow is read only by send.test. followJobToEnd gets only {ticket}; loreStopCaller is used only in send.test:353; callerErrorCodes has no caller.
- **`PIPE2-E1-8`** · test-only · confirmed (Opus verifier) · `src/ts/process/jobStages.ts:79` · client
  - resetJobStagesForTests is a product export only tests call
  - Trigger: rg -w resetJobStagesForTests finds the definition plus jobStages.test.ts and DefaultChatScreen.foreignProgress.test.ts only.
  - Evidence: rg --no-ignore-dot finds only the definition at jobStages.ts:79 plus jobStages.test.ts and DefaultChatScreen.foreignProgress.test.ts. It is a deliberately named, documented test seam with no runtime cost, so it is low value and the owner may keep it.
- **`PIPE2-E3-2`** · test-only · confirmed (Opus verifier) · `src/ts/process/serverGeneration.ts:74` · client/shared
  - The send result's outcome (ServerSendResult, sendChat's onEnd, the relay's RemoteSendResult) is set, forwarded and shape-checked but no product code decides on it; only tests read it (sibling of PIPE2-E1-7)
  - Trigger: Not applicable (dead surface). rg: set at serverGeneration.ts:74ff and index.svelte.ts:41/154/167, forwarded by remoteHost.ts:595-599, only shape-checked at remoteSend.ts:154-155; DefaultChatScreen never reads it; index.test.ts:251-303 asserts it.
  - Evidence: outcome is set and forwarded (serverGeneration.ts:74, index.svelte.ts:167, remoteHost.ts:599, remoteSend.ts:562). The only product read is the shape check at remoteSend.ts:154-155. sendChatMain's callers, rerollHistory and the server relay never read it; tests assert it. Small gain.

## PLUGINA (plugin-chat-instances, plugin-data-access, plugin-sandbox, plugin-storage)

4 kept: 3 safe-to-delete, 1 test-only.

- **`PLUGINA-E1-7`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/Setting/Pages/PluginSettings.svelte:22` · client
  - createBlankPlugin is imported but never called; upstream replaced its button with hot reload and no other product code reaches it
  - Trigger: Static: rg createBlankPlugin finds only this unused import, its definition in plugins.svelte.ts:71 and a boot mock; upstream 084e0cd15 swapped the call for hotReloadPluginFiles().
  - Evidence: Only reference to the import binding is PluginSettings.svelte:22. rg --no-ignore-dot adds just plugins.svelte.ts:71 (definition) and bootMocks.ts:131 (test mock). No barrel or namespace access. Removing the function also needs the bootMocks entry and the plugin-sandbox.md:236 clause.
- **`PLUGINA-E1-8`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:14` · client
  - Unused activePreset import in v3.svelte.ts (and the same unused import at PluginSettings.svelte:3)
  - Trigger: Static: rg activePreset in both files returns only the import lines; no noUnusedLocals, so pnpm check does not flag it.
  - Evidence: activePreset appears only on the import lines v3.svelte.ts:14 and PluginSettings.svelte:3, checked across the whole of both files, \$-prefixed form included. The module stays imported for settings and activeMainProfile, and nothing records this.
- **`PLUGINA-EG-1`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:331` · client
  - The SafeElement constructor refuses an element carrying a `freezed` attribute, which nothing in this fork or upstream ever sets and no plugin can set
  - Trigger: None can run. Plugins set only x- attributes (385-400). setInnerHTML/setOuterHTML go through default DOMPurify, which drops `freezed`. No template, index.html or ADD_ATTR has it. rg, git grep and `git log -S freezed` find only the guard (added in upstream 680903d7b).
  - Evidence: v3.svelte.ts:331 as quoted. rg (plain and --no-ignore-dot) finds 'freezed' only there; no docs/d.ts/test ref. Plugins set only x- attrs; all main-DOM markup passes DOMPurify default allowlist (ADD_ATTR lacks it) or copies class/style only. Throw unreachable; cost is only an upstream merge hunk.
- **`PLUGINA-E1-6`** · test-only · confirmed (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:219` · client
  - The customV3ProviderMetaStore re-export from v3.svelte.ts is imported only by tests (and mocked by three more)
  - Trigger: Static: only pluginLifecycle.test.ts and presetPages.test.ts import it from v3.svelte; product code (modellist.ts) imports providerMeta.ts; runtime.ts and remoteHost.ts never read the property.
  - Evidence: Reran the rg --no-ignore-dot search. Product readers import providerMeta.ts (modellist.ts:27). The v3.svelte re-export at :219 is read only by pluginLifecycle.test.ts:62 and presetPages.test.ts:35, plus three mocks. runtime.ts, remoteHost.ts, e2e and util never read it, and risuai.d.ts does not name it.

## PLUGINB (plugin-chat-instances, plugin-data-access, plugin-sandbox, plugin-storage)

2 kept: 1 safe-to-delete, 1 test-only.

- **`PLUGINB-E1-6`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/plugins/apiV3/v3.svelte.ts:5490` · client
  - \_\_debugV3Plugin, SandboxHost.executeInIframe and the guest EXECUTE_CODE eval cannot run under the sandbox CSP and nothing calls them
  - Trigger: Only a console call reaches it: await \_\_debugV3Plugin("return 1") rejects because the guest CSP script-src 'nonce' 'wasm-unsafe-eval' forbids eval. No repo, docs or test caller (test stubs only define the method).
  - Evidence: The guest CSP (factory:559, meta at 1262) lacks 'unsafe-eval', so the eval at 403 always throws. Rerun rg with --no-ignore-dot: only the definition, two internal calls and uncalled test stubs; nothing in risuai.d.ts or docs. Upstream has the same code (cost: wider upstream diff).
- **`PLUGINB-E1-7`** · test-only · confirmed (Opus verifier) · `src/ts/plugins/apiV3/detachedChatCache.ts:294` · client
  - detachedChatCacheSize is a product export only tests call
  - Trigger: rg -w detachedChatCacheSize finds only its definition and three assertions in getDatabaseDetached.test.ts; v3.svelte.ts does not import it.
  - Evidence: rg (incl. --no-ignore-dot) finds only detachedChatCache.ts:294 and getDatabaseDetached.test.ts:1280,1284,1526; v3.svelte.ts:52-63 import omits it; no barrel or string key. Reads module-private entries, so it cannot move to tests/; deleting it drops cap assertions.

## SCREEN (chat-screen)

4 kept: 2 safe-to-delete, 2 test-only.

- **`SCREEN-E1-7`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/ChatScreens/DefaultChatScreen.svelte:5` · client
  - Unused imports: activePreset (:5) and DynamicGUI as MobileGUI (:35) appear only on their import lines.
  - Trigger: None. rg -w activePreset and rg -w 'MobileGUI\|DynamicGUI' in DefaultChatScreen.svelte match only the import lines. Both modules stay imported for other names.
  - Evidence: rg -w finds activePreset only at :5 and MobileGUI/DynamicGUI only at :35 (also repo-wide with --no-ignore-dot). Both modules are still imported for other names, so no evaluation changes. The controls test imports DynamicGUI itself. The 12-02 cleanup (b83908a76) left activePreset in place.
- **`SCREEN-E1-8`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/ChatScreens/DefaultChatScreen.svelte:3291` · client
  - No declaration in the component references its scoped @keyframes spin. Svelte scopes the name, and .loadmove uses Tailwind's global spin.
  - Trigger: None. The component's \<style> has no animation declaration (rg '@keyframes\|animation' finds only :3291), and src/styles.css:448 .loadmove uses the global spin from tailwindcss/theme.css:443.
  - Evidence: The \<style> at :3268-3299 has no animation declaration. Svelte 5.57.1 css/index.js:89-93 hashes the keyframe name and :100-124 rewrites only same-style declarations. .loadmove (styles.css:448) resolves to Tailwind's global spin. No other reference found.
- **`SCREEN-E1-5`** · test-only · confirmed (Opus verifier) · `src/lib/ChatScreens/messageJump.ts:124` · client
  - messageJumpWindow and runMessageJump's non-windowed ('legacy host') branch are reached only by messageJump.test.ts. The only product caller always passes setWindowEnd and prepareTarget.
  - Trigger: None in the product. rg finds messageJumpWindow only in messageJump.ts:25,124 and messageJump.test.ts. The only product runMessageJump call, DefaultChatScreen.svelte:813, passes prepareTarget (:821) and setWindowEnd (:840).
  - Evidence: rg -w messageJumpWindow (no-ignore-dot): only messageJump.ts and messageJump.test.ts plus the guide Files line. Only product caller (DefaultChatScreen:813) always passes prepareTarget (:821) and setWindowEnd (:840). Test default deps (:109) omit setWindowEnd.
- **`SCREEN-E1-6`** · test-only · confirmed (Opus verifier) · `src/lib/ChatScreens/screenshotSelection.ts:60` · client
  - screenshotRowSelector has been used only by screenshotSelection.test.ts since the selection mark moved to readScreenshotSelection and data-screenshot-selected.
  - Trigger: None in the product. rg -w screenshotRowSelector finds only its definition and screenshotSelection.test.ts:5,31,32, and no barrel re-exports it.
  - Evidence: rg -w screenshotRowSelector (no-ignore-dot): only screenshotSelection.ts:60 and its test :5,31,32. Product importers take readScreenshotSelection/other names; no barrel re-export. Last use removed in a825bf47d.

## SCRIPTS1 (scripts-triggers)

6 kept: 1 safe-to-delete, 5 test-only.

- **`SCRIPTS1-E1-4`** · safe-to-delete · confirmed (Opus verifier) · `server/src/lua/runtime.ts:76` · server
  - LuaRunOutput.memory is written by five sites (one wasm getMemoryUsed call per run) and read by nothing
  - Trigger: n/a: dead data; every Lua run sets result.memory.used at runtime.ts:746 and no consumer or test reads it.
  - Evidence: getMemoryUsed appears only at runtime.ts:746. No consumer reads .memory: runSetup, commandRunner, finishLua and jobTiming read named fields, and smoke brief() omits it. transformService.test.ts:606/635 only write it into mocks, so they need updating too.
- **`SCRIPTS1-E1-5`** · test-only · confirmed (Opus verifier) · `server/src/lua/runtime.ts:54` · server
  - LuaRunInput.identity / HostContext.identity is built and cloned for every Lua and regex-script task but read only by the smoke script
  - Trigger: n/a: runSetup, commandRunner and runScriptTail build an identity per task; no runtime or host function reads it; only smoke.ts:272 reads ctx.identity.
  - Evidence: The only reader of ctx.identity is smoke.ts:272. Every product hit only builds or passes it on: runSetup.ts:358, commandRunner.ts:189, scripts.ts:314, workerPool.ts:626 and :893. Nothing reads it in mcp, triggers, commands, bindings, egress, runtime or worker. Tests pass it through.
- **`SCRIPTS1-E1-6`** · test-only · confirmed (Opus verifier) · `server/src/lua/bindings.ts:256` · server
  - LuaBindingServices.collectStreamText has no product consumer; only two test stubs satisfy it
  - Trigger: n/a: the services entry (bindings.ts:2220) is never called; triggers.ts uses its own collectStreamingText.
  - Evidence: collectStreamText appears only at bindings.ts:256 (member) and :2220 (services entry), plus two test stubs. The local at :1358 is used by llmMain. No product code accesses services.collectStreamText, indexes, spreads or destructures services. triggers.ts uses collectStreamingText instead.
- **`SCRIPTS1-E1-7`** · test-only · confirmed (Opus verifier) · `shared/scripts/regex.ts:343` · server/shared
  - createScriptCache().reset is called only by server/src/tests/regex.test.ts
  - Trigger: n/a: product ScriptCache users call only get/set.
  - Evidence: reset at shared/scripts/regex.ts:343-345 is called only at server/src/tests/regex.test.ts:474. Product code builds the cache at runSetup.ts:222 and transform.ts:788 and calls only get and set (scripts.ts:279/291/355). No string or client reference was found, and it is not recorded anywhere.
- **`SCRIPTS1-E2-3`** · test-only · confirmed (Opus verifier) · `server/src/scripts/workerPool.ts:951` · server
  - ScriptWorkerPool.warm() (with its warmed flag and the ahead-of-demand replacement in kill) is called only by tests and the smoke script; production never warms the pool
  - Trigger: n/a: the server context (app.ts:698) never calls warm(); only smoke.ts:657 and eight test files do, so `warmed` stays false and the replacement spawn in kill() (workerPool.ts:466) never runs in production.
  - Evidence: Rerun rg for .warm( outside tests finds only smoke.ts:657 (dev smoke check) and the unrelated worker.ts:344. app.ts:698 never warms the pool and has no string or dynamic access, so warmed is always false and the kill replacement at workerPool.ts:466 is unreachable in prod.
- **`SCRIPTS1-E2-4`** · test-only · confirmed (Opus verifier) · `shared/scripts/regex.ts:300` · server/shared
  - runRegexScripts's returned effects list (and the optional applyEffect) is read only by tests; the one product caller passes applyEffect and reads .data
  - Trigger: n/a: worker.ts:234 always passes applyEffect and reads only result.data (:247, :252); the effects list built at regex.ts:139 and returned at :300 is read only by regex.test.ts.
  - Evidence: The only product caller is worker.ts:234. It always passes applyEffect (:241) and reads only result.data (:247, :252). Only tests read .effects (regex.test.ts:221-346). Client code imports only types. Nothing in the backlog or audits records it.

## SCRIPTS2 (scripts-triggers)

2 kept: 2 safe-to-delete.

- **`SCRIPTS2-E1-4`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/SideBars/Scripts/TriggerV2List.svelte:824` · client
  - makeDefaultEditType's case "v2Else" is unreachable: its only caller passes effectCategories types and no category lists v2Else
  - Trigger: Not reachable: the single call at TriggerV2List.svelte:3244 takes type from getFilteredTriggers() over effectCategories (lines 46-159), which has no "v2Else"; no test references it.
  - Evidence: Only call is :3244 over getFilteredTriggers(), i.e. module-local, never-mutated effectCategories (:46-159), which has no v2Else. A --no-ignore-dot rg finds only the definition, that call and doc text. Tests have no v2Else. Else rows come from addElse in saveEffectEdit.
- **`SCRIPTS2-EG-1`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/process/regexFiles.ts:16` · client
  - exportRegex's fallback `s ?? settings.globalscript` is unreachable: each of the three callers passes a list whenever its export button can be clicked
  - Trigger: None reaches it. CharConfig:1210 passes a character's customscript, which normalizeCharacter defaults. RegexList:124's value is \$bindable(\[\]) and preset regex is never null. ModuleMenu:361 sits under {#if Array.isArray(regex)}, with regex ??= \[\] on tab entry.
  - Evidence: regexFiles.ts:16 matches the quote. All three calls pass a list: CharConfig.svelte:1210 (customscript defaulted, shared/characters.ts:127), RegexList.svelte:24 (\$bindable(\[\]) fallback, preset regex never null), ModuleMenu.svelte:343 (Array.isArray guard). No other refs, tests or plugin API. Not recorded.

## SETTINGS1 (settings-i18n)

3 kept: 3 safe-to-delete.

- **`SETTINGS1-E1-3`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/Setting/Pages/PromptSettings.svelte:25` · client
  - let sorted = 0 is never reassigned, so {#key sorted} around the template rows (:293) is a constant key
  - Trigger: None (dead code): component-local plain let, constant since upstream dc1799f7f; rg finds only :25 and :293, no test or source-text reader.
  - Evidence: `let sorted = 0` (:25) is a plain let, never assigned; only other use is `{#key sorted}` (:293). Component-local, no export or string key; no test or vendored hit; constant since upstream dc1799f7f. Removing the wrapper changes nothing.
- **`SETTINGS1-E2-3`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/Setting/Pages/Advanced/BanCharacterSetSettings.svelte:83` · client
  - The component's own-Accordion branch is unreachable: its only instantiation (adv.banChar) always passes noAccordion: true, which a test pins
  - Trigger: None (dead code): only promptSettingsData.ts:56-61 instantiates it, with componentProps {noAccordion:true}; settingsPageSections.test.ts:300-302 asserts it; no test renders the component.
  - Evidence: Only route is SettingCustom.svelte:15 spreading componentProps; only item promptSettingsData.ts:56-61 passes noAccordion:true; rg --no-ignore-dot finds no other instantiation, test render, or dynamic componentId. Guide Invariant bullet names the prop.
- **`SETTINGS1-E2-4`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/Setting/Pages/ImageGenerationSettings.svelte:508` · client
  - A vibe-file upload writes NAIImgConfig.reference_image_multiple = \[\] into the memoryTranslateMedia record; no code reads that stored field
  - Trigger: None at runtime beyond the write: stableDiff.ts builds its own request reference_image_multiple (:329, :398-417) and never reads or spreads NAIImgConfig's field; rg finds only the type decl and this write.
  - Evidence: Write at ImageGenerationSettings.svelte:508 has no reader: rg --no-ignore-dot hits only the optional type and stableDiff.ts request-body fields; stableDiff reads NAIImgConfig field by field, no spread; server normalizer ignores it; no test.

## SETTINGS2 (settings-i18n)

6 kept: 4 safe-to-delete, 2 test-only.

- **`SETTINGS2-E1-3`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/setting/types.ts:106` · client
  - Setting schema fields no item sets (hideText, secret still forwarded by SettingText; inputClassName, marginBottom, containerClasses) and the unused SettingCategory interface
  - Trigger: rg shows no data item sets these options since 78bffef43 moved credentials to type credential; SettingText.svelte:24-25 forwards undefined; inputClassName/containerClasses/SettingCategory appear only in types.ts.
  - Evidence: No item or test sets hideText, secret, inputClassName, marginBottom or containerClasses. SettingCategory is unreferenced. SettingText.svelte:24-25 forwards undefined, and TextInput defaults both props to false, so removing the fields and that forwarding together changes nothing. They are code, not stored data.
- **`SETTINGS2-E1-4`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/UI/PromptDataItem.svelte:213` · client
  - Each prompt-row drag start JSON-serializes the whole PromptItem into a "prompt" drag type that nothing reads
  - Trigger: Drag a row in the prompt template editor: markPromptDrag stringifies the item. All getData readers (botpreset.svelte:309, TriggerV2List.svelte:2051/2275) read other types; drops resolve by index.
  - Evidence: PromptDataItem.svelte:213 sets 'prompt'; the only getData readers are botpreset.svelte:309 and TriggerV2List.svelte:2051,2275 (other types). No getAsString/items reader. Drops resolve by index via RISU_PROMPT_DRAG_TYPE. Tests read no entry.
- **`SETTINGS2-E1-5`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/UI/PromptDataItem.svelte:80` · client
  - PromptDataItem's displayIndex prop is declared but never read; both callers compute and pass it
  - Trigger: rg displayIndex: in PromptDataItem only the Props declaration (:52) and default (:80); PromptSettings.svelte:146,161-163,305 and RequestInterceptionSettings.svelte:166,173,244 compute it only to pass it.
  - Evidence: PromptDataItem.svelte:52/:80 are the only in-file hits (no rest spread). Repo-wide rg --no-ignore-dot shows only PromptSettings.svelte:305 and RequestInterceptionSettings.svelte:244 passing it, no tests or plugin API. Never read since upstream a442717fe. Not recorded.
- **`SETTINGS2-E3-2`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/setting/searchIndex.ts:106` · client
  - SettingHit.score is written by the search builders and four hand-built hits but read by nothing; ranking uses the private Candidate.score
  - Trigger: Not observable: openSetting (settingJump.svelte.ts:49-63) and Settings.svelte:301-315 read kind/id/target/profileId/label/breadcrumb/available/reason only; rg for .score and destructured score finds no SettingHit reader.
  - Evidence: Only .score read in repo is searchIndex.ts:355 on private Candidate; openSetting (settingJump:49-63) and Settings.svelte:301-315 never read it; no test asserts it; not in risuai.d.ts; four call sites use satisfies SettingHit so removal is type-checked.
- **`SETTINGS2-E1-2`** · test-only · confirmed (Opus verifier) · `src/ts/setting/settingRegistry.ts:29` · client
  - Setting types color and accordion, wrappers SettingColor.svelte and SettingAccordion.svelte, and options nullable/styled/children are used by no product item, only by tests
  - Trigger: No product SettingItem has type color or accordion (rg of all data arrays); only settingWrappers.test.ts:653,827,856 and searchIndex.test.ts:117 construct or filter them.
  - Evidence: No product item uses type color/accordion or nullable/styled/children (rg empty in src/ts/setting); no computed types; no plugin path. Only settingWrappers.test.ts:44,651-654,827,857 and searchIndex.test.ts:117 reference them.
- **`SETTINGS2-E1-6`** · test-only · confirmed (Opus verifier) · `src/ts/setting/utils.ts:184` · client
  - getFullSettingsData's searchTerm label/keyword filter branch has no product caller
  - Trigger: Only product caller searchIndex.ts:336 passes no term; only botSettingsParamsData.test.ts:40 and :69 pass one. The function's comment says the filter has no UI caller.
  - Evidence: The only product call, searchIndex.ts:336, passes no term. Only botSettingsParamsData.test.ts:40 and :69 pass one. The function's own comment (utils.ts:159-161) says the filter has no UI caller. Not recorded in the backlog, guides or audits.

## SHELL (app-shell, build-test-platforms)

5 kept: 4 safe-to-delete, 1 owner-decision.

- **`SHELL-E1-1`** · safe-to-delete · confirmed (Opus verifier) · `public/sw.js:135` · client
  - The worker keeps the Transformers.js model-cache remnants retired upstream in Jan 2024: the /tf 404 route, the x-register-url and x-no-content-type header overrides, and checkCache's second branch
  - Trigger: None in the product: upstream 46ee70639/4be7a6762 (2024-01-06) removed every sender of /tf, x-register-url and x-no-content-type; rg over the whole tree (vendored included) finds them only in public/sw.js and one guide line.
  - Evidence: rg with vendored files: x-register-url and x-no-content-type appear only at sw.js:73,87,91. /tf appears only in sw.js and a guide line. getFileSrc (globalApi:629,635) sends no headers. checkCache:321 is reachable only through the header. 46ee70639 removed the last sender.
- **`SHELL-E2-3`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/polyfill.ts:39` · client
  - globalThis.polyfilledDragDrop is written on iOS and never read since upstream 3fc423577 (2023-07-21) removed the Sidebar check that read it
  - Trigger: Load the app on iOS: polyfill.ts:39 sets globalThis.polyfilledDragDrop = true. rg over the whole tree (vendored included) finds only that write and the header line; plugins run in sandboxed iframes and cannot read it.
  - Evidence: rg --no-ignore-dot -i polyfilled and git grep find only polyfill.ts:11,:39; mobile-drag-drop, risuai.d.ts, tests, dist do not read it; plugins run in iframes; 3fc423577 removed the only reader in Sidebar.svelte.
- **`SHELL-EG-2`** · safe-to-delete · confirmed (Opus verifier) · `vite.config.ts:52` · client
  - vite-plugin-wasm is registered for the client build, but no client module or client dependency imports a .wasm file since tokenizing moved to the server (940c7f8c3); the plugin never applies
  - Trigger: None in the product. rg finds no ES-module .wasm import in src/shared or the client deps; @dqbd/tiktoken is server-only; the plugin's helper is absent from every dist chunk.
  - Evidence: Plugin acts only on ids ending .wasm; of all direct deps only @dqbd/tiktoken imports .wasm (server-only since 940c7f8c3); ort uses new URL (Rolldown default leaves it); configResolved target mutation ignored by Vite 8; no helper in dist; vitest has no wasm plugin.
- **`SHELL-EG-3`** · safe-to-delete · confirmed (Opus verifier) · `vite.config.ts:47` · client
  - The Svelte onwarn filter drops warnings whose code starts with 'a11y-', a Svelte 3/4 spelling; Svelte 5.57.1 codes are a11y\_\*, so the branch is never taken and a11y warnings print anyway
  - Trigger: None in the product. Every pnpm build or dev compile passes each warning to onwarn; startsWith('a11y-') is false for all 81 Svelte 5 codes, so the return branch cannot run.
  - Evidence: Svelte 5.57.1 warnings.js codes: 81, none hyphenated; vite-plugin-svelte 7.3.1 log.js:163-166 passes warnings unchanged to onwarn and emits no a11y codes; startsWith("a11y-") never true, so removing the if leaves output identical.
- **`SHELL-E1-2`** · owner-decision · confirmed (Opus verifier) · `shared/hotkeys.ts:107` · client/server/shared
  - The toggleVoice (Ctrl+V) and webcam (Ctrl+W) default hotkeys have no handler anywhere, yet Settings > Hotkeys lists them and the server normalizer re-adds them to every stored list
  - Trigger: Open Settings > Hotkeys: Toggle Voice and Toggle Webcam are listed; rebind Toggle Voice to Ctrl+Alt+V and press it: hotkey.ts:380 default branch, nothing happens. normalizeHotkeys re-adds both to stored lists.
  - Evidence: hotkey.ts:241-383 has no case for toggleVoice or webcam (default at :380). activeHotkeys lists both in HotkeySettings:25, and normalizeHotkeys (kinds.ts:278) re-adds them. Same behavior as same-run SHELL-D1-2: merge.

## SM1 (structured-memory, structured-memory/page-updates, structured-memory/pages, structured-memory/writer)

3 kept: 1 safe-to-delete, 2 owner-decision.

- **`SM1-E2-2`** · safe-to-delete · confirmed (Opus verifier) · `server/src/prompt/memory/structured/lanes.ts:123` · server
  - spendLanes' volatileAnchorTokens charge has had no caller since 1bb340a4c, so unspentAnchor is always 0 and every relativeDate read in itemCost/admit is inert
  - Trigger: None: card.ts:384 calls spendLanes without volatileAnchorTokens and no test passes it; a dated events item costs exactly its tokens with or without relativeDate. The anchor is already counted in the frame.
  - Evidence: Reran rg --no-ignore-dot: volatileAnchorTokens and unspentAnchor appear only in lanes.ts. The only production call (card.ts:384-387) and every lanes.test call leave it out. 1bb340a4c removed the last caller, and the frame now counts the anchor (card.ts:227-238). The relativeDate reads at :147/:161 do nothing; its producer and fixtures can go with them.
- **`SM1-E2-3`** · owner-decision · confirmed (Opus verifier) · `server/src/prompt/memory/structured/analysis.ts:812` · server
  - The writer increments and stores repeatCount on every repeated event; no product code reads it, only the restore validator and tests name it
  - Trigger: Record a window whose answer near-duplicates the last event: admitAnalysis writes repeatCount+1 into memory_events.data. No server or client path reads it; restore.ts:378 must keep accepting old rows.
  - Evidence: repeatCount is written only at analysis.ts:812. restore.ts:378 accepts it, and only tests assert it. No server, client or plugin reader, and git log -S shows none ever existed. Stored rows carry it, and the Markdown package exports it through a generic spread (structuredMemory.svelte.ts:2579/2665), so removing it is a product decision.
- **`SM1-E3-2`** · owner-decision · confirmed (Opus verifier) · `server/src/prompt/memory/structured/facts.ts:122` · server
  - A fact's axes and grade (facts.ts:122, :140-141) and an event's axes (analysis.ts:833 via ...draft) are written on every recorded window and read by no product code once the event grade is computed
  - Trigger: Record a window whose answer scores event and knowledge axes (the default format asks for them). The stored event gains axes and each touched fact gains axes and grade; no read path or client view reads them. Sibling of SM1-E2-3.
  - Evidence: rg axes: no src/ hit; server reads only in-memory drafts (analysis.ts:722,:806, facts.ts:106). No fact-grade reader. Live refs: the write, restore.ts:282,:358, and the Markdown export's generic metadataLines (structuredMemory.svelte.ts:2578,:2719), so owner-decision.

## SM2 (structured-memory, structured-memory/page-updates, structured-memory/rebuild, structured-memory/threads, structured-memory/writer)

2 kept: 1 safe-to-delete, 1 test-only.

- **`SM2-E2-4`** · safe-to-delete · confirmed (Opus verifier) · `server/src/prompt/memory/structured/patches.ts:165` · server
  - ShowTargetsContext.threads is passed by both writer calls and never read by showTargets
  - Trigger: No behavior: showTargets reads only context.pages, .events and .texts; writer.ts:1434 and :1700 (and entries.test.ts:169) write threads, nothing reads it. Added in 16066a7b3 with no reader.
  - Evidence: rg with --no-ignore-dot for 'context\\??\\.threads' finds nothing. showTargets reads only context pages/events/texts (patches.ts:307-358), with no spread or dynamic key. The field is written at writer.ts:1434 and :1700 and in the test literal entries.test.ts:169, and has no reader since 16066a7b3.
- **`SM2-E3-1`** · test-only · confirmed (Opus verifier) · `server/src/prompt/memory/structured/pages.ts:274` · server
  - aliasSeeds' namedRecords branch (group members' name/nickname seeds) is reached only by pages.test.ts; chatSeeds stopped passing it in 1c7bcbccc
  - Trigger: None in product: chatSeeds (writer.ts:1006), the only product caller, passes lore alone, so the loop at pages.ts:274-279 runs zero times; only pages.test.ts:176-190 supplies a second argument.
  - Evidence: aliasSeeds' only product caller writer.ts:1006 passes lore alone (members dropped in 1c7bcbccc); second argument only at pages.test.ts:187-190; no barrel, string key or plugin API reaches it; not in backlog or audits (r2 verifier noted it unfiled).

## SM3 (structured-memory, structured-memory/threads, structured-memory/writer)

1 kept: 1 test-only.

- **`SM3-E3-2`** · test-only · confirmed (Opus verifier) · `server/src/routes/structuredMemory.ts:1226` · client/server
  - The record route's sceneBudget=1 mode (whole record plus budget, :1226 and :1247-1248) has no product caller since commit e15c0239b moved the client to sceneBudget=only
  - Trigger: GET .../records/pages/\<scene id>?sceneBudget=1 is sent only by four server test files. The client sends sceneBudget=only (structuredMemory.svelte.ts:1508), and its generic record reader sends no query (:1481).
  - Evidence: Rerun rg (--no-ignore-dot) finds sceneBudget=1 only in 4 server test files and the :822 comment; client sends only sceneBudget=only (structuredMemory.svelte.ts:1508), generic reader has no query (:1481); no plugin/util sender. Plan D6 kept it with no owner decision.

## SM4 (structured-memory, structured-memory/panel, structured-memory/threads)

3 kept: 1 safe-to-delete, 2 owner-decision.

- **`SM4-E1-5`** · safe-to-delete · confirmed (Opus verifier) · `shared/structuredMemory.ts:224` · shared
  - Exported types CharacterProseSlot (:224) and CharacterEntrySlot (:226) are referenced nowhere
  - Trigger: Static: rg -w over the whole repo (with --no-ignore-dot) finds only their declarations; no barrel, doc or test names them.
  - Evidence: rg --no-ignore-dot, rg --no-ignore and git grep find only the declarations at shared/structuredMemory.ts:224,:226. No barrel re-export, no risuai.d.ts hit, no tests or docs. Type-only, so deleting them breaks nothing.
- **`SM4-E1-4`** · owner-decision · confirmed (Opus verifier) · `shared/structuredMemory.ts:474` · server/shared
  - MEMORY_CHARACTER_SLOT_BUDGETS is the empty remnant of the retired knowledge-section budget; its branch in memorySectionBudget (:481) and the slotBudgetCases arm in memoryStore.ts:1377 never run
  - Trigger: Static: constant is {} since 7de7717a5; Object.hasOwn({}, heading) is never true and slotBudgetCases is always "". Only a test pins it empty.
  - Evidence: Constant is {} (emptied in 7de7717a5 from knowledge:1000); hasOwn arm :481 and SQL arm memoryStore.ts:1383 never run (:1377 is the declaration). Live code refs plus test toEqual({}) pin it, so deleting it is the owner's call.
- **`SM4-E3-1`** · owner-decision · confirmed (Opus verifier) · `shared/structuredMemory.ts:1027` · server/shared
  - MemoryEvent.speakerId is a group-chat remnant: nothing writes it since 1c7bcbccc, only the restore validator (restore.ts:377) accepts it and a page merge (pages.ts:1714) remaps it; no code reads it
  - Trigger: No runtime trigger: old events recorded in group chats before 2026-12-04 and restored chat files carry the field; restore accepts it and a page merge remaps it, and no retrieval, card, panel, Log, export or projection code reads it.
  - Evidence: Commit 1c7bcbccc removed the only writer. A full rg with --no-ignore-dot finds just restore.ts:377 (shape check), pages.ts:1714 (merge remap) and tests. The other speakerId hits are job/LLM context; no reader, plugin type or guide. Old stored events may carry it.

## SM5 (structured-memory, structured-memory/panel, structured-memory/threads)

1 kept: 1 test-only.

- **`SM5-E1-4`** · test-only · confirmed (Opus verifier) · `src/lib/Others/StructuredMemory/PagesTab.svelte:5` · client
  - resetCompactDraftAcknowledgement is exported from a product component only for one test
  - Trigger: Static check: rg (with and without --no-ignore-dot) finds resetCompactDraftAcknowledgement only at its definition and in StructuredMemoryPanel.pages.test.ts (:25 import, :88 call); no product caller, string key, or dynamic import.
  - Evidence: Reran rg, plain and --no-ignore-dot: only PagesTab.svelte:5 and StructuredMemoryPanel.pages.test.ts:25,88. No string key, d.ts or dynamic import. The suggested vi.resetModules swap costs more than the 3-line hook it removes, so it is low value.

## SM6 (structured-memory, structured-memory/panel)

6 kept: 1 safe-to-delete, 5 test-only.

- **`SM6-EG-1`** · safe-to-delete · confirmed (Opus verifier) · `server/src/routes/structuredMemory.ts:1446` · server
  - /story's direction/limit window (windowOptions and the options.bounded arm) is sent by no client and no test
  - Trigger: None. Only a /story request with direction or limit and no ids takes the windowed arm; the client sends ids only (structuredMemory.svelte.ts:2167) or bare (test-only), no test sends a window to /story, and with ids readKindPage ignores direction and a 500 rowCap cannot bind on \<=200 ids.
  - Evidence: No client or test sends direction/limit to /story. The only client builder is structuredMemory.svelte.ts:2167-2170 ({ids}), and readRounds adds only cursor, revision and logGeneration. The server window tests target /coverage. windowOptions stays live for /coverage. Not recorded, and the guide has no Decision tag.
- **`SM6-E1-3`** · test-only · confirmed (Opus verifier) · `src/ts/process/structuredMemory.svelte.ts:2753` · client
  - Markdown package export (buildStructuredMemoryPackage, zipPackage, the four renderers, memoryPagePath) has no product caller; only tests reach it
  - Trigger: No user action reaches it: rg finds buildStructuredMemoryPackage only in structuredMemory.test.ts; the UI offers 'Import Markdown package' but no export; git log -G shows no caller ever in src/lib.
  - Evidence: rg --no-ignore-dot -w on the builder, zipPackage, the 4 renderers, memoryPagePath, packageHeader and FILE_TITLE_CODE_POINTS hits only the module, \*.test.ts, docs and a comment at importPackage.ts:17. No product namespace import, barrel, d.ts or dynamic import. Guide calls it a feature, so delete vs wire is the owner's.
- **`SM6-E1-4`** · test-only · confirmed (Opus verifier) · `src/ts/process/structuredMemory.svelte.ts:2184` · client
  - readStructuredMemoryStory (whole story read) is left from before Timeline's windowed reads; only tests call it
  - Trigger: No user action reaches it: Timeline uses readStructuredMemoryStoryByIds since db28499ea; rg finds readStructuredMemoryStory only in structuredMemory.test.ts and the module header comment (:176).
  - Evidence: rg --no-ignore-dot -w readStructuredMemoryStory finds the header comment :176, the definition :2184 and structuredMemory.test.ts:41,1295,1347,1370 only. Timeline uses readStructuredMemoryStoryByIds. NET2-3 recorded the old drain, not this leftover.
- **`SM6-E2-3`** · test-only · confirmed (Opus verifier) · `src/ts/process/structuredMemory.svelte.ts:2073` · client
  - readStructuredMemoryFacts' selected-ids path is reached only by a test, and its unpinned whole-read branch by nothing
  - Trigger: None in product: PagesTab:995 and FactsTab:249 always pass a string revision and no ids; only structuredMemory.selectedReads.test.ts:36 passes ids (with a revision), so the readAtOneRevision branch is never reached.
  - Evidence: rg -w readStructuredMemoryFacts: product calls PagesTab:995 and FactsTab:249 pass a string revision and no ids. Only selectedReads.test.ts:36 passes ids, with revision 'r1', so the readAtOneRevision fallback at :2073 has no caller at all.
- **`SM6-EG-2`** · test-only · confirmed (Opus verifier) · `server/src/routes/structuredMemory.ts:1472` · server
  - Bare /story (roundOf over every event) is reached only by server route tests and the test-only client reader
  - Trigger: None in product code. Only readStructuredMemoryStory (test-only, SM6-E1-4) sends a bare /story; server tests structuredMemoryRoutes.test.ts:516,645,1035,1047,1050 reach the arm. Timeline always reads /story?ids=.
  - Evidence: The bare arm (:1472) is reached only by server route tests (:516, 645, 1035, 1047, 1050) and by test-only readStructuredMemoryStory. Timeline skips an empty id list (TimelineTab.svelte:472) and always sends ids. This is the server half of SM6-E1-4; present the two together.
- **`SM6-EG-3`** · test-only · confirmed (Opus verifier) · `server/src/routes/structuredMemory.ts:1727` · server
  - /facts?ids= is parsed and served only for the server route tests; no product client sends ids to /facts
  - Trigger: None in product code. PagesTab:995, FactsTab:249 and structuredMemory.svelte.ts:2441 read /facts without ids; only structuredMemoryRoutes.facts.test.ts:58 and the selected-reads table (structuredMemoryRoutes.test.ts:1961) send ids. Server half of SM6-E2-3.
  - Evidence: Product readFacts callers (PagesTab:995, FactsTab:249, svelte.ts:2441, :2763) pass no ids. Only selectedReads.test.ts:36 (mocked) and the server route tests send /facts?ids=. This is the server half of SM6-E2-3, which named this branch but did not file it; present them together.

## SRVBACKUP (server-backups)

6 kept: 3 safe-to-delete, 2 test-only, 1 owner-decision.

- **`SRVBACKUP-E1-2`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/restore/validateRunner.ts:27` · server
  - The restore runner's onProgress channel and the restore worker's progress messages have no listener: every caller passes () => {}
  - Trigger: Any snapshot restore or archive import: backups.ts:261 and 578 pass onProgress: () => {}; the worker still posts two progress messages (validateWorker.ts:41) that runRestoreWorker forwards to the no-op.
  - Evidence: Only listeners are () => {} (backups.ts:261,578; restoreWorker.test.ts:132); no restore 'progress' consumer; routes answer one JSON (215, 625). Hook for restore progress the owner lists Not planned (deferred-work.md:130). Keep stageValidatedSnapshot's param.
- **`SRVBACKUP-E3-4`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/upstream/exportStage.ts:30` · server
  - UpstreamExportStageResult.size is computed and posted across the worker boundary but never read by product code or tests
  - Trigger: None at runtime: stageUpstreamExport returns size, the worker posts it, and backupsUpstreamExport.ts:358 destructures only assetKeys and report; no test reads it.
  - Evidence: exportStage.ts:30,43: the only product reader destructures {assetKeys, report} (backupsUpstreamExport.ts:358). Tests read result.report, or stringify the result only to check for secrets (upstreamExportWorker.test.ts:187-189). Rerun rg with --no-ignore-dot: no other reader.
- **`SRVBACKUP-E3-5`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/upstream/importStage.ts:48` · server
  - UpstreamStageInput.maxColdRecordBytes is set by no caller since it was added; cold reads always use readColdEntry's default cap
  - Trigger: None at runtime: the only UpstreamStageInput built (backupsUpstream.ts:341-347) and every test input omit maxColdRecordBytes, so importStage.ts:99 always passes undefined and readColdEntry uses MAX_COLD_RECORD_BYTES.
  - Evidence: rg --no-ignore-dot maxColdRecord: only importStage.ts:48,99. The one product input (backupsUpstream.ts:341-347) omits it. The test runners and util/upstream/checkBinCompat.mjs:606 pass that input through, and upstreamImportCharacters.test.ts:1753 builds one without it. readColdEntry's default cap applies.
- **`SRVBACKUP-E1-3`** · test-only · confirmed (Opus verifier) · `server/src/http/spool.ts:123` · server
  - stagingCleanupStats is read only by storageGc.test.ts, yet every failed staging cleanup (and each retry) recursively walks the folder to store a byte count nothing else reads
  - Trigger: Make a staging folder unremovable so fs.rm fails in cleanupStaging: spool.ts:120 walks it with stagingBytes, and every later makeStaging retry walks it again; only storageGc.test.ts:794-800 reads the result.
  - Evidence: stagingCleanupStats/failedStagingBytes/stagingBytes referenced only in spool.ts and storageGc.test.ts:794-800. The walk reruns per failed retry from makeStaging and also the 15-min maintainStorage (app.ts:644); rare.
- **`SRVBACKUP-E1-4`** · test-only · confirmed (Opus verifier) · `server/src/routes/backupsUpstreamExport.ts:177` · server
  - The upstream export staging's full getter is read only by upstreamExportRoute.test.ts:518; the prepare route admits with closed and size + preparing instead
  - Trigger: None in product: rg finds staging.full only for the import and Realm stagings and in upstreamExportRoute.test.ts:518.
  - Evidence: Prepare admits via closed and size+preparing (backupsUpstreamExport.ts:429,434). Product .full reads are the import staging (backupsUpstream.ts:284, from 236) and Realm (importRealm.ts:245); other modules see it as ExportHolds. Only upstreamExportRoute.test.ts:518.
- **`SRVBACKUP-E2-4`** · owner-decision · confirmed (Opus verifier) · `server/src/routes/backups.ts:385` · client/server
  - The key-list form of POST /api/backups/export (partial: string\[\]) has had no product caller since the tab switched to partial: true (35ee24faa); when used, the scrub worker still runs the whole-store reference walk the route discards
  - Trigger: POST /api/backups/export with {"partial":\["assets/x.png"\]}: only backups.test.ts:334 sends it; the worker (partial === true is false) walks every resource row and needle-matching message, then the route uses only the listed key.
  - Evidence: Only server/src/tests/backups.test.ts:334 sends a key list; tab sends {} or true since 35ee24faa. List input runs the worker's full walk (partial===true is false, worker.ts:51-111), and :385 then discards the result. Repo-only test-only; 400ing outside callers is the owner's call.

## SRVRES1 (server-resources)

6 kept: 3 safe-to-delete, 2 test-only, 1 owner-decision.

- **`SRVRES1-E1-10`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/chatStore.ts:147` · server
  - Ten export keywords on symbols only their own module uses (chatStore x5, chats, checkpointService, checkpointStore x2, databaseProjection)
  - Trigger: rg -w for each of CHAT_GROUP_TABLE_SQL, CHAT_SUMMARY_TABLE_SQL, ChatFeedPayloads, MAX_CHAT_GROUP_ID_LENGTH, PreparedChatOrder, assertToolCallRecord, CheckpointRequest, CheckpointMemory, StagedCheckpoint, mirrorSecrets finds only its own module.
  - Evidence: Per-symbol rg -w over the whole tree: only the defining module plus docs prose. No barrel, namespace, dynamic import or string key. server tsconfig has noEmit and no declaration, so the exported-signature types need no export. Drop only the keyword.
- **`SRVRES1-E2-2`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/contentPages.ts:12` · server
  - export on MAX_PAGE_ROWS and MAX_PAGE_BYTES that nothing imports (sibling of SRVRES1-E1-10)
  - Trigger: n/a: rg finds only in-module uses, a test fixture's own local copies (measure.ts:278-279), and a prose mention in docs/structure/chat-history.md:32; no import, namespace member access, or dynamic import.
  - Evidence: rg --no-ignore-dot -w finds MAX_PAGE_ROWS/MAX_PAGE_BYTES only in contentPages.ts, guide prose, and measure.ts's own local consts. The only namespace import spies on contentPageHash. No dynamic import, barrel, or client use. Only the export keywords are dead.
- **`SRVRES1-EG-1`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/chatStore.ts:207` · server
  - `export` on `MEMORY_TABLES_SQL`, which nothing imports; only `CHAT_OPEN_SCHEMA_SQL` in the same module uses it (sibling of SRVRES1-E1-10)
  - Trigger: n/a (dead code). `rg --no-ignore-dot -g '!server/assets/token/' -n -w MEMORY_TABLES_SQL` finds only chatStore.ts:207 and :440, two guide prose lines and a comment in memoryStore.ts:70; no product or test importer, no namespace or dynamic import of the module.
  - Evidence: chatStore.ts:207 exports MEMORY_TABLES_SQL; only use is chatStore.ts:440. rg --no-ignore-dot -w and git grep show no importer, no namespace import, re-export or dynamic import; tests and multi-line import lists checked. Not in E1-10's list or any backlog.
- **`SRVRES1-E1-8`** · test-only · confirmed (Opus verifier) · `server/src/data/checkpointStore.ts:393` · server
  - checkpoints.readFloor is read only by tests; product code reads the floor through selectRestoreFloor
  - Trigger: rg -n readFloor: only checkpointStore.ts:393, its resourceStore.ts:2873 facade, and three lines in server/src/tests/chatCheckpointRoutes.test.ts.
  - Evidence: rg --no-ignore-dot readFloor: definition, facade resourceStore.ts:2873-2875, and chatCheckpointRoutes.test.ts:564/626/717 only. Product store.checkpoints uses exclude it; no dynamic access. The write path uses selectRestoreFloor (chatStore.ts:1862).
- **`SRVRES1-E1-9`** · test-only · confirmed (Opus verifier) · `server/src/data/chatStore.ts:1437` · server
  - countChatOperations is called only by tests; the batch route counts operations on the raw body
  - Trigger: rg -w countChatOperations (with --no-ignore-dot): definition at chatStore.ts:1437 and server/src/tests/chats.test.ts only; resources.ts:466 counts the cap itself.
  - Evidence: Referenced only at chatStore.ts:1437 and server/src/tests/chats.test.ts. No barrel, namespace or dynamic import. The batch cap is counted on the raw body (routes/resources.ts:465-477). b83908a76 removed the last product import.
- **`SRVRES1-E2-3`** · owner-decision · confirmed (Opus verifier) · `server/src/data/checkpointStore.ts:68` · server
  - chatCheckpoints.chatRevision is written by every checkpoint save and carried through snapshots, but nothing has ever read it
  - Trigger: n/a: written at checkpointStore.ts:448, checked/copied at 854, 1092, 1121; every reader of chatCheckpoints selects other columns; unread since b8b75f2e6. Part of the snapshot layout, so removal is an owner decision.
  - Evidence: No product SELECT reads chatCheckpoints.chatRevision now or in any commit (git log -S). Only restoreStage.test.ts:191 reads it. It is NOT NULL and part of the snapshot layout checked at checkpointStore.ts:854. A restore already leaves a stale epoch:seq token in it.

## SRVRES2A (server-resources)

1 kept: 1 test-only.

- **`SRVRES2A-E1-6`** · test-only · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:846` · server
  - readSnapshotFile's default branch that collects every checkpoint row and page into memory (collectCheckpointRows, ValidatedSnapshot.checkpoints) is reached only by tests
  - Trigger: No product path: the only product caller (upstream/exportStage.ts:37) passes { checkpoints: false }; store.readSnapshot (:4491) and direct readSnapshotFile calls without the option are test-only.
  - Evidence: Only product caller exportStage.ts:37 passes {checkpoints:false}; store.readSnapshot (:4491) has no non-test caller; collectCheckpointRows used only at :846; .checkpoints read only by snapshots.test.ts:432. Overlaps SRVRES2B-E1-10 (readSnapshot test-only): merge.

## SRVRES2B (server-resources)

12 kept: 2 safe-to-delete, 10 test-only.

- **`SRVRES2B-E1-2`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:2676` · server
  - store.cancelPluginStorageDeletion has no caller anywhere, tests and docs included
  - Trigger: None: rg --no-ignore-dot over the repo finds only its definition; added in f22b83c39 and never wired.
  - Evidence: rg --no-ignore-dot and git grep at 5edeaf603 find only the definition at resourceStore.ts:2676. No dynamic or string access, no route reaches it. Added in f22b83c39 after the 12-02 audit report; no backlog entry. Reconcile clears pending rows without it.
- **`SRVRES2B-E1-11`** · safe-to-delete · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:5040` · server
  - feedPatch's object branch without stored texts (diffFields) is unreachable: the only text-less caller passes array bases
  - Trigger: None: feedPatch is private; 1868 always passes texts, 4965 runs only for items bases because patchParts returns the cut's shape (4748, 4874).
  - Evidence: feedPatch has two callers: :1868 always passes texts. At :4965, patchParts returns a fields base only from a fields cut (:4748,:4872) and an items base only from an items cut (:4874,:4911), so both values are arrays. isPlainObject rejects arrays, so :5040 never runs. The :5017 doc comment also needs a fix.
- **`SRVRES2B-E1-3`** · test-only · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:2667` · server
  - store.requestPluginStorageDeletion is called only by storageGc.test.ts
  - Trigger: None in production; deletePluginAndOwnedStorage records the same pending name with its own INSERT.
  - Evidence: Only storageGc.test.ts:895,911,957 call it. Production records consent inside deletePluginAndOwnedStorage (resourceStore.ts:2716), called from routes/pluginUninstall.ts:52. Not recorded anywhere.
- **`SRVRES2B-E1-4`** · test-only · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:2691` · server
  - store.pruneOrphanedPluginStorage is called only by storageGc.test.ts
  - Trigger: None in production; app.ts uses reconcilePendingPluginStorageDeletions and the per-commit reconcile hook.
  - Evidence: Only storageGc.test.ts:975 calls it. The data-health prune_orphan_plugin_storage action uses the inner pruneOwnedStorage passed at resourceStore.ts:2497 (dataHealth.ts:442), not this store method.
- **`SRVRES2B-E1-5`** · test-only · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:2782` · server
  - The resource store's storageMetrics() wrapper is called only by storageGc.test.ts
  - Trigger: None in production; the maintenance loop in app.ts calls only incrementalVacuum, checkpointWal and reconcile on the resource store.
  - Evidence: Every storageMetrics hit is the sqliteMaintenance function, other stores' wrappers, or tests. The resource store wrapper (resourceStore.ts:2782) is called only at storageGc.test.ts:276,284,289,330. The app.ts:633-640 maintenance never calls it.
- **`SRVRES2B-E1-6`** · test-only · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:2873` · server
  - store.checkpoints.readFloor is called only by chatCheckpointRoutes.test.ts
  - Trigger: None in production; write admission reads the floor in chatStore (selectRestoreFloor).
  - Evidence: readFloor hits: checkpointStore.ts:393 (definition), the wrapper at resourceStore.ts:2873/2875, and chatCheckpointRoutes.test.ts:564,626,717. git log -S shows it has been test-only since 30dfc52cf. The unnamed 12-02 DC1-10..12 entries cannot be linked to it.
- **`SRVRES2B-E1-7`** · test-only · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:2887` · server
  - store.checkpoints.prune is called only by chatCheckpoints.test.ts; production prunes through the transaction-bound tx.prune
  - Trigger: None in production; checkpointService prunes via tx.prune inside applyChanges callbacks.
  - Evidence: Only chatCheckpoints.test.ts:451,558,915 call store.checkpoints.prune; production prunes via tx.prune (checkpointService.ts:180,248,393 -> resourceStore.ts:2208). store.checkpoints is never passed as an object; no string or plugin-API key. Not recorded.
- **`SRVRES2B-E1-8`** · test-only · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:3083` · server
  - store.memory.chapters.copy is called only by memoryStore.history.test.ts; production copies via memory.write copyChaptersFromChatId
  - Trigger: None in production; structuredMemory.ts:2387 uses memory.write with copyChaptersFromChatId.
  - Evidence: The only production .copy( calls are resourceStore.ts:3024 (inside memory.write, copyChaptersFromChatId from structuredMemory.ts:2387) and the wrapper body at :3087. Only memoryStore.history.test.ts:146,149 call the wrapper. Not recorded.
- **`SRVRES2B-E1-9`** · test-only · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:4369` · server
  - store.applyBatch is called only by server tests
  - Trigger: None in production; routes and jobs call applyChanges directly.
  - Evidence: rg --no-ignore-dot applyBatch: only the definition at :4369, a doc comment at :331 and server/src/tests (the finder's list leaves out about 30 resourceStore.test.ts calls, all tests). Routes use applyChanges. Not recorded; the 12-02 H3 retirement did not touch resourceStore.
- **`SRVRES2B-E1-10`** · test-only · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:4491` · server
  - store.readSnapshot is called only by server tests; production uses readSnapshotFile
  - Trigger: None in production; 13 test call sites only.
  - Evidence: Outside tests, rg finds only the definition at :4491 plus audit history. About 50 test calls in 17 files, including upstreamExportHarness. Production calls readSnapshotFile only at exportStage.ts:37; the finder's 'backup paths' claim is wrong but does not change the verdict.
- **`SRVRES2B-E2-1`** · test-only · confirmed (Opus verifier) · `server/src/data/resourceStore.ts:3404` · client/server
  - The whole-chat kinds read (GET /api/resources?chats=1, readKinds({ chats: true }) via chatTables.readAll) has no product caller; only tests and fake servers ask for it
  - Trigger: None in production: the tab's boot sends chatSummaries=1 (bootstrap.ts:99), inlays.ts:994 sends no chat option, no server caller passes chats; only server/client tests, storeBackedServer.ts and util smoke asserting its absence reference it.
  - Evidence: Code as quoted (resourceStore.ts:3404, resources.ts:178). No production caller passes chats: boot sends chatSummaries (bootstrap.ts:99), and server readKinds callers pass no chats. The rg --no-ignore-dot search for chats: true finds only tests; 7 server tests and the fake server use it. Not recorded.
- **`SRVRES2B-E2-2`** · test-only · confirmed (Opus verifier) · `server/src/routes/resources.ts:542` · client/server
  - GET /api/resources/:kind (whole kind, every record parsed, outside the read budget) and store.list, its only production caller, are reached only by tests, e2e and util tooling
  - Trigger: None in production: the client builds only /api/resources/:kind/:id (resourceClient.ts:465); callers are testSupport.ts:187/194, \~20 server tests, e2e specs and two util/playwright measurement scripts.
  - Evidence: Route at resources.ts:542; store.list's only non-test caller is resources.ts:553. The client builds only /:kind/:id (resourceClient.ts:465). Callers: testSupport.ts:187,194, e2e stage5Features.spec.ts:74, two util/playwright scripts. No plugin or doc API. The guide lists the route but records no owner decision.

## SYNCA (resource-sync)

3 kept: 1 safe-to-delete, 2 test-only.

- **`SYNCA-E1-8`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:124` · client
  - Unused import specifiers in resourceSync.svelte.ts: heldChatRevision (:124) and the type Database (:113)
  - Trigger: None: each name appears only on its import line; neither is re-exported; last use of heldChatRevision removed in 20e0d2c31.
  - Evidence: rg -w finds heldChatRevision only at resourceSync.svelte.ts:124 and Database only at :113. The module re-exports only utf8ByteLength (:217), and the other specifiers keep both imports. Not in the 12-02 audit cleanup (b83908a76) or the backlog.
- **`SYNCA-E1-6`** · test-only · confirmed (Opus verifier) · `src/ts/storage/bootCache.ts:945` · client
  - clearBootCache (and the unconditional branch of the store's clear) has no product caller, only bootCache.test.ts
  - Trigger: None: only bootCache.test.ts:1387 calls it; the comment names a future sign-out that does not exist.
  - Evidence: Reran rg --no-ignore-dot: only bootCache.ts:945, bootCache.test.ts:26,1387 and guide Files line. measureBoot.mjs/checkBootCache.mjs dynamic imports use other exports; no .d.ts. Product clear calls pass a generation (:875,:937). Comment names a future sign-out with no plan.
- **`SYNCA-E1-7`** · test-only · confirmed, narrower (Opus verifier) · verifier's rating note: test-only (not recommended to delete) · `src/ts/storage/bootCache.ts:956` · client
  - whenBootCacheSettled and the module settled promise it returns serve only two test harnesses
  - Trigger: None: read only by bootstrap.restoreSnapshot.test.ts:164, bootstrapJournalRecoveryHarness.ts:206 and bootCache.test.ts:1528; no measurement script uses it.
  - Evidence: Only tests reference it (restoreSnapshot test :164, journal-recovery harness :206, bootCache.test :1528). But it is a deliberate seam: loadData discards the promise (bootstrap.ts:201), so harnesses need it. Only the 'for measurements' comment is stale.

## SYNCB (resource-sync)

1 kept: 1 test-only.

- **`SYNCB-E1-4`** · test-only · confirmed (Opus verifier) · `src/ts/storage/resourceClient.ts:281` · client
  - readKinds's chats option (&chats=1) has no product caller; only test harnesses pass it, and its comment still calls it the boot read
  - Trigger: No product caller passes { chats: true } to readKinds (bootstrap.ts:99 uses chatSummaries; inlays.ts:994 and the e2e spec pass none). Only about 16 test files and harnesses do. The doc comment at 271-274 still calls it the boot read.
  - Evidence: Product callers: bootstrap.ts:99 passes chatSummaries; inlays.ts:994, bootCache deps and e2e pass no options. The chats:true calls are all in tests or harnesses. The client-side '&chats=1' appears only at :281, and it is not in risuai.d.ts. The comment's 'the boot read' is stale.

## SYNCC (resource-sync)

1 kept: 1 test-only.

- **`SYNCC-E1-3`** · test-only · confirmed (Opus verifier) · `src/ts/storage/resourceSync.svelte.ts:7322` · client
  - stopResourceSync has no product caller; only tests and test helpers call it
  - Trigger: None at runtime: rg finds stopResourceSync only at its definition (resourceSync.svelte.ts:7322) and in 29 test files and test helpers (bootMocks.ts, bootstrapJournalRecoveryHarness.ts); bootstrap.ts never imports it.
  - Evidence: I reran the rg searches with --no-ignore-dot. 32 files match: 2 guides, the definition, 27 test files and 2 test helpers. There is no barrel export and no risuai.d.ts or other .d.ts entry. Dynamic imports never name it, and bootstrap.ts imports only the start function. The finder suggests only a relabel.

## TOKCRED (llm-credentials, tokenizers)

8 kept: 2 safe-to-delete, 6 test-only.

- **`TOKCRED-E3-1`** · safe-to-delete · confirmed (Opus verifier) · `src/ts/tokenCountField.ts:24` · client
  - The delayMs option of createTokenCountField (and its ?? override at :86) is passed by no caller, product or test, since it was added in a719cec11
  - Trigger: n/a: rg for delayMs over src/shared/public hits only tokenCountField.ts; the 9 createTokenCountField calls (8 product files) pass object literals without it; tokenCountField.test.ts never sets it. Sibling of TOKCRED-E1-9.
  - Evidence: tokenCountField.ts:24/:86 as quoted. rg --no-ignore-dot \\bdelayMs\\b over src/shared/public hits only that file; all 9 call sites pass literals without it (no spread); test file doesn't pass it; not in risuai.d.ts; a719cec11 never passed it. Unrecorded. Deletion is cosmetic but risk-free.
- **`TOKCRED-EG-2`** · safe-to-delete · confirmed (Opus verifier) · `server/src/prompt/memory/memoryTaskHost.ts:60` · server
  - (Cross-cut, MEM1) MemoryTaskHostDeps.tokens still requires encode and memoryTasks.ts:914 wraps it per task; no caller since 940c7f8c3 moved the host to count
  - Trigger: None (dead code): rg finds no call of the memory host deps' tokens.encode; createMemoryTaskHost calls only deps.tokens.count (:178, :227).
  - Evidence: createMemoryTaskHost touches deps.tokens only at :178 and :227 (count). Writer/testRun builders only spread or build the deps. requests.ts:647 uses LlmRequests' own tokens. A no-ignore rg finds no other reader, string key or plugin API. Not recorded.
- **`TOKCRED-E1-5`** · test-only · confirmed (Opus verifier) · `server/src/llm/auxOps.ts:300` · server
  - The google-count-tokens /proxy2 row has had no caller since tab counting moved to the server (940c7f8c3); only auxOps tests send it
  - Trigger: No product sender: rg for the op name finds only auxOps.ts and auxOps.test.ts; not in the deferred-work Q14 retained-contract list (unlike openai-completions).
  - Evidence: Op string only in auxOps.ts and auxOps.test.ts; Playwright :countTokens stub is the server's direct count. Only auxFetch.ts:141 sets risu-aux-op and all dynamic ops are literals. Not in Q14; the owner may add it there like openai-completions.
- **`TOKCRED-E1-6`** · test-only · confirmed (Opus verifier) · `shared/llmSecrets.ts:391` · client/server/shared
  - maskLlmSecrets and its MaskedLlmSecrets type are imported only by tests
  - Trigger: Product code calls maskSecrets(record, kind); maskLlmSecrets appears in 12 test files and nowhere else (plus a comment in shared/resources.ts:829).
  - Evidence: rg --no-ignore-dot finds maskLlmSecrets/MaskedLlmSecrets only in shared/llmSecrets.ts, a comment at resources.ts:829, and 12 test files. No barrel, d.ts, or string reach. Untouched by the f5b1d235f wrapper cleanup; not recorded.
- **`TOKCRED-E1-7`** · test-only · confirmed (Opus verifier) · `shared/llm/credentialSlots.ts:33` · client/server/shared
  - CredentialSlot.defaultDescription is built on every credentialSlotOf call and read only by credentialSlots.test.ts
  - Trigger: rg defaultDescription: only credentialSlots.ts and its test; product readers use .slot/.accepts and the UI uses language.sharedApiKeys.defaults.
  - Evidence: rg --no-ignore-dot defaultDescription hits only credentialSlots.ts:33,44,46 and its test. Every consumer, including ModelCredential.slot in CredentialSelect.svelte:34-45 and request.ts:762, reads only .slot/.accepts. Not in risuai.d.ts, guides, or backlog.
- **`TOKCRED-E1-8`** · test-only · confirmed (Opus verifier) · `server/src/data/tokenCountCache.ts:211` · server
  - TokenCountCache.stats() (a full-table COUNT) is called only by tokenCountCache.test.ts
  - Trigger: The only product instance (app.ts:563) is used for get/set by createTokenCounter and close at app.ts:1684; no .stats() call on it outside tests.
  - Evidence: The only product cache (app.ts:563-564,1684) is used through get/set/close (tokens.ts:379,401). No product .stats() call is on it. Test hits are tokenCountCache.test.ts:61,77,99. The COUNT at open (:106) stays live. Not recorded.
- **`TOKCRED-E1-9`** · test-only · confirmed (Opus verifier) · `shared/prompt/chatTokens.ts:69` · client/server/shared
  - ChatTokenCounter.tokenizeChats and the countThoughts option of tokenizeChat have no product caller (inherited from upstream fc8055274)
  - Trigger: rg tokenizeChats\|countThoughts: only chatTokens.ts and tests; every product tokenizeChat call passes one argument.
  - Evidence: tokenizeChats/countThoughts appear only in chatTokens.ts:9,50,62,69 and tests. Every product tokenizeChat call passes one argument (checked with multiline rg; memory/host.ts:86 types one param). Not exposed to plugins. Upstream origin fc8055274 checked.
- **`TOKCRED-E1-10`** · test-only · confirmed (Opus verifier) · `server/src/prompt/tokenizers/workerHost.ts:319` · server
  - The worker host's load method and the worker's load message are reached only by tests
  - Trigger: The server's only worker set (app.ts:562) is used for count/encode/dispose; no product .load( on it; tokenWorker.test.ts uses set.load to order queue tests. Tokenizers.load stays needed by loadAll's in-thread set.
  - Evidence: The product worker set (app.ts:562) is used only for count/encode/dispose (tokens.ts:180,322,396,411; routes/tokens.ts:166; app.ts:1670). loadAll.ts:24 loads an in-thread set. Worker load is reached only from tokenWorker/tokenPlainNode tests. Removing it narrows the Tokenizers type.

## TRANSCRIPT (chat-transcript)

2 kept: 2 safe-to-delete.

- **`TRANSCRIPT-E1-5`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/ChatScreens/Chat.svelte:435` · client
  - partialEditEnabled is \$state(true) and never assigned: a constant term in the partial-edit condition
  - Trigger: None (constant). rg over src/server/shared/e2e/util/docs (also --no-ignore-dot) finds only Chat.svelte:435 and its read at :2145; git log -S finds no assignment since upstream c235c6edf.
  - Evidence: rg --no-ignore-dot partialEditEnabled: only Chat.svelte:435 (decl) and :2145 (read). It is a component-local \$state, not a prop, never assigned or bound, no string key, no tests.
- **`TRANSCRIPT-E1-6`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/ChatScreens/ChatBody.svelte:155` · client
  - ChatBody's name prop is declared and passed by Chat.svelte:2125 but never read
  - Trigger: None. ChatBody's destructuring (:198-223) omits name and no code reads it; \<ChatBody> callers are Chat.svelte:2115, OocPanel.svelte:226 and a test fixture; the OocChatBodyStub does not read it.
  - Evidence: ChatBody.svelte:155 declares name, but the only \$props destructuring (:198-223) omits it and has no rest. Of the three \<ChatBody callers only Chat.svelte:2125 passes it. No test passes it; OocChatBodyStub does not read it.

## UI1 (ui-theming)

1 kept: 1 test-only.

- **`UI1-E2-4`** · test-only · confirmed (Opus verifier) · `src/lib/Others/characterCatalog.ts:46` · client
  - sortAndFilterCharacters's trash: true mode is reached only by its test
  - Trigger: No product caller passes trash (GridCatalog:59, MobileCharacters:47); only characterCatalog.test.ts:43 does; the trash view builds its own list at GridCatalog:68-70.
  - Evidence: Reran rg --no-ignore-dot: GridCatalog:59-65 and MobileCharacters:47-53 pass no trash; only characterCatalog.test.ts:43 passes trash:true. No barrel or plugin API exposes it. The product trash view builds its own list (GridCatalog:68-70), keeping archived groups.

## UI2 (ui-theming)

4 kept: 4 safe-to-delete.

- **`UI2-E1-2`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/UI/GUI/CheckInput.svelte:19` · client
  - CheckInput's indeterminate prop and its mixed-state branches have had no caller since the lore override editor dropped its folder checkbox (37902a9d5)
  - Trigger: None (dead code): no caller or test passes indeterminate; rg over src/e2e/util with --no-ignore-dot finds only unrelated HypaV3 progress comments.
  - Evidence: A whole-tree rg for indeterminate finds only CheckInput and three progress-bar comments. None of the Check/CheckInput tags (22 alias imports + 31 direct) passes it or spreads props. No test, plugin or docs use. Last caller removed in 37902a9d5.
- **`UI2-E1-3`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/SideBars/Toggles.svelte:43` · client
  - Toggles never reads its chara prop (last read removed with the memory checkbox, ea39acfcb); OpenChatPanel's chara prop exists only to forward it
  - Trigger: None (dead code): Sidebar.svelte:1239 and CharConfig.svelte:699 pass chara down; Toggles.svelte declares it at :38/:43 and never reads it.
  - Evidence: Toggles.svelte reads chara only at :38/:43 (declaration). No bind:chara anywhere. OpenChatPanel only forwards it. The Toggles.test.ts:282 assertion reads its own local selectedCharacter(), not the prop. So the whole chain (prop, forwarder, three call sites) is dead.
- **`UI2-E1-4`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/SideBars/Sidebar.svelte:133` · client
  - Sidebar's sideBarMode and editMode are constant state (only reset to 0/false); their branches and .editMode style are unreachable
  - Trigger: None (dead code): the only writes are the resets in reseter() at :148-149; reads at :491, :563, :709, :957, :1192 and the .editMode rule always take one side.
  - Evidence: Sidebar.svelte:133-134 local \$state. The only writes, reseter :148-149, set the initial values, and nothing binds them. class:editMode never applies, sideBarMode!==1 is always true, and {#if sideBarMode===0} (:1192-1244, no else) is always true. Other editMode hits are unrelated locals.
- **`UI2-E3-2`** · safe-to-delete · confirmed (Opus verifier) · `src/lib/UI/GUI/CheckInput.svelte:40` · client
  - CheckInput's reverse prop and the reverse parameter of Toggles' toggles snippet are always false since the boxed toggle layout was removed (12c8836ec); their branches are unreachable
  - Trigger: None (dead code): Toggles.svelte:353 renders toggles(groupedToggles) with no second argument, :208 forwards it, :280 passes {reverse} (always false) to CheckInput, its only caller passing the prop; CheckInput.svelte:40-42 never renders.
  - Evidence: Toggles.svelte:353 is the only external render (no 2nd arg); :208 forwards it. No CheckInput importer passes reverse or spreads props (50 importers checked); no snippet export, no plugin/d.ts name, no test. 12c8836ec removed the true callers.

## Not kept

Filed by a finder and then refuted, found already recorded, or left undecided.

- **`CHARS2-E1-6`** · test-only · already recorded (Opus verifier) · `src/ts/process/processzip.ts:192` · client
  - The in-tab CharX reader (CharXImporter and the bytes/stream branch of importCharacterProcess) is reached only by tests
  - Trigger: No product caller passes Uint8Array or ReadableStream under a .charx/.jpg name (callers at characterCards.ts:187/223/819/878/929 and modules.ts:645 pass File/Blob, or a PNG stream), so characterCards.ts:324 is false outside tests.
  - Evidence: It is test-only, but that is already written down: characters-modules.md:430 Limitations says "CharXImporter (tests only)", assets Limitations says "tests-only input path", and so do comments characterCards.ts:319 and processzip.ts:186. Commit 7faeb8546 kept the class on purpose. Not worse than the record.
